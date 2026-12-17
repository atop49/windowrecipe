import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../../shared/errors';
import type { DataPaths } from '../paths';
import type { StepRepository } from '../db/stepRepository';
import type { TutorialRepository } from '../db/tutorialRepository';
import type {
  Tutorial,
  TutorialDetail,
  TutorialFilter,
  TutorialSummary,
  TutorialView,
} from '../../shared/schemas/tutorial';

export const TUTORIAL_ID_RE = /^tut_[a-z0-9]{12}$/;
export const PURGE_CONFIRMATION = '彻底删除';

export interface TutorialListQuery {
  query?: string;
  filter?: TutorialFilter;
  view?: TutorialView;
}

/** 教程库应用服务：列表筛选、详情、重命名、软删除、恢复与彻底删除。 */
export class TutorialService {
  constructor(
    private readonly tutorials: TutorialRepository,
    private readonly steps: StepRepository,
    private readonly paths: DataPaths,
    private readonly now: () => number = Date.now,
  ) {}

  private assertId(id: string): void {
    if (!TUTORIAL_ID_RE.test(id)) throw new AppError('VALIDATION_FAILED', '教程编号格式不正确。');
  }

  list(input: TutorialListQuery = {}): TutorialSummary[] {
    const view: TutorialView = input.view === 'trash' ? 'trash' : 'library';
    const filter: TutorialFilter =
      input.filter === 'draft' || input.filter === 'exported' ? input.filter : 'all';
    const query = (input.query ?? '').trim().toLowerCase();
    const rows = this.tutorials.list(view, filter);
    if (!query) return rows;
    return rows.filter(
      (item) => item.title.toLowerCase().includes(query) || item.summary.toLowerCase().includes(query),
    );
  }

  get(id: string): TutorialDetail {
    this.assertId(id);
    const tutorial = this.tutorials.get(id);
    if (!tutorial) throw new AppError('NOT_FOUND', '教程不存在或已被彻底删除。');
    return { tutorial, steps: this.steps.listActive(id) };
  }

  rename(id: string, rawTitle: string): Tutorial {
    this.assertId(id);
    const title = rawTitle.trim();
    if (!title) throw new AppError('VALIDATION_FAILED', '教程标题不能为空。');
    if (title.length > 80) throw new AppError('VALIDATION_FAILED', '教程标题不能超过 80 个字符。');
    const updated = this.tutorials.rename(id, title, this.now());
    if (!updated) throw new AppError('NOT_FOUND', '教程不存在或已删除。');
    return updated;
  }

  /** 手动简介只接受非空短文本；标题与简介的人工编辑会锁定来源，AI 后续不覆盖。 */
  updateSummary(id: string, rawSummary: string): Tutorial {
    this.assertId(id);
    const summary = rawSummary.trim();
    if (summary.length > 300) throw new AppError('VALIDATION_FAILED', '教程简介不能超过 300 个字符。');
    const updated = this.tutorials.setSummary(id, summary, this.now());
    if (!updated) throw new AppError('NOT_FOUND', '教程不存在或已删除。');
    return updated;
  }

  softDelete(id: string): { deleted: true } {
    this.assertId(id);
    const tutorial = this.tutorials.get(id);
    if (!tutorial) throw new AppError('NOT_FOUND', '教程不存在。');
    if (!this.tutorials.softDelete(id, this.now())) {
      throw new AppError('NOT_FOUND', '教程已在回收站中。');
    }
    return { deleted: true };
  }

  restore(id: string): Tutorial {
    this.assertId(id);
    const tutorial = this.tutorials.get(id);
    if (!tutorial) throw new AppError('NOT_FOUND', '教程不存在。');
    if (!this.tutorials.restore(id, this.now())) {
      throw new AppError('NOT_FOUND', '教程不在回收站中。');
    }
    return this.tutorials.get(id) ?? tutorial;
  }

  /** 仅允许彻底删除回收站中的教程；必须传入固定确认词，由 UI 的二次确认弹窗给出。 */
  purge(id: string, confirmation: string): { purged: true } {
    this.assertId(id);
    if (confirmation !== PURGE_CONFIRMATION) {
      throw new AppError('VALIDATION_FAILED', '确认词不匹配，未执行彻底删除。');
    }
    const tutorial = this.tutorials.get(id);
    if (!tutorial) throw new AppError('NOT_FOUND', '教程不存在。');
    if (!tutorial.deletedAt) throw new AppError('VALIDATION_FAILED', '只能彻底删除回收站中的教程。');
    // 外键 ON DELETE CASCADE 会同步清理步骤、录音会话与导出记录；单条 DELETE 本身即原子。
    this.tutorials.purge(id);
    // 数据库记录已删除后清理截图目录；清理失败不影响删除结果（孤儿文件不参与导出）。
    try {
      rmSync(join(this.paths.tutorialsAssetsDir, id), { recursive: true, force: true });
    } catch {
      /* 忽略清理失败 */
    }
    return { purged: true };
  }
}
