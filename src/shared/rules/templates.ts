import type { ActionType } from '../schemas/step';
import type { InputKind } from './input';
import { truncateForDisplay } from '../richText/plain';

export interface TemplateInput {
  actionType: ActionType;
  target?: string | null;
  windowTitle?: string | null;
  clickCount?: number;
  inputKind?: InputKind | null;
  inputSummary?: string | null;
  shortcut?: string | null;
  manualTitle?: string | null;
  attachedInput?: boolean;
}

export interface StepTemplate {
  title: string;
  description: string;
}

function clean(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function defaultTarget(action: ActionType): string {
  switch (action) {
    case 'input':
      return '输入框';
    case 'shortcut':
      return '当前窗口';
    default:
      return '目标区域';
  }
}

function targetLabel(input: TemplateInput): string {
  return clean(input.target) || defaultTarget(input.actionType);
}

/**
 * 本地中文模板（tpl-1）。AI 不可用、超时或校验失败时，步骤仍由这里生成可读描述。
 * 密码与未采集输入绝不回显任何按键字符。
 */
export function buildStepTemplate(input: TemplateInput): StepTemplate {
  const win = clean(input.windowTitle) || '当前窗口';
  const target = targetLabel(input);
  const summary = clean(input.inputSummary);

  switch (input.actionType) {
    case 'click': {
      const count = Math.max(1, Math.trunc(input.clickCount ?? 1));
      if (count >= 2) {
        return {
          title: `连续点击「${truncateForDisplay(target, 28)}」${count} 次`,
          description: `在「${win}」中连续点击「${target}」区域 ${count} 次。`,
        };
      }
      return {
        title: `点击「${truncateForDisplay(target, 30)}」`,
        description: `在「${win}」中点击「${target}」区域。`,
      };
    }
    case 'input': {
      switch (input.inputKind) {
        case 'password':
          return {
            title: '输入密码',
            description: `在「${target}」中输入了密码（内容已隐藏）。`,
          };
        case 'text':
        case 'ascii':
          if (!summary) {
            return {
              title: '输入文本',
              description: `在「${target}」中输入了一段文本，请人工补充具体内容。`,
            };
          }
          return {
            title: `输入「${truncateForDisplay(summary, 24)}」`,
            description: `在「${target}」中输入「${summary}」。`,
          };
        case 'edited':
          return {
            title: '输入文本（已编辑）',
            description: `在「${target}」中编辑了文本（已编辑，建议人工核对内容）。`,
          };
        case 'unknown':
        default:
          return {
            title: '输入一段文本',
            description: `在「${target}」中输入了一段文本（未采集），请手动补充。`,
          };
      }
    }
    case 'shortcut': {
      const combo = clean(input.shortcut) || '快捷键';
      return { title: `按下 ${combo}`, description: `使用快捷键 ${combo} 完成操作。` };
    }
    case 'window_switch':
      return {
        title: `切换到「${truncateForDisplay(win, 28)}」`,
        description: `切换到「${win}」继续操作。`,
      };
    case 'manual': {
      const title = truncateForDisplay(clean(input.manualTitle), 40) || '手动补录';
      return { title, description: `手动补录：${title}。` };
    }
    default:
      return { title: '操作步骤', description: `在「${win}」中完成了一步操作。` };
  }
}
