import type { KeyboardEvent, ReactNode } from 'react';
import { Pencil, RotateCcw, Trash2 } from 'lucide-react';
import type { TutorialSummary } from '@shared/types';
import { api } from '../api';
import { formatRelative } from '../lib/format';

export function TutorialCard({
  summary,
  trash = false,
  busy = false,
  onOpen,
  onRename,
  onDelete,
  onRestore,
  onPurge,
}: {
  summary: TutorialSummary;
  trash?: boolean;
  busy?: boolean;
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
  onRestore: () => void;
  onPurge: () => void;
}): ReactNode {
  const cover = summary.coverPath ? api.assets.toUrl(summary.coverPath) : null;

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen();
    }
  };
  const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation();

  return (
    <article
      className={`tcard${trash ? ' is-trash' : ''}${busy ? ' is-busy' : ''}`}
      onClick={() => {
        if (!busy) onOpen();
      }}
      onKeyDown={onKeyDown}
      role="button"
      tabIndex={0}
      aria-label={`打开教程：${summary.title}`}
    >
      <div className="tcard-cover">
        {cover ? (
          <img src={cover} alt="" loading="lazy" draggable={false} />
        ) : (
          <div className="tcard-art" aria-hidden="true">
            <div className="tcard-art-bar">
              <i />
              <i />
              <i />
            </div>
            <span />
            <span className="short" />
            <span className="shorter" />
          </div>
        )}
        <div className="tcard-badges">
          {summary.isSample ? <span className="chip sample">示例</span> : null}
          {summary.derivedStatus === 'exported' ? (
            <span className="chip exported">已导出</span>
          ) : (
            <span className="chip draft">草稿</span>
          )}
        </div>
      </div>
      <div className="tcard-body">
        <h3 title={summary.title}>{summary.title || '未命名教程'}</h3>
        <p className="tcard-summary">{summary.summary || '还没有摘要，打开教程查看步骤。'}</p>
        <div className="tcard-meta">
          <span>{summary.stepCount} 个步骤</span>
          <span className="dot" />
          <span>
            已确认 {summary.confirmedCount}/{summary.stepCount}
          </span>
          <span className="dot" />
          <span>{formatRelative(summary.updatedAt)}</span>
        </div>
        <div className="tcard-actions">
          {trash ? (
            <>
              <button
                type="button"
                className="btn small ghost"
                disabled={busy}
                onClick={(event) => {
                  stop(event);
                  onRestore();
                }}
              >
                <RotateCcw size={14} aria-hidden="true" />
                恢复
              </button>
              <button
                type="button"
                className="btn small danger-ghost"
                disabled={busy}
                onClick={(event) => {
                  stop(event);
                  onPurge();
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
                彻底删除
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn small ghost"
                disabled={busy}
                onClick={(event) => {
                  stop(event);
                  onRename();
                }}
              >
                <Pencil size={14} aria-hidden="true" />
                重命名
              </button>
              <button
                type="button"
                className="btn small danger-ghost"
                disabled={busy}
                onClick={(event) => {
                  stop(event);
                  onDelete();
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
                移入回收站
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}
