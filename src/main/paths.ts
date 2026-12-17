import { join } from 'node:path';

export interface DataPaths {
  userDataDir: string;
  databaseFile: string;
  backupsDir: string;
  assetsDir: string;
  tutorialsAssetsDir: string;
  samplesAssetsDir: string;
  bakedAssetsDir: string;
  exportsDir: string;
  logsDir: string;
}

/** 数据目录约定见方案 §3.5：所有相对截图路径都相对 <userData>/assets/。 */
export function buildDataPaths(userDataDir: string): DataPaths {
  const assetsDir = join(userDataDir, 'assets');
  return {
    userDataDir,
    databaseFile: join(userDataDir, 'windowrecipe.db'),
    backupsDir: join(userDataDir, 'backups'),
    assetsDir,
    tutorialsAssetsDir: join(assetsDir, 'tutorials'),
    samplesAssetsDir: join(assetsDir, 'samples'),
    bakedAssetsDir: join(assetsDir, 'baked'),
    exportsDir: join(userDataDir, 'exports'),
    logsDir: join(userDataDir, 'logs'),
  };
}

/** 解析并限制相对截图路径，拒绝绝对路径与 .. 穿越。 */
export function resolveAssetPath(assetsDir: string, relativePath: string): string | null {
  const normalized = relativePath.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null;
  const parts = normalized.split('/');
  if (parts.some((part) => part === '..' || part === '' || part === '.')) return null;
  return join(assetsDir, ...parts);
}

export function toAssetRelativePath(relativePath: string): string {
  return relativePath.replace(/\\/g, '/');
}
