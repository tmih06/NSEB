export type ShellAction = "go-home" | "go-back" | "go-forward" | "reload";

export interface ShellState {
  examActive: boolean;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  joinUrl: string | null;
  startUrl: string | null;
  allowQuit: boolean;
  requiresQuitPassword: boolean;
  quitEnabled: boolean;
}

export interface JoinExamPayload {
  startUrl: string;
  browserExamKey?: string | null;
  quitPassword?: string | null;
}

export interface ActionResult {
  success: boolean;
  error?: string;
  canceled?: boolean;
  startUrl?: string | null;
}

export interface SebServerConfiguration {
  institution: string;
  exam: string;
  clientName: string;
  clientSecret: string;
  apiDiscovery: string;
  pingInterval: number;
}

export interface SebServerInfo {
  osName: string;
  sebVersion: string;
  machineName: string;
}

export interface PluginDotEvent {
  color: string;
  durationMs: number;
}

export interface PluginCursorPosition {
  x: number;
  y: number;
}

export interface PluginRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PluginRenderOptions {
  text?: string;
  html?: string;
  position?: "cursor" | "custom";
  x?: number;
  y?: number;
  offsetX?: number;
  offsetY?: number;
  width?: number;
  height?: number;
  dismissOn?: "cursor-move" | "timeout" | "manual";
  clearMarkersOnDismiss?: boolean;
  durationMs?: number;
}

export interface SebPluginRunResult {
  showDot?: boolean;
  dotColor?: string;
  dotDurationMs?: number;
  render?: PluginRenderOptions;
}

export interface SebPluginContext {
  keybind: string;
  cursor: PluginCursorPosition | null;
  shared: Map<string, unknown>;
  captureScreenshot: (rect?: PluginRect) => Promise<Buffer>;
  renderOverlay: (options: PluginRenderOptions) => Promise<void>;
  clearOverlay: () => void;
  addMarker: (pos: PluginCursorPosition) => Promise<void>;
  clearMarkers: () => void;
  getPicturesDir: () => string;
  getDownloadsDir: () => string;
  getUserDataDir: () => string;
  log: (...args: unknown[]) => void;
}

export interface SebPlugin {
  name?: string;
  keybind: string;
  order?: number;
  showDot?: boolean;
  dotColor?: string;
  dotDurationMs?: number;
  run: (
    ctx: SebPluginContext,
  ) => Promise<SebPluginRunResult | void> | SebPluginRunResult | void;
}

export interface SebApi {
  getUrl: () => Promise<string>;
  onUrlUpdate: (cb: (url: string) => void) => () => void;
  getShellState: () => Promise<ShellState>;
  onShellState: (cb: (state: ShellState) => void) => () => void;
  onPluginDot: (cb: (event: PluginDotEvent) => void) => () => void;
  runShellAction: (action: ShellAction) => Promise<ShellState>;
  sendLog: (msg: string) => Promise<void>;
  tryQuit: (password: string) => Promise<boolean>;
  getConfigKey: () => Promise<string | null>;
  getBrowserExamKey: () => Promise<string | null>;
  submitJoinExam: (data: JoinExamPayload) => Promise<ActionResult>;
  getJoinUrl: () => Promise<string | null>;
  importSebConfig: () => Promise<ActionResult>;
}
