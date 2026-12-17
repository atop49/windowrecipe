import { globalShortcut } from 'electron';
import { AppError } from '../../shared/errors';
import { DEFAULT_HOTKEYS, HOTKEY_ACTIONS, HOTKEY_LABELS, type HotkeyAction } from '../../shared/constants';
import type { HotkeysView, HotkeyStatus } from '../../shared/types';
import type { SettingsStore } from '../settings';

export type HotkeyDispatch = (action: HotkeyAction) => void;

/**
 * 全局快捷键服务（方案 §3.4、§6.3）：
 * - 系统级注册交给 Electron globalShortcut；
 * - 每个动作独立记录注册结果，冲突时保留旧键并明确报错，不静默吞掉；
 * - 修改后的配置落盘到 settings.json，重启后沿用。
 */
export class HotkeyService {
  private accelerators: Record<HotkeyAction, string>;
  private registered: Record<HotkeyAction, boolean> = { start: false, stop: false, pause: false };
  private readonly onChange: (view: HotkeysView) => void = () => undefined;

  constructor(
    private readonly settings: SettingsStore,
    private readonly dispatch: HotkeyDispatch,
    onChangeFn?: (view: HotkeysView) => void,
  ) {
    const stored = settings.get().hotkeys;
    this.accelerators = {
      start: stored.start || DEFAULT_HOTKEYS.start,
      stop: stored.stop || DEFAULT_HOTKEYS.stop,
      pause: stored.pause || DEFAULT_HOTKEYS.pause,
    };
    this.onChange = onChangeFn ?? (() => undefined);
  }

  private emit(): void {
    this.onChange(this.getView());
  }

  private statusOf(action: HotkeyAction): HotkeyStatus {
    return {
      action,
      label: HOTKEY_LABELS[action],
      accelerator: this.accelerators[action],
      registered: this.registered[action],
    };
  }

  getView(): HotkeysView {
    return {
      items: HOTKEY_ACTIONS.map((action) => this.statusOf(action)),
      defaultAccelerators: { ...DEFAULT_HOTKEYS },
    };
  }

  /** 应用启动时调用：逐一尝试注册当前配置；失败的动作保持未注册，通过 retry() 重试。 */
  registerAll(): HotkeysView {
    for (const action of HOTKEY_ACTIONS) {
      if (this.registered[action]) {
        globalShortcut.unregister(this.accelerators[action]);
        this.registered[action] = false;
      }
    }
    for (const action of HOTKEY_ACTIONS) {
      this.registered[action] = this.trySystemRegister(action, this.accelerators[action]);
    }
    this.emit();
    return this.getView();
  }

  private trySystemRegister(action: HotkeyAction, accelerator: string): boolean {
    try {
      const ok = globalShortcut.register(accelerator, () => this.dispatch(action));
      return ok && globalShortcut.isRegistered(accelerator);
    } catch {
      return false;
    }
  }

  /** 修改单个动作的快捷键；冲突或非法时恢复旧键并抛出 REC_HOTKEY_CONFLICT。 */
  tryRegister(action: HotkeyAction, accelerator: string): HotkeysView {
    if (!(HOTKEY_ACTIONS as readonly string[]).includes(action)) {
      throw new AppError('VALIDATION_FAILED', '未知的快捷键动作。');
    }
    const normalized = accelerator.trim();
    if (!normalized || normalized.length > 80 || !/[+]/.test(normalized)) {
      throw new AppError(
        'REC_HOTKEY_CONFLICT',
        '快捷键格式无效，请使用「修饰键+主键」形式，例如 Control+Alt+R。',
      );
    }
    for (const other of HOTKEY_ACTIONS) {
      if (other !== action && this.accelerators[other].toLowerCase() === normalized.toLowerCase()) {
        throw new AppError(
          'REC_HOTKEY_CONFLICT',
          `该快捷键已被「${HOTKEY_LABELS[other]}」使用，请先修改或选择其他组合。`,
          { action: other, accelerator: normalized },
        );
      }
    }
    if (this.accelerators[action].toLowerCase() === normalized.toLowerCase() && this.registered[action]) {
      return this.getView();
    }

    const oldAccelerator = this.accelerators[action];
    const wasRegistered = this.registered[action];
    if (wasRegistered) globalShortcut.unregister(oldAccelerator);

    if (!this.trySystemRegister(action, normalized)) {
      // 注册失败：尽力恢复旧键，保持服务状态与界面一致。
      this.registered[action] = wasRegistered ? this.trySystemRegister(action, oldAccelerator) : false;
      this.emit();
      throw new AppError(
        'REC_HOTKEY_CONFLICT',
        `快捷键「${normalized}」注册失败，可能已被其他程序占用。原快捷键保持不变。`,
        { action, accelerator: normalized },
      );
    }

    this.accelerators[action] = normalized;
    this.registered[action] = true;
    this.settings.update({ hotkeys: { ...this.accelerators } });
    this.emit();
    return this.getView();
  }

  retry(): HotkeysView {
    return this.registerAll();
  }

  /** 释放全部全局快捷键；退出前调用。 */
  dispose(): void {
    globalShortcut.unregisterAll();
    this.registered = { start: false, stop: false, pause: false };
  }
}
