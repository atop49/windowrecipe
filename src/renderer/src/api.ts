import type { Result } from '@shared/types';
import type { Step } from '@shared/types';

export const api = window.windowRecipe;

/** 所有 IPC 返回 Result：成功时解包，失败时转成带中文 message 的 Error，交给页面渲染。 */
export async function unwrap<T>(promise: Promise<Result<T>>): Promise<T> {
  const result = await promise;
  if (result.ok) return result.value;
  throw new Error(result.error.message);
}

export function errorText(error: unknown, fallback = '操作失败，请稍后重试。'): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export type { Step };
