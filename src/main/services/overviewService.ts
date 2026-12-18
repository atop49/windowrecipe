import { existsSync } from 'node:fs';
import type {
  AiRunRecord,
  OverviewAiStats,
  OverviewData,
  OverviewExportStats,
  OverviewTutorialStats,
} from '../../shared/types';
import type { AiRunRepository } from '../db/aiRunRepository';
import type { Db } from '../db/connection';
import type { DataPaths } from '../paths';
import { resolveAssetPath } from '../paths';

interface TutorialCountRow {
  active: number;
  trashed: number;
}

interface StepOverviewRow {
  tutorial_id: string;
  workflow_state: string;
  sensitive_review: string;
  screenshot_path: string | null;
}

interface AiRunStatRow {
  kind: AiRunRecord['kind'];
  status: AiRunRecord['status'];
  latency_ms: number | null;
}

interface ExportStatRow {
  format: 'pdf' | 'html' | 'md';
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
}

/**
 * A2：只读的本地质量 / AI 使用概览。所有数据来自本机 SQLite 与截图目录存在性检查，
 * 不访问网络、不改数据库。定义写在这里并在界面提示中明示口径。
 */
export class OverviewService {
  constructor(
    private readonly deps: {
      db: Db;
      paths: DataPaths;
      aiRuns: AiRunRepository;
      now?: () => number;
    },
  ) {}

  get(): OverviewData {
    const { db, paths } = this.deps;
    const tutorialCount = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS active,
                COALESCE(SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS trashed
         FROM tutorials`,
      )
      .get() as TutorialCountRow;

    const stepRows = db
      .prepare(
        `SELECT s.tutorial_id, s.workflow_state, s.sensitive_review, s.screenshot_path
         FROM steps s JOIN tutorials t ON t.id = s.tutorial_id
         WHERE t.deleted_at IS NULL AND s.deleted_at IS NULL AND s.merged_into_step_id IS NULL`,
      )
      .all() as StepOverviewRow[];

    const perTutorial = new Map<string, { total: number; allReady: boolean }>();
    const tutorials: OverviewTutorialStats = {
      total: Number(tutorialCount.active),
      trashed: Number(tutorialCount.trashed),
      steps: stepRows.length,
      confirmed: 0,
      draft: 0,
      edited: 0,
      sensitiveUnchecked: 0,
      missingScreenshots: 0,
      ready: 0,
    };
    for (const row of stepRows) {
      if (row.workflow_state === 'confirmed') tutorials.confirmed++;
      else if (row.workflow_state === 'ai_draft') tutorials.draft++;
      else tutorials.edited++;
      if (row.sensitive_review === 'unchecked') tutorials.sensitiveUnchecked++;
      const absolute = row.screenshot_path ? resolveAssetPath(paths.assetsDir, row.screenshot_path) : null;
      const shotOk = Boolean(absolute && existsSync(absolute));
      if (!shotOk) tutorials.missingScreenshots++;
      const entry = perTutorial.get(row.tutorial_id) ?? { total: 0, allReady: true };
      entry.total++;
      if (!shotOk || row.workflow_state !== 'confirmed' || row.sensitive_review === 'unchecked') {
        entry.allReady = false;
      }
      perTutorial.set(row.tutorial_id, entry);
    }
    tutorials.ready = [...perTutorial.values()].filter((item) => item.total > 0 && item.allReady).length;

    const runRows = db.prepare('SELECT kind, status, latency_ms FROM ai_runs').all() as AiRunStatRow[];
    const ai: OverviewAiStats = {
      total: runRows.length,
      completed: 0,
      failed: 0,
      cancelled: 0,
      running: 0,
      review: 0,
      organize: 0,
      successRate: null,
      avgLatencyMs: null,
    };
    let latencySum = 0;
    let latencyCount = 0;
    for (const row of runRows) {
      if (row.status === 'completed') ai.completed++;
      else if (row.status === 'failed') ai.failed++;
      else if (row.status === 'cancelled') ai.cancelled++;
      else ai.running++;
      if (row.kind === 'review') ai.review++;
      if (row.kind === 'organize') ai.organize++;
      if (row.latency_ms !== null) {
        latencySum += row.latency_ms;
        latencyCount++;
      }
    }
    const finished = ai.completed + ai.failed + ai.cancelled;
    ai.successRate = finished > 0 ? ai.completed / finished : null;
    ai.avgLatencyMs = latencyCount > 0 ? Math.round(latencySum / latencyCount) : null;

    const exportRows = db.prepare('SELECT format, status FROM export_jobs').all() as ExportStatRow[];
    const exports: OverviewExportStats = {
      total: exportRows.length,
      completed: 0,
      failed: 0,
      cancelled: 0,
      pdf: 0,
      html: 0,
      md: 0,
    };
    for (const row of exportRows) {
      if (row.status === 'completed') exports.completed++;
      else if (row.status === 'failed') exports.failed++;
      else if (row.status === 'cancelled') exports.cancelled++;
      if (row.format === 'pdf') exports.pdf++;
      else if (row.format === 'html') exports.html++;
      else exports.md++;
    }

    return {
      generatedAt: this.deps.now ? this.deps.now() : Date.now(),
      tutorials,
      ai,
      exports,
      recentRuns: this.deps.aiRuns.listRecent(undefined, 10),
    };
  }
}
