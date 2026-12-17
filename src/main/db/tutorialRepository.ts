import type { Tutorial, TutorialFilter, TutorialSummary, TutorialView } from '../../shared/schemas/tutorial';
import type { Db } from './connection';
import { rowToTutorial, type TutorialRow } from './rows';

interface TutorialSummaryRow extends TutorialRow {
  step_count: number;
  confirmed_count: number;
  cover_path: string | null;
}

export class TutorialRepository {
  constructor(private readonly db: Db) {}

  list(view: TutorialView, filter: TutorialFilter): TutorialSummary[] {
    const where: string[] = [];
    where.push(view === 'trash' ? 't.deleted_at IS NOT NULL' : 't.deleted_at IS NULL');
    if (filter === 'exported') where.push('t.last_export_at IS NOT NULL AND t.is_sample = 0');
    if (filter === 'draft') where.push('(t.last_export_at IS NULL OR t.is_sample = 1)');

    const rows = this.db
      .prepare(
        `WITH step_stats AS (
           SELECT tutorial_id,
                  COUNT(*) AS step_count,
                  SUM(CASE WHEN workflow_state = 'confirmed' THEN 1 ELSE 0 END) AS confirmed_count
           FROM steps
           WHERE deleted_at IS NULL AND merged_into_step_id IS NULL
           GROUP BY tutorial_id
         ),
         covers AS (
           SELECT tutorial_id, screenshot_path,
                  ROW_NUMBER() OVER (PARTITION BY tutorial_id ORDER BY order_index ASC, created_at ASC) AS rn
           FROM steps
           WHERE deleted_at IS NULL AND merged_into_step_id IS NULL AND screenshot_path IS NOT NULL
         )
         SELECT t.*, COALESCE(ss.step_count, 0) AS step_count, COALESCE(ss.confirmed_count, 0) AS confirmed_count,
                c.screenshot_path AS cover_path
         FROM tutorials t
         LEFT JOIN step_stats ss ON ss.tutorial_id = t.id
         LEFT JOIN covers c ON c.tutorial_id = t.id AND c.rn = 1
         WHERE ${where.join(' AND ')}
         ORDER BY t.is_sample DESC, t.deleted_at DESC, t.updated_at DESC`,
      )
      .all() as TutorialSummaryRow[];

    return rows.map((row) => ({
      ...rowToTutorial(row),
      stepCount: row.step_count,
      confirmedCount: row.confirmed_count,
      coverPath: row.cover_path,
      derivedStatus: row.last_export_at !== null && row.is_sample === 0 ? 'exported' : 'draft',
    }));
  }

  get(id: string): Tutorial | null {
    const row = this.db.prepare('SELECT * FROM tutorials WHERE id = ?').get(id) as TutorialRow | undefined;
    return row ? rowToTutorial(row) : null;
  }

  insert(tutorial: Tutorial): void {
    this.db
      .prepare(
        `INSERT INTO tutorials (id, title, title_source, summary, summary_source, created_at, updated_at,
                                last_export_at, deleted_at, is_sample)
         VALUES (@id, @title, @titleSource, @summary, @summarySource, @createdAt, @updatedAt,
                 @lastExportAt, @deletedAt, @isSample)`,
      )
      .run({
        id: tutorial.id,
        title: tutorial.title,
        titleSource: tutorial.titleSource,
        summary: tutorial.summary,
        summarySource: tutorial.summarySource,
        createdAt: tutorial.createdAt,
        updatedAt: tutorial.updatedAt,
        lastExportAt: tutorial.lastExportAt,
        deletedAt: tutorial.deletedAt,
        isSample: tutorial.isSample ? 1 : 0,
      });
  }

  rename(id: string, title: string, now: number): Tutorial | null {
    const result = this.db
      .prepare(
        `UPDATE tutorials SET title = ?, title_source = 'manual', updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(title, now, id);
    return result.changes === 0 ? null : this.get(id);
  }

  setSummary(id: string, summary: string, now: number): Tutorial | null {
    const result = this.db
      .prepare(
        `UPDATE tutorials SET summary = ?, summary_source = 'manual', updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(summary, now, id);
    return result.changes === 0 ? null : this.get(id);
  }

  /** AI 封面只在标题/简介仍来自模板时写过，人工内容永不被自动改写。 */
  setAiCover(id: string, title: string, summary: string, now: number): boolean {
    const result = this.db
      .prepare(
        `UPDATE tutorials SET
           title = CASE WHEN title_source = 'template' THEN ? ELSE title END,
           title_source = CASE WHEN title_source = 'template' THEN 'ai' ELSE title_source END,
           summary = CASE WHEN summary_source = 'template' THEN ? ELSE summary END,
           summary_source = CASE WHEN summary_source = 'template' THEN 'ai' ELSE summary_source END,
           updated_at = ?
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(title, summary, now, id);
    return result.changes > 0;
  }

  softDelete(id: string, now: number): boolean {
    const result = this.db
      .prepare('UPDATE tutorials SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
      .run(now, now, id);
    return result.changes > 0;
  }

  restore(id: string, now: number): boolean {
    const result = this.db
      .prepare(
        'UPDATE tutorials SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL',
      )
      .run(now, id);
    return result.changes > 0;
  }

  purge(id: string): boolean {
    return this.db.prepare('DELETE FROM tutorials WHERE id = ?').run(id).changes > 0;
  }

  touch(id: string, now: number): void {
    this.db.prepare('UPDATE tutorials SET updated_at = ? WHERE id = ?').run(now, id);
  }

  /** 导出成功后只记录最近导出时间，不把教程正文标记为“被人工修改”。 */
  markExported(id: string, now: number): void {
    this.db
      .prepare('UPDATE tutorials SET last_export_at = ? WHERE id = ? AND deleted_at IS NULL')
      .run(now, id);
  }
}
