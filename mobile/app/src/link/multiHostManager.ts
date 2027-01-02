import type { CloudVendor } from "../../../../shared/execution-target";
import {
  mergeDeviceUsageSnapshots,
  normalizeUsageRelayRange,
  snapshotForRange,
  standingUsage,
  type DeviceUsageSource,
  type MergedDeviceUsageV1,
  type UsageRelayPeriod,
  type UsageRelayRangeV1,
  usageRangeCacheKey,
} from "../../../../shared/usage-relay";
import { usageSnapshots } from "./usageCache";
import type { ChatReactionEmoji } from "../../../../shared/chat-reactions";
import type {
  MobileApprovalAsk,
  MobileArtifactSummary,
  MobileAsk,
  MobileLinkCanSend,
  MobileLinkWhenAsleep,
  MobileLinkWhoCanStart,
  MobilePullIntent,
  MobileQuestionAsk,
  MobileScheduleSummary,
  MobileSpawnableAgent,
  MobileTaskSummary,
  MobileThread,
  MobileWorkdesk,
  PairInvite,
  Via,
} from "../../../../shared/mobile-protocol";
import { introductionChallenge, PEER_STEER_GRANTS, type HostGrant, type HostPeer } from "../../../../shared/host-protocol";
import { displayDeviceName, readDeviceRegistry, writeDeviceRegistry, type DeviceEntry, type DeviceRegistry } from "./hostRegistry";
import { buildDevPreviewState } from "./devPreview";
import { MacLink, type ChatView, type Connection, type LinkState, type MacLinkDeps, type OutPicture } from "./macLink";

export interface DeviceSummary {
  macId: string;
  macName: string;
  alias?: string;
  displayName: string;
  roomId: string;
  relayUrl: string;
  /** Only "dev" on local dev builds; omitted on normal production apps. */
  channel?: "dev";
  alertsEnabled: boolean;
  addedAt: string;
  lastSeenAt?: string;
  online: boolean;
  connection: Connection;
  workdesksLoaded: boolean;
  workdesks: readonly MobileWorkdesk[];
  asks: readonly MobileAsk[];
  waitingCount: number;
  tasksByWorkdesk: LinkState["tasksByWorkdesk"];
  artifactsByWorkdesk: LinkState["artifactsByWorkdesk"];
  taskDetails: LinkState["taskDetails"];
  artifactPreviews: LinkState["artifactPreviews"];
  linksByWorkdesk: LinkState["linksByWorkdesk"];
  schedulesByWorkdesk: LinkState["schedulesByWorkdesk"];
  scheduleDetails: LinkState["scheduleDetails"];
  scheduleLogs: LinkState["scheduleLogs"];
  pullIntents: LinkState["pullIntents"];
  awaySummary: LinkState["awaySummary"];
  /** Other hosts this one is connected to. */
  peers: readonly HostPeer[];
  /** Whether it can be connected to another host. Null until it has said what it can do. */
  canIntroduce: boolean | null;
  usageByRange: LinkState["usageByRange"];
}

export interface MultiLinkState extends LinkState {
  devices: readonly DeviceSummary[];
  activeDeviceId: string | null;
  activeDevice: DeviceSummary | null;
  /** True when browsing the built-in interactive Sample Workdesk without a paired Mac. */
  demoMode?: boolean;
  /** Shared modal state so bottom nav Devices, Sidebar footer, and Settings open the same Devices sheet. */
  devicesSheetOpen: boolean;
  /** Hierarchical Device -> Workdesk scope map keyed by `${macId}::${workdeskId}`. */
  hubScope: Readonly<Record<string, boolean>>;
  /** Selected hostIds for Unified Usage view (empty array means All devices). */
  usageScopeHostIds: readonly string[];
  /** Active period for Unified Usage view. */
  usagePeriod: Exclude<UsageRelayPeriod, "custom">;
  /** Total open asks + waiting tasks across all non-active devices (for bottom-right Devices dot/badge). */
  otherDevicesWaiting: number;
}

export function scopeKey(macId: string, workdeskId: string): string {
  return `${macId}::${workdeskId}`;
}

export function parseScopeKey(key: string): { macId: string; workdeskId: string } | null {
  const idx = key.indexOf("::");
  if (idx <= 0 || idx + 2 >= key.length) return null;
  return { macId: key.slice(0, idx), workdeskId: key.slice(idx + 2) };
}

const EMPTY_LINK_STATE: LinkState = {
  paired: null,
  connection: { kind: "idle" },
  macOnline: false,
  alertsEnabled: true,
  managers: [],
  workdesksLoaded: false,
  workdesks: [],
  activeWorkdeskId: null,
  lastChatId: null,
  macSupportsV2: false,
  macFeatures: null,
  asks: [],
  chats: {},
  pastSessionsByWorkdesk: {},
  pastSessions: {},
  tasksByWorkdesk: {},
  taskDetails: {},
  artifactsByWorkdesk: {},
  artifactPreviews: {},
  notesByWorkdesk: {},
  linksByWorkdesk: {},
  schedulesByWorkdesk: {},
  scheduleDetails: {},
  scheduleLogs: {},
  images: {},
  pullIntents: [],
  awaySummary: null,
  peers: [],
  usageByRange: {},
  notice: null,
};

/**
 * Orchestrates N independent E2EE MacLink sessions (Personal MacBook, Work MacBook,
 * local Dev build, etc.) over the existing Swift Keychain slot with zero native rebuild.
 *
 * Exposes a superset of MacLink's store & API so existing screens keep reading the
 * active device seamlessly while multi-device screens (DevicesSheet, FloatingBottomNav,
 * hierarchical Tasks/Artifacts Scope) read across all paired Macs live.
 */
export class MultiHostManager {
  private registry: DeviceRegistry;
  private readonly sessions = new Map<string, { link: MacLink; unsub: () => void }>();
  private readonly listeners = new Set<() => void>();
  private pushToken: { token: string; sandbox: boolean } | null = null;
  private voipToken: { token: string | null; sandbox: boolean } | null = null;
  private devicesSheetOpen = false;
  private hubScope: Record<string, boolean> = {};
  private hubScopeUserEdited = false;
  private usageScopeHostIds: string[] = [];
  private usagePeriod: Exclude<UsageRelayPeriod, "custom"> = "today";
  private devOverride: Partial<MultiLinkState> | null = null;
  private demoState: LinkState | null = null;
  private demoSeq = 0;
  private cachedState: MultiLinkState;
  private readonly now: () => number;

  /** Voice mode hooks in here to speak a new ask on the active device. */
  askArrived: ((ask: MobileAsk) => void) | null = null;

  constructor(private readonly deps: MacLinkDeps) {
    this.now = deps.now ?? Date.now;
    const raw = deps.keys.pairedMac();
    this.registry = readDeviceRegistry(raw, () => new Date(this.now()).toISOString());

    // Migrate legacy single-Mac JSON in-place on first load (lossless).
    if (raw && this.registry.devices.length > 0) {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed.schemaVersion !== 1) this.persistRegistry();
      } catch {
        // ignore
      }
    }

    for (const entry of this.registry.devices) {
      this.createSession(entry);
    }
    this.cachedState = this.computeState();
  }

  // ── Store ────────────────────────────────────────────────────

  getState = (): MultiLinkState => this.cachedState;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(): void {
    this.cachedState = this.computeState();
    for (const l of this.listeners) l();
  }

  private persistRegistry(): void {
    if (this.registry.devices.length === 0) {
      this.deps.keys.clearPairedMac();
    } else {
      this.deps.keys.setPairedMac(writeDeviceRegistry(this.registry));
    }
  }

  private createSession(entry: DeviceEntry): MacLink {
    const existing = this.sessions.get(entry.macId);
    if (existing) return existing.link;

    const link = new MacLink({
      ...this.deps,
      persistToKeychain: false,
      initialPaired: {
        macId: entry.macId,
        macName: entry.macName,
        macAgreeKey: entry.macAgreeKey,
        roomId: entry.roomId,
        relayUrl: entry.relayUrl,
      },
      initialChannel: entry.channel,
      initialAlertsEnabled: entry.alertsEnabled,
      initialLastSeenAt: entry.lastSeenAt,
      onPairedChange: (paired, channel) => {
        if (!paired) return;
        const idx = this.registry.devices.findIndex((d) => d.macId === entry.macId);
        if (idx >= 0) {
          const cur = this.registry.devices[idx];
          const updated: DeviceEntry = {
            ...cur,
            macName: paired.macName,
            macAgreeKey: paired.macAgreeKey,
            roomId: paired.roomId,
            relayUrl: paired.relayUrl,
            ...(channel === "dev" ? { channel: "dev" } : {}),
          };
          this.registry = {
            ...this.registry,
            devices: this.registry.devices.map((d, i) => (i === idx ? updated : d)),
          };
          this.persistRegistry();
          this.emit();
        }
      },
      onMacSeenAt: (iso) => {
        const idx = this.registry.devices.findIndex((d) => d.macId === entry.macId);
        if (idx >= 0 && this.registry.devices[idx].lastSeenAt !== iso) {
          this.registry = {
            ...this.registry,
            devices: this.registry.devices.map((d, i) => (i === idx ? { ...d, lastSeenAt: iso } : d)),
          };
          this.persistRegistry();
        }
      },
    });
    link.askArrived = (ask) => {
      if (this.registry.activeDeviceId === entry.macId) {
        this.askArrived?.(ask);
      }
    };
    if (this.pushToken) {
      link.setPushToken(this.pushToken.token, this.pushToken.sandbox);
    }
    if (this.voipToken) link.setVoipToken(this.voipToken.token, this.voipToken.sandbox);
    const unsub = link.subscribe(() => {
      this.syncDefaultScope();
      this.emit();
    });
    this.sessions.set(entry.macId, { link, unsub });
    return link;
  }

  private syncDefaultScope(): void {
    if (this.hubScopeUserEdited) return;
    const active = this.activeLink();
    if (!active || !this.registry.activeDeviceId) return;
    const s = active.getState();
    const wdId = s.activeWorkdeskId ?? s.workdesks.find((w) => w.active)?.workdeskId ?? s.workdesks[0]?.workdeskId;
    if (!wdId) return;
    const key = scopeKey(this.registry.activeDeviceId, wdId);
    const keys = Object.keys(this.hubScope);
    if (keys.length === 1 && this.hubScope[key]) return;
    this.hubScope = { [key]: true };
  }

  private computeState(): MultiLinkState {
    if (this.demoState) {
      const s = this.demoState;
      const macId = s.paired?.macId ?? "demo-mac";
      const waitingCount = s.workdesks.reduce((sum, wd) => sum + wd.openAsks + wd.taskCounts.needs, 0) || s.asks.length;
      const demoDevice: DeviceSummary = {
        macId,
        macName: s.paired?.macName ?? "Sample Mac Studio",
        displayName: s.paired?.macName ?? "Sample Mac Studio",
        roomId: s.paired?.roomId ?? "demo-room",
        relayUrl: s.paired?.relayUrl ?? "",
        alertsEnabled: true,
        addedAt: new Date(this.now()).toISOString(),
        online: true,
        connection: { kind: "live" },
        workdesksLoaded: true,
        workdesks: s.workdesks,
        asks: s.asks,
        waitingCount,
        tasksByWorkdesk: s.tasksByWorkdesk,
        artifactsByWorkdesk: s.artifactsByWorkdesk,
        taskDetails: s.taskDetails,
        artifactPreviews: s.artifactPreviews,
        linksByWorkdesk: s.linksByWorkdesk,
        schedulesByWorkdesk: s.schedulesByWorkdesk,
        scheduleDetails: s.scheduleDetails,
        scheduleLogs: s.scheduleLogs,
        pullIntents: s.pullIntents,
        awaySummary: s.awaySummary,
        peers: s.peers,
        canIntroduce: s.macFeatures?.includes("introduce_peers") ?? null,
        usageByRange: s.usageByRange,
      };
      const state: MultiLinkState = {
        ...s,
        devices: [demoDevice],
        activeDeviceId: macId,
        activeDevice: demoDevice,
        demoMode: true,
        devicesSheetOpen: this.devicesSheetOpen,
        hubScope: this.hubScope,
        usageScopeHostIds: this.usageScopeHostIds,
        usagePeriod: this.usagePeriod,
        otherDevicesWaiting: 0,
      };
      return this.devOverride ? { ...state, ...this.devOverride } : state;
    }

    const devices: DeviceSummary[] = this.registry.devices.map((entry) => {
      const s = this.sessions.get(entry.macId)?.link.getState() ?? EMPTY_LINK_STATE;
      const waitingCount = s.workdesks.reduce((sum, wd) => sum + wd.openAsks + wd.taskCounts.needs, 0) || s.asks.length;
      return {
        macId: entry.macId,
        macName: s.paired?.macName ?? entry.macName,
        ...(entry.alias ? { alias: entry.alias } : {}),
        displayName: displayDeviceName({ alias: entry.alias, macName: s.paired?.macName ?? entry.macName }),
        roomId: entry.roomId,
        relayUrl: entry.relayUrl,
        ...(entry.channel || s.channel ? { channel: "dev" as const } : {}),
        alertsEnabled: entry.alertsEnabled,
        addedAt: entry.addedAt,
        lastSeenAt: s.lastSeenAt ?? entry.lastSeenAt,
        online: s.connection.kind === "live" && s.macOnline,
        connection: s.connection,
        workdesksLoaded: s.workdesksLoaded,
        workdesks: s.workdesks,
        asks: s.asks,
        waitingCount,
        tasksByWorkdesk: s.tasksByWorkdesk,
        artifactsByWorkdesk: s.artifactsByWorkdesk,
        taskDetails: s.taskDetails,
        artifactPreviews: s.artifactPreviews,
        linksByWorkdesk: s.linksByWorkdesk,
        schedulesByWorkdesk: s.schedulesByWorkdesk,
        scheduleDetails: s.scheduleDetails,
        scheduleLogs: s.scheduleLogs,
        pullIntents: s.pullIntents,
        awaySummary: s.awaySummary,
        peers: s.peers,
        canIntroduce: s.macFeatures?.includes("introduce_peers") ?? null,
        usageByRange: s.usageByRange,
      };
    });

    const activeId = this.registry.activeDeviceId;
    const activeSession = activeId ? this.sessions.get(activeId)?.link ?? null : null;
    const base = activeSession ? activeSession.getState() : EMPTY_LINK_STATE;
    const activeDevice = devices.find((d) => d.macId === activeId) ?? null;
    const pairedWithAlias =
      base.paired && activeDevice
        ? { ...base.paired, macName: activeDevice.displayName }
        : base.paired;

    const otherDevicesWaiting = devices
      .filter((d) => d.macId !== activeId)
      .reduce((sum, d) => sum + d.waitingCount, 0);

    const notice =
      base.notice ??
      [...this.sessions.values()].map((s) => s.link.getState().notice).find((n): n is string => !!n) ??
      null;

    const state: MultiLinkState = {
      ...base,
      notice,
      paired: pairedWithAlias,
      devices,
      activeDeviceId: activeId,
      activeDevice,
      demoMode: false,
      devicesSheetOpen: this.devicesSheetOpen,
      hubScope: this.hubScope,
      usageScopeHostIds: this.usageScopeHostIds,
      usagePeriod: this.usagePeriod,
      otherDevicesWaiting,
    };
    return this.devOverride ? { ...state, ...this.devOverride } : state;
  }

  /** Opens the interactive Sample Workdesk so anyone (including App Review) can explore without a paired Mac. */
  enterDemoMode(): void {
    const preview = buildDevPreviewState();
    this.demoState = { ...EMPTY_LINK_STATE, ...preview };
    const macId = this.demoState.paired?.macId ?? "demo-mac";
    const wdId = this.demoState.activeWorkdeskId ?? this.demoState.workdesks[0]?.workdeskId ?? "w1";
    this.hubScope = { [scopeKey(macId, wdId)]: true };
    this.hubScopeUserEdited = false;
    this.emit();
  }

  /** Leaves Sample Workdesk mode and returns to normal paired state. */
  exitDemoMode(): void {
    if (!this.demoState) return;
    this.demoState = null;
    this.devicesSheetOpen = false;
    this.hubScope = {};
    this.hubScopeUserEdited = false;
    this.syncDefaultScope();
    this.emit();
  }

  activeLink(): MacLink | null {
    const id = this.registry.activeDeviceId;
    return id ? (this.sessions.get(id)?.link ?? null) : null;
  }

  linkFor(macId: string): MacLink | null {
    if (this.demoState && macId === (this.demoState.paired?.macId ?? "demo-mac")) {
      return this as unknown as MacLink;
    }
    return this.sessions.get(macId)?.link ?? null;
  }

  // ── Multi-device actions ─────────────────────────────────────

  openDevicesSheet(): void {
    if (!this.devicesSheetOpen) {
      this.devicesSheetOpen = true;
      this.emit();
    }
  }

  closeDevicesSheet(): void {
    if (this.devicesSheetOpen) {
      this.devicesSheetOpen = false;
      this.emit();
    }
  }

  setDevicesSheetOpen(open: boolean): void {
    if (this.devicesSheetOpen !== open) {
      this.devicesSheetOpen = open;
      this.emit();
    }
  }

  switchDevice(macId: string): boolean {
    if (!this.registry.devices.some((d) => d.macId === macId)) return false;
    if (this.registry.activeDeviceId === macId) return true;
    this.registry = { ...this.registry, activeDeviceId: macId };
    this.persistRegistry();
    this.hubScopeUserEdited = false;
    this.syncDefaultScope();
    const session = this.sessions.get(macId)?.link;
    if (session) {
      session.connect();
      session.refresh();
    }
    this.emit();
    return true;
  }

  renameDevice(macId: string, alias: string): void {
    const clean = alias.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64);
    const idx = this.registry.devices.findIndex((d) => d.macId === macId);
    if (idx < 0) return;
    const prev = this.registry.devices[idx];
    const next: DeviceEntry = { ...prev };
    if (clean && clean !== prev.macName) next.alias = clean;
    else delete next.alias;
    this.registry = {
      ...this.registry,
      devices: this.registry.devices.map((d, i) => (i === idx ? next : d)),
    };
    this.persistRegistry();
    this.emit();
  }

  setDeviceAlerts(macId: string, enabled: boolean): void {
    const idx = this.registry.devices.findIndex((d) => d.macId === macId);
    if (idx < 0) return;
    const nextDevices = this.registry.devices.map((d, i) => (i === idx ? { ...d, alertsEnabled: enabled } : d));
    this.registry = { ...this.registry, devices: nextDevices };
    this.persistRegistry();
    this.sessions.get(macId)?.link.setAlertsEnabled(enabled);
    this.emit();
  }

  deviceForRoom(roomId: string): DeviceSummary | null {
    return this.cachedState.devices.find((d) => d.roomId === roomId) ?? null;
  }

  /** Non-destructive pairing: adds or updates a Mac while keeping all other paired Macs intact. */
  async pair(invite: PairInvite): Promise<void> {
    const temp = new MacLink({
      ...this.deps,
      persistToKeychain: false,
      initialPaired: null,
      initialChannel: invite.channel,
      initialAlertsEnabled: invite.channel !== "dev",
    });
    if (this.pushToken) temp.setPushToken(this.pushToken.token, this.pushToken.sandbox);
    if (this.voipToken) temp.setVoipToken(this.voipToken.token, this.voipToken.sandbox);

    try {
      await temp.pair(invite);
    } catch (e) {
      temp.disconnect();
      throw e;
    }

    const paired = temp.getState().paired;
    if (!paired) {
      temp.disconnect();
      throw new Error("Pairing did not complete.");
    }

    // Replace existing session if re-pairing the same Mac, keeping any local alias.
    const existingEntry = this.registry.devices.find((d) => d.macId === paired.macId);
    const oldSession = this.sessions.get(paired.macId);
    if (oldSession) {
      oldSession.unsub();
      oldSession.link.disconnect();
      this.sessions.delete(paired.macId);
    }

    const channel = invite.channel === "dev" ? ("dev" as const) : existingEntry?.channel;
    const entry: DeviceEntry = {
      macId: paired.macId,
      macName: paired.macName,
      macAgreeKey: paired.macAgreeKey,
      roomId: paired.roomId,
      relayUrl: paired.relayUrl,
      ...(existingEntry?.alias ? { alias: existingEntry.alias } : {}),
      ...(channel ? { channel } : {}),
      alertsEnabled: existingEntry ? existingEntry.alertsEnabled : channel !== "dev",
      addedAt: existingEntry?.addedAt ?? new Date(this.now()).toISOString(),
      lastSeenAt: new Date(this.now()).toISOString(),
    };

    const nextDevices = existingEntry
      ? this.registry.devices.map((d) => (d.macId === entry.macId ? entry : d))
      : [...this.registry.devices, entry];

    this.registry = {
      schemaVersion: 1,
      activeDeviceId: entry.macId,
      devices: nextDevices,
    };
    this.persistRegistry();

    // Wire the live already-authenticated temp session directly so we don't reconnect twice.
    temp.askArrived = (ask) => {
      if (this.registry.activeDeviceId === entry.macId) this.askArrived?.(ask);
    };
    const unsub = temp.subscribe(() => {
      const s = temp.getState();
      if (s.paired) {
        const idx = this.registry.devices.findIndex((d) => d.macId === entry.macId);
        if (idx >= 0) {
          const cur = this.registry.devices[idx];
          const nextChannel = s.channel ?? cur.channel;
          if (cur.macName !== s.paired.macName || cur.channel !== nextChannel || (s.lastSeenAt && cur.lastSeenAt !== s.lastSeenAt)) {
            this.registry = {
              ...this.registry,
              devices: this.registry.devices.map((d, i) =>
                i === idx
                  ? {
                      ...d,
                      macName: s.paired!.macName,
                      ...(nextChannel ? { channel: nextChannel } : {}),
                      ...(s.lastSeenAt ? { lastSeenAt: s.lastSeenAt } : {}),
                    }
                  : d,
              ),
            };
            this.persistRegistry();
          }
        }
      }
      this.syncDefaultScope();
      this.emit();
    });
    this.sessions.set(entry.macId, { link: temp, unsub });
    this.demoState = null;
    this.hubScopeUserEdited = false;
    this.syncDefaultScope();
    this.emit();
  }

  /** Clean two-sided disconnect for one Mac, leaving other paired Macs untouched. */
  async disconnectDevice(macId: string): Promise<void> {
    if (this.demoState && macId === (this.demoState.paired?.macId ?? "demo-mac")) {
      this.exitDemoMode();
      return;
    }
    const entry = this.sessions.get(macId);
    if (entry) {
      entry.unsub();
      this.sessions.delete(macId);
      await entry.link.unpair();
    }
    this.deps.usageCache?.clear(macId);
    this.deps.sendCache?.clear(macId);
    const remaining = this.registry.devices.filter((d) => d.macId !== macId);
    const nextActive =
      this.registry.activeDeviceId === macId
        ? (remaining[0]?.macId ?? null)
        : this.registry.activeDeviceId;
    this.registry = {
      schemaVersion: 1,
      activeDeviceId: nextActive,
      devices: remaining,
    };
    // Prune scope entries for removed Mac
    const nextScope: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(this.hubScope)) {
      if (v && !k.startsWith(`${macId}::`)) nextScope[k] = true;
    }
    this.hubScope = nextScope;
    this.usageScopeHostIds = this.usageScopeHostIds.filter((id) => id !== macId);
    if (Object.keys(this.hubScope).length === 0) {
      this.hubScopeUserEdited = false;
      this.syncDefaultScope();
    }
    this.persistRegistry();
    this.emit();
  }

  async unpair(): Promise<void> {
    if (this.registry.activeDeviceId) {
      await this.disconnectDevice(this.registry.activeDeviceId);
    }
  }

  // ── Connecting two hosts to each other ───────────────────────

  private nameOf(macId: string): string {
    return this.cachedState.devices.find((d) => d.macId === macId)?.displayName ?? "That Mac";
  }

  /** A paired host that can take part right now, or why it can't. */
  private introducible(macId: string): { link: MacLink; entry: DeviceEntry } {
    const link = this.sessions.get(macId)?.link;
    const entry = this.registry.devices.find((d) => d.macId === macId);
    if (!link || !entry) throw new Error("Both need to be paired with this iPhone.");
    const s = link.getState();
    if (s.connection.kind !== "live" || !s.macOnline) throw new Error(`${this.nameOf(macId)} isn't awake. Both need to be.`);
    if (!link.can("introduce_peers")) throw new Error(`Update Feynest on ${this.nameOf(macId)} first.`);
    return { link, entry };
  }

  /**
   * Introduces two paired hosts, so each shows and steers the other's
   * workdesks as far as `grants` go. One Face ID signature covers both
   * hosts' identities; each gets it over its own sealed channel and checks
   * it against itself. Nothing is left half connected if one says no.
   */
  async introducePeers(macIdA: string, macIdB: string, grants: readonly HostGrant[] = PEER_STEER_GRANTS): Promise<void> {
    if (macIdA === macIdB) throw new Error("Pick two different Macs.");
    const a = this.introducible(macIdA);
    const b = this.introducible(macIdB);
    const [cardA, cardB] = await Promise.all([a.link.hostCard(), b.link.hostCard()]);
    // Signed only for the very hosts this phone paired with, whatever they say now.
    for (const [card, entry] of [[cardA, a.entry], [cardB, b.entry]] as const) {
      if (card.macId !== entry.macId || card.roomId !== entry.roomId || card.agreeKey !== entry.macAgreeKey) {
        throw new Error(`${this.nameOf(entry.macId)} isn't the Mac this iPhone paired with. Pair it again first.`);
      }
    }
    const { keys } = this.deps;
    // The invites run out then too.
    const expiresAt = Math.min(cardA.inviteExpiresAt, cardB.inviteExpiresAt);
    // From the random invites both hosts just made, so no two introductions share one.
    const introductionId = `intro_${keys.hmac(cardA.invite, `${cardB.invite}\n${this.now()}`).replace(/[^A-Za-z0-9]/g, "").slice(0, 40)}`;
    let faceIdSignature: string;
    try {
      faceIdSignature = await keys.signWithFaceId(
        introductionChallenge({ deviceId: keys.deviceId(), introductionId, hosts: [cardA, cardB], grants, expiresAt }),
        `Connect ${this.nameOf(macIdA)} and ${this.nameOf(macIdB)}`,
      );
    } catch {
      throw new Error("Face ID didn't go through, so nothing was connected.");
    }
    const signed = { introductionId, grants: [...grants], expiresAt, faceIdSignature };
    try {
      await a.link.introducePeer({ ...signed, peer: cardB });
      await b.link.introducePeer({ ...signed, peer: cardA });
    } catch (e) {
      // Either may have taken it, even one that didn't answer in time.
      await Promise.allSettled([a.link.revokePeer(macIdB), b.link.revokePeer(macIdA)]);
      throw e;
    }
  }

  /** Ends a connection between two hosts. Either can take it back; the other drops it when it next reaches the relay. */
  async revokePeers(macId: string, hostId: string): Promise<void> {
    const awake = (id: string) => {
      const link = this.sessions.get(id)?.link;
      const s = link?.getState();
      return link && s?.connection.kind === "live" && s.macOnline ? link : null;
    };
    const here = awake(macId);
    if (here) return here.revokePeer(hostId);
    const there = awake(hostId);
    if (there) return there.revokePeer(macId);
    throw new Error("Wake either Mac to disconnect them.");
  }

  // ── Unified Hierarchical Scope (Device -> Workdesk) ──────────

  toggleScopeDevice(macId: string): void {
    const dev = this.cachedState.devices.find((d) => d.macId === macId);
    if (!dev || dev.workdesks.length === 0) return;
    this.hubScopeUserEdited = true;
    const allOn = dev.workdesks.every((w) => this.hubScope[scopeKey(macId, w.workdeskId)]);
    const next = { ...this.hubScope };
    for (const w of dev.workdesks) {
      const k = scopeKey(macId, w.workdeskId);
      if (allOn) delete next[k];
      else next[k] = true;
    }
    this.hubScope = next;
    this.emit();
  }

  toggleScopeWorkdesk(macId: string, workdeskId: string): void {
    this.hubScopeUserEdited = true;
    const k = scopeKey(macId, workdeskId);
    const next = { ...this.hubScope };
    if (next[k]) delete next[k];
    else next[k] = true;
    this.hubScope = next;
    this.emit();
  }

  setScopeCurrent(): void {
    this.hubScopeUserEdited = false;
    this.hubScope = {};
    this.syncDefaultScope();
    this.emit();
  }

  setScopeAll(): void {
    this.hubScopeUserEdited = true;
    const next: Record<string, boolean> = {};
    for (const d of this.cachedState.devices) {
      for (const w of d.workdesks) {
        next[scopeKey(d.macId, w.workdeskId)] = true;
      }
    }
    this.hubScope = next;
    this.emit();
  }

  selectedScopePairs(): Array<{ macId: string; workdeskId: string }> {
    const pairs: Array<{ macId: string; workdeskId: string }> = [];
    for (const [k, on] of Object.entries(this.hubScope)) {
      if (!on) continue;
      const parsed = parseScopeKey(k);
      if (parsed) pairs.push(parsed);
    }
    if (pairs.length > 0) return pairs;
    const activeId = this.registry.activeDeviceId;
    const wdId = this.cachedState.activeWorkdeskId ?? this.cachedState.workdesks[0]?.workdeskId;
    return activeId && wdId ? [{ macId: activeId, workdeskId: wdId }] : [];
  }

  loadScopeTasks(): void {
    for (const { macId, workdeskId } of this.selectedScopePairs()) {
      this.sessions.get(macId)?.link.loadTasks(workdeskId);
    }
  }

  loadScopeSchedules(): void {
    for (const { macId, workdeskId } of this.selectedScopePairs()) {
      this.sessions.get(macId)?.link.loadSchedules(workdeskId);
    }
  }

  loadScopeArtifacts(): void {
    for (const { macId, workdeskId } of this.selectedScopePairs()) {
      this.sessions.get(macId)?.link.loadArtifacts(workdeskId);
    }
  }

  // ── Unified Multi-Device Usage over E2EE Relay ───────────────

  loadAllUsage(range?: UsageRelayRangeV1): void {
    if (this.demoState) return;
    const targetRange: UsageRelayRangeV1 = range ?? {
      period: this.usagePeriod,
      includeHeatmap: true,
      includeQuotas: true,
    };
    for (const { link } of this.sessions.values()) {
      link.loadUsage(targetRange);
    }
  }

  setUsagePeriod(period: Exclude<UsageRelayPeriod, "custom">): void {
    if (this.usagePeriod === period) return;
    this.usagePeriod = period;
    this.emit();
    this.loadAllUsage({ period, includeHeatmap: true, includeQuotas: true });
  }

  setUsageScopeAll(): void {
    if (this.usageScopeHostIds.length === 0) return;
    this.usageScopeHostIds = [];
    this.emit();
  }

  setUsageScopeDevice(macId: string): void {
    if (!this.cachedState.devices.some((d) => d.macId === macId)) return;
    this.usageScopeHostIds = [macId];
    this.emit();
  }

  toggleUsageHost(macId: string): void {
    const allIds = this.cachedState.devices.map((d) => d.macId);
    if (!allIds.includes(macId)) return;
    const current = this.usageScopeHostIds.length === 0 ? new Set(allIds) : new Set(this.usageScopeHostIds);
    if (current.has(macId)) current.delete(macId);
    else current.add(macId);
    if (current.size === 0 || current.size === allIds.length) {
      this.usageScopeHostIds = [];
    } else {
      this.usageScopeHostIds = allIds.filter((id) => current.has(id));
    }
    this.emit();
  }

  mergedUsage(rawRange?: UsageRelayRangeV1): MergedDeviceUsageV1 {
    const nowDate = new Date(this.now());
    const normalized = normalizeUsageRelayRange(
      rawRange ?? { period: this.usagePeriod, includeHeatmap: true, includeQuotas: true },
      nowDate,
    );
    if (!normalized) throw new Error("That usage range can't be shown.");

    const sources: DeviceUsageSource[] = this.cachedState.devices.map((dev) => {
      const saved = usageSnapshots(dev.usageByRange);
      const snapshot = snapshotForRange(saved, normalized);
      // What an earlier launch kept is as of then, until this device answers again.
      const answered = snapshot && !dev.usageByRange[usageRangeCacheKey(snapshot.range)]?.saved;
      const exact = answered && snapshot?.range.startDate === normalized.startDate && snapshot.range.endDate === normalized.endDate;

      return {
        hostId: dev.macId,
        hostName: dev.displayName,
        ...(dev.channel === "dev" ? { channel: "dev" as const } : {}),
        kind: "laptop",
        isLocal: dev.macId === this.cachedState.activeDeviceId,
        // Numbers that stop at an earlier day are as of then, awake or not.
        online: dev.online && (exact || !snapshot),
        awake: dev.online,
        standing: standingUsage(saved),
        lastSeenAt: dev.lastSeenAt,
        snapshot,
      };
    });

    return mergeDeviceUsageSnapshots(sources, {
      selectedHostIds: this.usageScopeHostIds.length > 0 ? this.usageScopeHostIds : undefined,
      now: nowDate,
    });
  }

  // ── Lifecycle & Fan-out ──────────────────────────────────────

  connect(): void {
    for (const { link } of this.sessions.values()) link.connect();
  }

  disconnect(): void {
    for (const { link } of this.sessions.values()) link.disconnect();
  }

  refresh(): void {
    for (const { link } of this.sessions.values()) link.refresh();
  }

  setPushToken(token: string, sandbox = this.deps.pushSandbox): void {
    this.pushToken = { token, sandbox };
    for (const { link } of this.sessions.values()) {
      link.setPushToken(token, sandbox);
    }
  }

  /** Where a call reaches this phone while it's locked, for every paired Mac. Null stops the ringing. */
  setVoipToken(token: string | null, sandbox: boolean): void {
    this.voipToken = { token, sandbox };
    for (const { link } of this.sessions.values()) link.setVoipToken(token, sandbox);
  }

  // ── Active-device delegators (100% MacLink-compatible API) ───

  chat(terminalId: string): ChatView {
    if (this.demoState) {
      return this.demoState.chats[terminalId] ?? { messages: [], running: false, asks: [], activity: null, pending: [], loaded: true };
    }
    return this.activeLink()?.chat(terminalId) ?? { messages: [], running: false, asks: [], activity: null, pending: [], loaded: false };
  }

  showNotice(words: string): void {
    if (this.demoState) {
      this.demoState = { ...this.demoState, notice: words };
      this.emit();
      return;
    }
    this.activeLink()?.showNotice(words);
  }

  clearNotice(): void {
    if (this.demoState) {
      this.demoState = { ...this.demoState, notice: null };
      this.emit();
      return;
    }
    for (const { link } of this.sessions.values()) link.clearNotice();
  }

  loadDevState(patch: Partial<MultiLinkState>): void {
    this.devOverride = { ...(this.devOverride ?? {}), ...patch };
    this.emit();
  }

  selectWorkdesk(workdeskId: string): void {
    if (this.demoState) {
      const macId = this.demoState.paired?.macId ?? "demo-mac";
      this.demoState = {
        ...this.demoState,
        activeWorkdeskId: workdeskId,
        workdesks: this.demoState.workdesks.map((w) => ({ ...w, active: w.workdeskId === workdeskId })),
      };
      if (!this.hubScopeUserEdited) this.hubScope = { [scopeKey(macId, workdeskId)]: true };
      this.emit();
      return;
    }
    this.activeLink()?.selectWorkdesk(workdeskId);
    if (!this.hubScopeUserEdited && this.registry.activeDeviceId) {
      this.hubScope = { [scopeKey(this.registry.activeDeviceId, workdeskId)]: true };
      this.emit();
    }
  }

  setActiveChat(terminalId: string | null): void {
    if (this.demoState) {
      this.demoState = { ...this.demoState, lastChatId: terminalId };
      this.emit();
      return;
    }
    this.activeLink()?.setActiveChat(terminalId);
  }

  loadTasks(workdeskId: string, macId?: string): void {
    (macId ? this.linkFor(macId) : this.activeLink())?.loadTasks(workdeskId);
  }

  loadAllTasks(): void {
    for (const { link } of this.sessions.values()) link.loadAllTasks();
  }

  loadTaskDetail(workdeskId: string, taskId: string, macId?: string): void {
    (macId ? this.linkFor(macId) : this.activeLink())?.loadTaskDetail(workdeskId, taskId);
  }

  createTask(workdeskId: string, title: string, body?: string, macId?: string): boolean {
    if (this.demoState) {
      const id = `demo-t-${++this.demoSeq}`;
      const bucket = this.demoState.tasksByWorkdesk[workdeskId] ?? { loaded: true, items: [] };
      const item: MobileTaskSummary = {
        id,
        n: 130 + this.demoSeq,
        workdeskId,
        title: title.trim() || "New task",
        ...(body?.trim() ? { bodyPreview: body.trim() } : {}),
        column: "next",
        priority: "medium",
        kind: "build",
        partsDone: 0,
        partsTotal: 1,
        doneWhenTotal: 1,
        doneWhenChecked: 0,
        openRequests: 0,
        activeAgents: [],
        updatedAt: new Date(this.now()).toISOString(),
      };
      this.demoState = {
        ...this.demoState,
        tasksByWorkdesk: { ...this.demoState.tasksByWorkdesk, [workdeskId]: { loaded: true, items: [item, ...bucket.items] } },
      };
      this.emit();
      return true;
    }
    return (macId ? this.linkFor(macId) : this.activeLink())?.createTask(workdeskId, title, body) ?? false;
  }

  startTask(workdeskId: string, taskId: string, terminalId?: string, macId?: string): boolean {
    if (this.demoState) {
      const bucket = this.demoState.tasksByWorkdesk[workdeskId];
      if (!bucket) return false;
      const items = bucket.items.map((t) => (t.id === taskId ? { ...t, column: "working" as const, statusSummary: "Sample agent started working", updatedAt: new Date(this.now()).toISOString() } : t));
      this.demoState = { ...this.demoState, tasksByWorkdesk: { ...this.demoState.tasksByWorkdesk, [workdeskId]: { ...bucket, items } } };
      this.emit();
      return true;
    }
    return (macId ? this.linkFor(macId) : this.activeLink())?.startTask(workdeskId, taskId, terminalId) ?? false;
  }

  replyTask(workdeskId: string, taskId: string, text: string, via: Via = "typed", macId?: string): boolean {
    if (this.demoState) {
      const key = `${workdeskId}|${taskId}`;
      const detail = this.demoState.taskDetails[key];
      if (detail?.task) {
        const msg = { id: `dm-${++this.demoSeq}`, byName: "You", text, at: new Date(this.now()).toISOString() };
        this.demoState = {
          ...this.demoState,
          taskDetails: { ...this.demoState.taskDetails, [key]: { ...detail, task: { ...detail.task, messages: [...detail.task.messages, msg] } } },
        };
        this.emit();
      }
      return true;
    }
    return (macId ? this.linkFor(macId) : this.activeLink())?.replyTask(workdeskId, taskId, text, via) ?? false;
  }

  answerTaskRequest(workdeskId: string, taskId: string, requestId: string, text: string, via: Via = "tap", macId?: string): boolean {
    if (this.demoState) {
      const key = `${workdeskId}|${taskId}`;
      const detail = this.demoState.taskDetails[key];
      if (detail?.task) {
        const req = detail.task.requests.find((r) => r.id === requestId);
        if (req?.kind === "allow" || req?.kind === "stuck") return false;
        this.demoState = {
          ...this.demoState,
          taskDetails: {
            ...this.demoState.taskDetails,
            [key]: { ...detail, task: { ...detail.task, requests: detail.task.requests.filter((r) => r.id !== requestId) } },
          },
        };
        this.emit();
      }
      return true;
    }
    return (macId ? this.linkFor(macId) : this.activeLink())?.answerTaskRequest(workdeskId, taskId, requestId, text, via) ?? false;
  }

  completeTask(workdeskId: string, taskId: string, done: boolean, macId?: string): boolean {
    if (this.demoState) {
      const bucket = this.demoState.tasksByWorkdesk[workdeskId];
      if (!bucket) return false;
      const items = bucket.items.map((t) => (t.id === taskId ? { ...t, column: (done ? "done" : "next") as "done" | "next", updatedAt: new Date(this.now()).toISOString() } : t));
      this.demoState = { ...this.demoState, tasksByWorkdesk: { ...this.demoState.tasksByWorkdesk, [workdeskId]: { ...bucket, items } } };
      this.emit();
      return true;
    }
    return (macId ? this.linkFor(macId) : this.activeLink())?.completeTask(workdeskId, taskId, done) ?? false;
  }

  resolveThenClause(workdeskId: string, taskId: string, clauseId: string, action: "approve" | "dismiss", macId?: string): boolean {
    return (macId ? this.linkFor(macId) : this.activeLink())?.resolveThenClause(workdeskId, taskId, clauseId, action) ?? false;
  }

  loadWorkdeskLinks(workdeskId: string, macId?: string): void {
    (macId ? this.linkFor(macId) : this.activeLink())?.loadWorkdeskLinks(workdeskId);
  }

  createWorkdeskLink(
    opts: {
      workdeskId: string;
      partnerHostId: string;
      partnerWorkdeskId: string;
      whoCanStart?: MobileLinkWhoCanStart;
      canSend?: MobileLinkCanSend;
      whenAsleep?: MobileLinkWhenAsleep;
    },
    macId?: string,
  ): boolean {
    return (macId ? this.linkFor(macId) : this.activeLink())?.createWorkdeskLink(opts) ?? false;
  }

  updateWorkdeskLink(
    opts: {
      workdeskId: string;
      linkId: string;
      whoCanStart?: MobileLinkWhoCanStart;
      canSend?: MobileLinkCanSend;
      whenAsleep?: MobileLinkWhenAsleep;
    },
    macId?: string,
  ): boolean {
    return (macId ? this.linkFor(macId) : this.activeLink())?.updateWorkdeskLink(opts) ?? false;
  }

  removeWorkdeskLink(workdeskId: string, linkId: string, macId?: string): boolean {
    return (macId ? this.linkFor(macId) : this.activeLink())?.removeWorkdeskLink(workdeskId, linkId) ?? false;
  }

  sendToLinkedWorkdesk(workdeskId: string, toHostId: string, toWorkdeskId: string, body: string, macId?: string): boolean {
    return (macId ? this.linkFor(macId) : this.activeLink())?.sendToLinkedWorkdesk(workdeskId, toHostId, toWorkdeskId, body) ?? false;
  }

  resolveAsleepLinkMessage(workdeskId: string, messageId: string, action: "wake" | "hold", macId?: string): boolean {
    return (macId ? this.linkFor(macId) : this.activeLink())?.resolveAsleepLinkMessage(workdeskId, messageId, action) ?? false;
  }

  loadSchedules(workdeskId: string, macId?: string): void {
    (macId ? this.linkFor(macId) : this.activeLink())?.loadSchedules(workdeskId);
  }

  loadAllSchedules(): void {
    for (const { link } of this.sessions.values()) link.loadAllSchedules();
  }

  loadScheduleDetail(workdeskId: string, scheduleId: string, macId?: string): void {
    (macId ? this.linkFor(macId) : this.activeLink())?.loadScheduleDetail(workdeskId, scheduleId);
  }

  loadScheduleLog(workdeskId: string, scheduleId: string, runId: string, macId?: string): void {
    (macId ? this.linkFor(macId) : this.activeLink())?.loadScheduleLog(workdeskId, scheduleId, runId);
  }

  runScheduleNow(workdeskId: string, scheduleId: string, macId?: string): boolean {
    return (macId ? this.linkFor(macId) : this.activeLink())?.runScheduleNow(workdeskId, scheduleId) ?? false;
  }

  toggleSchedule(workdeskId: string, scheduleId: string, enabled: boolean, macId?: string): boolean {
    return (macId ? this.linkFor(macId) : this.activeLink())?.toggleSchedule(workdeskId, scheduleId, enabled) ?? false;
  }

  loadArtifacts(workdeskId: string, macId?: string): void {
    (macId ? this.linkFor(macId) : this.activeLink())?.loadArtifacts(workdeskId);
  }

  loadAllArtifacts(): void {
    for (const { link } of this.sessions.values()) link.loadAllArtifacts();
  }

  loadArtifactPreview(workdeskId: string, key: string, theme: "dark" | "light" = "dark", macId?: string): void {
    (macId ? this.linkFor(macId) : this.activeLink())?.loadArtifactPreview(workdeskId, key, theme);
  }

  loadNotes(workdeskId: string): void {
    this.activeLink()?.loadNotes(workdeskId);
  }

  spawnAgent(opts: { workdeskId: string; folderId: string; agent: MobileSpawnableAgent; name?: string; prompt?: string }): Promise<MobileThread> {
    if (this.demoState) {
      const wd = this.demoState.workdesks.find((w) => w.workdeskId === opts.workdeskId) ?? this.demoState.workdesks[0];
      const terminalId = `demo-agent-${++this.demoSeq}`;
      const thread: MobileThread = {
        terminalId,
        workdeskId: wd?.workdeskId ?? opts.workdeskId,
        workdeskName: wd?.name ?? "Studio App",
        folderId: opts.folderId,
        folderName: wd?.folders.find((f) => f.folderId === opts.folderId)?.projectName ?? "studio-app",
        name: opts.name?.trim() || `${opts.agent[0].toUpperCase()}${opts.agent.slice(1)} Worker`,
        agent: opts.agent,
        isManager: false,
        chat: true,
        running: true,
        busy: false,
        openAsks: 0,
        lastReply: opts.prompt?.trim() ? "Got it — running in Sample Workdesk preview." : "Ready in Sample Workdesk.",
        lastAt: new Date(this.now()).toISOString(),
      };
      const initMsgs = opts.prompt?.trim()
        ? [
            { role: "user" as const, id: `du-${++this.demoSeq}`, text: opts.prompt.trim(), at: new Date(this.now()).toISOString() },
            { role: "assistant" as const, id: `da-${++this.demoSeq}`, done: true, outcome: "success" as const, parts: [{ type: "text" as const, key: `dt-${this.demoSeq}`, done: true, text: "Received in **Sample Workdesk** mode. Pair your Mac in Settings to run real local agents on your repositories." }] },
          ]
        : [];
      this.demoState = {
        ...this.demoState,
        workdesks: this.demoState.workdesks.map((w) => (w.workdeskId === thread.workdeskId ? { ...w, threads: [...w.threads, thread] } : w)),
        chats: { ...this.demoState.chats, [terminalId]: { messages: initMsgs, running: false, asks: [], activity: null, pending: [], loaded: true } },
      };
      this.emit();
      return Promise.resolve(thread);
    }
    const link = this.activeLink();
    if (!link) return Promise.reject(new Error("No paired Mac is active."));
    return link.spawnAgent(opts);
  }

  spawnCloudAgent(opts: {
    workdeskId: string;
    folderId: string;
    provider: CloudVendor;
    name?: string;
    prompt?: string;
    environmentId?: string;
    projectRef?: string;
    useLocalBundle?: boolean;
  }): Promise<MobileThread> {
    const link = this.activeLink();
    if (!link) return Promise.reject(new Error("No paired Mac is active."));
    return link.spawnCloudAgent(opts);
  }

  loadPullIntents(): void {
    this.activeLink()?.loadPullIntents();
  }

  loadAwaySummary(): void {
    this.activeLink()?.loadAwaySummary();
  }

  requestPullOnWake(opts: {
    terminalId: string;
    remoteBranch?: string;
    commitOid?: string;
    expectedOwnershipEpoch?: number;
    expiresInMs?: number;
  }): Promise<MobilePullIntent> {
    const link = this.activeLink();
    if (!link) return Promise.reject(new Error("No paired Mac is active."));
    return link.requestPullOnWake(opts);
  }

  cancelPullOnWake(intentId: string): Promise<void> {
    const link = this.activeLink();
    if (!link) return Promise.reject(new Error("No paired Mac is active."));
    return link.cancelPullOnWake(intentId);
  }

  confirmPullOnWake(intent: MobilePullIntent): Promise<void> {
    const link = this.activeLink();
    if (!link) return Promise.reject(new Error("No paired Mac is active."));
    return link.confirmPullOnWake(intent);
  }

  startChat(terminalId: string, macId?: string): Promise<void> {
    const link = macId ? this.linkFor(macId) : this.activeLink();
    if (!link) return Promise.reject(new Error("No paired Mac is active."));
    return link.startChat(terminalId);
  }

  assignManager(opts: { workdeskId: string; terminalId?: string; folderId?: string; agent?: MobileSpawnableAgent; name?: string }): Promise<MobileThread> {
    const link = this.activeLink();
    if (!link) return Promise.reject(new Error("No paired Mac is active."));
    return link.assignManager(opts);
  }

  removeManager(workdeskId: string): Promise<void> {
    const link = this.activeLink();
    if (!link) return Promise.reject(new Error("No paired Mac is active."));
    return link.removeManager(workdeskId);
  }

  /** Changes a running chat's model, effort or permissions. Rejects with words for the person. */
  configureChat(terminalId: string, change: { model?: string | null; effort?: string | null; mode?: string }, label?: string): Promise<void> {
    if (this.demoState) {
      const cur = this.demoState.chats[terminalId];
      if (cur?.activity?.settings) {
        const activity = { ...cur.activity, settings: { ...cur.activity.settings, ...change } };
        this.demoState = { ...this.demoState, chats: { ...this.demoState.chats, [terminalId]: { ...cur, activity } } };
        this.emit();
      }
      return Promise.resolve();
    }
    const link = this.activeLink();
    if (!link) return Promise.reject(new Error("No paired Mac is active."));
    return link.configureChat(terminalId, change, label);
  }

  openChat(terminalId: string): void {
    this.activeLink()?.openChat(terminalId);
  }

  loadPastSessions(workdeskId: string, opts?: { reset?: boolean; limit?: number }): boolean {
    if (this.demoState) return false;
    return this.activeLink()?.loadPastSessions(workdeskId, opts) ?? false;
  }

  loadOlderMessages(terminalId: string, limit = 40): boolean {
    if (this.demoState) return false;
    return this.activeLink()?.loadOlderMessages(terminalId, limit) ?? false;
  }

  openPastSession(workdeskId: string, sessionKey: string, opts?: { loadOlder?: boolean; limit?: number }): boolean {
    if (this.demoState) return false;
    return this.activeLink()?.openPastSession(workdeskId, sessionKey, opts) ?? false;
  }

  continuePastSession(workdeskId: string, sessionKey: string): Promise<MobileThread> {
    if (this.demoState) return Promise.reject(new Error("Pair your Mac to continue settled chats."));
    const link = this.activeLink();
    if (!link) return Promise.reject(new Error("No paired Mac is active."));
    return link.continuePastSession(workdeskId, sessionKey);
  }

  say(terminalId: string, text: string, via: Via, pictures: readonly OutPicture[] = [], when?: "after"): boolean {
    if (this.demoState) {
      const trimmed = text.trim();
      if (!trimmed && pictures.length === 0) return false;
      const cur = this.demoState.chats[terminalId] ?? { messages: [], running: false, asks: [], activity: null, pending: [], loaded: true };
      const nowIso = new Date(this.now()).toISOString();
      const uId = `demo-u-${++this.demoSeq}`;
      const aId = `demo-a-${++this.demoSeq}`;
      const userMsg = { role: "user" as const, id: uId, text: trimmed || "(Photo attached)", at: nowIso };
      const replyMsg = {
        role: "assistant" as const,
        id: aId,
        done: true,
        outcome: "success" as const,
        parts: [
          {
            type: "text" as const,
            key: `demo-t-${this.demoSeq}`,
            done: true,
            text: `Got it: "${trimmed.slice(0, 120)}". This is an interactive **Sample Workdesk** preview — connect your Mac in **Settings** to send live prompts to your real local agents.`,
          },
        ],
      };
      this.demoState = {
        ...this.demoState,
        chats: { ...this.demoState.chats, [terminalId]: { ...cur, messages: [...cur.messages, userMsg] } },
      };
      this.emit();
      setTimeout(() => {
        if (!this.demoState) return;
        const latest = this.demoState.chats[terminalId];
        if (!latest) return;
        this.demoState = {
          ...this.demoState,
          chats: { ...this.demoState.chats, [terminalId]: { ...latest, messages: [...latest.messages, replyMsg] } },
        };
        this.emit();
      }, 420);
      return true;
    }
    return this.activeLink()?.say(terminalId, text, via, pictures, when) ?? false;
  }

  sendQueued(terminalId: string, messageId: string): boolean {
    return this.activeLink()?.sendQueued(terminalId, messageId) ?? false;
  }

  removeQueued(terminalId: string, messageId: string): boolean {
    return this.activeLink()?.removeQueued(terminalId, messageId) ?? false;
  }

  react(terminalId: string, messageId: string, emoji: ChatReactionEmoji | null): boolean {
    return this.activeLink()?.react(terminalId, messageId, emoji) ?? false;
  }

  editPending(terminalId: string, localId: string, nextText: string): boolean {
    return this.activeLink()?.editPending(terminalId, localId, nextText) ?? false;
  }

  retry(terminalId: string, localId: string): void {
    this.activeLink()?.retry(terminalId, localId);
  }

  discard(terminalId: string, localId: string): void {
    this.activeLink()?.discard(terminalId, localId);
  }

  stop(terminalId: string): void {
    this.activeLink()?.stop(terminalId);
  }

  private resolveDemoAsk(ask: MobileAsk, summary: string): void {
    if (!this.demoState) return;
    const nextAsks = this.demoState.asks.filter((a) => a.requestId !== ask.requestId);
    const cur = this.demoState.chats[ask.terminalId];
    const nextChat = cur
      ? {
          ...cur,
          running: false,
          asks: cur.asks.filter((a) => a.requestId !== ask.requestId),
          messages: [
            ...cur.messages,
            {
              role: "assistant" as const,
              id: `demo-ask-${++this.demoSeq}`,
              done: true,
              outcome: "success" as const,
              parts: [{ type: "text" as const, key: `demo-ask-t-${this.demoSeq}`, done: true, text: summary }],
            },
          ],
        }
      : undefined;
    this.demoState = {
      ...this.demoState,
      asks: nextAsks,
      workdesks: this.demoState.workdesks.map((w) => ({
        ...w,
        openAsks: nextAsks.filter((a) => w.threads.some((t) => t.terminalId === a.terminalId)).length,
        threads: w.threads.map((t) => (t.terminalId === ask.terminalId ? { ...t, openAsks: Math.max(0, t.openAsks - 1), busy: false } : t)),
      })),
      ...(nextChat ? { chats: { ...this.demoState.chats, [ask.terminalId]: nextChat } } : {}),
    };
    this.emit();
  }

  deny(ask: MobileApprovalAsk, via: Via, macId?: string): void {
    if (this.demoState) {
      this.resolveDemoAsk(ask, `Permission denied in Sample Workdesk (\`${ask.toolName}\`).`);
      return;
    }
    (macId ? this.linkFor(macId) : this.activeLink())?.deny(ask, via);
  }

  allowByTap(ask: MobileApprovalAsk, macId?: string): Promise<boolean> {
    if (this.demoState) {
      this.resolveDemoAsk(ask, `Approved once in Sample Workdesk (\`${ask.readBack}\`). When paired to a real Mac, risky actions confirm with Face ID.`);
      return Promise.resolve(true);
    }
    return (macId ? this.linkFor(macId) : this.activeLink())?.allowByTap(ask) ?? Promise.resolve(false);
  }

  prepareVoiceAllow(ask: MobileApprovalAsk): Promise<{ readBack: string; token: string }> {
    const link = this.activeLink();
    if (!link) return Promise.reject(new Error("No paired Mac is active."));
    return link.prepareVoiceAllow(ask);
  }

  allowByVoice(ask: MobileApprovalAsk, token: string, transcript: string): void {
    this.activeLink()?.allowByVoice(ask, token, transcript);
  }

  answer(ask: MobileQuestionAsk, answers: Record<string, string[]> | null, via: Via, macId?: string): void {
    if (this.demoState) {
      const chosen = answers ? Object.values(answers).flat().join(", ") : "Dismissed";
      this.resolveDemoAsk(ask, `Recorded your sample answer: **${chosen || "Confirmed"}**.`);
      return;
    }
    (macId ? this.linkFor(macId) : this.activeLink())?.answer(ask, answers, via);
  }

  requestImage(terminalId: string, ref: string): void {
    this.activeLink()?.requestImage(terminalId, ref);
  }

  /** Helper: collect scoped tasks across all paired devices with their owning device metadata. */
  scopedTasks(): {
    items: Array<MobileTaskSummary & { macId: string; deviceName: string; workdeskName: string }>;
    loaded: boolean;
  } {
    const pairs = this.selectedScopePairs();
    const items: Array<MobileTaskSummary & { macId: string; deviceName: string; workdeskName: string }> = [];
    let anyLoaded = false;
    for (const { macId, workdeskId } of pairs) {
      const dev = this.cachedState.devices.find((d) => d.macId === macId);
      if (!dev) continue;
      const wd = dev.workdesks.find((w) => w.workdeskId === workdeskId);
      const bucket = dev.tasksByWorkdesk[workdeskId];
      if (bucket?.loaded) anyLoaded = true;
      if (bucket?.items) {
        for (const t of bucket.items) {
          items.push({
            ...t,
            macId,
            deviceName: dev.displayName,
            workdeskName: wd?.name ?? "Workdesk",
          });
        }
      }
    }
    return { items, loaded: anyLoaded };
  }

  /** Helper: collect scoped schedules across all paired devices with their owning device metadata. */
  scopedSchedules(): {
    items: Array<MobileScheduleSummary & { macId: string; deviceName: string; workdeskName: string }>;
    loaded: boolean;
  } {
    const pairs = this.selectedScopePairs();
    const items: Array<MobileScheduleSummary & { macId: string; deviceName: string; workdeskName: string }> = [];
    let anyLoaded = false;
    for (const { macId, workdeskId } of pairs) {
      const dev = this.cachedState.devices.find((d) => d.macId === macId);
      if (!dev) continue;
      const wd = dev.workdesks.find((w) => w.workdeskId === workdeskId);
      const bucket = dev.schedulesByWorkdesk[workdeskId];
      if (bucket?.loaded) anyLoaded = true;
      if (bucket?.items) {
        for (const s of bucket.items) {
          items.push({
            ...s,
            macId,
            deviceName: dev.displayName,
            workdeskName: wd?.name ?? "Workdesk",
          });
        }
      }
    }
    return { items, loaded: anyLoaded };
  }

  /** Helper: collect scoped artifacts across all paired devices with their owning device metadata. */
  scopedArtifacts(): {
    items: Array<MobileArtifactSummary & { macId: string; deviceName: string; workdeskName: string }>;
    loaded: boolean;
  } {
    const pairs = this.selectedScopePairs();
    const items: Array<MobileArtifactSummary & { macId: string; deviceName: string; workdeskName: string }> = [];
    let anyLoaded = false;
    for (const { macId, workdeskId } of pairs) {
      const dev = this.cachedState.devices.find((d) => d.macId === macId);
      if (!dev) continue;
      const wd = dev.workdesks.find((w) => w.workdeskId === workdeskId);
      const bucket = dev.artifactsByWorkdesk[workdeskId];
      if (bucket?.loaded) anyLoaded = true;
      if (bucket?.items) {
        for (const a of bucket.items) {
          items.push({
            ...a,
            macId,
            deviceName: dev.displayName,
            workdeskName: wd?.name ?? a.placeLabel,
          });
        }
      }
    }
    return { items, loaded: anyLoaded };
  }
}
