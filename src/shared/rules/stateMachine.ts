import type { RichTextDoc } from '../schemas/richText';
import type { Step } from '../schemas/step';
import { countEffectiveMasks } from '../schemas/annotation';
import { effectiveImages } from '../schemas/stepImage';

/** 是否仅包含普通段落与无格式文本（纯文本步骤才能被 AI 批量写回）。 */
export function isPlainRichText(doc: RichTextDoc): boolean {
  return (doc.content ?? []).every((paragraph) =>
    (paragraph.content ?? []).every((node) => !node.marks || node.marks.length === 0),
  );
}

/** 是否包含任何人工格式或批注标记。 */
export function hasRichFormatting(doc: RichTextDoc): boolean {
  return !isPlainRichText(doc);
}

/** AI 批量自动写回必须同时满足的守卫（显式重新生成不走此函数）。 */
export function canApplyAiDraft(step: Step, snapshotRevision: number): boolean {
  return (
    snapshotRevision === step.revision &&
    step.workflowState === 'ai_draft' &&
    (step.textSource === 'ai' || step.textSource === 'template') &&
    step.aiState === 'generating' &&
    isPlainRichText(step.richText)
  );
}

export type ConfirmField = 'title' | 'content' | 'screenshot' | 'sensitive';

export interface ConfirmIssue {
  field: ConfirmField;
  message: string;
}

/**
 * 确认门禁顺序：标题 → 正文 → 截图存在可读 → 敏感自查（masked 需有效遮挡）。
 * 仅返回问题，不修改步骤；服务端在事务内再次调用，不信任渲染层预检。
 */
export function confirmIssues(step: Step, screenshotReadable: boolean): ConfirmIssue[] {
  const issues: ConfirmIssue[] = [];
  const images = effectiveImages(step);
  const masks = images.reduce((sum, image) => sum + countEffectiveMasks(image.annotation), 0);
  const hasMosaic = images.some((image) => image.annotation.shapes.some((shape) => shape.type === 'mosaic'));
  if (!step.title.trim()) issues.push({ field: 'title', message: '步骤标题不能为空。' });
  if (!step.plainText.trim())
    issues.push({ field: 'content', message: '步骤正文不能为空，请先补充操作描述。' });
  if (images.length === 0) {
    issues.push({ field: 'screenshot', message: '这一步还没有图片，请添加图片或替换截图后再确认。' });
  } else if (!screenshotReadable) {
    issues.push({ field: 'screenshot', message: '这一步有图片文件不存在或无法读取，请替换或删除后再确认。' });
  }
  if (step.sensitiveReview === 'unchecked') {
    issues.push({
      field: 'sensitive',
      message: '尚未完成敏感信息自查：请选择“无敏感信息”或打码后标记“已打码”。',
    });
  } else if (step.sensitiveReview === 'masked' && masks < 1) {
    issues.push({ field: 'sensitive', message: '已声明打码，但没有找到有效的马赛克/遮挡区域。' });
  } else if (step.sensitiveReview === 'none' && hasMosaic) {
    issues.push({ field: 'sensitive', message: '步骤中存在打码区域，不能声明“无敏感信息”。' });
  }
  return issues;
}

/** 教程级派生状态：全部步骤已确认才视为可导出；尚未导出的草稿显示 drafts。 */
export type TutorialDerivedStatus = 'empty' | 'draft' | 'reviewed' | 'exported';

export function deriveTutorialStatus(steps: Step[], lastExportAt: number | null): TutorialDerivedStatus {
  if (steps.length === 0) return 'empty';
  const allConfirmed = steps.every((step) => step.workflowState === 'confirmed');
  if (allConfirmed && lastExportAt !== null) return 'exported';
  if (allConfirmed) return 'reviewed';
  return 'draft';
}
