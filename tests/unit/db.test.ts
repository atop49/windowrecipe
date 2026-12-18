import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase, type Db } from '../../src/main/db/connection';
import { MIGRATIONS } from '../../src/main/db/migrations';
import { SessionRepository } from '../../src/main/db/sessionRepository';
import { StepRepository } from '../../src/main/db/stepRepository';
import { TutorialRepository } from '../../src/main/db/tutorialRepository';
import { buildDataPaths } from '../../src/main/paths';
import { SampleService } from '../../src/main/services/sampleService';
import { buildStep, type Step } from '../../src/shared/schemas/step';
import type { Tutorial } from '../../src/shared/schemas/tutorial';

const NOW = 1_700_000_000_000;
const openDbs: Db[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    if (db.open) db.close();
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function openMemory(): Db {
  const { db } = openDatabase(':memory:');
  openDbs.push(db);
  return db;
}

function tutorial(overrides: Partial<Tutorial> = {}): Tutorial {
  return {
    id: 'tut_000000000001',
    title: '测试教程',
    titleSource: 'manual',
    summary: '',
    summarySource: 'manual',
    createdAt: NOW,
    updatedAt: NOW,
    lastExportAt: null,
    deletedAt: null,
    isSample: false,
    ...overrides,
  };
}

function step(tutorialId: string, index: number, overrides: Partial<Step> = {}): Step {
  const screenshotPath = 'tutorials/tut_000000000001/step.png';
  const built = buildStep({
    id: `stp_test${String(index).padStart(8, '0')}`,
    tutorialId,
    sessionId: null,
    orderIndex: index,
    actionType: 'click',
    title: `第 ${index + 1} 步`,
    richText: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: `第 ${index + 1} 步` }] }],
    },
    plainText: `第 ${index + 1} 步`,
    screenshotPath,
    imageWidth: 640,
    imageHeight: 360,
    annotation: { schemaVersion: 1, image: { width: 640, height: 360 }, shapes: [], comments: [] },
    context: { target: '按钮', clickCount: 1 },
    createdAt: NOW + index,
    updatedAt: NOW + index,
  });
  return { ...built, ...overrides };
}

describe('数据库迁移与连接', () => {
  it('全新数据库迁移到最新版本，创建 8 张表与全部索引，并开启外键', () => {
    const db = openMemory();
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    const stepColumns = (db.prepare('PRAGMA table_info(steps)').all() as { name: string }[]).map(
      (column) => column.name,
    );
    expect(stepColumns).toContain('confirmed_at');
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    expect(tables).toEqual(
      [
        'ai_runs',
        'export_jobs',
        'recording_sessions',
        'settings',
        'step_images',
        'step_revisions',
        'steps',
        'tutorials',
      ].sort(),
    );
    const indexes = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'").all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    expect(indexes).toHaveLength(9);
    expect(indexes).toContain('ux_revisions_step_rev');
  });

  it('数据库中存在旧版本时，先备份再迁移', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wr-migration-'));
    tempDirs.push(dir);
    const file = join(dir, 'windowrecipe.db');
    // 先以只含 v1 的迁移脚本造出一个真实的 v1 数据库，再走升级路径。
    const first = openDatabase(file, { now: () => NOW, migrations: [MIGRATIONS[0]!] });
    new TutorialRepository(first.db).insert(tutorial());
    expect(first.db.pragma('user_version', { simple: true })).toBe(1);
    first.db.close();

    const backupDir = join(dir, 'backups');
    const upgraded = openDatabase(file, {
      backupDirectory: backupDir,
      now: () => NOW,
      migrations: [
        { version: 1, name: 'initial_schema', sql: MIGRATIONS[0]!.sql },
        { version: 2, name: 'test_only_upgrade', sql: 'ALTER TABLE tutorials ADD COLUMN backup_test TEXT;' },
      ],
    });
    openDbs.push(upgraded.db);
    expect(upgraded.migratedFrom).toBe(1);
    expect(upgraded.migratedTo).toBe(2);
    expect(upgraded.backupPath).not.toBeNull();
    expect(existsSync(upgraded.backupPath!)).toBe(true);
    const backups = readdirSync(backupDir);
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^windowrecipe-.*-v1\.db$/);
    // 备份里保留迁移前的数据，升级后的库也保留原记录。
    expect(new TutorialRepository(upgraded.db).get('tut_000000000001')?.title).toBe('测试教程');
  });

  it('拒绝打开版本高于程序支持范围的数据库', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wr-future-db-'));
    tempDirs.push(dir);
    const file = join(dir, 'windowrecipe.db');
    const first = openDatabase(file);
    first.db.pragma('user_version = 99');
    first.db.close();
    expect(() => openDatabase(file)).toThrow('高于程序支持的');
  });
});

describe('教程、步骤与会话仓储', () => {
  it('教程列表统计步骤、封面与派生状态，软删除/恢复/改名/彻底删除按约定工作', () => {
    const db = openMemory();
    const tutorials = new TutorialRepository(db);
    const steps = new StepRepository(db);
    const t1 = tutorial();
    tutorials.insert(t1);
    tutorials.insert(tutorial({ id: 'tut_ssssssssssss', title: '示例教程', isSample: true }));

    const s0 = step(t1.id, 0, { workflowState: 'confirmed' });
    const s1 = step(t1.id, 1, { workflowState: 'ai_draft' });
    const s2 = step(t1.id, 2, { workflowState: 'confirmed' });
    const merged = step(t1.id, 3, { mergedIntoStepId: s0.id });
    steps.insertMany([s0, s1, s2, merged]);

    const all = tutorials.list('library', 'all');
    const summary = all.find((item) => item.id === t1.id)!;
    expect(summary.stepCount).toBe(3);
    expect(summary.confirmedCount).toBe(2);
    expect(summary.coverPath).toBe('tutorials/tut_000000000001/step.png');
    expect(summary.derivedStatus).toBe('draft');
    expect(all[0]!.id).toBe('tut_ssssssssssss'); // 示例排在最前

    expect(tutorials.list('library', 'draft').map((item) => item.id)).toContain(t1.id);
    expect(tutorials.list('library', 'exported')).toHaveLength(0);

    db.prepare('UPDATE tutorials SET last_export_at = ?, updated_at = ? WHERE id = ?').run(
      NOW + 10,
      NOW + 10,
      t1.id,
    );
    expect(tutorials.list('library', 'exported').map((item) => item.id)).toEqual([t1.id]);
    expect(tutorials.list('library', 'draft').map((item) => item.id)).not.toContain(t1.id);
    expect(tutorials.list('library', 'draft').map((item) => item.id)).toContain('tut_ssssssssssss');

    expect(steps.listActive(t1.id)).toHaveLength(3);
    expect(steps.activeCount(t1.id)).toBe(3);
    expect(steps.nextOrderIndex(t1.id)).toBe(4); // 含已合并行，保证序号不复用
    expect(steps.listScreenshotPaths(t1.id)).toEqual(['tutorials/tut_000000000001/step.png']);

    expect(tutorials.softDelete(t1.id, NOW + 20)).toBe(true);
    expect(tutorials.softDelete(t1.id, NOW + 21)).toBe(false);
    expect(tutorials.list('library', 'all').map((item) => item.id)).not.toContain(t1.id);
    expect(tutorials.list('trash', 'all').map((item) => item.id)).toEqual([t1.id]);
    expect(tutorials.rename(t1.id, '回收站里不能改名', NOW + 22)).toBeNull();
    expect(tutorials.restore(t1.id, NOW + 23)).toBe(true);
    expect(tutorials.rename(t1.id, '新标题', NOW + 24)?.titleSource).toBe('manual');
    expect(tutorials.rename(t1.id, '新标题', NOW + 24)?.title).toBe('新标题');

    // 其他表的外键约束：删教程时步骤、会话、修订、AI 记录与导出记录级联清理。
    const sessions = new SessionRepository(db);
    sessions.insert({ id: 'ses_test0000000001', tutorialId: t1.id, status: 'stopped', startedAt: NOW });
    db.prepare(
      `INSERT INTO step_revisions (id, step_id, revision_no, title, plain_text, rich_text_json, ai_state, text_source, reason, created_at)
       VALUES ('srv_1', ?, 1, '旧标题', '旧', '{}', 'none', 'template', 'manual_edit', ?)`,
    ).run(s1.id, NOW);
    db.prepare(
      `INSERT INTO ai_runs (id, tutorial_id, kind, provider, model, prompt_version, requested_steps, succeeded_steps,
                            fallback_steps, status, created_at)
       VALUES ('air_1', ?, 'draft', 'test', 'test', 'draft-v1', 1, 0, 0, 'failed', ?)`,
    ).run(t1.id, NOW);
    db.prepare(
      `INSERT INTO export_jobs (id, tutorial_id, format, status, file_path, warnings_json, created_at)
       VALUES ('exj_1', ?, 'pdf', 'completed', '/tmp/out.pdf', '[]', ?)`,
    ).run(t1.id, NOW);

    expect(tutorials.purge(t1.id)).toBe(true);
    expect(tutorials.get(t1.id)).toBeNull();
    expect(
      (db.prepare('SELECT COUNT(*) AS c FROM steps WHERE tutorial_id = ?').get(t1.id) as { c: number }).c,
    ).toBe(0);
    expect(
      (
        db.prepare('SELECT COUNT(*) AS c FROM recording_sessions WHERE tutorial_id = ?').get(t1.id) as {
          c: number;
        }
      ).c,
    ).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS c FROM step_revisions').get() as { c: number }).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS c FROM ai_runs').get() as { c: number }).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS c FROM export_jobs').get() as { c: number }).c).toBe(0);
  });

  it('录制会话可创建、完成与查询；删除会话会保留步骤并把 session_id 置空', () => {
    const db = openMemory();
    const tutorials = new TutorialRepository(db);
    const steps = new StepRepository(db);
    const sessions = new SessionRepository(db);
    const t1 = tutorial();
    tutorials.insert(t1);
    sessions.insert({
      id: 'ses_rec0000000001',
      tutorialId: t1.id,
      status: 'recording',
      startedAt: NOW,
      meta: { hotkey: 'Ctrl+Alt+R' },
    });
    const s0 = step(t1.id, 0, { sessionId: 'ses_rec0000000001' });
    steps.insertMany([s0]);
    sessions.finish({
      id: 'ses_rec0000000001',
      status: 'stopped',
      endedAt: NOW + 5000,
      durationMs: 5000,
      eventCount: 4,
      meta: { hotkey: 'Ctrl+Alt+R' },
    });
    const ses = sessions.get('ses_rec0000000001')!;
    expect(ses.status).toBe('stopped');
    expect(ses.ended_at).toBe(NOW + 5000);
    expect(ses.duration_ms).toBe(5000);
    expect(ses.event_count).toBe(4);
    db.prepare('DELETE FROM recording_sessions WHERE id = ?').run('ses_rec0000000001');
    expect(steps.get(s0.id)?.sessionId).toBeNull();
  });

  it('数据库约束拒绝非法的截图尺寸组合', () => {
    const db = openMemory();
    new TutorialRepository(db).insert(tutorial());
    const steps = new StepRepository(db);
    expect(() => steps.insertMany([step('tut_000000000001', 0, { imageWidth: null })])).toThrow();
    expect(() => steps.insertMany([step('tut_000000000001', 0, { screenshotPath: null })])).toThrow();
  });
});

describe('示例数据服务', () => {
  it('加载示例时生成完整教程副本、复制截图，重复加载未修改副本会复用且不覆盖人工修改', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wr-samples-'));
    tempDirs.push(dir);
    const paths = buildDataPaths(dir);
    mkdirSync(paths.assetsDir, { recursive: true });
    const opened = openDatabase(paths.databaseFile, { backupDirectory: paths.backupsDir });
    openDbs.push(opened.db);
    const tutorials = new TutorialRepository(opened.db);
    const steps = new StepRepository(opened.db);
    const sessions = new SessionRepository(opened.db);
    const samples = new SampleService(
      opened.db,
      paths,
      resolve(process.cwd(), 'resources', 'samples'),
      tutorials,
      steps,
      sessions,
    );

    expect(samples.list().map((item) => item.key)).toEqual(['python-env', 'excel-rename']);
    expect(samples.list().every((item) => !item.loadedUnmodified)).toBe(true);

    // 未加载时使用未知 key 会报错。
    expect(() => samples.load('not-exist')).toThrow('未知示例');

    const excel = samples.load('excel-rename');
    expect(excel.created).toBe(1);
    expect(excel.opened).toBe(0);
    expect(excel.tutorialIds).toHaveLength(1);
    const excelId = excel.tutorialIds[0]!;
    const excelTutorial = tutorials.get(excelId)!;
    expect(excelTutorial.isSample).toBe(true);
    expect(excelTutorial.title).toBe('批量重命名实验报告');
    const excelSteps = steps.listActive(excelId);
    expect(excelSteps).toHaveLength(5);
    expect(excelSteps[2]!.context.shortcut).toBe('F2');
    expect(excelSteps[4]!.sensitiveReview).toBe('none');
    expect(excelSteps[4]!.annotation.comments).toHaveLength(1);
    expect(sessions.get(excelSteps[0]!.sessionId!)).not.toBeNull();
    expect(existsSync(join(paths.samplesAssetsDir, 'excel-files.png'))).toBe(true);
    expect(existsSync(join(paths.samplesAssetsDir, 'excel-renamed.png'))).toBe(true);

    // 再加载同一示例：复用未修改副本，不新建也不修改内容。
    const again = samples.load('excel-rename');
    expect(again).toMatchObject({ created: 0, opened: 1, tutorialIds: [excelId] });
    expect((opened.db.prepare('SELECT COUNT(*) AS c FROM tutorials').get() as { c: number }).c).toBe(1);
    expect(samples.list().find((item) => item.key === 'excel-rename')?.loadedUnmodified).toBe(true);

    // 加载 Python 示例：8 步，含确认步、批注、马赛克与回退步。
    const py = samples.load('python-env');
    expect(py.created).toBe(1);
    const pyId = py.tutorialIds[0]!;
    const pySteps = steps.listActive(pyId);
    expect(pySteps).toHaveLength(8);
    expect(pySteps.filter((item) => item.workflowState === 'confirmed')).toHaveLength(2);
    expect(pySteps.filter((item) => item.textSource === 'ai')).toHaveLength(3);
    expect(pySteps.some((item) => item.aiState === 'fallback')).toBe(true);
    expect(pySteps[3]!.annotation.comments).toHaveLength(1);
    expect(pySteps[3]!.richText.type).toBe('doc');
    expect(pySteps[6]!.annotation.shapes.filter((shape) => shape.type === 'mosaic')).toHaveLength(2);
    expect(pySteps[6]!.sensitiveReview).toBe('masked');
    expect(pySteps[0]!.screenshotPath).toBe('samples/python-env.png');
    expect(pySteps[0]!.imageWidth).toBe(1280);
    expect(existsSync(join(paths.assetsDir, 'samples', 'python-env.png'))).toBe(true);
    expect(samples.list().every((item) => item.loadedUnmodified)).toBe(true);

    // 用户改名后副本视为“已修改”：再次加载会新建副本，原副本保持不动。
    expect(tutorials.rename(pyId, '我修改过的示例', NOW + 1)?.title).toBe('我修改过的示例');
    const copy2 = samples.load('python-env');
    expect(copy2.created).toBe(1);
    expect(copy2.tutorialIds[0]).not.toBe(pyId);
    expect(tutorials.get(pyId)?.title).toBe('我修改过的示例');
    expect(tutorials.get(copy2.tutorialIds[0]!)?.title).toBe('配置 Python 开发环境');
    expect(
      (opened.db.prepare('SELECT COUNT(*) AS c FROM tutorials WHERE is_sample = 1').get() as { c: number }).c,
    ).toBe(3);

    // 软删除的示例副本不参与复用。
    const excelC = samples.load('excel-rename');
    expect(excelC.created).toBe(0);
    expect(tutorials.softDelete(excelId, NOW + 2)).toBe(true);
    const excelD = samples.load('excel-rename');
    expect(excelD.created).toBe(1);
    expect(excelD.tutorialIds[0]).not.toBe(excelId);
  });
});
