import { useEffect, useState } from 'react';
import { Bot, Check, Image as ImageIcon, RefreshCw, Sparkles } from 'lucide-react';
import type {
  AiSettingsView,
  DeepDraftStepSuggestion,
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
  onStepApplied: (step: Step) => void;
  onTutorialChanged: (tutorial: Tutorial) => void;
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

export function AiDeepDraftDialog({
  open,
  tutorialId,
  tutorial,
  steps,
  selectedStepId,
  aiSettings,
  onClose,
  onLocateStep,
  onStepApplied,
  onTutorialChanged,
}: Props): React.ReactElement | null {
  const [scope, setScope] = useState<'all' | 'step'>('all');
  const [allowScreenshots, setAllowScreenshots] = useState(false);
  const [result, setResult] = useState<DeepDraftSuggestion | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [appliedIds, setAppliedIds] = useState<Set<string>>(new Set());
  const [metaApplied, setMetaApplied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setError(null);
    setNotice(null);
    setAppliedIds(new Set());
    setMetaApplied(false);
    setAllowScreenshots(false);
    // 默认对整篇教程生成建议；需要只处理当前步骤时由用户显式切换。
    setScope('all');
  }, [open]);

  if (!open) return null;

  const visionReady = Boolean(
    aiSettings?.visionEnabled &&
    aiSettings.visionKeyAvailable &&
    aiSettings.visionBaseUrl &&
    aiSettings.visionModel,
  );
  const textReady = Boolean(aiSettings?.enabled && aiSettings.hasKey && aiSettings.keyAvailable);
  const selectedStep = steps.find((step) => step.id === selectedStepId) ?? null;

  async function run(): Promise<void> {
    if (running) return;
    setRunning(true);
    setError(null);
    setNotice(null);
    // 重新生成时先清掉上一轮建议，避免请求失败后旧建议被误当成新结果应用。
    setResult(null);
    setAppliedIds(new Set());
    setMetaApplied(false);
    try {
      const next = await unwrap(
        api.ai.deepDraft({
          tutorialId,
          scope,
          stepId: scope === 'step' ? (selectedStepId ?? undefined) : undefined,
          allowScreenshots: allowScreenshots && visionReady,
        }),
      );
      setResult(next);
      setAppliedIds(new Set());
      setMetaApplied(false);
    } catch (runErr) {
      setError(errorText(runErr, 'AI 深度成稿失败，教程内容未发生任何变化。'));
    } finally {
      setRunning(false);
    }
  }

  async function applyMeta(): Promise<void> {
    if (!result || metaApplied) return;
    setBusyStep('meta');
    setError(null);
    try {
      let next = tutorial;
      if (result.tutorialTitle.trim() && result.tutorialTitle !== tutorial.title) {
        next = await unwrap(api.tutorials.rename(tutorial.id, result.tutorialTitle.trim()));
      }
      if (result.tutorialSummary.trim() && result.tutorialSummary !== next.summary) {
        next = await unwrap(api.tutorials.updateSummary(tutorial.id, result.tutorialSummary.trim()));
      }
      onTutorialChanged(next);
      setMetaApplied(true);
      setNotice('已应用新的教程标题与简介。');
    } catch (metaErr) {
      setError(errorText(metaErr, '应用标题/简介失败。'));
    } finally {
      setBusyStep(null);
    }
  }

  async function applyStep(suggestion: DeepDraftStepSuggestion): Promise<void> {
    if (busyStep) return;
    const step = steps.find((item) => item.id === suggestion.stepId);
    if (!step) return;
    if (!window.confirm(`确认用 AI 建议替换「${step.title}」的标题与正文？旧版本会保留在历史记录中。`))
      return;
    setBusyStep(suggestion.stepId);
    setError(null);
    try {
      const updated = await unwrap(
        api.steps.update(step.id, step.revision, {
          title: suggestion.title,
          richTextJson: plainDoc(suggestion.description, suggestion.tip),
        }),
      );
      onStepApplied(updated);
      setAppliedIds((prev) => new Set(prev).add(suggestion.stepId));
      setNotice(`已应用「${suggestion.title}」。可继续逐条确认其他建议。`);
    } catch (applyErr) {
      setError(errorText(applyErr, '应用该步骤失败；教程内容未被修改。'));
    } finally {
      setBusyStep(null);
    }
  }

  const usable = scope === 'all' || selectedStepId !== null;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!running) onClose();
      }}
      title="AI 深度成稿"
      width={760}
      footer={
        <div className="ai-deep-foot">
          <span>只生成建议，不自动修改教程；每条建议都需要你确认后才会应用。</span>
          <div className="ai-deep-foot-btns">
            <button type="button" className="btn ghost" onClick={onClose} disabled={running}>
              关闭
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => void run()}
              disabled={running || !textReady || !usable}
              data-testid="ai-deep-run"
            >
              {running ? (
                <Spinner size={14} />
              ) : result ? (
                <RefreshCw size={14} aria-hidden="true" />
              ) : (
                <Sparkles size={14} aria-hidden="true" />
              )}
              {running ? '正在生成…' : result ? '重新生成建议' : '生成深度初稿建议'}
            </button>
          </div>
        </div>
      }
    >
      <div className="ai-deep-dialog" data-testid="ai-deep-dialog">
        <p className="muted">
          结合整篇教程上下文、每步操作摘要与现有文字，生成更完整的教程初稿；配置并启用视觉模型且明确同意后，还会观察每步第一张结果截图（已包含标注与马赛克，不含操作前帧）。
        </p>
        {!textReady && (
          <NoticeBanner tone="warn">
            当前无法生成：AI 文本模型尚未就绪（需要在 AI 助手页启用并保存 API Key）。教程内容不会被修改。
          </NoticeBanner>
        )}
        <div className="ai-deep-options">
          <div className="ai-deep-scope" role="radiogroup" aria-label="深度成稿范围">
            <button
              type="button"
              role="radio"
              aria-checked={scope === 'all'}
              className={`chip-btn${scope === 'all' ? ' active' : ''}`}
              onClick={() => setScope('all')}
              disabled={running}
            >
              整篇教程（{steps.length} 步）
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={scope === 'step'}
              className={`chip-btn${scope === 'step' ? ' active' : ''}`}
              onClick={() => setScope('step')}
              disabled={running || !selectedStepId}
              title={
                selectedStepId ? '仅对当前步骤提出建议，但仍参考整篇教程上下文' : '请先在步骤列表选中一步'
              }
            >
              仅当前步骤{selectedStep ? `（第 ${stepIndexLabel(steps, selectedStep.id)} 步）` : ''}
            </button>
          </div>
          <label className={`ai-deep-consent${!visionReady ? ' disabled' : ''}`}>
            <input
              type="checkbox"
              checked={allowScreenshots}
              disabled={!visionReady}
              onChange={(event) => setAllowScreenshots(event.target.checked)}
              data-testid="ai-deep-allow-images"
            />
            <span>
              <ImageIcon size={14} aria-hidden="true" /> 允许发送本次范围的步骤截图给视觉模型（可选）
              <small>
                {visionReady
                  ? `视觉模型：${aiSettings?.visionModel ?? ''}。每步最多发送第一张结果截图；不勾选则仅依据文字生成。`
                  : '尚未启用视觉模型，本次只能基于文字生成。可在 AI 助手页配置。'}
              </small>
            </span>
          </label>
        </div>
        {error && <ErrorBanner message={error} />}
        {notice && <NoticeBanner tone="success">{notice}</NoticeBanner>}
        {running && (
          <div className="ai-deep-loading">
            <Spinner size={16} /> 正在理解教程上下文{allowScreenshots && visionReady ? '并观察截图' : ''}
            ，请稍候…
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
            <div className="ai-deep-meta-card" data-testid="ai-deep-meta-card">
              <div className="ai-deep-meta-head">
                <strong>教程标题与简介</strong>
                <button
                  type="button"
                  className="btn soft small"
                  onClick={() => void applyMeta()}
                  disabled={Boolean(busyStep) || metaApplied}
                  data-testid="ai-deep-apply-meta"
                >
                  {metaApplied ? <Check size={13} aria-hidden="true" /> : null}
                  {metaApplied ? '已应用' : '应用标题与简介'}
                </button>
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
              const applied = appliedIds.has(suggestion.stepId);
              return (
                <article key={suggestion.stepId} className="ai-deep-card" data-testid="ai-deep-card">
                  <div className="ai-deep-card-head">
                    <strong>第 {index} 步</strong>
                    {step && (
                      <button type="button" className="btn ghost small" onClick={() => onLocateStep(step.id)}>
                        定位步骤
                      </button>
                    )}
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
                  <div className="ai-deep-card-actions">
                    <button
                      type="button"
                      className="btn primary small"
                      onClick={() => void applyStep(suggestion)}
                      disabled={Boolean(busyStep) || applied || !step}
                      data-testid="ai-deep-apply-step"
                    >
                      {applied ? (
                        <Check size={13} aria-hidden="true" />
                      ) : (
                        <Bot size={13} aria-hidden="true" />
                      )}
                      {applied ? '已应用此步' : '确认应用此步'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}

function stepIndexLabel(steps: Step[], stepId: string): string {
  return String(steps.findIndex((step) => step.id === stepId) + 1);
}
