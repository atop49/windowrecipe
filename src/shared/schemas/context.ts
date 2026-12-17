import { z } from 'zod';

const finite = z.number().refine(Number.isFinite, '必须是有限数字');

export const windowInfoSchema = z
  .object({
    handle: z.string().max(64).nullable(),
    title: z.string().max(300),
    processName: z.string().max(200),
    processId: z.number().int().nullable().optional(),
    appName: z.string().max(200).optional(),
  })
  .strict();

/** 步骤上下文：只放模板与 AI 需要的白名单纯数据，密码内容永不进入。 */
export const stepContextSchema = z
  .object({
    target: z.string().max(200).nullable().optional(),
    inputSummary: z.string().max(200).nullable().optional(),
    inputKind: z.enum(['text', 'password', 'unknown', 'ascii', 'edited']).nullable().optional(),
    inputCount: z.number().int().nonnegative().optional(),
    inputNotCaptured: z.boolean().optional(),
    passwordInput: z.boolean().optional(),
    clickCount: z.number().int().positive().optional(),
    anchor: z.object({ x: finite, y: finite }).nullable().optional(),
    displayId: z.number().int().nullable().optional(),
    window: windowInfoSchema.nullable().optional(),
    windowKey: z.string().max(500).nullable().optional(),
    shortcut: z.string().max(80).nullable().optional(),
    scrollDelta: z.number().int().optional(),
    warnings: z.array(z.string().max(160)).max(20).optional(),
    screenshotError: z.string().max(200).nullable().optional(),
    maskFallback: z.enum(['full_image']).nullable().optional(),
    sampleKey: z.string().max(40).optional(),
    manual: z.boolean().optional(),
    /** 本步骤由拆分产生时，记录来源步骤 id（只用于展示与审计）。 */
    splitFromStepId: z.string().max(64).optional(),
    /** 最近一次点击的物理坐标与时间：仅在录制内存中用于合并判断，也冗余落库便于审计。 */
    lastClickTs: z.number().int().nonnegative().optional(),
    lastClickX: finite.optional(),
    lastClickY: finite.optional(),
  })
  .strict();

export type WindowInfo = z.infer<typeof windowInfoSchema>;
export type StepContext = z.infer<typeof stepContextSchema>;

/** 窗口标识：优先使用 HWND，退化时使用进程名 + 规范化标题。 */
export function windowKeyOf(window: WindowInfo | null | undefined): string {
  if (!window) return 'window:unknown';
  if (window.handle) return `hwnd:${window.handle}`;
  return `proc:${window.processName || 'unknown'}:${window.title.trim().slice(0, 120)}`;
}
