import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileText,
  FolderOpen,
  ListChecks,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import type {
  DegradationCode,
  ExportFormat,
  ExportJobView,
  ExportProgress,
  PrecheckResult,
} from '@shared/types';
import { api, errorText, isApiError, unwrap } from '../api';
import { formatFullDate } from '../lib/format';
import { Spinner } from './Bits';
import { Modal } from './Modal';

const FORMATS: Array<{ id: ExportFormat; label: string; hint: string }> = [
  { id: 'pdf', label: 'PDF', hint: 'A4 分页，保留文字颜色、高亮、批注与图片标注（标注已烘焙进图片）。' },
  { id: 'html', label: 'HTML', hint: '单文件自包含，图片与样式内嵌，不依赖外部资源，可离线打开。' },
  {
    id: 'md',
    label: 'Markdown',
    hint: '文字颜色与背景高亮会降级；批注转为文末文字。图片标注与马赛克仍烘焙进 PNG。',
  },
];

const FORMAT_LABEL: Record<ExportFormat, string> = { pdf: 'PDF', html: 'HTML', md: 'Markdown' };

const STATUS_LABEL: Record<ExportJobView['status'], string> = {
  pending: '排队中',
  running: '导出中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

const PHASE_LABEL: Record<ExportProgress['phase'], string> = {
  precheck: '准备中',
  bake: '烘焙截图与标注',
  render: '生成文档',
  write: '写入文件',
  done: '完成',
  failed: '失败',
  cancelled: '已取消',
};

function isActive(job: ExportJobView | null): boolean {
  return job?.status === 'pending' || job?.status === 'running';
}

function fileNameOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

export interface ExportDialogProps {
  open: boolean;
  tutorialId: string;
  onClose: () => void;
  /** 定位预检问题：关闭对话框并选中对应步骤。 */
  onLocateStep: (stepId: string) => void;
  /** 开始导出前调用，确保编辑器里尚未落盘的修改已经保存（返回 false 表示暂不能导出）。 */
  onBeforeStart: () => Promise<boolean>;
}

export function ExportDialog({
  open,
  tutorialId,
  onClose,
  onLocateStep,
  onBeforeStart,
}: ExportDialogProps): ReactNode {
  const [format, setFormat] = useState<ExportFormat>('pdf');
  const [precheck, setPrecheck] = useState<PrecheckResult | null>(null);
  const [precheckLoading, setPrecheckLoading] = useState(false);
  const [precheckError, setPrecheckError] = useState<string | null>(null);
  const [precheckNonce, setPrecheckNonce] = useState(0);
  const [accepted, setAccepted] = useState<DegradationCode[]>([]);

  const [job, setJob] = useState<ExportJobView | null>(null);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [locatedText, setLocatedText] = useState<{ ok: boolean; text: string } | null>(null);

  const [history, setHistory] = useState<ExportJobView[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const jobIdRef = useRef<string | null>(null);
  const jobRef = useRef<ExportJobView | null>(null);
  jobIdRef.current = job?.id ?? null;
  jobRef.current = job;
  const lastProgressRef = useRef<ExportProgress | null>(null);
  lastProgressRef.current = progress;

  async function loadHistory(selectJobId?: string): Promise<void> {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const list = await unwrap(api.export.history(tutorialId));
      setHistory(list);
      const wantedId = selectJobId ?? jobIdRef.current;
      if (wantedId) {
        const row = list.find((item) => item.id === wantedId);
        if (row) setJob(row);
      } else if (!jobRef.current) {
        const active = list.find((item) => item.status === 'pending' || item.status === 'running');
        if (active) {
          setJob(active);
          setProgress({
            jobId: active.id,
            tutorialId: active.tutorialId,
            status: active.status,
            phase: 'precheck',
            message: '导出任务仍在后台进行，正在等待进度…',
          });
        }
      }
    } catch (historyLoadError) {
      setHistoryError(errorText(historyLoadError, '读取导出记录失败。'));
    } finally {
      setHistoryLoading(false);
    }
  }

  // 打开对话框时读取历史记录（含仍在后台运行的任务）。
  useEffect(() => {
    if (!open) return;
    setJob(null);
    jobIdRef.current = null;
    setProgress(null);
    setActionError(null);
    setLocatedText(null);
    void loadHistory();
    // 只在打开时刷新；format/precheck 的依赖变化由下面独立的 effect 处理。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tutorialId]);

  // 打开、切换格式或手动刷新时，由主进程重新读取数据库并计算预检。
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setPrecheckLoading(true);
    setPrecheckError(null);
    setPrecheck(null);
    setAccepted([]);
    (async () => {
      try {
        const result = await unwrap(api.export.precheck(tutorialId, format));
        if (cancelled) return;
        setPrecheck(result);
      } catch (checkError) {
        if (cancelled) return;
        setPrecheckError(errorText(checkError, '预检失败，请稍后重试。'));
        setPrecheck(null);
      } finally {
        if (!cancelled) setPrecheckLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, tutorialId, format, precheckNonce]);

  // 订阅主进程的导出进度；任务进入终态时重新读取记录，拿到产物路径与警告。
  useEffect(() => {
    if (!open) return undefined;
    const off = api.export.onProgress((event) => {
      if (event.tutorialId !== tutorialId) return;
      const current = lastProgressRef.current;
      if (current && current.jobId !== event.jobId && isActive(jobRef.current)) return;
      setProgress(event);
      if (event.status === 'completed' || event.status === 'failed' || event.status === 'cancelled') {
        void loadHistory(event.jobId);
        void unwrap(api.export.history(tutorialId))
          .then((list) => {
            setHistory(list);
            const row = list.find((item) => item.id === event.jobId);
            if (row) setJob(row);
          })
          .catch(() => undefined);
      }
    });
    return off;
    // loadHistory 与 tutorialId 的闭包在此 effect 生命周期内保持可用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tutorialId]);

  const running = isActive(job);
  const degradations = precheck?.degradations ?? [];
  const allAccepted = format !== 'md' || degradations.every((item) => accepted.includes(item.code));
  const issueCount = precheck?.issues.filter((item) => item.severity === 'block').length ?? 0;
  const canStart = open && !starting && !running && precheck !== null && !precheck.blocked && allAccepted;

  function toggleAccepted(code: DegradationCode): void {
    setAccepted((prev) => (prev.includes(code) ? prev.filter((item) => item !== code) : [...prev, code]));
  }

  function acceptAll(): void {
    setAccepted(degradations.map((item) => item.code));
  }

  function handleFormatChange(next: ExportFormat): void {
    if (running || starting) return;
    if (next === format) return;
    setFormat(next);
    setActionError(null);
    setLocatedText(null);
  }

  function resetForStartError(): void {
    setPrecheckNonce((value) => value + 1);
  }

  async function startExport(): Promise<void> {
    if (!precheck || !canStart) return;
    setStarting(true);
    setActionError(null);
    setLocatedText(null);
    try {
      const allowed = await onBeforeStart();
      if (!allowed) {
        setActionError('当前步骤还有未保存的修改或保存冲突，请先处理后再导出。');
        return;
      }
      const created = await unwrap(
        api.export.start({
          tutorialId,
          format,
          fingerprint: precheck.fingerprint,
          acceptedDegradations: format === 'md' ? accepted : [],
        }),
      );
      setJob(created);
      jobIdRef.current = created.id;
      const latest = lastProgressRef.current;
      setProgress(
        latest && latest.jobId === created.id
          ? latest
          : {
              jobId: created.id,
              tutorialId,
              status: created.status,
              phase: 'precheck',
              message: '已通过预检，等待开始导出…',
            },
      );
      void loadHistory(created.id);
    } catch (startError) {
      setActionError(errorText(startError, '开始导出失败，请稍后重试。'));
      if (
        isApiError(startError) &&
        (startError.code === 'EXP_PRECHECK_BLOCKED' ||
          startError.code === 'EXP_PRECHECK_STALE' ||
          startError.code === 'EXP_MD_CONFIRM_REQUIRED' ||
          startError.code === 'VALIDATION_FAILED')
      ) {
        if (startError.code !== 'VALIDATION_FAILED') resetForStartError();
      }
      void loadHistory();
    } finally {
      setStarting(false);
    }
  }

  async function cancelExport(): Promise<void> {
    const current = jobRef.current;
    if (!current || !isActive(current) || cancelling) return;
    setCancelling(true);
    setActionError(null);
    try {
      const updated = await unwrap(api.export.cancel(current.id));
      setJob(updated);
    } catch (cancelError) {
      setActionError(errorText(cancelError, '取消导出失败，请稍后重试。'));
    } finally {
      setCancelling(false);
    }
  }

  async function locate(target: ExportJobView): Promise<void> {
    setLocatedText(null);
    try {
      await unwrap(api.export.locateFile(target.id));
      setLocatedText({ ok: true, text: `已在文件管理器中定位：${fileNameOf(target.filePath ?? '')}` });
    } catch (locateError) {
      setLocatedText({
        ok: false,
        text: errorText(locateError, '定位文件失败；文件可能已被移动或删除。'),
      });
    }
  }

  const progressForJob = progress && job && progress.jobId === job.id ? progress : null;
  const showProgress =
    progressForJob ??
    (running && job
      ? {
          jobId: job.id,
          tutorialId,
          status: job.status,
          phase: 'precheck' as const,
          message: '导出任务正在后台进行…',
        }
      : null);

  return (
    <Modal
      open={open}
      title="预检与导出"
      onClose={onClose}
      width={780}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            {running ? '关闭（后台继续导出）' : '关闭'}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void startExport()}
            disabled={!canStart}
            data-testid="export-start"
          >
            {starting ? <Spinner size={14} /> : <Download size={15} aria-hidden="true" />}
            {starting ? '正在开始…' : `开始导出 ${FORMAT_LABEL[format]}`}
          </button>
        </>
      }
    >
      <div className="export-dialog">
        <div className="export-formats" role="tablist" aria-label="导出格式">
          {FORMATS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={format === item.id}
              className={`export-format${format === item.id ? ' active' : ''}`}
              onClick={() => handleFormatChange(item.id)}
              disabled={running || starting}
            >
              {item.label}
            </button>
          ))}
        </div>
        <p className="export-format-hint">{FORMATS.find((item) => item.id === format)?.hint}</p>

        <section className="export-precheck" aria-label="导出前预检">
          <div className="export-section-head">
            <h4>
              <ListChecks size={16} aria-hidden="true" />
              预检结果
            </h4>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => {
                setPrecheckNonce((value) => value + 1);
                void loadHistory();
              }}
              disabled={precheckLoading || running}
            >
              <RefreshCw size={13} aria-hidden="true" />
              重新预检
            </button>
          </div>

          {precheckLoading && (
            <p className="export-precheck-loading">
              <Spinner size={14} /> 正在由主进程重新读取教程并检查…
            </p>
          )}
          {precheckError && (
            <div className="export-banner error" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{precheckError}</span>
            </div>
          )}
          {!precheckLoading && precheck && (
            <>
              {precheck.blocked ? (
                <div className="export-banner error" role="alert" data-testid="export-blocked">
                  <XCircle size={16} aria-hidden="true" />
                  <span>
                    不能导出：发现 <strong>{issueCount}</strong> 项阻断问题，请逐项修复后重新预检。
                  </span>
                </div>
              ) : (
                <div className="export-banner ok" data-testid="export-ready">
                  <CheckCircle2 size={16} aria-hidden="true" />
                  <span>预检通过：没有阻断项，可以导出为 {FORMAT_LABEL[format]}。</span>
                </div>
              )}

              {precheck.issues.length > 0 && (
                <ul className="export-issues">
                  {precheck.issues.map((issue, index) => (
                    <li
                      key={`${issue.rule}-${issue.stepId ?? 'tutorial'}-${index}`}
                      className={`export-issue ${issue.severity}`}
                    >
                      <span className="export-issue-badge">
                        {issue.severity === 'block' ? '阻断' : issue.severity === 'warn' ? '警告' : '提示'}
                      </span>
                      <span className="export-issue-rule">{issue.rule}</span>
                      <span className="export-issue-text">{issue.message}</span>
                      {issue.stepId && (
                        <button
                          type="button"
                          className="btn ghost small export-locate-step"
                          onClick={() => onLocateStep(issue.stepId as string)}
                        >
                          定位步骤
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {precheck.issues.length === 0 && (
                <p className="muted small export-no-issues">
                  没有警告或提示项，标题、步骤描述、截图与敏感自查均已就绪。
                </p>
              )}
            </>
          )}
        </section>

        {format === 'md' && precheck && !precheck.blocked && degradations.length > 0 && (
          <section className="export-degrade" aria-label="Markdown 降级确认">
            <div className="export-section-head">
              <h4>
                <AlertTriangle size={16} aria-hidden="true" />
                Markdown 降级项（需逐项确认）
              </h4>
              <button type="button" className="btn ghost small" onClick={acceptAll} disabled={allAccepted}>
                全部确认
              </button>
            </div>
            <p className="muted small">
              Markdown 不支持以下版式，导出后这些效果不会保留。图片上的标注与马赛克仍会烘焙进 PNG，
              不会降级。请确认后再开始导出。
            </p>
            {degradations.map((item) => (
              <label key={item.code} className="export-degrade-item">
                <input
                  type="checkbox"
                  checked={accepted.includes(item.code)}
                  onChange={() => toggleAccepted(item.code)}
                  aria-label={`确认降级：${item.label}`}
                />
                <span className="export-degrade-body">
                  <strong>
                    {item.label} <code>{item.code}</code>
                  </strong>
                  <span>{item.description}</span>
                  <span className="muted small">受影响步骤：第 {item.stepNumbers.join('、')} 步</span>
                </span>
              </label>
            ))}
            {!allAccepted && (
              <p className="export-degrade-tip muted small">还有未确认的降级项，暂时不能开始导出。</p>
            )}
          </section>
        )}

        {actionError && (
          <div className="export-banner error" role="alert">
            <AlertTriangle size={15} aria-hidden="true" />
            <span>{actionError}</span>
          </div>
        )}

        {job && showProgress && (
          <section className="export-progress" aria-live="polite" aria-label="导出进度">
            {running ? (
              <>
                <div className="export-progress-head">
                  <strong>
                    <Spinner size={14} /> {PHASE_LABEL[showProgress.phase]} · {FORMAT_LABEL[job.format]}
                  </strong>
                  {format === 'md' && accepted.length > 0 && (
                    <span className="muted small">已确认降级项：{accepted.length}</span>
                  )}
                </div>
                <p className="export-progress-message">{showProgress.message}</p>
                <div className="export-progress-bar" aria-hidden="true">
                  <span style={{ width: `${progressPercent(showProgress)}%` }} />
                </div>
                <div className="export-progress-foot">
                  <span className="muted small">
                    {showProgress.stepNumber && showProgress.totalSteps
                      ? `第 ${showProgress.stepNumber} / ${showProgress.totalSteps} 步`
                      : '导出进行中'}
                  </span>
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => void cancelExport()}
                    disabled={cancelling}
                  >
                    {cancelling ? '正在取消…' : '取消导出'}
                  </button>
                </div>
              </>
            ) : job.status === 'completed' ? (
              <>
                <div className="export-result-line ok">
                  <CheckCircle2 size={16} aria-hidden="true" />
                  <strong>导出完成</strong>
                </div>
                {job.filePath && (
                  <p className="export-result-path" title={job.filePath}>
                    {job.filePath}
                  </p>
                )}
                {job.warnings.length > 0 && (
                  <ul className="export-warnings">
                    {job.warnings.map((warning, index) => (
                      <li key={`${job.id}-warn-${index}`}>{warning}</li>
                    ))}
                  </ul>
                )}
                <div className="export-progress-foot">
                  <button
                    type="button"
                    className="btn soft small"
                    onClick={() => void locate(job)}
                    disabled={!job.filePath}
                  >
                    <FolderOpen size={14} aria-hidden="true" />
                    定位文件
                  </button>
                </div>
              </>
            ) : job.status === 'failed' ? (
              <>
                <div className="export-result-line error">
                  <XCircle size={16} aria-hidden="true" />
                  <strong>导出失败</strong>
                  {job.errorCode && <code>{job.errorCode}</code>}
                </div>
                <p className="export-progress-message">
                  {progressForJob?.message || '导出没有生成文件；请查看错误码并重试，或重新预检后再试。'}
                </p>
              </>
            ) : (
              <>
                <div className="export-result-line muted">
                  <FileText size={16} aria-hidden="true" />
                  <strong>已取消导出</strong>
                </div>
                <p className="export-progress-message">导出已取消，没有保留半成品文件。</p>
              </>
            )}
          </section>
        )}

        {locatedText && (
          <p className={`export-located${locatedText.ok ? ' ok' : ' error'}`} role="status">
            {locatedText.text}
          </p>
        )}

        <section className="export-history" aria-label="导出记录">
          <div className="export-section-head">
            <h4>
              <FileText size={16} aria-hidden="true" />
              导出记录
            </h4>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => void loadHistory()}
              disabled={historyLoading}
            >
              <RefreshCw size={13} aria-hidden="true" />
              刷新记录
            </button>
          </div>
          {historyError && <p className="export-banner error">{historyError}</p>}
          {history.length === 0 && !historyLoading && !historyError && (
            <p className="muted small">还没有导出记录。成功导出的文件会保存在本机，可在这里再次定位。</p>
          )}
          {history.length > 0 && (
            <ul className="export-history-list">
              {history.map((item) => (
                <li key={item.id} className="export-history-item">
                  <div className="export-history-main">
                    <span className={`export-history-status ${item.status}`}>
                      {STATUS_LABEL[item.status]}
                    </span>
                    <span className="export-history-format">{FORMAT_LABEL[item.format]}</span>
                    <span className="export-history-name" title={item.filePath ?? undefined}>
                      {item.filePath ? fileNameOf(item.filePath) : '（未生成文件）'}
                    </span>
                    {item.status === 'failed' && item.errorCode && <code>{item.errorCode}</code>}
                    {item.warnings.length > 0 && (
                      <span className="export-history-warn" title={item.warnings.join('\n')}>
                        {item.warnings.length} 条警告
                      </span>
                    )}
                  </div>
                  <div className="export-history-foot">
                    <span className="muted small">{formatFullDate(item.completedAt ?? item.createdAt)}</span>
                    {item.status === 'completed' && item.filePath && (
                      <button type="button" className="btn ghost small" onClick={() => void locate(item)}>
                        <FolderOpen size={13} aria-hidden="true" />
                        定位文件
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small export-note">
            导出由主进程重新读取数据库并重新预检；预览中的未保存改动不会进入导出，请确认已保存并完成所有步骤的确认与敏感自查。
          </p>
        </section>
      </div>
    </Modal>
  );
}

function progressPercent(progress: ExportProgress): number {
  if (progress.status === 'completed' || progress.phase === 'done') return 100;
  switch (progress.phase) {
    case 'precheck':
      return 8;
    case 'bake': {
      const total = progress.totalSteps ?? 0;
      const done = progress.stepNumber ?? 0;
      return total > 0 ? 12 + Math.round((done / total) * 60) : 20;
    }
    case 'render':
      return 78;
    case 'write':
      return 92;
    default:
      return progress.status === 'running' ? 10 : 0;
  }
}
