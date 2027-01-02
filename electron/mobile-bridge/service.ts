import type { MobileThread } from "../../shared/mobile-protocol";
import { deriveAgentRowState, type PublishedActivity } from "../../shared/agent-activity";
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
import type { ExecutionTargetV1 } from "../../shared/execution-target";
import type { HostGrant, RemoteCommand, RemoteEvent, RemoteHost, RemoteResult } from "../../shared/host-protocol";
import { pairInviteLink, type MobileAgent, type MobileStatus as BaseMobileStatus, type MobileTerminalActivity, type RelayConfig } from "../../shared/mobile-protocol";
import { MobileBridge, type BridgeChat, type MobileBridgeDeps, type ManagerRef, type WorkdeskRef } from "./bridge";
import { newMacKeyPair, type MacKeyPair } from "./device-crypto";
import { DeviceStore, grantsOf, type MobileState, type MobileStatePersistence } from "./device-store";
import { FeynestHostClient } from "./feynest-host-client";
import { RelayClient, type SocketLike } from "./relay-client";
import { relayConfig } from "./relay-config";
import { newInviteToken, newRelayKey, type RelayKeyPair } from "./relay-identity";

/** Storage errors travel with the status rather than replacing the saved identity. */
export type MobileStatus = BaseMobileStatus & { error?: string };

export interface SecretBox {
  available(): boolean;
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
}

interface OnDisk {
  macId: string;
  enabled: boolean;
  /** Optional user-defined name for this Mac (overrides OS hostname in QR & live hello). */
  macName?: string;
  /** base64 of the Mac's key, sealed by the OS keychain when it can be. */
  macKey: string;
  macKeySealed: boolean;
  /** base64 of the Mac's relay key, sealed the same way. */
  relayKey?: string;
  devices: MobileState["devices"];
  /** Other hosts a phone introduced, and what keeps those introductions single-use. */
  peers?: MobileState["peers"];
  usedIntroductions?: MobileState["usedIntroductions"];
  retiredSeqs?: MobileState["retiredSeqs"];
}

/** mobile.json in Feynest's folder, owner-only; the Mac's private key through the keychain where there is one. */
export function filePersistence(
  dir: string,
  secrets: SecretBox | null,
): MobileStatePersistence & {
  enabled(): boolean;
  setEnabled(on: boolean): void;
  customMacName(): string | null;
  setCustomMacName(name: string | null): void;
} {
  const file = path.join(dir, "mobile.json");
  let enabled = false;
  let customName: string | null = null;
  const read = (): OnDisk | null => {
    try {
      const disk = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!disk || typeof disk !== "object" || Array.isArray(disk)) throw new Error("Invalid mobile settings");
      return disk as OnDisk;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error("Cannot read mobile.json. Check file access or restore a valid backup, then retry. Your paired devices have been kept.", { cause: error });
    }
  };
  let loaded = false;
  let wasSealed = false;
  const assertLoaded = () => {
    if (!loaded) throw new Error("Mobile settings are locked or unreadable. Unlock Keychain and retry before changing settings. Your paired devices have been kept.");
  };
  const write = (disk: OnDisk) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(disk, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return {
    load() {
      loaded = false;
      const disk = read();
      if (disk === null) {
        loaded = true;
        wasSealed = false;
        return null;
      }
      enabled = disk.enabled === true;
      customName = typeof disk.macName === "string" && disk.macName.trim() ? disk.macName.trim().slice(0, 64) : null;
      try {
        if (!disk.macId || !disk.macKey || typeof disk.macKeySealed !== "boolean" || !Array.isArray(disk.devices)) throw new Error("Invalid mobile settings");
        if (disk.macKeySealed && !secrets?.available()) throw new Error("Keychain unavailable");
        const unbox = (value: string) => JSON.parse(disk.macKeySealed
          ? secrets!.decrypt(Buffer.from(value, "base64"))
          : Buffer.from(value, "base64").toString("utf8"));
        const validKey = (key: MacKeyPair) => key && typeof key.privateKey === "string" && !!key.privateKey && typeof key.publicKey === "string" && !!key.publicKey;
        const macKey = unbox(disk.macKey) as MacKeyPair;
        const relayKey = disk.relayKey === undefined ? { privateKey: "", publicKey: "" } : unbox(disk.relayKey) as RelayKeyPair;
        if (!validKey(macKey) || (disk.relayKey !== undefined && !validKey(relayKey))) throw new Error("Invalid saved key");
        const state = { macId: disk.macId, macKey, relayKey, devices: disk.devices, peers: disk.peers ?? [], usedIntroductions: disk.usedIntroductions ?? [], retiredSeqs: disk.retiredSeqs ?? {} };
        wasSealed = disk.macKeySealed;
        loaded = true;
        return state;
      } catch (error) {
        throw new Error(disk.macKeySealed
          ? "Cannot unlock mobile.json with Keychain. Unlock your Mac and login Keychain, then retry enabling the phone link. Your paired devices have been kept; do not re-pair."
          : "Cannot read the saved keys in mobile.json. Restore a valid backup, then retry. Your paired devices have been kept.", { cause: error });
      }
    },
    save(state) {
      assertLoaded();
      const sealed = !!secrets?.available();
      if (wasSealed && !sealed) throw new Error("Keychain is unavailable. Unlock it and retry. Your paired devices have been kept.");
      const box = (value: unknown) => {
        const json = JSON.stringify(value);
        return sealed ? secrets!.encrypt(json).toString("base64") : Buffer.from(json, "utf8").toString("base64");
      };
      write({
        macId: state.macId,
        enabled,
        ...(customName ? { macName: customName } : {}),
        macKey: box(state.macKey),
        macKeySealed: sealed,
        relayKey: box(state.relayKey),
        devices: state.devices,
        ...(state.peers?.length ? { peers: state.peers } : {}),
        ...(state.usedIntroductions?.length ? { usedIntroductions: state.usedIntroductions } : {}),
        ...(state.retiredSeqs && Object.keys(state.retiredSeqs).length ? { retiredSeqs: state.retiredSeqs } : {}),
      });
      wasSealed = sealed;
    },
    enabled: () => enabled,
    setEnabled(on: boolean) {
      assertLoaded();
      const disk = read();
      if (disk) write({ ...disk, enabled: on });
      enabled = on;
    },
    customMacName: () => customName,
    setCustomMacName(name: string | null) {
      assertLoaded();
      const clean = name ? name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64) : "";
      customName = clean || null;
      const disk = read();
      if (disk) {
        const next: OnDisk = { ...disk };
        if (customName) next.macName = customName;
        else delete next.macName;
        write(next);
      }
    },
  };
}

export function macName(): string {
  return os.hostname().replace(/\.local$/i, "").replace(/-/g, " ") || "Mac";
}

const AGENTS: readonly MobileAgent[] = ["claude", "codex", "opencode", "antigravity", "custom"];
const TERMINAL_ACTIVITIES: readonly MobileTerminalActivity[] = ["working", "waiting", "done", "idle", "unknown"];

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

/** The renderer's answer (window.__tcApi.mobileWorkdesks), checked. */
/** Overlay host facts without depending on which workdesk the renderer mounted. */
export function overlayThreadActivity<T extends ManagerRef>(thread: T, activity: PublishedActivity | null): T & Pick<MobileThread, "agentState" | "stateSince"> {
  const row = deriveAgentRowState({ activity, now: Date.now() });
  const agentState: NonNullable<MobileThread["agentState"]> = row === "restarting" ? "starting" : row === "stopped" || row === "cancelled" || row === "didnt_start" ? "unknown" : row;
  const terminalActivity: MobileTerminalActivity = row === "needs_you" ? "waiting" : row === "working" || row === "background" ? "working" : row === "finished" ? "done" : row === "idle" || row === "closed" ? "idle" : "unknown";
  const since = activity?.turn.state === "ended" ? activity.turn.endedAt : activity?.turn.startedAt;
  return { ...thread, terminalActivity, ptyRunning: activity?.life === "live", ptyBusy: row === "working" || row === "background" || row === "needs_you", terminalTool: row === "working" ? activity?.tool : undefined, agentState, ...(since != null ? { stateSince: new Date(since).toISOString() } : {}) };
}

export function workdesksFrom(raw: unknown): WorkdeskRef[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkdeskRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const w = item as Record<string, unknown>;
    if (typeof w.workdeskId !== "string" || !w.workdeskId) continue;
    const name = typeof w.name === "string" && w.name ? w.name : "Workdesk";
    const managerId = typeof w.managerId === "string" && w.managerId ? w.managerId : null;
    const folders: WorkdeskRef["folders"] = [];
    if (Array.isArray(w.folders)) {
      for (const f of w.folders) {
        if (!f || typeof f !== "object") continue;
        const fr = f as Record<string, unknown>;
        if (typeof fr.folderId !== "string" || !fr.folderId || folders.some(f => f.folderId === fr.folderId)) continue;
        folders.push({
          folderId: fr.folderId,
          projectName: typeof fr.projectName === "string" && fr.projectName ? fr.projectName : "Folder",
          ...(typeof fr.worktreeName === "string" && fr.worktreeName ? { worktreeName: fr.worktreeName } : {}),
          isPrimary: fr.isPrimary === true,
        });
      }
    }
    const threads: ManagerRef[] = [];
    if (Array.isArray(w.threads)) {
      for (const t of w.threads) {
        if (!t || typeof t !== "object") continue;
        const tr = t as Record<string, unknown>;
        if (typeof tr.terminalId !== "string" || !tr.terminalId) continue;
        const type = typeof tr.type === "string" ? tr.type : "shell";
        const terminalActivity =
          typeof tr.terminalActivity === "string" && (TERMINAL_ACTIVITIES as readonly string[]).includes(tr.terminalActivity)
            ? (tr.terminalActivity as MobileTerminalActivity)
            : undefined;
        const terminalTool = typeof tr.terminalTool === "string" && tr.terminalTool.trim() ? tr.terminalTool.trim().slice(0, 60) : undefined;
        const origin = tr.origin === "agent" || tr.origin === "user" ? tr.origin : undefined;
        threads.push({
          terminalId: tr.terminalId,
          workdeskId: w.workdeskId,
          workdeskName: name,
          name: typeof tr.name === "string" && tr.name ? tr.name : "Agent",
          agent: (AGENTS as readonly string[]).includes(type) ? (type as MobileAgent) : "terminal",
          chat: tr.chat === true,
          ...(typeof tr.canChat === "boolean" ? { canChat: tr.canChat } : {}),
          ...(typeof tr.parentTerminalId === "string" && tr.parentTerminalId ? { parentTerminalId: tr.parentTerminalId } : {}),
          ...(origin ? { origin } : {}),
          ...(typeof tr.ptyRunning === "boolean" ? { ptyRunning: tr.ptyRunning } : {}),
          ...(typeof tr.ptyBusy === "boolean" ? { ptyBusy: tr.ptyBusy } : {}),
          ...(terminalActivity ? { terminalActivity } : {}),
          ...(terminalTool ? { terminalTool } : {}),
          isManager: tr.isManager === true || tr.terminalId === managerId,
          ...(typeof tr.folderId === "string" && tr.folderId ? { folderId: tr.folderId } : {}),
          ...(typeof tr.folderName === "string" && tr.folderName ? { folderName: tr.folderName } : {}),
        });
      }
    }
    out.push({
      workdeskId: w.workdeskId,
      name,
      active: w.active === true,
      managerId,
      folders,
      threads,
      noteCount: typeof w.noteCount === "number" && Number.isFinite(w.noteCount) ? Math.max(0, w.noteCount) : 0,
    });
  }
  return out;
}

export interface MobileServiceDeps {
  dir: string;
  secrets: SecretBox | null;
  /** Only "dev" for local dev builds; normal production builds omit this. */
  channel?: "dev";
  /** Defaults to relayConfig(): the built-in relay, or FEYNEST_RELAY_URL. */
  relay?: () => RelayConfig | null;
  /** For tests: how to open the relay WebSocket. */
  connect?: (url: string) => SocketLike;
  activityOf?: (id: string) => PublishedActivity | null;
  executionOf?: (id: string) => ExecutionTargetV1 | null;
  listPullIntents?: MobileBridgeDeps["listPullIntents"];
  requestPullOnWake?: MobileBridgeDeps["requestPullOnWake"];
  cancelPullOnWake?: MobileBridgeDeps["cancelPullOnWake"];
  confirmPullOnWake?: MobileBridgeDeps["confirmPullOnWake"];
  getUsage?: MobileBridgeDeps["getUsage"];
  managers: () => Promise<unknown>;
  workdesks?: () => Promise<unknown>;
  history?: MobileBridgeDeps["history"];
  spawnAgent?: MobileBridgeDeps["spawnAgent"];
  spawnCloudAgent?: MobileBridgeDeps["spawnCloudAgent"];
  startChat?: MobileBridgeDeps["startChat"];
  configureChat?: MobileBridgeDeps["configureChat"];
  assignManager?: MobileBridgeDeps["assignManager"];
  removeManager?: MobileBridgeDeps["removeManager"];
  workdeskTasks?: MobileBridgeDeps["workdeskTasks"];
  taskDetail?: MobileBridgeDeps["taskDetail"];
  workdeskArtifacts?: MobileBridgeDeps["workdeskArtifacts"];
  artifactPreview?: MobileBridgeDeps["artifactPreview"];
  workdeskNotes?: MobileBridgeDeps["workdeskNotes"];
  taskAsks?: MobileBridgeDeps["taskAsks"];
  answerTaskRequest?: MobileBridgeDeps["answerTaskRequest"];
  createTask?: MobileBridgeDeps["createTask"];
  startTask?: MobileBridgeDeps["startTask"];
  replyTask?: MobileBridgeDeps["replyTask"];
  completeTask?: MobileBridgeDeps["completeTask"];
  resolveThenClause?: MobileBridgeDeps["resolveThenClause"];
  workdeskLinks?: MobileBridgeDeps["workdeskLinks"];
  createWorkdeskLink?: MobileBridgeDeps["createWorkdeskLink"];
  updateWorkdeskLink?: MobileBridgeDeps["updateWorkdeskLink"];
  removeWorkdeskLink?: MobileBridgeDeps["removeWorkdeskLink"];
  sendToLinkedWorkdesk?: MobileBridgeDeps["sendToLinkedWorkdesk"];
  resolveAsleepLinkMessage?: MobileBridgeDeps["resolveAsleepLinkMessage"];
  workdeskSchedules?: MobileBridgeDeps["workdeskSchedules"];
  scheduleDetail?: MobileBridgeDeps["scheduleDetail"];
  scheduleLog?: MobileBridgeDeps["scheduleLog"];
  runScheduleNow?: MobileBridgeDeps["runScheduleNow"];
  toggleSchedule?: MobileBridgeDeps["toggleSchedule"];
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
  /** Other hosts this one is introduced to, and what they say, for the window. */
  remoteHostsChanged?: (hosts: RemoteHost[]) => void;
  remoteEvent?: (hostId: string, event: RemoteEvent) => void;
  /** Another host was removed, here, there or from a phone. */
  remoteHostRemoved?: (hostId: string) => void;
  log?: (line: string) => void;
}

export class MobileService {
  private readonly persistence;
  private readonly devices: DeviceStore;
  private readonly bridge: MobileBridge;
  private readonly relay: RelayClient;
  private readonly remote: FeynestHostClient;
  private pairing: { code: string; expiresAt: string; link: string; invite: string; relayUrl: string } | null = null;
  private refresh: ReturnType<typeof setInterval> | null = null;
  private workdeskSyncTimer: ReturnType<typeof setTimeout> | null = null;

  private activityRefresh: ReturnType<typeof setTimeout> | null = null;
  activityChanged(): void {
    if (!this.persistence.enabled() || this.activityRefresh) return;
    this.activityRefresh = setTimeout(() => {
      this.activityRefresh = null;
      void this.bridge.refreshManagers().catch(error => console.warn("[mobile] activity refresh failed", error));
    }, 100);
    this.activityRefresh.unref?.();
  }

  constructor(private readonly deps: MobileServiceDeps) {
    this.persistence = filePersistence(deps.dir, deps.secrets);
    this.devices = new DeviceStore(this.persistence, () => ({ macId: crypto.randomUUID(), macKey: newMacKeyPair(), relayKey: newRelayKey(), devices: [] }));
    const resolvedMacName = () => this.persistence.customMacName() || macName();
    this.relay = new RelayClient({
      config: deps.relay ?? (() => relayConfig()),
      key: () => this.devices.relayKey,
      onWire: (wire, from) => void this.bridge.handleWire(wire, from),
      onDevices: () => this.emit(),
      onDeviceRemoved: (deviceId) => {
        this.bridge.removeDevice(deviceId);
      },
      onState: (state) => {
        this.emit();
        if (state === "live" && this.persistence.enabled() && this.devices.list().length > 0) {
          void this.bridge.broadcastWorkdesks().catch(() => {});
        }
      },
      log: deps.log,
      ...(deps.connect ? { connect: deps.connect } : {}),
    });
    this.bridge = new MobileBridge({
      history: deps.history,
      devices: this.devices,
      macName: resolvedMacName,
      channel: () => deps.channel,
      managers: async () => managersFrom(await deps.managers()).map(t => overlayThreadActivity(t, deps.activityOf?.(t.terminalId) ?? null)),
      ...(deps.workdesks ? { workdesks: async () => workdesksFrom(await deps.workdesks!()).map(w => ({ ...w, threads: w.threads.map(t => overlayThreadActivity(t, deps.activityOf?.(t.terminalId) ?? null)) })) } : {}),
      ...(deps.spawnAgent ? { spawnAgent: deps.spawnAgent } : {}),
      ...(deps.spawnCloudAgent ? { spawnCloudAgent: deps.spawnCloudAgent } : {}),
      ...(deps.startChat ? { startChat: deps.startChat } : {}),
      ...(deps.configureChat ? { configureChat: deps.configureChat } : {}),
      ...(deps.assignManager ? { assignManager: deps.assignManager } : {}),
      ...(deps.removeManager ? { removeManager: deps.removeManager } : {}),
      ...(deps.workdeskTasks ? { workdeskTasks: deps.workdeskTasks } : {}),
      ...(deps.taskDetail ? { taskDetail: deps.taskDetail } : {}),
      ...(deps.workdeskArtifacts ? { workdeskArtifacts: deps.workdeskArtifacts } : {}),
      ...(deps.artifactPreview ? { artifactPreview: deps.artifactPreview } : {}),
      ...(deps.workdeskNotes ? { workdeskNotes: deps.workdeskNotes } : {}),
      ...(deps.taskAsks ? { taskAsks: deps.taskAsks } : {}),
      ...(deps.answerTaskRequest ? { answerTaskRequest: deps.answerTaskRequest } : {}),
      ...(deps.createTask ? { createTask: deps.createTask } : {}),
      ...(deps.startTask ? { startTask: deps.startTask } : {}),
      ...(deps.replyTask ? { replyTask: deps.replyTask } : {}),
      ...(deps.completeTask ? { completeTask: deps.completeTask } : {}),
      ...(deps.resolveThenClause ? { resolveThenClause: deps.resolveThenClause } : {}),
      ...(deps.workdeskLinks ? { workdeskLinks: deps.workdeskLinks } : {}),
      ...(deps.createWorkdeskLink ? { createWorkdeskLink: deps.createWorkdeskLink } : {}),
      ...(deps.updateWorkdeskLink ? { updateWorkdeskLink: deps.updateWorkdeskLink } : {}),
      ...(deps.removeWorkdeskLink ? { removeWorkdeskLink: deps.removeWorkdeskLink } : {}),
      ...(deps.sendToLinkedWorkdesk ? { sendToLinkedWorkdesk: deps.sendToLinkedWorkdesk } : {}),
      ...(deps.resolveAsleepLinkMessage ? { resolveAsleepLinkMessage: deps.resolveAsleepLinkMessage } : {}),
      ...(deps.workdeskSchedules ? { workdeskSchedules: deps.workdeskSchedules } : {}),
      ...(deps.scheduleDetail ? { scheduleDetail: deps.scheduleDetail } : {}),
      ...(deps.scheduleLog ? { scheduleLog: deps.scheduleLog } : {}),
      ...(deps.runScheduleNow ? { runScheduleNow: deps.runScheduleNow } : {}),
      ...(deps.toggleSchedule ? { toggleSchedule: deps.toggleSchedule } : {}),
      chat: deps.chat,
      ...(deps.saveAttachment ? { saveAttachment: deps.saveAttachment } : {}),
      ...(deps.readImage ? { readImage: deps.readImage } : {}),
      ...(deps.shrinkImage ? { shrinkImage: deps.shrinkImage } : {}),
      ...(deps.tasks ? { tasks: deps.tasks } : {}),
      ...(deps.executionOf ? { executionOf: deps.executionOf } : {}),
      ...(deps.listPullIntents ? { listPullIntents: deps.listPullIntents } : {}),
      ...(deps.requestPullOnWake ? { requestPullOnWake: deps.requestPullOnWake } : {}),
      ...(deps.cancelPullOnWake ? { cancelPullOnWake: deps.cancelPullOnWake } : {}),
      ...(deps.confirmPullOnWake ? { confirmPullOnWake: deps.confirmPullOnWake } : {}),
      ...(deps.getUsage ? { getUsage: deps.getUsage } : {}),
      send: (wire, opts) => this.relay.send(wire, opts),
      push: (to, alert, meta) => this.relay.push(to, alert, meta),
      forget: (deviceId) => this.relay.removeDevice(deviceId),
      relayUrl: () => this.config()?.url ?? null,
      newInvite: (expiresAt) => {
        const token = newInviteToken();
        this.relay.invite(token, expiresAt);
        return token;
      },
      online: (deviceId) => this.relay.online(deviceId),
      peersChanged: () => this.remote.sync(),
      peerRemoved: (hostId) => deps.remoteHostRemoved?.(hostId),
      changed: () => {
        if (!this.bridge.pairingOpen) this.pairing = null;
        this.emit();
      },
      log: deps.log,
    });
    this.remote = new FeynestHostClient({
      devices: this.devices,
      name: resolvedMacName,
      changed: (hosts) => deps.remoteHostsChanged?.(hosts),
      event: (hostId, event) => deps.remoteEvent?.(hostId, event),
      revoked: (hostId) => this.dropPeer(hostId),
      log: deps.log,
      ...(deps.connect ? { connect: deps.connect } : {}),
    });
  }

  private config(): RelayConfig | null {
    return (this.deps.relay ?? (() => relayConfig()))();
  }

  /** Both ways at once: its access here, and this host's connection to it. */
  private dropPeer(hostId: string): void {
    const peer = this.devices.peers().find((p) => p.macId === hostId);
    const device = this.devices.list().find((d) => d.kind === "host" && d.hostId === hostId);
    const id = device?.deviceId ?? peer?.roomId;
    if (id) this.bridge.removeDevice(id);
  }

  remoteHosts(): RemoteHost[] {
    return this.remote.hosts();
  }

  remoteCommand(hostId: string, cmd: RemoteCommand): Promise<RemoteResult> {
    return this.remote.command(hostId, cmd);
  }

  removePeer(hostId: string): MobileStatus {
    this.dropPeer(hostId);
    return this.status();
  }

  setGrants(deviceId: string, grants: readonly HostGrant[]): MobileStatus {
    this.bridge.setGrants(deviceId, grants);
    return this.status();
  }

  private resolvedMacName(): string {
    return this.persistence.customMacName() || macName();
  }

  get roomId(): string {
    return this.devices.roomId;
  }

  /** This Mac's P-256 key, which is also its identity to the Feynest account. Read only. */
  get deviceKey(): RelayKeyPair {
    return this.devices.relayKey;
  }

  get macId(): string {
    return this.devices.macId;
  }

  status(): MobileStatus {
    if (this.pairing && Date.parse(this.pairing.expiresAt) <= Date.now()) this.pairing = null;
    return {
      enabled: this.persistence.enabled(),
      relay: this.devices.loadError ? "error" : this.relay.current,
      ...(this.devices.loadError ? { error: this.devices.loadError.message } : {}),
      macName: this.resolvedMacName(),
      devices: this.devices.list().map(({ deviceId, name, pairedAt, lastSeenAt, kind, grants }) => ({
        deviceId,
        name,
        kind: kind ?? "phone",
        grants: grantsOf({ kind, grants }),
        pairedAt,
        ...(lastSeenAt ? { lastSeenAt } : {}),
        online: this.relay.online(deviceId),
      })),
      pairing: this.pairing ? { code: this.pairing.code, expiresAt: this.pairing.expiresAt, link: this.pairing.link } : null,
    };
  }

  setMacName(name: string): MobileStatus {
    this.persistence.setCustomMacName(name);
    if (this.pairing) {
      this.pairing = {
        ...this.pairing,
        link: pairInviteLink({
          macId: this.devices.macId,
          macName: this.resolvedMacName(),
          code: this.pairing.code,
          roomId: this.devices.roomId,
          invite: this.pairing.invite,
          relayUrl: this.pairing.relayUrl,
          ...(this.deps.channel === "dev" ? { channel: "dev" } : {}),
        }),
      };
    }
    this.bridge.broadcastHello();
    this.emit();
    return this.status();
  }

  private emit(): void {
    this.deps.changed(this.status());
  }

  /** On launch, and when the person turns the phone link on. */
  async resume(): Promise<void> {
    if (!this.devices.retryLoad()) {
      this.deps.log?.(this.devices.loadError!.message);
      this.emit();
      return;
    }
    if (!this.persistence.enabled()) return;
    // Hydrate snapshot-backed manager/workdesk state immediately without waiting
    // for mainWindow to mount, so early chat/approval events and phone commands
    // work seamlessly on windowless startup and restart.
    await Promise.all([
      this.relay.start(),
      this.bridge.refreshManagers().catch(() => {}),
    ]);
    this.remote.start();
    this.refresh ??= setInterval(() => void this.bridge.refreshManagers().catch(() => {}), 30_000);
    this.refresh.unref?.();
  }

  async setEnabled(on: boolean): Promise<MobileStatus> {
    if (!this.devices.retryLoad()) {
      this.emit();
      return this.status();
    }
    this.persistence.setEnabled(on);
    if (on) await this.resume();
    else await this.shutdown();
    this.emit();
    return this.status();
  }

  startPairing(): MobileStatus {
    if (this.devices.loadError) return this.status();
    const config = this.config();
    if (!config) return this.status();
    const { code, expiresAt } = this.bridge.startPairing();
    const invite = newInviteToken();
    this.relay.invite(invite, Date.parse(expiresAt));
    const link = pairInviteLink({
      macId: this.devices.macId,
      macName: this.resolvedMacName(),
      code,
      roomId: this.devices.roomId,
      invite,
      relayUrl: config.url,
      ...(this.deps.channel === "dev" ? { channel: "dev" } : {}),
    });
    this.pairing = { code, expiresAt, link, invite, relayUrl: config.url };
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

  /** A board task changed on the Mac (new ask_user/ask_approval, answer, progress). */
  onTaskChanged(workdeskId: string, taskId: string, opts?: { notifyNewAsk?: boolean }): void {
    if (this.persistence.enabled()) this.bridge.onTaskChanged(workdeskId, taskId, opts);
  }

  /** Linked workdesks or cross-workdesk messages changed on the Mac. */
  onWorkdeskLinksChanged(workdeskId?: string): void {
    if (this.persistence.enabled()) this.bridge.onWorkdeskLinksChanged(workdeskId);
  }

  /** Schedules or schedule runs changed on the Mac. */
  onSchedulesChanged(workdeskId?: string, scheduleId?: string): void {
    if (this.persistence.enabled()) this.bridge.onSchedulesChanged(workdeskId, scheduleId);
  }

  /** Pull-on-wake queue changed on the Mac: push updated intents to paired phones. */
  onPullIntentsChanged(): void {
    if (this.persistence.enabled()) this.bridge.onPullIntentsChanged();
  }

  /** Cloud state changed in a way that affects the return summary: push away_summary to paired phones. */
  onAwaySummaryChanged(): void {
    if (this.persistence.enabled()) this.bridge.onAwaySummaryChanged();
  }

  /** Terminals, spawned workers, or manager seat changed on the Mac: push fresh workdesks to phones. */
  onWorkdesksChanged(): void {
    if (!this.persistence.enabled()) return;
    if (this.workdeskSyncTimer) clearTimeout(this.workdeskSyncTimer);
    this.workdeskSyncTimer = setTimeout(() => {
      this.workdeskSyncTimer = null;
      void this.bridge.broadcastWorkdesks().catch(() => {});
    }, 220);
  }

  /**
   * Notifies the mobile bridge when the desktop BrowserWindow opens or is
   * disposed/closed. Immediately triggers a snapshot-backed sync so paired
   * phones stay up to date instead of seeing a drop or empty state.
   */
  async notifyWindowStateChanged(_open: boolean): Promise<void> {
    if (!this.persistence.enabled()) return;
    if (this.workdeskSyncTimer) {
      clearTimeout(this.workdeskSyncTimer);
      this.workdeskSyncTimer = null;
    }
    try {
      if (this.devices.list().length > 0) {
        await this.bridge.broadcastWorkdesks();
      } else {
        await this.bridge.refreshManagers();
      }
    } catch (error) {
      this.deps.log?.(`[mobile] window state sync failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Gracefully flushes pending chat/workdesk/activity state before closing the
   * relay socket cleanly during app quit. Always bounded (<= 500 ms) so quit
   * never hangs even if a callback or socket stalls.
   */
  async prepareForShutdown(
    mode: "keep_agents" | "stop_all",
    opts?: { timeoutMs?: number },
  ): Promise<void> {
    const timeoutMs = Math.max(0, Math.min(500, opts?.timeoutMs ?? 400));
    if (this.activityRefresh) {
      clearTimeout(this.activityRefresh);
      this.activityRefresh = null;
    }
    if (this.workdeskSyncTimer) {
      clearTimeout(this.workdeskSyncTimer);
      this.workdeskSyncTimer = null;
    }
    if (this.persistence.enabled()) {
      try {
        this.bridge.flush();
      } catch {
        // Never block quit on flush errors.
      }
      if (mode === "keep_agents" && this.relay.current === "live" && this.devices.list().length > 0) {
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          await Promise.race([
            this.bridge.broadcastWorkdesks().catch(() => {}),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, timeoutMs);
              timer.unref?.();
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
    }
    await this.shutdown();
  }

  async shutdown(): Promise<void> {
    if (this.activityRefresh) clearTimeout(this.activityRefresh);
    this.activityRefresh = null;
    if (this.refresh) clearInterval(this.refresh);
    this.refresh = null;
    if (this.workdeskSyncTimer) clearTimeout(this.workdeskSyncTimer);
    this.workdeskSyncTimer = null;
    this.bridge.stop();
    this.remote.stop();
    this.pairing = null;
    await this.relay.stop();
  }
}
