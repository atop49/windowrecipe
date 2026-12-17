import { useEffect, useState, type ReactNode } from 'react';
import { Keyboard, MousePointer2, ShieldCheck, Sparkles } from 'lucide-react';
import { defaultRecordingPreferences, type RecordingPreferences, type RecordingState } from '@shared/types';
import { api, errorText, unwrap } from '../api';
import { ErrorBanner, LoadingBlock, Spinner } from './Bits';
import { formatElapsed } from '../lib/format';

const MODES: Array<{
  value: RecordingPreferences['captureMode'];
  title: string;
  desc: string;
  items: string[];
}> = [
  {
    value: 'detailed',
    title: '详细模式',
    desc: '适合大多数软件操作演示，步骤更完整。',
    items: [
      '左键点击、输入段、快捷键',
      '右键、拖拽、滚轮滚动合并成步',
      '回车 / Tab 等导航按键按段合并',
      '独立窗口切换（停留约 0.5 秒）',
    ],
  },
  {
    value: 'brief',
    title: '精简模式',
    desc: '只保留最核心的点击、输入与快捷键。',
    items: ['左键点击、输入段、快捷键', '过滤悬浮窗与内部工具窗口', '可随时用悬浮胶囊“补一步”'],
  },
];

export function StartRecordingPage(): ReactNode {
  const [prefs, setPrefs] = useState<RecordingPreferences | null>(null);
  const [recState, setRecState] = useState<RecordingState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [loadedPrefs, state] = await Promise.all([
          unwrap(api.recording.preferences()),
          unwrap(api.recording.state()),
        ]);
        if (!alive) return;
        setPrefs(loadedPrefs);
        setRecState(state);
      } catch (err) {
        if (alive) {
          setPrefs(defaultRecordingPreferences());
          setError(errorText(err, '录制选项加载失败。'));
        }
      }
    })();
    const off = api.recording.onStateChange((next) => setRecState(next));
    return () => {
      alive = false;
      off();
    };
  }, []);

  const update = async (patch: Partial<RecordingPreferences>): Promise<void> => {
    if (!prefs || saving) return;
    const optimistic = { ...prefs, ...patch };
    setPrefs(optimistic);
    setSaving(true);
    setError(null);
    try {
      setPrefs(await unwrap(api.recording.updatePreferences(patch)));
    } catch (err) {
      setPrefs(prefs);
      setError(errorText(err, '保存录制选项失败。'));
    } finally {
      setSaving(false);
    }
  };

  const start = async (): Promise<void> => {
    if (starting) return;
    setStarting(true);
    setError(null);
    try {
      setRecState(await unwrap(api.recording.start()));
    } catch (err) {
      setError(errorText(err, '无法开始录制。'));
    } finally {
      setStarting(false);
    }
  };

  if (!prefs) {
    return (
      <section className="record-page">
        {error ? <ErrorBanner message={error} /> : <LoadingBlock label="正在读取录制选项…" />}
      </section>
    );
  }

  const active = recState?.status === 'recording' || recState?.status === 'paused';

  return (
    <section className="record-page">
      <div className="hero hero-compact">
        <div className="hero-copy">
          <div className="eyebrow">
            <Sparkles size={14} aria-hidden="true" />
            录制准备
          </div>
          <h1>先选好采集方式，再开始一次桌面录制</h1>
          <p>开始后主窗口自动隐藏，右上角出现悬浮胶囊。录制结束会生成教程草稿，并自动进入编辑器继续精修。</p>
        </div>
      </div>

      {error ? <ErrorBanner message={error} /> : null}

      <div className="record-grid">
        <div className="card record-card">
          <div className="card-head">
            <div>
              <h2>采集模式</h2>
              <p>模式会保存为默认值，开始录制后不再修改本次采集范围。</p>
            </div>
            {saving ? <Spinner size={15} /> : null}
          </div>
          <div className="mode-cards" role="radiogroup" aria-label="采集模式">
            {MODES.map((mode) => {
              const selected = prefs.captureMode === mode.value;
              return (
                <button
                  key={mode.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`mode-card${selected ? ' active' : ''}`}
                  disabled={saving || active}
                  onClick={() => void update({ captureMode: mode.value })}
                >
                  <span className="mode-radio" aria-hidden="true" />
                  <div className="mode-body">
                    <strong>{mode.title}</strong>
                    <span className="mode-desc">{mode.desc}</span>
                    <ul>
                      {mode.items.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="record-option">
            <label className="check-row">
              <input
                type="checkbox"
                checked={prefs.captureBeforeFrame}
                disabled={saving || active}
                onChange={(event) => void update({ captureBeforeFrame: event.target.checked })}
              />
              <span>
                <strong>保留“操作前”一帧（推荐）</strong>
                <small>
                  每次操作发生时立即留存操作前画面，界面稳定后再取操作后画面；编辑器里可以切换查看。会多占一些磁盘。
                </small>
              </span>
            </label>
          </div>

          <div className="record-actions">
            <button
              type="button"
              className="btn primary big"
              disabled={starting || active}
              onClick={() => void start()}
            >
              {starting ? <Spinner size={16} /> : <span className="rec-dot" aria-hidden="true" />}
              {starting
                ? '正在启动…'
                : active
                  ? `录制中 · ${formatElapsed(recState?.elapsedMs ?? 0)}`
                  : '开始录制'}
            </button>
            <span className="record-hotkey">
              <Keyboard size={14} aria-hidden="true" />
              快捷开始：Ctrl + Alt + R
            </span>
          </div>
        </div>

        <aside className="record-side">
          <div className="card record-info">
            <h2>录制时会采集什么</h2>
            <ul className="record-info-list">
              <li>
                <MousePointer2 size={16} aria-hidden="true" />
                <div>
                  <strong>动作与目标</strong>
                  <span>在动作发生时立即保留点击前画面，再取稳定后的结果画面；不把两个时刻混成一张图。</span>
                </div>
              </li>
              <li>
                <Sparkles size={16} aria-hidden="true" />
                <div>
                  <strong>窗口与控件上下文</strong>
                  <span>记录目标窗口、控件名称与动作类型，供本地模板与 AI 生成准确的中文描述。</span>
                </div>
              </li>
              <li>
                <ShieldCheck size={16} aria-hidden="true" />
                <div>
                  <strong>悬浮胶囊不会被录进去</strong>
                  <span>对悬浮窗的补一步、暂停等点击会被过滤；密码框内容不保存明文并自动遮挡。</span>
                </div>
              </li>
            </ul>
          </div>
          <p className="record-note">
            录制相关设置与保存位置均在本机。点击「开始录制」后主窗口会隐藏，请在悬浮胶囊上「停止」结束录制。
          </p>
        </aside>
      </div>
    </section>
  );
}
