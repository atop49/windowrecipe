import { existsSync, statSync } from 'node:fs';
import { AppError } from '../../shared/errors';
import type { AnnotationJson } from '../../shared/schemas/annotation';
import { annotationJsonSchema, countEffectiveMasks, emptyAnnotation } from '../../shared/schemas/annotation';
import type { RichTextDoc } from '../../shared/schemas/richText';
import { richTextDocSchema } from '../../shared/schemas/richText';
import type { SensitiveReview, Step } from '../../shared/schemas/step';
import { buildStep } from '../../shared/schemas/step';
import { richTextToPlain } from '../../shared/richText/plain';
import { canApplyAiDraft, confirmIssues } from '../../shared/rules/stateMachine';
import {
  commentConsistencyIssues,
  mergeRichTextDocs,
  splitRichTextDoc,
  stripCommentMarks,
} from '../../shared/rules/richTextOps';
import { newId } from '../db/ids';
import type { StepRepository, StepRevision } from '../db/stepRepository';
import type { TutorialRepository } from '../db/tutorialRepository';
import { resolveAssetPath, type DataPaths } from '../paths';

export interface StepContentPatch {
  title?: string;
  richTextJson?: unknown;
  annotationJson?: unknown;
}

export interface MergeInput {
  tutorialId: string;
  primaryId: string;
  secondaryId: string;
  basePrimary: number;
  baseSecondary: number;
}

export interface SplitInput {
  tutorialId: string;
  stepId: string;
  baseRevision: number;
  /** 纯文本中的字符偏移：之前的内容留在原步骤，之后的内容进入新步骤。 */
  splitAt: number;
}

export interface ReplaceScreenshotInput {
  stepId: string;
  baseRevision: number;
  newScreenshotPath: string;
  width: number;
  height: number;
}

function firstIssue(result: {
  success: false;
  error: { issues: { message: string; path: PropertyKey[] }[] };
}): string {
  const issue = result.error.issues[0];
  return `${issue?.message ?? '内容格式不正确'}${issue?.path.length ? `（${issue.path.join('.')}）` : ''}`;
}

/**
 * 步骤应用服务：所有状态迁移、确认门禁、结构操作与 AI 写回都在主进程完成。
 * 渲染层只能提交 baseRevision + 内容 patch，不能直接设置 workflow/source/revision。
 */
export class StepService {
  constructor(
    private readonly steps: StepRepository,
    private readonly tutorials: TutorialRepository,
    private readonly paths: DataPaths,
    private readonly now: () => number = Date.now,
  ) {}

  private requireStep(id: string): Step {
    const step = this.steps.get(id);
    if (!step || step.deletedAt !== null || step.mergedIntoStepId !== null) {
      throw new AppError('NOT_FOUND', '步骤不存在或已被删除。');
    }
    return step;
  }

  private requireRevision(step: Step, baseRevision: number): void {
    if (step.revision !== baseRevision) {
      throw new AppError('DB_VERSION_CONFLICT', '这一步已被其他修改更新，请先刷新后再保存。', {
        stepId: step.id,
        latestRevision: step.revision,
      });
    }
  }

  private assertTutorial(tutorialId: string): void {
    const tutorial = this.tutorials.get(tutorialId);
    if (!tutorial || tutorial.deletedAt !== null) {
      throw new AppError('NOT_FOUND', '教程不存在或已在回收站中。');
    }
  }

  private screenshotReadable(step: Step): boolean {
    if (!step.screenshotPath) return false;
    const absolute = resolveAssetPath(this.paths.assetsDir, step.screenshotPath);
    if (!absolute || !existsSync(absolute)) return false;
    try {
      const info = statSync(absolute);
      return info.isFile() && info.size > 64;
    } catch {
      return false;
    }
  }

  get(id: string): Step {
    return this.requireStep(id);
  }

  updateContent(id: string, baseRevision: number, patch: StepContentPatch): Step {
    return this.steps.transaction(() => {
      const step = this.requireStep(id);
      this.requireRevision(step, baseRevision);
      let title = step.title;
      let richText = step.richText;
      let plainText = step.plainText;
      let annotation = step.annotation;
      let textSource = step.textSource;
      let annotationChanged = false;

      if (patch.title !== undefined) {
        const nextTitle = patch.title.trim();
        if (!nextTitle) throw new AppError('VALIDATION_FAILED', '步骤标题不能为空。');
        if (nextTitle.length > 80) throw new AppError('VALIDATION_FAILED', '步骤标题不能超过 80 个字符。');
        title = nextTitle;
      }
      if (patch.richTextJson !== undefined) {
        const parsed = richTextDocSchema.safeParse(patch.richTextJson);
        if (!parsed.success) throw new AppError('VALIDATION_FAILED', `正文格式不合法：${firstIssue(parsed)}`);
        richText = parsed.data;
        plainText = richTextToPlain(richText);
        if (plainText !== step.plainText) textSource = 'manual';
      }
      if (patch.annotationJson !== undefined) {
        const parsed = annotationJsonSchema.safeParse(patch.annotationJson);
        if (!parsed.success) throw new AppError('VALIDATION_FAILED', `标注格式不合法：${firstIssue(parsed)}`);
        const nextAnnotation = parsed.data;
        if (step.imageWidth !== null && step.imageHeight !== null) {
          if (
            nextAnnotation.image &&
            (nextAnnotation.image.width !== step.imageWidth ||
              nextAnnotation.image.height !== step.imageHeight)
          ) {
            throw new AppError('VALIDATION_FAILED', '标注坐标必须基于原图像素尺寸。');
          }
          if (!nextAnnotation.image && nextAnnotation.shapes.length > 0) {
            throw new AppError('VALIDATION_FAILED', '有标注时必须填写原图尺寸。');
          }
        }
        annotation = nextAnnotation;
        annotationChanged = JSON.stringify(nextAnnotation) !== JSON.stringify(step.annotation);
      }

      const commentIds = annotation.comments.map((comment) => comment.id);
      const issues = commentConsistencyIssues(richText, commentIds);
      if (issues.length > 0) throw new AppError('VALIDATION_FAILED', issues[0]!);

      const same =
        title === step.title &&
        JSON.stringify(richText) === JSON.stringify(step.richText) &&
        JSON.stringify(annotation) === JSON.stringify(step.annotation);
      if (same) return step;

      const now = this.now();
      this.steps.archive(step, 'manual_edit', now);
      const updated: Step = {
        ...step,
        title,
        richText,
        plainText,
        annotation,
        textSource,
        sensitiveReview: annotationChanged ? 'unchecked' : step.sensitiveReview,
        workflowState: 'edited',
        aiState: step.aiState === 'generating' ? 'none' : step.aiState,
        confirmedAt: null,
        revision: step.revision + 1,
        updatedAt: now,
      };
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return updated;
    });
  }

  confirm(id: string, baseRevision: number): Step {
    return this.steps.transaction(() => {
      const step = this.requireStep(id);
      this.requireRevision(step, baseRevision);
      const issues = confirmIssues(step, this.screenshotReadable(step));
      if (issues.length > 0) {
        const first = issues[0]!;
        throw new AppError(
          first.field === 'sensitive' ? 'SENSITIVE_STATE_INVALID' : 'STEP_NOT_CONFIRMABLE',
          first.message,
          { stepId: step.id, field: first.field, messages: issues.map((item) => item.message) },
        );
      }
      const now = this.now();
      const updated: Step = { ...step, workflowState: 'confirmed', confirmedAt: now, updatedAt: now };
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return updated;
    });
  }

  setSensitive(id: string, baseRevision: number, value: SensitiveReview): Step {
    return this.steps.transaction(() => {
      const step = this.requireStep(id);
      this.requireRevision(step, baseRevision);
      if (value === 'masked' && countEffectiveMasks(step.annotation) < 1) {
        throw new AppError('SENSITIVE_STATE_INVALID', '请先在截图上添加马赛克/遮挡，再标记为“已打码”。');
      }
      if (value === 'none' && step.annotation.shapes.some((shape) => shape.type === 'mosaic')) {
        throw new AppError('SENSITIVE_STATE_INVALID', '步骤中存在打码区域，不能声明“无敏感信息”。');
      }
      if (step.sensitiveReview === value) return step;
      const now = this.now();
      const updated: Step = { ...step, sensitiveReview: value, updatedAt: now };
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return updated;
    });
  }

  reorder(tutorialId: string, orderedIds: string[]): Step[] {
    return this.steps.transaction(() => {
      this.assertTutorial(tutorialId);
      const active = this.steps.listActive(tutorialId);
      const activeIds = active.map((step) => step.id);
      if (
        orderedIds.length !== activeIds.length ||
        new Set(orderedIds).size !== orderedIds.length ||
        orderedIds.some((id) => !activeIds.includes(id))
      ) {
        throw new AppError('VALIDATION_FAILED', '排序列表与当前步骤不一致，请刷新后重试。');
      }
      const now = this.now();
      this.steps.updateOrder(tutorialId, orderedIds, now);
      this.tutorials.touch(tutorialId, now);
      return this.steps.listActive(tutorialId);
    });
  }

  merge(input: MergeInput): Step[] {
    return this.steps.transaction(() => {
      this.assertTutorial(input.tutorialId);
      const active = this.steps.listActive(input.tutorialId);
      const primaryIndex = active.findIndex((step) => step.id === input.primaryId);
      const secondaryIndex = active.findIndex((step) => step.id === input.secondaryId);
      if (primaryIndex < 0 || secondaryIndex !== primaryIndex + 1) {
        throw new AppError('VALIDATION_FAILED', '只能合并相邻的两个步骤（保留上一步作为主步骤）。');
      }
      const primary = active[primaryIndex]!;
      const secondary = active[secondaryIndex]!;
      this.requireRevision(primary, input.basePrimary);
      this.requireRevision(secondary, input.baseSecondary);
      const now = this.now();
      const mergedRich = mergeRichTextDocs(primary.richText, secondary.richText);
      const plain = richTextToPlain(mergedRich);
      this.steps.archive(primary, 'merge', now);
      this.steps.archive(secondary, 'merge', now);
      const nextPrimary: Step = {
        ...primary,
        richText: mergedRich,
        plainText: plain,
        workflowState: 'edited',
        textSource: 'manual',
        aiState: 'none',
        confirmedAt: null,
        revision: primary.revision + 1,
        updatedAt: now,
      };
      this.steps.update(nextPrimary);
      // 次步软删除并保留原截图/标注，merged_into_step_id 指向主轴，供追溯或后续作补充图。
      const nextSecondary: Step = {
        ...secondary,
        mergedIntoStepId: primary.id,
        deletedAt: now,
        workflowState: 'edited',
        confirmedAt: null,
        updatedAt: now,
      };
      this.steps.update(nextSecondary);
      const remainingIds = active.filter((step) => step.id !== secondary.id).map((step) => step.id);
      this.steps.updateOrder(input.tutorialId, remainingIds, now);
      this.tutorials.touch(input.tutorialId, now);
      return this.steps.listActive(input.tutorialId);
    });
  }

  split(input: SplitInput): Step[] {
    return this.steps.transaction(() => {
      this.assertTutorial(input.tutorialId);
      const active = this.steps.listActive(input.tutorialId);
      const index = active.findIndex((step) => step.id === input.stepId);
      if (index < 0) throw new AppError('NOT_FOUND', '步骤不存在或已被删除。');
      const step = active[index]!;
      this.requireRevision(step, input.baseRevision);
      if (!step.plainText.trim()) throw new AppError('VALIDATION_FAILED', '空步骤无法拆分。');
      const [firstDoc, secondDoc] = splitRichTextDoc(step.richText, input.splitAt);
      if (!richTextToPlain(firstDoc).trim() || !richTextToPlain(secondDoc).trim()) {
        throw new AppError('VALIDATION_FAILED', '拆分点必须在正文中间，前后都要有内容。');
      }
      const now = this.now();
      this.steps.archive(step, 'split', now);
      const nextPrimary: Step = {
        ...step,
        richText: firstDoc,
        plainText: richTextToPlain(firstDoc),
        workflowState: 'edited',
        textSource: 'manual',
        aiState: 'none',
        confirmedAt: null,
        revision: step.revision + 1,
        updatedAt: now,
      };
      this.steps.update(nextPrimary);
      const suffix = `${step.title}（续）`;
      const newStep = buildStep({
        id: newId('stp'),
        tutorialId: step.tutorialId,
        sessionId: null,
        orderIndex: index + 1,
        actionType: step.actionType,
        title: suffix.length > 80 ? `${step.title.slice(0, 77)}（续）`.slice(0, 80) : suffix,
        richText: secondDoc,
        plainText: richTextToPlain(secondDoc),
        screenshotPath: null,
        imageWidth: null,
        imageHeight: null,
        annotation: emptyAnnotation(),
        workflowState: 'edited',
        aiState: 'none',
        textSource: 'manual',
        sensitiveReview: 'unchecked',
        context: { manual: true, splitFromStepId: step.id },
        createdAt: now,
        updatedAt: now,
      });
      this.steps.insertMany([newStep]);
      const order = [
        ...active.slice(0, index).map((item) => item.id),
        step.id,
        newStep.id,
        ...active.slice(index + 1).map((item) => item.id),
      ];
      this.steps.updateOrder(input.tutorialId, order, now);
      this.tutorials.touch(input.tutorialId, now);
      return this.steps.listActive(input.tutorialId);
    });
  }

  deleteStep(id: string, baseRevision: number): Step[] {
    return this.steps.transaction(() => {
      const step = this.requireStep(id);
      this.requireRevision(step, baseRevision);
      const now = this.now();
      this.steps.setDeleted(id, now, now);
      const active = this.steps.listActive(step.tutorialId);
      this.steps.updateOrder(
        step.tutorialId,
        active.map((item) => item.id),
        now,
      );
      this.tutorials.touch(step.tutorialId, now);
      return active;
    });
  }

  /** 撤销上一步“删除”：恢复到步骤列表末尾（用户可再排序）。 */
  restoreDeleted(id: string): Step[] {
    return this.steps.transaction(() => {
      const step = this.steps.get(id);
      if (!step) throw new AppError('NOT_FOUND', '步骤不存在。');
      if (step.mergedIntoStepId !== null)
        throw new AppError('VALIDATION_FAILED', '这是合并后保留的来源步骤，不能单独恢复。');
      if (step.deletedAt === null) return this.steps.listActive(step.tutorialId);
      this.assertTutorial(step.tutorialId);
      const now = this.now();
      this.steps.setDeleted(id, null, now);
      const active = this.steps.listActive(step.tutorialId);
      const order = [...active.filter((item) => item.id !== id).map((item) => item.id), id];
      this.steps.updateOrder(step.tutorialId, order, now);
      this.tutorials.touch(step.tutorialId, now);
      return this.steps.listActive(step.tutorialId);
    });
  }

  replaceScreenshot(input: ReplaceScreenshotInput): Step {
    return this.steps.transaction(() => {
      const step = this.requireStep(input.stepId);
      this.requireRevision(step, input.baseRevision);
      if (input.width <= 0 || input.height <= 0) throw new AppError('VALIDATION_FAILED', '截图尺寸不合法。');
      if (!input.newScreenshotPath.startsWith('tutorials/')) {
        throw new AppError('VALIDATION_FAILED', '新截图必须位于本应用的教程资产目录。');
      }
      const now = this.now();
      this.steps.archive(step, 'manual_edit', now);
      let richText = step.richText;
      let plainText = step.plainText;
      let annotation: AnnotationJson = step.annotation;
      const ratioChanged =
        step.imageWidth !== null &&
        step.imageHeight !== null &&
        Math.abs(input.width / input.height - step.imageWidth / step.imageHeight) /
          (step.imageWidth / step.imageHeight) >
          0.05;
      if (ratioChanged) {
        richText = stripCommentMarks(step.richText);
        plainText = richTextToPlain(richText);
        annotation = emptyAnnotation();
      } else {
        annotation = {
          ...step.annotation,
          image: { width: input.width, height: input.height },
        };
        if (annotation.shapes.length > 0 && input.width !== step.imageWidth) {
          annotation = emptyAnnotation();
          richText = stripCommentMarks(step.richText);
          plainText = richTextToPlain(richText);
        }
      }
      const updated: Step = {
        ...step,
        richText,
        plainText,
        annotation,
        screenshotPath: input.newScreenshotPath,
        imageWidth: input.width,
        imageHeight: input.height,
        sensitiveReview: 'unchecked',
        workflowState: 'edited',
        aiState: step.aiState === 'generating' ? 'none' : step.aiState,
        confirmedAt: null,
        revision: step.revision + 1,
        updatedAt: now,
      };
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return updated;
    });
  }

  listRevisions(stepId: string): StepRevision[] {
    this.requireStep(stepId);
    return this.steps.listRevisions(stepId);
  }

  rollback(id: string, revisionId: string, baseRevision: number): Step {
    return this.steps.transaction(() => {
      const step = this.requireStep(id);
      this.requireRevision(step, baseRevision);
      const rev = this.steps.getRevision(revisionId);
      if (!rev || rev.stepId !== step.id) throw new AppError('NOT_FOUND', '历史版本不存在。');
      const rich = richTextDocSchema.parse(rev.richText);
      // 回退只恢复文字；若历史版本引用已不存在的批注，去掉这些失效 mark 而不改批注对象。
      const validIds = new Set(step.annotation.comments.map((c) => c.id));
      const safeRich: RichTextDoc = {
        type: 'doc',
        content: (rich.content ?? []).map((paragraph) => ({
          type: 'paragraph',
          content: (paragraph.content ?? []).map((item) => {
            const marks = (item.marks ?? []).filter(
              (mark) => mark.type !== 'comment' || validIds.has(mark.attrs.commentId),
            );
            return marks.length > 0 ? { ...item, marks } : { type: 'text' as const, text: item.text };
          }),
        })),
      };
      const now = this.now();
      this.steps.archive(step, 'restore', now);
      const updated: Step = {
        ...step,
        title: rev.title,
        richText: safeRich,
        plainText: richTextToPlain(safeRich),
        textSource: rev.textSource,
        aiState: rev.aiState,
        workflowState: 'edited',
        confirmedAt: null,
        revision: step.revision + 1,
        updatedAt: now,
      };
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return updated;
    });
  }

  // ---------- AI 写回入口（供 AiDraftService 调用；守卫均在事务内再次检查） ----------

  markAiGenerating(stepId: string): Step | null {
    const step = this.steps.get(stepId);
    if (!step || step.deletedAt !== null || step.mergedIntoStepId !== null) return null;
    if (step.workflowState !== 'ai_draft' || step.aiState === 'applied') return null;
    if (step.textSource !== 'template' && step.textSource !== 'ai') return null;
    const now = this.now();
    this.steps.setAiState(stepId, 'generating', now);
    return { ...step, aiState: 'generating', updatedAt: now };
  }

  /** 自动写回：只有通过全部守卫时才替换为纯文本 AI 内容，并归档旧版本。 */
  applyAiDraft(stepId: string, snapshotRevision: number, title: string, description: string): boolean {
    return this.steps.transaction(() => {
      const step = this.steps.get(stepId);
      if (!step || !canApplyAiDraft(step, snapshotRevision)) return false;
      const plainDoc: RichTextDoc = {
        type: 'doc',
        content: [{ type: 'paragraph', content: description ? [{ type: 'text', text: description }] : [] }],
      };
      const plain = description;
      const now = this.now();
      this.steps.archive(step, 'ai_draft', now);
      const updated: Step = {
        ...step,
        title,
        richText: plainDoc,
        plainText: plain,
        textSource: 'ai',
        aiState: 'applied',
        workflowState: 'ai_draft',
        confirmedAt: null,
        revision: step.revision + 1,
        updatedAt: now,
      };
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return true;
    });
  }

  /** 批次失败/取消时收尾：仍符合自动写回条件的步骤 → fallback，被人工改动/确认的 → none。 */
  settleAiStep(stepId: string, snapshotRevision: number): void {
    const step = this.steps.get(stepId);
    if (!step || step.aiState !== 'generating') return;
    const eligible = canApplyAiDraft(step, snapshotRevision);
    this.steps.setAiState(stepId, eligible ? 'fallback' : 'none', this.now());
  }

  /** 任何被跳过、已应用或异常残留的 generating 步骤统一清为 none。 */
  clearGenerating(stepIds: string[]): void {
    const now = this.now();
    for (const id of stepIds) {
      const step = this.steps.get(id);
      if (step && step.aiState === 'generating') this.steps.setAiState(id, 'none', now);
    }
  }

  /** 用户显式“重新生成本步”：调用方已二次确认；只替换标题/纯文本正文，归档原内容。 */
  forceAiRegenerate(stepId: string, baseRevision: number, title: string, description: string): Step {
    return this.steps.transaction(() => {
      const step = this.requireStep(stepId);
      this.requireRevision(step, baseRevision);
      const now = this.now();
      this.steps.archive(step, 'regenerate', now);
      const plainDoc: RichTextDoc = {
        type: 'doc',
        content: [{ type: 'paragraph', content: description ? [{ type: 'text', text: description }] : [] }],
      };
      const updated: Step = {
        ...step,
        title,
        richText: plainDoc,
        plainText: description,
        textSource: 'ai',
        aiState: 'applied',
        workflowState: 'ai_draft',
        confirmedAt: null,
        revision: step.revision + 1,
        updatedAt: now,
      };
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return updated;
    });
  }
}
