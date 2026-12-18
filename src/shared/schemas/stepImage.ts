import { z } from 'zod';
import { prefixedIdSchema } from './common';
import { annotationJsonSchema, emptyAnnotation, type AnnotationJson } from './annotation';

/** 步骤内的一张图片（录制截图、操作前帧附属于主图，或用户自行添加的图片）。 */
export const stepImageSchema = z
  .object({
    id: prefixedIdSchema('img'),
    kind: z.enum(['capture', 'added']),
    filePath: z.string().min(1).max(400),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    sortOrder: z.number().int().nonnegative(),
    annotation: annotationJsonSchema,
    beforeFilePath: z.string().max(400).nullable().optional(),
    beforeWidth: z.number().int().positive().nullable().optional(),
    beforeHeight: z.number().int().positive().nullable().optional(),
    createdAt: z.number().int().nonnegative(),
  })
  .superRefine((image, ctx) => {
    if ((image.beforeWidth ?? null) !== null && (image.beforeHeight ?? null) === null) {
      ctx.addIssue({ code: 'custom', message: '操作前帧宽高必须同时存在' });
    }
  });

export type StepImage = z.infer<typeof stepImageSchema>;
export const MAX_STEP_IMAGES = 8;

type ImageOwner = {
  id: string;
  screenshotPath: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  annotation: AnnotationJson;
  images?: StepImage[];
  context?: {
    beforeScreenshotPath?: string | null;
    beforeImageWidth?: number | null;
    beforeImageHeight?: number | null;
  };
  createdAt?: number;
};

/** 老旧测试数据可能没有 images 字段：回退成由 legacy 主截图字段推导的单图列表。 */
export function effectiveImages(step: ImageOwner): StepImage[] {
  if (step.images !== undefined) return step.images;
  if (!step.screenshotPath || step.imageWidth === null || step.imageHeight === null) return [];
  return [
    {
      id: `img_${'legacy000000'.slice(0, 12)}`,
      kind: 'capture',
      filePath: step.screenshotPath,
      width: step.imageWidth,
      height: step.imageHeight,
      sortOrder: 0,
      annotation: step.annotation,
      beforeFilePath: step.context?.beforeScreenshotPath ?? null,
      beforeWidth: step.context?.beforeImageWidth ?? null,
      beforeHeight: step.context?.beforeImageHeight ?? null,
      createdAt: step.createdAt ?? 0,
    },
  ];
}

/** 用图片列表同步步骤的旧版主图字段，让导出/预览/旧测试仍可读取第一张图。 */
export function syncStepImages<T extends ImageOwner>(step: T, images: StepImage[]): T {
  const sorted = [...images]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
    .map((image, index) => ({ ...image, sortOrder: index }));
  const primary = sorted[0];
  return {
    ...step,
    images: sorted,
    screenshotPath: primary?.filePath ?? null,
    imageWidth: primary?.width ?? null,
    imageHeight: primary?.height ?? null,
    annotation: primary?.annotation ?? emptyAnnotation(),
  };
}

export function allStepComments(images: StepImage[]): { id: string; index: number }[] {
  return images.flatMap((image) => image.annotation.comments.map((c) => ({ id: c.id, index: c.index })));
}
