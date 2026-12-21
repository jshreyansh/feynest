import type { PairedMac } from "./macLink";

export interface DeviceEntry extends PairedMac {
  /** Optional local alias set on the phone; falls back to macName from the Mac. */
  alias?: string;
  /** Only "dev" for local dev builds; normal production builds omit this completely. */
  channel?: "dev";
  /** Whether APNs alerts are enabled for this Mac (dev builds default to false). */
  alertsEnabled: boolean;
  /** ISO timestamp when this device was paired on this phone. */
  addedAt: string;
  /** Last known online timestamp (ISO) for offline "As of HH:MM" badges. */
  lastSeenAt?: string;
}

export interface DeviceRegistry {
  schemaVersion: 1;
  activeDeviceId: string | null;
  devices: DeviceEntry[];
}

export const EMPTY_REGISTRY: DeviceRegistry = {
  schemaVersion: 1,
  activeDeviceId: null,
  devices: [],
};

/**
 * Reads either the new multi-device DeviceRegistry (schemaVersion: 1) OR a legacy
 * single-Mac PairedMac JSON from the existing Swift Keychain `pairedMac` slot,
 * migrating losslessly in-place with zero re-pairing and zero native rebuild.
 */
export function readDeviceRegistry(raw: string | null, nowIso: () => string = () => new Date().toISOString()): DeviceRegistry {
  if (!raw) return { ...EMPTY_REGISTRY, devices: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...EMPTY_REGISTRY, devices: [] };
  }
  if (!parsed || typeof parsed !== "object") return { ...EMPTY_REGISTRY, devices: [] };
  const obj = parsed as Record<string, unknown>;

  // Multi-device schema v1
  if (obj.schemaVersion === 1 && Array.isArray(obj.devices)) {
    const devices: DeviceEntry[] = [];
    const seen = new Set<string>();
    for (const item of obj.devices) {
      const entry = parseDeviceEntry(item, nowIso);
      if (entry && !seen.has(entry.macId)) {
        seen.add(entry.macId);
        devices.push(entry);
      }
    }
    const active =
      typeof obj.activeDeviceId === "string" && devices.some((d) => d.macId === obj.activeDeviceId)
        ? obj.activeDeviceId
        : (devices[0]?.macId ?? null);
    return { schemaVersion: 1, activeDeviceId: active, devices };
  }

  // Legacy single PairedMac JSON → lossless v1 migration
  const legacy = parseDeviceEntry(obj, nowIso);
  if (!legacy) return { ...EMPTY_REGISTRY, devices: [] };
  return {
    schemaVersion: 1,
    activeDeviceId: legacy.macId,
    devices: [legacy],
  };
}

export function writeDeviceRegistry(registry: DeviceRegistry): string {
  return JSON.stringify({
    schemaVersion: 1,
    activeDeviceId: registry.activeDeviceId,
    devices: registry.devices,
  } satisfies DeviceRegistry);
}

export function displayDeviceName(d: Pick<DeviceEntry, "alias" | "macName">): string {
  const cleanAlias = d.alias?.trim();
  return cleanAlias || d.macName || "Mac";
}

function parseDeviceEntry(raw: unknown, nowIso: () => string): DeviceEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (
    typeof o.macId !== "string" ||
    !o.macId ||
    typeof o.macAgreeKey !== "string" ||
    !o.macAgreeKey ||
    typeof o.roomId !== "string" ||
    !o.roomId ||
    typeof o.relayUrl !== "string" ||
    !o.relayUrl
  ) {
    return null;
  }
  const channel = o.channel === "dev" ? ("dev" as const) : undefined;
  const alertsEnabled = typeof o.alertsEnabled === "boolean" ? o.alertsEnabled : channel !== "dev";
  const alias = typeof o.alias === "string" && o.alias.trim() ? o.alias.trim().slice(0, 64) : undefined;
  const lastSeenAt = typeof o.lastSeenAt === "string" && o.lastSeenAt ? o.lastSeenAt : undefined;
  return {
    macId: o.macId,
    macName: typeof o.macName === "string" && o.macName.trim() ? o.macName.trim().slice(0, 64) : "Mac",
    macAgreeKey: o.macAgreeKey,
    roomId: o.roomId,
    relayUrl: o.relayUrl,
    ...(alias ? { alias } : {}),
    ...(channel ? { channel } : {}),
    alertsEnabled,
    addedAt: typeof o.addedAt === "string" && o.addedAt ? o.addedAt : nowIso(),
    ...(lastSeenAt ? { lastSeenAt } : {}),
  };
}
