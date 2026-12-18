import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  Bot,
  CheckCircle2,
  Eraser,
  HardDrive,
  Info,
  KeyRound,
  Keyboard,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import type { HotkeyAction } from '@shared/constants';
import type { AiRunRecord, AiSettingsPatch, AiSettingsView, AppInfo, HotkeysView } from '@shared/types';
import { api, errorText, unwrap } from '../api';
import { ErrorBanner, LoadingBlock, NoticeBanner, Spinner } from './Bits';

const ACTION_ICONS: Record<HotkeyAction, ReactNode> = {
  start: <Play size={17} aria-hidden="true" />,
  stop: <Square size={15} aria-hidden="true" />,
  pause: <Pause size={17} aria-hidden="true" />,
};

const AI_KIND_LABELS: Record<AiRunRecord['kind'], string> = {
  draft: '初稿',
  cover: '封面',
  review: '帮检查',
  organize: '整理建议',
  deep_draft: '深度成稿',
};

const AI_STATUS_LABELS: Record<AiRunRecord['status'], string> = {
  running: '进行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

function formatWhen(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SettingsPage({ mode = 'settings' }: { mode?: 'settings' | 'ai' }): ReactNode {
  const [view, setView] = useState<HotkeysView | null>(null);
  const [drafts, setDrafts] = useState<Record<HotkeyAction, string>>({
    start: '',
    stop: '',
    pause: '',
  });
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info' | 'warn'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const isAi = mode === 'ai';

  const [ai, setAi] = useState<AiSettingsView | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState<string | null>(null);
  const [aiForm, setAiForm] = useState({ baseUrl: '', model: '', apiKey: '' });
  const [visionForm, setVisionForm] = useState({ baseUrl: '', model: '', apiKey: '' });
  const [aiRuns, setAiRuns] = useState<AiRunRecord[] | null>(null);
  const [confirmClearKey, setConfirmClearKey] = useState(false);
  const [confirmClearVisionKey, setConfirmClearVisionKey] = useState(false);

  const applyView = (next: HotkeysView): void => {
    setView(next);
    setDrafts({
      start:
        next.items.find((item) => item.action === 'start')?.accelerator ?? next.defaultAccelerators.start,
      stop: next.items.find((item) => item.action === 'stop')?.accelerator ?? next.defaultAccelerators.stop,
      pause:
        next.items.find((item) => item.action === 'pause')?.accelerator ?? next.defaultAccelerators.pause,
    });
  };

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const next = await unwrap(api.hotkeys.get());
        if (alive) applyView(next);
      } catch (err) {
        if (alive) setError(errorText(err, '快捷键设置加载失败。'));
      }
      try {
        const appInfo = await unwrap(api.app.info());
        if (alive) setInfo(appInfo);
      } catch {
        /* 应用信息只用于展示，失败不阻塞设置页 */
      }
    })();
    const off = api.hotkeys.onStateChange((next) => {
      if (alive) applyView(next);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const view = await unwrap(api.ai.settings());
        if (alive) applyAiView(view);
      } catch (err) {
        if (alive) setAiError(errorText(err, 'AI 设置加载失败。'));
      }
      try {
        const runs = await unwrap(api.ai.runs());
        if (alive) setAiRuns(runs);
      } catch {
        /* 运行记录只用于展示，失败不阻塞设置页 */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const applyAiView = (next: AiSettingsView, keepKeyDraft = false): void => {
    setAi(next);
    setAiForm((current) => ({
      baseUrl: next.baseUrl,
      model: next.model,
      apiKey: keepKeyDraft ? current.apiKey : '',
    }));
    setVisionForm((current) => ({
      baseUrl: next.visionBaseUrl,
      model: next.visionModel,
      apiKey: keepKeyDraft ? current.apiKey : '',
    }));
  };

  const refreshRuns = async (): Promise<void> => {
    try {
      setAiRuns(await unwrap(api.ai.runs()));
    } catch (err) {
      setAiError(errorText(err, 'AI 运行记录加载失败。'));
    }
  };

  const saveAiForm = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (aiBusy) return;
    const baseUrl = aiForm.baseUrl.trim();
    const model = aiForm.model.trim();
    if (!baseUrl) {
      setAiError('接口地址（Base URL）不能为空，例如 https://api.deepseek.com。');
      return;
    }
    if (!model) {
      setAiError('模型名称不能为空。');
      return;
    }
    setAiBusy('save');
    setAiError(null);
    setNotice(null);
    try {
      const patch: AiSettingsPatch = { baseUrl, model };
      if (aiForm.apiKey.trim()) patch.apiKey = aiForm.apiKey.trim();
      const next = await unwrap(api.ai.updateSettings(patch));
      applyAiView(next);
      setNotice({
        tone: 'success',
        text: next.hasKey
          ? 'AI 设置已保存。API Key 已由系统安全存储加密保存，界面不会回显明文。'
          : '接口地址与模型已保存；尚未配置 API Key，AI 初稿暂不可用，本地模板仍然有效。',
      });
    } catch (err) {
      setAiError(errorText(err, '保存 AI 设置失败。'));
    } finally {
      setAiBusy(null);
    }
  };

  const patchAi = async (patch: AiSettingsPatch, okMessage: string): Promise<void> => {
    if (aiBusy) return;
    setAiBusy('toggle');
    setAiError(null);
    setNotice(null);
    try {
      const next = await unwrap(api.ai.updateSettings(patch));
      applyAiView(next, true);
      setNotice({ tone: 'success', text: okMessage });
    } catch (err) {
      setAiError(errorText(err, '更新 AI 设置失败。'));
    } finally {
      setAiBusy(null);
    }
  };

  const testAiConnection = async (): Promise<void> => {
    if (aiBusy) return;
    setAiBusy('test');
    setAiError(null);
    setNotice(null);
    try {
      const next = await unwrap(api.ai.testConnection());
      applyAiView(next, true);
      if (next.lastTest) {
        setNotice({
          tone: next.lastTest.ok ? 'success' : 'warn',
          text: next.lastTest.message,
        });
      }
    } catch (err) {
      setAiError(errorText(err, '连接测试失败。'));
    } finally {
      setAiBusy(null);
    }
  };

  const clearAiKey = async (): Promise<void> => {
    if (aiBusy) return;
    setAiBusy('clear');
    setAiError(null);
    setNotice(null);
    try {
      const next = await unwrap(api.ai.updateSettings({ clearKey: true }));
      applyAiView(next);
      setConfirmClearKey(false);
      setNotice({
        tone: 'info',
        text: 'API Key 已清除。需要重新填写 Key 才能生成 AI 初稿；本地模板不受影响。',
      });
    } catch (err) {
      setAiError(errorText(err, '清除 API Key 失败。'));
    } finally {
      setAiBusy(null);
    }
  };

  const saveVisionForm = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (aiBusy) return;
    const visionBaseUrl = visionForm.baseUrl.trim();
    const visionModel = visionForm.model.trim();
    if (!visionBaseUrl || !visionModel) {
      setAiError('保存视觉模型需要同时填写 Base URL 与模型名称。');
      return;
    }
    setAiBusy('save-vision');
    setAiError(null);
    setNotice(null);
    try {
      const patch: AiSettingsPatch = { visionBaseUrl, visionModel };
      if (visionForm.apiKey.trim()) patch.visionApiKey = visionForm.apiKey.trim();
      const next = await unwrap(api.ai.updateSettings(patch));
      applyAiView(next);
      setNotice({
        tone: 'success',
        text: next.hasVisionKey
          ? '视觉模型已保存；只有你在“AI 帮检查”中勾选允许发送截图后，才会把当前范围的截图发给视觉模型。'
          : '视觉模型地址与名称已保存；尚未配置 API Key，图文一致性检查暂不可用。',
      });
    } catch (err) {
      setAiError(errorText(err, '保存视觉模型设置失败。'));
    } finally {
      setAiBusy(null);
    }
  };

  const testVisionConnection = async (): Promise<void> => {
    if (aiBusy) return;
    setAiBusy('test-vision');
    setAiError(null);
    setNotice(null);
    try {
      const next = await unwrap(api.ai.testVisionConnection());
      applyAiView(next, true);
      if (next.visionLastTest) {
        setNotice({
          tone: next.visionLastTest.ok ? 'success' : 'warn',
          text: next.visionLastTest.message,
        });
      }
    } catch (err) {
      setAiError(errorText(err, '视觉连接测试失败。'));
    } finally {
      setAiBusy(null);
    }
  };

  const clearVisionKey = async (): Promise<void> => {
    if (aiBusy) return;
    setAiBusy('clear-vision');
    setAiError(null);
    setNotice(null);
    try {
      const next = await unwrap(api.ai.updateSettings({ clearVisionKey: true }));
      applyAiView(next);
      setConfirmClearVisionKey(false);
      setNotice({ tone: 'info', text: '视觉模型 API Key 已清除；图文一致性检查将提示未配置视觉模型。' });
    } catch (err) {
      setAiError(errorText(err, '清除视觉模型 API Key 失败。'));
    } finally {
      setAiBusy(null);
    }
  };

  const register = async (action: HotkeyAction, accelerator: string): Promise<void> => {
    const value = accelerator.trim();
    if (!value) {
      setError('快捷键不能为空，例如 Control+Alt+R。');
      return;
    }
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      const next = await unwrap(api.hotkeys.tryRegister(action, value));
      applyView(next);
      setNotice({ tone: 'success', text: `快捷键已更新为 ${value}，立即生效。` });
    } catch (err) {
      setError(errorText(err, '快捷键设置失败。'));
    } finally {
      setBusy(null);
    }
  };

  const retry = async (): Promise<void> => {
    setBusy('retry');
    setError(null);
    try {
      const next = await unwrap(api.hotkeys.retry());
      applyView(next);
      setNotice({ tone: 'success', text: '已重新尝试注册全部快捷键。' });
    } catch (err) {
      setError(errorText(err, '重试注册失败。'));
    } finally {
      setBusy(null);
    }
  };

  const resetAll = async (): Promise<void> => {
    if (!view) return;
    setBusy('reset');
    setError(null);
    setNotice(null);
    try {
      let latest = view;
      for (const action of ['start', 'stop', 'pause'] as HotkeyAction[]) {
        const fallback = view.defaultAccelerators[action];
        const current = latest.items.find((item) => item.action === action)?.accelerator;
        if (current === fallback) continue;
        latest = await unwrap(api.hotkeys.tryRegister(action, fallback));
      }
      applyView(latest);
      setNotice({ tone: 'success', text: '已恢复默认快捷键。' });
    } catch (err) {
      setError(errorText(err, '恢复默认快捷键失败。'));
      try {
        applyView(await unwrap(api.hotkeys.get()));
      } catch {
        /* 保持原界面状态 */
      }
    } finally {
      setBusy(null);
    }
  };

  if (!view) {
    return (
      <section className="settings-page">
        {error ? <ErrorBanner message={error} /> : <LoadingBlock label="正在读取快捷键设置…" />}
      </section>
    );
  }

  const anyFailed = view.items.some((item) => !item.registered);

  return (
    <section className="settings-page">
      <div className="hero">
        <div className="hero-copy">
          <div className="eyebrow">
            {isAi ? <Sparkles size={14} aria-hidden="true" /> : <Keyboard size={14} aria-hidden="true" />}
            {isAi ? 'AI 助手' : '设置'}
          </div>
          <h1>{isAi ? '让 AI 草稿可控可用' : '让录制随手可用'}</h1>
          <p>
            {isAi
              ? 'AI 只负责改写步骤标题与描述；失败、超时或输出不合格时保留本地模板，人工编辑与已确认步骤不会被批量覆盖。Key 由主进程加密保存，界面不回显明文。'
              : '全局快捷键在应用最小化到托盘时同样有效。修改会立即生效；如果组合已被其他程序占用，原快捷键保持不变。'}
          </p>
        </div>
      </div>

      {notice ? (
        <NoticeBanner tone={notice.tone} onClose={() => setNotice(null)}>
          {notice.text}
        </NoticeBanner>
      ) : null}
      {!isAi && error ? <ErrorBanner message={error} /> : null}
      {isAi && aiError ? <ErrorBanner message={aiError} /> : null}

      {!isAi ? (
        <div className="settings-grid">
          <div className="card hotkeys-card">
            <div className="card-head">
              <div>
                <h2>全局快捷键</h2>
                <p>格式示例：Control+Alt+R、Control+Shift+F9。使用字母或功能键均可。</p>
              </div>
              <div className="card-head-actions">
                <button
                  type="button"
                  className="btn ghost small"
                  disabled={busy !== null}
                  onClick={() => void retry()}
                >
                  {busy === 'retry' ? <Spinner size={14} /> : <RefreshCw size={14} aria-hidden="true" />}
                  重试注册
                </button>
                <button
                  type="button"
                  className="btn ghost small"
                  disabled={busy !== null}
                  onClick={() => void resetAll()}
                >
                  {busy === 'reset' ? <Spinner size={14} /> : <RotateCcw size={14} aria-hidden="true" />}
                  恢复默认
                </button>
              </div>
            </div>

            {anyFailed ? (
              <div className="inline-warning">
                <Info size={16} aria-hidden="true" />
                有快捷键未能注册：可能被其他程序占用，或与系统快捷键冲突。请换一个组合，或关闭占用它的程序后点击“重试注册”。
              </div>
            ) : null}

            <div className="hotkey-rows">
              {view.items.map((item) => (
                <div className="hotkey-row" key={item.action}>
                  <div className="hotkey-label">
                    <span className="hotkey-icon">{ACTION_ICONS[item.action]}</span>
                    <div>
                      <strong>{item.label}</strong>
                      <span className={item.registered ? 'hotkey-ok' : 'hotkey-bad'}>
                        {item.registered ? (
                          <>
                            <CheckCircle2 size={13} aria-hidden="true" />
                            已注册，当前生效
                          </>
                        ) : (
                          '未注册，暂不可用'
                        )}
                      </span>
                    </div>
                  </div>
                  <div className="hotkey-edit">
                    <input
                      className="mono"
                      value={drafts[item.action]}
                      aria-label={`${item.label}快捷键`}
                      spellCheck={false}
                      disabled={busy !== null}
                      onChange={(event) =>
                        setDrafts((current) => ({ ...current, [item.action]: event.target.value }))
                      }
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void register(item.action, drafts[item.action]);
                      }}
                    />
                    <button
                      type="button"
                      className="btn primary small"
                      disabled={busy !== null || drafts[item.action].trim() === item.accelerator}
                      onClick={() => void register(item.action, drafts[item.action])}
                    >
                      {busy === item.action ? <Spinner size={14} /> : null}
                      应用
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <p className="card-foot-note">
              暂停快捷键按一次暂停、再按一次继续；开始快捷键只在待机时生效，停止快捷键只在录制或暂停时生效。
            </p>
          </div>

          <div className="settings-side">
            <div className="card side-card">
              <h3>录制时会发生什么</h3>
              <ol className="how-list">
                <li>
                  <b>1. 开始录制</b>
                  <span>主窗口自动隐藏，屏幕底部出现录制控制条；控制条不会进入截图。</span>
                </li>
                <li>
                  <b>2. 正常操作</b>
                  <span>左键点击触发截图；同一位置快速连点会合并为一个步骤；键盘输入按输入段聚合。</span>
                </li>
                <li>
                  <b>3. 停止并生成草稿</b>
                  <span>会话保存后主窗口重新出现，并自动打开刚生成的教程。</span>
                </li>
              </ol>
            </div>

            <div className="card side-card">
              <h3>
                <HardDrive size={16} aria-hidden="true" />
                数据与隐私
              </h3>
              <p>
                截图、教程数据库与记录都保存在本机；只有你在“AI
                帮检查”中显式勾选授权且配置了视觉模型时，才会把检查范围内的步骤截图（已烘焙标注/马赛克）发送给视觉模型。修改快捷键不会被记录成步骤，录制控制条也不会出现在截图中。
              </p>
              {info ? (
                <>
                  <span className="side-label">数据目录</span>
                  <code className="path-code">{info.dataDir}</code>
                  <div className="side-meta">
                    <span>{info.name}</span>
                    <span>v{info.version}</span>
                    <span>{info.isPackaged ? '安装版' : '开发版'}</span>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <div className="ai-settings-grid">
          <div className="ai-settings-main">
            <div className="card ai-card">
              <div className="card-head">
                <div>
                  <h2>AI 助手与 API Key</h2>
                  <p>
                    兼容 OpenAI Chat Completions 的接口。填写后点击“保存设置”；Key 只写入主进程，不会回显。
                  </p>
                </div>
                <span className={`ai-status-pill ${ai?.hasKey && ai?.enabled ? 'on' : 'off'}`}>
                  {ai?.hasKey ? (ai.enabled ? '已配置 · 已启用' : '已配置 · 已关闭') : '未配置 Key'}
                </span>
              </div>
              {!ai ? (
                aiError ? null : (
                  <LoadingBlock label="正在读取 AI 设置…" />
                )
              ) : (
                <form className="ai-form" onSubmit={(event) => void saveAiForm(event)}>
                  {!ai.keyAvailable ? (
                    <div className="inline-warning">
                      <Info size={16} aria-hidden="true" />
                      当前系统暂不支持安全存储（safeStorage），无法保存或读取 API Key。AI
                      初稿不可用，本地模板与编辑功能不受影响。
                    </div>
                  ) : null}
                  <div className="ai-two-col">
                    <label className="field">
                      <span>接口地址 Base URL</span>
                      <input
                        value={aiForm.baseUrl}
                        aria-label="AI 接口地址"
                        placeholder="https://api.deepseek.com"
                        spellCheck={false}
                        disabled={aiBusy !== null}
                        onChange={(event) =>
                          setAiForm((current) => ({ ...current, baseUrl: event.target.value }))
                        }
                      />
                      <small>只填写到域名或版本前缀，程序会自动拼上 /chat/completions。</small>
                    </label>
                    <label className="field">
                      <span>模型名称</span>
                      <input
                        value={aiForm.model}
                        aria-label="AI 模型名称"
                        placeholder="deepseek-chat"
                        spellCheck={false}
                        disabled={aiBusy !== null}
                        onChange={(event) =>
                          setAiForm((current) => ({ ...current, model: event.target.value }))
                        }
                      />
                      <small>需支持 Chat Completions 与 JSON 输出。</small>
                    </label>
                  </div>
                  <label className="field">
                    <span className="ai-key-label">
                      <KeyRound size={13} aria-hidden="true" />
                      API Key
                      <em className={`key-state ${ai.hasKey ? 'saved' : ''}`}>
                        {ai.hasKey ? '已保存（加密）' : '未配置'}
                      </em>
                    </span>
                    <input
                      type="password"
                      autoComplete="new-password"
                      name="windowrecipe-ai-key"
                      aria-label="AI API Key"
                      value={aiForm.apiKey}
                      placeholder={
                        ai.hasKey ? '已保存。留空表示不修改；输入新 Key 可替换' : '粘贴 API Key（只写不回显）'
                      }
                      disabled={aiBusy !== null || !ai.keyAvailable}
                      onChange={(event) =>
                        setAiForm((current) => ({ ...current, apiKey: event.target.value }))
                      }
                    />
                    <small>
                      保存后输入框立即清空；设置接口只返回 hasKey，不返回 Key 内容。Key 仅由主进程在调用 AI
                      时解密。
                    </small>
                  </label>
                  <div className="ai-form-actions">
                    <button type="submit" className="btn primary small" disabled={aiBusy !== null}>
                      {aiBusy === 'save' ? <Spinner size={14} /> : <Save size={14} aria-hidden="true" />}
                      保存设置
                    </button>
                    <button
                      type="button"
                      className="btn ghost small"
                      disabled={aiBusy !== null || !ai.hasKey}
                      onClick={() => void testAiConnection()}
                    >
                      {aiBusy === 'test' ? <Spinner size={14} /> : <RefreshCw size={14} aria-hidden="true" />}
                      测试连接
                    </button>
                    {ai.hasKey ? (
                      confirmClearKey ? (
                        <>
                          <button
                            type="button"
                            className="btn danger small"
                            disabled={aiBusy !== null}
                            onClick={() => void clearAiKey()}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            确认清除 Key
                          </button>
                          <button
                            type="button"
                            className="btn ghost small"
                            disabled={aiBusy !== null}
                            onClick={() => setConfirmClearKey(false)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn danger-ghost small"
                          disabled={aiBusy !== null}
                          onClick={() => setConfirmClearKey(true)}
                        >
                          <Eraser size={14} aria-hidden="true" />
                          清除 Key
                        </button>
                      )
                    ) : null}
                  </div>
                  {ai.lastTest ? (
                    <div className={`ai-test-result ${ai.lastTest.ok ? 'ok' : 'bad'}`} role="status">
                      {ai.lastTest.ok ? (
                        <CheckCircle2 size={15} aria-hidden="true" />
                      ) : (
                        <Info size={15} aria-hidden="true" />
                      )}
                      <span>{ai.lastTest.message}</span>
                      <span className="muted small">{formatWhen(ai.lastTest.at)}</span>
                    </div>
                  ) : (
                    <p className="muted small">
                      保存 Key 后可点击“测试连接”；测试只发送一句握手文本，不包含教程内容。
                    </p>
                  )}

                  <div className="ai-toggles" role="group" aria-label="AI 开关">
                    <label className="ai-toggle">
                      <input
                        type="checkbox"
                        checked={ai.enabled}
                        disabled={aiBusy !== null}
                        onChange={(event) =>
                          void patchAi(
                            { enabled: event.target.checked },
                            event.target.checked
                              ? 'AI 助手已启用。'
                              : 'AI 助手已关闭：将保留本地模板，不再发起 AI 请求。',
                          )
                        }
                      />
                      <span>
                        <strong>启用 AI 助手</strong>
                        <small>关闭后不会发起任何 AI 请求；教程仍可全程人工编辑与确认。</small>
                      </span>
                    </label>
                    <label className="ai-toggle">
                      <input
                        type="checkbox"
                        checked={ai.autoDraft}
                        disabled={aiBusy !== null || !ai.enabled}
                        onChange={(event) =>
                          void patchAi(
                            { autoDraft: event.target.checked },
                            event.target.checked
                              ? '停止录制后将自动在后台生成 AI 初稿。'
                              : '停止录制后不再自动生成，可在编辑器里手动点击“生成 AI 初稿”。',
                          )
                        }
                      />
                      <span>
                        <strong>录制结束后自动生成 AI 初稿</strong>
                        <small>
                          编辑器会立即打开并显示本地模板；AI 在后台运行，不阻塞编辑。需要先保存 API Key 并启用
                          AI。
                        </small>
                      </span>
                    </label>
                    <label className="ai-toggle">
                      <input
                        type="checkbox"
                        checked={ai.sendWindowTitle}
                        disabled={aiBusy !== null}
                        onChange={(event) =>
                          void patchAi(
                            { sendWindowTitle: event.target.checked },
                            event.target.checked ? 'AI 请求将包含窗口标题。' : 'AI 请求不再包含窗口标题。',
                          )
                        }
                      />
                      <span>
                        <strong>向 AI 发送窗口标题</strong>
                        <small>
                          默认关闭；开启后请求会多带窗口标题文本，可能含路径或文档名，请自行评估隐私。
                        </small>
                      </span>
                    </label>
                  </div>
                </form>
              )}
            </div>

            <div className="card ai-card">
              <div className="card-head">
                <div>
                  <h2>视觉模型（用于图文检查与深度成稿）</h2>
                  <p>
                    必须支持图像输入的 OpenAI 兼容模型（如 gpt-4o、qwen-vl-plus、glm-4v 等同类模型）。 用于“AI
                    帮检查”的图文核对与“AI 深度成稿”的截图观察；每次使用前都需单独勾选同意。
                  </p>
                </div>
                <span
                  className={`ai-status-pill ${
                    ai?.visionEnabled && ai?.hasVisionKey && ai?.visionBaseUrl && ai?.visionModel
                      ? 'on'
                      : 'off'
                  }`}
                >
                  {ai?.visionEnabled && ai?.hasVisionKey && ai?.visionBaseUrl && ai?.visionModel
                    ? '视觉模型已启用'
                    : ai?.hasVisionKey && ai?.visionBaseUrl && ai?.visionModel
                      ? '已配置，未启用'
                      : '视觉模型未配置'}
                </span>
              </div>
              {ai ? (
                <form className="ai-form" onSubmit={(event) => void saveVisionForm(event)}>
                  <label className="ai-toggle">
                    <input
                      type="checkbox"
                      checked={ai.visionEnabled}
                      disabled={aiBusy !== null}
                      onChange={(event) =>
                        void patchAi(
                          { visionEnabled: event.target.checked },
                          event.target.checked
                            ? '视觉模型已启用：AI 帮检查与 AI 深度成稿在每次勾选同意后，可发送相应范围的截图。'
                            : '视觉模型已关闭：AI 帮检查与深度成稿只使用文字，不会发送任何截图。',
                        )
                      }
                    />
                    <span>
                      <strong>启用视觉模型（用于图文检查与深度成稿）</strong>
                      <small>
                        默认关闭。开启后，“AI 帮检查”与“AI
                        深度成稿”仍需每次勾选同意，才会发送当前范围的截图；关闭时只使用文字，并明确显示“未进行图文核对”。
                      </small>
                    </span>
                  </label>
                  <div className="ai-two-col">
                    <label className="field">
                      <span>视觉模型 Base URL</span>
                      <input
                        value={visionForm.baseUrl}
                        aria-label="视觉模型 Base URL"
                        placeholder="例如 https://api.openai.com/v1"
                        spellCheck={false}
                        disabled={aiBusy !== null}
                        onChange={(event) =>
                          setVisionForm((current) => ({ ...current, baseUrl: event.target.value }))
                        }
                      />
                      <small>与文本模型可以不同；程序会自动拼上 /chat/completions。</small>
                    </label>
                    <label className="field">
                      <span>视觉模型名称</span>
                      <input
                        value={visionForm.model}
                        aria-label="视觉模型名称"
                        placeholder="例如 gpt-4o / qwen-vl-plus"
                        spellCheck={false}
                        disabled={aiBusy !== null}
                        onChange={(event) =>
                          setVisionForm((current) => ({ ...current, model: event.target.value }))
                        }
                      />
                      <small>需要支持 image_url 图像输入与 JSON 输出。</small>
                    </label>
                  </div>
                  <label className="field">
                    <span className="ai-key-label">
                      <KeyRound size={13} aria-hidden="true" />
                      视觉模型 API Key
                      <em className={`key-state ${ai.hasVisionKey ? 'saved' : ''}`}>
                        {ai.hasVisionKey ? '已保存（加密）' : '未配置'}
                      </em>
                    </span>
                    <input
                      type="password"
                      autoComplete="new-password"
                      name="windowrecipe-vision-key"
                      aria-label="视觉模型 API Key"
                      value={visionForm.apiKey}
                      placeholder={
                        ai.hasVisionKey
                          ? '已保存。留空表示不修改；输入新 Key 可替换'
                          : '粘贴视觉模型 API Key（只写不回显）'
                      }
                      disabled={aiBusy !== null || !ai.visionKeyAvailable}
                      onChange={(event) =>
                        setVisionForm((current) => ({ ...current, apiKey: event.target.value }))
                      }
                    />
                    <small>
                      与文本模型 Key 分开加密保存。未配置时，AI
                      帮检查仍会完成文字检查，但会明确显示“未进行图文核对”。
                    </small>
                  </label>
                  <div className="ai-form-actions">
                    <button type="submit" className="btn primary small" disabled={aiBusy !== null}>
                      {aiBusy === 'save-vision' ? (
                        <Spinner size={14} />
                      ) : (
                        <Save size={14} aria-hidden="true" />
                      )}
                      保存视觉模型
                    </button>
                    <button
                      type="button"
                      className="btn ghost small"
                      disabled={aiBusy !== null || !ai.hasVisionKey || !ai.visionBaseUrl || !ai.visionModel}
                      onClick={() => void testVisionConnection()}
                    >
                      {aiBusy === 'test-vision' ? (
                        <Spinner size={14} />
                      ) : (
                        <RefreshCw size={14} aria-hidden="true" />
                      )}
                      测试视觉连接
                    </button>
                    {ai.hasVisionKey ? (
                      confirmClearVisionKey ? (
                        <>
                          <button
                            type="button"
                            className="btn danger small"
                            disabled={aiBusy !== null}
                            onClick={() => void clearVisionKey()}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            确认清除视觉 Key
                          </button>
                          <button
                            type="button"
                            className="btn ghost small"
                            disabled={aiBusy !== null}
                            onClick={() => setConfirmClearVisionKey(false)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn danger-ghost small"
                          disabled={aiBusy !== null}
                          onClick={() => setConfirmClearVisionKey(true)}
                        >
                          <Eraser size={14} aria-hidden="true" />
                          清除视觉 Key
                        </button>
                      )
                    ) : null}
                  </div>
                  {ai.visionLastTest ? (
                    <div className={`ai-test-result ${ai.visionLastTest.ok ? 'ok' : 'bad'}`} role="status">
                      {ai.visionLastTest.ok ? (
                        <CheckCircle2 size={15} aria-hidden="true" />
                      ) : (
                        <Info size={15} aria-hidden="true" />
                      )}
                      <span>{ai.visionLastTest.message}</span>
                      <span className="muted small">{formatWhen(ai.visionLastTest.at)}</span>
                    </div>
                  ) : (
                    <p className="muted small">
                      保存视觉 Key 后可测试连接。连接测试只发送一张 1×1 测试图，不包含任何教程截图。
                    </p>
                  )}
                </form>
              ) : aiError ? null : (
                <LoadingBlock label="正在读取视觉模型设置…" />
              )}
            </div>

            <div className="card ai-card">
              <div className="card-head">
                <div>
                  <h2>AI 运行记录</h2>
                  <p>
                    最近 20 次 AI 任务。记录只保留模型、统计与错误码，不保存 API Key、提示词原文或用户正文。
                  </p>
                </div>
                <button
                  type="button"
                  className="btn ghost small"
                  disabled={aiBusy !== null}
                  onClick={() => void refreshRuns()}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  刷新记录
                </button>
              </div>
              {aiRuns === null ? (
                <p className="muted small">正在读取运行记录…</p>
              ) : aiRuns.length === 0 ? (
                <p className="muted small">
                  还没有 AI 运行记录。配置 Key 并启用后，录制结束或点击“生成 AI 初稿”会在这里留下记录。
                </p>
              ) : (
                <div className="ai-runs-table-wrap">
                  <table className="ai-runs-table">
                    <thead>
                      <tr>
                        <th>时间</th>
                        <th>类型</th>
                        <th>状态</th>
                        <th>模型</th>
                        <th>步骤统计</th>
                        <th>耗时</th>
                        <th>错误码</th>
                      </tr>
                    </thead>
                    <tbody>
                      {aiRuns.map((run) => (
                        <tr key={run.id}>
                          <td>{formatWhen(run.createdAt)}</td>
                          <td>{AI_KIND_LABELS[run.kind]}</td>
                          <td>
                            <span className={`run-status run-${run.status}`}>
                              {AI_STATUS_LABELS[run.status]}
                            </span>
                          </td>
                          <td className="ai-run-model">{run.model}</td>
                          <td>
                            {run.requestedSteps} 申请 / {run.succeededSteps} 成功 / {run.fallbackSteps} 保留
                          </td>
                          <td>{run.latencyMs === null ? '—' : `${run.latencyMs} ms`}</td>
                          <td className="mono">{run.errorCode ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="settings-side ai-side">
            <div className="card side-card">
              <h3>
                <ShieldCheck size={16} aria-hidden="true" />
                隐私边界
              </h3>
              <p>
                初稿生成只发送去标识化的事件摘要与当前步骤文字，<strong>不发送截图</strong>。 只有在编辑器“AI
                帮检查”或“AI
                深度成稿”中显式勾选允许发送截图、且配置并启用了视觉模型时，才会把相应范围的步骤截图（经标注/马赛克烘焙后）发送给视觉模型用于图文一致性核对或截图观察；未勾选或未配置时绝不发送图片。
                窗口标题默认不发送，可在左侧开关；请求不包含其他教程内容、历史对话、本地路径或 API Key。
              </p>
              <p>
                API Key 由系统安全存储加密后保存在本机，仅主进程在调用模型时解密；界面、日志与 AI
                运行记录都不包含 Key 或原始提示词。
              </p>
            </div>
            <div className="card side-card">
              <h3>
                <Bot size={16} aria-hidden="true" />
                降级与人工优先
              </h3>
              <p>
                AI 超时（单次 20 秒，最多重试 2
                次）、网络错误、鉴权失败或输出不合格时，受影响的批次保留本地模板；编辑器已打开，可继续人工编辑与确认。
              </p>
              <p>
                AI
                批量改写只作用于仍为草稿、未被人工编辑过的纯文本步骤；人工编辑、已确认步骤与富文本格式都会被跳过。唯一会替换人工内容的入口是编辑器里显式二次确认的“重新生成本步”，旧版本会自动归档。
              </p>
              <p className="muted small">
                “本地模板 / AI 初稿 / 人工编辑”的来源标记在步骤卡片和编辑器中始终可见，不会把降级结果伪装成 AI
                输出。
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
