// WindowRecipe “AI 深度成稿 + 每步多图”端到端验收（真实 Electron + 临时数据目录 + 本地 mock OpenAI 兼容服务）
//
// 运行前：npm run build（或设置 WR_E2E_EXE 指向打包后的 WindowRecipe.exe）
// 运行：  npm run test:e2e:deep
//
// 覆盖：深度成稿 v2（教程理解简报 → 可选视觉观察 → 分批撰稿 → 质量检查）；
//       默认整篇范围且默认不发送截图；补充说明透传；默认全选、勾选后一次应用并保留旧版本；
//       当前步骤范围 + 明示同意后发送结果截图；AI 失败不改教程；每步多图：添加 → 前移 → 删除（确认）。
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

// ---------- mock OpenAI Chat Completions ----------
const mock = { requests: [], failDeep: false };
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
    /* 空请求体交给后续校验 */
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const last = messages.at(-1) ?? {};
  const system = String(messages.find((m) => m.role === 'system')?.content ?? '');
  const isVision = Array.isArray(last.content);
  let userText = '';
  let imageCount = 0;
  if (isVision) {
    const parts = Array.isArray(last.content) ? last.content : [];
    imageCount = parts.filter((p) => p && p.type === 'image_url').length;
    userText = parts
      .filter((p) => p && p.type === 'text')
      .map((p) => String(p.text ?? ''))
      .join('\n');
  } else {
    userText = String(last.content ?? '');
  }
  const isHandshake =
    userText.includes('连接测试') ||
    userText.includes('测试图') ||
    system.includes('连接测试') ||
    system.toLowerCase().includes('connectivity');
  const isObserve = !isHandshake && system.includes('截图观察员');
  const isBrief = !isHandshake && !isObserve && system.includes('教程结构编辑');
  const isDeep = !isHandshake && !isObserve && !isBrief && system.includes('桌面软件教程作者');
  const record = {
    at: Date.now(),
    kind: isHandshake ? 'handshake' : isObserve ? 'observe' : isBrief ? 'brief' : isDeep ? 'deep' : 'other',
    model: body.model ?? null,
    auth: req.headers.authorization ? 'present' : 'missing',
    imageCount,
    responseFormat: body.response_format?.type ?? null,
    requestStepIds: [],
    observationAttached: 0,
    authorNote: null,
    batchStepIds: [],
  };
  mock.requests.push(record);
  if (mock.failDeep && isDeep) {
    send(500, { error: { message: 'mock deep draft failure' } });
    return;
  }
  let content;
  if (isHandshake) {
    content = JSON.stringify({ ok: true });
  } else if (isObserve) {
    content = JSON.stringify({
      window: '设置窗口',
      visible: ['示例窗口的确认按钮'],
      state: '界面显示操作完成后的状态。',
      targets: ['确认按钮'],
      annotations: '高亮标注覆盖确认按钮附近。',
      uncertain: [],
      summary: '截图观察（mock）：画面里可见示例窗口与操作结果，确认按钮附近有标注。',
    });
  } else if (isBrief) {
    let payload = {};
    try {
      payload = JSON.parse(userText);
    } catch {
      /* 空 */
    }
    const steps = Array.isArray(payload.steps) ? payload.steps : [];
    const inScope = steps.filter((s) => s?.inScope);
    record.requestStepIds = inScope.map((s) => s.id);
    record.batchStepIds = inScope.map((s) => s.id);
    record.observationAttached = steps.filter((s) => s?.observation).length;
    record.authorNote = typeof payload.authorNote === 'string' ? payload.authorNote : null;
    content = JSON.stringify({
      goal: `教程简报（mock）：${String(payload.current?.title ?? '教程').slice(0, 60)}的目标是让读者按步骤完成操作并核对结果。`,
      audience: '需要按步骤完成同类操作的新手用户',
      prerequisites: ['准备好教程中使用的软件与示例数据'],
      stages: [
        {
          title: '主要操作阶段',
          purpose: '按顺序完成步骤并验证结果',
          stepIds: inScope.map((s) => s.id),
        },
      ],
      structureNotes: ['部分步骤可能缺少清晰的结果描述'],
      terminology: [
        { term: '设置窗口', meaning: '用于操作和确认的窗口' },
        { term: '确认按钮', meaning: '提交当前修改的按钮' },
        { term: '步骤结果', meaning: '完成步骤后应看到的界面变化' },
      ],
    });
  } else if (isDeep) {
    let payload = {};
    try {
      payload = JSON.parse(userText);
    } catch {
      /* 空 */
    }
    const steps = Array.isArray(payload.batchSteps) ? payload.batchSteps : [];
    record.requestStepIds =
      Array.isArray(payload.batch?.stepIds) && payload.batch.stepIds.length > 0
        ? payload.batch.stepIds
        : steps.map((s) => s.id);
    record.batchStepIds = steps.map((s) => s.id);
    record.observationAttached = steps.filter((s) => s?.observation).length;
    record.authorNote = typeof payload.authorNote === 'string' ? payload.authorNote : null;
    content = JSON.stringify({
      tutorialTitle: `深度成稿：${String(payload.current?.title ?? '教程').slice(0, 60)}`,
      tutorialSummary: `基于整篇上下文重写：${String(payload.current?.summary ?? '按步骤完成操作').slice(0, 200)}`,
      steps: steps.map((s) => ({
        stepId: s.id,
        title: `深度建议：${String(s.currentTitle ?? '步骤').slice(0, 60)}`,
        description: `结合上下文重写：${String(s.currentText ?? '').slice(0, 120)}${
          s.observation ? '（已参考截图观察）' : ''
        }`,
        tip: s.observation ? '请核对截图中的关键区域' : null,
      })),
    });
  } else {
    content = JSON.stringify({ items: [], title: 'mock', summary: 'mock', ok: true });
  }
  send(200, { id: `chatcmpl-${Date.now()}`, choices: [{ message: { role: 'assistant', content } }] });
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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'windowrecipe-e2e-deep-'));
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
  // 弹窗有 180–220ms 的淡入动画；等动画结束再截图，避免证据图呈半透明。
  await page.waitForTimeout(450);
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

const bodyText = () => page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').trim());

async function until(read, predicate, label, timeout = 20000, interval = 150) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (predicate(last)) return last;
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}（最后结果：${JSON.stringify(last)?.slice(0, 500)}）`);
}

async function details(id) {
  return call('tutorials.get', id);
}

async function snapshot(id) {
  const detail = await details(id);
  return {
    title: detail.tutorial.title,
    summary: detail.tutorial.summary,
    titleSource: detail.tutorial.titleSource,
    summarySource: detail.tutorial.summarySource,
    steps: detail.steps.map((step) => ({
      id: step.id,
      title: step.title,
      text: step.plainText,
      revision: step.revision,
      state: step.workflowState,
      source: step.textSource,
    })),
  };
}

try {
  const port = await listen(server);
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  console.log(`mock AI 服务：${baseUrl}`);
  env.WR_BUILTIN_AI_URL = baseUrl;
  env.WR_BUILTIN_AI_TOKEN = 'wr-local-e2e-token';
  env.WR_BUILTIN_AI_MODEL = 'mock-text';
  env.WR_BUILTIN_AI_VISION_MODEL = 'mock-vl';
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

  phase('准备教程与内置深度成稿配置');
  await until(bodyText, (text) => text.includes('教程库'), '教程库页面');
  const settings = await call('ai.updateSettings', {
    enabled: true,
    autoDraft: false,
    visionEnabled: true,
  });
  check(
    settings.ready &&
      settings.enabled &&
      settings.hasKey &&
      settings.visionEnabled &&
      settings.baseUrl === baseUrl &&
      settings.visionModel === 'mock-vl',
    '内置文本与视觉模型就绪，截图理解开关保存成功',
  );
  await call('samples.load');
  const list = await call('tutorials.list', { view: 'library', filter: 'all', query: '' });
  const target = list.find((item) => item.title.includes('配置 Python 开发环境'));
  if (!target) throw new Error('未找到示例教程');
  const id = target.id;
  const beforeAll = await snapshot(id);
  check(beforeAll.steps.length >= 8, '已加载 Python 示例（至少 8 步）');

  await page.goto(`${page.url().split('#')[0]}#/editor/${id}`);
  await until(
    () => page.locator('[data-testid="open-ai-write"]').count(),
    (count) => count === 1,
    '编辑器页面（含 AI 成稿入口）',
  );
  await page.locator('[data-testid="open-ai-write"]').click();
  await page.locator('[data-testid="ai-hub-write"]').waitFor({ state: 'visible', timeout: 8000 });
  await sleep(250);
  await shot('deep-00-ai-hub.png');
  await page.locator('[data-testid="hub-deep-draft"]').click();
  await page.locator('[data-testid="ai-deep-dialog"]').waitFor({ state: 'visible' });
  check(
    (await page.locator('[data-testid="ai-deep-allow-images"]').isChecked()) === false,
    '默认不勾选发送截图',
  );
  check(
    (await page.getByRole('radio', { name: /整篇教程/ }).getAttribute('aria-checked')) === 'true',
    '默认范围是整篇教程',
  );
  check(
    (await page.locator('[data-testid="ai-deep-note"]').count()) === 1 &&
      (await page.locator('.modal-card').innerText()).includes('勾选后一次应用'),
    '深度成稿提供可选补充说明输入，并说明勾选后一次应用',
  );

  phase('文本模式 v2：补充说明 + 教程简报 + 分批成稿；默认全选，不修改教程');
  await page
    .locator('[data-testid="ai-deep-note"]')
    .fill('面向第一次配置 Python 环境的新同学，请说明每步的作用和应看到的结果。');
  let beforeRequests = mock.requests.length;
  await page.locator('[data-testid="ai-deep-run"]').click();
  await page.locator('[data-testid="ai-deep-result"]').waitFor({ state: 'visible', timeout: 30000 });
  let reqs = mock.requests.slice(beforeRequests);
  const briefReq = reqs.find((r) => r.kind === 'brief');
  const composeReqs = reqs.filter((r) => r.kind === 'deep');
  check(
    reqs.length === 3 &&
      briefReq &&
      composeReqs.length === 2 &&
      reqs.every((r) => r.kind !== 'observe' && r.imageCount === 0),
    '未同意截图时：1 次教程理解简报 + 2 次分批撰稿（6+2），不发送截图',
  );
  check(
    briefReq.requestStepIds.length === beforeAll.steps.length &&
      briefReq.authorNote &&
      briefReq.authorNote.includes('新同学'),
    '简报请求覆盖整篇教程的全部步骤，并原样携带用户补充说明',
  );
  check(
    composeReqs.map((r) => r.batchStepIds.length).join(',') === '6,2' &&
      composeReqs.every(
        (r) => r.authorNote && r.authorNote.includes('新同学') && r.observationAttached === 0,
      ),
    '8 步按 6+2 分批成稿，每批共享同一补充说明且无截图观察',
  );
  check(
    (await page.locator('[data-testid="ai-deep-card"]').count()) === beforeAll.steps.length,
    '返回与实际步骤数一致的逐条建议',
  );
  const briefText = await page.locator('[data-testid="ai-deep-brief"]').innerText();
  check(
    briefText.includes('教程简报（mock）') &&
      briefText.includes('主要操作阶段') &&
      briefText.includes('设置窗口'),
    '结果中展示 AI 对教程的整体理解简报（目标、阶段、术语表）',
  );
  check((await details(id)).tutorial.title === beforeAll.title, '只给建议阶段不改教程标题');
  check(
    JSON.stringify(await snapshot(id)) === JSON.stringify(beforeAll),
    '只给建议阶段不改教程标题、简介与任何步骤（含修订号）',
  );
  const resultText = await page.locator('[data-testid="ai-deep-result"]').innerText();
  check(
    resultText.includes('未发送截图') && resultText.includes('mock-text'),
    '结果区标明使用文本模型且未发送截图',
  );
  const selectAllBox = page.locator('[data-testid="ai-deep-select-all"]');
  const stepBoxes = page.locator('[data-testid^="ai-deep-select-stp_"]');
  check(
    (await selectAllBox.isChecked()) &&
      (await stepBoxes.count()) === beforeAll.steps.length &&
      (await stepBoxes.evaluateAll((els) => els.every((el) => el.checked))),
    'AI 返回后每一步建议默认勾选“采用这一步”',
  );
  check(
    (await page.locator('[data-testid="ai-deep-select-meta"]').isChecked()) &&
      (await page.locator('[data-testid="ai-deep-apply-selected"]').innerText()).includes(
        `应用所选（${beforeAll.steps.length + 1} 项）`,
      ),
    '默认同时勾选标题/简介，底部只保留一个“应用所选”批量按钮',
  );
  await sleep(450);
  await shot('deep-01-text-suggestions.png');

  phase('减少点击：勾选标题/简介与前两步，底部一次应用（无逐条弹窗）');
  const nativeDialogs = [];
  const onDialog = async (dialog) => {
    nativeDialogs.push(dialog.message());
    await dialog.accept();
  };
  page.on('dialog', onDialog);
  const requestsAtApply = mock.requests.length;
  await selectAllBox.uncheck();
  check(
    (await page.locator('[data-testid="ai-deep-apply-selected"]').innerText()).includes('应用所选（0 项）') &&
      (await page.locator('[data-testid="ai-deep-apply-selected"]').isDisabled()),
    '取消全选后应用数量为 0，按钮禁用',
  );
  await page.locator('[data-testid="ai-deep-select-meta"]').check();
  await page.locator(`[data-testid="ai-deep-select-${beforeAll.steps[0].id}"]`).check();
  await page.locator(`[data-testid="ai-deep-select-${beforeAll.steps[1].id}"]`).check();
  check(
    (await page.locator('[data-testid="ai-deep-apply-selected"]').innerText()).includes('应用所选（3 项）'),
    '勾选标题/简介与前两步后，一次应用数量为 3 项',
  );
  await page.locator('[data-testid="ai-deep-apply-selected"]').click();
  await page.locator('[data-testid="ai-deep-dialog"]').waitFor({ state: 'detached', timeout: 15000 });
  page.off('dialog', onDialog);
  check(nativeDialogs.length === 0, '一次应用全程不弹出任何逐条系统确认框');
  check(mock.requests.length === requestsAtApply, '应用本身不调用 AI（无额外模型请求）');
  const afterMeta = await details(id);
  check(
    afterMeta.tutorial.title.startsWith('深度成稿：') &&
      afterMeta.tutorial.summary.includes('基于整篇上下文重写') &&
      afterMeta.tutorial.titleSource === 'manual' &&
      afterMeta.tutorial.summarySource === 'manual',
    '一次确认后标题与简介更新，来源记为人工编辑',
  );
  const appliedStep = afterMeta.steps[0];
  check(
    appliedStep.plainText.includes('结合上下文重写') &&
      appliedStep.workflowState === 'edited' &&
      appliedStep.textSource === 'manual' &&
      appliedStep.confirmedAt === null &&
      appliedStep.revision === beforeAll.steps[0].revision + 1 &&
      afterMeta.steps[1].revision === beforeAll.steps[1].revision + 1,
    '一次应用选中的前两步：进入已编辑、人工来源、待重新确认，版本各 +1',
  );
  check(
    afterMeta.steps
      .slice(2)
      .every(
        (step, i) =>
          step.revision === beforeAll.steps[i + 2].revision && step.title === beforeAll.steps[i + 2].title,
      ),
    '未勾选的其他步骤保持不变',
  );
  const revisions = await call('steps.listRevisions', beforeAll.steps[0].id);
  check(
    revisions.some((revision) => revision.title === beforeAll.steps[0].title),
    '应用前的旧版本已归档到步骤历史，可回滚',
  );
  await sleep(400);
  await shot('deep-02-applied.png');

  phase('当前步骤 + 明示同意发送截图 + 补充说明透传');
  await page.locator('[data-testid="open-ai-write"]').click();
  await page.locator('[data-testid="ai-hub-write"]').waitFor({ state: 'visible', timeout: 8000 });
  await page.locator('[data-testid="hub-deep-draft"]').click();
  await page.locator('[data-testid="ai-deep-dialog"]').waitFor({ state: 'visible' });
  await page.getByRole('radio', { name: /仅当前步骤/ }).click();
  await page.locator('[data-testid="ai-deep-allow-images"]').check();
  await page.locator('[data-testid="ai-deep-note"]').fill('请重点核对截图中 PowerShell 窗口显示的结果。');
  beforeRequests = mock.requests.length;
  await page.locator('[data-testid="ai-deep-run"]').click();
  await until(
    () => page.locator('[data-testid="ai-deep-result"] .ai-deep-meta').innerText(),
    (text) => text.includes('视觉模型 mock-vl') && text.includes('已发送 1 张截图'),
    '视觉深度建议结果',
    30000,
  );
  reqs = mock.requests.slice(beforeRequests);
  const observeReq = reqs.find((r) => r.kind === 'observe');
  const visionBriefReq = reqs.find((r) => r.kind === 'brief');
  const deepVisionReq = reqs.find((r) => r.kind === 'deep');
  check(
    observeReq && observeReq.imageCount === 1 && deepVisionReq && deepVisionReq.requestStepIds.length === 1,
    '仅发送当前步骤的 1 张结果截图给视觉模型，且深度请求只覆盖当前步骤',
  );
  check(
    reqs.length === 3 &&
      reqs.filter((r) => r.kind === 'deep').length === 1 &&
      visionBriefReq &&
      deepVisionReq &&
      visionBriefReq.authorNote &&
      visionBriefReq.authorNote.includes('PowerShell 窗口') &&
      deepVisionReq.authorNote &&
      deepVisionReq.authorNote.includes('PowerShell 窗口'),
    '视觉成稿依次：观察 1 次 → 当前步骤简报 → 成稿 1 次，补充说明透传到简报与成稿',
  );
  check(
    visionBriefReq.observationAttached === 1 && deepVisionReq.observationAttached === 1,
    '结构化截图观察同时进入教程简报与成稿请求',
  );
  check(
    (await page.locator('[data-testid="ai-deep-card"]').count()) === 1,
    '仅当前步骤模式只显示 1 条步骤建议',
  );
  const visionResult = (await page.locator('[data-testid="ai-deep-result"]').textContent()) ?? '';
  check(
    visionResult.includes('已参考截图观察') && visionResult.includes('截图观察（mock）'),
    '返回的建议明确体现参考了截图观察，并可展开查看观察内容',
  );
  await sleep(400);
  await shot('deep-03-vision-suggestion.png');

  phase('模型失败：只提示错误，不改教程');
  const beforeFail = await snapshot(id);
  mock.failDeep = true;
  beforeRequests = mock.requests.length;
  await page.locator('[data-testid="ai-deep-run"]').click();
  await until(
    () => page.locator('[data-testid="ai-deep-dialog"]').innerText(),
    (text) => text.includes('AI 服务暂时不可用') && !text.includes('正在生成…'),
    '深度请求失败提示',
    30000,
  );
  check(
    mock.requests.slice(beforeRequests).some((r) => r.kind === 'deep'),
    '失败路径确实发起了模型请求',
  );
  check(
    JSON.stringify(await snapshot(id)) === JSON.stringify(beforeFail),
    'AI 失败时教程内容与修订号完全不变',
  );
  check(
    (await page.locator('[data-testid="ai-deep-result"]').count()) === 0,
    '失败后不展示旧结果，避免误应用',
  );
  await shot('deep-04-failure.png');
  mock.failDeep = false;
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('[data-testid="ai-deep-dialog"]').waitFor({ state: 'detached' });

  phase('每步多图：添加 → 前移 → 删除');
  const beforeAdd = (await details(id)).steps[0];
  check((beforeAdd.images?.length ?? 0) >= 1, '示例第 1 步初始至少 1 张图片');
  const initialCount = beforeAdd.images?.length ?? 0;
  await page
    .locator('input[aria-label="选择要添加到本步骤的图片"]')
    .setInputFiles(path.join(root, 'resources/samples/excel-files.png'));
  await until(
    () => details(id),
    (d) =>
      (d.steps[0].images?.length ?? 0) === initialCount + 1 && d.steps[0].revision === beforeAdd.revision + 1,
    '添加图片保存完成',
    20000,
  );
  let d1 = await details(id);
  const added = d1.steps[0];
  const newImage = added.images.at(-1);
  check(
    added.images.length === initialCount + 1 && newImage.kind === 'added',
    '通过界面为第 1 步新增第 2 张图片（added）',
  );
  check(
    added.workflowState === 'edited' && added.sensitiveReview === 'unchecked',
    '新增图片后步骤回退为已编辑、待重新自查',
  );
  check((await page.locator('.step-image-chip').count()) === initialCount + 1, '编辑器显示全部图片缩略图');
  check(
    (await page.locator('.step-image-chip.active').innerText()).includes('图 2'),
    '新增图片自动成为当前活动图片',
  );
  await sleep(350);
  await shot('deep-05-multi-image.png');

  await page.getByRole('button', { name: '前移', exact: true }).click();
  await until(
    () => details(id),
    (d) => d.steps[0].images[0].id === newImage.id && d.steps[0].revision === added.revision + 1,
    '图片前移保存完成',
  );
  d1 = await details(id);
  check(
    d1.steps[0].images[0].id === newImage.id && d1.steps[0].images.at(-1).id === beforeAdd.images[0].id,
    '新图片移到第一位，原主图顺延',
  );
  check(
    d1.steps[0].images.every((image, index) => image.sortOrder === index),
    '图片排序序号重新归一',
  );

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '删除此图', exact: true }).click();
  await until(
    () => details(id),
    (d) =>
      (d.steps[0].images?.length ?? 0) === initialCount && d.steps[0].revision === d1.steps[0].revision + 1,
    '删除图片保存完成',
  );
  const d2 = await details(id);
  check(
    d2.steps[0].images.every((image) => image.id !== newImage.id),
    '确认删除后图片从步骤中移除',
  );
  check(
    d2.steps[0].workflowState === 'edited' && d2.steps[0].sensitiveReview === 'unchecked',
    '删除图片后仍需重新自查与确认',
  );
  check((await page.locator('.step-image-chip').count()) === initialCount, '缩略图条与持久化数据保持一致');
  await sleep(350);
  await shot('deep-06-after-delete.png');

  check(errors.length === 0, `页面无未捕获错误与 console.error（实际：${errors.length}）`);
  fs.writeFileSync(
    path.join(artifacts, 'deep-e2e-result.json'),
    JSON.stringify(
      {
        startedAt,
        finishedAt: new Date().toISOString(),
        passed,
        tutorialId: id,
        steps: beforeAll.steps.length,
        mockRequests: mock.requests.map((r) => ({
          kind: r.kind,
          imageCount: r.imageCount,
          scopeSteps: r.requestStepIds.length,
        })),
        errors,
      },
      null,
      2,
    ),
  );
  console.log(`\nAI 深度成稿 + 多图 E2E 通过 ${passed} 项。证据目录：${artifacts}`);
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
