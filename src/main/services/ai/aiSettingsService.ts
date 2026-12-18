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
  vision?: StoredVision;
}

interface StoredVision {
  baseUrl: string;
  model: string;
  /** 默认关闭：只有用户显式开启后才允许在“AI 帮检查”中发送截图。 */
  enabled: boolean;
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

export interface AiVisionRuntimeConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  provider: string;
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
/** 1×1 透明 PNG：视觉连接测试只验证“是否接受图像输入”，不发送任何用户截图。 */
const VISION_TEST_IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/mA8AAAAASUVORK5CYII=';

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
      vision: this.storedVision(ai.vision),
    };
  }

  private storedVision(raw: Partial<StoredVision> | undefined): StoredVision {
    const vision = raw && typeof raw === 'object' ? raw : {};
    return {
      baseUrl: typeof vision.baseUrl === 'string' ? vision.baseUrl : '',
      model: typeof vision.model === 'string' ? vision.model : '',
      enabled: vision.enabled === true,
      apiKeyEnc: typeof vision.apiKeyEnc === 'string' && vision.apiKeyEnc ? vision.apiKeyEnc : undefined,
      lastTest:
        vision.lastTest && typeof vision.lastTest === 'object' && typeof vision.lastTest.ok === 'boolean'
          ? vision.lastTest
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
      visionBaseUrl: data.vision?.baseUrl ?? '',
      visionModel: data.vision?.model ?? '',
      visionEnabled: data.vision?.enabled === true,
      hasVisionKey: Boolean(data.vision?.apiKeyEnc),
      visionKeyAvailable: this.encryptionAvailable(),
      visionLastTest: data.vision?.lastTest ?? null,
    };
  }

  update(patch: AiSettingsPatch): AiSettingsView {
    const next = this.stored();
    const vision: StoredVision = next.vision ?? { baseUrl: '', model: '', enabled: false };
    let keyChanged = false;
    let visionChanged = false;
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
    if (patch.visionBaseUrl !== undefined) {
      const raw = patch.visionBaseUrl.trim();
      if (raw) {
        const baseUrl = normalizeBaseUrl(raw);
        if (baseUrl.length > 500) throw new AppError('VALIDATION_FAILED', '视觉模型 Base URL 过长。');
        vision.baseUrl = baseUrl;
      } else {
        vision.baseUrl = '';
      }
      visionChanged = true;
    }
    if (patch.visionModel !== undefined) {
      const model = patch.visionModel.trim();
      if (model.length > 100) throw new AppError('VALIDATION_FAILED', '视觉模型名称不能超过 100 个字符。');
      vision.model = model;
      visionChanged = true;
    }
    if (patch.clearVisionKey) {
      vision.apiKeyEnc = undefined;
      visionChanged = true;
    }
    if (patch.visionEnabled !== undefined) vision.enabled = patch.visionEnabled === true;
    if (patch.visionApiKey !== undefined) {
      const key = patch.visionApiKey.trim();
      if (!key)
        throw new AppError('VALIDATION_FAILED', '视觉模型 API Key 不能为空；如需移除请点击“清除 Key”。');
      if (key.length > 500) throw new AppError('VALIDATION_FAILED', '视觉模型 API Key 过长。');
      if (!this.encryptionAvailable()) {
        throw new AppError('STORAGE_ENCRYPTION_UNAVAILABLE', '当前系统暂不支持安全存储，无法保存 API Key。');
      }
      let encrypted: string;
      try {
        encrypted = safeStorage.encryptString(key).toString('base64');
      } catch {
        throw new AppError('STORAGE_ENCRYPTION_UNAVAILABLE', '视觉模型 API Key 加密失败，未保存。');
      }
      if (encrypted !== vision.apiKeyEnc) visionChanged = true;
      vision.apiKeyEnc = encrypted;
    }
    if (visionChanged) vision.lastTest = null;
    next.vision = vision;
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

  /** 视觉模型独立配置：Base URL、模型名与 Key 都填写了才算可用。 */
  getVisionRuntimeConfig(): AiVisionRuntimeConfig | null {
    const vision = this.stored().vision;
    if (!vision?.enabled) return null;
    if (!vision?.apiKeyEnc || !vision.baseUrl || !vision.model) return null;
    if (!this.encryptionAvailable()) return null;
    try {
      const apiKey = safeStorage.decryptString(Buffer.from(vision.apiKeyEnc, 'base64'));
      if (!apiKey) return null;
      return {
        baseUrl: vision.baseUrl,
        model: vision.model,
        apiKey,
        provider: providerOf(vision.baseUrl),
      };
    } catch {
      return null;
    }
  }

  /** 未配置/不可用时返回 null，由检查服务把图文核对标记为“未检查”，不影响文本检查。 */
  visionUnavailableReason(): string | null {
    const vision = this.stored().vision;
    if (!vision?.enabled) {
      return '视觉模型未启用（请在“AI 助手”设置中开启“启用视觉模型”）。';
    }
    if (!vision || !vision.baseUrl || !vision.model || !vision.apiKeyEnc) {
      return '未配置视觉模型（需填写视觉模型 Base URL、模型名与 API Key）。';
    }
    if (!this.encryptionAvailable() || !this.getVisionRuntimeConfig()) {
      return '视觉模型 API Key 无法解密，请在设置中重新填写。';
    }
    return null;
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

  private requireVisionConfig(): AiVisionRuntimeConfig {
    const vision = this.stored().vision;
    if (!vision || !vision.apiKeyEnc) {
      throw new AppError('AI_NOT_CONFIGURED', '请先配置视觉模型并保存 API Key，再测试视觉连接。');
    }
    if (!vision.baseUrl || !vision.model) {
      throw new AppError('AI_NOT_CONFIGURED', '请先填写视觉模型的 Base URL 与模型名称。');
    }
    if (!this.encryptionAvailable()) {
      throw new AppError('STORAGE_ENCRYPTION_UNAVAILABLE', '无法读取已保存的视觉模型 API Key，请重新填写。');
    }
    let apiKey: string;
    try {
      apiKey = safeStorage.decryptString(Buffer.from(vision.apiKeyEnc, 'base64'));
    } catch {
      throw new AppError('STORAGE_ENCRYPTION_UNAVAILABLE', '无法解密已保存的视觉模型 API Key，请重新填写。');
    }
    return { baseUrl: vision.baseUrl, model: vision.model, apiKey, provider: providerOf(vision.baseUrl) };
  }

  /** 视觉连接测试会发送一张 1×1 测试图（不包含任何用户截图），用来确认接口确实接受图像输入。 */
  async testVisionConnection(): Promise<AiSettingsView> {
    const config = this.requireVisionConfig();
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
        { timeoutMs: 30_000, maxRetries: 0, maxTokens: 30, temperature: 0 },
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
            message: `视觉连接成功（${Date.now() - startedAt} ms），模型 ${config.model} 接受图像输入。`,
            at: this.now(),
          }
        : {
            ok: false,
            message: '接口已连通，但模型没有按约定返回 JSON；请确认该模型支持图像输入与 JSON 输出。',
            at: this.now(),
          };
    } catch (error) {
      const message = error instanceof AppError ? error.message : '视觉连接失败，请检查网络与接口地址。';
      lastTest = { ok: false, message, at: this.now() };
    }
    const next = this.stored();
    next.vision = { ...(next.vision ?? { baseUrl: '', model: '', enabled: false }), lastTest };
    this.save(next);
    return this.getView();
  }
}
