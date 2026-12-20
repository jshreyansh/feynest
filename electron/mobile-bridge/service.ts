/**
 * Feynest on the phone, switched on and off from Settings: the bridge, the
 * relay, and the Mac's key and paired phones on disk. Off until the person
 * turns it on.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatEvent } from "../../shared/chat-events";
import { pairInviteLink, type MobileAgent, type MobileStatus, type RelayConfig } from "../../shared/mobile-protocol";
import { MobileBridge, type BridgeChat, type MobileBridgeDeps, type ManagerRef } from "./bridge";
import { newMacKeyPair, type MacKeyPair } from "./device-crypto";
import { DeviceStore, type MobileState, type MobileStatePersistence } from "./device-store";
import { RelayClient, type SocketLike } from "./relay-client";
import { relayConfig } from "./relay-config";
import { newInviteToken, newRelayKey, type RelayKeyPair } from "./relay-identity";

export type { MobileStatus };

export interface SecretBox {
  available(): boolean;
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
}

interface OnDisk {
  macId: string;
  enabled: boolean;
  /** base64 of the Mac's key, sealed by the OS keychain when it can be. */
  macKey: string;
  macKeySealed: boolean;
  /** base64 of the Mac's relay key, sealed the same way. */
  relayKey?: string;
  devices: MobileState["devices"];
}

/** mobile.json in Feynest's folder, owner-only; the Mac's private key through the keychain where there is one. */
export function filePersistence(dir: string, secrets: SecretBox | null): MobileStatePersistence & { enabled(): boolean; setEnabled(on: boolean): void } {
  const file = path.join(dir, "mobile.json");
  let enabled = false;
  const read = (): OnDisk | null => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as OnDisk;
    } catch {
      return null;
    }
  };
  const write = (disk: OnDisk) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(disk, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  enabled = read()?.enabled === true;
  return {
    load() {
      const disk = read();
      if (!disk?.macId || !disk.macKey) return null;
      try {
        const json = disk.macKeySealed ? secrets?.decrypt(Buffer.from(disk.macKey, "base64")) : Buffer.from(disk.macKey, "base64").toString("utf8");
        if (!json) return null;
        const relayJson = !disk.relayKey ? null : disk.macKeySealed ? secrets?.decrypt(Buffer.from(disk.relayKey, "base64")) : Buffer.from(disk.relayKey, "base64").toString("utf8");
        const relayKey = relayJson ? (JSON.parse(relayJson) as RelayKeyPair) : { privateKey: "", publicKey: "" };
        return { macId: disk.macId, macKey: JSON.parse(json) as MacKeyPair, relayKey, devices: disk.devices ?? [] };
      } catch {
        return null;
      }
    },
    save(state) {
      const sealed = !!secrets?.available();
      const box = (value: unknown) => {
        const json = JSON.stringify(value);
        return sealed ? secrets!.encrypt(json).toString("base64") : Buffer.from(json, "utf8").toString("base64");
      };
      write({
        macId: state.macId,
        enabled,
        macKey: box(state.macKey),
        macKeySealed: sealed,
        relayKey: box(state.relayKey),
        devices: state.devices,
      });
    },
    enabled: () => enabled,
    setEnabled(on: boolean) {
      enabled = on;
      const disk = read();
      if (disk) write({ ...disk, enabled: on });
    },
  };
}

export function macName(): string {
  return os.hostname().replace(/\.local$/i, "").replace(/-/g, " ") || "Mac";
}

const AGENTS: readonly MobileAgent[] = ["claude", "codex", "opencode", "antigravity", "custom"];

/** The renderer's answer (window.__tcApi.mobileManagers), checked. */
export function managersFrom(raw: unknown): ManagerRef[] {
  if (!Array.isArray(raw)) return [];
  const out: ManagerRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    if (typeof m.terminalId !== "string" || typeof m.workdeskId !== "string") continue;
    const type = typeof m.type === "string" ? m.type : "shell";
    out.push({
      terminalId: m.terminalId,
      workdeskId: m.workdeskId,
      workdeskName: typeof m.workdeskName === "string" ? m.workdeskName : "Workdesk",
      name: typeof m.name === "string" && m.name ? m.name : "Manager",
      agent: (AGENTS as readonly string[]).includes(type) ? (type as MobileAgent) : "terminal",
      chat: m.chat === true,
    });
  }
  return out;
}

export interface MobileServiceDeps {
  dir: string;
  secrets: SecretBox | null;
  /** Defaults to relayConfig(): the built-in relay, or FEYNEST_RELAY_URL. */
  relay?: () => RelayConfig | null;
  /** For tests: how to open the relay WebSocket. */
  connect?: (url: string) => SocketLike;
  managers: () => Promise<unknown>;
  chat: BridgeChat;
  /** A photo from the phone, saved where the chat's agent can read it. */
  saveAttachment?: MobileBridgeDeps["saveAttachment"];
  /** A picture file, as the phone gets it (small JPEG). */
  readImage?: MobileBridgeDeps["readImage"];
  /** A picture in memory, made small for the phone. */
  shrinkImage?: MobileBridgeDeps["shrinkImage"];
  /** The board tasks a chat is working on. */
  tasks?: MobileBridgeDeps["tasks"];
  changed: (status: MobileStatus) => void;
  log?: (line: string) => void;
}

export class MobileService {
  private readonly persistence;
  private readonly devices: DeviceStore;
  private readonly bridge: MobileBridge;
  private readonly relay: RelayClient;
  private pairing: { code: string; expiresAt: string; link: string } | null = null;
  private refresh: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: MobileServiceDeps) {
    this.persistence = filePersistence(deps.dir, deps.secrets);
    this.devices = new DeviceStore(this.persistence, () => ({ macId: crypto.randomUUID(), macKey: newMacKeyPair(), relayKey: newRelayKey(), devices: [] }));
    this.relay = new RelayClient({
      config: deps.relay ?? (() => relayConfig()),
      key: () => this.devices.relayKey,
      onWire: (wire, from) => void this.bridge.handleWire(wire, from),
      onDevices: () => this.emit(),
      onState: () => this.emit(),
      log: deps.log,
      ...(deps.connect ? { connect: deps.connect } : {}),
    });
    this.bridge = new MobileBridge({
      devices: this.devices,
      macName,
      managers: async () => managersFrom(await deps.managers()),
      chat: deps.chat,
      ...(deps.saveAttachment ? { saveAttachment: deps.saveAttachment } : {}),
      ...(deps.readImage ? { readImage: deps.readImage } : {}),
      ...(deps.shrinkImage ? { shrinkImage: deps.shrinkImage } : {}),
      ...(deps.tasks ? { tasks: deps.tasks } : {}),
      send: (wire, opts) => this.relay.send(wire, opts),
      push: (to, alert) => this.relay.push(to, alert),
      forget: (deviceId) => this.relay.removeDevice(deviceId),
      changed: () => {
        if (!this.bridge.pairingOpen) this.pairing = null;
        this.emit();
      },
      log: deps.log,
    });
  }

  status(): MobileStatus {
    if (this.pairing && Date.parse(this.pairing.expiresAt) <= Date.now()) this.pairing = null;
    return {
      enabled: this.persistence.enabled(),
      relay: this.relay.current,
      macName: macName(),
      devices: this.devices.list().map(({ deviceId, name, pairedAt, lastSeenAt }) => ({
        deviceId,
        name,
        pairedAt,
        ...(lastSeenAt ? { lastSeenAt } : {}),
        online: this.relay.online(deviceId),
      })),
      pairing: this.pairing,
    };
  }

  private emit(): void {
    this.deps.changed(this.status());
  }

  /** On launch, and when the person turns the phone link on. */
  async resume(): Promise<void> {
    if (!this.persistence.enabled()) return;
    await this.relay.start();
    void this.bridge.refreshManagers().catch(() => {});
    this.refresh ??= setInterval(() => void this.bridge.refreshManagers().catch(() => {}), 30_000);
  }

  async setEnabled(on: boolean): Promise<MobileStatus> {
    this.persistence.setEnabled(on);
    if (on) await this.resume();
    else await this.shutdown();
    this.emit();
    return this.status();
  }

  startPairing(): MobileStatus {
    const config = (this.deps.relay ?? (() => relayConfig()))();
    if (!config) return this.status();
    const { code, expiresAt } = this.bridge.startPairing();
    const invite = newInviteToken();
    this.relay.invite(invite, Date.parse(expiresAt));
    const link = pairInviteLink({ macId: this.devices.macId, macName: macName(), code, roomId: this.devices.roomId, invite, relayUrl: config.url });
    this.pairing = { code, expiresAt, link };
    this.emit();
    return this.status();
  }

  cancelPairing(): MobileStatus {
    this.bridge.cancelPairing();
    this.pairing = null;
    this.emit();
    return this.status();
  }

  removeDevice(deviceId: string): MobileStatus {
    this.bridge.removeDevice(deviceId);
    return this.status();
  }

  onChatEvent(terminalId: string, event: ChatEvent): void {
    if (this.persistence.enabled()) this.bridge.onChatEvent(terminalId, event);
  }

  /** A browser screenshot an agent took, for its chat on the phone. */
  onScreenshot(terminalId: string, shot: { data: string; mime?: string; width?: number; height?: number }): void {
    if (this.persistence.enabled()) this.bridge.onScreenshot(terminalId, shot);
  }

  async shutdown(): Promise<void> {
    if (this.refresh) clearInterval(this.refresh);
    this.refresh = null;
    this.bridge.stop();
    this.pairing = null;
    await this.relay.stop();
  }
}
