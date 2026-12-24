import { useCallback, useEffect, useRef, useState } from "react";
import type { ShellAction, ShellState } from "../shared/types";
import { Toolbar } from "./components/Toolbar";
import { JoinCard } from "./components/JoinCard";
import { Taskbar } from "./components/Taskbar";
import { QuitModal } from "./components/QuitModal";
import { LockOverlay } from "./components/LockOverlay";

const DEFAULT_STATE: ShellState = {
  examActive: false,
  url: "",
  title: "Safe Exam Browser",
  canGoBack: false,
  canGoForward: false,
  isLoading: false,
  joinUrl: null,
  startUrl: null,
  allowQuit: true,
  requiresQuitPassword: false,
  quitEnabled: true,
  allowReload: true,
  showReloadButton: true,
  allowBackForward: false,
  lockState: null,
};

export default function App() {
  const [shellState, setShellState] = useState<ShellState>(DEFAULT_STATE);
  const [initError, setInitError] = useState<string | null>(null);
  const [quitModalOpen, setQuitModalOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastMessage(message);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  useEffect(() => {
    void window.sebAPI.setOverlayVisible(quitModalOpen || menuOpen);
  }, [quitModalOpen, menuOpen]);

  useEffect(() => {
    const unsubscribeState = window.sebAPI.onShellState((next) => {
      setShellState(next);
      if (!next.examActive) {
        setQuitModalOpen(false);
      }
    });

    const unsubscribeToast = window.sebAPI.onToast((message) => {
      showToast(message);
    });

    const unsubscribeQuitConfirm = window.sebAPI.onRequestQuitConfirm(() => {
      setQuitModalOpen(true);
    });

    window.sebAPI
      .getShellState()
      .then((initial) => {
        setShellState(initial);
        setInitError(null);
      })
      .catch((err: Error) => {
        setInitError(`Failed to load Safe Exam Browser UI: ${err.message || "unknown error"}`);
      });

    return () => {
      unsubscribeState();
      unsubscribeToast();
      unsubscribeQuitConfirm();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [showToast]);

  const handleShellAction = useCallback(
    async (action: ShellAction) => {
      try {
        const next = await window.sebAPI.runShellAction(action);
        setShellState(next);
      } catch (err) {
        showToast(`SEB action failed: ${(err as Error).message || "unknown error"}`);
      }
    },
    [showToast],
  );

  const handleQuit = useCallback(async () => {
    if (!shellState.examActive) {
      await window.sebAPI.tryQuit("");
      return;
    }

    if (!shellState.quitEnabled) {
      showToast("Quitting is disabled by the current exam settings.");
      return;
    }

    if (shellState.requiresQuitPassword) {
      setQuitModalOpen(true);
      return;
    }

    const ok = await window.sebAPI.tryQuit("");
    if (!ok) {
      setQuitModalOpen(true);
    }
  }, [shellState, showToast]);

  return (
    <div
      className="h-screen grid grid-rows-[42px_1fr_40px] bg-[#f0f0f0]"
      data-mode={shellState.examActive ? "exam" : "join"}
    >
      <Toolbar
        examActive={shellState.examActive}
        isLoading={shellState.isLoading}
        allowReload={shellState.allowReload}
        showReloadButton={shellState.showReloadButton}
        onAction={(action) => void handleShellAction(action)}
        onQuit={() => void handleQuit()}
        onMenuOpenChange={setMenuOpen}
      />

      <main className="relative overflow-hidden bg-white">
        <div
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg, rgba(255,255,255,0.96), rgba(246,246,246,0.9)), radial-gradient(circle at top left, rgba(30,144,255,0.08), transparent 35%)",
          }}
        />

        {!shellState.examActive && (
          <JoinCard
            initialJoinUrl={shellState.joinUrl}
            externalError={initError}
            onJoin={(payload) => window.sebAPI.submitJoinExam(payload)}
            onImport={() => window.sebAPI.importSebConfig()}
          />
        )}

        {shellState.examActive && shellState.lockState && (
          <LockOverlay
            lockState={shellState.lockState}
            onReturnToExam={() => window.sebAPI.returnToExam()}
            onUnlockServerLock={(pw) => window.sebAPI.unlockServerLock(pw)}
          />
        )}
      </main>

      <Taskbar quitEnabled={shellState.quitEnabled} onQuit={() => void handleQuit()} />

      <QuitModal
        open={quitModalOpen}
        requiresPassword={shellState.requiresQuitPassword}
        onCancel={() => setQuitModalOpen(false)}
        onConfirm={(pw) => window.sebAPI.tryQuit(pw)}
      />

      {toastMessage && (
        <div className="fixed right-[18px] bottom-[56px] max-w-[320px] px-3 py-2.5 border border-[#c94d3f]/25 rounded-md bg-[#c94d3f]/10 text-[#922f24] shadow-[0_12px_30px_rgba(0,0,0,0.1)] z-50">
          {toastMessage}
        </div>
      )}
    </div>
  );
}
