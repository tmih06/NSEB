import { useEffect, useRef, useState } from "react";
import type { LockOverlayState } from "../../shared/types";

interface LockOverlayProps {
  lockState: LockOverlayState;
  onReturnToExam: () => Promise<void>;
  onUnlockServerLock: (password: string) => Promise<boolean>;
}

export function LockOverlay({
  lockState,
  onReturnToExam,
  onUnlockServerLock,
}: LockOverlayProps) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setPassword("");
    setError(null);
    setSubmitting(false);
    if (lockState.requiresPasswordUnlock) {
      inputRef.current?.focus();
    }
  }, [lockState.kind, lockState.requiresPasswordUnlock]);

  async function handleUnlock() {
    setError(null);
    setSubmitting(true);
    try {
      const ok = await onUnlockServerLock(password);
      if (!ok) {
        setError("Invalid unlock password.");
        inputRef.current?.focus();
      }
    } catch (err) {
      setError(`Failed to unlock: ${(err as Error).message || "unknown error"}`);
    } finally {
      setSubmitting(false);
    }
  }

  const accentBorder =
    lockState.kind === "display-violation" || lockState.kind === "server-lock"
      ? "border-[#c94d3f]"
      : "border-[#d97706]";

  return (
    <section
      className="absolute inset-0 bg-[#141414]/95 grid place-items-center p-8 z-30"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="lockOverlayTitle"
    >
      <div
        className={`w-[min(540px,100%)] p-8 border-2 ${accentBorder} rounded-xl bg-white shadow-[0_20px_50px_rgba(0,0,0,0.4)]`}
      >
        <h2 id="lockOverlayTitle" className="m-0 mb-3 text-[24px] font-semibold text-[#151515]">
          {lockState.title}
        </h2>
        <p className="m-0 mb-5 text-[#444444] leading-[1.6]">{lockState.message}</p>

        {lockState.canReturnToExam && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void onReturnToExam()}
              className="min-w-[160px] h-10 px-4 border border-transparent rounded-md bg-[#1e90ff] text-white font-medium cursor-pointer transition-colors hover:bg-[#1478db]"
            >
              Return to Exam
            </button>
          </div>
        )}

        {lockState.kind === "server-lock" && (
          <div>
            {lockState.requiresPasswordUnlock && (
              <label className="block mb-4">
                <span className="block mb-[7px] text-[13px] font-semibold">Unlock Password</span>
                <input
                  ref={inputRef}
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleUnlock();
                  }}
                  autoComplete="off"
                  placeholder="Enter quit/unlock password"
                  className="w-full h-[42px] px-3 border border-[#c1c1c1] rounded-md bg-white text-[#151515] placeholder:text-[#757575] select-text focus:outline-1 focus:outline-[#1e90ff] focus:outline-offset-0"
                />
              </label>
            )}

            {error && (
              <div className="mb-4 px-3 py-2.5 border border-[#c94d3f]/25 rounded-md bg-[#c94d3f]/10 text-[#922f24]">
                {error}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleUnlock()}
                className="min-w-[160px] h-10 px-4 border border-transparent rounded-md bg-[#c94d3f] text-white font-medium cursor-pointer transition-colors hover:bg-[#b84235] disabled:opacity-55 disabled:cursor-default"
              >
                {submitting ? "Unlocking..." : "Unlock"}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
