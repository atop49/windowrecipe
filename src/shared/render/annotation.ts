import type { AnnotationJson, AnnotationShape } from '../schemas/annotation';

/** 绘制层叠顺序：mosaic → rect → line/arrow → text，与数组顺序无关。 */
export const SHAPE_DRAW_ORDER: Record<AnnotationShape['type'], number> = {
  mosaic: 0,
  rect: 1,
  line: 2,
  arrow: 2,
  text: 3,
};

export function sortShapesForDraw(shapes: AnnotationShape[]): AnnotationShape[] {
  return shapes
    .map((shape, index) => ({ shape, index }))
    .sort((a, b) => SHAPE_DRAW_ORDER[a.shape.type] - SHAPE_DRAW_ORDER[b.shape.type] || a.index - b.index)
    .map((item) => item.shape);
}

function createTempCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas | null {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  return null;
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  size: number,
): void {
  const angle = Math.atan2(toY - fromY, toX - fromX);
  const spread = Math.PI / 7;
  ctx.beginPath();
  ctx.moveTo(toX, toY);
  ctx.lineTo(toX - size * Math.cos(angle - spread), toY - size * Math.sin(angle - spread));
  ctx.moveTo(toX, toY);
  ctx.lineTo(toX - size * Math.cos(angle + spread), toY - size * Math.sin(angle + spread));
  ctx.stroke();
}

/**
 * 把原图与标注按固定顺序画到 2D 画布。画布尺寸应等于 annotation.image 的像素尺寸。
 * 编辑器预览与（迭代二）烘焙页共用同一实现，避免“编辑器看到的样子”和导出结果漂移。
 */
export function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  annotation: AnnotationJson,
): void {
  const width = annotation.image?.width ?? 0;
  const height = annotation.image?.height ?? 0;
  if (width <= 0 || height <= 0) return;

  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.textBaseline = 'top';

  for (const shape of sortShapesForDraw(annotation.shapes)) {
    switch (shape.type) {
      case 'mosaic': {
        ctx.save();
        ctx.beginPath();
        ctx.rect(shape.x, shape.y, shape.width, shape.height);
        ctx.clip();
        if (shape.variant === 'solid') {
          ctx.fillStyle = shape.color ?? '#1F2937';
          ctx.fillRect(shape.x, shape.y, shape.width, shape.height);
        } else {
          const block = Math.max(16, shape.blockSize);
          const cols = Math.max(1, Math.round(shape.width / block));
          const rows = Math.max(1, Math.round(shape.height / block));
          const temp = createTempCanvas(cols, rows);
          const tempCtx = temp?.getContext('2d') as
            CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
          if (temp && tempCtx) {
            tempCtx.imageSmoothingEnabled = true;
            tempCtx.drawImage(image, shape.x, shape.y, shape.width, shape.height, 0, 0, cols, rows);
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(temp as CanvasImageSource, shape.x, shape.y, shape.width, shape.height);
          } else {
            ctx.fillStyle = '#1F2937';
            ctx.fillRect(shape.x, shape.y, shape.width, shape.height);
          }
        }
        ctx.restore();
        break;
      }
      case 'rect': {
        ctx.save();
        ctx.lineWidth = shape.strokeWidth;
        ctx.strokeStyle = shape.stroke;
        if (shape.fill) {
          ctx.fillStyle = shape.fill;
          ctx.fillRect(shape.x, shape.y, shape.width, shape.height);
        }
        ctx.strokeRect(shape.x, shape.y, shape.width, shape.height);
        ctx.restore();
        break;
      }
      case 'line':
      case 'arrow': {
        const [x1, y1, x2, y2] = shape.points;
        ctx.save();
        ctx.strokeStyle = shape.stroke;
        ctx.fillStyle = shape.stroke;
        ctx.lineWidth = shape.strokeWidth;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        if (shape.type === 'arrow') {
          drawArrowHead(ctx, x1, y1, x2, y2, Math.max(10, shape.strokeWidth * 3));
          if (shape.tip) {
            drawTip(ctx, shape.tip, x2, y2, shape.stroke);
          }
        }
        ctx.restore();
        break;
      }
      case 'text': {
        ctx.save();
        ctx.fillStyle = shape.color;
        ctx.font = `600 ${shape.fontSize}px "Microsoft YaHei UI", "Segoe UI", sans-serif`;
        const lines = shape.text.split(/\r?\n/);
        lines.forEach((line, index) => {
          ctx.fillText(line, shape.x, shape.y + index * shape.fontSize * 1.35);
        });
        ctx.restore();
        break;
      }
      default:
        break;
    }
  }
  ctx.restore();
}

function drawTip(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
  const fontSize = Math.max(14, Math.round((ctx.canvas.width || 1280) / 80));
  const lines = text.split(/\r?\n/).slice(0, 4);
  ctx.save();
  ctx.font = `600 ${fontSize}px "Microsoft YaHei UI", "Segoe UI", sans-serif`;
  const lineHeight = fontSize * 1.4;
  const width = Math.min(360, Math.max(...lines.map((line) => ctx.measureText(line).width)) + 20);
  const height = lines.length * lineHeight + 12;
  const boxX = Math.min(Math.max(8, x - width / 2), (ctx.canvas.width || 1280) - width - 8);
  let boxY = y + 16;
  if (boxY + height > (ctx.canvas.height || 800) - 8) boxY = Math.max(8, y - height - 16);
  ctx.fillStyle = color;
  roundRect(ctx, boxX, boxY, width, height, 8);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'top';
  lines.forEach((line, index) => {
    ctx.fillText(line, boxX + 10, boxY + 6 + index * lineHeight);
  });
  ctx.restore();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}
