import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/shared/errors';
import type { Tutorial } from '../../src/shared/schemas/tutorial';
import type { Step } from '../../src/shared/schemas/step';
import type { TutorialRepository } from '../../src/main/db/tutorialRepository';
import type { StepRepository } from '../../src/main/db/stepRepository';
import type { AiClient, AiModelConfig, ChatMessage } from '../../src/main/services/ai/aiClient';
import type {
  AiSettingsService,
  AiRuntimeConfig,
  AiVisionRuntimeConfig,
} from '../../src/main/services/ai/aiSettingsService';
import {
  AI_REVIEW_PROMPT_VERSION,
  AiReviewService,
  REVIEW_REPAIR_PROMPT,
  TEXT_REVIEW_SYSTEM_PROMPT,
  VISION_REVIEW_SYSTEM_PROMPT,
} from '../../src/main/services/ai/aiReview';

const root = mkdtempSync(join(tmpdir(), 'wr-review-'));
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/mA8AAAAASUVORK5CYII=',
  'base64',
);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TUTORIAL = {
  id: 'tut_aaaaaaaaaaaa',
  title: '配置示例环境',
  summary: '演示在终端中运行命令。',
  deletedAt: null,
} as unknown as Tutorial;

const TEXT_CONFIG = {
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  apiKey: 'sk-text',
  provider: 'deepseek',
  enabled: true,
  autoDraft: true,
  sendWindowTitle: false,
} as AiRuntimeConfig;

const VISION_CONFIG = {
  model: 'qwen-vl-plus',
  baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  apiKey: 'sk-vision',
  provider: 'qwen',
} as AiVisionRuntimeConfig;

function makeStep(id: string, overrides: Partial<Step> = {}): Step {
  return {
    id,
    tutorialId: TUTORIAL.id,
    title: `步骤 ${id}`,
    plainText: '点击“确认”。',
    actionType: 'click',
    context: { clickCount: 1, target: '确认' },
    screenshotPath: null,
    imageWidth: null,
    imageHeight: null,
    annotation: { version: 1, shapes: [], comments: [] },
    ...overrides,
  } as unknown as Step;
}

function addShot(relPath: string): void {
  const file = join(root, relPath);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, PNG_BYTES);
}

function textJson(findings: unknown[]): string {
  return JSON.stringify({ findings });
}

function visionJson(findings: unknown[]): string {
  return JSON.stringify({ findings });
}

function makeHarness(options: {
  steps?: Step[];
  tutorial?: Tutorial | null;
  visionReason?: string | null;
  visionConfig?: AiVisionRuntimeConfig | null;
  requireConfigError?: Error;
  complete?: (config: AiModelConfig, messages: ChatMessage[]) => Promise<string>;
}) {
  const steps = options.steps ?? [makeStep('stp_aaaaaaaaaaaa'), makeStep('stp_bbbbbbbbbbbb')];
  const tutorials = {
    get: vi.fn(() => (options.tutorial === undefined ? TUTORIAL : options.tutorial)),
  } as unknown as TutorialRepository;
  const stepRepo = {
    listActive: vi.fn(() => steps),
  } as unknown as StepRepository;
  const settings = {
    requireConfig: vi.fn(() => {
      if (options.requireConfigError) throw options.requireConfigError;
      return TEXT_CONFIG;
    }),
    visionUnavailableReason: vi.fn(() => options.visionReason ?? null),
    getVisionRuntimeConfig: vi.fn(() =>
      options.visionConfig === undefined ? VISION_CONFIG : options.visionConfig,
    ),
    getView: vi.fn(() => ({ visionModel: VISION_CONFIG.model })),
  } as unknown as AiSettingsService;
  const complete = vi.fn(options.complete ?? (async () => textJson([])));
  const client = { complete } as unknown as AiClient;
  const bake = vi.fn(async (input: { stepId: string }) => Buffer.from(`BAKED:${input.stepId}`));
  const baker = { bake };
  const review = new AiReviewService({
    tutorials,
    steps: stepRepo,
    settings,
    client,
    baker,
    assetsDir: root,
  });
  return { review, complete, bake, settings, tutorials, stepRepo };
}

function userText(messages: ChatMessage[]): string {
  const last = messages[messages.length - 1];
  if (!last || typeof last.content !== 'string') return '';
  return last.content;
}

describe('AiReviewService 只读 AI 审校', () => {
  it('文本审校：仅发事件摘要与文字，校验/规范化 stepId 与严重程度排序，未配置视觉时明确跳过图文核对', async () => {
    const first = makeStep('stp_aaaaaaaaaaaa');
    const second = makeStep('stp_bbbbbbbbbbbb');
    const h = makeHarness({
      steps: [first, second],
      visionReason: '尚未配置视觉模型。',
      complete: async () =>
        textJson([
          {
            stepId: 'stp_bbbbbbbbbbbb',
            category: 'readability',
            severity: 'low',
            evidenceType: 'inference',
            summary: '措辞可更具体。',
            suggestion: '写出确认后的结果。',
            excerpt: null,
          },
          {
            stepId: 'stp_aaaaaaaaaaaa',
            category: 'fact',
            severity: 'high',
            evidenceType: 'text',
            summary: '与事件摘要矛盾。',
            suggestion: '',
            excerpt: '点击“确认”',
          },
          {
            stepId: 'stp_zzzzzzzzzzzz',
            category: 'completeness',
            severity: 'medium',
            summary: '缺少预期结果。',
            suggestion: '补充结果说明。',
          },
        ]),
    });
    const result = await h.review.review({
      tutorialId: TUTORIAL.id,
      scope: 'tutorial',
      allowScreenshots: true,
    });

    expect(h.complete).toHaveBeenCalledTimes(1);
    const [config, messages, opts] = h.complete.mock.calls[0] as unknown as [
      AiModelConfig,
      ChatMessage[],
      { timeoutMs: number; maxRetries: number; maxTokens: number },
    ];
    expect(config).toBe(TEXT_CONFIG);
    expect(opts).toMatchObject({ timeoutMs: 30_000, maxRetries: 1, maxTokens: 2_000 });
    expect(messages[0]).toMatchObject({ role: 'system', content: TEXT_REVIEW_SYSTEM_PROMPT });
    expect(userText(messages)).toContain('配置示例环境');
    expect(userText(messages)).toContain('stp_aaaaaaaaaaaa');
    // 不发送其他教程、截图或图片 part
    expect(userText(messages)).not.toContain('screenshot');
    expect(messages.some((m) => Array.isArray(m.content))).toBe(false);
    expect(h.bake).not.toHaveBeenCalled();

    // 未配置视觉模型时，即使 allowScreenshots=true 也绝不烘焙/发图
    expect(result.coverage.fact.status).toBe('checked');
    expect(result.coverage.completeness.status).toBe('checked');
    expect(result.coverage.readability.status).toBe('checked');
    expect(result.coverage.imageText.status).toBe('skipped');
    expect(result.coverage.imageText.message).toContain('尚未配置视觉模型');
    expect(result.visionModel).toBeNull();
    expect(result.coveredStepIds).toEqual(['stp_aaaaaaaaaaaa', 'stp_bbbbbbbbbbbb']);

    // 不在本次检查范围/格式错误的 stepId 归为 null（整篇教程），不会伪造定位
    expect(result.findings.map((f) => f.stepId)).toEqual(['stp_aaaaaaaaaaaa', 'stp_bbbbbbbbbbbb', null]);
    expect(result.findings[0]).toMatchObject({
      category: 'fact',
      severity: 'high',
      evidenceType: 'text',
      suggestion: '请人工核对本步内容。',
      excerpt: '点击“确认”',
    });
    expect(result.findings.map((f) => f.id)).toEqual([
      expect.stringMatching(/^rev_[0-9a-f]{8}$/),
      expect.stringMatching(/^rev_[0-9a-f]{8}$/),
      expect.stringMatching(/^rev_[0-9a-f]{8}$/),
    ]);
    expect(result.checkedAt).toBeGreaterThan(0);
    expect(result.model).toBe('deepseek-chat');
    expect(AI_REVIEW_PROMPT_VERSION).toBe('review-v1');
  });

  it('视觉核对授权门控：未显式同意发送截图时跳过；勾选且配置视觉模型后才烘焙并发送图片', async () => {
    const shotPath = 'tutorials/tut_aaaaaaaaaaaa/shot.png';
    addShot(shotPath);
    const target = makeStep('stp_aaaaaaaaaaaa', {
      screenshotPath: shotPath,
      imageWidth: 2,
      imageHeight: 2,
    });
    const h = makeHarness({
      steps: [target],
      visionReason: null,
      complete: async (_config, messages) => {
        if (Array.isArray(messages[messages.length - 1]?.content)) {
          return visionJson([
            {
              severity: 'medium',
              evidenceType: 'image',
              summary: '描述提到的按钮在截图中不可见。',
              suggestion: '删除或改写该描述。',
              excerpt: '确认按钮',
            },
            {
              severity: 'low',
              evidenceType: 'inference',
              summary: '推测截图中有弹窗。',
              suggestion: '请人工核对。',
            },
          ]);
        }
        return textJson([]);
      },
    });

    // 未同意：只发文本，标签为 skipped
    const denied = await h.review.review({
      tutorialId: TUTORIAL.id,
      scope: 'step',
      stepId: target.id,
      allowScreenshots: false,
    });
    expect(h.bake).not.toHaveBeenCalled();
    expect(h.complete).toHaveBeenCalledTimes(1);
    expect(denied.coverage.imageText.status).toBe('skipped');
    expect(denied.coverage.imageText.message).toContain('尚未同意发送');
    expect(denied.scope).toBe('step');
    expect(denied.stepId).toBe(target.id);

    // 同意后：文本 1 次 + 视觉 1 次
    h.complete.mockClear();
    const allowed = await h.review.review({
      tutorialId: TUTORIAL.id,
      scope: 'step',
      stepId: target.id,
      allowScreenshots: true,
    });
    expect(h.bake).toHaveBeenCalledTimes(1);
    expect(h.bake.mock.calls[0]?.[0]).toMatchObject({
      stepId: target.id,
      rawPng: PNG_BYTES,
      width: 2,
      height: 2,
      annotation: target.annotation,
    });
    expect(h.complete).toHaveBeenCalledTimes(2);
    const visionCall = h.complete.mock.calls[1] as unknown as [AiModelConfig, ChatMessage[]];
    expect(visionCall[0]).toBe(VISION_CONFIG);
    expect(visionCall[1][0]).toMatchObject({ role: 'system', content: VISION_REVIEW_SYSTEM_PROMPT });
    const content = visionCall[1][1]?.content;
    expect(Array.isArray(content)).toBe(true);
    if (Array.isArray(content)) {
      const imagePart = content.find((p) => p.type === 'image_url');
      expect(imagePart).toBeDefined();
      if (imagePart && imagePart.type === 'image_url') {
        // 发送的是烘焙后的图，而不是原图字节
        expect(imagePart.image_url.url).toBe(
          `data:image/png;base64,${Buffer.from(`BAKED:${target.id}`).toString('base64')}`,
        );
      }
      const textPart = content.find((p) => p.type === 'text');
      expect(textPart && textPart.type === 'text' ? textPart.text : '').toContain('点击“确认”。');
    }
    expect(allowed.coverage.imageText.status).toBe('checked');
    expect(allowed.visionModel).toBe('qwen-vl-plus');
    const imageFindings = allowed.findings.filter((f) => f.category === 'image_text');
    expect(imageFindings).toHaveLength(2);
    expect(imageFindings[0]).toMatchObject({
      stepId: target.id,
      severity: 'medium',
      evidenceType: 'image',
      summary: '描述提到的按钮在截图中不可见。',
    });
    expect(imageFindings[1]).toMatchObject({ severity: 'low', evidenceType: 'inference' });
  });

  it('视觉部分或全部失败：只报告成功步骤的发现，失败步骤明确标 partial/failed 且不编造', async () => {
    const p1 = 'tutorials/tut_aaaaaaaaaaaa/s1.png';
    const p2 = 'tutorials/tut_aaaaaaaaaaaa/s2.png';
    addShot(p1);
    addShot(p2);
    const a = makeStep('stp_aaaaaaaaaaaa', { screenshotPath: p1, imageWidth: 2, imageHeight: 2 });
    const b = makeStep('stp_bbbbbbbbbbbb', { screenshotPath: p2, imageWidth: 2, imageHeight: 2 });
    let visionIndex = 0;
    const h = makeHarness({
      steps: [a, b],
      visionReason: null,
      complete: async (_config, messages) => {
        if (!Array.isArray(messages[messages.length - 1]?.content)) return textJson([]);
        visionIndex += 1;
        if (visionIndex === 1) {
          return visionJson([
            { severity: 'high', evidenceType: 'image', summary: '第一步图文不符。', suggestion: '改。' },
          ]);
        }
        throw new AppError('AI_TIMEOUT', 'AI 请求超时，请稍后重试。');
      },
    });
    const partial = await h.review.review({
      tutorialId: TUTORIAL.id,
      scope: 'tutorial',
      allowScreenshots: true,
    });
    expect(partial.coverage.imageText.status).toBe('partial');
    expect(partial.coverage.imageText.message).toContain('已核对 1/2 张截图');
    expect(partial.coverage.imageText.message).toContain('1 张未能完成');
    expect(partial.coverage.imageText.message).toContain('AI 请求超时');
    expect(partial.findings.filter((f) => f.category === 'image_text')).toEqual([
      expect.objectContaining({ stepId: a.id, summary: '第一步图文不符。' }),
    ]);

    // 全部失败 -> failed，不产生任何视觉发现
    const allFail = makeHarness({
      steps: [a, b],
      visionReason: null,
      complete: async (_config, messages) => {
        if (!Array.isArray(messages[messages.length - 1]?.content)) return textJson([]);
        throw new AppError('AI_SERVER', '服务暂时不可用，请稍后重试。');
      },
    });
    const failed = await allFail.review.review({
      tutorialId: TUTORIAL.id,
      scope: 'tutorial',
      allowScreenshots: true,
    });
    expect(failed.coverage.imageText.status).toBe('failed');
    expect(failed.coverage.imageText.message).toContain('已核对 0/2 张截图');
    expect(failed.findings).toEqual([]);
  });

  it('模型返回非 JSON 或不符合 schema 时自动修复一次；修复仍失败则抛出 AI_BAD_RESPONSE', async () => {
    const h = makeHarness({
      complete: vi.fn().mockResolvedValueOnce('这不是 JSON').mockResolvedValueOnce(textJson([])),
    });
    const ok = await h.review.review({ tutorialId: TUTORIAL.id, scope: 'tutorial' });
    expect(ok.findings).toEqual([]);
    expect(h.complete).toHaveBeenCalledTimes(2);
    const repairMessages = h.complete.mock.calls[1]?.[1] as ChatMessage[];
    expect(repairMessages[repairMessages.length - 1]).toEqual({
      role: 'user',
      content: REVIEW_REPAIR_PROMPT,
    });

    // 合法 JSON 但 schema 不符（category 非法）也触发修复一次；再次非法则失败
    const bad = makeHarness({
      complete: vi
        .fn()
        .mockResolvedValueOnce(textJson([{ category: 'nope', summary: 'x' }]))
        .mockResolvedValueOnce(textJson([{ category: 'nope', summary: 'x' }])),
    });
    await expect(bad.review.review({ tutorialId: TUTORIAL.id, scope: 'tutorial' })).rejects.toMatchObject({
      code: 'AI_BAD_RESPONSE',
    });
    expect(bad.complete).toHaveBeenCalledTimes(2);
    expect(bad.bake).not.toHaveBeenCalled();
  });

  it('范围校验：当前步骤只检查并返回该步；不存在的步骤/教程抛稳定错误且不调用模型', async () => {
    const a = makeStep('stp_aaaaaaaaaaaa');
    const b = makeStep('stp_bbbbbbbbbbbb');
    const h = makeHarness({
      steps: [a, b],
      visionReason: '尚未配置视觉模型。',
      complete: async () =>
        textJson([
          {
            stepId: 'stp_bbbbbbbbbbbb',
            category: 'fact',
            severity: 'low',
            summary: '不属于检查范围',
            suggestion: 'x',
          },
        ]),
    });
    const result = await h.review.review({
      tutorialId: TUTORIAL.id,
      scope: 'step',
      stepId: a.id,
      allowScreenshots: false,
    });
    expect(h.complete).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(userText(h.complete.mock.calls[0]?.[1] as ChatMessage[])) as {
      scope: string;
      steps: Array<{ id: string }>;
    };
    expect(payload.scope).toBe('single_step');
    expect(payload.steps.map((s) => s.id)).toEqual([a.id]);
    expect(result.coveredStepIds).toEqual([a.id]);
    // 越界的 stepId 被归为整篇教程（null），不会错误定位到 B
    expect(result.findings[0]?.stepId).toBeNull();

    await expect(
      h.review.review({ tutorialId: TUTORIAL.id, scope: 'step', stepId: 'stp_cccccccccccc' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(h.complete).toHaveBeenCalledTimes(1);

    const missing = makeHarness({ tutorial: null });
    await expect(missing.review.review({ tutorialId: TUTORIAL.id, scope: 'tutorial' })).rejects.toMatchObject(
      { code: 'NOT_FOUND' },
    );

    const deleted = makeHarness({
      tutorial: { ...TUTORIAL, deletedAt: Date.now() } as unknown as Tutorial,
    });
    await expect(deleted.review.review({ tutorialId: TUTORIAL.id, scope: 'tutorial' })).rejects.toMatchObject(
      { code: 'NOT_FOUND' },
    );
    expect(deleted.complete).not.toHaveBeenCalled();

    const empty = makeHarness({ steps: [] });
    await expect(empty.review.review({ tutorialId: TUTORIAL.id, scope: 'tutorial' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(empty.complete).not.toHaveBeenCalled();
  });

  it('AI 不可用（关闭/未配置）时抛出稳定错误；服务只调用只读查询，不写任何数据', async () => {
    const disabled = makeHarness({
      requireConfigError: new AppError('AI_DISABLED', 'AI 助手已在设置中关闭，当前使用本地模板。'),
    });
    await expect(
      disabled.review.review({ tutorialId: TUTORIAL.id, scope: 'tutorial' }),
    ).rejects.toMatchObject({ code: 'AI_DISABLED' });
    expect(disabled.complete).not.toHaveBeenCalled();
    expect(disabled.bake).not.toHaveBeenCalled();

    const h = makeHarness({
      steps: [makeStep('stp_aaaaaaaaaaaa'), makeStep('stp_bbbbbbbbbbbb')],
      visionReason: '尚未配置视觉模型。',
      complete: async () => textJson([]),
    });
    await h.review.review({ tutorialId: TUTORIAL.id, scope: 'tutorial' });
    // 依赖对象仅提供 get/listActive 等读方法（写方法不存在），从结构上保证审校只读
    expect(Object.keys(h.tutorials)).toEqual(['get']);
    expect(Object.keys(h.stepRepo)).toEqual(['listActive']);
    expect(h.tutorials.get).toHaveBeenCalledWith(TUTORIAL.id);
    expect(h.stepRepo.listActive).toHaveBeenCalledWith(TUTORIAL.id);
  });

  it('截图文件缺失时只标记图文核对失败，不阻断文本审校，也不向视觉模型发送不存在的图', async () => {
    const missingShot = makeStep('stp_aaaaaaaaaaaa', {
      screenshotPath: 'tutorials/tut_aaaaaaaaaaaa/missing.png',
      imageWidth: 2,
      imageHeight: 2,
    });
    const h = makeHarness({
      steps: [missingShot],
      visionReason: null,
      complete: async (_config, messages) => {
        if (Array.isArray(messages[messages.length - 1]?.content)) {
          throw new Error('不应发送图片');
        }
        return textJson([
          {
            stepId: missingShot.id,
            category: 'readability',
            severity: 'low',
            summary: '文字可更清楚。',
            suggestion: '补充说明。',
          },
        ]);
      },
    });
    const result = await h.review.review({
      tutorialId: TUTORIAL.id,
      scope: 'tutorial',
      allowScreenshots: true,
    });
    expect(h.complete).toHaveBeenCalledTimes(1);
    expect(h.bake).not.toHaveBeenCalled();
    expect(result.coverage.imageText.status).toBe('failed');
    expect(result.coverage.imageText.message).toContain('已核对 0/1 张截图');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.category).toBe('readability');
  });
});
