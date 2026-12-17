export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 一次录制使用的显示器快照：bounds 是 Electron 的 DIP 布局；physical 是物理像素矩形。 */
export interface DisplaySnapshot {
  id: number;
  bounds: Rect;
  scaleFactor: number;
  physical: Rect;
  primary: boolean;
}

export interface ImagePoint {
  x: number;
  y: number;
}

export function storageScaleFor(physicalWidth: number, physicalHeight: number, maxEdge: number): number {
  const longest = Math.max(physicalWidth, physicalHeight);
  if (!Number.isFinite(longest) || longest <= 0) return 1;
  return Math.min(1, maxEdge / longest);
}

export function rectContains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}

/** 物理像素点命中哪个显示器；点落在右/下边界时按包含处理，找不到返回 null。 */
export function findDisplayAtPhysicalPoint(
  displays: DisplaySnapshot[],
  x: number,
  y: number,
): DisplaySnapshot | null {
  for (const display of displays) {
    if (rectContains(display.physical, x, y)) return display;
  }
  for (const display of displays) {
    const r = display.physical;
    if (x === r.x + r.width || y === r.y + r.height) return display;
  }
  return null;
}

export function getDisplayById(displays: DisplaySnapshot[], id: number): DisplaySnapshot | null {
  return displays.find((display) => display.id === id) ?? null;
}

/** 把屏幕物理坐标映射为该显示器截图（可能已等比缩小）内的像素坐标，并夹紧到图片范围。 */
export function screenPointToImage(
  display: DisplaySnapshot,
  xPhysical: number,
  yPhysical: number,
  storedWidth: number,
  storedHeight: number,
): ImagePoint | null {
  if (!display || display.physical.width <= 0 || display.physical.height <= 0) return null;
  if (!(storedWidth > 0) || !(storedHeight > 0)) return null;
  const sx = (xPhysical - display.physical.x) * (storedWidth / display.physical.width);
  const sy = (yPhysical - display.physical.y) * (storedHeight / display.physical.height);
  return {
    x: Math.min(Math.max(sx, 0), storedWidth),
    y: Math.min(Math.max(sy, 0), storedHeight),
  };
}

/** 把屏幕物理矩形换算为图片像素矩形；可向四周扩展 paddingPx（图片像素），最后夹紧到图片范围。 */
export function screenRectToImageRect(
  display: DisplaySnapshot,
  rect: Rect,
  storedWidth: number,
  storedHeight: number,
  paddingPx = 0,
): Rect | null {
  if (!(storedWidth > 0) || !(storedHeight > 0)) return null;
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;
  const kx = storedWidth / display.physical.width;
  const ky = storedHeight / display.physical.height;
  let left = (rect.x - display.physical.x) * kx - paddingPx;
  let top = (rect.y - display.physical.y) * ky - paddingPx;
  let right = (rect.x + rect.width - display.physical.x) * kx + paddingPx;
  let bottom = (rect.y + rect.height - display.physical.y) * ky + paddingPx;
  left = Math.max(0, Math.min(storedWidth, left));
  top = Math.max(0, Math.min(storedHeight, top));
  right = Math.max(0, Math.min(storedWidth, right));
  bottom = Math.max(0, Math.min(storedHeight, bottom));
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return null;
  return { x: left, y: top, width, height };
}
