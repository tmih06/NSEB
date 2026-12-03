import { ipcRenderer } from "electron";

export function installCursorMoveListener(): void {
  window.addEventListener(
    "mousemove",
    (event) => {
      ipcRenderer.send("plugin-cursor-moved", {
        screenX: event.screenX,
        screenY: event.screenY,
        movementX: event.movementX,
        movementY: event.movementY,
      });
    },
    { passive: true },
  );
}

installCursorMoveListener();
