import type { RichTextDoc, RichTextMark, RichTextNode, RichTextParagraph } from '../schemas/richText';
import { EMPTY_RICH_TEXT } from '../schemas/richText';
import { getCommentMarks, richTextToPlain } from '../richText/plain';

function cloneMarks(marks: RichTextMark[] | undefined): RichTextMark[] | undefined {
  return marks && marks.length > 0 ? marks.map((mark) => ({ ...mark })) : undefined;
}

function node(text: string, marks?: RichTextMark[]): RichTextNode {
  return marks && marks.length > 0
    ? { type: 'text', text, marks: cloneMarks(marks) }
    : { type: 'text', text };
}

/** 在纯文本字符偏移（段落以 \\n 连接）处把富文本拆为前后两段，保留 marks。 */
export function splitRichTextDoc(doc: RichTextDoc, offset: number): [RichTextDoc, RichTextDoc] {
  const plain = richTextToPlain(doc);
  const clamped = Math.max(0, Math.min(plain.length, Math.floor(offset)));
  const before: RichTextParagraph[] = [];
  const after: RichTextParagraph[] = [];
  let cursor = 0;
  let placed = false;
  const paragraphs = doc.content ?? [];
  for (let p = 0; p < paragraphs.length; p++) {
    const paragraph = paragraphs[p]!;
    const nodes = paragraph.content ?? [];
    const paragraphText = nodes.map((item) => item.text).join('');
    const paragraphStart = cursor;
    const paragraphEnd = paragraphStart + paragraphText.length;
    if (paragraphEnd < clamped && p < paragraphs.length - 1) {
      before.push({ type: 'paragraph', content: nodes.map((n) => node(n.text, n.marks)) });
      cursor = paragraphEnd + 1; // 段落之间的换行
      continue;
    }
    if (paragraphStart > clamped) {
      after.push({ type: 'paragraph', content: nodes.map((n) => node(n.text, n.marks)) });
      cursor = paragraphEnd + 1;
      continue;
    }
    // 分割点位于本段（含边界）
    const localCut = Math.max(0, Math.min(paragraphText.length, clamped - paragraphStart));
    const leftNodes: RichTextNode[] = [];
    const rightNodes: RichTextNode[] = [];
    let local = 0;
    for (const n of nodes) {
      const end = local + n.text.length;
      if (end <= localCut) leftNodes.push(node(n.text, n.marks));
      else if (local >= localCut) rightNodes.push(node(n.text, n.marks));
      else {
        const cut = localCut - local;
        if (cut > 0) leftNodes.push(node(n.text.slice(0, cut), n.marks));
        if (cut < n.text.length) rightNodes.push(node(n.text.slice(cut), n.marks));
      }
      local = end;
    }
    if (!placed) {
      before.push({ type: 'paragraph', content: leftNodes });
      after.push({ type: 'paragraph', content: rightNodes });
      placed = true;
    } else {
      after.push({ type: 'paragraph', content: rightNodes });
    }
    cursor = paragraphEnd + 1;
  }
  if (!placed) after.push({ type: 'paragraph', content: [] });
  if (after.length === 0) after.push({ type: 'paragraph', content: [] });
  if (before.length === 0) before.push({ type: 'paragraph', content: [] });
  return [
    { type: 'doc', content: before.length > 0 ? before : EMPTY_RICH_TEXT.content },
    { type: 'doc', content: after.length > 0 ? after : EMPTY_RICH_TEXT.content },
  ];
}

/** 合并两个文档：保留各自段落与 marks，作为新段落依次拼到主轴步骤末尾。 */
export function mergeRichTextDocs(primary: RichTextDoc, secondary: RichTextDoc): RichTextDoc {
  return {
    type: 'doc',
    content: [...(primary.content ?? []), ...(secondary.content ?? [])],
  };
}

/** 正文中引用到的全部批注 id。 */
export function referencedCommentIds(doc: RichTextDoc): string[] {
  const ids: string[] = [];
  for (const paragraph of doc.content ?? []) {
    ids.push(...getCommentMarks(paragraph.content ?? []));
  }
  return Array.from(new Set(ids));
}

/** 校验批注一致性：正文中每个 comment mark 必须有对应批注对象，且每个批注必须被引用。 */
export function commentConsistencyIssues(doc: RichTextDoc, commentIds: string[]): string[] {
  const referenced = new Set(referencedCommentIds(doc));
  const stored = new Set(commentIds);
  const issues: string[] = [];
  for (const id of referenced) if (!stored.has(id)) issues.push(`批注标记 ${id} 没有对应的批注内容。`);
  for (const id of stored) if (!referenced.has(id)) issues.push(`批注 ${id} 没有关联到任何正文文字。`);
  return issues;
}

/** 去掉所有批注 mark（清空批注对象时同步清理正文引用）。 */
export function stripCommentMarks(doc: RichTextDoc): RichTextDoc {
  return {
    type: 'doc',
    content: (doc.content ?? []).map((paragraph) => ({
      type: 'paragraph',
      content: (paragraph.content ?? []).map((item) => {
        const marks = (item.marks ?? []).filter((mark) => mark.type !== 'comment');
        return node(item.text, marks);
      }),
    })),
  };
}
