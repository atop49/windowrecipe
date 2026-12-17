import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { EditorContent, Mark, mergeAttributes, useEditor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import Placeholder from '@tiptap/extension-placeholder';
import type { AnnotationComment, RichTextDoc, RichTextMark } from '@shared/types';
import { MAX_RICH_TEXT_PARAGRAPHS } from '@shared/constants';
import { referencedCommentIds } from '@shared/rules/richTextOps';

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const TEXT_COLORS = [
  { value: '#C0392B', label: '红' },
  { value: '#D97706', label: '橙' },
  { value: '#0F766E', label: '青' },
  { value: '#1D4ED8', label: '蓝' },
  { value: '#7C3AED', label: '紫' },
  { value: '#DB2777', label: '粉' },
  { value: '#334155', label: '灰' },
  { value: '#111827', label: '黑' },
];

const HIGHLIGHT_COLORS = [
  { value: '#FEF08A', label: '黄' },
  { value: '#FDE68A', label: '琥珀' },
  { value: '#BBF7D0', label: '绿' },
  { value: '#BAE6FD', label: '天蓝' },
  { value: '#DDD6FE', label: '淡紫' },
  { value: '#FBCFE8', label: '浅粉' },
  { value: '#FED7AA', label: '浅橙' },
  { value: '#E2E8F0', label: '灰' },
];

type CommentMarkAttrs = { commentId?: string | null };
type RawNode = { type?: unknown; text?: unknown; content?: unknown; marks?: unknown };
type RawMark = { type?: unknown; attrs?: Record<string, unknown> | null };

const CommentMark = Mark.create<Record<string, never>>({
  name: 'comment',
  inclusive: false,
  addAttributes() {
    return {
      commentId: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-comment-id'),
        renderHTML: (attributes) => {
          const attrs = attributes as CommentMarkAttrs;
          return attrs.commentId ? { 'data-comment-id': attrs.commentId } : {};
        },
      },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-comment-id]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'rt-comment-mark' }), 0];
  },
});

function sanitizeMarks(raw: unknown): RichTextMark[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const found = new Map<RichTextMark['type'], RichTextMark>();
  for (const item of raw as RawMark[]) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'bold') {
      found.set('bold', { type: 'bold' });
    } else if (item.type === 'textStyle') {
      const color = item.attrs?.color;
      if (typeof color === 'string' && HEX_COLOR.test(color)) {
        found.set('textStyle', { type: 'textStyle', attrs: { color: color.toUpperCase() } });
      }
    } else if (item.type === 'highlight') {
      const color = item.attrs?.color;
      if (typeof color === 'string' && HEX_COLOR.test(color)) {
        found.set('highlight', { type: 'highlight', attrs: { color: color.toUpperCase() } });
      }
    } else if (item.type === 'comment') {
      const commentId = item.attrs?.commentId;
      if (typeof commentId === 'string' && commentId.length > 0 && commentId.length <= 44) {
        found.set('comment', { type: 'comment', attrs: { commentId } });
      }
    }
  }
  const ordered: RichTextMark[] = [];
  for (const type of ['bold', 'textStyle', 'highlight', 'comment'] as const) {
    const mark = found.get(type);
    if (mark) ordered.push(mark);
  }
  return ordered.length > 0 ? ordered : undefined;
}

function sameMarks(a?: RichTextMark[], b?: RichTextMark[]): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

/**
 * 把 Tiptap/ProseMirror 的输出收敛到 shared 里的富文本子集。
 * 任何计划外的节点或 mark 都会被丢弃，避免存进一个服务端必然拒绝的文档。
 */
export function normalizeRichDoc(input: unknown): RichTextDoc {
  const raw = input && typeof input === 'object' ? (input as RawNode) : null;
  const rawParagraphs = Array.isArray(raw?.content) ? (raw.content as RawNode[]) : [];
  const paragraphs = rawParagraphs
    .filter((paragraph) => paragraph && paragraph.type === 'paragraph')
    .slice(0, MAX_RICH_TEXT_PARAGRAPHS)
    .map((paragraph) => {
      const nodes = Array.isArray(paragraph.content) ? (paragraph.content as RawNode[]) : [];
      const content: { type: 'text'; text: string; marks?: RichTextMark[] }[] = [];
      for (const node of nodes) {
        if (!node || node.type !== 'text' || typeof node.text !== 'string' || node.text.length === 0) {
          continue;
        }
        const marks = sanitizeMarks(node.marks);
        const previous = content[content.length - 1];
        if (previous && sameMarks(previous.marks, marks)) {
          // ProseMirror 会把相邻同 mark 的文本合并；这里也合并，避免外部 doc 与编辑器表示不一致而反复重设内容。
          previous.text += node.text;
        } else {
          content.push(marks ? { type: 'text', text: node.text, marks } : { type: 'text', text: node.text });
        }
      }
      return { type: 'paragraph' as const, content };
    });

  if (paragraphs.length === 0) return { type: 'doc', content: [{ type: 'paragraph', content: [] }] };
  return { type: 'doc', content: paragraphs };
}

function randomCommentId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const body = Array.from(bytes, (byte) => byte.toString(36).padStart(2, '0'))
    .join('')
    .slice(0, 12);
  return `cmt_${body}`;
}

function sameDoc(a: RichTextDoc, b: RichTextDoc): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

interface PendingComment {
  from: number;
  to: number;
  anchorText: string;
  text: string;
}

export interface SelectionInfo {
  /** 选区起点在整个纯文本中的字符偏移（段落间以 \n 计），与 splitRichTextDoc 的 splitAt 一致。 */
  offset: number;
  from: number;
  to: number;
  selectedText: string;
}

export interface RichTextEditorProps {
  doc: RichTextDoc;
  editable: boolean;
  comments: AnnotationComment[];
  onChange: (doc: RichTextDoc) => void;
  onCommentsChange: (comments: AnnotationComment[]) => void;
  onNotice?: (message: string) => void;
  onSelectionInfo?: (info: SelectionInfo) => void;
}

function ToolButton(props: {
  active?: boolean;
  disabled?: boolean;
  title: string;
  onClick: () => void;
  children: ReactNode;
}) {
  const { active = false, disabled = false, title, onClick, children } = props;
  return (
    <button
      type="button"
      className={`rt-tool-btn${active ? ' is-active' : ''}`}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      // 避免点击工具条时编辑器失去选区
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function RichTextEditor(props: RichTextEditorProps) {
  const { doc, editable, comments, onChange, onCommentsChange, onNotice, onSelectionInfo } = props;
  const onChangeRef = useRef(onChange);
  const onCommentsChangeRef = useRef(onCommentsChange);
  const onNoticeRef = useRef(onNotice);
  const onSelectionInfoRef = useRef(onSelectionInfo);
  const commentsRef = useRef(comments);
  onChangeRef.current = onChange;
  onCommentsChangeRef.current = onCommentsChange;
  onNoticeRef.current = onNotice;
  onSelectionInfoRef.current = onSelectionInfo;
  commentsRef.current = comments;

  const [pending, setPending] = useState<PendingComment | null>(null);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [, setTick] = useState(0);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        blockquote: false,
        bulletList: false,
        code: false,
        codeBlock: false,
        dropcursor: false,
        gapcursor: false,
        hardBreak: false,
        heading: false,
        horizontalRule: false,
        italic: false,
        link: false,
        listItem: false,
        listKeymap: false,
        orderedList: false,
        strike: false,
        trailingNode: false,
        underline: false,
      }),
      TextStyle,
      Color.configure({ types: ['textStyle'] }),
      Highlight.configure({ multicolor: true }),
      CommentMark,
      Placeholder.configure({ placeholder: '用一两句话描述这一步在做什么、为什么这样做……' }),
    ],
    content: normalizeRichDoc(doc) as unknown as JSONContent,
    editable,
    editorProps: {
      attributes: {
        class: 'rt-editor-content',
        'aria-label': '步骤描述编辑器',
        'aria-multiline': 'true',
        role: 'textbox',
        spellcheck: 'false',
      },
    },
    onUpdate: ({ editor: current }) => {
      onChangeRef.current(normalizeRichDoc(current.getJSON()));
    },
  });

  // 让工具条的激活态跟随选区/光标变化。
  useEffect(() => {
    if (!editor) return;
    const bump = () => {
      setTick((tick) => tick + 1);
      const { from, to } = editor.state.selection;
      onSelectionInfoRef.current?.({
        offset: editor.state.doc.textBetween(0, from, '\n').length,
        from,
        to,
        selectedText: editor.state.doc.textBetween(from, to, '\n'),
      });
    };
    editor.on('transaction', bump);
    editor.on('selectionUpdate', bump);
    bump();
    return () => {
      editor.off('transaction', bump);
      editor.off('selectionUpdate', bump);
    };
  }, [editor]);

  useEffect(() => {
    if (editor) editor.setEditable(editable, false);
  }, [editable, editor]);

  // 外部切换步骤/回滚/冲突恢复时同步内容；本地输入形成的新 doc 规范化后与编辑器一致，不会重设光标。
  useEffect(() => {
    if (!editor) return;
    const incoming = normalizeRichDoc(doc);
    const current = normalizeRichDoc(editor.getJSON());
    if (!sameDoc(incoming, current)) {
      editor.commands.setContent(incoming as unknown as JSONContent, { emitUpdate: false });
    }
  }, [doc, editor]);

  // 当步骤被删除/切换后，丢弃旧的批注草稿。
  useEffect(() => {
    setPending(null);
    setCommentError(null);
  }, [doc]);

  if (!editor) {
    return (
      <div className="rt-shell">
        <div className="rt-editor-wrap rt-editor-loading">正在准备编辑器…</div>
      </div>
    );
  }

  const textColor = String(editor.getAttributes('textStyle').color ?? '').toUpperCase();
  const highlightColor = String(editor.getAttributes('highlight').color ?? '').toUpperCase();

  const openCommentComposer = () => {
    if (!editable) return;
    const { from, to } = editor.state.selection;
    const selected = editor.state.doc.textBetween(from, to, ' ');
    if (from === to || selected.trim().length === 0) {
      onNoticeRef.current?.('请先选中要批注的文字，再点击“添加批注”。');
      return;
    }
    if (selected.length > 300) {
      onNoticeRef.current?.('批注选区最多 300 字，请缩小选区后再试。');
      return;
    }
    setCommentError(null);
    setPending({ from, to, anchorText: selected, text: '' });
  };

  const submitComment = () => {
    if (!pending) return;
    const text = pending.text.trim();
    if (text.length === 0) {
      setCommentError('批注内容不能为空。');
      return;
    }
    if (text.length > 300) {
      setCommentError('批注内容最多 300 字。');
      return;
    }
    const id = randomCommentId();
    const maxIndex = commentsRef.current.reduce((max, comment) => Math.max(max, comment.index), 0);
    const comment: AnnotationComment = {
      id,
      index: maxIndex + 1,
      text,
      anchorText: pending.anchorText,
      createdAt: new Date().toISOString(),
    };
    const applied = editor
      .chain()
      .focus()
      .setTextSelection({ from: pending.from, to: pending.to })
      .setMark('comment', { commentId: id })
      .run();
    if (!applied) {
      setCommentError('无法给所选文字添加批注，请重新选择一段文字。');
      return;
    }
    // setMark 触发的 onUpdate 可能已先让父层清理旧批注；这里按最新文档重新过滤，避免复活被覆盖的旧批注。
    const nextDoc = normalizeRichDoc(editor.getJSON());
    const referenced = new Set(referencedCommentIds(nextDoc));
    const nextComments = commentsRef.current.filter((item) => referenced.has(item.id));
    onCommentsChangeRef.current([...nextComments, comment]);
    setPending(null);
    setCommentError(null);
  };

  return (
    <div className="rt-shell">
      <div className="rt-toolbar" role="toolbar" aria-label="文字格式工具栏">
        <div className="rt-tool-row">
          <ToolButton
            title="加粗（Ctrl+B）"
            active={editor.isActive('bold')}
            disabled={!editable}
            onClick={() => editor.chain().focus().toggleBold().run()}
          >
            <span className="rt-bold-glyph">B</span>
          </ToolButton>
          <span className="rt-tool-divider" aria-hidden="true" />
          <ToolButton
            title="撤销（Ctrl+Z）"
            disabled={!editable || !editor.can().undo()}
            onClick={() => editor.chain().focus().undo().run()}
          >
            撤销
          </ToolButton>
          <ToolButton
            title="重做（Ctrl+Y）"
            disabled={!editable || !editor.can().redo()}
            onClick={() => editor.chain().focus().redo().run()}
          >
            重做
          </ToolButton>
        </div>

        <div className="rt-tool-row">
          <span className="rt-tool-label">文字颜色</span>
          <div className="rt-swatches" role="group" aria-label="文字颜色">
            {TEXT_COLORS.map((color) => (
              <button
                key={color.value}
                type="button"
                className={`rt-swatch${textColor === color.value ? ' is-active' : ''}`}
                style={{ color: color.value }}
                title={`文字${color.label}（${color.value}）`}
                aria-label={`文字颜色：${color.label}`}
                aria-pressed={textColor === color.value}
                disabled={!editable}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => editor.chain().focus().setColor(color.value).run()}
              >
                A
              </button>
            ))}
          </div>
          <ToolButton
            title="清除文字颜色"
            disabled={!editable || !textColor}
            onClick={() => editor.chain().focus().unsetColor().run()}
          >
            清除
          </ToolButton>
        </div>

        <div className="rt-tool-row">
          <span className="rt-tool-label">背景高亮</span>
          <div className="rt-swatches" role="group" aria-label="背景高亮">
            {HIGHLIGHT_COLORS.map((color) => (
              <button
                key={color.value}
                type="button"
                className={`rt-swatch rt-swatch-light${highlightColor === color.value ? ' is-active' : ''}`}
                style={{ backgroundColor: color.value }}
                title={`背景${color.label}（${color.value}）`}
                aria-label={`背景高亮：${color.label}`}
                aria-pressed={highlightColor === color.value}
                disabled={!editable}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => editor.chain().focus().setHighlight({ color: color.value }).run()}
              />
            ))}
          </div>
          <ToolButton
            title="清除背景高亮"
            disabled={!editable || !highlightColor}
            onClick={() => editor.chain().focus().unsetHighlight().run()}
          >
            清除
          </ToolButton>
        </div>

        <div className="rt-tool-row">
          <ToolButton title="给选中的文字添加批注" disabled={!editable} onClick={openCommentComposer}>
            添加批注{comments.length > 0 ? `（${comments.length}）` : ''}
          </ToolButton>
          <span className="rt-tool-hint">先选中文字，再添加批注；批注锚点文字被删改后会自动失效。</span>
        </div>

        {pending && (
          <div className="rt-comment-composer">
            <div className="rt-comment-quote">
              批注文字：
              <span>
                “{pending.anchorText.length > 60 ? `${pending.anchorText.slice(0, 60)}…` : pending.anchorText}
                ”
              </span>
            </div>
            <textarea
              className="rt-comment-input"
              aria-label="批注内容"
              placeholder="写下你的批注（最多 300 字）"
              maxLength={300}
              rows={2}
              autoFocus
              value={pending.text}
              onChange={(event) => {
                const text = event.target.value;
                setPending((prev) => (prev ? { ...prev, text } : prev));
                setCommentError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setPending(null);
                  setCommentError(null);
                  return;
                }
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  submitComment();
                }
              }}
            />
            <div className="rt-comment-actions">
              {commentError && <span className="rt-comment-error">{commentError}</span>}
              <button
                type="button"
                className="btn ghost small"
                onClick={() => {
                  setPending(null);
                  setCommentError(null);
                }}
              >
                取消
              </button>
              <button type="button" className="btn primary small" onClick={submitComment}>
                保存批注（Ctrl+Enter）
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="rt-editor-wrap">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
