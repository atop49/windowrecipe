/**
 * 全局常量：所有阈值集中在这里，避免散落成魔法数字。
 * 这些值来自《WindowRecipe 开发方案与实施计划 V1.0》§5.1、§5.4、§5.6。
 */

export const APP_NAME = 'WindowRecipe';
export const APP_ID = 'dev.windowrecipe.app';

/** 点击合并：与上一次点击的间隔不超过 1.2 s，且 DIP 距离不超过 48。 */
export const CLICK_MERGE_MS = 1200;
export const CLICK_MERGE_DIP = 48;

/** 输入段：1.5 s 无新按键结束；点击后 3 s 内的输入可依附到该点击步骤。 */
export const INPUT_SEGMENT_IDLE_MS = 1500;
export const INPUT_ATTACH_WINDOW_MS = 3000;
export const INPUT_SUMMARY_MAX = 200;
export const INPUT_SUMMARY_DISPLAY = 80;

/** 截图：合并判定后稳定 300 ms 再截；长边不超过 4096；总超时 3 s。 */
export const SCREENSHOT_SETTLE_MS = 300;
export const SCREENSHOT_MAX_EDGE = 4096;
/** 单次屏幕采集上限。GDI 回退在部分虚机或远程桌面上首次采集可能超过 3 秒。 */
export const SCREENSHOT_TIMEOUT_MS = 6000;
/** 超时或失败的采集最多再试一次（只重试一次，避免队列被无限占用）。 */
export const SCREENSHOT_MAX_ATTEMPTS = 2;

/** 操作采集（详细模式）：拖拽、滚动段与按键段。 */
export const DRAG_MIN_DIP = 8;
export const SCROLL_IDLE_MS = 450;
export const SCROLL_MIN_DELTA = 40;
export const KEY_SEGMENT_IDLE_MS = 800;
export const KEY_SEGMENT_MAX_KEYS = 8;

/** 独立窗口切换：轮询间隔、持续稳定时间。 */
export const WINDOW_SWITCH_POLL_MS = 350;
export const WINDOW_SWITCH_DWELL_MS = 500;

/** 操作后画面稳定探测：间隔与上限。 */
export const AFTER_FRAME_PROBE_INTERVAL_MS = 120;
export const AFTER_FRAME_MAX_WAIT_MS = 1200;

/** 事件队列上限：溢出时丢弃最旧的未消费事件并记录 REC_EVENT_BACKLOG。 */
export const EVENT_QUEUE_LIMIT = 4096;

/** UIA 助手：单次查询超时 150 ms；焦点查询结果 300 ms 内复用。 */
export const UIA_QUERY_TIMEOUT_MS = 150;
export const UIA_STARTUP_TIMEOUT_MS = 2500;
export const UIA_FOCUS_CACHE_MS = 300;

/** 密码框自动遮挡：控件包围盒向四周扩展 8 px，使用 solid 马赛克并锁定。 */
export const PASSWORD_MASK_PADDING_PX = 8;
export const MASK_MIN_BLOCK_SIZE = 16;
export const MIN_EFFECTIVE_MASK_AREA = 64;

/** 结构约束。 */
export const MAX_ANNOTATION_SHAPES = 200;
export const MAX_ANNOTATION_COMMENTS = 200;
export const MAX_RICH_TEXT_CHARS = 10_000;
export const MAX_RICH_TEXT_PARAGRAPHS = 200;
export const MAX_STEP_TITLE = 80;
export const MAX_TUTORIAL_TITLE = 80;
export const MAX_TUTORIAL_SUMMARY = 300;
export const MAX_INPUT_VALUE_CHARS = 5000;

/** 默认快捷键（Electron accelerator）。 */
export const DEFAULT_HOTKEYS = {
  start: 'Control+Alt+R',
  stop: 'Control+Alt+S',
  pause: 'Control+Alt+P',
} as const;

export type HotkeyAction = keyof typeof DEFAULT_HOTKEYS;

export const HOTKEY_ACTIONS: readonly HotkeyAction[] = ['start', 'stop', 'pause'];

export const HOTKEY_LABELS: Record<HotkeyAction, string> = {
  start: '开始录制',
  stop: '停止录制',
  pause: '暂停 / 继续录制',
};

/** 颜色断言用于富文本与标注 schema。 */
export const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

/** ID 前缀与 12 位随机串。 */
export type IdPrefix = 'tut' | 'ses' | 'stp' | 'rev' | 'run' | 'job' | 'shp' | 'cmt';
export const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
export const ID_LENGTH = 12;

/** 录制状态。 */
export type RecordingStatus = 'idle' | 'recording' | 'paused' | 'stopping' | 'error';

/** 工作流三态与派生标签。 */
export const WORKFLOW_LABELS = {
  ai_draft: '草稿',
  edited: '已编辑',
  confirmed: '已确认',
} as const;

export const TEXT_SOURCE_LABELS = {
  template: '本地模板',
  ai: 'AI 初稿',
  manual: '人工编辑',
} as const;

export const SENSITIVE_LABELS = {
  unchecked: '未检查',
  none: '已确认无敏感信息',
  masked: '已打码',
} as const;

export const ACTION_LABELS = {
  click: '点击',
  right_click: '右键',
  drag: '拖动',
  scroll: '滚动',
  key: '按键',
  input: '输入',
  shortcut: '快捷键',
  window_switch: '窗口切换',
  manual: '手动补录',
} as const;
