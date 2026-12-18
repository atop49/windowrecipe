import { z } from 'zod';

/** 带前缀的 12 位随机 ID（tut_ / stp_ / ses_ / …）。 */
export function prefixedIdSchema(prefix: 'tut' | 'ses' | 'stp' | 'rev' | 'run' | 'job' | 'img'): z.ZodString {
  return z.string().regex(new RegExp(`^${prefix}_[a-z0-9]{12}$`), `id 必须是 ${prefix}_ 加 12 位随机串`);
}

export const epochMsSchema = z.number().int().nonnegative();
