export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATION_001_SQL = `
CREATE TABLE tutorials (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  title_source TEXT NOT NULL CHECK (title_source IN ('template', 'ai', 'manual')),
  summary TEXT NOT NULL DEFAULT '',
  summary_source TEXT NOT NULL CHECK (summary_source IN ('template', 'ai', 'manual')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_export_at INTEGER,
  deleted_at INTEGER,
  is_sample INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0, 1))
);

CREATE TABLE recording_sessions (
  id TEXT PRIMARY KEY,
  tutorial_id TEXT NOT NULL REFERENCES tutorials(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('recording', 'paused', 'stopped', 'interrupted', 'discarded')),
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  event_count INTEGER NOT NULL DEFAULT 0,
  meta_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(meta_json))
);

CREATE TABLE steps (
  id TEXT PRIMARY KEY,
  tutorial_id TEXT NOT NULL REFERENCES tutorials(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES recording_sessions(id) ON DELETE SET NULL,
  order_index INTEGER NOT NULL CHECK (order_index >= 0),
  action_type TEXT NOT NULL CHECK (action_type IN ('click', 'input', 'window_switch', 'shortcut', 'manual')),
  title TEXT NOT NULL,
  rich_text_json TEXT NOT NULL CHECK (json_valid(rich_text_json)),
  plain_text TEXT NOT NULL,
  screenshot_path TEXT,
  image_width INTEGER,
  image_height INTEGER,
  annotation_json TEXT NOT NULL CHECK (json_valid(annotation_json)),
  workflow_state TEXT NOT NULL CHECK (workflow_state IN ('ai_draft', 'edited', 'confirmed')),
  ai_state TEXT NOT NULL CHECK (ai_state IN ('none', 'generating', 'applied', 'fallback')),
  text_source TEXT NOT NULL CHECK (text_source IN ('template', 'ai', 'manual')),
  sensitive_review TEXT NOT NULL CHECK (sensitive_review IN ('unchecked', 'none', 'masked')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  context_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(context_json)),
  merged_into_step_id TEXT REFERENCES steps(id) ON DELETE SET NULL,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (screenshot_path IS NULL AND image_width IS NULL AND image_height IS NULL)
    OR (
      screenshot_path IS NOT NULL
      AND image_width IS NOT NULL AND image_width > 0
      AND image_height IS NOT NULL AND image_height > 0
    )
  ),
  CHECK (merged_into_step_id IS NULL OR merged_into_step_id <> id)
);

CREATE TABLE step_revisions (
  id TEXT PRIMARY KEY,
  step_id TEXT NOT NULL REFERENCES steps(id) ON DELETE CASCADE,
  revision_no INTEGER NOT NULL CHECK (revision_no >= 1),
  title TEXT NOT NULL,
  rich_text_json TEXT NOT NULL CHECK (json_valid(rich_text_json)),
  plain_text TEXT NOT NULL,
  ai_state TEXT NOT NULL CHECK (ai_state IN ('none', 'generating', 'applied', 'fallback')),
  text_source TEXT NOT NULL CHECK (text_source IN ('template', 'ai', 'manual')),
  reason TEXT NOT NULL CHECK (reason IN ('ai_draft', 'manual_edit', 'regenerate', 'merge', 'split', 'restore')),
  workflow_state TEXT CHECK (workflow_state IN ('ai_draft', 'edited', 'confirmed')),
  created_at INTEGER NOT NULL,
  UNIQUE (step_id, revision_no)
);

CREATE TABLE ai_runs (
  id TEXT PRIMARY KEY,
  tutorial_id TEXT NOT NULL REFERENCES tutorials(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('draft', 'cover')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  requested_steps INTEGER NOT NULL DEFAULT 0,
  succeeded_steps INTEGER NOT NULL DEFAULT 0,
  fallback_steps INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  latency_ms INTEGER,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE TABLE export_jobs (
  id TEXT PRIMARY KEY,
  tutorial_id TEXT NOT NULL REFERENCES tutorials(id) ON DELETE CASCADE,
  format TEXT NOT NULL CHECK (format IN ('pdf', 'html', 'md')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  file_path TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(warnings_json)),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_tutorials_list ON tutorials(deleted_at, updated_at DESC);
CREATE INDEX idx_sessions_tutorial ON recording_sessions(tutorial_id, started_at DESC);
CREATE INDEX idx_steps_order ON steps(tutorial_id, deleted_at, merged_into_step_id, order_index);
CREATE INDEX idx_steps_session ON steps(session_id);
CREATE INDEX idx_steps_merged ON steps(merged_into_step_id);
CREATE INDEX ux_revisions_step_rev ON step_revisions(step_id, revision_no);
CREATE INDEX idx_ai_runs_tutorial ON ai_runs(tutorial_id, created_at DESC);
CREATE INDEX idx_export_jobs_tutorial ON export_jobs(tutorial_id, created_at DESC);
`;

const MIGRATION_002_SQL = `
ALTER TABLE steps ADD COLUMN confirmed_at INTEGER;
`;

const MIGRATION_003_SQL = `
CREATE TABLE export_jobs_v3 (
  id TEXT PRIMARY KEY,
  tutorial_id TEXT NOT NULL REFERENCES tutorials(id) ON DELETE CASCADE,
  format TEXT NOT NULL CHECK (format IN ('pdf', 'html', 'md')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
  file_path TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(warnings_json)),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);
INSERT INTO export_jobs_v3 (id, tutorial_id, format, status, file_path, warnings_json, error_code, created_at, completed_at)
  SELECT id, tutorial_id, format, status, file_path, warnings_json, error_code, created_at, completed_at FROM export_jobs;
DROP TABLE export_jobs;
ALTER TABLE export_jobs_v3 RENAME TO export_jobs;
CREATE INDEX idx_export_jobs_tutorial ON export_jobs(tutorial_id, created_at DESC);
`;

// v4：扩展 steps.action_type 的 CHECK。SQLite 不支持修改 CHECK，只能重建；重建期间先备份
// step_revisions 与自引用，避免 DROP TABLE 时的外键级联删除历史版本和合并后的引用。
const MIGRATION_004_SQL = `
CREATE TEMP TABLE _rev_backup AS SELECT * FROM step_revisions;
DROP TABLE step_revisions;
CREATE TABLE steps_v4 (
  id TEXT PRIMARY KEY,
  tutorial_id TEXT NOT NULL REFERENCES tutorials(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES recording_sessions(id) ON DELETE SET NULL,
  order_index INTEGER NOT NULL CHECK (order_index >= 0),
  action_type TEXT NOT NULL CHECK (action_type IN (
    'click', 'right_click', 'drag', 'scroll', 'key', 'input', 'window_switch', 'shortcut', 'manual'
  )),
  title TEXT NOT NULL,
  rich_text_json TEXT NOT NULL CHECK (json_valid(rich_text_json)),
  plain_text TEXT NOT NULL,
  screenshot_path TEXT,
  image_width INTEGER,
  image_height INTEGER,
  annotation_json TEXT NOT NULL CHECK (json_valid(annotation_json)),
  workflow_state TEXT NOT NULL CHECK (workflow_state IN ('ai_draft', 'edited', 'confirmed')),
  ai_state TEXT NOT NULL CHECK (ai_state IN ('none', 'generating', 'applied', 'fallback')),
  text_source TEXT NOT NULL CHECK (text_source IN ('template', 'ai', 'manual')),
  sensitive_review TEXT NOT NULL CHECK (sensitive_review IN ('unchecked', 'none', 'masked')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  context_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(context_json)),
  merged_into_step_id TEXT REFERENCES steps_v4(id) ON DELETE SET NULL,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  CHECK (
    (screenshot_path IS NULL AND image_width IS NULL AND image_height IS NULL)
    OR (
      screenshot_path IS NOT NULL
      AND image_width IS NOT NULL AND image_width > 0
      AND image_height IS NOT NULL AND image_height > 0
    )
  ),
  CHECK (merged_into_step_id IS NULL OR merged_into_step_id <> id)
);
INSERT INTO steps_v4 (id, tutorial_id, session_id, order_index, action_type, title, rich_text_json, plain_text,
  screenshot_path, image_width, image_height, annotation_json, workflow_state, ai_state, text_source,
  sensitive_review, revision, context_json, merged_into_step_id, deleted_at, created_at, updated_at, confirmed_at)
  SELECT id, tutorial_id, session_id, order_index, action_type, title, rich_text_json, plain_text,
    screenshot_path, image_width, image_height, annotation_json, workflow_state, ai_state, text_source,
    sensitive_review, revision, context_json, merged_into_step_id, deleted_at, created_at, updated_at, confirmed_at
  FROM steps;
DROP TABLE steps;
ALTER TABLE steps_v4 RENAME TO steps;
CREATE TABLE step_revisions (
  id TEXT PRIMARY KEY,
  step_id TEXT NOT NULL REFERENCES steps(id) ON DELETE CASCADE,
  revision_no INTEGER NOT NULL CHECK (revision_no >= 1),
  title TEXT NOT NULL,
  rich_text_json TEXT NOT NULL CHECK (json_valid(rich_text_json)),
  plain_text TEXT NOT NULL,
  ai_state TEXT NOT NULL CHECK (ai_state IN ('none', 'generating', 'applied', 'fallback')),
  text_source TEXT NOT NULL CHECK (text_source IN ('template', 'ai', 'manual')),
  reason TEXT NOT NULL CHECK (reason IN ('ai_draft', 'manual_edit', 'regenerate', 'merge', 'split', 'restore')),
  workflow_state TEXT CHECK (workflow_state IN ('ai_draft', 'edited', 'confirmed')),
  created_at INTEGER NOT NULL,
  UNIQUE (step_id, revision_no)
);
INSERT INTO step_revisions SELECT * FROM _rev_backup;
DROP TABLE _rev_backup;
CREATE INDEX idx_steps_order ON steps(tutorial_id, deleted_at, merged_into_step_id, order_index);
CREATE INDEX idx_steps_session ON steps(session_id);
CREATE INDEX idx_steps_merged ON steps(merged_into_step_id);
CREATE INDEX ux_revisions_step_rev ON step_revisions(step_id, revision_no);
`;

export const MIGRATIONS: Migration[] = [
  { version: 1, name: 'initial_schema', sql: MIGRATION_001_SQL },
  { version: 2, name: 'step_confirmed_at', sql: MIGRATION_002_SQL },
  { version: 3, name: 'export_jobs_cancelled', sql: MIGRATION_003_SQL },
  { version: 4, name: 'actions_pointer_scroll_key', sql: MIGRATION_004_SQL },
  {
    version: 5,
    name: 'ai_run_review_organize_kinds',
    sql: `
CREATE TABLE ai_runs_v5 (
  id TEXT PRIMARY KEY,
  tutorial_id TEXT NOT NULL REFERENCES tutorials(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('draft', 'cover', 'review', 'organize')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  requested_steps INTEGER NOT NULL DEFAULT 0,
  succeeded_steps INTEGER NOT NULL DEFAULT 0,
  fallback_steps INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  latency_ms INTEGER,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
INSERT INTO ai_runs_v5 (id, tutorial_id, kind, provider, model, prompt_version, requested_steps,
  succeeded_steps, fallback_steps, status, latency_ms, error_code, created_at, finished_at)
  SELECT id, tutorial_id, kind, provider, model, prompt_version, requested_steps,
    succeeded_steps, fallback_steps, status, latency_ms, error_code, created_at, finished_at FROM ai_runs;
DROP TABLE ai_runs;
ALTER TABLE ai_runs_v5 RENAME TO ai_runs;
CREATE INDEX idx_ai_runs_tutorial ON ai_runs(tutorial_id, created_at DESC);
    `,
  },
  {
    version: 6,
    name: 'step_images_and_deep_draft',
    sql: `
CREATE TABLE step_images (
  id TEXT PRIMARY KEY,
  step_id TEXT NOT NULL REFERENCES steps(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('capture', 'added')),
  file_path TEXT NOT NULL,
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  annotation_json TEXT NOT NULL CHECK (json_valid(annotation_json)),
  before_file_path TEXT,
  before_width INTEGER,
  before_height INTEGER,
  created_at INTEGER NOT NULL
);
INSERT INTO step_images (id, step_id, kind, file_path, width, height, sort_order, annotation_json,
  before_file_path, before_width, before_height, created_at)
  SELECT 'img_' || lower(substr(hex(randomblob(6)), 1, 12)), id, 'capture', screenshot_path,
    image_width, image_height, 0, annotation_json,
    json_extract(context_json, '$.beforeScreenshotPath'),
    json_extract(context_json, '$.beforeImageWidth'),
    json_extract(context_json, '$.beforeImageHeight'), created_at
  FROM steps WHERE screenshot_path IS NOT NULL;
CREATE INDEX idx_step_images_step ON step_images(step_id, sort_order);
ALTER TABLE step_revisions ADD COLUMN images_json TEXT;
CREATE TABLE ai_runs_v6 (
  id TEXT PRIMARY KEY,
  tutorial_id TEXT NOT NULL REFERENCES tutorials(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('draft', 'cover', 'review', 'organize', 'deep_draft')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  requested_steps INTEGER NOT NULL DEFAULT 0,
  succeeded_steps INTEGER NOT NULL DEFAULT 0,
  fallback_steps INTEGER NOT NULL DEFAULT 0,
  images_sent INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  latency_ms INTEGER,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
INSERT INTO ai_runs_v6 (id, tutorial_id, kind, provider, model, prompt_version, requested_steps,
  succeeded_steps, fallback_steps, images_sent, status, latency_ms, error_code, created_at, finished_at)
  SELECT id, tutorial_id, kind, provider, model, prompt_version, requested_steps,
    succeeded_steps, fallback_steps, 0, status, latency_ms, error_code, created_at, finished_at FROM ai_runs;
DROP TABLE ai_runs;
ALTER TABLE ai_runs_v6 RENAME TO ai_runs;
CREATE INDEX idx_ai_runs_tutorial ON ai_runs(tutorial_id, created_at DESC);
`,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;
