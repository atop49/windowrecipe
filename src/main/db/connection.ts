import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { MIGRATIONS, type Migration } from './migrations';

export type Db = Database.Database;

export interface OpenDatabaseOptions {
  /** 迁移前备份目录；默认是数据库文件同级的 backups/。内存库不备份。 */
  backupDirectory?: string;
  /** 仅供测试注入时钟与备份文件名。 */
  now?: () => number;
  /** 仅供测试注入迁移序列；默认使用真实的 MIGRATIONS。 */
  migrations?: readonly Migration[];
}

export interface OpenDatabaseResult {
  db: Db;
  backupPath: string | null;
  migratedFrom: number;
  migratedTo: number;
}

function getUserVersion(db: Db): number {
  const value = db.pragma('user_version', { simple: true });
  return typeof value === 'number' ? value : 0;
}

/** 在事务中按版本顺序迁移；任一迁移失败整体回滚，user_version 不前进。 */
function latestVersionOf(migrations: readonly Migration[]): number {
  return migrations.reduce((max, migration) => Math.max(max, migration.version), 0);
}

export function runMigrations(
  db: Db,
  migrations: readonly Migration[] = MIGRATIONS,
): { from: number; to: number } {
  const from = getUserVersion(db);
  const latest = latestVersionOf(migrations);
  if (from > latest) {
    throw new Error(`数据库版本 ${from} 高于程序支持的 ${latest}，请升级应用后再打开`);
  }
  for (const migration of migrations) {
    if (migration.version <= getUserVersion(db)) continue;
    const apply = db.transaction(() => {
      db.exec(migration.sql);
      db.pragma(`user_version = ${migration.version}`);
    });
    apply.immediate();
  }
  return { from, to: getUserVersion(db) };
}

/**
 * 打开应用数据库：WAL、外键、busy_timeout=5000；已有数据库需要升级时，先 checkpoint 再复制一份
 * windowrecipe-<timestamp>-v<oldVersion>.db 到 backups/，然后才执行迁移。
 */
export function openDatabase(filePath: string, options: OpenDatabaseOptions = {}): OpenDatabaseResult {
  const memory = filePath === ':memory:';
  if (!memory) mkdirSync(dirname(filePath), { recursive: true });
  const migrations = options.migrations ?? MIGRATIONS;
  const latest = latestVersionOf(migrations);

  let backupPath: string | null = null;
  const existed = !memory && existsSync(filePath) && statSync(filePath).size > 0;
  if (existed) {
    const probe = new Database(filePath, { fileMustExist: true });
    try {
      const version = getUserVersion(probe);
      if (version > 0 && version < latest) {
        // 先把 WAL 合并回主库，保证备份文件包含已提交的全部数据。
        probe.pragma('wal_checkpoint(TRUNCATE)');
        const backupDir = options.backupDirectory ?? join(dirname(filePath), 'backups');
        mkdirSync(backupDir, { recursive: true });
        const stamp = new Date(options.now?.() ?? Date.now()).toISOString().replace(/[:.]/g, '-');
        backupPath = join(backupDir, `${basename(filePath, '.db')}-${stamp}-v${version}.db`);
        copyFileSync(filePath, backupPath);
      }
    } finally {
      probe.close();
    }
  }

  const db = new Database(filePath);
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  if (!memory) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }

  let migratedFrom = 0;
  let migratedTo = 0;
  try {
    const migration = runMigrations(db, migrations);
    migratedFrom = migration.from;
    migratedTo = migration.to;
  } catch (error) {
    db.close();
    throw error;
  }
  return { db, backupPath, migratedFrom, migratedTo };
}

/** SQLite 错误码辅助：判断唯一约束、外键约束、锁等待等错误而不依赖驱动内部类。 */
export function sqliteErrorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return null;
}
