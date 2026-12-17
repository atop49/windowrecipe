import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { FileText, FolderDown, FolderOpen, RefreshCw } from 'lucide-react';
import type { ExportJobView } from '@shared/types';
import { api, errorText, unwrap } from '../api';
import { EmptyState, ErrorBanner, LoadingBlock, Spinner } from './Bits';
import { formatFullDate } from '../lib/format';

const STATUS_LABEL: Record<ExportJobView['status'], string> = {
  pending: '等待中',
  running: '导出中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

function baseName(filePath: string | null): string {
  if (!filePath) return '';
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

export function ExportsPage(): ReactNode {
  const navigate = useNavigate();
  const [jobs, setJobs] = useState<ExportJobView[] | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [locating, setLocating] = useState<string | null>(null);

  const load = async (): Promise<void> => {
    setRefreshing(true);
    setError(null);
    try {
      const [history, library, trash] = await Promise.all([
        unwrap(api.export.history()),
        unwrap(api.tutorials.list({ view: 'library', filter: 'all' })),
        unwrap(api.tutorials.list({ view: 'trash', filter: 'all' })),
      ]);
      const map: Record<string, string> = {};
      for (const item of [...library, ...trash]) map[item.id] = item.title;
      setTitles(map);
      setJobs(history);
    } catch (err) {
      setError(errorText(err, '导出记录加载失败。'));
      setJobs((previous) => previous ?? []);
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const locate = async (job: ExportJobView): Promise<void> => {
    if (locating) return;
    setLocating(job.id);
    setError(null);
    try {
      await unwrap(api.export.locateFile(job.id));
    } catch (err) {
      setError(errorText(err, '无法定位导出文件。'));
    } finally {
      setLocating(null);
    }
  };

  const ordered = useMemo(() => [...(jobs ?? [])].sort((a, b) => b.createdAt - a.createdAt), [jobs]);

  return (
    <section className="exports-page">
      <div className="hero hero-compact">
        <div className="hero-copy">
          <div className="eyebrow">
            <FolderDown size={14} aria-hidden="true" />
            导出记录
          </div>
          <h1>所有导出成品都在这里</h1>
          <p>
            最近 50 次 PDF / HTML / Markdown 导出记录。产物保存在本机 exports
            目录，不随教程删除；可从这里定位文件。
          </p>
        </div>
        <div className="hero-actions">
          <button type="button" className="btn ghost" disabled={refreshing} onClick={() => void load()}>
            <RefreshCw size={15} className={refreshing ? 'spin' : ''} aria-hidden="true" />
            刷新记录
          </button>
        </div>
      </div>

      {error ? <ErrorBanner message={error} /> : null}

      {jobs === null ? (
        <LoadingBlock label="正在读取导出记录…" />
      ) : ordered.length === 0 ? (
        <EmptyState icon={<FolderDown size={28} />} title="还没有导出记录">
          <p>打开任意教程，在右上角点击「预检与导出」，选择格式后即可生成 PDF、HTML 或 Markdown 成品。</p>
          <button type="button" className="btn primary" onClick={() => navigate('/')}>
            去教程库
          </button>
        </EmptyState>
      ) : (
        <div className="card exports-card">
          <div className="exports-list" role="table" aria-label="导出记录">
            <div className="export-row export-row-head" role="row">
              <span>教程 / 成品</span>
              <span>格式</span>
              <span>状态</span>
              <span>时间</span>
              <span>操作</span>
            </div>
            {ordered.map((job) => {
              const tutorialTitle = titles[job.tutorialId];
              const done = job.status === 'completed' && job.filePath;
              return (
                <div className="export-row" role="row" key={job.id}>
                  <div className="export-main">
                    <strong>{tutorialTitle ?? '已删除或不存在的教程'}</strong>
                    {job.filePath ? (
                      <span className="export-file" title={job.filePath}>
                        <FileText size={13} aria-hidden="true" />
                        {baseName(job.filePath)}
                      </span>
                    ) : job.errorCode ? (
                      <span className="export-error">错误代码：{job.errorCode}</span>
                    ) : (
                      <span className="export-muted">尚未生成文件</span>
                    )}
                  </div>
                  <span className="export-format">
                    {job.format === 'md' ? 'MD' : job.format.toUpperCase()}
                  </span>
                  <span className={`chip export-status ${job.status}`}>
                    {STATUS_LABEL[job.status] ?? job.status}
                  </span>
                  <span className="export-time">{formatFullDate(job.createdAt)}</span>
                  <div className="export-actions">
                    {done ? (
                      <button
                        type="button"
                        className="btn ghost small"
                        disabled={locating === job.id}
                        onClick={() => void locate(job)}
                      >
                        {locating === job.id ? (
                          <Spinner size={13} />
                        ) : (
                          <FolderOpen size={14} aria-hidden="true" />
                        )}
                        定位文件
                      </button>
                    ) : null}
                    {tutorialTitle ? (
                      <button
                        type="button"
                        className="btn ghost small"
                        onClick={() => navigate(`/editor/${job.tutorialId}`)}
                      >
                        打开教程
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <p className="exports-foot">
        导出文件路径从记录中读取；如果文件已被移动或删除，定位会提示失败，请重新导出。
      </p>
    </section>
  );
}
