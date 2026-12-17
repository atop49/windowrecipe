import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openDatabase, type Db } from '../../src/main/db/connection';
import { SessionRepository, type RecordingSessionRow } from '../../src/main/db/sessionRepository';
import { StepRepository } from '../../src/main/db/stepRepository';
import { TutorialRepository } from '../../src/main/db/tutorialRepository';
import { buildDataPaths, type DataPaths } from '../../src/main/paths';
import { RecordingController } from '../../src/main/recording/controller';
import { keyLabel } from '../../src/main/recording/keys';
import type {
  FocusInfo,
  HelperElement,
  HelperWindow,
  SystemAdapter,
} from '../../src/main/recording/systemAdapter';
import type { DisplaySnapshot } from '../../src/shared/rules/coords';
import type { Step } from '../../src/shared/schemas/step';
import type { RecordingState } from '../../src/shared/types';

const NOW = 1_700_000_000_000;
const DISPLAY: DisplaySnapshot = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  scaleFactor: 1,
  physical: { x: 0, y: 0, width: 1920, height: 1080 },
  primary: true,
};

const WINDOW_A: HelperWindow = {
  handle: '100',
  title: '示例窗口',
  processName: 'demo.exe',
  processId: 100,
  rectPhysical: { x: 100, y: 100, width: 1200, height: 800 },
};
const WINDOW_B: HelperWindow = {
  handle: '200',
  title: '系统设置',
  processName: 'settings.exe',
  processId: 200,
  rectPhysical: { x: 100, y: 100, width: 1200, height: 800 },
};

function element(overrides: Partial<HelperElement> = {}): HelperElement {
  return {
    name: '确定',
    controlType: 'Button',
    automationId: 'ok',
    isPassword: false,
    isEditable: false,
    valueSupported: false,
    value: null,
    rectPhysical: { x: 600, y: 300, width: 80, height: 30 },
    ...overrides,
  };
}

function textBox(value = '', overrides: Partial<HelperElement> = {}): HelperElement {
  return element({
    name: '搜索框',
    controlType: 'Edit',
    automationId: 'search',
    isEditable: true,
    valueSupported: true,
    value,
    rectPhysical: { x: 380, y: 240, width: 240, height: 36 },
    ...overrides,
  });
}

function passwordBox(value: string | null = null): HelperElement {
  return element({
    name: '密码框',
    controlType: 'Edit',
    automationId: 'password',
    isPassword: true,
    isEditable: true,
    valueSupported: true,
    value,
    rectPhysical: { x: 400, y: 300, width: 200, height: 30 },
  });
}

class FakeAdapter implements SystemAdapter {
  displays: DisplaySnapshot[] = [DISPLAY];
  window: HelperWindow | null = WINDOW_A;
  focusedElement: HelperElement | null = null;
  pointElement: (x: number, y: number) => { window: HelperWindow | null; element: HelperElement | null } =
    () => ({
      window: this.window,
      element: element(),
    });
  failStart = false;
  failStop = false;
  captureImpl: (display: DisplaySnapshot) => Promise<{ png: Buffer; width: number; height: number }> =
    async () => ({
      png: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      width: 1280,
      height: 720,
    });
  startCalls = 0;
  stopCalls = 0;
  captureCalls = 0;
  focusCalls = 0;

  async start(): Promise<void> {
    this.startCalls += 1;
    if (this.failStart) throw new Error('uiohook 启动失败（模拟）');
  }
  async stop(): Promise<void> {
    this.stopCalls += 1;
    if (this.failStop) throw new Error('uiohook 停止失败（模拟）');
  }
  async getDisplays(): Promise<DisplaySnapshot[]> {
    return this.displays;
  }
  async getFocus(): Promise<FocusInfo | null> {
    this.focusCalls += 1;
    return { window: this.window, element: this.focusedElement };
  }
  async getElementAt(x: number, y: number): Promise<FocusInfo | null> {
    return this.pointElement(x, y);
  }
  async capture(display: DisplaySnapshot): Promise<{ png: Buffer; width: number; height: number }> {
    this.captureCalls += 1;
    return this.captureImpl(display);
  }
}

/** 带原生截图快路径的测试替身：模拟 WindowsAdapter.captureToFile 直接写文件。 */
class NativeCaptureAdapter extends FakeAdapter {
  nativeCalls = 0;
  captureToFileImpl: (
    display: DisplaySnapshot,
    absPath: string,
  ) => Promise<{ width: number; height: number }> = async (_display, absPath) => {
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    return { width: 1600, height: 900 };
  };

  async captureToFile(display: DisplaySnapshot, absPath: string): Promise<{ width: number; height: number }> {
    this.nativeCalls += 1;
    return this.captureToFileImpl(display, absPath);
  }
}

interface Harness {
  adapter: FakeAdapter;
  controller: RecordingController;
  db: Db;
  paths: DataPaths;
  tutorials: TutorialRepository;
  steps: StepRepository;
  sessions: SessionRepository;
  states: RecordingState[];
  tempDir: string;
}

const harnesses: Harness[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  for (const h of harnesses.splice(0)) {
    if (h.db.open) h.db.close();
    rmSync(h.tempDir, { recursive: true, force: true });
  }
  vi.useRealTimers();
});

function makeHarness(adapter = new FakeAdapter(), ignoredShortcuts: string[] = []): Harness {
  const tempDir = mkdtempSync(join(tmpdir(), 'wr-rec-'));
  const paths = buildDataPaths(tempDir);
  const { db } = openDatabase(':memory:');
  const tutorials = new TutorialRepository(db);
  const steps = new StepRepository(db);
  const sessions = new SessionRepository(db);
  const states: RecordingState[] = [];
  const controller = new RecordingController({
    adapter,
    paths,
    tutorials,
    steps,
    sessions,
    now: () => Date.now(),
    onStateChange: (state) => states.push(state),
    ignoredShortcuts,
  });
  const h: Harness = { adapter, controller, db, paths, tutorials, steps, sessions, states, tempDir };
  harnesses.push(h);
  return h;
}

async function tick(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

async function start(h: Harness): Promise<void> {
  const state = await h.controller.start();
  expect(state.status).toBe('recording');
}

function click(h: Harness, x: number, y: number): void {
  h.controller.handleClick({ ts: Date.now(), x, y });
}

function mouseDown(h: Harness, x: number, y: number, button: 'left' | 'right' = 'left'): void {
  h.controller.handleMouseDown({ ts: Date.now(), x, y, button });
}

function mouseUp(h: Harness, x: number, y: number, startX = x, startY = y): void {
  h.controller.handleMouseUp({ ts: Date.now(), x, y, startX, startY });
}

function wheel(
  h: Harness,
  direction: 'up' | 'down' | 'left' | 'right',
  amount: number,
  x = 620,
  y = 310,
): void {
  h.controller.handleWheel({ ts: Date.now(), x, y, direction, amount });
}

function key(
  h: Harness,
  keycode: number,
  modifiers: Partial<
    Pick<
      { ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean },
      'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'
    >
  > = {},
): void {
  h.controller.handleKeyDown({
    ts: Date.now(),
    keycode,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...modifiers,
  });
}

function stepsOf(h: Harness): Step[] {
  return h.steps.listActive(h.tutorials.list('library', 'all')[0]!.id);
}

describe('录制控制器：点击合并与截图', () => {
  it('连续快速点击同一区域合并为一个步骤，文案按次数重算', async () => {
    const h = makeHarness();
    await start(h);
    click(h, 620, 310);
    await tick(150);
    click(h, 630, 315);
    await tick(150);
    click(h, 640, 320);
    await tick(150);
    click(h, 645, 312);
    await tick(300);

    const steps = stepsOf(h);
    expect(steps).toHaveLength(1);
    const step = steps[0]!;
    expect(step.actionType).toBe('click');
    expect(step.context.clickCount).toBe(4);
    expect(step.title).toBe('连续点击「确定」4 次');
    expect(step.plainText).toContain('连续点击「确定」区域 4 次');
    expect(step.workflowState).toBe('ai_draft');
    expect(step.textSource).toBe('template');
    expect(step.aiState).toBe('none');
    expect(step.sensitiveReview).toBe('unchecked');
    expect(step.revision).toBe(1);
    expect(step.screenshotPath).toMatch(/^tutorials\/tut_[a-z0-9]{12}\/stp_[a-z0-9]{12}\.png$/);
    expect(existsSync(join(h.paths.assetsDir, step.screenshotPath!))).toBe(true);
    expect(step.annotation.image).toEqual({ width: 1280, height: 720 });
    expect(step.annotation.shapes).toEqual([]);
    expect(h.controller.getState().stepCount).toBe(1);
    expect(h.adapter.captureCalls).toBe(1);

    const detail = h.tutorials.list('library', 'all')[0]!;
    expect(detail.stepCount).toBe(1);
    expect(detail.derivedStatus).toBe('draft');

    await h.controller.stop();
    const session = h.db.prepare('SELECT * FROM recording_sessions').get() as RecordingSessionRow;
    expect(session.status).toBe('stopped');
    expect(session.event_count).toBe(4);
  });

  it('超过 1.2 秒或超过 48 DIP 的点击不合并', async () => {
    const h = makeHarness();
    await start(h);
    click(h, 620, 310);
    await tick(1300);
    click(h, 620, 310);
    await tick(350);
    expect(stepsOf(h)).toHaveLength(2);
    expect(stepsOf(h).map((s) => s.context.clickCount)).toEqual([1, 1]);

    // 70 物理像素 @1.25 = 56 DIP > 48 DIP → 不合并；50px @1.25 = 40 DIP → 合并。
    const h2 = makeHarness();
    h2.adapter.displays = [
      { ...DISPLAY, scaleFactor: 1.25, physical: { x: 0, y: 0, width: 2400, height: 1350 } },
    ];
    await start(h2);
    click(h2, 620, 310);
    await tick(100);
    click(h2, 690, 310);
    await tick(300);
    expect(stepsOf(h2)).toHaveLength(2);
    // 等超过 1.2 秒合并窗口，避免 700 与已提交的 690 继续合并。
    await tick(1300);
    click(h2, 700, 310);
    await tick(100);
    click(h2, 750, 310);
    await tick(300);
    expect(stepsOf(h2)).toHaveLength(3);
    expect(stepsOf(h2)[2]!.context.clickCount).toBe(2);
  });

  it('点击后 300 ms 内没有后续点击时提交；stop 会冲刷尚未提交的点击与输入', async () => {
    const h = makeHarness();
    await start(h);
    click(h, 620, 310);
    // 不等待 settle，直接停止：待定点击必须落盘。
    const state = await h.controller.stop();
    expect(state.status).toBe('idle');
    expect(state.lastFinishedTutorialId).toBe(tutorialIdOfBeforeStop(h, state));
    expect(stepsOf(h)).toHaveLength(1);
    expect(stepsOf(h)[0]!.title).toBe('点击「确定」');
    expect(h.adapter.stopCalls).toBe(1);
  });

  function tutorialIdOfBeforeStop(h: Harness, state: RecordingState): string {
    // stop 后 tutorialId 已清空，从数据库取唯一教程 id。
    const rows = h.tutorials.list('library', 'all');
    expect(rows).toHaveLength(1);
    expect(state.lastFinishedTutorialId).toBe(rows[0]!.id);
    return rows[0]!.id;
  }

  it('截图失败不丢步骤：保留占位与错误信息，并提示补图', async () => {
    const h = makeHarness();
    h.adapter.captureImpl = async () => {
      throw new Error('屏幕采集失败（模拟）');
    };
    await start(h);
    click(h, 620, 310);
    // 第一次失败后等一下再重试一次，因此给 settle 300 ms + 重试间隔 200 ms 留出余量。
    await tick(520);
    const steps = stepsOf(h);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.screenshotPath).toBeNull();
    expect(steps[0]!.imageWidth).toBeNull();
    expect(steps[0]!.annotation.image).toBeNull();
    expect(steps[0]!.context.screenshotError).toContain('屏幕采集失败');
    expect(h.controller.getState().warning).toContain('截图失败');
    expect(h.controller.getState().warning).toContain('请稍后补图');
    expect(steps[0]!.workflowState).toBe('ai_draft');
  });

  it('截图挂起时按超时上限重试一次后降级为占位步骤', async () => {
    const h = makeHarness();
    h.adapter.captureImpl = () => new Promise(() => undefined);
    await start(h);
    click(h, 620, 310);
    await tick(300);
    // settle 回调入队后开始截图；两次 6 秒超时 + 中间 200 ms 间隔后必须完成。
    await tick(6000 + 200 + 6000);
    expect(stepsOf(h)).toHaveLength(1);
    expect(stepsOf(h)[0]!.screenshotPath).toBeNull();
    expect(stepsOf(h)[0]!.context.screenshotError).toContain('截图超时');
  });

  it('截图第一次失败时自动重试一次，第二次成功则保留截图', async () => {
    const h = makeHarness();
    let calls = 0;
    h.adapter.captureImpl = async () => {
      calls += 1;
      if (calls === 1) throw new Error('DXGI 初始化失败（模拟）');
      return { png: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), width: 1280, height: 720 };
    };
    await start(h);
    click(h, 620, 310);
    // settle 300 ms → 第一次失败 → 等待 200 ms → 第二次成功。
    await tick(300 + 200 + 20);
    const steps = stepsOf(h);
    expect(calls).toBe(2);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.screenshotPath).not.toBeNull();
    expect(steps[0]!.context.screenshotError).toBeUndefined();
  });

  it('原生截图快路径直接写文件，不调用 desktopCapturer，PNG 尺寸写入标注', async () => {
    const adapter = new NativeCaptureAdapter();
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    let initialPath = '';
    adapter.captureToFileImpl = async (_display, absPath) => {
      if (!initialPath && !absPath.endsWith('.probe.png')) initialPath = absPath;
      mkdirSync(dirname(absPath), { recursive: true });
      writeFileSync(absPath, png);
      return { width: 1600, height: 900 };
    };
    const h = makeHarness(adapter);
    await start(h);
    click(h, 620, 310);
    // 300 ms 待定点击提交 → 原生后帧写入 → 120 ms 后做一次稳定探测（内容一致即停止）。
    await tick(305 + 140);

    const steps = stepsOf(h);
    expect(steps).toHaveLength(1);
    const step = steps[0]!;
    expect(adapter.nativeCalls).toBe(2);
    expect(adapter.captureCalls).toBe(0);
    expect(step.screenshotPath).not.toBeNull();
    expect(initialPath).toBe(join(h.paths.assetsDir, step.screenshotPath!));
    expect(readFileSync(initialPath).equals(png)).toBe(true);
    expect(step.imageWidth).toBe(1600);
    expect(step.imageHeight).toBe(900);
    expect(step.annotation.image).toEqual({ width: 1600, height: 900 });
    expect(step.context.screenshotError).toBeUndefined();
  });

  it('原生截图连续两次失败时保留占位步骤，不落半成品文件', async () => {
    const adapter = new NativeCaptureAdapter();
    adapter.captureToFileImpl = async () => {
      throw new Error('原生 GDI 失败（模拟）');
    };
    const h = makeHarness(adapter);
    await start(h);
    click(h, 620, 310);
    await tick(300 + 200 + 20);

    expect(adapter.nativeCalls).toBe(2);
    expect(adapter.captureCalls).toBe(0);
    const step = stepsOf(h)[0]!;
    expect(step.screenshotPath).toBeNull();
    expect(step.workflowState).toBe('ai_draft');
    expect(step.context.screenshotError).toContain('原生 GDI 失败');
    expect(h.controller.getState().warning).toContain('截图失败');
  });

  it('钩子启动失败时仍进入录制并降级为手动补步模式', async () => {
    const h = makeHarness();
    h.adapter.failStart = true;
    const started = await h.controller.start();
    expect(started.status).toBe('recording');
    expect(started.manualMode).toBe(true);
    expect(started.warning).toContain('手动补步模式');

    const step = await h.controller.addManualStep({ title: '手动打开设置' });
    expect(step.actionType).toBe('manual');
    expect(step.title).toBe('手动打开设置');
    expect(step.plainText).toBe('手动补录：手动打开设置。');
    expect(step.screenshotPath).not.toBeNull();
    expect(existsSync(join(h.paths.assetsDir, step.screenshotPath!))).toBe(true);
    expect(stepsOf(h)).toHaveLength(1);

    const stopped = await h.controller.stop();
    expect(stopped.status).toBe('idle');
    expect(h.adapter.stopCalls).toBe(1);
  });

  it('停止时钩子异常也不影响会话收尾', async () => {
    const h = makeHarness();
    h.adapter.failStop = true;
    await start(h);
    const state = await h.controller.stop();
    expect(state.status).toBe('idle');
    const session = h.db.prepare('SELECT * FROM recording_sessions').get() as RecordingSessionRow & {
      meta_json: string;
    };
    expect(session.status).toBe('stopped');
    expect(session.meta_json).toContain('stopWarning');
  });
});

describe('录制控制器：密码与敏感输入', () => {
  it('点击密码框自动生成锁定马赛克，sensitive_review 保持 unchecked；后续点击不与其合并', async () => {
    const h = makeHarness();
    h.adapter.pointElement = () => ({ window: WINDOW_A, element: passwordBox() });
    await start(h);
    click(h, 450, 310);
    await tick(200);
    click(h, 455, 312);
    await tick(300);

    const steps = stepsOf(h);
    expect(steps).toHaveLength(2);
    for (const step of steps) {
      expect(step.actionType).toBe('click');
      expect(step.sensitiveReview).toBe('unchecked');
      expect(step.annotation.shapes).toHaveLength(1);
      const shape = step.annotation.shapes[0]!;
      expect(shape.type).toBe('mosaic');
      if (shape.type === 'mosaic') {
        expect(shape.variant).toBe('solid');
        expect(shape.locked).toBe(true);
        expect(shape.x).toBeGreaterThanOrEqual(0);
        expect(shape.y).toBeGreaterThanOrEqual(0);
        expect(shape.x + shape.width).toBeLessThanOrEqual(1280);
        expect(shape.y + shape.height).toBeLessThanOrEqual(720);
      }
    }
    expect(steps[0]!.context.target).toBe('密码框');
    expect(steps[0]!.title).toBe('点击「密码框」');
  });

  it('密码框没有可用包围盒时用整图遮挡兜底', async () => {
    const h = makeHarness();
    h.adapter.pointElement = () => ({ window: WINDOW_A, element: passwordBox() });
    h.adapter.pointElement = () => ({
      window: WINDOW_A,
      element: passwordBox().value === null ? { ...passwordBox(), rectPhysical: null } : passwordBox(),
    });
    await start(h);
    click(h, 450, 310);
    await tick(300);
    const step = stepsOf(h)[0]!;
    const shape = step.annotation.shapes[0]!;
    expect(shape.type).toBe('mosaic');
    if (shape.type === 'mosaic') {
      expect(shape.x).toBe(0);
      expect(shape.y).toBe(0);
      expect(shape.width).toBe(1280);
      expect(shape.height).toBe(720);
      expect(shape.locked).toBe(true);
    }
    expect(step.context.maskFallback).toBe('full_image');
  });

  it('密码输入摘要固定为隐藏文案，字符不进入标题、正文、上下文或数据库', async () => {
    const h = makeHarness();
    h.adapter.pointElement = () => ({ window: WINDOW_A, element: passwordBox() });
    await start(h);
    click(h, 450, 310);
    await tick(400);
    h.adapter.focusedElement = passwordBox(null);
    h.adapter.window = WINDOW_A;
    const secret = 'S3cret!pw';
    for (const ch of secret) {
      key(h, keycodeOf(ch), { shiftKey: ch === '!' || (ch >= 'A' && ch <= 'Z') });
      await tick(120);
    }
    await tick(1500);

    const steps = stepsOf(h);
    expect(steps).toHaveLength(2);
    const inputStep = steps[1]!;
    expect(inputStep.actionType).toBe('input');
    expect(inputStep.context.inputKind).toBe('password');
    expect(inputStep.context.passwordInput).toBe(true);
    expect(inputStep.context.inputSummary ?? null).toBeNull();
    expect(inputStep.title).toBe('输入密码');
    expect(inputStep.plainText).toBe('在「密码框」中输入了密码（内容已隐藏）。');
    expect(inputStep.annotation.shapes).toHaveLength(1);
    expect(inputStep.sensitiveReview).toBe('unchecked');

    const dump = JSON.stringify({
      title: inputStep.title,
      plainText: inputStep.plainText,
      richText: inputStep.richText,
      context: inputStep.context,
    });
    expect(dump).not.toContain(secret);
    expect(dump.toLowerCase()).not.toContain('s3cret');
    // 点击步骤在密码输入介入后，后续点击不再与其合并
    await h.controller.stop();
  });

  function keycodeOf(ch: string): number {
    const map: Record<string, number> = {
      a: 30,
      b: 48,
      c: 46,
      d: 32,
      e: 18,
      f: 33,
      g: 34,
      h: 35,
      i: 23,
      j: 36,
      k: 37,
      l: 38,
      m: 50,
      n: 49,
      o: 24,
      p: 25,
      q: 16,
      r: 19,
      s: 31,
      t: 20,
      u: 22,
      v: 47,
      w: 17,
      x: 45,
      y: 21,
      z: 44,
      '1': 2,
      '2': 3,
      '3': 4,
      '4': 5,
      '5': 6,
      '6': 7,
      '7': 8,
      '8': 9,
      '9': 10,
      '0': 11,
      '!': 2,
    };
    return map[ch.toLowerCase()] ?? 0;
  }
});

describe('录制控制器：输入附着与快捷键/窗口切换', () => {
  it('点击文本输入框后 3 秒内打字：输入附着到点击步骤，用前后值差分生成摘要', async () => {
    const h = makeHarness();
    h.adapter.pointElement = () => ({ window: WINDOW_A, element: textBox('') });
    await start(h);
    click(h, 450, 260);
    await tick(100);
    const box = textBox('');
    h.adapter.focusedElement = box;
    const text = 'python';
    const map: Record<string, number> = { p: 25, y: 21, t: 20, h: 35, o: 24, n: 49 };
    for (const ch of text) {
      key(h, map[ch]!);
      box.value = (box.value ?? '') + ch;
      await tick(60);
    }
    await tick(1500);

    const steps = stepsOf(h);
    expect(steps).toHaveLength(1);
    const step = steps[0]!;
    expect(step.actionType).toBe('click');
    expect(step.title).toBe('点击「搜索框」，输入「python」');
    expect(step.plainText).toBe('在「示例窗口」中点击「搜索框」区域。 在「搜索框」中输入「python」。');
    expect(step.context.inputKind).toBe('text');
    expect(step.context.inputSummary).toBe('python');
    expect(step.context.inputCount).toBe(6);
    expect(step.revision).toBe(2);
    expect(step.workflowState).toBe('ai_draft');
    expect(step.textSource).toBe('template');

    // 输入介入后，再点击同一位置不会合并进这个步骤
    click(h, 450, 260);
    await tick(350);
    expect(stepsOf(h)).toHaveLength(2);
    expect(stepsOf(h)[1]!.context.clickCount).toBe(1);
  });

  it('点击 3 秒后再打字不附着：生成独立输入步骤', async () => {
    const h = makeHarness();
    h.adapter.pointElement = () => ({ window: WINDOW_A, element: textBox('') });
    await start(h);
    click(h, 450, 260);
    await tick(3300);
    const box = textBox('');
    h.adapter.focusedElement = box;
    key(h, 25);
    box.value = 'p';
    await tick(1500);
    const steps = stepsOf(h);
    expect(steps).toHaveLength(2);
    expect(steps[0]!.actionType).toBe('click');
    expect(steps[1]!.actionType).toBe('input');
    expect(steps[1]!.context.inputKind).toBe('unknown');
    expect(steps[1]!.title).toBe('输入一段文本');
    expect(steps[1]!.plainText).toContain('未采集');
    expect(steps[1]!.screenshotPath).not.toBeNull();
  });

  it('组合键生成快捷键步骤；控制器忽略应用自身热键', async () => {
    const h = makeHarness(new FakeAdapter(), ['Ctrl+Alt+S']);
    await start(h);
    key(h, 46, { ctrlKey: true });
    await tick(0);
    const steps = stepsOf(h);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.actionType).toBe('shortcut');
    expect(steps[0]!.title).toBe('按下 Ctrl+C');
    expect(steps[0]!.context.shortcut).toBe('Ctrl+C');

    key(h, 31, { ctrlKey: true, altKey: true }); // Ctrl+Alt+S：应用热键
    await tick(0);
    expect(stepsOf(h)).toHaveLength(1);
    expect(keyLabel(31)).toBe('S');
  });

  it('Windows 扩展键的 0xEE00 键码能映射为可读键名', () => {
    // uiohook-napi 在 Windows 上对方向键/翻页键等返回 0xEE00 | 扫描码。
    expect(keyLabel(61001)).toBe('PageUp');
    expect(keyLabel(61009)).toBe('PageDown');
    expect(keyLabel(60999)).toBe('Home');
    expect(keyLabel(61007)).toBe('End');
    expect(keyLabel(61010)).toBe('Insert');
    expect(keyLabel(61011)).toBe('Delete');
    expect(keyLabel(61000)).toBe('ArrowUp');
    expect(keyLabel(61008)).toBe('ArrowDown');
    expect(keyLabel(61003)).toBe('ArrowLeft');
    expect(keyLabel(61005)).toBe('ArrowRight');
    // 保留 Linux 风格键码的兼容映射。
    expect(keyLabel(3665)).toBe('PageDown');
    expect(keyLabel(57419)).toBe('ArrowLeft');
  });

  it('由点击引起的窗口切换并入点击步骤上下文，不另起窗口切换步骤', async () => {
    const h = makeHarness();
    await start(h);
    click(h, 620, 310);
    await tick(350);
    h.adapter.window = WINDOW_B;
    h.adapter.pointElement = () => ({ window: WINDOW_B, element: element({ name: '应用' }) });
    click(h, 610, 300);
    await tick(350);

    const steps = stepsOf(h);
    expect(steps.map((s) => s.actionType)).toEqual(['click', 'click']);
    expect(steps.map((s) => s.orderIndex)).toEqual([0, 1]);
    expect(steps[1]!.context.previousWindowTitle).toBe('示例窗口');
    expect(steps[1]!.context.windowKey).toBe('hwnd:200');
    expect(steps[1]!.context.window?.title).toBe('系统设置');
    expect(steps[1]!.context.target).toBe('应用');
  });

  it('暂停期间忽略事件，继续后点击不与暂停前的步骤合并；时长不计暂停', async () => {
    const h = makeHarness();
    await start(h);
    click(h, 620, 310);
    await tick(350);
    const paused = await h.controller.pause();
    expect(paused.status).toBe('paused');
    click(h, 620, 310);
    await tick(500);
    const resumed = await h.controller.resume();
    expect(resumed.status).toBe('recording');
    click(h, 620, 310);
    await tick(200);
    const stopped = await h.controller.stop();
    expect(stopped.status).toBe('idle');
    expect(stepsOf(h)).toHaveLength(2);
    const session = h.db.prepare('SELECT * FROM recording_sessions').get() as RecordingSessionRow;
    // t=0 开始；350ms 暂停；暂停 500ms；继续后 200ms 停止 → 550ms
    expect(session.duration_ms).toBe(550);
  });

  it('停止时冲刷正在输入的附着输入段', async () => {
    const h = makeHarness();
    h.adapter.pointElement = () => ({ window: WINDOW_A, element: textBox('') });
    await start(h);
    click(h, 450, 260);
    await tick(350);
    const box = textBox('');
    h.adapter.focusedElement = box;
    for (const [ch, code] of [
      ['a', 30],
      ['b', 48],
      ['c', 46],
    ] as const) {
      key(h, code);
      box.value = (box.value ?? '') + ch;
    }
    // 不触发 1.5 秒空闲定时器，直接停止。
    await h.controller.stop();
    const steps = stepsOf(h);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.context.inputSummary).toBe('abc');
    expect(steps[0]!.title).toBe('点击「搜索框」，输入「abc」');
  });

  it('钩子队列超过上限时丢弃最旧事件并给出可见警告', async () => {
    const h = makeHarness();
    // 让截图挂起，制造队列积压。
    h.adapter.captureImpl = () => new Promise(() => undefined);
    await start(h);
    click(h, 620, 310);
    await tick(300);
    // 第一条事件正在截图；随后灌入超过上限的点击事件。
    for (let i = 0; i < 4096 + 5; i += 1) {
      h.controller.handleKeyDown({
        ts: Date.now(),
        keycode: 2,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      });
    }
    expect(h.controller.getState().warning).toContain('事件到达过快');
    // 挂起的截图会在两次 6 秒超时后退化为占位，队列随后收尾。
    await tick(6000 + 200 + 6000);
    await tick(2000);
  });
});

describe('录制增强：自有点击过滤、拖拽、右键、滚动、独立按键与双帧', () => {
  it('落在自有窗口矩形内的点击与手动补一步不产生重复点击步骤', async () => {
    const h = makeHarness();
    h.controller.setOwnWindowRects([{ x: 0, y: 0, width: 400, height: 100 }]);
    await start(h);
    mouseDown(h, 120, 40, 'left');
    mouseUp(h, 120, 40);
    mouseDown(h, 120, 40, 'right');
    await tick(400);
    expect(stepsOf(h)).toHaveLength(0);

    // 模拟点击 HUD「补一步」：只有手动步骤本身，前后没有点击/窗口切换步骤。
    const manual = await h.controller.addManualStep({ title: '补一步：打开设置' });
    await tick(50);
    expect(manual.actionType).toBe('manual');
    expect(manual.title).toContain('补一步');
    const steps = stepsOf(h);
    expect(steps.map((s) => s.actionType)).toEqual(['manual']);
    expect(steps[0]!.context.manual).toBe(true);
  });

  it('左键长距离拖动记为 drag 步骤，并保存操作前画面', async () => {
    const h = makeHarness();
    await start(h);
    mouseDown(h, 600, 300);
    mouseUp(h, 760, 300, 600, 300);
    await tick(450);
    const steps = stepsOf(h);
    expect(steps.map((s) => s.actionType)).toEqual(['drag']);
    const step = steps[0]!;
    expect(step.title).toBe('拖动「确定」');
    expect(step.plainText).toContain('拖动');
    expect(step.context.dragFrom).toEqual({ x: 600, y: 300 });
    expect(step.context.dragTo).toEqual({ x: 760, y: 300 });
    expect(step.context.dragDistanceDip).toBe(160);
    expect(step.context.beforeScreenshotPath).toMatch(/\.before\.png$/);
    expect(existsSync(join(h.paths.assetsDir, step.context.beforeScreenshotPath!))).toBe(true);
  });

  it('右键生成 right_click 步骤，包含操作前与操作后两张截图', async () => {
    const h = makeHarness();
    await start(h);
    mouseDown(h, 620, 310, 'right');
    await tick(400);
    const steps = stepsOf(h);
    expect(steps.map((s) => s.actionType)).toEqual(['right_click']);
    expect(steps[0]!.title).toBe('右键点击「确定」');
    expect(steps[0]!.context.beforeScreenshotPath).toMatch(/\.before\.png$/);
    expect(steps[0]!.screenshotPath).toMatch(/\.png$/);
    expect(existsSync(join(h.paths.assetsDir, steps[0]!.screenshotPath!))).toBe(true);
  });

  it('同方向连续滚轮合并为一步 scroll，按空闲阈值收口', async () => {
    const h = makeHarness();
    await start(h);
    wheel(h, 'down', 3);
    await tick(100);
    wheel(h, 'down', 2);
    await tick(520);
    const steps = stepsOf(h);
    expect(steps.map((s) => s.actionType)).toEqual(['scroll']);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.title).toBe('向下滚动页面');
    expect(steps[0]!.context.scrollDirection).toBe('down');
    expect(steps[0]!.context.scrollSteps).toBe(5);
    expect(steps[0]!.context.beforeScreenshotPath).toMatch(/\.before\.png$/);
  });

  it('详细模式下独立按键合并为 key 步骤；精简模式忽略导航键与滚轮', async () => {
    const h = makeHarness();
    await start(h);
    key(h, 3665); // PageDown
    await tick(100);
    key(h, 3665);
    await tick(850);
    const steps = stepsOf(h);
    expect(steps.map((s) => s.actionType)).toEqual(['key']);
    expect(steps[0]!.title).toBe('按下 PageDown → PageDown');
    expect(steps[0]!.context.keyNames).toEqual(['PageDown', 'PageDown']);
    expect(steps[0]!.context.keyCount).toBe(2);
    expect(steps[0]!.context.beforeScreenshotPath).toMatch(/\.before\.png$/);

    const brief = makeHarness();
    await start(brief);
    brief.controller.setCaptureMode('brief');
    wheel(brief, 'down', 3);
    key(brief, 3665);
    mouseDown(brief, 620, 310, 'right');
    await tick(900);
    expect(stepsOf(brief)).toHaveLength(0);
    // 精简模式仍保留左键点击（拖拽被当作点击处理）。
    mouseDown(brief, 620, 310);
    mouseUp(brief, 760, 310, 620, 310);
    await tick(400);
    const briefSteps = stepsOf(brief);
    expect(briefSteps.map((s) => s.actionType)).toEqual(['click']);
  });

  it('独立窗口切换停留约 500ms 才生成 window_switch 步骤', async () => {
    const h = makeHarness();
    await start(h);
    h.adapter.window = WINDOW_B;
    h.adapter.pointElement = () => ({ window: WINDOW_B, element: element({ name: '应用' }) });
    await tick(350 + 350 + 500 + 150);
    const steps = stepsOf(h);
    expect(steps.map((s) => s.actionType)).toEqual(['window_switch']);
    expect(steps[0]!.title).toBe('切换到「系统设置」');
    expect(steps[0]!.context.previousWindowTitle).toBe('示例窗口');
    expect(steps[0]!.context.windowKey).toBe('hwnd:200');
  });

  it('关闭操作前帧后不保存 before 截图；合并的快速连点不残留多余预取文件', async () => {
    const off = makeHarness();
    off.controller.setCaptureBeforeFrame(false);
    await start(off);
    mouseDown(off, 620, 310);
    mouseUp(off, 620, 310);
    await tick(400);
    const offStep = stepsOf(off)[0]!;
    expect(offStep.actionType).toBe('click');
    expect(offStep.context.beforeScreenshotPath).toBeUndefined();

    const h = makeHarness();
    await start(h);
    mouseDown(h, 620, 310);
    mouseUp(h, 620, 310);
    await tick(100);
    mouseDown(h, 626, 312);
    mouseUp(h, 626, 312);
    await tick(450);
    const steps = stepsOf(h);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.context.clickCount).toBe(2);
    expect(steps[0]!.context.beforeScreenshotPath).toMatch(/\.before\.png$/);
    const tutorialDir = join(h.paths.assetsDir, 'tutorials', steps[0]!.tutorialId);
    const files = readdirSync(tutorialDir);
    expect(files.filter((name) => name.startsWith('pre_'))).toEqual([]);
    expect(files.filter((name) => name.endsWith('.before.png'))).toHaveLength(1);
  });
});
