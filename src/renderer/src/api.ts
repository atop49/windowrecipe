import type { ErrorCode, ErrorPayload, Result, Step } from '@shared/types';

export const api = window.windowRecipe;

/** 带稳定错误码与上下文的 IPC 错误，页面据此区分保存冲突、门禁失败与普通错误。 */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly recoverable: boolean;
  readonly detail?: Record<string, unknown>;

  constructor(payload: ErrorPayload) {
    super(payload.message);
    this.name = 'ApiError';
    this.code = payload.code;
    this.recoverable = payload.recoverable;
    this.detail = payload.detail;
  }
}

/** 所有 IPC 返回 Result：成功时解包，失败时抛出携 code/detail 的 ApiError，交给页面渲染。 */
export async function unwrap<T>(promise: Promise<Result<T>>): Promise<T> {
  const result = await promise;
  if (result.ok) return result.value;
  throw new ApiError(result.error);
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function errorCodeOf(error: unknown): ErrorCode | null {
  return error instanceof ApiError ? error.code : null;
}

export function errorText(error: unknown, fallback = '操作失败，请稍后重试。'): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export type { Step };
