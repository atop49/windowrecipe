import {
  ACTION_LABELS,
  SENSITIVE_LABELS,
  TEXT_SOURCE_LABELS,
  WORKFLOW_LABELS,
} from '@shared/constants';
import type { ActionType, SensitiveReview, TextSource, WorkflowState } from '@shared/types';

const pad = (n: number): string => String(n).padStart(2, '0');

export function formatClock(ts: number): string {
  const date = new Date(ts);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatFullDate(ts: number): string {
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${formatClock(ts)}`;
}

export function formatRelative(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfDay) / 86_400_000);
  if (dayDiff === 0) return `今天 ${formatClock(ts)}`;
  if (dayDiff === 1) return `昨天 ${formatClock(ts)}`;
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) return `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}

export const workflowLabel = (value: WorkflowState): string => WORKFLOW_LABELS[value];
export const sourceLabel = (value: TextSource): string => TEXT_SOURCE_LABELS[value];
export const sensitiveLabel = (value: SensitiveReview): string => SENSITIVE_LABELS[value];
export const actionLabel = (value: ActionType): string => ACTION_LABELS[value];
