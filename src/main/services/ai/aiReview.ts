import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError, toAppError } from '../../../shared/errors';
import type {
  AiReviewCategory,
  AiReviewCoverage,
  AiReviewCoverageItem,
  AiReviewEvidenceType,
  AiReviewFinding,
  AiReviewInput,
  AiReviewResult,
  AiReviewScope,
  AiReviewSeverity,
} from '../../../shared/types';
import type { Tutorial } from '../../../shared/schemas/tutorial';
import type { Step } from '../../../shared/schemas/step';
import { resolveAssetPath } from '../../paths';
import type { TutorialRepository } from '../../db/tutorialRepository';
import type { StepRepository } from '../../db/stepRepository';
import type { AiRunRepository } from '../../db/aiRunRepository';
import type { AiModelConfig, ChatMessage } from './aiClient';
import { extractJsonObject, type AiClient } from './aiClient';
import type { AiSettingsService, AiVisionRuntimeConfig } from './aiSettingsService';
import { summarizeStepForAi, type StepEventSummary } from './aiPrompts';
import type { BakeInput } from '../export/exportService';

export const AI_REVIEW_PROMPT_VERSION = 'review-v1';
export const AI_VISION_REVIEW_PROMPT_VERSION = 'vision-review-v1';

export const TEXT_REVIEW_SYSTEM_PROMPT = [
  '你是严谨的桌面软件图文教程审校编辑。用户会给出一篇教程的标题、简介和步骤事件摘要（JSON）。请只检查文字内容，不要猜测截图里有什么。',
  '检查三个维度：',
  'A. 事实一致性（category=fact）：标题/描述是否与给出的动作、目标、窗口标题、快捷键、输入摘要矛盾；是否编造了证据中没有的菜单、数值、文件名或结果。',
  'B. 步骤完整性（category=completeness）：对单个教程而言，是否存在明显缺漏的描述（例如只写了“输入”但没写输入什么、没有说明预期结果）。只指出能从给定信息判断的缺漏，不要要求补充你并不掌握的信息。',
  'C. 表达与易读性（category=readability）：措辞是否含糊、歧义、与操作目标不符，或难以照做。',
  'D. 用户意图：按整篇教程的步骤顺序理解这次操作要完成的目标；不要脱离流程孤立地挑错，也不要把前后步骤已说明的前提、结果或合理省略当成缺漏。',
  '证据类型 evidenceType：能从给定 JSON 直接核对的写 "text"；属于你的合理推测、需要人工确认的写 "inference"。severity 只能是 "high"（明显错误/会误导操作）、"medium"（可能影响理解）、"low"（措辞建议）。',
  '要求：不得修改步骤结构或编造证据；没有问题时 findings 返回空数组；每条 finding 必须给出 stepId（对应输入中的 id）或 null、category、severity、evidenceType、summary（一句话说明问题）、suggestion（可操作的建议）、excerpt（可选的原文片段或 null）。',
  '只输出严格 JSON：{"findings":[{"stepId":"步骤 id 或 null","category":"fact","severity":"high","evidenceType":"text","summary":"...","suggestion":"...","excerpt":"..."}]}，不要输出 Markdown 或解释。',
].join('\n');

export const VISION_REVIEW_SYSTEM_PROMPT = [
  '你是严谨的桌面软件图文教程审校编辑。用户会给出一个步骤的标题、文字描述、动作摘要和一张教程截图（默认是操作后的结果帧，可能已包含用户的标注与马赛克）。请结合整篇教程的操作流程与用户意图，只核对“截图实际可见的内容”与“文字描述”是否矛盾。',
  '规则：',
  '1. 只描述截图中确实可见的界面元素；不要猜测被马赛克或其他遮挡覆盖的内容，也不要声称看到了不存在的东西。',
  '2. 用户可能使用分屏、多窗口或多显示器，截图只覆盖其中一个瞬间的屏幕；文字可能描述另一个窗口里的操作、正在演示的操作流程、后续步骤或前置条件。截图中没有出现文字提到的按钮/菜单/数值/结果，或画面停留在桌面/另一窗口，本身不等于图文不符，也不代表用户没有执行该操作。',
  '3. 只有截图中的明确可见信息与文字直接矛盾时（例如文字说结果已经显示在界面上，而截图同一区域清楚显示相反结果），才可把 evidenceType 写为 "image"，并把 severity 定为 "high" 或 "medium"。对于截图中看不到、无法确认的内容，只能写 "inference"（推测/待人工核实）或在不确定时不要报出。不要断言“操作未完成/步骤做错了/功能失败”。',
  '4. severity 只能是 "high"（明确的图文矛盾，会误导操作）、"medium"（可见的表述不够准确）、"low"（措辞建议）；避免仅因截图看不到某元素就给 medium/high。',
  '5. 不要评价画面美观，不要提图片中未出现的信息，不要修改步骤结构。',
  '6. 只输出严格 JSON：{"findings":[{"severity":"high","evidenceType":"image","summary":"一句话说明图文哪里不一致或需要人工核实","suggestion":"可操作的修改建议","excerpt":"相关文字片段或 null"}]}；没有问题时 findings 返回空数组。',
  '7. 严格输出 JSON，不要 Markdown 代码围栏或解释。',
].join('\n');

export const REVIEW_REPAIR_PROMPT =
  '上一次输出不符合约定格式。请只返回符合约定格式的严格 JSON，不要包含 Markdown 代码围栏或任何解释。';

const severitySchema = z.enum(['high', 'medium', 'low']);
const textFindingSchema = z.object({
  stepId: z.string().nullable().optional(),
  category: z.enum(['fact', 'completeness', 'readability']),
  severity: severitySchema,
  evidenceType: z.enum(['text', 'inference']).optional(),
  summary: z.string().trim().min(1),
  suggestion: z.string().trim(),
  excerpt: z.string().trim().nullable().optional(),
});
export const textReviewOutputSchema = z.object({
  findings: z.array(textFindingSchema).max(30),
});

const visionFindingSchema = z.object({
  severity: severitySchema,
  evidenceType: z.enum(['image', 'inference']).optional(),
  summary: z.string().trim().min(1),
  suggestion: z.string().trim(),
  excerpt: z.string().trim().nullable().optional(),
});
export const visionReviewOutputSchema = z.object({
  findings: z.array(visionFindingSchema).max(8),
});

function clampText(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

const COVERAGE_DONE: AiReviewCoverageItem = {
  status: 'checked',
  message: '已完成检查，共检查：',
};

/**
 * 只读的 AI 审校：不写数据库、不改步骤、不自动应用任何建议。
 * 文本检查走文本模型；图文一致性只在用户显式勾选允许发送截图且配置了视觉模型时才发图。
 */
export class AiReviewService {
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

  private async requestJson<T>(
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
        temperature: 0.1,
      });
      const json = extractJsonObject(text);
      const parsed = parse(json);
      if (parsed === null) throw new AppError('AI_BAD_RESPONSE', 'AI 返回的审校结果不符合约定格式。');
      return parsed;
    };
    try {
      return await request(messages);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'AI_BAD_RESPONSE') throw error;
      const repaired: ChatMessage[] = [
        ...messages,
        { role: 'assistant', content: '（上一次输出格式不符合约定）' },
        { role: 'user', content: REVIEW_REPAIR_PROMPT },
      ];
      const result = await request(repaired);
      if (result === null) throw new AppError('AI_BAD_RESPONSE', 'AI 返回的审校结果不符合约定格式。');
      return result;
    }
  }

  private async checkText(
    tutorial: Tutorial,
    targetSteps: Step[],
    scope: AiReviewScope,
    config: AiModelConfig,
    sendWindowTitle: boolean,
  ): Promise<AiReviewFinding[]> {
    const payload = {
      tutorial: { title: tutorial.title, summary: tutorial.summary },
      scope: scope === 'step' ? 'single_step' : 'whole_tutorial',
      steps: targetSteps.map((step) => summarizeStepForAi(step, sendWindowTitle)),
    };
    const parsed = await this.requestJson(
      config,
      [
        { role: 'system', content: TEXT_REVIEW_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(payload) },
      ],
      (json) => {
        const result = textReviewOutputSchema.safeParse(json);
        return result.success ? result.data : null;
      },
      30_000,
      2_000,
    );
    const stepIds = new Set(targetSteps.map((step) => step.id));
    return parsed.findings.map((item) => ({
      id: `rev_${randomUUID().slice(0, 8)}`,
      stepId: item.stepId && stepIds.has(item.stepId) ? item.stepId : null,
      category: item.category as AiReviewCategory,
      severity: item.severity as AiReviewSeverity,
      evidenceType: (item.evidenceType ?? 'text') as AiReviewEvidenceType,
      summary: clampText(item.summary, 600),
      suggestion: item.suggestion ? clampText(item.suggestion, 800) : '请人工核对本步内容。',
      excerpt: item.excerpt ? clampText(item.excerpt, 200) : null,
    }));
  }

  private visionPrompt(step: Step, sendWindowTitle: boolean): string {
    const summary: StepEventSummary & { description: string } = {
      ...summarizeStepForAi(step, sendWindowTitle),
      description: step.plainText,
    };
    return JSON.stringify(summary);
  }

  private async checkImages(
    targetSteps: Step[],
    visionConfig: AiVisionRuntimeConfig,
    sendWindowTitle: boolean,
  ): Promise<{ findings: AiReviewFinding[]; coverage: AiReviewCoverageItem }> {
    const withShots = targetSteps.filter(
      (step) => step.screenshotPath && step.imageWidth !== null && step.imageHeight !== null,
    );
    if (withShots.length === 0) {
      return {
        findings: [],
        coverage: { status: 'skipped', message: '当前范围没有带截图的步骤，无法核对图文一致性。' },
      };
    }
    const findings: AiReviewFinding[] = [];
    let checked = 0;
    let failed = 0;
    let firstError: string | null = null;
    for (const step of withShots) {
      try {
        const imagePath = resolveAssetPath(this.deps.assetsDir, step.screenshotPath as string);
        if (!imagePath || !existsSync(imagePath)) throw new Error('截图文件不存在');
        const rawPng = readFileSync(imagePath);
        const baked = await this.deps.baker.bake({
          stepId: step.id,
          rawPng,
          annotation: step.annotation,
          width: step.imageWidth as number,
          height: step.imageHeight as number,
        });
        const parsed = await this.requestJson(
          visionConfig,
          [
            { role: 'system', content: VISION_REVIEW_SYSTEM_PROMPT },
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `步骤文字与动作摘要（JSON）：\n${this.visionPrompt(step, sendWindowTitle)}`,
                },
                {
                  type: 'image_url',
                  image_url: { url: `data:image/png;base64,${baked.toString('base64')}` },
                },
              ],
            },
          ],
          (json) => {
            const result = visionReviewOutputSchema.safeParse(json);
            return result.success ? result.data : null;
          },
          30_000,
          1_200,
        );
        for (const item of parsed.findings) {
          findings.push({
            id: `rev_${randomUUID().slice(0, 8)}`,
            stepId: step.id,
            category: 'image_text',
            severity: item.severity as AiReviewSeverity,
            evidenceType: item.evidenceType === 'inference' ? 'inference' : 'image',
            summary: clampText(item.summary, 600),
            suggestion: item.suggestion ? clampText(item.suggestion, 800) : '请人工核对截图与文字是否一致。',
            excerpt: item.excerpt ? clampText(item.excerpt, 200) : null,
          });
        }
        checked++;
      } catch (error) {
        failed++;
        const appError = toAppError(error);
        if (!firstError) firstError = appError.message;
      }
    }
    if (failed === 0) {
      return {
        findings,
        coverage: {
          status: 'checked',
          message: `已核对 ${checked}/${withShots.length} 张截图（已包含标注与马赛克的大图），模型：${visionConfig.model}。`,
        },
      };
    }
    const status: AiReviewCoverageItem['status'] = checked > 0 ? 'partial' : 'failed';
    return {
      findings,
      coverage: {
        status,
        message: `已核对 ${checked}/${withShots.length} 张截图；${failed} 张未能完成图文核对，未对其给出任何推测。${firstError ? `原因：${firstError}` : ''}`,
      },
    };
  }

  async review(input: AiReviewInput): Promise<AiReviewResult> {
    const tutorial = this.deps.tutorials.get(input.tutorialId);
    if (!tutorial || tutorial.deletedAt !== null) {
      throw new AppError('NOT_FOUND', '教程不存在或已移入回收站。');
    }
    const allSteps = this.deps.steps.listActive(tutorial.id);
    const targetSteps =
      input.scope === 'step' ? allSteps.filter((step) => step.id === input.stepId) : allSteps;
    if (input.scope === 'step' && targetSteps.length === 0) {
      throw new AppError('VALIDATION_FAILED', '要检查的步骤不存在、已删除或不属于当前教程。');
    }
    if (targetSteps.length === 0) {
      throw new AppError('VALIDATION_FAILED', '教程还没有可检查的步骤。');
    }

    const config = this.deps.settings.requireConfig();
    const startedAt = this.now();
    const runId = this.deps.runs?.create({
      tutorialId: tutorial.id,
      kind: 'review',
      provider: config.provider,
      model: config.model,
      promptVersion: AI_REVIEW_PROMPT_VERSION,
      requestedSteps: targetSteps.length,
      now: startedAt,
    });
    try {
      const sendWindowTitle = config.sendWindowTitle;
      const textFindings = await this.checkText(tutorial, targetSteps, input.scope, config, sendWindowTitle);

      let imageText: AiReviewCoverageItem;
      let imageFindings: AiReviewFinding[] = [];
      const visionReason = this.deps.settings.visionUnavailableReason();
      if (visionReason) {
        imageText = { status: 'skipped', message: `未进行图文核对：${visionReason}` };
      } else if (!input.allowScreenshots) {
        imageText = {
          status: 'skipped',
          message: '未进行图文核对：尚未同意发送当前范围的截图给视觉模型。勾选同意后重新检查即可。',
        };
      } else {
        const visionConfig = this.deps.settings.getVisionRuntimeConfig();
        if (!visionConfig) {
          imageText = { status: 'skipped', message: '未进行图文核对：视觉模型配置不可用。' };
        } else {
          try {
            const result = await this.checkImages(targetSteps, visionConfig, sendWindowTitle);
            imageFindings = result.findings;
            imageText = result.coverage;
          } catch (error) {
            const message = toAppError(error).message;
            imageText = { status: 'failed', message: `图文核对未完成：${message}` };
          }
        }
      }

      const coverage: AiReviewCoverage = {
        fact: {
          ...COVERAGE_DONE,
          message: `${COVERAGE_DONE.message}${targetSteps.length} 个步骤的事实一致性（模型：${config.model}）。`,
        },
        completeness: {
          ...COVERAGE_DONE,
          message: `${COVERAGE_DONE.message}${targetSteps.length} 个步骤的描述完整性。`,
        },
        readability: {
          ...COVERAGE_DONE,
          message: `${COVERAGE_DONE.message}${targetSteps.length} 个步骤的表达与易读性。`,
        },
        imageText,
      };
      const findings = [...textFindings, ...imageFindings].sort((a, b) => {
        if (!a.stepId && b.stepId) return 1;
        if (a.stepId && !b.stepId) return -1;
        const order = { high: 0, medium: 1, low: 2 } as const;
        return order[a.severity] - order[b.severity];
      });
      const checkedAt = this.now();
      if (runId && this.deps.runs) {
        this.deps.runs.finish(runId, {
          status: 'completed',
          succeededSteps: targetSteps.length,
          fallbackSteps: 0,
          latencyMs: checkedAt - startedAt,
          errorCode: null,
          now: checkedAt,
        });
      }
      return {
        tutorialId: tutorial.id,
        scope: input.scope,
        stepId: input.stepId ?? null,
        coveredStepIds: targetSteps.map((step) => step.id),
        model: config.model,
        visionModel:
          imageText.status === 'checked' || imageText.status === 'partial'
            ? this.deps.settings.getView().visionModel || null
            : null,
        coverage,
        findings,
        checkedAt,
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
