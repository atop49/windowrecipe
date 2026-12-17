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
  hotkeysGet: 'hotkeys:get',
  hotkeysTryRegister: 'hotkeys:tryRegister',
  hotkeysRetry: 'hotkeys:retry',
  hotkeysStateEvent: 'hotkeys:state-changed',
  appActionError: 'app:action-error',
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
    softDelete(id: string): Promise<Result<{ deleted: true }>>;
    restore(id: string): Promise<Result<Tutorial>>;
    purge(id: string, confirmation: string): Promise<Result<{ purged: true }>>;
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
    onStateChange(callback: (state: RecordingState) => void): () => void;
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
