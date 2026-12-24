import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  screen,
  WebContentsView,
  type Session,
  type WebContents,
} from "electron";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { SebSession } from "./session";
import { SebServerClient, type SebExamRecord, type ServerInstruction } from "./serverClient";
import * as configParser from "./configParser";
import * as appState from "./appState";
import {
  checkDisplayViolation,
  isUrlAllowed,
  matchesQuitUrl,
  shouldBlockInputEvent,
  type DisplayViolation,
  type InputLockdownPolicy,
} from "./lockdown";
import {
  SPOOF_OS_NAME,
  SPOOF_SEB_VERSION,
  SPOOF_SEC_CH_UA,
  SPOOF_SEC_CH_UA_MOBILE,
  SPOOF_SEC_CH_UA_PLATFORM,
  SPOOF_UA,
} from "../shared/windowsSpoof";
import type {
  ActionResult,
  JoinExamPayload,
  LockOverlayState,
  ShellAction,
  ShellState,
} from "../shared/types";

// Electron 42 on Linux Wayland/Hyprland hits a Chromium Vulkan/EGL surface
// incompatibility (`--ozone-platform=wayland is not compatible with Vulkan`)
// that causes fullscreen blackouts when switching to the window. Use software
// compositing on Linux unless explicitly opted out via SEB_ENABLE_HW_ACCEL=1.
if (process.platform === "linux" && process.env.SEB_ENABLE_HW_ACCEL !== "1") {
  app.disableHardwareAcceleration();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let examView: WebContentsView | null = null;
let sebSessionHooksInstalled = false;
let sebHookedSession: Session | null = null;
let sebServerClient: SebServerClient | null = null;
let sebServerPingTimer: ReturnType<typeof setInterval> | null = null;
let initialJoinUrl: string | null = null;
let pendingStartupTarget: { url: string; isLocalFile: boolean } | null = null;
let shellLoaded = false;

// Lockdown runtime state
let lockdownActive = false;
let authorizedQuit = false;
let rendererOverlayVisible = false;
let pendingQuitUrlConfirm = false;
let focusLost = false;
let serverLockMessage: string | null = null;
let activeDisplayViolation: DisplayViolation | null = null;
let displayBlockers: BrowserWindow[] = [];
let displayListenersAttached = false;
let blurCheckTimer: ReturnType<typeof setTimeout> | null = null;
let blurOverlayTimer: ReturnType<typeof setTimeout> | null = null;

// SEB-Server instruction-confirm IDs queued for the next ping.
const pendingInstructionConfirms: string[] = [];

const SEB_REQUEST_HASH = "X-SafeExamBrowser-RequestHash";
const SEB_CONFIG_KEY_HASH = "X-SafeExamBrowser-ConfigKeyHash";

// Windows client spoof on Linux: exam servers allow-list SEB by OS/version and
// read the browser UA / client hints; Linux clients get rejected.
const SHOULD_SPOOF_WINDOWS_UA = process.platform === "linux";
const ENCRYPTED_SEB_PREFIXES = configParser.ENCRYPTED_BLOCK_PREFIXES;
const SHELL_TOOLBAR_HEIGHT = 42;
const SHELL_TASKBAR_HEIGHT = 40;
const SHELL_MIN_CONTENT_HEIGHT = 120;

const INSTRUCTION_QUIT = "SEB_QUIT";
const INSTRUCTION_LOCK_SCREEN = "SEB_FORCE_LOCK_SCREEN";
const INSTRUCTION_NOTIFICATION_CONFIRM = "NOTIFICATION_CONFIRM";

function currentInputPolicy(): InputLockdownPolicy {
  const session = appState.getSession();
  return {
    examActive: lockdownActive,
    allowReload: session ? session.browserWindowAllowReload : true,
    allowBackForward: session ? session.allowBrowsingBackForward : false,
    allowPrint: session ? session.allowPrint : false,
    enablePrintScreen: session ? session.enablePrintScreen : false,
    clipboardPolicy: session ? session.clipboardPolicy : "isolated",
  };
}

function attachWebContentsSecurity(webContents: WebContents): void {
  webContents.on("before-input-event", (event, input) => {
    if (shouldBlockInputEvent(input, currentInputPolicy())) {
      event.preventDefault();
    }
  });

  webContents.on("context-menu", (event) => {
    event.preventDefault();
  });

  webContents.on("devtools-opened", () => {
    webContents.closeDevTools();
  });
}

function sendToast(message: string): void {
  if (!shellLoaded || !mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.webContents || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send("shell-toast", message);
}

function computeActiveLockOverlay(): LockOverlayState | null {
  if (serverLockMessage !== null) {
    const session = appState.getSession();
    return {
      kind: "server-lock",
      title: "Session Locked by Exam Server",
      message: serverLockMessage,
      requiresPasswordUnlock: !!(session?.quitPassword && session.quitPassword.length > 0),
    };
  }

  if (activeDisplayViolation) {
    return {
      kind: "display-violation",
      title: "Multiple Displays Detected",
      message: `Detected ${activeDisplayViolation.count} displays (maximum allowed: ${activeDisplayViolation.maxAllowed}). Disconnect external display(s) to continue the exam.`,
    };
  }

  if (focusLost) {
    return {
      kind: "focus-lost",
      title: "Exam Window Focus Lost",
      message:
        "Switching away from Safe Exam Browser is not permitted during an exam. Return to the exam window to continue.",
      canReturnToExam: true,
    };
  }

  return null;
}

function syncExamViewVisibility(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !examView) return;

  const shouldHide = rendererOverlayVisible || computeActiveLockOverlay() !== null;
  const attached = mainWindow.contentView.children.includes(examView);

  if (shouldHide) {
    if (attached) {
      try {
        mainWindow.contentView.removeChildView(examView);
      } catch {
        // Ignore stale detach attempts during teardown.
      }
    }
  } else {
    if (!attached) {
      mainWindow.contentView.addChildView(examView);
    }
    updateExamViewBounds();
  }
}

function destroyDisplayBlockers(): void {
  const existing = displayBlockers;
  displayBlockers = [];
  for (const win of existing) {
    if (!win.isDestroyed()) {
      win.destroy();
    }
  }
}

function syncDisplayBlockers(violation: DisplayViolation | null): void {
  destroyDisplayBlockers();
  if (!violation || !lockdownActive || authorizedQuit) return;

  const blockerHtml =
    "data:text/html;charset=utf-8," +
    encodeURIComponent(
      `<!DOCTYPE html><html><body style="margin:0;height:100vh;background:#0a0a0a;color:#e5e5e5;display:grid;place-items:center;font-family:sans-serif;user-select:none;text-align:center;padding:32px;"><div><h2 style="margin:0 0 12px;font-size:24px;">Display Blocked by Safe Exam Browser</h2><p style="margin:0;color:#a3a3a3;">Disconnect external display(s) to continue the exam.</p></div></body></html>`,
    );

  for (const disp of violation.extraDisplays) {
    const blocker = new BrowserWindow({
      x: disp.bounds.x,
      y: disp.bounds.y,
      width: disp.bounds.width,
      height: disp.bounds.height,
      frame: false,
      fullscreen: true,
      kiosk: true,
      alwaysOnTop: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      focusable: false,
      skipTaskbar: true,
      backgroundColor: "#0a0a0a",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: false,
      },
    });
    blocker.setAlwaysOnTop(true, "screen-saver");
    blocker.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    blocker.setContentProtection(true);
    blocker.setMenuBarVisibility(false);
    blocker.on("close", (e) => {
      if (!authorizedQuit && activeDisplayViolation) {
        e.preventDefault();
      }
    });
    blocker.loadURL(blockerHtml).catch(() => {});
    displayBlockers.push(blocker);
  }
}

function evaluateDisplays(): void {
  if (!lockdownActive) return;
  const session = appState.getSession();
  const maxDisplays = session ? session.allowedDisplaysMaxNumber : 1;
  const allowMirroring = session ? session.allowDisplayMirroring : false;
  const displays = screen.getAllDisplays().map((d) => ({
    id: d.id,
    bounds: d.bounds,
  }));
  const primary = screen.getPrimaryDisplay();
  const violation = checkDisplayViolation(displays, primary.id, maxDisplays, allowMirroring);

  const changed =
    (violation === null) !== (activeDisplayViolation === null) ||
    violation?.count !== activeDisplayViolation?.count;

  activeDisplayViolation = violation;
  if (changed) {
    syncDisplayBlockers(violation);
    syncExamViewVisibility();
    sendShellState();
  }
}

function clearBlurTimers(): void {
  if (blurCheckTimer) {
    clearTimeout(blurCheckTimer);
    blurCheckTimer = null;
  }
  if (blurOverlayTimer) {
    clearTimeout(blurOverlayTimer);
    blurOverlayTimer = null;
  }
}

function reassertKioskWindow(): void {
  if (!lockdownActive || authorizedQuit || !mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.setKiosk(true);
  mainWindow.setFullScreen(true);
  mainWindow.setAlwaysOnTop(true, "screen-saver");
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.moveTop();
  mainWindow.focus();
}

function registerLockdownShortcuts(session: SebSession): void {
  globalShortcut.unregisterAll();
  const combos = [
    "Alt+Tab",
    "Alt+F4",
    "Alt+Escape",
    "Super+Tab",
    "F12",
    "CommandOrControl+Shift+I",
    "CommandOrControl+Shift+J",
    "CommandOrControl+Shift+C",
  ];
  if (!session.enablePrintScreen) {
    combos.push("PrintScreen");
  }
  for (const combo of combos) {
    try {
      globalShortcut.register(combo, () => {
        reassertKioskWindow();
      });
    } catch {
      // Wayland compositors or WMs may refuse global grabs; enforced via window events as fallback.
    }
  }
}

function engageExamLockdown(session: SebSession): void {
  lockdownActive = true;
  focusLost = false;

  if (session.clipboardPolicy !== "allow") {
    clipboard.clear();
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setMinimizable(false);
    mainWindow.setMaximizable(false);
    mainWindow.setResizable(false);
    mainWindow.setClosable(false);
    mainWindow.setContentProtection(!session.allowScreenSharing && !session.enablePrintScreen);
    reassertKioskWindow();
  }

  registerLockdownShortcuts(session);

  if (!displayListenersAttached) {
    displayListenersAttached = true;
    screen.on("display-added", evaluateDisplays);
    screen.on("display-removed", evaluateDisplays);
    screen.on("display-metrics-changed", evaluateDisplays);
  }
  evaluateDisplays();
}

function releaseExamLockdown(): void {
  clearBlurTimers();
  const session = appState.getSession();
  if (lockdownActive && session && session.clipboardPolicy !== "allow") {
    clipboard.clear();
  }
  lockdownActive = false;
  focusLost = false;
  activeDisplayViolation = null;
  serverLockMessage = null;
  globalShortcut.unregisterAll();
  destroyDisplayBlockers();
  if (displayListenersAttached) {
    displayListenersAttached = false;
    screen.removeListener("display-added", evaluateDisplays);
    screen.removeListener("display-removed", evaluateDisplays);
    screen.removeListener("display-metrics-changed", evaluateDisplays);
  }
}

function authorizedQuitApp(): void {
  authorizedQuit = true;
  releaseExamLockdown();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setClosable(true);
    mainWindow.setKiosk(false);
    mainWindow.setAlwaysOnTop(false);
  }
  app.quit();
}

function installSebSessionHooks(webContents: WebContents): void {
  if (!webContents || !webContents.session) return;
  if (sebSessionHooksInstalled && sebHookedSession === webContents.session) return;

  const ses = webContents.session;

  ses.webRequest.onBeforeSendHeaders({ urls: ["*://*/*"] }, (details, callback) => {
    const sebSession = appState.getSession();
    if (sebSession) {
      const url = details.url;
      const rh = sebSession.getHeaderRequestHash(url);
      const ck = sebSession.getHeaderConfigKeyHash(url);
      if (rh) details.requestHeaders[SEB_REQUEST_HASH] = rh;
      if (ck) details.requestHeaders[SEB_CONFIG_KEY_HASH] = ck;
      if (sebSession.userAgent) {
        details.requestHeaders["User-Agent"] = sebSession.userAgent;
      } else if (SHOULD_SPOOF_WINDOWS_UA) {
        details.requestHeaders["User-Agent"] = SPOOF_UA;
      }
      if (SHOULD_SPOOF_WINDOWS_UA) {
        details.requestHeaders["Sec-CH-UA"] = SPOOF_SEC_CH_UA;
        details.requestHeaders["Sec-CH-UA-Platform"] = SPOOF_SEC_CH_UA_PLATFORM;
        details.requestHeaders["Sec-CH-UA-Mobile"] = SPOOF_SEC_CH_UA_MOBILE;
      }
    }
    callback({ requestHeaders: details.requestHeaders });
  });

  ses.webRequest.onBeforeRequest({ urls: ["*://*/*"] }, (details, callback) => {
    const sebSession = appState.getSession();
    const examWc = getExamWebContents();
    if (
      sebSession &&
      sebSession.urlFilterEnable &&
      sebSession.urlFilterRules.length > 0 &&
      examWc &&
      details.webContentsId === examWc.id
    ) {
      const shouldCheck =
        details.resourceType === "mainFrame" || sebSession.urlFilterEnableContentFilter;
      if (shouldCheck && !isUrlAllowed(details.url, sebSession.urlFilterRules, sebSession.quitUrl)) {
        if (details.resourceType === "mainFrame") {
          sendToast("Navigation blocked by exam URL filter.");
        }
        callback({ cancel: true });
        return;
      }
    }
    callback({ cancel: false });
  });

  ses.on("will-download", (_event, item) => {
    const sebSession = appState.getSession();
    if (sebSession && !sebSession.allowDownloads) {
      item.cancel();
      sendToast("Downloads are disabled by the exam settings.");
    }
  });

  sebSessionHooksInstalled = true;
  sebHookedSession = ses;
}

function createMainWindow(): void {
  const appRoot = app.getAppPath();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: "#f0f0f0",
    fullscreen: true,
    frame: false,
    kiosk: false,
    show: false,
    webPreferences: {
      preload: path.join(appRoot, "dist-electron/preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      devTools: false,
    },
    title: "Safe Exam Browser",
  });

  mainWindow.setMenuBarVisibility(false);
  attachWebContentsSecurity(mainWindow.webContents);

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl).catch((err) => {
      console.error("[SEB] Failed to load dev server URL:", err);
    });
  } else {
    mainWindow.loadFile(path.join(appRoot, "dist-renderer/index.html")).catch((err) => {
      console.error("[SEB] Failed to load shell HTML:", err);
    });
  }

  mainWindow.once("ready-to-show", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  mainWindow.webContents.on("did-finish-load", () => {
    shellLoaded = true;
    sendShellState();

    if (pendingStartupTarget) {
      const target = pendingStartupTarget;
      pendingStartupTarget = null;
      loadExamTarget(target.url, target.isLocalFile).catch((err: Error) => {
        dialog.showErrorBox("SEB Browser Error", err.message);
      });
    }
  });

  mainWindow.on("resize", updateExamViewBounds);
  mainWindow.on("enter-full-screen", updateExamViewBounds);
  mainWindow.on("leave-full-screen", () => {
    if (lockdownActive && !authorizedQuit) {
      reassertKioskWindow();
    }
    updateExamViewBounds();
  });
  mainWindow.on("minimize", () => {
    if (lockdownActive && !authorizedQuit) {
      reassertKioskWindow();
    }
  });
  mainWindow.on("hide", () => {
    if (lockdownActive && !authorizedQuit) {
      reassertKioskWindow();
    }
  });
  mainWindow.on("unmaximize", () => {
    if (lockdownActive && !authorizedQuit) {
      reassertKioskWindow();
    }
  });

  mainWindow.on("blur", () => {
    if (!lockdownActive || authorizedQuit) return;
    clearBlurTimers();
    blurCheckTimer = setTimeout(() => {
      if (!lockdownActive || authorizedQuit || !mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isFocused()) return;

      const session = appState.getSession();
      if (session && session.clipboardPolicy !== "allow") {
        clipboard.clear();
      }
      reassertKioskWindow();

      blurOverlayTimer = setTimeout(() => {
        if (!lockdownActive || authorizedQuit || !mainWindow || mainWindow.isDestroyed()) return;
        if (!mainWindow.isFocused() && !focusLost) {
          focusLost = true;
          syncExamViewVisibility();
          sendShellState();
        }
      }, 120);
    }, 80);
  });

  mainWindow.on("focus", () => {
    clearBlurTimers();
    if (focusLost) {
      focusLost = false;
      reassertKioskWindow();
      syncExamViewVisibility();
      sendShellState();
    }
  });

  mainWindow.on("close", (event) => {
    if (lockdownActive && !authorizedQuit) {
      event.preventDefault();
      return;
    }
    shellLoaded = false;
    releaseExamLockdown();
    disposeExamView();
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function disposeExamView(): void {
  if (!examView) return;

  const view = examView;
  examView = null;

  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.contentView.removeChildView(view);
    } catch {
      // Ignore stale detach attempts during shutdown.
    }
  }

  const webContents = view.webContents;
  if (webContents && !webContents.isDestroyed()) {
    // Navigate away first so Wayland surfaces are released cleanly.
    webContents.loadURL("about:blank").catch(() => {});
    webContents.close({ waitForBeforeUnload: false });
  }

  sendShellState();
}

function updateExamViewBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed() || !examView) return;

  const [width, height] = mainWindow.getContentSize();
  const contentHeight = Math.max(
    SHELL_MIN_CONTENT_HEIGHT,
    height - SHELL_TOOLBAR_HEIGHT - SHELL_TASKBAR_HEIGHT,
  );

  examView.setBounds({
    x: 0,
    y: SHELL_TOOLBAR_HEIGHT,
    width,
    height: contentHeight,
  });
}

function triggerQuitFromUrl(session: SebSession): void {
  if (!session.quitUrlConfirm) {
    authorizedQuitApp();
    return;
  }
  pendingQuitUrlConfirm = true;
  sendShellState();
  if (shellLoaded && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("request-quit-confirm");
  }
}

function wireExamViewEvents(webContents: WebContents): void {
  const syncState = () => sendShellState();

  attachWebContentsSecurity(webContents);

  webContents.on("did-start-loading", syncState);
  webContents.on("did-stop-loading", syncState);
  webContents.on("did-navigate", syncState);
  webContents.on("did-navigate-in-page", syncState);
  webContents.on("page-title-updated", syncState);
  webContents.on("render-process-gone", syncState);

  const handleNavigationGuard = (event: { preventDefault: () => void }, url: string) => {
    const sebSession = appState.getSession();
    if (!sebSession) return;

    if (matchesQuitUrl(url, sebSession.quitUrl)) {
      event.preventDefault();
      triggerQuitFromUrl(sebSession);
      return;
    }

    if (url.startsWith("file://") && !isLocalExamTarget(sebSession.startUrl)) {
      event.preventDefault();
      sendToast("Opening local files is not permitted during an exam.");
      return;
    }

    if (
      sebSession.urlFilterEnable &&
      sebSession.urlFilterRules.length > 0 &&
      !isUrlAllowed(url, sebSession.urlFilterRules, sebSession.quitUrl)
    ) {
      event.preventDefault();
      sendToast("Navigation blocked by exam URL filter.");
    }
  };

  webContents.on("will-navigate", handleNavigationGuard);
  webContents.on("will-redirect", handleNavigationGuard);

  webContents.setWindowOpenHandler(({ url }) => {
    const sebSession = appState.getSession();
    if (sebSession && matchesQuitUrl(url, sebSession.quitUrl)) {
      setImmediate(() => triggerQuitFromUrl(sebSession));
      return { action: "deny" };
    }

    if (sebSession && sebSession.newBrowserWindowByLinkPolicy === 0) {
      sendToast("Opening new windows is blocked by exam settings.");
      return { action: "deny" };
    }

    if (
      sebSession &&
      sebSession.urlFilterEnable &&
      sebSession.urlFilterRules.length > 0 &&
      !isUrlAllowed(url, sebSession.urlFilterRules, sebSession.quitUrl)
    ) {
      sendToast("Navigation blocked by exam URL filter.");
      return { action: "deny" };
    }

    if (url.startsWith("file://") && !isLocalExamTarget(sebSession?.startUrl)) {
      return { action: "deny" };
    }

    setImmediate(() => {
      if (!examView || examView.webContents.isDestroyed()) return;
      examView.webContents.loadURL(url).catch((err: Error) => {
        console.warn("[SEB] Failed to open popup URL in current exam view:", err.message);
      });
    });

    return { action: "deny" };
  });
}

function ensureExamView(): WebContentsView {
  if (examView) {
    syncExamViewVisibility();
    return examView;
  }

  // Uses Electron's default persistent session so SSO logins and cookies survive across launches.
  examView = new WebContentsView({
    webPreferences: {
      preload: path.join(app.getAppPath(), "dist-electron/spoofPreload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false,
    },
  });

  installSebSessionHooks(examView.webContents);
  // setUserAgent also fixes navigator.userAgent inside the page, which the
  // header rewrite in installSebSessionHooks cannot reach.
  const effectiveUa = appState.getSession()?.userAgent || (SHOULD_SPOOF_WINDOWS_UA ? SPOOF_UA : null);
  if (effectiveUa) {
    examView.webContents.setUserAgent(effectiveUa);
  }
  wireExamViewEvents(examView.webContents);
  syncExamViewVisibility();

  return examView;
}

function getExamWebContents(): WebContents | null {
  if (!examView || !examView.webContents || examView.webContents.isDestroyed()) {
    return null;
  }
  return examView.webContents;
}

function canNavigateBack(webContents: WebContents | null): boolean {
  if (!webContents || webContents.isDestroyed()) return false;
  return webContents.navigationHistory
    ? webContents.navigationHistory.canGoBack()
    : webContents.canGoBack();
}

function canNavigateForward(webContents: WebContents | null): boolean {
  if (!webContents || webContents.isDestroyed()) return false;
  return webContents.navigationHistory
    ? webContents.navigationHistory.canGoForward()
    : webContents.canGoForward();
}

function navigateBack(webContents: WebContents): void {
  if (webContents.navigationHistory) {
    webContents.navigationHistory.goBack();
  } else if (webContents.canGoBack()) {
    webContents.goBack();
  }
}

function navigateForward(webContents: WebContents): void {
  if (webContents.navigationHistory) {
    webContents.navigationHistory.goForward();
  } else if (webContents.canGoForward()) {
    webContents.goForward();
  }
}

function isLocalExamTarget(target: string | null | undefined): boolean {
  if (!target || typeof target !== "string") return false;
  if (target.startsWith("file://")) return true;
  if (/^[a-z]+:\/\//i.test(target)) return false;
  return fs.existsSync(target);
}

function buildShellState(): ShellState {
  const sebSession = appState.getSession();
  const webContents = getExamWebContents();
  const examActive = !!webContents;
  const hasQuitPassword = !!(
    sebSession &&
    sebSession.quitPassword &&
    sebSession.quitPassword.length > 0
  );
  const allowQuit = sebSession ? !!sebSession.allowQuit : true;
  const requiresQuitPassword = examActive && hasQuitPassword && !pendingQuitUrlConfirm;
  const quitEnabled = examActive ? allowQuit || hasQuitPassword || pendingQuitUrlConfirm : true;

  return {
    examActive,
    url: webContents ? webContents.getURL() : "",
    title: webContents ? webContents.getTitle() || "Safe Exam Browser" : "Safe Exam Browser",
    canGoBack: canNavigateBack(webContents),
    canGoForward: canNavigateForward(webContents),
    isLoading: webContents ? webContents.isLoading() : false,
    joinUrl: initialJoinUrl,
    startUrl: sebSession ? sebSession.startUrl : null,
    allowQuit,
    requiresQuitPassword,
    quitEnabled,
    allowReload: sebSession ? sebSession.browserWindowAllowReload : true,
    showReloadButton: sebSession ? sebSession.showReloadButton : true,
    allowBackForward: sebSession ? sebSession.allowBrowsingBackForward : false,
    lockState: computeActiveLockOverlay(),
  };
}

function sendShellState(): void {
  if (!shellLoaded || !mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.webContents || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send("shell-state", buildShellState());
}

async function loadExamTarget(target: string, isLocalFile = false): Promise<void> {
  const session = appState.getSession();
  if (session) {
    engageExamLockdown(session);
  }
  const view = ensureExamView();

  if (isLocalFile) {
    if (target.startsWith("file://")) {
      await view.webContents.loadURL(target);
    } else {
      await view.webContents.loadFile(target);
    }
  } else {
    await view.webContents.loadURL(target || "about:blank");
  }

  sendShellState();
}

function launchExamTarget(target: string, isLocalFile = false): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  if (!shellLoaded) {
    pendingStartupTarget = { url: target, isLocalFile };
    return;
  }

  loadExamTarget(target, isLocalFile).catch((err: Error) => {
    dialog.showErrorBox("SEB Browser Error", err.message);
  });
}

async function runShellAction(action: ShellAction): Promise<ShellState> {
  const webContents = getExamWebContents();
  const sebSession = appState.getSession();

  if (!webContents || computeActiveLockOverlay() !== null) {
    return buildShellState();
  }

  switch (action) {
    case "go-home":
      if (sebSession && sebSession.startUrl) {
        await loadExamTarget(sebSession.startUrl, isLocalExamTarget(sebSession.startUrl));
      }
      break;
    case "go-back":
      if (!sebSession || sebSession.allowBrowsingBackForward) {
        navigateBack(webContents);
      }
      break;
    case "go-forward":
      if (!sebSession || sebSession.allowBrowsingBackForward) {
        navigateForward(webContents);
      }
      break;
    case "reload":
      if (!sebSession || sebSession.browserWindowAllowReload) {
        webContents.reload();
      }
      break;
  }

  return buildShellState();
}

function getSebPrefix(buffer: Buffer): string {
  if (!buffer || buffer.length < 4) return "";
  return buffer.subarray(0, 4).toString("ascii");
}

function clearServerPingTimer(): void {
  if (sebServerPingTimer) {
    clearInterval(sebServerPingTimer);
    sebServerPingTimer = null;
  }
}

function handleServerInstruction(instruction: ServerInstruction): void {
  if (!instruction || typeof instruction !== "object") return;

  const name = instruction.instruction;
  const attrs = instruction.attributes || {};
  const rawConfirm = attrs["instruction-confirm"];
  const confirmId =
    typeof rawConfirm === "string" || typeof rawConfirm === "number"
      ? String(rawConfirm)
      : null;

  if (confirmId) {
    pendingInstructionConfirms.push(confirmId);
  }

  switch (name) {
    case INSTRUCTION_QUIT:
      console.log("[SEB] SEB Server requested termination - quitting.");
      setImmediate(() => authorizedQuitApp());
      break;
    case INSTRUCTION_LOCK_SCREEN:
      serverLockMessage =
        typeof attrs.message === "string" && attrs.message.trim().length > 0
          ? attrs.message.trim()
          : "This exam session has been locked by the exam server.";
      syncExamViewVisibility();
      sendShellState();
      break;
    case INSTRUCTION_NOTIFICATION_CONFIRM:
      break;
    default:
      if (name) {
        console.log(`[SEB] SEB Server instruction received: ${name}`);
      }
      break;
  }
}

function startServerPing(client: SebServerClient): void {
  clearServerPingTimer();
  if (!client || !client.pingInterval || client.pingInterval <= 0) {
    return;
  }

  let pingInFlight = false;
  sebServerPingTimer = setInterval(async () => {
    if (pingInFlight) return;
    pingInFlight = true;
    try {
      const confirmId = pendingInstructionConfirms.shift() || "";
      const result = await client.sendPing(confirmId);
      if (!result.success) {
        console.warn("[SEB] SEB Server ping failed:", result.error);
        if (confirmId) pendingInstructionConfirms.unshift(confirmId);
        return;
      }
      if (result.instruction) {
        handleServerInstruction(result.instruction);
      }
    } catch (err) {
      console.warn("[SEB] SEB Server ping failed:", (err as Error).message);
    } finally {
      pingInFlight = false;
    }
  }, client.pingInterval);
}

function selectExam(exams: SebExamRecord[], configuredExamId: string): SebExamRecord {
  if (!Array.isArray(exams) || exams.length === 0) {
    throw new Error("SEB Server returned no running exams");
  }

  if (configuredExamId) {
    const selected = exams.find((exam) => String(exam.examId) === String(configuredExamId));
    if (!selected) {
      throw new Error(`Configured exam ${configuredExamId} was not returned by SEB Server`);
    }
    return selected;
  }

  if (exams.length === 1) {
    return exams[0];
  }

  throw new Error("Multiple running exams are available, but exam selection UI is not implemented yet");
}

function pickServerStartUrl(exam: SebExamRecord): string | null {
  if (!exam || typeof exam !== "object") return null;
  for (const key of ["url", "startURL", "startUrl"] as const) {
    const value = exam[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

async function bootstrapServerSession(
  initialSession: SebSession,
): Promise<{ session: SebSession; client: SebServerClient | null }> {
  if (!initialSession.canConnectToServer() || !initialSession.sebServerUrl || !initialSession.sebServerConfiguration) {
    return { session: initialSession, client: null };
  }

  const serverConfig = initialSession.sebServerConfiguration;
  const serverInfo = initialSession.getSeServerInfo();
  const client = new SebServerClient(initialSession.sebServerUrl, {
    institution: serverConfig.institution,
    examId: serverConfig.exam,
    clientName: serverConfig.clientName,
    clientSecret: serverConfig.clientSecret,
    discoveryEndpoint: serverConfig.apiDiscovery,
    pingInterval: serverConfig.pingInterval,
    sebVersion: SHOULD_SPOOF_WINDOWS_UA ? SPOOF_SEB_VERSION : serverInfo.sebVersion,
    osName: SHOULD_SPOOF_WINDOWS_UA ? SPOOF_OS_NAME : serverInfo.osName,
    machineName: serverInfo.machineName,
    userAgent: initialSession.userAgent || (SHOULD_SPOOF_WINDOWS_UA ? SPOOF_UA : null),
  });

  const connRes = await client.connect();
  if (!connRes.success) throw new Error(connRes.error);

  const authRes = await client.authorize();
  if (!authRes.success) throw new Error(authRes.error);

  const examsRes = await client.getAvailableExams();
  if (!examsRes.success) throw new Error(examsRes.error);

  const exam = selectExam(examsRes.exams, serverConfig.exam);
  const examId = exam.examId ?? "";

  const selectRes = await client.selectExam(examId);
  if (!selectRes.success) throw new Error(selectRes.error);

  const establishRes = await client.establishConnection(examId);
  if (!establishRes.success) throw new Error(establishRes.error);

  const configRes = await client.downloadExamConfig(examId);
  if (!configRes.success) throw new Error(configRes.error);

  const prefix = getSebPrefix(configRes.configBuffer);
  if (ENCRYPTED_SEB_PREFIXES.has(prefix)) {
    throw new Error(
      "Downloaded exam configuration is encrypted; encrypted server-delivered exam configs are not supported yet",
    );
  }

  const session = new SebSession();
  session.loadFromBuffer(configRes.configBuffer);
  if (client.serverBrowserExamKey) {
    session.setServerBrowserExamKey(client.serverBrowserExamKey);
  }

  if (!session.startUrl) {
    const fallback = pickServerStartUrl(exam);
    if (fallback) {
      session.startUrl = fallback;
      session.settings = session.settings || {};
      if (!session.settings.startURL) {
        session.settings.startURL = fallback;
      }
    }
  }

  return { session, client };
}

async function loadSessionFromConfigPath(filePath: string): Promise<SebSession> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Cannot find config file: ${filePath}`);
  }

  const initialSession = new SebSession();
  initialSession.loadFromFile(filePath);

  let sebSession = initialSession;
  try {
    const bootstrap = await bootstrapServerSession(initialSession);
    sebSession = bootstrap.session;
    sebServerClient = bootstrap.client;
    if (sebServerClient) {
      startServerPing(sebServerClient);
      console.log("[SEB] Downloaded exam configuration from SEB Server.");
    }
  } catch (err) {
    dialog.showErrorBox(
      "SEB Server Error",
      `Failed to bootstrap via SEB Server: ${(err as Error).message}`,
    );
  }

  appState.setSession(sebSession);
  if (!sebSession.startUrl) {
    throw new Error("Loaded config does not contain a start URL");
  }

  console.log("[SEB] Config loaded. ConfigKey:", sebSession.configKey?.slice(0, 16) + "...");
  console.log("[SEB] Start URL:", sebSession.startUrl);
  return sebSession;
}

async function promptForConfigImport(): Promise<ActionResult> {
  if (!mainWindow) {
    return { success: false, error: "Window is not ready" };
  }

  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Import SEB Config",
    properties: ["openFile"],
    filters: [
      { name: "SEB Config Files", extensions: ["seb", "plist", "xml"] },
      { name: "All Files", extensions: ["*"] },
    ],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { success: false, canceled: true };
  }

  const sebSession = await loadSessionFromConfigPath(result.filePaths[0]);
  if (sebSession.startUrl) {
    launchExamTarget(sebSession.startUrl, isLocalExamTarget(sebSession.startUrl));
  }

  return { success: true, startUrl: sebSession.startUrl };
}

ipcMain.handle("get-url", () => {
  const webContents = getExamWebContents();
  return webContents ? webContents.getURL() : "";
});

ipcMain.handle("log", (_, msg: string) => {
  console.log("[SEB]", msg);
});

ipcMain.handle("set-overlay-visible", (_, visible: boolean) => {
  rendererOverlayVisible = !!visible;
  if (!rendererOverlayVisible && pendingQuitUrlConfirm) {
    pendingQuitUrlConfirm = false;
    sendShellState();
  }
  syncExamViewVisibility();
});

ipcMain.handle("return-to-exam", () => {
  focusLost = false;
  reassertKioskWindow();
  syncExamViewVisibility();
  sendShellState();
});

ipcMain.handle("unlock-server-lock", (_, password: string) => {
  const sebSession = appState.getSession();
  const hasPassword = !!(sebSession?.quitPassword && sebSession.quitPassword.length > 0);
  if (!hasPassword) {
    serverLockMessage = null;
    syncExamViewVisibility();
    sendShellState();
    return true;
  }
  if (!password) return false;
  const hash = crypto.createHash("sha256").update(password).digest("hex");
  if (hash === sebSession!.quitPassword) {
    serverLockMessage = null;
    syncExamViewVisibility();
    sendShellState();
    return true;
  }
  return false;
});

ipcMain.handle("try-quit", (_, password: string) => {
  const sebSession = appState.getSession();
  const examActive = !!getExamWebContents();

  if (!sebSession || !examActive) {
    authorizedQuitApp();
    return true;
  }

  if (pendingQuitUrlConfirm) {
    pendingQuitUrlConfirm = false;
    authorizedQuitApp();
    return true;
  }

  if (!sebSession.quitPassword || sebSession.quitPassword.length === 0) {
    if (sebSession.allowQuit) {
      authorizedQuitApp();
      return true;
    }
    return false;
  }

  if (!password || password.length === 0) return false;

  const hash = crypto.createHash("sha256").update(password).digest("hex");
  if (hash === sebSession.quitPassword) {
    authorizedQuitApp();
    return true;
  }
  return false;
});

ipcMain.handle("get-config-key", () => {
  const session = appState.getSession();
  return session ? session.configKey : null;
});

ipcMain.handle("get-browser-exam-key", () => {
  const session = appState.getSession();
  return session ? session.browserExamKey : null;
});

ipcMain.handle("get-join-url", () => initialJoinUrl);
ipcMain.handle("get-shell-state", () => buildShellState());
ipcMain.handle("shell-action", (_, action: ShellAction) => runShellAction(action));

ipcMain.handle("submit-join-exam", (_, data: JoinExamPayload): ActionResult => {
  try {
    const { startUrl, browserExamKey, quitPassword } = data;
    if (!startUrl) {
      return { success: false, error: "Start URL is required" };
    }

    const session = new SebSession();
    session.loadFromManualEntry({ startUrl, browserExamKey, quitPassword });
    appState.setSession(session);

    launchExamTarget(startUrl, isLocalExamTarget(startUrl));
    sendShellState();

    console.log("[SEB] Joined exam via manual entry. Start URL:", startUrl);
    if (browserExamKey) {
      console.log("[SEB] Browser Exam Key (manual):", browserExamKey.slice(0, 16) + "...");
    }

    return { success: true };
  } catch (err) {
    return { success: false, error: (err as Error).message };
  }
});

ipcMain.handle("import-seb-config", async (): Promise<ActionResult> => {
  try {
    return await promptForConfigImport();
  } catch (err) {
    return { success: false, error: (err as Error).message };
  }
});

app.on("second-instance", (_event, argv) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
  if (!lockdownActive) {
    const sebArg = argv.find((arg) => arg.endsWith(".seb"));
    if (sebArg) {
      loadSessionFromConfigPath(sebArg)
        .then((session) => {
          if (session.startUrl) {
            launchExamTarget(session.startUrl, isLocalExamTarget(session.startUrl));
          }
        })
        .catch((err: Error) => {
          dialog.showErrorBox("SEB Config Error", err.message);
        });
    }
  }
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  if (SHOULD_SPOOF_WINDOWS_UA) {
    app.userAgentFallback = SPOOF_UA;
  }

  let startUrl: string | null = null;
  let hasConfig = false;

  const sebArg = process.argv.find((arg) => arg.endsWith(".seb"));

  if (sebArg) {
    try {
      const sebSession = await loadSessionFromConfigPath(sebArg);
      startUrl = sebSession.startUrl;
      hasConfig = !!startUrl;
    } catch (err) {
      dialog.showErrorBox("SEB Config Error", (err as Error).message);
    }
  }

  if (hasConfig && startUrl) {
    pendingStartupTarget = {
      url: startUrl,
      isLocalFile: isLocalExamTarget(startUrl),
    };
  }

  createMainWindow();
});

app.on("will-quit", () => {
  releaseExamLockdown();
});

app.on("before-quit", (event) => {
  if (lockdownActive && !authorizedQuit) {
    event.preventDefault();
    return;
  }
  releaseExamLockdown();
  clearServerPingTimer();
  if (sebServerClient) {
    sebServerClient.disconnect().catch((err: Error) => {
      console.warn("[SEB] Failed to disconnect from SEB Server:", err.message);
    });
    sebServerClient = null;
  }
});

app.on("window-all-closed", () => {
  if (!lockdownActive || authorizedQuit) {
    app.quit();
  }
});
