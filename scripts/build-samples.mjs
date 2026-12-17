// 生成 resources/samples 下的示例教程 JSON。示例步骤故意覆盖：模板/AI/人工文本、三种工作流状态、
// 批注 mark、箭头/矩形/文字/马赛克标注。重新生成：node scripts/build-samples.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'resources', 'samples');
mkdirSync(outDir, { recursive: true });

const COLOR = { ink: '#1F2937', blue: '#2563EB', amber: '#B45309', white: '#FFFFFF', orange: '#D9480F' };
const HIGHLIGHT = '#FDE68A';

function mark(spec) {
  if (spec === 'b') return { type: 'bold' };
  if (spec === 'm') return null;
  if (spec.startsWith('m:')) return { type: 'comment', attrs: { commentId: spec.slice(2) } };
  if (spec.startsWith('c:')) return { type: 'textStyle', attrs: { color: spec.slice(2) } };
  if (spec.startsWith('h:')) return { type: 'highlight', attrs: { color: spec.slice(2) } };
  throw new Error(`unknown mark spec: ${spec}`);
}

/** spans: Array<[text, marks?]>；marks 例：'b c:#B45309 h:#FDE68A m:cmt_x' */
function doc(spans) {
  return {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: spans.map(([text, marks = '']) => {
          const mapped = marks.split(' ').filter(Boolean).map(mark).filter(Boolean);
          return mapped.length ? { type: 'text', text, marks: mapped } : { type: 'text', text };
        }),
      },
    ],
  };
}

function annotation(shapes = [], comments = []) {
  return { schemaVersion: 1, image: { width: 1280, height: 720 }, shapes, comments };
}

const rect = (id, x, y, width, height, stroke = COLOR.orange, strokeWidth = 4) => ({
  id: `shp_${id}`,
  type: 'rect',
  x,
  y,
  width,
  height,
  stroke,
  strokeWidth,
});
const arrow = (id, points, stroke = COLOR.orange, strokeWidth = 5, tip) => ({
  id: `shp_${id}`,
  type: 'arrow',
  points,
  stroke,
  strokeWidth,
  ...(tip ? { tip } : {}),
});
const label = (id, x, y, text, color = COLOR.white, fontSize = 22) => ({
  id: `shp_${id}`,
  type: 'text',
  x,
  y,
  text,
  color,
  fontSize,
});
const mosaic = (id, x, y, width, height, blockSize = 18) => ({
  id: `shp_${id}`,
  type: 'mosaic',
  variant: 'pixelated',
  x,
  y,
  width,
  height,
  blockSize,
  locked: false,
});

const win = (title, processName, handle = null) => ({ handle, title, processName });

const powershell = win('Windows PowerShell', 'powershell');
const explorer = win('实验报告 - 文件资源管理器', 'explorer');

function step(base) {
  return {
    actionType: base.actionType,
    title: base.title,
    richText: doc(base.spans),
    screenshot: base.screenshot,
    annotation: annotation(base.shapes ?? [], base.comments ?? []),
    workflowState: base.workflowState,
    aiState: base.aiState,
    textSource: base.textSource,
    sensitiveReview: base.sensitiveReview ?? 'unchecked',
    context: base.context,
  };
}

const sampleA = {
  key: 'python-env',
  version: 1,
  title: '配置 Python 开发环境',
  titleSource: 'template',
  summary: '从打开终端到导出依赖清单的 8 步演示：含 AI 初稿、人工修改与确认、批注、马赛克打码和手动补录。',
  summarySource: 'template',
  steps: [
    step({
      actionType: 'click',
      title: '打开 Windows PowerShell',
      spans: [
        ['点击任务栏上的 ', ''],
        ['Windows 终端', 'b'],
        ['，选择 ', ''],
        ['Windows PowerShell', `c:${COLOR.amber}`],
        ['。', ''],
      ],
      screenshot: 'python-env.png',
      workflowState: 'ai_draft',
      aiState: 'none',
      textSource: 'template',
      context: {
        target: 'Windows 终端',
        window: win('桌面', 'explorer'),
        windowKey: 'proc:explorer:桌面',
        clickCount: 1,
        displayId: 1,
      },
    }),
    step({
      actionType: 'input',
      title: '创建虚拟环境',
      spans: [
        ['进入项目目录后，输入 ', ''],
        ['python -m venv .venv', `h:${HIGHLIGHT}`],
        ['，创建名为 ', ''],
        ['.venv', 'b'],
        [' 的隔离环境。', ''],
      ],
      screenshot: 'python-env.png',
      shapes: [
        rect('a2rect', 348, 86, 270, 36),
        arrow('a2arrow', [700, 150, 630, 106], COLOR.orange, 5),
        label('a2label', 720, 132, '创建隔离环境', COLOR.white, 22),
      ],
      workflowState: 'ai_draft',
      aiState: 'none',
      textSource: 'template',
      context: {
        target: 'Windows PowerShell',
        window: powershell,
        windowKey: 'hwnd:powershell-1',
        inputKind: 'text',
        inputSummary: 'python -m venv .venv',
      },
    }),
    step({
      actionType: 'input',
      title: '激活虚拟环境',
      spans: [
        ['输入 ', ''],
        ['.venv\\Scripts\\Activate.ps1', `h:${HIGHLIGHT}`],
        [' 激活虚拟环境；命令提示符前出现 ', ''],
        ['(.venv)', 'b'],
        [' 表示已生效。', ''],
      ],
      screenshot: 'python-env.png',
      shapes: [
        rect('a3rect', 348, 142, 330, 36),
        label('a3label', 700, 186, '激活后提示符会带 (.venv)', COLOR.white, 22),
      ],
      workflowState: 'ai_draft',
      aiState: 'applied',
      textSource: 'ai',
      context: {
        target: 'Windows PowerShell',
        window: powershell,
        windowKey: 'hwnd:powershell-1',
        inputKind: 'text',
        inputSummary: '.venv\\Scripts\\Activate.ps1',
      },
    }),
    step({
      actionType: 'input',
      title: '安装依赖 requests',
      spans: [
        ['在虚拟环境中输入 ', ''],
        ['pip install ', 'b'],
        ['requests', `b h:${HIGHLIGHT} m:cmt_req1`],
        ['，等待安装完成。', ''],
      ],
      screenshot: 'python-env.png',
      comments: [
        {
          id: 'cmt_req1',
          index: 1,
          text: '生产项目建议固定版本号，例如 requests==2.32.3。',
          anchorText: 'requests',
          createdAt: '2026-12-16T09:20:00.000Z',
        },
      ],
      shapes: [
        rect('a4rect', 444, 198, 262, 36),
        label('a4label', 720, 232, '注意：先确认提示符是 (.venv)', '#FFD43B', 22),
      ],
      workflowState: 'edited',
      aiState: 'applied',
      textSource: 'manual',
      context: {
        target: 'Windows PowerShell',
        window: powershell,
        windowKey: 'hwnd:powershell-1',
        inputKind: 'text',
        inputSummary: 'pip install requests',
      },
    }),
    step({
      actionType: 'input',
      title: '验证安装',
      spans: [
        ['运行 ', ''],
        ['python -c "import requests; print(requests.__version__)"', `c:${COLOR.blue}`],
        ['，终端输出 ', ''],
        ['2.32.3', 'b'],
        [' 即说明安装成功。', ''],
      ],
      screenshot: 'python-env.png',
      shapes: [
        rect('a5rect', 444, 254, 696, 36),
        label('a5label', 520, 342, '这里会输出版本号 2.32.3', '#FFD43B', 22),
      ],
      workflowState: 'confirmed',
      aiState: 'applied',
      textSource: 'ai',
      context: {
        target: 'Windows PowerShell',
        window: powershell,
        windowKey: 'hwnd:powershell-1',
        inputKind: 'text',
        inputSummary: 'python -c "import requests; print(requests.__version__)"',
      },
    }),
    step({
      actionType: 'input',
      title: '导出依赖清单',
      spans: [
        ['输入 ', ''],
        ['pip freeze > requirements.txt', `h:${HIGHLIGHT}`],
        ['，把当前环境的依赖版本写入文件。', ''],
      ],
      screenshot: 'python-env.png',
      shapes: [
        rect('a6rect', 444, 366, 364, 36),
        arrow('a6arrow', [880, 420, 814, 396], COLOR.orange, 5),
        label('a6label', 900, 408, '生成 requirements.txt', COLOR.white, 22),
      ],
      workflowState: 'confirmed',
      aiState: 'applied',
      textSource: 'ai',
      context: {
        target: 'Windows PowerShell',
        window: powershell,
        windowKey: 'hwnd:powershell-1',
        inputKind: 'text',
        inputSummary: 'pip freeze > requirements.txt',
      },
    }),
    step({
      actionType: 'manual',
      title: '打码终端中的个人信息',
      spans: [
        ['示例会隐藏终端路径中的 ', ''],
        ['用户名', 'b'],
        ['。发布教程前请检查截图是否包含账号、路径或其他个人信息。', ''],
      ],
      screenshot: 'python-env.png',
      shapes: [
        mosaic('a7m1', 80, 88, 236, 30),
        mosaic('a7m2', 80, 144, 236, 30),
        label('a7label', 600, 470, '示例：终端路径中的用户名已打码', COLOR.white, 22),
      ],
      workflowState: 'edited',
      aiState: 'none',
      textSource: 'manual',
      sensitiveReview: 'masked',
      context: {
        target: 'Windows PowerShell',
        window: powershell,
        windowKey: 'hwnd:powershell-1',
        manual: true,
      },
    }),
    step({
      actionType: 'input',
      title: '退出虚拟环境',
      spans: [
        ['确认版本号无误后输入 ', ''],
        ['exit', 'b'],
        [' 并回车，退出虚拟环境。', ''],
      ],
      screenshot: 'python-env.png',
      shapes: [rect('a8rect', 444, 422, 74, 36)],
      workflowState: 'ai_draft',
      aiState: 'fallback',
      textSource: 'template',
      context: {
        target: 'Windows PowerShell',
        window: powershell,
        windowKey: 'hwnd:powershell-1',
        inputKind: 'text',
        inputSummary: 'exit',
      },
    }),
  ],
};

const sampleB = {
  key: 'excel-rename',
  version: 1,
  title: '批量重命名实验报告',
  titleSource: 'template',
  summary: '用 5 步演示在文件资源管理器中批量重命名 5 份实验报告：选中、F2 快捷键、输入新名称并核对结果。',
  summarySource: 'template',
  steps: [
    step({
      actionType: 'click',
      title: '打开「实验报告」文件夹',
      spans: [
        ['在文件资源管理器中打开 ', ''],
        ['实验报告', 'b'],
        [' 文件夹，确认 5 份待提交的 Word 文档。', ''],
      ],
      screenshot: 'excel-files.png',
      shapes: [rect('b1rect', 250, 72, 420, 72, COLOR.orange, 4)],
      workflowState: 'ai_draft',
      aiState: 'none',
      textSource: 'template',
      context: {
        target: '实验报告',
        window: explorer,
        windowKey: 'hwnd:explorer-1',
        clickCount: 1,
      },
    }),
    step({
      actionType: 'click',
      title: '选中第一份实验报告',
      spans: [
        ['单击 ', ''],
        ['实验报告_1.docx', `c:${COLOR.blue}`],
        ['，准备重命名。', ''],
      ],
      screenshot: 'excel-files.png',
      shapes: [rect('b2rect', 268, 202, 982, 48, COLOR.orange, 4)],
      workflowState: 'ai_draft',
      aiState: 'applied',
      textSource: 'ai',
      context: {
        target: '实验报告_1.docx',
        window: explorer,
        windowKey: 'hwnd:explorer-1',
        clickCount: 1,
      },
    }),
    step({
      actionType: 'shortcut',
      title: '按 F2 开始重命名',
      spans: [
        ['按 ', ''],
        ['F2', `b h:${HIGHLIGHT}`],
        [' 进入文件名编辑状态，不要先删除文件扩展名。', ''],
      ],
      screenshot: 'excel-files.png',
      shapes: [
        arrow('b3arrow', [800, 360, 520, 236], COLOR.orange, 5),
        label('b3label', 820, 348, '按 F2 重命名', COLOR.ink, 22),
      ],
      workflowState: 'confirmed',
      aiState: 'applied',
      textSource: 'ai',
      context: {
        target: '实验报告_1.docx',
        window: explorer,
        windowKey: 'hwnd:explorer-1',
        shortcut: 'F2',
      },
    }),
    step({
      actionType: 'input',
      title: '输入统一的新文件名',
      spans: [
        ['输入 ', ''],
        ['实验报告_01.docx', `h:${HIGHLIGHT}`],
        [' 并回车确认。', ''],
      ],
      screenshot: 'excel-files.png',
      shapes: [
        arrow('b4arrow', [920, 470, 560, 254], COLOR.orange, 5),
        label('b4label', 900, 456, '输入：实验报告_01.docx', COLOR.ink, 22),
      ],
      workflowState: 'edited',
      aiState: 'none',
      textSource: 'manual',
      context: {
        target: '实验报告_1.docx',
        window: explorer,
        windowKey: 'hwnd:explorer-1',
        inputKind: 'text',
        inputSummary: '实验报告_01.docx',
      },
    }),
    step({
      actionType: 'manual',
      title: '核对重命名结果',
      spans: [
        ['确认 5 个文件已依次变为 ', ''],
        ['实验报告_01.docx', `c:${COLOR.blue}`],
        [' 至 ', ''],
        ['实验报告_05.docx', `c:${COLOR.blue}`],
        ['，文件数量和', ''],
        ['扩展名', `m:cmt_verify1`],
        ['保持不变。', ''],
      ],
      screenshot: 'excel-renamed.png',
      comments: [
        {
          id: 'cmt_verify1',
          index: 1,
          text: '若看不到扩展名，请在“查看”中开启“文件扩展名”后再核对。',
          anchorText: '扩展名',
          createdAt: '2026-12-16T09:26:00.000Z',
        },
      ],
      shapes: [rect('b5rect', 268, 202, 982, 48, '#2B8A3E', 4)],
      workflowState: 'ai_draft',
      aiState: 'applied',
      textSource: 'ai',
      sensitiveReview: 'none',
      context: {
        target: '实验报告_01.docx',
        window: explorer,
        windowKey: 'hwnd:explorer-1',
        manual: true,
      },
    }),
  ],
};

writeFileSync(join(outDir, 'python-env.json'), `${JSON.stringify(sampleA, null, 2)}\n`, 'utf8');
writeFileSync(join(outDir, 'excel-rename.json'), `${JSON.stringify(sampleB, null, 2)}\n`, 'utf8');
console.log(
  `samples written to ${outDir}: python-env (${sampleA.steps.length} steps), excel-rename (${sampleB.steps.length} steps)`,
);
