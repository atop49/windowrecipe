import http from 'node:http';

const port = Number(process.env.PORT || 9610);
const state = { requests: [], mode: 'ok', delayMs: 50 };

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/__state') return send(res, 200, state);
  if (req.url === '/__reset') {
    state.requests = [];
    state.mode = 'ok';
    return send(res, 200, { ok: true });
  }
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return send(res, 404, { error: 'not found' });
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body = {};
  try {
    body = JSON.parse(raw);
  } catch {
    return send(res, 400, { error: 'bad json' });
  }
  const messages = body.messages ?? [];
  const system = String(messages.find((m) => m.role === 'system')?.content ?? '');
  const last = messages.at(-1) ?? {};
  const content = last.content;
  const isVision = Array.isArray(content);
  const text = isVision ? content.filter((p) => p.type === 'text').map((p) => p.text).join('\n') : String(content ?? '');
  let kind = 'other';
  if (system.includes('连接测试') || text.includes('连接测试') || text.includes('connectivity')) kind = 'handshake';
  else if (system.includes('截图观察员')) kind = 'observe';
  else if (system.includes('桌面软件教程作者')) kind = 'deep';
  else if (system.includes('审核编辑')) kind = 'review';
  else if (system.includes('整理建议') || system.includes('tutorial organizer')) kind = 'organize';
  const record = {
    kind,
    isVision,
    model: body.model,
    auth: req.headers.authorization ? 'present' : 'missing',
    responseFormat: body.response_format?.type ?? null,
    maxTokens: body.max_tokens ?? null,
    text: text.slice(0, 400),
    imageCount: isVision ? content.filter((p) => p.type === 'image_url').length : 0,
    at: Date.now(),
  };
  state.requests.push(record);
  if (state.delayMs > 0) await new Promise((r) => setTimeout(r, state.delayMs));
  if (state.mode === 'fail') return send(res, 500, { error: { message: 'mock failure' } });
  let out;
  if (kind === 'handshake') out = JSON.stringify({ ok: true });
  else if (kind === 'observe') out = '截图显示 Windows PowerShell 窗口，命令行中已执行 python -m venv .venv 并显示提示符。';
  else if (kind === 'deep') {
    let payload = {};
    try {
      payload = JSON.parse(text);
    } catch {
      /* ignore */
    }
    const steps = Array.isArray(payload.steps) ? payload.steps : [];
    out = JSON.stringify({
      tutorialTitle: '深度成稿：配置 Python 开发环境',
      tutorialSummary: '基于整篇上下文为首次配置 Python 开发环境的读者重写步骤，说明每一步去哪里、做什么以及应看到的结果。',
      steps: steps.map((s, i) => ({
        stepId: s.id,
        title: `深度步骤 ${i + 1}：${s.currentTitle}`,
        description: `结合上下文重写：${s.currentText}${s.image ? `（截图观察：${s.image.observation}）` : '（仅依据文字与操作摘要）'}`,
        tip: i === 0 ? '先确认终端以管理员身份运行，再执行后续命令。' : null,
      })),
    });
  } else if (kind === 'review') {
    out = JSON.stringify({ findings: [] });
  } else if (kind === 'organize') {
    out = JSON.stringify({ suggestions: [] });
  } else {
    out = JSON.stringify({ items: [] });
  }
  send(res, 200, {
    id: 'chatcmpl-mock',
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content: out }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
});

server.listen(port, '127.0.0.1', () => console.log(`mock-deep listening ${port}`));
