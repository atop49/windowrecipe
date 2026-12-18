import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Clock,
  FolderDown,
  Gauge,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { AiRunRecord, OverviewData } from '@shared/types';
import { api, errorText, unwrap } from '../api';
import { formatRelative } from '../lib/format';
import { ErrorBanner, LoadingBlock, Spinner } from './Bits';

const RUN_KIND_LABEL: Record<AiRunRecord['kind'], string> = {
  draft: '初稿生成',
  cover: '封面/摘要',
  review: 'AI 帮检查',
  organize: '整理建议',
  deep_draft: '深度成稿',
};

const RUN_STATUS_LABEL: Record<AiRunRecord['status'], string> = {
  running: '进行中',
  completed: '完成',
  failed: '失败',
  cancelled: '已取消',
};

function percentOrDash(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

function latencyText(ms: number | null): string {
  if (ms === null) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
  return `${ms} ms`;
}

function MetricRow({ label, value, hint }: { label: string; value: ReactNode; hint?: string }): ReactNode {
  return (
    <div className="ov-row">
      <span className="ov-row-label">{label}</span>
      <span className="ov-row-value">
        {value}
        {hint && <small>{hint}</small>}
      </span>
    </div>
  );
}

/**
 * A2：本地质量 / AI 使用概览。所有数字来自 OverviewService 的只读 SQLite 查询，
 * 页面不触发任何 AI 或导出任务。
 */
export function OverviewPage(): ReactNode {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      setData(await unwrap(api.overview.get()));
    } catch (loadError) {
      setError(errorText(loadError, '读取本机概览数据失败，请稍后重试。'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const tutorials = data?.tutorials;
  const ai = data?.ai;
  const exports = data?.exports;
  const confirmedRate = tutorials && tutorials.steps > 0 ? tutorials.confirmed / tutorials.steps : null;
  const pendingQuality = tutorials
    ? tutorials.sensitiveUnchecked + tutorials.missingScreenshots + tutorials.draft + tutorials.edited
    : 0;

  return (
    <div className="overview-page" data-testid="overview-page">
      <section className="hero hero-compact">
        <div className="hero-main">
          <div className="hero-eyebrow">
            <Gauge size={15} aria-hidden="true" />
            本地质量概览
          </div>
          <h2>这份教程离可交付还有多远</h2>
          <p>
            只读统计本机教程质量、AI
            调用与导出情况。不联网、不修改任何内容；所有数字均在打开或刷新本页时从本机数据库重新计算。
          </p>
        </div>
        <div className="hero-actions">
          <button
            type="button"
            className="btn ghost"
            onClick={() => void load()}
            disabled={loading}
            data-testid="overview-refresh"
          >
            {loading ? <Spinner size={15} /> : <RefreshCw size={15} aria-hidden="true" />}
            刷新数据
          </button>
        </div>
      </section>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}

      {!data && loading && <LoadingBlock label="正在读取本机质量数据…" />}

      {data && tutorials && ai && exports && (
        <>
          <div className="overview-grid">
            <article className="card overview-card" data-testid="overview-tutorials">
              <header className="overview-card-head">
                <span className="overview-card-icon icon-navy">
                  <BookOpen size={18} aria-hidden="true" />
                </span>
                <div>
                  <h3>教程质量</h3>
                  <p>只统计未在回收站的教程与步骤</p>
                </div>
              </header>
              <div className="ov-progress" aria-label={`已确认比例 ${percentOrDash(confirmedRate)}`}>
                <div className="ov-progress-track">
                  <div
                    className="ov-progress-fill"
                    style={{ width: `${Math.round((confirmedRate ?? 0) * 100)}%` }}
                  />
                </div>
                <span>{percentOrDash(confirmedRate)} 步骤已确认</span>
              </div>
              <div className="ov-rows">
                <MetricRow
                  label="教程总数"
                  value={<strong>{tutorials.total}</strong>}
                  hint={`回收站 ${tutorials.trashed} 篇`}
                />
                <MetricRow
                  label="步骤总数"
                  value={<strong>{tutorials.steps}</strong>}
                  hint={`草稿 ${tutorials.draft} · 已编辑 ${tutorials.edited}`}
                />
                <MetricRow
                  label="整篇就绪"
                  value={<strong>{tutorials.ready}</strong>}
                  hint="所有步骤已确认、敏感自查完成、截图可访问"
                />
              </div>
              <div className="overview-card-foot">
                <Link to="/" className="text-link">
                  去教程库继续编辑 <ArrowRight size={13} aria-hidden="true" />
                </Link>
              </div>
            </article>

            <article className="card overview-card" data-testid="overview-quality">
              <header className="overview-card-head">
                <span className="overview-card-icon icon-amber">
                  <ShieldAlert size={18} aria-hidden="true" />
                </span>
                <div>
                  <h3>待处理质量项</h3>
                  <p>与导出预检同口径，需人工逐项处理</p>
                </div>
              </header>
              <div className="ov-rows">
                <MetricRow
                  label="敏感信息未自查"
                  value={
                    <strong className={tutorials.sensitiveUnchecked > 0 ? 'ov-warn' : ''}>
                      {tutorials.sensitiveUnchecked}
                    </strong>
                  }
                  hint="步骤"
                />
                <MetricRow
                  label="缺少截图"
                  value={
                    <strong className={tutorials.missingScreenshots > 0 ? 'ov-warn' : ''}>
                      {tutorials.missingScreenshots}
                    </strong>
                  }
                  hint="步骤"
                />
                <MetricRow
                  label="尚未确认"
                  value={
                    <strong className={tutorials.draft + tutorials.edited > 0 ? 'ov-warn' : ''}>
                      {tutorials.draft + tutorials.edited}
                    </strong>
                  }
                  hint={`草稿 ${tutorials.draft} · 已编辑 ${tutorials.edited}`}
                />
              </div>
              <div className={`ov-summary ${pendingQuality > 0 ? 'has-pending' : 'all-clear'}`}>
                {pendingQuality > 0 ? (
                  <>
                    <AlertTriangle size={15} aria-hidden="true" />
                    <span>
                      合计待处理项涉及 {pendingQuality}{' '}
                      个步骤计数（同一流程可能同时缺多项）。导出前预检会逐项定位。
                    </span>
                  </>
                ) : (
                  <span>当前没有待处理质量项。导出前仍会重新计算并做完整预检。</span>
                )}
              </div>
              <div className="overview-card-foot">
                <Link to="/exports" className="text-link">
                  去导出记录查看成品 <ArrowRight size={13} aria-hidden="true" />
                </Link>
              </div>
            </article>

            <article className="card overview-card" data-testid="overview-ai">
              <header className="overview-card-head">
                <span className="overview-card-icon icon-blue">
                  <Sparkles size={18} aria-hidden="true" />
                </span>
                <div>
                  <h3>AI 使用情况</h3>
                  <p>来自本机运行记录，不含 API Key 与提示词原文</p>
                </div>
              </header>
              <div className="ov-metrics">
                <div className="ov-metric">
                  <span className="ov-metric-label">成功率</span>
                  <strong className="ov-metric-value">{percentOrDash(ai.successRate)}</strong>
                </div>
                <div className="ov-metric">
                  <span className="ov-metric-label">平均耗时</span>
                  <strong className="ov-metric-value">{latencyText(ai.avgLatencyMs)}</strong>
                </div>
                <div className="ov-metric">
                  <span className="ov-metric-label">总运行</span>
                  <strong className="ov-metric-value">{ai.total}</strong>
                </div>
              </div>
              <div className="ov-rows">
                <MetricRow
                  label="任务结果"
                  value={
                    <span>
                      完成 {ai.completed} · 失败 {ai.failed} · 取消 {ai.cancelled} · 进行中 {ai.running}
                    </span>
                  }
                />
                <MetricRow label="AI 帮检查" value={<strong>{ai.review}</strong>} hint="次" />
                <MetricRow label="整理建议" value={<strong>{ai.organize}</strong>} hint="次" />
              </div>
              <div className="overview-card-foot">
                <Link to="/ai" className="text-link">
                  前往 AI 助手设置 <ArrowRight size={13} aria-hidden="true" />
                </Link>
              </div>
            </article>

            <article className="card overview-card" data-testid="overview-exports">
              <header className="overview-card-head">
                <span className="overview-card-icon icon-green">
                  <FolderDown size={18} aria-hidden="true" />
                </span>
                <div>
                  <h3>导出记录</h3>
                  <p>按本机保留的导出历史任务统计</p>
                </div>
              </header>
              <div className="ov-rows">
                <MetricRow
                  label="导出任务"
                  value={<strong>{exports.total}</strong>}
                  hint={`完成 ${exports.completed} · 失败 ${exports.failed} · 取消 ${exports.cancelled}`}
                />
                <MetricRow
                  label="格式分布"
                  value={
                    <span className="ov-tags">
                      <span className="ov-tag">PDF {exports.pdf}</span>
                      <span className="ov-tag">HTML {exports.html}</span>
                      <span className="ov-tag">Markdown {exports.md}</span>
                    </span>
                  }
                />
              </div>
              <div className="overview-card-foot">
                <Link to="/exports" className="text-link">
                  查看导出记录与文件定位 <ArrowRight size={13} aria-hidden="true" />
                </Link>
              </div>
            </article>
          </div>

          <section className="card overview-runs" data-testid="overview-runs">
            <header className="card-head">
              <div>
                <h2>最近 AI 运行</h2>
                <p>最近 10 次 AI 任务。记录只保留模型、统计与错误码，不保存提示词原文或截图。</p>
              </div>
              <Clock size={16} aria-hidden="true" />
            </header>
            {data.recentRuns.length === 0 ? (
              <p className="muted small">
                还没有 AI 运行记录。配置并启用 AI 后，初稿、检查与整理任务会出现在这里。
              </p>
            ) : (
              <div className="ov-table-wrap">
                <table className="ov-table">
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th>类型</th>
                      <th>模型</th>
                      <th>状态</th>
                      <th>步骤（成功/失败降级）</th>
                      <th>耗时</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recentRuns.map((run) => (
                      <tr key={run.id}>
                        <td title={new Date(run.createdAt).toLocaleString()}>
                          {formatRelative(run.createdAt)}
                        </td>
                        <td>{RUN_KIND_LABEL[run.kind]}</td>
                        <td className="ov-model" title={`${run.provider} / ${run.model}`}>
                          {run.model}
                        </td>
                        <td>
                          <span className={`ov-status status-${run.status}`}>
                            {RUN_STATUS_LABEL[run.status]}
                          </span>
                          {run.errorCode && <span className="ov-error-code">{run.errorCode}</span>}
                        </td>
                        <td>
                          {run.succeededSteps} / {run.fallbackSteps}
                        </td>
                        <td>{latencyText(run.latencyMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="ov-defs">
            <h3>统计口径</h3>
            <ul>
              <li>教程/步骤：教程不含回收站；步骤不含已删除与已合并的步骤。</li>
              <li>
                “整篇就绪”表示该教程至少有一个步骤，且所有步骤均已确认、敏感自查不为“未检查”、截图文件存在可读；它不等同于完整预检，导出前仍会逐项检查内容并重新计算。
              </li>
              <li>
                “待处理质量项”中的四个数字按步骤计数，同一步骤可能同时缺截图且未确认，不能直接相加为步骤数。
              </li>
              <li>
                AI 成功率 = 完成 /（完成 + 失败 + 取消）；平均耗时取有记录耗时的运行均值（包含失败与取消）。AI
                帮检查按整篇或单步各记 1
                次运行，请求步骤数为本次检查覆盖的步骤数，覆盖步骤是否成功不代表发现的问题数。
              </li>
              <li>
                导出记录按数据库当前保留的历史任务统计（最多保留最近 50
                条）；更早的导出即使文件仍在磁盘，也不计入上方数字。
              </li>
              <li>
                本页全部数据由主进程 `OverviewService`
                在本机计算；刷新只重新读取数据库，不修改任何数据、不触发任何网络请求。
              </li>
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
