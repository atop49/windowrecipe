import type { HotkeyAction, RecordingStatus } from './constants';
import type {
  Tutorial,
  TutorialDetail,
  TutorialFilter,
  TutorialSummary,
  TutorialView,
  SampleMeta,
  SampleLoadResult,
} from './schemas/tutorial';
import type { Step, ActionType, WorkflowState, AiState, TextSource, SensitiveReview } from './schemas/step';
import type { RichTextDoc, RichTextMark, RichTextNode, RichTextParagraph } from './schemas/richText';
import type { AnnotationJson, AnnotationShape, AnnotationComment, MosaicShape } from './schemas/annotation';
import type { StepContext, WindowInfo } from './schemas/context';
import type { ErrorCode, ErrorPayload, Result } from './errors';

export type {
  HotkeyAction,
  RecordingStatus,
  Tutorial,
  TutorialDetail,
  TutorialFilter,
  TutorialSummary,
  TutorialView,
  SampleMeta,
  SampleLoadResult,
  Step,
  ActionType,
  WorkflowState,
  AiState,
  TextSource,
  SensitiveReview,
  RichTextDoc,
  RichTextMark,
  RichTextNode,
  RichTextParagraph,
  AnnotationJson,
  AnnotationShape,
  AnnotationComment,
  MosaicShape,
  StepContext,
  WindowInfo,
  ErrorCode,
  ErrorPayload,
  Result,
};

export interface RecordingState {
  status: RecordingStatus;
  sessionId: string | null;
  tutorialId: string | null;
  elapsedMs: number;
  stepCount: number;
  manualMode: boolean;
  warning: string | null;
  /** 刚刚停止并完成写入的教程：渲染层据此跳转到编辑器。 */
  lastFinishedTutorialId: string | null;
}

export type CaptureMode = 'detailed' | 'brief';

export interface RecordingPreferences {
  /** detailed：详解（含右键、拖拽、滚动、独立按键、独立窗口切换）；brief：精简（左键、输入、快捷键、手动补步）。 */
  captureMode: CaptureMode;
  /** 是否为每次操作保留“操作前”一帧（默认开启，可在编辑器中切换查看）。 */
  captureBeforeFrame: boolean;
}

export function defaultRecordingPreferences(): RecordingPreferences {
  return { captureMode: 'detailed', captureBeforeFrame: true };
}

export interface HotkeyStatus {
  action: HotkeyAction;
  label: string;
  accelerator: string;
  registered: boolean;
}

export interface HotkeysView {
  items: HotkeyStatus[];
  defaultAccelerators: Record<HotkeyAction, string>;
}

export interface AiSettingsView {
  /** 本版本是否已内置可用的 AI 中转配置（无需用户填写 Key 或地址）。 */
  ready: boolean;
  serviceName: string;
  /** 内置服务不可用时的原因说明；可用时为 null。 */
  reason: string | null;
  baseUrl: string;
  model: string;
  enabled: boolean;
  autoDraft: boolean;
  sendWindowTitle: boolean;
  hasKey: boolean;
  keyAvailable: boolean;
  lastTest: { ok: boolean; message: string; at: number } | null;
  visionBaseUrl: string;
  visionModel: string;
  visionEnabled: boolean;
  hasVisionKey: boolean;
  visionKeyAvailable: boolean;
  visionLastTest: { ok: boolean; message: string; at: number } | null;
}

export interface AiSettingsPatch {
  enabled?: boolean;
  autoDraft?: boolean;
  sendWindowTitle?: boolean;
  visionEnabled?: boolean;
}

export type AiReviewScope = 'tutorial' | 'step';
export type AiReviewSeverity = 'high' | 'medium' | 'low';
export type AiReviewCategory = 'fact' | 'completeness' | 'image_text' | 'readability';
/** text=正文明确写出；image=截图中可见；inference=模型推测，需人工核对。 */
export type AiReviewEvidenceType = 'text' | 'image' | 'inference';

export interface AiReviewFinding {
  id: string;
  stepId: string | null;
  category: AiReviewCategory;
  severity: AiReviewSeverity;
  evidenceType: AiReviewEvidenceType;
  summary: string;
  suggestion: string;
  excerpt: string | null;
}

export type AiReviewCoverageStatus = 'checked' | 'skipped' | 'failed' | 'partial';

export interface AiReviewCoverageItem {
  status: AiReviewCoverageStatus;
  message: string;
}

export interface AiReviewCoverage {
  fact: AiReviewCoverageItem;
  completeness: AiReviewCoverageItem;
  readability: AiReviewCoverageItem;
  imageText: AiReviewCoverageItem;
}

export interface AiReviewResult {
  tutorialId: string;
  scope: AiReviewScope;
  stepId: string | null;
  coveredStepIds: string[];
  model: string | null;
  visionModel: string | null;
  coverage: AiReviewCoverage;
  findings: AiReviewFinding[];
  checkedAt: number;
}

export interface AiReviewInput {
  tutorialId: string;
  scope: AiReviewScope;
  stepId?: string;
  /** 每次视觉检查必须显式授权发送当前范围的截图；false/缺省时不发送任何图片。 */
  allowScreenshots?: boolean;
}

export type AiOrganizeConfidence = 'high' | 'medium' | 'low';

interface AiOrganizeSuggestionBase {
  id: string;
  reason: string;
  confidence: AiOrganizeConfidence;
}

export interface AiMergeSuggestion extends AiOrganizeSuggestionBase {
  kind: 'merge';
  stepIds: [string, string];
  title: string;
  description: string;
}

export interface AiSplitSuggestion extends AiOrganizeSuggestionBase {
  kind: 'split';
  stepId: string;
  firstTitle: string;
  firstDescription: string;
  secondTitle: string;
  secondDescription: string;
}

export interface AiCompleteSuggestion extends AiOrganizeSuggestionBase {
  kind: 'complete';
  title: string;
  description: string;
}

export type AiOrganizeSuggestion = AiMergeSuggestion | AiSplitSuggestion | AiCompleteSuggestion;

export interface AiOrganizeInput {
  tutorialId: string;
}

export interface AiOrganizeResult {
  tutorialId: string;
  model: string;
  suggestions: AiOrganizeSuggestion[];
  /** 生成建议时各步骤的 revision 快照；应用时必须仍一致，避免覆盖人工编辑。 */
  baseRevisions: Record<string, number>;
  generatedAt: number;
}

export interface AiOrganizeApplyInput {
  tutorialId: string;
  suggestion: AiOrganizeSuggestion;
  baseRevisions: Record<string, number>;
}

export interface AiOrganizeApplyResult {
  tutorialId: string;
  steps: Step[];
  tutorial: Tutorial;
  appliedKind: AiOrganizeSuggestion['kind'];
}

export interface AiOrganizeBatchApplyInput {
  tutorialId: string;
  suggestions: AiOrganizeSuggestion[];
  baseRevisions: Record<string, number>;
}

export interface AiOrganizeBatchApplyResult {
  tutorialId: string;
  steps: Step[];
  tutorial: Tutorial;
  appliedCount: number;
}

export interface OverviewTutorialStats {
  total: number;
  trashed: number;
  steps: number;
  confirmed: number;
  draft: number;
  edited: number;
  sensitiveUnchecked: number;
  missingScreenshots: number;
  /** 所有有效步骤均已确认、敏感自查完成且截图存在可读的教程数（与导出预检口径一致）。 */
  ready: number;
}

export interface OverviewAiStats {
  total: number;
  completed: number;
  failed: number;
  cancelled: number;
  running: number;
  review: number;
  organize: number;
  /** completed / (completed + failed + cancelled)；没有已结束任务时为 null。 */
  successRate: number | null;
  avgLatencyMs: number | null;
}

export interface OverviewExportStats {
  total: number;
  completed: number;
  failed: number;
  cancelled: number;
  pdf: number;
  html: number;
  md: number;
}

export interface OverviewData {
  generatedAt: number;
  tutorials: OverviewTutorialStats;
  ai: OverviewAiStats;
  exports: OverviewExportStats;
  recentRuns: AiRunRecord[];
}

export interface AiRunRecord {
  id: string;
  tutorialId: string;
  kind: 'draft' | 'cover' | 'review' | 'organize' | 'deep_draft';
  provider: string;
  model: string;
  promptVersion: string;
  requestedSteps: number;
  succeededSteps: number;
  fallbackSteps: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  latencyMs: number | null;
  errorCode: string | null;
  createdAt: number;
  finishedAt: number | null;
}

export type AiJobPhase = 'draft' | 'cover' | 'regenerate';
export type AiJobStatus = 'running' | 'completed' | 'fallback' | 'cancelled' | 'failed';

export interface AiJobProgress {
  tutorialId: string;
  jobId: string | null;
  phase: AiJobPhase;
  status: AiJobStatus;
  total: number;
  done: number;
  succeeded: number;
  fallback: number;
  message: string | null;
  updatedAt: number;
}

export interface StepContentPatch {
  title?: string;
  richTextJson?: RichTextDoc;
  annotationJson?: AnnotationJson;
  imageId?: string;
}

export interface StepMergeInput {
  tutorialId: string;
  primaryId: string;
  secondaryId: string;
  basePrimary: number;
  baseSecondary: number;
}

export interface StepSplitInput {
  tutorialId: string;
  stepId: string;
  baseRevision: number;
  splitAt: number;
}

export interface StepReplaceScreenshotInput {
  stepId: string;
  baseRevision: number;
  newScreenshotPath: string;
  width: number;
  height: number;
}

export interface StepRevisionView {
  id: string;
  stepId: string;
  revisionNo: number;
  title: string;
  richText: RichTextDoc;
  plainText: string;
  aiState: AiState;
  textSource: TextSource;
  reason: string;
  workflowState: WorkflowState | null;
  createdAt: number;
}

export type ExportFormat = 'pdf' | 'html' | 'md';
export type ExportJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
export type PrecheckSeverity = 'block' | 'warn' | 'info';

/** 预检只依赖这一份最小步骤投影；渲染层不会自行计算，导出时由主进程重新读取数据库。 */
export interface PrecheckStepInput {
  id: string;
  orderIndex: number;
  revision: number;
  workflowState: WorkflowState;
  sensitiveReview: SensitiveReview;
  textSource: TextSource;
  aiState: AiState;
  title: string;
  plainText: string;
  richText: RichTextDoc;
  annotation: AnnotationJson;
  screenshotPath: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  /** 多图步骤的全部图片；省略时回退到上面的 legacy 单图字段。 */
  images?: { id: string; filePath: string; width: number; height: number; annotation: AnnotationJson }[];
}

export interface ScreenshotInfo {
  exists: boolean;
  readable: boolean;
  width: number | null;
  height: number | null;
  bytes: number;
  sha256: string | null;
}

export interface PrecheckInput {
  tutorial: Pick<
    Tutorial,
    'id' | 'title' | 'summary' | 'titleSource' | 'summarySource' | 'deletedAt' | 'updatedAt'
  > | null;
  steps: PrecheckStepInput[];
  screenshots: Record<string, ScreenshotInfo | null>;
  format: ExportFormat;
  aiRunning?: boolean;
}

export interface DeepDraftStepInput {
  id: string;
  title: string;
  description: string;
  comments: string[];
  images: {
    id: string;
    filePath: string;
    width: number;
    height: number;
    annotation: AnnotationJson;
    beforeFilePath?: string | null;
  }[];
  actionType: string;
  windowTitle?: string;
  target?: string;
  inputSummary?: string;
}

export interface DeepDraftRequestInput {
  tutorialId: string;
  scope: 'all' | 'step';
  stepId?: string;
  allowScreenshots: boolean;
  includeBeforeFrames?: boolean;
  /** 作者补充的场景、读者或重点说明（仅随本次生成发送，不保存）。 */
  note?: string;
}

export interface DeepDraftBriefStage {
  title: string;
  purpose: string;
  stepNumbers: number[];
}

/** AI 对整篇教程的第一次整体理解：目标、读者、前置条件、阶段划分、结构问题与术语。 */
export interface DeepDraftBrief {
  goal: string;
  audience: string;
  prerequisites: string[];
  stages: DeepDraftBriefStage[];
  structureNotes: string[];
  terminology: { term: string; meaning: string }[];
}

export interface DeepDraftStepSuggestion {
  stepId: string;
  title: string;
  description: string;
  tip: string | null;
  currentTitle: string;
  currentDescription: string;
  /** 视觉观察到的结构化要点（未开启或失败时为 null）。 */
  observation: string | null;
}

export interface DeepDraftSuggestion {
  tutorialId: string;
  scope: 'all' | 'step';
  tutorialTitle: string;
  tutorialSummary: string;
  suggestions: DeepDraftStepSuggestion[];
  brief: DeepDraftBrief;
  model: string;
  visionModel: string | null;
  imagesSent: number;
  skippedReasons: string[];
  generatedAt: number;
}

export interface DeepDraftApplyMeta {
  title: string;
  summary: string;
  baseTitle: string;
  baseSummary: string;
}

export interface DeepDraftApplyStep {
  stepId: string;
  baseRevision: number;
  title: string;
  richTextJson: RichTextDoc;
}

export interface DeepDraftApplyInput {
  tutorialId: string;
  meta?: DeepDraftApplyMeta;
  steps: DeepDraftApplyStep[];
}

export interface DeepDraftApplyResult {
  tutorialId: string;
  tutorial: Tutorial;
  steps: Step[];
  appliedStepIds: string[];
  metaApplied: boolean;
}

export interface PrecheckIssue {
  rule: string;
  severity: PrecheckSeverity;
  stepId: string | null;
  stepNumber: number | null;
  message: string;
}

export type DegradationCode = 'MD-COLOR' | 'MD-HIGHLIGHT' | 'MD-COMMENT';

export interface ExportDegradation {
  code: DegradationCode;
  label: string;
  description: string;
  stepIds: string[];
  stepNumbers: number[];
}

export interface PrecheckResult {
  tutorialId: string | null;
  format: ExportFormat;
  blocked: boolean;
  issues: PrecheckIssue[];
  degradations: ExportDegradation[];
  fingerprint: string;
  checkedAt: number;
}

export interface ExportStartInput {
  tutorialId: string;
  format: ExportFormat;
  fingerprint: string;
  acceptedDegradations?: DegradationCode[];
}

export interface ExportJobView {
  id: string;
  tutorialId: string;
  format: ExportFormat;
  status: ExportJobStatus;
  filePath: string | null;
  warnings: string[];
  errorCode: string | null;
  createdAt: number;
  completedAt: number | null;
}

export type ExportPhase = 'precheck' | 'bake' | 'render' | 'write' | 'done' | 'failed' | 'cancelled';

export interface ExportProgress {
  jobId: string;
  tutorialId: string;
  status: ExportJobStatus;
  phase: ExportPhase;
  message: string;
  stepNumber?: number;
  totalSteps?: number;
}

/** 烘焙页请求：只传单张原图数据与标注 JSON，不传文件路径或数据库信息。 */
export interface BakeRequest {
  id: string;
  dataUrl: string;
  annotation: AnnotationJson;
}

export interface BakeResponse {
  id: string;
  ok: boolean;
  dataUrl?: string;
  width?: number;
  height?: number;
  error?: string;
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  isPackaged: boolean;
  dataDir: string;
}

export interface TutorialListInput {
  query?: string;
  filter?: TutorialFilter;
  view?: TutorialView;
}

export interface TutorialMenuItem {
  label: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
}

/** IPC channel 名的唯一来源；preload 与 main 都从这里引用，避免字符串漂移。 */
export const IPC = {
  appInfo: 'app:info',
  tutorialsList: 'tutorials:list',
  tutorialsGet: 'tutorials:get',
  tutorialsRename: 'tutorials:rename',
  tutorialsUpdateSummary: 'tutorials:updateSummary',
  tutorialSoftDelete: 'tutorials:softDelete',
  tutorialRestore: 'tutorials:restore',
  tutorialPurge: 'tutorials:purge',
  samplesList: 'samples:list',
  samplesLoad: 'samples:load',
  recordingState: 'recording:state',
  recordingStateEvent: 'recording:state-changed',
  recordingStart: 'recording:start',
  recordingPause: 'recording:pause',
  recordingResume: 'recording:resume',
  recordingStop: 'recording:stop',
  recordingManualStep: 'recording:addManualStep',
  recordingPreferences: 'recording:preferences',
  recordingUpdatePreferences: 'recording:updatePreferences',
  hudSetExpanded: 'hud:setExpanded',
  hudMoveBy: 'hud:moveBy',
  hotkeysGet: 'hotkeys:get',
  hotkeysTryRegister: 'hotkeys:tryRegister',
  hotkeysRetry: 'hotkeys:retry',
  hotkeysStateEvent: 'hotkeys:state-changed',
  appActionError: 'app:action-error',
  stepUpdate: 'steps:update',
  stepConfirm: 'steps:confirm',
  stepConfirmWithReview: 'steps:confirmWithReview',
  stepSetSensitive: 'steps:setSensitive',
  stepReorder: 'steps:reorder',
  stepMerge: 'steps:merge',
  stepSplit: 'steps:split',
  stepDelete: 'steps:delete',
  stepRestoreDeleted: 'steps:restoreDeleted',
  stepListRevisions: 'steps:listRevisions',
  stepRollback: 'steps:rollback',
  stepReplaceScreenshot: 'steps:replaceScreenshot',
  stepAddImage: 'steps:addImage',
  stepRemoveImage: 'steps:removeImage',
  stepReorderImages: 'steps:reorderImages',
  stepRegenerate: 'steps:regenerate',
  aiSettingsGet: 'ai:settings',
  aiSettingsUpdate: 'ai:updateSettings',
  aiTestConnection: 'ai:testConnection',
  aiTestVisionConnection: 'ai:testVisionConnection',
  aiReview: 'ai:review',
  aiOrganize: 'ai:organize',
  aiOrganizeApply: 'ai:organizeApply',
  aiOrganizeApplyBatch: 'ai:organizeApplyBatch',
  aiDeepDraft: 'ai:deepDraft',
  aiDeepDraftApply: 'ai:deepDraftApply',
  overviewGet: 'overview:get',
  aiGenerateDraft: 'ai:generateDraft',
  aiCancel: 'ai:cancel',
  aiJobState: 'ai:jobState',
  aiRunsList: 'ai:runs',
  aiProgressEvent: 'ai:progress',
  exportPrecheck: 'export:precheck',
  exportStart: 'export:start',
  exportCancel: 'export:cancel',
  exportHistory: 'export:history',
  exportLocateFile: 'export:locateFile',
  exportProgressEvent: 'export:progress',
  bakeReady: 'bake:ready',
  bakeRequest: 'bake:request',
  bakeResponse: 'bake:response',
} as const;

export interface ActionErrorPayload {
  code: ErrorCode;
  message: string;
}

export interface WindowRecipeApi {
  app: {
    info(): Promise<Result<AppInfo>>;
    onActionError(callback: (payload: ActionErrorPayload) => void): () => void;
  };
  tutorials: {
    list(input?: TutorialListInput): Promise<Result<TutorialSummary[]>>;
    get(id: string): Promise<Result<TutorialDetail>>;
    rename(id: string, title: string): Promise<Result<Tutorial>>;
    updateSummary(id: string, summary: string): Promise<Result<Tutorial>>;
    softDelete(id: string): Promise<Result<{ deleted: true }>>;
    restore(id: string): Promise<Result<Tutorial>>;
    purge(id: string, confirmation: string): Promise<Result<{ purged: true }>>;
  };
  steps: {
    update(id: string, baseRevision: number, patch: StepContentPatch): Promise<Result<Step>>;
    confirm(id: string, baseRevision: number): Promise<Result<Step>>;
    /** 一键确认：同一事务内根据图片是否含马赛克写入 masked/none，再执行确认门禁。 */
    confirmWithReview(id: string, baseRevision: number): Promise<Result<Step>>;
    setSensitive(id: string, baseRevision: number, value: SensitiveReview): Promise<Result<Step>>;
    reorder(tutorialId: string, orderedIds: string[]): Promise<Result<Step[]>>;
    merge(input: StepMergeInput): Promise<Result<Step[]>>;
    split(input: StepSplitInput): Promise<Result<Step[]>>;
    delete(id: string, baseRevision: number): Promise<Result<Step[]>>;
    restoreDeleted(id: string): Promise<Result<Step[]>>;
    listRevisions(stepId: string): Promise<Result<StepRevisionView[]>>;
    rollback(id: string, revisionId: string, baseRevision: number): Promise<Result<Step>>;
    replaceScreenshot(input: StepReplaceScreenshotInput): Promise<Result<Step>>;
    addImage(stepId: string, baseRevision: number, dataUrl: string): Promise<Result<Step>>;
    removeImage(stepId: string, baseRevision: number, imageId: string): Promise<Result<Step>>;
    reorderImages(stepId: string, baseRevision: number, orderedIds: string[]): Promise<Result<Step>>;
    regenerate(id: string, baseRevision: number): Promise<Result<Step>>;
  };
  ai: {
    settings(): Promise<Result<AiSettingsView>>;
    updateSettings(patch: AiSettingsPatch): Promise<Result<AiSettingsView>>;
    testConnection(): Promise<Result<AiSettingsView>>;
    testVisionConnection(): Promise<Result<AiSettingsView>>;
    review(input: AiReviewInput): Promise<Result<AiReviewResult>>;
    organize(input: AiOrganizeInput): Promise<Result<AiOrganizeResult>>;
    applyOrganize(input: AiOrganizeApplyInput): Promise<Result<AiOrganizeApplyResult>>;
    applyOrganizeBatch(input: AiOrganizeBatchApplyInput): Promise<Result<AiOrganizeBatchApplyResult>>;
    deepDraft(input: DeepDraftRequestInput): Promise<Result<DeepDraftSuggestion>>;
    applyDeepDraft(input: DeepDraftApplyInput): Promise<Result<DeepDraftApplyResult>>;
    generateDraft(tutorialId: string): Promise<Result<AiJobProgress>>;
    cancel(tutorialId: string): Promise<Result<AiJobProgress | null>>;
    jobState(tutorialId: string): Promise<Result<AiJobProgress | null>>;
    runs(tutorialId?: string): Promise<Result<AiRunRecord[]>>;
    onProgress(callback: (progress: AiJobProgress) => void): () => void;
  };
  overview: {
    get(): Promise<Result<OverviewData>>;
  };
  export: {
    precheck(tutorialId: string, format: ExportFormat): Promise<Result<PrecheckResult>>;
    start(input: ExportStartInput): Promise<Result<ExportJobView>>;
    cancel(jobId: string): Promise<Result<ExportJobView>>;
    history(tutorialId?: string): Promise<Result<ExportJobView[]>>;
    locateFile(jobId: string): Promise<Result<{ located: true }>>;
    onProgress(callback: (progress: ExportProgress) => void): () => void;
  };
  bake: {
    onRequest(callback: (request: BakeRequest) => void): () => void;
    ready(): void;
    respond(response: BakeResponse): void;
  };
  samples: {
    list(): Promise<Result<SampleMeta[]>>;
    load(): Promise<Result<SampleLoadResult>>;
  };
  recording: {
    state(): Promise<Result<RecordingState>>;
    start(): Promise<Result<RecordingState>>;
    pause(): Promise<Result<RecordingState>>;
    resume(): Promise<Result<RecordingState>>;
    stop(): Promise<Result<RecordingState>>;
    addManualStep(input: { title?: string }): Promise<Result<Step>>;
    preferences(): Promise<Result<RecordingPreferences>>;
    updatePreferences(patch: Partial<RecordingPreferences>): Promise<Result<RecordingPreferences>>;
    onStateChange(callback: (state: RecordingState) => void): () => void;
  };
  hud: {
    setExpanded(expanded: boolean): Promise<Result<{ expanded: boolean }>>;
    moveBy(dx: number, dy: number): Promise<Result<{ x: number; y: number }>>;
  };
  hotkeys: {
    get(): Promise<Result<HotkeysView>>;
    tryRegister(action: HotkeyAction, accelerator: string): Promise<Result<HotkeysView>>;
    retry(): Promise<Result<HotkeysView>>;
    onStateChange(callback: (view: HotkeysView) => void): () => void;
  };
  assets: {
    toUrl(relativePath: string | null): string | null;
  };
}
