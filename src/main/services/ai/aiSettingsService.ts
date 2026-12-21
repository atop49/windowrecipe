import { AppError } from '../../../shared/errors';
import { getBuiltinAiConfig, isBuiltinAiReady, type BuiltinAiConfig } from '../../../shared/builtinAi';
import type { AiSettingsPatch, AiSettingsView } from '../../../shared/types';
import type { SettingsStore } from '../../settings';
import { AiClient } from './aiClient';

/**
 * 客户端只保存“怎么用 AI”的偏好；中转地址与访问口令来自构建时注入的内置配置，
 * 模型厂商的 API Key 只存在中转服务器上，客户端永远拿不到。
 */
interface StoredPrefs {
  enabled: boolean;
  autoDraft: boolean;
  sendWindowTitle: boolean;
  visionEnabled: boolean;
  lastTest: { ok: boolean; message: string; at: number } | null;
  visionLastTest: { ok: boolean; message: string; at: number } | null;
}

export interface AiRuntimeConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  provider: string;
  enabled: boolean;
  autoDraft: boolean;
  sendWindowTitle: boolean;
}

export interface AiVisionRuntimeConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  provider: string;
}

const DEFAULT_PREFS: StoredPrefs = {
  enabled: true,
  autoDraft: true,
  sendWindowTitle: false,
  visionEnabled: false,
  lastTest: null,
  visionLastTest: null,
};

const CONNECTION_TEST_PROMPT = '这是连接测试。请只返回严格 JSON：{"ok":true}';
/** 1×1 透明 PNG：视觉连接测试只验证“是否接受图像输入”，不发送任何用户截图。 */
const VISION_TEST_IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/mA8AAAAASUVORK5CYII=';
const SERVICE_NAME = 'WindowRecipe 内置 AI';
const UNAVAILABLE_REASON = '此版本未内置 AI 服务配置，已自动使用本地模板；仍可人工编辑与确认。';

function validTest(value: unknown): value is { ok: boolean; message: string; at: number } {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as { ok?: unknown }).ok === 'boolean' &&
    typeof (value as { message?: unknown }).message === 'string' &&
    typeof (value as { at?: unknown }).at === 'number'
  );
}

/** 内置 AI 设置：只管理开关，不保存任何用户可填写的 Key、Base URL 或模型名。 */
export class AiSettingsService {
  constructor(
    private readonly store: SettingsStore,
    private readonly client: AiClient = new AiClient(),
    private readonly now: () => number = Date.now,
    private readonly builtin: () => BuiltinAiConfig = () => getBuiltinAiConfig(),
  ) {}

  private prefs(): StoredPrefs {
    const extra = this.store.get().extra as { ai?: Partial<StoredPrefs> } | undefined;
    const ai = extra?.ai ?? {};
    return {
      enabled: typeof ai.enabled === 'boolean' ? ai.enabled : DEFAULT_PREFS.enabled,
      autoDraft: typeof ai.autoDraft === 'boolean' ? ai.autoDraft : DEFAULT_PREFS.autoDraft,
      sendWindowTitle:
        typeof ai.sendWindowTitle === 'boolean' ? ai.sendWindowTitle : DEFAULT_PREFS.sendWindowTitle,
      visionEnabled: typeof ai.visionEnabled === 'boolean' ? ai.visionEnabled : DEFAULT_PREFS.visionEnabled,
      lastTest: validTest(ai.lastTest) ? ai.lastTest : null,
      visionLastTest: validTest(ai.visionLastTest) ? ai.visionLastTest : null,
    };
  }

  /** 写入偏好时会覆盖整块 extra.ai，顺带清掉旧版本可能留下的用户 Key 密文。 */
  private save(prefs: StoredPrefs): void {
    const current = this.store.get();
    const extra = { ...current.extra, ai: prefs as unknown as Record<string, unknown> };
    this.store.update({ extra: extra as typeof current.extra });
  }

  private config(): { builtin: BuiltinAiConfig; ready: boolean } {
    const builtin = this.builtin();
    return { builtin, ready: isBuiltinAiReady(builtin) };
  }

  getView(): AiSettingsView {
    const prefs = this.prefs();
    const { builtin, ready } = this.config();
    return {
      ready,
      serviceName: SERVICE_NAME,
      reason: ready ? null : UNAVAILABLE_REASON,
      baseUrl: ready ? builtin.baseUrl : '',
      model: ready ? builtin.model : '',
      enabled: prefs.enabled,
      autoDraft: prefs.autoDraft,
      sendWindowTitle: prefs.sendWindowTitle,
      hasKey: ready,
      keyAvailable: ready,
      lastTest: prefs.lastTest,
      visionBaseUrl: ready ? builtin.baseUrl : '',
      visionModel: ready ? builtin.visionModel : '',
      visionEnabled: prefs.visionEnabled,
      hasVisionKey: ready && prefs.visionEnabled,
      visionKeyAvailable: ready,
      visionLastTest: prefs.visionLastTest,
    };
  }

  update(patch: AiSettingsPatch): AiSettingsView {
    const next = this.prefs();
    if (patch.enabled !== undefined) next.enabled = patch.enabled;
    if (patch.autoDraft !== undefined) next.autoDraft = patch.autoDraft;
    if (patch.sendWindowTitle !== undefined) next.sendWindowTitle = patch.sendWindowTitle;
    if (patch.visionEnabled !== undefined) {
      const visionEnabled = patch.visionEnabled === true;
      if (visionEnabled !== next.visionEnabled) next.visionLastTest = null;
      next.visionEnabled = visionEnabled;
    }
    this.save(next);
    return this.getView();
  }

  /** 主进程内部使用：内置服务就绪且功能开启时返回中转访问配置；否则返回 null。 */
  getRuntimeConfig(requireEnabled = true): AiRuntimeConfig | null {
    const prefs = this.prefs();
    if (requireEnabled && !prefs.enabled) return null;
    const { builtin, ready } = this.config();
    if (!ready) return null;
    return {
      baseUrl: builtin.baseUrl,
      model: builtin.model,
      apiKey: builtin.appToken,
      provider: 'windowrecipe-relay',
      enabled: prefs.enabled,
      autoDraft: prefs.autoDraft,
      sendWindowTitle: prefs.sendWindowTitle,
    };
  }

  requireConfig(): AiRuntimeConfig {
    const prefs = this.prefs();
    if (!prefs.enabled) {
      throw new AppError('AI_DISABLED', 'AI 助手已在“AI 助手”设置中关闭，当前使用本地模板。');
    }
    const config = this.getRuntimeConfig(true);
    if (!config) {
      throw new AppError(
        'AI_NOT_CONFIGURED',
        this.config().ready ? '内置 AI 服务暂不可用，已保留本地模板。' : UNAVAILABLE_REASON,
      );
    }
    return config;
  }

  /** 视觉理解与文本共用内置中转；是否发送截图仍由每次操作的显式勾选决定。 */
  getVisionRuntimeConfig(): AiVisionRuntimeConfig | null {
    const prefs = this.prefs();
    if (!prefs.enabled || !prefs.visionEnabled) return null;
    const { builtin, ready } = this.config();
    if (!ready) return null;
    return {
      baseUrl: builtin.baseUrl,
      model: builtin.visionModel || builtin.model,
      apiKey: builtin.appToken,
      provider: 'windowrecipe-relay',
    };
  }

  /** 未配置/不可用时返回原因，由检查服务把图文核对标记为“未检查”，不影响文本检查。 */
  visionUnavailableReason(): string | null {
    const prefs = this.prefs();
    if (!this.config().ready) return '此版本未内置 AI 服务配置，无法进行图文理解。';
    if (!prefs.enabled) return 'AI 助手已被关闭。';
    if (!prefs.visionEnabled) {
      return '未开启“允许 AI 理解截图”（可在“AI 助手”设置中开启）。';
    }
    return null;
  }

  async testConnection(): Promise<AiSettingsView> {
    const { builtin, ready } = this.config();
    if (!ready) {
      const next = this.prefs();
      next.lastTest = { ok: false, message: UNAVAILABLE_REASON, at: this.now() };
      this.save(next);
      return this.getView();
    }
    const config: AiRuntimeConfig = {
      baseUrl: builtin.baseUrl,
      model: builtin.model,
      apiKey: builtin.appToken,
      provider: 'windowrecipe-relay',
      enabled: true,
      autoDraft: true,
      sendWindowTitle: false,
    };
    const startedAt = Date.now();
    let lastTest: { ok: boolean; message: string; at: number };
    try {
      const text = await this.client.complete(
        config,
        [
          { role: 'system', content: 'You are a connectivity check. Reply with JSON only.' },
          { role: 'user', content: CONNECTION_TEST_PROMPT },
        ],
        // 内置模型可能先输出推理内容再给出 JSON；预算过小会把 {"ok":true} 截断。
        { timeoutMs: 15_000, maxRetries: 0, maxTokens: 1024, temperature: 0 },
      );
      let ok = false;
      try {
        const parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')) as { ok?: unknown };
        ok = parsed.ok === true;
      } catch {
        ok = false;
      }
      lastTest = ok
        ? {
            ok: true,
            message: `内置 AI 服务连接成功（${Date.now() - startedAt} ms），模型 ${config.model}。`,
            at: this.now(),
          }
        : {
            ok: false,
            message: '服务已连通，但返回内容不符合预期；请确认内置模型支持 JSON 输出。',
            at: this.now(),
          };
    } catch (error) {
      const message = error instanceof AppError ? error.message : '内置 AI 服务连接失败，请检查网络后重试。';
      lastTest = { ok: false, message, at: this.now() };
    }
    const next = this.prefs();
    next.lastTest = lastTest;
    this.save(next);
    return this.getView();
  }

  /** 发送一张 1×1 测试图（不含用户截图），确认内置服务接受图像输入。 */
  async testVisionConnection(): Promise<AiSettingsView> {
    const { builtin, ready } = this.config();
    if (!ready) {
      const next = this.prefs();
      next.visionLastTest = { ok: false, message: UNAVAILABLE_REASON, at: this.now() };
      this.save(next);
      return this.getView();
    }
    if (!this.prefs().visionEnabled) {
      throw new AppError('AI_NOT_CONFIGURED', '请先开启“允许 AI 理解截图”，再测试视觉连接。');
    }
    const config: AiModelConfigForVision = {
      baseUrl: builtin.baseUrl,
      model: builtin.visionModel || builtin.model,
      apiKey: builtin.appToken,
    };
    const startedAt = Date.now();
    let lastTest: { ok: boolean; message: string; at: number };
    try {
      const text = await this.client.complete(
        config,
        [
          { role: 'system', content: 'You are a connectivity check. Reply with JSON only.' },
          {
            role: 'user',
            content: [
              { type: 'text', text: '这是一张测试图。请只返回严格 JSON：{"ok":true}' },
              { type: 'image_url', image_url: { url: VISION_TEST_IMAGE } },
            ],
          },
        ],
        { timeoutMs: 30_000, maxRetries: 0, maxTokens: 1024, temperature: 0 },
      );
      let ok = false;
      try {
        const parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')) as { ok?: unknown };
        ok = parsed.ok === true;
      } catch {
        ok = false;
      }
      lastTest = ok
        ? {
            ok: true,
            message: `视觉理解连接成功（${Date.now() - startedAt} ms），模型 ${config.model} 接受图像输入。`,
            at: this.now(),
          }
        : {
            ok: false,
            message: '服务已连通，但模型没有按约定返回 JSON；请确认内置模型支持图像输入与 JSON 输出。',
            at: this.now(),
          };
    } catch (error) {
      const message = error instanceof AppError ? error.message : '视觉理解连接失败，请检查网络后重试。';
      lastTest = { ok: false, message, at: this.now() };
    }
    const next = this.prefs();
    next.visionLastTest = lastTest;
    this.save(next);
    return this.getView();
  }
}

type AiModelConfigForVision = { baseUrl: string; model: string; apiKey: string };
