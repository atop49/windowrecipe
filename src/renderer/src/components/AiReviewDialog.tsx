import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Bot, CheckCircle2, Eye, FileText, RefreshCw, Sparkles } from 'lucide-react';
import type {
  AiReviewCategory,
  AiReviewCoverageItem,
  AiReviewEvidenceType,
  AiReviewFinding,
  AiReviewResult,
  AiReviewScope,
  AiReviewSeverity,
  AiSettingsView,
  Step,
} from '@shared/types';
import { api, errorText, unwrap } from '../api';
import { Modal } from './Modal';
import { ErrorBanner, Spinner } from './Bits';

const CATEGORY_LABELS: Record<AiReviewCategory, string> = {
  fact: '事实一致性',
  completeness: '步骤完整性',
  image_text: '图文一致性',
  readability: '表达可读性',
};

const SEVERITY_LABELS: Record<AiReviewSeverity, string> = {
  high: '高',
  medium: '中',
  low: '低',
};

const EVIDENCE_LABELS: Record<AiReviewEvidenceType, string> = {
  text: '文字依据',
  image: '截图依据',
  inference: '推测 · 需核实',
};

const COVERAGE_LABELS: Array<{ key: keyof AiReviewResult['coverage']; label: string }> = [
  { key: 'fact', label: 'A · 事实一致性' },
  { key: 'completeness', label: 'B · 步骤完整性' },
  { key: 'imageText', label: 'C · 图文一致性' },
  { key: 'readability', label: 'D · 表达与可读性' },
];

const COVERAGE_STATUS_LABELS: Record<AiReviewCoverageItem['status'], string> = {
  checked: '已检查',
  skipped: '未检查',
  failed: '失败',
  partial: '部分完成',
};

function stepLabel(step: Step | undefined, index: number): string {
  if (!step) return '';
  return `第 ${index + 1} 步 · ${step.title}`;
}

export function AiReviewDialog({
  open,
  tutorialId,
  steps,
  selectedStepId,
  aiSettings,
  onClose,
  onLocateStep,
}: {
  open: boolean;
  tutorialId: string;
  steps: Step[];
  selectedStepId: string | null;
  aiSettings: AiSettingsView | null;
  onClose: () => void;
  onLocateStep: (stepId: string) => void;
}): ReactNode {
  const [scope, setScope] = useState<AiReviewScope>('tutorial');
  const [allowScreenshots, setAllowScreenshots] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiReviewResult | null>(null);
  const seqRef = useRef(0);

  const textConfigured = Boolean(
    aiSettings && aiSettings.enabled && aiSettings.hasKey && aiSettings.keyAvailable,
  );
  const visionConfigured = Boolean(
    aiSettings &&
    aiSettings.visionEnabled &&
    aiSettings.visionBaseUrl.trim() &&
    aiSettings.visionModel.trim() &&
    aiSettings.hasVisionKey &&
    aiSettings.visionKeyAvailable,
  );
  const hasSelection = Boolean(selectedStepId && steps.some((step) => step.id === selectedStepId));
  const effectiveScope: AiReviewScope = scope === 'step' && hasSelection ? 'step' : 'tutorial';
  const noSteps = steps.length === 0;
  const canRun = textConfigured && !running && !noSteps;

  // 每次打开都是一次全新的只读检查；明确不继承上一次的截图授权。
  useEffect(() => {
    if (!open) return;
    seqRef.current += 1;
    setScope('tutorial');
    setAllowScreenshots(false);
    setRunning(false);
    setError(null);
    setResult(null);
  }, [open, tutorialId]);

  // 弹窗关闭后若请求仍在进行，结果直接丢弃，不再更新界面。
  useEffect(() => {
    if (!open) seqRef.current += 1;
  }, [open]);

  function changeScope(next: AiReviewScope): void {
    if (running || next === effectiveScope) return;
    setScope(next);
    setResult(null);
    setError(null);
  }

  async function runReview(): Promise<void> {
    if (!canRun) return;
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    setRunning(true);
    setError(null);
    try {
      const value = await unwrap(
        api.ai.review({
          tutorialId,
          scope: effectiveScope,
          stepId: effectiveScope === 'step' && selectedStepId ? selectedStepId : undefined,
          allowScreenshots: effectiveScope === 'step' || allowScreenshots ? allowScreenshots : false,
        }),
      );
      if (seqRef.current !== seq) return;
      setResult(value);
    } catch (err) {
      if (seqRef.current !== seq) return;
      setError(errorText(err, '检查未能完成，请稍后重试。'));
    } finally {
      if (seqRef.current === seq) setRunning(false);
    }
  }

  const indexByStepId = new Map(steps.map((step, index) => [step.id, index]));
  const findings = result?.findings ?? [];
  const counts = findings.reduce(
    (acc, item) => {
      acc[item.category] += 1;
      return acc;
    },
    { fact: 0, completeness: 0, image_text: 0, readability: 0 } as Record<AiReviewCategory, number>,
  );

  return (
    <Modal
      open={open}
      title="AI 帮检查"
      onClose={onClose}
      width={720}
      footer={
        <>
          <span className="ai-review-foot-note">只读检查 · 不会修改任何文字、标注或状态</span>
          <button type="button" className="btn ghost" onClick={onClose}>
            关闭
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void runReview()}
            disabled={!canRun}
            data-testid="ai-review-run"
          >
            {running ? <Spinner size={14} /> : result ? <RefreshCw size={14} /> : <Sparkles size={14} />}
            {running ? '正在检查…' : result ? '重新检查' : '开始检查'}
          </button>
        </>
      }
    >
      <div className="ai-review" data-testid="ai-review-dialog">
        <p className="ai-review-intro">
          AI 会对照教程的标题、简介、步骤事件摘要与文字描述，指出可能的事实不一致、描述缺漏和难懂的表达；
          配置视觉模型并明确同意后，还会逐张核对截图里的实际界面与文字是否一致；截图可能只覆盖分屏中的一个窗口，
          画面里没看到的步骤不会被当成错误结论。
        </p>

        {!textConfigured && (
          <div className="ai-review-unavailable" role="status" data-testid="ai-review-unavailable">
            <strong>当前无法检查：AI 文本模型尚未就绪。</strong>
            <p>
              {aiSettings && !aiSettings.enabled
                ? 'AI 助手已被关闭。'
                : aiSettings && aiSettings.hasKey && !aiSettings.keyAvailable
                  ? '已保存的 API Key 无法解密，请重新填写。'
                  : '请在 AI 助手中填写接口地址、模型与 API Key，并启用 AI。'}
            </p>
            <a href="#/ai" onClick={onClose}>
              前往 AI 助手设置
            </a>
          </div>
        )}

        <section className="ai-review-controls">
          <div className="ai-review-row">
            <span className="ai-review-label">检查范围</span>
            <div className="ai-review-scope" role="group" aria-label="检查范围">
              <button
                type="button"
                className={`ai-scope-btn${effectiveScope === 'tutorial' ? ' active' : ''}`}
                onClick={() => changeScope('tutorial')}
                disabled={running}
                aria-pressed={effectiveScope === 'tutorial'}
              >
                <FileText size={14} aria-hidden="true" />
                整篇教程（{steps.length} 步）
              </button>
              <button
                type="button"
                className={`ai-scope-btn${effectiveScope === 'step' ? ' active' : ''}`}
                onClick={() => changeScope('step')}
                disabled={running || !hasSelection}
                aria-pressed={effectiveScope === 'step'}
                title={hasSelection ? undefined : '请先在左侧选择要检查的步骤'}
              >
                <Bot size={14} aria-hidden="true" />
                仅当前步骤
              </button>
            </div>
          </div>

          <div className={`ai-review-vision${visionConfigured ? '' : ' disabled'}`}>
            <label className="ai-review-check">
              <input
                type="checkbox"
                checked={allowScreenshots && visionConfigured}
                onChange={(event) => setAllowScreenshots(event.target.checked)}
                disabled={!visionConfigured || running}
                data-testid="ai-review-allow-images"
              />
              <span>
                <strong>允许发送本次检查范围的截图给视觉模型（可选）</strong>
                <small>
                  {visionConfigured ? (
                    <>
                      视觉模型：{aiSettings?.visionModel}（{aiSettings?.visionBaseUrl}）。
                      每张截图会先在本地把标注与马赛克烘焙进图片，再逐张发送（默认发送操作后帧）；只用于核对图文一致性。
                      不勾选则绝不发送截图。
                    </>
                  ) : (
                    <>
                      尚未启用或配置可用的视觉模型（需在「AI 助手」中开启视觉模型并配置支持图像输入的模型）。
                      本次只能检查文字，<strong>图文一致性会标记为“未检查”</strong>，AI 不会猜测截图内容。
                    </>
                  )}
                </small>
              </span>
            </label>
            <p className="ai-review-privacy">
              文本检查发送步骤标题、描述、动作摘要与教程标题/简介；默认不发送窗口标题。截图与原始标注数据不会写入其他位置。
            </p>
          </div>
        </section>

        {running && (
          <div className="ai-review-running" role="status">
            <Spinner size={18} />
            <div>
              <strong>正在检查，请保持窗口打开…</strong>
              <p>
                文本检查通常几秒完成；启用图文核对后，每个带截图的步骤都要等待一次视觉模型请求，步骤多时可能需要一两分钟。
                期间不会修改任何教程内容。
              </p>
            </div>
          </div>
        )}

        {error && <ErrorBanner message={error} onRetry={() => void runReview()} />}

        {result && !running && (
          <div className="ai-review-result" data-testid="ai-review-result">
            <div className="ai-review-meta">
              <span>
                <CheckCircle2 size={14} aria-hidden="true" /> 已检查 {result.coveredStepIds.length} 个步骤
              </span>
              <span>文本模型：{result.model ?? '—'}</span>
              {result.visionModel && (
                <span>
                  <Eye size={14} aria-hidden="true" /> 视觉模型：{result.visionModel}
                </span>
              )}
              <span>{new Date(result.checkedAt).toLocaleString('zh-CN')}</span>
            </div>

            <div className="ai-review-coverage">
              {COVERAGE_LABELS.map(({ key, label }) => {
                const item = result.coverage[key];
                return (
                  <div key={key} className={`ai-cov ai-cov-${item.status}`} data-testid={`ai-cov-${key}`}>
                    <div className="ai-cov-head">
                      <strong>{label}</strong>
                      <span className="ai-cov-status">{COVERAGE_STATUS_LABELS[item.status]}</span>
                    </div>
                    <p>{item.message}</p>
                    {key !== 'imageText' && counts[key as AiReviewCategory] > 0 && (
                      <small>{counts[key as AiReviewCategory]} 条发现</small>
                    )}
                  </div>
                );
              })}
            </div>

            {findings.length === 0 ? (
              <div className="ai-review-empty">
                <Sparkles size={18} aria-hidden="true" />
                <div>
                  <strong>本次检查未发现问题。</strong>
                  <p>未发现问题不代表内容一定无误；AI 只检查了上方标注的范围，请结合真人视角最终核对。</p>
                </div>
              </div>
            ) : (
              <ul className="ai-findings">
                {findings.map((item) => (
                  <FindingItem
                    key={item.id}
                    item={item}
                    stepText={
                      item.stepId && indexByStepId.has(item.stepId)
                        ? stepLabel(
                            steps[indexByStepId.get(item.stepId) as number],
                            indexByStepId.get(item.stepId) as number,
                          )
                        : item.stepId
                          ? '步骤不在当前列表'
                          : '整篇教程'
                    }
                    onLocate={
                      item.stepId && indexByStepId.has(item.stepId)
                        ? () => onLocateStep(item.stepId as string)
                        : undefined
                    }
                  />
                ))}
              </ul>
            )}

            <p className="ai-review-disclaimer">
              AI
              发现仅供参考，可能判断错误或遗漏。请逐条核对后，在编辑器中自行修改；本功能不会自动替换任何内容，也不会更改“已确认”状态。
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}

function FindingItem({
  item,
  stepText,
  onLocate,
}: {
  item: AiReviewFinding;
  stepText: string;
  onLocate?: () => void;
}): ReactNode {
  return (
    <li className={`ai-finding ai-finding-${item.severity}`} data-testid="ai-finding">
      <div className="ai-finding-head">
        <span className={`ai-sev ai-sev-${item.severity}`}>严重程度：{SEVERITY_LABELS[item.severity]}</span>
        <span className="ai-cat">{CATEGORY_LABELS[item.category]}</span>
        <span className={`ai-evi ai-evi-${item.evidenceType}`}>{EVIDENCE_LABELS[item.evidenceType]}</span>
        <span className="ai-finding-step">{stepText}</span>
        {onLocate && (
          <button type="button" className="btn ghost small ai-finding-locate" onClick={onLocate}>
            定位步骤
          </button>
        )}
      </div>
      <p className="ai-finding-summary">{item.summary}</p>
      {item.suggestion && (
        <p className="ai-finding-suggestion">
          <strong>建议：</strong>
          {item.suggestion}
        </p>
      )}
      {item.excerpt && <blockquote className="ai-finding-excerpt">“{item.excerpt}”</blockquote>}
    </li>
  );
}
