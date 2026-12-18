import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { evaluatePrecheck } from '../../../shared/rules/precheck';
import type {
  ExportFormat,
  PrecheckInput,
  PrecheckResult,
  PrecheckStepInput,
  ScreenshotInfo,
  Step,
  Tutorial,
} from '../../../shared/types';
import type { StepRepository } from '../../db/stepRepository';
import type { TutorialRepository } from '../../db/tutorialRepository';
import { resolveAssetPath, type DataPaths } from '../../paths';
import { readPngSize, type PngSize } from './png';
import { effectiveImages } from '../../../shared/schemas/stepImage';

export interface ScreenshotBundle {
  info: ScreenshotInfo;
  buffer: Buffer | null;
  png: PngSize | null;
}

export interface ExportSnapshot {
  tutorial: Tutorial | null;
  steps: Step[];
  screenshots: Record<string, ScreenshotInfo | null>;
  screenshotBundles: Map<string, ScreenshotBundle>;
}

export interface PrecheckDeps {
  tutorials: TutorialRepository;
  steps: StepRepository;
  paths: DataPaths;
  isAiRunning?: (tutorialId: string) => boolean;
  now?: () => number;
}

function inspectScreenshot(absolutePath: string | null): ScreenshotBundle {
  if (!absolutePath) {
    return {
      info: { exists: false, readable: false, width: null, height: null, bytes: 0, sha256: null },
      buffer: null,
      png: null,
    };
  }
  try {
    const stat = statSync(absolutePath);
    if (!stat.isFile()) {
      return {
        info: { exists: false, readable: false, width: null, height: null, bytes: 0, sha256: null },
        buffer: null,
        png: null,
      };
    }
    const buffer = readFileSync(absolutePath);
    const png = readPngSize(buffer);
    return {
      info: {
        exists: true,
        readable: png !== null,
        width: png?.width ?? null,
        height: png?.height ?? null,
        bytes: buffer.length,
        sha256: createHash('sha256').update(buffer).digest('hex'),
      },
      buffer,
      png,
    };
  } catch {
    return {
      info: { exists: false, readable: false, width: null, height: null, bytes: 0, sha256: null },
      buffer: null,
      png: null,
    };
  }
}

function toPrecheckStep(step: Step): PrecheckStepInput {
  const images = effectiveImages(step);
  return {
    id: step.id,
    orderIndex: step.orderIndex,
    revision: step.revision,
    workflowState: step.workflowState,
    sensitiveReview: step.sensitiveReview,
    textSource: step.textSource,
    aiState: step.aiState,
    title: step.title,
    plainText: step.plainText,
    richText: step.richText,
    annotation: step.annotation,
    screenshotPath: step.screenshotPath,
    imageWidth: step.imageWidth,
    imageHeight: step.imageHeight,
    ...(step.images !== undefined
      ? {
          images: images.map((image) => ({
            id: image.id,
            filePath: image.filePath,
            width: image.width,
            height: image.height,
            annotation: image.annotation,
          })),
        }
      : {}),
  };
}

/**
 * 从数据库与磁盘构造不可信前端无法伪造的预检输入。
 * 导出时会重新调用本类，保证不信任渲染层缓存。
 */
export class PrecheckService {
  constructor(private readonly deps: PrecheckDeps) {}

  async collect(
    tutorialId: string,
    format: ExportFormat,
  ): Promise<{ snapshot: ExportSnapshot; result: PrecheckResult }> {
    const rawTutorial = this.deps.tutorials.get(tutorialId);
    const tutorial = rawTutorial && rawTutorial.deletedAt === null ? rawTutorial : null;
    const steps = tutorial ? this.deps.steps.listActive(tutorialId) : [];
    const screenshotBundles = new Map<string, ScreenshotBundle>();
    const screenshots: Record<string, ScreenshotInfo | null> = {};

    for (const step of steps) {
      const imageEntries =
        step.images !== undefined
          ? step.images.map((image) => ({
              key: image.id,
              path: image.filePath,
            }))
          : step.screenshotPath
            ? [{ key: step.id, path: step.screenshotPath }]
            : [];
      for (const entry of imageEntries) {
        const absolute = resolveAssetPath(this.deps.paths.assetsDir, entry.path);
        const bundle = inspectScreenshot(absolute);
        screenshotBundles.set(entry.key, bundle);
        screenshots[entry.key] = bundle.info;
      }
    }

    const input: PrecheckInput = {
      tutorial: tutorial
        ? {
            id: tutorial.id,
            title: tutorial.title,
            summary: tutorial.summary,
            titleSource: tutorial.titleSource,
            summarySource: tutorial.summarySource,
            deletedAt: tutorial.deletedAt,
            updatedAt: tutorial.updatedAt,
          }
        : null,
      steps: steps.map(toPrecheckStep),
      screenshots,
      format,
      aiRunning: this.deps.isAiRunning?.(tutorialId) ?? false,
    };
    const computation = evaluatePrecheck(input);
    const fingerprint = createHash('sha256').update(computation.fingerprintSource).digest('hex');
    const result: PrecheckResult = {
      tutorialId: rawTutorial?.id ?? null,
      format,
      blocked: computation.blocked,
      issues: computation.issues,
      degradations: computation.degradations,
      fingerprint,
      checkedAt: (this.deps.now ?? Date.now)(),
    };
    return {
      snapshot: { tutorial, steps, screenshots, screenshotBundles },
      result,
    };
  }

  async precheck(tutorialId: string, format: ExportFormat): Promise<PrecheckResult> {
    const { result } = await this.collect(tutorialId, format);
    return result;
  }
}
