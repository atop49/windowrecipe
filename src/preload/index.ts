import { contextBridge, ipcRenderer } from 'electron';
import {
  IPC,
  type ActionErrorPayload,
  type AiJobProgress,
  type AiOrganizeApplyInput,
  type AiOrganizeApplyResult,
  type AiOrganizeBatchApplyInput,
  type AiOrganizeBatchApplyResult,
  type AiOrganizeInput,
  type AiOrganizeResult,
  type AiReviewInput,
  type AiReviewResult,
  type AiRunRecord,
  type AiSettingsPatch,
  type AiSettingsView,
  type AppInfo,
  type BakeRequest,
  type BakeResponse,
  type DeepDraftSuggestion,
  type DeepDraftApplyInput,
  type DeepDraftApplyResult,
  type ExportFormat,
  type ExportJobView,
  type ExportProgress,
  type ExportStartInput,
  type HotkeysView,
  type OverviewData,
  type PrecheckResult,
  type RecordingPreferences,
  type RecordingState,
  type Result,
  type StepContentPatch,
  type StepMergeInput,
  type StepReplaceScreenshotInput,
  type StepRevisionView,
  type StepSplitInput,
  type TutorialDetail,
  type TutorialListInput,
  type TutorialSummary,
  type WindowRecipeApi,
} from '../shared/types';
import type { HotkeyAction } from '../shared/constants';
import type { Step } from '../shared/schemas/step';
import type { SensitiveReview } from '../shared/types';
import type { SampleLoadResult, SampleMeta } from '../shared/schemas/tutorial';
import type { Tutorial } from '../shared/schemas/tutorial';

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: unknown, payload: T): void => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

function assetUrl(relativePath: string | null): string | null {
  if (!relativePath) return null;
  const encoded = relativePath
    .split('/')
    .filter((part) => part.length > 0)
    .map((part) => encodeURIComponent(part))
    .join('/');
  return `wr-asset://assets/${encoded}`;
}

/** 渲染层唯一可以触达主进程的接口；不暴露 ipcRenderer、Node 或文件系统。 */
const api: WindowRecipeApi = {
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo) as Promise<Result<AppInfo>>,
    onActionError: (callback) => subscribe<ActionErrorPayload>(IPC.appActionError, callback),
  },
  tutorials: {
    list: (input?: TutorialListInput) =>
      ipcRenderer.invoke(IPC.tutorialsList, input) as Promise<Result<TutorialSummary[]>>,
    get: (id: string) => ipcRenderer.invoke(IPC.tutorialsGet, id) as Promise<Result<TutorialDetail>>,
    rename: (id: string, title: string) =>
      ipcRenderer.invoke(IPC.tutorialsRename, id, title) as Promise<Result<Tutorial>>,
    updateSummary: (id: string, summary: string) =>
      ipcRenderer.invoke(IPC.tutorialsUpdateSummary, id, summary) as Promise<Result<Tutorial>>,
    softDelete: (id: string) =>
      ipcRenderer.invoke(IPC.tutorialSoftDelete, id) as Promise<Result<{ deleted: true }>>,
    restore: (id: string) => ipcRenderer.invoke(IPC.tutorialRestore, id) as Promise<Result<Tutorial>>,
    purge: (id: string, confirmation: string) =>
      ipcRenderer.invoke(IPC.tutorialPurge, id, confirmation) as Promise<Result<{ purged: true }>>,
  },
  samples: {
    list: () => ipcRenderer.invoke(IPC.samplesList) as Promise<Result<SampleMeta[]>>,
    load: () => ipcRenderer.invoke(IPC.samplesLoad) as Promise<Result<SampleLoadResult>>,
  },
  recording: {
    state: () => ipcRenderer.invoke(IPC.recordingState) as Promise<Result<RecordingState>>,
    start: () => ipcRenderer.invoke(IPC.recordingStart) as Promise<Result<RecordingState>>,
    pause: () => ipcRenderer.invoke(IPC.recordingPause) as Promise<Result<RecordingState>>,
    resume: () => ipcRenderer.invoke(IPC.recordingResume) as Promise<Result<RecordingState>>,
    stop: () => ipcRenderer.invoke(IPC.recordingStop) as Promise<Result<RecordingState>>,
    addManualStep: (input: { title?: string }) =>
      ipcRenderer.invoke(IPC.recordingManualStep, input) as Promise<Result<Step>>,
    preferences: () => ipcRenderer.invoke(IPC.recordingPreferences) as Promise<Result<RecordingPreferences>>,
    updatePreferences: (patch: Partial<RecordingPreferences>) =>
      ipcRenderer.invoke(IPC.recordingUpdatePreferences, patch) as Promise<Result<RecordingPreferences>>,
    onStateChange: (callback) => subscribe<RecordingState>(IPC.recordingStateEvent, callback),
  },
  hud: {
    setExpanded: (expanded: boolean) =>
      ipcRenderer.invoke(IPC.hudSetExpanded, expanded) as Promise<Result<{ expanded: boolean }>>,
    moveBy: (dx: number, dy: number) =>
      ipcRenderer.invoke(IPC.hudMoveBy, { dx, dy }) as Promise<Result<{ x: number; y: number }>>,
  },
  hotkeys: {
    get: () => ipcRenderer.invoke(IPC.hotkeysGet) as Promise<Result<HotkeysView>>,
    tryRegister: (action: HotkeyAction, accelerator: string) =>
      ipcRenderer.invoke(IPC.hotkeysTryRegister, action, accelerator) as Promise<Result<HotkeysView>>,
    retry: () => ipcRenderer.invoke(IPC.hotkeysRetry) as Promise<Result<HotkeysView>>,
    onStateChange: (callback) => subscribe<HotkeysView>(IPC.hotkeysStateEvent, callback),
  },
  steps: {
    update: (id: string, baseRevision: number, patch: StepContentPatch) =>
      ipcRenderer.invoke(IPC.stepUpdate, id, baseRevision, patch) as Promise<Result<Step>>,
    confirm: (id: string, baseRevision: number) =>
      ipcRenderer.invoke(IPC.stepConfirm, id, baseRevision) as Promise<Result<Step>>,
    confirmWithReview: (id: string, baseRevision: number) =>
      ipcRenderer.invoke(IPC.stepConfirmWithReview, id, baseRevision) as Promise<Result<Step>>,
    setSensitive: (id: string, baseRevision: number, value: SensitiveReview) =>
      ipcRenderer.invoke(IPC.stepSetSensitive, id, baseRevision, value) as Promise<Result<Step>>,
    reorder: (tutorialId: string, orderedIds: string[]) =>
      ipcRenderer.invoke(IPC.stepReorder, tutorialId, orderedIds) as Promise<Result<Step[]>>,
    merge: (input: StepMergeInput) => ipcRenderer.invoke(IPC.stepMerge, input) as Promise<Result<Step[]>>,
    split: (input: StepSplitInput) => ipcRenderer.invoke(IPC.stepSplit, input) as Promise<Result<Step[]>>,
    delete: (id: string, baseRevision: number) =>
      ipcRenderer.invoke(IPC.stepDelete, id, baseRevision) as Promise<Result<Step[]>>,
    restoreDeleted: (id: string) => ipcRenderer.invoke(IPC.stepRestoreDeleted, id) as Promise<Result<Step[]>>,
    listRevisions: (stepId: string) =>
      ipcRenderer.invoke(IPC.stepListRevisions, stepId) as Promise<Result<StepRevisionView[]>>,
    rollback: (id: string, revisionId: string, baseRevision: number) =>
      ipcRenderer.invoke(IPC.stepRollback, id, revisionId, baseRevision) as Promise<Result<Step>>,
    replaceScreenshot: (input: StepReplaceScreenshotInput) =>
      ipcRenderer.invoke(IPC.stepReplaceScreenshot, input) as Promise<Result<Step>>,
    addImage: (stepId: string, baseRevision: number, dataUrl: string) =>
      ipcRenderer.invoke(IPC.stepAddImage, stepId, baseRevision, dataUrl) as Promise<Result<Step>>,
    removeImage: (stepId: string, baseRevision: number, imageId: string) =>
      ipcRenderer.invoke(IPC.stepRemoveImage, stepId, baseRevision, imageId) as Promise<Result<Step>>,
    reorderImages: (stepId: string, baseRevision: number, orderedIds: string[]) =>
      ipcRenderer.invoke(IPC.stepReorderImages, stepId, baseRevision, orderedIds) as Promise<Result<Step>>,
    regenerate: (id: string, baseRevision: number) =>
      ipcRenderer.invoke(IPC.stepRegenerate, id, baseRevision) as Promise<Result<Step>>,
  },
  ai: {
    settings: () => ipcRenderer.invoke(IPC.aiSettingsGet) as Promise<Result<AiSettingsView>>,
    updateSettings: (patch: AiSettingsPatch) =>
      ipcRenderer.invoke(IPC.aiSettingsUpdate, patch) as Promise<Result<AiSettingsView>>,
    testConnection: () => ipcRenderer.invoke(IPC.aiTestConnection) as Promise<Result<AiSettingsView>>,
    testVisionConnection: () =>
      ipcRenderer.invoke(IPC.aiTestVisionConnection) as Promise<Result<AiSettingsView>>,
    review: (input: AiReviewInput) =>
      ipcRenderer.invoke(IPC.aiReview, input) as Promise<Result<AiReviewResult>>,
    organize: (input: AiOrganizeInput) =>
      ipcRenderer.invoke(IPC.aiOrganize, input) as Promise<Result<AiOrganizeResult>>,
    deepDraft: (input) => ipcRenderer.invoke(IPC.aiDeepDraft, input) as Promise<Result<DeepDraftSuggestion>>,
    applyDeepDraft: (input: DeepDraftApplyInput) =>
      ipcRenderer.invoke(IPC.aiDeepDraftApply, input) as Promise<Result<DeepDraftApplyResult>>,
    applyOrganize: (input: AiOrganizeApplyInput) =>
      ipcRenderer.invoke(IPC.aiOrganizeApply, input) as Promise<Result<AiOrganizeApplyResult>>,
    applyOrganizeBatch: (input: AiOrganizeBatchApplyInput) =>
      ipcRenderer.invoke(IPC.aiOrganizeApplyBatch, input) as Promise<Result<AiOrganizeBatchApplyResult>>,
    generateDraft: (tutorialId: string) =>
      ipcRenderer.invoke(IPC.aiGenerateDraft, tutorialId) as Promise<Result<AiJobProgress>>,
    cancel: (tutorialId: string) =>
      ipcRenderer.invoke(IPC.aiCancel, tutorialId) as Promise<Result<AiJobProgress | null>>,
    jobState: (tutorialId: string) =>
      ipcRenderer.invoke(IPC.aiJobState, tutorialId) as Promise<Result<AiJobProgress | null>>,
    runs: (tutorialId?: string) =>
      ipcRenderer.invoke(IPC.aiRunsList, tutorialId ? { tutorialId } : undefined) as Promise<
        Result<AiRunRecord[]>
      >,
    onProgress: (callback) => subscribe<AiJobProgress>(IPC.aiProgressEvent, callback),
  },
  overview: {
    get: () => ipcRenderer.invoke(IPC.overviewGet) as Promise<Result<OverviewData>>,
  },
  export: {
    precheck: (tutorialId: string, format: ExportFormat) =>
      ipcRenderer.invoke(IPC.exportPrecheck, tutorialId, format) as Promise<Result<PrecheckResult>>,
    start: (input: ExportStartInput) =>
      ipcRenderer.invoke(IPC.exportStart, input) as Promise<Result<ExportJobView>>,
    cancel: (jobId: string) => ipcRenderer.invoke(IPC.exportCancel, jobId) as Promise<Result<ExportJobView>>,
    history: (tutorialId?: string) =>
      ipcRenderer.invoke(IPC.exportHistory, tutorialId) as Promise<Result<ExportJobView[]>>,
    locateFile: (jobId: string) =>
      ipcRenderer.invoke(IPC.exportLocateFile, jobId) as Promise<Result<{ located: true }>>,
    onProgress: (callback) => subscribe<ExportProgress>(IPC.exportProgressEvent, callback),
  },
  bake: {
    onRequest: (callback) => subscribe<BakeRequest>(IPC.bakeRequest, callback),
    ready: () => ipcRenderer.send(IPC.bakeReady),
    respond: (response: BakeResponse) => ipcRenderer.send(IPC.bakeResponse, response),
  },
  assets: {
    toUrl: assetUrl,
  },
};

contextBridge.exposeInMainWorld('windowRecipe', api);
