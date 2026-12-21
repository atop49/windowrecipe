import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, Check, Combine, Plus, RefreshCw, Scissors, ShieldCheck } from 'lucide-react';
import type {
  AiOrganizeBatchApplyResult,
  AiOrganizeConfidence,
  AiOrganizeResult,
  AiOrganizeSuggestion,
  AiSettingsView,
  Step,
} from '@shared/types';
import { api, errorText, isApiError, unwrap } from '../api';
import { formatClock } from '../lib/format';
import { Modal } from './Modal';
import { Spinner } from './Bits';

interface AiOrganizeDialogProps {
  open: boolean;
  tutorialId: string;
  steps: Step[];
  aiSettings: AiSettingsView | null;
  onClose: () => void;
  onLocateStep: (stepId: string) => void;
  onApplied: (result: AiOrganizeBatchApplyResult) => void;
}

const CONFIDENCE_LABEL: Record<AiOrganizeConfidence, string> = {
  high: '置信度：高',
  medium: '置信度：中',
  low: '置信度：低',
};

function organizeKindLabel(kind: AiOrganizeSuggestion['kind']): string {
  if (kind === 'merge') return '建议合并';
  if (kind === 'split') return '建议拆分';
  return '建议补全';
}

function organizeKindHint(kind: AiOrganizeSuggestion['kind']): string {
  if (kind === 'merge') {
    return '合并后保留第一步的截图、标注与操作前/后帧；第二步会移入已合并状态。两步都会标记为“已编辑”，需要重新确认。';
  }
  if (kind === 'split') {
    return '第一段覆盖原步骤并保留原截图与图标注（文字批注会清空）；第二段作为新步骤紧随其后，不携带截图，需要你补充截图。两步都会标记为“已编辑”。';
  }
  return '新步骤会追加到教程末尾，不带截图；敏感自查为“未检查”，需要你补充截图并确认。';
}

/**
 * A1：教程级 AI 整理建议。AI 仅生成建议，不直接改库；用户勾选后一次应用，
 * 服务端在同一事务中按 revision 快照校验并应用全部所选建议，冲突时整批不写入。
 */
export function AiOrganizeDialog({
  open,
  tutorialId,
  steps,
  aiSettings,
  onClose,
  onLocateStep,
  onApplied,
}: AiOrganizeDialogProps) {
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [result, setResult] = useState<AiOrganizeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const requestRef = useRef(0);

  const available = Boolean(aiSettings?.enabled && aiSettings.ready);

  const run = useCallback(async (): Promise<void> => {
    if (!available) return;
    const requestId = ++requestRef.current;
    setState('loading');
    setError(null);
    setResult(null);
    setSelectedIds(new Set());
    try {
      const next = await unwrap(api.ai.organize({ tutorialId }));
      if (requestId !== requestRef.current) return;
      setResult(next);
      setSelectedIds(new Set(next.suggestions.map((item) => item.id)));
      setState('ready');
    } catch (runError) {
      if (requestId !== requestRef.current) return;
      setState('error');
      setError(errorText(runError, 'AI 整理建议生成失败，教程内容未作任何改动。'));
    }
  }, [available, tutorialId]);

  // 每次打开都重新生成建议，并清空上一次的勾选状态。
  useEffect(() => {
    if (!open) return;
    setResult(null);
    setError(null);
    setSelectedIds(new Set());
    setApplying(false);
    if (available) void run();
    else setState('idle');
  }, [open, available, run]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !applying) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, applying, onClose]);

  const suggestions = result?.suggestions ?? [];
  const selected = suggestions.filter((suggestion) => selectedIds.has(suggestion.id));
  const allSelected = suggestions.length > 0 && selected.length === suggestions.length;

  function toggleSuggestion(id: string, checked: boolean): void {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function toggleAll(checked: boolean): void {
    setSelectedIds(checked ? new Set(suggestions.map((item) => item.id)) : new Set());
  }

  async function applySelected(): Promise<void> {
    if (!result || applying || selected.length === 0) return;
    setApplying(true);
    setError(null);
    try {
      const applied = await unwrap(
        api.ai.applyOrganizeBatch({
          tutorialId,
          suggestions: selected,
          baseRevisions: result.baseRevisions,
        }),
      );
      onApplied(applied);
    } catch (applyError) {
      setError(
        errorText(applyError, '应用所选建议失败，教程内容未作改动。') +
          (isApiError(applyError) && applyError.code === 'DB_VERSION_CONFLICT'
            ? '（部分步骤已在别处发生变化，整批未写入，请重新生成建议。）'
            : ''),
      );
    } finally {
      setApplying(false);
    }
  }

  function titleOf(stepId: string): string {
    return steps.find((step) => step.id === stepId)?.title || '未命名步骤';
  }

  return (
    <Modal
      open={open}
      title="整理步骤"
      onClose={() => {
        if (!applying) onClose();
      }}
      width={760}
      footer={
        <div className="ai-organize-foot">
          <span className="ai-organize-foot-note">
            <ShieldCheck size={14} aria-hidden="true" />
            只生成建议，不自动修改；勾选后一次应用
          </span>
          <div className="ai-organize-foot-btns">
            <button
              type="button"
              className="btn ghost"
              onClick={() => void run()}
              disabled={!available || state === 'loading' || applying}
              data-testid="ai-organize-run"
            >
              {state === 'loading' ? <Spinner size={14} /> : <RefreshCw size={14} aria-hidden="true" />}
              {result || state === 'error' ? '重新生成' : '生成建议'}
            </button>
            <button type="button" className="btn ghost" onClick={onClose} disabled={applying}>
              关闭
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => void applySelected()}
              disabled={applying || state !== 'ready' || selected.length === 0}
              data-testid="ai-organize-apply-selected"
            >
              {applying ? <Spinner size={14} /> : <Check size={14} aria-hidden="true" />}
              {applying ? '正在应用…' : `应用所选（${selected.length} 项）`}
            </button>
          </div>
        </div>
      }
    >
      <div className="ai-organize" data-testid="ai-organize-dialog">
        <p className="ai-organize-intro">
          AI
          会结合教程标题、简介与当前步骤的标题、描述、动作摘要，提出合并、拆分或补全步骤的建议，并说明理由与置信度。
          建议可能有误，是否采纳由你决定；AI 不发送截图，也不会自动修改任何步骤、标题或顺序。
        </p>

        {!available && aiSettings ? (
          <div className="ai-organize-unavailable" role="status" data-testid="ai-organize-unavailable">
            <strong>当前无法生成整理建议：内置 AI 服务尚未就绪。</strong>
            <p>
              {aiSettings && !aiSettings.enabled ? 'AI 服务已被关闭，请先到 ' : ''}
              <Link to="/ai" onClick={onClose} className="ai-link">
                AI 助手
              </Link>
              {aiSettings && !aiSettings.enabled
                ? ' 中重新开启。教程仍可全程手动编辑。'
                : ` ${aiSettings?.reason ?? '此版本未内置 AI 服务配置，仍可手动编辑。'}`}
            </p>
          </div>
        ) : !aiSettings ? (
          <p className="muted small">正在读取 AI 设置…</p>
        ) : null}

        {state === 'loading' && (
          <div className="ai-organize-loading" role="status">
            <Spinner size={18} />
            <div>
              <strong>AI 正在阅读本教程，生成整理建议…</strong>
              <p>期间教程内容不会被修改；可关闭对话框，但不会保存这次结果。</p>
            </div>
          </div>
        )}

        {error && (
          <div className="ai-organize-error" role="alert" data-testid="ai-organize-error">
            {error}
          </div>
        )}

        {state === 'ready' && result && suggestions.length === 0 && (
          <div className="ai-organize-empty" data-testid="ai-organize-empty">
            <Bot size={22} aria-hidden="true" />
            <div>
              <strong>AI 没有发现值得整理的步骤。</strong>
              <p>若认为教程仍需整理，也可以自行使用上下移、合并、拆分按钮。</p>
            </div>
          </div>
        )}

        {state === 'ready' && result && suggestions.length > 0 && (
          <>
            <div className="ai-organize-batch-toolbar">
              <label>
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={(event) => toggleAll(event.target.checked)}
                  disabled={applying}
                  data-testid="ai-organize-select-all"
                />
                全选
              </label>
              <span className="muted small">
                已选 {selected.length} 项 · 共 {suggestions.length} 条建议
              </span>
              <span className="muted small">
                模型 {result.model} · 生成于 {formatClock(result.generatedAt)} · 步骤数 {steps.length}
              </span>
            </div>
            <div className="ai-organize-list" data-testid="ai-organize-suggestions">
              {suggestions.map((suggestion) => {
                const checked = selectedIds.has(suggestion.id);
                return (
                  <article
                    key={suggestion.id}
                    className={`ai-suggestion${checked ? ' selected' : ''}`}
                    data-testid={`ai-suggestion-${suggestion.id}`}
                    data-kind={suggestion.kind}
                  >
                    <header className="ai-suggestion-head">
                      <span className={`ai-suggestion-check${checked ? ' checked' : ''}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => toggleSuggestion(suggestion.id, event.target.checked)}
                          disabled={applying}
                          data-testid={`ai-organize-select-${suggestion.id}`}
                          aria-label={`采用这条整理建议：${suggestion.reason}`}
                        />
                      </span>
                      <span className={`ai-suggestion-kind kind-${suggestion.kind}`}>
                        {suggestion.kind === 'merge' ? (
                          <Combine size={14} aria-hidden="true" />
                        ) : suggestion.kind === 'split' ? (
                          <Scissors size={14} aria-hidden="true" />
                        ) : (
                          <Plus size={14} aria-hidden="true" />
                        )}
                        {organizeKindLabel(suggestion.kind)}
                      </span>
                      <span className={`ai-suggestion-confidence conf-${suggestion.confidence}`}>
                        {CONFIDENCE_LABEL[suggestion.confidence]}
                      </span>
                      <span className="muted small">理由：{suggestion.reason}</span>
                    </header>

                    {suggestion.kind === 'merge' && (
                      <div className="ai-suggestion-body">
                        <div className="ai-suggestion-merge-source">
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => {
                              onClose();
                              onLocateStep(suggestion.stepIds[0]);
                            }}
                            disabled={applying}
                          >
                            {titleOf(suggestion.stepIds[0])}
                          </button>
                          <span aria-hidden="true">＋</span>
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => {
                              onClose();
                              onLocateStep(suggestion.stepIds[1]);
                            }}
                            disabled={applying}
                          >
                            {titleOf(suggestion.stepIds[1])}
                          </button>
                        </div>
                        <div className="ai-suggestion-result">
                          <span className="ai-suggestion-tag">合并后的标题</span>
                          <strong>{suggestion.title}</strong>
                          <span className="ai-suggestion-tag">合并后的描述</span>
                          <p>{suggestion.description}</p>
                        </div>
                      </div>
                    )}

                    {suggestion.kind === 'split' && (
                      <div className="ai-suggestion-body">
                        <div className="ai-suggestion-merge-source">
                          <span className="ai-suggestion-tag">原步骤</span>
                          <button
                            type="button"
                            className="btn ghost small"
                            onClick={() => {
                              onClose();
                              onLocateStep(suggestion.stepId);
                            }}
                            disabled={applying}
                          >
                            {titleOf(suggestion.stepId)}
                          </button>
                        </div>
                        <div className="ai-suggestion-split-grid">
                          <div className="ai-suggestion-result">
                            <span className="ai-suggestion-tag">第一段（留在原步骤）</span>
                            <strong>{suggestion.firstTitle}</strong>
                            <p>{suggestion.firstDescription}</p>
                          </div>
                          <div className="ai-suggestion-result">
                            <span className="ai-suggestion-tag">第二段（新步骤，无截图）</span>
                            <strong>{suggestion.secondTitle}</strong>
                            <p>{suggestion.secondDescription}</p>
                          </div>
                        </div>
                      </div>
                    )}

                    {suggestion.kind === 'complete' && (
                      <div className="ai-suggestion-body">
                        <div className="ai-suggestion-result">
                          <span className="ai-suggestion-tag">建议追加到教程末尾</span>
                          <strong>{suggestion.title}</strong>
                          <p>{suggestion.description}</p>
                        </div>
                      </div>
                    )}

                    <p className="ai-suggestion-hint">{organizeKindHint(suggestion.kind)}</p>
                  </article>
                );
              })}
            </div>
            <p className="ai-organize-privacy">
              文本整理建议不发送截图或图标注；默认不发送窗口标题（是否包含窗口标题遵循“AI 助手”中的开关）。
              勾选的建议会一次提交：任一条与当前步骤版本冲突或彼此重叠，整批都不会写入，需要重新生成后再选。
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}
