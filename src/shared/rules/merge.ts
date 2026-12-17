import { CLICK_MERGE_DIP, CLICK_MERGE_MS } from '../constants';
import type { ActionType } from '../schemas/step';

/** 一次左键点击在归一步骤前的信息。坐标是物理屏幕像素；距离判定会换算为 DIP。 */
export interface ClickInfo {
  ts: number;
  x: number;
  y: number;
  displayId: number;
  scaleFactor: number;
  windowKey: string;
  targetLabel: string | null;
  isSensitive?: boolean;
}

export interface MergeStepState {
  actionType: ActionType;
  lastClick: ClickInfo | null;
  /** 当前点击步骤建立后，是否发生过键盘输入、快捷键、手动步骤、暂停/继续或窗口切换。 */
  hasInterveningOperation: boolean;
  /** 当前步骤是否已经进入密码/敏感输入。 */
  hasSensitiveInput: boolean;
}

export type MergeRejectReason =
  | 'not-click-step'
  | 'missing-anchor'
  | 'intervening-operation'
  | 'time-order'
  | 'time-exceeded'
  | 'different-window'
  | 'different-display'
  | 'invalid-scale'
  | 'too-far'
  | 'different-target'
  | 'sensitive-step';

export type MergeDecision =
  { merge: true; distanceDip: number; deltaMs: number } | { merge: false; reason: MergeRejectReason };

function normalizeLabel(label: string | null): string {
  return (label ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * 连续点击合并的确定性规则（§5.1）：
 * 同一窗口、同一显示器、间隔 ≤ 1200ms、DIP 距离 ≤ 48、目标标签不冲突、无其他操作介入、非敏感步骤。
 * 该函数不读取系统时间、不访问外部状态，便于在任意进程与测试中复现。
 */
export function canMergeClick(state: MergeStepState, candidate: ClickInfo): MergeDecision {
  if (state.actionType !== 'click') return { merge: false, reason: 'not-click-step' };
  const anchor = state.lastClick;
  if (!anchor) return { merge: false, reason: 'missing-anchor' };
  if (state.hasInterveningOperation) return { merge: false, reason: 'intervening-operation' };

  const deltaMs = candidate.ts - anchor.ts;
  if (deltaMs < 0) return { merge: false, reason: 'time-order' };
  if (deltaMs > CLICK_MERGE_MS) return { merge: false, reason: 'time-exceeded' };

  if (anchor.windowKey !== candidate.windowKey) return { merge: false, reason: 'different-window' };
  if (anchor.displayId !== candidate.displayId) return { merge: false, reason: 'different-display' };
  if (!Number.isFinite(candidate.scaleFactor) || candidate.scaleFactor <= 0) {
    return { merge: false, reason: 'invalid-scale' };
  }

  // 合并判定在 DIP 空间进行；同一显示器上 scaleFactor 相同，物理像素差除以缩放系数即 DIP 距离。
  const dxDip = (candidate.x - anchor.x) / candidate.scaleFactor;
  const dyDip = (candidate.y - anchor.y) / candidate.scaleFactor;
  const distanceDip = Math.hypot(dxDip, dyDip);
  if (distanceDip > CLICK_MERGE_DIP) return { merge: false, reason: 'too-far' };

  // 目标标签一致是首选条件；两边都有标签且不同则拒绝合并。标签缺失时按“同窗口 + 区域”兜底。
  const prevLabel = normalizeLabel(anchor.targetLabel);
  const nextLabel = normalizeLabel(candidate.targetLabel);
  if (prevLabel && nextLabel && prevLabel !== nextLabel) {
    return { merge: false, reason: 'different-target' };
  }

  if (state.hasSensitiveInput || candidate.isSensitive) {
    return { merge: false, reason: 'sensitive-step' };
  }

  return { merge: true, distanceDip, deltaMs };
}
