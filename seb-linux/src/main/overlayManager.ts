import { ipcMain, screen, WebContentsView, type BrowserWindow, type IpcMainEvent } from "electron";
import { buildOverlayHtml, computeOverlayBounds } from "./overlayHelpers";
import type { PluginCursorPosition, PluginRenderOptions } from "../shared/types";

interface CursorMovePayload {
  screenX: number;
  screenY: number;
  movementX: number;
  movementY: number;
}

export class OverlayManager {
  private view: WebContentsView | null = null;
  private getWindow: () => BrowserWindow | null;
  private cursorPreloadPath: string;
  private dismissMode: "cursor-move" | "timeout" | "manual" | null = null;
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
    this.visible = false;
    this.dismissMode = null;
    this.initialScreenCursor = null;
    this.lastMovedCoords = null;

    if (!this.view) return;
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

  dispose(): void {
    this.clear();
    ipcMain.removeListener("plugin-cursor-moved", this.onCursorMovedBound);
    if (this.view && !this.view.webContents.isDestroyed()) {
      this.view.webContents.close({ waitForBeforeUnload: false });
    }
    this.view = null;
  }
}
