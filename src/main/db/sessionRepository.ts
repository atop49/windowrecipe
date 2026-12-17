import type { Db } from './connection';

export type RecordingSessionStatus = 'recording' | 'paused' | 'stopped' | 'interrupted' | 'discarded';

export interface RecordingSessionRow {
  id: string;
  tutorial_id: string;
  status: RecordingSessionStatus;
  started_at: number;
  ended_at: number | null;
  duration_ms: number;
  event_count: number;
  meta_json: string;
}

export class SessionRepository {
  constructor(private readonly db: Db) {}

  insert(input: {
    id: string;
    tutorialId: string;
    status: RecordingSessionStatus;
    startedAt: number;
    meta?: unknown;
  }): void {
    this.db
      .prepare(
        `INSERT INTO recording_sessions (id, tutorial_id, status, started_at, ended_at, duration_ms, event_count, meta_json)
         VALUES (?, ?, ?, ?, NULL, 0, 0, ?)`,
      )
      .run(input.id, input.tutorialId, input.status, input.startedAt, JSON.stringify(input.meta ?? {}));
  }

  finish(input: {
    id: string;
    status: RecordingSessionStatus;
    endedAt: number;
    durationMs: number;
    eventCount: number;
    meta?: unknown;
  }): void {
    this.db
      .prepare(
        `UPDATE recording_sessions
         SET status = ?, ended_at = ?, duration_ms = ?, event_count = ?, meta_json = ?
         WHERE id = ?`,
      )
      .run(
        input.status,
        input.endedAt,
        input.durationMs,
        input.eventCount,
        JSON.stringify(input.meta ?? {}),
        input.id,
      );
  }

  get(id: string): RecordingSessionRow | null {
    return (
      (this.db.prepare('SELECT * FROM recording_sessions WHERE id = ?').get(id) as
        RecordingSessionRow | undefined) ?? null
    );
  }
}
