export type ShellAction = "go-home" | "go-back" | "go-forward" | "reload";

export interface LockOverlayState {
  kind: "display-violation" | "focus-lost" | "server-lock";
  title: string;
  message: string;
  canReturnToExam?: boolean;
  requiresPasswordUnlock?: boolean;
}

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
  allowReload: boolean;
  showReloadButton: boolean;
  allowBackForward: boolean;
  lockState: LockOverlayState | null;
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

export interface SebApi {
  getUrl: () => Promise<string>;
  onUrlUpdate: (cb: (url: string) => void) => () => void;
  getShellState: () => Promise<ShellState>;
  onShellState: (cb: (state: ShellState) => void) => () => void;
  onToast: (cb: (message: string) => void) => () => void;
  onRequestQuitConfirm: (cb: () => void) => () => void;
  runShellAction: (action: ShellAction) => Promise<ShellState>;
  sendLog: (msg: string) => Promise<void>;
  tryQuit: (password: string) => Promise<boolean>;
  unlockServerLock: (password: string) => Promise<boolean>;
  returnToExam: () => Promise<void>;
  setOverlayVisible: (visible: boolean) => Promise<void>;
  getConfigKey: () => Promise<string | null>;
  getBrowserExamKey: () => Promise<string | null>;
  submitJoinExam: (data: JoinExamPayload) => Promise<ActionResult>;
  getJoinUrl: () => Promise<string | null>;
  importSebConfig: () => Promise<ActionResult>;
}
