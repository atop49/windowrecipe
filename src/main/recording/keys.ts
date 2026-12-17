/**
 * uiohook-napi 的 keycode 是 PS/2 set-1 扫描码风格（见 shared 录制约定）。
 * 这里只负责“显示/聚合”用途的键名与可打印字符映射；不涉及任何系统级键盘钩子的调用。
 */

const LETTER_CODES: Record<string, number> = {
  A: 30,
  B: 48,
  C: 46,
  D: 32,
  E: 18,
  F: 33,
  G: 34,
  H: 35,
  I: 23,
  J: 36,
  K: 37,
  L: 38,
  M: 50,
  N: 49,
  O: 24,
  P: 25,
  Q: 16,
  R: 19,
  S: 31,
  T: 20,
  U: 22,
  V: 47,
  W: 17,
  X: 45,
  Y: 21,
  Z: 44,
};

const DIGIT_CODES: Record<string, number> = {
  '1': 2,
  '2': 3,
  '3': 4,
  '4': 5,
  '5': 6,
  '6': 7,
  '7': 8,
  '8': 9,
  '9': 10,
  '0': 11,
};

const SYMBOL_CODES: Record<string, number> = {
  '-': 12,
  '=': 13,
  '[': 26,
  ']': 27,
  '\\': 43,
  ';': 39,
  "'": 40,
  '`': 41,
  ',': 51,
  '.': 52,
  '/': 53,
};

const SYMBOL_NAMES: Record<string, string> = {
  '-': '-',
  '=': '=',
  '[': '[',
  ']': ']',
  '\\': '\\',
  ';': ';',
  "'": "'",
  '`': '`',
  ',': ',',
  '.': '.',
  '/': '/',
};

const SHIFTED: Record<string, string> = {
  '1': '!',
  '2': '@',
  '3': '#',
  '4': '$',
  '5': '%',
  '6': '^',
  '7': '&',
  '8': '*',
  '9': '(',
  '0': ')',
  '-': '_',
  '=': '+',
  '[': '{',
  ']': '}',
  '\\': '|',
  ';': ':',
  "'": '"',
  '`': '~',
  ',': '<',
  '.': '>',
  '/': '?',
};

const SPECIAL_CODES: Record<number, string> = {
  1: 'Escape',
  14: 'Backspace',
  15: 'Tab',
  28: 'Enter',
  57: 'Space',
  59: 'F1',
  60: 'F2',
  61: 'F3',
  62: 'F4',
  63: 'F5',
  64: 'F6',
  65: 'F7',
  66: 'F8',
  67: 'F9',
  68: 'F10',
  87: 'F11',
  88: 'F12',
  3655: 'Home',
  3663: 'End',
  3665: 'PageDown',
  3657: 'PageUp',
  3666: 'Insert',
  3667: 'Delete',
  57416: 'ArrowUp',
  57419: 'ArrowLeft',
  57421: 'ArrowRight',
  57420: 'ArrowDown',
  // Windows 上 uiohook-napi 对扩展键返回 0xEE00 | 扫描码（实测值，与上面的 Linux 键码并存）。
  60999: 'Home',
  61007: 'End',
  61009: 'PageDown',
  61001: 'PageUp',
  61010: 'Insert',
  61011: 'Delete',
  61000: 'ArrowUp',
  61003: 'ArrowLeft',
  61005: 'ArrowRight',
  61008: 'ArrowDown',
};

const MODIFIER_CODES = new Set([29, 3613, 42, 54, 56, 3640, 3675, 3676]);

const TERMINATOR_KEYS = new Set([
  'Enter',
  'Tab',
  'Escape',
  'Delete',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Insert',
]);

export function isModifierKeycode(keycode: number): boolean {
  return MODIFIER_CODES.has(keycode);
}

/** 用于快捷键标题与界面提示的稳定键名，例如 "R"、"C"、"F5"、";"、"Enter"。 */
export function keyLabel(keycode: number): string {
  for (const [letter, code] of Object.entries(LETTER_CODES)) if (code === keycode) return letter;
  for (const [digit, code] of Object.entries(DIGIT_CODES)) if (code === keycode) return digit;
  for (const [symbol, code] of Object.entries(SYMBOL_CODES))
    if (code === keycode) return SYMBOL_NAMES[symbol];
  return SPECIAL_CODES[keycode] ?? `Key${keycode}`;
}

/** 可作为输入文本累积的键：字母、数字、符号、空格。 */
export function isPrintableKeycode(keycode: number): boolean {
  return (
    keycode === 57 ||
    Object.values(LETTER_CODES).includes(keycode) ||
    Object.values(DIGIT_CODES).includes(keycode) ||
    Object.values(SYMBOL_CODES).includes(keycode)
  );
}

/** 可打印键在给定 Shift 状态下的字符（美式布局假设，与计划中的 ASCII 兜底一致）。 */
export function printableChar(keycode: number, shift: boolean): string | null {
  if (keycode === 57) return ' ';
  for (const [letter, code] of Object.entries(LETTER_CODES)) {
    if (code === keycode) return shift ? letter : letter.toLowerCase();
  }
  for (const [digit, code] of Object.entries(DIGIT_CODES)) {
    if (code === keycode) return shift ? SHIFTED[digit] : digit;
  }
  for (const [symbol, code] of Object.entries(SYMBOL_CODES)) {
    if (code === keycode) return shift ? SHIFTED[symbol] : symbol;
  }
  return null;
}

export function isSegmentTerminator(keycode: number): boolean {
  return TERMINATOR_KEYS.has(keyLabel(keycode));
}

/** 规范化为 Ctrl+Alt+Shift+Meta 的固定顺序。 */
export function normalizeCombo(parts: string[]): string {
  const mods: string[] = [];
  let key = '';
  for (const raw of parts) {
    const p = raw.trim();
    const lower = p.toLowerCase();
    if (lower === 'ctrl' || lower === 'control' || lower === 'commandorcontrol') mods.push('Ctrl');
    else if (lower === 'alt' || lower === 'option') mods.push('Alt');
    else if (lower === 'shift') mods.push('Shift');
    else if (lower === 'meta' || lower === 'command' || lower === 'super' || lower === 'win')
      mods.push('Meta');
    else key = p.toUpperCase().length === 1 ? p.toUpperCase() : normalizeKeyName(p);
  }
  const order = ['Ctrl', 'Alt', 'Shift', 'Meta'];
  const uniq = order.filter((m) => mods.includes(m));
  return [...uniq, key].filter(Boolean).join('+');
}

function normalizeKeyName(name: string): string {
  const n = name.toLowerCase();
  if (n === 'return') return 'Enter';
  if (n === 'esc') return 'Escape';
  if (n === 'space' || n === 'spacebar') return 'Space';
  if (n === 'delete' || n === 'del') return 'Delete';
  if (n === 'up') return 'ArrowUp';
  if (n === 'down') return 'ArrowDown';
  if (n === 'left') return 'ArrowLeft';
  if (n === 'right') return 'ArrowRight';
  if (/^f([1-9]|1[0-2])$/.test(n)) return n.toUpperCase();
  return name;
}

/** Electron accelerator（Control+Alt+R）→ 控制器组合键（Ctrl+Alt+R）。 */
export function comboFromAccelerator(accelerator: string): string {
  return normalizeCombo(accelerator.split('+'));
}

/** 由 uiohook 键盘事件构造组合键字符串；非组合键时返回 null。 */
export function comboFromKeyEvent(event: {
  keycode: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}): string | null {
  if (!event.ctrlKey && !event.altKey && !event.metaKey) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Meta');
  parts.push(keyLabel(event.keycode));
  return normalizeCombo(parts);
}
