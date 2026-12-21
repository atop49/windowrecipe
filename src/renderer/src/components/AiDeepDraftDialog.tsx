import { useEffect, useState } from 'react';
import { Check, Image as ImageIcon, RefreshCw, Sparkles } from 'lucide-react';
import type {
  AiSettingsView,
  DeepDraftApplyResult,
  DeepDraftSuggestion,
  RichTextDoc,
  Step,
  Tutorial,
} from '@shared/types';
import { api, errorText, unwrap } from '../api';
import { formatClock } from '../lib/format';
import { ErrorBanner, NoticeBanner, Spinner } from './Bits';
import { Modal } from './Modal';

interface Props {
  open: boolean;
  tutorialId: string;
  tutorial: Tutorial;
  steps: Step[];
  selectedStepId: string | null;
  aiSettings: AiSettingsView | null;
  onClose: () => void;
  onLocateStep: (stepId: string) => void;
  /** 批量应用成功后由编辑器合并服务端返回的教程与步骤。 */
  onApplied: (result: DeepDraftApplyResult) => void;
}

function plainDoc(description: string, tip: string | null): RichTextDoc {
  const text = tip ? `${description}\n提示：${tip}` : description;
  return {
    type: 'doc',
    content: text.split('\n').map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    })),
  };
}

function stepIndexLabel(steps: Step[], stepId: string): string {
  return String(steps.findIndex((step) => step.id === stepId) + 1);
}

export function AiDeepDraftDialog({
  open,
  tutorialId,
  tutorial,
  steps,
  selectedStepId,
  aiSettings,
  onClose,
  onLocateStep,
  onApplied,
}: Props): React.ReactElement | null {
  const [scope, setScope] = useState<'all' | 'step'>('all');
  const [allowScreenshots, setAllowScreenshots] = useState(false);
  const [note, setNote] = useState('');
  const [result, setResult] = useState<DeepDraftSuggestion | null>(null);
  const [running, setRunning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectMeta, setSelectMeta] = useState(true);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setError(null);
    setNotice(null);
    setSelectedIds(new Set());
    setSelectMeta(true);
    setNote('');
    setAllowScreenshots(false);
    // 默认对整篇教程生成建议；需要只处理当前步骤时由用户显式切换。
    setScope('all');
  }, [open]);

  if (!open) return null;

  const visionReady = Boolean(aiSettings?.ready && aiSettings.visionEnabled);
  const textReady = Boolean(aiSettings?.enabled && aiSettings.ready);
  const selectedStep = steps.find((step) => step.id === selectedStepId) ?? null;

  const metaTitle = result?.tutorialTitle.trim() ?? '';
  const metaSummary = result?.tutorialSummary.trim() ?? '';
  const metaChanged = Boolean(
    result && (metaTitle !== tutorial.title || metaSummary !== (tutorial.summary ?? '')),
  );
  const allSelected = Boolean(
    result &&
    result.suggestions.length > 0 &&
    result.suggestions.every((item) => selectedIds.has(item.stepId)) &&
    (!metaChanged || selectMeta),
  );
  const selectedCount =
    (result?.suggestions.filter((item) => selectedIds.has(item.stepId)).length ?? 0) +
    (metaChanged && selectMeta ? 1 : 0);

  async function run(): Promise<void> {
    if (running || applying) return;
    setRunning(true);
    setError(null);
    setNotice(null);
    // 重新生成时先清掉上一轮建议与勾选，避免请求失败后旧建议被误应用。
    setResult(null);
    setSelectedIds(new Set());
    setSelectMeta(true);
    try {
      const next = await unwrap(
        api.ai.deepDraft({
          tutorialId,
          scope,
          stepId: scope === 'step' ? (selectedStepId ?? undefined) : undefined,
          allowScreenshots: allowScreenshots && visionReady,
          note: note.trim() ? note.trim() : undefined,
        }),
      );
      setResult(next);
      setSelectedIds(new Set(next.suggestions.map((item) => item.stepId)));
      setSelectMeta(true);
    } catch (runErr) {
      setError(errorText(runErr, 'AI 深度成稿失败，教程内容未发生任何变化。'));
    } finally {
      setRunning(false);
    }
  }

  function toggleStep(stepId: string, checked: boolean): void {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(stepId);
      else next.delete(stepId);
      return next;
    });
  }

  function toggleAll(checked: boolean): void {
    if (!result) return;
    setSelectedIds(checked ? new Set(result.suggestions.map((item) => item.stepId)) : new Set());
    setSelectMeta(checked || !metaChanged);
  }

  async function applySelected(): Promise<void> {
    if (!result || applying || running) return;
    setError(null);
    setNotice(null);
    const chosen = result.suggestions.filter((item) => selectedIds.has(item.stepId));
    const stepMap = new Map(steps.map((step) => [step.id, step]));
    const payloadSteps: {
      stepId: string;
      baseRevision: number;
      title: string;
      richTextJson: RichTextDoc;
    }[] = [];
    for (const suggestion of chosen) {
      const step = stepMap.get(suggestion.stepId);
      if (!step) {
        setError('部分被选中的步骤已不存在，请点击“重新生成建议”后再应用；教程内容未被修改。');
        return;
      }
      payloadSteps.push({
        stepId: step.id,
        baseRevision: step.revision,
        title: suggestion.title,
        richTextJson: plainDoc(suggestion.description, suggestion.tip),
      });
    }
    const applyMeta = Boolean(selectMeta && metaChanged);
    if (payloadSteps.length === 0 && !applyMeta) {
      setError('请至少勾选一项要应用的修改。');
      return;
    }
    setApplying(true);
    try {
      const applied = await unwrap(
        api.ai.applyDeepDraft({
          tutorialId,
          ...(applyMeta
            ? {
                meta: {
                  title: metaTitle,
                  summary: metaSummary,
                  baseTitle: tutorial.title,
                  baseSummary: tutorial.summary ?? '',
                },
              }
            : {}),
          steps: payloadSteps,
        }),
      );
      onApplied(applied);
      onClose();
    } catch (applyErr) {
      setError(errorText(applyErr, '应用所选建议失败；教程内容未被修改，请刷新后重试。'));
    } finally {
      setApplying(false);
    }
  }

  const usable = scope === 'all' || selectedStepId !== null;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!running && !applying) onClose();
      }}
      title="深度成稿"
      width={780}
      footer={
        <div className="ai-deep-foot">
          <span>只生成建议，不自动修改教程；勾选后一次应用，旧版本保留在历史记录中。</span>
          <div className="ai-deep-foot-btns">
            <button type="button" className="btn ghost" onClick={onClose} disabled={running || applying}>
              关闭
            </button>
            <button
              type="button"
              className="btn soft"
              onClick={() => void run()}
              disabled={running || applying || !textReady || !usable}
              data-testid="ai-deep-run"
            >
              {running ? (
                <Spinner size={14} />
              ) : result ? (
                <RefreshCw size={14} aria-hidden="true" />
              ) : (
                <Sparkles size={14} aria-hidden="true" />
              )}
              {running ? '正在理解并撰写…' : result ? '重新生成建议' : '生成深度初稿建议'}
            </button>
            {result && (
              <button
                type="button"
                className="btn primary"
                onClick={() => void applySelected()}
                disabled={running || applying || selectedCount === 0}
                data-testid="ai-deep-apply-selected"
              >
                {applying ? <Spinner size={14} /> : <Check size={14} aria-hidden="true" />}
                {applying ? '正在应用…' : `应用所选（${selectedCount} 项）`}
              </button>
            )}
          </div>
        </div>
      }
    >
      <div className="ai-deep-dialog" data-testid="ai-deep-dialog">
        <p className="muted">
          先理解整篇教程并整理成简报，再结合可选的结构化截图观察分批撰写，最后检查空泛、重复与占位内容；有问题的步骤自动修正一次，仍不合格则跳过并保留原文。
        </p>
        {!textReady && (
          <NoticeBanner tone="warn">当前无法生成：内置 AI 服务尚未就绪。教程内容不会被修改。</NoticeBanner>
        )}
        <div className="ai-deep-options">
          <div className="ai-deep-scope" role="radiogroup" aria-label="深度成稿范围">
            <button
              type="button"
              role="radio"
              aria-checked={scope === 'all'}
              className={`chip-btn${scope === 'all' ? ' active' : ''}`}
              onClick={() => setScope('all')}
              disabled={running || applying}
              data-testid="ai-deep-scope-all"
            >
              整篇教程（{steps.length} 步）
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={scope === 'step'}
              className={`chip-btn${scope === 'step' ? ' active' : ''}`}
              onClick={() => setScope('step')}
              disabled={running || applying || !selectedStepId}
              title={
                selectedStepId ? '仅对当前步骤提出建议，但仍参考整篇教程上下文' : '请先在步骤列表选中一步'
              }
              data-testid="ai-deep-scope-step"
            >
              仅当前步骤{selectedStep ? `（第 ${stepIndexLabel(steps, selectedStep.id)} 步）` : ''}
            </button>
          </div>
          <label className={`ai-deep-consent${!visionReady ? ' disabled' : ''}`}>
            <input
              type="checkbox"
              checked={allowScreenshots}
              disabled={!visionReady || running || applying}
              onChange={(event) => setAllowScreenshots(event.target.checked)}
              data-testid="ai-deep-allow-images"
            />
            <span>
              <ImageIcon size={14} aria-hidden="true" /> 允许本次生成借助 AI 理解截图（可选）
              <small>
                {visionReady
                  ? '每步最多发送第一张结果截图（已包含标注/马赛克，不含操作前帧）；不勾选则仅依据文字生成。开启后能核对界面、按钮与结果，通常更贴合实际画面。'
                  : '尚未在「AI 助手」中开启「允许 AI 理解截图」；本次只能基于文字生成。开启后可在每次生成时单独勾选授权，可提升图文一致性。'}
              </small>
            </span>
          </label>
        </div>
        <label className="ai-deep-note">
          <span>补充说明（可选，最多 500 字）</span>
          <textarea
            value={note}
            maxLength={500}
            rows={2}
            placeholder="例如：这是给新同学看的 Windows + PowerShell 配置 Python 环境教程；请说明每步应看到的结果，并提醒常见易错点。"
            onChange={(event) => setNote(event.target.value)}
            disabled={running || applying}
            aria-label="深度成稿补充说明"
            data-testid="ai-deep-note"
          />
        </label>
        {error && <ErrorBanner message={error} />}
        {notice && <NoticeBanner tone="success">{notice}</NoticeBanner>}
        {running && (
          <div className="ai-deep-loading">
            <Spinner size={16} /> 正在理解教程简报
            {allowScreenshots && visionReady ? '、观察截图' : ''}并分批撰写，请稍候…
          </div>
        )}
        {result && !running && (
          <div className="ai-deep-result" data-testid="ai-deep-result">
            <div className="ai-deep-meta">
              已生成 {result.suggestions.length} 条步骤建议 · 文本模型 {result.model}
              {result.visionModel
                ? ` · 视觉模型 ${result.visionModel} · 已发送 ${result.imagesSent} 张截图`
                : ' · 未发送截图'}
              {' · '}
              {formatClock(result.generatedAt)}
            </div>
            {result.skippedReasons.length > 0 && (
              <ul className="ai-deep-notes">
                {result.skippedReasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
            <details className="ai-deep-brief" open data-testid="ai-deep-brief">
              <summary>AI 对教程的理解简报（先看是否准确，可修改补充说明后重新生成）</summary>
              <div className="ai-deep-brief-body">
                <p>
                  <strong>教程目标：</strong>
                  {result.brief.goal}
                </p>
                <p>
                  <strong>适用读者：</strong>
                  {result.brief.audience}
                </p>
                {result.brief.prerequisites.length > 0 && (
                  <div>
                    <strong>前置条件：</strong>
                    <ul>
                      {result.brief.prerequisites.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div>
                  <strong>阶段划分：</strong>
                  <div className="ai-deep-stages">
                    {result.brief.stages.map((stage, index) => (
                      <span key={`${stage.title}-${index}`} className="ai-deep-stage">
                        <b>{stage.title}</b>
                        {stage.stepNumbers.length > 0 ? `（第 ${stage.stepNumbers.join('、')} 步）` : ''}
                        {stage.purpose ? ` ${stage.purpose}` : ''}
                      </span>
                    ))}
                  </div>
                </div>
                {result.brief.structureNotes.length > 0 && (
                  <div>
                    <strong>结构观察：</strong>
                    <ul>
                      {result.brief.structureNotes.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {result.brief.terminology.length > 0 && (
                  <div>
                    <strong>术语统一：</strong>
                    <div className="ai-deep-terms">
                      {result.brief.terminology.map((item) => (
                        <span key={item.term}>
                          <b>{item.term}</b>：{item.meaning}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </details>
            <div className="ai-deep-toolbar">
              <label>
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={(event) => toggleAll(event.target.checked)}
                  disabled={applying}
                  data-testid="ai-deep-select-all"
                />
                全选
              </label>
              <span className="muted">已选 {selectedCount} 项；底部「应用所选」一次提交，不再逐条确认。</span>
            </div>
            <div className="ai-deep-meta-card" data-testid="ai-deep-meta-card">
              <div className="ai-deep-meta-head">
                <strong>教程标题与简介</strong>
                <label className="ai-deep-pick">
                  <input
                    type="checkbox"
                    checked={selectMeta && metaChanged}
                    onChange={(event) => setSelectMeta(event.target.checked)}
                    disabled={!metaChanged || applying}
                    data-testid="ai-deep-select-meta"
                  />
                  {metaChanged ? '采用教程标题与简介' : '与当前一致，无需修改'}
                </label>
              </div>
              <div className="ai-deep-diff">
                <span>标题</span>
                <p>
                  <s>{tutorial.title}</s> → <strong>{result.tutorialTitle}</strong>
                </p>
                <span>简介</span>
                <p>
                  <s>{tutorial.summary || '（暂无简介）'}</s> → {result.tutorialSummary}
                </p>
              </div>
            </div>
            {result.suggestions.map((suggestion) => {
              const step = steps.find((item) => item.id === suggestion.stepId);
              const index = step ? stepIndexLabel(steps, step.id) : '?';
              return (
                <article
                  key={suggestion.stepId}
                  className={`ai-deep-card${selectedIds.has(suggestion.stepId) ? ' selected' : ''}`}
                  data-testid="ai-deep-card"
                >
                  <div className="ai-deep-card-head">
                    <strong>第 {index} 步</strong>
                    <div className="ai-deep-card-tools">
                      {step && (
                        <button
                          type="button"
                          className="btn ghost small"
                          onClick={() => onLocateStep(step.id)}
                          disabled={applying}
                        >
                          定位步骤
                        </button>
                      )}
                      <label className="ai-deep-pick">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(suggestion.stepId)}
                          onChange={(event) => toggleStep(suggestion.stepId, event.target.checked)}
                          disabled={!step || applying}
                          data-testid={`ai-deep-select-${suggestion.stepId}`}
                        />
                        采用这一步
                      </label>
                    </div>
                  </div>
                  <div className="ai-deep-diff">
                    <span>标题</span>
                    <p>
                      <s>{suggestion.currentTitle || step?.title}</s> → <strong>{suggestion.title}</strong>
                    </p>
                    <span>正文</span>
                    <p>
                      <s>{suggestion.currentDescription || step?.plainText}</s> → {suggestion.description}
                    </p>
                    {suggestion.tip && (
                      <>
                        <span>提示</span>
                        <p className="ai-deep-tip">{suggestion.tip}</p>
                      </>
                    )}
                  </div>
                  {suggestion.observation && (
                    <details className="ai-deep-observation">
                      <summary>本步截图观察（AI 依据它撰写时可见）</summary>
                      <p>{suggestion.observation}</p>
                    </details>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
