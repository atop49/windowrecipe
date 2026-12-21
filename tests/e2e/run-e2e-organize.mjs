// WindowRecipe “AI 整理建议 + 质量概览 + 安全与隐私”端到端验收
//
// 运行前：npm run build（或设置 WR_E2E_EXE 指向打包后的 WindowRecipe.exe）
// 运行：  npm run test:e2e:organize
//
// 覆盖：整理建议仅生成不改库 → 忽略 / 取消 / 二次确认后应用合并、拆分、补全；
//       应用拆分后原步骤保留截图、新建后继步骤无截图并标记为已编辑；
//       质量概览页计数与本机 overview 服务一致、刷新不发网络请求；
//       安全与隐私页可访问且包含关键说明。
import { _electron as electron } from 'playwright';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import http from 'node:http';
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
let passed = 0;
function check(condition, label) {
  if (!condition) throw new Error(`ASSERT FAILED: ${label}`);
  passed += 1;
  console.log(`  ok ${passed} - ${label}`);
}
function phase(label) {
  console.log(`\n== ${label}`);
}

// ---------- 本地 mock OpenAI Chat Completions ----------
const mock = { requests: [] };
const server = http.createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    send(404, { error: 'not found' });
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body = {};
  try {
    body = JSON.parse(raw);
  } catch {
    /* 保持空对象 */
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const last = messages.at(-1) ?? {};
  const system = String(messages.find((m) => m.role === 'system')?.content ?? '');
  const isOrganize = system.includes('结构编辑');
  let payload = null;
  try {
    payload = JSON.parse(String(last.content ?? ''));
  } catch {
    /* 非 JSON 请求（例如握手） */
  }
  const record = {
    kind: isOrganize ? 'organize' : 'other',
    model: body.model ?? null,
    auth: req.headers.authorization ? 'present' : 'missing',
    hasImage: Array.isArray(last.content) && last.content.some((part) => part?.type === 'image_url'),
    stepCount: Array.isArray(payload?.steps) ? payload.steps.length : 0,
    stepIds: Array.isArray(payload?.steps) ? payload.steps.map((step) => step?.id) : [],
    systemHead: system.slice(0, 24),
  };
  mock.requests.push(record);
  if (!isOrganize) {
    send(200, {
      id: `chatcmpl-${Date.now()}`,
      choices: [{ message: { role: 'assistant', content: JSON.stringify({ ok: true }) } }],
    });
    return;
  }
  const steps = Array.isArray(payload?.steps) ? payload.steps : [];
  const suggestions = [];
  if (steps.length >= 2) {
    suggestions.push({
      kind: 'merge',
      stepIds: [steps[0].id, steps[1].id],
      title: '合并后的步骤',
      description: '把两个相邻操作合成一步说明。',
      reason: '两步描述同一段连续操作',
      confidence: 'high',
    });
  }
  if (steps.length >= 1) {
    const lastStep = steps[steps.length - 1];
    suggestions.push({
      kind: 'split',
      stepId: lastStep.id,
      firstTitle: '拆分前半段',
      firstDescription: '拆分后的第一段说明。',
      secondTitle: '确认修改',
      secondDescription: '拆分后的第二段说明。',
      reason: '正文包含两个可分开的动作',
      confidence: 'medium',
    });
  }
  suggestions.push({
    kind: 'complete',
    title: '补充：收尾步骤',
    description: '确认修改后关闭窗口。',
    reason: '流程结尾缺少收尾动作',
    confidence: 'low',
  });
  send(200, {
    id: `chatcmpl-${Date.now()}`,
    choices: [{ message: { role: 'assistant', content: JSON.stringify({ suggestions }) } }],
  });
});

async function listen(instance) {
  await new Promise((resolve, reject) => {
    instance.once('error', reject);
    instance.listen(0, '127.0.0.1', resolve);
  });
  const address = instance.address();
  if (!address || typeof address === 'string') throw new Error('mock 服务未取得端口');
  return address.port;
}

let app;
let page;
const errors = [];
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'windowrecipe-e2e-organize-'));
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

const listAll = () => call('tutorials.list', { view: 'library', filter: 'all', query: '' });
const getDetail = (id) => call('tutorials.get', id);
const bodyText = () => page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').trim());

async function untilRead(read, predicate, label, timeout = 15000, interval = 150) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (predicate(last)) return last;
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}（最后结果：${JSON.stringify(last)?.slice(0, 400)}）`);
}

async function recordManual(titles) {
  const before = new Set((await listAll()).map((item) => item.id));
  const state = await call('recording.start');
  if (state.status !== 'recording') throw new Error(`录制未开始：${JSON.stringify(state)}`);
  await sleep(500);
  for (const title of titles) {
    await call('recording.addManualStep', { title });
    await sleep(320);
  }
  await call('recording.stop');
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const list = await listAll();
    const fresh = list.find((item) => !before.has(item.id) && item.stepCount > 0);
    if (fresh) return fresh.id;
    await sleep(120);
  }
  throw new Error('未找到新录制的教程');
}

async function waitEditor(id) {
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    if (
      page.url().includes(`/editor/${id}`) &&
      (await page.locator('[data-testid="open-ai-inspect"]').count()) > 0
    ) {
      return true;
    }
    await sleep(100);
  }
  return false;
}

async function openOrganizeAndWait() {
  const before = mock.requests.length;
  await page.locator('[data-testid="open-ai-inspect"]').click();
  await page.locator('[data-testid="ai-hub-inspect"]').waitFor({ state: 'visible', timeout: 8000 });
  await page.locator('[data-testid="hub-organize"]').click();
  await page.locator('[data-testid="ai-organize-dialog"]').waitFor({ state: 'visible', timeout: 8000 });
  await untilRead(
    () => page.locator('[data-testid="ai-organize-suggestions"]').count(),
    (count) => count === 1,
    '整理建议列表',
    20000,
    120,
  );
  return mock.requests.slice(before);
}

async function suggestionIds() {
  return page
    .locator('[data-testid^="ai-suggestion-sug_"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid').replace('ai-suggestion-', '')));
}

async function findSuggestionByText(text) {
  const id = await page
    .locator('[data-testid^="ai-suggestion-sug_"]', { hasText: text })
    .first()
    .getAttribute('data-testid');
  return id.replace('ai-suggestion-', '');
}

async function applySuggestion(id) {
  const dialog = page.locator('[data-testid="ai-organize-dialog"]');
  await dialog.locator(`[data-testid="ai-suggestion-apply-${id}"]`).click();
  await dialog
    .locator(`[data-testid="ai-suggestion-confirm-${id}"]`)
    .waitFor({ state: 'visible', timeout: 4000 });
  await dialog.locator(`[data-testid="ai-suggestion-confirm-${id}"]`).click();
  await page.locator('[data-testid="ai-organize-dialog"]').waitFor({ state: 'detached', timeout: 12000 });
}

try {
  const port = await listen(server);
  const mockBase = `http://127.0.0.1:${port}/v1`;
  console.log(`mock AI 服务：${mockBase}`);
  env.WR_BUILTIN_AI_URL = mockBase;
  env.WR_BUILTIN_AI_TOKEN = 'wr-local-e2e-token';
  env.WR_BUILTIN_AI_MODEL = 'mock-text';
  env.WR_BUILTIN_AI_VISION_MODEL = 'mock-vl';

  phase('启动应用并检查内置 AI 服务（关闭自动初稿）');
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
  await untilRead(bodyText, (text) => text.includes('教程库'), '教程库页面');
  const configured = await call('ai.updateSettings', {
    enabled: true,
    autoDraft: false,
    sendWindowTitle: false,
  });
  check(
    configured.ready &&
      configured.hasKey &&
      configured.enabled &&
      !configured.autoDraft &&
      configured.baseUrl === mockBase &&
      configured.model === 'mock-text',
    '内置 AI 服务已启用且未开启自动初稿',
  );

  phase('录制三段手动步骤并进入编辑器');
  const id = await recordManual(['打开设置窗口', '在外观选项中选择主题', '确认修改并关闭窗口']);
  check(await waitEditor(id), '停止录制后自动进入编辑器');
  const beforeDetail = await getDetail(id);
  const beforeSteps = beforeDetail.steps;
  check(beforeSteps.length === 3, '教程包含 3 个步骤');
  const beforeRuns = await call('ai.runs', id);
  const summaryOf = (detail) =>
    JSON.stringify({
      tutorial: {
        title: detail.tutorial.title,
        summary: detail.tutorial.summary,
        updatedAt: detail.tutorial.updatedAt,
      },
      steps: detail.steps.map((step) => ({
        id: step.id,
        revision: step.revision,
        title: step.title,
        plainText: step.plainText,
        workflowState: step.workflowState,
        sensitiveReview: step.sensitiveReview,
        screenshotPath: step.screenshotPath,
        annotation: step.annotation,
      })),
    });
  const beforeSummary = summaryOf(beforeDetail);

  phase('打开 AI 整理建议：只生成建议，不发送截图、不修改教程');
  const requests1 = await openOrganizeAndWait();
  check(requests1.length === 1 && requests1[0].kind === 'organize', '调用 1 次整理建议模型请求');
  check(
    requests1[0].auth === 'present' && requests1[0].model === 'mock-text',
    '请求携带鉴权并使用已配置文本模型',
  );
  check(
    requests1[0].hasImage === false && requests1[0].stepCount === 3,
    '请求只包含 3 个步骤的摘要，不发送截图',
  );
  const firstIds = await suggestionIds();
  check(firstIds.length === 3, '返回合并、拆分、补全三类建议（3 条）');
  const dialog = page.locator('[data-testid="ai-organize-dialog"]');
  const dialogText = (await dialog.innerText()).replace(/\s+/g, ' ');
  const dialogFullText = await bodyText();
  check(
    dialogText.includes('不会自动修改') &&
      dialogText.includes('建议合并') &&
      dialogText.includes('建议拆分') &&
      dialogText.includes('建议补全') &&
      dialogFullText.includes('只生成建议，不直接改教程'),
    '界面明确标注只生成建议并区分三类建议',
  );
  await sleep(450);
  await shot('organize-01-suggestions.png');
  check(summaryOf(await getDetail(id)) === beforeSummary, '生成建议后教程、步骤、截图路径与状态完全未变');
  const afterRun1 = await call('ai.runs', id);
  check(
    afterRun1.length === beforeRuns.length + 1 &&
      afterRun1[0].kind === 'organize' &&
      afterRun1[0].status === 'completed',
    'AI 运行记录新增 organize 完成记录',
  );

  phase('忽略合并建议；拆分建议先取消再确认应用');
  await dialog.locator(`[data-testid="ai-suggestion-dismiss-${firstIds[0]}"]`).click();
  await untilRead(
    () => page.locator(`[data-testid="ai-suggestion-${firstIds[0]}"]`).count(),
    (count) => count === 0,
    '忽略建议后卡片移除',
    5000,
    100,
  );
  check(summaryOf(await getDetail(id)) === beforeSummary, '忽略建议不会修改教程');

  const splitTextCardId = await findSuggestionByText('建议拆分');
  await dialog.locator(`[data-testid="ai-suggestion-apply-${splitTextCardId}"]`).click();
  check(
    (await dialog.locator(`[data-testid="ai-suggestion-confirm-${splitTextCardId}"]`).count()) === 1,
    '应用前要求二次确认',
  );
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await untilRead(
    () => dialog.locator(`[data-testid="ai-suggestion-confirm-${splitTextCardId}"]`).count(),
    (count) => count === 0,
    '取消确认后收起确认框',
    4000,
    100,
  );
  check(summaryOf(await getDetail(id)) === beforeSummary, '取消确认不修改教程');
  await applySuggestion(splitTextCardId);
  const afterSplit = await getDetail(id);
  check(afterSplit.steps.length === 4, '应用拆分后步骤数 3 → 4');
  const original = afterSplit.steps.find((step) => step.id === beforeSteps[2].id);
  const created = afterSplit.steps.find((step) => !beforeSteps.some((old) => old.id === step.id));
  check(
    Boolean(original) &&
      original.title === '拆分前半段' &&
      original.plainText === '拆分后的第一段说明。' &&
      original.workflowState === 'edited' &&
      original.textSource === 'ai' &&
      original.revision === 2 &&
      original.sensitiveReview === 'unchecked' &&
      original.screenshotPath === beforeSteps[2].screenshotPath,
    '拆分后原步骤保留截图、更新为首段文字并回退为已编辑/待自查',
  );
  check(
    Boolean(created) &&
      created.title === '确认修改' &&
      created.plainText === '拆分后的第二段说明。' &&
      created.screenshotPath === null &&
      created.orderIndex === 3 &&
      created.actionType === 'manual' &&
      created.context.splitFromStepId === beforeSteps[2].id,
    '拆分生成无截图的后继步骤并排在原步骤之后',
  );
  check(afterSplit.steps.map((step) => step.orderIndex).join(',') === '0,1,2,3', '拆分后步骤顺序连续');
  const revisions = await call('steps.listRevisions', beforeSteps[2].id);
  check(
    revisions.some((revision) => revision.title === beforeSteps[2].title),
    '拆分前旧版本已归档，可回滚',
  );
  await shot('organize-02-split-applied.png');

  phase('再次打开整理建议并应用补全（末尾追加手动步骤）');
  const requests2 = await openOrganizeAndWait();
  check(
    requests2.length === 1 && requests2[0].kind === 'organize' && requests2[0].stepCount === 4,
    '第二次整理使用 4 个步骤的新快照',
  );
  const completeId = await findSuggestionByText('建议补全');
  await applySuggestion(completeId);
  const afterComplete = await getDetail(id);
  check(afterComplete.steps.length === 5, '应用补全后步骤数 4 → 5');
  const appended = afterComplete.steps[4];
  check(
    appended.title === '补充：收尾步骤' &&
      appended.actionType === 'manual' &&
      appended.screenshotPath === null &&
      appended.workflowState === 'edited' &&
      appended.textSource === 'ai',
    '补全步骤追加在末尾、无截图且标记为已编辑',
  );
  check(
    (await call('ai.runs', id)).filter((run) => run.kind === 'organize').length === 2,
    '两次整理各留下一条 organize 记录，应用本身不调用 AI',
  );
  await shot('organize-03-editor-after-apply.png');

  phase('质量概览页：统计一致、只读刷新无网络请求');
  await page
    .locator('aside.sidebar')
    .getByRole('link', { name: /质量概览/ })
    .click();
  await page.locator('[data-testid="overview-page"]').waitFor({ state: 'visible', timeout: 8000 });
  const overview1 = await call('overview.get');
  check(
    overview1.tutorials.total === 1 &&
      overview1.tutorials.steps === 5 &&
      overview1.tutorials.edited === 3 &&
      overview1.tutorials.draft === 2,
    '概览统计：1 个教程、5 个步骤（3 已编辑 + 2 草稿）',
  );
  check(
    overview1.ai.total === 2 &&
      overview1.ai.completed === 2 &&
      overview1.ai.organize === 2 &&
      overview1.ai.successRate === 1 &&
      overview1.ai.avgLatencyMs !== null,
    '概览统计：2 次整理建议均完成，成功率 100% 且含平均耗时',
  );
  const overviewText = (await page.locator('[data-testid="overview-page"]').innerText()).replace(/\s+/g, ' ');
  check(
    overviewText.includes('这份教程离可交付还有多远') &&
      overviewText.includes('教程质量') &&
      overviewText.includes('待处理质量项') &&
      overviewText.includes('AI 使用情况') &&
      overviewText.includes('整理建议') &&
      overviewText.includes('统计口径'),
    '概览页展示质量、待处理项、AI 使用、最近运行与统计口径',
  );
  const mockBeforeRefresh = mock.requests.length;
  await page.locator('[data-testid="overview-refresh"]').click();
  await sleep(500);
  const overview2 = await call('overview.get');
  check(
    mock.requests.length === mockBeforeRefresh &&
      JSON.stringify({ ...overview2, generatedAt: 0 }) === JSON.stringify({ ...overview1, generatedAt: 0 }),
    '刷新概览不发起任何 AI/网络请求，数据只读稳定',
  );
  await shot('organize-04-overview.png');

  phase('安全与隐私页可访问');
  await page
    .locator('aside.sidebar')
    .getByRole('link', { name: /安全与隐私/ })
    .click();
  await page.locator('[data-testid="security-page"]').waitFor({ state: 'visible', timeout: 8000 });
  const securityText = (await page.locator('[data-testid="security-page"]').innerText()).replace(/\s+/g, ' ');
  check(
    securityText.includes('本地优先，最小权限，人工决定') &&
      securityText.includes('数据与存储') &&
      securityText.includes('权限与采集') &&
      securityText.includes('AI 与网络传输') &&
      securityText.includes('整理建议') &&
      securityText.includes('docs/security-privacy.md'),
    '安全与隐私页包含七节说明并与文档路径同口径',
  );
  await shot('organize-05-security.png');
  check(errors.length === 0, `全程 0 页面错误（${errors.join(' | ').slice(0, 200)}）`);
  console.log(`\n全部通过：${passed} 项断言`);
} catch (error) {
  console.error('\nFAILED:', error?.message || error);
  try {
    if (page) await shot('organize-FAILED.png');
  } catch {
    /* 忽略截图失败 */
  }
  process.exitCode = 1;
} finally {
  try {
    server.close();
  } catch {
    /* 忽略 */
  }
  await closeApp();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {
    /* 临时目录清理失败不影响结果 */
  }
}
