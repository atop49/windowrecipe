// WindowRecipe 迭代一性能基准（真实 Electron + 真实系统输入 + 可选钩子采样）
//
// 运行前：npm run build
// 运行：  npm run perf
//
// 测什么：
//   1) 2000 次系统 Shift 按下 → uiohook 回调：回调内耗时（P50/P95/P99）与送达延迟；
//   2) 42 次真实左键点击（前 2 次预热、后 40 次计入）→ 每步 PNG 落盘：
//      外部时钟测量 click 注入时刻 → 截图文件 mtime，得到点击→落盘延迟；
//      同时输出第 1 次冷启动点击和预热点击的耗时供参考。
//
// 说明：
//   - 这是“开发机上、暖机后的稳态”基准，不等于任意机器/任意负载下的保证值；
//   - 关闭录屏/远程桌面/电源节能等干扰后测量；不要在正在使用的办公文档上运行；
//   - 使用独立临时数据目录 + 自建玩具窗口 fixture，输入只发送到该窗口；
//   - 采样的回调计时只在 WR_PERF_LOG 设置时启用，不影响生产默认路径。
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
const fixtureDir = path.join(__dirname, '..', 'e2e', 'fixtures', 'input-target');
const artifacts = path.join(__dirname, '..', 'perf-artifacts');
fs.mkdirSync(artifacts, { recursive: true });

const arg = (name, fallback) => {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? Number(hit.split('=')[1]) : fallback;
};
const KEY_COUNT = arg('keys', 2000);
const KEY_GAP_MS = arg('key-gap', 4);
const CLICK_COUNT = arg('clicks', 42);
const WARMUP_CLICKS = 2;
const CLICK_GAP_MS = arg('click-gap', 900);
const INJECTOR = path.join(artifacts, 'InputInjector.exe');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round2 = (value) => Math.round(value * 100) / 100;

function ensureInjector() {
  if (fs.existsSync(INJECTOR)) return;
  const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
  const built = spawnSync(
    csc,
    ['/nologo', '/optimize+', '/target:exe', `/out:${INJECTOR}`, path.join(__dirname, 'InputInjector.cs')],
    { encoding: 'utf8' },
  );
  if (built.status !== 0 || !fs.existsSync(INJECTOR)) {
    throw new Error(`InputInjector 编译失败：${built.stderr || built.stdout}`);
  }
}

function injector(args) {
  const result = spawnSync(INJECTOR, args, { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`InputInjector ${args[0]} 失败（${result.status}）：${(result.stderr || '').trim()}`);
  }
  return (result.stdout || '').trim();
}

function ps(code) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', code], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  });
  if (result.error) throw result.error;
  return result.stdout || '';
}

async function findMainWindow(app) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    for (const p of app.windows()) {
      const url = p.url();
      if (url.includes('#/hud') || url.includes('#hud') || url === 'about:blank') continue;
      try {
        const isMain = await p.evaluate(() =>
          Boolean(document.querySelector('aside.sidebar') && document.querySelector('.app-shell')),
        );
        if (isMain) return p;
      } catch {
        /* loading */
      }
    }
    await sleep(250);
  }
  throw new Error('等待主窗口加载超时');
}

async function until(read, predicate, label, timeout = 20000, interval = 100) {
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
  throw new Error(`等待超时：${label}（${JSON.stringify(last)?.slice(0, 300)}）`);
}

async function closeApp(app) {
  if (!app) return;
  const child = app.process();
  await Promise.race([app.close().catch(() => undefined), sleep(5000)]);
  if (child && child.exitCode === null) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    await sleep(600);
  }
}

async function callApi(page, method, ...args) {
  return page.evaluate(
    ({ method, args }) => {
      const [namespace, fn] = method.split('.');
      return window.windowRecipe[namespace][fn](...args);
    },
    { method, args },
  );
}

function percentile(sorted, p) {
  if (sorted.length === 0) return NaN;
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo);
}

function summarize(values) {
  const clean = values.filter((value) => Number.isFinite(value));
  const sorted = [...clean].sort((a, b) => a - b);
  const mean = clean.reduce((sum, value) => sum + value, 0) / Math.max(clean.length, 1);
  return {
    n: clean.length,
    min: round2(sorted[0] ?? NaN),
    mean: round2(mean),
    p50: round2(percentile(sorted, 0.5)),
    p90: round2(percentile(sorted, 0.9)),
    p95: round2(percentile(sorted, 0.95)),
    p99: round2(percentile(sorted, 0.99)),
    max: round2(sorted[sorted.length - 1] ?? NaN),
  };
}

function parseTimeline(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split(','));
}

function targetRect(hwnd) {
  const out = ps(
    [
      'Add-Type @"',
      'using System; using System.Runtime.InteropServices;',
      'public struct WRECT_PERF { public int L, T, R, B; }',
      'public class WrPerfRect { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out WRECT_PERF r); }',
      '"@',
      '[WrPerfRect]::SetProcessDPIAware() | Out-Null',
      '$r = New-Object WRECT_PERF',
      `[WrPerfRect]::GetWindowRect([IntPtr]${hwnd}, [ref]$r) | Out-Null`,
      'Write-Output ("{0},{1},{2},{3}" -f $r.L, $r.T, $r.R, $r.B)',
    ].join('\n'),
  );
  return out.trim().split(',').map(Number);
}

function readPerf(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed.samples) ? parsed.samples : [];
  } catch {
    return [];
  }
}

let app;
let targetApp;
let dataDir;
const startedAt = new Date();

try {
  ensureInjector();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'windowrecipe-perf-'));
  const targetDataDir = path.join(dataDir, 'target-profile');
  const perfFile = path.join(artifacts, 'perf-samples.json');
  const env = { ...process.env, WR_USER_DATA_DIR: dataDir, WR_PERF_LOG: perfFile };
  delete env.ELECTRON_RUN_AS_NODE;

  console.log('== 启动被测应用（独立数据目录）');
  app = await electron.launch({ executablePath: electronPath, args: [root], cwd: root, env, timeout: 30000 });
  const page = await findMainWindow(app);
  await until(
    () => page.evaluate(() => document.body.innerText || ''),
    (text) => text.includes('还没有教程'),
    '空库首屏',
  );
  const info = await callApi(page, 'app.info');
  console.log(
    `  app=${info.value.name} ${info.value.version} electron=${info.value.isPackaged ? 'packaged' : 'dev'}`,
  );

  console.log('== 启动隔离测试窗口');
  targetApp = await electron.launch({
    executablePath: electronPath,
    args: [fixtureDir, `--user-data-dir=${targetDataDir}`],
    cwd: root,
    env,
    timeout: 30000,
  });
  const targetPage = await targetApp.firstWindow();
  await targetPage.waitForLoadState('domcontentloaded');
  await sleep(700);
  const targetHwnd = await targetApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readBigUInt64LE(0).toString(),
  );
  const dpr = await targetPage.evaluate(() => window.devicePixelRatio);
  const rect = targetRect(targetHwnd);
  if (rect.length !== 4 || !rect.every(Number.isFinite) || rect[2] <= rect[0] || rect[3] <= rect[1]) {
    throw new Error(`无法取得测试窗口位置：${rect}`);
  }
  console.log(`  hwnd=${targetHwnd} rect=${rect.join(',')} dpr=${dpr}`);

  await targetApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.show();
    win.focus();
  });
  await sleep(300);
  let focusOut = injector(['focus', targetHwnd]);
  if (!focusOut.includes('foreground=')) console.log(`  focus: ${focusOut}`);

  // 目标窗口不在前台时，先在标题栏空白处点一下（尚未开始录制，不会进入教程）。
  if (!focusOut.includes(`foreground=${targetHwnd}`)) {
    injector(['clicks', path.join(artifacts, 'focus-click.txt'), '0', `${rect[0] + 260},${rect[1] + 18}`]);
    await sleep(400);
    focusOut = injector(['focus', targetHwnd]);
  }
  console.log(`  ${focusOut}`);

  console.log('== 通过界面 API 开始录制（真实钩子与截图管线）');
  const start = await callApi(page, 'recording.start');
  if (!start.ok || start.value.status !== 'recording')
    throw new Error(`开始录制失败：${JSON.stringify(start)}`);
  await sleep(1000);
  injector(['focus', targetHwnd]);
  const preState = await callApi(page, 'recording.state');
  if (preState.value.stepCount !== 0)
    console.log(`  note: 录制开始后已有 ${preState.value.stepCount} 个步骤`);

  // ---------- 1) 钩子回调基准：2000 次 Shift 按下 ----------
  console.log(`== 钩子回调：${KEY_COUNT} 次系统 Shift 按下，间隔约 ${KEY_GAP_MS} ms`);
  const keysTimeline = path.join(artifacts, 'keys-timeline.txt');
  const keysOut = injector(['keys', keysTimeline, String(KEY_COUNT), String(KEY_GAP_MS)]);
  const keyRows = parseTimeline(keysTimeline);
  const keySends = keyRows.map((row) => Number(row[2]));
  console.log(`  ${keysOut}; timeline=${keyRows.length}`);
  await sleep(1800);
  const keySamplesAll = keySamplesWindow(perfFile, keySends[0], keySends[keySends.length - 1] + 2500);
  function keySamplesWindow(file, from, to) {
    return readPerf(file).filter(
      (sample) => sample.kind === 'keydown' && sample.at >= from - 200 && sample.at <= to,
    );
  }
  console.log(`  perf keydown samples=${keySamplesAll.length}`);
  if (keySamplesAll.length < KEY_COUNT * 0.9)
    throw new Error(`钩子采样不足：${keySamplesAll.length}/${KEY_COUNT}`);

  // ---------- 2) 点击→截图落盘基准 ----------
  console.log(
    `== 点击→截图落盘：${CLICK_COUNT} 次真实左键点击（含 ${WARMUP_CLICKS} 次预热），间隔约 ${CLICK_GAP_MS} ms`,
  );
  const points = [];
  const cols = 6;
  const rows = Math.max(1, Math.ceil(CLICK_COUNT / cols));
  const left = rect[0] + 120;
  const right = rect[2] - 120;
  const top = rect[1] + 140;
  const bottom = rect[3] - 100;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols && points.length < CLICK_COUNT; col += 1) {
      const x = Math.round(cols === 1 ? (left + right) / 2 : left + ((right - left) * col) / (cols - 1));
      const y = Math.round(rows === 1 ? (top + bottom) / 2 : top + ((bottom - top) * row) / (rows - 1));
      points.push(`${x},${y}`);
    }
  }
  const clicksTimeline = path.join(artifacts, 'clicks-timeline.txt');
  const clicksOut = injector(['clicks', clicksTimeline, String(CLICK_GAP_MS), ...points]);
  console.log(`  ${clicksOut}`);
  const clickRows = parseTimeline(clicksTimeline);
  const clickSends = clickRows.map((row) => Number(row[2]));
  if (clickRows.length !== points.length)
    throw new Error(`点击时间线数量不符：${clickRows.length}/${points.length}`);

  const tutorialId = start.value.tutorialId;
  const detail = await until(
    async () => {
      const result = await callApi(page, 'tutorials.get', tutorialId);
      return result.ok ? result.value : null;
    },
    (value) =>
      Boolean(value && value.steps.length >= CLICK_COUNT && value.steps.every((step) => step.screenshotPath)),
    '全部点击步骤落库并写盘',
    45000,
  );
  await sleep(700);
  const steps = [...detail.steps].sort((a, b) => a.orderIndex - b.orderIndex);
  const switchSteps = steps.filter((step) => step.actionType === 'window_switch');
  const clickSteps = steps.filter(
    (step) => step.actionType !== 'window_switch' && step.actionType !== 'manual',
  );
  console.log(`  steps=${steps.length} clickSteps=${clickSteps.length} switchSteps=${switchSteps.length}`);
  if (clickSteps.length !== CLICK_COUNT) {
    throw new Error(
      `点击步骤数不符：期望 ${CLICK_COUNT}，实际 ${clickSteps.length}（switch=${switchSteps.length}，steps=${steps.length}）；` +
        '可能是首次点击前目标窗口不在前台，或相邻点击被合并',
    );
  }
  const latencies = [];
  const fileSizes = [];
  for (let i = 0; i < clickSteps.length; i += 1) {
    const step = clickSteps[i];
    if (step.context?.clickCount && step.context.clickCount !== 1) {
      throw new Error(`第 ${i + 1} 步 clickCount=${step.context.clickCount}，不应发生合并`);
    }
    const abs = path.join(dataDir, 'assets', step.screenshotPath);
    const stat = fs.statSync(abs);
    const header = Buffer.alloc(8);
    const fd = fs.openSync(abs, 'r');
    fs.readSync(fd, header, 0, 8, 0);
    fs.closeSync(fd);
    const isPng = header.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!isPng || stat.size < 5000) throw new Error(`第 ${i + 1} 步截图文件无效：${abs}`);
    fileSizes.push(stat.size);
    latencies.push(stat.mtimeMs - clickSends[i]);
  }
  console.log(
    `  files verified=${fileSizes.length}; bytes min=${Math.min(...fileSizes)} max=${Math.max(...fileSizes)}`,
  );

  const finalState = await callApi(page, 'recording.state');
  const stop = await callApi(page, 'recording.stop');
  if (!stop.ok) console.log(`  warning: stop returned ${JSON.stringify(stop).slice(0, 200)}`);
  await sleep(1600);

  // 先读 perf 再关闭（close 后文件不会被删除，但 timer 可能来不及落最后一次）。
  const allSamples = readPerf(perfFile);
  const keySamples = allSamples.filter(
    (sample) =>
      sample.kind === 'keydown' &&
      sample.at >= keySends[0] - 200 &&
      sample.at <= keySends[keySends.length - 1] + 2500,
  );
  const mouseSamples = allSamples.filter(
    (sample) =>
      sample.kind === 'mousedown' &&
      sample.at >= clickSends[0] - 300 &&
      sample.at <= clickSends[clickSends.length - 1] + 2500,
  );
  const keyPair = keySamples.slice(0, keySends.length);
  const mousePair = mouseSamples.slice(0, clickSends.length);
  const keyHandler = summarize(keyPair.map((sample) => sample.handlerMs));
  const keyDelivery = summarize(keyPair.map((sample, i) => sample.at - keySends[i]));
  const clickHandler = summarize(mousePair.map((sample) => sample.handlerMs));
  const clickCallbackDelivery = summarize(mousePair.map((sample, i) => sample.at - clickSends[i]));

  const warm = latencies.slice(0, WARMUP_CLICKS);
  const measured = latencies.slice(WARMUP_CLICKS);
  const result = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    electron: require('electron/package.json').version,
    platform: `${os.type()} ${os.release()} ${process.env.PROCESSOR_ARCHITECTURE || ''}`,
    cpu: os.cpus()[0]?.model || 'unknown',
    totalMemGB: round2(os.totalmem() / 1024 ** 3),
    displayScale: dpr,
    appVersion: info.value.version,
    isPackaged: info.value.isPackaged,
    params: {
      keyCount: KEY_COUNT,
      keyGapMs: KEY_GAP_MS,
      clickCount: CLICK_COUNT,
      warmupClicks: WARMUP_CLICKS,
      clickGapMs: CLICK_GAP_MS,
    },
    hook: {
      keySamplesRequested: KEY_COUNT,
      keySamplesReceived: keySamples.length,
      keyHandlerMs: keyHandler,
      keyDeliveryMs: keyDelivery,
      clickSamplesReceived: mouseSamples.length,
      clickHandlerMs: clickHandler,
      clickCallbackDeliveryMs: clickCallbackDelivery,
      targets: { callbackP99Ms: 20 },
    },
    clickToFile: {
      method: 'UTC epoch ms: injector timestamp immediately before SendInput left-down → PNG file mtime',
      warmupLatencyMs: warm.map(round2),
      coldFirstClickMs: round2(latencies[0]),
      firstMeasuredClickMs: round2(latencies[WARMUP_CLICKS]),
      measuredMs: measured.map(round2),
      measured: summarize(measured),
      all: summarize(latencies),
      targetP95Ms: 500,
      pass:
        percentile(
          [...measured].sort((a, b) => a - b),
          0.95,
        ) <= 500,
    },
    steps: {
      tutorialId,
      total: steps.length,
      clicks: clickSteps.length,
      windowSwitch: switchSteps.length,
      allScreenshotBytes: { min: Math.min(...fileSizes), max: Math.max(...fileSizes) },
      statusBeforeStop: finalState.ok ? finalState.value.status : 'unknown',
    },
    verdict: {
      clickP95Pass:
        measured.length > 0 &&
        percentile(
          [...measured].sort((a, b) => a - b),
          0.95,
        ) <= 500,
      keyHandlerP99Pass: keyHandler.p99 <= 20,
    },
  };
  fs.writeFileSync(path.join(artifacts, 'perf-result.json'), JSON.stringify(result, null, 2));

  console.log('\n===== 结果摘要 =====');
  console.log(`钩子回调（${keySamples.length}/${KEY_COUNT} 个 keydown 采样）`);
  console.log(`  回调处理耗时 ms: ${JSON.stringify(keyHandler)}`);
  console.log(`  事件送达延迟 ms: ${JSON.stringify(keyDelivery)}`);
  console.log(`左键 mousedown 回调处理耗时 ms（${mouseSamples.length} 个）: ${JSON.stringify(clickHandler)}`);
  console.log(`点击→截图落盘延迟 ms（${measured.length} 次计入，不含 ${WARMUP_CLICKS} 次预热）`);
  console.log(`  ${JSON.stringify(result.clickToFile.measured)}`);
  console.log(
    `  冷启动首击=${result.clickToFile.coldFirstClickMs} ms；预热=${JSON.stringify(result.clickToFile.warmupLatencyMs)} ms`,
  );
  console.log(
    `判定：点击 P95≤500ms → ${result.verdict.clickP95Pass ? 'PASS' : 'FAIL'}；钩子回调 P99≤20ms → ${result.verdict.keyHandlerP99Pass ? 'PASS' : 'FAIL'}`,
  );
  console.log(`结果文件：${path.join(artifacts, 'perf-result.json')}`);
  console.log(`开始时间：${startedAt.toISOString()}`);
} catch (error) {
  console.error(`PERF FAILED: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await closeApp(targetApp).catch(() => undefined);
  await closeApp(app).catch(() => undefined);
  if (dataDir) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
        break;
      } catch {
        await sleep(400);
      }
    }
  }
}
