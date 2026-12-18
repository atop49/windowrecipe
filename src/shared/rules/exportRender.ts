import type { AnnotationComment, AnnotationJson } from '../schemas/annotation';
import type { RichTextDoc, RichTextMark } from '../schemas/richText';
import { referencedCommentIds } from './richTextOps';

export interface ExportRenderStep {
  id: string;
  title: string;
  richText: RichTextDoc;
  annotation: AnnotationJson;
  /** 已与标注/马赛克一起烘焙的 PNG；HTML 用 data URL，Markdown 用相对路径。 */
  bakedDataUrl?: string | null;
  bakedRelativePath?: string | null;
  /** 多图步骤：直接给出每张烘焙图，优先于上面的单图 legacy 字段。 */
  bakedImages?: { bakedDataUrl?: string | null; bakedRelativePath?: string | null }[];
}

export interface ExportRenderInput {
  title: string;
  summary: string;
  steps: ExportRenderStep[];
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Windows 保留字符/控制字符清理、空白压缩、去首尾点与空格、按字符截断到 60 个 Unicode 码点。 */
export function sanitizeExportBase(raw: string, maxLength = 60): string {
  let base = raw
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim();
  const chars = Array.from(base);
  if (chars.length > maxLength) {
    base = chars
      .slice(0, maxLength)
      .join('')
      .replace(/[.\s]+$/g, '');
  }
  const stem = base.split('.')[0] ?? base;
  if (!base || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) base = '未命名教程';
  return base;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 默认文件名前缀：{安全标题}-{本地时间 yyyyMMdd-HHmm}。唯一性由导出服务检查。 */
export function defaultExportBase(title: string, now: number): string {
  const date = new Date(now);
  const stamp = `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}`;
  return `${sanitizeExportBase(title)}-${stamp}`;
}

function commentIndexMap(annotation: AnnotationJson): Map<string, number> {
  const map = new Map<string, number>();
  for (const comment of annotation.comments) map.set(comment.id, comment.index);
  return map;
}

function markWrapHtml(
  text: string,
  marks: RichTextMark[] | undefined,
  indexMap: Map<string, number>,
): string {
  let html = escapeHtml(text).replace(/\n/g, '<br>');
  if (!marks || marks.length === 0) return html;
  let color: string | null = null;
  let highlight: string | null = null;
  let bold = false;
  const comments: number[] = [];
  for (const mark of marks) {
    if (mark.type === 'bold') bold = true;
    else if (mark.type === 'textStyle') color = mark.attrs.color;
    else if (mark.type === 'highlight') highlight = mark.attrs.color;
    else if (mark.type === 'comment') {
      const index = indexMap.get(mark.attrs.commentId);
      if (index !== undefined) comments.push(index);
    }
  }
  if (bold) html = `<strong>${html}</strong>`;
  if (color) html = `<span style="color:${color}">${html}</span>`;
  if (highlight) html = `<mark style="background-color:${highlight}">${html}</mark>`;
  for (const index of comments) html = `${html}<sup class="comment-ref">[${index}]</sup>`;
  return html;
}

export function renderRichTextHtml(doc: RichTextDoc, annotation: AnnotationJson): string {
  const indexMap = commentIndexMap(annotation);
  const paragraphs = doc.content ?? [];
  if (paragraphs.length === 0) return '';
  return paragraphs
    .map((paragraph) => {
      const inner = (paragraph.content ?? [])
        .map((node) => markWrapHtml(node.text, node.marks, indexMap))
        .join('');
      return `<p>${inner || '<br>'}</p>`;
    })
    .join('\n');
}

function commentsForHtml(doc: RichTextDoc, annotation: AnnotationJson): string {
  const used = new Set(referencedCommentIds(doc));
  const comments = annotation.comments.filter((comment) => used.has(comment.id));
  if (comments.length === 0) return '';
  const items = [...comments]
    .sort((a, b) => a.index - b.index)
    .map(
      (comment) =>
        `<div class="comment-item"><span class="comment-index">[${comment.index}]</span><span>${escapeHtml(comment.text)}</span></div>`,
    )
    .join('');
  return `<aside class="comments" aria-label="批注"><div class="comments-title">批注</div>${items}</aside>`;
}

const EXPORT_CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #ffffff; color: #263042; }
body {
  font-family: "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif;
  font-size: 15px; line-height: 1.75; padding: 36px 44px 48px;
  max-width: 900px; margin: 0 auto;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
header.doc-head { border-bottom: 2px solid #131926; padding-bottom: 14px; margin-bottom: 26px; }
header.doc-head .kicker { font-size: 12px; letter-spacing: .12em; color: #4c64e8; font-weight: 700; }
header.doc-head h1 { font-size: 28px; line-height: 1.35; margin: 8px 0 6px; color: #131926; }
header.doc-head .summary { color: #64748b; font-size: 14px; margin: 0; }
section.step { margin: 0 0 28px; padding: 0 0 22px; border-bottom: 1px solid #e6eaf2; }
section.step:last-of-type { border-bottom: 0; }
section.step h2 { font-size: 20px; line-height: 1.4; margin: 0 0 10px; color: #131926; page-break-after: avoid; break-after: avoid; }
section.step h2 .step-number { display: inline-block; min-width: 32px; height: 32px; line-height: 32px; text-align: center; border-radius: 8px; background: #131926; color: #fff; font-size: 16px; margin-right: 10px; padding: 0 6px; vertical-align: 2px; }
section.step p { margin: 8px 0; white-space: normal; }
section.step strong { font-weight: 700; }
mark { padding: 1px 2px; border-radius: 2px; color: inherit; }
sup.comment-ref { color: #b45309; font-size: 11px; font-weight: 700; margin-left: 1px; }
figure.screenshot { margin: 12px 0 14px; page-break-inside: avoid; break-inside: avoid; }
figure.screenshot img { display: block; max-width: 100%; height: auto; border: 1px solid #d9deea; border-radius: 6px; }
figure.screenshot figcaption { font-size: 12px; color: #78849b; margin-top: 4px; }
aside.comments { margin-top: 12px; padding: 10px 14px; border-left: 3px solid #c98a1c; background: #fff8e8; border-radius: 4px; page-break-inside: avoid; break-inside: avoid; }
aside.comments .comments-title { font-weight: 700; font-size: 13px; color: #8a5a0a; margin-bottom: 4px; }
aside.comments .comment-item { font-size: 13px; line-height: 1.6; margin: 2px 0; }
aside.comments .comment-index { font-weight: 700; color: #a16207; margin-right: 6px; }
footer.doc-foot { margin-top: 28px; padding-top: 10px; border-top: 1px solid #e6eaf2; color: #8a94a8; font-size: 12px; }
@media (max-width: 680px) { body { padding: 20px 16px 32px; } header.doc-head h1 { font-size: 23px; } section.step h2 { font-size: 18px; } }
@media print {
  body { padding: 0; max-width: none; font-size: 11.5pt; line-height: 1.7; }
  header.doc-head h1 { font-size: 22pt; }
  section.step { margin-bottom: 20px; padding-bottom: 16px; }
  section.step h2 { font-size: 15pt; }
  section.step, figure.screenshot, aside.comments { page-break-inside: avoid; break-inside: avoid; }
  section.step.allow-break { page-break-inside: auto; break-inside: auto; }
}
`;

/**
 * 生成完全自包含的教程 HTML：单文件、无脚本、无外链、无网络请求；
 * 图片只允许内嵌的烘焙 PNG data URL；用户文本全部经过 HTML 转义。
 */
export function buildExportHtml(input: ExportRenderInput): string {
  const title = escapeHtml(input.title || '未命名教程');
  const sections: string[] = [];
  for (let i = 0; i < input.steps.length; i++) {
    const step = input.steps[i]!;
    const number = i + 1;
    const pictures = step.bakedImages ?? (step.bakedDataUrl ? [{ bakedDataUrl: step.bakedDataUrl }] : []);
    const visiblePictures = pictures.filter((picture) => Boolean(picture.bakedDataUrl));
    // 多图步骤若整体禁止跨页，会在封面上留下大片空白；改为允许在图片之间自然分页，
    // 同时保留单图的 figure 不被拆开（见 EXPORT_CSS 的 print 规则）。
    const breakableClass = visiblePictures.length > 1 ? ' allow-break' : '';
    const figure = visiblePictures
      .map((picture, imageIndex) => {
        const caption =
          pictures.length > 1 ? `第 ${number} 步 · 图 ${imageIndex + 1}` : `第 ${number} 步截图`;
        return `<figure class="screenshot"><img src="${picture.bakedDataUrl}" alt="${caption}" /><figcaption>${caption}</figcaption></figure>`;
      })
      .join('');
    const body = renderRichTextHtml(step.richText, step.annotation) || '<p><br></p>';
    sections.push(
      `<section class="step${breakableClass}" data-step-id="${escapeHtml(step.id)}">` +
        `<h2><span class="step-number">${number}</span>${escapeHtml(step.title || '未命名步骤')}</h2>` +
        `${figure}${body}${commentsForHtml(step.richText, step.annotation)}</section>`,
    );
  }
  const summary = input.summary.trim() ? `<p class="summary">${escapeHtml(input.summary.trim())}</p>` : '';
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">',
    `<meta name="generator" content="WindowRecipe">`,
    `<title>${title}</title>`,
    `<style>${EXPORT_CSS}</style>`,
    '</head>',
    '<body>',
    '<header class="doc-head">',
    '<div class="kicker">WINDOWRECIPE · 图文教程</div>',
    `<h1>${title}</h1>`,
    summary,
    '</header>',
    '<main>',
    ...sections,
    '</main>',
    `<footer class="doc-foot">由 WindowRecipe 导出于 ${escapeHtml(new Date().toLocaleString('zh-CN'))} · 图片已烘焙标注与遮挡</footer>`,
    '</body>',
    '</html>',
  ].join('\n');
}

export function escapeMarkdown(text: string): string {
  return (
    text
      .replace(/&/g, '&amp;')
      .replace(/\\/g, '\\\\')
      .replace(/[`*_[\]~]/g, '\\$&')
      // 仅行首可能触发标题/列表语法的符号需要转义；避免把命令里的连字符、点号等过度转义。
      .replace(/^(\s{0,3})([#+-])(?=\s)/gm, '$1\\$2')
      .replace(/^(\s{0,3})(\d+)([.)])(?=\s)/gm, '$1$2\\$3')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  );
}

function renderRichTextMarkdown(doc: RichTextDoc): string {
  const paragraphs = doc.content ?? [];
  return paragraphs
    .map((paragraph) => {
      // 相邻且加粗状态一致的文本节点先合并，避免导出成 `**a****b**` 这类碎片。
      const runs: Array<{ text: string; bold: boolean }> = [];
      for (const node of paragraph.content ?? []) {
        const bold = (node.marks ?? []).some((mark) => mark.type === 'bold');
        const last = runs[runs.length - 1];
        if (last && last.bold === bold) last.text += node.text;
        else runs.push({ text: node.text, bold });
      }
      return runs
        .map((run) => {
          const text = escapeMarkdown(run.text).replace(/\n/g, '  \n');
          return run.bold && text ? `**${text}**` : text;
        })
        .join('');
    })
    .join('\n\n');
}

function commentsForMarkdown(doc: RichTextDoc, comments: AnnotationComment[]): string[] {
  const used = new Set(referencedCommentIds(doc));
  const list = comments.filter((comment) => used.has(comment.id)).sort((a, b) => a.index - b.index);
  if (list.length === 0) return [];
  return list.map(
    (comment) => `> **批注 [${comment.index}]**：${escapeMarkdown(comment.text).replace(/\r?\n/g, ' ')}`,
  );
}

/**
 * Markdown 降级：只保留加粗与段落换行；颜色/高亮/批注上标被移除（导出前必须逐项确认）。
 * 图片使用烘焙后的 PNG 相对路径，因此颜色/高亮之外，标注与马赛克仍完整保留。
 */
export function buildExportMarkdown(input: ExportRenderInput): string {
  const lines: string[] = [`# ${escapeMarkdown(input.title || '未命名教程')}`, ''];
  if (input.summary.trim()) {
    lines.push(
      ...input.summary
        .trim()
        .split(/\r?\n/)
        .map((line) => `> ${escapeMarkdown(line)}`),
      '',
    );
  }
  for (let i = 0; i < input.steps.length; i++) {
    const step = input.steps[i]!;
    const number = i + 1;
    lines.push(`## ${number}. ${escapeMarkdown(step.title || '未命名步骤')}`, '');
    const pictures =
      step.bakedImages ?? (step.bakedRelativePath ? [{ bakedRelativePath: step.bakedRelativePath }] : []);
    const present = pictures.filter((picture) => Boolean(picture.bakedRelativePath));
    for (let imageIndex = 0; imageIndex < present.length; imageIndex++) {
      const alt = present.length > 1 ? `第 ${number} 步 · 图 ${imageIndex + 1}` : `第 ${number} 步截图`;
      lines.push(`![${alt}](<${present[imageIndex]!.bakedRelativePath}>)`, '');
    }
    const body = renderRichTextMarkdown(step.richText);
    if (body) lines.push(body, '');
    const comments = commentsForMarkdown(step.richText, step.annotation.comments);
    if (comments.length > 0) lines.push(...comments, '');
  }
  return `${lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()}\n`;
}
