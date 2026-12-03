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

export function formatScreenshotFilename(date = new Date()): string {
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const pad3 = (n: number) => String(n).padStart(3, "0");
  const y = date.getFullYear();
  const mo = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  const h = pad2(date.getHours());
  const mi = pad2(date.getMinutes());
  const s = pad2(date.getSeconds());
  const ms = pad3(date.getMilliseconds());
  return `seb-screenshot-${y}-${mo}-${d}_${h}-${mi}-${s}-${ms}.png`;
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
