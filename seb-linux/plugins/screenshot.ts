import fs from "fs";
import path from "path";
import type { PluginCursorPosition, PluginRect, SebPlugin } from "../src/shared/types";

const PENDING_POINT_KEY = "screenshot:pendingPoint";
const SELECTION_PENDING_KEY = "selectionPending";
const LAST_CROP_PNG_KEY = "lastCropPng";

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

export function rectFromTwoPoints(
  p1: PluginCursorPosition,
  p2: PluginCursorPosition,
): PluginRect | undefined {
  const width = Math.abs(p2.x - p1.x);
  const height = Math.abs(p2.y - p1.y);
  if (width < 4 || height < 4) {
    return undefined;
  }
  return {
    x: Math.min(p1.x, p2.x),
    y: Math.min(p1.y, p2.y),
    width,
    height,
  };
}

const screenshotPlugin: SebPlugin = {
  name: "screenshot",
  keybind: "rightclick",
  order: 0,
  showDot: true,
  dotColor: "#1e90ff",
  dotDurationMs: 2000,
  async run(ctx) {
    const pendingPoint = ctx.shared.get(PENDING_POINT_KEY) as
      | PluginCursorPosition
      | undefined;

    if (!pendingPoint && ctx.cursor) {
      ctx.clearOverlay();
      ctx.clearMarkers();
      ctx.shared.delete(LAST_CROP_PNG_KEY);
      await ctx.addMarker(ctx.cursor);
      ctx.shared.set(PENDING_POINT_KEY, ctx.cursor);
      ctx.shared.set(SELECTION_PENDING_KEY, true);
      return { showDot: false };
    }

    ctx.shared.delete(PENDING_POINT_KEY);
    ctx.shared.set(SELECTION_PENDING_KEY, false);

    let cropRect: PluginRect | undefined;
    if (pendingPoint && ctx.cursor) {
      await ctx.addMarker(ctx.cursor);
      cropRect = rectFromTwoPoints(pendingPoint, ctx.cursor);
    }

    const pngBuffer = await ctx.captureScreenshot(cropRect);
    ctx.shared.set(LAST_CROP_PNG_KEY, pngBuffer);

    const outDir =
      process.env.SEB_SCREENSHOT_DIR || path.join(ctx.getPicturesDir(), "NSEB");
    fs.mkdirSync(outDir, { recursive: true });
    const filePath = path.join(outDir, formatScreenshotFilename());
    fs.writeFileSync(filePath, pngBuffer);
    ctx.log("Saved screenshot:", filePath);

    await ctx.renderOverlay({
      text: "screenshot taken",
      position: "cursor",
      dismissOn: "cursor-move",
      clearMarkersOnDismiss: true,
    });
  },
};

export default screenshotPlugin;
