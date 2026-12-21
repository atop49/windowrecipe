import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiClient, ChatMessage } from '../../src/main/services/ai/aiClient';
import { AiDeepDraftService } from '../../src/main/services/ai/aiDeepDraft';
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

let assetsDir = '';
beforeEach(() => {
  assetsDir = mkdtempSync(join(tmpdir(), 'wr-deep-unit-'));
  mkdirSync(join(assetsDir, 'tutorials', 'tut_test'), { recursive: true });
  writeFileSync(join(assetsDir, 'tutorials', 'tut_test', 'stp_test.png'), PNG_1X1);
});
afterEach(() => rmSync(assetsDir, { recursive: true, force: true }));

function service(complete: AiClient['complete']) {
  const tutorial = { id: 'tut_test', title: '原教程', summary: '原简介', deletedAt: null } as Tutorial;
  const step = {
    id: 'stp_test',
    tutorialId: 'tut_test',
    sessionId: null,
    orderIndex: 0,
    actionType: 'click',
    title: '打开窗口',
    richText: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '点击按钮' }] }],
    },
    plainText: '点击按钮',
    screenshotPath: 'tutorials/tut_test/stp_test.png',
    imageWidth: 1,
    imageHeight: 1,
    annotation: emptyAnnotation(),
    workflowState: 'ai_draft',
    aiState: 'none',
    textSource: 'template',
    sensitiveReview: 'unchecked',
    revision: 1,
    confirmedAt: null,
    context: {},
    mergedIntoStepId: null,
    deletedAt: null,
    createdAt: 1,
    updatedAt: 1,
  } as unknown as Step;
  const tutorials = { get: () => tutorial } as unknown as TutorialRepository;
  const steps = { listActive: () => [step] } as unknown as StepRepository;
  const settings = {
    requireConfig: () => config,
    visionUnavailableReason: () => null,
    getVisionRuntimeConfig: () => visionConfig,
    getView: () => ({ visionModel: 'deepseek-vl' }),
  } as unknown as AiSettingsService;
  const runs = { create: vi.fn(() => 'run_test'), finish: vi.fn() };
  const client = { complete: vi.fn(complete) } as unknown as AiClient;
  const svc = new AiDeepDraftService({
    tutorials,
    steps,
    settings,
    client,
    runs: runs as never,
    baker: { bake: vi.fn(async ({ rawPng }: { rawPng: Buffer }) => rawPng) },
    assetsDir,
    now: () => 1_700_000_000_000,
  });
  return { svc, client, runs };
}

describe('AiDeepDraftService 截图观察', () => {
  it('允许截图且视觉模型可用时，以自然语言模式观察首张结果截图并注入深度成稿', async () => {
    const completeMock = vi.fn(
      async (_cfg: unknown, messages: ChatMessage[], options?: { json?: boolean }) => {
        if (Array.isArray(messages[1]?.content)) {
          // 观察请求必须关闭 JSON 模式：提示词是自然语言，JSON 模式会被部分上游以 400 拒绝。
          expect(options?.json).toBe(false);
          const user = messages[1].content as Array<{ type: string; image_url?: { url: string } }>;
          expect(user[1]?.type).toBe('image_url');
          expect(user[1]?.image_url?.url.startsWith('data:image/png;base64,')).toBe(true);
          return '截图显示一个窗口，上面有确认按钮。';
        }
        const payload = JSON.parse(String(messages[1]?.content));
        expect(payload.steps[0].image.observation).toBe('截图显示一个窗口，上面有确认按钮。');
        return JSON.stringify({
          tutorialTitle: '打开窗口并确认',
          tutorialSummary: '演示如何打开窗口并点击确认。',
          steps: [
            { stepId: 'stp_test', title: '打开窗口', description: '打开窗口后点击确认按钮。', tip: null },
          ],
        });
      },
    );
    const { svc, client, runs } = service(completeMock);
    const result = await svc.generate({ tutorialId: 'tut_test', scope: 'all', allowScreenshots: true });
    expect(result.imagesSent).toBe(1);
    expect(result.visionModel).toBe('deepseek-vl');
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0].description).toBe('打开窗口后点击确认按钮。');
    expect(client.complete).toHaveBeenCalledTimes(2);
    expect(runs.finish).toHaveBeenCalledWith(
      'run_test',
      expect.objectContaining({ status: 'completed', succeededSteps: 1 }),
    );
  });

  it('未同意截图时只发送文字请求，不读取也不发送图片', async () => {
    const completeMock = vi.fn(
      async (_cfg: unknown, messages: ChatMessage[], options?: { json?: boolean }) => {
        expect(Array.isArray(messages[1]?.content)).toBe(false);
        expect(options?.json).not.toBe(false);
        const payload = JSON.parse(String(messages[1]?.content));
        expect(payload.steps[0].image).toBeNull();
        return JSON.stringify({
          tutorialTitle: '打开窗口并确认',
          tutorialSummary: '演示如何打开窗口并点击确认。',
          steps: [
            { stepId: 'stp_test', title: '打开窗口', description: '打开窗口后点击确认按钮。', tip: null },
          ],
        });
      },
    );
    const { svc } = service(completeMock);
    const result = await svc.generate({ tutorialId: 'tut_test', scope: 'all', allowScreenshots: false });
    expect(completeMock).toHaveBeenCalledTimes(1);
    expect(result.imagesSent).toBe(0);
    expect(result.visionModel).toBeNull();
    expect(result.skippedReasons.join('')).toContain('未同意发送截图');
  });
});
