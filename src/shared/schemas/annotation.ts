import { z } from 'zod';
import {
  HEX_COLOR_RE,
  MAX_ANNOTATION_COMMENTS,
  MAX_ANNOTATION_SHAPES,
  MASK_MIN_BLOCK_SIZE,
} from '../constants';

const finite = z.number().refine(Number.isFinite, '必须是有限数字');
const positiveDimension = finite.positive();
const coord = finite;
const color = z.string().regex(HEX_COLOR_RE, '颜色必须是 #RRGGBB');
const strokeWidth = finite.min(1).max(24);
const tip = z.string().max(200);

const baseShape = {
  id: z.string().regex(/^shp_[A-Za-z0-9_-]{4,44}$/, '形状 id 必须以 shp_ 开头'),
  locked: z.boolean().optional(),
};

export const arrowShapeSchema = z.object({
  ...baseShape,
  type: z.literal('arrow'),
  points: z.tuple([coord, coord, coord, coord]),
  stroke: color,
  strokeWidth,
  tip: tip.optional(),
});

export const lineShapeSchema = z.object({
  ...baseShape,
  type: z.literal('line'),
  points: z.tuple([coord, coord, coord, coord]),
  stroke: color,
  strokeWidth,
});

export const rectShapeSchema = z.object({
  ...baseShape,
  type: z.literal('rect'),
  x: coord,
  y: coord,
  width: positiveDimension,
  height: positiveDimension,
  stroke: color,
  strokeWidth,
  fill: color.nullable().optional(),
});

export const textShapeSchema = z.object({
  ...baseShape,
  type: z.literal('text'),
  x: coord,
  y: coord,
  text: z.string().min(1).max(200),
  color,
  fontSize: finite.min(8).max(96),
});

export const mosaicShapeSchema = z.object({
  ...baseShape,
  type: z.literal('mosaic'),
  variant: z.enum(['pixelated', 'solid']),
  x: coord,
  y: coord,
  width: positiveDimension,
  height: positiveDimension,
  blockSize: finite.min(MASK_MIN_BLOCK_SIZE),
  color: color.optional(),
});

export const annotationShapeSchema = z.discriminatedUnion('type', [
  arrowShapeSchema,
  lineShapeSchema,
  rectShapeSchema,
  textShapeSchema,
  mosaicShapeSchema,
]);

export const annotationCommentSchema = z.object({
  id: z.string().regex(/^cmt_[A-Za-z0-9_-]{1,44}$/, '批注 id 必须以 cmt_ 开头'),
  index: z.number().int().positive(),
  text: z.string().min(1).max(300),
  anchorText: z.string().max(300),
  createdAt: z.string().max(40),
});

export const annotationJsonSchema = z
  .object({
    schemaVersion: z.literal(1),
    image: z
      .object({
        width: z.number().int().positive(),
        height: z.number().int().positive(),
      })
      .nullable(),
    shapes: z.array(annotationShapeSchema).max(MAX_ANNOTATION_SHAPES),
    comments: z.array(annotationCommentSchema).max(MAX_ANNOTATION_COMMENTS),
  })
  .superRefine((annotation, ctx) => {
    const shapeIds = new Set<string>();
    for (const shape of annotation.shapes) {
      if (shapeIds.has(shape.id)) {
        ctx.addIssue({ code: 'custom', message: '形状 id 不能重复' });
      }
      shapeIds.add(shape.id);
      if (annotation.image && (shape.type === 'rect' || shape.type === 'mosaic')) {
        if (
          shape.x + shape.width > annotation.image.width + 0.5 ||
          shape.y + shape.height > annotation.image.height + 0.5
        ) {
          ctx.addIssue({ code: 'custom', message: '形状超出图片范围' });
        }
      }
    }
    const indexes = new Set<number>();
    const commentIds = new Set<string>();
    for (const comment of annotation.comments) {
      if (indexes.has(comment.index)) ctx.addIssue({ code: 'custom', message: '批注序号不能重复' });
      if (commentIds.has(comment.id)) ctx.addIssue({ code: 'custom', message: '批注 id 不能重复' });
      indexes.add(comment.index);
      commentIds.add(comment.id);
    }
  });

export type ArrowShape = z.infer<typeof arrowShapeSchema>;
export type LineShape = z.infer<typeof lineShapeSchema>;
export type RectShape = z.infer<typeof rectShapeSchema>;
export type TextShape = z.infer<typeof textShapeSchema>;
export type MosaicShape = z.infer<typeof mosaicShapeSchema>;
export type AnnotationShape = z.infer<typeof annotationShapeSchema>;
export type AnnotationComment = z.infer<typeof annotationCommentSchema>;
export type AnnotationJson = z.infer<typeof annotationJsonSchema>;

export function emptyAnnotation(): AnnotationJson {
  return { schemaVersion: 1, image: null, shapes: [], comments: [] };
}

/** 有效遮挡：mosaic 形状、面积 ≥ 64 px²；有 image 时还要求与图片相交。锁定遮挡天然计入。 */
export function countEffectiveMasks(annotation: AnnotationJson): number {
  return annotation.shapes.filter((shape) => {
    if (shape.type !== 'mosaic') return false;
    if (shape.width * shape.height < 64) return false;
    if (!annotation.image) return true;
    const left = Math.max(0, shape.x);
    const top = Math.max(0, shape.y);
    const right = Math.min(annotation.image.width, shape.x + shape.width);
    const bottom = Math.min(annotation.image.height, shape.y + shape.height);
    return right - left >= 8 && bottom - top >= 8 && (right - left) * (bottom - top) >= 64;
  }).length;
}
