import { describe, expect, it, vi } from 'vitest';
import {
  AiClient,
  extractJsonObject,
  normalizeBaseUrl,
  providerOf,
} from '../../src/main/services/ai/aiClient';
import {
  buildCoverMessages,
  buildDraftMessages,
  parseCoverResponse,
  parseDraftResponse,
  summarizeStepForAi,
} from '../../src/main/services/ai/aiPrompts';
import { buildStep } from '../../src/shared/schemas/step';

const CONFIG = { baseUrl: 'https://api.deepseek.com', apiKey: 'sk-test-key', model: 'deepseek-chat' };
const MESSAGES = [{ role: 'user' as const, content: 'ping' }];

function ok(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function failure(status: number, body = 'error', headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
}

function fetchOf(...responses: Array<Response | Error>): ReturnType<typeof vi.fn> {
  let index = 0;
  return vi.fn(async () => {
    const next = responses[Math.min(index, responses.length - 1)]!;
    index += 1;
    if (next instanceof Error) throw next;
    return next;
  });
}

describe('AiClient 超时、重试与错误归一化', () => {
  it('发送 OpenAI 兼容请求并返回内容，不在请求体或 URL 中泄露 Key', async () => {
    const fetchImpl = fetchOf(ok('{"items":[]}'));
    const client = new AiClient({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const content = await client.complete({ ...CONFIG, baseUrl: 'https://api.deepseek.com/' }, MESSAGES, {
      maxTokens: 500,
    });
    expect(content).toBe('{"items":[]}');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.deepseek.com/chat/completions');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      'content-type': 'application/json',
      authorization: 'Bearer sk-test-key',
    });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: 'deepseek-chat',
      messages: MESSAGES,
      temperature: 0.2,
      stream: false,
      max_tokens: 500,
      response_format: { type: 'json_object' },
    });
    expect(String(init.body)).not.toContain('sk-test-key');
    expect(url).not.toContain('sk-test-key');
  });

  it('401/403 鉴权失败不重试、不等待退避', async () => {
    for (const status of [401, 403]) {
      const fetchImpl = fetchOf(failure(status, 'unauthorized'));
      const sleep = vi.fn(async () => undefined);
      const client = new AiClient({ fetchImpl: fetchImpl as unknown as typeof fetch, sleep });
      await expect(client.complete(CONFIG, MESSAGES)).rejects.toMatchObject({ code: 'AI_AUTH' });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    }
  });

  it('5xx 与网络错误有限重试，退避 1s、3s 并带固定抖动', async () => {
    const fetchImpl = fetchOf(failure(503, 'busy'), new TypeError('network down'), ok('done'));
    const sleep = vi.fn(async (ms: number) => {
      void ms;
    });
    const client = new AiClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep,
      random: () => 0,
    });
    await expect(client.complete(CONFIG, MESSAGES)).resolves.toBe('done');
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([1000, 3000]);
  });

  it('超过最大重试次数后返回归一化错误，且不会无限重试', async () => {
    const fetchImpl = fetchOf(failure(500, 'down'));
    const sleep = vi.fn(async (ms: number) => {
      void ms;
    });
    const client = new AiClient({ fetchImpl: fetchImpl as unknown as typeof fetch, sleep, random: () => 0 });
    await expect(client.complete(CONFIG, MESSAGES, { maxRetries: 1 })).rejects.toMatchObject({
      code: 'AI_SERVER',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('429 遵循 Retry-After（封顶 5s），400 立即失败为 AI_BAD_RESPONSE', async () => {
    const limited = fetchOf(failure(429, 'slow down', { 'retry-after': '7' }), ok('ok'));
    const sleep = vi.fn(async (ms: number) => {
      void ms;
    });
    const client = new AiClient({ fetchImpl: limited as unknown as typeof fetch, sleep });
    await expect(client.complete(CONFIG, MESSAGES)).resolves.toBe('ok');
    expect(sleep).toHaveBeenCalledWith(5000);
    const rejected = fetchOf(failure(400, 'bad model'));
    const client2 = new AiClient({ fetchImpl: rejected as unknown as typeof fetch, sleep });
    await expect(client2.complete(CONFIG, MESSAGES)).rejects.toMatchObject({ code: 'AI_BAD_RESPONSE' });
    expect(rejected).toHaveBeenCalledTimes(1);
  });

  it('超时返回 AI_TIMEOUT，外部取消返回 AI_CANCELLED，响应无内容返回 AI_BAD_RESPONSE', async () => {
    const aborting = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    );
    const client = new AiClient({ fetchImpl: aborting as unknown as typeof fetch });
    await expect(client.complete(CONFIG, MESSAGES, { timeoutMs: 10, maxRetries: 0 })).rejects.toMatchObject({
      code: 'AI_TIMEOUT',
    });
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(client.complete(CONFIG, MESSAGES, { signal: cancelled.signal })).rejects.toMatchObject({
      code: 'AI_CANCELLED',
    });
    const empty = fetchOf(ok('   '));
    const client2 = new AiClient({ fetchImpl: empty as unknown as typeof fetch });
    await expect(client2.complete(CONFIG, MESSAGES, { maxRetries: 0 })).rejects.toMatchObject({
      code: 'AI_BAD_RESPONSE',
    });
  });
});

describe('AI 输出解析与隐私边界', () => {
  it('规范化 Base URL，并只接受 http(s)', () => {
    expect(normalizeBaseUrl('  https://api.deepseek.com/v1/// ')).toBe('https://api.deepseek.com/v1');
    expect(() => normalizeBaseUrl('not a url')).toThrowError(/Base URL/);
    expect(() => normalizeBaseUrl('file:///c:/secret')).toThrowError(/http/);
    expect(providerOf('https://api.deepseek.com')).toBe('deepseek');
    expect(providerOf('https://api.openai.com/v1')).toBe('openai');
    expect(providerOf('http://127.0.0.1:8080/v1')).toBe('openai-compatible');
  });

  it('从代码围栏或带前后说明的文本中提取最外层 JSON 对象', () => {
    expect(extractJsonObject('```json\n{"items":[1]}\n```')).toEqual({ items: [1] });
    expect(extractJsonObject('结果如下：{"title":"示例"} 以上。')).toEqual({ title: '示例' });
    expect(() => extractJsonObject('没有对象')).toThrowError(/JSON/);
    expect(() => extractJsonObject('{"title":')).toThrowError(/JSON/);
  });

  it('草稿只接受被请求的 id、按请求顺序返回，并规范化空白', () => {
    const text = JSON.stringify({
      items: [
        { id: 'stp_b', title: '  第二步\n标题 ', description: ' 描述   二 ' },
        { id: 'stp_extra', title: '多余', description: '忽略' },
        { id: 'stp_a', title: '第一步', description: '描述一' },
      ],
    });
    expect(parseDraftResponse(text, ['stp_a', 'stp_b'])).toEqual([
      { id: 'stp_a', title: '第一步', description: '描述一' },
      { id: 'stp_b', title: '第二步 标题', description: '描述 二' },
    ]);
    expect(() => parseDraftResponse(text, ['stp_a', 'stp_b', 'stp_c'])).toThrowError(/缺少/);
    expect(() =>
      parseDraftResponse('{"items":[{"id":"stp_a","title":"","description":"x"}]}', ['stp_a']),
    ).toThrowError(/格式/);
    expect(() => parseDraftResponse('{"items":[]}', ['stp_a'])).toThrowError(/缺少/);
  });

  it('封面输出校验字段并规范空白', () => {
    expect(parseCoverResponse('{"title":"  配置  Python  ","summary":" 完成\\n环境搭建 "}')).toEqual({
      title: '配置 Python',
      summary: '完成 环境搭建',
    });
    expect(() => parseCoverResponse('{"title":"只有标题"}')).toThrowError(/格式/);
  });

  it('只发送白名单事件摘要；窗口标题默认不发送、截图纸条与路径不发送', () => {
    const step = buildStep({
      id: 'stp_test00000001',
      tutorialId: 'tut_test00000001',
      sessionId: null,
      orderIndex: 0,
      actionType: 'input',
      title: '输入密码',
      richText: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '输入密码。' }] }],
      },
      plainText: '输入密码。',
      screenshotPath: 'tutorials/tut_secret/screen.png',
      imageWidth: 1280,
      imageHeight: 720,
      context: {
        target: '密码框',
        inputSummary: '[密码已隐藏]',
        passwordInput: true,
        window: { handle: null, title: '银行登录 - 浏览器', processName: 'msedge.exe' },
      },
      createdAt: 1,
      updatedAt: 1,
    });
    const withoutWindow = summarizeStepForAi(step, false);
    expect(withoutWindow).toMatchObject({
      id: 'stp_test00000001',
      action: 'input',
      inputSummary: '[密码已隐藏]',
      passwordInput: true,
    });
    expect(withoutWindow).not.toHaveProperty('windowTitle');
    expect(summarizeStepForAi(step, true).windowTitle).toBe('银行登录 - 浏览器');
    const messages = buildDraftMessages([step], false, 1);
    expect(messages).toHaveLength(2);
    const payload = messages[1]!.content;
    expect(payload).toContain('stp_test00000001');
    expect(payload).not.toContain('tutorials/tut_secret');
    expect(payload).not.toContain('银行登录');
    expect(payload).not.toContain('screenshot');
    expect(payload).not.toContain('sk-test-key');
    const coverMessages = buildCoverMessages('教程', '简介', ['步骤一']);
    expect(coverMessages[0]!.content).toContain('JSON');
    expect(coverMessages[1]!.content).toContain('步骤一');
  });
});
