import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type {
  JoinExamPayload,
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
  onToast: (cb: (message: string) => void) => {
    const listener = (_: IpcRendererEvent, message: string) => cb(message);
    ipcRenderer.on("shell-toast", listener);
    return () => ipcRenderer.removeListener("shell-toast", listener);
  },
  onRequestQuitConfirm: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("request-quit-confirm", listener);
    return () => ipcRenderer.removeListener("request-quit-confirm", listener);
  },
  runShellAction: (action: ShellAction) => ipcRenderer.invoke("shell-action", action),
  sendLog: (msg: string) => ipcRenderer.invoke("log", msg),
  tryQuit: (password: string) => ipcRenderer.invoke("try-quit", password),
  unlockServerLock: (password: string) => ipcRenderer.invoke("unlock-server-lock", password),
  returnToExam: () => ipcRenderer.invoke("return-to-exam"),
  setOverlayVisible: (visible: boolean) => ipcRenderer.invoke("set-overlay-visible", visible),
  getConfigKey: () => ipcRenderer.invoke("get-config-key"),
  getBrowserExamKey: () => ipcRenderer.invoke("get-browser-exam-key"),
  submitJoinExam: (data: JoinExamPayload) => ipcRenderer.invoke("submit-join-exam", data),
  getJoinUrl: () => ipcRenderer.invoke("get-join-url"),
  importSebConfig: () => ipcRenderer.invoke("import-seb-config"),
};

contextBridge.exposeInMainWorld("sebAPI", api);
