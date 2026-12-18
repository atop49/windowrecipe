// WindowRecipe 迭代三：确定性预检与 PDF / HTML / Markdown 导出端到端验收（真实 Electron + 临时数据目录）
//
// 运行前：npm run build
// 运行：npm run test:e2e:export
// 环境变量：
//   WR_E2E_EXE  指向打包后的 WindowRecipe.exe 时直接验安装/打包版（否则用开发构建）
//   WR_E2E_OUT  证据输出目录（默认 tests/e2e-artifacts/）
//
// 覆盖：未确认/未自查阻断 → 全部确认后通过；截图缺失阻断并可恢复；HTML 自包含单文件；
//       Markdown 降级逐项确认且命令标点不被过度转义；PDF 真实生成；导出记录与定位；指纹过期拒绝。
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
const packagedExe = process.env.WR_E2E_EXE ? path.resolve(process.env.WR_E2E_EXE) : '';
const artifacts = process.env.WR_E2E_OUT
  ? path.resolve(process.env.WR_E2E_OUT)
  : path.join(__dirname, '..', 'e2e-artifacts');
fs.mkdirSync(artifacts, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const startedAt = new Date().toISOString();
let passed = 0;
function check(condition, label) {
  if (!condition) throw new Error(`ASSERT FAILED: ${label}`);
  passed += 1;
  console.log(`  ok ${passed} - ${label}`);
}
function phase(label) {
  console.log(`\n== ${label}`);
}

let app;
let page;
const errors = [];
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'windowrecipe-e2e-export-'));
const env = { ...process.env, WR_USER_DATA_DIR: dataDir };
delete env.ELECTRON_RUN_AS_NODE;

async function closeApp() {
  if (!app) return;
  const child = app.process();
  await Promise.race([app.close().catch(() => undefined), sleep(5000)]);
  if (child && child.exitCode === null) {
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    await sleep(600);
  }
  app = undefined;
  page = undefined;
}

async function findMainWindow(instance) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    for (const candidate of instance.windows()) {
      const url = candidate.url();
      if (url.includes('#/hud') || url.includes('#hud') || url === 'about:blank') continue;
      try {
        const isMain = await candidate.evaluate(() =>
          Boolean(document.querySelector('aside.sidebar') && document.querySelector('.app-shell')),
        );
        if (isMain) return candidate;
      } catch {
        /* 页面仍在加载 */
      }
    }
    await sleep(250);
  }
  throw new Error('主窗口加载超时');
}

async function shot(name) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const result = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(path.join(artifacts, name), Buffer.from(result.data, 'base64'));
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

async function call(apiPath, ...args) {
  const result = await page.evaluate(
    async ({ apiPath, args }) => {
      const parts = apiPath.split('.');
      const key = parts.pop();
      let parent = window.windowRecipe;
      for (const part of parts) parent = parent[part];
      return await parent[key](...args);
    },
    { apiPath, args },
  );
  if (!result.ok) throw new Error(`${apiPath} 失败：${JSON.stringify(result.error)}`);
  return result.value;
}
async function rawCall(apiPath, ...args) {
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

async function until(read, predicate, label, timeout = 20000, interval = 150) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (predicate(last)) return last;
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}（最后结果：${JSON.stringify(last)?.slice(0, 400)}）`);
}

const dialog = () => page.locator('[role="dialog"]').filter({ hasText: '预检与导出' });
async function openDialog() {
  if ((await dialog().count()) === 0) {
    await page.getByRole('button', { name: /预检与导出/ }).click();
  }
  await dialog().waitFor({ state: 'visible', timeout: 8000 });
  await dialog()
    .locator('[data-testid="export-start"], [data-testid="export-blocked"]')
    .first()
    .waitFor({ timeout: 8000 });
  await sleep(350);
}
async function closeDialog() {
  await dialog().getByRole('button', { name: '关闭', exact: true }).click();
  await dialog()
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => undefined);
}
async function selectFormat(name) {
  await dialog().getByRole('tab', { name }).click();
  await sleep(350);
}
async function startExportAndWait(format) {
  const before = (await call('export.history')).map((job) => job.id);
  await dialog().locator('[data-testid="export-start"]').click();
  return until(
    async () =>
      (await call('export.history')).find((job) => job.format === format && !before.includes(job.id)),
    (job) => job && job.status !== 'pending' && job.status !== 'running',
    `${format} 导出完成`,
    30000,
  );
}
const transcript = () => page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').trim());

try {
  phase('启动隔离应用');
  app = await electron.launch({
    executablePath: packagedExe || electronPath,
    args: packagedExe ? [] : [root],
    cwd: root,
    env,
    timeout: 30000,
  });
  page = await findMainWindow(app);
  page.on('pageerror', (error) => errors.push(`PAGEERROR: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`CONSOLE: ${message.text()}`);
  });
  await until(transcript, (text) => text.includes('教程库'), '教程库页面');

  phase('准备教程：加载示例 → 预检阻断 → 逐项确认');
  await call('samples.load');
  const list = await until(
    () => call('tutorials.list', { view: 'library', filter: 'all', query: '' }),
    (items) => items.length >= 2,
    '示例加载完成',
  );
  const target = list.find((item) => item.title.includes('配置 Python 开发环境'));
  if (!target) throw new Error('未找到示例教程：配置 Python 开发环境');
  const id = target.id;
  let detail = await call('tutorials.get', id);
  check(detail.steps.length === 8, '已加载 8 步的 Python 示例（带文字格式、批注、标注与马赛克）');
  check(
    detail.steps.some((step) => step.workflowState !== 'confirmed'),
    '初始存在未确认步骤',
  );

  await page.goto(`${page.url().split('#')[0]}#/editor/${id}`);
  await until(
    () => page.locator('.ProseMirror').count(),
    (count) => count > 0,
    '编辑器 Tiptap 页面',
  );
  await openDialog();
  check(
    (await dialog().locator('[data-testid="export-blocked"]').count()) === 1,
    '预检阻断态可见（存在未确认步骤）',
  );
  check(await dialog().locator('[data-testid="export-start"]').isDisabled(), '阻断时开始导出按钮禁用');
  const blockedText = await transcript();
  check(blockedText.includes('预检未通过') || blockedText.includes('阻断'), '界面列出了阻断原因');
  await shot('export-01-precheck-blocked.png');
  await closeDialog();

  for (let index = 0; index < detail.steps.length; index++) {
    let step = detail.steps[index];
    const wanted = index === 6 ? 'masked' : 'none';
    if (step.sensitiveReview !== wanted) {
      await call('steps.setSensitive', step.id, step.revision, wanted);
      step = (await call('tutorials.get', id)).steps[index];
    }
    if (step.workflowState !== 'confirmed') {
      await call('steps.confirm', step.id, step.revision);
    }
  }
  detail = await call('tutorials.get', id);
  check(
    detail.steps.every((step) => step.workflowState === 'confirmed'),
    '8 步全部确认',
  );
  check(detail.steps[6].sensitiveReview === 'masked', '第 7 步为已打码（示例马赛克）');

  phase('每步多图：追加图片 → 状态回退 → 重新确认');
  const extraImageDataUrl = `data:image/png;base64,${fs
    .readFileSync(path.join(root, 'resources/samples/excel-files.png'))
    .toString('base64')}`;
  const firstBeforeAdd = detail.steps[0];
  const withExtra = await call(
    'steps.addImage',
    firstBeforeAdd.id,
    firstBeforeAdd.revision,
    extraImageDataUrl,
  );
  check(
    withExtra.images?.length === 2 && withExtra.revision === firstBeforeAdd.revision + 1,
    '第 1 步成功追加第二张图片（修订号 +1）',
  );
  check(
    withExtra.workflowState === 'edited' &&
      withExtra.sensitiveReview === 'unchecked' &&
      withExtra.confirmedAt === null,
    '追加图片后自动回到未确认/未自查状态',
  );
  let firstAfterAdd = withExtra;
  if (firstAfterAdd.sensitiveReview !== 'none') {
    await call('steps.setSensitive', firstAfterAdd.id, firstAfterAdd.revision, 'none');
    firstAfterAdd = (await call('tutorials.get', id)).steps[0];
  }
  if (firstAfterAdd.workflowState !== 'confirmed') {
    await call('steps.confirm', firstAfterAdd.id, firstAfterAdd.revision);
  }
  detail = await call('tutorials.get', id);
  check(
    detail.steps[0].images?.length === 2 && detail.steps[0].workflowState === 'confirmed',
    '多图步骤重新确认后通过预检',
  );

  await openDialog();
  check((await dialog().locator('[data-testid="export-start"]').count()) === 1, '全部确认后出现开始导出按钮');
  await selectFormat('HTML');
  const htmlJob = await startExportAndWait('html');
  check(htmlJob.status === 'completed', 'HTML 导出完成');
  const htmlPath = htmlJob.filePath;
  const html = fs.readFileSync(htmlPath, 'utf8');
  check(html.startsWith('<!doctype html>'), 'HTML 产物为自包含单文件');
  check(!/<script\b/i.test(html), 'HTML 不含脚本');
  check(
    (html.match(/data:image\/png;base64,/g) || []).length >= 9,
    'HTML 内嵌 9 张烘焙 PNG（含第 1 步两张图）',
  );
  check(html.includes('Content-Security-Policy'), 'HTML 带 CSP');
  check(
    html.includes('background: #ffffff') &&
      html.includes('color: #131926') &&
      html.includes('#4c64e8') &&
      !html.includes('#0F766E') &&
      !html.includes('#1D4E45'),
    'HTML 导出采用白底深蓝黑主题（#131926 / #4c64e8），不含旧墨绿色',
  );
  check(
    html.includes('class="comments"') &&
      html.includes('生产项目建议固定版本号') &&
      !html.includes('注意：先确认提示符') &&
      !html.includes('<canvas'),
    'HTML 保留批注文本，标注文字仅存在于烘焙后的图片中',
  );
  check(
    (html.match(/<figure class="screenshot">/g) || []).length === 9,
    'HTML 含 9 个截图图块（第 1 步逐图输出两张）',
  );
  check(
    htmlJob.warnings.some((line) => line.startsWith('WARN-01:')),
    '警告项（模板文案）写入导出记录',
  );
  check(
    html.includes('style="color:#B45309"') &&
      html.includes('style="color:#2563EB"') &&
      (html.match(/<mark\b/g) || []).length === 4,
    'HTML 保留步骤文字颜色（2 种）与 4 处背景高亮',
  );

  phase('截图缺失阻断与恢复');
  const stepForMissing = detail.steps[1];
  const missingAbs = path.join(dataDir, 'assets', stepForMissing.screenshotPath);
  const backupAbs = `${missingAbs}.e2e-bak`;
  fs.renameSync(missingAbs, backupAbs);
  await dialog().getByRole('button', { name: '重新预检' }).click();
  await until(
    () => dialog().locator('[data-testid="export-blocked"]').count(),
    (count) => count === 1,
    '截图缺失后预检变为阻断',
  );
  const missingText = await transcript();
  check(/缺失|无法读取|预检未通过/.test(missingText), '缺截图时给出明确阻断提示');
  check(await dialog().locator('[data-testid="export-start"]').isDisabled(), '缺截图时开始导出按钮禁用');
  fs.renameSync(backupAbs, missingAbs);
  await dialog().getByRole('button', { name: '重新预检' }).click();
  await until(
    () => dialog().locator('[data-testid="export-start"]').count(),
    (count) => count === 1 && dialog().locator('[data-testid="export-start"]').isEnabled(),
    '恢复截图后预检通过',
  );

  phase('Markdown：降级确认 + 命令标点保持可读');
  await selectFormat('Markdown');
  const boxes = dialog().locator('section[aria-label="Markdown 降级确认"] input[type="checkbox"]');
  check((await boxes.count()) === 3, 'Markdown 列出 3 类降级项（颜色/高亮/批注）');
  check(
    await dialog().locator('[data-testid="export-start"]').isDisabled(),
    '未确认降级项时不能导出 Markdown',
  );
  await shot('export-02-md-confirm.png');
  for (let i = 0; i < (await boxes.count()); i++) await boxes.nth(i).check();
  await until(
    () => dialog().locator('[data-testid="export-start"]').isEnabled(),
    (enabled) => enabled === true,
    '逐项确认后 Markdown 导出按钮启用',
  );
  const mdJob = await startExportAndWait('md');
  check(mdJob.status === 'completed', 'Markdown 导出完成');
  const md = fs.readFileSync(mdJob.filePath, 'utf8');
  check(md.includes('python -m venv .venv'), 'Markdown 中命令保留可读（未转义连字符/点）');
  check(md.includes('**pip install requests**'), 'Markdown 相邻同格式文本合并为一个加粗片段');
  check(md.includes('> **批注 [1]**：'), 'Markdown 保留批注引用（可读降级）');
  check(
    md.includes('python -m venv .venv') &&
      md.includes('.assets/step-01-01.png') &&
      md.includes('.assets/step-01-02.png'),
    'Markdown 多图使用相对 assets 链接（第 1 步 01/02 两张）',
  );
  const mdAssets = mdJob.filePath.replace(/\.md$/, '.assets');
  check(
    fs.existsSync(mdAssets) && fs.readdirSync(mdAssets).filter((f) => f.endsWith('.png')).length === 9,
    'Markdown 伴生 9 张烘焙 PNG',
  );
  check(
    mdJob.warnings.some((line) => line.startsWith('MD-COLOR:')) &&
      mdJob.warnings.some((line) => line.startsWith('MD-HIGHLIGHT:')) &&
      mdJob.warnings.some((line) => line.startsWith('MD-COMMENT:')),
    '降级确认结果写入导出记录',
  );

  phase('PDF 导出与导出记录');
  await selectFormat('PDF');
  const pdfJob = await startExportAndWait('pdf');
  check(pdfJob.status === 'completed', 'PDF 导出完成（真实 printToPDF）');
  const pdf = fs.readFileSync(pdfJob.filePath);
  // 保留一份导出产物用于人工目检与文档证据（临时数据目录随后会被清理）。
  fs.copyFileSync(htmlPath, path.join(artifacts, 'export-sample.html'));
  fs.copyFileSync(mdJob.filePath, path.join(artifacts, 'export-sample.md'));
  fs.copyFileSync(pdfJob.filePath, path.join(artifacts, 'export-sample.pdf'));
  check(pdf.subarray(0, 5).toString('latin1') === '%PDF-', 'PDF 文件头有效');
  check(pdf.length > 100000, `PDF 体积合理（${pdf.length} 字节，含烘焙图片）`);
  const jobs = await call('export.history', id);
  check(
    jobs.length === 3 && jobs.every((job) => job.status === 'completed'),
    '导出记录包含 HTML/Markdown/PDF 三条完成记录',
  );
  const paths = jobs.map((job) => job.filePath);
  check(
    new Set(paths).size === 3 && paths.every((file) => fs.existsSync(file)),
    '三种格式各自落盘且互不覆盖',
  );
  check(
    jobs.every((job) => job.id.startsWith('exp_')),
    '导出记录编号合法',
  );
  await dialog().getByRole('button', { name: '刷新记录' }).click();
  await until(transcript, (text) => text.includes(path.basename(pdfJob.filePath)), '导出记录展示产物文件名');
  check(
    await dialog().getByRole('button', { name: '定位文件' }).first().isEnabled(),
    '导出记录提供可用的“定位文件”操作（实际调用见单测 locateFile）',
  );
  await shot('export-03-export-done.png');
  await closeDialog();

  phase('导出记录独立页面');
  await page.locator('aside.sidebar a').filter({ hasText: '导出记录' }).click();
  await until(transcript, (text) => text.includes('所有导出成品都在这里'), '导出记录独立页面');
  const historyRows = page.locator('.exports-list .export-row:not(.export-row-head)');
  await until(
    () => historyRows.count(),
    (count) => count === 3,
    '导出记录页展示三条完成记录',
  );
  const historyText = await transcript();
  const historyFileNames = [
    path.basename(pdfJob.filePath),
    path.basename(jobs.find((job) => job.format === 'html').filePath),
    path.basename(jobs.find((job) => job.format === 'md').filePath),
  ];
  check(
    historyText.includes('配置 Python 开发环境') &&
      historyText.includes('已完成') &&
      historyFileNames.every((name) => historyText.includes(name)),
    '导出记录页展示教程名、完成状态与各格式产物文件名',
  );
  check(
    (await historyRows.first().getByRole('button', { name: '定位文件' }).count()) === 1 &&
      (await historyRows.first().getByRole('button', { name: '打开教程' }).count()) === 1,
    '导出记录页提供定位文件与打开教程操作',
  );
  await shot('export-04-exports-page.png');
  await historyRows.first().getByRole('button', { name: '打开教程' }).click();
  await until(transcript, (text) => text.includes('预检与导出'), '从导出记录打开教程');
  check(
    page.url().includes(`#/editor/${id}`) &&
      (await page.locator('.ed2-title-input').inputValue()) === '配置 Python 开发环境',
    '从导出记录可打开对应教程',
  );

  phase('指纹过期拦截');
  const pre = await call('export.precheck', id, 'html');
  check(pre.blocked === false && typeof pre.fingerprint === 'string', '预检返回可用的指纹');
  await call('tutorials.rename', id, '配置 Python 开发环境（修改后）');
  const stale = await rawCall('export.start', {
    tutorialId: id,
    format: 'html',
    fingerprint: pre.fingerprint,
  });
  check(
    stale.ok === false && stale.error?.code === 'EXP_PRECHECK_STALE',
    '预检后教程变化 → EXP_PRECHECK_STALE（不按旧结果导出）',
  );

  check(
    errors.length === 0,
    `页面无未捕获错误（实际：${errors.length ? errors.join(' | ').slice(0, 300) : '0'}）`,
  );

  const summary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    passed,
    status: 'passed',
    packaged: Boolean(packagedExe),
    exports: jobs.map((job) => ({
      id: job.id,
      format: job.format,
      bytes: fs.statSync(job.filePath).size,
      warnings: job.warnings.length,
    })),
    artifacts: fs
      .readdirSync(artifacts)
      .filter((name) => name.startsWith('export-') && name.endsWith('.png'))
      .sort(),
  };
  fs.writeFileSync(path.join(artifacts, 'export-last-run.json'), JSON.stringify(summary, null, 2));
  console.log(`\nEXPORT E2E PASSED — ${passed} 项断言`);
} catch (error) {
  console.error('\nEXPORT E2E FAILED:', error instanceof Error ? error.message : error);
  try {
    if (page) await shot('export-error.png');
    fs.writeFileSync(
      path.join(artifacts, 'export-last-run.json'),
      JSON.stringify(
        { startedAt, finishedAt: new Date().toISOString(), passed, status: 'failed', error: String(error) },
        null,
        2,
      ),
    );
  } catch {
    /* 忽略证据写入失败 */
  }
  process.exitCode = 1;
} finally {
  await closeApp();
  await sleep(500);
  try {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
  } catch (error) {
    console.log('  [warn] 临时数据目录未完全清理：', error instanceof Error ? error.message : String(error));
  }
}
process.exit(process.exitCode ?? 0);
