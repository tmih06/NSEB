import { useEffect, useRef, useState } from "react";
import type { ShellAction } from "../../shared/types";
import reloadIcon from "../../assets/seb-reload.png";

export interface ToolbarDotState {
  key: number;
  color: string;
  durationMs: number;
}

interface ToolbarProps {
  examActive: boolean;
  isLoading: boolean;
  pluginDot: ToolbarDotState | null;
  onAction: (action: ShellAction) => void;
  onQuit: () => void;
}

export function Toolbar({
  examActive,
  isLoading,
  pluginDot,
  onAction,
  onQuit,
}: ToolbarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (!menuOpen) return;
      if (menuWrapRef.current && !menuWrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener("click", handleOutsideClick);
    return () => document.removeEventListener("click", handleOutsideClick);
  }, [menuOpen]);

  return (
    <header className="relative h-[42px] bg-[#f0f0f0] border-b border-[#d3d3d3] px-[5px]">
      <div className="h-full flex items-center gap-1">
        <button
          type="button"
          title="Reload"
          disabled={!examActive}
          onClick={() => onAction("reload")}
          className="w-[30px] h-[30px] border border-transparent rounded inline-flex items-center justify-center cursor-pointer transition-colors enabled:hover:bg-[#dff1ff] enabled:hover:border-[#1e90ff] enabled:active:bg-[#cfeaff] disabled:cursor-default disabled:opacity-30"
        >
          <img src={reloadIcon} alt="" className="w-[18px] h-[18px] object-contain" />
        </button>

        <div className="flex-1" />

        <div className="relative" ref={menuWrapRef}>
          <button
            type="button"
            title="Menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((prev) => !prev)}
            className="relative w-[30px] h-[30px] border border-transparent rounded inline-flex flex-col gap-[3px] items-center justify-center cursor-pointer transition-colors hover:bg-[#dff1ff] hover:border-[#1e90ff] active:bg-[#cfeaff]"
          >
            <span className="w-[14px] h-[2px] rounded-full bg-[#4b4b4b]" />
            <span className="w-[14px] h-[2px] rounded-full bg-[#4b4b4b]" />
            <span className="w-[14px] h-[2px] rounded-full bg-[#4b4b4b]" />
            {pluginDot && (
              <span
                key={pluginDot.key}
                aria-hidden="true"
                className="pointer-events-none absolute top-[2px] right-[2px] w-[7px] h-[7px] rounded-full seb-screenshot-dot"
                style={{
                  backgroundColor: pluginDot.color,
                  animationDuration: `${pluginDot.durationMs}ms`,
                }}
              />
            )}
          </button>

          {menuOpen && (
            <div className="absolute top-[calc(100%+6px)] right-0 min-w-[210px] p-1.5 border border-[#d3d3d3] rounded-md bg-white shadow-[0_12px_30px_rgba(0,0,0,0.1)] z-30">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onAction("go-home");
                }}
                className="w-full px-2.5 py-[9px] border border-transparent rounded text-left cursor-pointer hover:bg-[#dff1ff] hover:border-[#1e90ff]"
              >
                Open Start Page
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onAction("reload");
                }}
                className="w-full px-2.5 py-[9px] border border-transparent rounded text-left cursor-pointer hover:bg-[#dff1ff] hover:border-[#1e90ff]"
              >
                Reload Page
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onQuit();
                }}
                className="w-full px-2.5 py-[9px] border border-transparent rounded text-left cursor-pointer hover:bg-[#dff1ff] hover:border-[#1e90ff]"
              >
                Quit Safe Exam Browser
              </button>
            </div>
          )}
        </div>
      </div>

      <div
        className={`absolute left-[5px] right-[5px] -bottom-[1px] h-[2px] overflow-hidden ${
          isLoading ? "seb-loading-active" : ""
        }`}
      />
    </header>
  );
}
