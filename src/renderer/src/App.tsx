import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  FolderDown,
  Gauge,
  Library,
  Play,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { AppInfo, RecordingState } from '@shared/types';
import { api } from './api';
import { EditorPage } from './components/EditorPage';
import { LibraryPage } from './components/LibraryPage';
import { RecordingHud } from './components/RecordingHud';
import { SettingsPage } from './components/SettingsPage';
import { BakePage } from './components/BakePage';
import { StartRecordingPage } from './components/StartRecordingPage';
import { ExportsPage } from './components/ExportsPage';
import { OverviewPage } from './components/OverviewPage';
import { SecurityPage } from './components/SecurityPage';

const NAV_ITEMS = [
  { to: '/', label: '教程库', icon: Library, end: true },
  { to: '/record', label: '开始录制', icon: Play, end: false },
  { to: '/ai', label: 'AI 助手', icon: Sparkles, end: false },
  { to: '/overview', label: '质量概览', icon: Gauge, end: false },
  { to: '/exports', label: '导出记录', icon: FolderDown, end: false },
  { to: '/trash', label: '回收站', icon: Trash2, end: false },
] as const;

const PAGE_TITLES: Array<[string, string]> = [
  ['/editor', '教程编辑'],
  ['/trash', '回收站'],
  ['/settings', '设置'],
  ['/record', '开始录制'],
  ['/ai', 'AI 助手'],
  ['/exports', '导出记录'],
  ['/overview', '质量概览'],
  ['/security', '安全与隐私'],
];

function Shell(): ReactNode {
  const location = useLocation();
  const navigate = useNavigate();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [recState, setRecState] = useState<RecordingState | null>(null);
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

  const pageTitle = PAGE_TITLES.find(([prefix]) => location.pathname.startsWith(prefix))?.[1] ?? '教程库';
  const recording = recState?.status === 'recording' || recState?.status === 'paused';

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
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
              >
                <Icon size={18} aria-hidden="true" />
                <span>{item.label}</span>
                {item.to === '/record' && recording ? (
                  <span className="nav-live" aria-label="正在录制" />
                ) : null}
              </NavLink>
            );
          })}
          <div className="nav-divider" />
          <NavLink to="/security" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
            <ShieldCheck size={18} aria-hidden="true" />
            <span>安全与隐私</span>
          </NavLink>
          <NavLink to="/settings" className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
            <Settings size={18} aria-hidden="true" />
            <span>设置</span>
          </NavLink>
        </nav>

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
        <Route path="/record" element={<StartRecordingPage />} />
        <Route path="/ai" element={<SettingsPage mode="ai" />} />
        <Route path="/exports" element={<ExportsPage />} />
        <Route path="/overview" element={<OverviewPage />} />
        <Route path="/security" element={<SecurityPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/editor/:id" element={<EditorPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
