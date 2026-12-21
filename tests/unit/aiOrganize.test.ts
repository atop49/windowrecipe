import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from '../../src/main/db/connection';
import { StepRepository } from '../../src/main/db/stepRepository';
import { TutorialRepository } from '../../src/main/db/tutorialRepository';
import { AiRunRepository } from '../../src/main/db/aiRunRepository';
import type { AiClient, ChatMessage } from '../../src/main/services/ai/aiClient';
import type { AiRuntimeConfig, AiSettingsService } from '../../src/main/services/ai/aiSettingsService';
import { AiOrganizeService, ORGANIZE_SYSTEM_PROMPT } from '../../src/main/services/ai/aiOrganize';
import type { AiOrganizeSuggestion } from '../../src/shared/types';
import { buildStep, type Step } from '../../src/shared/schemas/step';
import type { Tutorial } from '../../src/shared/schemas/tutorial';

const openDbs: Db[] = [];
afterEach(() => {
  for (const db of openDbs.splice(0)) {
    if (db.open) db.close();
  }
});

const NOW = 1_700_000_000_000;

function seedTutorial(db: Db, overrides: Partial<Tutorial> = {}): Tutorial {
  const tutorial: Tutorial = {
    id: 'tut_000000000001',
    title: '整理测试教程',
    titleSource: 'manual',
    summary: '简介',
    summarySource: 'manual',
    createdAt: NOW,
    updatedAt: NOW,
    lastExportAt: null,
    deletedAt: null,
    isSample: false,
    ...overrides,
  };
  new TutorialRepository(db).insert(tutorial);
  return tutorial;
}

function makeStep(tutorialId: string, index: number, text: string, id?: string): Step {
  return buildStep({
    id: id ?? `stp_0000000000${String(index).padStart(2, '0')}`,
    tutorialId,
    sessionId: null,
    orderIndex: index,
    actionType: 'click',
    title: `步骤 ${index + 1}`,
    richText: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    },
    plainText: text,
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
  });
}

function makeHarness(options: { steps?: Step[]; output?: unknown; fail?: string } = {}) {
  const { db } = openDatabase(':memory:');
  openDbs.push(db);
  const tutorialsRepo = new TutorialRepository(db);
  const tutorial = seedTutorial(db);
  const stepsRepo = new StepRepository(db);
  const steps = options.steps ?? [
    makeStep(tutorial.id, 0, '打开设置窗口'),
    makeStep(tutorial.id, 1, '在设置窗口中找到外观选项'),
    makeStep(tutorial.id, 2, '切换主题'),
  ];
  stepsRepo.insertMany(steps);
  const runs = new AiRunRepository(db);
  const complete = vi.fn(async () =>
    options.fail
      ? Promise.reject(new Error(options.fail))
      : JSON.stringify(
          options.output ?? {
            suggestions: [
              {
                kind: 'merge',
                stepIds: [steps[0]!.id, steps[1]!.id],
                title: '打开设置并选择外观',
                description: '在设置窗口中找到外观选项。',
                reason: '前两步是连续动作',
                confidence: 'high',
              },
              {
                kind: 'split',
                stepId: steps[2]!.id,
                firstTitle: '切换主题',
                firstDescription: '选择主题。',
                secondTitle: '确认修改',
                secondDescription: '点击确定保存。',
                reason: '正文包含两个动作',
                confidence: 'medium',
              },
              {
                kind: 'complete',
                title: '关闭设置窗口',
                description: '确认修改后关闭窗口。',
                reason: '结尾缺少关闭动作',
                confidence: 'low',
              },
            ],
          },
        ),
  );
  const client = { complete } as unknown as AiClient;
  const settings = {
    requireConfig: vi.fn(
      () =>
        ({
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-chat',
          apiKey: 'sk-test',
          provider: 'deepseek',
          enabled: true,
          autoDraft: false,
          sendWindowTitle: false,
        }) satisfies AiRuntimeConfig,
    ),
  } as unknown as AiSettingsService;
  const service = new AiOrganizeService({
    tutorials: tutorialsRepo,
    steps: stepsRepo,
    settings,
    client,
    runs,
    now: () => NOW + 100,
  });
  return { db, tutorial, stepsRepo, tutorialsRepo, runs, complete, service, steps };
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

describe('AiOrganizeService（AI 整理建议，只读生成 + 人工确认后应用）', () => {
  it('生成建议：只发教程与步骤摘要，最多保留 6 条并写 organize 运行记录', async () => {
    const { service, complete, runs, steps, stepsRepo } = makeHarness();
    const result = await service.organize({ tutorialId: 'tut_000000000001' });
    expect(result.suggestions.length).toBe(3);
    expect(result.suggestions.map((item) => item.kind)).toEqual(['merge', 'split', 'complete']);
    expect(result.suggestions[0]!.confidence).toBe('high');
    expect(result.model).toBe('deepseek-chat');
    expect(result.baseRevisions).toEqual({
      [steps[0]!.id]: 1,
      [steps[1]!.id]: 1,
      [steps[2]!.id]: 1,
    });

    expect(complete).toHaveBeenCalledTimes(1);
    const messages = (complete.mock.calls[0] as unknown[])[1] as ChatMessage[];
    expect(messages[0]!.content).toBe(ORGANIZE_SYSTEM_PROMPT);
    const user = String(messages[1]!.content);
    expect(user).toContain('步骤 1');
    expect(user).toContain('打开设置窗口');
    expect(user).toContain('"hasScreenshot":true');

    const logs = runs.listRecent('tut_000000000001');
    expect(logs[0]!.kind).toBe('organize');
    expect(logs[0]!.status).toBe('completed');
    expect(logs[0]!.succeededSteps).toBe(3);
    // 只生成建议，不改动步骤
    const after = stepsRepo.listActive('tut_000000000001');
    expect(after.map((step) => step.revision)).toEqual([1, 1, 1]);
  });

  it('应用合并：保留首步、合入次步并归档，后续步骤序号前移', () => {
    const { service, stepsRepo, steps, db } = makeHarness();
    const suggestion: AiOrganizeSuggestion = {
      id: 'sug_merge_000001',
      kind: 'merge',
      stepIds: [steps[0]!.id, steps[1]!.id],
      title: '打开设置并选择外观',
      description: '合并后的描述。',
      reason: '相邻步骤',
      confidence: 'high',
    };
    const result = service.applyOrganize({
      tutorialId: 'tut_000000000001',
      baseRevisions: { [steps[0]!.id]: 1, [steps[1]!.id]: 1 },
      suggestion,
    });
    expect(result.steps.map((step) => step.id)).toEqual([steps[0]!.id, steps[2]!.id]);
    const primary = stepsRepo.get(steps[0]!.id)!;
    expect(primary.title).toBe('打开设置并选择外观');
    expect(primary.plainText).toBe('合并后的描述。');
    expect(primary.workflowState).toBe('edited');
    expect(primary.revision).toBe(2);
    expect(primary.screenshotPath).toBe(steps[0]!.screenshotPath);
    const secondary = stepsRepo.get(steps[1]!.id)!;
    expect(secondary.mergedIntoStepId).toBe(primary.id);
    expect(secondary.deletedAt).not.toBeNull();
    const reasons = (
      db.prepare('SELECT reason FROM step_revisions WHERE step_id = ?').all(steps[0]!.id) as {
        reason: string;
      }[]
    ).map((row) => row.reason);
    expect(reasons).toContain('merge');
    expect(
      (
        db.prepare('SELECT reason FROM step_revisions WHERE step_id = ?').all(steps[1]!.id) as {
          reason: string;
        }[]
      ).map((row) => row.reason),
    ).toContain('merge');
  });

  it('应用拆分：原步改为前半段，生成无截图的后继步骤', () => {
    const { service, stepsRepo, steps } = makeHarness();
    const suggestion: AiOrganizeSuggestion = {
      id: 'sug_split_000001',
      kind: 'split',
      stepId: steps[2]!.id,
      firstTitle: '切换主题',
      firstDescription: '选择主题。',
      secondTitle: '确认修改',
      secondDescription: '点击确定保存。',
      reason: '正文包含两个动作',
      confidence: 'medium',
    };
    const result = service.applyOrganize({
      tutorialId: 'tut_000000000001',
      baseRevisions: { [steps[2]!.id]: 1 },
      suggestion,
    });
    expect(result.steps.length).toBe(4);
    const after = result.steps.find((step) => step.id === steps[2]!.id)!;
    expect(after.title).toBe('切换主题');
    expect(after.plainText).toBe('选择主题。');
    expect(after.revision).toBe(2);
    const created = result.steps.find(
      (step) => step.id !== steps[0]!.id && step.id !== steps[1]!.id && step.id !== steps[2]!.id,
    )!;
    expect(created.title).toBe('确认修改');
    expect(created.screenshotPath).toBeNull();
    expect(created.context.splitFromStepId).toBe(steps[2]!.id);
    expect(created.orderIndex).toBe(3);
    expect(stepsRepo.get(created.id)!.workflowState).toBe('edited');
  });

  it('应用补全：在末尾追加一个手动步骤', () => {
    const { service, stepsRepo } = makeHarness();
    const suggestion: AiOrganizeSuggestion = {
      id: 'sug_complete_000001',
      kind: 'complete',
      title: '关闭设置窗口',
      description: '确认修改后关闭窗口。',
      reason: '结尾缺少关闭动作',
      confidence: 'low',
    };
    const result = service.applyOrganize({
      tutorialId: 'tut_000000000001',
      baseRevisions: {},
      suggestion,
    });
    expect(result.steps.length).toBe(4);
    const last = result.steps[result.steps.length - 1]!;
    expect(last.title).toBe('关闭设置窗口');
    expect(last.actionType).toBe('manual');
    expect(last.screenshotPath).toBeNull();
    expect(last.orderIndex).toBe(3);
    expect(stepsRepo.get(last.id)!.workflowState).toBe('edited');
    expect(result.steps.map((step) => step.orderIndex)).toEqual([0, 1, 2, 3]);
  });

  it('版本冲突：baseRevisions 过期时不改动数据', () => {
    const { service, stepsRepo, steps } = makeHarness();
    const before = stepsRepo.listActive('tut_000000000001');
    expectCode(
      () =>
        service.applyOrganize({
          tutorialId: 'tut_000000000001',
          baseRevisions: { [steps[0]!.id]: 9, [steps[1]!.id]: 1 },
          suggestion: {
            id: 'sug_merge_000002',
            kind: 'merge',
            stepIds: [steps[0]!.id, steps[1]!.id],
            title: '标题',
            description: '描述。',
            reason: '测试',
            confidence: 'high',
          },
        }),
      'DB_VERSION_CONFLICT',
    );
    const after = stepsRepo.listActive('tut_000000000001');
    expect(after.map((step) => step.id)).toEqual(before.map((step) => step.id));
    expect(stepsRepo.get(steps[0]!.id)!.revision).toBe(1);
  });

  it('非相邻步骤的合并建议被拒绝（返回稳定错误并保持原状）', () => {
    const { service, stepsRepo, steps } = makeHarness();
    expect(() =>
      service.applyOrganize({
        tutorialId: 'tut_000000000001',
        baseRevisions: { [steps[0]!.id]: 1, [steps[2]!.id]: 1 },
        suggestion: {
          id: 'sug_merge_000003',
          kind: 'merge',
          stepIds: [steps[0]!.id, steps[2]!.id],
          title: '标题',
          description: '描述。',
          reason: '测试',
          confidence: 'low',
        },
      }),
    ).toThrow();
    expect(stepsRepo.listActive('tut_000000000001').length).toBe(3);
  });

  it('空教程不调用模型，返回稳定错误', async () => {
    const { service, complete } = makeHarness({ steps: [] });
    await expect(service.organize({ tutorialId: 'tut_000000000001' })).rejects.toThrow();
    expect(complete).not.toHaveBeenCalled();
  });

  it('模型输出格式非法时抛 AI_BAD_RESPONSE，并写入 failed 运行记录', async () => {
    const { service, runs } = makeHarness({ output: { suggestions: 'not-an-array' } });
    await expect(service.organize({ tutorialId: 'tut_000000000001' })).rejects.toMatchObject({
      code: 'AI_BAD_RESPONSE',
    });
    const logs = runs.listRecent('tut_000000000001');
    expect(logs[0]!.kind).toBe('organize');
    expect(logs[0]!.status).toBe('failed');
  });

  it('批量应用：同一事务内应用不重叠的合并与拆分建议，只需一次确认', () => {
    const { service, stepsRepo, steps } = makeHarness();
    const merge: AiOrganizeSuggestion = {
      id: 'sug_merge_000001',
      kind: 'merge',
      stepIds: [steps[0]!.id, steps[1]!.id],
      title: '打开设置并选择外观',
      description: '合并后的描述。',
      reason: '相邻步骤',
      confidence: 'high',
    };
    const split: AiOrganizeSuggestion = {
      id: 'sug_split_000001',
      kind: 'split',
      stepId: steps[2]!.id,
      firstTitle: '切换主题',
      firstDescription: '选择主题。',
      secondTitle: '确认修改',
      secondDescription: '点击确定保存。',
      reason: '正文包含两个动作',
      confidence: 'medium',
    };
    const result = service.applyOrganizeBatch({
      tutorialId: 'tut_000000000001',
      suggestions: [merge, split],
      baseRevisions: { [steps[0]!.id]: 1, [steps[1]!.id]: 1, [steps[2]!.id]: 1 },
    });
    expect(result.appliedCount).toBe(2);
    expect(result.steps.map((step) => step.title)).toEqual(['打开设置并选择外观', '切换主题', '确认修改']);
    expect(result.steps.map((step) => step.orderIndex)).toEqual([0, 1, 2]);
    expect(result.steps[0]!.id).toBe(steps[0]!.id);
    expect(result.steps[1]!.id).toBe(steps[2]!.id);
    // 合并的次步被软删除，拆分的新步骤无截图且为已编辑。
    expect(stepsRepo.get(steps[1]!.id)!.deletedAt).not.toBeNull();
    const created = result.steps[2]!;
    expect(created.screenshotPath).toBeNull();
    expect(created.context.splitFromStepId).toBe(steps[2]!.id);
    expect(stepsRepo.get(steps[0]!.id)!.workflowState).toBe('edited');
  });

  it('批量应用：建议引用重叠步骤时整批拒绝，不写入任何一步', () => {
    const { service, stepsRepo, steps } = makeHarness();
    const mergeA: AiOrganizeSuggestion = {
      id: 'sug_merge_000010',
      kind: 'merge',
      stepIds: [steps[0]!.id, steps[1]!.id],
      title: '合并 A',
      description: '合并 A 描述。',
      reason: '测试',
      confidence: 'high',
    };
    const mergeB: AiOrganizeSuggestion = {
      id: 'sug_merge_000011',
      kind: 'merge',
      stepIds: [steps[1]!.id, steps[2]!.id],
      title: '合并 B',
      description: '合并 B 描述。',
      reason: '测试',
      confidence: 'medium',
    };
    expectCode(
      () =>
        service.applyOrganizeBatch({
          tutorialId: 'tut_000000000001',
          suggestions: [mergeA, mergeB],
          baseRevisions: { [steps[0]!.id]: 1, [steps[1]!.id]: 1, [steps[2]!.id]: 1 },
        }),
      'VALIDATION_FAILED',
    );
    const after = stepsRepo.listActive('tut_000000000001');
    expect(after.map((step) => step.id)).toEqual(steps.map((step) => step.id));
    expect(after.map((step) => step.revision)).toEqual([1, 1, 1]);
    expect(after.map((step) => step.title)).toEqual(['步骤 1', '步骤 2', '步骤 3']);
  });

  it('批量应用：后续建议版本冲突时整批回滚，前面的建议也不生效', () => {
    const { service, stepsRepo, steps, db } = makeHarness();
    const merge: AiOrganizeSuggestion = {
      id: 'sug_merge_000020',
      kind: 'merge',
      stepIds: [steps[0]!.id, steps[1]!.id],
      title: '打开设置并选择外观',
      description: '合并后的描述。',
      reason: '相邻步骤',
      confidence: 'high',
    };
    const split: AiOrganizeSuggestion = {
      id: 'sug_split_000020',
      kind: 'split',
      stepId: steps[2]!.id,
      firstTitle: '切换主题',
      firstDescription: '选择主题。',
      secondTitle: '确认修改',
      secondDescription: '点击确定保存。',
      reason: '正文包含两个动作',
      confidence: 'medium',
    };
    expectCode(
      () =>
        service.applyOrganizeBatch({
          tutorialId: 'tut_000000000001',
          suggestions: [merge, split],
          baseRevisions: { [steps[0]!.id]: 1, [steps[1]!.id]: 1, [steps[2]!.id]: 9 },
        }),
      'DB_VERSION_CONFLICT',
    );
    const after = stepsRepo.listActive('tut_000000000001');
    expect(after).toHaveLength(3);
    expect(after.map((step) => step.id)).toEqual(steps.map((step) => step.id));
    expect(after.map((step) => step.revision)).toEqual([1, 1, 1]);
    expect(after.map((step) => step.title)).toEqual(['步骤 1', '步骤 2', '步骤 3']);
    expect(stepsRepo.get(steps[1]!.id)!.mergedIntoStepId).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM step_revisions').get() as { n: number }).toEqual({ n: 0 });
  });
});
