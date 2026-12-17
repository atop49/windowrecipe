import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { ChevronDown, ChevronUp, GripVertical, Pause, Play, Plus, Square } from 'lucide-react';
import type { RecordingState, Result } from '@shared/types';
import { api, errorText, unwrap } from '../api';
import { formatElapsed } from '../lib/format';

type Busy = 'none' | 'pause' | 'stop' | 'manual';

export function RecordingHud(): ReactNode {
  const [state, setState] = useState<RecordingState | null>(null);
  const [busy, setBusy] = useState<Busy>('none');
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [, setTick] = useState(0);
  const stateAt = useRef({ at: Date.now(), elapsed: 0, status: 'idle' });
  const expandedRef = useRef(false);
  const collapseTimer = useRef<number | null>(null);
  const dragRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);

  useEffect(() => {
    document.body.classList.add('hud-mode');
    return () => document.body.classList.remove('hud-mode');
  }, []);

  const clearCollapseTimer = (): void => {
    if (collapseTimer.current !== null) {
      window.clearTimeout(collapseTimer.current);
      collapseTimer.current = null;
    }
  };

  const changeExpanded = useCallback(async (next: boolean): Promise<void> => {
    clearCollapseTimer();
    if (expandedRef.current === next) return;
    expandedRef.current = next;
    setExpanded(next);
    try {
      await api.hud.setExpanded(next);
    } catch {
      /* 窗口尺寸变化失败时保留当前界面，不影响录制 */
    }
  }, []);

  const applyState = useCallback((next: RecordingState): void => {
    stateAt.current = { at: Date.now(), elapsed: next.elapsedMs, status: next.status };
    setState(next);
  }, []);

  useEffect(() => {
    let alive = true;
    void api.recording
      .state()
      .then((result) => {
        if (alive && result.ok) applyState(result.value);
      })
      .catch(() => undefined);
    const offState = api.recording.onStateChange((next) => {
      applyState(next);
      if (next.status === 'idle' || next.status === 'error') {
        setBusy('none');
        void changeExpanded(false);
      }
    });
    const offError = api.app.onActionError((payload) => setError(payload.message));
    return () => {
      alive = false;
      clearCollapseTimer();
      offState();
      offError();
    };
  }, [applyState, changeExpanded]);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 250);
    return () => window.clearInterval(timer);
  }, []);

  const active = state?.status === 'recording' || state?.status === 'paused';
  const paused = state?.status === 'paused';
  const elapsed = state
    ? state.status === 'recording'
      ? state.elapsedMs + Math.max(0, Date.now() - stateAt.current.at)
      : state.elapsedMs
    : 0;

  const onEnter = (): void => {
    clearCollapseTimer();
    if (active && !expandedRef.current) void changeExpanded(true);
  };

  const onLeave = (): void => {
    clearCollapseTimer();
    if (!expandedRef.current) return;
    collapseTimer.current = window.setTimeout(() => {
      void changeExpanded(false);
    }, 2000);
  };

  const run = async (kind: Busy, task: () => Promise<Result<RecordingState>>): Promise<void> => {
    if (busy !== 'none') return;
    setBusy(kind);
    setError(null);
    try {
      applyState(await unwrap(task()));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('none');
    }
  };

  const addManualStep = async (): Promise<void> => {
    if (busy !== 'none') return;
    setBusy('manual');
    setError(null);
    try {
      await unwrap(api.recording.addManualStep({}));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('none');
    }
  };

  const onDragDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, lastX: event.screenX, lastY: event.screenY };
  };

  const onDragMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.screenX - drag.lastX;
    const dy = event.screenY - drag.lastY;
    if (dx === 0 && dy === 0) return;
    drag.lastX = event.screenX;
    drag.lastY = event.screenY;
    void api.hud.moveBy(dx, dy).catch(() => undefined);
  };

  const onDragEnd = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div
      className={`hud-page${expanded ? ' is-expanded' : ' is-collapsed'}`}
      role="application"
      aria-label="WindowRecipe 录制控制"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div
        className="hud-drag"
        title="按住拖动调整悬浮窗位置"
        onPointerDown={onDragDown}
        onPointerMove={onDragMove}
        onPointerUp={onDragEnd}
        onPointerCancel={onDragEnd}
      >
        <GripVertical size={13} aria-hidden="true" />
      </div>

      <div className="hud-status">
        <span className={`rec-dot${paused || !active ? ' is-paused' : ''}`} aria-hidden="true" />
        {expanded ? (
          <div className="hud-status-text">
            <strong>{paused ? '已暂停' : active ? '录制中' : '待机'}</strong>
            <span>
              <span className="mono">{formatElapsed(elapsed)}</span>
              <span className="hud-sep">·</span>
              {state?.stepCount ?? 0} 步
            </span>
          </div>
        ) : (
          <>
            <span className="hud-time mono">{formatElapsed(elapsed)}</span>
            <span className="hud-steps">{state?.stepCount ?? 0} 步</span>
          </>
        )}
      </div>

      {expanded ? (
        <>
          <div className="hud-actions">
            <button
              type="button"
              className="hud-btn"
              title="手动补一步"
              disabled={!active || busy !== 'none'}
              onClick={() => void addManualStep()}
            >
              {busy === 'manual' ? (
                <span className="spin" aria-hidden="true" />
              ) : (
                <Plus size={15} aria-hidden="true" />
              )}
              <span>补一步</span>
            </button>
            <button
              type="button"
              className="hud-btn"
              title={paused ? '继续录制' : '暂停录制'}
              disabled={!active || busy !== 'none'}
              onClick={() => void run('pause', paused ? api.recording.resume : api.recording.pause)}
            >
              {paused ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}
              <span>{paused ? '继续' : '暂停'}</span>
            </button>
            <button
              type="button"
              className="hud-btn stop"
              title="停止并生成草稿"
              disabled={!active || busy !== 'none'}
              onClick={() => void run('stop', api.recording.stop)}
            >
              <Square size={13} aria-hidden="true" />
              <span>停止</span>
            </button>
          </div>
          <button
            type="button"
            className="hud-collapse"
            aria-label="收起悬浮窗"
            title="收起（移出后也会自动收起）"
            onClick={() => void changeExpanded(false)}
          >
            <ChevronUp size={15} aria-hidden="true" />
          </button>
        </>
      ) : (
        <button
          type="button"
          className="hud-expand"
          aria-label={error ? `展开录制控制（${error}）` : '展开录制控制'}
          title={error ?? '展开录制控制'}
          onClick={() => void changeExpanded(true)}
        >
          {error ? <span className="hud-err-dot" aria-hidden="true" /> : null}
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      )}

      {error && expanded ? (
        <div className="hud-error" role="alert" onClick={() => setError(null)}>
          {error}
        </div>
      ) : null}
    </div>
  );
}
