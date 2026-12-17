import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChevronLeft, FileText, ImageOff, ShieldCheck } from 'lucide-react';
import { drawAnnotation } from '@shared/render/annotation';
import type { AnnotationJson, RichTextDoc, RichTextNode, Step } from '@shared/types';
import { api, errorText, unwrap } from '../api';
import {
  actionLabel,
  formatFullDate,
  formatRelative,
  sensitiveLabel,
  sourceLabel,
  workflowLabel,
} from '../lib/format';
import { EmptyState, ErrorBanner, LoadingBlock, NoticeBanner, Spinner } from './Bits';

interface Loaded {
  title: string;
  summary: string;
  isSample: boolean;
  createdAt: number;
  updatedAt: number;
  steps: Step[];
}

function RichTextPreview({ doc }: { doc: RichTextDoc }): ReactNode {
  const paragraphs = doc.content ?? [];
  const empty = paragraphs.every((paragraph) => !paragraph.content || paragraph.content.length === 0);
  if (paragraphs.length === 0 || empty) {
    return <p className="rt-empty">（这一步还没有描述）</p>;
  }
  return (
    <div className="rt-preview">
      {paragraphs.map((paragraph, pIndex) => (
        <p key={pIndex}>
          {!paragraph.content || paragraph.content.length === 0 ? (
            <br />
          ) : (
            paragraph.content.map((node, nIndex) => renderNode(node, nIndex))
          )}
        </p>
      ))}
    </div>
  );
}

function renderNode(node: RichTextNode, key: number): ReactNode {
  const style: CSSProperties = {};
  let commented = false;
  for (const mark of node.marks ?? []) {
    if (mark.type === 'bold') style.fontWeight = 700;
    if (mark.type === 'textStyle') style.color = mark.attrs.color;
    if (mark.type === 'highlight') {
      style.backgroundColor = mark.attrs.color;
      style.padding = '0.05em 0.12em';
      style.borderRadius = '3px';
    }
    if (mark.type === 'comment') commented = true;
  }
  return (
    <span key={key} className={commented ? 'rt-commented' : undefined} style={style}>
      {node.text}
    </span>
  );
}

function AnnotatedImage({ step }: { step: Step }): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const url = api.assets.toUrl(step.screenshotPath);
    if (!url) {
      setFailed(true);
      return undefined;
    }
    let cancelled = false;
    setFailed(false);
    const image = new window.Image();
    image.onload = () => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const width = step.annotation.image?.width ?? image.naturalWidth;
      const height = step.annotation.image?.height ?? image.naturalHeight;
      if (!width || !height) {
        setFailed(true);
        return;
      }
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) {
        setFailed(true);
        return;
      }
      const annotation: AnnotationJson = step.annotation.image
        ? step.annotation
        : { ...step.annotation, image: { width, height } };
      try {
        drawAnnotation(context, image, annotation);
        setFailed(false);
      } catch {
        setFailed(true);
      }
    };
    image.onerror = () => {
      if (!cancelled) setFailed(true);
    };
    image.src = url;
    return () => {
      cancelled = true;
    };
  }, [step]);

  if (!step.screenshotPath || failed) {
    return (
      <div className="shot-fallback" role="img" aria-label="截图不可用">
        <ImageOff size={26} aria-hidden="true" />
        <span>这一步暂时没有可用的截图</span>
      </div>
    );
  }
  return (
    <div className="shot-frame">
      <canvas
        ref={canvasRef}
        className="shot-canvas"
        role="img"
        aria-label={`第 ${step.orderIndex + 1} 步截图`}
      />
    </div>
  );
}

export function EditorPage(): ReactNode {
  const { id } = useParams<{ id: string }>();
  const [detail, setDetail] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info' | 'warn'; text: string } | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) {
      setLoading(false);
      setLoadError('缺少教程编号。');
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void (async () => {
      try {
        const result = await unwrap(api.tutorials.get(id));
        if (cancelled) return;
        setDetail({
          title: result.tutorial.title,
          summary: result.tutorial.summary,
          isSample: result.tutorial.isSample,
          createdAt: result.tutorial.createdAt,
          updatedAt: result.tutorial.updatedAt,
          steps: result.steps,
        });
        setTitleDraft(result.tutorial.title);
        setSelectedId((current) => {
          if (current && result.steps.some((step) => step.id === current)) return current;
          return result.steps[0]?.id ?? null;
        });
      } catch (err) {
        if (!cancelled) setLoadError(errorText(err, '教程加载失败。'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, reloadKey]);

  const saveTitle = async (): Promise<void> => {
    if (!detail || !id) return;
    const title = titleDraft.trim();
    if (title === detail.title) {
      setTitleDraft(detail.title);
      return;
    }
    if (!title) {
      setTitleError('标题不能为空，已恢复为原标题。');
      setTitleDraft(detail.title);
      return;
    }
    if (title.length > 80) {
      setTitleError('标题不能超过 80 个字符。');
      return;
    }
    setSavingTitle(true);
    setTitleError(null);
    try {
      const updated = await unwrap(api.tutorials.rename(id, title));
      setDetail((current) =>
        current ? { ...current, title: updated.title, updatedAt: updated.updatedAt } : current,
      );
      setTitleDraft(updated.title);
      setNotice({ tone: 'success', text: '教程标题已保存。' });
    } catch (err) {
      setTitleError(errorText(err, '标题保存失败。'));
    } finally {
      setSavingTitle(false);
    }
  };

  if (loading) {
    return (
      <section className="editor-page">
        <LoadingBlock label="正在打开教程…" />
      </section>
    );
  }

  if (loadError || !detail) {
    return (
      <section className="editor-page">
        <Link className="btn ghost back-link" to="/">
          <ChevronLeft size={16} aria-hidden="true" />
          返回教程库
        </Link>
        <ErrorBanner
          message={loadError ?? '教程不存在。'}
          onRetry={() => setReloadKey((value) => value + 1)}
        />
      </section>
    );
  }

  const selected = detail.steps.find((step) => step.id === selectedId) ?? detail.steps[0] ?? null;
  const confirmed = detail.steps.filter((step) => step.workflowState === 'confirmed').length;

  return (
    <section className="editor-page">
      <div className="editor-head">
        <Link className="btn ghost back-link" to="/">
          <ChevronLeft size={16} aria-hidden="true" />
          返回教程库
        </Link>
        <div className="editor-title">
          <div className="title-line">
            <input
              className="title-input"
              value={titleDraft}
              maxLength={80}
              aria-label="教程标题"
              disabled={savingTitle}
              onChange={(event) => {
                setTitleDraft(event.target.value);
                setTitleError(null);
              }}
              onBlur={() => void saveTitle()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
                if (event.key === 'Escape') {
                  setTitleDraft(detail.title);
                  setTitleError(null);
                  event.currentTarget.blur();
                }
              }}
            />
            {savingTitle ? <Spinner size={16} /> : null}
          </div>
          <div className="editor-chips">
            {detail.isSample ? <span className="chip sample">示例</span> : null}
            <span className="chip draft">{detail.steps.length} 个步骤</span>
            <span className="chip exported">已确认 {confirmed}</span>
            <span className="muted small">标题编辑后按 Enter 或移开焦点保存</span>
          </div>
        </div>
      </div>

      {notice ? (
        <NoticeBanner tone={notice.tone} onClose={() => setNotice(null)}>
          {notice.text}
        </NoticeBanner>
      ) : null}
      {titleError ? <ErrorBanner message={titleError} /> : null}

      <NoticeBanner tone="info">
        迭代一预览版：这里可以浏览步骤、阅读富文本并查看已烘焙效果的只读预览；文字精修、图片标注与导出流程会在后续迭代中开放。
      </NoticeBanner>

      {detail.steps.length === 0 ? (
        <EmptyState icon={<FileText size={28} />} title="这个教程还没有步骤">
          <p>录制结束后步骤会自动出现在这里；也可以返回教程库重新录制。</p>
          <Link className="btn primary" to="/">
            回到教程库
          </Link>
        </EmptyState>
      ) : (
        <div className="editor-grid">
          <aside className="step-rail card" aria-label="步骤列表">
            <div className="rail-head">
              <h2>步骤</h2>
              <span>{detail.steps.length}</span>
            </div>
            <ol className="step-list">
              {detail.steps.map((step, index) => {
                const isSelected = step.id === selected?.id;
                return (
                  <li key={step.id}>
                    <button
                      type="button"
                      className={`step-item${isSelected ? ' active' : ''}`}
                      aria-current={isSelected ? 'step' : undefined}
                      onClick={() => setSelectedId(step.id)}
                    >
                      <span className="step-no">{index + 1}</span>
                      <span className="step-item-body">
                        <span className="step-title" title={step.title}>
                          {step.title || '未命名步骤'}
                        </span>
                        <span className="step-sub">
                          {actionLabel(step.actionType)} · {sourceLabel(step.textSource)}
                        </span>
                      </span>
                      <span
                        className={`state-dot state-${step.workflowState}`}
                        title={workflowLabel(step.workflowState)}
                      />
                    </button>
                  </li>
                );
              })}
            </ol>
          </aside>

          <main className="preview-pane card">
            {selected ? (
              <>
                <div className="preview-head">
                  <div>
                    <div className="eyebrow">
                      步骤 {selected.orderIndex + 1} / {detail.steps.length}
                    </div>
                    <h1>{selected.title || '未命名步骤'}</h1>
                  </div>
                  <div className="preview-chips">
                    <span className={`chip state-${selected.workflowState}`}>
                      {workflowLabel(selected.workflowState)}
                    </span>
                    <span className="chip source">{sourceLabel(selected.textSource)}</span>
                  </div>
                </div>

                <div className="preview-section">
                  <h3>文字说明</h3>
                  <RichTextPreview doc={selected.richText} />
                </div>

                {selected.annotation.comments.length > 0 ? (
                  <div className="preview-section comments-block">
                    <h3>批注</h3>
                    {selected.annotation.comments.map((comment) => (
                      <p key={comment.id}>
                        <span className="comment-index">[{comment.index}]</span>
                        {comment.text}
                      </p>
                    ))}
                  </div>
                ) : null}

                <div className="preview-section shot-section">
                  <div className="section-head">
                    <h3>截图与标注</h3>
                    <span className="muted small">{selected.annotation.shapes.length} 个标注</span>
                  </div>
                  <AnnotatedImage step={selected} />
                  <div className="shot-foot">
                    <ShieldCheck size={15} aria-hidden="true" />
                    <span>敏感信息自查：{sensitiveLabel(selected.sensitiveReview)}</span>
                    {selected.sensitiveReview === 'masked' ? (
                      <span className="muted">· 请确认马赛克覆盖完整</span>
                    ) : null}
                  </div>
                </div>
              </>
            ) : null}
          </main>

          <aside className="meta-pane" aria-label="步骤信息">
            {selected ? (
              <div className="card meta-card">
                <h3>本步骤</h3>
                <dl>
                  <dt>工作流状态</dt>
                  <dd>{workflowLabel(selected.workflowState)}</dd>
                  <dt>文字来源</dt>
                  <dd>{sourceLabel(selected.textSource)}</dd>
                  <dt>敏感信息</dt>
                  <dd>{sensitiveLabel(selected.sensitiveReview)}</dd>
                  <dt>动作类型</dt>
                  <dd>{actionLabel(selected.actionType)}</dd>
                  <dt>修订号</dt>
                  <dd>revision {selected.revision}</dd>
                  <dt>更新时间</dt>
                  <dd>{formatRelative(selected.updatedAt)}</dd>
                </dl>
              </div>
            ) : null}
            <div className="card meta-card">
              <h3>教程信息</h3>
              <dl>
                <dt>步骤数</dt>
                <dd>
                  {detail.steps.length} 步（已确认 {confirmed}）
                </dd>
                <dt>创建时间</dt>
                <dd>{formatFullDate(detail.createdAt)}</dd>
                <dt>最近更新</dt>
                <dd>{formatFullDate(detail.updatedAt)}</dd>
                <dt>教程编号</dt>
                <dd className="mono small">{id}</dd>
              </dl>
              {detail.summary ? <p className="meta-summary">{detail.summary}</p> : null}
            </div>
            <div className="card tip-card">
              <h3>草稿与确认</h3>
              <p>
                “草稿”表示尚未人工确认。人工修改后进入“已编辑”，确认后才能作为可导出内容；任何后续修改都会退回已编辑。
              </p>
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}
