import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { desktopCapturer, screen } from 'electron';
import type { UiohookKeyboardEvent, UiohookMouseEvent, UiohookWheelEvent } from 'uiohook-napi';
import { AppError } from '../../shared/errors';
import type { DisplaySnapshot } from '../../shared/rules/coords';
import { perfRecorder } from './perf';
import type { FocusInfo, HelperElement, HelperWindow, SystemAdapter } from './systemAdapter';
import { UiaClient } from './uiaClient';

export interface PointerDownEvent {
  ts: number;
  x: number;
  y: number;
  button: 'left' | 'right';
}

export interface PointerUpEvent {
  ts: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
}

export interface WheelEvent {
  ts: number;
  x: number;
  y: number;
  direction: 'up' | 'down' | 'left' | 'right';
  amount: number;
}

export interface KeyDownEvent {
  ts: number;
  keycode: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export interface InputSink {
  onMouseDown(event: PointerDownEvent): void;
  onMouseUp(event: PointerUpEvent): void;
  onWheel(event: WheelEvent): void;
  onKeyDown(event: KeyDownEvent): void;
}

interface UiohookLike {
  on(event: 'mousedown', listener: (event: UiohookMouseEvent) => void): unknown;
  on(event: 'mouseup', listener: (event: UiohookMouseEvent) => void): unknown;
  on(event: 'mousemove', listener: (event: UiohookMouseEvent) => void): unknown;
  on(event: 'wheel', listener: (event: UiohookWheelEvent) => void): unknown;
  on(event: 'keydown', listener: (event: UiohookKeyboardEvent) => void): unknown;
  removeListener(event: string, listener: (...args: never[]) => void): unknown;
  start(): void;
  stop(): void;
}

interface RawWindow {
  handle?: unknown;
  title?: unknown;
  processName?: unknown;
  processId?: unknown;
  rectPhysical?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null;
}

interface RawElement {
  name?: unknown;
  controlType?: unknown;
  automationId?: unknown;
  isPassword?: unknown;
  isEditable?: unknown;
  valueSupported?: unknown;
  value?: unknown;
  rectPhysical?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null;
}

interface RawFocusResponse {
  window?: RawWindow | null;
  element?: RawElement | null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toRect(raw: RawWindow['rectPhysical']): HelperWindow['rectPhysical'] {
  if (!raw) return null;
  const x = finiteNumber(raw.x);
  const y = finiteNumber(raw.y);
  const width = finiteNumber(raw.width);
  const height = finiteNumber(raw.height);
  if (x === null || y === null || width === null || height === null || width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function toWindow(raw: RawWindow | null | undefined): HelperWindow | null {
  if (!raw) return null;
  const title = typeof raw.title === 'string' ? raw.title : '';
  const processName = typeof raw.processName === 'string' ? raw.processName : '';
  const handle =
    typeof raw.handle === 'string' && raw.handle
      ? raw.handle
      : finiteNumber(raw.handle) !== null
        ? String(raw.handle)
        : null;
  const processId = finiteNumber(raw.processId);
  return {
    handle,
    title,
    processName,
    processId,
    rectPhysical: toRect(raw.rectPhysical),
  };
}

function toElement(raw: RawElement | null | undefined): HelperElement | null {
  if (!raw) return null;
  const isPassword = raw.isPassword === true ? true : raw.isPassword === false ? false : null;
  const value = isPassword === true ? null : typeof raw.value === 'string' ? raw.value : null;
  return {
    name: typeof raw.name === 'string' ? raw.name : '',
    controlType: typeof raw.controlType === 'string' ? raw.controlType : '',
    automationId: typeof raw.automationId === 'string' ? raw.automationId : '',
    isPassword,
    isEditable: raw.isEditable === true,
    valueSupported: raw.valueSupported === true,
    value,
    rectPhysical: toRect(raw.rectPhysical),
  };
}

function toFocusInfo(data: unknown): FocusInfo | null {
  if (!data || typeof data !== 'object') return null;
  const raw = data as RawFocusResponse;
  const window = toWindow(raw.window);
  const element = toElement(raw.element);
  if (!window && !element) return null;
  return { window, element };
}

function pngSize(png: Buffer): { width: number; height: number } | null {
  if (png.length < 24) return null;
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!signature.every((byte, index) => png[index] === byte)) return null;
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (!(width > 0) || !(height > 0)) return null;
  return { width, height };
}

function nativeCaptureSize(data: unknown): { width: number; height: number } | null {
  if (!data || typeof data !== 'object') return null;
  const raw = data as { width?: unknown; height?: unknown };
  const width = finiteNumber(raw.width);
  const height = finiteNumber(raw.height);
  if (width === null || height === null || width <= 0 || height <= 0) return null;
  return { width, height };
}

/** 原生截图请求的等待上限；必须小于控制器单次截图超时（6000 ms），超时后助手会重启并回退。 */
const NATIVE_CAPTURE_TIMEOUT_MS = 4000;

/**
 * Windows 平台适配器：
 * - 输入事件：uiohook-napi（负载的钩子回调里只做入队，不做 IO）；
 * - 屏幕采集：UiaHelper 原生 GDI 直接写 PNG（快路径）；不可用时回退 Electron desktopCapturer；
 * - 窗口/控件：UiaHelper.exe（系统自带 .NET Framework 编译，无额外原生依赖）；
 * - 显示器信息：Electron screen。
 */
export class WindowsAdapter implements SystemAdapter {
  private readonly requireLocal = createRequire(__filename);
  private readonly uia: UiaClient;
  private uiohook: UiohookLike | null = null;
  private hookAttached = false;
  private hookRunning = false;
  private sink: InputSink | null = null;
  private downButton: 'left' | null = null;
  private startX = 0;
  private startY = 0;
  private lastX = 0;
  private lastY = 0;

  private readonly onMouseDown = (event: UiohookMouseEvent): void => {
    const at = Date.now();
    const startedAt = performance.now();
    try {
      const x = Math.round(event.x);
      const y = Math.round(event.y);
      // Windows 上 button=1 左键，button=2 右键；中键暂不记录。
      if (event.button === 1) {
        this.downButton = 'left';
        this.startX = x;
        this.startY = y;
        this.lastX = x;
        this.lastY = y;
        this.sink?.onMouseDown({ ts: at, x, y, button: 'left' });
      } else if (event.button === 2) {
        this.sink?.onMouseDown({ ts: at, x, y, button: 'right' });
      }
    } finally {
      const handlerMs = performance.now() - startedAt;
      perfRecorder.record({
        kind: 'mousedown',
        at,
        handlerMs,
        button: typeof event.button === 'number' ? event.button : undefined,
      });
    }
  };

  private readonly onMouseUp = (event: UiohookMouseEvent): void => {
    if (event.button !== 1 || this.downButton !== 'left') return;
    this.downButton = null;
    // 松开时使用窗口内记录的鼠标最后位置；钩子回调只做轻量字段读取与入队。
    this.sink?.onMouseUp({
      ts: Date.now(),
      x: Math.round(event.x || this.lastX),
      y: Math.round(event.y || this.lastY),
      startX: this.startX,
      startY: this.startY,
    });
  };

  private readonly onMouseMove = (event: UiohookMouseEvent): void => {
    if (!this.hookRunning) return;
    this.lastX = Math.round(event.x);
    this.lastY = Math.round(event.y);
  };

  private readonly onWheel = (event: UiohookWheelEvent): void => {
    const at = Date.now();
    const horizontal = event.direction === 4;
    const direction: 'up' | 'down' | 'left' | 'right' = horizontal
      ? event.rotation < 0
        ? 'left'
        : 'right'
      : event.rotation < 0
        ? 'up'
        : 'down';
    const amount = Math.max(1, Math.min(10, Math.round(Math.abs(event.rotation) / 120) || 1));
    try {
      this.sink?.onWheel({ ts: at, x: Math.round(event.x), y: Math.round(event.y), direction, amount });
    } catch {
      /* 入队回调异常不应影响系统钩子 */
    }
  };

  private readonly onKeyDown = (event: UiohookKeyboardEvent): void => {
    const at = Date.now();
    const startedAt = performance.now();
    try {
      this.sink?.onKeyDown({
        ts: at,
        keycode: event.keycode,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
      });
    } finally {
      const handlerMs = performance.now() - startedAt;
      perfRecorder.record({ kind: 'keydown', at, handlerMs, keycode: event.keycode });
    }
  };

  constructor(helperExePath: string) {
    this.uia = new UiaClient(helperExePath);
  }

  setInputSink(sink: InputSink): void {
    this.sink = sink;
  }

  private loadUiohook(): UiohookLike {
    if (this.uiohook) return this.uiohook;
    try {
      const loaded = this.requireLocal('uiohook-napi') as { uIOhook?: UiohookLike };
      if (!loaded.uIOhook) throw new Error('uiohook-napi 未导出 uIOhook');
      this.uiohook = loaded.uIOhook;
      return this.uiohook;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new AppError('REC_HOOK_FAILED', `全局输入钩子加载失败：${message}`, undefined, true);
    }
  }

  async start(): Promise<void> {
    if (!this.sink) throw new AppError('REC_HOOK_FAILED', '输入事件接收器尚未初始化。');
    const hook = this.loadUiohook();
    try {
      if (!this.hookAttached) {
        hook.on('mousedown', this.onMouseDown);
        hook.on('mouseup', this.onMouseUp);
        hook.on('mousemove', this.onMouseMove);
        hook.on('wheel', this.onWheel);
        hook.on('keydown', this.onKeyDown);
        this.hookAttached = true;
      }
      if (!this.hookRunning) {
        hook.start();
        this.hookRunning = true;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new AppError('REC_HOOK_FAILED', `全局输入钩子启动失败：${message}`, undefined, true);
    }
  }

  async stop(): Promise<void> {
    const hook = this.uiohook;
    if (!hook) return;
    // 先摘监听，再停止系统钩子：停止期间到达的残留事件不再进入录制队列。
    if (this.hookAttached) {
      try {
        hook.removeListener('mousedown', this.onMouseDown as (...args: never[]) => void);
        hook.removeListener('mouseup', this.onMouseUp as (...args: never[]) => void);
        hook.removeListener('mousemove', this.onMouseMove as (...args: never[]) => void);
        hook.removeListener('wheel', this.onWheel as (...args: never[]) => void);
        hook.removeListener('keydown', this.onKeyDown as (...args: never[]) => void);
      } catch {
        /* 忽略 */
      }
      this.hookAttached = false;
    }
    if (this.hookRunning) {
      this.hookRunning = false;
      try {
        hook.stop();
      } catch {
        /* 停止失败不阻断会话收尾 */
      }
    }
  }

  async getDisplays(): Promise<DisplaySnapshot[]> {
    const displays = screen.getAllDisplays();
    const primaryId = screen.getPrimaryDisplay().id;
    return displays.map((display) => ({
      id: display.id,
      bounds: {
        x: Math.round(display.bounds.x),
        y: Math.round(display.bounds.y),
        width: Math.round(display.bounds.width),
        height: Math.round(display.bounds.height),
      },
      scaleFactor: display.scaleFactor,
      physical: {
        x: Math.round(display.bounds.x * display.scaleFactor),
        y: Math.round(display.bounds.y * display.scaleFactor),
        width: Math.round(display.bounds.width * display.scaleFactor),
        height: Math.round(display.bounds.height * display.scaleFactor),
      },
      primary: display.id === primaryId,
    }));
  }

  private async queryHelper(
    cmd: 'focus' | 'elementAt',
    args: Record<string, number> = {},
  ): Promise<FocusInfo | null> {
    const data = await this.uia.request(cmd, args);
    return toFocusInfo(data);
  }

  async getFocus(): Promise<FocusInfo | null> {
    return this.queryHelper('focus');
  }

  async getElementAt(x: number, y: number): Promise<FocusInfo | null> {
    return this.queryHelper('elementAt', { x, y });
  }

  async capture(display: DisplaySnapshot): Promise<{ png: Buffer; width: number; height: number }> {
    const longest = Math.max(display.physical.width, display.physical.height);
    const scale = longest > 0 ? Math.min(1, 4096 / longest) : 1;
    const requestedWidth = Math.max(1, Math.round(display.physical.width * scale));
    const requestedHeight = Math.max(1, Math.round(display.physical.height * scale));
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: requestedWidth, height: requestedHeight },
      fetchWindowIcons: false,
    });
    if (sources.length === 0) throw new Error('没有可用的屏幕采集源');
    const byDisplay = sources.find((source) => source.display_id === String(display.id));
    const source =
      byDisplay ??
      (display.primary ? sources[0] : undefined) ??
      (sources.length === 1 ? sources[0] : undefined);
    if (!source) throw new Error('未找到与目标显示器匹配的采集源');
    const png = source.thumbnail.toPNG();
    const size = pngSize(png);
    if (!size) throw new Error('屏幕采集返回了空的图像数据');
    return { png, width: size.width, height: size.height };
  }

  async captureToFile(display: DisplaySnapshot, absPath: string): Promise<{ width: number; height: number }> {
    // 快路径：UiaHelper 内 CopyFromScreen + Bitmap.Save(PNG) 约 90 ms，远快于 desktopCapturer.toPNG。
    const physical = display.physical;
    if (physical.width > 0 && physical.height > 0) {
      const size = nativeCaptureSize(
        await this.uia.request(
          'capture',
          { path: absPath, x: physical.x, y: physical.y, width: physical.width, height: physical.height },
          NATIVE_CAPTURE_TIMEOUT_MS,
        ),
      );
      if (size) return size;
    }
    // 慢路径：仅当原生助手不可用/写文件失败时回退，保证录制仍能继续。
    const image = await this.capture(display);
    writeFileSync(absPath, image.png);
    return { width: image.width, height: image.height };
  }

  dispose(): void {
    this.uia.dispose();
    if (this.uiohook && this.hookRunning) {
      try {
        this.uiohook.stop();
      } catch {
        /* 忽略 */
      }
      this.hookRunning = false;
    }
  }
}
