import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, Keyboard, Library, Play, Trash2, X } from 'lucide-react';
import type { AppInfo, RecordingState } from '@shared/types';
import { api, errorText, unwrap } from './api';
import { EditorPage } from './components/EditorPage';
import { LibraryPage } from './components/LibraryPage';
import { RecordingHud } from './components/RecordingHud';
import { SettingsPage } from './components/SettingsPage';
import { BakePage } from './components/BakePage';
import { Spinner } from './components/Bits';

function Shell(): ReactNode {
  const location = useLocation();
  const navigate = useNavigate();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [recState, setRecState] = useState<RecordingState | null>(null);
  const [starting, setStarting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const finishedRef = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    void api.app
      .info()
      .then((result) => {
        if (alive && result.ok) setInfo(result.value);
      })
      .catch(() => undefined);
    void api.recording
      .state()
      .then((result) => {
        if (alive && result.ok) setRecState(result.value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const offState = api.recording.onStateChange((next) => {
      setRecState(next);
      if (
        next.status === 'idle' &&
        next.lastFinishedTutorialId &&
        next.lastFinishedTutorialId !== finishedRef.current
      ) {
        finishedRef.current = next.lastFinishedTutorialId;
        navigate(`/editor/${next.lastFinishedTutorialId}`);
      }
    });
    const offError = api.app.onActionError((payload) => setActionError(payload.message));
    return () => {
      offState();
      offError();
    };
  }, [navigate]);

  const startRecording = async (): Promise<void> => {
    if (starting) return;
    setStarting(true);
    setActionError(null);
    try {
      setRecState(await unwrap(api.recording.start()));
    } catch (err) {
      setActionError(errorText(err, '无法开始录制。'));
    } finally {
      setStarting(false);
    }
  };

  const pageTitle = location.pathname.startsWith('/editor')
    ? '教程编辑'
    : location.pathname === '/trash'
      ? '回收站'
      : location.pathname === '/settings'
        ? '快捷键与录制'
        : '教程库';

  const recording = recState?.status === 'recording' || recState?.status === 'paused';
  const paused = recState?.status === 'paused';

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            W
          </div>
          <div className="brand-text">
            <strong>WindowRecipe</strong>
            <span>桌面图文教程工作台</span>
          </div>
        </div>

        <nav className="side-nav" aria-label="主导航">
          <NavLink to="/" end className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
            <Library size={18} aria-hidden="true" />
            <span>教程库</span>
          </NavLink>
          <NavLink to="/trash" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
            <Trash2 size={18} aria-hidden="true" />
            <span>回收站</span>
          </NavLink>
          <NavLink to="/settings" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
            <Keyboard size={18} aria-hidden="true" />
            <span>快捷键</span>
          </NavLink>
        </nav>

        <div className="side-note">
          <span className="side-note-title">录制你的操作</span>
          <div className="kbd-row">
            <kbd>Ctrl</kbd>
            <span>+</span>
            <kbd>Alt</kbd>
            <span>+</span>
            <kbd>R</kbd>
          </div>
          <p>开始或停止录制。录制时窗口会隐藏，点击自动截图并生成步骤。</p>
        </div>

        <div className="side-foot">
          <span className="local-dot" aria-hidden="true" />
          <span>数据仅保存在本机{info ? ` · v${info.version}` : ''}</span>
        </div>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <div className="topbar-title">
            <span className="topbar-eyebrow">WindowRecipe</span>
            <h1>{pageTitle}</h1>
          </div>
          <div className="topbar-actions">
            {actionError ? (
              <div className="topbar-error" role="alert">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{actionError}</span>
                <button type="button" onClick={() => setActionError(null)} aria-label="关闭错误提示">
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            ) : null}
            <span className="topbar-hint">录制不截图 HUD，只采集点击、输入段与窗口切换</span>
            <button
              type="button"
              className={`btn primary record-btn${recording ? ' is-recording' : ''}`}
              disabled={recording || starting}
              onClick={() => void startRecording()}
            >
              {starting ? (
                <Spinner size={15} />
              ) : recording ? (
                <span className={`rec-dot${paused ? ' is-paused' : ''}`} aria-hidden="true" />
              ) : (
                <Play size={15} aria-hidden="true" />
              )}
              {recording ? (paused ? '录制已暂停' : '正在录制') : starting ? '正在启动…' : '开始录制'}
            </button>
          </div>
        </header>
        <div className="page-scroll">
          <Outlet />
        </div>
      </div>
    </div>
  );
}

export default function App(): ReactNode {
  return (
    <Routes>
      <Route path="/hud" element={<RecordingHud />} />
      <Route path="/bake" element={<BakePage />} />
      <Route element={<Shell />}>
        <Route path="/" element={<LibraryPage mode="library" />} />
        <Route path="/trash" element={<LibraryPage mode="trash" />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/editor/:id" element={<EditorPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
