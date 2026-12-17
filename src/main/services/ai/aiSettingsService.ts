import { safeStorage } from 'electron';
import { AppError } from '../../../shared/errors';
import type { AiSettingsPatch, AiSettingsView } from '../../../shared/types';
import type { AppSettings, SettingsStore } from '../../settings';
import { AiClient, normalizeBaseUrl, providerOf } from './aiClient';

interface StoredAi {
  baseUrl: string;
  model: string;
  enabled: boolean;
  autoDraft: boolean;
  sendWindowTitle: boolean;
  apiKeyEnc?: string;
  lastTest?: { ok: boolean; message: string; at: number } | null;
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

const DEFAULT_AI: StoredAi = {
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  enabled: true,
  autoDraft: true,
  sendWindowTitle: false,
  apiKeyEnc: undefined,
  lastTest: null,
};

const CONNECTION_TEST_PROMPT = '这是连接测试。请只返回严格 JSON：{"ok":true}';

/** AI 设置：API Key 用 Electron safeStorage 加密后存 settings.extra.ai，渲染层永远拿不到明文。 */
export class AiSettingsService {
  constructor(
    private readonly store: SettingsStore,
    private readonly client: AiClient = new AiClient(),
    private readonly now: () => number = Date.now,
  ) {}

  private stored(): StoredAi {
    const extra = this.store.get().extra as { ai?: Partial<StoredAi> } | undefined;
    const ai = extra?.ai ?? {};
    return {
      baseUrl: typeof ai.baseUrl === 'string' && ai.baseUrl.trim() ? ai.baseUrl : DEFAULT_AI.baseUrl,
      model: typeof ai.model === 'string' && ai.model.trim() ? ai.model : DEFAULT_AI.model,
      enabled: ai.enabled !== false,
      autoDraft: ai.autoDraft !== false,
      sendWindowTitle: ai.sendWindowTitle === true,
      apiKeyEnc: typeof ai.apiKeyEnc === 'string' && ai.apiKeyEnc ? ai.apiKeyEnc : undefined,
      lastTest:
        ai.lastTest && typeof ai.lastTest === 'object' && typeof ai.lastTest.ok === 'boolean'
          ? ai.lastTest
          : null,
    };
  }

  private save(data: StoredAi): void {
    const current = this.store.get();
    const extra = { ...current.extra, ai: data as unknown as Record<string, unknown> };
    this.store.update({ extra: extra as AppSettings['extra'] });
  }

  private encryptionAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  getView(): AiSettingsView {
    const data = this.stored();
    return {
      baseUrl: data.baseUrl,
      model: data.model,
      enabled: data.enabled,
      autoDraft: data.autoDraft,
      sendWindowTitle: data.sendWindowTitle,
      hasKey: Boolean(data.apiKeyEnc),
      keyAvailable: this.encryptionAvailable(),
      lastTest: data.lastTest ?? null,
    };
  }

  update(patch: AiSettingsPatch): AiSettingsView {
    const next = this.stored();
    let keyChanged = false;
    if (patch.baseUrl !== undefined) {
      const baseUrl = normalizeBaseUrl(patch.baseUrl);
      if (baseUrl.length > 500) throw new AppError('VALIDATION_FAILED', 'Base URL 过长。');
      if (baseUrl !== next.baseUrl) keyChanged = true;
      next.baseUrl = baseUrl;
    }
    if (patch.model !== undefined) {
      const model = patch.model.trim();
      if (!model) throw new AppError('VALIDATION_FAILED', '模型名称不能为空。');
      if (model.length > 100) throw new AppError('VALIDATION_FAILED', '模型名称不能超过 100 个字符。');
      if (model !== next.model) keyChanged = true;
      next.model = model;
    }
    if (patch.enabled !== undefined) next.enabled = patch.enabled;
    if (patch.autoDraft !== undefined) next.autoDraft = patch.autoDraft;
    if (patch.sendWindowTitle !== undefined) next.sendWindowTitle = patch.sendWindowTitle;
    if (patch.clearKey) {
      next.apiKeyEnc = undefined;
      keyChanged = true;
    }
    if (patch.apiKey !== undefined) {
      const key = patch.apiKey.trim();
      if (!key) throw new AppError('VALIDATION_FAILED', 'API Key 不能为空；如需移除请点击“清除 Key”。');
      if (key.length > 500) throw new AppError('VALIDATION_FAILED', 'API Key 过长。');
      if (!this.encryptionAvailable()) {
        throw new AppError('STORAGE_ENCRYPTION_UNAVAILABLE', '当前系统暂不支持安全存储，无法保存 API Key。');
      }
      let encrypted: string;
      try {
        encrypted = safeStorage.encryptString(key).toString('base64');
      } catch {
        throw new AppError('STORAGE_ENCRYPTION_UNAVAILABLE', 'API Key 加密失败，未保存。');
      }
      if (encrypted !== next.apiKeyEnc) keyChanged = true;
      next.apiKeyEnc = encrypted;
    }
    if (keyChanged) next.lastTest = null;
    this.save(next);
    return this.getView();
  }

  /** 主进程内部使用：解密后的运行时配置；未配置 Key 或功能关闭时返回 null。 */
  getRuntimeConfig(requireEnabled = true): AiRuntimeConfig | null {
    const data = this.stored();
    if (requireEnabled && !data.enabled) return null;
    if (!data.apiKeyEnc) return null;
    if (!this.encryptionAvailable()) return null;
    try {
      const apiKey = safeStorage.decryptString(Buffer.from(data.apiKeyEnc, 'base64'));
      if (!apiKey) return null;
      return {
        baseUrl: data.baseUrl,
        model: data.model,
        apiKey,
        provider: providerOf(data.baseUrl),
        enabled: data.enabled,
        autoDraft: data.autoDraft,
        sendWindowTitle: data.sendWindowTitle,
      };
    } catch {
      return null;
    }
  }

  requireConfig(): AiRuntimeConfig {
    const data = this.stored();
    if (!data.enabled) throw new AppError('AI_DISABLED', 'AI 助手已在设置中关闭，当前使用本地模板。');
    const config = this.getRuntimeConfig(true);
    if (!config) {
      if (!data.apiKeyEnc) throw new AppError('AI_NOT_CONFIGURED', '尚未配置 API Key，已保留本地模板。');
      throw new AppError('STORAGE_ENCRYPTION_UNAVAILABLE', '无法读取已保存的 API Key，请在设置中重新填写。');
    }
    return config;
  }

  async testConnection(): Promise<AiSettingsView> {
    const data = this.stored();
    if (!data.apiKeyEnc) throw new AppError('AI_NOT_CONFIGURED', '请先填写并保存 API Key，再测试连接。');
    const config = this.requireConfigForTest();
    const startedAt = Date.now();
    try {
      const text = await this.client.complete(
        config,
        [
          { role: 'system', content: 'You are a connectivity check. Reply with JSON only.' },
          { role: 'user', content: CONNECTION_TEST_PROMPT },
        ],
        { timeoutMs: 10_000, maxRetries: 0, maxTokens: 30, temperature: 0 },
      );
      let ok = false;
      try {
        const parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')) as { ok?: unknown };
        ok = parsed.ok === true;
      } catch {
        ok = false;
      }
      const lastTest = ok
        ? {
            ok: true,
            message: `连接成功（${Date.now() - startedAt} ms），模型 ${config.model}。`,
            at: this.now(),
          }
        : {
            ok: false,
            message: '接口已连通，但返回内容不符合预期；请确认模型支持 JSON 输出。',
            at: this.now(),
          };
      const next = this.stored();
      next.lastTest = lastTest;
      this.save(next);
      return this.getView();
    } catch (error) {
      const message = error instanceof AppError ? error.message : '连接失败，请检查网络与接口地址。';
      const next = this.stored();
      next.lastTest = { ok: false, message, at: this.now() };
      this.save(next);
      return this.getView();
    }
  }

  private requireConfigForTest(): AiRuntimeConfig {
    const data = this.stored();
    if (!data.apiKeyEnc) throw new AppError('AI_NOT_CONFIGURED', '尚未配置 API Key。');
    if (!this.encryptionAvailable()) {
      throw new AppError('STORAGE_ENCRYPTION_UNAVAILABLE', '无法读取已保存的 API Key，请在设置中重新填写。');
    }
    let apiKey: string;
    try {
      apiKey = safeStorage.decryptString(Buffer.from(data.apiKeyEnc, 'base64'));
    } catch {
      throw new AppError('STORAGE_ENCRYPTION_UNAVAILABLE', '无法解密已保存的 API Key，请重新填写。');
    }
    return {
      baseUrl: data.baseUrl,
      model: data.model,
      apiKey,
      provider: providerOf(data.baseUrl),
      enabled: data.enabled,
      autoDraft: data.autoDraft,
      sendWindowTitle: data.sendWindowTitle,
    };
  }
}
