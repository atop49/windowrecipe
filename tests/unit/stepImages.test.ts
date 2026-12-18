import { describe, expect, it } from 'vitest';
import { emptyAnnotation } from '../../src/shared/schemas/annotation';
import {
  allStepComments,
  effectiveImages,
  syncStepImages,
  type StepImage,
} from '../../src/shared/schemas/stepImage';
import { buildExportHtml, buildExportMarkdown } from '../../src/shared/rules/exportRender';
import { buildStep, type Step } from '../../src/shared/schemas/step';

const NOW = 1766000000000;

function image(id: string, sortOrder: number, overrides: Partial<StepImage> = {}): StepImage {
  return {
    id: `img_${id.padEnd(12, '0').slice(0, 12)}`,
    kind: 'capture',
    filePath: `tutorials/t1/${id}.png`,
    width: 640,
    height: 360,
    sortOrder,
    annotation: emptyAnnotation(),
    createdAt: NOW + sortOrder,
    ...overrides,
  };
}

function makeStep(): Step {
  return buildStep({
    id: 'stp_aaaaaaaaaaaa',
    tutorialId: 'tut_aaaaaaaaaaaa',
    sessionId: null,
    orderIndex: 0,
    actionType: 'click',
    title: 'Open settings',
    richText: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Click settings.' }] }],
    },
    plainText: 'Click settings.',
    screenshotPath: null,
    imageWidth: null,
    imageHeight: null,
    createdAt: NOW,
    updatedAt: NOW,
  });
}

describe('step images helpers', () => {
  it('falls back to the legacy single screenshot when images is absent', () => {
    const step = {
      ...makeStep(),
      screenshotPath: 'tutorials/t1/after.png',
      imageWidth: 800,
      imageHeight: 600,
      annotation: emptyAnnotation(),
      context: {
        beforeScreenshotPath: 'tutorials/t1/before.png',
        beforeImageWidth: 800,
        beforeImageHeight: 600,
      },
    };
    const list = effectiveImages(step);
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toMatch(/^img_[a-z0-9]{12}$/);
    expect(list[0]?.filePath).toBe('tutorials/t1/after.png');
    expect(list[0]?.beforeFilePath).toBe('tutorials/t1/before.png');
    expect(effectiveImages({ ...step, screenshotPath: null, imageWidth: null, imageHeight: null })).toEqual(
      [],
    );
  });

  it('returns an empty list for a step without images', () => {
    expect(effectiveImages(makeStep())).toEqual([]);
  });

  it('syncStepImages sorts, renumbers, and mirrors the first image to legacy fields', () => {
    const step = makeStep();
    const synced = syncStepImages(step, [image('b', 5), image('a', 1)]);
    expect(synced.images?.map((item) => item.filePath)).toEqual(['tutorials/t1/a.png', 'tutorials/t1/b.png']);
    expect(synced.images?.map((item) => item.sortOrder)).toEqual([0, 1]);
    expect(synced.screenshotPath).toBe('tutorials/t1/a.png');
    expect(synced.imageWidth).toBe(640);
    expect(synced.imageHeight).toBe(360);
    const cleared = syncStepImages(step, []);
    expect(cleared.screenshotPath).toBeNull();
    expect(cleared.imageWidth).toBeNull();
    expect(cleared.annotation).toEqual(emptyAnnotation());
  });

  it('allStepComments collects comments from every image', () => {
    const withComment = (id: string, sortOrder: number, commentId: string): StepImage =>
      image(id, sortOrder, {
        annotation: {
          ...emptyAnnotation(),
          comments: [
            {
              id: commentId,
              index: 1,
              text: 'note',
              anchorText: 'a',
              createdAt: new Date(NOW).toISOString(),
            },
          ],
        },
      });
    const comments = allStepComments([
      withComment('a', 0, 'cmt_aaaaaaaaaaaa'),
      withComment('b', 1, 'cmt_bbbbbbbbbbbb'),
    ]);
    expect(comments).toEqual([
      { id: 'cmt_aaaaaaaaaaaa', index: 1 },
      { id: 'cmt_bbbbbbbbbbbb', index: 1 },
    ]);
  });
});

describe('multi-image export and navy theme', () => {
  const step = makeStep();

  it('renders every baked image and the white/navy theme', () => {
    const html = buildExportHtml({
      title: 'Example tutorial',
      summary: 'Summary',
      steps: [
        {
          ...step,
          bakedImages: [
            { bakedDataUrl: 'data:image/png;base64,AAAA' },
            { bakedDataUrl: 'data:image/png;base64,BBBB' },
          ],
        },
      ],
    });
    expect(html).toContain('background: #ffffff');
    expect(html).toContain('#131926');
    expect(html).toContain('#4c64e8');
    expect(html).not.toContain('#0e4c3c');
    expect(html.match(/<figure class="screenshot">/g)).toHaveLength(2);
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).toContain('src="data:image/png;base64,BBBB"');
  });

  it('renders each Markdown image with its own relative asset path', () => {
    const md = buildExportMarkdown({
      title: 'Example tutorial',
      summary: 'Summary',
      steps: [
        {
          ...step,
          bakedImages: [
            { bakedRelativePath: 'base.assets/step-01-01.png' },
            { bakedRelativePath: 'base.assets/step-01-02.png' },
          ],
        },
      ],
    });
    expect(md).toContain('base.assets/step-01-01.png');
    expect(md).toContain('base.assets/step-01-02.png');
    expect(md).toContain('Open settings');
  });
});
