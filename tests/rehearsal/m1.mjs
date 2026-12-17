// 现场彩排执行器（真实热键、真实鼠标/键盘、真实截图；M1 录制闭环回归 + 迭代二编辑器冒烟）。
// 运行：npm run test:rehearsal（默认对 release/win-unpacked 做彩排，独立数据目录）；安装版干净环境见 README 与测试报告。
// 若机器上已有另一份 WindowRecipe 占用默认 Ctrl+Alt+R/S/P，可设 WR_REHEARSAL_ALT_HOTKEYS=1，
// 脚本会先通过应用 API 注册 Control+Alt+Shift+F9/F10/F11，再发送真实系统按键。
import { chromium, _electron as electron } from 'playwright';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXE = process.env.WR_REHEARSAL_EXE || path.join(ROOT, 'release/win-unpacked/WindowRecipe.exe');
const FIXTURE = path.join(ROOT, 'tests/e2e/fixtures/input-target');
// 默认数据目录（与 Electron app.getPath('userData') 一致），用于安装版干净环境验收。
const DEFAULT_DATA = path.join(process.env.APPDATA || '', 'windowrecipe');
const USE_DEFAULT_DATA = process.env.WR_REHEARSAL_USE_DEFAULT_DATA === '1';
const DATA =
  process.env.WR_REHEARSAL_DATA ||
  (USE_DEFAULT_DATA ? DEFAULT_DATA : path.join(ROOT, '_work/rehearsal-data'));
const PORT = Number(process.env.WR_REHEARSAL_PORT || 9336);
const EVID = process.env.WR_REHEARSAL_EVID
  ? path.resolve(ROOT, process.env.WR_REHEARSAL_EVID)
  : path.join(ROOT, 'docs/evidence/iter-1/rehearsal');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(EVID, { recursive: true });

const ALT_HOTKEYS = process.env.WR_REHEARSAL_ALT_HOTKEYS === '1';
const HK = ALT_HOTKEYS
  ? {
      shift: true,
      startVk: '0x78',
      stopVk: '0x79',
      pauseVk: '0x7A',
      startLabel: 'Ctrl+Alt+Shift+F9',
      stopLabel: 'Ctrl+Alt+Shift+F10',
      pauseLabel: 'Ctrl+Alt+Shift+F11',
      startAccel: 'Control+Alt+Shift+F9',
      stopAccel: 'Control+Alt+Shift+F10',
      pauseAccel: 'Control+Alt+Shift+F11',
    }
  : {
      shift: false,
      startVk: '0x52',
      stopVk: '0x53',
      pauseVk: '0x50',
      startLabel: 'Ctrl+Alt+R',
      stopLabel: 'Ctrl+Alt+S',
      pauseLabel: 'Ctrl+Alt+P',
      startAccel: 'Control+Alt+R',
      stopAccel: 'Control+Alt+S',
      pauseAccel: 'Control+Alt+P',
    };

const cleanEnv = { ...process.env };
delete cleanEnv.ELECTRON_RUN_AS_NODE;

const runPs = (code, timeout = 30000) =>
  spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', code], {
    encoding: 'utf8',
    windowsHide: true,
    timeout,
  });

const psHotkey = (vk) =>
  [
    'Add-Type @"',
    'using System; using System.Runtime.InteropServices;',
    'public class RecKbd { [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra); }',
    '"@',
    '$t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); [Console]::Out.WriteLine("sentAt=$t")',
    `[RecKbd]::keybd_event(0x11,0,0,[UIntPtr]::Zero); [RecKbd]::keybd_event(0x12,0,0,[UIntPtr]::Zero);${HK.shift ? ' [RecKbd]::keybd_event(0x10,0,0,[UIntPtr]::Zero);' : ''} [RecKbd]::keybd_event(${vk},0,0,[UIntPtr]::Zero)`,
    `Start-Sleep -Milliseconds 70; [RecKbd]::keybd_event(${vk},0,2,[UIntPtr]::Zero);${HK.shift ? ' [RecKbd]::keybd_event(0x10,0,2,[UIntPtr]::Zero);' : ''} [RecKbd]::keybd_event(0x12,0,2,[UIntPtr]::Zero); [RecKbd]::keybd_event(0x11,0,2,[UIntPtr]::Zero)`,
  ].join('\n');

async function hotkeyAndWait(page, vk, expect, timeoutMs = 5000) {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psHotkey(vk)],
    {
      windowsHide: true,
    },
  );
  let out = '';
  let err = '';
  let closed = false;
  child.stdout.on('data', (d) => (out += String(d)));
  child.stderr.on('data', (d) => (err += String(d)));
  child.on('close', () => (closed = true));
  const start = Date.now();
  let sentAt = null;
  while (Date.now() - start < 8000 && !closed) {
    const m = out.match(/sentAt=(\d+)/);
    if (m) {
      sentAt = Number(m[1]);
      break;
    }
    if (err.trim()) throw new Error('hotkey PS error: ' + err.trim().slice(0, 300));
    await sleep(10);
  }
  if (!sentAt) throw new Error('hotkey sentAt not observed: ' + out + err.slice(0, 300));
  let detectedAt = null;
  let state = null;
  while (Date.now() - start < timeoutMs + 3000) {
    const r = await page.evaluate(async () => await window.windowRecipe.recording.state());
    if (r && r.ok && r.value && r.value.status === expect) {
      detectedAt = Date.now();
      state = r.value;
      break;
    }
    await sleep(15);
  }
  while (!closed && Date.now() - start < 10000) await sleep(10);
  if (!detectedAt) throw new Error(`hotkey did not reach status ${expect}`);
  return { sentAt, detectedAt, latencyMs: detectedAt - sentAt, state };
}

async function drive(code) {
  const r = runPs(code);
  if (r.status !== 0 || (r.stderr && r.stderr.trim())) {
    throw new Error('drive failed: ' + (r.stderr || r.stdout || '').trim().slice(0, 500));
  }
  return (r.stdout || '').trim();
}

function screenshot(page, cdp, name) {
  return cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true }).then((r) => {
    fs.writeFileSync(path.join(EVID, name), Buffer.from(r.data, 'base64'));
  });
}

function collectMetrics() {
  const exeDir = path.dirname(EXE);
  const exeName = path.basename(EXE, '.exe');
  const ps = [
    // PowerShell 双引号字符串里反斜杠不是转义符，直接写单反斜杠路径；只转义双引号。
    `$dir = "${exeDir.replace(/"/g, '\\"')}"`,
    '$procs = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase) }',
    '$mem = ($procs | ForEach-Object { [int64]$_.WorkingSetSize } | Measure-Object -Sum).Sum',
    `$cpu = (Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.Name -like "${exeName}*" } | ForEach-Object { [double]$_.PercentProcessorTime } | Measure-Object -Sum).Sum`,
    'Write-Output ("{0},{1}" -f $mem, $cpu)',
  ].join('\n');
  const r = runPs(ps);
  if (r.status !== 0) return null;
  const [mem, cpu] = (r.stdout || '').trim().split(',').map(Number);
  return { memBytes: mem, cpuRaw: cpu };
}

const results = { startedAt: new Date().toISOString(), phases: {}, assertions: [], metrics: {}, errors: [] };
const phase = async (name, fn) => {
  const t = Date.now();
  try {
    const value = await fn();
    const ms = Date.now() - t;
    results.phases[name] = { ok: true, ms };
    console.log(`OK   ${name} (${ms} ms)`);
    return value;
  } catch (e) {
    results.phases[name] = { ok: false, ms: Date.now() - t, error: e.message };
    console.log(`FAIL ${name} - ${e.message}`);
    throw e;
  }
};
const check = (name, cond, detail = '') => {
  results.assertions.push({ name, ok: Boolean(cond), detail });
  if (!cond) throw new Error(`assertion failed: ${name} ${detail}`);
};

let app;
let targetApp;
let browser;
let main;
let hud;
let mainCdp;
let hwnd;

try {
  for (const p of fs.readdirSync(EVID)) if (/\.(png|json)$/.test(p)) fs.rmSync(path.join(EVID, p));
  const logPath = path.join(EVID, 'rehearsal-result.json');

  // 1. 启动被测安装副本（独立数据目录，不影响真实教程库）
  const appEnv = { ...cleanEnv };
  if (!USE_DEFAULT_DATA) appEnv.WR_USER_DATA_DIR = DATA;
  app = spawn(EXE, [`--remote-debugging-port=${PORT}`], {
    env: appEnv,
    stdio: 'ignore',
  });
  const until = Date.now() + 25000;
  let ready = false;
  while (Date.now() < until) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      /* wait */
    }
    await sleep(250);
  }
  check('被测应用调试端口就绪', ready);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const ctx = browser.contexts()[0];
  for (let i = 0; i < 60 && !main; i += 1) {
    main = ctx.pages().find((p) => !p.url().includes('#hud'));
    if (!main) await sleep(250);
  }
  check('主窗口已加载', Boolean(main));
  main.setDefaultTimeout(12000);
  await main.locator('.side-nav').first().waitFor({ timeout: 20000 });
  await sleep(600);
  mainCdp = await ctx.newCDPSession(main);
  main.on('pageerror', (e) => results.errors.push('main pageerror: ' + e.message));
  const api = (fn, arg) => main.evaluate(fn, arg);

  // 2. 空库 → 一键加载示例
  await phase('加载示例', async () => {
    const text = await main.evaluate(() => document.body.innerText);
    check('空库初始状态', text.includes('还没有教程'), text.slice(0, 80));
    await screenshot(main, mainCdp, '00-library-empty.png');
    await main.locator('button').filter({ hasText: '加载示例教程' }).first().click();
    for (let i = 0; i < 40; i += 1) {
      if ((await main.locator('.tcard').count()) === 2) break;
      await sleep(250);
    }
    const r = await api(
      async () => await window.windowRecipe.tutorials.list({ view: 'library', filter: 'all', query: '' }),
    );
    check('两个示例教程已加载', r.ok && r.value.length === 2, JSON.stringify(r.value?.map((t) => t.title)));
    await screenshot(main, mainCdp, '01-library-samples.png');
  });

  // 3. 启动隔离测试目标
  targetApp = await electron.launch({
    executablePath: (await import('electron')).default,
    args: [FIXTURE, `--user-data-dir=${path.join(os.tmpdir(), 'wr-rehearsal-target-' + Date.now())}`],
    env: cleanEnv,
    timeout: 30000,
  });
  await sleep(900);
  hwnd = Number(
    await targetApp.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      return w.getNativeWindowHandle().readBigUInt64LE(0).toString();
    }),
  );
  check('测试窗口句柄有效', Number.isFinite(hwnd) && hwnd > 0, String(hwnd));
  const rectOut = await drive(
    [
      'Add-Type @"',
      'using System; using System.Runtime.InteropServices;',
      'public struct RECT { public int L, T, R, B; }',
      'public class WRehRect { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); }',
      '"@',
      '[WRehRect]::SetProcessDPIAware() | Out-Null',
      `[WRehRect]::ShowWindow([IntPtr]${hwnd}, 9) | Out-Null`,
      '$r = New-Object RECT',
      `[WRehRect]::GetWindowRect([IntPtr]${hwnd}, [ref]$r) | Out-Null`,
      `[WRehRect]::SetForegroundWindow([IntPtr]${hwnd}) | Out-Null`,
      'Write-Output ("{0},{1},{2},{3}" -f $r.L, $r.T, $r.R, $r.B)',
    ].join('\n'),
  );
  const [L, T, R, B] = rectOut.split(',').map(Number);
  check('测试窗口矩形有效', R > L && B > T, rectOut);
  results.environment = {
    windowRect: [L, T, R, B],
    targetHwnd: hwnd,
    app: EXE,
    pageUrl: main.url(),
    dataDir: DATA,
    dataDirMode: USE_DEFAULT_DATA ? 'app-default' : 'isolated-override',
    debugPort: PORT,
  };
  const headX = Math.round(L + (R - L) * 0.15);
  const headY = Math.round(T + (B - T) * 0.155);
  const editX = Math.round((L + R) / 2);
  const editY = Math.round(T + (B - T) * 0.6);
  await sleep(450);

  if (ALT_HOTKEYS) {
    await phase('注册备用全局热键', async () => {
      for (const [action, accelerator] of [
        ['start', HK.startAccel],
        ['stop', HK.stopAccel],
        ['pause', HK.pauseAccel],
      ]) {
        const r = await api(
          async ({ action, accelerator }) =>
            await window.windowRecipe.hotkeys.tryRegister(action, accelerator),
          { action, accelerator },
        );
        check(
          `${accelerator} 已注册`,
          r.ok && r.value.items.find((i) => i.action === action)?.registered === true,
          JSON.stringify(r.error ?? ''),
        );
      }
      results.environment.hotkeys = 'alternative:Control+Alt+Shift+F9/F10/F11';
    });
  }

  // 4. 热键开始：目标窗口在前台，贴近真实演示（不把应用自身当作被演示窗口）
  const startHotkey = await phase('热键开始录制', async () => {
    const h = await hotkeyAndWait(main, HK.startVk, 'recording', 5000);
    check(`${HK.startLabel} 进入 recording`, h.state.status === 'recording');
    return h;
  });
  results.metrics.hotkeyStartMs = startHotkey.latencyMs;
  await sleep(700);
  hud = ctx.pages().find((p) => p.url().includes('#hud'));
  check('HUD 页面存在', Boolean(hud));
  hud.setDefaultTimeout(8000);
  const hudCdp = await ctx.newCDPSession(hud);
  // 新悬浮窗默认收起为胶囊；展开后才显示状态文字与按钮。
  await hud.locator('.hud-page.is-collapsed').waitFor({ timeout: 4000 });
  await hud.locator('.hud-expand').click();
  await hud.locator('.hud-page.is-expanded').waitFor({ timeout: 4000 });
  await hud.locator('.hud-status strong').filter({ hasText: '录制中' }).waitFor({ timeout: 4000 });
  const ensureHudExpanded = async () => {
    if ((await hud.locator('.hud-page.is-expanded').count()) === 0) {
      await hud.locator('.hud-expand').click();
      await hud.locator('.hud-page.is-expanded').waitFor({ timeout: 4000 });
    }
  };
  const st0 = await api(async () => await window.windowRecipe.recording.state());
  check(
    '录制已开始并生成草稿 id',
    st0.ok && st0.value.status === 'recording' && Boolean(st0.value.tutorialId),
    JSON.stringify(st0.value),
  );
  const tutorialId = st0.value.tutorialId;
  const getTutorial = () => api(async (id) => await window.windowRecipe.tutorials.get(id), tutorialId);

  // 5. 连续三次快速点击同一区域（真实鼠标事件）→ 合并为一步
  await phase('点击合并（同区域 3 连点）', async () => {
    await drive(
      [
        'Add-Type @"',
        'using System; using System.Runtime.InteropServices;',
        'public class WRehClick { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e); }',
        '"@',
        '[WRehClick]::SetProcessDPIAware() | Out-Null',
        `[WRehClick]::SetForegroundWindow([IntPtr]${hwnd}) | Out-Null`,
        'Start-Sleep -Milliseconds 180',
        `[WRehClick]::SetCursorPos(${headX}, ${headY}) | Out-Null`,
        'Start-Sleep -Milliseconds 120',
        'for ($i = 0; $i -lt 3; $i++) { [WRehClick]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [WRehClick]::mouse_event(4,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 190 }',
        'Write-Output "clicked3"',
      ].join('\n'),
    );
    let found = null;
    const timeoutAt = Date.now() + 9000;
    while (Date.now() < timeoutAt) {
      const r = await getTutorial();
      const s = r.ok
        ? r.value.steps.find((x) => x.actionType === 'click' && x.context?.clickCount === 3)
        : null;
      if (s && s.screenshotPath) {
        found = s;
        break;
      }
      await sleep(200);
    }
    check(
      '3 次连点合并为一个点击步骤',
      Boolean(found),
      JSON.stringify((await getTutorial()).value?.steps?.map((x) => x.title)),
    );
    check('合并步骤记录了 3 次点击', found.context.clickCount === 3);
    check('合并步骤有真实截图', Boolean(found.screenshotPath), String(found.screenshotPath));
    results.mergeStep = {
      title: found.title,
      clickCount: found.context.clickCount,
      screenshotPath: found.screenshotPath,
    };
    // 主窗口在录制中已隐藏，不能对其 Page.captureScreenshot（隐藏页不会完成绘制，会一直等待）；
    // 这里只截取此刻唯一可见的 HUD。
    await screenshot(hud, hudCdp, '02-hud-recording-after-merge.png');
  });

  // 6. 输入汇总：点击输入区 + 键入 hello world → 附着到点击步骤
  await phase('输入汇总（hello world）', async () => {
    const out = await drive(
      [
        'Add-Type @"',
        'using System; using System.Runtime.InteropServices;',
        'public class WRehType { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e); }',
        '"@',
        '[WRehType]::SetProcessDPIAware() | Out-Null',
        `[WRehType]::SetForegroundWindow([IntPtr]${hwnd}) | Out-Null`,
        'Start-Sleep -Milliseconds 180',
        `[WRehType]::SetCursorPos(${editX}, ${editY}) | Out-Null`,
        'Start-Sleep -Milliseconds 120',
        '[WRehType]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 50; [WRehType]::mouse_event(4,0,0,0,[UIntPtr]::Zero)',
        'Start-Sleep -Milliseconds 650',
        'Add-Type -AssemblyName System.Windows.Forms',
        '[System.Windows.Forms.SendKeys]::SendWait("hello world")',
        'Write-Output "typed"',
      ].join('\n'),
    );
    check('真实键盘输入已发送', out.includes('typed'));
    let found = null;
    let all = null;
    const timeoutAt = Date.now() + 10000;
    while (Date.now() < timeoutAt) {
      const r = await getTutorial();
      all = r.value.steps;
      found = all.find((x) => x.context?.inputSummary === 'hello world') || null;
      if (found && found.screenshotPath) break;
      await sleep(250);
    }
    check(
      '出现输入摘要 hello world',
      Boolean(found),
      JSON.stringify(
        all?.map((x) => ({ title: x.title, s: x.context?.inputSummary, kind: x.context?.inputKind })),
      ),
    );
    check('输入摘要来源为 ascii 兜底', found.context.inputKind === 'ascii', String(found.context.inputKind));
    check(
      '输入已附着到点击步骤（不是独立步骤）',
      found.actionType === 'click' && all.filter((x) => x.actionType === 'click').length === 2,
      JSON.stringify(all.map((x) => x.title)),
    );
    check('输入步骤有真实截图', Boolean(found.screenshotPath));
    results.inputStep = {
      title: found.title,
      inputSummary: found.context.inputSummary,
      inputKind: found.context.inputKind,
      stepCount: all.length,
    };
    await screenshot(hud, hudCdp, '02-hud-recording.png');
  });

  // 7. 暂停 / 继续（真实热键）；暂停期间点击不产生步骤
  const pauseHotkey = await phase('暂停录制', async () => {
    const h = await hotkeyAndWait(main, HK.pauseVk, 'paused', 5000);
    check(`${HK.pauseLabel} 进入 paused`, h.state.status === 'paused');
    return h;
  });
  await sleep(350);
  await ensureHudExpanded();
  await hud.locator('.hud-status strong').filter({ hasText: '已暂停' }).waitFor({ timeout: 3000 });
  await screenshot(hud, hudCdp, '03-hud-paused.png');
  results.metrics.hotkeyPauseMs = pauseHotkey.latencyMs;
  const beforePauseClick = (await getTutorial()).value.steps.length;
  await drive(
    [
      'Add-Type @"',
      'using System; using System.Runtime.InteropServices;',
      'public class WRehPaused { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e); }',
      '"@',
      `[WRehPaused]::SetCursorPos(${headX}, ${headY}) | Out-Null`,
      'Start-Sleep -Milliseconds 100',
      '[WRehPaused]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [WRehPaused]::mouse_event(4,0,0,0,[UIntPtr]::Zero)',
    ].join('\n'),
  );
  await sleep(1000);
  await phase('暂停期间事件被忽略', async () => {
    const after = (await getTutorial()).value.steps.length;
    check('暂停期间点击未生成新步骤', after === beforePauseClick, `${beforePauseClick} -> ${after}`);
  });
  const resumeHotkey = await phase('继续录制', async () => {
    const h = await hotkeyAndWait(main, HK.pauseVk, 'recording', 5000);
    check(`再次 ${HK.pauseLabel} 返回 recording`, h.state.status === 'recording');
    return h;
  });
  results.metrics.hotkeyResumeMs = resumeHotkey.latencyMs;
  await sleep(350);
  await ensureHudExpanded();
  await hud.locator('.hud-status strong').filter({ hasText: '录制中' }).waitFor({ timeout: 3000 });

  // 8. HUD“补一步” → 生成带截图的手动步骤
  await phase('补一步（手动步骤）', async () => {
    await ensureHudExpanded();
    await hud.locator('button').filter({ hasText: '补一步' }).first().click();
    let found = null;
    let all = [];
    const timeoutAt = Date.now() + 9000;
    while (Date.now() < timeoutAt) {
      const r = await getTutorial();
      all = r.value.steps;
      found = all.find((x) => x.actionType === 'manual') || null;
      if (found && found.screenshotPath) break;
      await sleep(200);
    }
    check(
      '新增手动步骤且带真实截图',
      Boolean(found && found.screenshotPath),
      JSON.stringify(all?.map((x) => ({ a: x.actionType, shot: Boolean(x.screenshotPath) }))),
    );
    // 录制开始时若前台窗口不是靶机，会先记录一个 window_switch 上下文步骤；
    // 这里只统计实际操作步骤（连点合并 + 点击输入 + 手动补一步 = 3）。
    const opCount = all.filter((x) => x.actionType !== 'window_switch').length;
    check('补一步后共 3 个操作步骤', opCount === 3, String(opCount));
    await screenshot(hud, hudCdp, '04-hud-after-manual-step.png');
    results.manualStep = { title: found.title, screenshotPath: found.screenshotPath, stepCount: all.length };
  });

  // 9. 录制中资源采样（进程工作集总和与 CPU 原始百分比，3 次采样）
  await phase('录制中资源采样', async () => {
    const samples = [];
    for (let i = 0; i < 3; i += 1) {
      const m = collectMetrics();
      if (m) samples.push(m);
      await sleep(350);
    }
    check('采集到 3 个资源样本', samples.length === 3, JSON.stringify(samples));
    const cores = os.cpus().length;
    const avgMem = samples.reduce((a, b) => a + b.memBytes, 0) / samples.length;
    const avgCpuRaw = samples.reduce((a, b) => a + b.cpuRaw, 0) / samples.length;
    results.metrics.recording = {
      samples,
      avgMemMB: +(avgMem / 1048576).toFixed(1),
      avgCpuRawPercent: +avgCpuRaw.toFixed(1),
      logicalCores: cores,
      avgCpuMachinePercent: +(avgCpuRaw / cores || 0).toFixed(1),
    };
  });

  // 10. 热键停止 → 自动打开新教程编辑器
  const stopHotkey = await phase('热键停止录制', async () => {
    const h = await hotkeyAndWait(main, HK.stopVk, 'idle', 8000);
    check(`${HK.stopLabel} 回到 idle`, h.state.status === 'idle');
    return h;
  });
  results.metrics.hotkeyStopMs = stopHotkey.latencyMs;
  await phase('停止后自动进入编辑器并校验步骤', async () => {
    let entered = false;
    for (let i = 0; i < 80; i += 1) {
      if (main.url().includes('#/editor/' + tutorialId)) {
        entered = true;
        break;
      }
      await sleep(150);
    }
    check('停止后自动跳转到新教程编辑器', entered, main.url());
    await main.locator('input[aria-label="教程标题"]').waitFor({ timeout: 8000 });
    await main.locator('.ProseMirror').first().waitFor({ timeout: 8000 });
    await sleep(700);
    check(
      '迭代二编辑器（Tiptap 正文 + 标注画布）已加载',
      (await main.locator('.ProseMirror').count()) === 1 && (await main.locator('canvas').count()) > 0,
    );
    const r = await getTutorial();
    // tutorials.get 返回 { tutorial, steps }，不是扁平的 TutorialDetail。
    const t = r.value.tutorial;
    const steps = r.value.steps;
    const opSteps = steps.filter((x) => x.actionType !== 'window_switch');
    check('最终教程共 3 个操作步骤', opSteps.length === 3, String(opSteps.length));
    for (const s of steps) {
      const abs = path.join(DATA, 'assets', s.screenshotPath || 'missing');
      check(
        `步骤「${s.title}」截图文件存在且非空`,
        Boolean(s.screenshotPath) && fs.existsSync(abs) && fs.statSync(abs).size > 20000,
        abs,
      );
    }
    results.tutorial = {
      id: t.id,
      title: t.title,
      steps: steps.map((s) => ({
        order: s.orderIndex + 1,
        action: s.actionType,
        title: s.title,
        text: s.plainText,
        clickCount: s.context?.clickCount ?? null,
        inputSummary: s.context?.inputSummary ?? null,
        screenshotPath: s.screenshotPath,
      })),
    };
    await screenshot(main, mainCdp, '05-editor-after-stop.png');
  });

  // 11. 返回教程库后不被“持续自动跳转”拉回编辑器
  await phase('返回教程库不自动跳回', async () => {
    await main.getByText('返回教程库', { exact: true }).click();
    await sleep(900);
    const u1 = main.url();
    await sleep(900);
    const u2 = main.url();
    check('返回后停留在教程库', u1.endsWith('#/') && u2.endsWith('#/'), `${u1} -> ${u2}`);
    await screenshot(main, mainCdp, '06-library-after-return.png');
  });

  // 12. 回收站：移入 → 恢复 → 再移入 → 彻底删除（全部经界面操作）
  const recordedTitle = results.tutorial.title;
  check(
    '已取得录制教程标题（用于回收站断言）',
    typeof recordedTitle === 'string' && recordedTitle.length > 0,
    String(recordedTitle),
  );
  await phase('回收站：移入并恢复', async () => {
    let card = main.locator('.tcard').filter({ hasText: recordedTitle }).first();
    await card.getByRole('button', { name: '移入回收站' }).click();
    let modal = main.locator('.modal-card');
    await modal.getByRole('button', { name: '移入回收站', exact: true }).click();
    await sleep(900);
    check(
      '回收站前教程库不再显示录制教程',
      (await main.locator('.tcard').filter({ hasText: recordedTitle }).count()) === 0,
    );
    await main.locator('.side-nav').getByText('回收站', { exact: true }).click();
    await sleep(800);
    card = main.locator('.tcard').filter({ hasText: recordedTitle }).first();
    check('回收站中可见录制教程', (await card.count()) === 1);
    await screenshot(main, mainCdp, '07-trash-with-recorded.png');
    await card.getByRole('button', { name: /恢复/ }).click();
    await sleep(900);
    check(
      '恢复后回收站不再有该教程',
      (await main.locator('.tcard').filter({ hasText: recordedTitle }).count()) === 0,
    );
    await main.locator('.side-nav').getByText('教程库', { exact: true }).click();
    await sleep(800);
    check(
      '教程库重新出现录制教程',
      (await main.locator('.tcard').filter({ hasText: recordedTitle }).count()) === 1,
    );
    await screenshot(main, mainCdp, '08-library-restored.png');
  });
  await phase('回收站：再次移入并彻底删除', async () => {
    let card = main.locator('.tcard').filter({ hasText: recordedTitle }).first();
    await card.getByRole('button', { name: '移入回收站' }).click();
    let modal = main.locator('.modal-card');
    await modal.getByRole('button', { name: '移入回收站', exact: true }).click();
    await sleep(800);
    await main.locator('.side-nav').getByText('回收站', { exact: true }).click();
    await sleep(800);
    card = main.locator('.tcard').filter({ hasText: recordedTitle }).first();
    await card.getByRole('button', { name: '彻底删除' }).click();
    modal = main.locator('.modal-card');
    await modal.locator('input').fill('彻底删除');
    await modal.getByRole('button', { name: '彻底删除', exact: true }).click();
    await sleep(1000);
    check(
      '彻底删除后回收站不再有该教程',
      (await main.locator('.tcard').filter({ hasText: recordedTitle }).count()) === 0,
    );
    const r = await api(
      async () => await window.windowRecipe.tutorials.list({ view: 'library', filter: 'all', query: '' }),
    );
    check(
      '教程库只剩两个示例',
      r.ok && r.value.length === 2 && !r.value.some((t) => t.title === recordedTitle),
      JSON.stringify(r.value?.map((t) => t.title)),
    );
    await screenshot(main, mainCdp, '09-library-after-purge.png');
  });
  await phase('空闲资源采样', async () => {
    const m = collectMetrics();
    check('采集到空闲样本', Boolean(m));
    results.metrics.idleMemMB = +(m.memBytes / 1048576).toFixed(1);
  });

  results.finishedAt = new Date().toISOString();
  results.totalMs = new Date(results.finishedAt) - new Date(results.startedAt);
  results.ok = results.assertions.every((a) => a.ok);
  fs.writeFileSync(logPath, JSON.stringify(results, null, 2));
  console.log('\n===== 彩排结果 =====');
  console.log('通过断言:', results.assertions.filter((a) => a.ok).length, '/', results.assertions.length);
  console.log(
    '阶段耗时:',
    Object.entries(results.phases)
      .map(([k, v]) => `${k}=${v.ms}ms`)
      .join(' | '),
  );
  console.log(
    '热键响应:',
    JSON.stringify({
      start: results.metrics.hotkeyStartMs,
      pause: results.metrics.hotkeyPauseMs,
      resume: results.metrics.hotkeyResumeMs,
      stop: results.metrics.hotkeyStopMs,
    }),
  );
  console.log('资源:', JSON.stringify(results.metrics.recording), 'idleMemMB=', results.metrics.idleMemMB);
  console.log('录制教程:', JSON.stringify(results.tutorial));
  console.log('总用时(ms):', results.totalMs);
  console.log('结果文件:', logPath);
} catch (e) {
  results.errors.push(String(e && e.stack ? e.stack : e));
  results.ok = false;
  console.error('REHEARSAL FAILED:', e.message);
  try {
    fs.writeFileSync(path.join(EVID, 'rehearsal-result.json'), JSON.stringify(results, null, 2));
  } catch {
    /* ignore */
  }
  process.exitCode = 1;
} finally {
  try {
    await targetApp?.close();
  } catch {
    /* ignore */
  }
  try {
    await browser?.close();
  } catch {
    /* ignore */
  }
  if (app && app.pid) {
    spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { windowsHide: true });
  }
  await sleep(500);
  if ((process.exitCode || 0) === 0) fs.rmSync(DATA, { recursive: true, force: true });
}
