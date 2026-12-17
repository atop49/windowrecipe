import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/main/db/connection';
import { ExportJobRepository } from '../../src/main/db/exportJobRepository';
import { TutorialRepository } from '../../src/main/db/tutorialRepository';
import { readPngSize, pngDataUrl, pngFromDataUrl } from '../../src/main/services/export/png';
import {
  emptyAnnotation,
  type AnnotationComment,
  type AnnotationJson,
  type AnnotationShape,
} from '../../src/shared/schemas/annotation';
import type { RichTextDoc, RichTextMark } from '../../src/shared/schemas/richText';
import { buildStep, type Step } from '../../src/shared/schemas/step';
import type { Tutorial } from '../../src/shared/schemas/tutorial';
import { acceptedCovers, evaluatePrecheck, type PrecheckComputation } from '../../src/shared/rules/precheck';
import {
  buildExportHtml,
  buildExportMarkdown,
  defaultExportBase,
  escapeMarkdown,
  renderRichTextHtml,
  sanitizeExportBase,
} from '../../src/shared/rules/exportRender';
import type { PrecheckInput, PrecheckStepInput, ScreenshotInfo } from '../../src/shared/types';

const NOW = new Date(2026, 11, 17, 9, 5, 0).getTime();
const TUTORIAL_ID = 'tut_export000001';
const openDbs: Db[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    if (db.open) db.close();
  }
});

/** 最小可被 readPngSize 接受的结构化 PNG（CRC 不参与尺寸读取）。 */
function pngBuffer(width = 640, height = 360): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    return Buffer.concat([length, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
  };
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IEND', Buffer.alloc(0))]);
}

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

function annotated(shapes: AnnotationShape[], comments: AnnotationComment[] = []): AnnotationJson {
  return { ...emptyAnnotation(), image: { width: 640, height: 360 }, shapes, comments };
}

function mosaic(overrides: Partial<Extract<AnnotationShape, { type: 'mosaic' }>> = {}): AnnotationShape {
  return {
    id: 'shp_mask000001',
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

function lockedRect(): AnnotationShape {
  return {
    id: 'shp_lock000001',
    type: 'rect',
    x: 10,
    y: 10,
    width: 60,
    height: 40,
    stroke: '#C0392B',
    strokeWidth: 2,
    locked: true,
  };
}

function makeStep(overrides: Partial<Step> = {}): Step {
  const built = buildStep({
    id: 'stp_export000001',
    tutorialId: TUTORIAL_ID,
    sessionId: null,
    orderIndex: 0,
    actionType: 'click',
    title: '打开设置',
    richText: plainDoc('在设置中打开选项。'),
    plainText: '在设置中打开选项。',
    screenshotPath: `tutorials/${TUTORIAL_ID}/step-01.png`,
    imageWidth: 640,
    imageHeight: 360,
    createdAt: NOW,
    updatedAt: NOW,
  });
  return {
    ...built,
    revision: 1,
    workflowState: 'confirmed',
    sensitiveReview: 'none',
    textSource: 'ai',
    aiState: 'applied',
    confirmedAt: NOW,
    annotation: annotated([]),
    ...overrides,
  };
}

function makeTutorial(overrides: Partial<Tutorial> = {}): Tutorial {
  return {
    id: TUTORIAL_ID,
    title: '测试教程',
    titleSource: 'manual',
    summary: '一句简介',
    summarySource: 'manual',
    createdAt: NOW,
    updatedAt: NOW,
    lastExportAt: null,
    deletedAt: null,
    isSample: false,
    ...overrides,
  };
}

function toPrecheckStep(step: Step): PrecheckStepInput {
  return {
    id: step.id,
    orderIndex: step.orderIndex,
    revision: step.revision,
    workflowState: step.workflowState,
    sensitiveReview: step.sensitiveReview,
    textSource: step.textSource,
    aiState: step.aiState,
    title: step.title,
    plainText: step.plainText,
    richText: step.richText,
    annotation: step.annotation,
    screenshotPath: step.screenshotPath,
    imageWidth: step.imageWidth,
    imageHeight: step.imageHeight,
  };
}

function defaultScreenshots(steps: Step[]): Record<string, ScreenshotInfo | null> {
  const result: Record<string, ScreenshotInfo | null> = {};
  for (const step of steps) {
    result[step.id] = step.screenshotPath
      ? {
          exists: true,
          readable: true,
          width: step.imageWidth,
          height: step.imageHeight,
          bytes: 1234,
          sha256: 'a'.repeat(64),
        }
      : null;
  }
  return result;
}

function makeInput(steps: Step[], overrides: Partial<PrecheckInput> = {}): PrecheckInput {
  return {
    tutorial: makeTutorial(),
    steps: steps.map(toPrecheckStep),
    screenshots: defaultScreenshots(steps),
    format: 'pdf',
    aiRunning: false,
    ...overrides,
  };
}

function rulesOf(result: PrecheckComputation): string[] {
  return result.issues.map((issue) => issue.rule);
}

describe('导出前预检规则（共享纯函数）', () => {
  it('完整且已确认、自查通过的教程没有阻断或警告', () => {
    const result = evaluatePrecheck(makeInput([makeStep()]));
    expect(result.blocked).toBe(false);
    expect(result.issues).toEqual([]);
    expect(result.degradations).toEqual([]);
    expect(result.tutorialId).toBe(TUTORIAL_ID);
  });

  it('教程不存在/已软删除、无步骤、顺序异常分别给出 TNE 阻断', () => {
    expect(rulesOf(evaluatePrecheck(makeInput([makeStep()], { tutorial: null })))).toContain('TNE-01');
    expect(
      rulesOf(evaluatePrecheck(makeInput([makeStep()], { tutorial: makeTutorial({ deletedAt: NOW }) }))),
    ).toContain('TNE-01');
    expect(rulesOf(evaluatePrecheck(makeInput([])))).toEqual(['TNE-02']);
    const disorder = evaluatePrecheck(makeInput([makeStep({ id: 'stp_export000002', orderIndex: 1 })]));
    expect(disorder.blocked).toBe(true);
    expect(rulesOf(disorder)).toEqual(['TNE-03']);
  });

  it('缺少标题、描述、截图、未确认与未自查均为阻断，并按规则族排序', () => {
    const bad = makeStep({
      id: 'stp_bad00000001',
      orderIndex: 0,
      title: '   ',
      plainText: '',
      richText: plainDoc(''),
      screenshotPath: null,
      workflowState: 'ai_draft',
      sensitiveReview: 'unchecked',
      textSource: 'template',
      aiState: 'fallback',
    });
    const result = evaluatePrecheck(makeInput([bad]));
    expect(result.blocked).toBe(true);
    expect(rulesOf(result)).toEqual([
      'MISSING-01',
      'MISSING-02',
      'MISSING-03',
      'CONFIRM-01',
      'SENS-01',
      'WARN-01',
      'WARN-02',
    ]);
    expect(rulesOf(result).filter((rule) => rule === 'MISSING-04')).toEqual([]);
    expect(result.issues[0]).toMatchObject({ severity: 'block', stepId: bad.id, stepNumber: 1 });
  });

  it('截图文件缺失/不可读是 MISSING-04，与其他问题同步骤时一并列出', () => {
    const step = makeStep({ id: 'stp_shot0000001' });
    const input = makeInput([step], {
      screenshots: {
        [step.id]: { exists: true, readable: false, width: null, height: null, bytes: 0, sha256: null },
      },
    });
    expect(rulesOf(evaluatePrecheck(input))).toContain('MISSING-04');
    const missing = makeInput([step], { screenshots: { [step.id]: null } });
    expect(rulesOf(evaluatePrecheck(missing))).toContain('MISSING-04');
    expect(rulesOf(evaluatePrecheck(makeInput([step])))).toEqual([]);
  });

  it('敏感自查三态：未检查、声明已打码但无有效遮挡、声明无敏感但有马赛克/锁定遮挡', () => {
    const unchecked = evaluatePrecheck(makeInput([makeStep({ sensitiveReview: 'unchecked' })]));
    expect(rulesOf(unchecked)).toEqual(['SENS-01']);

    const maskedNoShape = evaluatePrecheck(
      makeInput([makeStep({ sensitiveReview: 'masked', annotation: annotated([]) })]),
    );
    expect(rulesOf(maskedNoShape)).toEqual(['SENS-02']);

    // 面积极小或与图片不相交的马赛克不算有效遮挡。
    const tiny = evaluatePrecheck(
      makeInput([
        makeStep({
          sensitiveReview: 'masked',
          annotation: annotated([mosaic({ width: 7, height: 8 })]),
        }),
      ]),
    );
    expect(rulesOf(tiny)).toEqual(['SENS-02']);
    const outside = evaluatePrecheck(
      makeInput([
        makeStep({
          sensitiveReview: 'masked',
          annotation: annotated([mosaic({ x: 630, y: 350, width: 20, height: 6 })]),
        }),
      ]),
    );
    expect(rulesOf(outside)).toEqual(['SENS-02']);

    const validMask = evaluatePrecheck(
      makeInput([makeStep({ sensitiveReview: 'masked', annotation: annotated([mosaic()]) })]),
    );
    expect(validMask.blocked).toBe(false);
    expect(validMask.issues).toEqual([]);

    const noneWithMosaic = evaluatePrecheck(
      makeInput([makeStep({ sensitiveReview: 'none', annotation: annotated([mosaic()]) })]),
    );
    expect(rulesOf(noneWithMosaic)).toEqual(['SENS-03']);
    const noneWithLocked = evaluatePrecheck(
      makeInput([makeStep({ sensitiveReview: 'none', annotation: annotated([lockedRect()]) })]),
    );
    expect(rulesOf(noneWithLocked)).toEqual(['SENS-03']);
  });

  it('警告/提示不阻断：模板来源、AI 回退、超大截图、AI 运行中', () => {
    const template = makeStep({
      orderIndex: 0,
      textSource: 'template',
      aiState: 'fallback',
    });
    const big = makeStep({ id: 'stp_big00000001', orderIndex: 1 });
    const screenshots = defaultScreenshots([template, big]);
    screenshots[big.id] = {
      exists: true,
      readable: true,
      width: 5000,
      height: 3000,
      bytes: 9_000_000,
      sha256: 'b'.repeat(64),
    };
    const result = evaluatePrecheck(makeInput([template, big], { screenshots, aiRunning: true }));
    expect(result.blocked).toBe(false);
    expect(rulesOf(result)).toEqual(['WARN-04', 'WARN-01', 'WARN-02', 'WARN-03']);
    expect(result.issues.find((item) => item.rule === 'WARN-04')).toMatchObject({
      severity: 'info',
      stepId: null,
      stepNumber: null,
    });
  });

  it('Markdown 失格项按步骤与颜色/高亮/批注归类；其他格式无降级', () => {
    const color = makeStep({
      id: 'stp_color000001',
      orderIndex: 0,
      richText: docOf([[{ text: '着色文字', marks: [{ type: 'textStyle', attrs: { color: '#1D4ED8' } }] }]]),
    });
    const highlight = makeStep({
      id: 'stp_high0000001',
      tutorialId: TUTORIAL_ID,
      orderIndex: 1,
      richText: docOf([
        [
          {
            text: '高亮与批注',
            marks: [
              { type: 'highlight', attrs: { color: '#FEF08A' } },
              { type: 'comment', attrs: { commentId: 'cmt_abc123456789' } },
            ],
          },
        ],
      ]),
    });
    const md = evaluatePrecheck(makeInput([color, highlight], { format: 'md' }));
    expect(md.blocked).toBe(false);
    expect(md.degradations.map((item) => item.code)).toEqual(['MD-COLOR', 'MD-HIGHLIGHT', 'MD-COMMENT']);
    expect(md.degradations.map((item) => item.stepNumbers)).toEqual([[1], [2], [2]]);
    expect(acceptedCovers(md.degradations, ['MD-COLOR'])).toBe(false);
    expect(acceptedCovers(md.degradations, ['MD-COLOR', 'MD-HIGHLIGHT', 'MD-COMMENT'])).toBe(true);
    expect(acceptedCovers(md.degradations, undefined)).toBe(false);
    expect(evaluatePrecheck(makeInput([color, highlight], { format: 'pdf' })).degradations).toEqual([]);
  });

  it('指纹源覆盖格式、教程字段、步骤修订/内容、标注与截图信息，但不包含 AI 运行中状态', () => {
    const step = makeStep();
    const base = evaluatePrecheck(makeInput([step]));
    const same = evaluatePrecheck(makeInput([step]));
    expect(same.fingerprintSource).toBe(base.fingerprintSource);
    expect(evaluatePrecheck(makeInput([step], { format: 'html' })).fingerprintSource).not.toBe(
      base.fingerprintSource,
    );
    expect(
      evaluatePrecheck(makeInput([step], { tutorial: makeTutorial({ title: '改名' }) })).fingerprintSource,
    ).not.toBe(base.fingerprintSource);
    expect(evaluatePrecheck(makeInput([makeStep({ revision: 2 })])).fingerprintSource).not.toBe(
      base.fingerprintSource,
    );
    expect(
      evaluatePrecheck(makeInput([makeStep({ annotation: annotated([mosaic()]) })])).fingerprintSource,
    ).not.toBe(base.fingerprintSource);
    const changedShot = defaultScreenshots([step]);
    changedShot[step.id] = { ...changedShot[step.id]!, sha256: 'c'.repeat(64) };
    expect(evaluatePrecheck(makeInput([step], { screenshots: changedShot })).fingerprintSource).not.toBe(
      base.fingerprintSource,
    );
    expect(evaluatePrecheck(makeInput([step], { aiRunning: true })).fingerprintSource).toBe(
      base.fingerprintSource,
    );
  });
});

describe('HTML / Markdown 渲染与文件名清理', () => {
  const png = pngBuffer();
  const comment: AnnotationComment = {
    id: 'cmt_abc123456789',
    index: 1,
    text: '请核对 <终端> 版本',
    anchorText: 'PowerShell',
    createdAt: '2026-12-17T10:00:00.000Z',
  };
  const rich = docOf([
    [
      {
        text: '点击 PowerShell',
        marks: [
          { type: 'bold' },
          { type: 'textStyle', attrs: { color: '#1D4ED8' } },
          { type: 'highlight', attrs: { color: '#FEF08A' } },
          { type: 'comment', attrs: { commentId: comment.id } },
        ],
      },
    ],
    [{ text: '换行\n第二行' }],
  ]);
  const annotation = annotated([], [comment]);
  const step = makeStep({ title: '打开 <终端>', richText: rich, plainText: '点击 PowerShell', annotation });

  it('sanitizeExportBase 清理 Windows 非法字符、空白、首尾点、保留名与超长标题', () => {
    const cleaned = sanitizeExportBase('  报告: <A/B>|C*? "x"  ...  ');
    expect(cleaned).toBe('报告 A B C x');
    expect(cleaned).not.toMatch(/[\\/:*?"<>|]/);
    expect(sanitizeExportBase('CON')).toBe('未命名教程');
    expect(sanitizeExportBase('nul.txt')).toBe('未命名教程');
    expect(sanitizeExportBase('com1')).toBe('未命名教程');
    expect(sanitizeExportBase('正常.名称')).toBe('正常.名称');
    const long = sanitizeExportBase('一二三四五六七八九十'.repeat(8));
    expect(Array.from(long).length).toBe(60);
    const emoji = sanitizeExportBase('🚀'.repeat(70));
    expect(Array.from(emoji).length).toBe(60);
    expect(Array.from(emoji).every((char) => char === '🚀')).toBe(true);
  });

  it('defaultExportBase 使用本地时间戳 yyyyMMdd-HHmm', () => {
    expect(defaultExportBase('安全标题', NOW)).toBe('安全标题-20261217-0905');
  });

  it('HTML 自包含：转义用户文本、保留加粗/颜色/高亮/批注，内嵌烘焙 PNG 且无脚本或外部链接', () => {
    const html = buildExportHtml({
      title: '<script>alert(1)</script> & "教程"',
      summary: '<b>简介</b>',
      steps: [{ ...step, bakedDataUrl: pngDataUrl(png) }],
    });
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;教程&quot;');
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain(`<img src="${pngDataUrl(png)}"`);
    expect(html).toContain('<strong>');
    expect(html).toContain('color:#1D4ED8');
    expect(html).toContain('<mark style="background-color:#FEF08A">');
    expect(html).toContain('<sup class="comment-ref">[1]</sup>');
    expect(html).toContain('请核对 &lt;终端&gt; 版本');
    expect(html).toContain('打开 &lt;终端&gt;');
    expect(html).toContain('&lt;b&gt;简介&lt;/b&gt;');
    expect(html).not.toContain('<b>简介</b>');
  });

  it('正文换行渲染为 <br>，未被引用的批注不输出', () => {
    const body = renderRichTextHtml(plainDoc('第一行\n第二行'), annotated([], [comment]));
    expect(body).toBe('<p>第一行<br>第二行</p>');
    const html = buildExportHtml({
      title: '标题',
      summary: '',
      steps: [{ ...step, richText: plainDoc('普通正文'), bakedDataUrl: pngDataUrl(png) }],
    });
    expect(html).not.toContain('aside class="comments"');
    expect(html).not.toContain('<sup class="comment-ref">');
  });

  it('Markdown 保留标题/加粗/图片相对链接，降级颜色与高亮，批注转为引用块', () => {
    const md = buildExportMarkdown({
      title: '标题 [x]',
      summary: '第一行\n第二行',
      steps: [{ ...step, bakedRelativePath: '标题-20261217-0905.assets/step-01.png' }],
    });
    expect(md.split('\n')[0]).toBe('# 标题 \\[x\\]');
    expect(md).toContain('> 第一行\n> 第二行');
    expect(md).toContain('## 1. 打开 <终端>'.replace('<', '&lt;').replace('>', '&gt;'));
    expect(md).toContain('**点击 PowerShell**');
    expect(md).toContain('![第 1 步截图](<标题-20261217-0905.assets/step-01.png>)');
    expect(md).toContain('> **批注 [1]**：请核对 &lt;终端&gt; 版本');
    expect(md).not.toContain('<mark');
    expect(md).not.toContain('color:#1D4ED8');
    expect(md).not.toContain('comment-ref');
    expect(md.endsWith('\n')).toBe(true);
    // 命令样式文本不应被过度转义；可能触发格式的符号仍需转义。
    expect(escapeMarkdown('pip install -q requests==2.32.3')).toBe('pip install -q requests==2.32.3');
    expect(escapeMarkdown('a *b* _c_ `d` [e] ~f~')).toBe('a \\*b\\* \\_c\\_ \\`d\\` \\[e\\] \\~f\\~');
    expect(escapeMarkdown('pip freeze > out.txt')).toBe('pip freeze &gt; out.txt');
  });

  it('PNG 尺寸读取、data URL 编解码与非法输入', () => {
    expect(readPngSize(png)).toEqual({ width: 640, height: 360 });
    expect(readPngSize(png.subarray(0, png.length - 4))).toBeNull();
    expect(readPngSize(Buffer.from('not a png'))).toBeNull();
    const dataUrl = pngDataUrl(png);
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(pngFromDataUrl(dataUrl)?.equals(png)).toBe(true);
    expect(pngFromDataUrl('data:image/png;base64,AAAA')).toBeNull();
    expect(pngFromDataUrl('data:text/plain;base64,AAAA')).toBeNull();
  });
});

describe('导出记录仓储（export_jobs）', () => {
  it('创建、运行、完成/取消与按教程倒序列出，警告 JSON 可往返', () => {
    const { db } = openDatabase(':memory:');
    openDbs.push(db);
    const tutorials = new TutorialRepository(db);
    tutorials.insert(makeTutorial());
    const jobs = new ExportJobRepository(db);
    const created = jobs.create({ tutorialId: TUTORIAL_ID, format: 'pdf', now: NOW });
    expect(created.id).toMatch(/^exp_[a-z0-9]{12}$/);
    expect(created.status).toBe('pending');
    expect(created.warnings).toEqual([]);
    jobs.markRunning(created.id);
    expect(jobs.get(created.id)?.status).toBe('running');
    jobs.finish(created.id, {
      status: 'completed',
      filePath: 'C:/exports/t.pdf',
      warnings: ['WARN-01', 'EXPORT_STALE_SNAPSHOT'],
      errorCode: null,
      completedAt: NOW + 10,
    });
    expect(jobs.get(created.id)).toMatchObject({
      status: 'completed',
      filePath: 'C:/exports/t.pdf',
      warnings: ['WARN-01', 'EXPORT_STALE_SNAPSHOT'],
      completedAt: NOW + 10,
    });
    const second = jobs.create({ tutorialId: TUTORIAL_ID, format: 'md', now: NOW + 20 });
    jobs.finish(second.id, {
      status: 'cancelled',
      filePath: null,
      warnings: [],
      errorCode: 'EXP_CANCELLED',
      completedAt: NOW + 30,
    });
    expect(jobs.get(second.id)?.status).toBe('cancelled');
    expect(jobs.list(TUTORIAL_ID).map((item) => item.id)).toEqual([second.id, created.id]);
    expect(jobs.list(TUTORIAL_ID, 1).map((item) => item.id)).toEqual([second.id]);
    expect(jobs.list('tut_other000001')).toEqual([]);
  });
});
