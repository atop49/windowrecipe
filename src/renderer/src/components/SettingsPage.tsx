import { useEffect, useState, type ReactNode } from 'react';
import {
  CheckCircle2,
  HardDrive,
  Info,
  Keyboard,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
} from 'lucide-react';
import type { HotkeyAction } from '@shared/constants';
import type { AppInfo, HotkeysView } from '@shared/types';
import { api, errorText, unwrap } from '../api';
import { ErrorBanner, LoadingBlock, NoticeBanner, Spinner } from './Bits';

const ACTION_ICONS: Record<HotkeyAction, ReactNode> = {
  start: <Play size={17} aria-hidden="true" />,
  stop: <Square size={15} aria-hidden="true" />,
  pause: <Pause size={17} aria-hidden="true" />,
};

export function SettingsPage(): ReactNode {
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
            <Keyboard size={14} aria-hidden="true" />
            快捷键与录制
          </div>
          <h1>让录制随手可用</h1>
          <p>
            全局快捷键在应用最小化到托盘时同样有效。修改会立即生效；如果组合已被其他程序占用，原快捷键保持不变。
          </p>
        </div>
      </div>

      {notice ? (
        <NoticeBanner tone={notice.tone} onClose={() => setNotice(null)}>
          {notice.text}
        </NoticeBanner>
      ) : null}
      {error ? <ErrorBanner message={error} /> : null}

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
              截图、教程数据库与记录都保存在本机，不会上传。修改快捷键不会被记录成步骤，录制控制条也不会出现在截图中。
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
    </section>
  );
}
