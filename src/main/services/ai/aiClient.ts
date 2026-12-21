import { AppError } from '../../../shared/errors';

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContentPart[];
}

export interface AiModelConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface AiRequestOptions {
  timeoutMs?: number;
  maxRetries?: number;
  maxTokens?: number;
  temperature?: number;
  json?: boolean;
  signal?: AbortSignal;
}

export interface AiClientOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export const AI_DEFAULT_TIMEOUT_MS = 20_000;
export const AI_DEFAULT_RETRIES = 2;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 规范 Base URL：允许根地址或 /v1 结尾；请求固定发往 {baseUrl}/chat/completions。 */
export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError('VALIDATION_FAILED', 'Base URL 不是合法的 http(s) 地址。');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('VALIDATION_FAILED', 'Base URL 只支持 http 或 https。');
  }
  return trimmed;
}

function providerFromBaseUrl(baseUrl: string): string {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host.includes('deepseek')) return 'deepseek';
    if (host.includes('openai')) return 'openai';
    return 'openai-compatible';
  } catch {
    return 'openai-compatible';
  }
}

export function providerOf(baseUrl: string): string {
  return providerFromBaseUrl(baseUrl);
}

function retryAfterMs(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(5_000, Math.round(seconds * 1000));
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.min(5_000, Math.max(0, date - Date.now()));
  return null;
}

/**
 * OpenAI 兼容 Chat Completions 客户端（仅主进程可用，CSP 禁止渲染层直连）。
 * 负责超时、有限重试与错误归一化；JSON 修复重试由上层流水线负责。
 */
export class AiClient {
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(options: AiClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? Math.random;
  }

  async complete(
    config: AiModelConfig,
    messages: ChatMessage[],
    options: AiRequestOptions = {},
  ): Promise<string> {
    const baseUrl = normalizeBaseUrl(config.baseUrl);
    const timeoutMs = options.timeoutMs ?? AI_DEFAULT_TIMEOUT_MS;
    const maxRetries = Math.max(0, Math.min(4, options.maxRetries ?? AI_DEFAULT_RETRIES));
    const url = `${baseUrl}/chat/completions`;
    const body: Record<string, unknown> = {
      model: config.model,
      messages,
      temperature: options.temperature ?? 0.2,
      stream: false,
    };
    if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;
    if (options.json !== false) body.response_format = { type: 'json_object' };

    let lastError: AppError | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (options.signal?.aborted) throw new AppError('AI_CANCELLED', 'AI 请求已取消。');
      const controller = new AbortController();
      let timedOut = false;
      const onAbort = (): void => controller.abort();
      options.signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      let waitMs = Math.min(5_000, 1_000 * 3 ** Math.min(attempt, 1)) + Math.floor(this.random() * 250);
      try {
        const response = await this.fetchImpl(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${config.apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!response.ok) {
          const status = response.status;
          const detail = await this.readErrorText(response);
          if (status === 401 || status === 403) {
            throw new AppError('AI_AUTH', 'AI 服务鉴权失败，请安装最新版应用或稍后重试。', {
              status,
            });
          }
          if (status === 429) {
            const retryAfter = retryAfterMs(response.headers.get('retry-after'));
            if (retryAfter !== null) waitMs = retryAfter;
            throw new AppError('AI_RATE_LIMITED', 'AI 服务限流，请稍后重试。', { status });
          }
          if (status >= 500) {
            const message =
              status === 503
                ? 'AI 服务暂时不可用（HTTP 503），请稍后重试；当前使用本地模板。'
                : `AI 服务暂时不可用（HTTP ${status}）。`;
            throw new AppError('AI_SERVER', message, {
              status,
              ...(detail ? { remote: detail } : {}),
            });
          }
          throw new AppError(
            'AI_BAD_RESPONSE',
            `AI 请求被拒绝（HTTP ${status}），请稍后重试或改用本地模板。`,
            {
              status,
              ...(detail ? { remote: detail } : {}),
            },
          );
        }

        let data: unknown;
        try {
          data = await response.json();
        } catch {
          throw new AppError('AI_BAD_RESPONSE', 'AI 响应不是合法 JSON，已保留原有内容。');
        }
        const record = data as { choices?: Array<{ message?: { content?: unknown } }> } | null;
        const content = record?.choices?.[0]?.message?.content;
        if (typeof content !== 'string' || !content.trim()) {
          throw new AppError('AI_BAD_RESPONSE', 'AI 未返回可用的文本内容，已保留原有内容。');
        }
        return content.trim();
      } catch (error) {
        let appError: AppError;
        if (error instanceof AppError) {
          appError = error;
        } else if (options.signal?.aborted) {
          appError = new AppError('AI_CANCELLED', 'AI 请求已取消。');
        } else if (timedOut) {
          appError = new AppError('AI_TIMEOUT', 'AI 响应超时，已保留原有内容。');
        } else {
          appError = new AppError('AI_NETWORK', '无法连接 AI 服务，请检查网络后重试。');
        }
        lastError = appError;
        const retryable: ErrorCodeLike[] = ['AI_TIMEOUT', 'AI_NETWORK', 'AI_RATE_LIMITED', 'AI_SERVER'];
        if (!retryable.includes(appError.code) || attempt >= maxRetries) break;
        await this.sleep(waitMs);
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      }
    }
    throw lastError ?? new AppError('AI_NETWORK', '无法连接 AI 服务。');
  }

  private async readErrorText(response: Response): Promise<string> {
    try {
      const text = await response.text();
      return text.trim().slice(0, 240);
    } catch {
      return '';
    }
  }
}

type ErrorCodeLike = AppError['code'];

/** 模型输出常带代码围栏或前后说明：只截取最外层 JSON 对象再解析。 */
export function extractJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? text).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new AppError('AI_BAD_RESPONSE', 'AI 返回的内容不是合法 JSON。');
  }
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as unknown;
  } catch {
    throw new AppError('AI_BAD_RESPONSE', 'AI 返回的 JSON 无法解析。');
  }
}
