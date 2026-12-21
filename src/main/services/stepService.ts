import { existsSync, statSync } from 'node:fs';
import { AppError } from '../../shared/errors';
import type { AnnotationJson } from '../../shared/schemas/annotation';
import { annotationJsonSchema, countEffectiveMasks, emptyAnnotation } from '../../shared/schemas/annotation';
import type { RichTextDoc } from '../../shared/schemas/richText';
import { richTextDocSchema } from '../../shared/schemas/richText';
import type { SensitiveReview, Step } from '../../shared/schemas/step';
import { buildStep } from '../../shared/schemas/step';
import {
  MAX_STEP_IMAGES,
  allStepComments,
  effectiveImages,
  syncStepImages,
  type StepImage,
} from '../../shared/schemas/stepImage';
import { richTextToPlain } from '../../shared/richText/plain';
import { canApplyAiDraft, confirmIssues } from '../../shared/rules/stateMachine';
import type { DeepDraftApplyInput, DeepDraftApplyResult } from '../../shared/types';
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
  /** 标注作用于哪张图片；不传时作用于第一张图。 */
  imageId?: string;
}

export interface AddImageInput {
  stepId: string;
  baseRevision: number;
  filePath: string;
  width: number;
  height: number;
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

function pruneCommentMarks(doc: RichTextDoc, validIds: Set<string>): RichTextDoc {
  return {
    type: 'doc',
    content: (doc.content ?? []).map((paragraph) => ({
      type: 'paragraph',
      content: (paragraph.content ?? []).map((node) => {
        const marks = (node.marks ?? []).filter(
          (mark) => mark.type !== 'comment' || validIds.has(mark.attrs.commentId),
        );
        return marks.length > 0 ? { ...node, marks } : { type: 'text' as const, text: node.text };
      }),
    })),
  };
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
    const images = effectiveImages(step);
    if (images.length === 0) return false;
    return images.every((image) => {
      const absolute = resolveAssetPath(this.paths.assetsDir, image.filePath);
      if (!absolute || !existsSync(absolute)) return false;
      try {
        const info = statSync(absolute);
        return info.isFile() && info.size > 64;
      } catch {
        return false;
      }
    });
  }

  get(id: string): Step {
    return this.requireStep(id);
  }

  updateContent(id: string, baseRevision: number, patch: StepContentPatch): Step {
    return this.steps.transaction(() => this.applyContent(id, baseRevision, patch));
  }

  private applyContent(id: string, baseRevision: number, patch: StepContentPatch): Step {
    const step = this.requireStep(id);
    this.requireRevision(step, baseRevision);
    let title = step.title;
    let richText = step.richText;
    let plainText = step.plainText;
    let images: StepImage[] = effectiveImages(step).map((image) => ({ ...image }));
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
      const target = patch.imageId ? images.find((image) => image.id === patch.imageId) : images[0];
      if (!target) throw new AppError('NOT_FOUND', '图片不存在或已被删除。');
      if (
        nextAnnotation.image &&
        (nextAnnotation.image.width !== target.width || nextAnnotation.image.height !== target.height)
      ) {
        throw new AppError('VALIDATION_FAILED', '标注坐标必须基于原图像素尺寸。');
      }
      if (!nextAnnotation.image && nextAnnotation.shapes.length > 0) {
        throw new AppError('VALIDATION_FAILED', '有标注时必须填写原图尺寸。');
      }
      annotationChanged = JSON.stringify(nextAnnotation) !== JSON.stringify(target.annotation);
      images = images.map((image) =>
        image.id === target.id ? { ...image, annotation: nextAnnotation } : image,
      );
    }

    const commentIds = allStepComments(images).map((comment) => comment.id);
    const issues = commentConsistencyIssues(richText, commentIds);
    if (issues.length > 0) throw new AppError('VALIDATION_FAILED', issues[0]!);

    const unsynced = syncStepImages(step, images);
    const same =
      title === step.title &&
      JSON.stringify(richText) === JSON.stringify(step.richText) &&
      JSON.stringify(unsynced.images) === JSON.stringify(step.images ?? effectiveImages(step));
    if (same) return step;

    const now = this.now();
    this.steps.archive(step, 'manual_edit', now);
    const updated: Step = syncStepImages(
      {
        ...step,
        title,
        richText,
        plainText,
        textSource,
        sensitiveReview: annotationChanged ? 'unchecked' : step.sensitiveReview,
        workflowState: 'edited',
        aiState: step.aiState === 'generating' ? 'none' : step.aiState,
        confirmedAt: null,
        revision: step.revision + 1,
        updatedAt: now,
      },
      images,
    );
    this.steps.update(updated);
    this.tutorials.touch(step.tutorialId, now);
    return updated;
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

  /**
   * 一次点击完成敏感自查与确认：同一事务内根据是否存在马赛克选择 masked/none，
   * 再执行完整确认门禁；门禁失败则连同自查结论一起回滚，不留下半成品。
   */
  confirmWithReview(id: string, baseRevision: number): Step {
    return this.steps.transaction(() => {
      const step = this.requireStep(id);
      this.requireRevision(step, baseRevision);
      const images = effectiveImages(step);
      const masks = images.reduce((sum, image) => sum + countEffectiveMasks(image.annotation), 0);
      const anyMosaic = images.some((image) =>
        image.annotation.shapes.some((shape) => shape.type === 'mosaic'),
      );
      if (anyMosaic && masks < 1) {
        throw new AppError(
          'SENSITIVE_STATE_INVALID',
          '存在马赛克/遮挡区域但未检测到有效遮挡，请先补全遮挡或调整标注。',
        );
      }
      const sensitiveReview: SensitiveReview = anyMosaic ? 'masked' : 'none';
      let current = step;
      if (current.sensitiveReview !== sensitiveReview) {
        const now = this.now();
        current = { ...current, sensitiveReview, updatedAt: now };
        this.steps.update(current);
      }
      const issues = confirmIssues(current, this.screenshotReadable(current));
      if (issues.length > 0) {
        const first = issues[0]!;
        throw new AppError(
          first.field === 'sensitive' ? 'SENSITIVE_STATE_INVALID' : 'STEP_NOT_CONFIRMABLE',
          first.message,
          { stepId: step.id, field: first.field, messages: issues.map((item) => item.message) },
        );
      }
      const now = this.now();
      const updated: Step = { ...current, workflowState: 'confirmed', confirmedAt: now, updatedAt: now };
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return updated;
    });
  }

  setSensitive(id: string, baseRevision: number, value: SensitiveReview): Step {
    return this.steps.transaction(() => {
      const step = this.requireStep(id);
      this.requireRevision(step, baseRevision);
      const images = effectiveImages(step);
      const masks = images.reduce((sum, image) => sum + countEffectiveMasks(image.annotation), 0);
      const anyMosaic = images.some((image) =>
        image.annotation.shapes.some((shape) => shape.type === 'mosaic'),
      );
      if (value === 'masked' && masks < 1) {
        throw new AppError('SENSITIVE_STATE_INVALID', '请先在截图上添加马赛克/遮挡，再标记为“已打码”。');
      }
      if (value === 'none' && anyMosaic) {
        throw new AppError('SENSITIVE_STATE_INVALID', '步骤中存在打码区域，不能声明“无敏感信息”。');
      }
      if (step.sensitiveReview === value) return step;
      const now = this.now();
      // 已确认步骤修改自查结论后不再视为已确认，需要重新一键确认。
      const updated: Step = {
        ...step,
        sensitiveReview: value,
        workflowState: step.workflowState === 'confirmed' ? 'edited' : step.workflowState,
        confirmedAt: step.workflowState === 'confirmed' ? null : step.confirmedAt,
        updatedAt: now,
      };
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return updated;
    });
  }

  /** 批量应用 AI 成稿：教程标题/简介与所选步骤在同一事务内应用；任一项冲突整批回滚。 */
  applyDraftBatch(input: DeepDraftApplyInput): DeepDraftApplyResult {
    return this.steps.transaction(() => {
      const tutorial = this.tutorials.get(input.tutorialId);
      if (!tutorial || tutorial.deletedAt !== null) {
        throw new AppError('NOT_FOUND', '教程不存在或已移入回收站。');
      }
      if (!input.meta && input.steps.length === 0) {
        throw new AppError('VALIDATION_FAILED', '请至少选择一项要应用的 AI 建议。');
      }
      if (input.meta) {
        if (tutorial.title !== input.meta.baseTitle || tutorial.summary !== input.meta.baseSummary) {
          throw new AppError('DB_VERSION_CONFLICT', '教程标题或简介在你确认之前已被修改，请重新生成建议。', {
            field: 'tutorial',
            tutorialId: tutorial.id,
          });
        }
        const title = input.meta.title.trim();
        const summary = input.meta.summary.trim();
        if (!title) throw new AppError('VALIDATION_FAILED', '教程标题不能为空。');
        if (title.length > 80) throw new AppError('VALIDATION_FAILED', '教程标题不能超过 80 个字符。');
        if (summary.length > 300) throw new AppError('VALIDATION_FAILED', '教程简介不能超过 300 个字符。');
        const now = this.now();
        if (title !== tutorial.title) this.tutorials.rename(tutorial.id, title, now);
        if (summary !== tutorial.summary) this.tutorials.setSummary(tutorial.id, summary, now);
      }
      const seen = new Set<string>();
      const appliedStepIds: string[] = [];
      for (const item of input.steps) {
        if (seen.has(item.stepId)) {
          throw new AppError('VALIDATION_FAILED', '同一建议批次中包含重复步骤，请重新生成建议。');
        }
        seen.add(item.stepId);
        const step = this.requireStep(item.stepId);
        if (step.tutorialId !== tutorial.id) {
          throw new AppError('VALIDATION_FAILED', '建议中的步骤不属于当前教程。');
        }
        this.applyContent(item.stepId, item.baseRevision, {
          title: item.title,
          richTextJson: item.richTextJson,
        });
        appliedStepIds.push(item.stepId);
      }
      if (appliedStepIds.length > 0) this.tutorials.touch(tutorial.id, this.now());
      const updatedTutorial = this.tutorials.get(tutorial.id);
      if (!updatedTutorial) throw new AppError('NOT_FOUND', '教程不存在。');
      return {
        tutorialId: tutorial.id,
        tutorial: updatedTutorial,
        steps: this.steps.listActive(tutorial.id),
        appliedStepIds,
        metaApplied: Boolean(input.meta),
      };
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
      const images = effectiveImages(step).map((image) => ({ ...image }));
      const primary = images[0];
      let richText = step.richText;
      let plainText = step.plainText;
      let annotation: AnnotationJson = emptyAnnotation();
      const ratioChanged =
        primary !== undefined &&
        Math.abs(input.width / input.height - primary.width / primary.height) /
          (primary.width / primary.height) >
          0.05;
      if (ratioChanged) {
        richText = stripCommentMarks(step.richText);
        plainText = richTextToPlain(richText);
      } else if (primary) {
        annotation = {
          ...primary.annotation,
          image: { width: input.width, height: input.height },
        };
        if (annotation.shapes.length > 0 && input.width !== primary.width) {
          annotation = emptyAnnotation();
          richText = stripCommentMarks(step.richText);
          plainText = richTextToPlain(richText);
        }
      }
      const nextImages: StepImage[] = primary
        ? images.map((image, index) =>
            index === 0
              ? {
                  ...image,
                  kind: 'capture',
                  filePath: input.newScreenshotPath,
                  width: input.width,
                  height: input.height,
                  annotation,
                }
              : image,
          )
        : [
            {
              id: newId('img'),
              kind: 'capture',
              filePath: input.newScreenshotPath,
              width: input.width,
              height: input.height,
              sortOrder: 0,
              annotation,
              beforeFilePath: null,
              beforeWidth: null,
              beforeHeight: null,
              createdAt: now,
            },
          ];
      const updated: Step = syncStepImages(
        {
          ...step,
          richText,
          plainText,
          sensitiveReview: 'unchecked',
          workflowState: 'edited',
          aiState: step.aiState === 'generating' ? 'none' : step.aiState,
          confirmedAt: null,
          revision: step.revision + 1,
          updatedAt: now,
        },
        nextImages,
      );
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return updated;
    });
  }

  /** 手动为步骤追加一张图片（由渲染层选择文件、主进程校验并复制进教程资产目录后调用）。 */
  addImage(input: AddImageInput): Step {
    return this.steps.transaction(() => {
      const step = this.requireStep(input.stepId);
      this.requireRevision(step, input.baseRevision);
      const current = effectiveImages(step);
      if (current.length >= MAX_STEP_IMAGES) {
        throw new AppError('VALIDATION_FAILED', `每个步骤最多保留 ${MAX_STEP_IMAGES} 张图片。`);
      }
      if (!input.filePath.startsWith('tutorials/') || !input.filePath.endsWith('.png')) {
        throw new AppError('VALIDATION_FAILED', '新增图片必须是本应用教程资产目录中的 PNG 文件。');
      }
      if (input.width <= 0 || input.height <= 0) throw new AppError('VALIDATION_FAILED', '图片尺寸不合法。');
      if (current.some((image) => image.filePath === input.filePath)) {
        throw new AppError('VALIDATION_FAILED', '这张图片已经在该步骤中。');
      }
      const now = this.now();
      this.steps.archive(step, 'manual_edit', now);
      const next: StepImage[] = [
        ...current,
        {
          id: newId('img'),
          kind: 'added',
          filePath: input.filePath,
          width: input.width,
          height: input.height,
          sortOrder: current.length,
          annotation: emptyAnnotation(),
          beforeFilePath: null,
          beforeWidth: null,
          beforeHeight: null,
          createdAt: now,
        },
      ];
      const updated = syncStepImages(
        {
          ...step,
          sensitiveReview: 'unchecked',
          workflowState: 'edited',
          aiState: step.aiState === 'generating' ? 'none' : step.aiState,
          confirmedAt: null,
          revision: step.revision + 1,
          updatedAt: now,
        } as Step,
        next,
      );
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return updated;
    });
  }

  /** 删除步骤中的一张图片；允许删空（保存成功但确认/导出会被门禁阻断）。 */
  removeImage(stepId: string, baseRevision: number, imageId: string): Step {
    return this.steps.transaction(() => {
      const step = this.requireStep(stepId);
      this.requireRevision(step, baseRevision);
      const current = effectiveImages(step);
      if (!current.some((image) => image.id === imageId)) {
        throw new AppError('NOT_FOUND', '图片不存在或已被删除。');
      }
      const next = current.filter((image) => image.id !== imageId);
      const validCommentIds = new Set(allStepComments(next).map((c) => c.id));
      const pruned = pruneCommentMarks(step.richText, validCommentIds);
      const richText = validCommentIds.size < allStepComments(current).length ? pruned : step.richText;
      const now = this.now();
      this.steps.archive(step, 'manual_edit', now);
      const updated = syncStepImages(
        {
          ...step,
          richText,
          plainText: richTextToPlain(richText),
          sensitiveReview: 'unchecked',
          workflowState: 'edited',
          aiState: step.aiState === 'generating' ? 'none' : step.aiState,
          confirmedAt: null,
          revision: step.revision + 1,
          updatedAt: now,
        } as Step,
        next,
      );
      this.steps.update(updated);
      this.tutorials.touch(step.tutorialId, now);
      return updated;
    });
  }

  reorderImages(stepId: string, baseRevision: number, orderedIds: string[]): Step {
    return this.steps.transaction(() => {
      const step = this.requireStep(stepId);
      this.requireRevision(step, baseRevision);
      const current = effectiveImages(step);
      if (
        orderedIds.length !== current.length ||
        new Set(orderedIds).size !== orderedIds.length ||
        orderedIds.some((id) => !current.some((image) => image.id === id))
      ) {
        throw new AppError('VALIDATION_FAILED', '图片排序列表与当前图片不一致，请刷新后重试。');
      }
      const now = this.now();
      this.steps.archive(step, 'manual_edit', now);
      const next = orderedIds.map((id, index) => {
        const image = current.find((item) => item.id === id)!;
        return { ...image, sortOrder: index };
      });
      const updated = syncStepImages(
        {
          ...step,
          sensitiveReview: 'unchecked',
          workflowState: 'edited',
          aiState: step.aiState === 'generating' ? 'none' : step.aiState,
          confirmedAt: null,
          revision: step.revision + 1,
          updatedAt: now,
        } as Step,
        next,
      );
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
      const restoredImages: StepImage[] =
        rev.images && rev.images.length > 0
          ? rev.images.map((image) => ({ ...image }))
          : effectiveImages(step);
      // 回退恢复文字与图片快照；若历史版本引用不存在的批注，去掉这些失效 mark。
      const validIds = new Set(allStepComments(restoredImages).map((c) => c.id));
      const safeRich = pruneCommentMarks(rich, validIds);
      const now = this.now();
      this.steps.archive(step, 'restore', now);
      const updated: Step = syncStepImages(
        {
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
        },
        restoredImages,
      );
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
