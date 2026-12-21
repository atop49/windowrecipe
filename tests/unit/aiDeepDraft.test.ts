import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiClient, ChatMessage } from '../../src/main/services/ai/aiClient';
import {
  AiDeepDraftService,
  BRIEF_SYSTEM_PROMPT,
  DEEP_DRAFT_SYSTEM_PROMPT,
  IMAGE_OBSERVATION_SYSTEM_PROMPT,
} from '../../src/main/services/ai/aiDeepDraft';
import type { AiSettingsService } from '../../src/main/services/ai/aiSettingsService';
import { emptyAnnotation } from '../../src/shared/schemas/annotation';
import type { Step } from '../../src/shared/schemas/step';
import type { Tutorial } from '../../src/shared/schemas/tutorial';
import type { TutorialRepository } from '../../src/main/db/tutorialRepository';
import type { StepRepository } from '../../src/main/db/stepRepository';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const config = {
  provider: 'windowrecipe-relay',
  baseUrl: 'https://relay.example.test/v1',
  apiKey: 'app-token',
  model: 'deepseek-flash',
};
const visionConfig = { ...config, model: 'deepseek-vl' };
const STEP_ID = 'stp_test';

let assetsDir = '';
beforeEach(() => {
  assetsDir = mkdtempSync(join(tmpdir(), 'wr-deep-unit-'));
  mkdirSync(join(assetsDir, 'tutorials', 'tut_test'), { recursive: true });
  writeFileSync(join(assetsDir, 'tutorials', 'tut_test', `${STEP_ID}.png`), PNG_1X1);
});
afterEach(() => rmSync(assetsDir, { recursive: true, force: true }));

function makeStep(index: number): Step {
  const id = index === 0 ? STEP_ID : `stp_test_${index}`;
  return {
    id,
    tutorialId: 'tut_test',
    sessionId: null,
    orderIndex: index,
    actionType: 'click',
    title: '打开窗口',
    richText: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '点击按钮' }] }],
    },
    plainText: '点击按钮',
    screenshotPath: `tutorials/tut_test/${STEP_ID}.png`,
    imageWidth: 1,
    imageHeight: 1,
    annotation: emptyAnnotation(),
    workflowState: 'ai_draft',
    aiState: 'none',
    textSource: 'template',
    sensitiveReview: 'unchecked',
    revision: 1,
    confirmedAt: null,
    context: { target: '确认按钮', window: { title: '设置窗口', appName: '设置' } },
    mergedIntoStepId: null,
    deletedAt: null,
    createdAt: 1,
    updatedAt: 1,
  } as unknown as Step;
}

function service(complete: AiClient['complete'], stepCount = 1) {
  const tutorial = { id: 'tut_test', title: '原教程', summary: '原简介', deletedAt: null } as Tutorial;
  const steps = Array.from({ length: stepCount }, (_, index) => makeStep(index));
  const tutorials = { get: () => tutorial } as unknown as TutorialRepository;
  const stepRepo = { listActive: () => steps } as unknown as StepRepository;
  const settings = {
    requireConfig: () => config,
    visionUnavailableReason: () => null,
    getVisionRuntimeConfig: () => visionConfig,
    getView: () => ({ visionModel: 'deepseek-vl' }),
  } as unknown as AiSettingsService;
  const runs = { create: vi.fn(() => 'run_test'), finish: vi.fn() };
  const client = { complete: vi.fn(complete) };
  const svc = new AiDeepDraftService({
    tutorials,
    steps: stepRepo,
    settings,
    client: client as unknown as AiClient,
    runs: runs as never,
    baker: { bake: vi.fn(async ({ rawPng }: { rawPng: Buffer }) => rawPng) },
    assetsDir,
    now: () => 1_700_000_000_000,
  });
  return { svc, client, runs };
}

function briefResponse(stepIds: string[]) {
  return JSON.stringify({
    goal: '打开设置窗口并保存修改。',
    audience: '需要修改设置的桌面用户。',
    prerequisites: ['已登录系统。'],
    stages: [{ title: '打开并保存', purpose: '打开设置并点击确认。', stepIds }],
    structureNotes: ['第二步的文案缺少点击后的结果说明。'],
    terminology: [{ term: '确认按钮', meaning: '窗口底部用于保存设置的按钮。' }],
  });
}

function composeResponse(
  steps: { stepId: string; title: string; description: string; tip: string | null }[],
) {
  return JSON.stringify({
    tutorialTitle: '打开窗口并确认设置',
    tutorialSummary: '演示如何在设置窗口完成修改并确认保存。',
    steps,
  });
}

const VALID_DESCRIPTION = '在设置窗口中找到并点击确认按钮，保存修改后窗口会关闭并返回主界面。';

describe('AiDeepDraftService v2：理解简报、分批撰稿与一致性修复', () => {
  it('允许截图且视觉模型可用时，结构化观察首张结果截图并注入简报和成稿请求', async () => {
    let observationCalls = 0;
    const completeMock = vi.fn(
      async (_cfg: unknown, messages: ChatMessage[], options?: { json?: boolean }) => {
        const system = String(messages[0]?.content ?? '');
        if (system === IMAGE_OBSERVATION_SYSTEM_PROMPT) {
          observationCalls++;
          expect(Array.isArray(messages[1]?.content)).toBe(true);
          const user = messages[1].content as Array<{
            type: string;
            image_url?: { url: string };
          }>;
          expect(user[1]?.type).toBe('image_url');
          expect(user[1]?.image_url?.url.startsWith('data:image/png;base64,')).toBe(true);
          expect(options?.json).not.toBe(false);
          return JSON.stringify({
            window: '设置窗口',
            visible: ['确认按钮'],
            state: '窗口显示待确认的设置。',
            targets: ['确认按钮'],
            annotations: '',
            uncertain: [],
            summary: '截图显示设置窗口，底部有确认按钮。',
          });
        }
        const payload = JSON.parse(String(messages[1]?.content));
        if (system === BRIEF_SYSTEM_PROMPT) {
          // 简报阶段只能看到结构化观察摘要，而不是原图。
          expect(payload.steps[0].observation).toContain('设置窗口');
          expect(payload.authorNote).toBe('这是给新同学看的设置教程');
          expect(Array.isArray(messages[1]?.content)).toBe(false);
          return briefResponse([STEP_ID]);
        }
        expect(system).toBe(DEEP_DRAFT_SYSTEM_PROMPT);
        expect(payload.brief.goal).toContain('打开设置窗口');
        expect(payload.batchSteps[0].observation.summary).toBe('截图显示设置窗口，底部有确认按钮。');
        expect(payload.batch.stepIds).toEqual([STEP_ID]);
        return composeResponse([
          { stepId: STEP_ID, title: '打开设置窗口', description: VALID_DESCRIPTION, tip: null },
        ]);
      },
    );
    const { svc, client, runs } = service(completeMock);
    const result = await svc.generate({
      tutorialId: 'tut_test',
      scope: 'all',
      allowScreenshots: true,
      note: '这是给新同学看的设置教程',
    });

    expect(observationCalls).toBe(1);
    expect(result.imagesSent).toBe(1);
    expect(result.visionModel).toBe('deepseek-vl');
    expect(result.model).toBe('deepseek-flash');
    expect(result.brief.goal).toBe('打开设置窗口并保存修改。');
    expect(result.brief.stages[0]?.stepNumbers).toEqual([1]);
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0]).toMatchObject({
      stepId: STEP_ID,
      title: '打开设置窗口',
      description: VALID_DESCRIPTION,
      currentTitle: '打开窗口',
      currentDescription: '点击按钮',
    });
    expect(result.suggestions[0]?.observation).toContain('设置窗口');
    expect(client.complete).toHaveBeenCalledTimes(3);
    expect(runs.finish).toHaveBeenCalledWith(
      'run_test',
      expect.objectContaining({ status: 'completed', succeededSteps: 1, fallbackSteps: 0 }),
    );
  });

  it('未同意截图时只发送文本请求：先理解简报，再成稿，不读取图片', async () => {
    const completeMock = vi.fn(async (_cfg: unknown, messages: ChatMessage[]) => {
      expect(Array.isArray(messages[1]?.content)).toBe(false);
      const system = String(messages[0]?.content ?? '');
      const payload = JSON.parse(String(messages[1]?.content));
      if (system === BRIEF_SYSTEM_PROMPT) {
        expect(payload.steps[0].observation).toBeNull();
        expect(payload.authorNote).toContain('未填写补充说明');
        return briefResponse([STEP_ID]);
      }
      expect(system).toBe(DEEP_DRAFT_SYSTEM_PROMPT);
      expect(payload.batchSteps[0].observation).toBeNull();
      expect(payload.authorNote).toBe('（无补充说明）');
      return composeResponse([
        { stepId: STEP_ID, title: '打开设置窗口', description: VALID_DESCRIPTION, tip: null },
      ]);
    });
    const { svc } = service(completeMock);
    const result = await svc.generate({
      tutorialId: 'tut_test',
      scope: 'all',
      allowScreenshots: false,
    });

    expect(completeMock).toHaveBeenCalledTimes(2);
    expect(result.imagesSent).toBe(0);
    expect(result.visionModel).toBeNull();
    expect(result.suggestions[0]?.observation).toBeNull();
    expect(result.skippedReasons.join('')).toContain('未同意发送截图');
  });

  it('成稿含空泛模板句时触发一次定向修复，修复通过后返回建议', async () => {
    let composeCalls = 0;
    let repairPayload: Record<string, unknown> | null = null;
    const completeMock = vi.fn(async (_cfg: unknown, messages: ChatMessage[]) => {
      const system = String(messages[0]?.content ?? '');
      const payload = JSON.parse(String(messages[1]?.content));
      if (system === BRIEF_SYSTEM_PROMPT) return briefResponse([STEP_ID]);
      composeCalls++;
      if (String(payload.task).startsWith('这是一次定向修复')) {
        repairPayload = payload;
        return composeResponse([
          { stepId: STEP_ID, title: '打开设置窗口', description: VALID_DESCRIPTION, tip: null },
        ]);
      }
      return composeResponse([
        {
          stepId: STEP_ID,
          title: '打开设置窗口',
          description: '打开窗口后按提示操作即可。',
          tip: null,
        },
      ]);
    });
    const { svc } = service(completeMock);
    const result = await svc.generate({ tutorialId: 'tut_test', scope: 'all', allowScreenshots: false });

    expect(composeCalls).toBe(2);
    expect(repairPayload).not.toBeNull();
    expect(Array.isArray((repairPayload as unknown as { repairFeedback?: unknown }).repairFeedback)).toBe(
      true,
    );
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0]?.description).toBe(VALID_DESCRIPTION);
    expect(result.skippedReasons.join('')).not.toContain('未通过一致性检查');
  });

  it('超过 6 步时分批请求，并按原步骤顺序合并建议', async () => {
    const batchSizes: number[] = [];
    const completeMock = vi.fn(async (_cfg: unknown, messages: ChatMessage[]) => {
      const system = String(messages[0]?.content ?? '');
      const payload = JSON.parse(String(messages[1]?.content));
      const ids = Array.from({ length: 7 }, (_, index) => (index === 0 ? STEP_ID : `stp_test_${index}`));
      if (system === BRIEF_SYSTEM_PROMPT) return briefResponse(ids);
      const stepIds = payload.batch.stepIds as string[];
      batchSizes.push(stepIds.length);
      return composeResponse(
        stepIds.map((stepId, index) => ({
          stepId,
          title: `完成设置操作 ${stepId.slice(-1)}`,
          description: `${VALID_DESCRIPTION}（步骤 ${index + 1}）`,
          tip: null,
        })),
      );
    });
    const { svc } = service(completeMock, 7);
    const result = await svc.generate({ tutorialId: 'tut_test', scope: 'all', allowScreenshots: false });

    expect(batchSizes).toEqual([6, 1]);
    expect(result.suggestions.map((item) => item.stepId)).toEqual(
      Array.from({ length: 7 }, (_, index) => (index === 0 ? STEP_ID : `stp_test_${index}`)),
    );
    expect(completeMock).toHaveBeenCalledTimes(3);
  });
});
