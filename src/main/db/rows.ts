import type { Step } from '../../shared/schemas/step';
import type { Tutorial } from '../../shared/schemas/tutorial';

export interface TutorialRow {
  id: string;
  title: string;
  title_source: Tutorial['titleSource'];
  summary: string;
  summary_source: Tutorial['titleSource'];
  created_at: number;
  updated_at: number;
  last_export_at: number | null;
  deleted_at: number | null;
  is_sample: number;
}

export interface StepRow {
  id: string;
  tutorial_id: string;
  session_id: string | null;
  order_index: number;
  action_type: Step['actionType'];
  title: string;
  rich_text_json: string;
  plain_text: string;
  screenshot_path: string | null;
  image_width: number | null;
  image_height: number | null;
  annotation_json: string;
  workflow_state: Step['workflowState'];
  ai_state: Step['aiState'];
  text_source: Step['textSource'];
  sensitive_review: Step['sensitiveReview'];
  confirmed_at: number | null;
  revision: number;
  context_json: string;
  merged_into_step_id: string | null;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
}

function parseJson<T>(text: string, label: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`数据库中的 ${label} 不是合法 JSON`);
  }
}

export function rowToTutorial(row: TutorialRow): Tutorial {
  return {
    id: row.id,
    title: row.title,
    titleSource: row.title_source,
    summary: row.summary,
    summarySource: row.summary_source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastExportAt: row.last_export_at,
    deletedAt: row.deleted_at,
    isSample: row.is_sample === 1,
  };
}

export function rowToStep(row: StepRow): Step {
  return {
    id: row.id,
    tutorialId: row.tutorial_id,
    sessionId: row.session_id,
    orderIndex: row.order_index,
    actionType: row.action_type,
    title: row.title,
    richText: parseJson(row.rich_text_json, 'rich_text_json'),
    plainText: row.plain_text,
    screenshotPath: row.screenshot_path,
    imageWidth: row.image_width,
    imageHeight: row.image_height,
    annotation: parseJson(row.annotation_json, 'annotation_json'),
    workflowState: row.workflow_state,
    aiState: row.ai_state,
    textSource: row.text_source,
    sensitiveReview: row.sensitive_review,
    confirmedAt: row.confirmed_at ?? null,
    revision: row.revision,
    context: parseJson(row.context_json, 'context_json'),
    mergedIntoStepId: row.merged_into_step_id,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
