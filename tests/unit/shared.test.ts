import { describe, expect, it } from 'vitest';
import { canMergeClick, type ClickInfo, type MergeStepState } from '@shared/rules/merge';
import {
  canAttachInputToClick,
  canUseAsciiFallback,
  diffTextValue,
  summarizeInput,
  PASSWORD_SUMMARY,
  UNCAPTURED_SUMMARY,
  type InputFocusMeta,
} from '@shared/rules/input';
import { buildStepTemplate } from '@shared/rules/templates';
import {
  findDisplayAtPhysicalPoint,
  screenPointToImage,
  screenRectToImageRect,
  storageScaleFor,
  type DisplaySnapshot,
} from '@shared/rules/coords';
import { buildAutoMaskShape, withLockedMask } from '@shared/rules/passwordMask';
import { richTextToPlain, makePlainDoc, truncateForDisplay } from '@shared/richText/plain';
import { annotationJsonSchema, countEffectiveMasks, emptyAnnotation } from '@shared/schemas/annotation';
import { buildStep, stepSchema } from '@shared/schemas/step';
import { sortShapesForDraw } from '@shared/render/annotation';

const click = (overrides: Partial<ClickInfo> = {}): ClickInfo => ({
  ts: 10_000,
  x: 1000,
  y: 500,
  displayId: 1,
  scaleFactor: 2,
  windowKey: 'hwnd:111',
  targetLabel: '保存按钮',
  ...overrides,
});

const mergeState = (
  lastClick: ClickInfo | null,
  overrides: Partial<MergeStepState> = {},
): MergeStepState => ({
  actionType: 'click',
  lastClick,
  hasInterveningOperation: false,
  hasSensitiveInput: false,
  ...overrides,
});

describe('连续点击合并规则', () => {
  it('同窗口同目标、1200ms 与 48DIP 内合并', () => {
    const first = click();
    const second = click({ ts: 11_000, x: 1096, y: 564 }); // dx=96/2=48DIP, dy=32DIP → 57.7DIP 超限
    const third = click({ ts: 11_000, x: 1096, y: 500 }); // 48DIP
    expect(canMergeClick(mergeState(first), click({ ts: 11_200, x: 1000, y: 500 })).merge).toBe(true);
    expect(canMergeClick(mergeState(first), third).merge).toBe(true);
    const tooFar = canMergeClick(mergeState(first), second);
    expect(tooFar.merge).toBe(false);
    if (!tooFar.merge) expect(tooFar.reason).toBe('too-far');
  });

  it('时间、窗口、显示器、敏感输入与介入操作都会阻断合并', () => {
    const first = click();
    const decisions = [
      canMergeClick(mergeState(first), click({ ts: 11_201 })),
      canMergeClick(mergeState(first), click({ windowKey: 'hwnd:222' })),
      canMergeClick(mergeState(first), click({ displayId: 2 })),
      canMergeClick(mergeState(first), click({ targetLabel: '取消按钮' })),
      canMergeClick(mergeState(first), click({ isSensitive: true })),
      canMergeClick(mergeState(first), click({ ts: 9000 })),
      canMergeClick(mergeState(first, { hasInterveningOperation: true }), click({ ts: 10_100 })),
      canMergeClick(mergeState(first, { hasSensitiveInput: true }), click({ ts: 10_100 })),
      canMergeClick(mergeState(null), click({ ts: 10_100 })),
      canMergeClick(mergeState(first, { actionType: 'input' }), click({ ts: 10_100 })),
      canMergeClick(mergeState(first), click({ ts: 10_100, scaleFactor: 0 })),
    ];
    expect(decisions.every((decision) => !decision.merge)).toBe(true);
    expect(decisions.map((decision) => (decision.merge ? 'merge' : decision.reason))).toEqual([
      'time-exceeded',
      'different-window',
      'different-display',
      'different-target',
      'sensitive-step',
      'time-order',
      'intervening-operation',
      'sensitive-step',
      'missing-anchor',
      'not-click-step',
      'invalid-scale',
    ]);
  });

  it('任一侧目标标签缺失时，用同窗口与区域兜底', () => {
    const first = click({ targetLabel: null });
    expect(canMergeClick(mergeState(first), click({ ts: 10_500, targetLabel: '保存按钮' })).merge).toBe(true);
    expect(canMergeClick(mergeState(click()), click({ ts: 10_500, targetLabel: null })).merge).toBe(true);
  });
});

describe('输入摘要与密码保护', () => {
  const textMeta: InputFocusMeta = {
    isPassword: false,
    isTextEditable: true,
    valueSupported: true,
    initialValue: 'abc',
    targetLabel: '文件名',
  };

  it('文本控件使用前后值差异，不拼接无关按键', () => {
    expect(diffTextValue('abc', 'abcxyz')).toEqual({ inserted: 'xyz', changed: true });
    expect(diffTextValue('abc', 'ab')).toEqual({ inserted: '', changed: true });
    expect(summarizeInput(textMeta, 'abcxyz', 'zzz')).toEqual({
      kind: 'text',
      summary: 'xyz',
      password: false,
      notCaptured: false,
    });
  });

  it('密码与未知控件绝不返回任何按键内容', () => {
    const passwordMeta: InputFocusMeta = { ...textMeta, isPassword: true, initialValue: 'old-password' };
    const summary = summarizeInput(passwordMeta, 'new-password', 'new-password');
    expect(summary).toEqual({
      kind: 'password',
      summary: PASSWORD_SUMMARY,
      password: true,
      notCaptured: false,
    });
    expect(JSON.stringify(summary)).not.toContain('new-password');

    const unknown = summarizeInput({ ...textMeta, isPassword: null }, 'secret', 'secret');
    expect(unknown.summary).toBe(UNCAPTURED_SUMMARY);
    expect(JSON.stringify(unknown)).not.toContain('secret');
  });

  it('只在明确非密码、非文本可编辑控件上使用 ASCII 兜底', () => {
    const nonText = { ...textMeta, isTextEditable: false, valueSupported: false, initialValue: null };
    expect(canUseAsciiFallback(nonText)).toBe(true);
    expect(canUseAsciiFallback({ ...nonText, isPassword: null })).toBe(false);
    expect(canUseAsciiFallback({ ...nonText, isPassword: true })).toBe(false);
    expect(summarizeInput(nonText, null, 'Ctrl+S')).toEqual({
      kind: 'ascii',
      summary: 'Ctrl+S',
      password: false,
      notCaptured: false,
    });
  });

  it('长文本只用 200 字摘要，未知输入标记未采集', () => {
    const long = 'a'.repeat(300);
    expect(summarizeInput(textMeta, `abc${long}`, '').summary).toHaveLength(200);
    expect(
      summarizeInput({ ...textMeta, valueSupported: false, initialValue: null }, null, ''),
    ).toMatchObject({
      summary: UNCAPTURED_SUMMARY,
      notCaptured: true,
    });
  });

  it('输入段只能在点击后 3 秒内吸收到未合并的同窗口单击步骤', () => {
    const base = {
      actionType: 'click',
      clickCount: 1,
      hasPasswordInput: false,
      windowKey: 'hwnd:1',
      lastClickTs: 5000,
    };
    expect(canAttachInputToClick(base, 8000, 'hwnd:1')).toBe(true);
    expect(canAttachInputToClick(base, 8001, 'hwnd:1')).toBe(false);
    expect(canAttachInputToClick({ ...base, clickCount: 2 }, 6000, 'hwnd:1')).toBe(false);
    expect(canAttachInputToClick({ ...base, hasPasswordInput: true }, 6000, 'hwnd:1')).toBe(false);
    expect(canAttachInputToClick(base, 6000, 'hwnd:2')).toBe(false);
    expect(canAttachInputToClick(base, 4999, 'hwnd:1')).toBe(false);
  });
});

describe('中文本地模板', () => {
  it('为点击、合并点击、输入、快捷键、窗口切换与手动补录生成可读描述', () => {
    expect(buildStepTemplate({ actionType: 'click', target: '保存', windowTitle: '记事本' })).toEqual({
      title: '点击「保存」',
      description: '在「记事本」中点击「保存」区域。',
    });
    expect(
      buildStepTemplate({ actionType: 'click', target: '保存', windowTitle: '记事本', clickCount: 3 }),
    ).toEqual({
      title: '连续点击「保存」3 次',
      description: '在「记事本」中连续点击「保存」区域 3 次。',
    });
    expect(
      buildStepTemplate({
        actionType: 'input',
        target: '密码框',
        windowTitle: '登录',
        inputKind: 'password',
      }),
    ).toEqual({
      title: '输入密码',
      description: '在「密码框」中输入了密码（内容已隐藏）。',
    });
    const text = buildStepTemplate({
      actionType: 'input',
      target: '搜索框',
      windowTitle: '浏览器',
      inputKind: 'text',
      inputSummary: 'WindowRecipe',
    });
    expect(text.description).toContain('输入「WindowRecipe」');
    expect(
      buildStepTemplate({ actionType: 'shortcut', windowTitle: '编辑器', shortcut: 'Ctrl+S' }).description,
    ).toBe('使用快捷键 Ctrl+S 完成操作。');
    expect(buildStepTemplate({ actionType: 'window_switch', windowTitle: '设置' }).title).toBe(
      '切换到「设置」',
    );
    expect(
      buildStepTemplate({ actionType: 'manual', manualTitle: '检查导出文件', windowTitle: '编辑器' }),
    ).toEqual({
      title: '检查导出文件',
      description: '手动补录：检查导出文件。',
    });
  });

  it('模板不出现 markdown、不截断成半个目标，且不会为未知输入编造内容', () => {
    const unknown = buildStepTemplate({
      actionType: 'input',
      target: '输入框',
      windowTitle: '窗口',
      inputKind: 'unknown',
      inputSummary: 'secret',
    });
    expect(unknown.description).toContain('未采集');
    expect(JSON.stringify(unknown)).not.toContain('secret');
    const longTarget = '超长目标'.repeat(30);
    const result = buildStepTemplate({ actionType: 'click', target: longTarget, windowTitle: '窗口' });
    expect(result.title).not.toContain('**');
    expect(result.title.length).toBeLessThanOrEqual(80);
  });
});

describe('坐标映射', () => {
  const main: DisplaySnapshot = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1707, height: 960 },
    scaleFactor: 1.5,
    physical: { x: 0, y: 0, width: 2560, height: 1440 },
    primary: true,
  };
  const left: DisplaySnapshot = {
    id: 2,
    bounds: { x: -1280, y: 0, width: 1280, height: 720 },
    scaleFactor: 1,
    physical: { x: -1920, y: 0, width: 1920, height: 1080 },
    primary: false,
  };

  it('按长边 4096 等比缩小截图', () => {
    expect(storageScaleFor(5120, 2880, 4096)).toBe(0.8);
    expect(storageScaleFor(2560, 1440, 4096)).toBe(1);
  });

  it('高 DPI、缩放存储、多屏负坐标与跨屏点击都映射正确', () => {
    const storedW = 2048;
    const storedH = 1152;
    expect(screenPointToImage(main, 2560, 1440, storedW, storedH)).toEqual({ x: 2048, y: 1152 });
    expect(screenPointToImage(main, 1280, 720, storedW, storedH)).toEqual({ x: 1024, y: 576 });
    expect(findDisplayAtPhysicalPoint([main, left], -100, 100)?.id).toBe(2);
    expect(findDisplayAtPhysicalPoint([main, left], 3000, 100)).toBeNull();
    expect(screenPointToImage(left, -1920, 0, 1920, 1080)).toEqual({ x: 0, y: 0 });
    expect(screenPointToImage(left, -1920, 1080, 1920, 1080)).toEqual({ x: 0, y: 1080 });
  });

  it('密码框包围盒映射后向外扩展 8px 并夹紧到截图范围', () => {
    const result = screenRectToImageRect(main, { x: 100, y: 100, width: 200, height: 40 }, 2048, 1152, 8);
    expect(result).toEqual({ x: 72, y: 72, width: 176, height: 48 });
    const clamped = screenRectToImageRect(main, { x: 0, y: 0, width: 20, height: 20 }, 2048, 1152, 8);
    expect(clamped).toEqual({ x: 0, y: 0, width: 24, height: 24 });
    expect(
      screenRectToImageRect(main, { x: 5000, y: 5000, width: 20, height: 20 }, 2048, 1152, 8),
    ).toBeNull();
  });
});

describe('密码框自动遮挡', () => {
  const display: DisplaySnapshot = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1280, height: 720 },
    scaleFactor: 1,
    physical: { x: 0, y: 0, width: 1280, height: 720 },
    primary: true,
  };

  it('有效包围盒生成锁定实心遮挡，外扩 8px', () => {
    const result = buildAutoMaskShape({
      id: 'shp_auto1',
      display,
      controlRectPhysical: { x: 100, y: 100, width: 200, height: 44 },
      storedWidth: 1280,
      storedHeight: 720,
    });
    expect(result.fallbackToFullImage).toBe(false);
    expect(result.shape).toMatchObject({
      type: 'mosaic',
      variant: 'solid',
      x: 92,
      y: 92,
      width: 216,
      height: 60,
      blockSize: 16,
      locked: true,
    });
  });

  it('框不可用、未知或完全在截图外时回退到覆盖全图，绝不留空', () => {
    const nullBox = buildAutoMaskShape({
      id: 'shp_auto1',
      display,
      controlRectPhysical: null,
      storedWidth: 1280,
      storedHeight: 720,
    });
    expect(nullBox.fallbackToFullImage).toBe(true);
    expect(nullBox.shape).toMatchObject({
      x: 0,
      y: 0,
      width: 1280,
      height: 720,
      locked: true,
      variant: 'solid',
    });
    const unknownDisplay = buildAutoMaskShape({
      id: 'shp_auto1',
      display: null,
      controlRectPhysical: null,
      storedWidth: 1280,
      storedHeight: 720,
    });
    expect(unknownDisplay.shape).toMatchObject({ width: 1280, height: 720, locked: true });
    const outside = buildAutoMaskShape({
      id: 'shp_auto1',
      display,
      controlRectPhysical: { x: 3000, y: 3000, width: 100, height: 30 },
      storedWidth: 1280,
      storedHeight: 720,
    });
    expect(outside.fallbackToFullImage).toBe(true);
  });

  it('把自动遮挡加入标注且不修改原对象', () => {
    const annotation = emptyAnnotation();
    const { shape } = buildAutoMaskShape({
      id: 'shp_auto1',
      display,
      controlRectPhysical: { x: 100, y: 100, width: 200, height: 44 },
      storedWidth: 1280,
      storedHeight: 720,
    });
    const next = withLockedMask(annotation, shape, 1280, 720);
    expect(annotation.shapes).toHaveLength(0);
    expect(next.shapes).toHaveLength(1);
    expect(countEffectiveMasks(next)).toBe(1);
    expect(next.image).toEqual({ width: 1280, height: 720 });
  });
});

describe('富文本、标注与步骤 schema', () => {
  it('富文本转纯文本保留段落边界，并生成默认纯文本富文本', () => {
    const doc = makePlainDoc('第一段\n第二段');
    expect(richTextToPlain(doc)).toBe('第一段\n第二段');
    expect(richTextToPlain(makePlainDoc(''))).toBe('');
    expect(makePlainDoc('a\nb').content).toHaveLength(2);
    expect(truncateForDisplay('一二三四五六', 4)).toBe('一二三…');
  });

  it('标注 schema 校验图片越界与有效遮挡面积，并给出稳定绘制顺序', () => {
    const bad = annotationJsonSchema.safeParse({
      schemaVersion: 1,
      image: { width: 100, height: 100 },
      shapes: [
        {
          id: 'shp_rect1',
          type: 'rect',
          x: 80,
          y: 80,
          width: 30,
          height: 30,
          stroke: '#000000',
          strokeWidth: 2,
        },
      ],
      comments: [],
    });
    expect(bad.success).toBe(false);
    const good = annotationJsonSchema.parse({
      schemaVersion: 1,
      image: { width: 100, height: 100 },
      shapes: [
        { id: 'shp_text1', type: 'text', x: 4, y: 4, text: '提示', color: '#000000', fontSize: 14 },
        {
          id: 'shp_mask1',
          type: 'mosaic',
          variant: 'pixelated',
          x: 10,
          y: 10,
          width: 30,
          height: 30,
          blockSize: 16,
        },
        { id: 'shp_arrow1', type: 'arrow', points: [0, 0, 40, 40], stroke: '#000000', strokeWidth: 2 },
        {
          id: 'shp_rect1',
          type: 'rect',
          x: 5,
          y: 5,
          width: 20,
          height: 20,
          stroke: '#000000',
          strokeWidth: 2,
        },
      ],
      comments: [],
    });
    expect(sortShapesForDraw(good.shapes).map((shape) => shape.type)).toEqual([
      'mosaic',
      'rect',
      'arrow',
      'text',
    ]);
    expect(countEffectiveMasks(good)).toBe(1);
  });

  it('buildStep 产生默认状态，stepSchema 拒绝半张截图', () => {
    const step = buildStep({
      id: 'stp_1234567890ab',
      tutorialId: 'tut_1234567890ab',
      sessionId: 'ses_1234567890ab',
      orderIndex: 0,
      actionType: 'click',
      title: '点击「保存」',
      richText: makePlainDoc('在「记事本」中点击「保存」区域。'),
      plainText: '在「记事本」中点击「保存」区域。',
      screenshotPath: null,
      imageWidth: null,
      imageHeight: null,
      createdAt: 1,
      updatedAt: 1,
    });
    expect(step).toMatchObject({
      workflowState: 'ai_draft',
      aiState: 'none',
      textSource: 'template',
      sensitiveReview: 'unchecked',
      revision: 1,
    });
    expect(stepSchema.safeParse({ ...step, screenshotPath: 'tutorials/x.png' }).success).toBe(false);
  });
});
