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
  previousWindowTitle?: string | null;
  targetKind?: string | null;
  dragDistanceDip?: number;
  scrollDirection?: 'up' | 'down' | 'left' | 'right' | null;
  scrollSteps?: number;
  keyNames?: string[] | null;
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
    case 'drag':
      return '选中区域';
    case 'scroll':
      return '页面';
    case 'key':
      return '键盘';
    default:
      return '未识别名称的控件';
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
  const prev = clean(input.previousWindowTitle);
  const switched = prev && prev !== win ? `切换到「${win}」后，` : '';
  const kind = clean(input.targetKind);

  function clickTitle(base: string): string {
    return kind && !clean(input.target) ? base.replace('未识别名称的控件', kind) : base;
  }

  switch (input.actionType) {
    case 'click': {
      const count = Math.max(1, Math.trunc(input.clickCount ?? 1));
      if (count >= 2) {
        return {
          title: clickTitle(`连续点击「${truncateForDisplay(target, 28)}」${count} 次`),
          description: `${switched}在「${win}」中连续点击「${target}」区域 ${count} 次。`,
        };
      }
      return {
        title: clickTitle(`点击「${truncateForDisplay(target, 30)}」`),
        description: `${switched}在「${win}」中点击「${target}」区域${clean(input.target) ? '' : '（未识别名称，请对照截图确认位置）'}。`,
      };
    }
    case 'right_click': {
      return {
        title: clickTitle(`右键点击「${truncateForDisplay(target, 28)}」`),
        description: `${switched}在「${win}」中右键点击「${target}」区域，打开快捷菜单。`,
      };
    }
    case 'drag': {
      const km =
        input.dragDistanceDip && input.dragDistanceDip > 0
          ? `（约 ${Math.round(input.dragDistanceDip)} DIP）`
          : '';
      return {
        title: `拖动「${truncateForDisplay(target, 28)}」`,
        description: `${switched}在「${win}」中拖动「${target}」${km}，并释放鼠标。`,
      };
    }
    case 'scroll': {
      const dirMap = { up: '向上', down: '向下', left: '向左', right: '向右' } as const;
      const dir = input.scrollDirection ? dirMap[input.scrollDirection] : '向下';
      const steps = input.scrollSteps && input.scrollSteps > 0 ? ` ${input.scrollSteps} 格` : '';
      return {
        title: `${dir}滚动页面`,
        description: `在「${win}」中${dir}滚动页面${steps}。`,
      };
    }
    case 'key': {
      const keys = (input.keyNames ?? []).map(clean).filter(Boolean);
      const shown = keys.slice(0, 3).join(' → ');
      return {
        title: keys.length > 1 ? `按下 ${shown}${keys.length > 3 ? ' 等键' : ''}` : `按下 ${shown || '按键'}`,
        description: `${switched}在「${win}」中按下 ${keys.join('、') || '按键'}。`,
      };
    }
    case 'input': {
      const attach = clean(input.target);
      const focus = attach || (kind ? `未识别名称的${kind}` : target);
      switch (input.inputKind) {
        case 'password':
          return {
            title: '输入密码',
            description: `${switched}在「${focus}」中输入了密码（内容已隐藏）。`,
          };
        case 'text':
        case 'ascii':
          if (!summary) {
            return {
              title: '输入文本',
              description: `${switched}在「${focus}」中输入了一段文本，请人工补充具体内容。`,
            };
          }
          return {
            title: `输入「${truncateForDisplay(summary, 24)}」`,
            description: `${switched}在「${focus}」中输入「${summary}」。`,
          };
        case 'edited':
          return {
            title: '输入文本（已编辑）',
            description: `${switched}在「${focus}」中编辑了文本（已编辑，建议人工核对内容）。`,
          };
        case 'unknown':
        default:
          return {
            title: '输入一段文本',
            description: `${switched}在「${focus}」中输入了一段文本（未采集），请手动补充。`,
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
        description: prev ? `从「${prev}」切换到「${win}」继续操作。` : `切换到「${win}」继续操作。`,
      };
    case 'manual': {
      const title = truncateForDisplay(clean(input.manualTitle), 40) || '手动补录';
      return { title, description: `手动补录：${title}。` };
    }
    default:
      return { title: '操作步骤', description: `在「${win}」中完成了一步操作。` };
  }
}
