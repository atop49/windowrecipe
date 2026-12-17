import { AppError } from '../../../shared/errors';
import { isPlainRichText } from '../../../shared/rules/stateMachine';
import type { Step } from '../../../shared/schemas/step';
import type { AiJobProgress, AiJobStatus } from '../../../shared/types';
import type { AiRunRepository } from '../../db/aiRunRepository';
import type { StepRepository } from '../../db/stepRepository';
import type { TutorialRepository } from '../../db/tutorialRepository';
import type { StepService } from '../stepService';
import { AI_DEFAULT_RETRIES, AI_DEFAULT_TIMEOUT_MS, type AiClient, type ChatMessage } from './aiClient';
import {
  AI_COVER_PROMPT_VERSION,
  AI_DRAFT_PROMPT_VERSION,
  REPAIR_PROMPT,
  buildCoverMessages,
  buildDraftMessages,
  parseCoverResponse,
  parseDraftResponse,
  type DraftItem,
} from './aiPrompts';
import type { AiRuntimeConfig, AiSettingsService } from './aiSettingsService';

interface ActiveJob {
  jobId: string | null;
  cancelled: boolean;
  abort: AbortController;
  progress: AiJobProgress;
}

interface Candidate {
  step: Step;
  snapshotRevision: number;
}

export interface AiDraftDependencies {
  steps: StepService;
  stepRepo: StepRepository;
  tutorials: TutorialRepository;
  runs: AiRunRepository;
  settings: AiSettingsService;
  client: AiClient;
  now?: () => number;
  emit?: (progress: AiJobProgress) => void;
}

const BATCH_SIZE = 8;
const BATCH_CONCURRENCY = 2;
const CIRCUIT_BREAKER_FAILURES = 2;
const BATCH_BUDGET_MS = 75_000;

function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}

function errorCodeOf(error: unknown): string {
  return error instanceof AppError ? error.code : 'AI_BAD_RESPONSE';
}

/**
 * AI 初稿流水线：模板先行、AI 后台补齐。所有自动写回都经过 StepService 的条件事务；
 * 失败、超时、取消、校验不通过只会把仍符合条件的步骤标为 fallback，不改人工内容。
 */
export class AiDraftService {
  private readonly active = new Map<string, ActiveJob>();
  private readonly latest = new Map<string, AiJobProgress>();
  private readonly now: () => number;
  private emit: (progress: AiJobProgress) => void;

  constructor(private readonly deps: AiDraftDependencies) {
    this.now = deps.now ?? Date.now;
    this.emit = deps.emit ?? (() => undefined);
  }

  setEmitter(emit: (progress: AiJobProgress) => void): void {
    this.emit = emit;
  }

  getProgress(tutorialId: string): AiJobProgress | null {
    const job = this.active.get(tutorialId);
    if (job) return { ...job.progress };
    const last = this.latest.get(tutorialId);
    return last ? { ...last } : null;
  }

  isRunning(tutorialId: string): boolean {
    return this.active.has(tutorialId);
  }

  private publish(progress: AiJobProgress): void {
    const copy = { ...progress, updatedAt: this.now() };
    this.latest.set(progress.tutorialId, copy);
    const job = this.active.get(progress.tutorialId);
    if (job) job.progress = copy;
    try {
      this.emit(copy);
    } catch {
      /* 事件推送失败不影响任务本身 */
    }
  }

  /** 录制停止后由主进程调用：未启用/无 Key/未开启自动生成时静默跳过。 */
  startAutoDraft(tutorialId: string): boolean {
    const config = this.deps.settings.getRuntimeConfig(true);
    if (!config || !config.autoDraft || this.active.has(tutorialId)) return false;
    void this.executeDraft(tutorialId, config).catch((error: unknown) => {
      console.error('[WindowRecipe] auto AI draft failed:', errorCodeOf(error));
    });
    return true;
  }

  /** 用户点击“重新生成 AI 初稿”：明确要求 AI，因此未配置/未开启时直接抛错由 UI 提示。 */
  startManualDraft(tutorialId: string): AiJobProgress {
    const existing = this.active.get(tutorialId);
    if (existing) return { ...existing.progress };
    const tutorial = this.deps.tutorials.get(tutorialId);
    if (!tutorial || tutorial.deletedAt !== null) {
      throw new AppError('NOT_FOUND', '教程不存在或已删除。', { tutorialId });
    }
    const eligible = this.deps.stepRepo
      .listActive(tutorialId)
      .filter(
        (step) =>
          step.workflowState === 'ai_draft' &&
          (step.textSource === 'template' || step.textSource === 'ai') &&
          step.aiState !== 'applied' &&
          step.aiState !== 'generating' &&
          isPlainRichText(step.richText),
      );
    if (eligible.length === 0) {
      // 没有可改写步骤时也必须给出明确的结束状态，否则等待进度事件的界面会一直停在“准备中”。
      const finished: AiJobProgress = {
        tutorialId,
        jobId: null,
        phase: 'draft',
        status: 'completed',
        total: 0,
        done: 0,
        succeeded: 0,
        fallback: 0,
        message: '没有需要 AI 改写的步骤：已确认、已人工编辑或受保护的步骤都会被保留。',
        updatedAt: this.now(),
      };
      this.publish(finished);
      return { ...finished };
    }
    const config = this.deps.settings.requireConfig();
    void this.executeDraft(tutorialId, config).catch((error: unknown) => {
      console.error('[WindowRecipe] manual AI draft failed:', errorCodeOf(error));
    });
    return {
      ...(this.latest.get(tutorialId) ?? {
        tutorialId,
        jobId: null,
        phase: 'draft' as const,
        status: 'running' as AiJobStatus,
        total: 0,
        done: 0,
        succeeded: 0,
        fallback: 0,
        message: '正在准备生成 AI 初稿…',
        updatedAt: this.now(),
      }),
    };
  }

  cancel(tutorialId: string): AiJobProgress | null {
    const job = this.active.get(tutorialId);
    if (!job) return this.getProgress(tutorialId);
    if (!job.cancelled) {
      job.cancelled = true;
      job.abort.abort();
      this.publish({ ...job.progress, message: '正在取消 AI 任务，保留已保存的内容…' });
    }
    return this.getProgress(tutorialId);
  }

  /** 进程退出/切换时调用：只发出取消信号，不等待网络返回。 */
  cancelAll(): void {
    for (const job of this.active.values()) {
      job.cancelled = true;
      job.abort.abort();
    }
  }

  private async completeWithRepair<T>(
    config: AiRuntimeConfig,
    messages: ChatMessage[],
    parse: (text: string) => T,
    signal: AbortSignal,
    startedAt: number,
  ): Promise<T> {
    const options = {
      timeoutMs: AI_DEFAULT_TIMEOUT_MS,
      maxRetries: AI_DEFAULT_RETRIES,
      maxTokens: 1200,
      temperature: 0.2,
      json: true,
      signal,
    };
    let first: string;
    try {
      first = await this.deps.client.complete(config, messages, options);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('AI_NETWORK', '无法连接 AI 服务。');
    }
    try {
      return parse(first);
    } catch (parseError) {
      if (signal.aborted) throw new AppError('AI_CANCELLED', 'AI 请求已取消。');
      if (this.now() - startedAt > BATCH_BUDGET_MS - 20_000) {
        throw parseError instanceof AppError
          ? parseError
          : new AppError('AI_BAD_RESPONSE', 'AI 输出格式不正确。');
      }
      const repairMessages: ChatMessage[] = [
        ...messages,
        { role: 'assistant', content: first.slice(0, 4000) },
        { role: 'user', content: REPAIR_PROMPT },
      ];
      const repaired = await this.deps.client.complete(config, repairMessages, options);
      try {
        return parse(repaired);
      } catch {
        throw new AppError('AI_BAD_RESPONSE', 'AI 输出经修复后仍不符合格式，本批回退本地模板。');
      }
    }
  }

  private feedbackCount(job: ActiveJob, entry: Candidate, succeeded: boolean): void {
    // 仅用于内部统计：实际值在收尾后从数据库读取。
    void job;
    void entry;
    void succeeded;
  }

  private countAfterSettle(job: ActiveJob, entry: Candidate): boolean {
    const before = this.deps.stepRepo.get(entry.step.id);
    if (before && before.aiState === 'generating') {
      this.deps.steps.settleAiStep(entry.step.id, entry.snapshotRevision);
    }
    const after = this.deps.stepRepo.get(entry.step.id);
    void job;
    return after?.aiState === 'fallback';
  }

  private async runBatch(
    job: ActiveJob,
    config: AiRuntimeConfig,
    batch: Candidate[],
    tutorialStepCount: number,
  ): Promise<{ code: string | null; fallback: number; skipped: number }> {
    this.feedbackCount(job, batch[0]!, false);
    if (job.cancelled) return { code: null, fallback: 0, skipped: batch.length };
    const startedAt = this.now();
    const messages = buildDraftMessages(
      batch.map((entry) => entry.step),
      config.sendWindowTitle,
      tutorialStepCount,
    );
    const ids = batch.map((entry) => entry.step.id);
    let items: DraftItem[];
    try {
      items = await this.completeWithRepair(
        config,
        messages,
        (text) => parseDraftResponse(text, ids),
        job.abort.signal,
        startedAt,
      );
    } catch (error) {
      const code = errorCodeOf(error);
      let fallback = 0;
      for (const entry of batch) {
        if (this.countAfterSettle(job, entry)) fallback++;
      }
      if (job.cancelled || code === 'AI_CANCELLED') return { code: null, fallback, skipped: batch.length };
      this.publish({
        ...job.progress,
        status: 'running',
        message:
          error instanceof AppError
            ? `${error.message}（改用本地模板兜底）`
            : 'AI 暂不可用，改用本地模板兜底。',
      });
      return { code, fallback, skipped: batch.length - fallback };
    }

    let fallback = 0;
    let succeeded = 0;
    let skipped = 0;
    for (let i = 0; i < batch.length; i++) {
      const entry = batch[i]!;
      const item = items[i]!;
      if (job.cancelled) {
        if (this.countAfterSettle(job, entry)) fallback++;
        else skipped++;
        continue;
      }
      const applied = this.deps.steps.applyAiDraft(
        entry.step.id,
        entry.snapshotRevision,
        item.title,
        item.description,
      );
      if (applied) {
        succeeded++;
        continue;
      }
      if (this.countAfterSettle(job, entry)) fallback++;
      else skipped++;
    }
    return { code: null, fallback, skipped: skipped + (batch.length - succeeded - fallback - skipped) };
  }

  private async executeDraft(tutorialId: string, config: AiRuntimeConfig): Promise<void> {
    const tutorial = this.deps.tutorials.get(tutorialId);
    if (!tutorial || tutorial.deletedAt !== null) return;
    const activeSteps = this.deps.stepRepo.listActive(tutorialId);
    const eligible = activeSteps.filter(
      (step) =>
        step.workflowState === 'ai_draft' &&
        (step.textSource === 'template' || step.textSource === 'ai') &&
        step.aiState !== 'applied' &&
        step.aiState !== 'generating' &&
        isPlainRichText(step.richText),
    );
    if (eligible.length === 0) return;

    const startedAt = this.now();
    const jobId = this.deps.runs.create({
      tutorialId,
      kind: 'draft',
      provider: config.provider,
      model: config.model,
      promptVersion: AI_DRAFT_PROMPT_VERSION,
      requestedSteps: eligible.length,
      now: startedAt,
    });
    const job: ActiveJob = {
      jobId,
      cancelled: false,
      abort: new AbortController(),
      progress: {
        tutorialId,
        jobId,
        phase: 'draft',
        status: 'running',
        total: eligible.length,
        done: 0,
        succeeded: 0,
        fallback: 0,
        message: `AI 正在生成初稿（0/${eligible.length}）…`,
        updatedAt: startedAt,
      },
    };
    this.active.set(tutorialId, job);

    const candidates: Candidate[] = [];
    let succeeded = 0;
    let fallback = 0;
    let processed = 0;
    let lastErrorCode: string | null = null;
    try {
      this.publish(job.progress);
      for (const step of eligible) {
        const before = this.deps.stepRepo.get(step.id);
        if (!before || before.revision !== step.revision || before.updatedAt !== step.updatedAt) continue;
        const marked = this.deps.steps.markAiGenerating(step.id);
        if (marked) candidates.push({ step: marked, snapshotRevision: marked.revision });
      }
      if (candidates.length === 0) {
        this.deps.runs.finish(jobId, {
          status: 'completed',
          succeededSteps: 0,
          fallbackSteps: 0,
          latencyMs: this.now() - startedAt,
          errorCode: null,
          now: this.now(),
        });
        this.publish({
          ...job.progress,
          status: 'completed',
          message: '没有可自动改写的步骤，已保留全部内容。',
          done: 0,
        });
        return;
      }

      job.progress.total = candidates.length;
      this.publish({ ...job.progress, message: `AI 正在生成初稿（0/${candidates.length}）…` });
      const batches = chunk(candidates, BATCH_SIZE);
      let nextBatch = 0;
      let consecutiveFailures = 0;
      const worker = async (): Promise<void> => {
        while (!job.cancelled && consecutiveFailures < CIRCUIT_BREAKER_FAILURES) {
          const index = nextBatch++;
          if (index >= batches.length) return;
          const batch = batches[index]!;
          const result = await this.runBatch(job, config, batch, activeSteps.length);
          processed += batch.length;
          fallback += result.fallback;
          succeeded += batch.length - result.fallback - result.skipped;
          if (result.code) {
            consecutiveFailures++;
            lastErrorCode = result.code;
          } else if (!job.cancelled) {
            consecutiveFailures = 0;
          }
          this.publish({
            ...job.progress,
            done: processed,
            succeeded,
            fallback,
            message: job.cancelled
              ? '正在取消 AI 任务…'
              : `AI 正在生成初稿（${processed}/${candidates.length}）…`,
          });
        }
      };
      const workerCount = Math.min(BATCH_CONCURRENCY, batches.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      // 取消/熔断后剩余仍在 generating 的步骤统一收尾：合格 → fallback，被人工改动的 → none。
      for (const entry of candidates) {
        const current = this.deps.stepRepo.get(entry.step.id);
        if (current && current.aiState === 'generating') {
          this.deps.steps.settleAiStep(entry.step.id, entry.snapshotRevision);
          const after = this.deps.stepRepo.get(entry.step.id);
          if (after?.aiState === 'fallback') fallback++;
        }
      }

      const cancelled = job.cancelled;
      const status: AiJobProgress['status'] = cancelled
        ? 'cancelled'
        : succeeded > 0
          ? 'completed'
          : 'failed';
      this.deps.runs.finish(jobId, {
        status: cancelled ? 'cancelled' : succeeded > 0 ? 'completed' : 'failed',
        succeededSteps: succeeded,
        fallbackSteps: fallback,
        latencyMs: this.now() - startedAt,
        errorCode: !cancelled && succeeded === 0 ? (lastErrorCode ?? 'AI_BAD_RESPONSE') : null,
        now: this.now(),
      });
      this.publish({
        ...job.progress,
        status,
        done: processed,
        succeeded,
        fallback,
        message: cancelled
          ? 'AI 任务已取消，保留已保存的内容和本地模板。'
          : succeeded > 0
            ? `AI 初稿已更新 ${succeeded} 步${fallback > 0 ? `，${fallback} 步保留原文` : ''}，请逐条核对。`
            : 'AI 暂不可用或输出不合格，已保留本地模板，教程仍可继续编辑。',
      });

      if (cancelled || succeeded === 0) return;

      // 封面（标题/简介）：只覆盖仍是 template 来源的字段，人工修改永不被自动改写。
      const freshTutorial = this.deps.tutorials.get(tutorialId);
      if (!freshTutorial || freshTutorial.deletedAt !== null) return;
      if (freshTutorial.titleSource !== 'template' && freshTutorial.summarySource !== 'template') return;
      const coverRunId = this.deps.runs.create({
        tutorialId,
        kind: 'cover',
        provider: config.provider,
        model: config.model,
        promptVersion: AI_COVER_PROMPT_VERSION,
        requestedSteps: 0,
        now: this.now(),
      });
      const coverStarted = this.now();
      this.publish({
        ...job.progress,
        phase: 'cover',
        status: 'running',
        message: 'AI 正在生成教程标题与简介…',
      });
      try {
        const stepTitles = this.deps.stepRepo.listActive(tutorialId).map((step) => step.title);
        const cover = await this.completeWithRepair(
          config,
          buildCoverMessages(freshTutorial.title, freshTutorial.summary, stepTitles),
          parseCoverResponse,
          job.abort.signal,
          coverStarted,
        );
        if (!job.cancelled) {
          this.deps.tutorials.setAiCover(tutorialId, cover.title, cover.summary, this.now());
        }
        this.deps.runs.finish(coverRunId, {
          status: job.cancelled ? 'cancelled' : 'completed',
          succeededSteps: 0,
          fallbackSteps: 0,
          latencyMs: this.now() - coverStarted,
          errorCode: null,
          now: this.now(),
        });
      } catch (error) {
        this.deps.runs.finish(coverRunId, {
          status: job.cancelled ? 'cancelled' : 'failed',
          succeededSteps: 0,
          fallbackSteps: 0,
          latencyMs: this.now() - coverStarted,
          errorCode: errorCodeOf(error),
          now: this.now(),
        });
      } finally {
        const finalStatus: AiJobProgress['status'] = job.cancelled
          ? 'cancelled'
          : succeeded > 0
            ? 'completed'
            : 'failed';
        this.publish({
          ...job.progress,
          phase: 'draft',
          status: finalStatus,
          done: candidates.length,
          succeeded,
          fallback,
          message: job.cancelled
            ? 'AI 任务已取消，保留已保存的内容和本地模板。'
            : `AI 初稿已更新 ${succeeded} 步${fallback > 0 ? `，${fallback} 步保留原文` : ''}，请逐条核对。`,
        });
      }
    } catch (error) {
      // 极端情况下（如数据库事务异常）也要收尾，避免步骤长期停在 generating。
      for (const entry of candidates) {
        const current = this.deps.stepRepo.get(entry.step.id);
        if (current && current.aiState === 'generating')
          this.deps.steps.settleAiStep(entry.step.id, entry.snapshotRevision);
      }
      this.deps.runs.finish(jobId, {
        status: 'failed',
        succeededSteps: succeeded,
        fallbackSteps: fallback,
        latencyMs: this.now() - startedAt,
        errorCode: errorCodeOf(error),
        now: this.now(),
      });
      this.publish({
        ...job.progress,
        status: 'failed',
        done: processed,
        succeeded,
        fallback,
        message: 'AI 生成过程异常，已保留本地模板与人工内容。',
      });
    } finally {
      this.active.delete(tutorialId);
    }
  }

  /** 显式重新生成本步：前端已二次确认；唯一允许覆盖人工内容的路径。失败时原文保持不变。 */
  async regenerateStep(stepId: string, baseRevision: number): Promise<Step> {
    const original = this.deps.steps.get(stepId);
    if (original.revision !== baseRevision) {
      throw new AppError('DB_VERSION_CONFLICT', '这一步刚刚被修改过，请先刷新再重新生成。', {
        stepId,
        latestRevision: original.revision,
      });
    }
    const tutorialId = original.tutorialId;
    if (this.active.has(tutorialId)) {
      throw new AppError('VALIDATION_FAILED', '该教程正在执行 AI 任务，请等待完成后再重新生成本步。');
    }
    const config = this.deps.settings.requireConfig();
    const startedAt = this.now();
    const runId = this.deps.runs.create({
      tutorialId,
      kind: 'draft',
      provider: config.provider,
      model: config.model,
      promptVersion: AI_DRAFT_PROMPT_VERSION,
      requestedSteps: 1,
      now: startedAt,
    });
    const job: ActiveJob = {
      jobId: runId,
      cancelled: false,
      abort: new AbortController(),
      progress: {
        tutorialId,
        jobId: runId,
        phase: 'regenerate',
        status: 'running',
        total: 1,
        done: 0,
        succeeded: 0,
        fallback: 0,
        message: 'AI 正在重新生成本步，原内容已自动保留…',
        updatedAt: startedAt,
      },
    };
    this.active.set(tutorialId, job);
    this.publish(job.progress);
    try {
      const activeSteps = this.deps.stepRepo.listActive(tutorialId);
      const messages = buildDraftMessages([original], config.sendWindowTitle, activeSteps.length);
      const items = await this.completeWithRepair(
        config,
        messages,
        (text) => parseDraftResponse(text, [stepId]),
        job.abort.signal,
        startedAt,
      );
      const item = items[0]!;
      const updated = this.deps.steps.forceAiRegenerate(stepId, baseRevision, item.title, item.description);
      this.deps.runs.finish(runId, {
        status: 'completed',
        succeededSteps: 1,
        fallbackSteps: 0,
        latencyMs: this.now() - startedAt,
        errorCode: null,
        now: this.now(),
      });
      this.publish({
        ...job.progress,
        phase: 'regenerate',
        status: 'completed',
        done: 1,
        succeeded: 1,
        message: '本步已重新生成，旧版本已保留在历史中，请核对后确认。',
      });
      return updated;
    } catch (error) {
      const code = errorCodeOf(error);
      this.deps.runs.finish(runId, {
        status: code === 'AI_CANCELLED' ? 'cancelled' : 'failed',
        succeededSteps: 0,
        fallbackSteps: 0,
        latencyMs: this.now() - startedAt,
        errorCode: code,
        now: this.now(),
      });
      this.publish({
        ...job.progress,
        phase: 'regenerate',
        status: code === 'AI_CANCELLED' ? 'cancelled' : 'failed',
        message: error instanceof AppError ? error.message : '重新生成失败，原内容保持不变。',
      });
      if (error instanceof AppError) throw error;
      throw new AppError('AI_BAD_RESPONSE', '重新生成失败，原内容保持不变。');
    } finally {
      this.active.delete(tutorialId);
    }
  }
}
