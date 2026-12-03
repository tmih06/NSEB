import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  WebContentsView,
  type Session,
  type WebContents,
} from "electron";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { SebSession } from "./session";
import { SebServerClient, type SebExamRecord, type ServerInstruction } from "./serverClient";
import * as configParser from "./configParser";
import * as appState from "./appState";
import { compositeBgra, scaleAndClampRect } from "./screenshot";
import { PluginManager } from "./pluginManager";
import { OverlayManager } from "./overlayManager";
import type {
  ActionResult,
  JoinExamPayload,
  PluginRect,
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

let mainWindow: BrowserWindow | null = null;
let examView: WebContentsView | null = null;
let sebHeadersInstalled = false;
let sebHeaderSession: Session | null = null;
let sebServerClient: SebServerClient | null = null;
let sebServerPingTimer: ReturnType<typeof setInterval> | null = null;
let initialJoinUrl: string | null = null;
let pendingStartupTarget: { url: string; isLocalFile: boolean } | null = null;
let shellLoaded = false;

// SEB-Server instruction-confirm IDs queued for the next ping.
const pendingInstructionConfirms: string[] = [];

const SEB_REQUEST_HASH = "X-SafeExamBrowser-RequestHash";
const SEB_CONFIG_KEY_HASH = "X-SafeExamBrowser-ConfigKeyHash";

// Windows client spoof on Linux: exam servers allow-list SEB by OS/version and
// read the browser UA; Linux clients get rejected.
const SHOULD_SPOOF_WINDOWS_UA = process.platform === "linux";
const SPOOF_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 SEB/3.6.0.517";
const SPOOF_OS_NAME = "Windows 10 Pro";
const SPOOF_SEB_VERSION = "3.6.0.517";
const ENCRYPTED_SEB_PREFIXES = configParser.ENCRYPTED_BLOCK_PREFIXES;
const SHELL_TOOLBAR_HEIGHT = 42;
const SHELL_TASKBAR_HEIGHT = 40;
const SHELL_MIN_CONTENT_HEIGHT = 120;

const INSTRUCTION_QUIT = "SEB_QUIT";
const INSTRUCTION_LOCK_SCREEN = "SEB_FORCE_LOCK_SCREEN";
const INSTRUCTION_NOTIFICATION_CONFIRM = "NOTIFICATION_CONFIRM";

function installSebHeaders(webContents: WebContents): void {
  if (!webContents || !webContents.session) return;
  if (sebHeadersInstalled && sebHeaderSession === webContents.session) return;

  webContents.session.webRequest.onBeforeSendHeaders(
    { urls: ["*://*/*"] },
    (details, callback) => {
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
          details.requestHeaders["Sec-CH-UA-Platform"] = '"Windows"';
        }
      }
      callback({ requestHeaders: details.requestHeaders });
    },
  );

  sebHeadersInstalled = true;
  sebHeaderSession = webContents.session;
}

function createMainWindow(): void {
  const appRoot = app.getAppPath();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: "#f0f0f0",
    fullscreen: process.env.SEB_WINDOWED !== "1",
    frame: false,
    kiosk: false,
    show: false,
    webPreferences: {
      preload: path.join(appRoot, "dist-electron/preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
    title: "Safe Exam Browser",
  });

  mainWindow.setMenuBarVisibility(false);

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

  pluginManager?.attachWebContents(mainWindow.webContents);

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
  mainWindow.on("leave-full-screen", updateExamViewBounds);
  mainWindow.on("close", () => {
    shellLoaded = false;
    overlayManager?.clear();
    overlayManager?.clearMarkers();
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

function wireExamViewEvents(webContents: WebContents): void {
  const syncState = () => sendShellState();

  pluginManager?.attachWebContents(webContents, () => {
    if (!examView) return { x: 0, y: 0 };
    const b = examView.getBounds();
    return { x: b.x, y: b.y };
  });
  webContents.on("did-start-loading", syncState);
  webContents.on("did-stop-loading", syncState);
  webContents.on("did-navigate", syncState);
  webContents.on("did-navigate-in-page", syncState);
  webContents.on("page-title-updated", syncState);
  webContents.on("render-process-gone", syncState);

  webContents.setWindowOpenHandler(({ url }) => {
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
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!mainWindow.contentView.children.includes(examView)) {
        mainWindow.contentView.addChildView(examView);
      }
      updateExamViewBounds();
    }
    return examView;
  }

  examView = new WebContentsView({
    webPreferences: {
      preload: path.join(app.getAppPath(), "dist-electron/cursorPreload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  installSebHeaders(examView.webContents);
  // setUserAgent also fixes navigator.userAgent inside the page, which the
  // header rewrite in installSebHeaders cannot reach.
  const effectiveUa = appState.getSession()?.userAgent || (SHOULD_SPOOF_WINDOWS_UA ? SPOOF_UA : null);
  if (effectiveUa) {
    examView.webContents.setUserAgent(effectiveUa);
  }
  wireExamViewEvents(examView.webContents);

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.contentView.addChildView(examView);
    updateExamViewBounds();
  }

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
  const requiresQuitPassword = examActive && hasQuitPassword;
  const quitEnabled = examActive ? allowQuit || requiresQuitPassword : true;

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
  };
}

function sendShellState(): void {
  if (!shellLoaded || !mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.webContents || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send("shell-state", buildShellState());
}

async function loadExamTarget(target: string, isLocalFile = false): Promise<void> {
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

  if (!webContents) {
    return buildShellState();
  }

  switch (action) {
    case "go-home":
      if (sebSession && sebSession.startUrl) {
        await loadExamTarget(sebSession.startUrl, isLocalExamTarget(sebSession.startUrl));
      }
      break;
    case "go-back":
      navigateBack(webContents);
      break;
    case "go-forward":
      navigateForward(webContents);
      break;
    case "reload":
      webContents.reload();
      break;
  }

  return buildShellState();
}

let pluginManager: PluginManager | null = null;
let overlayManager: OverlayManager | null = null;
const pluginSharedState = new Map<string, unknown>();

async function capturePagePng(rect?: PluginRect): Promise<Buffer> {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error("Window is not ready");
  }

  const baseImg = await mainWindow.webContents.capturePage();
  const baseSize = baseImg.getSize();
  const [contentW, contentH] = mainWindow.getContentSize();
  let fullImage = baseImg;

  if (examView && examView.webContents && !examView.webContents.isDestroyed()) {
    const viewImg = await examView.webContents.capturePage();
    const viewSize = viewImg.getSize();
    const composited = compositeBgra(
      baseImg.toBitmap(),
      baseSize,
      viewImg.toBitmap(),
      viewSize,
      { width: contentW, height: contentH },
      examView.getBounds(),
    );
    fullImage = nativeImage.createFromBitmap(composited, baseSize);
  }

  if (rect) {
    const crop = scaleAndClampRect(rect, { width: contentW, height: contentH }, baseSize);
    return fullImage.crop(crop).toPNG();
  }

  return fullImage.toPNG();
}

function initPlugins(): void {
  overlayManager = new OverlayManager(
    () => mainWindow,
    path.join(app.getAppPath(), "dist-electron/cursorPreload.js"),
  );

  const pluginDirs = process.env.SEB_PLUGINS_DIR
    ? [process.env.SEB_PLUGINS_DIR]
    : [
        path.join(app.getAppPath(), "plugins"),
        path.join(app.getPath("appData"), "Safe Exam Browser", "plugins"),
        path.join(app.getPath("userData"), "plugins"),
      ];

  pluginManager = new PluginManager({
    pluginDirs,
    createContext: (keybind, pluginName, cursor) => ({
      keybind,
      cursor,
      shared: pluginSharedState,
      captureScreenshot: capturePagePng,
      renderOverlay: async (options) => {
        if (overlayManager) {
          await overlayManager.show(options, cursor);
        }
      },
      clearOverlay: () => {
        overlayManager?.clear();
      },
      addMarker: async (pos) => {
        if (overlayManager) {
          await overlayManager.addMarker(pos);
        }
      },
      clearMarkers: () => {
        overlayManager?.clearMarkers();
      },
      getPicturesDir: () => app.getPath("pictures") || app.getPath("downloads") || os.homedir(),
      getDownloadsDir: () => app.getPath("downloads") || os.homedir(),
      getUserDataDir: () => app.getPath("userData"),
      log: (...args: unknown[]) => console.log(`[SEB:${pluginName}]`, ...args),
    }),
    onDot: (event) => {
      if (shellLoaded && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("plugin-dot", event);
      }
    },
  });

  const loaded = pluginManager.loadPlugins();
  console.log(
    `[SEB:plugins] Loaded ${loaded.length} plugin(s):`,
    loaded.map((p) => `${p.id} (${p.plugin.keybind})`).join(", ") || "none",
  );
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
      setImmediate(() => app.quit());
      break;
    case INSTRUCTION_LOCK_SCREEN:
      console.warn(
        "[SEB] SEB Server lock-screen instruction received (lock-screen UI not implemented on Linux):",
        attrs.message || "",
      );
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

ipcMain.handle("try-quit", (_, password: string) => {
  const sebSession = appState.getSession();
  const examActive = !!getExamWebContents();

  if (!sebSession || !examActive) {
    app.quit();
    return true;
  }

  if (!sebSession.quitPassword || sebSession.quitPassword.length === 0) {
    if (sebSession.allowQuit) {
      app.quit();
      return true;
    }
    return false;
  }

  if (!password || password.length === 0) return false;

  const hash = crypto.createHash("sha256").update(password).digest("hex");
  if (hash === sebSession.quitPassword) {
    app.quit();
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

app.whenReady().then(async () => {
  initPlugins();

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

app.on("before-quit", () => {
  overlayManager?.dispose();
  clearServerPingTimer();
  if (sebServerClient) {
    sebServerClient.disconnect().catch((err: Error) => {
      console.warn("[SEB] Failed to disconnect from SEB Server:", err.message);
    });
    sebServerClient = null;
  }
});

app.on("window-all-closed", () => {
  app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    const session = appState.getSession();
    if (session && session.startUrl) {
      pendingStartupTarget = {
        url: session.startUrl,
        isLocalFile: isLocalExamTarget(session.startUrl),
      };
    }
    createMainWindow();
  }
});
