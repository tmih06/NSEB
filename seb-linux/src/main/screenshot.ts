import type { PluginRect } from "../shared/types";

export interface BitmapSize {
  width: number;
  height: number;
}

export interface RectBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function scaleAndClampRect(
  rect: PluginRect,
  contentSize: BitmapSize,
  bitmapSize: BitmapSize,
): PluginRect {
  if (
    contentSize.width <= 0 ||
    contentSize.height <= 0 ||
    bitmapSize.width <= 0 ||
    bitmapSize.height <= 0
  ) {
    return { x: 0, y: 0, width: Math.max(1, bitmapSize.width), height: Math.max(1, bitmapSize.height) };
  }

  const scaleX = bitmapSize.width / contentSize.width;
  const scaleY = bitmapSize.height / contentSize.height;
  const x = Math.max(0, Math.min(bitmapSize.width - 1, Math.round(rect.x * scaleX)));
  const y = Math.max(0, Math.min(bitmapSize.height - 1, Math.round(rect.y * scaleY)));
  const width = Math.max(1, Math.min(bitmapSize.width - x, Math.round(rect.width * scaleX)));
  const height = Math.max(1, Math.min(bitmapSize.height - y, Math.round(rect.height * scaleY)));

  return { x, y, width, height };
}

/**
 * Composites an overlay BGRA bitmap (e.g. exam WebContentsView) onto a base
 * BGRA bitmap (e.g. mainWindow shell) at the given DIP bounds.
 */
export function compositeBgra(
  baseBuf: Buffer,
  baseSize: BitmapSize,
  overlayBuf: Buffer,
  overlaySize: BitmapSize,
  contentSize: BitmapSize,
  bounds: RectBounds,
): Buffer {
  const result = Buffer.from(baseBuf);
  if (
    baseSize.width <= 0 ||
    baseSize.height <= 0 ||
    overlaySize.width <= 0 ||
    overlaySize.height <= 0 ||
    contentSize.width <= 0 ||
    contentSize.height <= 0
  ) {
    return result;
  }

  const scaleX = baseSize.width / contentSize.width;
  const scaleY = baseSize.height / contentSize.height;
  const dstX = Math.max(0, Math.round(bounds.x * scaleX));
  const dstY = Math.max(0, Math.round(bounds.y * scaleY));
  const copyW = Math.min(overlaySize.width, baseSize.width - dstX);
  const copyH = Math.min(overlaySize.height, baseSize.height - dstY);

  if (copyW <= 0 || copyH <= 0) {
    return result;
  }

  for (let row = 0; row < copyH; row++) {
    const srcStart = row * overlaySize.width * 4;
    const srcEnd = srcStart + copyW * 4;
    const dstStart = ((dstY + row) * baseSize.width + dstX) * 4;
    overlayBuf.copy(result, dstStart, srcStart, srcEnd);
  }

  return result;
}
