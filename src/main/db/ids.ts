import { randomBytes } from 'node:crypto';

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const ID_LENGTH = 12;

/** 生成带前缀的 12 位随机 id，符合 shared/schemas/common 中的 prefixedIdSchema。 */
export function newId(prefix: 'tut' | 'ses' | 'stp' | 'rev' | 'run' | 'exp' | 'shp' | 'cmt' | 'img'): string {
  const bytes = randomBytes(ID_LENGTH);
  let result = '';
  for (const byte of bytes) result += ID_ALPHABET[byte % ID_ALPHABET.length];
  return `${prefix}_${result}`;
}
