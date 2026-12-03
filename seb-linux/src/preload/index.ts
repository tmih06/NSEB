import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type {
  JoinExamPayload,
  ScreenshotResult,
  SebApi,
  ShellAction,
  ShellState,
} from "../shared/types";

const api: SebApi = {
  getUrl: () => ipcRenderer.invoke("get-url"),
  onUrlUpdate: (cb: (url: string) => void) => {
    const listener = (_: IpcRendererEvent, url: string) => cb(url);
    ipcRenderer.on("url-update", listener);
    return () => ipcRenderer.removeListener("url-update", listener);
  },
  getShellState: () => ipcRenderer.invoke("get-shell-state"),
  onShellState: (cb: (state: ShellState) => void) => {
    const listener = (_: IpcRendererEvent, state: ShellState) => cb(state);
    ipcRenderer.on("shell-state", listener);
    return () => ipcRenderer.removeListener("shell-state", listener);
  },
  onScreenshotSaved: (cb: (result: ScreenshotResult) => void) => {
    const listener = (_: IpcRendererEvent, result: ScreenshotResult) => cb(result);
    ipcRenderer.on("screenshot-saved", listener);
    return () => ipcRenderer.removeListener("screenshot-saved", listener);
  },
  runShellAction: (action: ShellAction) => ipcRenderer.invoke("shell-action", action),
  sendLog: (msg: string) => ipcRenderer.invoke("log", msg),
  tryQuit: (password: string) => ipcRenderer.invoke("try-quit", password),
  getConfigKey: () => ipcRenderer.invoke("get-config-key"),
  getBrowserExamKey: () => ipcRenderer.invoke("get-browser-exam-key"),
  submitJoinExam: (data: JoinExamPayload) => ipcRenderer.invoke("submit-join-exam", data),
  getJoinUrl: () => ipcRenderer.invoke("get-join-url"),
  importSebConfig: () => ipcRenderer.invoke("import-seb-config"),
};

contextBridge.exposeInMainWorld("sebAPI", api);
