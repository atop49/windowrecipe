// WindowRecipe “AI 帮检查”端到端验收（真实 Electron + 独立数据目录 + 本地 mock OpenAI 兼容服务）
//
// 运行前：npm run build（或打包含 WR_E2E_EXE）
// 运行：  npm run test:e2e:review
//
// 覆盖：视觉模型独立配置与测试连接；整篇/当前步骤两种范围；未同意不发送截图（明确 skipped）；
//       同意后逐张烘焙并发送图片（视觉模型返回图文发现）；只读不改数据库；定位步骤；AI 不可用时明确说明。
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

// ---------- 本地 mock OpenAI Chat Completions（同时扮演文本与视觉模型） ----------
const mock = {
  requests: [],
  delayMs: 0,
};
const server = http.createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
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
    const isVision = Array.isArray(last.content);
    let userText = '';
    let imageParts = [];
    if (isVision) {
      const parts = last.content;
      imageParts = parts.filter((p) => p && p.type === 'image_url');
      userText = parts
        .filter((p) => p && p.type === 'text')
        .map((p) => String(p.text ?? ''))
        .join('\n');
    } else {
      userText = String(last.content ?? '');
    }
    // 文本握手把提示放在 user；视觉握手把提示放在 system，user 侧只有图片。
    const isHandshake =
      userText.includes('连接测试') ||
      userText.includes('测试图') ||
      system.includes('连接测试') ||
      system.toLowerCase().includes('connectivity');
    const isReview = !isHandshake && system.includes('审校编辑');
    const record = {
      at: Date.now(),
      kind: isHandshake ? 'handshake' : isReview ? (isVision ? 'review-vision' : 'review-text') : 'other',
      model: body.model ?? null,
      auth: req.headers.authorization ? 'present' : 'missing',
      hasImage: imageParts.length > 0,
      imageCount: imageParts.length,
      imageUrlPrefix: imageParts[0]?.image_url?.url ? String(imageParts[0].image_url.url).slice(0, 32) : null,
      responseFormat: body.response_format?.type ?? null,
      requestScope: null,
      requestStepIds: [],
    };
    if (isReview) {
      if (isVision) {
        try {
          const payload = JSON.parse(userText.replace(/^步骤文字与动作摘要（JSON）：\n/, ''));
          record.requestStepIds = payload?.id ? [payload.id] : [];
          record.requestScope = 'single_step';
        } catch {
          /* 保持为空 */
        }
      } else {
        try {
          const payload = JSON.parse(userText);
          record.requestScope = payload?.scope ?? null;
          record.requestStepIds = Array.isArray(payload?.steps)
            ? payload.steps.map((s) => s?.id).filter(Boolean)
            : [];
        } catch {
          /* 保持为空 */
        }
      }
    }
    mock.requests.push(record);
    if (mock.delayMs > 0) await sleep(mock.delayMs);

    let content;
    if (isHandshake) {
      content = JSON.stringify({ ok: true });
    } else if (record.kind === 'review-text') {
      let payload = {};
      try {
        payload = JSON.parse(userText);
      } catch {
        /* 空 */
      }
      const steps = Array.isArray(payload.steps) ? payload.steps : [];
      content = JSON.stringify({
        findings: [
          {
            stepId: steps[1]?.id ?? steps[0]?.id ?? null,
            category: 'fact',
            severity: 'high',
            evidenceType: 'text',
            summary: 'AI审校文本发现：请核对第二步的操作描述是否与事件摘要一致。',
            suggestion: '人工核对并补充预期结果，不要只看标题。',
            excerpt: '点击“确认”',
          },
          {
            stepId: null,
            category: 'readability',
            severity: 'low',
            evidenceType: 'inference',
            summary: 'AI审校文本发现：教程简介偏笼统。',
            suggestion: '补充适用软件与前提条件。',
            excerpt: null,
          },
        ],
      });
    } else if (record.kind === 'review-vision') {
      content = JSON.stringify({
        findings: [
          {
            severity: 'medium',
            evidenceType: 'image',
            summary: 'AI审校视觉发现：截图中未能确认描述提到的“确认”文字。',
            suggestion: '请对照截图改写描述，或确认截图是否正确。',
            excerpt: '点击“确认”',
          },
        ],
      });
    } else {
      content = JSON.stringify({ items: [], title: 'mock', summary: 'mock', ok: true });
    }
    send(200, {
      id: `chatcmpl-${Date.now()}`,
      choices: [{ message: { role: 'assistant', content } }],
    });
    return;
  }
  send(404, { error: 'not found' });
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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'windowrecipe-e2e-review-'));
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
  await sleep(450);
  for (const title of titles) {
    await call('recording.addManualStep', { title });
    await sleep(300);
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
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    if (
      page.url().includes(`/editor/${id}`) &&
      (await page.locator('[data-testid="open-ai-review"]').count()) > 0
    ) {
      return true;
    }
    await sleep(80);
  }
  return false;
}

async function runReviewAndWait() {
  const before = mock.requests.length;
  await page.locator('[data-testid="ai-review-run"]').click();
  await untilRead(
    () => page.locator('[data-testid="ai-review-result"]').count(),
    (count) => count === 1,
    'AI 检查结果',
    30000,
    120,
  );
  return { before, requests: mock.requests.slice(before) };
}

try {
  const port = await listen(server);
  const mockBase = `http://127.0.0.1:${port}/v1`;
  console.log(`mock AI 服务：${mockBase}`);

  phase('启动应用并配置文本模型');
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
    baseUrl: mockBase,
    model: 'mock-text',
    apiKey: 'sk-local-review-text',
    enabled: true,
    autoDraft: false,
    sendWindowTitle: false,
  });
  check(
    configured.hasKey && configured.enabled && !configured.autoDraft && configured.baseUrl === mockBase,
    '文本模型设置保存成功（autoDraft 关闭，Key 不回显）',
  );
  check(
    !configured.hasVisionKey &&
      configured.visionBaseUrl === '' &&
      configured.visionModel === '' &&
      configured.visionEnabled === false,
    '视觉模型默认未配置且未启用，与文本模型互不混用',
  );

  phase('在 AI 助手页面配置并测试视觉模型');
  await page
    .locator('aside.sidebar')
    .getByRole('link', { name: /AI 助手/ })
    .click();
  await page.locator('input[aria-label="视觉模型 Base URL"]').waitFor({ state: 'visible', timeout: 10000 });
  check((await bodyText()).includes('视觉模型未配置'), 'AI 助手页展示独立的视觉模型配置区');
  await page.locator('input[aria-label="视觉模型 Base URL"]').fill(mockBase);
  await page.locator('input[aria-label="视觉模型名称"]').fill('mock-vl');
  await page.locator('input[aria-label="视觉模型 API Key"]').fill('sk-local-review-vision');
  await page.getByRole('button', { name: '保存视觉模型' }).click();
  const visionSaved = await untilRead(
    () => call('ai.settings'),
    (s) => Boolean(s.visionBaseUrl === mockBase && s.visionModel === 'mock-vl' && s.hasVisionKey),
    '视觉模型设置保存',
  );
  check(
    visionSaved.visionKeyAvailable === true && visionSaved.hasVisionKey === true,
    '视觉模型配置已加密保存',
  );
  await untilRead(bodyText, (text) => text.includes('已配置，未启用'), '视觉模型已配置但未启用状态');
  const savedKeyDraft = await page.locator('input[aria-label="视觉模型 API Key"]').inputValue();
  check(savedKeyDraft === '', '视觉模型 API Key 输入框保存后清空，不回显明文');

  await page.getByRole('button', { name: '测试视觉连接' }).click();
  const visionTested = await untilRead(
    () => call('ai.settings'),
    (s) => s.visionLastTest?.ok === true,
    '视觉连接测试',
    15000,
    200,
  );
  check(visionTested.visionLastTest?.ok === true, '视觉连接测试成功');
  await page.getByRole('checkbox', { name: /启用视觉模型/ }).check();
  const visionEnabled = await untilRead(
    () => call('ai.settings'),
    (s) => s.visionEnabled === true,
    '视觉模型开启',
    10000,
    200,
  );
  check(visionEnabled.visionEnabled === true, '视觉模型需显式开启后才用于图文核对');
  await untilRead(bodyText, (text) => text.includes('视觉模型已启用'), '视觉模型已启用状态');
  const handshake = mock.requests.find((r) => r.kind === 'handshake' && r.hasImage);
  check(
    Boolean(handshake) &&
      handshake.model === 'mock-vl' &&
      handshake.imageCount === 1 &&
      handshake.auth === 'present',
    '视觉握手请求携带鉴权与 1×1 测试图（非用户截图）',
  );
  await shot('review-00-ai-settings-vision.png');

  phase('录制带真实截图的教程（不触发 AI 初稿）');
  const id = await recordManual(['打开目标窗口', '点击确认按钮']);
  check(await waitEditor(id), '停止录制后自动进入编辑器');
  const beforeDetail = await getDetail(id);
  const steps = beforeDetail.steps;
  check(steps.length === 2, '教程包含 2 个步骤');
  const shotSteps = steps.filter((s) => s.screenshotPath && s.imageWidth && s.imageHeight);
  check(shotSteps.length === 2, '两个步骤均有真实截图，可用于图文核对');
  const beforeRuns = await call('ai.runs', id);
  const snapshot = (detail) => ({
    title: detail.tutorial.title,
    summary: detail.tutorial.summary,
    titleSource: detail.tutorial.titleSource,
    summarySource: detail.tutorial.summarySource,
    revision: detail.tutorial.revision,
    updatedAt: detail.tutorial.updatedAt,
    steps: detail.steps.map((s) => ({
      id: s.id,
      title: s.title,
      plainText: s.plainText,
      richText: s.richText,
      annotation: s.annotation,
      workflowState: s.workflowState,
      textSource: s.textSource,
      aiState: s.aiState,
      revision: s.revision,
      sensitiveReview: s.sensitiveReview,
    })),
  });
  const before = JSON.stringify(snapshot(beforeDetail));

  phase('整篇教程文字检查：未同意发截图时不发送图片，图文项明确跳过');
  await page.locator('[data-testid="open-ai-review"]').click();
  await page.locator('[data-testid="ai-review-dialog"]').waitFor({ state: 'visible', timeout: 8000 });
  const allowBox = page.locator('[data-testid="ai-review-allow-images"]');
  check(
    (await allowBox.isEnabled()) && !(await allowBox.isChecked()),
    '已配置视觉模型时允许勾选，但每次打开默认不勾选',
  );
  const result1 = await runReviewAndWait();
  check(
    result1.requests.length === 1 &&
      result1.requests[0].kind === 'review-text' &&
      result1.requests[0].model === 'mock-text',
    '第一次检查只调用文本模型一次',
  );
  check(
    result1.requests.every((r) => !r.hasImage) &&
      mock.requests.filter((r) => r.kind === 'review-vision').length === 0,
    '未勾选同意截图时没有发送任何图片请求',
  );
  check(
    result1.requests[0].requestScope === 'whole_tutorial' && result1.requests[0].requestStepIds.length === 2,
    '整篇教程：请求包含全部 2 个步骤',
  );
  const coverage1 = await page.locator('[data-testid="ai-review-result"]').innerText();
  check(
    coverage1.includes('A · 事实一致性') &&
      coverage1.includes('B · 步骤完整性') &&
      coverage1.includes('D · 表达与可读性') &&
      coverage1.includes('图文一致性') &&
      coverage1.includes('未检查'),
    '结果展示四个维度，图文一致性明确标记为未检查',
  );
  const imageCov1 = await page.locator('[data-testid="ai-cov-imageText"]').innerText();
  check(imageCov1.includes('尚未同意发送'), '图文项说明了需要显式同意发送截图');
  const findings = page.locator('[data-testid="ai-finding"]');
  check((await findings.count()) === 2, '展示文本审校的 2 条发现');
  const text1 = await page.locator('[data-testid="ai-review-result"]').innerText();
  check(
    text1.includes('严重程度：高') &&
      text1.includes('事实一致性') &&
      text1.includes('文字依据') &&
      text1.includes('严重程度：低') &&
      text1.includes('推测 · 需核实') &&
      text1.includes('整篇教程'),
    '发现展示严重程度、类别、证据类型（文字依据/推测需核实）与定位范围',
  );
  await shot('review-01-text-only-result.png');

  phase('只读保证：检查不改内容/状态/版本，只追加一条 review 运行记录');
  const afterTextDetail = await getDetail(id);
  check(
    JSON.stringify(snapshot(afterTextDetail)) === before,
    '文本检查前后教程/步骤内容、状态与 revision 完全一致',
  );
  const afterTextRuns = await call('ai.runs', id);
  const textReviewRuns = afterTextRuns.filter((run) => run.kind === 'review');
  check(
    afterTextRuns.length === beforeRuns.length + 1 &&
      textReviewRuns.length === 1 &&
      afterTextRuns[0].kind === 'review' &&
      afterTextRuns[0].status === 'completed' &&
      afterTextRuns[0].requestedSteps === 2,
    'AI 帮检查只追加 1 条 review 运行记录（用于统计，不含原文）',
  );

  phase('定位步骤：点击发现里的定位按钮可跳转到对应步骤');
  const targetFinding = findings.filter({ hasText: '第 2 步 · 点击确认按钮' });
  check((await targetFinding.count()) === 1, '涉及步骤 2 的发现标注了“第 2 步”');
  await targetFinding.getByRole('button', { name: '定位步骤' }).click();
  await untilRead(
    () => page.locator('[data-testid="ai-review-dialog"]').count(),
    (count) => count === 0,
    '定位后关闭检查弹窗',
  );
  const activeStepLabel = await page.locator('.ed2-step-btn[aria-current="true"]').getAttribute('aria-label');
  check(Boolean(activeStepLabel && activeStepLabel.startsWith('选择第 2 步')), '定位后编辑器选中第 2 步');

  phase('仅当前步骤 + 显式同意截图：逐张烘焙并调用视觉模型，结果含图文发现');
  await page.locator('.ed2-step-btn').nth(0).click();
  await untilRead(
    () => page.locator('.ed2-step-btn[aria-current="true"]').getAttribute('aria-label'),
    (label) => Boolean(label && label.startsWith('选择第 1 步')),
    '选中第 1 步',
  );
  const visionBefore = mock.requests.length;
  await page.locator('[data-testid="open-ai-review"]').click();
  await page.locator('[data-testid="ai-review-dialog"]').waitFor({ state: 'visible', timeout: 8000 });
  check(!(await allowBox.isChecked()), '重新打开弹窗后截图授权恢复为未勾选');
  await page.getByRole('button', { name: '仅当前步骤' }).click();
  const scopePressed = await page.getByRole('button', { name: '仅当前步骤' }).getAttribute('aria-pressed');
  check(scopePressed === 'true', '可切换到“仅当前步骤”范围');
  await allowBox.check();
  await runReviewAndWait();
  const newRequests = mock.requests.slice(visionBefore);
  const textReq = newRequests.find((r) => r.kind === 'review-text');
  const visionReqs = newRequests.filter((r) => r.kind === 'review-vision');
  check(
    Boolean(textReq) &&
      textReq.requestScope === 'single_step' &&
      textReq.requestStepIds.length === 1 &&
      textReq.requestStepIds[0] === steps[0].id,
    '当前步骤：文本请求只包含所选的第 1 步',
  );
  check(
    visionReqs.length === 1 &&
      visionReqs[0].model === 'mock-vl' &&
      visionReqs[0].auth === 'present' &&
      visionReqs[0].imageCount === 1,
    '勾选同意后仅对当前步骤发送 1 次视觉请求（带鉴权与 1 张图片）',
  );
  check(
    Boolean(visionReqs[0]?.imageUrlPrefix?.startsWith('data:image/png;base64,')),
    '视觉请求携带的是本地烘焙后的 PNG data URL',
  );
  const result2Text = await page.locator('[data-testid="ai-review-result"]').innerText();
  check(
    result2Text.includes('已检查 1 个步骤') &&
      result2Text.includes('视觉模型：mock-vl') &&
      result2Text.includes('AI审校视觉发现') &&
      result2Text.includes('截图依据') &&
      result2Text.includes('图文一致性'),
    '当前步骤结果展示视觉模型、图文发现与“截图依据”',
  );
  const cov2 = await page.locator('[data-testid="ai-cov-imageText"]').innerText();
  check(cov2.includes('已检查') && cov2.includes('已核对 1/1 张截图'), '图文一致性覆盖项为已检查');
  await shot('review-02-vision-step-result.png');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await untilRead(
    () => page.locator('[data-testid="ai-review-dialog"]').count(),
    (count) => count === 0,
    '关闭检查弹窗',
  );

  phase('只读保证（视觉检查后）与无页面错误');
  const afterVisionDetail = await getDetail(id);
  check(
    JSON.stringify(snapshot(afterVisionDetail)) === before,
    '视觉检查前后教程/步骤内容、状态与 revision 完全一致（只读）',
  );
  const afterVisionRuns = await call('ai.runs', id);
  check(
    afterVisionRuns.length === beforeRuns.length + 2 &&
      afterVisionRuns.filter((run) => run.kind === 'review').length === 2 &&
      afterVisionRuns[0].kind === 'review' &&
      afterVisionRuns[0].status === 'completed' &&
      afterVisionRuns[0].requestedSteps === 1,
    '视觉检查只追加 1 条 review 运行记录（当前步骤 1 步）',
  );
  check(errors.length === 0, `检查过程无页面错误（${errors.join(' | ') || '无'}）`);

  phase('AI 不可用：明确说明当前不能检查，不调用模型');
  await call('ai.updateSettings', { enabled: false });
  await page.reload();
  await untilRead(
    () => page.locator('[data-testid="open-ai-review"]').count(),
    (count) => count === 1,
    '重新加载编辑器',
    15000,
  );
  const reqBeforeUnavailable = mock.requests.length;
  await page.locator('[data-testid="open-ai-review"]').click();
  await page.locator('[data-testid="ai-review-unavailable"]').waitFor({ state: 'visible', timeout: 5000 });
  const unavailableText = await page.locator('[data-testid="ai-review-unavailable"]').innerText();
  check(
    unavailableText.includes('当前无法检查') && unavailableText.includes('已被关闭'),
    'AI 关闭时弹窗明确说明当前无法检查及原因',
  );
  check(await page.locator('[data-testid="ai-review-run"]').isDisabled(), 'AI 不可用时开始检查按钮禁用');
  check(mock.requests.length === reqBeforeUnavailable, 'AI 不可用时没有发出任何模型请求');
  await sleep(450);
  await shot('review-03-unavailable.png');

  fs.writeFileSync(
    path.join(artifacts, 'review-e2e-result.json'),
    JSON.stringify(
      {
        startedAt,
        finishedAt: new Date().toISOString(),
        passed,
        tutorialId: id,
        steps: steps.length,
        mockRequests: mock.requests.length,
        mockKinds: mock.requests.reduce((acc, item) => {
          acc[item.kind] = (acc[item.kind] ?? 0) + 1;
          return acc;
        }, {}),
        errors,
      },
      null,
      2,
    ),
  );
  console.log(`\nAI 帮检查 E2E 通过 ${passed} 项。证据目录：${artifacts}`);
} finally {
  await closeApp();
  await new Promise((resolve) => server.close(resolve));
  await sleep(300);
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* 临时目录清理失败不掩盖测试结果 */
  }
}
