/**
 * 内置 AI 中转配置。
 *
 * 正式安装包在构建时由 electron.vite.config.ts 读取 `.secrets/relay.json`
 * 并注入 `__WR_BUILTIN_AI__`；自动化测试可用 WR_BUILTIN_AI_* 环境变量覆盖。
 * 这里只包含中转地址与中转访问口令，不包含任何模型厂商的 API Key。
 */
export interface BuiltinAiConfig {
  baseUrl: string;
  appToken: string;
  model: string;
  visionModel: string;
}

declare const __WR_BUILTIN_AI__: Partial<BuiltinAiConfig> | undefined;

const FALLBACK_MODEL = 'deepseek-flash';

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function stripTrailingSlash(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

export function getBuiltinAiConfig(
  env: Record<string, string | undefined> = (
    globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env ?? {},
): BuiltinAiConfig {
  const baked = typeof __WR_BUILTIN_AI__ === 'undefined' ? undefined : __WR_BUILTIN_AI__;
  const model = clean(env.WR_BUILTIN_AI_MODEL) || clean(baked?.model) || FALLBACK_MODEL;
  const visionModel = clean(env.WR_BUILTIN_AI_VISION_MODEL) || clean(baked?.visionModel) || model;
  return {
    baseUrl: stripTrailingSlash(clean(env.WR_BUILTIN_AI_URL) || clean(baked?.baseUrl)),
    appToken: clean(env.WR_BUILTIN_AI_TOKEN) || clean(baked?.appToken),
    model,
    visionModel,
  };
}

export function isBuiltinAiReady(config: BuiltinAiConfig = getBuiltinAiConfig()): boolean {
  return Boolean(config.baseUrl && config.appToken);
}
