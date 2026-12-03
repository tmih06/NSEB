import { useEffect, useRef, useState } from "react";
import type { ActionResult, JoinExamPayload } from "../../shared/types";
import dockIcon from "../../assets/seb-dock.png";

interface JoinCardProps {
  initialJoinUrl: string | null;
  externalError: string | null;
  onJoin: (payload: JoinExamPayload) => Promise<ActionResult>;
  onImport: () => Promise<ActionResult>;
}

function validateJoinInput(startUrl: string, browserExamKey: string): string | null {
  if (!startUrl) {
    return "Please enter the exam / start URL.";
  }
  if (!/^https?:\/\//i.test(startUrl) && !/^file:\/\//i.test(startUrl)) {
    return "Start URL must begin with http://, https://, or file://";
  }
  if (browserExamKey && browserExamKey.length !== 64) {
    return "Browser Exam Key must be exactly 64 hex characters if provided.";
  }
  if (browserExamKey && !/^[0-9a-fA-F]{64}$/.test(browserExamKey)) {
    return "Browser Exam Key contains invalid characters. Use only 0-9 and a-f.";
  }
  return null;
}

export function JoinCard({ initialJoinUrl, externalError, onJoin, onImport }: JoinCardProps) {
  const [startUrl, setStartUrl] = useState(initialJoinUrl ?? "");
  const [browserExamKey, setBrowserExamKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const startUrlRef = useRef<HTMLInputElement | null>(null);
  const bekRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialJoinUrl && !startUrl) {
      setStartUrl(initialJoinUrl);
    }
  }, [initialJoinUrl, startUrl]);

  useEffect(() => {
    startUrlRef.current?.focus();
  }, []);

  const displayError = error ?? externalError;

  async function handleJoin() {
    if (loading) return;
    setError(null);

    const trimmedUrl = startUrl.trim();
    const trimmedKey = browserExamKey.trim();
    const validationError = validateJoinInput(trimmedUrl, trimmedKey);
    if (validationError) {
      setError(validationError);
      if (validationError.includes("Browser Exam Key")) {
        bekRef.current?.focus();
      } else {
        startUrlRef.current?.focus();
      }
      return;
    }

    setLoading(true);
    try {
      const result = await onJoin({
        startUrl: trimmedUrl,
        browserExamKey: trimmedKey || null,
        quitPassword: null,
      });
      if (!result.success) {
        setError(result.error || "Failed to start the exam.");
        setLoading(false);
      }
    } catch (err) {
      setError(`Failed to start the exam: ${(err as Error).message || "unknown error"}`);
      setLoading(false);
    }
  }

  async function handleImport() {
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      const result = await onImport();
      if (!result.success) {
        if (!result.canceled) {
          setError(result.error || "Failed to import SEB config.");
        }
        setLoading(false);
      }
    } catch (err) {
      setError(`Failed to import SEB config: ${(err as Error).message || "unknown error"}`);
      setLoading(false);
    }
  }

  return (
    <section
      className="absolute inset-0 grid place-items-center p-8 z-[1]"
      aria-labelledby="joinTitle"
    >
      <div className="w-[min(760px,100%)] p-8 max-[900px]:p-6 border border-[#d3d3d3] rounded-[14px] bg-white/[0.96] shadow-[0_12px_30px_rgba(0,0,0,0.1)]">
        <div className="flex items-center gap-5 mb-6 max-[900px]:flex-col max-[900px]:items-start">
          <img src={dockIcon} alt="" className="w-16 h-16 object-contain shrink-0" />
          <div>
            <h1 id="joinTitle" className="m-0 mb-2 text-[30px] font-semibold">
              Safe Exam Browser
            </h1>
            <p className="m-0 text-[#666666] leading-[1.5]">
              Enter the exam data provided by your institution or import an SEB configuration file.
            </p>
          </div>
        </div>

        {displayError && (
          <div className="mb-4 px-3 py-2.5 border border-[#c94d3f]/25 rounded-md bg-[#c94d3f]/10 text-[#922f24]">
            {displayError}
          </div>
        )}

        <label className="block mb-4">
          <span className="block mb-[7px] text-[13px] font-semibold">Exam / Start URL</span>
          <input
            ref={startUrlRef}
            type="text"
            value={startUrl}
            onChange={(e) => setStartUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleJoin();
            }}
            autoComplete="off"
            placeholder="https://lms.example.com/mod/quiz/view.php?id=123"
            className="w-full h-[42px] px-3 border border-[#c1c1c1] rounded-md bg-white text-[#151515] placeholder:text-[#757575] select-text focus:outline-1 focus:outline-[#1e90ff] focus:outline-offset-0"
          />
        </label>

        <label className="block mb-4">
          <span className="block mb-[7px] text-[13px] font-semibold">Browser Exam Key</span>
          <input
            ref={bekRef}
            type="text"
            value={browserExamKey}
            onChange={(e) => setBrowserExamKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleJoin();
            }}
            autoComplete="off"
            maxLength={64}
            placeholder="64-character hex string"
            className="w-full h-[42px] px-3 border border-[#c1c1c1] rounded-md bg-white text-[#151515] placeholder:text-[#757575] select-text focus:outline-1 focus:outline-[#1e90ff] focus:outline-offset-0"
          />
          <small className="block mt-1.5 text-[#666666] leading-[1.4]">
            Leave this empty if your exam organizer does not require it.
          </small>
        </label>

        <div className="flex justify-end gap-2.5 mt-6">
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleImport()}
            className="min-w-[150px] h-10 px-4 border border-[#d3d3d3] rounded-md bg-[#f8f8f8] cursor-pointer transition-colors hover:bg-[#dff1ff] hover:border-[#1e90ff] disabled:opacity-55 disabled:cursor-default"
          >
            {loading ? "Working..." : "Import .seb File"}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleJoin()}
            className="min-w-[150px] h-10 px-4 border border-transparent rounded-md bg-[#c94d3f] text-white cursor-pointer transition-colors hover:bg-[#b84235] hover:border-[#b84235] disabled:opacity-55 disabled:cursor-default"
          >
            {loading ? "Starting..." : "Start Exam"}
          </button>
        </div>
      </div>
    </section>
  );
}
