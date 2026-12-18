import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/main/db/connection';
import { StepRepository } from '../../src/main/db/stepRepository';
import { TutorialRepository } from '../../src/main/db/tutorialRepository';
import { AiRunRepository } from '../../src/main/db/aiRunRepository';
import { ExportJobRepository } from '../../src/main/db/exportJobRepository';
import { buildDataPaths } from '../../src/main/paths';
import { OverviewService } from '../../src/main/services/overviewService';
import { buildStep, type Step } from '../../src/shared/schemas/step';
import type { Tutorial } from '../../src/shared/schemas/tutorial';

const NOW = 1_700_000_000_000;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'wr-overview-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const paths = buildDataPaths(root);
  mkdirSync(paths.assetsDir, { recursive: true });
  const { db } = openDatabase(':memory:');
  cleanups.push(() => {
    if (db.open) db.close();
  });
  return { root, paths, db };
}

function tutorial(id: string, overrides: Partial<Tutorial> = {}): Tutorial {
  return {
    id,
    title: `教程 ${id}`,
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
  return buildStep({
    id: `stp_${tutorialId.slice(-6)}${String(index).padStart(6, '0')}`,
    tutorialId,
    sessionId: null,
    orderIndex: index,
    actionType: 'click',
    title: `步骤 ${index + 1}`,
    richText: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: `步骤 ${index + 1}` }] }],
    },
    plainText: `步骤 ${index + 1}`,
    screenshotPath: `tutorials/${tutorialId}/step-${index}.png`,
    imageWidth: 640,
    imageHeight: 360,
    annotation: {
      schemaVersion: 1,
      image: { width: 640, height: 360 },
      shapes: [],
      comments: [],
    },
    context: { target: '按钮', clickCount: 1 },
    createdAt: NOW + index,
    updatedAt: NOW + index,
    ...overrides,
  });
}

function writeShot(assetsDir: string, relative: string): void {
  const file = join(assetsDir, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
}

describe('OverviewService（本地只读质量 / AI 使用概览）', () => {
  it('统计教程/步骤质量、AI 运行、导出记录并提供最近运行', () => {
    const { paths, db } = setup();
    const tutorials = new TutorialRepository(db);
    const steps = new StepRepository(db);
    const aiRuns = new AiRunRepository(db);
    const exports = new ExportJobRepository(db);

    const partial = 'tut_aaaaaaaaaa01';
    const ready = 'tut_bbbbbbbbbb02';
    const trashed = 'tut_cccccccccc03';
    tutorials.insert(tutorial(partial));
    tutorials.insert(tutorial(ready));
    tutorials.insert(tutorial(trashed, { deletedAt: NOW + 5 }));

    writeShot(paths.assetsDir, `tutorials/${partial}/step-0.png`);
    writeShot(paths.assetsDir, `tutorials/${ready}/step-0.png`);
    steps.insertMany([
      step(partial, 0, { workflowState: 'confirmed', sensitiveReview: 'none' }),
      step(partial, 1, { workflowState: 'edited', sensitiveReview: 'unchecked' }),
      step(ready, 0, { workflowState: 'confirmed', sensitiveReview: 'none' }),
      step(trashed, 0, { workflowState: 'edited', sensitiveReview: 'unchecked' }),
    ]);

    const run1 = aiRuns.create({
      tutorialId: partial,
      kind: 'organize',
      provider: 'deepseek',
      model: 'deepseek-chat',
      promptVersion: 'organize-v1',
      requestedSteps: 2,
      now: NOW + 10,
    });
    aiRuns.finish(run1, {
      status: 'completed',
      succeededSteps: 1,
      fallbackSteps: 0,
      latencyMs: 100,
      errorCode: null,
      now: NOW + 11,
    });
    const run2 = aiRuns.create({
      tutorialId: partial,
      kind: 'review',
      provider: 'qwen',
      model: 'qwen-vl-plus',
      promptVersion: 'review-v1',
      requestedSteps: 1,
      now: NOW + 20,
    });
    aiRuns.finish(run2, {
      status: 'failed',
      succeededSteps: 0,
      fallbackSteps: 1,
      latencyMs: 300,
      errorCode: 'AI_TIMEOUT',
      now: NOW + 21,
    });
    const run3 = aiRuns.create({
      tutorialId: ready,
      kind: 'draft',
      provider: 'deepseek',
      model: 'deepseek-chat',
      promptVersion: 'draft-v1',
      requestedSteps: 1,
      now: NOW + 30,
    });
    aiRuns.finish(run3, {
      status: 'cancelled',
      succeededSteps: 0,
      fallbackSteps: 1,
      latencyMs: null as unknown as number,
      errorCode: 'AI_CANCELLED',
      now: NOW + 31,
    });
    aiRuns.create({
      tutorialId: ready,
      kind: 'cover',
      provider: 'deepseek',
      model: 'deepseek-chat',
      promptVersion: 'cover-v1',
      requestedSteps: 1,
      now: NOW + 40,
    });

    const job1 = exports.create({ tutorialId: partial, format: 'pdf', now: NOW });
    exports.finish(job1.id, {
      status: 'completed',
      filePath: 'x.pdf',
      warnings: [],
      errorCode: null,
      completedAt: NOW + 1,
    });
    const job2 = exports.create({ tutorialId: partial, format: 'md', now: NOW });
    exports.finish(job2.id, {
      status: 'failed',
      filePath: null,
      warnings: [],
      errorCode: 'EXP_WRITE_FAILED',
      completedAt: NOW + 2,
    });
    const job3 = exports.create({ tutorialId: ready, format: 'html', now: NOW });
    exports.finish(job3.id, {
      status: 'cancelled',
      filePath: null,
      warnings: [],
      errorCode: 'EXP_CANCELLED',
      completedAt: NOW + 3,
    });

    const service = new OverviewService({
      db,
      paths,
      aiRuns,
      now: () => NOW + 9999,
    });
    const data = service.get();
    expect(data.generatedAt).toBe(NOW + 9999);
    expect(data.tutorials).toEqual({
      total: 2,
      trashed: 1,
      steps: 3,
      confirmed: 2,
      draft: 0,
      edited: 1,
      sensitiveUnchecked: 1,
      missingScreenshots: 1,
      ready: 1,
    });
    expect(data.ai).toEqual({
      total: 4,
      completed: 1,
      failed: 1,
      cancelled: 1,
      running: 1,
      review: 1,
      organize: 1,
      successRate: 1 / 3,
      avgLatencyMs: 200,
    });
    expect(data.exports).toEqual({
      total: 3,
      completed: 1,
      failed: 1,
      cancelled: 1,
      pdf: 1,
      html: 1,
      md: 1,
    });
    expect(data.recentRuns).toHaveLength(4);
    expect(data.recentRuns.map((run) => run.kind)).toContain('organize');
    // 多次读取结果稳定，且不产生任何写入
    const again = service.get();
    expect(again.tutorials).toEqual(data.tutorials);
    expect(again.ai).toEqual(data.ai);
    expect(again.exports).toEqual(data.exports);
  });

  it('空数据库：计数为 0，成功率与平均耗时为 null', () => {
    const { paths, db } = setup();
    const service = new OverviewService({
      db,
      paths,
      aiRuns: new AiRunRepository(db),
      now: () => NOW,
    });
    const data = service.get();
    expect(data.tutorials.total).toBe(0);
    expect(data.tutorials.ready).toBe(0);
    expect(data.ai.successRate).toBeNull();
    expect(data.ai.avgLatencyMs).toBeNull();
    expect(data.exports.total).toBe(0);
    expect(data.recentRuns).toEqual([]);
  });
});
