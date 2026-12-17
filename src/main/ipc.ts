import { ipcMain } from 'electron';
import { z } from 'zod';
import { AppError, toResult, type Result } from '../shared/errors';
import { HOTKEY_ACTIONS } from '../shared/constants';
import { IPC, type AppInfo } from '../shared/types';
import type { RecordingController } from './recording/controller';
import type { SampleService } from './services/sampleService';
import type { HotkeyService } from './services/hotkeyService';
import { PURGE_CONFIRMATION, TUTORIAL_ID_RE, type TutorialService } from './services/tutorialService';

export interface IpcDependencies {
  appInfo(): AppInfo;
  tutorials: TutorialService;
  samples: SampleService;
  recording: RecordingController;
  hotkeys: HotkeyService;
}

const idSchema = z.string().regex(TUTORIAL_ID_RE, '教程编号格式不正确');
const titleSchema = z.string().min(1, '标题不能为空').max(80, '标题不能超过 80 个字符');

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

  handle(IPC.hotkeysGet, () => deps.hotkeys.getView());
  handle(IPC.hotkeysTryRegister, (action, accelerator) => {
    const parsed = parseWith(hotkeyRegisterSchema, { action, accelerator }, '快捷键设置');
    return deps.hotkeys.tryRegister(parsed.action as (typeof HOTKEY_ACTIONS)[number], parsed.accelerator);
  });
  handle(IPC.hotkeysRetry, () => deps.hotkeys.retry());
}

/** 供 main 进程清理 handler（测试或热重载时使用）。 */
export function unregisterIpc(): void {
  for (const channel of Object.values(IPC)) {
    if (channel.endsWith('Event')) continue;
    ipcMain.removeHandler(channel);
  }
}
