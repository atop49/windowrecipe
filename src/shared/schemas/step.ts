import { z } from 'zod';
import { prefixedIdSchema } from './common';
import { richTextDocSchema } from './richText';
import { annotationJsonSchema, emptyAnnotation } from './annotation';
import { stepContextSchema } from './context';
import type { AnnotationJson } from './annotation';
import type { RichTextDoc } from './richText';
import type { StepContext } from './context';
import { stepImageSchema, type StepImage } from './stepImage';

export type { StepImage };

export const actionTypeSchema = z.enum([
  'click',
  'right_click',
  'drag',
  'scroll',
  'key',
  'input',
  'window_switch',
  'shortcut',
  'manual',
]);
export const workflowStateSchema = z.enum(['ai_draft', 'edited', 'confirmed']);
export const aiStateSchema = z.enum(['none', 'generating', 'applied', 'fallback']);
export const textSourceSchema = z.enum(['template', 'ai', 'manual']);
export const sensitiveReviewSchema = z.enum(['unchecked', 'none', 'masked']);

export const stepSchema = z
  .object({
    id: prefixedIdSchema('stp'),
    tutorialId: prefixedIdSchema('tut'),
    sessionId: prefixedIdSchema('ses').nullable(),
    orderIndex: z.number().int().nonnegative(),
    actionType: actionTypeSchema,
    title: z.string().max(80),
    richText: richTextDocSchema,
    plainText: z.string().max(10_000),
    screenshotPath: z.string().max(400).nullable(),
    imageWidth: z.number().int().positive().nullable(),
    imageHeight: z.number().int().positive().nullable(),
    annotation: annotationJsonSchema,
    /** 多图：每张图独立标注；旧测试数据/构造器可省略，服务与仓储会补齐。 */
    images: z.array(stepImageSchema).max(8).optional(),
    workflowState: workflowStateSchema,
    aiState: aiStateSchema,
    textSource: textSourceSchema,
    sensitiveReview: sensitiveReviewSchema,
    /** 最近一次通过确认门禁的时间；内容改动后清空（仍为草稿/编辑态时为空）。 */
    confirmedAt: z.number().int().nonnegative().nullable().default(null),
    revision: z.number().int().min(1),
    context: stepContextSchema,
    mergedIntoStepId: z.string().nullable(),
    deletedAt: z.number().int().nonnegative().nullable(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .superRefine((step, ctx) => {
    if ((step.imageWidth === null) !== (step.imageHeight === null)) {
      ctx.addIssue({ code: 'custom', message: '图片宽高必须同时存在或同时为空' });
    }
    if ((step.screenshotPath === null) !== (step.imageWidth === null)) {
      ctx.addIssue({ code: 'custom', message: '截图路径与图片宽高必须同时存在或同时为空' });
    }
    if (step.id === step.tutorialId || (step.mergedIntoStepId && step.mergedIntoStepId === step.id)) {
      ctx.addIssue({ code: 'custom', message: '步骤不能引用自身' });
    }
  });

export type ActionType = z.infer<typeof actionTypeSchema>;
export type WorkflowState = z.infer<typeof workflowStateSchema>;
export type AiState = z.infer<typeof aiStateSchema>;
export type TextSource = z.infer<typeof textSourceSchema>;
export type SensitiveReview = z.infer<typeof sensitiveReviewSchema>;
export type Step = z.infer<typeof stepSchema>;

export type NewStepInput = Omit<
  Step,
  | 'richText'
  | 'annotation'
  | 'context'
  | 'workflowState'
  | 'aiState'
  | 'textSource'
  | 'sensitiveReview'
  | 'revision'
  | 'mergedIntoStepId'
  | 'deletedAt'
  | 'confirmedAt'
> & {
  richText: RichTextDoc;
  annotation?: AnnotationJson;
  context?: StepContext;
  workflowState?: Step['workflowState'];
  aiState?: Step['aiState'];
  textSource?: Step['textSource'];
  sensitiveReview?: Step['sensitiveReview'];
};

export function buildStep(input: NewStepInput): Step {
  return stepSchema.parse({
    ...input,
    annotation: input.annotation ?? emptyAnnotation(),
    context: input.context ?? {},
    workflowState: input.workflowState ?? 'ai_draft',
    aiState: input.aiState ?? 'none',
    textSource: input.textSource ?? 'template',
    sensitiveReview: input.sensitiveReview ?? 'unchecked',
    revision: 1,
    mergedIntoStepId: null,
    deletedAt: null,
    confirmedAt: null,
  });
}
