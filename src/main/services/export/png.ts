const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface PngSize {
  width: number;
  height: number;
}

/**
 * 最小 PNG 结构校验：签名 + 首个 chunk 必须为 IHDR + 宽高在允许范围。
 * 不依赖原生图像库，便于在普通 Node 测试与主进程共享。
 */
export function readPngSize(buffer: Buffer): PngSize | null {
  if (!buffer || buffer.length < 45) return null;
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buffer.readUInt32BE(8) !== 13) return null;
  if (buffer.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0 || width > 100_000 || height > 100_000) return null;
  // 末尾必须是完整的 IEND chunk（4 字节长度 + IEND + 4 字节 CRC），
  // 防止把尾部被截断的文件当作有效 PNG。
  if (
    buffer.readUInt32BE(buffer.length - 12) !== 0 ||
    buffer.toString('ascii', buffer.length - 8, buffer.length - 4) !== 'IEND'
  ) {
    return null;
  }
  return { width, height };
}

export function pngDataUrl(buffer: Buffer): string {
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

export function pngFromDataUrl(dataUrl: string): Buffer | null {
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix)) return null;
  try {
    const buffer = Buffer.from(dataUrl.slice(prefix.length), 'base64');
    return readPngSize(buffer) ? buffer : null;
  } catch {
    return null;
  }
}
