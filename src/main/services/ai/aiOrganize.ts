import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError, toAppError } from '../../../shared/errors';
import { emptyAnnotation } from '../../../shared/schemas/annotation';
import type { RichTextDoc } from '../../../shared/schemas/richText';
import { buildStep, type Step } from '../../../shared/schemas/step';
import { richTextToPlain } from '../../../shared/richText/plain';
import type {
  AiOrganizeApplyInput,
  AiOrganizeApplyResult,
  AiOrganizeBatchApplyInput,
  AiOrganizeBatchApplyResult,
  AiOrganizeConfidence,
  AiOrganizeInput,
  AiOrganizeResult,
  AiOrganizeSuggestion,
} from '../../../shared/types';
import type { AiRunRepository } from '../../db/aiRunRepository';
import { newId } from '../../db/ids';
import type { StepRepository } from '../../db/stepRepository';
import type { TutorialRepository } from '../../db/tutorialRepository';
import type { AiClient, ChatMessage } from './aiClient';
import { extractJsonObject } from './aiClient';
import type { AiSettingsService } from './aiSettingsService';
import { summarizeStepForAi } from './aiPrompts';

export const AI_ORGANIZE_PROMPT_VERSION = 'organize-v1';

export const ORGANIZE_SYSTEM_PROMPT = [
  '你是严谨的桌面软件图文教程结构编辑。用户会给出一篇教程的标题、简介和全部步骤（JSON，含步骤 id、标题、正文、动作类型、是否有截图等）。请为这篇教程提出少量、可验证的“结构整理建议”。',
  '允许的建议类型：',
  '1. merge（合并）：相邻两个步骤的正文在讲同一件事、后一步只是前一步的重复/碎片，合并后更清晰。必须给出 stepIds:[前一步id, 后一步id]，以及合并后的 title 和 description。只允许合并相邻两步。',
  '2. split（拆分）：一个步骤的正文明显包含两个不同的操作动作或结果，适合拆成两步。必须给出 stepId、拆分后的 firstTitle/firstDescription、secondTitle/secondDescription。不要改变原文的事实，只做清晰拆分。',
  '3. complete（补全）：整篇流程在结尾明显缺少一个必要步骤（例如没有说明如何验证结果/保存/关闭）。只能追加到教程末尾，无法指定位置。给出 title 和 description；不得编造你不确定的菜单路径、数值或界面元素；如果没有把握就不要提。',
  '通用要求：',
  '- 最多给出 6 条建议；没有高价值建议时返回空数组，不要为了凑数而提建议。',
  '- 每条建议都要说明理由 reason（为什么这样整理更好），confidence 只能是 "high"、"medium" 或 "low"。',
  '- 不要重写不需要整理的步骤，不要建议删除步骤或调整顺序，不要暴露或编造截图里的信息。',
  '- 标题不超过 20 个汉字（绝对不超过 80 个字符），描述用中文、简洁具体（不超过 120 个汉字）。',
  '- 只输出严格 JSON，不要 Markdown 代码围栏或解释。格式：',
  '{"suggestions":[',
  '{"kind":"merge","stepIds":["步骤id","步骤id"],"title":"...","description":"...","reason":"...","confidence":"high"},',
  '{"kind":"split","stepId":"步骤id","firstTitle":"...","firstDescription":"...","secondTitle":"...","secondDescription":"...","reason":"...","confidence":"medium"},',
  '{"kind":"complete","title":"...","description":"...","reason":"...","confidence":"medium"}',
  ']}',
].join('\n');

export const ORGANIZE_REPAIR_PROMPT =
  '上一次输出不符合约定格式。请只返回符合约定格式的严格 JSON，不要包含 Markdown 代码围栏或任何解释。';

const confidenceSchema = z.enum(['high', 'medium', 'low']).default('medium');
const textSchema = z.string().trim();

const rawMergeSchema = z.object({
  kind: z.literal('merge'),
  stepIds: z.tuple([z.string(), z.string()]),
  title: textSchema.min(1),
  description: textSchema.min(1),
  reason: textSchema.default(''),
  confidence: confidenceSchema,
});
const rawSplitSchema = z.object({
  kind: z.literal('split'),
  stepId: z.string(),
  firstTitle: textSchema.min(1),
  firstDescription: textSchema.min(1),
  secondTitle: textSchema.min(1),
  secondDescription: textSchema.min(1),
  reason: textSchema.default(''),
  confidence: confidenceSchema,
});
const rawCompleteSchema = z.object({
  kind: z.literal('complete'),
  title: textSchema.min(1),
  description: textSchema.min(1),
  reason: textSchema.default(''),
  confidence: confidenceSchema,
});
const rawOutputSchema = z.object({
  suggestions: z.array(z.unknown()).max(20),
});

export const organizeApplyInputSchema = z.object({
  tutorialId: z.string().min(1),
  baseRevisions: z.record(z.string(), z.number().int().min(1)),
  suggestion: z.discriminatedUnion('kind', [
    z.object({
      id: z.string().min(1),
      kind: z.literal('merge'),
      stepIds: z.tuple([z.string(), z.string()]),
      title: textSchema.min(1),
      description: textSchema.min(1),
      reason: z.string(),
      confidence: z.enum(['high', 'medium', 'low']),
    }),
    z.object({
      id: z.string().min(1),
      kind: z.literal('split'),
      stepId: z.string().min(1),
      firstTitle: textSchema.min(1),
      firstDescription: textSchema.min(1),
      secondTitle: textSchema.min(1),
      secondDescription: textSchema.min(1),
      reason: z.string(),
      confidence: z.enum(['high', 'medium', 'low']),
    }),
    z.object({
      id: z.string().min(1),
      kind: z.literal('complete'),
      title: textSchema.min(1),
      description: textSchema.min(1),
      reason: z.string(),
      confidence: z.enum(['high', 'medium', 'low']),
    }),
  ]),
});

export const organizeBatchApplyInputSchema = z
  .object({
    tutorialId: z.string().min(1),
    baseRevisions: z.record(z.string(), z.number().int().min(1)),
    suggestions: z.array(organizeApplyInputSchema.shape.suggestion).min(1).max(10),
  })
  .strict();

function clamp(value: string, max: number): string {
  const text = value.trim();
  return text.length > max ? text.slice(0, max).trim() : text;
}

function plainDoc(text: string): RichTextDoc {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function validateTitle(value: string): string {
  const title = value.trim();
  if (!title || title.length > 80) {
    throw new AppError('VALIDATION_FAILED', '建议的步骤标题需为 1–80 个字符，请重新生成建议。');
  }
  return title;
}

function validateDescription(value: string): string {
  const text = value.trim();
  if (!text || text.length > 5000) {
    throw new AppError('VALIDATION_FAILED', '建议的步骤描述需为 1–5000 个字符，请重新生成建议。');
  }
  return text;
}

const MAX_SUGGESTIONS = 6;

/**
 * A1：AI 教程级整理建议。organize() 只生成建议、不写数据库；applyOrganize() 仅在用户
 * 逐条确认后调用，并在事务内按 baseRevision 校验后应用，任何冲突都不写入。
 */
export class AiOrganizeService {
  constructor(
    private readonly deps: {
      tutorials: TutorialRepository;
      steps: StepRepository;
      settings: AiSettingsService;
      client: AiClient;
      runs?: AiRunRepository;
      now?: () => number;
    },
  ) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private async requestSuggestions(
    config: NonNullable<ReturnType<AiSettingsService['getRuntimeConfig']>>,
    messages: ChatMessage[],
  ): Promise<unknown[]> {
    const run = async (msgs: ChatMessage[]): Promise<unknown[]> => {
      const text = await this.deps.client.complete(config, msgs, {
        timeoutMs: 30_000,
        maxRetries: 1,
        maxTokens: 1800,
        temperature: 0.2,
      });
      const json = extractJsonObject(text);
      const parsed = rawOutputSchema.safeParse(json);
      if (!parsed.success) throw new AppError('AI_BAD_RESPONSE', 'AI 返回的整理建议不符合约定格式。');
      return parsed.data.suggestions;
    };
    try {
      return await run(messages);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'AI_BAD_RESPONSE') throw error;
      return run([
        ...messages,
        { role: 'assistant', content: '（上一次输出格式不符合约定）' },
        { role: 'user', content: ORGANIZE_REPAIR_PROMPT },
      ]);
    }
  }

  async organize(input: AiOrganizeInput): Promise<AiOrganizeResult> {
    const tutorial = this.deps.tutorials.get(input.tutorialId);
    if (!tutorial || tutorial.deletedAt !== null) {
      throw new AppError('NOT_FOUND', '教程不存在或已移入回收站。');
    }
    const active = this.deps.steps.listActive(tutorial.id);
    if (active.length === 0) throw new AppError('VALIDATION_FAILED', '教程还没有步骤，无法生成整理建议。');

    const config = this.deps.settings.requireConfig();
    const startedAt = this.now();
    const runId = this.deps.runs?.create({
      tutorialId: tutorial.id,
      kind: 'organize',
      provider: config.provider,
      model: config.model,
      promptVersion: AI_ORGANIZE_PROMPT_VERSION,
      requestedSteps: active.length,
      now: startedAt,
    });
    const payload = {
      tutorial: { title: tutorial.title, summary: tutorial.summary },
      steps: active.map((step, index) => ({
        order: index + 1,
        ...summarizeStepForAi(step, config.sendWindowTitle),
        description: step.plainText,
        hasScreenshot: Boolean(step.screenshotPath),
      })),
    };

    try {
      const raw = await this.requestSuggestions(config, [
        { role: 'system', content: ORGANIZE_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(payload) },
      ]);
      const index = new Map(active.map((step, i) => [step.id, i]));
      const suggestions: AiOrganizeSuggestion[] = [];
      for (const item of raw) {
        if (suggestions.length >= MAX_SUGGESTIONS) break;
        const id = `sug_${randomUUID().slice(0, 8)}`;
        const merge = rawMergeSchema.safeParse(item);
        if (merge.success) {
          const [primaryId, secondaryId] = merge.data.stepIds;
          const p = index.get(primaryId);
          const s = index.get(secondaryId);
          if (p === undefined || s !== p + 1) continue;
          suggestions.push({
            id,
            kind: 'merge',
            stepIds: [primaryId, secondaryId],
            title: clamp(merge.data.title, 80),
            description: clamp(merge.data.description, 5000),
            reason: clamp(merge.data.reason, 400),
            confidence: merge.data.confidence as AiOrganizeConfidence,
          });
          continue;
        }
        const split = rawSplitSchema.safeParse(item);
        if (split.success) {
          const step = active[index.get(split.data.stepId) ?? -1];
          if (!step || !step.plainText.trim()) continue;
          suggestions.push({
            id,
            kind: 'split',
            stepId: step.id,
            firstTitle: clamp(split.data.firstTitle, 80),
            firstDescription: clamp(split.data.firstDescription, 5000),
            secondTitle: clamp(split.data.secondTitle, 80),
            secondDescription: clamp(split.data.secondDescription, 5000),
            reason: clamp(split.data.reason, 400),
            confidence: split.data.confidence as AiOrganizeConfidence,
          });
          continue;
        }
        const complete = rawCompleteSchema.safeParse(item);
        if (complete.success) {
          suggestions.push({
            id,
            kind: 'complete',
            title: clamp(complete.data.title, 80),
            description: clamp(complete.data.description, 5000),
            reason: clamp(complete.data.reason, 400),
            confidence: complete.data.confidence as AiOrganizeConfidence,
          });
        }
      }
      const baseRevisions: Record<string, number> = {};
      for (const step of active) baseRevisions[step.id] = step.revision;
      const finishedAt = this.now();
      if (runId && this.deps.runs) {
        this.deps.runs.finish(runId, {
          status: 'completed',
          succeededSteps: suggestions.length,
          fallbackSteps: 0,
          latencyMs: finishedAt - startedAt,
          errorCode: null,
          now: finishedAt,
        });
      }
      return {
        tutorialId: tutorial.id,
        model: config.model,
        suggestions,
        baseRevisions,
        generatedAt: finishedAt,
      };
    } catch (error) {
      const finishedAt = this.now();
      const appError = toAppError(error);
      if (runId && this.deps.runs) {
        this.deps.runs.finish(runId, {
          status: 'failed',
          succeededSteps: 0,
          fallbackSteps: 0,
          latencyMs: finishedAt - startedAt,
          errorCode: appError.code,
          now: finishedAt,
        });
      }
      throw error;
    }
  }

  applyOrganize(input: AiOrganizeApplyInput): AiOrganizeApplyResult {
    const parsed = organizeApplyInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', '整理建议参数不合法，请重新生成建议。');
    }
    const { tutorialId, suggestion, baseRevisions } = parsed.data as AiOrganizeApplyInput;
    return this.deps.steps.transaction(() => this.applyOrganizeTx(tutorialId, suggestion, baseRevisions));
  }

  /** 批量应用：同一事务内顺序应用所选建议；步骤引用重叠或任一快照冲突时整批回滚。 */
  applyOrganizeBatch(input: AiOrganizeBatchApplyInput): AiOrganizeBatchApplyResult {
    const parsed = organizeBatchApplyInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', '整理建议参数不合法，请重新生成建议。');
    }
    const { tutorialId, suggestions, baseRevisions } = parsed.data as AiOrganizeBatchApplyInput;
    const used = new Map<string, string>();
    for (const suggestion of suggestions) {
      const ids =
        suggestion.kind === 'merge'
          ? suggestion.stepIds
          : suggestion.kind === 'split'
            ? [suggestion.stepId]
            : [];
      for (const id of ids) {
        if (used.has(id)) {
          throw new AppError(
            'VALIDATION_FAILED',
            '所选整理建议互相重叠（涉及同一步骤），请分开应用或只勾选其中一条。',
            { stepId: id, suggestionId: suggestion.id },
          );
        }
        used.set(id, suggestion.id);
      }
    }
    return this.deps.steps.transaction(() => {
      for (const suggestion of suggestions) {
        this.applyOrganizeTx(tutorialId, suggestion, baseRevisions);
      }
      const tutorial = this.deps.tutorials.get(tutorialId);
      if (!tutorial) throw new AppError('NOT_FOUND', '教程不存在。');
      return {
        tutorialId,
        steps: this.deps.steps.listActive(tutorialId),
        tutorial,
        appliedCount: suggestions.length,
      };
    });
  }

  private applyOrganizeTx(
    tutorialId: string,
    suggestion: AiOrganizeSuggestion,
    baseRevisions: Record<string, number>,
  ): AiOrganizeApplyResult {
    const tutorial = this.deps.tutorials.get(tutorialId);
    if (!tutorial || tutorial.deletedAt !== null) {
      throw new AppError('NOT_FOUND', '教程不存在或已移入回收站。');
    }
    const active = this.deps.steps.listActive(tutorialId);
    const index = new Map(active.map((step, i) => [step.id, i]));
    const requireSnapshot = (step: Step): void => {
      if (baseRevisions[step.id] !== step.revision) {
        throw new AppError(
          'DB_VERSION_CONFLICT',
          '步骤在你确认建议之前已被修改，请刷新教程并重新生成建议。',
          {
            stepId: step.id,
            latestRevision: step.revision,
          },
        );
      }
    };
    const now = this.now();
    let appliedKind: AiOrganizeSuggestion['kind'];

    if (suggestion.kind === 'merge') {
      const [primaryId, secondaryId] = suggestion.stepIds;
      const primaryIndex = index.get(primaryId);
      const secondaryIndex = index.get(secondaryId);
      if (primaryIndex === undefined || secondaryIndex !== primaryIndex + 1) {
        throw new AppError('VALIDATION_FAILED', '这两个步骤已不再相邻，请重新生成建议。');
      }
      const primary = active[primaryIndex]!;
      const secondary = active[secondaryIndex]!;
      requireSnapshot(primary);
      requireSnapshot(secondary);
      const title = validateTitle(suggestion.title);
      const description = validateDescription(suggestion.description);
      const richText = plainDoc(description);
      this.deps.steps.archive(primary, 'merge', now);
      this.deps.steps.archive(secondary, 'merge', now);
      const nextPrimary: Step = {
        ...primary,
        title,
        richText,
        plainText: richTextToPlain(richText),
        // 截图与标注（含马赛克）保留；旧批注基于被替换的文字，随正文一起失效。
        annotation: { ...primary.annotation, comments: [] },
        workflowState: 'edited',
        aiState: 'applied',
        textSource: 'ai',
        sensitiveReview: 'unchecked',
        confirmedAt: null,
        revision: primary.revision + 1,
        updatedAt: now,
      };
      this.deps.steps.update(nextPrimary);
      const nextSecondary: Step = {
        ...secondary,
        mergedIntoStepId: primary.id,
        deletedAt: now,
        workflowState: 'edited',
        confirmedAt: null,
        updatedAt: now,
      };
      this.deps.steps.update(nextSecondary);
      this.deps.steps.updateOrder(
        tutorialId,
        active.filter((step) => step.id !== secondary.id).map((step) => step.id),
        now,
      );
      appliedKind = 'merge';
    } else if (suggestion.kind === 'split') {
      const stepIndex = index.get(suggestion.stepId);
      if (stepIndex === undefined) throw new AppError('NOT_FOUND', '要拆分的步骤已不存在，请重新生成建议。');
      const step = active[stepIndex]!;
      requireSnapshot(step);
      const firstTitle = validateTitle(suggestion.firstTitle);
      const secondTitle = validateTitle(suggestion.secondTitle);
      const firstDoc = plainDoc(validateDescription(suggestion.firstDescription));
      const secondDoc = plainDoc(validateDescription(suggestion.secondDescription));
      this.deps.steps.archive(step, 'split', now);
      const nextPrimary: Step = {
        ...step,
        title: firstTitle,
        richText: firstDoc,
        plainText: richTextToPlain(firstDoc),
        // 保留原截图和所有标注形状（含马赛克），敏感自查回到未检查；旧批注随文字失效。
        annotation: { ...step.annotation, comments: [] },
        workflowState: 'edited',
        aiState: 'applied',
        textSource: 'ai',
        sensitiveReview: 'unchecked',
        confirmedAt: null,
        revision: step.revision + 1,
        updatedAt: now,
      };
      this.deps.steps.update(nextPrimary);
      const newStep = buildStep({
        id: newId('stp'),
        tutorialId,
        sessionId: null,
        orderIndex: stepIndex + 1,
        actionType: 'manual',
        title: secondTitle,
        richText: secondDoc,
        plainText: richTextToPlain(secondDoc),
        screenshotPath: null,
        imageWidth: null,
        imageHeight: null,
        annotation: emptyAnnotation(),
        workflowState: 'edited',
        aiState: 'applied',
        textSource: 'ai',
        sensitiveReview: 'unchecked',
        context: { manual: true, splitFromStepId: step.id },
        createdAt: now,
        updatedAt: now,
      });
      this.deps.steps.insertMany([newStep]);
      const order = [
        ...active.slice(0, stepIndex).map((item) => item.id),
        step.id,
        newStep.id,
        ...active.slice(stepIndex + 1).map((item) => item.id),
      ];
      this.deps.steps.updateOrder(tutorialId, order, now);
      appliedKind = 'split';
    } else {
      const title = validateTitle(suggestion.title);
      const description = validateDescription(suggestion.description);
      const richText = plainDoc(description);
      const newStep = buildStep({
        id: newId('stp'),
        tutorialId,
        sessionId: null,
        orderIndex: active.length,
        actionType: 'manual',
        title,
        richText,
        plainText: richTextToPlain(richText),
        screenshotPath: null,
        imageWidth: null,
        imageHeight: null,
        annotation: emptyAnnotation(),
        workflowState: 'edited',
        aiState: 'applied',
        textSource: 'ai',
        sensitiveReview: 'unchecked',
        context: { manual: true },
        createdAt: now,
        updatedAt: now,
      });
      this.deps.steps.insertMany([newStep]);
      appliedKind = 'complete';
    }

    this.deps.tutorials.touch(tutorialId, now);
    const updatedTutorial = this.deps.tutorials.get(tutorialId);
    if (!updatedTutorial) throw new AppError('NOT_FOUND', '教程不存在。');
    return {
      tutorialId,
      steps: this.deps.steps.listActive(tutorialId),
      tutorial: updatedTutorial,
      appliedKind,
    };
  }
}
