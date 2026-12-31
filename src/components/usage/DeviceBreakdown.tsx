import { useT } from "../../i18n/useT";
import type { DeviceUsage } from "../../types";

function fmtCost(c: number): string {
  return c >= 1 ? `$${c.toFixed(2)}` : `$${c.toFixed(3)}`;
}

interface DeviceBreakdownProps {
  devices: DeviceUsage[];
  localDeviceId: string | null;
}

export function DeviceBreakdown({ devices, localDeviceId }: DeviceBreakdownProps) {
  const t = useT();
  if (devices.length === 0) return null;

  const maxCost = Math.max(...devices.map((d) => d.cost), 0.001);

  return (
    <div className="flex flex-col gap-1.5">
      {devices.map((device) => {
        const shortId = device.deviceId.slice(0, 8);
        const isLocal = device.deviceId === localDeviceId;
        const w = maxCost > 0 ? Math.max(1, Math.min(100, (device.cost / maxCost) * 100)) : 1;

        return (
          <div
            key={device.deviceId}
            className="grid items-center gap-3 min-h-[27px] text-[12.5px] grid-cols-[minmax(140px,200px)_1fr_auto]"
          >
            <span className="flex items-center gap-2 min-w-0 truncate text-[var(--text-primary)] tc-mono">
              <i
                className="inline-block h-[7px] w-[7px] shrink-0 rounded-full"
                style={{ backgroundColor: isLocal ? "var(--status-ok)" : "var(--ink-2)" }}
                aria-hidden="true"
              />
              <span className="truncate">{shortId}</span>
              {isLocal && (
                <span className="text-[12px] text-[var(--text-muted)] font-sans">
                  {t.auth_this_device}
                </span>
              )}
            </span>
            <div className="tc-usage-bar min-w-[48px]">
              <i
                className={`tc-usage-bar-seg ${
                  isLocal ? "tc-usage-ink-solid" : "tc-usage-ink-mid"
                }`}
                style={{ width: `${w}%`, minWidth: "2px" }}
              />
            </div>
            <span className="text-[var(--text-primary)] font-medium text-right tc-num min-w-[52px]">
              {fmtCost(device.cost)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
