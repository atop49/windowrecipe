import { ipcMain } from 'electron';
import { z } from 'zod';
import { AppError, toResult, type Result } from '../shared/errors';
import { HOTKEY_ACTIONS } from '../shared/constants';
import { IPC, type AppInfo, type RecordingPreferences } from '../shared/types';
import type { RecordingController } from './recording/controller';
import type { SampleService } from './services/sampleService';
import type { HotkeyService } from './services/hotkeyService';
import type { StepService } from './services/stepService';
import type { AiDraftService } from './services/ai/aiDraftService';
import type { AiSettingsService } from './services/ai/aiSettingsService';
import type { AiReviewService } from './services/ai/aiReview';
import { organizeApplyInputSchema, type AiOrganizeService } from './services/ai/aiOrganize';
import type { OverviewService } from './services/overviewService';
import type { AiRunRepository } from './db/aiRunRepository';
import type { ExportService } from './services/export/exportService';
import { PURGE_CONFIRMATION, TUTORIAL_ID_RE, type TutorialService } from './services/tutorialService';
import type {
  AiSettingsPatch,
  AiReviewInput,
  AiOrganizeInput,
  ExportStartInput,
  StepContentPatch,
  StepMergeInput,
  StepReplaceScreenshotInput,
} from '../shared/types';

export interface IpcDependencies {
  appInfo(): AppInfo;
  tutorials: TutorialService;
  samples: SampleService;
  recording: RecordingController;
  hotkeys: HotkeyService;
  steps: StepService;
  ai: AiDraftService;
  aiSettings: AiSettingsService;
  aiReview: AiReviewService;
  aiOrganize: AiOrganizeService;
  overview: OverviewService;
  aiRuns: AiRunRepository;
  export: ExportService;
  recordingPrefs: {
    get(): RecordingPreferences;
    update(patch: Partial<RecordingPreferences>): RecordingPreferences;
  };
  hud: {
    setExpanded(expanded: boolean): { expanded: boolean };
    moveBy(dx: number, dy: number): { x: number; y: number };
  };
}

const idSchema = z.string().regex(TUTORIAL_ID_RE, '教程编号格式不正确');
const titleSchema = z.string().min(1, '标题不能为空').max(80, '标题不能超过 80 个字符');
const summarySchema = z.string().max(300, '教程简介不能超过 300 个字符');
const recordingPrefsSchema = z
  .object({
    captureMode: z.enum(['detailed', 'brief']).optional(),
    captureBeforeFrame: z.boolean().optional(),
  })
  .strict();
const stepIdSchema = z.string().regex(/^stp_[a-z0-9]{12}$/, '步骤编号格式不正确');
const revisionSchema = z.number().int().min(1, '修订号不合法');
const stepPatchSchema = z
  .object({
    title: z.string().max(80).optional(),
    richTextJson: z.unknown().optional(),
    annotationJson: z.unknown().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.title !== undefined || value.richTextJson !== undefined || value.annotationJson !== undefined,
    {
      message: '至少提供一项要修改的内容',
    },
  );
const sensitiveSchema = z.enum(['unchecked', 'none', 'masked']);
const mergeInputSchema = z
  .object({
    tutorialId: z.string().regex(TUTORIAL_ID_RE),
    primaryId: stepIdSchema,
    secondaryId: stepIdSchema,
    basePrimary: revisionSchema,
    baseSecondary: revisionSchema,
  })
  .strict();
const splitInputSchema = z
  .object({
    tutorialId: z.string().regex(TUTORIAL_ID_RE),
    stepId: stepIdSchema,
    baseRevision: revisionSchema,
    splitAt: z.number().int().min(0).max(50_000),
  })
  .strict();
const replaceScreenshotSchema = z
  .object({
    stepId: stepIdSchema,
    baseRevision: revisionSchema,
    newScreenshotPath: z.string().min(1).max(400),
    width: z.number().int().positive().max(100_000),
    height: z.number().int().positive().max(100_000),
  })
  .strict();
const reorderSchema = z
  .object({
    tutorialId: z.string().regex(TUTORIAL_ID_RE),
    orderedIds: z.array(stepIdSchema).max(1000),
  })
  .strict();
const aiSettingsPatchSchema = z
  .object({
    baseUrl: z.string().max(500).optional(),
    model: z.string().max(100).optional(),
    enabled: z.boolean().optional(),
    autoDraft: z.boolean().optional(),
    sendWindowTitle: z.boolean().optional(),
    apiKey: z.string().max(500).optional(),
    clearKey: z.boolean().optional(),
    visionBaseUrl: z.string().max(500).optional(),
    visionModel: z.string().max(100).optional(),
    visionApiKey: z.string().max(500).optional(),
    clearVisionKey: z.boolean().optional(),
    visionEnabled: z.boolean().optional(),
  })
  .strict();

const aiReviewInputSchema = z
  .object({
    tutorialId: z.string().regex(TUTORIAL_ID_RE),
    scope: z.enum(['tutorial', 'step']),
    stepId: stepIdSchema.optional(),
    allowScreenshots: z.boolean().optional(),
  })
  .strict();
const aiRunsListSchema = z
  .object({ tutorialId: z.string().regex(TUTORIAL_ID_RE).optional() })
  .strict()
  .optional();
const exportFormatSchema = z.enum(['pdf', 'html', 'md']);
const exportStartSchema = z
  .object({
    tutorialId: z.string().regex(TUTORIAL_ID_RE),
    format: exportFormatSchema,
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    acceptedDegradations: z
      .array(z.enum(['MD-COLOR', 'MD-HIGHLIGHT', 'MD-COMMENT']))
      .max(3)
      .optional(),
  })
  .strict();
const exportJobIdSchema = z.string().regex(/^exp_[a-z0-9]{12}$/, '导出记录编号格式不正确');

const listInputSchema = z
  .object({
    query: z.string().max(100).optional(),
    filter: z.enum(['all', 'draft', 'exported']).optional(),
    view: z.enum(['library', 'trash']).optional(),
  })
  .strict()
  .optional();

const manualStepInputSchema = z
  .object({
    title: z.string().max(80).optional(),
  })
  .strict()
  .optional();

const hotkeyRegisterSchema = z
  .object({
    action: z.enum(['start', 'stop', 'pause']),
    accelerator: z.string().min(1).max(80),
  })
  .strict();

function parseWith<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new AppError('VALIDATION_FAILED', `${label}不合法：${first?.message ?? '参数错误'}`, {
      field: first?.path.join('.') ?? '',
    });
  }
  return parsed.data;
}

/**
 * 所有 renderer → main 的调用都在这里注册并统一包装成 Result<T>：
 * 参数先用 zod 校验，业务代码只抛 AppError，未知异常在 toResult 中脱敏为 INTERNAL_ERROR。
 */
export function registerIpc(deps: IpcDependencies): void {
  const handle = <T>(channel: string, handler: (...args: unknown[]) => Promise<T> | T): void => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (_event, ...args: unknown[]): Promise<Result<T>> =>
      toResult(() => handler(...args)),
    );
  };

  handle(IPC.appInfo, () => deps.appInfo());

  handle(IPC.tutorialsList, (input) => {
    const parsed = parseWith(listInputSchema, input, '查询条件');
    return deps.tutorials.list(parsed ?? {});
  });
  handle(IPC.tutorialsGet, (id) => deps.tutorials.get(parseWith(idSchema, id, '教程编号')));
  handle(IPC.tutorialsRename, (id, title) =>
    deps.tutorials.rename(parseWith(idSchema, id, '教程编号'), parseWith(titleSchema, title, '教程标题')),
  );
  handle(IPC.tutorialsUpdateSummary, (id, summary) =>
    deps.tutorials.updateSummary(
      parseWith(idSchema, id, '教程编号'),
      parseWith(summarySchema, summary, '教程简介'),
    ),
  );
  handle(IPC.tutorialSoftDelete, (id) => deps.tutorials.softDelete(parseWith(idSchema, id, '教程编号')));
  handle(IPC.tutorialRestore, (id) => deps.tutorials.restore(parseWith(idSchema, id, '教程编号')));
  handle(IPC.tutorialPurge, (id, confirmation) => {
    const confirm =
      typeof confirmation === 'string' && confirmation === PURGE_CONFIRMATION ? confirmation : '';
    return deps.tutorials.purge(parseWith(idSchema, id, '教程编号'), confirm);
  });

  handle(IPC.samplesList, () => deps.samples.list());
  handle(IPC.samplesLoad, () => deps.samples.loadAll());

  handle(IPC.recordingState, () => deps.recording.getState());
  handle(IPC.recordingStart, () => deps.recording.start());
  handle(IPC.recordingPause, () => deps.recording.pause());
  handle(IPC.recordingResume, () => deps.recording.resume());
  handle(IPC.recordingStop, () => deps.recording.stop());
  handle(IPC.recordingManualStep, (input) => {
    const parsed = parseWith(manualStepInputSchema, input, '手动补步参数');
    const title = parsed?.title?.trim();
    return deps.recording.addManualStep(title ? { title } : {});
  });
  handle(IPC.recordingPreferences, () => deps.recordingPrefs.get());
  handle(IPC.recordingUpdatePreferences, (patch) => {
    const parsed = parseWith(recordingPrefsSchema, patch, '录制选项');
    return deps.recordingPrefs.update(parsed);
  });
  handle(IPC.hudSetExpanded, (expanded) => {
    const parsed = parseWith(z.boolean(), expanded, '悬浮窗状态');
    return deps.hud.setExpanded(parsed);
  });
  handle(IPC.hudMoveBy, (delta) => {
    const parsed = parseWith(
      z.object({
        dx: z.number().finite().min(-20000).max(20000),
        dy: z.number().finite().min(-20000).max(20000),
      }),
      delta,
      '悬浮窗移动',
    );
    return deps.hud.moveBy(parsed.dx, parsed.dy);
  });

  handle(IPC.hotkeysGet, () => deps.hotkeys.getView());
  handle(IPC.hotkeysTryRegister, (action, accelerator) => {
    const parsed = parseWith(hotkeyRegisterSchema, { action, accelerator }, '快捷键设置');
    return deps.hotkeys.tryRegister(parsed.action as (typeof HOTKEY_ACTIONS)[number], parsed.accelerator);
  });
  handle(IPC.hotkeysRetry, () => deps.hotkeys.retry());

  // ---------- 步骤编辑 / 状态机 / 敏感自查 ----------
  handle(IPC.stepUpdate, (id, baseRevision, patch) =>
    deps.steps.updateContent(
      parseWith(stepIdSchema, id, '步骤编号'),
      parseWith(revisionSchema, baseRevision, '修订号'),
      parseWith(stepPatchSchema, patch, '步骤修改') as StepContentPatch,
    ),
  );
  handle(IPC.stepConfirm, (id, baseRevision) =>
    deps.steps.confirm(
      parseWith(stepIdSchema, id, '步骤编号'),
      parseWith(revisionSchema, baseRevision, '修订号'),
    ),
  );
  handle(IPC.stepSetSensitive, (id, baseRevision, value) =>
    deps.steps.setSensitive(
      parseWith(stepIdSchema, id, '步骤编号'),
      parseWith(revisionSchema, baseRevision, '修订号'),
      parseWith(sensitiveSchema, value, '敏感自查状态'),
    ),
  );
  handle(IPC.stepReorder, (tutorialId, orderedIds) => {
    const parsed = parseWith(reorderSchema, { tutorialId, orderedIds }, '步骤排序');
    return deps.steps.reorder(parsed.tutorialId, parsed.orderedIds);
  });
  handle(IPC.stepMerge, (input) =>
    deps.steps.merge(parseWith(mergeInputSchema, input, '合并参数') as StepMergeInput),
  );
  handle(IPC.stepSplit, (input) => {
    const parsed = parseWith(splitInputSchema, input, '拆分参数');
    return deps.steps.split(parsed);
  });
  handle(IPC.stepDelete, (id, baseRevision) =>
    deps.steps.deleteStep(
      parseWith(stepIdSchema, id, '步骤编号'),
      parseWith(revisionSchema, baseRevision, '修订号'),
    ),
  );
  handle(IPC.stepRestoreDeleted, (id) => deps.steps.restoreDeleted(parseWith(stepIdSchema, id, '步骤编号')));
  handle(IPC.stepListRevisions, (stepId) =>
    deps.steps.listRevisions(parseWith(stepIdSchema, stepId, '步骤编号')),
  );
  handle(IPC.stepRollback, (id, revisionId, baseRevision) =>
    deps.steps.rollback(
      parseWith(stepIdSchema, id, '步骤编号'),
      parseWith(z.string().regex(/^rev_[a-z0-9]{12}$/, '版本编号格式不正确'), revisionId, '版本编号'),
      parseWith(revisionSchema, baseRevision, '修订号'),
    ),
  );
  handle(IPC.stepReplaceScreenshot, (input) =>
    deps.steps.replaceScreenshot(
      parseWith(replaceScreenshotSchema, input, '替换截图参数') as StepReplaceScreenshotInput,
    ),
  );
  handle(IPC.stepRegenerate, (id, baseRevision) =>
    deps.ai.regenerateStep(
      parseWith(stepIdSchema, id, '步骤编号'),
      parseWith(revisionSchema, baseRevision, '修订号'),
    ),
  );

  // ---------- AI 设置 / 生成 / 运行记录 ----------
  handle(IPC.aiSettingsGet, () => deps.aiSettings.getView());
  handle(IPC.aiSettingsUpdate, (patch) =>
    deps.aiSettings.update(parseWith(aiSettingsPatchSchema, patch, 'AI 设置') as AiSettingsPatch),
  );
  handle(IPC.aiTestConnection, () => deps.aiSettings.testConnection());
  handle(IPC.aiTestVisionConnection, () => deps.aiSettings.testVisionConnection());
  handle(IPC.aiReview, (input) =>
    deps.aiReview.review(parseWith(aiReviewInputSchema, input, 'AI 检查参数') as AiReviewInput),
  );
  handle(IPC.aiOrganize, (input) =>
    deps.aiOrganize.organize({
      tutorialId: parseWith(idSchema, (input as AiOrganizeInput | undefined)?.tutorialId, '教程编号'),
    }),
  );
  handle(IPC.aiOrganizeApply, (input) => {
    const parsed = parseWith(organizeApplyInputSchema, input, '整理建议参数');
    return deps.aiOrganize.applyOrganize({
      ...parsed,
      tutorialId: parseWith(idSchema, parsed.tutorialId, '教程编号'),
    });
  });
  handle(IPC.aiGenerateDraft, (tutorialId) =>
    deps.ai.startManualDraft(parseWith(idSchema, tutorialId, '教程编号')),
  );
  handle(IPC.aiCancel, (tutorialId) => deps.ai.cancel(parseWith(idSchema, tutorialId, '教程编号')));
  handle(IPC.aiJobState, (tutorialId) => deps.ai.getProgress(parseWith(idSchema, tutorialId, '教程编号')));
  handle(IPC.aiRunsList, (input) => {
    const parsed = parseWith(aiRunsListSchema, input, '查询条件');
    return deps.aiRuns.listRecent(parsed?.tutorialId);
  });

  // ---------- 导出预检 / 任务 ----------
  handle(IPC.exportPrecheck, (tutorialId, format) =>
    deps.export.precheck(
      parseWith(idSchema, tutorialId, '教程编号'),
      parseWith(exportFormatSchema, format, '导出格式'),
    ),
  );
  handle(IPC.exportStart, (input) =>
    deps.export.start(parseWith(exportStartSchema, input, '导出参数') as ExportStartInput),
  );
  handle(IPC.exportCancel, (jobId) =>
    deps.export.cancel(parseWith(exportJobIdSchema, jobId, '导出记录编号')),
  );
  handle(IPC.exportHistory, (tutorialId) => {
    if (tutorialId === undefined || tutorialId === null) return deps.export.history();
    return deps.export.history(parseWith(idSchema, tutorialId, '教程编号'));
  });
  handle(IPC.exportLocateFile, (jobId) => {
    deps.export.locateFile(parseWith(exportJobIdSchema, jobId, '导出记录编号'));
    return { located: true as const };
  });
  handle(IPC.overviewGet, () => deps.overview.get());
}

/** 供 main 进程清理 handler（测试或热重载时使用）。 */
export function unregisterIpc(): void {
  for (const channel of Object.values(IPC)) {
    if (channel.endsWith('Event')) continue;
    ipcMain.removeHandler(channel);
  }
}
