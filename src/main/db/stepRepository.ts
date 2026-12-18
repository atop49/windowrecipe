import type { Step } from '../../shared/schemas/step';
import type { StepImage } from '../../shared/schemas/stepImage';
import type { Db } from './connection';
import { rowToStep, rowToStepImage, type StepRow, type StepImageRow } from './rows';
import { newId } from './ids';

export type RevisionReason = 'ai_draft' | 'manual_edit' | 'regenerate' | 'merge' | 'split' | 'restore';

export interface StepRevision {
  id: string;
  stepId: string;
  revisionNo: number;
  title: string;
  richText: Step['richText'];
  plainText: string;
  aiState: Step['aiState'];
  textSource: Step['textSource'];
  reason: RevisionReason;
  workflowState: Step['workflowState'] | null;
  images: StepImage[];
  createdAt: number;
}

interface StepRevisionRow {
  id: string;
  step_id: string;
  revision_no: number;
  title: string;
  rich_text_json: string;
  plain_text: string;
  ai_state: Step['aiState'];
  text_source: Step['textSource'];
  reason: RevisionReason;
  workflow_state: Step['workflowState'] | null;
  images_json: string | null;
  created_at: number;
}

function insertStepImages(db: Db, stepId: string, images: StepImage[]): void {
  const stmt = db.prepare(
    `INSERT INTO step_images (id, step_id, kind, file_path, width, height, sort_order, annotation_json,
                              before_file_path, before_width, before_height, created_at)
     VALUES (@id, @stepId, @kind, @filePath, @width, @height, @sortOrder, @annotationJson,
             @beforeFilePath, @beforeWidth, @beforeHeight, @createdAt)`,
  );
  images.forEach((image, index) => {
    stmt.run({
      id: image.id,
      stepId,
      kind: image.kind,
      filePath: image.filePath,
      width: image.width,
      height: image.height,
      sortOrder: image.sortOrder ?? index,
      annotationJson: JSON.stringify(image.annotation),
      beforeFilePath: image.beforeFilePath ?? null,
      beforeWidth: image.beforeWidth ?? null,
      beforeHeight: image.beforeHeight ?? null,
      createdAt: image.createdAt,
    });
  });
}

export function insertStepRow(db: Db, step: Step): void {
  db.prepare(
    `INSERT INTO steps (id, tutorial_id, session_id, order_index, action_type, title, rich_text_json, plain_text,
                        screenshot_path, image_width, image_height, annotation_json, workflow_state, ai_state,
                        text_source, sensitive_review, confirmed_at, revision, context_json, merged_into_step_id,
                        deleted_at, created_at, updated_at)
     VALUES (@id, @tutorialId, @sessionId, @orderIndex, @actionType, @title, @richTextJson, @plainText,
             @screenshotPath, @imageWidth, @imageHeight, @annotationJson, @workflowState, @aiState,
             @textSource, @sensitiveReview, @confirmedAt, @revision, @contextJson, @mergedIntoStepId, @deletedAt,
             @createdAt, @updatedAt)`,
  ).run({
    ...step,
    richTextJson: JSON.stringify(step.richText),
    annotationJson: JSON.stringify(step.annotation),
    contextJson: JSON.stringify(step.context),
    deletedAt: step.deletedAt,
  });
  let images = step.images;
  if (images === undefined) {
    images =
      step.screenshotPath && step.imageWidth !== null && step.imageHeight !== null
        ? [
            {
              id: newId('img'),
              kind: 'capture',
              filePath: step.screenshotPath,
              width: step.imageWidth,
              height: step.imageHeight,
              sortOrder: 0,
              annotation: step.annotation,
              beforeFilePath: step.context.beforeScreenshotPath ?? null,
              beforeWidth: step.context.beforeImageWidth ?? null,
              beforeHeight: step.context.beforeImageHeight ?? null,
              createdAt: step.createdAt,
            },
          ]
        : [];
  }
  insertStepImages(db, step.id, images);
}

function mapRevision(row: StepRevisionRow): StepRevision {
  return {
    id: row.id,
    stepId: row.step_id,
    revisionNo: row.revision_no,
    title: row.title,
    richText: JSON.parse(row.rich_text_json) as Step['richText'],
    plainText: row.plain_text,
    aiState: row.ai_state,
    textSource: row.text_source,
    reason: row.reason,
    workflowState: row.workflow_state,
    images: row.images_json ? (JSON.parse(row.images_json) as StepImage[]) : [],
    createdAt: row.created_at,
  };
}

export class StepRepository {
  constructor(private readonly db: Db) {}

  private imagesForRow(row: StepRow): StepImage[] {
    const rows = this.db
      .prepare('SELECT * FROM step_images WHERE step_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(row.id) as StepImageRow[];
    if (rows.length > 0) return rows.map(rowToStepImage);
    // 兼容尚未迁移的测试库：legacy 主图仍可见。
    if (row.screenshot_path && row.image_width !== null && row.image_height !== null) {
      return [
        {
          id: newId('img'),
          kind: 'capture',
          filePath: row.screenshot_path,
          width: row.image_width,
          height: row.image_height,
          sortOrder: 0,
          annotation: JSON.parse(row.annotation_json) as StepImage['annotation'],
          beforeFilePath: null,
          beforeWidth: null,
          beforeHeight: null,
          createdAt: row.created_at,
        },
      ];
    }
    return [];
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  insertMany(steps: Step[]): void {
    const insert = this.db.transaction((items: Step[]) => {
      for (const step of items) insertStepRow(this.db, step);
    });
    insert(steps);
  }

  listActive(tutorialId: string): Step[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM steps
         WHERE tutorial_id = ? AND deleted_at IS NULL AND merged_into_step_id IS NULL
         ORDER BY order_index ASC, created_at ASC`,
      )
      .all(tutorialId) as StepRow[];
    return rows.map((row) => rowToStep(row, this.imagesForRow(row)));
  }

  get(id: string): Step | null {
    const row = this.db.prepare('SELECT * FROM steps WHERE id = ?').get(id) as StepRow | undefined;
    return row ? rowToStep(row, this.imagesForRow(row)) : null;
  }

  /** 更新步骤的可变内容（录制期间的点击合并、输入摘要附着也走这里）；不改归属、顺序与创建时间。 */
  update(step: Step): void {
    this.db
      .prepare(
        `UPDATE steps SET
           title = @title, rich_text_json = @richTextJson, plain_text = @plainText,
           screenshot_path = @screenshotPath, image_width = @imageWidth, image_height = @imageHeight,
           annotation_json = @annotationJson, workflow_state = @workflowState, ai_state = @aiState,
           text_source = @textSource, sensitive_review = @sensitiveReview, confirmed_at = @confirmedAt,
           revision = @revision,
           context_json = @contextJson, merged_into_step_id = @mergedIntoStepId, deleted_at = @deletedAt,
           updated_at = @updatedAt
         WHERE id = @id`,
      )
      .run({
        ...step,
        richTextJson: JSON.stringify(step.richText),
        annotationJson: JSON.stringify(step.annotation),
        contextJson: JSON.stringify(step.context),
      });
    if (step.images !== undefined) {
      this.db.prepare('DELETE FROM step_images WHERE step_id = ?').run(step.id);
      insertStepImages(this.db, step.id, step.images);
    }
  }

  activeCount(tutorialId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM steps
         WHERE tutorial_id = ? AND deleted_at IS NULL AND merged_into_step_id IS NULL`,
      )
      .get(tutorialId) as { count: number };
    return row.count;
  }

  nextOrderIndex(tutorialId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(order_index), -1) + 1 AS next FROM steps WHERE tutorial_id = ?')
      .get(tutorialId) as { next: number };
    return row.next;
  }

  listScreenshotPaths(tutorialId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT screenshot_path AS path FROM steps WHERE tutorial_id = ? AND screenshot_path IS NOT NULL
         UNION SELECT i.file_path FROM step_images i JOIN steps s ON i.step_id = s.id WHERE s.tutorial_id = ?
         UNION SELECT i.before_file_path FROM step_images i JOIN steps s ON i.step_id = s.id
               WHERE s.tutorial_id = ? AND i.before_file_path IS NOT NULL`,
      )
      .all(tutorialId, tutorialId, tutorialId) as { path: string }[];
    return [...new Set(rows.map((row) => row.path))];
  }

  listAll(tutorialId: string): Step[] {
    const rows = this.db
      .prepare('SELECT * FROM steps WHERE tutorial_id = ? ORDER BY order_index ASC, created_at ASC')
      .all(tutorialId) as StepRow[];
    return rows.map((row) => rowToStep(row, this.imagesForRow(row)));
  }

  /** 在修改/写回前把旧内容与图片列表快照归档到 step_revisions（同一 revision 只保留一条）。 */
  archive(step: Step, reason: RevisionReason, now: number): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO step_revisions
           (id, step_id, revision_no, title, rich_text_json, plain_text, ai_state, text_source, reason,
            workflow_state, images_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId('rev'),
        step.id,
        step.revision,
        step.title,
        JSON.stringify(step.richText),
        step.plainText,
        step.aiState,
        step.textSource,
        reason,
        step.workflowState,
        JSON.stringify(step.images ?? []),
        now,
      );
  }

  listRevisions(stepId: string, limit = 30): StepRevision[] {
    const rows = this.db
      .prepare('SELECT * FROM step_revisions WHERE step_id = ? ORDER BY revision_no DESC LIMIT ?')
      .all(stepId, limit) as StepRevisionRow[];
    return rows.map(mapRevision);
  }

  getRevision(id: string): StepRevision | null {
    const row = this.db.prepare('SELECT * FROM step_revisions WHERE id = ?').get(id) as
      StepRevisionRow | undefined;
    return row ? mapRevision(row) : null;
  }

  /** 只调整排序，不改 revision/状态/确认时间。 */
  updateOrder(tutorialId: string, orderedIds: string[], now: number): void {
    const update = this.db.transaction((ids: string[]) => {
      const stmt = this.db.prepare(
        'UPDATE steps SET order_index = ?, updated_at = ? WHERE id = ? AND tutorial_id = ?',
      );
      ids.forEach((id, index) => stmt.run(index, now, id, tutorialId));
    });
    update(orderedIds);
  }

  setDeleted(id: string, deletedAt: number | null, now: number): void {
    this.db.prepare('UPDATE steps SET deleted_at = ?, updated_at = ? WHERE id = ?').run(deletedAt, now, id);
  }

  /** 仅 AI 状态变化（不递增 revision，不归档）。 */
  setAiState(id: string, aiState: Step['aiState'], now: number): void {
    this.db.prepare('UPDATE steps SET ai_state = ?, updated_at = ? WHERE id = ?').run(aiState, now, id);
  }
}
