import { contextBridge, ipcRenderer } from 'electron';
import {
  IPC,
  type ActionErrorPayload,
  type AppInfo,
  type HotkeysView,
  type RecordingState,
  type Result,
  type TutorialDetail,
  type TutorialListInput,
  type TutorialSummary,
  type WindowRecipeApi,
} from '../shared/types';
import type { HotkeyAction } from '../shared/constants';
import type { Step } from '../shared/schemas/step';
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
    onStateChange: (callback) => subscribe<RecordingState>(IPC.recordingStateEvent, callback),
  },
  hotkeys: {
    get: () => ipcRenderer.invoke(IPC.hotkeysGet) as Promise<Result<HotkeysView>>,
    tryRegister: (action: HotkeyAction, accelerator: string) =>
      ipcRenderer.invoke(IPC.hotkeysTryRegister, action, accelerator) as Promise<Result<HotkeysView>>,
    retry: () => ipcRenderer.invoke(IPC.hotkeysRetry) as Promise<Result<HotkeysView>>,
    onStateChange: (callback) => subscribe<HotkeysView>(IPC.hotkeysStateEvent, callback),
  },
  assets: {
    toUrl: assetUrl,
  },
};

contextBridge.exposeInMainWorld('windowRecipe', api);
