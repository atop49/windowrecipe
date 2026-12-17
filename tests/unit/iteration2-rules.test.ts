import { describe, expect, it } from 'vitest';
import type { AnnotationJson, AnnotationShape } from '../../src/shared/schemas/annotation';
import type { RichTextDoc, RichTextMark } from '../../src/shared/schemas/richText';
import { buildStep, type Step } from '../../src/shared/schemas/step';
import { emptyAnnotation } from '../../src/shared/schemas/annotation';
import {
  commentConsistencyIssues,
  mergeRichTextDocs,
  referencedCommentIds,
  splitRichTextDoc,
  stripCommentMarks,
} from '../../src/shared/rules/richTextOps';
import {
  canApplyAiDraft,
  confirmIssues,
  deriveTutorialStatus,
  hasRichFormatting,
  isPlainRichText,
} from '../../src/shared/rules/stateMachine';

function docOf(paragraphs: Array<Array<{ text: string; marks?: RichTextMark[] }>>): RichTextDoc {
  return {
    type: 'doc',
    content: paragraphs.map((nodes) => ({
      type: 'paragraph',
      content: nodes.map((item) => ({
        type: 'text',
        text: item.text,
        ...(item.marks && item.marks.length > 0 ? { marks: item.marks } : {}),
      })),
    })),
  };
}

const plainDoc = (text: string): RichTextDoc => docOf([[{ text }]]);

function makeStep(overrides: Partial<Step> = {}): Step {
  return {
    ...buildStep({
      id: 'stp_test00000001',
      tutorialId: 'tut_test00000001',
      sessionId: null,
      orderIndex: 0,
      actionType: 'click',
      title: '打开设置',
      richText: plainDoc('点击菜单栏中的设置选项。'),
      plainText: '点击菜单栏中的设置选项。',
      screenshotPath: 'tutorials/tut_test00000001/step.png',
      imageWidth: 640,
      imageHeight: 360,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    }),
    ...overrides,
  };
}

function mosaic(overrides: Partial<Extract<AnnotationShape, { type: 'mosaic' }>> = {}): AnnotationShape {
  return {
    id: 'shp_mask001',
    type: 'mosaic',
    variant: 'pixelated',
    x: 20,
    y: 20,
    width: 80,
    height: 40,
    blockSize: 16,
    ...overrides,
  };
}

function annotated(shapes: AnnotationShape[]): AnnotationJson {
  return { ...emptyAnnotation(), image: { width: 640, height: 360 }, shapes };
}

describe('步骤状态机纯函数', () => {
  it('把只有普通段落且没有 marks 的文档判定为纯文本', () => {
    expect(isPlainRichText(plainDoc('打开设置'))).toBe(true);
    expect(isPlainRichText(docOf([[{ text: '第一段' }], [{ text: '第二段' }]]))).toBe(true);
    expect(isPlainRichText({ type: 'doc', content: [] })).toBe(true);
    expect(hasRichFormatting(plainDoc('打开设置'))).toBe(false);
  });

  it('把加粗、颜色、高亮、批注任一 mark 都视为有人工格式', () => {
    const marked: RichTextMark[][] = [
      [{ type: 'bold' }],
      [{ type: 'textStyle', attrs: { color: '#C1392B' } }],
      [{ type: 'highlight', attrs: { color: '#FFF59D' } }],
      [{ type: 'comment', attrs: { commentId: 'cmt_note1' } }],
    ];
    for (const marks of marked) {
      const doc = docOf([[{ text: '正文', marks }]]);
      expect(isPlainRichText(doc)).toBe(false);
      expect(hasRichFormatting(doc)).toBe(true);
    }
  });

  it('只有未改动、草稿态、AI 可用来源、生成中且纯文本的步骤可以批量写回', () => {
    const step = makeStep({
      revision: 3,
      workflowState: 'ai_draft',
      textSource: 'template',
      aiState: 'generating',
    });
    expect(canApplyAiDraft(step, 3)).toBe(true);
    expect(canApplyAiDraft(step, 2)).toBe(false);
    expect(canApplyAiDraft(makeStep({ ...step, workflowState: 'edited' }), 3)).toBe(false);
    expect(canApplyAiDraft(makeStep({ ...step, workflowState: 'confirmed' }), 3)).toBe(false);
    expect(canApplyAiDraft(makeStep({ ...step, textSource: 'manual' }), 3)).toBe(false);
    expect(canApplyAiDraft(makeStep({ ...step, aiState: 'fallback' }), 3)).toBe(false);
    expect(canApplyAiDraft(makeStep({ ...step, textSource: 'ai' }), 3)).toBe(true);
    const formatted = makeStep({
      ...step,
      richText: docOf([[{ text: '正文', marks: [{ type: 'bold' }] }]]),
    });
    expect(canApplyAiDraft(formatted, 3)).toBe(false);
  });
});

describe('确认门禁', () => {
  it('标题、正文、可读截图与“无敏感信息”都满足时没有阻断项', () => {
    const step = makeStep({ sensitiveReview: 'none' });
    expect(confirmIssues(step, true)).toEqual([]);
  });

  it('声明已打码且存在有效马赛克时通过', () => {
    const step = makeStep({ sensitiveReview: 'masked', annotation: annotated([mosaic()]) });
    expect(confirmIssues(step, true)).toEqual([]);
  });

  it('按标题→正文→截图→敏感的顺序报告全部问题', () => {
    const step = makeStep({
      title: '   ',
      plainText: '  ',
      screenshotPath: '',
      sensitiveReview: 'unchecked',
    });
    expect(confirmIssues(step, false).map((item) => item.field)).toEqual([
      'title',
      'content',
      'screenshot',
      'sensitive',
    ]);
  });

  it('截图路径存在但文件不可读时单独阻断截图项', () => {
    const issues = confirmIssues(makeStep({ sensitiveReview: 'none' }), false);
    expect(issues.map((item) => item.field)).toEqual(['screenshot']);
  });

  it('未完成敏感自查时阻断，并提示可执行的下一步', () => {
    const issues = confirmIssues(makeStep({ sensitiveReview: 'unchecked' }), true);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.field).toBe('sensitive');
    expect(issues[0]!.message).toContain('敏感信息自查');
  });

  it('声明已打码却没有有效遮挡区域时阻断', () => {
    const noMask = makeStep({ sensitiveReview: 'masked' });
    expect(confirmIssues(noMask, true).map((item) => item.field)).toEqual(['sensitive']);
    const tiny = makeStep({
      sensitiveReview: 'masked',
      annotation: annotated([mosaic({ width: 8, height: 4 })]),
    });
    expect(confirmIssues(tiny, true).map((item) => item.field)).toEqual(['sensitive']);
    const outside = makeStep({
      sensitiveReview: 'masked',
      annotation: annotated([mosaic({ x: 640, y: 20, width: 80, height: 40 })]),
    });
    expect(confirmIssues(outside, true).map((item) => item.field)).toEqual(['sensitive']);
  });

  it('存在马赛克时不能声明“无敏感信息”', () => {
    const step = makeStep({ sensitiveReview: 'none', annotation: annotated([mosaic()]) });
    const issues = confirmIssues(step, true);
    expect(issues.map((item) => item.field)).toEqual(['sensitive']);
    expect(issues[0]!.message).toContain('打码');
  });
});

describe('教程派生状态', () => {
  it('无步骤为空，任意步骤未确认为草稿，全部确认未导出为待导出，已导出为已导出', () => {
    expect(deriveTutorialStatus([], null)).toBe('empty');
    expect(deriveTutorialStatus([makeStep()], null)).toBe('draft');
    expect(
      deriveTutorialStatus(
        [makeStep({ workflowState: 'edited' }), makeStep({ workflowState: 'confirmed' })],
        null,
      ),
    ).toBe('draft');
    const confirmed = [
      makeStep({ id: 'stp_test00000001', workflowState: 'confirmed' }),
      makeStep({ id: 'stp_test00000002', workflowState: 'confirmed' }),
    ];
    expect(deriveTutorialStatus(confirmed, null)).toBe('reviewed');
    expect(deriveTutorialStatus(confirmed, 1_700_000_000_500)).toBe('exported');
  });
});

describe('富文本拆分、合并与批注一致性', () => {
  const styled = docOf([
    [
      { text: 'Hello ', marks: [{ type: 'bold' }] },
      { text: 'World', marks: [{ type: 'highlight', attrs: { color: '#FFF59D' } }] },
    ],
  ]);

  it('按纯文本偏移拆分并保留两侧 marks', () => {
    const [before, after] = splitRichTextDoc(styled, 8);
    expect(before.content?.[0]?.content?.map((n) => n.text)).toEqual(['Hello ', 'Wo']);
    expect(before.content?.[0]?.content?.[1]?.marks).toEqual([
      { type: 'highlight', attrs: { color: '#FFF59D' } },
    ]);
    expect(after.content?.[0]?.content?.map((n) => n.text)).toEqual(['rld']);
    expect(after.content?.[0]?.content?.[0]?.marks).toEqual([
      { type: 'highlight', attrs: { color: '#FFF59D' } },
    ]);
  });

  it('拆分位置在段首、段尾及越界时都保留非空段落结构', () => {
    const two = docOf([[{ text: '第一段' }], [{ text: '第二段' }]]);
    const [atStart, rest] = splitRichTextDoc(two, 0);
    expect(atStart.content?.[0]?.content ?? []).toEqual([]);
    expect(rest.content?.map((p) => p.content?.[0]?.text ?? '')).toEqual(['第一段', '第二段']);
    const [all, empty] = splitRichTextDoc(two, 999);
    expect(all.content?.map((p) => p.content?.[0]?.text ?? '')).toEqual(['第一段', '第二段']);
    expect(empty.content?.[0]?.content ?? []).toEqual([]);
    const [none, whole] = splitRichTextDoc(two, -3);
    expect(none.content?.[0]?.content ?? []).toEqual([]);
    expect(whole.content?.map((p) => p.content?.[0]?.text ?? '')).toEqual(['第一段', '第二段']);
    const [mid, tail] = splitRichTextDoc(two, 4);
    expect(mid.content?.[0]?.content?.[0]?.text).toBe('第一段');
    expect(tail.content?.map((p) => p.content?.[0]?.text ?? '')).toEqual(['第二段']);
  });

  it('合并文档时按顺序拼接段落并保留各自 marks', () => {
    const merged = mergeRichTextDocs(styled, docOf([[{ text: '补充', marks: [{ type: 'bold' }] }]]));
    expect(merged.content).toHaveLength(2);
    expect(merged.content?.[0]?.content?.[0]?.marks).toEqual([{ type: 'bold' }]);
    expect(merged.content?.[1]?.content?.[0]?.text).toBe('补充');
  });

  it('提取正文引用的批注 id 去重并保持首次出现顺序', () => {
    const doc = docOf([
      [{ text: 'A', marks: [{ type: 'comment', attrs: { commentId: 'cmt_a' } }] }],
      [{ text: 'B', marks: [{ type: 'comment', attrs: { commentId: 'cmt_b' } }] }],
      [{ text: 'C', marks: [{ type: 'comment', attrs: { commentId: 'cmt_a' } }] }],
    ]);
    expect(referencedCommentIds(doc)).toEqual(['cmt_a', 'cmt_b']);
  });

  it('批注对象与正文引用必须双向一致', () => {
    const doc = docOf([[{ text: '正文', marks: [{ type: 'comment', attrs: { commentId: 'cmt_a' } }] }]]);
    expect(commentConsistencyIssues(doc, ['cmt_a'])).toEqual([]);
    expect(commentConsistencyIssues(doc, [])).toHaveLength(1);
    expect(commentConsistencyIssues(plainDoc('正文'), ['cmt_a'])).toHaveLength(1);
  });

  it('去掉批注 mark 时保留加粗等其他格式', () => {
    const doc = docOf([
      [{ text: '正文', marks: [{ type: 'bold' }, { type: 'comment', attrs: { commentId: 'cmt_a' } }] }],
    ]);
    const stripped = stripCommentMarks(doc);
    expect(stripped.content?.[0]?.content?.[0]?.marks).toEqual([{ type: 'bold' }]);
    expect(referencedCommentIds(stripped)).toEqual([]);
  });
});
