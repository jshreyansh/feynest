/**
 * The phones paired with this Mac, and the other hosts a phone introduced to
 * it, kept on the Mac. Each has explicit grants for what it may do here.
 *
 * The Mac never trusts the relay about who a phone is: a command counts only
 * when it opens with the key this Mac shares with a phone in this list, and
 * a risky allow only with that phone's Face ID key from this list.
 */

import { cleanGrants, HOST_GRANTS, type HostCard, type HostGrant } from "../../shared/host-protocol";
import type { MacKeyPair } from "./device-crypto";
import { newRelayKey, relayIdFor, type RelayKeyPair } from "./relay-identity";

export interface PairedDevice {
  deviceId: string;
  name: string;
  /** X9.63 base64, the phone's key-agreement key. */
  agreeKey: string;
  /** X9.63 base64, the phone's signing key that needs Face ID. Empty for a host: it has none, so nothing it sends verifies. */
  faceIdKey: string;
  /** Missing on phones paired before hosts could connect. */
  kind?: "phone" | "host";
  /** For a host: its macId. */
  hostId?: string;
  /** What it may do here. Phones paired before grants get all of them, written down, on load. */
  grants?: HostGrant[];
  pairedAt: string;
  /** The highest command number seen; anything at or below is a replay. */
  lastSeq: number;
  lastSeenAt?: string;
}

/** A host this one connects to, as its phone introduced it. The way in here is its PairedDevice. */
export interface PeerHost {
  macId: string;
  name: string;
  roomId: string;
  agreeKey: string;
  relayUrl: string;
  channel?: "dev";
  /** The relay invite, until the room has let this host in. */
  invite?: string;
  introducedAt: string;
  /** The highest command number sent to it. */
  lastOutSeq: number;
  lastSeenAt?: string;
}

export interface MobileState {
  macId: string;
  macKey: MacKeyPair;
  /** The Mac's key on the relay; its hash is the Mac's room id. */
  relayKey: RelayKeyPair;
  devices: PairedDevice[];
  peers?: PeerHost[];
  /** Introductions already taken, until they expire on their own. */
  usedIntroductions?: Array<{ id: string; expiresAt: number }>;
  /** Command numbers of hosts since removed, so introducing one again can't make its old commands new. */
  retiredSeqs?: Record<string, number>;
}

const MAX_RETIRED = 64;

/** What a paired client may do. A host without a list may do nothing. */
export function grantsOf(device: Pick<PairedDevice, "grants" | "kind">): HostGrant[] {
  if (device.grants === undefined && device.kind !== "host") return [...HOST_GRANTS];
  return cleanGrants(device.grants);
}

export interface MobileStatePersistence {
  /** null means the file is absent. Unreadable or locked storage must throw. */
  load(): MobileState | null;
  save(state: MobileState): void;
}

export class DeviceStore {
  private loadedState: MobileState | null = null;
  loadError: Error | null = null;

  private get state(): MobileState {
    if (!this.loadedState) throw this.loadError ?? new Error("Mobile settings are unavailable. Retry loading them first.");
    return this.loadedState;
  }

  constructor(
    private readonly persistence: MobileStatePersistence,
    private readonly fresh: () => MobileState,
  ) {
    this.retryLoad();
  }

  /** Retry the original file after unlocking Keychain; never invent a replacement identity. */
  retryLoad(): boolean {
    if (this.loadedState) return true;
    try {
      this.load();
      this.loadError = null;
      return true;
    } catch (error) {
      this.loadedState = null;
      this.loadError = error instanceof Error ? error : new Error(String(error));
      return false;
    }
  }

  private load(): void {
    const persistence = this.persistence;
    const loaded = persistence.load();
    this.loadedState = loaded ?? this.fresh();
    // Macs set up before the relay had keys get one now.
    const missingKey = !this.state.relayKey?.privateKey || !this.state.relayKey.publicKey;
    if (missingKey) this.state.relayKey = newRelayKey();
    // Phones paired before grants could do everything, and still can: now it's written down.
    let migrated = false;
    for (const d of this.state.devices) {
      const kind = d.kind === "host" ? "host" : "phone";
      const grants = grantsOf(d);
      if (d.kind === kind && JSON.stringify(d.grants) === JSON.stringify(grants)) continue;
      d.kind = kind;
      d.grants = grants;
      migrated = true;
    }
    if (!loaded || missingKey || migrated) persistence.save(this.state);
  }

  get relayKey(): RelayKeyPair {
    return this.state.relayKey;
  }

  /** The Mac's room on the relay. */
  get roomId(): string {
    return relayIdFor(this.state.relayKey.publicKey);
  }

  get macId(): string {
    return this.state.macId;
  }

  get macKey(): MacKeyPair {
    return this.state.macKey;
  }

  list(): PairedDevice[] {
    return (this.loadedState?.devices ?? []).map((d) => ({ ...d }));
  }

  get(deviceId: string): PairedDevice | null {
    const found = this.state.devices.find((d) => d.deviceId === deviceId);
    return found ? { ...found } : null;
  }

  /** A phone pairing again replaces its old keys, and keeps the grants it was held to. */
  add(device: Omit<PairedDevice, "lastSeq">): void {
    const before = this.state.devices.find((d) => d.deviceId === device.deviceId);
    const grants = device.grants ? cleanGrants(device.grants) : before ? grantsOf(before) : grantsOf(device);
    this.state.devices = [
      ...this.state.devices.filter((d) => d.deviceId !== device.deviceId),
      { ...device, kind: device.kind ?? "phone", grants, lastSeq: 0 },
    ];
    this.persistence.save(this.state);
  }

  /** The person on this Mac, or a new introduction, changing what a client may do. */
  setGrants(deviceId: string, grants: readonly HostGrant[]): boolean {
    const device = this.state.devices.find((d) => d.deviceId === deviceId);
    if (!device) return false;
    device.grants = cleanGrants(grants);
    this.persistence.save(this.state);
    return true;
  }

  /** For a host, both ways go: what it may do here, and this host's own connection to it. */
  remove(deviceId: string): boolean {
    const device = this.state.devices.find((d) => d.deviceId === deviceId);
    const peers = this.state.peers ?? [];
    if (!device && !peers.some((p) => p.roomId === deviceId)) return false;
    if (device?.kind === "host") this.retire(device);
    this.state.devices = this.state.devices.filter((d) => d.deviceId !== deviceId);
    this.state.peers = peers.filter((p) => p.roomId !== deviceId);
    this.persistence.save(this.state);
    return true;
  }

  private retire(device: PairedDevice): void {
    const kept = Object.entries(this.state.retiredSeqs ?? {}).filter(([id]) => id !== device.deviceId);
    this.state.retiredSeqs = Object.fromEntries([...kept, [device.deviceId, device.lastSeq] as [string, number]].slice(-MAX_RETIRED));
  }

  // ── Other hosts ─────────────────────────────────────────────────

  peers(): PeerHost[] {
    return (this.loadedState?.peers ?? []).map((p) => ({ ...p }));
  }

  /** Whether this introduction was already taken. Expired ones are forgotten: their own expiry refuses them. */
  introductionUsed(id: string): boolean {
    return (this.state.usedIntroductions ?? []).some((u) => u.id === id);
  }

  /** Stores a verified introduction: the host's way in here, this host's way there, and the id as used. Returns the ids it replaced. */
  introduce(card: HostCard, grants: readonly HostGrant[], used: { id: string; expiresAt: number }, now: number): string[] {
    const at = new Date(now).toISOString();
    // The same host with a new relay key: its old identity goes.
    const replaced = this.state.devices.filter((d) => d.kind === "host" && d.hostId === card.macId && d.deviceId !== card.roomId);
    for (const d of replaced) this.retire(d);
    const gone = new Set([card.roomId, ...replaced.map((d) => d.deviceId)]);
    const before = this.state.devices.find((d) => d.deviceId === card.roomId);
    const lastOutSeq = this.state.peers?.find((p) => p.roomId === card.roomId)?.lastOutSeq ?? 0;
    this.state.devices = [
      ...this.state.devices.filter((d) => !gone.has(d.deviceId)),
      {
        deviceId: card.roomId,
        name: card.macName,
        agreeKey: card.agreeKey,
        faceIdKey: "",
        kind: "host",
        hostId: card.macId,
        grants: cleanGrants(grants),
        pairedAt: at,
        lastSeq: Math.max(before?.lastSeq ?? 0, this.state.retiredSeqs?.[card.roomId] ?? 0),
      },
    ];
    this.state.peers = [
      ...(this.state.peers ?? []).filter((p) => p.macId !== card.macId && !gone.has(p.roomId)),
      {
        macId: card.macId,
        name: card.macName,
        roomId: card.roomId,
        agreeKey: card.agreeKey,
        relayUrl: card.relayUrl,
        ...(card.channel ? { channel: card.channel } : {}),
        invite: card.invite,
        introducedAt: at,
        lastOutSeq,
      },
    ];
    this.state.usedIntroductions = [...(this.state.usedIntroductions ?? []).filter((u) => u.expiresAt > now), used];
    this.persistence.save(this.state);
    return replaced.map((d) => d.deviceId);
  }

  /** What the connection to a host learned: its name, that it's in, when it last answered. */
  notePeer(macId: string, change: { name?: string; lastSeenAt?: string; joined?: true }): void {
    const peer = this.state.peers?.find((p) => p.macId === macId);
    if (!peer) return;
    if (change.name) {
      peer.name = change.name;
      const device = this.state.devices.find((d) => d.kind === "host" && d.hostId === macId);
      if (device) device.name = change.name;
    }
    if (change.lastSeenAt) peer.lastSeenAt = change.lastSeenAt;
    if (change.joined) delete peer.invite;
    this.persistence.save(this.state);
  }

  /** The next command number for a host: always above the last, and above any from before it was last removed. */
  nextOutSeq(macId: string, now: number): number | null {
    const peer = this.state.peers?.find((p) => p.macId === macId);
    if (!peer) return null;
    peer.lastOutSeq = Math.max(peer.lastOutSeq + 1, now);
    this.persistence.save(this.state);
    return peer.lastOutSeq;
  }

  /** Takes a command number; false when it is a replay. */
  takeSeq(deviceId: string, seq: number, at: string): boolean {
    const device = this.state.devices.find((d) => d.deviceId === deviceId);
    if (!device || !Number.isSafeInteger(seq) || seq <= device.lastSeq) return false;
    device.lastSeq = seq;
    device.lastSeenAt = at;
    this.persistence.save(this.state);
    return true;
  }
}

/** For tests, and for a Mac that can't write its settings folder. */
export function memoryPersistence(initial: MobileState | null = null): MobileStatePersistence & { saved: MobileState | null } {
  const box = {
    saved: initial ? structuredClone(initial) : null,
    load() {
      return box.saved ? structuredClone(box.saved) : null;
    },
    save(state: MobileState) {
      box.saved = structuredClone(state);
    },
  };
  return box;
}
