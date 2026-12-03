import { useCallback, useEffect, useRef, useState } from "react";
import type { ShellAction, ShellState } from "../shared/types";
import { Toolbar } from "./components/Toolbar";
import { JoinCard } from "./components/JoinCard";
import { Taskbar } from "./components/Taskbar";
import { QuitModal } from "./components/QuitModal";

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
};

export default function App() {
  const [shellState, setShellState] = useState<ShellState>(DEFAULT_STATE);
  const [initError, setInitError] = useState<string | null>(null);
  const [quitModalOpen, setQuitModalOpen] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: "error" | "info" } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string, tone: "error" | "info" = "error") => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ message, tone });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  useEffect(() => {
    const unsubscribeState = window.sebAPI.onShellState((next) => {
      setShellState(next);
      if (!next.examActive) {
        setQuitModalOpen(false);
      }
    });

    const unsubscribeScreenshot = window.sebAPI.onScreenshotSaved((result) => {
      if (result.success && result.filePath) {
        showToast(`Screenshot saved: ${result.filePath}`, "info");
      } else {
        showToast(`Failed to save screenshot: ${result.error || "unknown error"}`, "error");
      }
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
      unsubscribeScreenshot();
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
        onAction={(action) => void handleShellAction(action)}
        onQuit={() => void handleQuit()}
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
      </main>

      <Taskbar quitEnabled={shellState.quitEnabled} onQuit={() => void handleQuit()} />

      <QuitModal
        open={quitModalOpen}
        requiresPassword={shellState.requiresQuitPassword}
        onCancel={() => setQuitModalOpen(false)}
        onConfirm={(pw) => window.sebAPI.tryQuit(pw)}
      />

      {toast && (
        <div
          className={`fixed right-[18px] bottom-[56px] max-w-[420px] break-all px-3 py-2.5 border rounded-md shadow-[0_12px_30px_rgba(0,0,0,0.1)] z-50 ${
            toast.tone === "info"
              ? "border-[#1e90ff]/35 bg-[#dff1ff] text-[#151515]"
              : "border-[#c94d3f]/25 bg-[#c94d3f]/10 text-[#922f24]"
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
