import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Pause, Play, Plus, Square } from 'lucide-react';
import type { RecordingState, Result } from '@shared/types';
import { api, errorText, unwrap } from '../api';
import { formatElapsed } from '../lib/format';

type Busy = 'none' | 'pause' | 'stop' | 'manual';

export function RecordingHud(): ReactNode {
  const [state, setState] = useState<RecordingState | null>(null);
  const [busy, setBusy] = useState<Busy>('none');
  const [error, setError] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const stateAt = useRef({ at: Date.now(), elapsed: 0, status: 'idle' });

  useEffect(() => {
    document.body.classList.add('hud-mode');
    return () => document.body.classList.remove('hud-mode');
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
      if (next.status === 'idle' || next.status === 'error') setBusy('none');
    });
    const offError = api.app.onActionError((payload) => setError(payload.message));
    return () => {
      alive = false;
      offState();
      offError();
    };
  }, [applyState]);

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

  const run = async (
    kind: Busy,
    task: () => Promise<Result<RecordingState>>,
  ): Promise<void> => {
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

  return (
    <div className="hud-page" role="application" aria-label="WindowRecipe 录制控制">
      <div className="hud-status">
        <span className={`rec-dot${paused || !active ? ' is-paused' : ''}`} aria-hidden="true" />
        <div className="hud-status-text">
          <strong>{paused ? '已暂停' : active ? '录制中' : '待机'}</strong>
          <span>
            <span className="mono">{formatElapsed(elapsed)}</span>
            <span className="hud-sep">·</span>
            {state?.stepCount ?? 0} 步
          </span>
        </div>
      </div>
      <div className="hud-actions">
        <button
          type="button"
          className="hud-btn"
          title="手动补一步"
          disabled={!active || busy !== 'none'}
          onClick={() => void addManualStep()}
        >
          <Plus size={16} aria-hidden="true" />
          <span>补一步</span>
        </button>
        <button
          type="button"
          className="hud-btn"
          title={paused ? '继续录制' : '暂停录制'}
          disabled={!active || busy !== 'none'}
          onClick={() =>
            void run('pause', paused ? api.recording.resume : api.recording.pause)
          }
        >
          {paused ? <Play size={16} aria-hidden="true" /> : <Pause size={16} aria-hidden="true" />}
          <span>{paused ? '继续' : '暂停'}</span>
        </button>
        <button
          type="button"
          className="hud-btn stop"
          title="停止并生成草稿"
          disabled={!active || busy !== 'none'}
          onClick={() => void run('stop', api.recording.stop)}
        >
          <Square size={14} aria-hidden="true" />
          <span>停止</span>
        </button>
      </div>
      {error ? (
        <div className="hud-error" role="alert" title={error} onClick={() => setError(null)}>
          {error}
        </div>
      ) : null}
    </div>
  );
}
