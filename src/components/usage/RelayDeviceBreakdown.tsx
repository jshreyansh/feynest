import { Laptop, Server } from "lucide-react";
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
    <div className="flex flex-col gap-2" data-relay-device-breakdown="">
      {devices.map((device, i) => {
        const pctWidth = maxCost > 0 ? Math.max(0, Math.min(100, (device.cost / maxCost) * 100)) : 0;
        const isFocused =
          selectedHostIds.length === 1 && selectedHostIds[0] === device.hostId;
        const HostIcon = device.kind === "server" ? Server : Laptop;

        const content = (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <HostIcon
                  size={13}
                  strokeWidth={1.75}
                  className="shrink-0 text-[var(--text-secondary)]"
                />
                <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                  {device.hostName}
                </span>
                {device.isLocal && (
                  <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                    This Mac
                  </span>
                )}
                {device.channel === "dev" && (
                  <StatusChip tone="neutral" dot={false}>
                    DEV
                  </StatusChip>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {device.status === "live" ? (
                  <StatusChip tone="ok">Live</StatusChip>
                ) : (
                  <StatusChip tone={device.status === "cached" ? "warn" : "neutral"}>
                    {device.asOfLabel ?? "Offline"}
                  </StatusChip>
                )}
                <span className="text-[12px] font-semibold text-[var(--text-primary)] tc-mono tc-num min-w-[50px] text-right">
                  {fmtCost(device.cost)}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <div className="h-1.5 flex-1 min-w-0 rounded-full bg-[var(--surface-inset)] overflow-hidden">
                <div
                  className="h-full rounded-full transition-[width] duration-deliberate"
                  style={{
                    width: `${pctWidth}%`,
                    backgroundColor: device.isLocal
                      ? "var(--usage-primary)"
                      : "var(--usage-secondary)",
                    opacity: device.status === "live" ? 1 : 0.6,
                    animation: `usage-bar-fill 0.5s ease-out ${i * 50}ms both`,
                  }}
                />
              </div>
              <span className="text-[10px] text-[var(--text-secondary)] tc-mono tc-num shrink-0">
                {fmtTokens(device.totalTokens)}
                {!compact && ` · ${device.sessions}s · ${device.sharePct}%`}
              </span>
            </div>
          </div>
        );

        if (!onFocusHost) {
          return (
            <div
              key={device.hostId}
              className="rounded-[var(--radius-ctrl)] px-2 py-1.5"
            >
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
            className="w-full text-left rounded-[var(--radius-ctrl)] px-2 py-1.5 transition-colors duration-quick hover:bg-[var(--fill-hover)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] cursor-pointer"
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
