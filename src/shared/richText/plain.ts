import type { RichTextDoc, RichTextMark, RichTextNode } from '../schemas/richText';
import { EMPTY_RICH_TEXT } from '../schemas/richText';
import { INPUT_SUMMARY_DISPLAY } from '../constants';

/** 把富文本 JSON 转为纯文本：段落之间用换行连接；批注正文不在此函数内拼接（由界面单独列出）。 */
export function richTextToPlain(doc: RichTextDoc): string {
  return (doc.content ?? [])
    .map((paragraph) => (paragraph.content ?? []).map((node) => node.text).join(''))
    .join('\n');
}

/** 把纯文本包装成最小 Tiptap 文档：空文本得到一个空段落，不伪造编辑器结构。 */
export function makePlainDoc(text: string): RichTextDoc {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  return {
    type: 'doc',
    content: lines.map((line) =>
      line.length > 0
        ? { type: 'paragraph', content: [{ type: 'text', text: line.slice(0, 10_000) }] }
        : { type: 'paragraph', content: [] },
    ),
  };
}

/** 把旧版/外部输入统一成 schema 可接受的最小文档。 */
export function sanitizePlainDoc(text: string): RichTextDoc {
  const doc = makePlainDoc(text);
  return doc.content && doc.content.length > 0 ? doc : EMPTY_RICH_TEXT;
}

/** 用于标题/标签的截断：保留省略号，不把换行带入按钮文案。 */
export function truncateForDisplay(text: string, max = INPUT_SUMMARY_DISPLAY): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= max) return singleLine;
  if (max <= 1) return '…';
  return `${singleLine.slice(0, max - 1)}…`;
}

export function markIs(mark: RichTextMark, type: RichTextMark['type']): boolean {
  return mark.type === type;
}

export function getCommentMarks(nodes: RichTextNode[]): string[] {
  const ids: string[] = [];
  for (const node of nodes) {
    for (const mark of node.marks ?? []) {
      if (mark.type === 'comment' && !ids.includes(mark.attrs.commentId)) {
        ids.push(mark.attrs.commentId);
      }
    }
  }
  return ids;
}

export function richTextToTextNodes(doc: RichTextDoc): Array<{ text: string; marks: RichTextMark[] }> {
  const nodes: Array<{ text: string; marks: RichTextMark[] }> = [];
  for (const paragraph of doc.content ?? []) {
    for (const node of paragraph.content ?? []) {
      nodes.push({ text: node.text, marks: node.marks ?? [] });
    }
    if (nodes.length > 0 && paragraph !== (doc.content ?? [])[(doc.content ?? []).length - 1]) {
      nodes.push({ text: '\n', marks: [] });
    }
  }
  return nodes;
}
