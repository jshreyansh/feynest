import type { DeviceUsageBreakdownEntry } from "../../../shared/usage-relay";
import { StatusChip } from "../ui/parts";

function fmtCost(c: number): string {
  return c >= 1 ? `$${c.toFixed(2)}` : `$${c.toFixed(3)}`;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

interface RelayDeviceBreakdownProps {
  devices: readonly DeviceUsageBreakdownEntry[];
  selectedHostIds?: readonly string[];
  onFocusHost?: (hostId: string) => void;
  compact?: boolean;
}

export function RelayDeviceBreakdown({
  devices,
  selectedHostIds = [],
  onFocusHost,
  compact = false,
}: RelayDeviceBreakdownProps) {
  if (devices.length === 0) return null;

  const maxCost = Math.max(...devices.map((d) => d.cost), 0.001);

  return (
    <div className="flex flex-col gap-1.5" data-relay-device-breakdown="">
      {devices.map((device) => {
        const pctWidth = maxCost > 0 ? Math.max(1, Math.min(100, (device.cost / maxCost) * 100)) : 1;
        const isFocused =
          selectedHostIds.length === 1 && selectedHostIds[0] === device.hostId;
        const dotColor =
          device.status === "live"
            ? "var(--status-ok)"
            : device.status === "cached"
              ? "var(--status-warn)"
              : "var(--ink-1)";

        const content = (
          <div className="grid items-center gap-3 min-h-[27px] text-[12.5px] grid-cols-[minmax(140px,220px)_1fr_auto]">
            <span className="flex items-center gap-2 min-w-0 truncate text-[var(--text-primary)]">
              <i
                className="inline-block h-[7px] w-[7px] shrink-0 rounded-full"
                style={{ backgroundColor: dotColor }}
                aria-hidden="true"
              />
              <span className="truncate font-medium">{device.hostName}</span>
              {device.isLocal && (
                <span className="text-[12px] text-[var(--text-muted)] shrink-0">
                  This Mac
                </span>
              )}
              {device.channel === "dev" && (
                <StatusChip tone="neutral" dot={false}>
                  DEV
                </StatusChip>
              )}
              {device.status !== "live" && (
                <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                  {device.asOfLabel ?? "Offline"}
                </span>
              )}
            </span>

            <div className="tc-usage-bar min-w-[48px]">
              <i
                className={`tc-usage-bar-seg ${
                  device.isLocal ? "tc-usage-ink-solid" : "tc-usage-ink-mid"
                }`}
                style={{
                  width: `${pctWidth}%`,
                  minWidth: "2px",
                  opacity: device.status === "live" ? 1 : 0.6,
                }}
              />
            </div>

            <span className="text-right tc-num whitespace-nowrap text-[var(--text-primary)]">
              <span className="font-medium">{fmtCost(device.cost)}</span>
              <span className="ml-2 text-[var(--text-muted)]">
                {fmtTokens(device.totalTokens)}
                {!compact && ` · ${device.sessions} session${device.sessions === 1 ? "" : "s"}`}
              </span>
            </span>
          </div>
        );

        if (!onFocusHost) {
          return (
            <div key={device.hostId} className="rounded-[var(--radius-ctrl)] px-1 py-0.5">
              {content}
            </div>
          );
        }

        return (
          <button
            key={device.hostId}
            type="button"
            onClick={() => onFocusHost(device.hostId)}
            aria-pressed={isFocused}
            className="w-full text-left rounded-[var(--radius-ctrl)] px-1.5 py-0.5 transition-colors duration-quick hover:bg-[var(--fill-hover)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] cursor-pointer"
            style={{
              backgroundColor: isFocused ? "var(--fill-selected)" : undefined,
            }}
          >
            {content}
          </button>
        );
      })}
    </div>
  );
}
