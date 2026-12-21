import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/main/db/connection';
import { StepRepository } from '../../src/main/db/stepRepository';
import { TutorialRepository } from '../../src/main/db/tutorialRepository';
import { StepService } from '../../src/main/services/stepService';
import type { DataPaths } from '../../src/main/paths';
import {
  emptyAnnotation,
  type AnnotationJson,
  type AnnotationShape,
} from '../../src/shared/schemas/annotation';
import { buildStep, type Step } from '../../src/shared/schemas/step';
import type { Tutorial } from '../../src/shared/schemas/tutorial';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const NOW = 1_700_000_000_000;
const TUTORIAL_ID = 'tut_000000000001';
const openDbs: Db[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    if (db.open) db.close();
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function plainDoc(text: string) {
  return {
    type: 'doc' as const,
    content: [{ type: 'paragraph' as const, content: [{ type: 'text' as const, text }] }],
  };
}

function mosaic(): AnnotationShape {
  return {
    id: 'shp_mask000001',
    type: 'mosaic',
    variant: 'pixelated',
    x: 20,
    y: 20,
    width: 80,
    height: 40,
    blockSize: 16,
  };
}

function makeStep(
  index: number,
  options: { withScreenshot?: boolean; annotation?: AnnotationJson } = {},
): Step {
  const id = `stp_00000000000${index + 1}`;
  // 注意 id 约定：stp_ + 12 位十六进制风格字符；测试使用合法且固定长度的 id。
  return buildStep({
    id,
    tutorialId: TUTORIAL_ID,
    sessionId: null,
    orderIndex: index,
    actionType: 'click',
    title: `步骤 ${index + 1}`,
    richText: plainDoc(`点击第 ${index + 1} 个按钮。`),
    plainText: `点击第 ${index + 1} 个按钮。`,
    screenshotPath: `tutorials/${TUTORIAL_ID}/step-${index}.png`,
    imageWidth: 640,
    imageHeight: 360,
    annotation: options.annotation ?? {
      ...emptyAnnotation(),
      image: { width: 640, height: 360 },
      shapes: [],
    },
    createdAt: NOW + index,
    updatedAt: NOW + index,
  });
}

function makeHarness(options: { steps?: Step[]; writeScreenshots?: boolean } = {}) {
  const { db } = openDatabase(':memory:');
  openDbs.push(db);
  const root = mkdtempSync(join(tmpdir(), 'wr-steps-'));
  tempDirs.push(root);
  const assetsDir = join(root, 'assets');
  const paths: DataPaths = {
    userDataDir: root,
    databaseFile: join(root, 'windowrecipe.db'),
    backupsDir: join(root, 'backups'),
    assetsDir,
    tutorialsAssetsDir: join(assetsDir, 'tutorials'),
    samplesAssetsDir: join(assetsDir, 'samples'),
    bakedAssetsDir: join(assetsDir, 'baked'),
    exportsDir: join(root, 'exports'),
    logsDir: join(root, 'logs'),
  };
  const tutorial: Tutorial = {
    id: TUTORIAL_ID,
    title: '原始标题',
    titleSource: 'template',
    summary: '原始简介',
    summarySource: 'template',
    createdAt: NOW,
    updatedAt: NOW,
    lastExportAt: null,
    deletedAt: null,
    isSample: false,
  };
  const tutorials = new TutorialRepository(db);
  tutorials.insert(tutorial);
  const stepsRepo = new StepRepository(db);
  const steps = options.steps ?? [makeStep(0), makeStep(1)];
  stepsRepo.insertMany(steps);
  if (options.writeScreenshots !== false) {
    const dir = join(assetsDir, 'tutorials', TUTORIAL_ID);
    mkdirSync(dir, { recursive: true });
    for (let index = 0; index < steps.length + 2; index++) {
      writeFileSync(join(dir, `step-${index}.png`), PNG_1X1);
    }
  }
  let clock = NOW + 100;
  const service = new StepService(stepsRepo, tutorials, paths, () => {
    clock += 1;
    return clock;
  });
  return { db, tutorial, tutorials, stepsRepo, steps, service, assetsDir };
}

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect((error as { code?: string }).code).toBe(code);
    return;
  }
  throw new Error(`expected AppError ${code}`);
}

describe('StepService 一键确认与批量应用 AI 成稿', () => {
  it('无马赛克时 confirmWithReview 一次点击写入 none 并确认，版本号不增加', () => {
    const { service, stepsRepo, steps, tutorials } = makeHarness();
    const updated = service.confirmWithReview(steps[0]!.id, 1);
    const saved = stepsRepo.get(steps[0]!.id)!;
    expect(updated.workflowState).toBe('confirmed');
    expect(updated.sensitiveReview).toBe('none');
    expect(updated.revision).toBe(1);
    expect(updated.textSource).toBe('template');
    expect(updated.confirmedAt).toBeGreaterThan(NOW);
    expect(saved).toEqual(updated);
    expect(tutorials.get(TUTORIAL_ID)!.updatedAt).toBeGreaterThan(NOW);
  });

  it('有有效马赛克时 confirmWithReview 一次点击写入 masked 并确认', () => {
    const annotated = {
      ...emptyAnnotation(),
      image: { width: 640, height: 360 },
      shapes: [mosaic()],
    };
    const { service, stepsRepo, steps, db } = makeHarness({
      steps: [makeStep(0, { annotation: annotated }), makeStep(1)],
    });
    const updated = service.confirmWithReview(steps[0]!.id, 1);
    expect(updated.workflowState).toBe('confirmed');
    expect(updated.sensitiveReview).toBe('masked');
    expect(updated.revision).toBe(1);
    expect(stepsRepo.get(steps[0]!.id)!.sensitiveReview).toBe('masked');
    // 只是确认/自查，不应产生正文修改的归档记录。
    expect(
      (
        db.prepare('SELECT COUNT(*) AS n FROM step_revisions WHERE step_id = ?').get(steps[0]!.id) as {
          n: number;
        }
      ).n,
    ).toBe(0);
  });

  it('确认门禁失败（截图文件缺失）时自查结论随事务回滚，步骤保持未检查', () => {
    const step = makeStep(0);
    step.screenshotPath = `tutorials/${TUTORIAL_ID}/missing.png`;
    const { service, stepsRepo } = makeHarness({ steps: [step], writeScreenshots: true });
    expectCode(() => service.confirmWithReview(step.id, 1), 'STEP_NOT_CONFIRMABLE');
    const saved = stepsRepo.get(step.id)!;
    expect(saved.sensitiveReview).toBe('unchecked');
    expect(saved.workflowState).toBe('ai_draft');
    expect(saved.confirmedAt).toBeNull();
  });

  it('已确认步骤修改敏感归类会退回已编辑，再一键确认即可重新确认', () => {
    const { service, steps } = makeHarness();
    const id = steps[0]!.id;
    service.confirmWithReview(id, 1);
    const reverted = service.setSensitive(id, 1, 'unchecked');
    expect(reverted.workflowState).toBe('edited');
    expect(reverted.confirmedAt).toBeNull();
    expect(reverted.revision).toBe(1);
    const confirmed = service.confirmWithReview(id, 1);
    expect(confirmed.workflowState).toBe('confirmed');
    expect(confirmed.sensitiveReview).toBe('none');
  });

  it('applyDraftBatch 在同一事务内更新标题/简介与所选步骤；截断任何冲突则整批回滚', () => {
    const { service, steps } = makeHarness();
    const ok = service.applyDraftBatch({
      tutorialId: TUTORIAL_ID,
      meta: {
        title: 'AI 新标题',
        summary: 'AI 新简介',
        baseTitle: '原始标题',
        baseSummary: '原始简介',
      },
      steps: [
        {
          stepId: steps[0]!.id,
          baseRevision: 1,
          title: 'AI 步骤 1',
          richTextJson: plainDoc('AI 改写正文 1'),
        },
        {
          stepId: steps[1]!.id,
          baseRevision: 1,
          title: 'AI 步骤 2',
          richTextJson: plainDoc('AI 改写正文 2'),
        },
      ],
    });
    expect(ok.metaApplied).toBe(true);
    expect(ok.appliedStepIds).toEqual([steps[0]!.id, steps[1]!.id]);
    expect(ok.tutorial.title).toBe('AI 新标题');
    expect(ok.tutorial.summary).toBe('AI 新简介');
    expect(ok.steps.map((step) => step.title)).toEqual(['AI 步骤 1', 'AI 步骤 2']);
    expect(ok.steps.map((step) => step.plainText)).toEqual(['AI 改写正文 1', 'AI 改写正文 2']);
    expect(ok.steps.map((step) => step.revision)).toEqual([2, 2]);
    expect(ok.steps.map((step) => step.workflowState)).toEqual(['edited', 'edited']);
    expect(ok.steps.map((step) => step.textSource)).toEqual(['manual', 'manual']);

    // 新开一个干净场景验证：第二步版本冲突（baseRevision 过期）时，标题/简介与第一步也必须回滚。
    const h = makeHarness();
    expectCode(
      () =>
        h.service.applyDraftBatch({
          tutorialId: TUTORIAL_ID,
          meta: {
            title: '不应保留的标题',
            summary: '不应保留的简介',
            baseTitle: '原始标题',
            baseSummary: '原始简介',
          },
          steps: [
            {
              stepId: h.steps[0]!.id,
              baseRevision: 1,
              title: '不应写入的步骤标题',
              richTextJson: plainDoc('不应写入的正文'),
            },
            {
              stepId: h.steps[1]!.id,
              baseRevision: 9,
              title: '冲突步骤',
              richTextJson: plainDoc('冲突正文'),
            },
          ],
        }),
      'DB_VERSION_CONFLICT',
    );
    const t = h.tutorials.get(TUTORIAL_ID)!;
    expect(t.title).toBe('原始标题');
    expect(t.summary).toBe('原始简介');
    const after = h.stepsRepo.listActive(TUTORIAL_ID);
    expect(after.map((step) => step.title)).toEqual(['步骤 1', '步骤 2']);
    expect(after.map((step) => step.revision)).toEqual([1, 1]);
    expect(after.map((step) => step.plainText)).toEqual(['点击第 1 个按钮。', '点击第 2 个按钮。']);
    expect((h.db.prepare('SELECT COUNT(*) AS n FROM step_revisions').get() as { n: number }).n).toBe(0);
  });
});
