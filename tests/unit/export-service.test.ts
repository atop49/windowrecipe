import { afterEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { openDatabase, type Db } from '../../src/main/db/connection';
import { ExportJobRepository } from '../../src/main/db/exportJobRepository';
import { StepRepository } from '../../src/main/db/stepRepository';
import { TutorialRepository } from '../../src/main/db/tutorialRepository';
import { buildDataPaths } from '../../src/main/paths';
import { PrecheckService } from '../../src/main/services/export/precheckService';
import {
  ExportService,
  type BakeInput,
  type ExportBaker,
  type ExportPdfRenderer,
  type ExportServiceDeps,
} from '../../src/main/services/export/exportService';
import { emptyAnnotation, type AnnotationJson } from '../../src/shared/schemas/annotation';
import { buildStep, type Step } from '../../src/shared/schemas/step';
import type { Tutorial } from '../../src/shared/schemas/tutorial';
import type { ExportJobView, RichTextDoc } from '../../src/shared/types';

const NOW = new Date(2026, 11, 17, 9, 5, 0).getTime();
const TUTORIAL_ID = 'tut_export000001';
const SCREENSHOT_PATH = `tutorials/${TUTORIAL_ID}/shot.png`;
const openDbs: Db[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    if (db.open) db.close();
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 45 字节最小 PNG（签名 + IHDR 8×10 + IEND），满足 readPngSize 的完整结构校验。 */
function pngBuffer(width = 8, height = 10): Buffer {
  const signature = Buffer.from('89504e470d0a1a0a', 'hex');
  const ihdrLengthAndType = Buffer.from('0000000d49484452', 'hex');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const ihdrCrc = Buffer.from('00000000', 'hex');
  const iend = Buffer.from('0000000049454e44ae426082', 'hex');
  return Buffer.concat([signature, ihdrLengthAndType, ihdr, ihdrCrc, iend]);
}

function docOf(text: string): RichTextDoc {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function tutorial(): Tutorial {
  return {
    id: TUTORIAL_ID,
    title: '测试教程',
    titleSource: 'manual',
    summary: '用于导出服务集成测试。',
    summarySource: 'manual',
    createdAt: NOW,
    updatedAt: NOW,
    lastExportAt: null,
    deletedAt: null,
    isSample: false,
  };
}

function makeStep(index: number, overrides: Partial<Step> = {}): Step {
  const text = `步骤 ${index + 1} 的描述。`;
  const built = buildStep({
    id: `stp_export00000${index}`,
    tutorialId: TUTORIAL_ID,
    sessionId: null,
    orderIndex: index,
    actionType: 'click',
    title: `步骤 ${index + 1}`,
    richText: docOf(text),
    plainText: text,
    screenshotPath: SCREENSHOT_PATH,
    imageWidth: 8,
    imageHeight: 10,
    annotation: emptyAnnotation(),
    context: { target: '按钮', clickCount: 1 },
    createdAt: NOW + index,
    updatedAt: NOW + index,
  });
  return {
    ...built,
    workflowState: 'confirmed',
    aiState: 'none',
    textSource: 'manual',
    sensitiveReview: 'none',
    confirmedAt: NOW + index,
    ...overrides,
  };
}

function mosaicShape(): AnnotationJson {
  return {
    schemaVersion: 1,
    image: { width: 8, height: 10 },
    shapes: [
      {
        id: 'shp_exportmask01',
        type: 'mosaic',
        variant: 'solid',
        x: 0,
        y: 0,
        width: 8,
        height: 8,
        blockSize: 8,
      },
    ],
    comments: [],
  };
}

interface Harness {
  precheck: PrecheckService;
  jobs: ExportJobRepository;
  tutorials: TutorialRepository;
  steps: StepRepository;
  paths: ReturnType<typeof buildDataPaths>;
  makeService: (
    bakerImpl?: (input: BakeInput) => Promise<Buffer>,
    pdfImpl?: (html: string, title: string) => Promise<Buffer>,
    extra?: Partial<ExportServiceDeps>,
  ) => ExportService;
}

function setup(steps: Step[]): Harness {
  const userDataDir = mkdtempSync(join(tmpdir(), 'wr-export-'));
  tempDirs.push(userDataDir);
  const paths = buildDataPaths(userDataDir);
  mkdirSync(join(paths.assetsDir, 'tutorials', TUTORIAL_ID), { recursive: true });
  writeFileSync(join(paths.assetsDir, SCREENSHOT_PATH), pngBuffer());
  const { db } = openDatabase(':memory:');
  openDbs.push(db);
  const tutorials = new TutorialRepository(db);
  const stepRepo = new StepRepository(db);
  const jobs = new ExportJobRepository(db);
  tutorials.insert(tutorial());
  stepRepo.insertMany(steps);
  const precheck = new PrecheckService({
    tutorials,
    steps: stepRepo,
    paths,
    isAiRunning: () => false,
    now: () => NOW,
  });
  return {
    precheck,
    jobs,
    tutorials,
    steps: stepRepo,
    paths,
    makeService(bakerImpl, pdfImpl, extra) {
      const baker: ExportBaker = {
        bake: bakerImpl ?? (async () => pngBuffer()),
      };
      const pdf: ExportPdfRenderer = {
        render: pdfImpl ?? (async () => Buffer.from('%PDF-1.4\n% fake test pdf')),
      };
      const service = new ExportService({
        precheck,
        jobs,
        tutorials,
        paths,
        baker,
        pdf,
        now: () => NOW,
        ...extra,
      });
      service.prepare();
      return service;
    },
  };
}

async function waitForTerminal(
  service: ExportService,
  jobId: string,
  timeoutMs = 4000,
): Promise<ExportJobView> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const job = service.history().find((item) => item.id === jobId);
    if (!job) throw new Error(`job ${jobId} not found`);
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return job;
    }
    if (Date.now() > deadline) throw new Error(`job ${jobId} did not finish in time`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('导出服务（真实预检 + SQLite + 假烘焙/PDF 端口）', () => {
  it('HTML 成功：仅含标注的步骤调用烘焙、自包含产物落盘、不覆盖已有文件、记录导出时间', async () => {
    const h = setup([
      makeStep(0, {
        annotation: mosaicShape(),
        sensitiveReview: 'masked',
      }),
      makeStep(1),
    ]);
    const bakedInputs: BakeInput[] = [];
    const service = h.makeService(async (input) => {
      bakedInputs.push(input);
      return pngBuffer();
    });
    const pre = await service.precheck(TUTORIAL_ID, 'html');
    expect(pre.blocked).toBe(false);

    const job1 = await service.start({
      tutorialId: TUTORIAL_ID,
      format: 'html',
      fingerprint: pre.fingerprint,
    });
    expect(job1.status).toBe('pending');
    const done1 = await waitForTerminal(service, job1.id);
    expect(done1.status).toBe('completed');
    expect(done1.warnings).toEqual([]);
    expect(done1.filePath).toBe(join(h.paths.exportsDir, '测试教程-20261217-0905.html'));
    expect(done1.errorCode).toBeNull();
    expect(bakedInputs).toHaveLength(1);
    expect(bakedInputs[0]!.stepId).toContain('stp_export000000');
    expect(bakedInputs[0]!.width).toBe(8);
    const firstHtml = readFileSync(done1.filePath!, 'utf8');
    expect(firstHtml).toContain('<!doctype html>');
    expect(firstHtml).toContain('data:image/png;base64,');
    expect(firstHtml).not.toContain('<script');
    expect(firstHtml).toContain('步骤 1');
    expect(firstHtml).toContain('步骤 2');
    expect(h.tutorials.get(TUTORIAL_ID)?.lastExportAt).toBe(NOW);

    const pre2 = await service.precheck(TUTORIAL_ID, 'html');
    expect(pre2.fingerprint).toBe(pre.fingerprint);
    const job2 = await service.start({
      tutorialId: TUTORIAL_ID,
      format: 'html',
      fingerprint: pre2.fingerprint,
    });
    const done2 = await waitForTerminal(service, job2.id);
    expect(done2.status).toBe('completed');
    expect(basename(done2.filePath!)).toBe('测试教程-20261217-0905-2.html');
    expect(existsSync(done1.filePath!)).toBe(true);
    expect(readFileSync(done1.filePath!, 'utf8')).toBe(firstHtml);
    expect(readdirSync(h.paths.exportsDir).filter((name) => name.startsWith('.wr-'))).toEqual([]);
  });

  it('预检阻断时拒绝导出，不创建任务与文件', async () => {
    const h = setup([makeStep(0, { workflowState: 'ai_draft' })]);
    const service = h.makeService();
    const pre = await service.precheck(TUTORIAL_ID, 'pdf');
    expect(pre.blocked).toBe(true);
    expect(pre.issues.some((issue) => issue.rule === 'CONFIRM-01')).toBe(true);
    await expect(
      service.start({ tutorialId: TUTORIAL_ID, format: 'pdf', fingerprint: pre.fingerprint }),
    ).rejects.toMatchObject({ code: 'EXP_PRECHECK_BLOCKED' });
    expect(service.history()).toEqual([]);
  });

  it('Markdown 降级项必须逐项确认，确认后导出并保留烘焙图片', async () => {
    const marks = [
      { type: 'bold' as const },
      { type: 'textStyle' as const, attrs: { color: '#1D4ED8' } },
      { type: 'highlight' as const, attrs: { color: '#FEF08A' } },
    ];
    const richText: RichTextDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '点击 A', marks },
            {
              type: 'text',
              text: 'B',
              marks: [{ type: 'comment', attrs: { commentId: 'cmt_export000001' } }],
            },
          ],
        },
      ],
    };
    const annotation: AnnotationJson = {
      ...emptyAnnotation(),
      comments: [
        {
          id: 'cmt_export000001',
          index: 1,
          text: '核对 A',
          anchorText: 'B',
          createdAt: new Date(NOW).toISOString(),
        },
      ],
    };
    const h = setup([makeStep(0, { richText, annotation })]);
    const service = h.makeService();
    const pre = await service.precheck(TUTORIAL_ID, 'md');
    expect(pre.blocked).toBe(false);
    expect(pre.degradations.map((item) => item.code).sort()).toEqual([
      'MD-COLOR',
      'MD-COMMENT',
      'MD-HIGHLIGHT',
    ]);

    await expect(
      service.start({ tutorialId: TUTORIAL_ID, format: 'md', fingerprint: pre.fingerprint }),
    ).rejects.toMatchObject({ code: 'EXP_MD_CONFIRM_REQUIRED' });
    expect(service.history()).toEqual([]);

    const job = await service.start({
      tutorialId: TUTORIAL_ID,
      format: 'md',
      fingerprint: pre.fingerprint,
      acceptedDegradations: ['MD-COLOR', 'MD-HIGHLIGHT', 'MD-COMMENT'],
    });
    const done = await waitForTerminal(service, job.id);
    expect(done.status).toBe('completed');
    expect(done.warnings.some((line) => line.startsWith('MD-COLOR:'))).toBe(true);
    expect(done.warnings.some((line) => line.startsWith('MD-HIGHLIGHT:'))).toBe(true);
    expect(done.warnings.some((line) => line.startsWith('MD-COMMENT:'))).toBe(true);
    expect(done.filePath).toBe(join(h.paths.exportsDir, '测试教程-20261217-0905.md'));
    const md = readFileSync(done.filePath!, 'utf8');
    expect(md).toContain('# 测试教程');
    expect(md).toContain('**点击 A**');
    expect(md).toContain('> **批注 [1]**：核对 A');
    expect(md).toContain('测试教程-20261217-0905.assets/step-01-01.png');
    const assets = join(h.paths.exportsDir, '测试教程-20261217-0905.assets');
    expect(existsSync(join(assets, 'step-01-01.png'))).toBe(true);
    expect(existsSync(join(assets, 'step-02.png'))).toBe(false);
  });

  it('预检后教程变化导致指纹过期：拒绝并提示重新预检', async () => {
    const h = setup([makeStep(0)]);
    const service = h.makeService();
    const pre = await service.precheck(TUTORIAL_ID, 'html');
    h.tutorials.touch(TUTORIAL_ID, NOW + 5000);
    await expect(
      service.start({ tutorialId: TUTORIAL_ID, format: 'html', fingerprint: pre.fingerprint }),
    ).rejects.toMatchObject({ code: 'EXP_PRECHECK_STALE' });
    expect(service.history()).toEqual([]);
  });

  it('PDF 成功写出假 PDF；渲染失败写 failed 记录并清理半成品', async () => {
    const h = setup([makeStep(0)]);
    let renderedHtml = '';
    const okService = h.makeService(undefined, async (html) => {
      renderedHtml = html;
      return Buffer.from('%PDF-1.7\nfake');
    });
    const pre = await okService.precheck(TUTORIAL_ID, 'pdf');
    const job = await okService.start({
      tutorialId: TUTORIAL_ID,
      format: 'pdf',
      fingerprint: pre.fingerprint,
    });
    const done = await waitForTerminal(okService, job.id);
    expect(done.status).toBe('completed');
    expect(done.filePath).toBe(join(h.paths.exportsDir, '测试教程-20261217-0905.pdf'));
    expect(readFileSync(done.filePath!, 'latin1').startsWith('%PDF-')).toBe(true);
    expect(renderedHtml).toContain('data:image/png;base64,');

    const failedService = h.makeService(undefined, async () => {
      throw new Error('printToPDF 崩了');
    });
    const preFail = await failedService.precheck(TUTORIAL_ID, 'pdf');
    const failedJob = await failedService.start({
      tutorialId: TUTORIAL_ID,
      format: 'pdf',
      fingerprint: preFail.fingerprint,
    });
    const failed = await waitForTerminal(failedService, failedJob.id);
    expect(failed.status).toBe('failed');
    expect(failed.errorCode).toBe('EXP_RENDER_FAILED');
    expect(failed.filePath).toBeNull();
    // 只保留前面成功导出的那一份 PDF；失败任务没有留下新的成品或临时文件。
    const pdfs = readdirSync(h.paths.exportsDir).filter((name) => name.endsWith('.pdf'));
    expect(pdfs).toEqual(['测试教程-20261217-0905.pdf']);
    expect(readdirSync(h.paths.exportsDir).filter((name) => name.startsWith('.wr-'))).toEqual([]);
    const bakedDir = join(h.paths.bakedAssetsDir, failedJob.id);
    expect(existsSync(bakedDir)).toBe(false);
  });

  it('烘焙失败与超时：记录对应错误码并清理任务目录', async () => {
    const h = setup([makeStep(0, { annotation: mosaicShape(), sensitiveReview: 'masked' })]);
    const failing = h.makeService(async () => {
      throw new Error('canvas 不可用');
    });
    let pre = await failing.precheck(TUTORIAL_ID, 'html');
    let job = await failing.start({ tutorialId: TUTORIAL_ID, format: 'html', fingerprint: pre.fingerprint });
    let done = await waitForTerminal(failing, job.id);
    expect(done.status).toBe('failed');
    expect(done.errorCode).toBe('EXP_BAKE_FAILED');
    expect(existsSync(join(h.paths.bakedAssetsDir, job.id))).toBe(false);
    expect(readdirSync(h.paths.exportsDir)).toEqual([]);

    const never = deferred<Buffer>();
    const timingOut = h.makeService(async () => never.promise, undefined, { bakeTimeoutMs: 30 });
    pre = await timingOut.precheck(TUTORIAL_ID, 'html');
    job = await timingOut.start({ tutorialId: TUTORIAL_ID, format: 'html', fingerprint: pre.fingerprint });
    done = await waitForTerminal(timingOut, job.id);
    expect(done.status).toBe('failed');
    expect(done.errorCode).toBe('EXP_BAKE_TIMEOUT');
    expect(readdirSync(h.paths.exportsDir)).toEqual([]);
    never.resolve(pngBuffer());
  });

  it('取消进行中的导出：不留下半成品，重复启动被拒绝；prepare 处理上次中断记录', async () => {
    const h = setup([makeStep(0, { annotation: mosaicShape(), sensitiveReview: 'masked' })]);
    const gate = deferred<Buffer>();
    let bakeStarted = false;
    const service = h.makeService(async () => {
      bakeStarted = true;
      return gate.promise;
    });
    const pre = await service.precheck(TUTORIAL_ID, 'html');
    const job = await service.start({
      tutorialId: TUTORIAL_ID,
      format: 'html',
      fingerprint: pre.fingerprint,
    });
    await expect(
      service.start({ tutorialId: TUTORIAL_ID, format: 'html', fingerprint: pre.fingerprint }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    for (let i = 0; i < 100 && !bakeStarted; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(bakeStarted).toBe(true);
    const pendingView = service.cancel(job.id);
    expect(pendingView.status).toBe('running');
    gate.reject(new Error('cancelled by user'));
    const done = await waitForTerminal(service, job.id);
    expect(done.status).toBe('cancelled');
    expect(done.filePath).toBeNull();
    expect(done.errorCode).toBe('EXP_CANCELLED');
    expect(readdirSync(h.paths.exportsDir)).toEqual([]);
    expect(existsSync(join(h.paths.bakedAssetsDir, job.id))).toBe(false);

    // 陈旧 pending/running 记录：未在内存任务表中时 cancel 直接置 cancelled；prepare 把中断任务置 failed。
    const stale = h.jobs.create({ tutorialId: TUTORIAL_ID, format: 'html', now: NOW });
    expect(service.cancel(stale.id).status).toBe('cancelled');
    const interrupted = h.jobs.create({ tutorialId: TUTORIAL_ID, format: 'html', now: NOW });
    h.jobs.markRunning(interrupted.id);
    service.prepare();
    const recovered = h.jobs.get(interrupted.id);
    expect(recovered?.status).toBe('failed');
    expect(recovered?.warnings[0]).toContain('上次导出被中断');
  });

  it('locateFile：未生成文件或文件已移走时给出 NOT_FOUND', async () => {
    const h = setup([makeStep(0)]);
    const service = h.makeService();
    const pre = await service.precheck(TUTORIAL_ID, 'html');
    expect(() => service.locateFile('exp_missing00001')).toThrowError(/不存在/);
    const job = await service.start({
      tutorialId: TUTORIAL_ID,
      format: 'html',
      fingerprint: pre.fingerprint,
    });
    const done = await waitForTerminal(service, job.id);
    expect(done.filePath).toBeTruthy();
    let located: string | null = null;
    const service2 = h.makeService(undefined, undefined, {
      locate: (filePath) => {
        located = filePath;
      },
    });
    expect(service2.locateFile(job.id).filePath).toBe(done.filePath);
    expect(located).toBe(done.filePath);
    rmSync(done.filePath!);
    expect(() => service.locateFile(job.id)).toThrowError(/可能已被移动或删除/);
  });
});
