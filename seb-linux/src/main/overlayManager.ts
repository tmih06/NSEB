import { ipcMain, screen, WebContentsView, type BrowserWindow, type IpcMainEvent } from "electron";
import { buildOverlayHtml, computeOverlayBounds } from "./overlayHelpers";
import type { PluginCursorPosition, PluginRenderOptions } from "../shared/types";

interface CursorMovePayload {
  screenX: number;
  screenY: number;
  movementX: number;
  movementY: number;
}

const MARKER_VIEW_SIZE = 8;
const MARKER_HTML = `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8" /></head>
<body style="margin:0;padding:0;background:transparent;overflow:hidden;width:${MARKER_VIEW_SIZE}px;height:${MARKER_VIEW_SIZE}px;display:flex;align-items:center;justify-content:center;pointer-events:none;user-select:none;">
<span style="display:block;width:3px;height:3px;border-radius:9999px;background:#000000;box-shadow:0 0 0 1px rgba(255,255,255,0.8);"></span>
</body>
</html>`;

export class OverlayManager {
  private view: WebContentsView | null = null;
  private markerViews: WebContentsView[] = [];
  private getWindow: () => BrowserWindow | null;
  private cursorPreloadPath: string;
  private dismissMode: "cursor-move" | "timeout" | "manual" | null = null;
  private clearMarkersOnDismiss = false;
  private dismissTimer: ReturnType<typeof setTimeout> | null = null;
  private cursorPollTimer: ReturnType<typeof setInterval> | null = null;
  private initialScreenCursor: { x: number; y: number } | null = null;
  private lastMovedCoords: { x: number; y: number } | null = null;
  private visible = false;
  private readonly onCursorMovedBound: (_event: IpcMainEvent, payload?: CursorMovePayload) => void;

  constructor(getWindow: () => BrowserWindow | null, cursorPreloadPath: string) {
    this.getWindow = getWindow;
    this.cursorPreloadPath = cursorPreloadPath;
    this.onCursorMovedBound = (_, payload) => this.handleCursorMove(payload);
    ipcMain.on("plugin-cursor-moved", this.onCursorMovedBound);
  }

  private ensureView(): WebContentsView {
    if (this.view) return this.view;

    this.view = new WebContentsView({
      webPreferences: {
        preload: this.cursorPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        transparent: true,
      },
    });
    this.view.setBackgroundColor("#00000000");
    return this.view;
  }

  private clearTimers(): void {
    if (this.dismissTimer) {
      clearTimeout(this.dismissTimer);
      this.dismissTimer = null;
    }
    if (this.cursorPollTimer) {
      clearInterval(this.cursorPollTimer);
      this.cursorPollTimer = null;
    }
  }

  private handleCursorMove(payload?: CursorMovePayload): void {
    if (!this.visible || this.dismissMode !== "cursor-move") return;

    if (!payload) {
      this.clear();
      return;
    }

    if (payload.movementX !== 0 || payload.movementY !== 0) {
      this.clear();
      return;
    }

    if (
      this.lastMovedCoords &&
      (payload.screenX !== this.lastMovedCoords.x || payload.screenY !== this.lastMovedCoords.y)
    ) {
      this.clear();
      return;
    }

    this.lastMovedCoords = { x: payload.screenX, y: payload.screenY };
  }

  async addMarker(pos: PluginCursorPosition): Promise<void> {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;

    const marker = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        transparent: true,
      },
    });
    marker.setBackgroundColor("#00000000");
    await marker.webContents.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(MARKER_HTML)}`,
    );
    if (win.isDestroyed()) return;

    const [winW, winH] = win.getContentSize();
    const half = Math.floor(MARKER_VIEW_SIZE / 2);
    const x = Math.max(0, Math.min(Math.max(0, winW - MARKER_VIEW_SIZE), Math.round(pos.x - half)));
    const y = Math.max(0, Math.min(Math.max(0, winH - MARKER_VIEW_SIZE), Math.round(pos.y - half)));

    win.contentView.addChildView(marker);
    marker.setBounds({ x, y, width: MARKER_VIEW_SIZE, height: MARKER_VIEW_SIZE });
    marker.setVisible(true);
    this.markerViews.push(marker);
  }

  clearMarkers(): void {
    const win = this.getWindow();
    for (const marker of this.markerViews) {
      if (win && !win.isDestroyed()) {
        try {
          win.contentView.removeChildView(marker);
        } catch {
          // Ignore already detached marker.
        }
      }
      if (!marker.webContents.isDestroyed()) {
        marker.webContents.close({ waitForBeforeUnload: false });
      }
    }
    this.markerViews = [];
  }

  async show(
    options: PluginRenderOptions,
    cursor: PluginCursorPosition | null,
  ): Promise<void> {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;

    this.clearTimers();

    const view = this.ensureView();
    const [width, height] = win.getContentSize();
    const bounds = computeOverlayBounds(options, cursor, { width, height });
    const html = buildOverlayHtml(options);

    await view.webContents.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    );

    if (win.isDestroyed()) return;

    // Re-add so the overlay always sits above mainWindow and examView.
    try {
      win.contentView.removeChildView(view);
    } catch {
      // Ignore if not attached yet.
    }
    win.contentView.addChildView(view);
    view.setBounds(bounds);
    view.setVisible(true);

    this.visible = true;
    this.lastMovedCoords = null;
    this.initialScreenCursor = screen.getCursorScreenPoint();
    this.clearMarkersOnDismiss = !!options.clearMarkersOnDismiss;
    this.dismissMode =
      options.dismissOn ?? (options.durationMs ? "timeout" : "cursor-move");

    if (this.dismissMode === "cursor-move") {
      this.cursorPollTimer = setInterval(() => {
        if (!this.visible || !this.initialScreenCursor) return;
        const current = screen.getCursorScreenPoint();
        if (
          current.x !== this.initialScreenCursor.x ||
          current.y !== this.initialScreenCursor.y
        ) {
          this.clear();
        }
      }, 50);
    }

    if (options.durationMs && options.durationMs > 0) {
      this.dismissTimer = setTimeout(() => {
        this.clear();
      }, options.durationMs);
    }
  }

  clear(): void {
    this.clearTimers();
    const shouldClearMarkers = this.clearMarkersOnDismiss;
    this.visible = false;
    this.dismissMode = null;
    this.clearMarkersOnDismiss = false;
    this.initialScreenCursor = null;
    this.lastMovedCoords = null;

    if (this.view) {
      this.view.setVisible(false);

      const win = this.getWindow();
      if (win && !win.isDestroyed()) {
        try {
          win.contentView.removeChildView(this.view);
        } catch {
          // Ignore if already detached.
        }
      }
    }

    if (shouldClearMarkers) {
      this.clearMarkers();
    }
  }

  dispose(): void {
    this.clear();
    this.clearMarkers();
    ipcMain.removeListener("plugin-cursor-moved", this.onCursorMovedBound);
    if (this.view && !this.view.webContents.isDestroyed()) {
      this.view.webContents.close({ waitForBeforeUnload: false });
    }
    this.view = null;
  }
}
