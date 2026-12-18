import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Combine,
  Download,
  FileText,
  GripVertical,
  History,
  ImageOff,
  ImagePlus,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AiOrganizeApplyResult,
  AiOrganizeSuggestion,
  AiJobProgress,
  AiSettingsView,
  AnnotationJson,
  RichTextDoc,
  SensitiveReview,
  Step,
  StepRevisionView,
  Tutorial,
  TutorialDetail,
} from '@shared/types';
import { referencedCommentIds } from '@shared/rules/richTextOps';
import { api, errorText, isApiError, unwrap } from '../api';
import {
  actionLabel,
  formatClock,
  formatFullDate,
  formatRelative,
  sensitiveLabel,
  sourceLabel,
  workflowLabel,
} from '../lib/format';
import { ErrorBanner, LoadingBlock, NoticeBanner, Spinner } from './Bits';
import { Modal } from './Modal';
import { ExportDialog } from './ExportDialog';
import { AiReviewDialog } from './AiReviewDialog';
import { AiOrganizeDialog } from './AiOrganizeDialog';
import { AiDeepDraftDialog } from './AiDeepDraftDialog';
import { RichTextEditor, type SelectionInfo } from './RichTextEditor';
import { AnnotationEditor } from './AnnotationEditor';
import { effectiveImages } from '@shared/schemas/stepImage';

interface Draft {
  title: string;
  rich: RichTextDoc;
  annotation: AnnotationJson;
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

const REASON_LABELS: Record<string, string> = {
  manual_edit: '人工编辑',
  ai_draft: 'AI 初稿',
  regenerate: '重新生成',
  split: '拆分',
  merge: '合并',
  rollback: '回滚',
};

function cloneDraft(step: Step): Draft {
  return JSON.parse(
    JSON.stringify({ title: step.title, rich: step.richText, annotation: step.annotation }),
  ) as Draft;
}

function sameDraft(a: Draft, b: Draft): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function removeCommentMark(doc: RichTextDoc, commentId: string): RichTextDoc {
  return {
    type: 'doc',
    content: (doc.content ?? []).map((paragraph) => ({
      type: 'paragraph',
      content: (paragraph.content ?? []).map((node) => {
        if (
          !node.marks ||
          !node.marks.some((mark) => mark.type === 'comment' && mark.attrs.commentId === commentId)
        ) {
          return node;
        }
        const marks = node.marks.filter(
          (mark) => !(mark.type === 'comment' && mark.attrs.commentId === commentId),
        );
        return marks.length > 0 ? { ...node, marks } : { type: 'text' as const, text: node.text };
      }),
    })),
  };
}

function draftPlainText(draft: Draft): string {
  return (draft.rich.content ?? [])
    .map((paragraph) => (paragraph.content ?? []).map((node) => node.text).join(''))
    .join('\n');
}

function AiProgressBanner({
  job,
  onCancel,
  onDismiss,
  cancelling,
}: {
  job: AiJobProgress;
  onCancel: () => void;
  onDismiss: () => void;
  cancelling: boolean;
}): ReactNode {
  const running = job.status === 'running';
  const percent = job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0;
  const title =
    job.phase === 'cover'
      ? 'AI 正在生成教程标题与简介'
      : job.phase === 'regenerate'
        ? 'AI 正在重新生成本步'
        : running
          ? 'AI 正在生成初稿'
          : job.status === 'completed'
            ? 'AI 初稿已完成'
            : job.status === 'cancelled'
              ? 'AI 任务已取消'
              : job.status === 'fallback'
                ? 'AI 不可用，已回退本地模板'
                : 'AI 暂不可用';
  return (
    <div className={`ed2-ai-banner tone-${job.status}`} role="status" aria-live="polite">
      <div className="ed2-ai-banner-main">
        <div className="ed2-ai-banner-title">
          {running ? <Spinner size={15} /> : <Sparkles size={15} aria-hidden="true" />}
          <span>{title}</span>
          {job.total > 0 && (
            <span className="muted small">
              {job.done}/{job.total} 步{job.succeeded > 0 ? ` · 已更新 ${job.succeeded}` : ''}
              {job.fallback > 0 ? ` · 保留原文 ${job.fallback}` : ''}
            </span>
          )}
        </div>
        <div className="muted small">{job.message ?? '正在处理…'}</div>
        {running && (
          <div className="ed2-progress" aria-hidden="true">
            <div className="ed2-progress-bar" style={{ width: job.total > 0 ? `${percent}%` : '35%' }} />
          </div>
        )}
      </div>
      <div className="ed2-ai-banner-actions">
        {running ? (
          <button type="button" className="btn ghost small" onClick={onCancel} disabled={cancelling}>
            {cancelling ? '正在取消…' : '取消任务'}
          </button>
        ) : (
          <button type="button" className="btn ghost small" onClick={onDismiss}>
            收起
          </button>
        )}
      </div>
    </div>
  );
}

export function EditorPage(): ReactNode {
  const params = useParams<{ id: string }>();
  const tutorialId = params.id ?? '';

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [tutorial, setTutorial] = useState<Tutorial | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info' | 'warn'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [lastDeletedId, setLastDeletedId] = useState<string | null>(null);

  const [titleDraft, setTitleDraft] = useState('');
  const [summaryDraft, setSummaryDraft] = useState('');
  const [metaSaving, setMetaSaving] = useState<'title' | 'summary' | null>(null);

  const [aiSettings, setAiSettings] = useState<AiSettingsView | null>(null);
  const [aiJob, setAiJob] = useState<AiJobProgress | null>(null);
  const [cancellingAi, setCancellingAi] = useState(false);
  const [regenRunning, setRegenRunning] = useState(false);
  const [regenerateOpen, setRegenerateOpen] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<StepRevisionView[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [splitOpen, setSplitOpen] = useState(false);
  const [splitOffset, setSplitOffset] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);
  const [aiReviewOpen, setAiReviewOpen] = useState(false);
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [frame, setFrame] = useState<'after' | 'before'>('after');
  const [activeImageId, setActiveImageId] = useState<string | null>(null);
  const activeImageRef = useRef<string | null>(null);
  const imageFileRef = useRef<HTMLInputElement | null>(null);
  const [deepDraftOpen, setDeepDraftOpen] = useState(false);

  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const tutorialRef = useRef<Tutorial | null>(null);
  const stepsRef = useRef<Step[]>([]);
  const selectedIdRef = useRef<string | null>(null);
  const baseRef = useRef<Step | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const dirtyRef = useRef(false);
  const conflictRef = useRef<Step | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const timerRef = useRef<number | null>(null);
  const saveFailedRef = useRef(false);
  const regenRunningRef = useRef(false);
  const aiJobRef = useRef<AiJobProgress | null>(null);
  const titleDraftRef = useRef('');
  const summaryDraftRef = useRef('');
  const metaFocusRef = useRef<'title' | 'summary' | null>(null);
  const selectionRef = useRef<SelectionInfo | null>(null);
  const refreshAfterAiRef = useRef<(job: AiJobProgress) => void>(() => {});

  function applySteps(next: Step[]): void {
    stepsRef.current = next;
    setSteps(next);
  }

  function applyTutorial(next: Tutorial): void {
    tutorialRef.current = next;
    setTutorial(next);
  }

  function setDraftBoth(next: Draft | null): void {
    draftRef.current = next;
    setDraft(next);
  }

  function setSelectedBoth(nextId: string | null): void {
    selectedIdRef.current = nextId;
    setSelectedId(nextId);
  }

  function setJobBoth(next: AiJobProgress | null): void {
    aiJobRef.current = next;
    setAiJob(next);
  }

  function replaceStepInList(updated: Step): void {
    applySteps(stepsRef.current.map((item) => (item.id === updated.id ? updated : item)));
  }

  function loadStep(step: Step): void {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    baseRef.current = step;
    setSelectedBoth(step.id);
    setDraftBoth(cloneDraft(step));
    dirtyRef.current = false;
    saveFailedRef.current = false;
    conflictRef.current = null;
    setConflict(null);
    setSaveError(null);
    setSaveState('saved');
    setSavedAt(step.updatedAt);
    setError(null);
    setFrame('after');
    const firstImage = effectiveImages(step)[0]?.id ?? null;
    activeImageRef.current = firstImage;
    setActiveImageId(firstImage);
    selectionRef.current = null;
  }

  function syncMetaFromServer(next: Tutorial): void {
    const old = tutorialRef.current;
    applyTutorial(next);
    if (metaFocusRef.current !== 'title' && titleDraftRef.current === (old?.title ?? '')) {
      titleDraftRef.current = next.title;
      setTitleDraft(next.title);
    }
    if (metaFocusRef.current !== 'summary' && summaryDraftRef.current === (old?.summary ?? '')) {
      summaryDraftRef.current = next.summary;
      setSummaryDraft(next.summary);
    }
  }

  async function refreshAfterAi(): Promise<void> {
    try {
      const detail: TutorialDetail = await unwrap(api.tutorials.get(tutorialId));
      applySteps(detail.steps);
      syncMetaFromServer(detail.tutorial);
      const currentId = selectedIdRef.current;
      const base = baseRef.current;
      if (
        currentId &&
        base &&
        currentId === base.id &&
        !dirtyRef.current &&
        !inFlightRef.current &&
        !conflictRef.current
      ) {
        const serverStep = detail.steps.find((item) => item.id === currentId);
        if (serverStep && JSON.stringify(serverStep) !== JSON.stringify(base)) {
          loadStep(serverStep);
        }
      }
    } catch (refreshError) {
      setError(errorText(refreshError, '刷新教程内容失败，请稍后重试。'));
    }
  }
  refreshAfterAiRef.current = () => {
    void refreshAfterAi();
  };

  // 首次加载与重试加载。
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    aiJobRef.current = null;
    setAiJob(null);
    (async () => {
      try {
        const detail = await unwrap(api.tutorials.get(tutorialId));
        if (cancelled) return;
        applySteps(detail.steps);
        applyTutorial(detail.tutorial);
        titleDraftRef.current = detail.tutorial.title;
        summaryDraftRef.current = detail.tutorial.summary;
        setTitleDraft(detail.tutorial.title);
        setSummaryDraft(detail.tutorial.summary);
        if (detail.steps[0]) {
          loadStep(detail.steps[0]);
        } else {
          baseRef.current = null;
          setSelectedBoth(null);
          setDraftBoth(null);
        }
        const [job, settings] = await Promise.all([
          unwrap(api.ai.jobState(tutorialId)),
          unwrap(api.ai.settings()),
        ]);
        if (cancelled) return;
        setJobBoth(job);
        setAiSettings(settings);
      } catch (loadErr) {
        if (!cancelled) setLoadError(errorText(loadErr, '加载教程失败。'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // loadStep/applySteps 只操作稳定的 ref 与 setState，无需作为依赖重新触发加载。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tutorialId, reloadKey]);

  // 取消挂载时丢弃计时器，并尝试把 600ms 防抖窗口内尚未提交的最后修改写回主进程。
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const base = baseRef.current;
      const lastDraft = draftRef.current;
      if (!dirtyRef.current || !base || !lastDraft || conflictRef.current || regenRunningRef.current) return;
      const title = lastDraft.title.trim();
      if (!title) return;
      void api.steps.update(base.id, base.revision, {
        title,
        richTextJson: lastDraft.rich,
        annotationJson: lastDraft.annotation,
        imageId: activeImageRef.current ?? undefined,
      });
    };
  }, []);

  // 订阅 AI 进度；批量/封面任务结束后刷新步骤与教程信息，重新生成任务由调用方显式处理。
  useEffect(() => {
    const off = api.ai.onProgress((progress) => {
      if (progress.tutorialId !== tutorialId) return;
      const prev = aiJobRef.current;
      setJobBoth(progress);
      if (
        prev &&
        prev.jobId === progress.jobId &&
        prev.status === progress.status &&
        prev.phase === progress.phase &&
        prev.updatedAt === progress.updatedAt
      ) {
        return;
      }
      if (progress.status === 'running') return;
      if (progress.phase === 'regenerate') {
        if (!regenRunningRef.current) refreshAfterAiRef.current(progress);
      } else {
        refreshAfterAiRef.current(progress);
      }
    });
    return off;
  }, [tutorialId]);

  // 渲染期间把“编辑是否锁定”同步给自动保存的异步闭包。
  const editingLocked = regenRunning || (aiJob?.phase === 'regenerate' && aiJob.status === 'running');
  const lockedRef = useRef(false);
  lockedRef.current = editingLocked;
  const aiRunning = aiJob?.status === 'running';
  const opDisabled = busy !== null || aiRunning || editingLocked;

  async function saveSnapshot(): Promise<void> {
    const base = baseRef.current;
    const snapshot = draftRef.current;
    if (!base || !snapshot) return;
    const title = snapshot.title.trim();
    if (!title) {
      saveFailedRef.current = true;
      setSaveError('步骤标题不能为空，暂时无法保存。');
      setSaveState('error');
      return;
    }
    if (title.length > 80) {
      saveFailedRef.current = true;
      setSaveError('步骤标题不能超过 80 个字符。');
      setSaveState('error');
      return;
    }
    saveFailedRef.current = false;
    setSaveError(null);
    setSaveState('saving');
    dirtyRef.current = false;
    const stepId = base.id;
    try {
      const updated = await unwrap(
        api.steps.update(stepId, base.revision, {
          title,
          richTextJson: snapshot.rich,
          annotationJson: snapshot.annotation,
          imageId: activeImageRef.current ?? undefined,
        }),
      );
      replaceStepInList(updated);
      if (selectedIdRef.current === stepId) {
        baseRef.current = updated;
        const current = draftRef.current;
        const sent: Draft = { ...snapshot, title };
        if (current && sameDraft(current, sent)) {
          if (current.title !== title) setDraftBoth({ ...current, title });
          dirtyRef.current = false;
          setSavedAt(Date.now());
          setSaveState('saved');
        } else if (current) {
          dirtyRef.current = true;
          setSaveState('dirty');
        }
      }
    } catch (saveErr) {
      dirtyRef.current = true;
      saveFailedRef.current = true;
      setSaveState('error');
      if (isApiError(saveErr) && saveErr.code === 'DB_VERSION_CONFLICT') {
        setSaveError('保存冲突：服务器上已有更新版本。请选择载入服务器版本，或保留你的文本覆盖。');
        try {
          const detail = await unwrap(api.tutorials.get(tutorialId));
          applySteps(detail.steps);
          syncMetaFromServer(detail.tutorial);
          const latest = detail.steps.find((item) => item.id === stepId);
          if (latest) {
            conflictRef.current = latest;
            setConflict(latest);
          } else {
            setError('这一步已被删除，请从步骤列表重新选择。');
          }
        } catch (refreshErr) {
          setError(errorText(refreshErr, '读取最新版本失败，请重试。'));
        }
      } else {
        setSaveError(errorText(saveErr, '保存失败，请稍后重试。'));
      }
    }
  }

  async function flushSave(): Promise<void> {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (lockedRef.current) return;
    if (inFlightRef.current) {
      await inFlightRef.current;
      if (dirtyRef.current && !conflictRef.current && !saveFailedRef.current) {
        return flushSave();
      }
      return;
    }
    while (dirtyRef.current && !conflictRef.current && baseRef.current && draftRef.current) {
      const run = saveSnapshot();
      inFlightRef.current = run;
      try {
        await run;
      } finally {
        if (inFlightRef.current === run) inFlightRef.current = null;
      }
      if (saveFailedRef.current) break;
    }
  }

  function updateDraft(updater: (prev: Draft) => Draft): void {
    const prev = draftRef.current;
    if (!prev) return;
    const next = updater(prev);
    if (next === prev) return;
    setDraftBoth(next);
    dirtyRef.current = true;
    saveFailedRef.current = false;
    setSaveState('dirty');
    setSaveError(null);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flushSave();
    }, 600);
  }

  async function withCleanDraft(): Promise<Step[] | null> {
    await flushSave();
    if (dirtyRef.current || conflictRef.current) {
      if (!conflictRef.current) {
        setError('当前步骤还有未保存的修改，请先处理保存问题后再继续。');
      }
      return null;
    }
    return stepsRef.current;
  }

  async function openExportDialog(): Promise<void> {
    if (busy !== null || editingLocked) return;
    setError(null);
    const allowed = await withCleanDraft();
    if (!allowed) return;
    setExportOpen(true);
  }

  async function openAiReview(): Promise<void> {
    if (busy !== null || editingLocked) return;
    setError(null);
    const allowed = await withCleanDraft();
    if (!allowed) return;
    setAiReviewOpen(true);
  }

  function locateReviewStep(stepId: string): void {
    setAiReviewOpen(false);
    void selectStep(stepId);
  }

  async function openAiOrganize(): Promise<void> {
    if (busy !== null || editingLocked) return;
    setError(null);
    const allowed = await withCleanDraft();
    if (!allowed) return;
    setOrganizeOpen(true);
  }

  async function openDeepDraft(): Promise<void> {
    if (busy !== null || editingLocked) return;
    setError(null);
    const allowed = await withCleanDraft();
    if (!allowed) return;
    setDeepDraftOpen(true);
  }

  function handleDeepDraftStepApplied(updated: Step): void {
    replaceStepInList(updated);
    if (selectedIdRef.current === updated.id) {
      baseRef.current = updated;
      const current = draftRef.current;
      if (current) {
        const first = effectiveImages(updated)[0];
        setDraftBoth({
          title: updated.title,
          rich: updated.richText,
          annotation: first?.annotation ?? updated.annotation,
        });
      }
      dirtyRef.current = false;
      setSavedAt(Date.now());
      setSaveState('saved');
    }
    setNotice({
      tone: 'success',
      text: `已应用 AI 深度初稿到「${updated.title}」，旧版本保留在历史记录中。请核对后重新确认本步。`,
    });
  }

  function handleOrganizeApplied(applied: AiOrganizeApplyResult, suggestion: AiOrganizeSuggestion): void {
    setOrganizeOpen(false);
    applySteps(applied.steps);
    syncMetaFromServer(applied.tutorial);
    const previousId = selectedIdRef.current;
    const nextSelected = applied.steps.find((item) => item.id === previousId) ?? applied.steps[0] ?? null;
    if (nextSelected) {
      loadStep(nextSelected);
    } else {
      setSelectedBoth(null);
      baseRef.current = null;
      setDraftBoth(null);
    }
    const kindText =
      suggestion.kind === 'merge' ? '合并步骤' : suggestion.kind === 'split' ? '拆分步骤' : '补全步骤';
    setNotice({
      tone: 'success',
      text: `已应用 AI 整理建议（${kindText}）。受影响的步骤已标记为“已编辑”并保留历史版本，请检查后重新确认。`,
    });
  }

  async function ensureExportable(): Promise<boolean> {
    if (busy !== null || editingLocked) return false;
    await flushSave();
    return !dirtyRef.current && !conflictRef.current && !saveFailedRef.current;
  }

  function locateExportStep(stepId: string): void {
    setExportOpen(false);
    void selectStep(stepId);
  }

  async function selectStep(id: string): Promise<void> {
    if (id === selectedIdRef.current) return;
    if (editingLocked) return;
    const allowed = await withCleanDraft();
    if (!allowed) return;
    const step = stepsRef.current.find((item) => item.id === id);
    if (!step) return;
    setNotice(null);
    loadStep(step);
  }

  // ---------- 文字 / 标注 / 标题草稿 ----------

  function handleRichChange(nextDoc: RichTextDoc): void {
    updateDraft((prev) => {
      const referenced = new Set(referencedCommentIds(nextDoc));
      const prevComments = prev.annotation.comments ?? [];
      const nextComments = prevComments.filter((comment) => referenced.has(comment.id));
      if (nextComments.length === prevComments.length) return { ...prev, rich: nextDoc };
      return { ...prev, rich: nextDoc, annotation: { ...prev.annotation, comments: nextComments } };
    });
  }

  function handleCommentsChange(nextComments: AnnotationJson['comments']): void {
    updateDraft((prev) => ({ ...prev, annotation: { ...prev.annotation, comments: nextComments } }));
  }

  function handleRemoveComment(commentId: string): void {
    updateDraft((prev) => ({
      ...prev,
      rich: removeCommentMark(prev.rich, commentId),
      annotation: {
        ...prev.annotation,
        comments: (prev.annotation.comments ?? []).filter((comment) => comment.id !== commentId),
      },
    }));
  }

  function handleAnnotationChange(next: AnnotationJson): void {
    updateDraft((prev) => ({ ...prev, annotation: next }));
  }

  async function chooseImage(imageId: string): Promise<void> {
    if (imageId === activeImageRef.current || editingLocked) return;
    await flushSave();
    if (dirtyRef.current || conflictRef.current) return;
    const fresh = stepsRef.current.find((item) => item.id === selectedIdRef.current);
    const image = fresh ? effectiveImages(fresh).find((item) => item.id === imageId) : undefined;
    if (!image) return;
    activeImageRef.current = imageId;
    setActiveImageId(imageId);
    setFrame('after');
    const current = draftRef.current;
    if (current) setDraftBoth({ ...current, annotation: image.annotation });
  }

  async function handleAddImageFile(file: File | null): Promise<void> {
    if (!file || editingLocked || busy) return;
    await flushSave();
    if (dirtyRef.current || saveFailedRef.current || conflictRef.current) {
      setError('请先解决当前保存问题，再添加图片。');
      return;
    }
    const base = baseRef.current;
    if (!base) return;
    setBusy('add-image');
    setError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('读取图片失败，请重试。'));
        reader.readAsDataURL(file);
      });
      const updated = await unwrap(api.steps.addImage(base.id, base.revision, dataUrl));
      replaceStepInList(updated);
      baseRef.current = updated;
      const images = effectiveImages(updated);
      const added = images[images.length - 1];
      if (added) {
        activeImageRef.current = added.id;
        setActiveImageId(added.id);
        const current = draftRef.current;
        if (current) setDraftBoth({ ...current, annotation: added.annotation });
      }
      setFrame('after');
      setSavedAt(Date.now());
      setSaveState('saved');
    } catch (addErr) {
      setError(errorText(addErr, '添加图片失败。'));
    } finally {
      setBusy(null);
    }
  }

  async function handleRemoveImage(): Promise<void> {
    if (editingLocked || busy) return;
    const base = baseRef.current;
    const imageId = activeImageRef.current;
    if (!base || !imageId) return;
    if (!window.confirm('删除这张图片？对应的标注与批注会一并移除，旧版本仍保留在历史记录中。')) return;
    await flushSave();
    if (dirtyRef.current || saveFailedRef.current || conflictRef.current) return;
    setBusy('remove-image');
    setError(null);
    try {
      const updated = await unwrap(api.steps.removeImage(base.id, base.revision, imageId));
      replaceStepInList(updated);
      loadStep(updated);
    } catch (removeErr) {
      setError(errorText(removeErr, '删除图片失败。'));
    } finally {
      setBusy(null);
    }
  }

  async function handleMoveImage(direction: -1 | 1): Promise<void> {
    if (editingLocked || busy) return;
    const base = baseRef.current;
    const imageId = activeImageRef.current;
    const step = stepsRef.current.find((item) => item.id === base?.id);
    if (!base || !imageId || !step) return;
    const images = effectiveImages(step);
    const index = images.findIndex((item) => item.id === imageId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= images.length) return;
    const ordered = images.map((item) => item.id);
    [ordered[index], ordered[target]] = [ordered[target]!, ordered[index]!];
    await flushSave();
    if (dirtyRef.current || saveFailedRef.current || conflictRef.current) return;
    setBusy('reorder-images');
    setError(null);
    try {
      const updated = await unwrap(api.steps.reorderImages(base.id, base.revision, ordered));
      replaceStepInList(updated);
      baseRef.current = updated;
      setSavedAt(Date.now());
      setSaveState('saved');
    } catch (moveErr) {
      setError(errorText(moveErr, '调整图片顺序失败。'));
    } finally {
      setBusy(null);
    }
  }

  function handleSelectionInfo(info: SelectionInfo): void {
    selectionRef.current = info;
  }

  // ---------- 教程标题 / 简介 ----------

  async function saveTutorialTitle(): Promise<void> {
    const tut = tutorialRef.current;
    if (!tut || metaSaving === 'title') return;
    const next = titleDraftRef.current.trim();
    if (!next) {
      setError('教程标题不能为空。');
      titleDraftRef.current = tut.title;
      setTitleDraft(tut.title);
      return;
    }
    if (next === tut.title) {
      if (titleDraftRef.current !== tut.title) {
        titleDraftRef.current = tut.title;
        setTitleDraft(tut.title);
      }
      return;
    }
    setMetaSaving('title');
    try {
      const updated = await unwrap(api.tutorials.rename(tut.id, next));
      applyTutorial(updated);
      titleDraftRef.current = updated.title;
      setTitleDraft(updated.title);
      setNotice({ tone: 'success', text: '教程标题已保存。' });
    } catch (renameError) {
      setError(errorText(renameError, '保存教程标题失败。'));
      titleDraftRef.current = tut.title;
      setTitleDraft(tut.title);
    } finally {
      setMetaSaving(null);
    }
  }

  async function saveTutorialSummary(): Promise<void> {
    const tut = tutorialRef.current;
    if (!tut || metaSaving === 'summary') return;
    const next = summaryDraftRef.current.trim();
    if (next.length > 300) {
      setError('教程简介最多 300 字。');
      return;
    }
    if (next === tut.summary) return;
    setMetaSaving('summary');
    try {
      const updated = await unwrap(api.tutorials.updateSummary(tut.id, next));
      applyTutorial(updated);
      summaryDraftRef.current = updated.summary;
      setSummaryDraft(updated.summary);
      setNotice({ tone: 'success', text: '教程简介已保存。' });
    } catch (summaryError) {
      setError(errorText(summaryError, '保存教程简介失败。'));
    } finally {
      setMetaSaving(null);
    }
  }

  // ---------- 步骤门禁 / 敏感信息 ----------

  async function confirmSelected(): Promise<void> {
    const base = baseRef.current;
    if (!base || busy || editingLocked) return;
    const allowed = await withCleanDraft();
    if (!allowed) return;
    const currentBase = baseRef.current;
    if (!currentBase) return;
    setBusy('confirm');
    setError(null);
    try {
      const updated = await unwrap(api.steps.confirm(currentBase.id, currentBase.revision));
      replaceStepInList(updated);
      if (selectedIdRef.current === updated.id) baseRef.current = updated;
      setNotice({
        tone: 'success',
        text: `第 ${currentBase.orderIndex + 1} 步已确认。确认后仍可继续编辑，但任何改动都会自动退回“已编辑”，需要重新确认。`,
      });
    } catch (confirmError) {
      if (isApiError(confirmError) && confirmError.detail) {
        const rawMessages = (confirmError.detail as { messages?: unknown }).messages;
        const details = Array.isArray(rawMessages)
          ? rawMessages.filter((item): item is string => typeof item === 'string').join(' ')
          : '';
        setError(details ? `${confirmError.message} ${details}` : confirmError.message);
      } else {
        setError(errorText(confirmError, '确认本步失败。'));
      }
    } finally {
      setBusy(null);
    }
  }

  async function setSensitive(value: SensitiveReview): Promise<void> {
    const base = baseRef.current;
    if (!base || busy || editingLocked) return;
    const allowed = await withCleanDraft();
    if (!allowed) return;
    const currentBase = baseRef.current;
    if (!currentBase) return;
    setBusy(`sensitive:${value}`);
    setError(null);
    try {
      const updated = await unwrap(api.steps.setSensitive(currentBase.id, currentBase.revision, value));
      replaceStepInList(updated);
      if (selectedIdRef.current === updated.id) baseRef.current = updated;
      setNotice({ tone: 'success', text: `敏感信息自查已更新为“${sensitiveLabel(value)}”。` });
    } catch (sensitiveError) {
      setError(errorText(sensitiveError, '更新敏感信息自查状态失败。'));
    } finally {
      setBusy(null);
    }
  }

  // ---------- 步骤结构操作 ----------

  async function persistOrder(orderedIds: string[], message: string): Promise<void> {
    setBusy('reorder');
    setError(null);
    try {
      const next = await unwrap(api.steps.reorder(tutorialId, orderedIds));
      applySteps(next);
      const currentId = selectedIdRef.current;
      const current = currentId ? next.find((item) => item.id === currentId) : undefined;
      if (current && baseRef.current?.id === current.id) baseRef.current = current;
      setNotice({ tone: 'success', text: message });
    } catch (reorderError) {
      setError(errorText(reorderError, '调整步骤顺序失败。'));
    } finally {
      setBusy(null);
    }
  }

  async function moveSelected(delta: number): Promise<void> {
    if (busy) return;
    const stepsNow = await withCleanDraft();
    if (!stepsNow) return;
    const currentId = selectedIdRef.current;
    const index = stepsNow.findIndex((item) => item.id === currentId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= stepsNow.length) return;
    const ids = stepsNow.map((item) => item.id);
    const moved = ids[index];
    const swapped = ids[target];
    if (!moved || !swapped) return;
    ids[index] = swapped;
    ids[target] = moved;
    await persistOrder(ids, delta < 0 ? '已上移本步。' : '已下移本步。');
  }

  function handleDragStart(event: React.DragEvent<HTMLDivElement>, id: string): void {
    if (opDisabled || steps.length <= 1) {
      event.preventDefault();
      return;
    }
    setDragId(id);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', id);
  }

  function handleDragOver(event: React.DragEvent<HTMLDivElement>, id: string): void {
    if (!dragId || dragId === id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDragOverId(id);
  }

  function handleDrop(event: React.DragEvent<HTMLDivElement>, targetId: string): void {
    event.preventDefault();
    const sourceId = dragId ?? event.dataTransfer.getData('text/plain');
    setDragId(null);
    setDragOverId(null);
    if (!sourceId || sourceId === targetId) return;
    void (async () => {
      const stepsNow = await withCleanDraft();
      if (!stepsNow) return;
      const ids = stepsNow.map((item) => item.id);
      if (!ids.includes(sourceId) || !ids.includes(targetId)) return;
      const withoutSource = ids.filter((id) => id !== sourceId);
      const targetIndex = withoutSource.indexOf(targetId);
      if (targetIndex < 0) return;
      withoutSource.splice(targetIndex, 0, sourceId);
      await persistOrder(withoutSource, '已拖拽调整步骤顺序。');
    })();
  }

  async function mergeWithNext(): Promise<void> {
    if (busy) return;
    const stepsNow = await withCleanDraft();
    if (!stepsNow) return;
    const currentId = selectedIdRef.current;
    const index = stepsNow.findIndex((item) => item.id === currentId);
    const primary = index >= 0 ? stepsNow[index] : undefined;
    const secondary = index >= 0 ? stepsNow[index + 1] : undefined;
    const base = baseRef.current;
    if (!primary || !secondary || !base) {
      setError('没有下一步可以合并。');
      return;
    }
    setBusy('merge');
    setError(null);
    try {
      const next = await unwrap(
        api.steps.merge({
          tutorialId,
          primaryId: primary.id,
          secondaryId: secondary.id,
          basePrimary: base.revision,
          baseSecondary: secondary.revision,
        }),
      );
      applySteps(next);
      const merged = next.find((item) => item.id === primary.id);
      if (merged) loadStep(merged);
      setLastDeletedId(null);
      setNotice({
        tone: 'success',
        text: '已合并下一步：主步骤保留原截图，被合并的步骤已归档，可在历史版本中查看旧文。',
      });
    } catch (mergeError) {
      setError(errorText(mergeError, '合并步骤失败。'));
    } finally {
      setBusy(null);
    }
  }

  function openSplitModal(): void {
    const info = selectionRef.current;
    if (!info) {
      setError('请先在正文中点击要拆分的位置，再点击“拆分本步”。');
      return;
    }
    setSplitOffset(info.offset);
    setSplitOpen(true);
  }

  async function confirmSplit(): Promise<void> {
    if (busy) return;
    setSplitOpen(false);
    const stepsNow = await withCleanDraft();
    if (!stepsNow) return;
    const base = baseRef.current;
    if (!base) return;
    setBusy('split');
    setError(null);
    try {
      const next = await unwrap(
        api.steps.split({
          tutorialId,
          stepId: base.id,
          baseRevision: base.revision,
          splitAt: splitOffset,
        }),
      );
      applySteps(next);
      const updatedPrimary = next.find((item) => item.id === base.id);
      if (updatedPrimary) loadStep(updatedPrimary);
      setNotice({
        tone: 'success',
        text: `已在第 ${splitOffset} 个字符处拆分：后半部分成为新步骤（不带截图与标注）。`,
      });
    } catch (splitError) {
      setError(errorText(splitError, '拆分步骤失败。'));
    } finally {
      setBusy(null);
    }
  }

  async function deleteSelected(): Promise<void> {
    if (busy) return;
    const stepsNow = await withCleanDraft();
    if (!stepsNow) return;
    const base = baseRef.current;
    if (!base) return;
    const index = stepsNow.findIndex((item) => item.id === base.id);
    setBusy('delete');
    setError(null);
    try {
      const next = await unwrap(api.steps.delete(base.id, base.revision));
      applySteps(next);
      setLastDeletedId(base.id);
      const fallback = next[Math.min(Math.max(index, 0), next.length - 1)];
      if (fallback) loadStep(fallback);
      else {
        baseRef.current = null;
        setSelectedBoth(null);
        setDraftBoth(null);
      }
      setNotice({ tone: 'success', text: `已删除「${base.title || '未命名步骤'}」，可点击“撤销删除”恢复。` });
    } catch (deleteError) {
      setError(errorText(deleteError, '删除步骤失败。'));
    } finally {
      setBusy(null);
    }
  }

  async function undoDelete(): Promise<void> {
    if (busy || !lastDeletedId) return;
    await flushSave();
    if (dirtyRef.current || conflictRef.current) return;
    setBusy('restore');
    setError(null);
    try {
      const next = await unwrap(api.steps.restoreDeleted(lastDeletedId));
      applySteps(next);
      const restored = next.find((item) => item.id === lastDeletedId);
      setLastDeletedId(null);
      if (restored) loadStep(restored);
      setNotice({ tone: 'success', text: '已恢复刚才删除的步骤（追加到步骤末尾）。' });
    } catch (restoreError) {
      setError(errorText(restoreError, '恢复步骤失败。'));
    } finally {
      setBusy(null);
    }
  }

  // ---------- 历史版本 ----------

  async function loadRevisions(stepId: string): Promise<void> {
    setHistoryLoading(true);
    try {
      const list = await unwrap(api.steps.listRevisions(stepId));
      setRevisions(list);
    } finally {
      setHistoryLoading(false);
    }
  }

  async function openHistory(): Promise<void> {
    const base = baseRef.current;
    if (!base || busy || editingLocked) return;
    if (conflictRef.current) {
      setError('请先处理保存冲突，再查看历史版本。');
      return;
    }
    await flushSave();
    if (dirtyRef.current || conflictRef.current) return;
    setRevisions(null);
    setHistoryOpen(true);
    try {
      await loadRevisions(base.id);
    } catch (historyError) {
      setHistoryOpen(false);
      setError(errorText(historyError, '读取历史版本失败。'));
    }
  }

  async function rollbackTo(revisionId: string): Promise<void> {
    const base = baseRef.current;
    if (!base || busy) return;
    setBusy('rollback');
    setError(null);
    try {
      const updated = await unwrap(api.steps.rollback(base.id, revisionId, base.revision));
      replaceStepInList(updated);
      loadStep(updated);
      await loadRevisions(updated.id);
      setNotice({ tone: 'success', text: '已回滚到选中的历史版本（当前版本也已归档）。' });
    } catch (rollbackError) {
      setError(errorText(rollbackError, '回滚版本失败。'));
    } finally {
      setBusy(null);
    }
  }

  // ---------- 保存冲突 ----------

  async function resolveUseServer(): Promise<void> {
    const targetId = conflictRef.current?.id ?? selectedIdRef.current;
    conflictRef.current = null;
    setConflict(null);
    setError(null);
    try {
      const detail = await unwrap(api.tutorials.get(tutorialId));
      applySteps(detail.steps);
      syncMetaFromServer(detail.tutorial);
      const step = targetId ? detail.steps.find((item) => item.id === targetId) : undefined;
      if (step) loadStep(step);
      else if (detail.steps[0]) loadStep(detail.steps[0]);
      setNotice({ tone: 'info', text: '已放弃本地未保存的修改，并载入服务器上的最新版本。' });
    } catch (useServerError) {
      setError(errorText(useServerError, '读取服务器版本失败。'));
    }
  }

  async function resolveKeepMine(): Promise<void> {
    const latest = conflictRef.current;
    if (!latest || busy) return;
    conflictRef.current = null;
    setConflict(null);
    baseRef.current = latest;
    replaceStepInList(latest);
    dirtyRef.current = true;
    saveFailedRef.current = false;
    setSaveState('dirty');
    setSaveError(null);
    setError(null);
    await flushSave();
    if (!dirtyRef.current && !conflictRef.current) {
      setNotice({ tone: 'success', text: '已用编辑区中的内容覆盖服务器版本并保存。' });
    }
  }

  // ---------- AI 初稿 / 重新生成本步 ----------

  async function startManualDraft(): Promise<void> {
    if (aiJobRef.current?.status === 'running') return;
    setError(null);
    try {
      const progress = await unwrap(api.ai.generateDraft(tutorialId));
      setJobBoth(progress);
      if (progress.status !== 'running') refreshAfterAiRef.current(progress);
    } catch (draftError) {
      setError(errorText(draftError, '启动 AI 初稿失败。'));
    }
  }

  async function cancelAiTask(): Promise<void> {
    if (cancellingAi) return;
    setCancellingAi(true);
    try {
      const progress = await unwrap(api.ai.cancel(tutorialId));
      if (progress) setJobBoth(progress);
    } catch (cancelError) {
      setError(errorText(cancelError, '取消 AI 任务失败。'));
    } finally {
      setCancellingAi(false);
    }
  }

  function openRegenerateModal(): void {
    if (busy || editingLocked || !baseRef.current) return;
    setRegenerateOpen(true);
  }

  async function runRegenerate(): Promise<void> {
    setRegenerateOpen(false);
    const base = baseRef.current;
    if (!base || busy || editingLocked) return;
    const stepsNow = await withCleanDraft();
    if (!stepsNow) return;
    const currentBase = baseRef.current;
    if (!currentBase) return;
    regenRunningRef.current = true;
    setRegenRunning(true);
    setBusy('regenerate');
    setError(null);
    try {
      const updated = await unwrap(api.steps.regenerate(currentBase.id, currentBase.revision));
      replaceStepInList(updated);
      if (selectedIdRef.current === updated.id) {
        loadStep(updated);
        baseRef.current = updated;
      }
      setNotice({
        tone: 'success',
        text: '本步已重新生成：标题与正文已替换为 AI 草稿，旧版本保留在历史版本中。请核对内容与来源，并重新确认。',
      });
    } catch (regenError) {
      setError(
        isApiError(regenError) && regenError.code === 'DB_VERSION_CONFLICT'
          ? `${regenError.message} 请先刷新后再重试，原内容未被覆盖。`
          : errorText(regenError, '重新生成本步失败，原内容保持不变。'),
      );
    } finally {
      regenRunningRef.current = false;
      setRegenRunning(false);
      setBusy(null);
    }
  }

  // ---------- 渲染 ----------

  const selectedIndex = useMemo(
    () => (selectedId ? steps.findIndex((item) => item.id === selectedId) : -1),
    [selectedId, steps],
  );
  const selectedStep = selectedIndex >= 0 ? steps[selectedIndex] : undefined;
  const selectedImages = selectedStep ? effectiveImages(selectedStep) : [];
  const activeImage = selectedImages.find((image) => image.id === activeImageId) ?? selectedImages[0];

  if (loading) {
    return (
      <div className="editor-page ed2-page">
        <LoadingBlock label="正在加载教程…" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="editor-page ed2-page">
        <ErrorBanner
          message={loadError}
          onRetry={() => {
            setReloadKey((key) => key + 1);
          }}
        />
        <Link to="/" className="btn ghost small">
          <ChevronLeft size={15} aria-hidden="true" />
          返回教程库
        </Link>
      </div>
    );
  }

  if (!tutorial) {
    return (
      <div className="editor-page ed2-page">
        <div className="card ed2-empty">
          <FileText size={26} aria-hidden="true" />
          <h3>没有找到这个教程</h3>
          <p className="muted">它可能已被彻底删除，或者链接已经失效。</p>
          <Link to="/" className="btn primary small">
            返回教程库
          </Link>
        </div>
      </div>
    );
  }

  const confirmedCount = steps.filter((item) => item.workflowState === 'confirmed').length;
  const masksInDraft = draft?.annotation.shapes.filter((shape) => shape.type === 'mosaic').length ?? 0;
  const sensitiveNow: SensitiveReview = selectedStep?.sensitiveReview ?? 'unchecked';
  const plainLength = draft ? draftPlainText(draft).length : 0;
  const titleSourceNow = tutorial.titleSource;
  const summarySourceNow = tutorial.summarySource;

  return (
    <div className="editor-page ed2-page" data-testid="editor-page">
      <div className="ed2-head">
        <div className="ed2-head-left">
          <Link to="/" className="btn back-link">
            <ChevronLeft size={16} aria-hidden="true" />
            返回教程库
          </Link>
          <div className="ed2-title-block">
            <input
              className="ed2-title-input"
              aria-label="教程标题"
              placeholder="教程标题"
              maxLength={80}
              value={titleDraft}
              disabled={metaSaving === 'title' || editingLocked}
              onFocus={() => {
                metaFocusRef.current = 'title';
              }}
              onChange={(event) => {
                titleDraftRef.current = event.target.value;
                setTitleDraft(event.target.value);
              }}
              onBlur={() => {
                metaFocusRef.current = null;
                void saveTutorialTitle();
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
            />
            <div className="ed2-title-sub">
              <span>标题来源：{sourceLabel(titleSourceNow)}</span>
              <span>简介来源：{sourceLabel(summarySourceNow)}</span>
              <span>
                {steps.length} 个步骤 · 已确认 {confirmedCount}
              </span>
              {tutorial.isSample && <span className="chip sample">示例</span>}
            </div>
          </div>
        </div>
        <div className="ed2-head-actions">
          {selectedStep && (
            <span className={`ed2-save ed2-save-${saveState}`} data-testid="save-state">
              {saveState === 'saving'
                ? '正在保存…'
                : saveState === 'dirty'
                  ? '有未保存的修改'
                  : saveState === 'error'
                    ? '保存失败'
                    : savedAt
                      ? `已保存 ${formatClock(savedAt)}`
                      : '已保存'}
            </span>
          )}
          <button
            type="button"
            className="btn ghost small"
            onClick={() => void openAiReview()}
            disabled={busy !== null || editingLocked || steps.length === 0}
            title="让 AI 只读检查教程的事实、完整性、表达与（可选）图文一致性；不会修改任何内容。"
            data-testid="open-ai-review"
          >
            <Bot size={14} aria-hidden="true" />
            AI 帮检查
          </button>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => void openAiOrganize()}
            disabled={busy !== null || editingLocked || steps.length === 0}
            title="让 AI 提出合并、拆分或补全步骤的建议；不会直接改动教程，每条建议都需要你确认后才会应用。"
            data-testid="open-ai-organize"
          >
            <Combine size={14} aria-hidden="true" />
            AI 整理建议
          </button>
          <button
            type="button"
            className="btn soft small"
            onClick={() => void openDeepDraft()}
            disabled={busy !== null || editingLocked || steps.length === 0}
            title="结合整篇上下文、文字说明与（可选）截图，生成更完整的教程初稿建议；只生成建议，逐条确认后才应用。"
            data-testid="open-ai-deep-draft"
          >
            <Sparkles size={14} aria-hidden="true" />
            AI 深度成稿
          </button>
          <button
            type="button"
            className="btn soft small"
            onClick={() => void startManualDraft()}
            disabled={aiRunning || busy !== null || editingLocked || steps.length === 0}
            title={
              aiSettings && (!aiSettings.enabled || !aiSettings.hasKey || !aiSettings.keyAvailable)
                ? '尚未配置 AI：点击后若 AI 不可用会给出提示，本地模板始终可用。'
                : '让 AI 在后台为仍是草稿的纯文本步骤生成中文标题与描述；不会覆盖人工编辑过的步骤。'
            }
          >
            {aiRunning ? <Spinner size={14} /> : <Sparkles size={14} aria-hidden="true" />}
            {aiRunning ? 'AI 处理中…' : '生成 AI 初稿'}
          </button>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => void openHistory()}
            disabled={!baseRef.current || opDisabled || busy === 'rollback'}
          >
            <History size={14} aria-hidden="true" />
            历史版本
          </button>
          <button
            type="button"
            className="btn soft small"
            onClick={() => void openExportDialog()}
            disabled={busy !== null || editingLocked}
            title="重新读取已保存的教程并做导出前确定性检查；支持 PDF、HTML 与 Markdown。"
            data-testid="open-export"
          >
            <Download size={14} aria-hidden="true" />
            预检与导出
          </button>
          <button
            type="button"
            className="btn primary small"
            onClick={() => void confirmSelected()}
            disabled={
              opDisabled ||
              !selectedStep ||
              (selectedStep.workflowState === 'confirmed' && saveState === 'saved')
            }
          >
            <CheckCircle2 size={14} aria-hidden="true" />
            {selectedStep?.workflowState === 'confirmed' && saveState === 'saved' ? '本步已确认' : '确认本步'}
          </button>
        </div>
      </div>

      {error && <ErrorBanner message={error} onRetry={undefined} />}
      {notice && (
        <NoticeBanner tone={notice.tone} onClose={() => setNotice(null)}>
          {notice.text}
        </NoticeBanner>
      )}

      {aiJob && (
        <AiProgressBanner
          job={aiJob}
          onCancel={() => void cancelAiTask()}
          onDismiss={() => {
            if (aiJobRef.current?.status !== 'running') setJobBoth(null);
          }}
          cancelling={cancellingAi}
        />
      )}

      {conflict && (
        <div className="ed2-conflict" role="alert">
          <div>
            <strong>保存冲突：</strong>这一步在服务器上已有更新版本（修订 v{conflict.revision}
            ）。你的修改还保留在编辑区。
          </div>
          <div className="ed2-conflict-actions">
            <button
              type="button"
              className="btn ghost small"
              onClick={() => void resolveUseServer()}
              disabled={busy !== null}
            >
              放弃我的修改，载入服务器版本
            </button>
            <button
              type="button"
              className="btn primary small"
              onClick={() => void resolveKeepMine()}
              disabled={busy !== null}
            >
              保留我的文本并保存
            </button>
          </div>
        </div>
      )}

      {saveState === 'error' && !conflict && saveError && (
        <div className="ed2-save-error" role="alert">
          <span>{saveError}</span>
          {dirtyRef.current && !saveError.includes('不能为空') && (
            <button
              type="button"
              className="btn ghost small"
              onClick={() => {
                saveFailedRef.current = false;
                void flushSave();
              }}
            >
              <RotateCcw size={13} aria-hidden="true" />
              重试保存
            </button>
          )}
        </div>
      )}

      <div className="ed2-grid">
        <aside className="step-rail card ed2-rail" aria-label="步骤列表">
          <div className="rail-head">
            <h3>步骤</h3>
            <span className="muted small">{steps.length} 步</span>
          </div>
          <div className="ed2-step-list" role="list">
            {steps.map((step, index) => (
              <div
                key={step.id}
                role="listitem"
                className={`ed2-step-row${step.id === selectedId ? ' active' : ''}${
                  dragOverId === step.id && dragId !== step.id ? ' drop-target' : ''
                }${dragId === step.id ? ' dragging' : ''}`}
                draggable={!opDisabled && steps.length > 1}
                onDragStart={(event) => handleDragStart(event, step.id)}
                onDragOver={(event) => handleDragOver(event, step.id)}
                onDrop={(event) => handleDrop(event, step.id)}
                onDragEnd={() => {
                  setDragId(null);
                  setDragOverId(null);
                }}
              >
                <button
                  type="button"
                  className="ed2-step-btn"
                  aria-current={step.id === selectedId ? 'true' : undefined}
                  aria-label={`选择第 ${index + 1} 步：${step.title || '未命名步骤'}`}
                  onClick={() => void selectStep(step.id)}
                  disabled={regenRunning || busy === 'regenerate'}
                >
                  <span className="ed2-step-grip" aria-hidden="true">
                    <GripVertical size={13} />
                  </span>
                  <span className="step-no">{index + 1}</span>
                  <span className="ed2-step-info">
                    <span className="ed2-step-title">{step.title || '未命名步骤'}</span>
                    <span className="ed2-step-sub">
                      {actionLabel(step.actionType)} · {sourceLabel(step.textSource)} ·{' '}
                      {workflowLabel(step.workflowState)}
                    </span>
                  </span>
                  <span className={`state-dot state-${step.workflowState}`} aria-hidden="true" />
                </button>
              </div>
            ))}
            {steps.length === 0 && (
              <p className="muted small ed2-no-steps">
                还没有步骤。可以撤销刚才的删除，或返回教程库重新录制。
              </p>
            )}
          </div>

          <div className="ed2-step-ops">
            <div className="ed2-step-ops-title">步骤操作</div>
            <div className="ed2-step-ops-grid">
              <button
                type="button"
                className="btn ghost small"
                onClick={() => void moveSelected(-1)}
                disabled={opDisabled || !selectedStep || selectedIndex <= 0}
              >
                <ChevronUp size={14} aria-hidden="true" />
                上移
              </button>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => void moveSelected(1)}
                disabled={
                  opDisabled || !selectedStep || selectedIndex < 0 || selectedIndex >= steps.length - 1
                }
              >
                <ChevronDown size={14} aria-hidden="true" />
                下移
              </button>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => void mergeWithNext()}
                disabled={
                  opDisabled || !selectedStep || selectedIndex < 0 || selectedIndex >= steps.length - 1
                }
              >
                合并下一步
              </button>
              <button
                type="button"
                className="btn ghost small"
                onClick={openSplitModal}
                disabled={opDisabled || !selectedStep || saveState === 'saving'}
              >
                拆分本步
              </button>
              <button
                type="button"
                className="btn danger-ghost small"
                onClick={() => void deleteSelected()}
                disabled={opDisabled || !selectedStep}
              >
                <Trash2 size={13} aria-hidden="true" />
                删除本步
              </button>
              {lastDeletedId && (
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => void undoDelete()}
                  disabled={busy !== null || editingLocked}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  撤销删除
                </button>
              )}
            </div>
            <p className="muted small">
              拖动步骤可排序；上移/下移同时支持键盘操作。撤销删除会把步骤追加到末尾。
            </p>
          </div>
        </aside>

        <main className="card ed2-main">
          {draft && selectedStep ? (
            <>
              <div className="ed2-step-head">
                <div className="ed2-step-head-main">
                  <div className="ed2-eyebrow">
                    步骤 {selectedIndex + 1} / {steps.length}
                  </div>
                  <input
                    className="ed2-step-title-input"
                    aria-label="步骤标题"
                    placeholder="用一句话概括这一步"
                    maxLength={80}
                    value={draft.title}
                    disabled={editingLocked}
                    onChange={(event) => {
                      const value = event.target.value;
                      updateDraft((prev) => ({ ...prev, title: value }));
                    }}
                    onBlur={() => void flushSave()}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        event.currentTarget.blur();
                      }
                    }}
                  />
                  <div className="ed2-step-meta">
                    <span className={`chip state-${selectedStep.workflowState}`}>
                      {workflowLabel(selectedStep.workflowState)}
                    </span>
                    <span className="chip source">{sourceLabel(selectedStep.textSource)}</span>
                    <span className="muted small">修订 v{selectedStep.revision}</span>
                    <span className="muted small">共 {plainLength} 字</span>
                    {selectedStep.aiState === 'generating' && <span className="chip ai">AI 处理中</span>}
                    {selectedStep.aiState === 'fallback' && (
                      <span className="chip ai">AI 失败 · 保留原文</span>
                    )}
                    {selectedStep.aiState === 'applied' && <span className="chip ai">AI 已应用</span>}
                  </div>
                </div>
              </div>

              <section className="ed2-section" aria-label="正文编辑">
                <div className="ed2-section-head">
                  <h4>文字说明</h4>
                  <span className="muted small">支持加粗、颜色、背景高亮与批注</span>
                </div>
                <RichTextEditor
                  key={selectedStep.id}
                  doc={draft.rich}
                  editable={!editingLocked}
                  comments={draft.annotation.comments ?? []}
                  onChange={handleRichChange}
                  onCommentsChange={handleCommentsChange}
                  onNotice={(message) => setError(message)}
                  onSelectionInfo={handleSelectionInfo}
                />
                {(draft.annotation.comments ?? []).length > 0 && (
                  <div className="rt-comment-list" aria-label="批注列表">
                    {(draft.annotation.comments ?? []).map((comment) => (
                      <div className="rt-comment-item" key={comment.id}>
                        <span className="rt-comment-index">批注 [{comment.index}]</span>
                        <span className="rt-comment-body">{comment.text}</span>
                        <button
                          type="button"
                          className="btn ghost small"
                          aria-label={`删除批注 ${comment.index}`}
                          onClick={() => handleRemoveComment(comment.id)}
                          disabled={editingLocked}
                        >
                          删除
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="ed2-section" aria-label="截图与标注">
                <div className="ed2-section-head">
                  <h4>图片与标注</h4>
                  <div className="ed2-section-tools">
                    <button
                      type="button"
                      className="btn ghost small"
                      onClick={() => imageFileRef.current?.click()}
                      disabled={opDisabled || editingLocked || selectedImages.length >= 8}
                    >
                      <ImagePlus size={14} aria-hidden="true" />
                      添加图片
                    </button>
                    <input
                      ref={imageFileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      aria-label="选择要添加到本步骤的图片"
                      className="visually-hidden"
                      onChange={(event) => {
                        const file = event.target.files?.[0] ?? null;
                        event.target.value = '';
                        void handleAddImageFile(file);
                      }}
                    />
                    {activeImage?.beforeFilePath && activeImage.beforeFilePath !== activeImage.filePath ? (
                      <div className="frame-switch" role="tablist" aria-label="截图帧切换">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={frame === 'after'}
                          className={frame === 'after' ? 'active' : ''}
                          onClick={() => setFrame('after')}
                        >
                          操作后
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={frame === 'before'}
                          className={frame === 'before' ? 'active' : ''}
                          onClick={() => setFrame('before')}
                        >
                          操作前
                        </button>
                      </div>
                    ) : null}
                    <span className="muted small">
                      {selectedImages.length} 张图 · 当前图 {draft.annotation.shapes.length} 个标注
                    </span>
                  </div>
                </div>
                {selectedImages.length > 0 ? (
                  <div className="step-images-bar" role="tablist" aria-label="步骤图片列表">
                    {selectedImages.map((image, index) => (
                      <button
                        key={image.id}
                        type="button"
                        role="tab"
                        aria-selected={image.id === activeImage?.id}
                        className={`step-image-chip${image.id === activeImage?.id ? ' active' : ''}`}
                        onClick={() => void chooseImage(image.id)}
                        title={image.kind === 'added' ? '手动添加的图片' : '录制截图 / 操作结果图'}
                      >
                        <img src={api.assets.toUrl(image.filePath) ?? ''} alt={`第 ${index + 1} 张图片`} />
                        <span>
                          图 {index + 1}
                          {index === 0 ? ' · 主图' : ''}
                        </span>
                      </button>
                    ))}
                    {activeImage ? (
                      <div className="step-image-actions">
                        <button
                          type="button"
                          className="btn ghost small"
                          disabled={opDisabled || editingLocked || selectedImages[0]?.id === activeImage.id}
                          onClick={() => void handleMoveImage(-1)}
                          title="把当前图片前移"
                        >
                          前移
                        </button>
                        <button
                          type="button"
                          className="btn ghost small"
                          disabled={
                            opDisabled ||
                            editingLocked ||
                            selectedImages[selectedImages.length - 1]?.id === activeImage.id
                          }
                          onClick={() => void handleMoveImage(1)}
                          title="把当前图片后移"
                        >
                          后移
                        </button>
                        <button
                          type="button"
                          className="btn danger small"
                          disabled={opDisabled || editingLocked}
                          onClick={() => void handleRemoveImage()}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          删除此图
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {frame === 'before' && activeImage?.beforeFilePath ? (
                  <div className="ed2-before-frame">
                    <img
                      src={api.assets.toUrl(activeImage.beforeFilePath) ?? ''}
                      alt="操作前画面"
                      draggable={false}
                    />
                    <p className="muted small">
                      操作前画面 · 仅作对照；图片标注和导出始终使用「操作后」的画面。
                    </p>
                  </div>
                ) : activeImage ? (
                  <AnnotationEditor
                    key={activeImage.id}
                    annotation={draft.annotation}
                    imageUrl={api.assets.toUrl(activeImage.filePath)}
                    imageWidth={activeImage.width}
                    imageHeight={activeImage.height}
                    onChange={handleAnnotationChange}
                    disabled={editingLocked}
                  />
                ) : (
                  <div className="ed2-no-shot">
                    <ImageOff size={22} aria-hidden="true" />
                    <div>
                      <strong>本步没有图片</strong>
                      <p className="muted small">
                        拆分出的新步骤不带图片；可用上方“添加图片”自行补充。导出的预检会把缺少图片的步骤列为阻断项。
                      </p>
                    </div>
                  </div>
                )}
              </section>

              <div className="ed2-step-actions">
                <button
                  type="button"
                  className="btn soft small"
                  onClick={openRegenerateModal}
                  disabled={opDisabled || editingLocked}
                >
                  <Sparkles size={14} aria-hidden="true" />
                  重新生成本步
                </button>
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => void openHistory()}
                  disabled={opDisabled || editingLocked}
                >
                  <History size={14} aria-hidden="true" />
                  历史版本
                </button>
                <span className="muted small">
                  “重新生成本步”是唯一会替换人工内容的入口：需要二次确认，旧版本先归档；失败或超时则保留原文。
                </span>
              </div>
            </>
          ) : (
            <div className="ed2-empty">
              <FileText size={26} aria-hidden="true" />
              <h3>这个教程还没有步骤</h3>
              <p className="muted">
                {lastDeletedId
                  ? '上一步操作删除了步骤，可在左侧点击“撤销删除”恢复。'
                  : '返回教程库重新录制，或先加载一个内置示例。'}
              </p>
              <Link to="/" className="btn primary small">
                返回教程库
              </Link>
            </div>
          )}
        </main>

        <aside className="ed2-side" aria-label="本步检查与教程信息">
          {selectedStep && baseRef.current && (
            <section className="card ed2-card" aria-label="本步检查">
              <div className="ed2-card-head">
                <ShieldCheck size={15} aria-hidden="true" />
                <h4>本步检查</h4>
              </div>
              <div className="ed2-check-row">
                <span className={`chip state-${selectedStep.workflowState}`}>
                  {workflowLabel(selectedStep.workflowState)}
                </span>
                <span className="muted small">修订 v{selectedStep.revision}</span>
              </div>
              <dl className="ed2-kv">
                <div>
                  <dt>动作类型</dt>
                  <dd>{actionLabel(selectedStep.actionType)}</dd>
                </div>
                <div>
                  <dt>文字来源</dt>
                  <dd>{sourceLabel(selectedStep.textSource)}</dd>
                </div>
                <div>
                  <dt>确认时间</dt>
                  <dd>{selectedStep.confirmedAt ? formatFullDate(selectedStep.confirmedAt) : '尚未确认'}</dd>
                </div>
                <div>
                  <dt>最近更新</dt>
                  <dd>{formatRelative(selectedStep.updatedAt)}</dd>
                </div>
              </dl>

              <div className="ed2-sensitive">
                <div className="ed2-card-subtitle">敏感信息自查</div>
                <div className="ed2-sensitive-grid" role="group" aria-label="敏感信息自查">
                  <button
                    type="button"
                    className={`btn ghost small${sensitiveNow === 'unchecked' ? ' is-active' : ''}`}
                    aria-pressed={sensitiveNow === 'unchecked'}
                    onClick={() => void setSensitive('unchecked')}
                    disabled={opDisabled}
                  >
                    未检查
                  </button>
                  <button
                    type="button"
                    className={`btn ghost small${sensitiveNow === 'none' ? ' is-active' : ''}`}
                    aria-pressed={sensitiveNow === 'none'}
                    onClick={() => void setSensitive('none')}
                    disabled={opDisabled || masksInDraft > 0}
                    title={
                      masksInDraft > 0
                        ? '截图上存在马赛克区域时，不能声明“无敏感信息”。'
                        : '我确认本步截图与文字不包含密码等敏感信息。'
                    }
                  >
                    无敏感信息
                  </button>
                  <button
                    type="button"
                    className={`btn ghost small${sensitiveNow === 'masked' ? ' is-active' : ''}`}
                    aria-pressed={sensitiveNow === 'masked'}
                    onClick={() => void setSensitive('masked')}
                    disabled={opDisabled || masksInDraft === 0}
                    title={
                      masksInDraft === 0
                        ? '请先在截图上添加马赛克遮挡，再标记为“已打码”。'
                        : '截图上已存在马赛克遮挡。'
                    }
                  >
                    已打码
                  </button>
                </div>
                <p className="muted small">
                  当前：{sensitiveLabel(sensitiveNow)} · 编辑区中有 {masksInDraft} 处马赛克遮挡。
                  “已打码”需要至少一处有效马赛克或遮挡；“无敏感信息”不能与马赛克并存。
                </p>
                <p className="muted small">
                  修改文字、标注或截图后，敏感自查会自动回到“未检查”；确认本步前必须先完成自查。
                </p>
              </div>

              <button
                type="button"
                className="btn primary ed2-confirm"
                onClick={() => void confirmSelected()}
                disabled={opDisabled || (selectedStep.workflowState === 'confirmed' && saveState === 'saved')}
              >
                <CheckCircle2 size={15} aria-hidden="true" />
                {selectedStep.workflowState === 'confirmed' && saveState === 'saved'
                  ? '本步已确认'
                  : '确认本步'}
              </button>
              <p className="muted small">
                确认前会由主进程重新校验：标题/正文非空、截图存在可读、敏感自查为“无敏感信息”或“已打码”，且必须先保存当前修改。确认后仍可继续编辑，任何改动都会退回“已编辑”。
              </p>
            </section>
          )}

          <section className="card ed2-card" aria-label="教程信息">
            <div className="ed2-card-head">
              <FileText size={15} aria-hidden="true" />
              <h4>教程信息</h4>
            </div>
            <dl className="ed2-kv">
              <div>
                <dt>步骤数</dt>
                <dd>
                  {steps.length}（已确认 {confirmedCount}）
                </dd>
              </div>
              <div>
                <dt>标题来源</dt>
                <dd>{sourceLabel(titleSourceNow)}</dd>
              </div>
              <div>
                <dt>创建时间</dt>
                <dd>{formatFullDate(tutorial.createdAt)}</dd>
              </div>
            </dl>
            <label className="field ed2-summary-field">
              <span>教程简介</span>
              <textarea
                className="ed2-textarea"
                aria-label="教程简介"
                rows={3}
                maxLength={300}
                placeholder="用一两句话说明这份教程的目标与适用场景…"
                value={summaryDraft}
                disabled={metaSaving === 'summary' || editingLocked}
                onFocus={() => {
                  metaFocusRef.current = 'summary';
                }}
                onBlur={() => {
                  metaFocusRef.current = null;
                }}
                onChange={(event) => {
                  summaryDraftRef.current = event.target.value;
                  setSummaryDraft(event.target.value);
                }}
              />
            </label>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => void saveTutorialSummary()}
              disabled={metaSaving === 'summary' || editingLocked || summaryDraft.trim() === tutorial.summary}
            >
              <Save size={13} aria-hidden="true" />
              {metaSaving === 'summary' ? '保存中…' : '保存简介'}
            </button>
            <p className="muted small">
              简介来源：{sourceLabel(summarySourceNow)}。人工编辑后来源变为“人工编辑”，AI
              不会在之后的任务中自动覆盖标题或简介。
            </p>
          </section>

          <section className="card ed2-card" aria-label="AI 说明">
            <div className="ed2-card-head">
              <Sparkles size={15} aria-hidden="true" />
              <h4>AI 初稿</h4>
            </div>
            {aiSettings && (!aiSettings.enabled || !aiSettings.hasKey || !aiSettings.keyAvailable) ? (
              <>
                <p className="ed2-warn">
                  AI 尚未配置或未启用。当前所有步骤都保留本地模板，教程仍可正常编辑与确认。
                </p>
                <Link to="/ai" className="btn ghost small">
                  前往“AI 助手”设置
                </Link>
              </>
            ) : (
              <p className="muted small">
                点击“生成 AI 初稿”后，AI
                会在后台改写仍是草稿且未被人工编辑的纯文本步骤；只发送事件摘要与步骤文字，
                <strong>AI 初稿不发送截图</strong>
                。失败、超时或输出不合格的批次会保留本地模板，人工编辑和已确认的步骤会被跳过。需要核对截图时，请使用顶部“AI
                帮检查”并显式授权。
              </p>
            )}
            <p className="muted small">
              文本来源标记始终可见：{sourceLabel('template')} / {sourceLabel('ai')} / {sourceLabel('manual')}
              ，本步当前为“{selectedStep ? sourceLabel(selectedStep.textSource) : '—'}”。
            </p>
          </section>
        </aside>
      </div>

      <Modal
        open={regenerateOpen}
        title="重新生成本步？"
        onClose={() => setRegenerateOpen(false)}
        width={500}
        footer={
          <>
            <button type="button" className="btn ghost" onClick={() => setRegenerateOpen(false)}>
              取消
            </button>
            <button type="button" className="btn primary" onClick={() => void runRegenerate()}>
              <Sparkles size={14} aria-hidden="true" />
              确认重新生成
            </button>
          </>
        }
      >
        <div className="modal-text">
          <p>
            AI 将只重写本步的<strong>标题</strong>与<strong>正文</strong>
            ，结果会替换为纯文本；本步的富文本格式与批注不会保留在当前版本中。
          </p>
          <p>
            当前版本会先归档到“历史版本”，之后任意时刻都可以回滚找回。若 AI 未配置、超时、失败或输出不合格，
            <strong>当前内容保持不变</strong>。
          </p>
          <p>图片、标注、敏感自查状态与步骤顺序都不会被这次操作改动。</p>
        </div>
      </Modal>

      <ExportDialog
        open={exportOpen}
        tutorialId={tutorialId}
        onClose={() => setExportOpen(false)}
        onLocateStep={locateExportStep}
        onBeforeStart={ensureExportable}
      />

      <AiReviewDialog
        open={aiReviewOpen}
        tutorialId={tutorialId}
        steps={steps}
        selectedStepId={selectedId}
        aiSettings={aiSettings}
        onClose={() => setAiReviewOpen(false)}
        onLocateStep={locateReviewStep}
      />

      <AiOrganizeDialog
        open={organizeOpen}
        tutorialId={tutorialId}
        steps={steps}
        aiSettings={aiSettings}
        onClose={() => setOrganizeOpen(false)}
        onLocateStep={(stepId) => void selectStep(stepId)}
        onApplied={handleOrganizeApplied}
      />

      <AiDeepDraftDialog
        open={deepDraftOpen}
        tutorialId={tutorialId}
        tutorial={tutorial}
        steps={steps}
        selectedStepId={selectedId}
        aiSettings={aiSettings}
        onClose={() => setDeepDraftOpen(false)}
        onLocateStep={(stepId) => {
          setDeepDraftOpen(false);
          void selectStep(stepId);
        }}
        onStepApplied={handleDeepDraftStepApplied}
        onTutorialChanged={(next) => syncMetaFromServer(next)}
      />

      <Modal
        open={splitOpen}
        title="拆分本步"
        onClose={() => setSplitOpen(false)}
        width={480}
        footer={
          <>
            <button type="button" className="btn ghost" onClick={() => setSplitOpen(false)}>
              取消
            </button>
            <button type="button" className="btn primary" onClick={() => void confirmSplit()}>
              在第 {splitOffset} 个字符处拆分
            </button>
          </>
        }
      >
        <div className="modal-text">
          <p>
            将在正文纯文本的第 <strong>{splitOffset}</strong>{' '}
            个字符处拆分：光标前的内容留在本步，光标后的内容成为一个新的步骤（紧跟在后面）。
          </p>
          <p>新步骤标题为原标题加“（续）”，不带截图与标注；两步都会被标记为“已编辑”，需要重新确认。</p>
          <p className="muted small">
            如需换一个位置，请先取消，然后在正文中点击目标位置，再点击“拆分本步”。
          </p>
        </div>
      </Modal>

      <Modal
        open={historyOpen}
        title="历史版本"
        onClose={() => setHistoryOpen(false)}
        width={640}
        footer={
          <button type="button" className="btn ghost" onClick={() => setHistoryOpen(false)}>
            关闭
          </button>
        }
      >
        <div className="ed2-history">
          {historyLoading && <LoadingBlock label="正在读取历史版本…" />}
          {!historyLoading && revisions && revisions.length === 0 && (
            <p className="muted">
              这一步还没有历史版本。每次编辑保存、合并、拆分或重新生成后，旧版本都会归档在这里。
            </p>
          )}
          {!historyLoading &&
            revisions?.map((revision) => (
              <div className="ed2-rev-item" key={revision.id}>
                <div className="ed2-rev-head">
                  <strong>{revision.title || '未命名步骤'}</strong>
                  <span className="muted small">
                    v{revision.revisionNo} · {REASON_LABELS[revision.reason] ?? revision.reason} ·{' '}
                    {formatFullDate(revision.createdAt)}
                  </span>
                </div>
                <p className="ed2-rev-text">{revision.plainText || '（无正文）'}</p>
                <div className="ed2-rev-foot">
                  <span className="chip source">{sourceLabel(revision.textSource)}</span>
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => void rollbackTo(revision.id)}
                    disabled={busy !== null || editingLocked}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    回滚到这一版
                  </button>
                </div>
              </div>
            ))}
          <p className="muted small">
            回滚只恢复标题与正文，不会恢复截图、标注或敏感自查状态；当前版本在回滚前也会自动归档。
          </p>
        </div>
      </Modal>
    </div>
  );
}
