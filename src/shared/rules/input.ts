import { INPUT_ATTACH_WINDOW_MS, INPUT_SUMMARY_MAX } from '../constants';

/** UIA 助手对焦点/目标控件的安全回答。value 只在非密码且可读取时存在。 */
export interface InputFocusMeta {
  isPassword: boolean | null;
  isTextEditable: boolean;
  valueSupported: boolean;
  initialValue: string | null;
  targetLabel: string | null;
  controlType?: string | null;
}

export type InputKind = 'text' | 'password' | 'unknown' | 'ascii' | 'edited';

export interface InputSummary {
  kind: InputKind;
  summary: string;
  password: boolean;
  notCaptured: boolean;
}

export const PASSWORD_SUMMARY = '输入了密码（内容已隐藏）';
export const UNCAPTURED_SUMMARY = '输入了一段文本（未采集）';
export const EDITED_SUMMARY = '输入了文本（已编辑）';

/** 只有明确“非密码的非文本控件”才允许退回全局键盘事件聚合可打印 ASCII。 */
export function canUseAsciiFallback(meta: Pick<InputFocusMeta, 'isPassword' | 'isTextEditable'>): boolean {
  return meta.isPassword === false && !meta.isTextEditable;
}

/** 计算一次输入段结束时允许保留的最多 200 字摘要。 */
export function limitSummary(text: string): string {
  return text.split('\u0000').join('').slice(0, INPUT_SUMMARY_MAX);
}

/**
 * 比较输入段前后的控件值，尝试提取本次新插入的片段。
 * 若前后值被整体替换、无法可靠给出增量，返回 inserted: null（调用方使用“已编辑”而不是猜测全文）。
 */
export function diffTextValue(before: string, after: string): { inserted: string | null; changed: boolean } {
  if (before === after) return { inserted: '', changed: false };
  let prefix = 0;
  const maxPrefix = Math.min(before.length, after.length);
  while (prefix < maxPrefix && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  const maxSuffix = Math.min(before.length, after.length) - prefix;
  while (suffix < maxSuffix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix])
    suffix += 1;
  const inserted = after.slice(prefix, after.length - suffix);
  // 纯删除（插入片段为空）或没有新增内容时，无法把“输入了什么”描述成片段。
  if (inserted.length === 0) return { inserted: '', changed: true };
  return { inserted: limitSummary(inserted), changed: true };
}

/**
 * 把输入段的元信息、前后值与 ASCII 兜底缓冲汇总为可写入步骤的摘要。
 * 安全不变量：isPassword 为 true 或 null 时，返回值绝不包含任何按键字符。
 */
export function summarizeInput(
  meta: InputFocusMeta,
  finalValue: string | null | undefined,
  asciiBuffer = '',
): InputSummary {
  if (meta.isPassword === true) {
    return { kind: 'password', summary: PASSWORD_SUMMARY, password: true, notCaptured: false };
  }
  if (meta.isPassword !== false) {
    return { kind: 'unknown', summary: UNCAPTURED_SUMMARY, password: false, notCaptured: true };
  }

  if (meta.isTextEditable) {
    if (typeof meta.initialValue === 'string' && typeof finalValue === 'string') {
      const diff = diffTextValue(meta.initialValue, finalValue);
      if (diff.inserted && diff.inserted.length > 0) {
        return { kind: 'text', summary: diff.inserted, password: false, notCaptured: false };
      }
      if (asciiBuffer.length > 0) {
        return { kind: 'ascii', summary: limitSummary(asciiBuffer), password: false, notCaptured: false };
      }
      // 能读到前后值但没有新增片段（例如只删除、替换失败或内容未变），诚实标成“已编辑”。
      return { kind: 'edited', summary: EDITED_SUMMARY, password: false, notCaptured: false };
    }
    if (asciiBuffer.length > 0) {
      return { kind: 'ascii', summary: limitSummary(asciiBuffer), password: false, notCaptured: false };
    }
    return { kind: 'unknown', summary: UNCAPTURED_SUMMARY, password: false, notCaptured: true };
  }

  if (asciiBuffer.length > 0) {
    return { kind: 'ascii', summary: limitSummary(asciiBuffer), password: false, notCaptured: false };
  }
  return { kind: 'unknown', summary: UNCAPTURED_SUMMARY, password: false, notCaptured: true };
}

export interface AttachStepState {
  actionType: string;
  clickCount: number;
  hasPasswordInput: boolean;
  windowKey: string;
  lastClickTs: number | null;
}

/** 输入段开始后 3 秒内、同窗口、未合并的点击步骤可以吸收输入摘要，避免“点击输入框”+“打字”拆成两步。 */
export function canAttachInputToClick(
  step: AttachStepState,
  inputStartTs: number,
  inputWindowKey: string,
): boolean {
  if (step.actionType !== 'click') return false;
  if (step.clickCount !== 1) return false;
  if (step.hasPasswordInput) return false;
  if (step.windowKey !== inputWindowKey) return false;
  if (step.lastClickTs === null) return false;
  const delta = inputStartTs - step.lastClickTs;
  return delta >= 0 && delta <= INPUT_ATTACH_WINDOW_MS;
}
