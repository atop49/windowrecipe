import type { ReactNode } from 'react';
import { Bot, Combine, FileText, Sparkles } from 'lucide-react';
import type { AiSettingsView } from '@shared/types';
import { Modal } from './Modal';
import { NoticeBanner, Spinner } from './Bits';

export type AiHubMode = 'write' | 'inspect';

interface AiHubDialogProps {
  open: boolean;
  mode: AiHubMode;
  aiSettings: AiSettingsView | null;
  aiRunning: boolean;
  stepsCount: number;
  onClose: () => void;
  onDeepDraft: () => void;
  onQuickDraft: () => void;
  onReview: () => void;
  onOrganize: () => void;
}

/**
 * AI 功能统一入口：把“怎么写”和“怎么改”分成两个动作，
 * 每个动作只展示两种方式，避免编辑器顶部堆满按钮。
 */
export function AiHubDialog({
  open,
  mode,
  aiSettings,
  aiRunning,
  stepsCount,
  onClose,
  onDeepDraft,
  onQuickDraft,
  onReview,
  onOrganize,
}: AiHubDialogProps): ReactNode {
  const ready = Boolean(aiSettings?.ready && aiSettings.enabled);
  const noSteps = stepsCount === 0;
  const unavailableText = !aiSettings
    ? '正在读取 AI 服务状态…'
    : !aiSettings.enabled
      ? 'AI 服务已被关闭，可在「AI 助手」中重新开启。'
      : (aiSettings.reason ?? '内置 AI 服务尚未就绪，仍可手动编辑或使用本地模板。');

  const title = mode === 'write' ? 'AI 成稿' : 'AI 检查整理';

  return (
    <Modal open={open} title={title} onClose={onClose} width={620}>
      <div className="ai-hub" data-testid={`ai-hub-${mode}`}>
        <p className="ai-hub-intro">
          {mode === 'write'
            ? '让 AI 帮你把教程写得更完整。选择一种方式：先看建议再决定是否应用，或直接改写仍是草稿的纯文本步骤。'
            : '让 AI 帮你发现和整理问题。检查只读不改动；整理建议需要你逐条确认后才会应用。'}
        </p>

        {!aiSettings ? (
          <div className="ai-hub-loading" role="status">
            <Spinner size={16} /> 正在读取 AI 服务状态…
          </div>
        ) : !ready ? (
          <NoticeBanner tone="warn">{unavailableText}</NoticeBanner>
        ) : null}

        {mode === 'write' ? (
          <div className="ai-hub-options">
            <section className="ai-hub-card">
              <div className="ai-hub-icon" aria-hidden="true">
                <Sparkles size={18} />
              </div>
              <div className="ai-hub-card-body">
                <h4>深度成稿</h4>
                <p>
                  结合整篇教程上下文、操作摘要与现有文字，提出更完整的标题、简介与分步正文建议；可选用截图理解辅助。
                </p>
                <span className="ai-hub-tip">逐条确认后才应用，旧版本自动归档。</span>
              </div>
              <button
                type="button"
                className="btn primary small"
                onClick={onDeepDraft}
                disabled={!ready || noSteps}
                data-testid="hub-deep-draft"
              >
                深度成稿
              </button>
            </section>

            <section className="ai-hub-card">
              <div className="ai-hub-icon" aria-hidden="true">
                <FileText size={18} />
              </div>
              <div className="ai-hub-card-body">
                <h4>快速草稿</h4>
                <p>在后台批量改写仍是草稿且未被人工编辑的纯文本步骤，只生成标题与一句描述；不发送截图。</p>
                <span className="ai-hub-tip">人工编辑、已确认或带格式的步骤会被自动跳过。</span>
              </div>
              <button
                type="button"
                className="btn ghost small"
                onClick={onQuickDraft}
                disabled={!ready || noSteps || aiRunning}
                data-testid="hub-quick-draft"
              >
                {aiRunning ? 'AI 处理中…' : '快速草稿'}
              </button>
            </section>
          </div>
        ) : (
          <div className="ai-hub-options">
            <section className="ai-hub-card">
              <div className="ai-hub-icon" aria-hidden="true">
                <Bot size={18} />
              </div>
              <div className="ai-hub-card-body">
                <h4>检查问题</h4>
                <p>只读检查事实一致性、步骤完整性、表达与可选的图文一致性；不会修改任何内容。</p>
                <span className="ai-hub-tip">可定位到每条发现对应的步骤。</span>
              </div>
              <button
                type="button"
                className="btn primary small"
                onClick={onReview}
                disabled={!ready || noSteps}
                data-testid="hub-review"
              >
                检查问题
              </button>
            </section>

            <section className="ai-hub-card">
              <div className="ai-hub-icon" aria-hidden="true">
                <Combine size={18} />
              </div>
              <div className="ai-hub-card-body">
                <h4>整理步骤</h4>
                <p>给出合并、拆分或补全步骤的建议，并说明理由；不发送截图。</p>
                <span className="ai-hub-tip">每条建议需你确认后才会应用。</span>
              </div>
              <button
                type="button"
                className="btn ghost small"
                onClick={onOrganize}
                disabled={!ready || noSteps}
                data-testid="hub-organize"
              >
                整理步骤
              </button>
            </section>
          </div>
        )}

        {noSteps && <p className="ai-hub-note">当前教程还没有步骤，请先录制或补一步。</p>}
        {aiSettings && !aiSettings.enabled && (
          <p className="ai-hub-note">
            也可以到{' '}
            <a href="#/ai" onClick={onClose}>
              AI 助手
            </a>{' '}
            重新开启服务。
          </p>
        )}

        <div className="ai-hub-foot">
          <span>所有 AI 结果都不会自动覆盖人工编辑的内容。</span>
          <button type="button" className="btn ghost small" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </Modal>
  );
}
