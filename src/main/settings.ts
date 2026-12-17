import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_HOTKEYS, HOTKEY_ACTIONS, type HotkeyAction } from '../shared/constants';

export interface AppSettings {
  hotkeys: Record<HotkeyAction, string>;
  /** 剩余设置项（AI、隐私开关等）在后续迭代追加；保留未知字段，避免升级时丢配置。 */
  extra: Record<string, unknown>;
}

function isHotkeyAction(value: string): value is HotkeyAction {
  return (HOTKEY_ACTIONS as readonly string[]).includes(value);
}

/** 轻量 JSON 设置存储：临时文件 + rename 原子写入，损坏时回退默认值并保留备份。 */
export class SettingsStore {
  private cached: AppSettings | null = null;

  constructor(private readonly filePath: string) {}

  private defaults(): AppSettings {
    return { hotkeys: { ...DEFAULT_HOTKEYS }, extra: {} };
  }

  private read(): AppSettings {
    if (!existsSync(this.filePath)) return this.defaults();
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown;
      const base = this.defaults();
      if (!raw || typeof raw !== 'object') return base;
      const record = raw as Record<string, unknown>;
      const hotkeys = record.hotkeys;
      if (hotkeys && typeof hotkeys === 'object') {
        for (const [key, value] of Object.entries(hotkeys)) {
          if (isHotkeyAction(key) && typeof value === 'string' && value.trim())
            base.hotkeys[key] = value.trim();
        }
      }
      if (record.extra && typeof record.extra === 'object' && !Array.isArray(record.extra)) {
        base.extra = record.extra as Record<string, unknown>;
      }
      return base;
    } catch {
      try {
        renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
      } catch {
        /* 备份失败不阻塞启动，回退默认值 */
      }
      return this.defaults();
    }
  }

  get(): AppSettings {
    if (!this.cached) this.cached = this.read();
    return this.cached;
  }

  update(patch: Partial<AppSettings>): AppSettings {
    const current = this.get();
    const next: AppSettings = {
      hotkeys: { ...current.hotkeys, ...(patch.hotkeys ?? {}) },
      extra: { ...current.extra, ...(patch.extra ?? {}) },
    };
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    renameSync(tmp, this.filePath);
    this.cached = next;
    return next;
  }
}
