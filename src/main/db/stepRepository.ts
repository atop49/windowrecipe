import type { Step } from '../../shared/schemas/step';
import type { Db } from './connection';
import { rowToStep, type StepRow } from './rows';

export interface InsertStepParams {
  id: string;
  tutorialId: string;
  sessionId: string | null;
  orderIndex: number;
  actionType: Step['actionType'];
  title: string;
  richText: Step['richText'];
  plainText: string;
  screenshotPath: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  annotation: Step['annotation'];
  workflowState: Step['workflowState'];
  aiState: Step['aiState'];
  textSource: Step['textSource'];
  sensitiveReview: Step['sensitiveReview'];
  revision: number;
  context: Step['context'];
  mergedIntoStepId: string | null;
  createdAt: number;
  updatedAt: number;
}

export function insertStepRow(db: Db, step: Step): void {
  db.prepare(
    `INSERT INTO steps (id, tutorial_id, session_id, order_index, action_type, title, rich_text_json, plain_text,
                        screenshot_path, image_width, image_height, annotation_json, workflow_state, ai_state,
                        text_source, sensitive_review, revision, context_json, merged_into_step_id, deleted_at,
                        created_at, updated_at)
     VALUES (@id, @tutorialId, @sessionId, @orderIndex, @actionType, @title, @richTextJson, @plainText,
             @screenshotPath, @imageWidth, @imageHeight, @annotationJson, @workflowState, @aiState,
             @textSource, @sensitiveReview, @revision, @contextJson, @mergedIntoStepId, @deletedAt,
             @createdAt, @updatedAt)`,
  ).run({
    ...step,
    richTextJson: JSON.stringify(step.richText),
    annotationJson: JSON.stringify(step.annotation),
    contextJson: JSON.stringify(step.context),
    deletedAt: step.deletedAt,
  });
}

export class StepRepository {
  constructor(private readonly db: Db) {}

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
    return rows.map(rowToStep);
  }

  get(id: string): Step | null {
    const row = this.db.prepare('SELECT * FROM steps WHERE id = ?').get(id) as StepRow | undefined;
    return row ? rowToStep(row) : null;
  }

  /** 更新步骤的可变内容（录制期间的点击合并、输入摘要附着也走这里）；不改归属、顺序与创建时间。 */
  update(step: Step): void {
    this.db
      .prepare(
        `UPDATE steps SET
           title = @title, rich_text_json = @richTextJson, plain_text = @plainText,
           screenshot_path = @screenshotPath, image_width = @imageWidth, image_height = @imageHeight,
           annotation_json = @annotationJson, workflow_state = @workflowState, ai_state = @aiState,
           text_source = @textSource, sensitive_review = @sensitiveReview, revision = @revision,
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
        'SELECT DISTINCT screenshot_path AS path FROM steps WHERE tutorial_id = ? AND screenshot_path IS NOT NULL',
      )
      .all(tutorialId) as { path: string }[];
    return rows.map((row) => row.path);
  }

  listAll(tutorialId: string): Step[] {
    const rows = this.db
      .prepare('SELECT * FROM steps WHERE tutorial_id = ? ORDER BY order_index ASC, created_at ASC')
      .all(tutorialId) as StepRow[];
    return rows.map(rowToStep);
  }
}
