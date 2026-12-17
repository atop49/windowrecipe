// 录制增强端到端验收：全局钩子采集（右键/拖拽/滚轮/按键/独立切窗）、双帧截图、
// HUD 胶囊（悬停展开/自动收起/不抢焦点/自身点击过滤）、编辑器前后帧切换与采集偏好。
//
// 运行前：npm run build（需已构建 out/），运行：npm run test:e2e:recording
// 可选：设置 WR_E2E_EXE 指向打包版 WindowRecipe.exe，WR_E2E_OUT 指定证据输出目录。
// 说明：使用真实的系统级鼠标/键盘输入（通过 tests/e2e/tools/OsInput.cs 编译的测试工具），
// 不依赖全局热键是否被其它实例占用；开始/停止录制走 windowRecipe API 或真实点击 HUD。
import { _electron as electron } from 'playwright';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, '../..');
const electronPath = require('electron');
const packagedExe = process.env.WR_E2E_EXE ? path.resolve(process.env.WR_E2E_EXE) : null;
const fixture = path.join(__dirname, 'fixtures', 'recording-v2-target');
const fixture2 = path.join(__dirname, 'fixtures', 'input-target');
const artifacts = process.env.WR_E2E_OUT
  ? path.resolve(process.env.WR_E2E_OUT)
  : path.join(__dirname, '..', 'e2e-artifacts', 'recording-v2');
const osInput = path.join(artifacts, 'OsInput.exe');
const osInputSource = path.join(__dirname, 'tools', 'OsInput.cs');
fs.mkdirSync(artifacts, { recursive: true });

if (process.platform !== 'win32') {
  console.error('录制增强 E2E 仅支持 Windows。');
  process.exit(2);
}
function ensureOsInput() {
  const compiled = fs.statSync(osInput, { throwIfNoEntry: false });
  const source = fs.statSync(osInputSource);
  if (compiled && compiled.mtimeMs >= source.mtimeMs) return;
  const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
  const result = spawnSync(csc, ['/nologo', '/optimize+', '/target:exe', `/out:${osInput}`, osInputSource], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`编译 OsInput 测试工具失败：${(result.stderr || result.stdout || '').slice(0, 500)}`);
  }
}
ensureOsInput();

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-recording-e2e-'));
const env = { ...process.env, WR_USER_DATA_DIR: dataDir };
delete env.ELECTRON_RUN_AS_NODE;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;

function log(label, ...extra) {
  console.log(label + (extra.length ? ' | ' + extra.join(' | ') : ''));
}
function check(name, condition, extra = '') {
  if (!condition) throw new Error(`ASSERT FAILED: ${name}${extra ? ' | ' + extra : ''}`);
  passed += 1;
  console.log(`  ok ${passed} - ${name}${extra ? ' | ' + extra : ''}`);
}
function osRun(args) {
  const r = spawnSync(osInput, args.map(String), { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) console.log('OsInput error', args, r.stderr);
  return (r.stdout || '').trim();
}
async function until(read, predicate, label, timeout = 15000, interval = 150) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await read();
      if (predicate(last)) return last;
    } catch (e) {
      last = String(e);
    }
    await sleep(interval);
  }
  throw new Error(`TIMEOUT ${label}: ${JSON.stringify(last)?.slice(0, 600)}`);
}
async function callApi(page, apiPath, ...args) {
  return page.evaluate(
    async ({ apiPath, args }) => {
      const parts = apiPath.split('.');
      const key = parts.pop();
      let parent = window.windowRecipe;
      for (const part of parts) parent = parent[part];
      return await parent[key](...args);
    },
    { apiPath, args },
  );
}
async function shot(page, name) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const result = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(artifacts, name), Buffer.from(result.data, 'base64'));
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}
async function getRect(hwnd) {
  const v = osRun(['rect', hwnd]).split(',').map(Number);
  return { l: v[0], t: v[1], r: v[2], b: v[3], cw: v[4], ch: v[5], cx: v[6], cy: v[7] };
}
async function domPoint(page, hwnd, selector) {
  const r = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error('no element ' + sel);
    const b = el.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: window.innerWidth, h: window.innerHeight };
  }, selector);
  const rect = await getRect(hwnd);
  // Device scale between CSS pixels and physical client pixels is uniform.
  const sx = rect.cw / r.w;
  const sy = rect.ch / r.h;
  return { x: Math.round(rect.cx + r.x * sx), y: Math.round(rect.cy + r.y * sy) };
}
async function getHwnd(eApp) {
  return eApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE(0).toString(),
  );
}
function killTree(child) {
  if (child && child.pid)
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
}

let app, target, target2;
try {
  target = await electron.launch({
    executablePath: electronPath,
    args: [fixture, `--user-data-dir=${path.join(dataDir, 'target-profile')}`],
    cwd: root,
    env,
    timeout: 30000,
  });
  const targetPage = await target.firstWindow();
  await targetPage.waitForLoadState('domcontentloaded');
  await sleep(600);
  const targetHwnd = await getHwnd(target);
  osRun(['focus', targetHwnd]);
  await sleep(400);
  if (osRun(['fg']) !== targetHwnd) {
    const r = await getRect(targetHwnd);
    osRun(['click', r.cx + r.cw / 2, r.cy + r.ch - 40]);
    await sleep(400);
  }
  log('target', targetHwnd, 'fg', osRun(['fg']));

  app = await electron.launch(
    packagedExe
      ? { executablePath: packagedExe, args: [], env, timeout: 30000 }
      : { executablePath: electronPath, args: [root], cwd: root, env, timeout: 30000 },
  );
  const page = await until(
    async () => {
      for (const p of app.windows()) {
        if (
          await p
            .locator('aside.sidebar')
            .count()
            .catch(() => 0)
        )
          return p;
      }
      return null;
    },
    Boolean,
    'main window',
    20000,
  );
  await sleep(400);
  await shot(page, '01-library.png');

  // Focus target again before recording regardless of focus stolen by app launch.
  osRun(['focus', targetHwnd]);
  await sleep(400);
  check('目标窗口在前台', osRun(['fg']) === targetHwnd, `fg=${osRun(['fg'])}`);

  const started = await callApi(page, 'recording.start');
  check('开始录制', started.ok, JSON.stringify(started).slice(0, 200));
  const tutorialId = started.value.tutorialId;
  await sleep(900);
  const hudPage = await until(
    async () => app.windows().find((p) => p.url().includes('#/hud') || p.url().includes('#hud')),
    Boolean,
    'hud page',
    8000,
  );
  await hudPage.locator('.hud-page').waitFor({ timeout: 6000 });
  const hudInfo = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('hud'));
    if (!w) return null;
    return {
      hwnd: w.getNativeWindowHandle().readBigUInt64LE(0).toString(),
      bounds: w.getBounds(),
      visible: w.isVisible(),
      focusable: w.isFocusable(),
      contentProtection: typeof w.isContentProtected === 'function' ? w.isContentProtected() : null,
    };
  });
  log('hudInfo', JSON.stringify(hudInfo));
  check(
    'HUD 可见且不可获取焦点',
    Boolean(hudInfo?.visible && hudInfo?.focusable === false),
    JSON.stringify(hudInfo),
  );
  const mainVisible = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes('hud'));
    return w?.isVisible();
  });
  check('录制中主窗隐藏', mainVisible === false);
  check(
    'HUD 默认收起尺寸约 176×40',
    Math.abs(hudInfo.bounds.width - 176) <= 1 && hudInfo.bounds.height === 40,
    JSON.stringify(hudInfo.bounds),
  );
  check(
    'HUD 默认位于右上角附近',
    hudInfo.bounds.x + hudInfo.bounds.width > 1000 && hudInfo.bounds.y < 60,
    JSON.stringify(hudInfo.bounds),
  );
  const collapsedClass = await hudPage.evaluate(() => document.querySelector('.hud-page')?.className || '');
  check('HUD DOM 处于收起态', collapsedClass.includes('is-collapsed'), collapsedClass);
  check('收起时不渲染操作按钮', (await hudPage.locator('.hud-btn').count()) === 0);
  await shot(hudPage, '02-hud-collapsed.png');

  // 悬停 HUD → 展开
  const hr = await getRect(hudInfo.hwnd);
  osRun(['pos', Math.round((hr.l + hr.r) / 2), Math.round((hr.t + hr.b) / 2)]);
  await until(
    () =>
      app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('hud'));
        return w ? w.getBounds().width : 0;
      }),
    (w) => w > 400,
    'HUD hover expand',
    4000,
  );
  await sleep(400);
  const expanded = await hudPage.evaluate(() => ({
    cls: document.querySelector('.hud-page')?.className || '',
    buttons: [...document.querySelectorAll('.hud-btn')].map((b) => (b.textContent || '').trim()),
  }));
  log('expanded', JSON.stringify(expanded));
  check(
    '悬停后 HUD 展开并出现 补一步/暂停/停止',
    expanded.cls.includes('is-expanded') && expanded.buttons.length === 3,
    JSON.stringify(expanded),
  );
  check('悬停不抢焦点：目标窗口仍是前台', osRun(['fg']) === targetHwnd, `fg=${osRun(['fg'])}`);
  await shot(hudPage, '03-hud-expanded.png');

  // 系统级点击 HUD「补一步」
  const plusPt = await domPoint(hudPage, hudInfo.hwnd, '.hud-actions .hud-btn');
  osRun(['click', plusPt.x, plusPt.y]);
  log('clicked hud plus at', JSON.stringify(plusPt));
  await until(
    async () => {
      const r = await callApi(page, 'tutorials.get', tutorialId);
      return r.ok ? r.value.steps : [];
    },
    (steps) => steps.some((s) => s.actionType === 'manual'),
    'manual step from HUD',
    8000,
  );
  await sleep(900);
  let detail = (await callApi(page, 'tutorials.get', tutorialId)).value;
  log(
    'after plus',
    JSON.stringify(
      detail.steps.map((s) => ({
        type: s.actionType,
        title: s.title,
        before: Boolean(s.context.beforeScreenshotPath),
      })),
    ),
  );
  check(
    '点击 HUD 补一步只新增 1 个手动步骤',
    detail.steps.length === 1 && detail.steps[0].actionType === 'manual',
    `steps=${detail.steps.length}`,
  );
  check('点击 HUD 补一步不改变前台窗口', osRun(['fg']) === targetHwnd, `fg=${osRun(['fg'])}`);

  // 移开鼠标 → 约 2 秒后自动收起
  const away = await domPoint(targetPage, targetHwnd, '#btn-blank');
  osRun(['pos', away.x, away.y]);
  await until(
    () =>
      app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('hud'));
        return w ? w.getBounds().width : 0;
      }),
    (w) => w > 100 && w < 300,
    'HUD auto collapse',
    5000,
  );
  const hudCollapsed2 = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('hud'));
    return w.getBounds();
  });
  check(
    '移出约 2 秒后 HUD 自动收起',
    hudCollapsed2.width === 176 && hudCollapsed2.height === 40,
    JSON.stringify(hudCollapsed2),
  );

  // 拖动 HUD：悬停展开后按住左侧拖动柄移动，收起后位置持久化到 settings.json；
  // 随后拖回原位，保证后续系统级点击不被展开的 HUD 遮挡。
  const hudBounds = () =>
    app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('hud'));
      return w ? w.getBounds() : null;
    });
  async function hoverHudExpanded() {
    const rect = await getRect(hudInfo.hwnd);
    osRun(['pos', Math.round((rect.l + rect.r) / 2), Math.round((rect.t + rect.b) / 2)]);
    await until(hudBounds, (b) => Boolean(b) && b.width > 400, 'HUD hover expand for drag', 4000);
    await sleep(300);
  }
  await hoverHudExpanded();
  const expandedBefore = await hudBounds();
  const gripPt = await domPoint(hudPage, hudInfo.hwnd, '.hud-drag');
  osRun(['drag', gripPt.x, gripPt.y, gripPt.x - 300, gripPt.y + 80, 20]);
  await until(
    hudBounds,
    (b) => Boolean(b) && (b.x !== expandedBefore.x || b.y !== expandedBefore.y),
    'HUD dragged to new position',
    4000,
  );
  const movedExpanded = await hudBounds();
  check(
    'HUD 可拖动到新位置',
    movedExpanded.x < expandedBefore.x - 80 && movedExpanded.y > expandedBefore.y + 20,
    `${JSON.stringify(expandedBefore)} -> ${JSON.stringify(movedExpanded)}`,
  );
  osRun(['pos', away.x, away.y]);
  await until(hudBounds, (b) => Boolean(b) && b.width > 100 && b.width < 300, 'HUD 拖动后自动收起', 5000);
  const draggedCollapsed = await hudBounds();
  await sleep(800);
  const savedSettings = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
  const savedHud = savedSettings.extra?.hudPosition;
  check(
    'HUD 位置已持久化到设置',
    Boolean(savedHud) &&
      Math.abs(savedHud.x - draggedCollapsed.x) <= 2 &&
      Math.abs(savedHud.y - draggedCollapsed.y) <= 2,
    `${JSON.stringify(savedHud)} vs ${JSON.stringify(draggedCollapsed)}`,
  );
  await hoverHudExpanded();
  const gripBack = await domPoint(hudPage, hudInfo.hwnd, '.hud-drag');
  osRun(['drag', gripBack.x, gripBack.y, gripBack.x + 300, gripBack.y - 80, 20]);
  await until(
    hudBounds,
    (b) => Boolean(b) && Math.abs(b.x - expandedBefore.x) <= 4 && Math.abs(b.y - expandedBefore.y) <= 4,
    'HUD dragged back',
    4000,
  );
  osRun(['pos', away.x, away.y]);
  await until(hudBounds, (b) => Boolean(b) && b.width > 100 && b.width < 300, 'HUD 拖回后自动收起', 5000);
  const restored = await hudBounds();
  check(
    '拖回后 HUD 恢复原位',
    Math.abs(restored.x - hudCollapsed2.x) <= 4 && Math.abs(restored.y - hudCollapsed2.y) <= 4,
    JSON.stringify(restored),
  );
  await sleep(500);

  async function stepsNow() {
    const r = await callApi(page, 'tutorials.get', tutorialId);
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.value.steps;
  }
  async function waitType(type, count, label, timeout = 10000) {
    return until(
      () => stepsNow(),
      (steps) => steps.filter((s) => s.actionType === type).length >= count,
      label,
      timeout,
    );
  }

  // 1) 普通点击「空白区域」
  const blankPt = await domPoint(targetPage, targetHwnd, '#btn-blank');
  osRun(['click', blankPt.x, blankPt.y]);
  await waitType('click', 1, 'click blank');

  // 2) 点击备注输入区并输入 abc + Enter：输入附着到点击步骤
  const editorPt = await domPoint(targetPage, targetHwnd, '#editor');
  osRun(['click', editorPt.x, editorPt.y]);
  await sleep(250);
  osRun(['keys', 0x41, 0x42, 0x43, 0x0d, 100]);
  waitType('click', 2, 'click editor');
  await until(
    async () => (await stepsNow()).find((s) => s.actionType === 'click' && s.context.inputSummary === 'abc'),
    Boolean,
    'attached input abc',
    6000,
  );

  // 3) 右键「确认保存」
  const okPt = await domPoint(targetPage, targetHwnd, '#btn-ok');
  osRun(['click', okPt.x, okPt.y, 'right']);
  await waitType('right_click', 1, 'right click');

  // 4) 从「确认保存」拖到「取消操作」
  const cancelPt = await domPoint(targetPage, targetHwnd, '#btn-cancel');
  osRun(['drag', okPt.x, okPt.y, cancelPt.x, cancelPt.y, 14]);
  await waitType('drag', 1, 'drag');

  // 5) 在「日志列表」上滚轮向下 4 格
  const scrollerPt = await domPoint(targetPage, targetHwnd, '#scroller');
  osRun(['wheel', scrollerPt.x, scrollerPt.y, -120, 4, 70]);
  await waitType('scroll', 1, 'scroll');
  await sleep(700);

  // 6) 独立按键 PageDown ×2（先点击「空白区域」给按钮焦点）
  const blank2 = await domPoint(targetPage, targetHwnd, '#btn-blank');
  osRun(['click', blank2.x, blank2.y]);
  await waitType('click', 3, 'click blank2');
  osRun(['keys', 34, 34, 140]);
  await waitType('key', 1, 'standalone key');
  await sleep(500);

  // 7) 独立窗口切换：把另一个测试窗口切到前台并停留
  target2 = await electron.launch({
    executablePath: electronPath,
    args: [fixture2, `--user-data-dir=${path.join(dataDir, 'target2-profile')}`],
    cwd: root,
    env,
    timeout: 30000,
  });
  const target2Page = await target2.firstWindow();
  await target2Page.waitForLoadState('domcontentloaded');
  await sleep(500);
  const target2Hwnd = await getHwnd(target2);
  for (let i = 0; i < 4 && osRun(['fg']) !== target2Hwnd; i += 1) {
    osRun(['focus', target2Hwnd]);
    await sleep(450);
  }
  log('target2 focus', target2Hwnd, 'fg', osRun(['fg']));
  check('第二个测试窗口已切换到前台', osRun(['fg']) === target2Hwnd, `fg=${osRun(['fg'])}`);
  const beforeSwitchTypes = (await stepsNow()).map((s) => `${s.actionType}:${s.title}`.slice(0, 46));
  log('steps before switch', JSON.stringify(beforeSwitchTypes));
  await sleep(2200);
  const afterSwitch = await stepsNow();
  log(
    'steps after switch',
    JSON.stringify(afterSwitch.map((s) => `${s.actionType}:${s.title}`.slice(0, 46))),
  );
  await waitType('window_switch', 1, 'standalone window switch', 8000);
  await sleep(300);

  const beforeStop = await stepsNow();
  log(
    'before stop',
    JSON.stringify(
      beforeStop.map((s) => ({
        type: s.actionType,
        title: s.title,
        before: Boolean(s.context.beforeScreenshotPath),
      })),
    ),
  );
  await shot(targetPage, '04-target-during-recording.png');
  check('HUD 启用防捕获保护', hudInfo.contentProtection === true, String(hudInfo.contentProtection));

  // 8) HUD 暂停 / 继续（真实点击，不应产生任何步骤）
  const hudR = await getRect(hudInfo.hwnd);
  osRun(['pos', Math.round((hudR.l + hudR.r) / 2), Math.round((hudR.t + hudR.b) / 2)]);
  await until(
    () =>
      app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('hud'));
        return w ? w.getBounds().width : 0;
      }),
    (w) => w > 400,
    'HUD hover expand for pause',
    4000,
  );
  await sleep(350);
  const pausePt = await domPoint(hudPage, hudInfo.hwnd, '.hud-actions .hud-btn:nth-child(2)');
  osRun(['click', pausePt.x, pausePt.y]);
  await until(
    async () => (await callApi(page, 'recording.state')).value?.status,
    (s) => s === 'paused',
    'paused',
    5000,
  );
  await sleep(450);
  check(
    'HUD 暂停不产生步骤且不抢焦点',
    (await stepsNow()).length === beforeStop.length && osRun(['fg']) === target2Hwnd,
    `steps=${(await stepsNow()).length} fg=${osRun(['fg'])}`,
  );
  const resumePt = await domPoint(hudPage, hudInfo.hwnd, '.hud-actions .hud-btn:nth-child(2)');
  osRun(['click', resumePt.x, resumePt.y]);
  await until(
    async () => (await callApi(page, 'recording.state')).value?.status,
    (s) => s === 'recording',
    'resumed',
    5000,
  );
  await sleep(450);
  check(
    'HUD 继续录制不产生步骤',
    (await stepsNow()).length === beforeStop.length,
    `steps=${(await stepsNow()).length}`,
  );

  // 9) 通过 HUD 停止（真实点击；若已自动收起则先悬停展开）
  const hudExpanded = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('hud'));
    const b = w.getBounds();
    return { w: b.width, h: b.height };
  });
  if (hudExpanded.w <= 176) {
    osRun(['pos', Math.round((hudR.l + hudR.r) / 2), Math.round((hudR.t + hudR.b) / 2)]);
    await sleep(700);
  }
  const stopPt = await domPoint(hudPage, hudInfo.hwnd, '.hud-btn.stop');
  osRun(['click', stopPt.x, stopPt.y]);
  await until(
    async () => page.url(),
    (url) => url.includes('#/editor/' + tutorialId),
    'editor after stop',
    12000,
  );
  await sleep(600);
  const finalDetail = (await callApi(page, 'tutorials.get', tutorialId)).value;
  log('final steps', JSON.stringify(finalDetail.steps.map((s) => ({ type: s.actionType, title: s.title }))));
  check(
    '停止后步骤数不变（HUD 停止点击未入步骤）',
    finalDetail.steps.length === beforeStop.length,
    `${beforeStop.length} -> ${finalDetail.steps.length}`,
  );
  const types = finalDetail.steps.map((s) => s.actionType);
  check(
    '包含全部预期动作类型',
    ['manual', 'click', 'right_click', 'drag', 'scroll', 'key', 'window_switch'].every((t) =>
      types.includes(t),
    ),
    types.join(','),
  );
  const attached = finalDetail.steps.find(
    (s) => s.actionType === 'click' && s.context.inputSummary === 'abc',
  );
  check(
    '输入 abc 附着到点击步骤',
    Boolean(attached && attached.title.includes('abc')),
    attached?.title || 'missing',
  );
  const keyStep = finalDetail.steps.find((s) => s.actionType === 'key');
  check(
    '两次 PageDown 合并为一步 key',
    Boolean(keyStep && keyStep.context.keyCount === 2),
    JSON.stringify(keyStep?.context.keyNames),
  );
  const scrollStep = finalDetail.steps.find((s) => s.actionType === 'scroll');
  check(
    '四次滚轮合并为一步 scroll（4 格）',
    scrollStep?.context.scrollSteps === 4,
    String(scrollStep?.context.scrollSteps),
  );
  const dragStep = finalDetail.steps.find((s) => s.actionType === 'drag');
  check(
    '拖动生成 drag 并记录距离',
    Boolean(dragStep && dragStep.context.dragDistanceDip > 20),
    JSON.stringify(dragStep?.context.dragDistanceDip),
  );
  const switchStep = finalDetail.steps.find((s) => s.actionType === 'window_switch');
  check(
    '独立窗口切换标题正确',
    switchStep?.title.includes('WindowRecipe 输入测试目标') === true,
    switchStep?.title || 'missing',
  );
  // every step with before path must have the file; all screenshots exist
  const missing = [];
  let withBefore = 0;
  for (const step of finalDetail.steps) {
    for (const rel of [step.screenshotPath, step.context.beforeScreenshotPath].filter(Boolean)) {
      if (!fs.existsSync(path.join(dataDir, 'assets', rel))) missing.push(rel);
    }
    if (step.context.beforeScreenshotPath) withBefore += 1;
  }
  check('所有截图（含操作前帧）已落盘', missing.length === 0, missing.join(';'));
  check('普通操作均记录了操作前帧', withBefore >= 6, `${withBefore}/${finalDetail.steps.length}`);
  const previewStep =
    finalDetail.steps.find(
      (s) => s.actionType === 'click' && s.context.inputSummary === 'abc' && s.context.beforeScreenshotPath,
    ) ?? finalDetail.steps.find((s) => s.context.beforeScreenshotPath);
  const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  check(
    '输入步骤操作前/后画面确实不同',
    sha(path.join(dataDir, 'assets', previewStep.context.beforeScreenshotPath)) !==
      sha(path.join(dataDir, 'assets', previewStep.screenshotPath)),
  );
  fs.copyFileSync(
    path.join(dataDir, 'assets', previewStep.context.beforeScreenshotPath),
    path.join(artifacts, '06-before-frame-example.png'),
  );
  fs.copyFileSync(
    path.join(dataDir, 'assets', previewStep.screenshotPath),
    path.join(artifacts, '07-after-frame-example.png'),
  );

  // 10) 编辑器：选择有前后帧的步骤，切换 操作前 / 操作后
  await page.locator('.ed2-step-btn').first().waitFor({ timeout: 8000 });
  const idx = finalDetail.steps.findIndex((s) => s.id === previewStep.id);
  await page.locator('.ed2-step-btn').nth(idx).click();
  await page.locator('.frame-switch').waitFor({ timeout: 5000 });
  check(
    '编辑器显示前/后帧切换',
    (await page.locator('.frame-switch').getByRole('tab', { name: '操作前' }).count()) === 1,
  );
  await page.locator('.frame-switch').getByRole('tab', { name: '操作前' }).click();
  await page.locator('.ed2-before-frame img').waitFor({ timeout: 5000 });
  const beforeLoaded = await until(
    () => page.evaluate(() => document.querySelector('.ed2-before-frame img')?.naturalWidth || 0),
    (w) => w > 100,
    'before image loaded',
    6000,
  );
  check('操作前画面可加载', beforeLoaded > 100, String(beforeLoaded));
  await shot(page, '08-editor-before-frame.png');
  await page.locator('.frame-switch').getByRole('tab', { name: '操作后' }).click();
  await sleep(300);
  check('切回操作后画面', (await page.locator('.ed2-before-frame').count()) === 0);
  await shot(page, '09-editor-after-frame.png');

  // 11) 开始录制页偏好保存
  await page.evaluate(() => {
    location.hash = '#/record';
  });
  await page.locator('.record-page, .record-grid').first().waitFor({ timeout: 6000 });
  await sleep(300);
  const modeRadios = page.locator('input[type="radio"]');
  log('mode radio count', await modeRadios.count());
  await page
    .locator('.mode-card', { hasText: '精简模式' })
    .click()
    .catch(async () => {
      await modeRadios.nth(1).check();
    });
  await page
    .locator('.check-row input[type="checkbox"]')
    .uncheck()
    .catch(() => undefined);
  await sleep(500);
  const pref = await callApi(page, 'recording.preferences');
  log('prefs', JSON.stringify(pref));
  check(
    '精简模式与关闭前帧偏好生效',
    pref.ok && pref.value.captureMode === 'brief' && pref.value.captureBeforeFrame === false,
    JSON.stringify(pref),
  );
  await shot(page, '10-record-brief.png');
  await page
    .locator('.mode-card', { hasText: '详细模式' })
    .click()
    .catch(async () => {
      await modeRadios.nth(0).check();
    });
  await page
    .locator('.check-row input[type="checkbox"]')
    .check()
    .catch(() => undefined);
  await sleep(400);
  const pref2 = await callApi(page, 'recording.preferences');
  check(
    '偏好可恢复为详细模式并保留前帧',
    pref2.ok && pref2.value.captureMode === 'detailed' && pref2.value.captureBeforeFrame === true,
    JSON.stringify(pref2),
  );
  await shot(page, '11-record-detailed.png');

  console.log(`\n录制增强 E2E 通过：${passed} 项断言`);
  console.log(`  artifacts: ${artifacts}`);
  console.log(`  dataDir: ${dataDir}`);
} catch (error) {
  console.error('\n录制增强 E2E 失败：', error);
  process.exitCode = 1;
} finally {
  for (const eApp of [target2, target, app]) {
    if (!eApp) continue;
    try {
      const child = eApp.process();
      await Promise.race([eApp.close().catch(() => undefined), sleep(3000)]);
      killTree(child);
    } catch {
      /* ignore */
    }
  }
  await sleep(700);
  try {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
  } catch {
    /* ignore */
  }
}
process.exit(process.exitCode ?? 0);
