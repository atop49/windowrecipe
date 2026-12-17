import { MASK_MIN_BLOCK_SIZE, PASSWORD_MASK_PADDING_PX } from '../constants';
import type { AnnotationJson, MosaicShape } from '../schemas/annotation';
import type { DisplaySnapshot, Rect } from './coords';
import { screenRectToImageRect } from './coords';

export const DEFAULT_LOCKED_MASK_COLOR = '#1F2937';

export interface AutoMaskResult {
  shape: MosaicShape;
  fallbackToFullImage: boolean;
}

function fullImageShape(id: string, width: number, height: number): MosaicShape {
  return {
    id,
    type: 'mosaic',
    variant: 'solid',
    x: 0,
    y: 0,
    width,
    height,
    blockSize: MASK_MIN_BLOCK_SIZE,
    color: DEFAULT_LOCKED_MASK_COLOR,
    locked: true,
  };
}

/**
 * 根据密码框的屏幕物理包围盒生成锁定遮挡形状（§5.6）：
 * 换算到截图像素后向四周扩展 8 px；包围盒不可用、非法或完全在截图外时，回退为覆盖整张截图。
 * 回退不是失败——它保证密码输入步骤在任何情况下都不会导出未遮挡的截图。
 */
export function buildAutoMaskShape(params: {
  id: string;
  display: DisplaySnapshot | null;
  controlRectPhysical: Rect | null;
  storedWidth: number;
  storedHeight: number;
}): AutoMaskResult {
  const { id, display, controlRectPhysical, storedWidth, storedHeight } = params;
  if (display && controlRectPhysical) {
    const mapped = screenRectToImageRect(
      display,
      controlRectPhysical,
      storedWidth,
      storedHeight,
      PASSWORD_MASK_PADDING_PX,
    );
    if (mapped && mapped.width > 0 && mapped.height > 0) {
      return {
        shape: {
          id,
          type: 'mosaic',
          variant: 'solid',
          x: mapped.x,
          y: mapped.y,
          width: mapped.width,
          height: mapped.height,
          blockSize: MASK_MIN_BLOCK_SIZE,
          color: DEFAULT_LOCKED_MASK_COLOR,
          locked: true,
        },
        fallbackToFullImage: false,
      };
    }
  }
  return { shape: fullImageShape(id, storedWidth, storedHeight), fallbackToFullImage: true };
}

/** 把自动遮挡加入标注对象（替换同 id 的形状）；不修改原对象。 */
export function withLockedMask(
  annotation: AnnotationJson,
  shape: MosaicShape,
  width: number,
  height: number,
): AnnotationJson {
  return {
    ...annotation,
    image: { width, height },
    shapes: [...annotation.shapes.filter((item) => item.id !== shape.id), shape],
  };
}
