import { z } from 'zod';
import { AppError } from '../../../shared/errors';
import type { Step } from '../../../shared/schemas/step';
import { extractJsonObject, type ChatMessage } from './aiClient';

export const AI_DRAFT_PROMPT_VERSION = 'draft-v1';
export const AI_COVER_PROMPT_VERSION = 'cover-v1';

export interface StepEventSummary {
  id: string;
  action: Step['actionType'];
  title: string;
  currentDescription: string;
  clickCount?: number;
  target?: string | null;
  shortcut?: string | null;
  inputSummary?: string | null;
  windowTitle?: string | null;
  passwordInput?: boolean;
}

export const DRAFT_SYSTEM_PROMPT = [
  '你是桌面软件操作教程的编辑。用户会给出若干步骤的事件摘要（JSON），请为每一步写中文标题和一句中文描述。',
  '要求：',
  '1. 只能根据给出的证据写作，不要编造未出现的菜单项、文件名、版本号或界面细节。',
  '2. 标题不超过 20 个汉字，概括本步目的；描述是一句完整的话，不超过 60 个汉字，说明“在哪里做什么、结果是什么”。',
  '3. 保持原 id 不变，不要合并、拆分、增删步骤，不要改写与事件无关的内容。',
  '4. 输入摘要可能是占位符（例如“密码已隐藏”“已输入 N 个字符”），只能按其字面含义描述，不得猜测密码或未采集的文字。',
  '5. 只输出严格 JSON，格式为 {"items":[{"id":"步骤 id","title":"中文标题","description":"中文描述"}]}，不要输出 Markdown 或解释。',
].join('\n');

export const COVER_SYSTEM_PROMPT = [
  '你是桌面软件操作教程的编辑。用户会给出教程当前标题与步骤标题列表（JSON），请写一个中文教程标题和一段中文简介。',
  '要求：',
  '1. 标题不超过 24 个汉字，简介不超过 120 个汉字，概括要完成的任务与主要步骤，不夸大、不编造软件功能。',
  '2. 只输出严格 JSON：{"title":"教程标题","summary":"教程简介"}，不要输出 Markdown 或解释。',
].join('\n');

export const REPAIR_PROMPT =
  '上一次输出不符合要求。请只返回符合约定格式的严格 JSON，不要包含 Markdown 代码围栏或任何解释。';

/** 白名单投影：只把事件摘要发给 AI，绝不发送截图、路径、Key、原始按键序列或其他教程内容。 */
export function summarizeStepForAi(step: Step, sendWindowTitle: boolean): StepEventSummary {
  return {
    id: step.id,
    action: step.actionType,
    title: step.title,
    currentDescription: step.plainText,
    ...(step.context.clickCount !== undefined ? { clickCount: step.context.clickCount } : {}),
    ...(step.context.target !== undefined ? { target: step.context.target } : {}),
    ...(step.context.shortcut !== undefined ? { shortcut: step.context.shortcut } : {}),
    ...(step.context.inputSummary !== undefined ? { inputSummary: step.context.inputSummary } : {}),
    ...(step.context.passwordInput || step.context.inputKind === 'password' ? { passwordInput: true } : {}),
    ...(sendWindowTitle && step.context.window?.title ? { windowTitle: step.context.window.title } : {}),
  };
}

export function buildDraftMessages(
  steps: Step[],
  sendWindowTitle: boolean,
  tutorialStepCount: number,
): ChatMessage[] {
  const payload = {
    language: 'zh-CN',
    tutorial: { stepCount: tutorialStepCount },
    steps: steps.map((step) => summarizeStepForAi(step, sendWindowTitle)),
  };
  return [
    { role: 'system', content: DRAFT_SYSTEM_PROMPT },
    { role: 'user', content: JSON.stringify(payload) },
  ];
}

export function buildCoverMessages(
  tutorialTitle: string,
  tutorialSummary: string,
  stepTitles: string[],
): ChatMessage[] {
  return [
    { role: 'system', content: COVER_SYSTEM_PROMPT },
    {
      role: 'user',
      content: JSON.stringify({
        language: 'zh-CN',
        currentTitle: tutorialTitle,
        currentSummary: tutorialSummary,
        steps: stepTitles.map((title) => ({ title })),
      }),
    },
  ];
}

const draftItemSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(300),
});

const draftResponseSchema = z.object({ items: z.array(draftItemSchema).max(20) });

export interface DraftItem {
  id: string;
  title: string;
  description: string;
}

/** 校验 AI 草稿输出：只接受被请求的 id，缺失 id 视为不合格（由流水线触发一次修复）。 */
export function parseDraftResponse(text: string, requestedIds: string[]): DraftItem[] {
  const parsed = draftResponseSchema.safeParse(extractJsonObject(text));
  if (!parsed.success) {
    throw new AppError('AI_BAD_RESPONSE', 'AI 返回的步骤 JSON 不符合格式要求。');
  }
  const requested = new Set(requestedIds);
  const byId = new Map<string, DraftItem>();
  for (const item of parsed.data.items) {
    if (requested.has(item.id) && !byId.has(item.id)) {
      byId.set(item.id, {
        id: item.id,
        title: item.title.replace(/\s+/g, ' ').trim().slice(0, 80),
        description: item.description.replace(/\s+/g, ' ').trim().slice(0, 300),
      });
    }
  }
  const missing = requestedIds.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw new AppError('AI_BAD_RESPONSE', `AI 输出缺少 ${missing.length} 个步骤，需要修复。`, {
      missingCount: missing.length,
    });
  }
  return requestedIds.map((id) => byId.get(id)!);
}

const coverResponseSchema = z.object({
  title: z.string().trim().min(1).max(80),
  summary: z.string().trim().min(1).max(300),
});

export function parseCoverResponse(text: string): { title: string; summary: string } {
  const parsed = coverResponseSchema.safeParse(extractJsonObject(text));
  if (!parsed.success) {
    throw new AppError('AI_BAD_RESPONSE', 'AI 返回的封面 JSON 不符合格式要求。');
  }
  return {
    title: parsed.data.title.replace(/\s+/g, ' ').trim().slice(0, 80),
    summary: parsed.data.summary.replace(/\s+/g, ' ').trim().slice(0, 300),
  };
}
