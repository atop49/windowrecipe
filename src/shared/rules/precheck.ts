import { countEffectiveMasks } from '../schemas/annotation';
import type {
  DegradationCode,
  ExportDegradation,
  ExportFormat,
  PrecheckInput,
  PrecheckIssue,
} from '../types';

export const PRECHECK_VERSION = 'precheck-v1';
export const SCREENSHOT_WARN_EDGE = 4096;
export const SCREENSHOT_WARN_PIXELS = 25_000_000;

export const DEGRADATION_META: Record<DegradationCode, { label: string; description: string }> = {
  'MD-COLOR': {
    label: '文字颜色',
    description: 'Markdown 不支持逐字文字颜色，颜色将丢失（文字内容保留）。',
  },
  'MD-HIGHLIGHT': {
    label: '背景高亮',
    description: 'Markdown 不支持背景高亮，高亮将丢失（文字内容保留）。',
  },
  'MD-COMMENT': {
    label: '批注锚点样式',
    description: '正文中的批注上标不再保留，批注内容以步骤末引用列表保留。',
  },
};

export interface PrecheckComputation {
  tutorialId: string | null;
  format: ExportFormat;
  blocked: boolean;
  issues: PrecheckIssue[];
  degradations: ExportDegradation[];
  fingerprintSource: string;
}

/** 由主进程在导出前调用：纯函数，不读取文件、不访问数据库、不信任渲染层传入的结论。 */
export function evaluatePrecheck(input: PrecheckInput): PrecheckComputation {
  const issues: PrecheckIssue[] = [];
  const tutorial = input.tutorial;
  const tutorialId = tutorial?.id ?? null;

  const push = (
    rule: string,
    severity: PrecheckIssue['severity'],
    stepNumber: number | null,
    stepId: string | null,
    message: string,
  ): void => {
    issues.push({ rule, severity, stepNumber, stepId, message });
  };

  if (!tutorial || tutorial.deletedAt !== null) {
    push('TNE-01', 'block', null, null, '教程不存在或已在回收站中，无法导出。');
  }

  const steps = input.steps;
  if (steps.length === 0) {
    push('TNE-02', 'block', null, null, '教程还没有任何步骤，至少添加或录制一个步骤。');
  }

  const seen = new Set<number>();
  let sequenceOk = true;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    if (seen.has(step.orderIndex) || step.orderIndex !== i) sequenceOk = false;
    seen.add(step.orderIndex);
  }
  if (steps.length > 0 && !sequenceOk) {
    push('TNE-03', 'block', null, null, '步骤序号不连续或重复，教程数据异常，已阻止导出。');
  }

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const number = i + 1;
    if (step.title.trim().length === 0) {
      push('MISSING-01', 'block', number, step.id, `第 ${number} 步缺少标题。`);
    }
    if (step.plainText.trim().length === 0) {
      push('MISSING-02', 'block', number, step.id, `第 ${number} 步缺少正文描述。`);
    }
    const images = step.images;
    const shots = images
      ? images.map((image) => ({
          key: image.id,
          path: image.filePath,
          width: image.width,
          height: image.height,
          annotation: image.annotation,
        }))
      : step.screenshotPath
        ? [
            {
              key: step.id,
              path: step.screenshotPath,
              width: step.imageWidth,
              height: step.imageHeight,
              annotation: step.annotation,
            },
          ]
        : [];
    if (shots.length === 0) {
      push(
        'MISSING-03',
        'block',
        number,
        step.id,
        images ? `第 ${number} 步缺少图片，请添加图片或替换截图。` : `第 ${number} 步缺少截图。`,
      );
    }
    for (let imageIndex = 0; imageIndex < shots.length; imageIndex++) {
      const shot = shots[imageIndex]!;
      const info = input.screenshots[shot.key] ?? null;
      const readable =
        info !== null &&
        info.exists &&
        info.readable &&
        info.bytes > 0 &&
        info.sha256 !== null &&
        info.width !== null &&
        info.height !== null &&
        info.width > 0 &&
        info.height > 0;
      if (!readable) {
        push(
          'MISSING-04',
          'block',
          number,
          step.id,
          images && shots.length > 1
            ? `第 ${number} 步的第 ${imageIndex + 1} 张图片无法读取或已损坏，请替换或删除。`
            : `第 ${number} 步的截图无法读取或已损坏，请替换截图。`,
        );
      } else if (info) {
        const width = info.width ?? 0;
        const height = info.height ?? 0;
        if (
          width > SCREENSHOT_WARN_EDGE ||
          height > SCREENSHOT_WARN_EDGE ||
          width * height > SCREENSHOT_WARN_PIXELS
        ) {
          push('WARN-03', 'warn', number, step.id, `第 ${number} 步的截图较大，导出可能较慢。`);
        }
      }
    }

    if (step.workflowState !== 'confirmed') {
      push('CONFIRM-01', 'block', number, step.id, `第 ${number} 步尚未确认，请先检查并确认本步。`);
    }

    const annotations = shots.length > 0 ? shots.map((shot) => shot.annotation) : [step.annotation];
    const masks = annotations.reduce((sum, annotation) => sum + countEffectiveMasks(annotation), 0);
    const hasMosaic = annotations.some((annotation) =>
      annotation.shapes.some((shape) => shape.type === 'mosaic'),
    );
    const hasLocked = annotations.some((annotation) =>
      annotation.shapes.some((shape) => shape.locked === true),
    );
    if (step.sensitiveReview === 'unchecked') {
      push('SENS-01', 'block', number, step.id, `第 ${number} 步尚未完成敏感信息自查。`);
    } else if (step.sensitiveReview === 'masked' && masks < 1) {
      push(
        'SENS-02',
        'block',
        number,
        step.id,
        `第 ${number} 步声明已打码，但没有找到有效的马赛克遮挡区域。`,
      );
    } else if (step.sensitiveReview === 'none' && (hasMosaic || hasLocked)) {
      push(
        'SENS-03',
        'block',
        number,
        step.id,
        `第 ${number} 步已有马赛克或锁定遮挡，不能声明“无敏感信息”。`,
      );
    }

    if (step.textSource === 'template') {
      push('WARN-01', 'warn', number, step.id, `第 ${number} 步仍为本地模板描述，可考虑人工润色。`);
    }
    if (step.aiState === 'fallback') {
      push(
        'WARN-02',
        'warn',
        number,
        step.id,
        `第 ${number} 步的 AI 生成曾失败，当前保留原文或模板，请检查措辞。`,
      );
    }
  }

  if (input.aiRunning) {
    push('WARN-04', 'info', null, null, '存在进行中的 AI 任务：导出将使用当前已保存的内容。');
  }

  const degradations: ExportDegradation[] = [];
  if (input.format === 'md') {
    const found: Record<DegradationCode, { ids: string[]; numbers: number[] }> = {
      'MD-COLOR': { ids: [], numbers: [] },
      'MD-HIGHLIGHT': { ids: [], numbers: [] },
      'MD-COMMENT': { ids: [], numbers: [] },
    };
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      const hits = new Set<DegradationCode>();
      for (const paragraph of step.richText.content ?? []) {
        for (const node of paragraph.content ?? []) {
          for (const mark of node.marks ?? []) {
            if (mark.type === 'textStyle') hits.add('MD-COLOR');
            if (mark.type === 'highlight') hits.add('MD-HIGHLIGHT');
            if (mark.type === 'comment') hits.add('MD-COMMENT');
          }
        }
      }
      for (const code of hits) {
        found[code].ids.push(step.id);
        found[code].numbers.push(i + 1);
      }
    }
    for (const code of ['MD-COLOR', 'MD-HIGHLIGHT', 'MD-COMMENT'] as DegradationCode[]) {
      if (found[code].ids.length > 0) {
        degradations.push({
          code,
          label: DEGRADATION_META[code].label,
          description: DEGRADATION_META[code].description,
          stepIds: found[code].ids,
          stepNumbers: found[code].numbers,
        });
      }
    }
  }

  const ordered = [...issues].sort((a, b) => {
    const rank = (issue: PrecheckIssue): number => {
      const prefix = issue.rule.split('-')[0];
      if (prefix === 'TNE') return 0;
      if (prefix === 'MISSING') return 1;
      if (prefix === 'CONFIRM') return 2;
      if (prefix === 'SENS') return 3;
      return 4;
    };
    return rank(a) - rank(b) || (a.stepNumber ?? 0) - (b.stepNumber ?? 0) || a.rule.localeCompare(b.rule);
  });

  const blocked = ordered.some((issue) => issue.severity === 'block');
  const fingerprintSource = JSON.stringify({
    v: PRECHECK_VERSION,
    format: input.format,
    tutorial: tutorial
      ? {
          id: tutorial.id,
          title: tutorial.title,
          summary: tutorial.summary,
          titleSource: tutorial.titleSource,
          summarySource: tutorial.summarySource,
          updatedAt: tutorial.updatedAt,
          deletedAt: tutorial.deletedAt,
        }
      : null,
    steps: steps.map((step) => {
      const images = step.images;
      return {
        id: step.id,
        orderIndex: step.orderIndex,
        revision: step.revision,
        workflowState: step.workflowState,
        sensitiveReview: step.sensitiveReview,
        textSource: step.textSource,
        aiState: step.aiState,
        title: step.title,
        richText: step.richText,
        ...(images
          ? {
              images: images.map((image) => ({
                id: image.id,
                filePath: image.filePath,
                width: image.width,
                height: image.height,
                annotation: image.annotation,
                screenshot: input.screenshots[image.id] ?? null,
              })),
            }
          : {
              annotation: step.annotation,
              screenshotPath: step.screenshotPath,
              imageWidth: step.imageWidth,
              imageHeight: step.imageHeight,
              screenshot: input.screenshots[step.id] ?? null,
            }),
      };
    }),
  });

  return { tutorialId, format: input.format, blocked, issues: ordered, degradations, fingerprintSource };
}

export function acceptedCovers(
  degradations: ExportDegradation[],
  accepted: readonly string[] | undefined,
): boolean {
  const set = new Set(accepted ?? []);
  return degradations.every((item) => set.has(item.code));
}
