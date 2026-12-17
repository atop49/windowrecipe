import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  EVENT_QUEUE_LIMIT,
  INPUT_SEGMENT_IDLE_MS,
  MAX_INPUT_VALUE_CHARS,
  MAX_STEP_TITLE,
  MAX_TUTORIAL_TITLE,
  SCREENSHOT_MAX_ATTEMPTS,
  SCREENSHOT_SETTLE_MS,
  SCREENSHOT_TIMEOUT_MS,
  UIA_QUERY_TIMEOUT_MS,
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
  printableChar,
} from './keys';
import {
  rectCenter,
  toContextWindow,
  type CapturedImage,
  type HelperElement,
  type HelperWindow,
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
}

interface PendingClick {
  token: number;
  stepId: string;
  anchor: { x: number; y: number };
  lastClick: ClickInfo;
  count: number;
  targetLabel: string | null;
  window: HelperWindow | null;
  contextWindow: WindowInfo | null;
  windowKey: string;
  display: DisplaySnapshot;
  element: HelperElement | null;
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
  timer: ReturnType<typeof setTimeout> | null;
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
  private pendingClick: PendingClick | null = null;
  private recentClick: RecentClick | null = null;
  private segment: InputSegment | null = null;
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

  handleKeyDown(event: KeyDownEvent): void {
    if (this.phase !== 'recording') return;
    this.enqueueEvent(() => this.processKeyDown(event));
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
    this.pendingClick = null;
    this.recentClick = null;
    this.segment = null;

    // 预取当前前台窗口，避免录制开始后的第一次普通点击被误判为“窗口切换”。
    const focus = await this.uiCall(this.adapter.getFocus(this.displays));
    const startWindow = focus?.window ?? null;
    if (startWindow) this.currentWindowKey = windowKeyOf(toContextWindow(startWindow));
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
    this.phase = 'paused';
    this.pausedAt = this.now();
    this.recentClick = null;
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
    this.phase = 'stopping';
    this.clearAllTimers();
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
    if (this.segment) await this.flushInputSegment();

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

    if (win && this.currentWindowKey !== null && windowKey !== this.currentWindowKey) {
      await this.flushPendingClick();
      this.recentClick = null;
      await this.addWindowSwitchStep(win, element);
    }
    if (win) this.currentWindowKey = windowKey;

    const targetLabel = labelOf(element);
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
        pending.hasSensitiveInput = pending.hasSensitiveInput || click.isSensitive === true;
        this.schedulePendingClickCommit(pending);
        this.actionCount += 1;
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
        return;
      }
      this.recentClick = null;
    }

    // 3) 新开一个待定点击；300 ms 内的后续合并、取消定时器后重新计时。
    const stepId = newId('stp');
    const pending: PendingClick = {
      token: this.clickToken + 1,
      stepId,
      anchor: { x: event.x, y: event.y },
      lastClick: click,
      count: 1,
      targetLabel,
      window: win,
      contextWindow: ctxWindow,
      windowKey,
      display,
      element,
      hasSensitiveInput: click.isSensitive === true,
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
    const template = buildStepTemplate({
      actionType: 'click',
      target: pending.targetLabel ?? undefined,
      windowTitle: pending.window?.title || undefined,
      clickCount: pending.count,
    });
    const context: StepContext = {
      target: pending.targetLabel,
      clickCount: pending.count,
      anchor: { x: pending.anchor.x, y: pending.anchor.y },
      displayId: pending.display.id,
      window: pending.contextWindow,
      windowKey: pending.windowKey,
      lastClickTs: Math.round(pending.lastClick.ts),
      lastClickX: pending.lastClick.x,
      lastClickY: pending.lastClick.y,
    };
    const step = this.persistStep(pending.stepId, 'click', template, context, shot);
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

  // ───────────────────────── 键盘输入与快捷键 ─────────────────────────

  private async processKeyDown(event: KeyDownEvent): Promise<void> {
    if (this.phase !== 'recording') return;
    if (isModifierKeycode(event.keycode)) return;

    const combo = comboFromKeyEvent(event);
    if (combo) {
      if (this.ignoredShortcuts.has(combo.toUpperCase())) return;
      await this.flushPendingClick();
      await this.flushInputSegment();
      await this.addShortcutStep(combo, event.ts);
      this.recentClick = null;
      return;
    }

    const printable = isPrintableKeycode(event.keycode);
    const isBackspace = event.keycode === 14;

    if (!this.segment) {
      if (!printable && !isBackspace) {
        // 无输入段的回车/Tab/方向键等不构成可描述步骤；忽略。
        return;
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
    const focus = await this.uiCall(this.adapter.getFocus(this.displays));
    const focusWindow = focus?.window ?? null;
    const focusContextWindow = toContextWindow(focusWindow);
    const focusKey = focusWindow ? windowKeyOf(focusContextWindow) : null;

    // 输入前若前台窗口已经变化（例如 Alt+Tab 后直接打字），先补一个窗口切换步骤。
    if (focusWindow && this.currentWindowKey !== null && focusKey !== this.currentWindowKey) {
      this.recentClick = null;
      await this.addWindowSwitchStep(focusWindow, focus?.element ?? null);
    }
    if (focusWindow && focusKey) this.currentWindowKey = focusKey;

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
        this.emitState();
        return;
      }
      // 被附着的点击已不存在（异常情况）：退回为独立的输入步骤，不丢数据。
    }

    const shot = await this.takeScreenshot(segment.display, segment.stepId, segment.element);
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
    };
    this.persistStep(segment.stepId, 'input', inputTemplate, context, shot);
    this.recentClick = null;
  }

  private async addShortcutStep(combo: string, ts: number): Promise<void> {
    if (this.phase !== 'recording') return;
    const focus = await this.uiCall(this.adapter.getFocus(this.displays));
    const win = focus?.window ?? null;
    const key = win ? windowKeyOf(toContextWindow(win)) : null;
    if (win && this.currentWindowKey !== null && key !== this.currentWindowKey) {
      await this.addWindowSwitchStep(win, focus?.element ?? null);
    }
    if (key) this.currentWindowKey = key;
    const display = this.displayForWindow(win);
    const stepId = newId('stp');
    const shot = await this.takeScreenshot(display, stepId, focus?.element ?? null);
    const template = buildStepTemplate({
      actionType: 'shortcut',
      shortcut: combo,
      windowTitle: win?.title || undefined,
    });
    const context: StepContext = {
      shortcut: combo,
      target: null,
      window: toContextWindow(win),
      windowKey: key ?? 'window:unknown',
      displayId: display?.id ?? null,
      anchor: rectCenter(win?.rectPhysical),
    };
    this.persistStep(stepId, 'shortcut', template, context, shot);
    this.recentClick = null;
    this.actionCount += 1;
    void ts;
  }

  private async addWindowSwitchStep(window: HelperWindow, element: HelperElement | null): Promise<void> {
    const ctxWindow = toContextWindow(window);
    const key = windowKeyOf(ctxWindow);
    const display = this.displayForWindow(window);
    const stepId = newId('stp');
    const shot = await this.takeScreenshot(display, stepId, element);
    const title = window.title?.trim() || '当前窗口';
    const template = buildStepTemplate({ actionType: 'window_switch', windowTitle: title });
    const context: StepContext = {
      target: title.slice(0, 200),
      window: ctxWindow,
      windowKey: key,
      displayId: display?.id ?? null,
      anchor: rectCenter(window.rectPhysical),
    };
    this.persistStep(stepId, 'window_switch', template, context, shot);
    this.currentWindowKey = key;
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
