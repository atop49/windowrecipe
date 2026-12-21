import { useEffect, useState, type ReactNode } from 'react';
import {
  Bot,
  CheckCircle2,
  HardDrive,
  Info,
  Keyboard,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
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
  const [aiRuns, setAiRuns] = useState<AiRunRecord[] | null>(null);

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

  const applyAiView = (next: AiSettingsView): void => {
    setAi(next);
  };

  const refreshRuns = async (): Promise<void> => {
    try {
      setAiRuns(await unwrap(api.ai.runs()));
    } catch (err) {
      setAiError(errorText(err, 'AI 运行记录加载失败。'));
    }
  };

  const patchAi = async (patch: AiSettingsPatch, okMessage: string): Promise<void> => {
    if (aiBusy) return;
    setAiBusy('toggle');
    setAiError(null);
    setNotice(null);
    try {
      const next = await unwrap(api.ai.updateSettings(patch));
      applyAiView(next);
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
      applyAiView(next);
      if (next.lastTest) {
        setNotice({
          tone: next.lastTest.ok ? 'success' : 'warn',
          text: next.lastTest.message,
        });
      }
      await refreshRuns();
    } catch (err) {
      setAiError(errorText(err, '连接测试失败。'));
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
              ? 'AI 只负责生成初稿、检查与整理建议；失败、超时或输出不合格时保留本地模板，人工编辑与已确认步骤不会被批量覆盖。模型凭证只保存在服务端，客户端不持有厂商 Key。'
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
                截图、教程数据库与记录都保存在本机；只有你在“AI 检查整理”或“AI
                成稿”中显式勾选授权且开启了“允许 AI
                理解截图”时，才会把相应范围的截图（已烘焙标注/马赛克）发送给
                AI。修改快捷键不会被记录成步骤，录制控制条也不会出现在截图中。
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
                  <h2>内置 AI 服务</h2>
                  <p>
                    WindowRecipe 已内置 AI 服务，无需填写接口地址、模型名或 API
                    Key。模型凭据只保存在服务端，客户端不包含厂商密钥。
                  </p>
                </div>
                <span className={`ai-status-pill ${ai?.ready && ai?.enabled ? 'on' : 'off'}`}>
                  {!ai ? '读取中' : !ai.ready ? '未内置' : ai.enabled ? '内置 · 已启用' : '内置 · 已关闭'}
                </span>
              </div>
              {!ai ? (
                aiError ? null : (
                  <LoadingBlock label="正在读取 AI 设置…" />
                )
              ) : (
                <div className="ai-form">
                  <div className={`ai-service-summary ${ai.ready ? 'ready' : 'unavailable'}`} role="status">
                    {ai.ready ? (
                      <CheckCircle2 size={18} aria-hidden="true" />
                    ) : (
                      <Info size={18} aria-hidden="true" />
                    )}
                    <div>
                      <strong>{ai.ready ? `${ai.serviceName} 已就绪` : '内置 AI 服务当前不可用'}</strong>
                      <small>
                        {ai.ready
                          ? `当前模型：${ai.model}。AI 不可用、超时或断网时会自动回退本地模板，不影响编辑、确认与导出。`
                          : (ai.reason ?? '请改用本地模板继续编辑。')}
                      </small>
                    </div>
                  </div>

                  <div className="ai-toggles" role="group" aria-label="AI 开关">
                    <label className="ai-toggle">
                      <input
                        type="checkbox"
                        aria-label="启用 AI 助手"
                        checked={ai.enabled}
                        disabled={aiBusy !== null || !ai.ready}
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
                        aria-label="录制结束后自动生成 AI 初稿"
                        checked={ai.autoDraft}
                        disabled={aiBusy !== null || !ai.enabled || !ai.ready}
                        onChange={(event) =>
                          void patchAi(
                            { autoDraft: event.target.checked },
                            event.target.checked
                              ? '停止录制后将自动在后台生成 AI 初稿。'
                              : '停止录制后不再自动生成，可在编辑器里点击“AI 成稿”。',
                          )
                        }
                      />
                      <span>
                        <strong>录制结束后自动生成 AI 初稿</strong>
                        <small>
                          编辑器会立即打开并显示本地模板；AI
                          在后台运行，不阻塞编辑。也可以稍后在编辑器里手动点击“AI 成稿”。
                        </small>
                      </span>
                    </label>
                    <label className="ai-toggle">
                      <input
                        type="checkbox"
                        aria-label="允许 AI 理解截图"
                        checked={ai.visionEnabled}
                        disabled={aiBusy !== null || !ai.ready}
                        onChange={(event) =>
                          void patchAi(
                            { visionEnabled: event.target.checked },
                            event.target.checked
                              ? '已允许 AI 理解截图：在“AI 成稿”或“AI 检查整理”中逐次勾选并确认后，才会发送相应范围的截图。'
                              : '已关闭截图理解：AI 只会使用文字，不会发送任何截图。',
                          )
                        }
                      />
                      <span>
                        <strong>允许 AI 理解截图</strong>
                        <small>
                          默认关闭。开启后，仍需在“AI 成稿”或“AI
                          检查整理”里逐次勾选同意，才会发送相应范围的截图（已烘焙标注与马赛克）；不勾选时只使用文字。
                        </small>
                      </span>
                    </label>
                    <label className="ai-toggle">
                      <input
                        type="checkbox"
                        aria-label="向 AI 发送窗口标题"
                        checked={ai.sendWindowTitle}
                        disabled={aiBusy !== null || !ai.ready}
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

                  <div className="ai-form-actions">
                    <button
                      type="button"
                      className="btn ghost small"
                      disabled={aiBusy !== null || !ai.ready}
                      onClick={() => void testAiConnection()}
                    >
                      {aiBusy === 'test' ? <Spinner size={14} /> : <RefreshCw size={14} aria-hidden="true" />}
                      测试内置服务
                    </button>
                    <span className="muted small">仅发送一句握手文本，不包含教程内容、截图或个人信息。</span>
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
                      点击“测试内置服务”可检查当前网络下 AI 是否可用；不可用时仍可完全离线编辑。
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="card ai-card">
              <div className="card-head">
                <div>
                  <h2>AI 运行记录</h2>
                  <p>最近 20 次 AI 任务。记录只保留模型、统计与错误码，不保存密钥、提示词原文或用户正文。</p>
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
                  还没有 AI 运行记录。使用“AI 成稿”“AI 检查整理”或录制自动初稿后，会在这里留下记录。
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
                初稿生成只发送去标识化的事件摘要与当前步骤文字，<strong>默认不发送截图</strong>。只有在“AI
                成稿”或“AI 检查整理”里显式勾选允许发送截图、且已在 AI 助手中开启“允许 AI
                理解截图”时，才会把相应范围的步骤截图（经标注/马赛克烘焙后）发送给 AI
                用于截图观察或图文核对；未勾选或未开启时绝不发送图片。
                窗口标题默认不发送，可在左侧开关；请求不包含其他教程内容、历史对话或本地路径。
              </p>
              <p>
                AI 请求经 WindowRecipe 内置 AI 中转服务转发，模型厂商的 API Key
                只保存在服务端，客户端不保存、不展示；界面、日志与 AI 运行记录都不包含密钥或原始提示词。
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
                成稿只作用于仍为草稿、未被人工编辑过的纯文本步骤；人工编辑、已确认步骤与富文本格式都会被跳过。任何会替换人工内容的入口都需要显式确认，旧版本会自动归档。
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
