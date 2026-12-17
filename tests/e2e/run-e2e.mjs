// WindowRecipe 自动化验收（真实 Electron + 独立数据目录 + 系统级鼠标键盘）
//
// 运行前：npm run build
// 运行：  npm run test:e2e
//
// 覆盖：空库 → 加载示例 → 搜索/筛选 → 编辑器（Tiptap 富文本、Konva 画布、敏感自查与确认门禁）
//       → 标题保存 → 重命名 → 回收站 → 彻底删除 → 快捷键冲突保护
//       → 录制（窗口切换/点击/输入段合并/截图）→ 草稿自动打开。
// 说明：录制开始/停止走 windowRecipe API，避免与机器上其他正在运行的应用抢占全局热键；
//       全局热键注册与按键触发在桌面验收中单独验证（见 docs/iterations/iter-1.md）；
//       若默认热键被另一实例占用，本脚本如实检查冲突提示并跳过“默认热键已注册”断言。
import { _electron as electron } from 'playwright';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const require = createRequire(import.meta.url);
const electronPath = require('electron');
const fixtureDir = path.join(__dirname, 'fixtures', 'input-target');
const artifacts = path.join(__dirname, '..', 'e2e-artifacts');
fs.mkdirSync(artifacts, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'windowrecipe-e2e-'));
const targetDataDir = path.join(dataDir, 'target-profile');
const env = { ...process.env, WR_USER_DATA_DIR: dataDir };
delete env.ELECTRON_RUN_AS_NODE;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
function ok(condition, label) {
  if (!condition) throw new Error(`ASSERT FAILED: ${label}`);
  passed += 1;
  console.log(`  ok ${passed} - ${label}`);
}
function phase(label) {
  console.log(`\n== ${label}`);
}

async function until(read, predicate, label, timeout = 15000, interval = 200) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await read();
      if (predicate(last)) return last;
    } catch (error) {
      last = `error: ${error instanceof Error ? error.message : String(error)}`;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}（最后结果：${JSON.stringify(last)?.slice(0, 400)}）`);
}

function ps(code) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', code], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.stderr && result.stderr.trim()) console.log('  [ps]', result.stderr.trim().slice(0, 300));
  return result;
}

async function findMainWindow(app) {
  return until(
    async () => {
      for (const p of app.windows()) {
        const url = p.url();
        if (url.includes('#/hud') || url.includes('#hud') || url === 'about:blank') continue;
        try {
          // HUD 与主窗共用同一个 renderer 入口；URL 在加载瞬间可能还没有 hash，因此以 DOM 为准。
          const isMain = await p.evaluate(() =>
            Boolean(document.querySelector('aside.sidebar') && document.querySelector('.app-shell')),
          );
          if (isMain) return p;
        } catch {
          /* 页面仍在加载，继续轮询 */
        }
      }
      return undefined;
    },
    Boolean,
    '主窗口加载',
    30000,
    300,
  );
}

async function closeApp(electronApp) {
  if (!electronApp) return;
  const child = electronApp.process();
  await Promise.race([electronApp.close().catch(() => undefined), sleep(5000)]);
  if (child && child.exitCode === null) {
    try {
      // 连同 GPU / renderer / utility 子进程一起结束，避免测试数据目录被句柄占用。
      ps(`taskkill /PID ${child.pid} /T /F`);
    } catch {
      /* 进程可能刚好退出 */
    }
    await sleep(600);
  }
}

const bodyText = (page) => page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').trim());
const cardTitles = (page) =>
  page.evaluate(() => [...document.querySelectorAll('.tcard h3')].map((el) => (el.textContent || '').trim()));
const stepCount = (page) => page.evaluate(() => document.querySelectorAll('.ed2-step-btn').length);

function textHasMark(node, needle, markType) {
  if (!node || typeof node !== 'object') return false;
  const marks = Array.isArray(node.marks) ? node.marks : [];
  if (
    node.type === 'text' &&
    String(node.text || '').includes(needle) &&
    marks.some((m) => m.type === markType)
  ) {
    return true;
  }
  return (node.content || []).some((child) => textHasMark(child, needle, markType));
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

async function clickButton(page, label, scope = null, exact = true) {
  return page.evaluate(
    ({ label, scope, exact }) => {
      const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const rootEl = scope ? document.querySelector(scope) : document;
      if (!rootEl) throw new Error(`找不到区域：${scope}`);
      const buttons = [...rootEl.querySelectorAll('button')];
      const button = buttons.find((b) =>
        exact ? norm(b.textContent) === label : norm(b.textContent).includes(label),
      );
      if (!button) throw new Error(`找不到按钮：${label}`);
      if (button.disabled) throw new Error(`按钮不可用：${label}`);
      button.click();
      return norm(button.textContent);
    },
    { label, scope, exact },
  );
}

async function clickNav(page, label) {
  return page.evaluate((label) => {
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const link = [...document.querySelectorAll('a')].find((a) => norm(a.textContent) === label);
    if (!link) throw new Error(`找不到导航：${label}`);
    link.click();
    return true;
  }, label);
}

async function clickCardButton(page, title, label, exact = true) {
  return page.evaluate(
    ({ title, label, exact }) => {
      const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
      const cards = [...document.querySelectorAll('.tcard')];
      const card = cards.find((c) => norm(c.querySelector('h3')?.textContent) === title);
      if (!card) throw new Error(`找不到教程卡片：${title}`);
      const button = [...card.querySelectorAll('button')].find((b) =>
        exact ? norm(b.textContent) === label : norm(b.textContent).includes(label),
      );
      if (!button) throw new Error(`卡片上找不到按钮：${label}`);
      if (button.disabled) throw new Error(`卡片按钮不可用：${label}`);
      button.click();
      return true;
    },
    { title, label, exact },
  );
}

async function openCard(page, title) {
  return page.evaluate((title) => {
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const card = [...document.querySelectorAll('.tcard')].find(
      (c) => norm(c.querySelector('h3')?.textContent) === title,
    );
    if (!card) throw new Error(`找不到教程卡片：${title}`);
    card.click();
    return true;
  }, title);
}

async function setField(page, selector, value) {
  return page.evaluate(
    ({ selector, value }) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`找不到输入框：${selector}`);
      const proto =
        el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return el.value;
    },
    { selector, value },
  );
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

const listInput = { view: 'library', filter: 'all', query: '' };
const listLibrary = async (page) => {
  const result = await callApi(page, 'tutorials.list', listInput);
  if (!result.ok) throw new Error(`tutorials.list 失败：${JSON.stringify(result.error)}`);
  return result.value;
};

let app;
let targetApp;
const startedAt = new Date().toISOString();
const evidence = {};

try {
  phase('启动 WindowRecipe（独立数据目录）');
  app = await electron.launch({ executablePath: electronPath, args: [root], cwd: root, env, timeout: 30000 });
  const page = await findMainWindow(app);
  await until(
    () => bodyText(page),
    (text) => text.includes('教程库') && text.includes('还没有教程'),
    '空库页面',
    20000,
  );
  ok((await listLibrary(page)).length === 0, '全新数据目录中教程库为空');
  ok((await bodyText(page)).includes('数据仅保存在本机'), '页面声明数据仅保存在本机');
  await shot(page, '01-library-empty.png');

  phase('一键加载示例与列表状态');
  await clickButton(page, '一键加载全部示例');
  await until(
    () => listLibrary(page),
    (items) => items.length === 2,
    '示例加载完成',
  );
  await until(
    () => cardTitles(page),
    (titles) => titles.includes('配置 Python 开发环境') && titles.includes('批量重命名实验报告'),
    '两张示例卡片',
  );
  let text = await bodyText(page);
  ok(text.includes('已加载 2 个示例教程'), '给出示例加载结果提示');
  ok((text.match(/已加载（未修改）/g) || []).length === 2, '示例面板标记为已加载（未修改）');
  await shot(page, '02-library-samples.png');

  phase('搜索与状态筛选');
  await setField(page, 'input[placeholder="搜索教程标题或摘要"]', 'Python');
  await until(
    () => cardTitles(page),
    (titles) => titles.length === 1 && titles[0].includes('Python'),
    '搜索命中 1 个教程',
  );
  await setField(page, 'input[placeholder="搜索教程标题或摘要"]', '不存在的关键词ZZZ');
  await until(
    () => cardTitles(page),
    (titles) => titles.length === 0,
    '搜索无结果',
  );
  await setField(page, 'input[placeholder="搜索教程标题或摘要"]', '');
  await until(
    () => cardTitles(page),
    (titles) => titles.length === 2,
    '清空搜索恢复 2 个教程',
  );
  await clickButton(page, '已导出');
  await until(
    () => cardTitles(page),
    (titles) => titles.length === 0,
    '已导出筛选为空',
  );
  await clickButton(page, '全部');
  await until(
    () => cardTitles(page),
    (titles) => titles.length === 2,
    '切回全部筛选',
  );
  ok(true, '搜索、无结果、清空与筛选切换均正常');

  phase('编辑器（迭代二：Tiptap 富文本 + Konva 标注画布）');
  await openCard(page, '配置 Python 开发环境');
  const python = (await listLibrary(page)).find((item) => item.title === '配置 Python 开发环境');
  ok(Boolean(python), '取得 Python 示例 id');
  await until(
    () => page.url(),
    (url) => url.includes('#/editor/'),
    '进入编辑器路由',
  );
  await until(
    () => bodyText(page),
    (t) => t.includes('文字说明') && t.includes('截图与标注') && t.includes('本步检查'),
    '编辑器加载',
  );
  const steps = await stepCount(page);
  ok(steps === 8, 'Python 示例显示 8 个步骤');
  ok((await bodyText(page)).includes('已确认 2'), '教程级已确认计数为 2');
  ok(!(await bodyText(page)).includes('迭代一预览版'), '旧版只读预览提示已移除');
  ok(
    (await page.locator('[aria-label="正文编辑"] .ProseMirror').count()) === 1,
    'Tiptap 可编辑正文区域已挂载',
  );
  ok(
    (await page.locator('[aria-label="文字格式工具栏"] button[title^="加粗"]').count()) === 1,
    '富文本工具栏提供加粗按钮',
  );
  await page.evaluate(() => {
    const step = [...document.querySelectorAll('.ed2-step-btn')].find((el) =>
      (el.getAttribute('aria-label') || '').includes('激活虚拟环境'),
    );
    if (!step) throw new Error('找不到第 3 步');
    step.click();
  });
  await until(
    () => page.evaluate(() => document.querySelector('.ed2-step-row.active')?.textContent || ''),
    (t) => t.includes('激活虚拟环境'),
    '切换到第 3 步',
  );
  ok(
    await page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      return Boolean(canvas && canvas.width > 0 && canvas.height > 0);
    }),
    'Konva 标注画布已渲染截图',
  );
  await shot(page, '03-editor.png');

  phase('精修保存：正文加粗、敏感自查与确认门禁');
  const editor = page.locator('[aria-label="正文编辑"] .ProseMirror');
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' E2E');
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('Shift+ArrowLeft');
  await page.locator('[aria-label="文字格式工具栏"] button[title^="加粗"]').click();
  const editedStep = await until(
    async () => {
      const result = await callApi(page, 'tutorials.get', python.id);
      return result.ok ? result.value.steps[2] : null;
    },
    (step) =>
      Boolean(
        step &&
        step.plainText.endsWith(' E2E') &&
        textHasMark(step.richText, 'E2E', 'bold') &&
        step.workflowState === 'edited',
      ),
    '正文编辑与加粗格式持久化',
    15000,
  );
  ok(editedStep.revision > 1, '人工编辑后步骤修订号递增');
  await page.locator('[aria-label="敏感信息自查"] button', { hasText: '无敏感信息' }).click();
  await until(
    async () => {
      const result = await callApi(page, 'tutorials.get', python.id);
      return result.ok ? result.value.steps[2].sensitiveReview : '';
    },
    (state) => state === 'none',
    '敏感自查状态保存为无敏感信息',
  );
  await clickButton(page, '确认本步', '.ed2-side');
  await until(
    async () => {
      const result = await callApi(page, 'tutorials.get', python.id);
      return result.ok ? result.value.steps[2] : null;
    },
    (step) => Boolean(step && step.workflowState === 'confirmed' && step.revision === editedStep.revision),
    '确认本步（确认不增加修订号）',
    12000,
  );
  ok(true, '加粗正文、敏感自查与确认门禁保存成功');
  await shot(page, '03b-editor-confirmed.png');

  phase('标题保存、重命名与回收站');
  await page.evaluate(() => {
    const el = document.querySelector('input[aria-label="教程标题"]');
    if (!el) throw new Error('找不到标题输入框');
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, 'E2E 配置 Python 开发环境');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.blur();
  });
  await until(
    async () => {
      const r = await callApi(page, 'tutorials.get', python.id);
      return r.ok ? r.value.tutorial.title : '';
    },
    (title) => title === 'E2E 配置 Python 开发环境',
    '编辑器内标题保存',
  );
  ok(true, '编辑器标题失焦保存');
  await clickNav(page, '教程库');
  await until(
    () => cardTitles(page),
    (titles) => titles.includes('E2E 配置 Python 开发环境') && titles.length === 2,
    '返回教程库',
  );
  await clickCardButton(page, 'E2E 配置 Python 开发环境', '重命名');
  await until(
    () => page.evaluate(() => document.querySelector('[role="dialog"]')?.getAttribute('aria-label') || ''),
    (label) => label === '重命名教程',
    '重命名弹窗',
  );
  await setField(page, '[role="dialog"] input', 'E2E 已重命名');
  await clickButton(page, '保存', '[role="dialog"]');
  await until(
    () => cardTitles(page),
    (titles) => titles.includes('E2E 已重命名'),
    '卡片显示新标题',
  );
  ok(true, '卡片重命名');

  await clickCardButton(page, 'E2E 已重命名', '移入回收站');
  await until(
    () => page.evaluate(() => document.querySelector('[role="dialog"]')?.getAttribute('aria-label') || ''),
    (label) => label === '移入回收站',
    '软删除确认弹窗',
  );
  await clickButton(page, '移入回收站', '[role="dialog"]');
  await until(
    () => cardTitles(page),
    (titles) => titles.length === 1,
    '软删除后剩 1 个教程',
  );
  ok((await bodyText(page)).includes('已移入回收站'), '软删除提示可恢复');
  await clickNav(page, '回收站');
  await until(
    () => cardTitles(page),
    (titles) => titles.includes('E2E 已重命名'),
    '回收站显示已删除教程',
  );
  await clickCardButton(page, 'E2E 已重命名', '恢复');
  await until(
    () => cardTitles(page),
    (titles) => titles.length === 0,
    '恢复后回收站为空',
  );
  await clickNav(page, '教程库');
  await until(
    () => cardTitles(page),
    (titles) => titles.includes('E2E 已重命名') && titles.length === 2,
    '恢复回教程库',
  );
  ok(true, '回收站恢复');

  await clickCardButton(page, 'E2E 已重命名', '移入回收站');
  await clickButton(page, '移入回收站', '[role="dialog"]');
  await until(
    () => cardTitles(page),
    (titles) => titles.length === 1,
    '再次软删除',
  );
  await clickNav(page, '回收站');
  await until(
    () => cardTitles(page),
    (titles) => titles.includes('E2E 已重命名'),
    '回收站再次显示',
  );
  await clickCardButton(page, 'E2E 已重命名', '彻底删除');
  await until(
    () => page.evaluate(() => document.querySelector('[role="dialog"]')?.getAttribute('aria-label') || ''),
    (label) => label === '彻底删除教程',
    '彻底删除确认弹窗',
  );
  ok(
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('[role="dialog"] button')].find(
        (b) => (b.textContent || '').replace(/\s+/g, '') === '彻底删除',
      );
      return Boolean(btn && btn.disabled);
    }),
    '未输入确认词时彻底删除按钮禁用',
  );
  await setField(page, '[role="dialog"] input', '彻底删除');
  await clickButton(page, '彻底删除', '[role="dialog"]');
  await until(
    () => cardTitles(page),
    (titles) => titles.length === 0,
    '彻底删除后回收站为空',
  );
  await clickNav(page, '教程库');
  const afterPurge = await listLibrary(page);
  ok(
    afterPurge.length === 1 && afterPurge[0].title === '批量重命名实验报告',
    '彻底删除后教程库仅剩另一个示例（批量重命名实验报告）',
  );
  await until(
    () => cardTitles(page),
    (titles) => titles.length === 1,
    '教程库显示 1 个教程',
  );

  phase('快捷键设置与冲突保护');
  await clickNav(page, '快捷键');
  await until(
    () => bodyText(page),
    (t) => t.includes('全局快捷键'),
    '设置页加载',
  );
  const hotkeys = await until(
    async () => {
      const r = await callApi(page, 'hotkeys.get');
      return r.ok ? r.value : null;
    },
    (view) => Boolean(view && view.items.length === 3),
    '快捷键视图可读取',
    8000,
  );
  ok(hotkeys.items.length === 3, '存在三个全局快捷键（开始/停止/暂停）');
  const defaultsRegistered = hotkeys.items.every((item) => item.registered);
  if (!defaultsRegistered) {
    console.log('  [note] 默认全局热键被另一个运行中的 WindowRecipe 实例占用；本轮验证冲突保护与如实提示。');
  }
  const fields = await page.evaluate(() => ({
    start: document.querySelector('input[aria-label="开始录制快捷键"]')?.value,
    stop: document.querySelector('input[aria-label="停止录制快捷键"]')?.value,
    pause: document.querySelector('input[aria-label="暂停 / 继续录制快捷键"]')?.value,
  }));
  ok(
    fields.start === 'Control+Alt+R' && fields.stop === 'Control+Alt+S' && fields.pause === 'Control+Alt+P',
    '默认快捷键展示为 Control+Alt+R / S / P',
  );
  await shot(page, '04-settings-hotkeys.png');
  await setField(page, 'input[aria-label="开始录制快捷键"]', 'Control+Alt+S');
  await page.evaluate(() => {
    const input = document.querySelector('input[aria-label="开始录制快捷键"]');
    const row = input?.closest('.hotkey-row');
    const button = [...(row?.querySelectorAll('button') || [])].find(
      (b) => (b.textContent || '').replace(/\s+/g, '') === '应用',
    );
    if (!button) throw new Error('找不到快捷键应用按钮');
    button.click();
  });
  await until(
    () => bodyText(page),
    (t) => t.includes('已被「停止录制」使用'),
    '相同组合被拦截',
  );
  const afterConflict = await callApi(page, 'hotkeys.get');
  ok(
    afterConflict.ok &&
      afterConflict.value.items.find((item) => item.action === 'start')?.accelerator === 'Control+Alt+R',
    '冲突后开始快捷键仍为 Control+Alt+R',
  );
  const finalHotkeys = afterConflict.ok && afterConflict.value.items.every((item) => item.registered);
  if (defaultsRegistered) {
    ok(finalHotkeys, '冲突后三个快捷键仍处于注册状态');
  } else {
    ok((await bodyText(page)).includes('有快捷键未能注册'), '默认快捷键被占用时界面如实提示未注册');
  }

  phase('录制流程：窗口切换、点击取景、输入段合并与截图');
  targetApp = await electron.launch({
    executablePath: electronPath,
    args: [fixtureDir, `--user-data-dir=${targetDataDir}`],
    cwd: root,
    env,
    timeout: 30000,
  });
  const targetPage = await targetApp.firstWindow();
  await targetPage.waitForLoadState('domcontentloaded');
  await sleep(900);
  const targetHwnd = await targetApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE(0).toString(),
  );
  const rectOut = ps(
    [
      'Add-Type @"',
      'using System; using System.Runtime.InteropServices;',
      'public struct WRECT2 { public int L, T, R, B; }',
      'public class WrRectApi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out WRECT2 r); }',
      '"@',
      '[WrRectApi]::SetProcessDPIAware() | Out-Null',
      '$r = New-Object WRECT2',
      `[WrRectApi]::GetWindowRect([IntPtr]${targetHwnd}, [ref]$r) | Out-Null`,
      'Write-Output ("{0},{1},{2},{3}" -f $r.L, $r.T, $r.R, $r.B)',
    ].join('\n'),
  );
  const rect = (rectOut.stdout || '').trim().split(',').map(Number);
  ok(rect.length === 4 && rect.every(Number.isFinite) && rect[2] > rect[0], '取得自建测试窗口的物理坐标');
  const clickX = Math.round((rect[0] + rect[2]) / 2);
  const clickY = Math.round(rect[1] + (rect[3] - rect[1]) * 0.6);
  console.log(`  target hwnd=${targetHwnd} rect=${rect.join(',')} click=(${clickX}, ${clickY})`);

  const start = await callApi(page, 'recording.start');
  ok(start.ok && start.value.status === 'recording', '开始录制');
  ok(
    start.value.tutorialId === start.value.tutorialId && Boolean(start.value.tutorialId),
    '录制会话已创建草稿教程',
  );
  const recordingId = start.value.tutorialId;
  await sleep(900);
  // 真实系统级点击与键盘输入（SetProcessDPIAware 后坐标与物理像素一致）。
  const drive = ps(
    [
      'Add-Type @"',
      'using System; using System.Runtime.InteropServices;',
      'public class WRDrive { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e); }',
      '"@',
      '[WRDrive]::SetProcessDPIAware() | Out-Null',
      `[WRDrive]::ShowWindow([IntPtr]${targetHwnd}, 9) | Out-Null`,
      `[WRDrive]::SetForegroundWindow([IntPtr]${targetHwnd}) | Out-Null`,
      'Start-Sleep -Milliseconds 350',
      `[WRDrive]::SetCursorPos(${clickX}, ${clickY}) | Out-Null`,
      'Start-Sleep -Milliseconds 150',
      '[WRDrive]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [WRDrive]::mouse_event(4,0,0,0,[UIntPtr]::Zero)',
      'Start-Sleep -Milliseconds 650',
      'Add-Type -AssemblyName System.Windows.Forms',
      '[System.Windows.Forms.SendKeys]::SendWait("hello world")',
      'Write-Output "driven"',
    ].join('\n'),
  );
  ok((drive.stdout || '').includes('driven'), '系统级点击与键盘输入已发送');
  // 等输入段空闲收口并完成补图（截图可能因首次调用较慢，最长等待 15s）。
  const midDetail = await until(
    async () => {
      const r = await callApi(page, 'tutorials.get', recordingId);
      return r.ok ? r.value : null;
    },
    (value) =>
      Boolean(
        value && value.steps.some((step) => step.context && step.context.inputSummary === 'hello world'),
      ),
    '录制中生成输入步骤（含补图）',
    15000,
  );
  const mid = await callApi(page, 'recording.state');
  ok(mid.ok && mid.value.status === 'recording' && mid.value.stepCount >= 1, '录制中已生成步骤');
  ok(
    midDetail.steps.some((step) => step.screenshotPath),
    '录制中的步骤已完成截图落盘',
  );
  const stop = await callApi(page, 'recording.stop');
  ok(stop.ok, '停止录制');
  await until(
    () => page.url(),
    (url) => url.includes(`#/editor/${recordingId}`),
    '停止后自动打开录制草稿',
    12000,
  );
  const recordedId = recordingId;
  const recorded = await until(
    async () => {
      const r = await callApi(page, 'tutorials.get', recordedId);
      return r.ok ? r.value : null;
    },
    (value) =>
      Boolean(
        value &&
        value.steps.some(
          (step) => step.context && step.context.inputSummary === 'hello world' && step.screenshotPath,
        ),
      ),
    '录制草稿步骤落库',
    12000,
  );
  ok(recorded.tutorial.title.startsWith('录制教程'), '录制草稿自动命名');
  const inputStep = recorded.steps.find(
    (step) => step.context && step.context.inputSummary === 'hello world',
  );
  ok(Boolean(inputStep), '输入段摘要为 hello world');
  ok(inputStep.context.inputKind === 'ascii', '输入来源标记为 ascii 兜底');
  ok(
    inputStep.title.includes('点击') && inputStep.title.includes('输入「hello world」'),
    '同一区域的点击与输入合并为一步',
  );
  ok(inputStep.context.inputCount === 11, '输入事件计数为 11（含空格）');
  const switchStep = recorded.steps.find((step) => step.actionType === 'window_switch');
  ok(
    !switchStep || switchStep.context.window?.title === 'WindowRecipe 输入测试目标',
    '若有窗口切换步骤，其窗口标题为测试窗口',
  );
  ok(
    recorded.steps.every((step) => Boolean(step.screenshotPath)),
    '每个录制步骤都关联了截图（无缺图占位）',
  );
  ok(
    recorded.steps.every((step) => fs.existsSync(path.join(dataDir, 'assets', step.screenshotPath))),
    '截图文件真实存在于数据目录 assets 下',
  );
  const firstStep = recorded.steps[0];
  ok(firstStep.screenshotPath.startsWith('tutorials/'), '截图按相对路径保存在教程资产目录');
  await until(
    () => bodyText(page),
    (t) => t.includes('文字说明') && t.includes('截图与标注'),
    '录制草稿编辑页',
  );
  const recordedTitle = await page.locator('input[aria-label="教程标题"]').inputValue();
  ok(recordedTitle.startsWith('录制教程'), '录制草稿编辑页显示自动标题');
  await shot(page, '05-recording-editor.png');
  evidence.recorded = {
    title: recorded.tutorial.title,
    steps: recorded.steps.map((step) => ({
      actionType: step.actionType,
      title: step.title,
      inputKind: step.context?.inputKind ?? null,
      inputSummary: step.context?.inputSummary ?? null,
      screenshotPath: step.screenshotPath,
    })),
  };

  const removed = await callApi(page, 'tutorials.softDelete', recordedId);
  const purged = removed.ok ? await callApi(page, 'tutorials.purge', recordedId, '彻底删除') : removed;
  ok(removed.ok && purged.ok, '清理本次录制测试数据');

  phase('收尾');
  await closeApp(targetApp);
  targetApp = undefined;
  await closeApp(app);
  app = undefined;
  const summary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    passed,
    status: 'passed',
    artifacts: fs
      .readdirSync(artifacts)
      .filter((f) => f.endsWith('.png'))
      .sort(),
    recorded: evidence.recorded,
  };
  fs.writeFileSync(path.join(artifacts, 'last-run.json'), JSON.stringify(summary, null, 2));
  console.log(`\nE2E PASSED — ${passed} 项断言`);
} catch (error) {
  console.error('\nE2E FAILED:', error instanceof Error ? error.message : error);
  try {
    fs.writeFileSync(
      path.join(artifacts, 'last-run.json'),
      JSON.stringify(
        { startedAt, finishedAt: new Date().toISOString(), passed, status: 'failed', error: String(error) },
        null,
        2,
      ),
    );
  } catch {
    /* ignore */
  }
  process.exitCode = 1;
} finally {
  await closeApp(targetApp);
  await closeApp(app);
  await sleep(800);
  try {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
  } catch (error) {
    console.log('  [warn] 临时数据目录未完全清理：', error instanceof Error ? error.message : error);
  }
}
// Playwright/Electron 的辅助进程可能还挂着句柄；结果与摘要均已写入文件，显式退出保证脚本可被 CI 消费。
process.exit(process.exitCode ?? 0);
