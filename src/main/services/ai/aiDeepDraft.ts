import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { AppError, toAppError } from '../../../shared/errors';
import type {
  DeepDraftBrief,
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

export const DEEP_DRAFT_PROMPT_VERSION = 'deep-draft-v2';
export const DEEP_DRAFT_BATCH_SIZE = 6;

export const BRIEF_SYSTEM_PROMPT = [
  '你是资深桌面软件教程结构编辑。先不要写最终成稿，只做“教程理解简报”。',
  '你会收到：教程当前标题与简介、全部步骤的概览（步骤 id、序号、动作类型、当前标题与文字、是否在本次范围）、作者补充说明，以及可选的每步截图观察摘要。',
  '请先理解整篇教程要完成什么任务、读者是谁、需要什么前置条件、步骤可以分成哪些阶段，以及哪里存在结构或表述问题。',
  '只依据给出的信息与补充说明；不确定的内容请写入 structureNotes 或 prerequisites，不要编造界面名称、菜单路径、数值或结果。',
  '只输出严格 JSON（不要代码围栏或解释）：',
  '{"goal":"教程目标，≤80字","audience":"适用读者与场景，≤60字","prerequisites":["前置条件"],"stages":[{"title":"阶段名","purpose":"这个阶段要完成什么","stepIds":["步骤id"]}],"structureNotes":["结构观察：疑似重复/文字与动作不符/缺少关键结果/表述空泛；没有则为空数组"],"terminology":[{"term":"术语","meaning":"统一用法说明"}]}',
  '要求：stages 按步骤顺序覆盖输入中的全部步骤 id（每个 id 只出现一次，不要编造 id）；prerequisites 0–6 条；structureNotes 0–6 条；terminology 3–8 条。',
].join('\n');

export const DEEP_DRAFT_SYSTEM_PROMPT = [
  '你是资深桌面软件教程作者。你会收到一份“教程理解简报”、整篇教程概览、作者补充说明，以及本批要撰写的步骤事实卡（动作类型、目标控件、窗口/应用、输入摘要、快捷键、滚动/拖拽/按键信息、当前文字、批注，以及可选的截图结构化观察）。',
  '请严格依据简报和事实卡，为本批步骤撰写更完整、具体、照着就能操作的中文教程稿：',
  '1. tutorialTitle（≤24 个汉字）概括能完成的任务；tutorialSummary（≤120 字）说明适用场景与最终结果。每个批次都要返回这两个字段，同一教程内保持一致。',
  '2. 每个步骤给出：title（≤22 个汉字，且整篇不重复）、description（2–4 句、≤180 字，说明在哪里对什么对象做什么、应该看到什么结果或如何判断成功）、tip（只在确有价值时给一句易错点或前置条件，否则 null）。',
  '3. 把当前文字中含糊的说法改成具体对象与动作；统一使用简报 terminology 中的术语。不要用“按提示操作、完成相应操作、继续下一步、进行相关操作、根据需要设置”这类空话。',
  '4. 若有截图观察：可把观察到的窗口/界面、可见按钮或文字、当前结果、标注/遮挡含义写进说明；观察中“不确定/看不清/被遮挡”的内容不得当作事实；不得声称看到了观察里没有的菜单、按钮、数值、路径或结果。',
  '5. 若没有截图观察：只依据动作摘要、当前文字、上下文与补充说明撰写；信息不足时写清可确定的动作、对象与应检查的界面，不要编造具体菜单名、数值、路径或结果。',
  '6. 只撰写本批列出的步骤，必须原样保留每个步骤的 id 与顺序；不合并、不拆分、不新增、不删除步骤；不要返回未在本批中的步骤。',
  '7. 只输出严格 JSON（不要 Markdown、代码围栏、解释或额外字段）：',
  '{"tutorialTitle":"...","tutorialSummary":"...","steps":[{"stepId":"原 id","title":"...","description":"...","tip":"可选一句话或 null"}]}',
].join('\n');

export const IMAGE_OBSERVATION_SYSTEM_PROMPT = [
  '你是严谨的桌面界面截图观察员。请客观记录这张教程截图里实际可见的界面（窗口/页面、按钮、文字、图标、当前状态或操作结果），以及高亮、标注或马赛克覆盖的区域。',
  '只写确实看得清的内容。看不清、被截断或被马赛克遮挡的内容写进 uncertain，不要猜测；不要评价截图好坏，不要扩写教程，不要输出观察之外的推测。',
  '请只输出严格 JSON（不要代码围栏或解释）：',
  '{"window":"窗口或应用名称，看不清填空字符串","visible":["可见的主要区域、按钮或文字，最多 8 条"],"state":"当前可见状态或操作后的结果","targets":["与本步操作相关且可见的目标控件/区域，没有则空数组"],"annotations":"标注、箭头、高亮或马赛克遮挡的位置与含义；没有填空字符串","uncertain":["看不清或被遮挡、不确定的内容，没有则空数组"],"summary":"一句客观摘要，≤80字"}',
].join('\n');

const briefSchema = z.object({
  goal: z.string().trim().min(1).max(240),
  audience: z.string().trim().max(160).default(''),
  prerequisites: z.array(z.string().trim().min(1).max(160)).max(8).default([]),
  stages: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(60),
        purpose: z.string().trim().max(200).default(''),
        stepIds: z.array(z.string().min(1)).max(100).default([]),
      }),
    )
    .max(10)
    .default([]),
  structureNotes: z.array(z.string().trim().min(1).max(200)).max(8).default([]),
  terminology: z
    .array(
      z.object({
        term: z.string().trim().min(1).max(40),
        meaning: z.string().trim().min(1).max(120),
      }),
    )
    .max(10)
    .default([]),
});

const rawObservationSchema = z.object({
  window: z.string().trim().max(120).default(''),
  visible: z.array(z.string().trim().min(1).max(160)).max(12).default([]),
  state: z.string().trim().max(240).default(''),
  targets: z.array(z.string().trim().min(1).max(160)).max(10).default([]),
  annotations: z.string().trim().max(160).default(''),
  uncertain: z.array(z.string().trim().min(1).max(160)).max(6).default([]),
  summary: z.string().trim().min(1).max(240),
});
type RawObservation = z.infer<typeof rawObservationSchema>;

const composeStepSchema = z.object({
  stepId: z.string().min(1),
  title: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(500),
  tip: z.string().trim().max(200).nullable().optional(),
});
const composeSchema = z.object({
  tutorialTitle: z.string().trim().min(1).max(40),
  tutorialSummary: z.string().trim().min(1).max(300),
  steps: z.array(composeStepSchema).min(1).max(20),
});
type ComposeResult = z.infer<typeof composeSchema>;

interface StepFact {
  id: string;
  number: number;
  inScope: boolean;
  actionType: Step['actionType'];
  title: string;
  currentText: string;
  target: string | null;
  targetKind: string | null;
  appName: string | null;
  windowTitle: string | null;
  inputSummary: string | null;
  inputKind: string | null;
  passwordInput: boolean;
  clickCount: number | null;
  shortcut: string | null;
  dragDistanceDip: number | null;
  scrollDirection: string | null;
  scrollSteps: number | null;
  keyNames: string[];
  manual: boolean;
  comments: string[];
  hasImage: boolean;
  observation: RawObservation | null;
  observationText: string | null;
}

interface ComposeIssue {
  stepId: string;
  issues: string[];
}

const GENERIC_PHRASES =
  /按提示(操作|进行)?|按照提示|完成相应(的)?操作|进行相关(的)?操作|执行相应(的)?操作|继续下一步(操作)?|后续操作|根据需要(进行)?(设置|操作)|进行下一步操作/;
const PLACEHOLDER_PHRASES = /(\.\.\.|……|省略号|此处省略)/;
const MAX_OBSERVATION_STEPS = 8;

function observationToText(raw: RawObservation): string {
  const parts: string[] = [];
  if (raw.window) parts.push(`窗口/界面：${raw.window}`);
  if (raw.visible.length > 0) parts.push(`可见内容：${raw.visible.join('；')}`);
  if (raw.state) parts.push(`当前状态/结果：${raw.state}`);
  if (raw.targets.length > 0) parts.push(`可见目标：${raw.targets.join('；')}`);
  if (raw.annotations) parts.push(`标注/遮挡：${raw.annotations}`);
  if (raw.uncertain.length > 0) parts.push(`看不清/不确定：${raw.uncertain.join('；')}`);
  parts.push(`摘要：${raw.summary}`);
  return parts.join(' ').slice(0, 600);
}

function normalizedText(value: string): string {
  return value.replace(/\s+/g, '').toLowerCase();
}

function clampNote(value: string | undefined): string | null {
  const text = (value ?? '').trim();
  return text ? text.slice(0, 500) : null;
}

/**
 * AI 深度成稿（两阶段）：
 * 1. 可选的结构化截图观察（每步最多第一张结果图，最多 8 步，仅用户明确同意且视觉模型可用）；
 * 2. 教程理解简报 → 分批撰稿 → 本地一致性检查与一次定向修复。
 * 只返回待人工勾选确认的建议；不写教程/步骤/草稿，失败或未通过检查的步骤保留原文。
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
    options: {
      timeoutMs: number;
      maxTokens: number;
      temperature?: number;
      maxRetries?: number;
      repairHint?: string;
    },
  ): Promise<T> {
    const request = async (msgs: ChatMessage[]): Promise<T> => {
      const text = await this.deps.client.complete(config, msgs, {
        timeoutMs: options.timeoutMs,
        maxRetries: options.maxRetries ?? 1,
        maxTokens: options.maxTokens,
        temperature: options.temperature ?? 0.2,
      });
      const parsed = parse(extractJsonObject(text));
      if (parsed === null) {
        throw new AppError('AI_BAD_RESPONSE', 'AI 返回的成稿格式不符合约定，请重试。');
      }
      return parsed;
    };
    try {
      return await request(messages);
    } catch (error) {
      if (toAppError(error).code !== 'AI_BAD_RESPONSE') throw error;
      return await request([
        ...messages,
        { role: 'assistant', content: '上一次输出格式或内容不符合约定。' },
        {
          role: 'user',
          content:
            options.repairHint ??
            '请逐条修复上一次的问题，并只返回符合约定结构的严格 JSON：保留所有要求的步骤 id，不要输出代码围栏或解释。',
        },
      ]);
    }
  }

  private async observeImage(
    step: Step,
    stepNumber: number,
    imageId: string,
    path: string,
    config: AiModelConfig,
  ): Promise<RawObservation | null> {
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
      return await this.completeJson(
        config,
        [
          { role: 'system', content: IMAGE_OBSERVATION_SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `这是第 ${stepNumber} 步的结果截图（包含标注与马赛克）。请只记录确实可见的内容。`,
              },
              { type: 'image_url', image_url: { url: pngDataUrl(png) } },
            ],
          },
        ],
        (value) => {
          const parsed = rawObservationSchema.safeParse(value);
          return parsed.success ? parsed.data : null;
        },
        { timeoutMs: 40_000, maxRetries: 0, maxTokens: 1600, temperature: 0.1 },
      );
    } catch {
      return null;
    }
  }

  private buildFacts(
    steps: Step[],
    targetIds: Set<string>,
    observations: Map<string, RawObservation>,
  ): StepFact[] {
    return steps.map((step, index) => {
      const context = step.context;
      const images = effectiveImages(step);
      const showInput =
        !context.passwordInput && context.inputKind !== 'password' && context.inputSummary
          ? context.inputSummary
          : null;
      return {
        id: step.id,
        number: index + 1,
        inScope: targetIds.has(step.id),
        actionType: step.actionType,
        title: step.title,
        currentText: step.plainText,
        target: context.target ?? null,
        targetKind: context.targetKind ?? null,
        appName: context.window?.appName ?? context.window?.processName ?? null,
        windowTitle: context.window?.title ?? null,
        inputSummary: showInput,
        inputKind: context.inputKind ?? null,
        passwordInput: context.passwordInput === true,
        clickCount: context.clickCount ?? null,
        shortcut: context.shortcut ?? null,
        dragDistanceDip: context.dragDistanceDip !== undefined ? context.dragDistanceDip : null,
        scrollDirection: context.scrollDirection ?? null,
        scrollSteps: context.scrollSteps !== undefined ? context.scrollSteps : null,
        keyNames: context.keyNames ?? [],
        manual: context.manual === true,
        comments: images.flatMap((image) =>
          image.annotation.comments.map((comment) => `[${comment.index}] ${comment.text}`),
        ),
        hasImage: images.length > 0,
        observation: observations.get(step.id) ?? null,
        observationText: observations.has(step.id) ? observationToText(observations.get(step.id)!) : null,
      };
    });
  }

  private overviewOf(facts: StepFact[]): Array<Record<string, unknown>> {
    return facts.map((fact) => ({
      id: fact.id,
      number: fact.number,
      inScope: fact.inScope,
      actionType: fact.actionType,
      title: fact.title,
      currentText: fact.currentText,
      observation: fact.observationText,
    }));
  }

  private detailedFact(fact: StepFact): Record<string, unknown> {
    return {
      id: fact.id,
      number: fact.number,
      actionType: fact.actionType,
      currentTitle: fact.title,
      currentText: fact.currentText,
      facts: {
        windowTitle: fact.windowTitle,
        appName: fact.appName,
        target: fact.target,
        targetKind: fact.targetKind,
        inputSummary: fact.inputSummary,
        inputKind: fact.inputKind,
        passwordInput: fact.passwordInput,
        clickCount: fact.clickCount,
        shortcut: fact.shortcut,
        dragDistanceDip: fact.dragDistanceDip,
        scrollDirection: fact.scrollDirection,
        scrollSteps: fact.scrollSteps,
        keyNames: fact.keyNames,
        manual: fact.manual,
        comments: fact.comments,
        imageCount: fact.hasImage ? 1 : 0,
      },
      observation: fact.observation,
    };
  }

  private normalizeBrief(
    raw: z.infer<typeof briefSchema>,
    facts: StepFact[],
    targetFacts: StepFact[],
  ): DeepDraftBrief {
    const idToNumber = new Map(facts.map((fact) => [fact.id, fact.number]));
    const seen = new Set<string>();
    const stages = raw.stages
      .map((stage) => {
        const stepNumbers: number[] = [];
        for (const id of stage.stepIds) {
          if (seen.has(id)) continue;
          const number = idToNumber.get(id);
          if (number === undefined) continue;
          seen.add(id);
          stepNumbers.push(number);
        }
        return { title: stage.title, purpose: stage.purpose, stepNumbers };
      })
      .filter((stage) => stage.stepNumbers.length > 0);
    if (stages.length === 0) {
      stages.push({
        title: '教程流程',
        purpose: '按录制顺序完成全部操作并检查结果',
        stepNumbers: targetFacts.map((fact) => fact.number),
      });
    }
    return {
      goal: raw.goal,
      audience: raw.audience || '需要使用该流程完成任务的读者',
      prerequisites: raw.prerequisites,
      stages,
      structureNotes: raw.structureNotes,
      terminology: raw.terminology,
    };
  }

  private async understandTutorial(
    config: AiModelConfig,
    facts: StepFact[],
    targetFacts: StepFact[],
    note: string | null,
    current: { title: string; summary: string },
  ): Promise<DeepDraftBrief> {
    const payload = {
      task: '先理解整篇教程，不写最终成稿。',
      current,
      scopeNote: 'inScope=false 的步骤不在本次改写范围内，但请结合它们理解整篇流程；stages 需覆盖全部步骤。',
      authorNote: note ?? '（作者未填写补充说明；请仅依据下列信息理解，不确定的写入 structureNotes）',
      steps: this.overviewOf(facts),
    };
    const raw = await this.completeJson(
      config,
      [
        { role: 'system', content: BRIEF_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(payload) },
      ],
      (value) => {
        const parsed = briefSchema.safeParse(value);
        return parsed.success ? parsed.data : null;
      },
      { timeoutMs: 55_000, maxTokens: 2400, temperature: 0.2 },
    );
    return this.normalizeBrief(raw, facts, targetFacts);
  }

  private async composeBatch(
    config: AiModelConfig,
    brief: DeepDraftBrief,
    note: string | null,
    current: { title: string; summary: string },
    facts: StepFact[],
    batchFacts: StepFact[],
    options: {
      batchIndex: number;
      batchCount: number;
      feedback?: { stepId: string; issues: string[]; previous: ComposeStep }[];
    },
  ): Promise<ComposeResult> {
    const batchIds = new Set(batchFacts.map((fact) => fact.id));
    const payload = {
      task:
        options.feedback && options.feedback.length > 0
          ? '这是一次定向修复：只重写 repairFeedback 中列出的步骤，并逐条修复其中的 issues；其余批次步骤仍需按原结果完整返回本批全部步骤。'
          : '请为本批步骤撰写最终教程成稿。',
      current,
      brief,
      authorNote: note ?? '（无补充说明）',
      batch: { index: options.batchIndex + 1, total: options.batchCount, stepIds: [...batchIds] },
      tutorialOverview: this.overviewOf(facts),
      batchSteps: batchFacts.map((fact) => this.detailedFact(fact)),
      repairFeedback: options.feedback ?? undefined,
    };
    return this.completeJson(
      config,
      [
        { role: 'system', content: DEEP_DRAFT_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(payload) },
      ],
      (value) => {
        const parsed = composeSchema.safeParse(value);
        if (!parsed.success) return null;
        const ids = parsed.data.steps.map((item) => item.stepId);
        if (new Set(ids).size !== ids.length) return null;
        if (ids.length !== batchFacts.length || ids.some((id) => !batchIds.has(id))) return null;
        return parsed.data;
      },
      // 一批最多 6 步，每步含标题/正文/提示；给足输出预算，避免长教程批次在 JSON 中途被截断。
      { timeoutMs: 65_000, maxTokens: 8192, temperature: 0.3 },
    );
  }

  private qualityIssues(item: ComposeStep, fact: StepFact, allSteps: ComposeStep[]): string[] {
    const issues: string[] = [];
    const compact = normalizedText(item.description);
    if (compact.length < 10) issues.push('正文过短，没有说清操作对象与结果');
    if (compact === normalizedText(fact.currentText)) issues.push('正文与当前文字相同，没有完成重写');
    if (GENERIC_PHRASES.test(item.description)) {
      issues.push('包含空泛模板句（如“按提示操作/完成相应操作/继续下一步”），必须换成具体对象与结果');
    }
    if (PLACEHOLDER_PHRASES.test(item.description) || PLACEHOLDER_PHRASES.test(item.title)) {
      issues.push('包含省略号等占位内容，必须写完整');
    }
    const duplicate = allSteps.some(
      (other) => other.stepId !== item.stepId && normalizedText(other.title) === normalizedText(item.title),
    );
    if (duplicate) issues.push('标题与其他步骤重复，需要改成能区分本步的标题');
    return issues;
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
    const note = clampNote(input.note);
    const current = { title: tutorial.title, summary: tutorial.summary ?? '' };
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
      const skippedReasons: string[] = [];
      let imagesSent = 0;
      let visionModel: string | null = null;
      const visionReason = this.deps.settings.visionUnavailableReason();
      if (!input.allowScreenshots) {
        skippedReasons.push('未同意发送截图，本次仅依据文字与操作摘要生成。');
      } else if (visionReason) {
        skippedReasons.push(`视觉模型不可用：${visionReason}`);
      }
      const observations = new Map<string, RawObservation>();
      if (input.allowScreenshots && !visionReason) {
        const visionConfig = this.deps.settings.getVisionRuntimeConfig();
        const stepNumbers = new Map(allSteps.map((step, index) => [step.id, index + 1]));
        if (visionConfig) {
          for (const step of targetSteps.slice(0, MAX_OBSERVATION_STEPS)) {
            const image = effectiveImages(step)[0];
            if (!image) continue;
            const observation = await this.observeImage(
              step,
              stepNumbers.get(step.id) ?? 1,
              image.id,
              image.filePath,
              visionConfig,
            );
            if (observation) {
              observations.set(step.id, observation);
              imagesSent++;
            } else {
              skippedReasons.push(`第 ${stepNumbers.get(step.id) ?? 1} 步截图未能观察。`);
            }
          }
          if (targetSteps.length > MAX_OBSERVATION_STEPS) {
            skippedReasons.push(
              `本次只观察前 ${MAX_OBSERVATION_STEPS} 步的结果截图，其余步骤仅依据文字生成。`,
            );
          }
          if (imagesSent > 0) visionModel = this.deps.settings.getView().visionModel || null;
        }
      }

      const targetIds = new Set(targetSteps.map((step) => step.id));
      const facts = this.buildFacts(allSteps, targetIds, observations);
      const targetFacts = facts.filter((fact) => fact.inScope);

      const brief = await this.understandTutorial(config, facts, targetFacts, note, current);

      const batches: StepFact[][] = [];
      for (let i = 0; i < targetFacts.length; i += DEEP_DRAFT_BATCH_SIZE) {
        batches.push(targetFacts.slice(i, i + DEEP_DRAFT_BATCH_SIZE));
      }
      let meta = { tutorialTitle: '', tutorialSummary: '' };
      const composed = new Map<string, ComposeStep>();
      for (let index = 0; index < batches.length; index++) {
        const batchFacts = batches[index]!;
        const result = await this.composeBatch(config, brief, note, current, facts, batchFacts, {
          batchIndex: index,
          batchCount: batches.length,
        });
        if (index === 0) {
          meta = { tutorialTitle: result.tutorialTitle, tutorialSummary: result.tutorialSummary };
        }
        for (const item of result.steps) {
          if (item.stepId === batchFacts.find((fact) => fact.id === item.stepId)?.id) {
            composed.set(item.stepId, item);
          }
        }
      }
      if (!meta.tutorialTitle || !meta.tutorialSummary) {
        throw new AppError('AI_BAD_RESPONSE', 'AI 返回的成稿格式不符合约定，请重试。');
      }

      const issueList: ComposeIssue[] = [];
      for (const fact of targetFacts) {
        const item = composed.get(fact.id);
        if (!item) continue;
        const issues = this.qualityIssues(item, fact, [...composed.values()]);
        if (issues.length > 0) issueList.push({ stepId: fact.id, issues });
      }
      if (issueList.length > 0) {
        const badIds = new Set(issueList.map((issue) => issue.stepId));
        const badFacts = targetFacts.filter((fact) => badIds.has(fact.id));
        try {
          const repaired = await this.composeBatch(config, brief, note, current, facts, badFacts, {
            batchIndex: 0,
            batchCount: 1,
            feedback: issueList
              .map((issue) => ({ ...issue, previous: composed.get(issue.stepId)! }))
              .filter((entry) => entry.previous !== undefined),
          });
          for (const item of repaired.steps) {
            if (badIds.has(item.stepId)) composed.set(item.stepId, item);
          }
        } catch {
          skippedReasons.push('部分步骤的一致性修复未成功，未通过检查的建议已跳过并保留原文。');
        }
      }

      const suggestions: DeepDraftStepSuggestion[] = [];
      const seenTitles = new Set<string>();
      for (const fact of targetFacts) {
        const item = composed.get(fact.id);
        if (!item) {
          skippedReasons.push(`第 ${fact.number} 步未返回建议。`);
          continue;
        }
        const remainingIssues = this.qualityIssues(item, fact, [...composed.values()]);
        const titleKey = normalizedText(item.title);
        if (remainingIssues.length > 0 || seenTitles.has(titleKey)) {
          skippedReasons.push(`第 ${fact.number} 步建议未通过一致性检查，已跳过并保留原文。`);
          continue;
        }
        seenTitles.add(titleKey);
        suggestions.push({
          stepId: item.stepId,
          title: item.title,
          description: item.description,
          tip: item.tip?.trim() && !PLACEHOLDER_PHRASES.test(item.tip) ? item.tip.trim() : null,
          currentTitle: fact.title,
          currentDescription: fact.currentText,
          observation: fact.observationText,
        });
      }
      if (suggestions.length === 0) {
        throw new AppError('AI_BAD_RESPONSE', 'AI 没有返回通过一致性检查的步骤建议，请重试。');
      }
      const generatedAt = this.now();
      if (runId && this.deps.runs) {
        this.deps.runs.finish(runId, {
          status: 'completed',
          succeededSteps: suggestions.length,
          fallbackSteps: targetFacts.length - suggestions.length,
          latencyMs: generatedAt - startedAt,
          errorCode: null,
          now: generatedAt,
        });
      }
      return {
        tutorialId: tutorial.id,
        tutorialTitle: meta.tutorialTitle,
        tutorialSummary: meta.tutorialSummary,
        scope: input.scope,
        suggestions,
        brief,
        model: config.model,
        visionModel,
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

type ComposeStep = z.infer<typeof composeStepSchema>;
