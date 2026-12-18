import type { AiRunRecord } from '../../shared/types';
import type { Db } from './connection';
import { newId } from './ids';

interface AiRunRow {
  id: string;
  tutorial_id: string;
  kind: AiRunRecord['kind'];
  provider: string;
  model: string;
  prompt_version: string;
  requested_steps: number;
  succeeded_steps: number;
  fallback_steps: number;
  status: AiRunRecord['status'];
  latency_ms: number | null;
  error_code: string | null;
  created_at: number;
  finished_at: number | null;
}

function rowToRun(row: AiRunRow): AiRunRecord {
  return {
    id: row.id,
    tutorialId: row.tutorial_id,
    kind: row.kind,
    provider: row.provider,
    model: row.model,
    promptVersion: row.prompt_version,
    requestedSteps: row.requested_steps,
    succeededSteps: row.succeeded_steps,
    fallbackSteps: row.fallback_steps,
    status: row.status,
    latencyMs: row.latency_ms,
    errorCode: row.error_code,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

export class AiRunRepository {
  constructor(private readonly db: Db) {}

  create(input: {
    tutorialId: string;
    kind: AiRunRecord['kind'];
    provider: string;
    model: string;
    promptVersion: string;
    requestedSteps: number;
    now: number;
  }): string {
    const id = newId('run');
    this.db
      .prepare(
        `INSERT INTO ai_runs (id, tutorial_id, kind, provider, model, prompt_version, requested_steps,
                              succeeded_steps, fallback_steps, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'running', ?)`,
      )
      .run(
        id,
        input.tutorialId,
        input.kind,
        input.provider,
        input.model,
        input.promptVersion,
        input.requestedSteps,
        input.now,
      );
    return id;
  }

  finish(
    id: string,
    patch: {
      status: AiRunRecord['status'];
      succeededSteps: number;
      fallbackSteps: number;
      latencyMs: number;
      errorCode: string | null;
      now: number;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE ai_runs SET status = ?, succeeded_steps = ?, fallback_steps = ?, latency_ms = ?,
                            error_code = ?, finished_at = ? WHERE id = ?`,
      )
      .run(
        patch.status,
        patch.succeededSteps,
        patch.fallbackSteps,
        patch.latencyMs,
        patch.errorCode,
        patch.now,
        id,
      );
  }

  listRecent(tutorialId?: string, limit = 20): AiRunRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = (
      tutorialId
        ? this.db
            .prepare('SELECT * FROM ai_runs WHERE tutorial_id = ? ORDER BY created_at DESC LIMIT ?')
            .all(tutorialId, safeLimit)
        : this.db.prepare('SELECT * FROM ai_runs ORDER BY created_at DESC LIMIT ?').all(safeLimit)
    ) as AiRunRow[];
    return rows.map(rowToRun);
  }
}
