// WindowRecipe 迭代二 AI 初稿端到端验收（真实 Electron + 独立数据目录 + 本地 mock OpenAI 兼容服务）
//
// 运行前：npm run build
// 运行：  npm run test:e2e:ai
//
// 覆盖：AI 失败（HTTP 500）后保留本地模板并标记 fallback → 手工点“生成 AI 初稿”重试成功；
//       AI 运行中人工修改标题与步骤标题，返回时不得覆盖人工内容；
//       AI 运行中取消任务，不得残留 generating，也不得生成 AI 封面。
// 说明：使用新建临时数据目录与临时 mock 服务（随机端口），不读取真实 API Key，不访问外网。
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
// WR_E2E_EXE 指向打包后的 WindowRecipe.exe 时可直接验收安装版产物；WR_E2E_OUT 可单独指定证据目录。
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

// ---------- 本地 mock OpenAI Chat Completions ----------
const mock = {
  mode: 'ok',
  delayMs: 0,
  failStatus: 500,
  requests: [],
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
    const userText = String(body.messages?.at(-1)?.content ?? '');
    let payload = {};
    try {
      payload = JSON.parse(userText);
    } catch {
      /* 非 JSON 的请求（连接测试等） */
    }
    const isHandshake = userText.includes('连接测试');
    const steps = Array.isArray(payload.steps) ? payload.steps : [];
    const isCover = !isHandshake && steps.length > 0 && steps.every((step) => step && !('id' in step));
    mock.requests.push({
      at: Date.now(),
      mode: mock.mode,
      isCover,
      auth: req.headers.authorization ? 'present' : 'missing',
      model: body.model ?? null,
    });
    if (mock.delayMs > 0) await sleep(mock.delayMs);
    if (mock.mode === 'fail') {
      send(mock.failStatus, { error: { message: 'mock upstream failure' } });
      return;
    }
    let content;
    if (isHandshake) {
      content = JSON.stringify({ ok: true });
    } else if (isCover) {
      const title = `AI教程：${String(payload.currentTitle ?? '操作指南')}`;
      content = JSON.stringify({
        title: title.slice(0, 40),
        summary: 'AI 生成的简介：按步骤完成本次桌面操作。',
      });
    } else {
      content = JSON.stringify({
        items: steps.map((step, index) => ({
          id: step.id,
          title: `AI 步骤${index + 1}`,
          description: `AI 草稿：${String(step.currentDescription ?? '完成该步骤').slice(0, 40)}`,
        })),
      });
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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'windowrecipe-e2e-ai-'));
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
const getRuns = (id) => call('ai.runs', id);
const bodyText = () => page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').trim());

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
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    if (
      page.url().includes(`/editor/${id}`) &&
      (await page.locator('input[aria-label="教程标题"]').count()) > 0
    ) {
      return true;
    }
    await sleep(80);
  }
  return false;
}

async function waitSettled(id, timeout = 30000) {
  const end = Date.now() + timeout;
  let detail;
  let runs = [];
  while (Date.now() < end) {
    await sleep(250);
    detail = await getDetail(id);
    runs = await getRuns(id);
    const draft = runs.find((run) => run.kind === 'draft');
    const running = runs.some((run) => run.status === 'running');
    const stepsSettled = detail.steps.every((step) => step.aiState !== 'generating');
    if (draft && draft.status !== 'running' && !running && stepsSettled) return { detail, runs };
  }
  return { detail, runs };
}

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

try {
  const port = await listen(server);
  const mockBase = `http://127.0.0.1:${port}/v1`;
  console.log(`mock AI 服务：${mockBase}`);
  env.WR_BUILTIN_AI_URL = mockBase;
  env.WR_BUILTIN_AI_TOKEN = 'wr-local-e2e-token';
  env.WR_BUILTIN_AI_MODEL = 'mock-model';
  env.WR_BUILTIN_AI_VISION_MODEL = 'mock-vl';

  phase('启动应用并检查内置 AI 服务');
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
    autoDraft: true,
    sendWindowTitle: false,
  });
  check(
    configured.ready &&
      configured.enabled &&
      configured.autoDraft &&
      configured.baseUrl === mockBase &&
      configured.model === 'mock-model' &&
      configured.hasKey,
    '内置 AI 服务就绪，偏好开关保存成功',
  );
  const tested = await call('ai.testConnection');
  check(tested.lastTest?.ok === true, '连接测试成功（mock OpenAI 兼容接口）');
  check(
    mock.requests.some((item) => item.auth === 'present' && item.model === 'mock-model'),
    'mock 收到带中转鉴权的内置模型请求',
  );

  // ---------- A. 失败回退 + 手工重试成功 ----------
  phase('A. AI 失败回退本地模板，再手工重试成功');
  mock.mode = 'fail';
  mock.delayMs = 60;
  mock.failStatus = 500;
  const idA = await recordManual(['记录准备', '执行操作']);
  check(await waitEditor(idA), '停止录制后编辑器立即打开（不等待 AI）');
  const initialA = await getDetail(idA);
  check(
    initialA.steps.length === 2 &&
      initialA.steps.every((step) => step.textSource === 'template') &&
      initialA.steps.some((step) => step.aiState === 'generating'),
    '录制后本地模板草稿先存在，AI 在后台运行',
  );
  const failed = await waitSettled(idA);
  check(
    failed.detail.steps.every(
      (step) =>
        step.textSource === 'template' &&
        step.aiState === 'fallback' &&
        step.workflowState === 'ai_draft' &&
        step.revision === 1 &&
        step.plainText.startsWith('手动补录'),
    ),
    'AI 失败后保留模板标题/描述，标记 fallback，未伪装成 AI',
  );
  check(
    failed.detail.tutorial.titleSource !== 'ai' && failed.detail.tutorial.summarySource !== 'ai',
    'AI 失败后封面标题与简介保持本地模板',
  );
  check(
    failed.runs.some(
      (run) => run.kind === 'draft' && run.status === 'failed' && run.errorCode === 'AI_SERVER',
    ),
    '失败运行记录为 draft / failed / AI_SERVER',
  );
  check(
    !failed.runs.some((run) => run.kind === 'cover' && run.status === 'completed'),
    'AI 全部失败时不生成 AI 封面',
  );
  await untilRead(
    bodyText,
    (text) => /暂不可用|保留原文|保留本地模板/.test(text) && !/AI 初稿已完成/.test(text),
    '失败降级横幅',
  );
  await shot('ai-01-fallback.png');

  mock.mode = 'ok';
  mock.delayMs = 120;
  const writeEntry = page.locator('[data-testid="open-ai-write"]');
  check((await writeEntry.count()) > 0 && (await writeEntry.isEnabled()), '失败后仍可手工重试 AI 初稿');
  await writeEntry.click();
  await page.locator('[data-testid="hub-quick-draft"]').click();
  const retried = await untilRead(
    async () => {
      const detail = await getDetail(idA);
      const runs = await getRuns(idA);
      return { detail, runs };
    },
    ({ detail, runs }) =>
      detail.steps.every((step) => step.aiState === 'applied') &&
      runs.some((run) => run.kind === 'draft' && run.status === 'completed') &&
      !runs.some((run) => run.status === 'running'),
    '手工重试 AI 完成',
    20000,
  );
  check(
    retried.detail.steps.every(
      (step) =>
        step.textSource === 'ai' &&
        step.aiState === 'applied' &&
        step.workflowState === 'ai_draft' &&
        step.revision === 2 &&
        /^AI 步骤\d+$/.test(step.title) &&
        step.plainText.startsWith('AI 草稿：'),
    ),
    '重试成功后步骤为 AI 初稿（applied，revision+1）',
  );
  check(
    retried.detail.tutorial.title.startsWith('AI教程：') &&
      retried.detail.tutorial.titleSource === 'ai' &&
      retried.detail.tutorial.summarySource === 'ai',
    '重试成功后教程标题与简介由 AI 改写',
  );
  check(
    retried.runs.some((run) => run.kind === 'draft' && run.status === 'failed') &&
      retried.runs.some(
        (run) => run.kind === 'draft' && run.status === 'completed' && run.succeededSteps === 2,
      ),
    '运行记录同时保留失败与成功历史',
  );
  await shot('ai-02-retry-done.png');

  // ---------- B. AI 运行中人工编辑，写回必须跳过被改内容 ----------
  phase('B. AI 运行中人工编辑，写回不覆盖人工内容');
  mock.mode = 'ok';
  mock.delayMs = 5000;
  const idB = await recordManual(['人工并发一', '人工并发二']);
  check(await waitEditor(idB), '新录制草稿立即打开且 AI 仍在运行');
  await untilRead(
    async () =>
      page
        .locator('.ed2-ai-banner')
        .innerText()
        .catch(() => ''),
    (text) => /正在/.test(text),
    'AI 运行中横幅',
  );
  const titleInput = page.locator('input[aria-label="教程标题"]');
  await titleInput.fill('人工并发标题');
  await titleInput.press('Enter');
  const stepTitle = page.locator('input[aria-label="步骤标题"]');
  await stepTitle.fill('人工并发步骤');
  await stepTitle.press('Enter');
  const edited = await untilRead(
    async () => ({ detail: await getDetail(idB), runs: await getRuns(idB) }),
    ({ detail }) =>
      detail.tutorial.title === '人工并发标题' &&
      detail.tutorial.titleSource === 'manual' &&
      detail.steps[0].title === '人工并发步骤' &&
      detail.steps[0].workflowState === 'edited',
    'AI 运行期间人工编辑已保存',
  );
  check(
    edited.runs.some((run) => run.kind === 'draft' && run.status === 'running'),
    '人工保存完成时 AI 任务仍在运行',
  );
  await shot('ai-03-edit-during-run.png');
  const settledB = await waitSettled(idB, 40000);
  const humanStep = settledB.detail.steps.find((step) => step.title === '人工并发步骤');
  const otherStep = settledB.detail.steps.find((step) => step.id !== humanStep?.id);
  check(Boolean(humanStep), '人工改名的步骤仍在教程中');
  check(
    humanStep.textSource === 'template' &&
      humanStep.aiState === 'none' &&
      humanStep.workflowState === 'edited' &&
      humanStep.revision === 2 &&
      humanStep.plainText.startsWith('手动补录') &&
      !humanStep.plainText.includes('AI 草稿'),
    '人工编辑过的步骤未被 AI 静默覆盖',
  );
  check(
    Boolean(otherStep) &&
      otherStep.textSource === 'ai' &&
      otherStep.aiState === 'applied' &&
      otherStep.workflowState === 'ai_draft' &&
      otherStep.title === 'AI 步骤2',
    '未人工编辑的步骤正常由 AI 写入',
  );
  check(
    settledB.detail.tutorial.title === '人工并发标题' &&
      settledB.detail.tutorial.titleSource === 'manual' &&
      settledB.detail.tutorial.summarySource === 'ai' &&
      settledB.detail.tutorial.summary.startsWith('AI 生成的简介'),
    '人工标题未被 AI 封面覆盖，未人工修改的简介由 AI 写入',
  );
  check(
    settledB.runs.some(
      (run) =>
        run.kind === 'draft' &&
        run.status === 'completed' &&
        run.requestedSteps === 2 &&
        run.succeededSteps === 1 &&
        run.fallbackSteps === 0,
    ),
    'ai_runs 统计：请求 2 步、成功 1 步、跳过 1 步',
  );
  await untilRead(
    async () =>
      page
        .locator('.ed2-ai-banner')
        .innerText()
        .catch(() => ''),
    (text) => /AI 初稿已完成/.test(text) && /已更新 1/.test(text),
    '完成横幅如实显示仅更新 1 步',
  );
  await shot('ai-04-human-guard-settled.png');

  // ---------- C. 取消运行中的 AI 任务 ----------
  phase('C. 取消运行中的 AI 任务');
  mock.mode = 'ok';
  mock.delayMs = 6000;
  const idC = await recordManual(['取消测试']);
  check(await waitEditor(idC), '取消用例教程已打开');
  await untilRead(
    async () =>
      page
        .locator('.ed2-ai-banner')
        .innerText()
        .catch(() => ''),
    (text) => /正在/.test(text),
    '取消用例 AI 运行中',
  );
  const cancelButton = page.getByRole('button', { name: '取消任务' });
  check(
    (await cancelButton.count()) > 0 && (await cancelButton.first().isEnabled()),
    '运行中横幅提供“取消任务”',
  );
  await cancelButton.first().click();
  const cancelled = await untilRead(
    async () => ({ detail: await getDetail(idC), runs: await getRuns(idC) }),
    ({ detail, runs }) =>
      runs.some((run) => run.kind === 'draft' && run.status === 'cancelled') &&
      detail.steps.every((step) => step.aiState !== 'generating'),
    '取消后任务结束且不残留 generating',
    12000,
  );
  check(
    cancelled.detail.steps.every(
      (step) =>
        step.textSource === 'template' &&
        step.aiState === 'fallback' &&
        step.workflowState === 'ai_draft' &&
        step.revision === 1 &&
        step.title === '取消测试',
    ),
    '取消后保留本地模板原文与标题',
  );
  check(
    cancelled.detail.tutorial.titleSource === 'template' &&
      !cancelled.detail.tutorial.title.startsWith('AI教程：'),
    '取消后不生成 AI 封面',
  );
  await untilRead(
    async () =>
      page
        .locator('.ed2-ai-banner')
        .innerText()
        .catch(() => ''),
    (text) => /取消/.test(text),
    '取消横幅',
  );
  await shot('ai-05-cancelled.png');

  check(
    errors.length === 0,
    `页面无未捕获错误（实际：${errors.length ? errors.join(' | ').slice(0, 300) : '0'}）`,
  );

  const summary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    passed,
    status: 'passed',
    mockRequests: mock.requests.length,
    artifacts: fs
      .readdirSync(artifacts)
      .filter((name) => name.startsWith('ai-') && name.endsWith('.png'))
      .sort(),
  };
  fs.writeFileSync(path.join(artifacts, 'ai-last-run.json'), JSON.stringify(summary, null, 2));
  console.log(`\nAI E2E PASSED — ${passed} 项断言`);
} catch (error) {
  console.error('\nAI E2E FAILED:', error instanceof Error ? error.message : error);
  try {
    if (page) await shot('ai-error.png');
    fs.writeFileSync(
      path.join(artifacts, 'ai-last-run.json'),
      JSON.stringify(
        {
          startedAt,
          finishedAt: new Date().toISOString(),
          passed,
          status: 'failed',
          error: String(error),
          pageErrors: errors.slice(0, 10),
        },
        null,
        2,
      ),
    );
  } catch {
    /* 忽略写证据失败 */
  }
  process.exitCode = 1;
} finally {
  await closeApp();
  await new Promise((resolve) => server.close(resolve));
  await sleep(500);
  try {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
  } catch (error) {
    console.log('  [warn] 临时数据目录未完全清理：', error instanceof Error ? error.message : String(error));
  }
}
process.exit(process.exitCode ?? 0);
