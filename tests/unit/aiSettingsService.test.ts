import { describe, expect, it, vi } from 'vitest';
import type { BuiltinAiConfig } from '../../src/shared/builtinAi';
import type { AppSettings, SettingsStore } from '../../src/main/settings';
import type { AiClient } from '../../src/main/services/ai/aiClient';
import { AiSettingsService } from '../../src/main/services/ai/aiSettingsService';

const builtin: BuiltinAiConfig = {
  baseUrl: 'https://relay.example.test/v1',
  appToken: 'local-test-app-token-1234567890',
  model: 'deepseek-flash',
  visionModel: 'deepseek-vl',
};

function fakeStore(initialExtra: Record<string, unknown> = {}): SettingsStore {
  let settings = { hotkeys: {}, extra: { ...initialExtra } } as unknown as AppSettings;
  return {
    get: () => settings,
    update: (patch: Partial<AppSettings>) => {
      settings = {
        ...settings,
        ...patch,
        extra: { ...settings.extra, ...(patch.extra ?? {}) },
      };
      return settings;
    },
  } as unknown as SettingsStore;
}

function service(
  store = fakeStore(),
  complete: (config: { apiKey: string; model: string }, ...rest: unknown[]) => Promise<string> = async () =>
    '{"ok":true}',
  config: BuiltinAiConfig = builtin,
): AiSettingsService {
  return new AiSettingsService(
    store,
    { complete } as unknown as AiClient,
    () => 1_700_000_000_000,
    () => config,
  );
}

describe('内置 AI 设置（客户端不保存厂商 Key）', () => {
  it('从内置配置派生视图，并清除旧版设置里遗留的用户 Key 字段', () => {
    const store = fakeStore({
      ai: { enabled: true, apiKeyEnc: 'legacy-encrypted-user-key', oldBaseUrl: 'https://api.deepseek.com' },
    });
    const settings = service(store);
    const view = settings.getView();
    expect(view.ready).toBe(true);
    expect(view.baseUrl).toBe(builtin.baseUrl);
    expect(view.model).toBe('deepseek-flash');
    expect(view.hasKey).toBe(true);
    expect(JSON.stringify(view)).not.toContain(builtin.appToken);
    expect(JSON.stringify(view)).not.toContain('legacy');

    settings.update({ visionEnabled: true });
    const stored = (store.get().extra as { ai?: Record<string, unknown> }).ai ?? {};
    expect(stored.apiKeyEnc).toBeUndefined();
    expect(stored.oldBaseUrl).toBeUndefined();
    expect(stored.visionEnabled).toBe(true);
  });

  it('运行时使用内置中转口令与模型，关闭时拒绝返回配置', () => {
    const settings = service();
    const runtime = settings.requireConfig();
    expect(runtime.apiKey).toBe(builtin.appToken);
    expect(runtime.baseUrl).toBe(builtin.baseUrl);
    expect(runtime.provider).toBe('windowrecipe-relay');

    settings.update({ enabled: false });
    expect(settings.getRuntimeConfig()).toBeNull();
    expect(() => settings.requireConfig()).toThrow(/已.*关闭/);
    expect(settings.getRuntimeConfig(false)?.model).toBe('deepseek-flash');
  });

  it('截图理解需同时开启 AI 与视觉理解开关，关闭开关会清空视觉测试记录', async () => {
    const settings = service();
    expect(settings.getVisionRuntimeConfig()).toBeNull();
    expect(settings.visionUnavailableReason()).toContain('未开启');
    expect(() => settings.requireConfig()).not.toThrow();

    settings.update({ visionEnabled: true });
    const vision = settings.getVisionRuntimeConfig();
    expect(vision?.model).toBe('deepseek-vl');
    expect(vision?.apiKey).toBe(builtin.appToken);
    expect(settings.visionUnavailableReason()).toBeNull();

    await settings.testVisionConnection();
    expect(settings.getView().visionLastTest?.ok).toBe(true);
    settings.update({ visionEnabled: false });
    expect(settings.getView().visionLastTest).toBeNull();
    expect(settings.getVisionRuntimeConfig()).toBeNull();

    settings.update({ enabled: false });
    expect(settings.visionUnavailableReason()).toContain('关闭');
  });

  it('测试连接成功写入 lastTest，并返回是否符合 JSON 约定', async () => {
    const complete = vi.fn(async (config: { apiKey: string; model: string }) => {
      expect(config.apiKey).toBe(builtin.appToken);
      return '{"ok":true}';
    });
    const settings = service(fakeStore(), complete);
    const view = await settings.testConnection();
    expect(view.lastTest?.ok).toBe(true);
    expect(view.lastTest?.message).toContain('deepseek-flash');
    expect(complete).toHaveBeenCalledTimes(1);
    // 握手也要给带推理过程的模型留足 token，避免 JSON 被截断而误报失败。
    const options = (complete.mock.calls[0] as unknown as [unknown, unknown, { maxTokens?: number }])[2];
    expect(options.maxTokens).toBeGreaterThanOrEqual(512);
  });

  it('测试连接收到非约定响应时只记录失败，不抛出异常', async () => {
    const complete = vi.fn(async () => '{"ok":false}');
    const view = await service(fakeStore(), complete).testConnection();
    expect(view.lastTest?.ok).toBe(false);
    expect(view.lastTest?.message).toContain('不符合预期');
  });

  it('未内置配置时明确降级为本地模板，不发出任何模型请求', async () => {
    const complete = vi.fn(async (config: { apiKey: string; model: string }) => {
      expect(config.apiKey).toBe(builtin.appToken);
      return '{"ok":true}';
    });
    const settings = service(fakeStore(), complete, {
      baseUrl: '',
      appToken: '',
      model: '',
      visionModel: '',
    });
    const view = settings.getView();
    expect(view.ready).toBe(false);
    expect(view.hasKey).toBe(false);
    expect(view.baseUrl).toBe('');
    expect(view.reason).toContain('本地模板');
    expect(settings.getRuntimeConfig(false)).toBeNull();
    expect(() => settings.requireConfig()).toThrow(/本地模板|未内置/);
    const tested = await settings.testConnection();
    expect(tested.lastTest?.ok).toBe(false);
    expect(complete).not.toHaveBeenCalled();
  });
});
