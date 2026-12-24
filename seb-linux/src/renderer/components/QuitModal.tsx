import { useEffect, useRef, useState } from "react";

interface QuitModalProps {
  open: boolean;
  requiresPassword: boolean;
  onCancel: () => void;
  onConfirm: (password: string) => Promise<boolean>;
}

export function QuitModal({ open, requiresPassword, onCancel, onConfirm }: QuitModalProps) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) {
      setPassword("");
      setError(null);
      setSubmitting(false);
      return;
    }

    if (requiresPassword) {
      inputRef.current?.focus();
    } else {
      confirmBtnRef.current?.focus();
    }
  }, [open, requiresPassword]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onCancel();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  async function handleConfirm() {
    setError(null);
    setSubmitting(true);
    try {
      const ok = await onConfirm(password);
      if (!ok) {
        setError("The quit password is not valid for this session.");
        inputRef.current?.focus();
      }
    } catch (err) {
      setError(
        `Failed to quit Safe Exam Browser: ${(err as Error).message || "unknown error"}`,
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 bg-black/25 grid place-items-center p-6 z-40"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="w-[min(420px,100%)] p-6 border border-[#d3d3d3] rounded-xl bg-white shadow-[0_12px_30px_rgba(0,0,0,0.1)]">
        <h2 className="m-0 mb-2.5 text-[22px] font-semibold">Quit Safe Exam Browser</h2>
        <p className="m-0 mb-4 text-[#666666] leading-[1.5]">
          {requiresPassword
            ? "Enter the quit password to close the exam session."
            : "Confirm that Safe Exam Browser should be closed."}
        </p>

        {requiresPassword && (
          <label className="block mb-4">
            <span className="block mb-[7px] text-[13px] font-semibold">Quit Password</span>
            <input
              ref={inputRef}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleConfirm();
              }}
              autoComplete="off"
              placeholder="Quit password"
              className="w-full h-[42px] px-3 border border-[#c1c1c1] rounded-md bg-white text-[#151515] placeholder:text-[#757575] select-text focus:outline-1 focus:outline-[#1e90ff] focus:outline-offset-0"
            />
          </label>
        )}

        {error && (
          <div className="mt-3 px-3 py-2.5 border border-[#c94d3f]/25 rounded-md bg-[#c94d3f]/10 text-[#922f24]">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2.5 mt-6">
          <button
            type="button"
            onClick={onCancel}
            className="min-w-[150px] h-10 px-4 border border-[#d3d3d3] rounded-md bg-[#f8f8f8] cursor-pointer transition-colors hover:bg-[#dff1ff] hover:border-[#1e90ff]"
          >
            Cancel
          </button>
          <button
            ref={confirmBtnRef}
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirm()}
            className="min-w-[150px] h-10 px-4 border border-transparent rounded-md bg-[#c94d3f] text-white cursor-pointer transition-colors hover:bg-[#b84235] hover:border-[#b84235] disabled:opacity-55 disabled:cursor-default"
          >
            Quit
          </button>
        </div>
      </div>
    </div>
  );
}
