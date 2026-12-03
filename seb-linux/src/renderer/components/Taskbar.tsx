import { useEffect, useState } from "react";
import dockIcon from "../../assets/seb-dock.png";
import shutdownIcon from "../../assets/seb-shutdown.png";

interface TaskbarProps {
  quitEnabled: boolean;
  onQuit: () => void;
}

interface BatteryManagerLike extends EventTarget {
  level: number;
  charging: boolean;
}

export function Taskbar({ quitEnabled, onQuit }: TaskbarProps) {
  const [now, setNow] = useState(() => new Date());
  const [batteryLevelPct, setBatteryLevelPct] = useState<number>(86);
  const [batteryCharging, setBatteryCharging] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let batteryRef: BatteryManagerLike | null = null;
    let active = true;

    function syncBattery(battery: BatteryManagerLike) {
      if (!active) return;
      setBatteryLevelPct(Math.round(battery.level * 100));
      setBatteryCharging(battery.charging);
    }

    const nav = navigator as Navigator & {
      getBattery?: () => Promise<BatteryManagerLike>;
    };

    if (nav.getBattery) {
      nav
        .getBattery()
        .then((battery) => {
          batteryRef = battery;
          syncBattery(battery);
          const onChange = () => syncBattery(battery);
          battery.addEventListener("chargingchange", onChange);
          battery.addEventListener("levelchange", onChange);
        })
        .catch(() => {
          // Fallback to default battery indicator when Battery API is unavailable.
        });
    }

    return () => {
      active = false;
      if (batteryRef) {
        // No-op if listener reference differs; active flag guards updates.
      }
    };
  }, []);

  const maxFillWidth = 18;
  const fillWidth = Math.max(2, Math.round((batteryLevelPct / 100) * maxFillWidth));
  const batteryColor =
    batteryLevelPct > 50 ? "#388e3c" : batteryLevelPct > 20 ? "#ffc107" : "#f44336";

  const clockTime = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const clockDate = now.toLocaleDateString([], {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });

  return (
    <footer className="flex items-stretch h-[40px] border-t border-[#d3d3d3] bg-[#f0f0f0] px-0.5">
      <div className="flex items-stretch">
        <div className="inline-flex items-center justify-center px-3" title="Safe Exam Browser">
          <img src={dockIcon} alt="" className="w-7 h-7 object-contain" />
        </div>
      </div>

      <div className="flex-1" />

      <div className="flex items-stretch">
        <div
          className="h-full min-w-[44px] px-2.5 border border-transparent inline-flex items-center justify-center cursor-pointer transition-colors hover:bg-[#dff1ff] hover:border-[#1e90ff] active:bg-[#cfeaff]"
          title={batteryCharging ? "Battery charging" : "Battery"}
        >
          <svg
            viewBox="0 0 28 24"
            aria-hidden="true"
            className="w-[80px] h-[44px] fill-none stroke-current"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="2.5" y="6.5" width="20" height="11" rx="2" />
            <rect x="23.5" y="10" width="2" height="4" rx="1" />
            <rect
              x="3.5"
              y="7.5"
              width={fillWidth}
              height="9"
              rx="1"
              style={{ fill: batteryColor, stroke: "none" }}
            />
          </svg>
        </div>

        <div
          className="h-full min-w-[48px] px-2.5 border border-transparent inline-flex items-center justify-center cursor-pointer transition-colors hover:bg-[#dff1ff] hover:border-[#1e90ff] active:bg-[#cfeaff]"
          title="Keyboard layout"
        >
          <span className="text-[13px] font-extrabold text-black">ENG</span>
        </div>

        <div
          className="inline-flex flex-col items-center justify-center px-3 whitespace-nowrap leading-[1.3] min-w-[70px]"
          aria-live="off"
        >
          <div className="text-xs font-medium text-[#151515]">{clockTime}</div>
          <div className="text-[11px] text-[#666666]">{clockDate}</div>
        </div>

        <button
          type="button"
          disabled={!quitEnabled}
          onClick={onQuit}
          title="Quit Safe Exam Browser"
          className="h-full w-[46px] border border-transparent bg-[#f0f0f0] inline-flex items-center justify-center cursor-pointer transition-colors enabled:hover:bg-[#dff1ff] enabled:hover:border-[#1e90ff] enabled:active:bg-[#cfeaff] disabled:cursor-default disabled:opacity-30"
        >
          <img src={shutdownIcon} alt="" className="w-6 h-6 object-contain" />
        </button>
      </div>
    </footer>
  );
}
