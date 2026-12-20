/**
 * The phones paired with this Mac, kept on the Mac.
 *
 * The Mac never trusts the relay about who a phone is: a command counts only
 * when it opens with the key this Mac shares with a phone in this list, and
 * a risky allow only with that phone's Face ID key from this list.
 */

import type { MacKeyPair } from "./device-crypto";
import { newRelayKey, relayIdFor, type RelayKeyPair } from "./relay-identity";

export interface PairedDevice {
  deviceId: string;
  name: string;
  /** X9.63 base64, the phone's key-agreement key. */
  agreeKey: string;
  /** X9.63 base64, the phone's signing key that needs Face ID. */
  faceIdKey: string;
  pairedAt: string;
  /** The highest command number seen; anything at or below is a replay. */
  lastSeq: number;
  lastSeenAt?: string;
}

export interface MobileState {
  macId: string;
  macKey: MacKeyPair;
  /** The Mac's key on the relay; its hash is the Mac's room id. */
  relayKey: RelayKeyPair;
  devices: PairedDevice[];
}

export interface MobileStatePersistence {
  load(): MobileState | null;
  save(state: MobileState): void;
}

export class DeviceStore {
  private state: MobileState;

  constructor(
    private readonly persistence: MobileStatePersistence,
    fresh: () => MobileState,
  ) {
    const loaded = persistence.load();
    this.state = loaded ?? fresh();
    // Macs set up before the relay had keys get one now.
    const missingKey = !this.state.relayKey?.privateKey || !this.state.relayKey.publicKey;
    if (missingKey) this.state.relayKey = newRelayKey();
    if (!loaded || missingKey) persistence.save(this.state);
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
    return this.state.devices.map((d) => ({ ...d }));
  }

  get(deviceId: string): PairedDevice | null {
    const found = this.state.devices.find((d) => d.deviceId === deviceId);
    return found ? { ...found } : null;
  }

  /** A phone pairing again replaces its old keys. */
  add(device: Omit<PairedDevice, "lastSeq">): void {
    this.state.devices = [...this.state.devices.filter((d) => d.deviceId !== device.deviceId), { ...device, lastSeq: 0 }];
    this.persistence.save(this.state);
  }

  remove(deviceId: string): boolean {
    const before = this.state.devices.length;
    this.state.devices = this.state.devices.filter((d) => d.deviceId !== deviceId);
    if (this.state.devices.length === before) return false;
    this.persistence.save(this.state);
    return true;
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
