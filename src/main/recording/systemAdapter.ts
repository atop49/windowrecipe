import type { DisplaySnapshot } from '../../shared/rules/coords';
import type { WindowInfo } from '../../shared/schemas/context';

/** 矩形一律为物理像素（屏幕坐标系），与 ClickInfo.x/y 同一参照。 */
export interface PhysicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HelperWindow extends WindowInfo {
  rectPhysical: PhysicalRect | null;
}

export interface HelperElement {
  name: string | null;
  controlType: string | null;
  automationId: string | null;
  isPassword: boolean | null;
  isEditable: boolean;
  valueSupported: boolean;
  value: string | null;
  rectPhysical: PhysicalRect | null;
}

export interface FocusInfo {
  window: HelperWindow | null;
  element: HelperElement | null;
}

export interface CapturedImage {
  png: Buffer;
  width: number;
  height: number;
}

/**
 * 录制控制器只依赖这个接口。生产实现是 WindowsAdapter（uiohook + 桌面助手 + desktopCapturer），
 * 测试实现是可控的 FakeAdapter。平台差异止步于此。
 */
export interface SystemAdapter {
  /** 启动全局输入钩子；失败时抛错，由控制器降级为手动模式。 */
  start(): Promise<void>;
  stop(): Promise<void>;
  getDisplays(): Promise<DisplaySnapshot[]>;
  /** 当前前台窗口与焦点控件。 */
  getFocus(displays: DisplaySnapshot[]): Promise<FocusInfo | null>;
  /** 指定物理屏幕坐标处的窗口与控件。 */
  getElementAt(x: number, y: number, displays: DisplaySnapshot[]): Promise<FocusInfo | null>;
  /** 截取指定显示器，返回原始分辨率 PNG。 */
  capture(display: DisplaySnapshot): Promise<CapturedImage>;
  /**
   * 可选快路径：由适配器把原生截图直接编码写入 absPath，避免把整张 PNG 经 IPC/内存中转。
   * 返回实际写入的图像尺寸；平台不提供时控制器回退到 capture()+writeFileSync。
   */
  captureToFile?(display: DisplaySnapshot, absPath: string): Promise<{ width: number; height: number }>;
}

/** 只保留可入库的窗口字段，丢掉 helper 专用的 rectPhysical。 */
export function toContextWindow(window: HelperWindow | null | undefined): WindowInfo | null {
  if (!window) return null;
  return {
    handle: window.handle,
    title: window.title,
    processName: window.processName,
    ...(window.appName ? { appName: window.appName } : {}),
    ...(window.processId !== undefined ? { processId: window.processId } : {}),
  };
}

export function rectCenter(rect: PhysicalRect | null | undefined): { x: number; y: number } | null {
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
}
