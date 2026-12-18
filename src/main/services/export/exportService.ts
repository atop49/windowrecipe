import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError, isAppError, type ErrorCode } from '../../../shared/errors';
import { acceptedCovers } from '../../../shared/rules/precheck';
import { buildExportHtml, buildExportMarkdown, defaultExportBase } from '../../../shared/rules/exportRender';
import type { AnnotationJson } from '../../../shared/schemas/annotation';
import { effectiveImages } from '../../../shared/schemas/stepImage';
import type {
  DegradationCode,
  ExportFormat,
  ExportJobView,
  ExportPhase,
  ExportProgress,
  ExportStartInput,
  PrecheckResult,
  Step,
} from '../../../shared/types';
import type { ExportJobRepository } from '../../db/exportJobRepository';
import type { TutorialRepository } from '../../db/tutorialRepository';
import type { DataPaths } from '../../paths';
import { pngDataUrl, readPngSize } from './png';
import type { ExportSnapshot, PrecheckService } from './precheckService';

export const EXPORT_BAKE_TIMEOUT_MS = 15_000;

export interface BakeInput {
  stepId: string;
  rawPng: Buffer;
  annotation: AnnotationJson;
  width: number;
  height: number;
}

/** 标注烘焙端口：真实实现用隐藏窗口；测试可替换为纯函数假实现。 */
export interface ExportBaker {
  bake(input: BakeInput): Promise<Buffer>;
  cancel?(): void;
  dispose?(): void | Promise<void>;
}

export interface ExportPdfRenderer {
  render(html: string, title: string): Promise<Buffer>;
  dispose?(): void | Promise<void>;
}

export interface ExportServiceDeps {
  precheck: Pick<PrecheckService, 'collect'>;
  jobs: ExportJobRepository;
  tutorials: TutorialRepository;
  paths: DataPaths;
  baker: ExportBaker;
  pdf: ExportPdfRenderer;
  locate?: (filePath: string) => void;
  emit?: (progress: ExportProgress) => void;
  now?: () => number;
  bakeTimeoutMs?: number;
}

interface ActiveJob {
  tutorialId: string;
  format: ExportFormat;
  snapshot: ExportSnapshot;
  warnings: string[];
  cancelRequested: boolean;
  jobDir: string | null;
  tempPaths: Set<string>;
  tempDirs: Set<string>;
  createdOutputs: Set<string>;
}

class ExportCancelledError extends Error {
  constructor() {
    super('export cancelled');
    this.name = 'ExportCancelledError';
  }
}

const ERROR_MESSAGES: Partial<Record<ErrorCode, string>> = {
  EXP_BAKE_TIMEOUT: '图片标注烘焙超时，本次导出已取消，原教程未受影响。',
  EXP_BAKE_FAILED: '图片标注烘焙失败，本次导出已中止，原教程未受影响。',
  EXP_RENDER_FAILED: '文档渲染失败，本次导出未生成文件。',
  EXP_WRITE_FAILED: '导出文件写入失败，请检查导出目录权限与磁盘空间。',
  EXP_NO_SPACE: '磁盘空间不足，导出已中止。',
};

function isErrno(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ExportService {
  private readonly active = new Map<string, ActiveJob>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: ExportServiceDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private emit(
    job: Pick<ExportJobView, 'id' | 'tutorialId'>,
    status: ExportJobView['status'],
    phase: ExportPhase,
    message: string,
    extra?: Pick<ExportProgress, 'stepNumber' | 'totalSteps'>,
  ): void {
    try {
      this.deps.emit?.({
        jobId: job.id,
        tutorialId: job.tutorialId,
        status,
        phase,
        message,
        ...(extra ?? {}),
      });
    } catch (error) {
      console.warn('[export] progress listener failed:', errorMessage(error));
    }
  }

  /** 启动时调用：创建导出目录、清理上次残留的临时文件，并处理被中断的任务记录。 */
  prepare(): void {
    mkdirSync(this.deps.paths.exportsDir, { recursive: true });
    mkdirSync(this.deps.paths.bakedAssetsDir, { recursive: true });
    try {
      for (const name of readdirSync(this.deps.paths.exportsDir)) {
        if (name.startsWith('.wr-')) {
          rmSync(join(this.deps.paths.exportsDir, name), { recursive: true, force: true });
        }
      }
    } catch (error) {
      console.warn('[export] 清理残留临时文件失败:', errorMessage(error));
    }
    const now = this.now();
    try {
      const interrupted = this.deps.jobs
        .list(undefined, 200)
        .filter((job) => job.status === 'pending' || job.status === 'running');
      for (const job of interrupted) {
        this.deps.jobs.finish(job.id, {
          status: 'failed',
          filePath: null,
          warnings: ['上次导出被中断（应用退出或崩溃），已标记为失败，请重新导出。'],
          errorCode: 'EXP_WRITE_FAILED',
          completedAt: now,
        });
      }
    } catch (error) {
      console.warn('[export] 处理中断任务记录失败:', errorMessage(error));
    }
  }

  isRunning(tutorialId: string): boolean {
    if (this.active.size > 0) {
      for (const meta of this.active.values()) {
        if (meta.tutorialId === tutorialId) return true;
      }
      // 队列中/已在执行的都在 active 中；若 DB 有 pending/running 而 active 没有，则视为陈旧记录。
    }
    const jobs = this.deps.jobs.list(tutorialId, 20);
    return jobs.some((job) => job.status === 'pending' || job.status === 'running');
  }

  async precheck(tutorialId: string, format: ExportFormat): Promise<PrecheckResult> {
    return (await this.deps.precheck.collect(tutorialId, format)).result;
  }

  async start(input: ExportStartInput): Promise<ExportJobView> {
    const { snapshot, result } = await this.deps.precheck.collect(input.tutorialId, input.format);
    if (result.blocked) {
      const count = result.issues.filter((issue) => issue.severity === 'block').length;
      throw new AppError('EXP_PRECHECK_BLOCKED', `导出预检发现 ${count} 个阻断问题，请先修复。`, {
        issues: result.issues,
        degradations: result.degradations,
        precheck: result,
      });
    }
    if (input.format === 'md' && !acceptedCovers(result.degradations, input.acceptedDegradations)) {
      throw new AppError('EXP_MD_CONFIRM_REQUIRED', 'Markdown 导出会丢失部分格式，请逐项确认降级内容。', {
        degradations: result.degradations,
        precheck: result,
      });
    }
    if (result.fingerprint !== input.fingerprint) {
      throw new AppError('EXP_PRECHECK_STALE', '教程或截图在预检后发生了变化，请重新预检再导出。', {
        precheck: result,
      });
    }
    if (this.isRunning(input.tutorialId)) {
      throw new AppError('VALIDATION_FAILED', '该教程已有导出任务正在进行，请等待完成或先取消。');
    }
    if (!snapshot.tutorial) {
      throw new AppError('EXP_PRECHECK_BLOCKED', '教程不存在或已在回收站中，无法导出。');
    }

    const accepted = new Set<DegradationCode>(
      input.format === 'md' ? (input.acceptedDegradations ?? []) : [],
    );
    const warnings: string[] = [];
    for (const issue of result.issues) {
      if (issue.severity !== 'block') warnings.push(`${issue.rule}: ${issue.message}`);
    }
    if (input.format === 'md') {
      for (const degradation of result.degradations) {
        if (accepted.has(degradation.code)) {
          warnings.push(`${degradation.code}: 已确认降级「${degradation.label}」`);
        }
      }
    }

    const job = this.deps.jobs.create({
      tutorialId: input.tutorialId,
      format: input.format,
      now: this.now(),
    });
    const meta: ActiveJob = {
      tutorialId: input.tutorialId,
      format: input.format,
      snapshot,
      warnings,
      cancelRequested: false,
      jobDir: null,
      tempPaths: new Set(),
      tempDirs: new Set(),
      createdOutputs: new Set(),
    };
    this.active.set(job.id, meta);
    this.emit(job, 'pending', 'precheck', '已通过预检，等待开始导出。', {
      totalSteps: snapshot.steps.length,
    });

    this.queue = this.queue
      .then(() => this.runJob(job, meta))
      .catch((error) => {
        console.error('[export] queue task failed unexpectedly:', errorMessage(error));
      });
    return job;
  }

  cancel(jobId: string): ExportJobView {
    const job = this.deps.jobs.get(jobId);
    if (!job) throw new AppError('NOT_FOUND', '导出记录不存在。');
    if (job.status !== 'pending' && job.status !== 'running') return job;
    const meta = this.active.get(jobId);
    if (meta) {
      meta.cancelRequested = true;
      try {
        this.deps.baker.cancel?.();
      } catch (error) {
        console.warn('[export] cancel baker failed:', errorMessage(error));
      }
      this.emit(job, job.status, 'cancelled', '正在取消导出…');
      return this.deps.jobs.get(jobId) ?? job;
    }
    // 数据库里有 pending/running 但没有内存任务：上次异常退出留下的陈旧记录。
    this.deps.jobs.finish(jobId, {
      status: 'cancelled',
      filePath: null,
      warnings: [],
      errorCode: 'EXP_CANCELLED',
      completedAt: this.now(),
    });
    return this.deps.jobs.get(jobId) ?? job;
  }

  history(tutorialId?: string): ExportJobView[] {
    return this.deps.jobs.list(tutorialId, 50);
  }

  locateFile(jobId: string): { filePath: string } {
    const job = this.deps.jobs.get(jobId);
    if (!job) throw new AppError('NOT_FOUND', '导出记录不存在。');
    if (!job.filePath) {
      throw new AppError('NOT_FOUND', '该导出任务没有产物文件（未完成、已失败或已取消）。');
    }
    if (!existsSync(job.filePath)) {
      throw new AppError('NOT_FOUND', '导出文件已不在原位置，可能已被移动或删除。');
    }
    try {
      this.deps.locate?.(job.filePath);
    } catch (error) {
      throw new AppError('EXP_WRITE_FAILED', `无法打开导出文件所在位置：${errorMessage(error)}`);
    }
    return { filePath: job.filePath };
  }

  async dispose(): Promise<void> {
    for (const id of this.active.keys()) {
      const meta = this.active.get(id);
      if (meta) meta.cancelRequested = true;
    }
    try {
      this.deps.baker.cancel?.();
      await Promise.resolve(this.deps.baker.dispose?.());
    } catch (error) {
      console.warn('[export] dispose baker failed:', errorMessage(error));
    }
    try {
      await Promise.resolve(this.deps.pdf.dispose?.());
    } catch (error) {
      console.warn('[export] dispose pdf failed:', errorMessage(error));
    }
  }

  private uniqueBase(title: string, timestamp: number): string {
    const base = defaultExportBase(title, timestamp);
    const { exportsDir } = this.deps.paths;
    for (let index = 1; index <= 999; index++) {
      const candidate = index === 1 ? base : `${base}-${index}`;
      const taken =
        ['md', 'html', 'pdf'].some((ext) => existsSync(join(exportsDir, `${candidate}.${ext}`))) ||
        existsSync(join(exportsDir, `${candidate}.assets`));
      if (!taken) return candidate;
    }
    throw new AppError('EXP_WRITE_FAILED', '导出目录中同名文件过多，无法生成唯一文件名。');
  }

  private async bakeWithTimeout(input: BakeInput): Promise<Buffer> {
    const timeoutMs = this.deps.bakeTimeoutMs ?? EXPORT_BAKE_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.deps.baker.bake(input),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new AppError('EXP_BAKE_TIMEOUT', ERROR_MESSAGES.EXP_BAKE_TIMEOUT ?? '烘焙超时'));
          }, timeoutMs);
          // 不让超时计时器单独阻止 Node 进程退出（测试场景）。
          if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') {
            timer.unref();
          }
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private errorFor(error: unknown, phase: ExportPhase): AppError {
    if (isAppError(error)) return error;
    if (isErrno(error) && error.code === 'ENOSPC') {
      return new AppError('EXP_NO_SPACE', ERROR_MESSAGES.EXP_NO_SPACE ?? '磁盘空间不足。');
    }
    const code: ErrorCode =
      phase === 'bake' ? 'EXP_BAKE_FAILED' : phase === 'render' ? 'EXP_RENDER_FAILED' : 'EXP_WRITE_FAILED';
    const base = ERROR_MESSAGES[code] ?? '导出失败。';
    return new AppError(code, `${base}（${errorMessage(error)}）`);
  }

  private cleanup(meta: ActiveJob, removeJobDir: boolean): void {
    for (const path of meta.tempPaths) {
      try {
        rmSync(path, { force: true });
      } catch {
        /* 清理临时文件失败不覆盖原始错误 */
      }
    }
    meta.tempPaths.clear();
    for (const dir of meta.tempDirs) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    meta.tempDirs.clear();
    if (removeJobDir && meta.jobDir) {
      try {
        rmSync(meta.jobDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  private async runJob(job: ExportJobView, meta: ActiveJob): Promise<void> {
    let phase: ExportPhase = 'precheck';
    const snapshot = meta.snapshot;
    const totalSteps = snapshot.steps.length;
    const tutorial = snapshot.tutorial;

    try {
      if (meta.cancelRequested) throw new ExportCancelledError();
      if (!tutorial) throw new AppError('EXP_PRECHECK_BLOCKED', '教程不存在或已被删除。');
      this.deps.jobs.markRunning(job.id);
      this.emit(job, 'running', 'precheck', '正在准备导出…', { totalSteps });

      // 1) 逐张生成烘焙图。没有标注的步骤直接使用原图（同样复制进 jobDir 供 Markdown 使用）。
      phase = 'bake';
      const jobDir = join(this.deps.paths.bakedAssetsDir, job.id);
      mkdirSync(jobDir, { recursive: true });
      meta.jobDir = jobDir;
      const baked: Array<{ step: Step; pngs: Buffer[]; commentsAnnotation: Step['annotation'] }> = [];

      for (let index = 0; index < snapshot.steps.length; index++) {
        if (meta.cancelRequested) throw new ExportCancelledError();
        const step = snapshot.steps[index]!;
        const number = index + 1;
        this.emit(job, 'running', 'bake', `正在处理第 ${number}/${totalSteps} 步的截图与标注…`, {
          stepNumber: number,
          totalSteps,
        });
        const images = effectiveImages(step);
        if (images.length === 0) {
          throw new AppError('EXP_BAKE_FAILED', `第 ${number} 步没有图片，导出已中止。`);
        }
        const pngs: Buffer[] = [];
        const comments: Step['annotation']['comments'] = [];
        for (let imageIndex = 0; imageIndex < images.length; imageIndex++) {
          const image = images[imageIndex]!;
          comments.push(...image.annotation.comments);
          const bundle = snapshot.screenshotBundles.get(image.id) ?? snapshot.screenshotBundles.get(step.id);
          if (!bundle || !bundle.buffer || !bundle.png) {
            throw new AppError(
              'EXP_BAKE_FAILED',
              `第 ${number} 步的第 ${imageIndex + 1} 张图片无法读取，导出已中止。`,
            );
          }
          const { width, height } = bundle.png;
          let finalPng: Buffer = bundle.buffer;
          if (image.annotation.shapes.length > 0) {
            const result = await this.bakeWithTimeout({
              stepId: `${step.id}-${image.id}`,
              rawPng: bundle.buffer,
              annotation: image.annotation,
              width,
              height,
            });
            const bakedSize = readPngSize(result);
            if (!bakedSize || bakedSize.width !== width || bakedSize.height !== height) {
              throw new AppError(
                'EXP_BAKE_FAILED',
                `第 ${number} 步第 ${imageIndex + 1} 张图片标注烘焙失败：返回的图片尺寸不符合预期。`,
              );
            }
            finalPng = result;
          }
          if (meta.cancelRequested) throw new ExportCancelledError();
          writeFileSync(join(jobDir, `${pad2(number)}-${pad2(imageIndex + 1)}-${image.id}.png`), finalPng);
          pngs.push(finalPng);
        }
        baked.push({ step, pngs, commentsAnnotation: { ...step.annotation, comments } });
      }

      // 2) 组装文档内容并渲染。
      phase = 'render';
      if (meta.cancelRequested) throw new ExportCancelledError();
      this.emit(job, 'running', 'render', '正在生成导出文档…', { totalSteps });
      const renderSteps = baked.map(({ step, pngs, commentsAnnotation }) => ({
        id: step.id,
        title: step.title,
        richText: step.richText,
        annotation: commentsAnnotation,
        bakedImages: pngs.map((png) => ({ bakedDataUrl: pngDataUrl(png) })),
      }));
      let output:
        | { kind: 'file'; data: Buffer | string; ext: string }
        | { kind: 'markdown'; base: string; md: string; images: { name: string; data: Buffer }[] };
      if (meta.format === 'md') {
        // 先计算唯一文件名，保证 Markdown 内引用的 assets 目录与实际写入一致。
        const { exportsDir } = this.deps.paths;
        const base = this.uniqueBase(tutorial.title, this.now());
        const assetDirName = `${base}.assets`;
        const md = buildExportMarkdown({
          title: tutorial.title,
          summary: tutorial.summary,
          steps: baked.map(({ step, commentsAnnotation, pngs }, index) => ({
            id: step.id,
            title: step.title,
            richText: step.richText,
            annotation: commentsAnnotation,
            bakedImages: pngs.map((_, imageIndex) => ({
              bakedRelativePath: `${assetDirName}/step-${pad2(index + 1)}-${pad2(imageIndex + 1)}.png`,
            })),
          })),
        });
        mkdirSync(exportsDir, { recursive: true });
        output = {
          kind: 'markdown',
          base,
          md,
          images: baked.flatMap(({ pngs }, index) =>
            pngs.map((data, imageIndex) => ({
              name: `step-${pad2(index + 1)}-${pad2(imageIndex + 1)}.png`,
              data,
            })),
          ),
        };
      } else {
        const html = buildExportHtml({
          title: tutorial.title,
          summary: tutorial.summary,
          steps: renderSteps,
        });
        if (meta.format === 'html') {
          output = { kind: 'file', data: html, ext: 'html' };
        } else {
          let pdf: Buffer;
          try {
            pdf = await this.deps.pdf.render(html, tutorial.title);
          } catch (error) {
            if (meta.cancelRequested || error instanceof ExportCancelledError)
              throw new ExportCancelledError();
            throw isAppError(error)
              ? error
              : new AppError(
                  'EXP_RENDER_FAILED',
                  `${ERROR_MESSAGES.EXP_RENDER_FAILED}（${errorMessage(error)}）`,
                );
          }
          if (!pdf || pdf.length === 0 || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
            throw new AppError('EXP_RENDER_FAILED', 'PDF 渲染失败：生成结果不是有效的 PDF 文件。');
          }
          output = { kind: 'file', data: pdf, ext: 'pdf' };
        }
      }

      // 3) 原子写入导出目录；冲突时使用新名字，绝不覆盖已有成品。
      phase = 'write';
      if (meta.cancelRequested) throw new ExportCancelledError();
      this.emit(job, 'running', 'write', '正在写入导出文件…', { totalSteps });
      const { exportsDir } = this.deps.paths;
      mkdirSync(exportsDir, { recursive: true });
      let finalPath: string;

      if (output.kind === 'markdown') {
        const tempDir = join(exportsDir, `.wr-${job.id}.md.tmp`);
        mkdirSync(tempDir, { recursive: true });
        meta.tempDirs.add(tempDir);
        const assetsTmp = join(tempDir, `${output.base}.assets`);
        mkdirSync(assetsTmp, { recursive: true });
        for (const image of output.images) writeFileSync(join(assetsTmp, image.name), image.data);
        writeFileSync(join(tempDir, `${output.base}.md`), output.md, 'utf8');
        if (meta.cancelRequested) throw new ExportCancelledError();
        const mdFinal = join(exportsDir, `${output.base}.md`);
        const assetsFinal = join(exportsDir, `${output.base}.assets`);
        if (existsSync(mdFinal) || existsSync(assetsFinal)) {
          throw new AppError('EXP_WRITE_FAILED', '同名导出文件在写入前已出现，为避免覆盖已取消写入。');
        }
        renameSync(assetsTmp, assetsFinal);
        meta.createdOutputs.add(assetsFinal);
        renameSync(join(tempDir, `${output.base}.md`), mdFinal);
        meta.createdOutputs.add(mdFinal);
        rmSync(tempDir, { recursive: true, force: true });
        meta.tempDirs.delete(tempDir);
        finalPath = mdFinal;
      } else {
        const base = this.uniqueBase(tutorial.title, this.now());
        const finalFile = join(exportsDir, `${base}.${output.ext}`);
        const tmpFile = join(exportsDir, `.wr-${job.id}.tmp`);
        meta.tempPaths.add(tmpFile);
        writeFileSync(tmpFile, typeof output.data === 'string' ? output.data : output.data);
        if (meta.cancelRequested) throw new ExportCancelledError();
        if (existsSync(finalFile)) {
          throw new AppError('EXP_WRITE_FAILED', '同名导出文件在写入前已出现，为避免覆盖已取消写入。');
        }
        renameSync(tmpFile, finalFile);
        meta.tempPaths.delete(tmpFile);
        meta.createdOutputs.add(finalFile);
        finalPath = finalFile;
      }

      // 4) 记录完成状态；若导出期间教程被编辑，明确标记快照警告。
      const warnings = [...meta.warnings];
      const latest = this.deps.tutorials.get(job.tutorialId);
      if (!latest || latest.deletedAt !== null || latest.updatedAt !== tutorial.updatedAt) {
        warnings.push(
          'EXPORT_STALE_SNAPSHOT: 导出期间教程内容或状态发生了变化，本产物对应导出开始时的版本。',
        );
      }
      const now = this.now();
      this.deps.jobs.finish(job.id, {
        status: 'completed',
        filePath: finalPath,
        warnings,
        errorCode: null,
        completedAt: now,
      });
      this.deps.tutorials.markExported(job.tutorialId, now);
      this.emit(job, 'completed', 'done', '导出完成。', { totalSteps });
    } catch (error) {
      const cancelled = meta.cancelRequested || error instanceof ExportCancelledError;
      // 失败/取消时删除本次所有临时产物与半成品；不触碰用户原有文件。
      this.cleanup(meta, true);
      for (const created of meta.createdOutputs) {
        try {
          rmSync(created, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
      meta.createdOutputs.clear();
      const now = this.now();
      if (cancelled) {
        try {
          this.deps.jobs.finish(job.id, {
            status: 'cancelled',
            filePath: null,
            warnings: [],
            errorCode: 'EXP_CANCELLED',
            completedAt: now,
          });
        } catch (finishError) {
          console.error('[export] 写入取消状态失败:', errorMessage(finishError));
        }
        this.emit(job, 'cancelled', 'cancelled', '导出已取消，未生成文件。', { totalSteps });
      } else {
        const appError = this.errorFor(error, phase);
        try {
          this.deps.jobs.finish(job.id, {
            status: 'failed',
            filePath: null,
            warnings: meta.warnings,
            errorCode: appError.code,
            completedAt: now,
          });
        } catch (finishError) {
          console.error('[export] 写入失败状态失败:', errorMessage(finishError));
        }
        console.error(`[export] job ${job.id} failed (${appError.code}):`, errorMessage(error));
        this.emit(job, 'failed', 'failed', appError.message, { totalSteps });
      }
    } finally {
      this.active.delete(job.id);
    }
  }
}
