import fs from "fs";
import path from "path";
import type { SebPlugin } from "../src/shared/types";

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

const screenshotPlugin: SebPlugin = {
  name: "screenshot",
  keybind: "rightclick",
  showDot: true,
  dotColor: "#1e90ff",
  dotDurationMs: 2000,
  async run(ctx) {
    const pngBuffer = await ctx.captureScreenshot();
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
    });
  },
};

export default screenshotPlugin;
