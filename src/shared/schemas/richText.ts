import { z } from 'zod';
import {
  MAX_RICH_TEXT_CHARS,
  MAX_RICH_TEXT_PARAGRAPHS,
  HEX_COLOR_RE,
} from '../constants';

/** 文本节点允许的 mark 子集：加粗、颜色、背景高亮、批注。 */
export const richTextMarkSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('bold') }),
  z.object({
    type: z.literal('textStyle'),
    attrs: z.object({ color: z.string().regex(HEX_COLOR_RE, '颜色必须是 #RRGGBB') }),
  }),
  z.object({
    type: z.literal('highlight'),
    attrs: z.object({ color: z.string().regex(HEX_COLOR_RE, '高亮颜色必须是 #RRGGBB') }),
  }),
  z.object({
    type: z.literal('comment'),
    attrs: z.object({ commentId: z.string().min(1).max(44) }),
  }),
]);

export const richTextNodeSchema = z.object({
  type: z.literal('text'),
  text: z.string().min(1).max(MAX_RICH_TEXT_CHARS),
  marks: z.array(richTextMarkSchema).max(4).optional(),
});

export const richTextParagraphSchema = z.object({
  type: z.literal('paragraph'),
  content: z.array(richTextNodeSchema).max(2000).optional(),
});

export const richTextDocSchema = z
  .object({
    type: z.literal('doc'),
    content: z.array(richTextParagraphSchema).max(MAX_RICH_TEXT_PARAGRAPHS).optional(),
  })
  .superRefine((doc, ctx) => {
    let total = 0;
    for (const paragraph of doc.content ?? []) {
      for (const node of paragraph.content ?? []) total += node.text.length;
    }
    if (total > MAX_RICH_TEXT_CHARS) {
      ctx.addIssue({
        code: 'custom',
        message: `富文本总字符数不能超过 ${MAX_RICH_TEXT_CHARS}`,
      });
    }
  });

export type RichTextMark = z.infer<typeof richTextMarkSchema>;
export type RichTextNode = z.infer<typeof richTextNodeSchema>;
export type RichTextParagraph = z.infer<typeof richTextParagraphSchema>;
export type RichTextDoc = z.infer<typeof richTextDocSchema>;

export const EMPTY_RICH_TEXT: RichTextDoc = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [] }],
};
