import type { ExportFormat, ExportJobStatus, ExportJobView } from '../../shared/types';
import type { Db } from './connection';
import { newId } from './ids';

interface ExportJobRow {
  id: string;
  tutorial_id: string;
  format: ExportFormat;
  status: ExportJobStatus;
  file_path: string | null;
  warnings_json: string;
  error_code: string | null;
  created_at: number;
  completed_at: number | null;
}

function parseWarnings(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  } catch {
    /* 损坏的历史记录按无警告展示，不阻断导出历史页面 */
  }
  return [];
}

function rowToJob(row: ExportJobRow): ExportJobView {
  return {
    id: row.id,
    tutorialId: row.tutorial_id,
    format: row.format,
    status: row.status,
    filePath: row.file_path,
    warnings: parseWarnings(row.warnings_json),
    errorCode: row.error_code,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

export class ExportJobRepository {
  constructor(private readonly db: Db) {}

  create(input: { tutorialId: string; format: ExportFormat; now: number }): ExportJobView {
    const id = newId('exp');
    this.db
      .prepare(
        `INSERT INTO export_jobs (id, tutorial_id, format, status, warnings_json, created_at)
         VALUES (?, ?, ?, 'pending', '[]', ?)`,
      )
      .run(id, input.tutorialId, input.format, input.now);
    return {
      id,
      tutorialId: input.tutorialId,
      format: input.format,
      status: 'pending',
      filePath: null,
      warnings: [],
      errorCode: null,
      createdAt: input.now,
      completedAt: null,
    };
  }

  markRunning(id: string): void {
    this.db.prepare("UPDATE export_jobs SET status = 'running' WHERE id = ? AND status = 'pending'").run(id);
  }

  finish(
    id: string,
    patch: {
      status: 'completed' | 'failed' | 'cancelled';
      filePath: string | null;
      warnings: string[];
      errorCode: string | null;
      completedAt: number;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE export_jobs SET status = ?, file_path = ?, warnings_json = ?, error_code = ?, completed_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.status,
        patch.filePath,
        JSON.stringify(patch.warnings),
        patch.errorCode,
        patch.completedAt,
        id,
      );
  }

  get(id: string): ExportJobView | null {
    const row = this.db.prepare('SELECT * FROM export_jobs WHERE id = ?').get(id) as ExportJobRow | undefined;
    return row ? rowToJob(row) : null;
  }

  list(tutorialId?: string, limit = 50): ExportJobView[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = (
      tutorialId
        ? this.db
            .prepare(
              'SELECT * FROM export_jobs WHERE tutorial_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
            )
            .all(tutorialId, safeLimit)
        : this.db
            .prepare('SELECT * FROM export_jobs ORDER BY created_at DESC, id DESC LIMIT ?')
            .all(safeLimit)
    ) as ExportJobRow[];
    return rows.map(rowToJob);
  }
}
