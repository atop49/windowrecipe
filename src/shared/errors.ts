/**
 * 统一错误模型：主进程只抛出 AppError 或经 toAppError 归一化；
 * IPC 边界统一返回 Result<T>，渲染层不需要 try/catch 每个调用。
 */

export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'NOT_FOUND',
  'INTERNAL_ERROR',
  'DB_BUSY',
  'DB_WRITE_FAILED',
  'DB_VERSION_CONFLICT',
  'DB_CORRUPT',
  'DB_MIGRATION_FAILED',
  'REC_ALREADY_ACTIVE',
  'REC_NOT_ACTIVE',
  'REC_HOOK_FAILED',
  'REC_HOTKEY_CONFLICT',
  'REC_EVENT_BACKLOG',
  'CAP_SCREENSHOT_FAILED',
  'CAP_UIA_UNAVAILABLE',
  'AI_NOT_CONFIGURED',
  'AI_DISABLED',
  'AI_TIMEOUT',
  'AI_NETWORK',
  'AI_AUTH',
  'AI_RATE_LIMITED',
  'AI_SERVER',
  'AI_BAD_RESPONSE',
  'AI_CANCELLED',
  'MASK_LOCKED',
  'SENSITIVE_STATE_INVALID',
  'STEP_NOT_CONFIRMABLE',
  'EXP_PRECHECK_BLOCKED',
  'EXP_PRECHECK_STALE',
  'EXP_MD_CONFIRM_REQUIRED',
  'EXP_BAKE_TIMEOUT',
  'EXP_BAKE_FAILED',
  'EXP_RENDER_FAILED',
  'EXP_WRITE_FAILED',
  'EXP_NO_SPACE',
  'EXP_CANCELLED',
  'SETTINGS_INVALID',
  'STORAGE_ENCRYPTION_UNAVAILABLE',
  'SAMPLE_LOAD_FAILED',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorPayload {
  code: ErrorCode;
  message: string;
  recoverable: boolean;
  detail?: Record<string, unknown>;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: ErrorPayload };

const RECOVERABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'VALIDATION_FAILED',
  'NOT_FOUND',
  'DB_BUSY',
  'DB_VERSION_CONFLICT',
  'REC_ALREADY_ACTIVE',
  'REC_NOT_ACTIVE',
  'REC_HOOK_FAILED',
  'REC_HOTKEY_CONFLICT',
  'REC_EVENT_BACKLOG',
  'CAP_SCREENSHOT_FAILED',
  'CAP_UIA_UNAVAILABLE',
  'AI_NOT_CONFIGURED',
  'AI_DISABLED',
  'AI_TIMEOUT',
  'AI_NETWORK',
  'AI_AUTH',
  'AI_RATE_LIMITED',
  'AI_SERVER',
  'AI_BAD_RESPONSE',
  'AI_CANCELLED',
  'STEP_NOT_CONFIRMABLE',
  'EXP_PRECHECK_BLOCKED',
  'EXP_PRECHECK_STALE',
  'EXP_MD_CONFIRM_REQUIRED',
  'EXP_BAKE_TIMEOUT',
  'EXP_BAKE_FAILED',
  'EXP_WRITE_FAILED',
  'EXP_NO_SPACE',
  'EXP_CANCELLED',
  'SETTINGS_INVALID',
  'SAMPLE_LOAD_FAILED',
]);

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly recoverable: boolean;
  public readonly detail?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, detail?: Record<string, unknown>, recoverable?: boolean) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.recoverable = recoverable ?? RECOVERABLE.has(code);
    this.detail = detail;
  }

  toPayload(): ErrorPayload {
    return {
      code: this.code,
      message: this.message,
      recoverable: this.recoverable,
      ...(this.detail ? { detail: this.detail } : {}),
    };
  }
}

function looksLikeSqliteBusy(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as Error & { code?: unknown }).code;
  return code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED' || /database is locked/i.test(error.message);
}

/** 把任意抛出值归一化为 AppError；未知异常不向界面暴露堆栈和原始细节。 */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (looksLikeSqliteBusy(error)) {
    return new AppError('DB_BUSY', '数据库正忙，请稍后重试。');
  }
  return new AppError('INTERNAL_ERROR', '发生内部错误，请稍后重试。');
}

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail<T = never>(error: AppError | ErrorPayload): Result<T> {
  return { ok: false, error: error instanceof AppError ? error.toPayload() : error };
}

/** 在 IPC handler 边界统一包装：业务代码可以抛 AppError，最终一定变成 Result。 */
export async function toResult<T>(fn: () => Promise<T> | T): Promise<Result<T>> {
  try {
    return ok(await fn());
  } catch (error) {
    return fail<T>(toAppError(error));
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
