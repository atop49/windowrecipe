import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { AppError, toAppError } from '../../../shared/errors';
import type {
  DeepDraftRequestInput,
  DeepDraftStepSuggestion,
  DeepDraftSuggestion,
} from '../../../shared/types';
import type { Step } from '../../../shared/schemas/step';
import { effectiveImages } from '../../../shared/schemas/stepImage';
import { resolveAssetPath } from '../../paths';
import type { TutorialRepository } from '../../db/tutorialRepository';
import type { StepRepository } from '../../db/stepRepository';
import type { AiRunRepository } from '../../db/aiRunRepository';
import type { AiModelConfig, ChatMessage } from './aiClient';
import { extractJsonObject, type AiClient } from './aiClient';
import type { AiSettingsService } from './aiSettingsService';
import type { BakeInput } from '../export/exportService';
import { pngDataUrl, readPngSize } from '../export/png';

export const DEEP_DRAFT_PROMPT_VERSION = 'deep-draft-v1';
export const DEEP_DRAFT_SYSTEM_PROMPT = [
  '你是资深桌面软件教程作者。用户给出一篇教程的标题、简介、步骤事件摘要，以及（可选）每个步骤截图的客观观察记录。',
  '请结合整篇教程上下文、每一步实际做了什么、操作结果和截图观察，重写一篇更清楚、更适合照着做的中文图文教程初稿：',
  '1. 教程标题清楚说明能完成的任务（≤24 个汉字），简介概括适用场景与最终结果（≤120 字）。',
  '2. 每个步骤给出标题（≤22 字）和一到两句具体说明（≤120 字），说明在哪里、做什么、应该看到什么结果；需要时给出一句可选的注意事项 tip。',
  '3. 只使用提供的操作摘要、当前文字与截图观察，不要编造没有依据的菜单、按钮、数值、路径或结果。截图观察中未提及或标注为看不清的内容不要猜测。',
  '4. 必须保留输入中的每个步骤 id，按原顺序返回，不合并、不拆分、不新增或删除步骤。',
  '5. 只输出严格 JSON：{"tutorialTitle":"...","tutorialSummary":"...","steps":[{"stepId":"原 id","title":"...","description":"...","tip":"可选或 null"}]}，不要 Markdown、解释或额外字段。',
].join('\n');
export const IMAGE_OBSERVATION_SYSTEM_PROMPT = [
  '你是桌面截图观察员。请客观描述这张教程截图里实际可见的界面（窗口、界面区域、按钮/文字/结果），以及当前高亮、标注或马赛克覆盖的区域。',
  '只写确实看得清的内容；看不清或被马赛克遮挡的内容写“被遮挡/看不清”，不要猜测。不要评价截图好坏，不要扩写教程。',
  '请直接用一两句简洁的中文描述画面（约 100 字以内），只返回最终描述本身，不要输出分析过程。',
].join('\n');

const suggestionSchema = z.object({
  tutorialTitle: z.string().trim().min(1).max(40),
  tutorialSummary: z.string().trim().min(1).max(300),
  steps: z.array(
    z.object({
      stepId: z.string().min(1),
      title: z.string().trim().min(1).max(80),
      description: z.string().trim().min(1).max(500),
      tip: z.string().trim().max(200).nullable().optional(),
    }),
  ),
});

/**
 * AI 深度生成：只返回一份待人工逐条确认的完整建议，不写教程/步骤/草稿。
 * 截图只在用户显式同意且视觉模型可用时发送（每步最多第一张图，不含操作前帧）。
 */
export class AiDeepDraftService {
  constructor(
    private readonly deps: {
      tutorials: TutorialRepository;
      steps: StepRepository;
      settings: AiSettingsService;
      client: AiClient;
      runs?: AiRunRepository;
      baker: { bake(input: BakeInput): Promise<Buffer> };
      assetsDir: string;
      now?: () => number;
    },
  ) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private async completeJson<T>(
    config: AiModelConfig,
    messages: ChatMessage[],
    parse: (value: unknown) => T | null,
    timeoutMs: number,
    maxTokens: number,
  ): Promise<T> {
    const request = async (msgs: ChatMessage[]): Promise<T> => {
      const text = await this.deps.client.complete(config, msgs, {
        timeoutMs,
        maxRetries: 1,
        maxTokens,
        temperature: 0.2,
      });
      const parsed = parse(extractJsonObject(text));
      if (parsed === null) throw new AppError('AI_BAD_RESPONSE', 'AI 返回的深度初稿格式不符合约定。');
      return parsed;
    };
    try {
      return await request(messages);
    } catch (error) {
      if (toAppError(error).code !== 'AI_BAD_RESPONSE') throw error;
      return await request([
        ...messages,
        { role: 'assistant', content: '上一次输出格式不符合要求。' },
        {
          role: 'user',
          content: '请只返回符合约定结构的严格 JSON，保留所有步骤 id，不要输出代码围栏或解释。',
        },
      ]);
    }
  }

  private async observeImage(
    step: Step,
    imageId: string,
    path: string,
    config: AiModelConfig,
  ): Promise<string | null> {
    const absolute = resolveAssetPath(this.deps.assetsDir, path);
    if (!absolute || !existsSync(absolute)) return null;
    let png: Buffer = readFileSync(absolute);
    const size = readPngSize(png);
    if (!size) return null;
    const stepRecord = step.images?.find((image) => image.id === imageId);
    if (stepRecord && stepRecord.annotation.shapes.length > 0) {
      try {
        png = await this.deps.baker.bake({
          stepId: `${step.id}-${imageId}`,
          rawPng: png,
          annotation: stepRecord.annotation,
          width: size.width,
          height: size.height,
        });
      } catch {
        return null;
      }
    }
    try {
      const text = await this.deps.client.complete(
        config,
        [
          { role: 'system', content: IMAGE_OBSERVATION_SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: `步骤 ${step.orderIndex + 1} 的截图，请只观察画面内容。` },
              { type: 'image_url', image_url: { url: pngDataUrl(png) } },
            ],
          },
        ],
        // 观察结果是自然语言描述，不需要 JSON；若携带 response_format=json_object，
        // 部分 OpenAI 兼容服务会因提示词未要求 JSON 而返回 400。
        // 观察请求不启用 JSON 模式；同时给推理型模型留足输出预算，避免推理占满 max_tokens 导致 content 为空。
        { timeoutMs: 35_000, maxRetries: 0, maxTokens: 1200, temperature: 0.1, json: false },
      );
      return text.trim().slice(0, 300) || null;
    } catch {
      return null;
    }
  }

  async generate(input: DeepDraftRequestInput): Promise<DeepDraftSuggestion> {
    const tutorial = this.deps.tutorials.get(input.tutorialId);
    if (!tutorial || tutorial.deletedAt !== null) {
      throw new AppError('NOT_FOUND', '教程不存在或已移入回收站。');
    }
    const allSteps = this.deps.steps.listActive(tutorial.id);
    const targetSteps =
      input.scope === 'step' ? allSteps.filter((step) => step.id === input.stepId) : allSteps;
    if (targetSteps.length === 0) {
      throw new AppError('VALIDATION_FAILED', '没有可生成初稿的步骤。');
    }
    const config = this.deps.settings.requireConfig();
    const startedAt = this.now();
    const runId = this.deps.runs?.create({
      tutorialId: tutorial.id,
      kind: 'deep_draft',
      provider: config.provider,
      model: config.model,
      promptVersion: DEEP_DRAFT_PROMPT_VERSION,
      requestedSteps: targetSteps.length,
      now: startedAt,
    });
    try {
      const visionReason = this.deps.settings.visionUnavailableReason();
      const visionConfig =
        input.allowScreenshots && !visionReason ? this.deps.settings.getVisionRuntimeConfig() : null;
      const skippedReasons: string[] = [];
      if (input.allowScreenshots && visionReason) skippedReasons.push(`视觉模型不可用：${visionReason}`);
      if (!input.allowScreenshots) skippedReasons.push('未同意发送截图，本次仅依据文字与操作摘要生成。');

      const observations: Record<string, { imageId: string; observation: string }> = {};
      let imagesSent = 0;
      if (visionConfig) {
        for (const step of targetSteps.slice(0, 8)) {
          const image = effectiveImages(step)[0];
          if (!image) continue;
          const observation = await this.observeImage(step, image.id, image.filePath, visionConfig);
          if (observation) {
            observations[step.id] = { imageId: image.id, observation };
            imagesSent++;
          } else {
            skippedReasons.push(`第 ${step.orderIndex + 1} 步截图未能观察。`);
          }
        }
      }

      const payload = {
        current: { title: tutorial.title, summary: tutorial.summary ?? '' },
        goal: '重新生成更清楚、可照着操作的教程初稿；保持步骤数量和顺序。',
        steps: allSteps.map((step) => ({
          id: step.id,
          number: step.orderIndex + 1,
          inScope: targetSteps.some((item) => item.id === step.id),
          actionType: step.actionType,
          currentTitle: step.title,
          currentText: step.plainText,
          context: step.context,
          image: observations[step.id] ?? null,
        })),
        imageNote: input.includeBeforeFrames
          ? '截图使用操作后结果帧（已包含标注/马赛克）'
          : '截图使用操作后结果帧（已包含标注/马赛克），不发送操作前帧',
      };
      const parsed = await this.completeJson(
        config,
        [
          { role: 'system', content: DEEP_DRAFT_SYSTEM_PROMPT },
          { role: 'user', content: JSON.stringify(payload) },
        ],
        (value) => {
          const result = suggestionSchema.safeParse(value);
          return result.success ? result.data : null;
        },
        70_000,
        3000,
      );

      const expectedIds = new Set(targetSteps.map((step) => step.id));
      const suggestions: DeepDraftStepSuggestion[] = [];
      for (const item of parsed.steps) {
        if (!expectedIds.has(item.stepId)) continue;
        if (suggestions.some((suggestion) => suggestion.stepId === item.stepId)) continue;
        const step = targetSteps.find((entry) => entry.id === item.stepId);
        suggestions.push({
          stepId: item.stepId,
          title: item.title,
          description: item.description,
          tip: item.tip?.trim() || null,
          currentTitle: step?.title ?? '',
          currentDescription: step?.plainText ?? '',
        });
      }
      if (suggestions.length === 0) {
        throw new AppError('AI_BAD_RESPONSE', 'AI 没有返回可用的步骤建议，请重试。');
      }
      for (const step of targetSteps) {
        if (!suggestions.some((suggestion) => suggestion.stepId === step.id)) {
          skippedReasons.push(`第 ${step.orderIndex + 1} 步未返回建议。`);
        }
      }
      const generatedAt = this.now();
      if (runId && this.deps.runs) {
        this.deps.runs.finish(runId, {
          status: 'completed',
          succeededSteps: suggestions.length,
          fallbackSteps: 0,
          latencyMs: generatedAt - startedAt,
          errorCode: null,
          now: generatedAt,
        });
      }
      return {
        tutorialId: tutorial.id,
        tutorialTitle: parsed.tutorialTitle,
        tutorialSummary: parsed.tutorialSummary,
        scope: input.scope,
        suggestions,
        model: config.model,
        visionModel: imagesSent > 0 ? this.deps.settings.getView().visionModel || null : null,
        imagesSent,
        skippedReasons,
        generatedAt,
      };
    } catch (error) {
      const finishedAt = this.now();
      if (runId && this.deps.runs) {
        this.deps.runs.finish(runId, {
          status: 'failed',
          succeededSteps: 0,
          fallbackSteps: 0,
          latencyMs: finishedAt - startedAt,
          errorCode: toAppError(error).code,
          now: finishedAt,
        });
      }
      throw error;
    }
  }
}
