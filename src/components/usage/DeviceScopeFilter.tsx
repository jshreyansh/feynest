import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Laptop, Server } from "lucide-react";
import {
  formatAsOfLabel,
  formatUsageDeviceScopeLabel,
  type MergedDeviceUsageV1,
} from "../../../shared/usage-relay";
import type { MultiDeviceUsageHost } from "../../stores/usageStore";
import { useDismissLayer } from "../ui/dismissStack";
import { Button, Checkbox, StatusChip } from "../ui/parts";

interface DeviceScopeFilterProps {
  devices: readonly MultiDeviceUsageHost[];
  selectedHostIds: readonly string[];
  merged?: MergedDeviceUsageV1 | null;
  onToggleHost: (hostId: string) => void;
  onSelectAll: () => void;
  onSelectOnlyLocal: () => void;
  compact?: boolean;
}

export function DeviceScopeFilter({
  devices,
  selectedHostIds,
  merged,
  onToggleHost,
  onSelectAll,
  onSelectOnlyLocal,
  compact = false,
}: DeviceScopeFilterProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; minWidth: number } | null>(null);

  const close = useCallback(() => setOpen(false), []);

  useDismissLayer({
    open,
    onDismiss: close,
    containerRef: menuRef,
    triggerRef,
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
  });

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const width = Math.max(264, rect.width);
    const margin = 8;
    const clampedLeft = Math.max(
      margin,
      Math.min(rect.left, window.innerWidth - width - margin),
    );
    const estimatedHeight = Math.min(340, 96 + devices.length * 46);
    const spaceBelow = window.innerHeight - rect.bottom;
    const top =
      spaceBelow < estimatedHeight && rect.top > estimatedHeight
        ? Math.max(margin, rect.top - estimatedHeight - 4)
        : rect.bottom + 4;
    setPos({ top, left: clampedLeft, minWidth: width });
  }, [open, devices.length]);

  const effectiveDevices: readonly MultiDeviceUsageHost[] =
    devices.length > 0
      ? devices
      : merged?.devices.map((d) => ({
          hostId: d.hostId,
          hostName: d.hostName,
          channel: d.channel,
          kind: d.kind,
          isLocal: d.isLocal,
          online: d.online,
          lastSeenAt: d.capturedAt ?? undefined,
          hasCachedSnapshot: d.capturedAt !== null,
        })) ?? [];

  if (effectiveDevices.length === 0) return null;

  const isAllSelected =
    selectedHostIds.length === 0 || selectedHostIds.length >= effectiveDevices.length;
  const label = formatUsageDeviceScopeLabel(effectiveDevices, selectedHostIds);
  const hasOfflineCached = effectiveDevices.some((d) => !d.online && d.hasCachedSnapshot);

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        size="sm"
        tone="neutral"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Device scope: ${label}`}
        onClick={() => setOpen((v) => !v)}
        className={compact ? "max-w-[168px]" : "max-w-[240px]"}
      >
        <Laptop size={13} strokeWidth={1.75} className="shrink-0 text-[var(--text-secondary)]" />
        <span className="truncate">{label}</span>
        {hasOfflineCached && (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warn)]"
            aria-hidden="true"
          />
        )}
        <ChevronDown
          size={12}
          strokeWidth={1.75}
          className="shrink-0 text-[var(--text-muted)] transition-transform duration-quick"
          style={{ transform: open ? "rotate(180deg)" : undefined }}
        />
      </Button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            role="dialog"
            aria-label="Filter usage by device"
            className="fixed z-[var(--z-menu)] rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider-strong)] bg-[var(--surface-card)] shadow-[var(--shadow-elev-2)] p-2.5 text-[var(--text-primary)]"
            style={{
              top: pos.top,
              left: pos.left,
              width: pos.minWidth,
              maxWidth: "min(320px, calc(100vw - 16px))",
            }}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--divider)]">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                Devices
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  tone={isAllSelected ? "primary" : "quiet"}
                  onClick={() => {
                    onSelectAll();
                  }}
                >
                  All
                </Button>
                {effectiveDevices.some((d) => d.isLocal) && effectiveDevices.length > 1 && (
                  <Button
                    type="button"
                    size="sm"
                    tone="quiet"
                    onClick={() => {
                      onSelectOnlyLocal();
                    }}
                  >
                    This Mac
                  </Button>
                )}
              </div>
            </div>

            <div className="mt-2 flex max-h-[260px] flex-col gap-1 overflow-y-auto">
              {effectiveDevices.map((dev) => {
                const checked = isAllSelected || selectedHostIds.includes(dev.hostId);
                const mergedEntry = merged?.devices.find((m) => m.hostId === dev.hostId);
                // Awake, but without numbers for these dates isn't live.
                const live = dev.online && (!mergedEntry || mergedEntry.status === "live");
                const statusText = live
                  ? "Live"
                  : mergedEntry?.asOfLabel ??
                    formatAsOfLabel(dev.lastSeenAt) ??
                    "Offline";
                const HostIcon = dev.kind === "server" ? Server : Laptop;

                return (
                  <div
                    key={dev.hostId}
                    className="rounded-[var(--radius-ctrl)] px-1.5 py-1 hover:bg-[var(--fill-hover)] transition-colors duration-quick"
                  >
                    <Checkbox
                      checked={checked}
                      onChange={() => onToggleHost(dev.hostId)}
                      label={
                        <span className="flex items-center gap-1.5 min-w-0">
                          <HostIcon
                            size={12}
                            strokeWidth={1.75}
                            className="shrink-0 text-[var(--text-secondary)]"
                          />
                          <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                            {dev.hostName}
                          </span>
                          {dev.isLocal && (
                            <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                              This Mac
                            </span>
                          )}
                          {dev.channel === "dev" && (
                            <StatusChip tone="neutral" dot={false}>
                              DEV
                            </StatusChip>
                          )}
                        </span>
                      }
                      description={
                        <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                          <span
                            className="h-1.5 w-1.5 rounded-full shrink-0"
                            style={{
                              backgroundColor: live
                                ? "var(--status-ok)"
                                : (mergedEntry ? mergedEntry.status === "cached" : dev.hasCachedSnapshot)
                                  ? "var(--status-warn)"
                                  : "var(--text-muted)",
                            }}
                            aria-hidden="true"
                          />
                          <span>{statusText}</span>
                        </span>
                      }
                    />
                  </div>
                );
              })}
            </div>

            <div className="mt-2 border-t border-[var(--divider)] pt-2 text-[11px] text-[var(--text-muted)]">
              Synced end-to-end over Feynest relay. Offline Macs show last read-only snapshot.
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
