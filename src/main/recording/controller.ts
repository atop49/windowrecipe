import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  AFTER_FRAME_MAX_WAIT_MS,
  AFTER_FRAME_PROBE_INTERVAL_MS,
  DRAG_MIN_DIP,
  EVENT_QUEUE_LIMIT,
  INPUT_SEGMENT_IDLE_MS,
  KEY_SEGMENT_IDLE_MS,
  KEY_SEGMENT_MAX_KEYS,
  MAX_INPUT_VALUE_CHARS,
  MAX_STEP_TITLE,
  MAX_TUTORIAL_TITLE,
  SCROLL_IDLE_MS,
  SCREENSHOT_MAX_ATTEMPTS,
  SCREENSHOT_SETTLE_MS,
  SCREENSHOT_TIMEOUT_MS,
  UIA_QUERY_TIMEOUT_MS,
  WINDOW_SWITCH_DWELL_MS,
  WINDOW_SWITCH_POLL_MS,
} from '../../shared/constants';
import { AppError } from '../../shared/errors';
import { emptyAnnotation, type AnnotationJson } from '../../shared/schemas/annotation';
import { windowKeyOf, type StepContext, type WindowInfo } from '../../shared/schemas/context';
import { buildStep, type ActionType, type Step } from '../../shared/schemas/step';
import { tutorialSchema } from '../../shared/schemas/tutorial';
import { makePlainDoc, richTextToPlain, truncateForDisplay } from '../../shared/richText/plain';
import { findDisplayAtPhysicalPoint, type DisplaySnapshot } from '../../shared/rules/coords';
import {
  canAttachInputToClick,
  canUseAsciiFallback,
  summarizeInput,
  type InputFocusMeta,
  type InputSummary,
} from '../../shared/rules/input';
import { canMergeClick, type ClickInfo } from '../../shared/rules/merge';
import { buildAutoMaskShape, withLockedMask } from '../../shared/rules/passwordMask';
import { buildStepTemplate } from '../../shared/rules/templates';
import type { RecordingState } from '../../shared/types';
import type { SessionRepository } from '../db/sessionRepository';
import { newId } from '../db/ids';
import type { StepRepository } from '../db/stepRepository';
import type { TutorialRepository } from '../db/tutorialRepository';
import type { DataPaths } from '../paths';
import {
  comboFromKeyEvent,
  isModifierKeycode,
  isPrintableKeycode,
  isSegmentTerminator,
  keyLabel,
  printableChar,
} from './keys';
import {
  rectCenter,
  toContextWindow,
  type CapturedImage,
  type HelperElement,
  type HelperWindow,
  type PhysicalRect,
  type SystemAdapter,
} from './systemAdapter';

export interface ClickEvent {
  ts: number;
  /** 物理屏幕像素 */
  x: number;
  y: number;
}

export interface KeyDownEvent {
  ts: number;
  keycode: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export type CaptureMode = 'detailed' | 'brief';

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

export interface RecordingControllerOptions {
  adapter: SystemAdapter;
  paths: DataPaths;
  tutorials: TutorialRepository;
  steps: StepRepository;
  sessions: SessionRepository;
  now?: () => number;
  onStateChange?: (state: RecordingState) => void;
  /** 由主进程传入当前注册成功的全局热键（规范组合键），这些事件不记为普通快捷键步骤。 */
  ignoredShortcuts?: Iterable<string>;
  /** 本应用进程 id：用于忽略自身窗口（主窗、HUD、烘焙窗口）上的输入。 */
  ownProcessId?: number;
  captureMode?: CaptureMode;
}

interface PendingClick {
  token: number;
  stepId: string;
  actionType: 'click' | 'right_click';
  anchor: { x: number; y: number };
  lastClick: ClickInfo;
  count: number;
  targetLabel: string | null;
  window: HelperWindow | null;
  contextWindow: WindowInfo | null;
  windowKey: string;
  display: DisplaySnapshot;
  element: HelperElement | null;
  targetKind: string | null;
  previousWindowTitle: string | null;
  hasSensitiveInput: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

interface RecentClick {
  stepId: string;
  lastClick: ClickInfo;
  windowKey: string;
  clickCount: number;
  display: DisplaySnapshot;
  targetLabel: string | null;
  window: HelperWindow | null;
  contextWindow: WindowInfo | null;
  element: HelperElement | null;
  hasSensitiveInput: boolean;
  inputAttached: boolean;
  hasInterveningOperation: boolean;
}

interface InputSegment {
  token: number;
  stepId: string;
  startedAt: number;
  lastTs: number;
  count: number;
  meta: InputFocusMeta;
  window: HelperWindow | null;
  contextWindow: WindowInfo | null;
  windowKey: string;
  targetLabel: string | null;
  display: DisplaySnapshot | null;
  element: HelperElement | null;
  asciiBuffer: string;
  collectAscii: boolean;
  attachStepId: string | null;
  previousWindowTitle: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

interface ScrollSegment {
  token: number;
  firstTs: number;
  lastTs: number;
  x: number;
  y: number;
  direction: 'up' | 'down' | 'left' | 'right';
  steps: number;
  totalDelta: number;
  display: DisplaySnapshot;
  window: HelperWindow | null;
  contextWindow: WindowInfo | null;
  windowKey: string;
  element: HelperElement | null;
  target: string | null;
  targetKind: string | null;
  previousWindowTitle: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

interface KeySegment {
  token: number;
  keys: string[];
  count: number;
  firstTs: number;
  lastTs: number;
  window: HelperWindow | null;
  contextWindow: WindowInfo | null;
  windowKey: string;
  display: DisplaySnapshot | null;
  element: HelperElement | null;
  previousWindowTitle: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

interface PreShotFile {
  absPath: string;
  relPath: string;
  width: number;
  height: number;
}

interface PreShot {
  at: number;
  promise: Promise<PreShotFile | null>;
}

interface ShotResult {
  screenshotPath: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  annotation: AnnotationJson;
  screenshotError: string | null;
  maskFallback: boolean;
}

interface QueueTask {
  kind: 'event' | 'control';
  run: () => Promise<unknown>;
  resolve?: (value: unknown) => void;
  reject?: (reason: unknown) => void;
}

const NO_DISPLAY_MESSAGE = '未检测到可用显示器';
const MAX_CAPTURE_ERROR_LENGTH = 200;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatLocalStamp(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function labelOf(element: HelperElement | null | undefined): string | null {
  const label = element?.name?.trim() || element?.automationId?.trim() || '';
  return label ? label.slice(0, 200) : null;
}

/**
 * 录制控制器（§5.1）：把全局输入事件、桌面助手与截图能力编排成步骤。
 * 所有事件与状态切换都进入同一条串行队列；钩子回调本身不做任何 IO，保证输入钩子尽快返回。
 */
export class RecordingController {
  private readonly adapter: SystemAdapter;
  private readonly paths: DataPaths;
  private readonly tutorials: TutorialRepository;
  private readonly steps: StepRepository;
  private readonly sessions: SessionRepository;
  private readonly now: () => number;
  private readonly onStateChange?: (state: RecordingState) => void;
  private ignoredShortcuts: Set<string>;
  private captureMode: CaptureMode;
  private captureBeforeFrame = true;
  private readonly ownProcessId: number | undefined;
  private ownRects: PhysicalRect[] = [];
  private ignoreLeftUntilUp = false;

  private phase: RecordingState['status'] = 'idle';
  private sessionId: string | null = null;
  private tutorialId: string | null = null;
  private startedAt = 0;
  private pausedAt: number | null = null;
  private pausedTotal = 0;
  private stepCount = 0;
  private manualMode = false;
  private warning: string | null = null;
  private lastFinishedTutorialId: string | null = null;
  private displays: DisplaySnapshot[] = [];
  private currentWindowKey: string | null = null;
  private currentWindowTitle: string | null = null;
  private pendingClick: PendingClick | null = null;
  private recentClick: RecentClick | null = null;
  private segment: InputSegment | null = null;
  private scrollSegment: ScrollSegment | null = null;
  private keySegment: KeySegment | null = null;
  private preShots: PreShot[] = [];
  private scrollToken = 0;
  private keyToken = 0;
  private preShotToken = 0;
  private windowPollTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingWindowSwitch: { key: string; since: number } | null = null;
  private clickToken = 0;
  private segmentToken = 0;
  private actionCount = 0;
  private queue: QueueTask[] = [];
  private queueRunning = false;
  private eventTaskCount = 0;

  constructor(options: RecordingControllerOptions) {
    this.adapter = options.adapter;
    this.paths = options.paths;
    this.tutorials = options.tutorials;
    this.steps = options.steps;
    this.sessions = options.sessions;
    this.now = options.now ?? Date.now;
    this.onStateChange = options.onStateChange;
    this.ignoredShortcuts = new Set([...(options.ignoredShortcuts ?? [])].map((item) => item.toUpperCase()));
    this.ownProcessId = options.ownProcessId;
    this.captureMode = options.captureMode ?? 'detailed';
  }

  setCaptureMode(mode: CaptureMode): void {
    this.captureMode = mode;
    if (mode === 'brief') {
      this.pendingWindowSwitch = null;
      if (this.windowPollTimer) clearTimeout(this.windowPollTimer);
      this.windowPollTimer = null;
    } else if (this.phase === 'recording') {
      this.scheduleWindowPoll();
    }
  }

  getCaptureMode(): CaptureMode {
    return this.captureMode;
  }

  setCaptureBeforeFrame(enabled: boolean): void {
    this.captureBeforeFrame = enabled;
  }

  /** 主进程在窗口移动/缩放/显隐、HUD 展开收起时上报自有窗口矩形（物理像素），用于源头过滤自有点击。 */
  setOwnWindowRects(rects: PhysicalRect[]): void {
    this.ownRects = rects;
  }

  /** 主进程在热键注册结果变化时调用；避免把开始/暂停/停止热键本身记成快捷键步骤。 */
  setIgnoredShortcuts(combos: Iterable<string>): void {
    this.ignoredShortcuts = new Set([...combos].map((item) => item.toUpperCase()));
  }

  // ───────────────────────── 对外控制 API（全部串行执行） ─────────────────────────

  getState(): RecordingState {
    return this.buildState();
  }

  start(): Promise<RecordingState> {
    return this.enqueueControl(() => this.handleStart());
  }

  pause(): Promise<RecordingState> {
    return this.enqueueControl(() => this.handlePause());
  }

  resume(): Promise<RecordingState> {
    return this.enqueueControl(() => this.handleResume());
  }

  stop(): Promise<RecordingState> {
    return this.enqueueControl(() => this.handleStop());
  }

  addManualStep(input: { title?: string } = {}): Promise<Step> {
    return this.enqueueControl(() => this.handleManualStep(input));
  }

  // ───────────────────────── 钩子入口（只入队，不做 IO） ─────────────────────────

  handleClick(event: ClickEvent): void {
    if (this.phase !== 'recording') return;
    this.enqueueEvent(() => this.processClick(event));
  }

  /** 鼠标按下：只做自有点击过滤与“操作前画面”预取，真正的点击判定推迟到鼠标松开。 */
  handleMouseDown(event: PointerDownEvent): void {
    if (this.phase !== 'recording') return;
    if (this.isOwnPoint(event.x, event.y)) {
      if (event.button === 'left') this.ignoreLeftUntilUp = true;
      return;
    }
    if (event.button === 'left') {
      this.ignoreLeftUntilUp = false;
      const display = findDisplayAtPhysicalPoint(this.displays, event.x, event.y);
      if (display) this.queuePreShot(display, event.ts);
      return;
    }
    if (this.captureMode === 'brief') return;
    const display = findDisplayAtPhysicalPoint(this.displays, event.x, event.y);
    if (display) this.queuePreShot(display, event.ts);
    this.enqueueEvent(() => this.processRightClick(event));
  }

  /** 鼠标松开（左键）：按 DIP 位移区分拖拽与点击；两者都只入队，不做 IO。 */
  handleMouseUp(event: PointerUpEvent): void {
    if (this.phase !== 'recording') return;
    if (this.ignoreLeftUntilUp) {
      this.ignoreLeftUntilUp = false;
      return;
    }
    if (this.isOwnPoint(event.x, event.y) || this.isOwnPoint(event.startX, event.startY)) return;
    const display =
      findDisplayAtPhysicalPoint(this.displays, event.startX, event.startY) ??
      findDisplayAtPhysicalPoint(this.displays, event.x, event.y);
    if (!display) return;
    const distanceDip =
      Math.hypot(event.x - event.startX, event.y - event.startY) / Math.max(1, display.scaleFactor);
    if (this.captureMode === 'detailed' && distanceDip >= DRAG_MIN_DIP) {
      this.enqueueEvent(() => this.processDrag(event, display, distanceDip));
    } else {
      this.enqueueEvent(() => this.processClick({ ts: event.ts, x: event.startX, y: event.startY }));
    }
  }

  /** 滚轮：详细模式下同窗同向连续滚动合并为一个“滚动”步骤。 */
  handleWheel(event: WheelEvent): void {
    if (this.phase !== 'recording' || this.captureMode === 'brief') return;
    if (this.isOwnPoint(event.x, event.y)) return;
    const display = findDisplayAtPhysicalPoint(this.displays, event.x, event.y);
    if (!display) return;
    if (!this.scrollSegment && this.preShots.length === 0) this.queuePreShot(display, event.ts);
    this.enqueueEvent(() => this.processWheel(event, display));
  }

  handleKeyDown(event: KeyDownEvent): void {
    if (this.phase !== 'recording') return;
    this.enqueueEvent(() => this.processKeyDown(event));
  }

  private isOwnPoint(x: number, y: number): boolean {
    return this.ownRects.some(
      (rect) => x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height,
    );
  }

  private isOwnWindow(window: HelperWindow | null): boolean {
    if (!window) return false;
    if (
      this.ownProcessId !== undefined &&
      window.processId !== undefined &&
      window.processId === this.ownProcessId
    )
      return true;
    return (window.processName || '').toLowerCase().includes('uiahelper');
  }

  // ───────────────────────── 队列 ─────────────────────────

  private enqueueControl<T>(run: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        kind: 'control',
        run,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      void this.drainQueue();
    });
  }

  private enqueueEvent(run: () => Promise<void>): void {
    if (this.eventTaskCount >= EVENT_QUEUE_LIMIT) {
      const index = this.queue.findIndex((task) => task.kind === 'event');
      if (index >= 0) {
        this.queue.splice(index, 1);
        this.eventTaskCount -= 1;
      }
      this.warning = `事件到达过快，部分操作未能记录（队列上限 ${EVENT_QUEUE_LIMIT}），请放慢操作或分批录制。`;
      this.emitState();
    }
    this.eventTaskCount += 1;
    this.queue.push({
      kind: 'event',
      run: async () => {
        try {
          await run();
        } catch (error) {
          this.reportEventError(error);
        }
      },
    });
    void this.drainQueue();
  }

  private async drainQueue(): Promise<void> {
    if (this.queueRunning) return;
    this.queueRunning = true;
    try {
      while (this.queue.length > 0) {
        const task = this.queue.shift();
        if (!task) break;
        if (task.kind === 'event') this.eventTaskCount -= 1;
        try {
          const value = await task.run();
          task.resolve?.(value);
        } catch (error) {
          if (task.kind === 'event') this.reportEventError(error);
          else task.reject?.(error);
        }
      }
    } finally {
      this.queueRunning = false;
    }
  }

  private reportEventError(error: unknown): void {
    if (this.phase === 'idle') return;
    this.warning = `录制事件处理失败：${messageOf(error).slice(0, 160)}`;
    this.emitState();
  }

  // ───────────────────────── 生命周期 ─────────────────────────

  private async handleStart(): Promise<RecordingState> {
    if (this.phase !== 'idle') {
      throw new AppError('REC_ALREADY_ACTIVE', '已有录制正在进行，请先停止当前录制。');
    }
    let displays: DisplaySnapshot[];
    try {
      displays = await this.adapter.getDisplays();
    } catch (error) {
      throw new AppError(
        'VALIDATION_FAILED',
        `无法读取显示器信息，录制未开始：${messageOf(error)}`,
        undefined,
        true,
      );
    }
    if (displays.length === 0)
      throw new AppError('VALIDATION_FAILED', '未检测到显示器，录制未开始。', undefined, true);

    const now = this.now();
    const tutorialId = newId('tut');
    const sessionId = newId('ses');
    const tutorial = tutorialSchema.parse({
      id: tutorialId,
      title: truncateForDisplay(`录制教程 · ${formatLocalStamp(now)}`, MAX_TUTORIAL_TITLE),
      titleSource: 'template',
      summary: '',
      summarySource: 'template',
      createdAt: now,
      updatedAt: now,
      lastExportAt: null,
      deletedAt: null,
      isSample: false,
    });
    this.tutorials.insert(tutorial);
    this.sessions.insert({ id: sessionId, tutorialId, status: 'recording', startedAt: now, meta: {} });

    let manualMode = false;
    let warning: string | null = null;
    try {
      await this.adapter.start();
    } catch (error) {
      manualMode = true;
      warning = `全局输入钩子启动失败，已切换为手动补步模式：${messageOf(error).slice(0, 120)}`;
    }

    this.phase = 'recording';
    this.sessionId = sessionId;
    this.tutorialId = tutorialId;
    this.startedAt = now;
    this.pausedAt = null;
    this.pausedTotal = 0;
    this.stepCount = 0;
    this.actionCount = 0;
    this.manualMode = manualMode;
    this.warning = warning;
    this.lastFinishedTutorialId = null;
    this.displays = displays;
    this.currentWindowKey = null;
    this.currentWindowTitle = null;
    this.pendingClick = null;
    this.recentClick = null;
    this.segment = null;
    this.scrollSegment = null;
    this.keySegment = null;
    this.pendingWindowSwitch = null;
    this.ignoreLeftUntilUp = false;
    this.discardPreShots();

    // 预取当前前台窗口，避免录制开始后的第一次普通点击被误判为“窗口切换”。
    const focus = await this.uiCall(this.adapter.getFocus(this.displays));
    const startWindow = focus?.window ?? null;
    if (startWindow && !this.isOwnWindow(startWindow)) {
      this.currentWindowKey = windowKeyOf(toContextWindow(startWindow));
      this.currentWindowTitle = startWindow.title?.trim() || null;
    }
    this.scheduleWindowPoll();
    this.emitState();
    return this.buildState();
  }

  private async handlePause(): Promise<RecordingState> {
    if (this.phase !== 'recording') {
      throw new AppError(
        'REC_NOT_ACTIVE',
        this.phase === 'paused' ? '录制已经处于暂停状态。' : '当前没有进行中的录制，无法暂停。',
      );
    }
    await this.flushPendingClick();
    await this.flushInputSegment();
    await this.flushScrollSegment();
    await this.flushKeySegment();
    this.phase = 'paused';
    this.pausedAt = this.now();
    this.recentClick = null;
    this.pendingWindowSwitch = null;
    this.stopWindowPoll();
    this.discardPreShots();
    this.emitState();
    return this.buildState();
  }

  private async handleResume(): Promise<RecordingState> {
    if (this.phase !== 'paused') {
      throw new AppError('REC_NOT_ACTIVE', '当前没有已暂停的录制。');
    }
    const now = this.now();
    if (this.pausedAt !== null) this.pausedTotal += Math.max(0, now - this.pausedAt);
    this.pausedAt = null;
    this.phase = 'recording';
    this.recentClick = null;
    this.pendingWindowSwitch = null;
    this.ignoreLeftUntilUp = false;
    const focus = await this.uiCall(this.adapter.getFocus(this.displays));
    const win = focus?.window ?? null;
    if (win && !this.isOwnWindow(win)) {
      this.currentWindowKey = windowKeyOf(toContextWindow(win));
      this.currentWindowTitle = win.title?.trim() || null;
    }
    this.scheduleWindowPoll();
    this.emitState();
    return this.buildState();
  }

  private async handleStop(): Promise<RecordingState> {
    if (this.phase === 'idle' || this.phase === 'stopping' || !this.sessionId || !this.tutorialId) {
      throw new AppError('REC_NOT_ACTIVE', '当前没有进行中的录制，无法停止。');
    }
    const sessionId = this.sessionId;
    const tutorialId = this.tutorialId;
    const wasManual = this.manualMode;

    // 先落盘尚未提交的点击与输入，再进入 stopping，保证它们也写入本教程。
    await this.flushPendingClick();
    await this.flushInputSegment();
    await this.flushScrollSegment();
    await this.flushKeySegment();
    this.phase = 'stopping';
    this.clearAllTimers();
    this.stopWindowPoll();
    this.discardPreShots();
    this.emitState();

    let stopWarning: string | null = null;
    try {
      await this.adapter.stop();
    } catch (error) {
      stopWarning = `输入钩子停止时出现异常（不影响已保存步骤）：${messageOf(error).slice(0, 100)}`;
    }

    const endedAt = this.now();
    const elapsed = this.computeElapsed(endedAt);
    try {
      this.sessions.finish({
        id: sessionId,
        status: 'stopped',
        endedAt,
        durationMs: elapsed,
        eventCount: this.actionCount,
        meta: {
          stepCount: this.stepCount,
          manualMode: wasManual,
          ...(stopWarning ? { stopWarning } : {}),
        },
      });
    } catch (error) {
      this.phase = 'idle';
      this.warning = `保存录制会话失败：${messageOf(error).slice(0, 160)}`;
      this.emitState();
      throw new AppError('DB_WRITE_FAILED', this.warning, undefined, true);
    }

    this.phase = 'idle';
    this.sessionId = null;
    this.tutorialId = null;
    this.startedAt = 0;
    this.pausedAt = null;
    this.pausedTotal = 0;
    this.stepCount = 0;
    this.manualMode = false;
    this.warning = null;
    this.recentClick = null;
    this.currentWindowKey = null;
    this.currentWindowTitle = null;
    this.pendingWindowSwitch = null;
    this.ignoreLeftUntilUp = false;
    this.lastFinishedTutorialId = tutorialId;
    this.emitState();
    return this.buildState();
  }

  private async handleManualStep(input: { title?: string }): Promise<Step> {
    if (this.phase !== 'recording' && this.phase !== 'paused') {
      throw new AppError('REC_NOT_ACTIVE', '当前没有进行中的录制，无法补录步骤。');
    }
    await this.flushPendingClick();
    await this.flushInputSegment();
    await this.flushScrollSegment();
    await this.flushKeySegment();

    const focus = await this.uiCall(this.adapter.getFocus(this.displays));
    const win = focus?.window ?? null;
    const ctxWindow = toContextWindow(win);
    const display = this.displayForWindow(win);
    const title = input.title?.trim() ? truncateForDisplay(input.title.trim(), MAX_STEP_TITLE) : '手动补录';
    const stepId = newId('stp');
    const shot = await this.takeScreenshot(display, stepId, focus?.element ?? null);
    const template = buildStepTemplate({
      actionType: 'manual',
      manualTitle: title,
      windowTitle: win?.title || undefined,
    });
    const context: StepContext = {
      target: null,
      manual: true,
      window: ctxWindow,
      windowKey: win ? windowKeyOf(toContextWindow(win)) : null,
      displayId: display?.id ?? null,
      anchor: rectCenter(win?.rectPhysical),
    };
    const step = this.persistStep(stepId, 'manual', template, context, shot);
    this.actionCount += 1;
    this.recentClick = null;
    return step;
  }

  // ───────────────────────── 点击与合并 ─────────────────────────

  private async processClick(event: ClickEvent): Promise<void> {
    if (this.phase !== 'recording') return;
    if (this.keySegment) await this.flushKeySegment();
    if (this.scrollSegment) await this.flushScrollSegment();
    if (this.segment) await this.flushInputSegment();
    if (this.pendingClick && this.pendingClick.actionType !== 'click') await this.flushPendingClick();

    const display = findDisplayAtPhysicalPoint(this.displays, event.x, event.y);
    if (!display) {
      this.warning = '点击位置不在任何显示器范围内，该次点击未记录。';
      this.emitState();
      return;
    }

    const located = await this.uiCall(this.adapter.getElementAt(event.x, event.y, this.displays));
    const win = located?.window ?? null;
    const element = located?.element ?? null;
    const ctxWindow = toContextWindow(win);
    const windowKey = win ? windowKeyOf(ctxWindow) : 'window:unknown';

    // 由点击引发的窗口变化不单独成步，而是记为本次点击的上下文（“切换到…后，点击…”）；
    // 只有持续停留且没有点击/输入/按键伴随的独立切窗才由轮询生成 window_switch 步骤。
    const previousWindowTitle =
      win && this.currentWindowKey !== null && windowKey !== this.currentWindowKey
        ? this.currentWindowTitle
        : null;
    if (win && !this.isOwnWindow(win)) {
      this.currentWindowKey = windowKey;
      this.currentWindowTitle = win.title?.trim() || null;
      this.pendingWindowSwitch = null;
    }

    const targetLabel = labelOf(element);
    const targetKind = element?.controlType?.trim() || null;
    const click: ClickInfo = {
      ts: event.ts,
      x: event.x,
      y: event.y,
      displayId: display.id,
      scaleFactor: display.scaleFactor,
      windowKey,
      targetLabel,
      isSensitive: element?.isPassword === true,
    };

    // 1) 尚未提交的待定点击：可以继续并入同一待定步骤，或先提交再比较后续步骤。
    if (this.pendingClick) {
      const pending = this.pendingClick;
      const decision = canMergeClick(
        {
          actionType: 'click',
          lastClick: pending.lastClick,
          hasInterveningOperation: false,
          hasSensitiveInput: pending.hasSensitiveInput,
        },
        click,
      );
      if (decision.merge) {
        pending.count += 1;
        pending.lastClick = click;
        pending.targetLabel = pending.targetLabel ?? targetLabel;
        pending.targetKind = pending.targetKind ?? targetKind;
        pending.hasSensitiveInput = pending.hasSensitiveInput || click.isSensitive === true;
        this.schedulePendingClickCommit(pending);
        this.actionCount += 1;
        // 这一次点击已并入上一步，其“操作前画面”不单独成步。
        this.discardPreShotFor(event.ts);
        return;
      }
      await this.flushPendingClick();
    }

    // 2) 已提交的最近点击：1.2 秒内同窗口、同区域、同目标的连续点击直接更新该步骤。
    if (this.recentClick) {
      const recent = this.recentClick;
      const merged = await this.tryMergeIntoRecent(recent, click, display);
      if (merged) {
        this.actionCount += 1;
        this.discardPreShotFor(event.ts);
        return;
      }
      this.recentClick = null;
    }

    // 3) 新开一个待定点击；300 ms 内的后续合并、取消定时器后重新计时。
    const stepId = newId('stp');
    const pending: PendingClick = {
      token: this.clickToken + 1,
      stepId,
      actionType: 'click',
      anchor: { x: event.x, y: event.y },
      lastClick: click,
      count: 1,
      targetLabel,
      window: win,
      contextWindow: ctxWindow,
      windowKey,
      display,
      element,
      targetKind,
      previousWindowTitle,
      hasSensitiveInput: click.isSensitive === true,
      timer: null,
    };
    this.clickToken = pending.token;
    this.pendingClick = pending;
    this.schedulePendingClickCommit(pending);
    this.actionCount += 1;
  }

  private async processRightClick(event: PointerDownEvent): Promise<void> {
    if (this.phase !== 'recording') return;
    if (this.keySegment) await this.flushKeySegment();
    if (this.scrollSegment) await this.flushScrollSegment();
    if (this.segment) await this.flushInputSegment();
    if (this.pendingClick) await this.flushPendingClick();

    const display = findDisplayAtPhysicalPoint(this.displays, event.x, event.y);
    if (!display) return;
    const located = await this.uiCall(this.adapter.getElementAt(event.x, event.y, this.displays));
    const win = located?.window ?? null;
    const element = located?.element ?? null;
    const ctxWindow = toContextWindow(win);
    const windowKey = win ? windowKeyOf(ctxWindow) : 'window:unknown';
    const previousWindowTitle =
      win && this.currentWindowKey !== null && windowKey !== this.currentWindowKey
        ? this.currentWindowTitle
        : null;
    if (win && !this.isOwnWindow(win)) {
      this.currentWindowKey = windowKey;
      this.currentWindowTitle = win.title?.trim() || null;
      this.pendingWindowSwitch = null;
    }
    const targetLabel = labelOf(element);
    const stepId = newId('stp');
    const pending: PendingClick = {
      token: this.clickToken + 1,
      stepId,
      actionType: 'right_click',
      anchor: { x: event.x, y: event.y },
      lastClick: {
        ts: event.ts,
        x: event.x,
        y: event.y,
        displayId: display.id,
        scaleFactor: display.scaleFactor,
        windowKey,
        targetLabel,
        isSensitive: element?.isPassword === true,
      },
      count: 1,
      targetLabel,
      window: win,
      contextWindow: ctxWindow,
      windowKey,
      display,
      element,
      targetKind: element?.controlType?.trim() || null,
      previousWindowTitle,
      hasSensitiveInput: element?.isPassword === true,
      timer: null,
    };
    this.clickToken = pending.token;
    this.pendingClick = pending;
    this.schedulePendingClickCommit(pending);
    this.actionCount += 1;
  }

  private schedulePendingClickCommit(pending: PendingClick): void {
    if (pending.timer) clearTimeout(pending.timer);
    const token = pending.token;
    pending.timer = setTimeout(() => {
      this.enqueueEvent(async () => {
        if (this.pendingClick?.token === token) await this.flushPendingClick();
      });
    }, SCREENSHOT_SETTLE_MS);
  }

  private async tryMergeIntoRecent(
    recent: RecentClick,
    click: ClickInfo,
    display: DisplaySnapshot,
  ): Promise<boolean> {
    if (recent.hasInterveningOperation || recent.inputAttached || recent.hasSensitiveInput) return false;
    const decision = canMergeClick(
      {
        actionType: 'click',
        lastClick: recent.lastClick,
        hasInterveningOperation: recent.hasInterveningOperation,
        hasSensitiveInput: recent.hasSensitiveInput,
      },
      click,
    );
    if (!decision.merge) return false;
    if (display.id !== recent.display.id) return false;

    const step = this.steps.get(recent.stepId);
    if (!step || step.deletedAt !== null || step.workflowState !== 'ai_draft') return false;
    const count = (step.context.clickCount ?? 1) + 1;
    const template = buildStepTemplate({
      actionType: 'click',
      target: step.context.target ?? undefined,
      windowTitle: step.context.window?.title || undefined,
      clickCount: count,
      targetKind: step.context.targetKind ?? undefined,
      previousWindowTitle: step.context.previousWindowTitle ?? undefined,
    });
    const richText = makePlainDoc(template.description);
    const now = this.now();
    const updated: Step = {
      ...step,
      title: truncateForDisplay(template.title, MAX_STEP_TITLE),
      richText,
      plainText: richTextToPlain(richText),
      revision: step.revision + 1,
      updatedAt: now,
      context: {
        ...step.context,
        clickCount: count,
        lastClickTs: Math.round(click.ts),
        lastClickX: click.x,
        lastClickY: click.y,
      },
    };
    this.steps.update(updated);
    this.tutorials.touch(step.tutorialId, now);
    recent.lastClick = click;
    recent.clickCount = count;
    if (!recent.targetLabel && click.targetLabel) recent.targetLabel = click.targetLabel;
    this.emitState();
    return true;
  }

  private async flushPendingClick(): Promise<void> {
    const pending = this.pendingClick;
    if (!pending) return;
    if (pending.timer) clearTimeout(pending.timer);
    this.pendingClick = null;
    if (!this.tutorialId || !this.sessionId) return;

    const shot = await this.takeScreenshot(pending.display, pending.stepId, pending.element);
    const before = await this.consumePreShot(pending.stepId, pending.lastClick.ts);
    const template = buildStepTemplate({
      actionType: pending.actionType,
      target: pending.targetLabel ?? undefined,
      windowTitle: pending.window?.title || undefined,
      ...(pending.actionType === 'click' ? { clickCount: pending.count } : {}),
      targetKind: pending.targetKind ?? undefined,
      previousWindowTitle: pending.previousWindowTitle ?? undefined,
    });
    const context: StepContext = {
      target: pending.targetLabel,
      ...(pending.actionType === 'click' ? { clickCount: pending.count } : {}),
      targetKind: pending.targetKind,
      previousWindowTitle: pending.previousWindowTitle,
      anchor: { x: pending.anchor.x, y: pending.anchor.y },
      displayId: pending.display.id,
      window: pending.contextWindow,
      windowKey: pending.windowKey,
      lastClickTs: Math.round(pending.lastClick.ts),
      lastClickX: pending.lastClick.x,
      lastClickY: pending.lastClick.y,
      ...before,
    };
    const step = this.persistStep(pending.stepId, pending.actionType, template, context, shot);
    if (pending.actionType !== 'click') {
      this.recentClick = null;
      return;
    }
    this.recentClick = {
      stepId: step.id,
      lastClick: pending.lastClick,
      windowKey: pending.windowKey,
      clickCount: pending.count,
      display: pending.display,
      targetLabel: pending.targetLabel,
      window: pending.window,
      contextWindow: pending.contextWindow,
      element: pending.element,
      hasSensitiveInput: pending.hasSensitiveInput,
      inputAttached: false,
      hasInterveningOperation: false,
    };
  }

  // ───────────────────────── 右键、拖拽、滚动、按键段 ─────────────────────────

  private async processDrag(
    event: PointerUpEvent,
    display: DisplaySnapshot,
    distanceDip: number,
  ): Promise<void> {
    if (this.phase !== 'recording') return;
    if (this.keySegment) await this.flushKeySegment();
    if (this.scrollSegment) await this.flushScrollSegment();
    if (this.segment) await this.flushInputSegment();
    if (this.pendingClick) await this.flushPendingClick();

    const located = await this.uiCall(this.adapter.getElementAt(event.startX, event.startY, this.displays));
    const win = located?.window ?? null;
    const element = located?.element ?? null;
    const ctxWindow = toContextWindow(win);
    const windowKey = win ? windowKeyOf(ctxWindow) : 'window:unknown';
    const previousWindowTitle =
      win && this.currentWindowKey !== null && windowKey !== this.currentWindowKey
        ? this.currentWindowTitle
        : null;
    if (win && !this.isOwnWindow(win)) {
      this.currentWindowKey = windowKey;
      this.currentWindowTitle = win.title?.trim() || null;
      this.pendingWindowSwitch = null;
    }
    const targetLabel = labelOf(element);
    const targetKind = element?.controlType?.trim() || null;
    const stepId = newId('stp');
    const shot = await this.takeScreenshot(display, stepId, element);
    const before = await this.consumePreShot(stepId, event.ts);
    const template = buildStepTemplate({
      actionType: 'drag',
      target: targetLabel ?? undefined,
      targetKind: targetKind ?? undefined,
      windowTitle: win?.title || undefined,
      previousWindowTitle: previousWindowTitle ?? undefined,
      dragDistanceDip: Math.round(distanceDip),
    });
    const context: StepContext = {
      target: targetLabel,
      targetKind,
      previousWindowTitle,
      dragFrom: { x: event.startX, y: event.startY },
      dragTo: { x: event.x, y: event.y },
      dragDistanceDip: Math.round(distanceDip),
      anchor: { x: event.startX, y: event.startY },
      displayId: display.id,
      window: ctxWindow,
      windowKey,
      ...before,
    };
    this.persistStep(stepId, 'drag', template, context, shot);
    this.recentClick = null;
    this.actionCount += 1;
  }

  private async processWheel(event: WheelEvent, display: DisplaySnapshot): Promise<void> {
    if (this.phase !== 'recording') return;
    if (this.captureMode === 'brief') return;
    if (this.pendingClick) await this.flushPendingClick();
    if (this.segment) await this.flushInputSegment();
    if (this.keySegment) await this.flushKeySegment();

    if (this.scrollSegment) {
      const current = this.scrollSegment;
      const continueMerge =
        current.direction === event.direction &&
        current.display.id === display.id &&
        current.lastTs + SCROLL_IDLE_MS >= event.ts;
      if (continueMerge) {
        current.steps += event.amount;
        current.totalDelta += event.amount * 40;
        current.lastTs = event.ts;
        current.x = event.x;
        current.y = event.y;
        this.scheduleScrollIdle(current);
        return;
      }
      await this.flushScrollSegment();
    }

    const located = await this.uiCall(this.adapter.getElementAt(event.x, event.y, this.displays));
    const win = located?.window ?? null;
    const element = located?.element ?? null;
    const ctxWindow = toContextWindow(win);
    const windowKey = win ? windowKeyOf(ctxWindow) : 'window:unknown';
    const previousWindowTitle =
      win && this.currentWindowKey !== null && windowKey !== this.currentWindowKey
        ? this.currentWindowTitle
        : null;
    if (win && !this.isOwnWindow(win)) {
      this.currentWindowKey = windowKey;
      this.currentWindowTitle = win.title?.trim() || null;
      this.pendingWindowSwitch = null;
    }
    const token = this.scrollToken + 1;
    this.scrollToken = token;
    const segment: ScrollSegment = {
      token,
      firstTs: event.ts,
      lastTs: event.ts,
      x: event.x,
      y: event.y,
      direction: event.direction,
      steps: event.amount,
      totalDelta: event.amount * 40,
      display,
      window: win,
      contextWindow: ctxWindow,
      windowKey,
      element,
      target: labelOf(element),
      targetKind: element?.controlType?.trim() || null,
      previousWindowTitle,
      timer: null,
    };
    this.scrollSegment = segment;
    this.scheduleScrollIdle(segment);
  }

  private scheduleScrollIdle(segment: ScrollSegment): void {
    if (segment.timer) clearTimeout(segment.timer);
    const token = segment.token;
    segment.timer = setTimeout(() => {
      this.enqueueEvent(async () => {
        if (this.scrollSegment?.token === token) await this.flushScrollSegment();
      });
    }, SCROLL_IDLE_MS);
  }

  private async flushScrollSegment(): Promise<void> {
    const segment = this.scrollSegment;
    if (!segment) return;
    if (segment.timer) clearTimeout(segment.timer);
    this.scrollSegment = null;
    if (!this.tutorialId) return;

    const stepId = newId('stp');
    const shot = await this.takeScreenshot(segment.display, stepId, segment.element);
    const before = await this.consumePreShot(stepId, segment.lastTs);
    const template = buildStepTemplate({
      actionType: 'scroll',
      target: segment.target ?? undefined,
      targetKind: segment.targetKind ?? undefined,
      windowTitle: segment.window?.title || undefined,
      previousWindowTitle: segment.previousWindowTitle ?? undefined,
      scrollDirection: segment.direction,
      scrollSteps: segment.steps,
    });
    const context: StepContext = {
      target: segment.target,
      targetKind: segment.targetKind,
      previousWindowTitle: segment.previousWindowTitle,
      anchor: { x: segment.x, y: segment.y },
      scrollDirection: segment.direction,
      scrollSteps: segment.steps,
      scrollDelta: segment.totalDelta,
      displayId: segment.display.id,
      window: segment.contextWindow,
      windowKey: segment.windowKey,
      ...before,
    };
    this.persistStep(stepId, 'scroll', template, context, shot);
    this.recentClick = null;
    this.actionCount += 1;
  }

  private async processStandaloneKey(event: KeyDownEvent): Promise<void> {
    if (this.phase !== 'recording') return;
    const name = keyLabel(event.keycode) ?? `按键#${event.keycode}`;
    if (this.keySegment) {
      const current = this.keySegment;
      if (
        current.count < KEY_SEGMENT_MAX_KEYS &&
        current.lastTs + KEY_SEGMENT_IDLE_MS >= event.ts &&
        this.currentWindowKey === current.windowKey
      ) {
        current.keys.push(name);
        current.count += 1;
        current.lastTs = event.ts;
        this.scheduleKeyIdle(current);
        return;
      }
      await this.flushKeySegment();
    }
    if (this.pendingClick) await this.flushPendingClick();
    if (this.scrollSegment) await this.flushScrollSegment();
    if (this.segment) await this.flushInputSegment();

    const focus = await this.uiCall(this.adapter.getFocus(this.displays));
    const win = focus?.window ?? null;
    const element = focus?.element ?? null;
    const ctxWindow = toContextWindow(win);
    const windowKey = win ? windowKeyOf(ctxWindow) : 'window:unknown';
    const previousWindowTitle =
      win && this.currentWindowKey !== null && windowKey !== this.currentWindowKey
        ? this.currentWindowTitle
        : null;
    if (win && !this.isOwnWindow(win)) {
      this.currentWindowKey = windowKey;
      this.currentWindowTitle = win.title?.trim() || null;
      this.pendingWindowSwitch = null;
    }
    const display = this.displayForWindow(win);
    // 独立按键段的“操作前画面”：在开始新一段时预取，合并到本段的后续按键不再重复预取。
    if (display && this.preShots.length === 0) this.queuePreShot(display, event.ts);
    const token = this.keyToken + 1;
    this.keyToken = token;
    const segment: KeySegment = {
      token,
      keys: [name],
      count: 1,
      firstTs: event.ts,
      lastTs: event.ts,
      window: win,
      contextWindow: ctxWindow,
      windowKey,
      display,
      element,
      previousWindowTitle,
      timer: null,
    };
    this.keySegment = segment;
    this.scheduleKeyIdle(segment);
  }

  private scheduleKeyIdle(segment: KeySegment): void {
    if (segment.timer) clearTimeout(segment.timer);
    const token = segment.token;
    segment.timer = setTimeout(() => {
      this.enqueueEvent(async () => {
        if (this.keySegment?.token === token) await this.flushKeySegment();
      });
    }, KEY_SEGMENT_IDLE_MS);
  }

  private async flushKeySegment(): Promise<void> {
    const segment = this.keySegment;
    if (!segment) return;
    if (segment.timer) clearTimeout(segment.timer);
    this.keySegment = null;
    if (!this.tutorialId) return;

    const stepId = newId('stp');
    const shot = await this.takeScreenshot(segment.display, stepId, segment.element);
    const before = await this.consumePreShot(stepId, segment.firstTs);
    const template = buildStepTemplate({
      actionType: 'key',
      windowTitle: segment.window?.title || undefined,
      previousWindowTitle: segment.previousWindowTitle ?? undefined,
      keyNames: segment.keys,
    });
    const context: StepContext = {
      target: null,
      keyNames: segment.keys,
      keyCount: segment.count,
      previousWindowTitle: segment.previousWindowTitle,
      window: segment.contextWindow,
      windowKey: segment.windowKey,
      displayId: segment.display?.id ?? null,
      anchor: rectCenter(segment.window?.rectPhysical),
      ...before,
    };
    this.persistStep(stepId, 'key', template, context, shot);
    this.recentClick = null;
    this.actionCount += 1;
  }

  // ───────────────────────── 键盘输入与快捷键 ─────────────────────────

  private async processKeyDown(event: KeyDownEvent): Promise<void> {
    if (this.phase !== 'recording') return;
    if (isModifierKeycode(event.keycode)) return;

    const combo = comboFromKeyEvent(event);
    if (combo) {
      if (this.ignoredShortcuts.has(combo.toUpperCase())) return;
      await this.flushPendingClick();
      await this.flushInputSegment();
      await this.flushScrollSegment();
      await this.flushKeySegment();
      if (this.preShots.length === 0) {
        const display = this.displays.find((item) => item.primary) ?? this.displays[0];
        if (display) this.queuePreShot(display, event.ts);
      }
      await this.addShortcutStep(combo, event.ts);
      this.recentClick = null;
      return;
    }

    const printable = isPrintableKeycode(event.keycode);
    const isBackspace = event.keycode === 14;

    if (!this.segment) {
      if (!printable && !isBackspace) {
        // 输入段之外的导航/功能键：精简模式忽略；详细模式合并为独立的“按键”步骤。
        if (this.captureMode === 'brief') return;
        await this.processStandaloneKey(event);
        return;
      }
      if (this.keySegment) await this.flushKeySegment();
      if (this.preShots.length === 0) {
        const display = this.displays.find((item) => item.primary) ?? this.displays[0];
        if (display) this.queuePreShot(display, event.ts);
      }
      await this.startInputSegment(event);
      if (!this.segment) return;
    }

    const segment = this.segment;
    if (printable) {
      const ch = printableChar(event.keycode, event.shiftKey);
      segment.count += 1;
      if (ch && segment.collectAscii) {
        segment.asciiBuffer = (segment.asciiBuffer + ch).slice(0, MAX_INPUT_VALUE_CHARS);
      }
      segment.lastTs = event.ts;
      this.scheduleSegmentIdle(segment);
      return;
    }
    if (isBackspace) {
      segment.count += 1;
      if (segment.collectAscii) segment.asciiBuffer = segment.asciiBuffer.slice(0, -1);
      segment.lastTs = event.ts;
      this.scheduleSegmentIdle(segment);
      return;
    }
    if (isSegmentTerminator(event.keycode)) {
      await this.flushInputSegment();
      return;
    }
    // 其他单键（F 键、PrtSc 等）结束当前输入段，本身不单独成步。
    await this.flushInputSegment();
  }

  private scheduleSegmentIdle(segment: InputSegment): void {
    if (segment.timer) clearTimeout(segment.timer);
    const token = segment.token;
    segment.timer = setTimeout(() => {
      this.enqueueEvent(async () => {
        if (this.segment?.token === token) await this.flushInputSegment();
      });
    }, INPUT_SEGMENT_IDLE_MS);
  }

  private metaFromElement(
    element: HelperElement | null,
    initialValue: string | null,
    targetLabel: string | null,
  ): InputFocusMeta {
    return {
      isPassword: element ? element.isPassword : null,
      isTextEditable: element?.isEditable ?? false,
      valueSupported: element?.valueSupported ?? false,
      initialValue,
      targetLabel,
      controlType: element?.controlType ?? null,
    };
  }

  private async startInputSegment(firstKey: KeyDownEvent): Promise<void> {
    if (this.phase !== 'recording') return;
    await this.flushPendingClick();
    if (this.scrollSegment) await this.flushScrollSegment();
    const focus = await this.uiCall(this.adapter.getFocus(this.displays));
    const focusWindow = focus?.window ?? null;
    const focusContextWindow = toContextWindow(focusWindow);
    const focusKey = focusWindow ? windowKeyOf(focusContextWindow) : null;

    // 由输入引发的窗口变化不单独成步；把“从哪个窗口切过来”写入本输入步骤的上下文。
    let previousWindowTitle: string | null = null;
    if (focusWindow && focusKey) {
      if (this.currentWindowKey !== null && focusKey !== this.currentWindowKey) {
        previousWindowTitle = this.currentWindowTitle;
      }
      if (!this.isOwnWindow(focusWindow)) {
        this.currentWindowKey = focusKey;
        this.currentWindowTitle = focusWindow.title?.trim() || null;
        this.pendingWindowSwitch = null;
      }
    }

    const recent = this.recentClick;
    if (recent && !recent.inputAttached) {
      const inputWindowKey = focusKey ?? recent.windowKey;
      const attachable = canAttachInputToClick(
        {
          actionType: 'click',
          clickCount: recent.clickCount,
          hasPasswordInput: recent.hasSensitiveInput,
          windowKey: recent.windowKey,
          lastClickTs: recent.lastClick.ts,
        },
        firstKey.ts,
        inputWindowKey,
      );
      if (attachable && (!focusWindow || focusKey === recent.windowKey)) {
        const liveElement = focus?.element ?? null;
        // 优先使用实时焦点元素；读取失败时退回点击时缓存的元素，但绝不把密码字段当作可读文本。
        const element = liveElement ?? recent.element;
        const clickElement = recent.element;
        const initialValue =
          clickElement &&
          clickElement.isPassword === false &&
          clickElement.isEditable &&
          typeof clickElement.value === 'string'
            ? clickElement.value
            : null;
        const liveStillSafe = !liveElement || liveElement.isPassword !== true;
        const safeElement = liveElement && liveStillSafe ? liveElement : element;
        const meta = liveStillSafe
          ? this.metaFromElement(safeElement, initialValue, recent.targetLabel ?? labelOf(safeElement))
          : this.metaFromElement(null, null, recent.targetLabel);
        const window = focusWindow ?? recent.window;
        const segment: InputSegment = {
          token: this.segmentToken + 1,
          stepId: newId('stp'),
          startedAt: firstKey.ts,
          lastTs: firstKey.ts,
          count: 0,
          meta,
          window,
          contextWindow: toContextWindow(window),
          windowKey: recent.windowKey,
          targetLabel: recent.targetLabel ?? labelOf(safeElement),
          display: recent.display,
          element: safeElement,
          asciiBuffer: '',
          collectAscii: safeElement !== null && liveStillSafe && canUseAsciiFallback(meta),
          attachStepId: recent.stepId,
          previousWindowTitle: null,
          timer: null,
        };
        this.segmentToken = segment.token;
        this.segment = segment;
        recent.inputAttached = true;
        recent.hasInterveningOperation = true;
        return;
      }
    }

    const display = this.displayForWindow(focusWindow);
    const element = focus?.element ?? null;
    const targetLabel = labelOf(element) ?? (focusWindow?.title?.trim() || null);
    const meta = this.metaFromElement(element, null, targetLabel);
    const segment: InputSegment = {
      token: this.segmentToken + 1,
      stepId: newId('stp'),
      startedAt: firstKey.ts,
      lastTs: firstKey.ts,
      count: 0,
      meta,
      window: focusWindow,
      contextWindow: focusContextWindow,
      windowKey: focusWindow ? windowKeyOf(focusContextWindow) : 'window:unknown',
      targetLabel,
      display,
      element,
      asciiBuffer: '',
      collectAscii: element !== null && canUseAsciiFallback(meta),
      attachStepId: null,
      previousWindowTitle,
      timer: null,
    };
    this.segmentToken = segment.token;
    this.segment = segment;
  }

  private async flushInputSegment(): Promise<void> {
    const segment = this.segment;
    if (!segment) return;
    if (segment.timer) clearTimeout(segment.timer);
    this.segment = null;
    if (!this.tutorialId) return;

    let finalValue: string | null = null;
    const meta = segment.meta;
    // 仅当明确是非密码且是可读文本控件、并拿到了点击前的初始值时才去读取终值做差分；
    // 绝不为了“多拿一点信息”去读取密码框或未知焦点的值。
    if (meta.isPassword === false && meta.isTextEditable && typeof meta.initialValue === 'string') {
      const focus = await this.uiCall(this.adapter.getFocus(this.displays));
      const liveWindow = focus?.window ?? null;
      const liveKey = liveWindow ? windowKeyOf(toContextWindow(liveWindow)) : null;
      const liveElement = focus?.element ?? null;
      if (
        liveElement &&
        liveElement.isPassword === false &&
        typeof liveElement.value === 'string' &&
        liveKey === segment.windowKey
      ) {
        finalValue = liveElement.value;
      }
    }
    const summary: InputSummary = summarizeInput(meta, finalValue, segment.asciiBuffer);
    this.actionCount += 1;

    const inputSummary = summary.kind === 'text' || summary.kind === 'ascii' ? summary.summary : null;
    const inputTemplate = buildStepTemplate({
      actionType: 'input',
      target: segment.targetLabel ?? undefined,
      windowTitle: segment.window?.title || undefined,
      inputKind: summary.kind,
      inputSummary: inputSummary ?? undefined,
      previousWindowTitle: segment.previousWindowTitle ?? undefined,
    });

    if (segment.attachStepId) {
      const step = this.steps.get(segment.attachStepId);
      if (
        step &&
        step.deletedAt === null &&
        step.actionType === 'click' &&
        step.workflowState === 'ai_draft'
      ) {
        const clickTemplate = buildStepTemplate({
          actionType: 'click',
          target: step.context.target ?? undefined,
          windowTitle: step.context.window?.title || undefined,
          clickCount: step.context.clickCount ?? 1,
          targetKind: step.context.targetKind ?? undefined,
          previousWindowTitle: step.context.previousWindowTitle ?? undefined,
        });
        const title = truncateForDisplay(`${clickTemplate.title}，${inputTemplate.title}`, MAX_STEP_TITLE);
        const description = `${clickTemplate.description} ${inputTemplate.description}`;
        const richText = makePlainDoc(description);
        const now = this.now();
        const updated: Step = {
          ...step,
          title,
          richText,
          plainText: richTextToPlain(richText),
          revision: step.revision + 1,
          updatedAt: now,
          context: {
            ...step.context,
            inputSummary,
            inputKind: summary.kind,
            inputCount: segment.count,
            passwordInput: summary.password,
            ...(summary.notCaptured ? { inputNotCaptured: true } : {}),
          },
        };
        this.steps.update(updated);
        this.tutorials.touch(step.tutorialId, now);
        if (this.recentClick?.stepId === step.id) {
          this.recentClick.hasInterveningOperation = true;
          this.recentClick.inputAttached = true;
          this.recentClick.hasSensitiveInput = this.recentClick.hasSensitiveInput || summary.password;
        }
        // 输入已附着到点击步骤，本次按键开始前预取的画面随点击步骤合并处理。
        this.discardPreShotFor(segment.lastTs);
        this.emitState();
        return;
      }
      // 被附着的点击已不存在（异常情况）：退回为独立的输入步骤，不丢数据。
    }

    const shot = await this.takeScreenshot(segment.display, segment.stepId, segment.element);
    const before = segment.attachStepId ? {} : await this.consumePreShot(segment.stepId, segment.startedAt);
    const context: StepContext = {
      target: segment.targetLabel,
      inputSummary,
      inputKind: summary.kind,
      inputCount: segment.count,
      passwordInput: summary.password,
      ...(summary.notCaptured ? { inputNotCaptured: true } : {}),
      window: segment.contextWindow,
      windowKey: segment.windowKey,
      displayId: segment.display?.id ?? null,
      previousWindowTitle: segment.previousWindowTitle,
      ...before,
    };
    this.persistStep(segment.stepId, 'input', inputTemplate, context, shot);
    this.recentClick = null;
  }

  private async addShortcutStep(combo: string, ts: number): Promise<void> {
    if (this.phase !== 'recording') return;
    const focus = await this.uiCall(this.adapter.getFocus(this.displays));
    const win = focus?.window ?? null;
    const key = win ? windowKeyOf(toContextWindow(win)) : null;
    const previousWindowTitle =
      win && key && this.currentWindowKey !== null && key !== this.currentWindowKey
        ? this.currentWindowTitle
        : null;
    if (win && key && !this.isOwnWindow(win)) {
      this.currentWindowKey = key;
      this.currentWindowTitle = win.title?.trim() || null;
      this.pendingWindowSwitch = null;
    }
    const display = this.displayForWindow(win);
    const stepId = newId('stp');
    const shot = await this.takeScreenshot(display, stepId, focus?.element ?? null);
    const before = await this.consumePreShot(stepId, ts);
    const template = buildStepTemplate({
      actionType: 'shortcut',
      shortcut: combo,
      windowTitle: win?.title || undefined,
      previousWindowTitle: previousWindowTitle ?? undefined,
    });
    const context: StepContext = {
      shortcut: combo,
      target: null,
      previousWindowTitle,
      window: toContextWindow(win),
      windowKey: key ?? 'window:unknown',
      displayId: display?.id ?? null,
      anchor: rectCenter(win?.rectPhysical),
      ...before,
    };
    this.persistStep(stepId, 'shortcut', template, context, shot);
    this.recentClick = null;
    this.actionCount += 1;
  }

  private async addWindowSwitchStep(window: HelperWindow, element: HelperElement | null): Promise<void> {
    if (this.phase !== 'recording' || this.captureMode !== 'detailed') return;
    if (this.isOwnWindow(window)) return;
    const ctxWindow = toContextWindow(window);
    const key = windowKeyOf(ctxWindow);
    if (key === this.currentWindowKey) return;
    const previousWindowTitle = this.currentWindowKey !== null ? this.currentWindowTitle : null;
    const display = this.displayForWindow(window);
    const stepId = newId('stp');
    const shot = await this.takeScreenshot(display, stepId, element);
    const title = window.title?.trim() || '当前窗口';
    const template = buildStepTemplate({
      actionType: 'window_switch',
      windowTitle: title,
      previousWindowTitle: previousWindowTitle ?? undefined,
    });
    const context: StepContext = {
      target: title.slice(0, 200),
      previousWindowTitle,
      window: ctxWindow,
      windowKey: key,
      displayId: display?.id ?? null,
      anchor: rectCenter(window.rectPhysical),
    };
    this.persistStep(stepId, 'window_switch', template, context, shot);
    this.currentWindowKey = key;
    this.currentWindowTitle = title;
    this.pendingWindowSwitch = null;
    this.recentClick = null;
    this.actionCount += 1;
  }

  // ───────────────────────── 步骤落库与截图 ─────────────────────────

  private persistStep(
    stepId: string,
    actionType: ActionType,
    template: { title: string; description: string },
    context: StepContext,
    shot: ShotResult,
  ): Step {
    if (!this.tutorialId || !this.sessionId) throw new Error('录制会话不存在');
    const richText = makePlainDoc(template.description);
    const now = this.now();
    const step = buildStep({
      id: stepId,
      tutorialId: this.tutorialId,
      sessionId: this.sessionId,
      orderIndex: this.stepCount,
      actionType,
      title: truncateForDisplay(template.title, MAX_STEP_TITLE),
      richText,
      plainText: richTextToPlain(richText),
      screenshotPath: shot.screenshotPath,
      imageWidth: shot.imageWidth,
      imageHeight: shot.imageHeight,
      annotation: shot.annotation,
      context: {
        ...context,
        ...(shot.maskFallback ? { maskFallback: 'full_image' as const } : {}),
        ...(shot.screenshotError ? { screenshotError: shot.screenshotError } : {}),
      },
      createdAt: now,
      updatedAt: now,
    });
    this.steps.insertMany([step]);
    this.stepCount += 1;
    this.tutorials.touch(step.tutorialId, now);
    if (shot.screenshotError) {
      this.warning = `第 ${this.stepCount} 步截图失败，已保留占位，请稍后补图。`;
    }
    this.emitState();
    return step;
  }

  private async takeScreenshot(
    display: DisplaySnapshot | null,
    stepId: string,
    sensitiveElement: HelperElement | null,
  ): Promise<ShotResult> {
    if (!this.tutorialId) {
      return { ...this.failedShot('录制会话不存在'), maskFallback: false };
    }
    if (!display) {
      return { ...this.failedShot(NO_DISPLAY_MESSAGE), maskFallback: false };
    }
    const tutorialId = this.tutorialId;
    const relativePath = `tutorials/${tutorialId}/${stepId}.png`;
    const absPath = join(this.paths.assetsDir, 'tutorials', tutorialId, `${stepId}.png`);
    try {
      mkdirSync(dirname(absPath), { recursive: true });
      let size: { width: number; height: number } | null = null;
      let lastError: unknown = null;
      for (let attempt = 1; attempt <= SCREENSHOT_MAX_ATTEMPTS && !size; attempt += 1) {
        try {
          if (this.adapter.captureToFile) {
            // 原生快路径：适配器直接把 PNG 写到目标文件，避免整张位图经主进程内存与 IPC 往返。
            const nativeSize = await this.captureToFileWithTimeout(display, absPath);
            if (!nativeSize || !(nativeSize.width > 0) || !(nativeSize.height > 0))
              throw new Error('截图尺寸非法');
            size = { width: nativeSize.width, height: nativeSize.height };
          } else {
            // 兼容路径（测试替身与非 Windows 适配器）：取回 PNG Buffer 后由控制器落盘。
            const image = await this.captureWithTimeout(display);
            if (!image || !image.png || image.png.length === 0 || image.width <= 0 || image.height <= 0) {
              throw new Error('截图数据为空或尺寸非法');
            }
            writeFileSync(absPath, image.png);
            size = { width: image.width, height: image.height };
          }
        } catch (error) {
          lastError = error;
          // 队列仍会等待这一段完成；只在重试前让出 200 ms，不做指数退避。
          if (attempt < SCREENSHOT_MAX_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
      if (!size) throw lastError ?? new Error('截图失败');
      if (this.adapter.captureToFile) size = await this.stabilizeCapture(display, absPath, size);

      let annotation: AnnotationJson = {
        schemaVersion: 1,
        image: { width: size.width, height: size.height },
        shapes: [],
        comments: [],
      };
      let maskFallback = false;
      if (sensitiveElement?.isPassword === true) {
        const auto = buildAutoMaskShape({
          id: newId('shp'),
          display,
          controlRectPhysical: sensitiveElement.rectPhysical,
          storedWidth: size.width,
          storedHeight: size.height,
        });
        annotation = withLockedMask(annotation, auto.shape, size.width, size.height);
        maskFallback = auto.fallbackToFullImage;
      }
      return {
        screenshotPath: relativePath,
        imageWidth: size.width,
        imageHeight: size.height,
        annotation,
        screenshotError: null,
        maskFallback,
      };
    } catch (error) {
      return { ...this.failedShot(messageOf(error)), maskFallback: false };
    }
  }

  private failedShot(message: string): Omit<ShotResult, 'maskFallback'> {
    const clean = (message || '截图失败').replace(/[\r\n]+/g, ' ').slice(0, MAX_CAPTURE_ERROR_LENGTH);
    return {
      screenshotPath: null,
      imageWidth: null,
      imageHeight: null,
      annotation: emptyAnnotation(),
      screenshotError: clean,
    };
  }

  private captureWithTimeout(display: DisplaySnapshot): Promise<CapturedImage> {
    return new Promise<CapturedImage>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`截图超时（${SCREENSHOT_TIMEOUT_MS} ms）`));
      }, SCREENSHOT_TIMEOUT_MS);
      Promise.resolve()
        .then(() => this.adapter.capture(display))
        .then(
          (image) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(image);
          },
          (error: unknown) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(error);
          },
        );
    });
  }

  private captureToFileWithTimeout(
    display: DisplaySnapshot,
    absPath: string,
  ): Promise<{ width: number; height: number }> {
    return new Promise<{ width: number; height: number }>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`截图超时（${SCREENSHOT_TIMEOUT_MS} ms）`));
      }, SCREENSHOT_TIMEOUT_MS);
      const captureToFile = this.adapter.captureToFile;
      if (!captureToFile) {
        clearTimeout(timer);
        reject(new Error('原生截图不可用'));
        return;
      }
      Promise.resolve()
        .then(() => captureToFile.call(this.adapter, display, absPath))
        .then(
          (size) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(size);
          },
          (error: unknown) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(error instanceof Error ? error : new Error(String(error)));
          },
        );
    });
  }

  /** 后帧稳定检查：间隔 120ms 最多再探测 2 次，像素字节一致即停；变化则用最新探测帧替换后帧。 */
  private async stabilizeCapture(
    display: DisplaySnapshot,
    absPath: string,
    initial: { width: number; height: number },
  ): Promise<{ width: number; height: number }> {
    let size = initial;
    let previous: Buffer;
    try {
      previous = readFileSync(absPath);
    } catch {
      return size;
    }
    const started = Date.now();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (Date.now() - started >= AFTER_FRAME_MAX_WAIT_MS) break;
      await new Promise((resolve) => setTimeout(resolve, AFTER_FRAME_PROBE_INTERVAL_MS));
      const probePath = `${absPath}.probe.png`;
      try {
        const nextSize = await this.captureToFileWithTimeout(display, probePath);
        const next = readFileSync(probePath);
        if (nextSize.width > 0 && nextSize.height > 0 && !next.equals(previous)) {
          renameSync(probePath, absPath);
          previous = next;
          size = { width: nextSize.width, height: nextSize.height };
        } else {
          rmSync(probePath, { force: true });
          break;
        }
      } catch {
        try {
          rmSync(probePath, { force: true });
        } catch {
          /* 清理失败不影响已保存的截图 */
        }
        break;
      }
    }
    return size;
  }

  // ───────────────────────── 前后帧、独立窗口切换与自有点击过滤辅助 ─────────────────────────

  private queuePreShot(display: DisplaySnapshot, at: number): void {
    if (!this.captureBeforeFrame) return;
    const tutorialId = this.tutorialId;
    if (!tutorialId) return;
    const token = this.preShotToken + 1;
    this.preShotToken = token;
    const tempName = `pre_${token}.tmp.png`;
    const absPath = join(this.paths.assetsDir, 'tutorials', tutorialId, tempName);
    try {
      mkdirSync(dirname(absPath), { recursive: true });
    } catch {
      return;
    }
    const promise = (async (): Promise<PreShotFile | null> => {
      try {
        let size: { width: number; height: number };
        if (this.adapter.captureToFile) {
          size = await this.captureToFileWithTimeout(display, absPath);
        } else {
          const image = await this.captureWithTimeout(display);
          writeFileSync(absPath, image.png);
          size = { width: image.width, height: image.height };
        }
        if (!(size.width > 0) || !(size.height > 0)) throw new Error('尺寸非法');
        return {
          absPath,
          relPath: `tutorials/${tutorialId}/pre_${token}.before.png`,
          width: size.width,
          height: size.height,
        };
      } catch {
        try {
          rmSync(absPath, { force: true });
        } catch {
          /* 忽略 */
        }
        return null;
      }
    })();
    this.preShots.push({ at, promise });
    if (this.preShots.length > 6) {
      const dropped = this.preShots.shift();
      if (dropped)
        void dropped.promise.then((file) => {
          if (!file) return;
          try {
            rmSync(file.absPath, { force: true });
          } catch {
            /* 忽略 */
          }
        });
    }
  }

  private async consumePreShot(
    stepId: string,
    at: number,
  ): Promise<{ beforeScreenshotPath?: string; beforeImageWidth?: number; beforeImageHeight?: number }> {
    if (!this.captureBeforeFrame) return {};
    const index = this.preShots.findIndex((item) => item.at <= at + 150);
    if (index < 0) return {};
    const [entry] = this.preShots.splice(index, 1);
    const file = await entry.promise;
    if (!file || !this.tutorialId) return {};
    try {
      const targetAbs = join(this.paths.assetsDir, 'tutorials', this.tutorialId, `${stepId}.before.png`);
      renameSync(file.absPath, targetAbs);
      return {
        beforeScreenshotPath: `tutorials/${this.tutorialId}/${stepId}.before.png`,
        beforeImageWidth: file.width,
        beforeImageHeight: file.height,
      };
    } catch {
      try {
        rmSync(file.absPath, { force: true });
      } catch {
        /* 忽略 */
      }
      return {};
    }
  }

  private discardPreShots(): void {
    const entries = this.preShots;
    this.preShots = [];
    for (const entry of entries) {
      void entry.promise.then((file) => {
        if (!file) return;
        try {
          rmSync(file.absPath, { force: true });
        } catch {
          /* 忽略 */
        }
      });
    }
  }

  /** 合并/附着动作不生成独立步骤：丢弃这一次动作自己的预取画面，避免误配给后续步骤。 */
  private discardPreShotFor(at: number): void {
    let index = -1;
    for (let i = 0; i < this.preShots.length; i += 1) {
      if (this.preShots[i]!.at <= at + 5) index = i;
    }
    if (index < 0) return;
    const [entry] = this.preShots.splice(index, 1);
    if (!entry) return;
    void entry.promise.then((file) => {
      if (!file) return;
      try {
        rmSync(file.absPath, { force: true });
      } catch {
        /* 忽略清理失败 */
      }
    });
  }

  private stopWindowPoll(): void {
    if (this.windowPollTimer) clearTimeout(this.windowPollTimer);
    this.windowPollTimer = null;
  }

  private scheduleWindowPoll(): void {
    this.stopWindowPoll();
    if (this.phase !== 'recording' || this.captureMode !== 'detailed') return;
    this.windowPollTimer = setTimeout(() => {
      this.windowPollTimer = null;
      void this.tickWindowPoll();
    }, WINDOW_SWITCH_POLL_MS);
    this.windowPollTimer.unref?.();
  }

  /** 独立窗口切换：前台窗口变化并持续约 500ms、且期间没有点击/输入/按键时，才自动生成 window_switch。 */
  private async tickWindowPoll(): Promise<void> {
    try {
      if (this.phase !== 'recording' || this.captureMode !== 'detailed') return;
      const focus = await this.uiCall(this.adapter.getFocus(this.displays));
      const win = focus?.window ?? null;
      if (!win || this.isOwnWindow(win)) {
        this.pendingWindowSwitch = null;
        return;
      }
      const key = windowKeyOf(toContextWindow(win));
      if (this.currentWindowKey === null) {
        this.currentWindowKey = key;
        this.currentWindowTitle = win.title?.trim() || null;
        this.pendingWindowSwitch = null;
        return;
      }
      if (key === this.currentWindowKey) {
        this.pendingWindowSwitch = null;
        return;
      }
      if (
        this.pendingClick ||
        this.segment ||
        this.scrollSegment ||
        this.keySegment ||
        this.ignoreLeftUntilUp
      ) {
        // 点击/输入/按键引发的切换：交给对应步骤的上下文处理，不单独成步。
        this.pendingWindowSwitch = null;
        return;
      }
      const now = this.now();
      if (!this.pendingWindowSwitch || this.pendingWindowSwitch.key !== key) {
        this.pendingWindowSwitch = { key, since: now };
        return;
      }
      if (now - this.pendingWindowSwitch.since < WINDOW_SWITCH_DWELL_MS) return;
      this.pendingWindowSwitch = null;
      this.enqueueEvent(async () => {
        if (this.phase !== 'recording' || this.captureMode !== 'detailed') return;
        if (
          this.pendingClick ||
          this.segment ||
          this.scrollSegment ||
          this.keySegment ||
          this.ignoreLeftUntilUp
        )
          return;
        if (this.currentWindowKey === key) return;
        await this.addWindowSwitchStep(win, focus?.element ?? null);
      });
    } finally {
      if (this.phase === 'recording' && this.captureMode === 'detailed') this.scheduleWindowPoll();
    }
  }

  // ───────────────────────── 辅助 ─────────────────────────

  private displayForWindow(window: HelperWindow | null): DisplaySnapshot | null {
    if (window) {
      const center = rectCenter(window.rectPhysical);
      if (center) {
        const hit = findDisplayAtPhysicalPoint(this.displays, center.x, center.y);
        if (hit) return hit;
      }
    }
    return this.displays.find((item) => item.primary) ?? this.displays[0] ?? null;
  }

  private uiCall<T>(promise: Promise<T>): Promise<T | null> {
    return new Promise<T | null>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(null);
      }, UIA_QUERY_TIMEOUT_MS);
      Promise.resolve(promise).then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        },
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(null);
        },
      );
    });
  }

  private clearAllTimers(): void {
    if (this.pendingClick?.timer) clearTimeout(this.pendingClick.timer);
    if (this.segment?.timer) clearTimeout(this.segment.timer);
    if (this.scrollSegment?.timer) clearTimeout(this.scrollSegment.timer);
    if (this.keySegment?.timer) clearTimeout(this.keySegment.timer);
  }

  private computeElapsed(at: number): number {
    const end = this.phase === 'paused' && this.pausedAt !== null ? this.pausedAt : at;
    return Math.max(0, Math.round(end - this.startedAt - this.pausedTotal));
  }

  private buildState(): RecordingState {
    return {
      status: this.phase,
      sessionId: this.sessionId,
      tutorialId: this.tutorialId,
      elapsedMs: this.phase === 'idle' ? 0 : this.computeElapsed(this.now()),
      stepCount: this.stepCount,
      manualMode: this.manualMode,
      warning: this.warning,
      lastFinishedTutorialId: this.lastFinishedTutorialId,
    };
  }

  private emitState(): void {
    this.onStateChange?.(this.buildState());
  }
}
