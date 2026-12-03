import type { PluginCursorPosition, PluginRenderOptions } from "../shared/types";

export interface OverlayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function computeOverlayBounds(
  options: PluginRenderOptions,
  cursor: PluginCursorPosition | null,
  windowSize: { width: number; height: number },
): OverlayBounds {
  let defaultWidth = 240;
  let defaultHeight = 64;

  if (options.text !== undefined) {
    const lines = options.text.split("\n");
    const maxLen = Math.max(...lines.map((line) => line.length), 1);
    defaultWidth = Math.min(520, Math.max(120, Math.ceil(maxLen * 7.5) + 20));
    defaultHeight = Math.min(420, Math.max(28, lines.length * 18 + 10));
  }

  const width = Math.max(
    40,
    Math.min(options.width ?? defaultWidth, Math.max(40, windowSize.width - 16)),
  );
  const height = Math.max(
    24,
    Math.min(options.height ?? defaultHeight, Math.max(24, windowSize.height - 16)),
  );
  const maxX = Math.max(8, windowSize.width - width - 8);
  const maxY = Math.max(8, windowSize.height - height - 8);

  const useCursor = options.position !== "custom" && cursor !== null;
  if (!useCursor || !cursor) {
    const x = Math.min(maxX, Math.max(8, Math.round(options.x ?? 16)));
    const y = Math.min(maxY, Math.max(8, Math.round(options.y ?? 54)));
    return { x, y, width, height };
  }

  const offsetX = options.offsetX ?? 0;
  const offsetY = options.offsetY ?? 16;
  const rawX = Math.round(cursor.x - width / 2 + offsetX);
  let rawY = Math.round(cursor.y + offsetY);

  if (rawY + height > windowSize.height - 8) {
    rawY = Math.round(cursor.y - height - 10);
  }

  return {
    x: Math.min(maxX, Math.max(8, rawX)),
    y: Math.min(maxY, Math.max(8, rawY)),
    width,
    height,
  };
}

export function buildOverlayHtml(options: PluginRenderOptions): string {
  const bodyContent =
    options.html !== undefined
      ? options.html
      : `<span style="background:transparent;color:#151515;font:500 12px/1.35 'Segoe UI','Helvetica Neue',Arial,sans-serif;white-space:pre-wrap;text-align:left;pointer-events:none;">${escapeHtml(options.text ?? "")}</span>`;

  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:0;background:transparent;overflow:hidden;display:flex;justify-content:center;align-items:flex-start;pointer-events:none;user-select:none;">
${bodyContent}
</body>
</html>`;
}
