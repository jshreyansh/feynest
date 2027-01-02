import { isCloudCreateProven, type CloudVendor } from "../../../../shared/execution-target";
import {
  approvalChallenge,
  kindUnknown,
  LOOKS_GOOD,
  modeChallenge,
  modeNeedsFaceId,
  parseTaskAskId,
  pullOnWakeChallenge,
  saysLooksGood,
  taskAskId,
  MOBILE_LIMITS,
  MOBILE_PROTOCOL_VERSION,
  pairingReplyTranscript,
  pairingTranscript,
  type MobileActivity,
  type MobileApprovalAsk,
  type MobileArtifactSummary,
  type MobileAsk,
  type MobileAttachmentIn,
  type MobileAwaySummary,
  type MobileChatMessage,
  type MobileCommand,
  type MobileEvent,
  type MobileFeature,
  type MobileLinkCanSend,
  type MobileLinkWhenAsleep,
  type MobileLinkWhoCanStart,
  type MobileManager,
  type MobileNoteSummary,
  type MobilePastSession,
  type MobilePullIntent,
  type MobileQuestionAsk,
  type MobileScheduleDetail,
  type MobileScheduleSummary,
  type MobileSpawnableAgent,
  type MobileTaskDetail,
  type MobileTaskSummary,
  type MobileThread,
  type MobileWire,
  type MobileWorkdesk,
  type MobileWorkdeskLink,
  type MobileWorkdeskLinkMessage,
  type MobileWorkdeskLinkTarget,
  type PairInvite,
  type Via,
} from "../../../../shared/mobile-protocol";
import { MESSAGE_ID, type ChatQueue } from "../../../../shared/chat-outbox";
import { withReaction, type ChatReactionEmoji } from "../../../../shared/chat-reactions";
import type { ChatMessage } from "../../../../shared/chat-transcript";
import { cleanHostCard, type HostCard, type HostPeer } from "../../../../shared/host-protocol";
import {
  normalizeUsageRelayRange,
  usageRangeCacheKey,
  validateUsageRelaySnapshot,
  type NormalizedUsageRelayRangeV1,
  type UsageRelayDetail,
  type UsageRelayRangeV1,
} from "../../../../shared/usage-relay";
import { readSavedUsage, saveUsage, usageSettled, withUsageSnapshot, type UsageByRange, type UsageCacheStore } from "./usageCache";
import { readSavedSends, saveSends, type OutgoingSend, type SendCacheStore, type SendCommand } from "./sendCache";
import type { PhoneKeys } from "./keys";
import { normaliseCode } from "./pairLink";
import { Relay, type RelayState, type Socket } from "./relay";
import { pairingWords, refusalWords } from "./words";

/**
 * Everything the phone knows about its Mac, and the only way to talk to it.
 * The TypeScript side of what MacLink.swift did, plus the whole thread
 * (tool steps, plans, pictures) the Mac now sends. A plain store: React
 * reads it with useSyncExternalStore, tests drive it against the real
 * MobileBridge.
 */

export interface PairedMac {
  macId: string;
  macName: string;
  macAgreeKey: string;
  roomId: string;
  relayUrl: string;
}

export type Connection = { kind: "idle" } | { kind: "connecting" } | { kind: "live" } | { kind: "failed"; why: string };

/** A picture going out with a message, already shrunk and encoded. */
export interface OutPicture {
  /** Where the phone can show it from (a file:// uri). */
  uri: string;
  width: number;
  height: number;
  attachment: MobileAttachmentIn;
}

/** A message the person sent that the Mac hasn't put in the thread yet. */
export interface PendingSend {
  localId: string;
  text: string;
  at: string;
  pictures: Array<{ uri: string; width: number; height: number }>;
  /** For when this turn is over. */
  when?: "after";
  /** sending: on its way. sent: Mac saved it. waiting: holding until the Mac is online (pictures don't queue on the relay). failed: the Mac said no. */
  state: "sending" | "sent" | "waiting" | "failed";
  /** Last server message id present when sent, so incoming replies stay below it even if the Mac skips echoing user_message. */
  afterMessageId?: string | null;
  error?: string;
}

export interface ChatView {
  messages: readonly ChatMessage[];
  running: boolean;
  asks: readonly MobileAsk[];
  activity: MobileActivity | null;
  pending: readonly PendingSend[];
  /** What waits on the Mac to be sent, from any device. Nothing from an older Mac. */
  queue?: ChatQueue;
  /** A thread has come from the Mac at least once. */
  loaded: boolean;
  /** Zero-based exclusive index for the next `load_older_messages` batch. */
  nextBefore?: number;
  /** True while earlier messages exist on the Mac beyond what's loaded here. */
  hasOlder?: boolean;
  /** True while a `load_older_messages` request is in flight. */
  loadingOlder?: boolean;
}

export interface PastSessionsBucket {
  entries: readonly MobilePastSession[];
  total: number;
  hasMore: boolean;
  loading: boolean;
  loaded: boolean;
  error?: string | null;
}

export interface PastSessionView {
  workdeskId: string;
  sessionKey: string;
  messages: readonly ChatMessage[];
  nextBefore?: number;
  hasMore: boolean;
  loading: boolean;
  loadingOlder: boolean;
  loaded: boolean;
  error?: string | null;
}

export type ImageState = { state: "loading" } | { state: "ready"; uri: string; width?: number; height?: number } | { state: "missing" };

export type ArtifactPreviewState =
  | { state: "loading" }
  | { state: "ready"; uri?: string; width?: number; height?: number; markdown?: string }
  | { state: "missing" };

export interface LinkState {
  paired: PairedMac | null;
  connection: Connection;
  /** Whether the Mac is on the relay now. Messages sent while it's away wait for it. */
  macOnline: boolean;
  /** Last known online timestamp (ISO) for offline "As of HH:MM" badges. */
  lastSeenAt?: string;
  /** Only "dev" for local dev builds; undefined on normal production apps. */
  channel?: "dev";
  /** Whether push alerts are enabled for this device. */
  alertsEnabled: boolean;
  managers: readonly MobileManager[];
  /** True once managers or workdesks have arrived at least once from the Mac (prevents blank/empty flash). */
  workdesksLoaded: boolean;
  /** Full workdesk inventory (or synthesized from managers when connected to an older Mac). */
  workdesks: readonly MobileWorkdesk[];
  /** Currently selected workdesk in the drawer / app. */
  activeWorkdeskId: string | null;
  /** Most recently opened chat terminalId, so the app lands directly in chat. */
  lastChatId: string | null;
  /** Whether the connected Mac supports v2 workdesk/spawn/tasks/artifacts commands. */
  macSupportsV2: boolean;
  /** What this Mac says it can do. Null until it has said hello; empty from an older one. */
  macFeatures: readonly MobileFeature[] | null;
  /** Every open question and permission, across all threads. */
  asks: readonly MobileAsk[];
  chats: Readonly<Record<string, ChatView>>;
  /** Paginated past (settled) sessions per workdeskId. */
  pastSessionsByWorkdesk: Readonly<Record<string, PastSessionsBucket>>;
  /** Read-only past session transcripts keyed by `${workdeskId}|${sessionKey}`. */
  pastSessions: Readonly<Record<string, PastSessionView>>;
  /** Tasks per workdeskId. */
  tasksByWorkdesk: Readonly<Record<string, { loaded: boolean; items: readonly MobileTaskSummary[] }>>;
  /** Full task detail by `${workdeskId}|${taskId}`. */
  taskDetails: Readonly<Record<string, { loading: boolean; task: MobileTaskDetail | null }>>;
  /** Artifacts per workdeskId. */
  artifactsByWorkdesk: Readonly<Record<string, { loaded: boolean; items: readonly MobileArtifactSummary[] }>>;
  /** Artifact preview by `${workdeskId}|${key}`. */
  artifactPreviews: Readonly<Record<string, ArtifactPreviewState>>;
  /** Notes per workdeskId. */
  notesByWorkdesk: Readonly<Record<string, { loaded: boolean; items: readonly MobileNoteSummary[] }>>;
  /** Linked workdesks, targets, and messages per workdeskId. */
  linksByWorkdesk: Readonly<
    Record<
      string,
      {
        loaded: boolean;
        links: readonly MobileWorkdeskLink[];
        targets: readonly MobileWorkdeskLinkTarget[];
        messages: readonly MobileWorkdeskLinkMessage[];
      }
    >
  >;
  /** Scheduled tasks per workdeskId. */
  schedulesByWorkdesk: Readonly<Record<string, { loaded: boolean; items: readonly MobileScheduleSummary[] }>>;
  /** Full schedule detail (with run history) by `${workdeskId}|${scheduleId}`. */
  scheduleDetails: Readonly<Record<string, { loading: boolean; schedule: MobileScheduleDetail | null }>>;
  /** Schedule run logs by `${workdeskId}|${scheduleId}|${runId}`. */
  scheduleLogs: Readonly<Record<string, { loading: boolean; log: string | null; truncated?: boolean }>>;
  /** Pictures by `${terminalId}|${ref}`. */
  images: Readonly<Record<string, ImageState>>;
  /** Signed pull-on-wake requests (both persisted on Mac and held on phone while Mac is asleep). */
  pullIntents: readonly MobilePullIntent[];
  /** Short return summary of what finished, what needs review, and what failed. */
  awaySummary: MobileAwaySummary | null;
  /** Other hosts this one is connected to, by an introduction from a phone. */
  peers: readonly HostPeer[];
  /** Read-only usage snapshots cached per rangeKey (`period:start:end`) for offline "As of ..." fallback. */
  usageByRange: UsageByRange;
  /** A short line for the person when something went wrong, cleared once seen. */
  notice: string | null;
}

export interface MacLinkDeps {
  keys: PhoneKeys;
  deviceName: string;
  /** Apple's test push service (development builds) or the real one. */
  pushSandbox: boolean;
  /** When false (used by MultiHostManager), the caller owns Keychain registry persistence. */
  persistToKeychain?: boolean;
  /** Optional initial paired Mac when managed by MultiHostManager. */
  initialPaired?: PairedMac | null;
  initialChannel?: "dev";
  initialAlertsEnabled?: boolean;
  initialLastSeenAt?: string;
  onPairedChange?: (paired: PairedMac | null, channel?: "dev") => void;
  onMacSeenAt?: (iso: string) => void;
  /** Where the last usage a Mac sent is kept between launches. Left out: nowhere. */
  usageCache?: UsageCacheStore;
  /** Where messages the Mac hasn't saved yet are kept between launches. Left out: nowhere. */
  sendCache?: SendCacheStore;
  connect?: (url: string) => Socket;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  newId?: () => string;
}

const EMPTY_CHAT: ChatView = { messages: [], running: false, asks: [], activity: null, pending: [], loaded: false };

/** Frames bigger than this aren't queued by the relay while the Mac is away, so they wait on the phone. */
const RELAY_QUEUE_LIMIT = 60_000;
const PAIR_TIMEOUT_MS = 20_000;
const VOICE_TIMEOUT_MS = 15_000;
const IMAGE_CACHE = 40;

export class MacLink {
  private state: LinkState;
  private readonly listeners = new Set<() => void>();
  private relay: Relay | null = null;
  private pushToken: { token: string; sandbox: boolean } | null = null;
  /** Where this phone can be rung like a phone call. Null until the phone has said whether it wants that. */
  private voipToken: { token: string | null; sandbox: boolean } | null = null;
  /** The relay connection open now; the ring token goes straight onto it, like the alert token does. */
  private relaySocket: Socket | null = null;
  private pairing: { resolve(w: Extract<MobileWire, { kind: "pair_result" }>): void; reject(e: Error): void } | null = null;
  private readonly voiceWaiters = new Map<string, { resolve(v: { readBack: string; token: string }): void; reject(e: Error): void }>();
  /** Sends awaiting the Mac's `result`, by seq. */
  private readonly sendsBySeq = new Map<
    number,
    {
      terminalId: string;
      localId?: string;
      askDismissed?: boolean;
      taskRef?: { workdeskId: string; taskId: string };
      silentUnsupported?: boolean;
      usageRangeKey?: string;
      /** Pagination trackers cleared on refusal so spinners never hang. */
      olderTerminalId?: string;
      pastListWorkdeskId?: string;
      pastSessionKey?: string;
      /** Shown here before the Mac agreed: read the chat again if it didn't. */
      resync?: boolean;
    }
  >();
  /** In-flight cursor guards for history pagination so scroll bounces and stale replies never corrupt state. */
  private readonly olderInFlight = new Map<string, number>();
  private readonly pastListInFlight = new Map<string, number>();
  private readonly pastOpenInFlight = new Map<string, { mode: "initial" | "older"; before?: number }>();
  /** Ranges whose numbers are asked for once the accounts have come, by range key. */
  private readonly usageAsked = new Map<string, NormalizedUsageRelayRangeV1>();
  /** Waiters for spawn_agent, resolved when `agent_spawned` or an error `result` arrives. */
  private readonly spawnWaiters = new Map<number, { resolve(t: MobileThread): void; reject(e: Error): void }>();
  private lastSpawnSeq: number | null = null;
  /** Waiters for assign_manager, resolved when `manager_assigned` or an error `result` arrives. */
  private readonly managerWaiters = new Map<number, { resolve(t: MobileThread): void; reject(e: Error): void }>();
  private lastManagerSeq: number | null = null;
  private lastHostCard: HostCard | null = null;
  /** Waiters for void RPC commands (start_chat, remove_manager), resolved on `result`. */
  private readonly actionWaiters = new Map<number, { resolve(): void; reject(e: Error): void }>();
  /** The chat currently visible on screen, so reconnect/foreground resyncs it automatically. */
  private activeChatId: string | null = null;
  private greetAgain = false;
  /** Messages the Mac hasn't answered for, in order: held while it's away, or sent and waiting to hear. */
  private outgoing: OutgoingSend[] = [];
  /** Signed pull-on-wake requests held on the phone while the Mac is asleep. */
  private heldPulls: Array<{
    intent: MobilePullIntent;
    cmd: Extract<MobileCommand, { type: "request_pull_on_wake" }>;
  }> = [];
  /** Last pull intents received from the Mac (merged with heldPulls for display). */
  private serverPullIntents: readonly MobilePullIntent[] = [];
  /** Which chats have had a `thread` event: their old `chat`/`delta` events are ignored. */
  private readonly threaded = new Set<string>();
  /**
   * What each board-task request is, by `${requestId}|${questionId}`, for Macs
   * that send finished work, live permissions (`allow`), or `stuck` notices as
   * if they were questions. Read from the task itself.
   */
  private readonly requestKinds = new Map<string, "question" | "check" | "allow" | "stuck">();
  /** Tasks being read for that. */
  private readonly kindsAsked = new Set<string>();
  /** Legacy streaming text for a Mac that doesn't send threads. */
  private readonly legacyStream = new Map<string, string>();
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;
  private readonly newId: () => string;
  private readonly persistToKeychain: boolean;
  private sessionOpen = false;

  constructor(private readonly deps: MacLinkDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    this.persistToKeychain = deps.persistToKeychain !== false;
    let n = 0;
    this.newId = deps.newId ?? (() => `local-${this.now().toString(36)}-${(n++).toString(36)}`);
    let paired: PairedMac | null = deps.initialPaired ?? null;
    if (this.persistToKeychain && paired === null && deps.initialPaired === undefined) {
      try {
        const json = deps.keys.pairedMac();
        if (json) {
          const parsed = JSON.parse(json) as Record<string, unknown>;
          if (parsed.schemaVersion === 1 && Array.isArray(parsed.devices)) {
            const first = (parsed.devices.find((d: { macId?: string }) => d.macId === parsed.activeDeviceId) ?? parsed.devices[0]) as PairedMac | undefined;
            paired = first ?? null;
          } else {
            paired = parsed as unknown as PairedMac;
          }
        }
      } catch {
        paired = null;
      }
    }
    this.state = {
      paired,
      connection: { kind: "idle" },
      macOnline: false,
      ...(deps.initialLastSeenAt ? { lastSeenAt: deps.initialLastSeenAt } : {}),
      ...(deps.initialChannel ? { channel: deps.initialChannel } : {}),
      alertsEnabled: deps.initialAlertsEnabled ?? deps.initialChannel !== "dev",
      managers: [],
      workdesksLoaded: false,
      workdesks: [],
      activeWorkdeskId: null,
      lastChatId: null,
      macFeatures: null,
      macSupportsV2: false,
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
  }

  // ── Store ────────────────────────────────────────────────────

  getState = (): LinkState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(patch: Partial<LinkState>): void {
    this.state = { ...this.state, ...patch };
    // Nothing more is coming from a Mac that's gone; what it already sent stays.
    if (patch.macOnline === false && Object.values(this.state.usageByRange).some((u) => u.loading || u.activityLoading)) {
      this.state.usageByRange = usageSettled(this.state.usageByRange);
    }
    for (const l of this.listeners) l();
  }

  private patchChat(terminalId: string, fn: (c: ChatView) => ChatView): void {
    const chat = fn(this.state.chats[terminalId] ?? EMPTY_CHAT);
    this.set({ chats: { ...this.state.chats, [terminalId]: chat } });
  }

  chat(terminalId: string): ChatView {
    return this.state.chats[terminalId] ?? EMPTY_CHAT;
  }

  /** A short line for the person, from the screens (a photo too big, a permission off). */
  showNotice(words: string): void {
    this.notify(words);
  }

  clearNotice(): void {
    if (this.state.notice) this.set({ notice: null });
  }

  /** Dev-only: loads a preview snapshot into the store for local Simulator UI QA. */
  loadDevState(patch: Partial<LinkState>): void {
    this.set(patch);
  }

  private notify(words: string): void {
    this.set({ notice: words });
  }

  // ── Relay ────────────────────────────────────────────────────

  private openRelay(relayUrl: string, roomId: string, invite: string | null): Relay {
    const relay = new Relay({
      relayUrl,
      roomId,
      invite,
      keys: this.deps.keys,
      deviceName: this.deps.deviceName,
      onWire: (w) => this.receive(w),
      onState: (s) => this.relayChanged(relay, s),
      onMacOnline: (online, seenAt) => this.macOnlineChanged(online, seenAt),
      connect: (url) => (this.relaySocket = this.deps.connect?.(url) ?? (new WebSocket(url) as unknown as Socket)),
      now: this.deps.now,
      setTimer: this.deps.setTimer,
      clearTimer: this.deps.clearTimer,
    });
    if (this.pushToken && this.state.alertsEnabled) relay.setPushToken(this.pushToken.token, this.pushToken.sandbox);
    relay.start();
    return relay;
  }

  private relayChanged(relay: Relay, s: RelayState): void {
    if (relay !== this.relay) return;
    const paired = this.state.paired;
    switch (s.kind) {
      case "connecting":
        // Until the room lets the phone back in, nobody knows if the Mac is there.
        if (paired) this.set({ connection: { kind: "connecting" }, macOnline: false });
        this.answersLost();
        return;
      case "live":
        // Every time: the token or the switch may have changed while it was away.
        this.sendVoipToken(relay);
        if (paired) {
          this.set({ connection: { kind: "live" } });
          if (this.activeChatId) this.openChat(this.activeChatId);
        }
        return;
      case "stopped":
        if (paired) this.set({ connection: { kind: "idle" }, macOnline: false });
        return;
      case "refused":
        if (this.pairing) this.failPairing(new Error(s.why));
        else this.set({ connection: { kind: "failed", why: s.why }, macOnline: false });
        return;
    }
  }

  private macOnlineChanged(online: boolean, seenAt?: number): void {
    if (!online) {
      this.answersLost();
      // Its greeting went to nobody: without the answer, this phone doesn't know what the Mac can do.
      if (this.state.macFeatures === null) this.greetAgain = true;
    }
    const iso = seenAt ? new Date(seenAt).toISOString() : online ? new Date(this.now()).toISOString() : this.state.lastSeenAt;
    this.set({ macOnline: online, ...(iso ? { lastSeenAt: iso } : {}) });
    if (iso) this.deps.onMacSeenAt?.(iso);
    if (online) {
      if (this.greetAgain) {
        this.greetAgain = false;
        this.greet();
      }
      this.flushHeld();
      if (this.activeChatId) this.openChat(this.activeChatId);
    }
  }

  /** Where Apple push reaches this phone; the relay keeps it so the Mac can wake the phone. */
  setPushToken(token: string, sandbox = this.deps.pushSandbox): void {
    this.pushToken = { token, sandbox };
    if (this.state.alertsEnabled) this.relay?.setPushToken(token, sandbox);
    else this.relay?.setPushToken(null, sandbox);
  }

  /** Where a call reaches this phone while it's locked. Null stops the ringing at once. */
  setVoipToken(token: string | null, sandbox: boolean): void {
    this.voipToken = { token, sandbox };
    this.sendVoipToken();
  }

  /** A Mac whose alerts are off doesn't ring either. */
  private sendVoipToken(relay = this.relay): void {
    if (!this.voipToken || !relay?.isLive) return;
    const token = this.state.alertsEnabled ? this.voipToken.token : null;
    try {
      this.relaySocket?.send(JSON.stringify({ t: "apns_voip", token, sandbox: this.voipToken.sandbox }));
    } catch {
      // It just closed: the next connection sends it.
    }
  }

  /** Enable or mute push alerts for this specific Mac. */
  setAlertsEnabled(enabled: boolean): void {
    if (this.state.alertsEnabled === enabled) return;
    this.set({ alertsEnabled: enabled });
    if (!this.relay) return;
    this.sendVoipToken();
    if (enabled && this.pushToken) this.relay.setPushToken(this.pushToken.token, this.pushToken.sandbox);
    else if (!enabled) this.relay.setPushToken(null, this.pushToken?.sandbox ?? this.deps.pushSandbox);
  }

  // ── Pairing ──────────────────────────────────────────────────

  /** Pairs with the Mac whose QR code was scanned in Feynest's Settings > Phone. */
  async pair(mac: PairInvite): Promise<void> {
    const code = normaliseCode(mac.code);
    if (code.length !== 9) throw new Error("That QR code isn't a Feynest pairing code. Make a new one on your Mac.");
    // A new pairing replaces the old one.
    this.stopRelay();
    if (this.state.paired) this.deps.keys.closeSession(this.state.paired.macId);
    this.sessionOpen = false;

    const relay = this.openRelay(mac.relayUrl, mac.roomId, mac.invite);
    this.relay = relay;
    const { keys } = this.deps;
    const deviceId = keys.deviceId();
    const agreeKey = keys.agreePublicKey();
    const faceIdKey = keys.faceIdPublicKey();
    const proof = keys.hmac(code, pairingTranscript({ macId: mac.macId, deviceId, agreeKey, faceIdKey }));

    let reply: Extract<MobileWire, { kind: "pair_result" }>;
    try {
      reply = await new Promise((resolve, reject) => {
        const timer = this.setTimer(
          () => this.failPairing(new Error("Your Mac didn't answer. Check that Feynest is open, Phone access is on, and the code is still showing.")),
          PAIR_TIMEOUT_MS,
        );
        const done = <T,>(f: (v: T) => void) => (v: T) => {
          this.clearTimer(timer);
          f(v);
        };
        this.pairing = { resolve: done(resolve), reject: done(reject) };
        relay.send({ kind: "pair_request", deviceId, deviceName: this.deps.deviceName.slice(0, 64), agreeKey, faceIdKey, proof });
      });
    } catch (e) {
      this.stopRelay();
      throw e;
    }
    if (!reply.ok) {
      this.stopRelay();
      throw new Error(pairingWords(reply.reason));
    }
    const expected = keys.hmac(code, pairingReplyTranscript({ macId: mac.macId, deviceId, macAgreeKey: reply.macAgreeKey }));
    if (expected !== reply.proof) {
      this.stopRelay();
      throw new Error("That reply didn't come from the Mac showing this code, so I didn't pair.");
    }
    const paired: PairedMac = { macId: mac.macId, macName: mac.macName, macAgreeKey: reply.macAgreeKey, roomId: mac.roomId, relayUrl: mac.relayUrl };
    if (!keys.openSession(paired.macId, paired.macAgreeKey)) {
      this.stopRelay();
      throw new Error("Your Mac's key didn't check out, so I didn't pair.");
    }
    this.sessionOpen = true;
    if (this.persistToKeychain) keys.setPairedMac(JSON.stringify(paired));
    keys.resetSeq(paired.macId);
    this.threaded.clear();
    this.olderInFlight.clear();
    this.pastListInFlight.clear();
    this.pastOpenInFlight.clear();
    const channel = mac.channel === "dev" ? ("dev" as const) : undefined;
    const alertsEnabled = channel !== "dev";
    this.set({
      paired,
      connection: { kind: "live" },
      ...(channel ? { channel } : { channel: undefined }),
      alertsEnabled,
      lastSeenAt: new Date(this.now()).toISOString(),
      managers: [],
      workdesksLoaded: false,
      workdesks: [],
      activeWorkdeskId: null,
      lastChatId: null,
      macFeatures: null,
      macSupportsV2: false,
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
    });
    this.sendVoipToken();
    if (!alertsEnabled) this.relay?.setPushToken(null, this.pushToken?.sandbox ?? this.deps.pushSandbox);
    else if (this.pushToken) this.relay?.setPushToken(this.pushToken.token, this.pushToken.sandbox);
    this.deps.onPairedChange?.(paired, channel);
    this.greet();
  }

  private failPairing(e: Error): void {
    const p = this.pairing;
    this.pairing = null;
    p?.reject(e);
  }

  async unpair(): Promise<void> {
    // Two-sided disconnect: notify the Mac + clear APNs token + leave the relay room before removing locally.
    if (this.relay && this.state.paired && this.sessionOpen) {
      if (this.state.macOnline) {
        this.send({ type: "unpair" });
      }
      const relay = this.relay;
      this.voipToken = { token: null, sandbox: this.voipToken?.sandbox ?? false };
      this.sendVoipToken();
      this.relay = null;
      relay.leave();
    } else {
      this.stopRelay();
    }
    if (this.state.paired) {
      this.deps.keys.closeSession(this.state.paired.macId);
      this.deps.usageCache?.clear(this.state.paired.macId);
      this.deps.sendCache?.clear(this.state.paired.macId);
    }
    this.usageAsked.clear();
    this.sessionOpen = false;
    if (this.persistToKeychain) this.deps.keys.clearPairedMac();
    this.outgoing = [];
    this.sendsBySeq.clear();
    this.threaded.clear();
    this.olderInFlight.clear();
    this.pastListInFlight.clear();
    this.pastOpenInFlight.clear();
    this.set({
      paired: null,
      connection: { kind: "idle" },
      macOnline: false,
      channel: undefined,
      managers: [],
      workdesksLoaded: false,
      workdesks: [],
      activeWorkdeskId: null,
      lastChatId: null,
      macFeatures: null,
      macSupportsV2: false,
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
      usageByRange: {},
    });
    this.deps.onPairedChange?.(null);
  }

  // ── Connecting ───────────────────────────────────────────────

  connect(): void {
    const paired = this.state.paired;
    if (!paired) return;
    if (this.relay) {
      // Already trying: try again now rather than after the wait.
      this.relay.nudge();
      return;
    }
    if (!this.sessionOpen) {
      if (!this.deps.keys.openSession(paired.macId, paired.macAgreeKey)) {
        this.set({ connection: { kind: "failed", why: "This phone's key for your Mac is gone. Pair again from Feynest's Settings > Phone." } });
        return;
      }
      this.sessionOpen = true;
      const saved = this.deps.usageCache ? readSavedUsage(this.deps.usageCache, this.deps.keys, paired.macId) : {};
      if (Object.keys(saved).length > 0) this.set({ usageByRange: { ...saved, ...this.state.usageByRange } });
      this.restoreSends(paired.macId);
    }
    try {
      this.relay = this.openRelay(paired.relayUrl, paired.roomId, null);
    } catch {
      this.set({ connection: { kind: "failed", why: "Can't reach your Mac right now." } });
      return;
    }
    // Held until the room lets the phone in, then sent.
    this.greet();
  }

  disconnect(): void {
    this.stopRelay();
    if (this.state.paired) this.set({ connection: { kind: "idle" }, macOnline: false });
  }

  private stopRelay(): void {
    const relay = this.relay;
    this.relay = null;
    relay?.stop();
    this.answersLost();
  }

  private greet(): void {
    this.send({ type: "hello" });
    this.send({ type: "list_managers" });
    const wdSeq = this.send({ type: "list_workdesks" });
    if (wdSeq !== null) this.sendsBySeq.set(wdSeq, { terminalId: "", silentUnsupported: true });
    this.send({ type: "list_asks" });
  }

  // ── Commands ─────────────────────────────────────────────────

  refresh(): void {
    if (!this.relay) this.connect();
    this.send({ type: "list_managers" });
    const wdSeq = this.send({ type: "list_workdesks" });
    if (wdSeq !== null) this.sendsBySeq.set(wdSeq, { terminalId: "", silentUnsupported: true });
    this.send({ type: "list_asks" });
    if (this.activeChatId) this.openChat(this.activeChatId);
  }

  selectWorkdesk(workdeskId: string): void {
    if (this.state.activeWorkdeskId !== workdeskId) {
      this.set({ activeWorkdeskId: workdeskId });
    }
  }

  /** Marks which chat is currently open on screen so reconnect/foreground refreshes it. */
  setActiveChat(terminalId: string | null): void {
    this.activeChatId = terminalId;
    if (terminalId) {
      const wd = this.state.workdesks.find((w) => w.threads.some((t) => t.terminalId === terminalId));
      this.set({
        lastChatId: terminalId,
        ...(wd && wd.workdeskId !== this.state.activeWorkdeskId ? { activeWorkdeskId: wd.workdeskId } : {}),
      });
      this.openChat(terminalId);
    }
  }

  loadTasks(workdeskId: string): void {
    const seq = this.send({ type: "list_tasks", workdeskId });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
  }

  loadAllTasks(): void {
    for (const wd of this.state.workdesks) {
      this.loadTasks(wd.workdeskId);
    }
  }

  loadTaskDetail(workdeskId: string, taskId: string): void {
    const key = `${workdeskId}|${taskId}`;
    const prev = this.state.taskDetails[key];
    this.set({ taskDetails: { ...this.state.taskDetails, [key]: { loading: true, task: prev?.task ?? null } } });
    const seq = this.send({ type: "get_task", workdeskId, taskId });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
  }

  createTask(workdeskId: string, title: string, body?: string): boolean {
    const clean = title.trim();
    if (!clean) return false;
    const seq = this.send({
      type: "create_task",
      workdeskId,
      title: clean.slice(0, 200),
      ...(body?.trim() ? { body: body.trim().slice(0, 4000) } : {}),
    });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  startTask(workdeskId: string, taskId: string, terminalId?: string): boolean {
    const seq = this.send({
      type: "start_task",
      workdeskId,
      taskId,
      ...(terminalId ? { terminalId } : {}),
    });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  replyTask(workdeskId: string, taskId: string, text: string, via: Via = "typed"): boolean {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const key = `${workdeskId}|${taskId}`;
    const prev = this.state.taskDetails[key];
    if (prev?.task) {
      const optimistic = {
        id: `local-${this.now().toString(36)}`,
        at: new Date(this.now()).toISOString(),
        byName: "You",
        text: trimmed.slice(0, 1200),
      };
      this.set({
        taskDetails: {
          ...this.state.taskDetails,
          [key]: { loading: false, task: { ...prev.task, messages: [...prev.task.messages, optimistic] } },
        },
      });
    }
    const seq = this.send({ type: "reply_task", workdeskId, taskId, text: trimmed.slice(0, 4000), via });
    if (seq === null) {
      if (prev?.task) this.loadTaskDetail(workdeskId, taskId);
      return false;
    }
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  answerTaskRequest(workdeskId: string, taskId: string, requestId: string, text: string, via: Via = "tap"): boolean {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const key = `${workdeskId}|${taskId}`;
    const prev = this.state.taskDetails[key];
    const req = prev?.task?.requests.find((r) => r.id === requestId);
    if (req?.kind === "allow") {
      this.notify("Approve this permission in the agent's chat or terminal on your Mac.");
      return false;
    }
    if (req?.kind === "stuck") {
      this.notify("This agent is stuck — open its chat, reply to the task, or start it over.");
      return false;
    }
    const check = req?.kind === "check";
    if (check && !this.can("task_checks")) {
      // This Mac takes no answer about finished work: its agent hears it in its own chat.
      const to = prev?.task?.ownerTerminalId;
      if (saysLooksGood(trimmed)) return this.completeTask(workdeskId, taskId, true);
      if (to) return this.say(to, `T-${prev!.task!.n} isn't finished yet. ${trimmed}`, via);
      this.notify("Nobody is on that task to send it back to.");
      return false;
    }
    if (prev?.task) {
      const nextRequests = prev.task.requests.filter((r) => r.id !== requestId);
      this.set({
        taskDetails: {
          ...this.state.taskDetails,
          [key]: {
            loading: false,
            task: { ...prev.task, requests: nextRequests, openRequests: nextRequests.length },
          },
        },
      });
    }
    const seq = this.send({ type: "answer_task_request", workdeskId, taskId, requestId, text: trimmed.slice(0, 1000), via });
    if (seq !== null) {
      this.sendsBySeq.set(seq, { terminalId: "", askDismissed: true, taskRef: { workdeskId, taskId } });
      return true;
    }
    if (prev?.task) {
      this.set({
        taskDetails: {
          ...this.state.taskDetails,
          [key]: { loading: false, task: prev.task },
        },
      });
    }
    return false;
  }

  loadArtifacts(workdeskId: string): void {
    const seq = this.send({ type: "list_artifacts", workdeskId });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
  }

  loadAllArtifacts(): void {
    for (const wd of this.state.workdesks) {
      this.loadArtifacts(wd.workdeskId);
    }
  }

  loadArtifactPreview(workdeskId: string, key: string, theme: "dark" | "light" = "dark"): void {
    const cacheKey = `${workdeskId}|${key}`;
    const have = this.state.artifactPreviews[cacheKey];
    if (have && have.state === "loading") return;
    const seq = this.send({ type: "get_artifact_preview", workdeskId, key, theme });
    if (seq === null) return;
    this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
    this.set({ artifactPreviews: { ...this.state.artifactPreviews, [cacheKey]: { state: "loading" } } });
  }

  loadNotes(workdeskId: string): void {
    const seq = this.send({ type: "list_notes", workdeskId });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
  }

  completeTask(workdeskId: string, taskId: string, done: boolean): boolean {
    const seq = this.send({ type: "complete_task", workdeskId, taskId, done });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  resolveThenClause(workdeskId: string, taskId: string, clauseId: string, action: "approve" | "dismiss"): boolean {
    const seq = this.send({ type: "resolve_then_clause", workdeskId, taskId, clauseId, action });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  loadWorkdeskLinks(workdeskId: string): void {
    const seq = this.send({ type: "list_workdesk_links", workdeskId });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
  }

  createWorkdeskLink(opts: {
    workdeskId: string;
    partnerHostId: string;
    partnerWorkdeskId: string;
    whoCanStart?: MobileLinkWhoCanStart;
    canSend?: MobileLinkCanSend;
    whenAsleep?: MobileLinkWhenAsleep;
  }): boolean {
    const seq = this.send({ type: "create_workdesk_link", userApproved: true, ...opts });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  updateWorkdeskLink(opts: {
    workdeskId: string;
    linkId: string;
    whoCanStart?: MobileLinkWhoCanStart;
    canSend?: MobileLinkCanSend;
    whenAsleep?: MobileLinkWhenAsleep;
  }): boolean {
    const seq = this.send({ type: "update_workdesk_link", ...opts });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  removeWorkdeskLink(workdeskId: string, linkId: string): boolean {
    const seq = this.send({ type: "remove_workdesk_link", workdeskId, linkId });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  sendToLinkedWorkdesk(workdeskId: string, toHostId: string, toWorkdeskId: string, body: string): boolean {
    const trimmed = body.trim();
    if (!trimmed) return false;
    const seq = this.send({ type: "send_to_linked_workdesk", workdeskId, toHostId, toWorkdeskId, body: trimmed.slice(0, 16_000) });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  resolveAsleepLinkMessage(workdeskId: string, messageId: string, action: "wake" | "hold"): boolean {
    const seq = this.send({ type: "resolve_asleep_link_message", workdeskId, messageId, action });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  loadSchedules(workdeskId: string): void {
    const seq = this.send({ type: "list_schedules", workdeskId });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
  }

  loadAllSchedules(): void {
    for (const wd of this.state.workdesks) {
      this.loadSchedules(wd.workdeskId);
    }
  }

  loadScheduleDetail(workdeskId: string, scheduleId: string): void {
    const key = `${workdeskId}|${scheduleId}`;
    const existing = this.state.scheduleDetails[key];
    this.set({ scheduleDetails: { ...this.state.scheduleDetails, [key]: { loading: true, schedule: existing?.schedule ?? null } } });
    const seq = this.send({ type: "get_schedule", workdeskId, scheduleId });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
  }

  loadScheduleLog(workdeskId: string, scheduleId: string, runId: string): void {
    const key = `${workdeskId}|${scheduleId}|${runId}`;
    const existing = this.state.scheduleLogs[key];
    this.set({ scheduleLogs: { ...this.state.scheduleLogs, [key]: { loading: true, log: existing?.log ?? null, truncated: existing?.truncated } } });
    const seq = this.send({ type: "get_schedule_log", workdeskId, scheduleId, runId });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
  }

  runScheduleNow(workdeskId: string, scheduleId: string): boolean {
    const seq = this.send({ type: "run_schedule_now", workdeskId, scheduleId });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  toggleSchedule(workdeskId: string, scheduleId: string, enabled: boolean): boolean {
    const seq = this.send({ type: "toggle_schedule", workdeskId, scheduleId, enabled });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "" });
    return true;
  }

  spawnAgent(opts: { workdeskId: string; folderId: string; agent: MobileSpawnableAgent; name?: string; prompt?: string }): Promise<MobileThread> {
    return new Promise((resolve, reject) => {
      const seq = this.send({ type: "spawn_agent", ...opts });
      if (seq === null) {
        reject(new Error("Your Mac isn't connected."));
        return;
      }
      const timer = this.setTimer(() => {
        if (this.spawnWaiters.has(seq)) {
          this.spawnWaiters.delete(seq);
          reject(new Error("Your Mac didn't respond in time."));
        }
      }, 20_000);
      this.lastSpawnSeq = seq;
      this.spawnWaiters.set(seq, {
        resolve: (t) => {
          this.clearTimer(timer);
          resolve(t);
        },
        reject: (e) => {
          this.clearTimer(timer);
          reject(e);
        },
      });
    });
  }

  /**
   * Starts a vendor Cloud session while the Mac is awake. Never falls back to a
   * local spawn on older Macs, and refuses providers whose `create` isn't proven.
   */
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
    if (!this.state.paired) return Promise.reject(new Error("Your Mac isn't connected."));
    if (!this.can("cloud_sessions")) return Promise.reject(new Error(refusalWords("unsupported")));
    if (!this.state.macOnline) return Promise.reject(new Error("Your Mac must be awake to start a Cloud session."));
    if (!isCloudCreateProven(opts.provider)) return Promise.reject(new Error("This provider does not have a proven Cloud launch."));
    return new Promise((resolve, reject) => {
      const seq = this.send({ type: "spawn_cloud_agent", ...opts });
      if (seq === null) {
        reject(new Error("Your Mac isn't connected."));
        return;
      }
      const timer = this.setTimer(() => {
        if (this.spawnWaiters.has(seq)) {
          this.spawnWaiters.delete(seq);
          reject(new Error("Your Mac didn't respond in time."));
        }
      }, 25_000);
      this.lastSpawnSeq = seq;
      this.spawnWaiters.set(seq, {
        resolve: (t) => {
          this.clearTimer(timer);
          resolve(t);
        },
        reject: (e) => {
          this.clearTimer(timer);
          reject(e);
        },
      });
    });
  }

  /** Wakes an unstarted chat-mode agent, or moves a chat-capable PTY worker into Chat mode. */
  startChat(terminalId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const seq = this.send({ type: "start_chat", terminalId });
      if (seq === null) {
        reject(new Error("Your Mac isn't connected."));
        return;
      }
      const timer = this.setTimer(() => {
        if (this.actionWaiters.has(seq)) {
          this.actionWaiters.delete(seq);
          reject(new Error("Your Mac didn't respond in time."));
        }
      }, 25_000);
      this.actionWaiters.set(seq, {
        resolve: () => {
          this.clearTimer(timer);
          resolve();
        },
        reject: (e) => {
          this.clearTimer(timer);
          reject(e);
        },
      });
    });
  }

  /** Assigns or reassigns a workdesk's manager (seat an existing agent or start a fresh one). */
  assignManager(opts: {
    workdeskId: string;
    terminalId?: string;
    folderId?: string;
    agent?: MobileSpawnableAgent;
    name?: string;
  }): Promise<MobileThread> {
    return new Promise((resolve, reject) => {
      const seq = this.send({ type: "assign_manager", ...opts });
      if (seq === null) {
        reject(new Error("Your Mac isn't connected."));
        return;
      }
      const timer = this.setTimer(() => {
        if (this.managerWaiters.has(seq)) {
          this.managerWaiters.delete(seq);
          reject(new Error("Your Mac didn't respond in time."));
        }
      }, 25_000);
      this.lastManagerSeq = seq;
      this.managerWaiters.set(seq, {
        resolve: (t) => {
          this.clearTimer(timer);
          resolve(t);
        },
        reject: (e) => {
          this.clearTimer(timer);
          reject(e);
        },
      });
    });
  }

  /** Removes the workdesk's manager seat while keeping agents running. */
  removeManager(workdeskId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const seq = this.send({ type: "remove_manager", workdeskId });
      if (seq === null) {
        reject(new Error("Your Mac isn't connected."));
        return;
      }
      const timer = this.setTimer(() => {
        if (this.actionWaiters.has(seq)) {
          this.actionWaiters.delete(seq);
          reject(new Error("Your Mac didn't respond in time."));
        }
      }, 15_000);
      this.actionWaiters.set(seq, {
        resolve: () => {
          this.clearTimer(timer);
          resolve();
        },
        reject: (e) => {
          this.clearTimer(timer);
          reject(e);
        },
      });
    });
  }

  openChat(terminalId: string): void {
    this.send({ type: "open_chat", terminalId });
  }

  /** Loads the next (or first, when `reset: true`) batch of settled past sessions for a workdesk. */
  loadPastSessions(workdeskId: string, opts?: { reset?: boolean; limit?: number }): boolean {
    if (this.state.macFeatures !== null && !this.can("history_pagination")) return false;
    const prev = this.state.pastSessionsByWorkdesk[workdeskId];
    const reset = opts?.reset === true;
    if (!reset && prev?.loaded && !prev.hasMore) return false;
    const offset = reset ? 0 : (prev?.entries.length ?? 0);
    if (this.pastListInFlight.get(workdeskId) === offset) return false;
    const limit = opts?.limit ?? 40;
    const seq = this.send({ type: "list_past_sessions", workdeskId, offset, limit });
    if (seq === null) return false;
    this.pastListInFlight.set(workdeskId, offset);
    this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true, pastListWorkdeskId: workdeskId });
    this.set({
      pastSessionsByWorkdesk: {
        ...this.state.pastSessionsByWorkdesk,
        [workdeskId]: {
          entries: prev?.entries ?? [],
          total: prev?.total ?? 0,
          hasMore: prev?.hasMore ?? false,
          loaded: prev?.loaded ?? false,
          loading: true,
          error: null,
        },
      },
    });
    return true;
  }

  /** Loads the next older page of messages for a live chat (`before` is an exclusive 0-based index). */
  loadOlderMessages(terminalId: string, limit = 40): boolean {
    if (this.state.macFeatures !== null && !this.can("history_pagination")) return false;
    const chat = this.chat(terminalId);
    if (!chat.hasOlder || chat.loadingOlder) return false;
    const before = chat.nextBefore;
    if (typeof before !== "number" || !Number.isInteger(before) || before <= 0) return false;
    if (this.olderInFlight.get(terminalId) === before) return false;
    const seq = this.send({ type: "load_older_messages", terminalId, before, limit });
    if (seq === null) return false;
    this.olderInFlight.set(terminalId, before);
    this.sendsBySeq.set(seq, { terminalId, silentUnsupported: true, olderTerminalId: terminalId });
    this.patchChat(terminalId, (c) => ({ ...c, loadingOlder: true }));
    return true;
  }

  /** Opens a read-only past session, or loads its next older batch when `loadOlder: true`. */
  openPastSession(workdeskId: string, sessionKey: string, opts?: { loadOlder?: boolean; limit?: number }): boolean {
    if (this.state.macFeatures !== null && !this.can("history_pagination")) return false;
    const key = `${workdeskId}|${sessionKey}`;
    const prev = this.state.pastSessions[key];
    const limit = opts?.limit ?? 40;
    if (opts?.loadOlder) {
      if (!prev?.loaded || !prev.hasMore || prev.loadingOlder) return false;
      const before = prev.nextBefore;
      if (typeof before !== "number" || !Number.isInteger(before) || before <= 0) return false;
      if (this.pastOpenInFlight.has(key)) return false;
      const seq = this.send({ type: "open_past_session", workdeskId, sessionKey, before, limit });
      if (seq === null) return false;
      this.pastOpenInFlight.set(key, { mode: "older", before });
      this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true, pastSessionKey: key });
      this.set({
        pastSessions: {
          ...this.state.pastSessions,
          [key]: { ...prev, loadingOlder: true, error: null },
        },
      });
      return true;
    }
    if (this.pastOpenInFlight.has(key)) return false;
    const seq = this.send({ type: "open_past_session", workdeskId, sessionKey, limit });
    if (seq === null) return false;
    this.pastOpenInFlight.set(key, { mode: "initial" });
    this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true, pastSessionKey: key });
    this.set({
      pastSessions: {
        ...this.state.pastSessions,
        [key]: {
          workdeskId,
          sessionKey,
          messages: prev?.messages ?? [],
          nextBefore: prev?.nextBefore,
          hasMore: prev?.hasMore ?? false,
          loaded: prev?.loaded ?? false,
          loading: true,
          loadingOlder: false,
          error: null,
        },
      },
    });
    return true;
  }

  /** Resumes a settled past session as a live chat on the Mac and resolves with its new thread. */
  continuePastSession(workdeskId: string, sessionKey: string): Promise<MobileThread> {
    if (!this.state.paired) return Promise.reject(new Error("Your Mac isn't connected."));
    if (this.state.macFeatures !== null && !this.can("history_pagination")) {
      return Promise.reject(new Error(refusalWords("unsupported")));
    }
    if (!this.state.macOnline) return Promise.reject(new Error("Your Mac must be awake to continue this chat."));
    return new Promise((resolve, reject) => {
      const seq = this.send({ type: "continue_past_session", workdeskId, sessionKey });
      if (seq === null) {
        reject(new Error("Your Mac isn't connected."));
        return;
      }
      const timer = this.setTimer(() => {
        if (this.spawnWaiters.has(seq)) {
          this.spawnWaiters.delete(seq);
          if (this.lastSpawnSeq === seq) this.lastSpawnSeq = null;
          reject(new Error("Your Mac didn't respond in time."));
        }
      }, 25_000);
      this.lastSpawnSeq = seq;
      this.spawnWaiters.set(seq, {
        resolve: (t) => {
          this.clearTimer(timer);
          const bucket = this.state.pastSessionsByWorkdesk[workdeskId];
          if (bucket && bucket.entries.some((e) => e.sessionKey === sessionKey)) {
            const entries = bucket.entries.filter((e) => e.sessionKey !== sessionKey);
            this.set({
              pastSessionsByWorkdesk: {
                ...this.state.pastSessionsByWorkdesk,
                [workdeskId]: { ...bucket, entries, total: Math.max(entries.length, bucket.total - 1) },
              },
            });
          }
          resolve(t);
        },
        reject: (e) => {
          this.clearTimer(timer);
          reject(e);
        },
      });
    });
  }

  /**
   * Sends a message, with any pictures. It shows in the chat at once and
   * stays there, marked, until the Mac puts it in the thread or says no.
   */
  say(terminalId: string, text: string, via: Via, pictures: readonly OutPicture[] = [], when?: "after"): boolean {
    const words = text.trim();
    if (!words && pictures.length === 0) return false;
    if (words.length > MOBILE_LIMITS.maxTextChars) {
      this.notify(refusalWords("too_long"));
      return false;
    }
    const localId = this.newId();
    const attachments = pictures.slice(0, MOBILE_LIMITS.attachmentsPerMessage).map((p) => p.attachment);
    const cmd: SendCommand = {
      type: "send",
      terminalId,
      text: words,
      via,
      ...(attachments.length ? { attachments } : {}),
      // Its own id lets it go again after a lost answer; an older Mac doesn't read it.
      ...(MESSAGE_ID.test(localId) ? { id: localId } : {}),
      ...(when ? { when } : {}),
    };
    // Hold ALL messages typed while the Mac is offline/asleep on the phone so they are
    // stamped with a fresh timestamp on wake (prevents >2 min clockSkew silent drops).
    const holds = !this.state.macOnline;
    const existing = this.chat(terminalId);
    const pending: PendingSend = {
      localId,
      text: words,
      at: new Date(this.now()).toISOString(),
      pictures: pictures.map((p) => ({ uri: p.uri, width: p.width, height: p.height })),
      ...(when ? { when } : {}),
      state: holds ? "waiting" : "sending",
      afterMessageId: existing.messages.at(-1)?.id ?? null,
    };
    // Kept before it shows: what's on screen as sent survives the app closing.
    this.outgoing.push({ terminalId, pending, cmd, tried: !holds });
    this.keepSends();
    this.patchChat(terminalId, (c) => ({ ...c, running: !holds || c.running, pending: [...c.pending, pending] }));
    if (!holds) this.sendTracked(terminalId, localId, cmd);
    return true;
  }

  /** Edits a waiting offline message before the Mac wakes. */
  editPending(terminalId: string, localId: string, nextText: string): boolean {
    const words = nextText.trim();
    if (!words || words.length > MOBILE_LIMITS.maxTextChars) return false;
    const held = this.outgoing.find((o) => o.pending.localId === localId && o.terminalId === terminalId && !o.tried);
    if (!held) return false;
    held.cmd = { ...held.cmd, text: words };
    held.pending = { ...held.pending, text: words };
    this.keepSends();
    this.patchChat(terminalId, (c) => ({
      ...c,
      pending: c.pending.map((p) => (p.localId === localId ? { ...p, text: words } : p)),
    }));
    return true;
  }

  /** Sends again a message the Mac said no to. */
  retry(terminalId: string, localId: string): void {
    const p = this.chat(terminalId).pending.find((x) => x.localId === localId);
    if (!p || p.state !== "failed") return;
    this.patchChat(terminalId, (c) => ({ ...c, pending: c.pending.filter((x) => x.localId !== localId) }));
    // Pictures aren't kept after a failure; the words go again.
    this.forgetSend(localId);
    if (p.text) this.say(terminalId, p.text, "typed", [], p.when);
  }

  discard(terminalId: string, localId: string): void {
    this.forgetSend(localId);
    this.patchChat(terminalId, (c) => ({ ...c, pending: c.pending.filter((x) => x.localId !== localId) }));
  }

  private sendTracked(terminalId: string, localId: string, cmd: MobileCommand): void {
    const seq = this.send(cmd);
    if (seq === null) {
      this.markFailed(terminalId, localId, "Your Mac isn't connected.");
      return;
    }
    this.sendsBySeq.set(seq, { terminalId, localId });
  }

  private flushHeld(): void {
    for (const o of [...this.outgoing]) {
      if (o.pending.state === "failed") continue;
      if (o.tried) {
        // Only a Mac that knows a message by its id can be sent one twice; hello says whether it does.
        if (!o.unanswered || !o.cmd.id || !this.can("chat_queue")) continue;
      }
      o.tried = true;
      o.unanswered = false;
      this.patchChat(o.terminalId, (c) => ({ ...c, pending: c.pending.map((p) => (p.localId === o.pending.localId ? { ...p, state: "sending" } : p)) }));
      this.sendTracked(o.terminalId, o.pending.localId, o.cmd);
    }
    this.keepSends();
    this.flushHeldPulls();
  }

  /** The connection went: answers to what was sent on it aren't coming. */
  private answersLost(): void {
    for (const o of this.outgoing) if (o.tried) o.unanswered = true;
    this.clearPaginationInFlight();
  }

  private clearPaginationInFlight(): void {
    const hadLocks = this.olderInFlight.size > 0 || this.pastListInFlight.size > 0 || this.pastOpenInFlight.size > 0;
    this.olderInFlight.clear();
    this.pastListInFlight.clear();
    this.pastOpenInFlight.clear();
    if (!hadLocks) return;
    let chatsChanged = false;
    const nextChats: Record<string, ChatView> = { ...this.state.chats };
    for (const [id, c] of Object.entries(nextChats)) {
      if (c.loadingOlder) {
        nextChats[id] = { ...c, loadingOlder: false };
        chatsChanged = true;
      }
    }
    let listsChanged = false;
    const nextLists: Record<string, PastSessionsBucket> = { ...this.state.pastSessionsByWorkdesk };
    for (const [id, b] of Object.entries(nextLists)) {
      if (b.loading) {
        nextLists[id] = { ...b, loading: false };
        listsChanged = true;
      }
    }
    let pastChanged = false;
    const nextPast: Record<string, PastSessionView> = { ...this.state.pastSessions };
    for (const [k, v] of Object.entries(nextPast)) {
      if (v.loading || v.loadingOlder) {
        nextPast[k] = { ...v, loading: false, loadingOlder: false };
        pastChanged = true;
      }
    }
    if (chatsChanged || listsChanged || pastChanged) {
      this.set({
        ...(chatsChanged ? { chats: nextChats } : {}),
        ...(listsChanged ? { pastSessionsByWorkdesk: nextLists } : {}),
        ...(pastChanged ? { pastSessions: nextPast } : {}),
      });
    }
  }

  private forgetSend(localId: string): void {
    const left = this.outgoing.filter((o) => o.pending.localId !== localId);
    if (left.length === this.outgoing.length) return;
    this.outgoing = left;
    this.keepSends();
  }

  private keepSends(): void {
    const macId = this.state.paired?.macId;
    if (macId && this.sessionOpen && this.deps.sendCache) saveSends(this.deps.sendCache, this.deps.keys, macId, this.outgoing);
  }

  /** What an earlier launch had and its Mac never answered for, back in its chat. */
  private restoreSends(macId: string): void {
    if (!this.deps.sendCache) return;
    const have = new Set(this.outgoing.map((o) => o.pending.localId));
    const saved = readSavedSends(this.deps.sendCache, this.deps.keys, macId).filter((o) => !have.has(o.pending.localId));
    this.outgoing = [...saved.map((o) => ({ ...o, unanswered: o.tried })), ...this.outgoing];
    for (const o of saved) this.patchChat(o.terminalId, (c) => ({ ...c, pending: [...c.pending, o.pending] }));
  }

  /** A Mac too old to be asked twice, and its thread doesn't have the message: the person decides. */
  private failUnanswered(terminalId: string): void {
    if (this.state.macFeatures === null || this.can("chat_queue")) return;
    for (const o of [...this.outgoing]) {
      if (o.terminalId !== terminalId || !o.unanswered) continue;
      this.markFailed(terminalId, o.pending.localId, "Your Mac didn't confirm this one.");
    }
  }

  /** A message waiting on the Mac: sent now, or taken out. The Mac answers with the new line. */
  sendQueued(terminalId: string, messageId: string): boolean {
    return this.tracked({ type: "queue_change", terminalId, messageId, action: "send" }, terminalId);
  }

  removeQueued(terminalId: string, messageId: string): boolean {
    return this.tracked({ type: "queue_change", terminalId, messageId, action: "remove" }, terminalId);
  }

  /** The person's reaction on something the agent said; null takes it back. */
  react(terminalId: string, messageId: string, emoji: ChatReactionEmoji | null): boolean {
    if (!this.can("chat_reactions")) return false;
    if (!this.tracked({ type: "react", terminalId, messageId, emoji }, terminalId)) return false;
    this.patchChat(terminalId, (c) => withMessageReaction(c, messageId, "user", emoji));
    return true;
  }

  private tracked(cmd: MobileCommand, terminalId: string): boolean {
    const seq = this.send(cmd);
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId, resync: true });
    return true;
  }

  private mergePullIntents(): MobilePullIntent[] {
    const now = this.now();
    const serverIds = new Set(this.serverPullIntents.map((i) => i.requestId));
    const localOnly = this.heldPulls
      .filter((h) => !serverIds.has(h.cmd.requestId))
      .map((h) => (h.cmd.expiresAt <= now ? { ...h.intent, status: "expired" as const, reason: "Pull request expired before your Mac woke." } : h.intent));
    return [...this.serverPullIntents, ...localOnly];
  }

  private flushHeldPulls(): void {
    if (this.heldPulls.length === 0) return;
    const now = this.now();
    const pending = this.heldPulls;
    this.heldPulls = [];
    for (const item of pending) {
      if (item.cmd.expiresAt <= now) continue;
      const seq = this.send(item.cmd);
      if (seq === null) {
        this.heldPulls.push(item);
      } else {
        this.sendsBySeq.set(seq, { terminalId: item.cmd.terminalId });
      }
    }
    this.set({ pullIntents: this.mergePullIntents() });
  }

  loadPullIntents(): void {
    const seq = this.send({ type: "list_pull_intents" });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
  }

  loadAwaySummary(): void {
    const seq = this.send({ type: "get_away_summary" });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
  }

  /**
   * Asks for the accounts first, which a Mac can say at once, then this range's numbers, then the
   * heatmap and streaks. A Mac from before this answers the first one with the numbers.
   */
  loadUsage(rawRange?: UsageRelayRangeV1): void {
    const range = normalizeUsageRelayRange(rawRange, new Date(this.now()));
    if (!range) return;
    const rangeKey = usageRangeCacheKey(range);
    if (!this.askUsage(rangeKey, range, "accounts")) return;
    this.usageAsked.set(rangeKey, range);
    const existing = this.state.usageByRange[rangeKey];
    this.set({
      usageByRange: {
        ...this.state.usageByRange,
        [rangeKey]: { ...existing, snapshot: existing?.snapshot ?? null, loading: this.state.macOnline, activityLoading: this.state.macOnline && range.includeHeatmap },
      },
    });
  }

  private askUsage(rangeKey: string, range: NormalizedUsageRelayRangeV1, wave: "numbers" | UsageRelayDetail): boolean {
    const seq = this.send({
      type: "get_usage",
      requestId: `${rangeKey}#${wave}`,
      range: {
        period: range.period,
        startDate: range.startDate,
        endDate: range.endDate,
        includeHeatmap: wave === "activity" && range.includeHeatmap,
        includeQuotas: range.includeQuotas,
        ...(wave === "numbers" ? {} : { detail: wave }),
      },
    });
    if (seq === null) return false;
    this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true, usageRangeKey: rangeKey });
    return true;
  }

  private receiveUsage(raw: unknown, requestId: string | undefined): void {
    const [askedKey, wave] = requestId?.split("#") ?? [];
    const snapshot = validateUsageRelaySnapshot(raw);
    if (!snapshot) {
      // It answered, but with nothing this phone can read.
      if (askedKey) this.set({ usageByRange: usageSettled(this.state.usageByRange, askedKey) });
      return;
    }
    const range = wave === "accounts" && askedKey ? this.usageAsked.get(askedKey) : undefined;
    if (range && askedKey) this.usageAsked.delete(askedKey);
    const activityComing = wave === "activity" ? false : Boolean(this.state.usageByRange[usageRangeCacheKey(snapshot.range)]?.activityLoading);
    this.set({
      usageByRange: withUsageSnapshot(this.state.usageByRange, snapshot, { loading: false, activityLoading: !snapshot.partial && activityComing, fetchedAt: this.now() }),
    });
    const macId = this.state.paired?.macId;
    if (macId && this.deps.usageCache) saveUsage(this.deps.usageCache, this.deps.keys, macId, this.state.usageByRange);
    if (!range || !askedKey) return;
    if (snapshot.partial) this.askUsage(askedKey, range, "numbers");
    this.askUsage(askedKey, range, "activity");
  }

  /**
   * Requests a signed, single-use, expiring pull of Cloud work into a separate worktree
   * when the Mac wakes. Always requires Face ID; if the Mac is asleep, holds locally on
   * the phone (cancellable) and delivers on wake before expiry.
   */
  async requestPullOnWake(opts: {
    terminalId: string;
    remoteBranch?: string;
    commitOid?: string;
    expectedOwnershipEpoch?: number;
    expiresInMs?: number;
  }): Promise<MobilePullIntent> {
    const paired = this.state.paired;
    if (!paired) throw new Error("Your Mac isn't connected.");
    if (this.state.macFeatures !== null && !this.can("pull_on_wake")) {
      throw new Error(refusalWords("unsupported"));
    }
    const thread = this.state.workdesks.flatMap((w) => w.threads).find((t) => t.terminalId === opts.terminalId);
    const execution = thread?.execution ?? this.chat(opts.terminalId).activity?.execution;
    const remoteBranch = opts.remoteBranch ?? execution?.handoffBranch;
    const expectedOwnershipEpoch = opts.expectedOwnershipEpoch ?? execution?.ownershipEpoch ?? 1;
    const now = this.now();
    const ttl = Math.min(Math.max(opts.expiresInMs ?? MOBILE_LIMITS.pullOnWakeDefaultMs, 60_000), MOBILE_LIMITS.pullOnWakeMaxMs);
    const expiresAt = now + ttl;
    const requestId = `pull_${this.newId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
    const challenge = pullOnWakeChallenge({
      macId: paired.macId,
      deviceId: this.deps.keys.deviceId(),
      requestId,
      terminalId: opts.terminalId,
      remoteBranch,
      commitOid: opts.commitOid,
      expectedOwnershipEpoch,
      expiresAt,
    });
    let faceIdSignature: string;
    try {
      faceIdSignature = await this.deps.keys.signWithFaceId(
        challenge,
        "Pull Cloud work into a separate worktree on Mac wake",
      );
    } catch {
      throw new Error("Face ID didn't go through, so no pull was scheduled.");
    }
    const cmd: Extract<MobileCommand, { type: "request_pull_on_wake" }> = {
      type: "request_pull_on_wake",
      requestId,
      terminalId: opts.terminalId,
      ...(remoteBranch ? { remoteBranch } : {}),
      ...(opts.commitOid ? { commitOid: opts.commitOid } : {}),
      expectedOwnershipEpoch,
      expiresAt,
      faceIdSignature,
    };
    const localIntent: MobilePullIntent = {
      intentId: requestId,
      requestId,
      terminalId: opts.terminalId,
      ...(thread?.workdeskId ? { workdeskId: thread.workdeskId } : {}),
      ...(thread?.name ? { threadName: thread.name } : {}),
      ...(execution?.provider ? { provider: execution.provider } : {}),
      ...(remoteBranch ? { remoteBranch } : {}),
      ...(opts.commitOid ? { commitOid: opts.commitOid } : {}),
      status: "waiting_host",
      createdAt: now,
      expiresAt,
      updatedAt: now,
      reason: "Waiting for your Mac to wake. Will pull into a separate worktree.",
    };
    if (!this.state.macOnline || !this.relay || !this.sessionOpen) {
      this.heldPulls = [...this.heldPulls, { intent: localIntent, cmd }];
      this.set({ pullIntents: this.mergePullIntents() });
      return localIntent;
    }
    await this.acted(cmd);
    return this.state.pullIntents.find((i) => i.requestId === requestId) ?? localIntent;
  }

  /** Cancels a pull-on-wake request (either held locally while Mac sleeps, or persisted on Mac). */
  async cancelPullOnWake(intentId: string): Promise<void> {
    const heldIdx = this.heldPulls.findIndex((h) => h.intent.intentId === intentId || h.cmd.requestId === intentId);
    if (heldIdx >= 0) {
      this.heldPulls = this.heldPulls.filter((_, i) => i !== heldIdx);
      this.set({ pullIntents: this.mergePullIntents() });
      return;
    }
    await this.acted({ type: "cancel_pull_on_wake", intentId });
  }

  /** Explicitly confirms pulling into a separate worktree after the Mac stopped for a local resume. */
  async confirmPullOnWake(intent: MobilePullIntent, expiresInMs = MOBILE_LIMITS.pullOnWakeDefaultMs): Promise<void> {
    const paired = this.state.paired;
    if (!paired) throw new Error("Your Mac isn't connected.");
    if (!this.can("pull_on_wake")) throw new Error(refusalWords("unsupported"));
    const thread = this.state.workdesks.flatMap((w) => w.threads).find((t) => t.terminalId === intent.terminalId);
    const epoch = thread?.execution?.ownershipEpoch ?? this.chat(intent.terminalId).activity?.execution?.ownershipEpoch ?? 1;
    const now = this.now();
    const expiresAt = now + Math.min(Math.max(expiresInMs, 60_000), MOBILE_LIMITS.pullOnWakeMaxMs);
    const requestId = `pull_${this.newId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
    const challenge = pullOnWakeChallenge({
      macId: paired.macId,
      deviceId: this.deps.keys.deviceId(),
      requestId,
      terminalId: intent.terminalId,
      remoteBranch: intent.remoteBranch,
      commitOid: intent.commitOid,
      expectedOwnershipEpoch: epoch,
      expiresAt,
    });
    let faceIdSignature: string;
    try {
      faceIdSignature = await this.deps.keys.signWithFaceId(
        challenge,
        "Confirm pull into a separate worktree",
      );
    } catch {
      throw new Error("Face ID didn't go through, so nothing was pulled.");
    }
    await this.acted({
      type: "confirm_pull_on_wake",
      intentId: intent.intentId,
      requestId,
      expiresAt,
      faceIdSignature,
    });
  }

  private markFailed(terminalId: string, localId: string, error: string): void {
    const item = this.outgoing.find((o) => o.pending.localId === localId);
    if (item) {
      // Kept as failed, so its words are still here after the app closes.
      item.pending = { ...item.pending, state: "failed", error };
      item.unanswered = false;
      this.keepSends();
    }
    this.patchChat(terminalId, (c) => ({
      ...c,
      pending: c.pending.map((p) => (p.localId === localId ? { ...p, state: "failed", error } : p)),
      running: c.loaded ? c.running : false,
    }));
  }

  /** False when it couldn't leave the phone. */
  stop(terminalId: string): boolean {
    return this.send({ type: "interrupt", terminalId }) !== null;
  }

  private dismissAskOptimistic(ask: MobileAsk): void {
    const isTaskAsk = parseTaskAskId(ask.requestId) !== null;
    const gone = (a: MobileAsk) =>
      isTaskAsk ? a.requestId === ask.requestId : a.terminalId === ask.terminalId && a.requestId === ask.requestId;
    const asks = this.state.asks.filter((a) => !gone(a));
    const chats: Record<string, ChatView> = { ...this.state.chats };
    for (const [id, c] of Object.entries(chats)) {
      if (c.asks.some(gone)) chats[id] = { ...c, asks: c.asks.filter((a) => !gone(a)) };
    }
    this.set({
      asks,
      chats,
      managers: this.state.managers.map((m) => ({ ...m, openAsks: asks.filter((a) => a.terminalId === m.terminalId).length })),
      workdesks: this.state.workdesks.map((wd) => {
        const threads = wd.threads.map((t) => ({ ...t, openAsks: asks.filter((a) => a.terminalId === t.terminalId).length }));
        return { ...wd, threads, openAsks: threads.reduce((s, t) => s + t.openAsks, 0) };
      }),
    });
  }

  /** False when it couldn't leave the phone: the ask is back on the list. */
  deny(ask: MobileApprovalAsk, via: Via): boolean {
    this.dismissAskOptimistic(ask);
    const seq = this.send({ type: "answer_approval", terminalId: ask.terminalId, requestId: ask.requestId, decision: "deny", via });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: ask.terminalId, askDismissed: true });
    else this.restoreAskOnFailure(ask);
    return seq !== null;
  }

  private restoreAskOnFailure(ask: MobileAsk): void {
    this.set({ asks: [...this.state.asks.filter((a) => !sameAsk(a, ask)), ask] });
    this.patchChat(ask.terminalId, (c) => ({ ...c, asks: [...c.asks.filter((a) => !sameAsk(a, ask)), ask] }));
    this.set({ managers: this.state.managers.map((m) => ({ ...m, openAsks: this.state.asks.filter((a) => a.terminalId === m.terminalId).length })) });
  }

  /** Allow once with a tap. A risky one also needs Face ID, and the Mac checks the signature. False when nothing was sent. */
  async allowByTap(ask: MobileApprovalAsk): Promise<boolean> {
    const paired = this.state.paired;
    if (!paired) return false;
    if (ask.risk !== null || !ask.allowVia.includes("tap")) {
      const seq = this.deps.keys.nextSeq(paired.macId);
      const challenge = approvalChallenge({ macId: paired.macId, deviceId: this.deps.keys.deviceId(), terminalId: ask.terminalId, requestId: ask.requestId, seq });
      let faceIdSignature: string;
      try {
        faceIdSignature = await this.deps.keys.signWithFaceId(challenge, `Allow once: ${ask.readBack}`);
      } catch {
        this.notify("Face ID didn't go through, so nothing was allowed.");
        return false;
      }
      this.dismissAskOptimistic(ask);
      this.patchChat(ask.terminalId, (c) => ({ ...c, running: true }));
      const sentSeq = this.send({ type: "answer_approval", terminalId: ask.terminalId, requestId: ask.requestId, decision: "allow_once", via: "tap", faceIdSignature }, seq);
      if (sentSeq !== null) this.sendsBySeq.set(sentSeq, { terminalId: ask.terminalId, askDismissed: true });
      else this.restoreAskOnFailure(ask);
      return sentSeq !== null;
    }
    this.dismissAskOptimistic(ask);
    this.patchChat(ask.terminalId, (c) => ({ ...c, running: true }));
    const sentSeq = this.send({ type: "answer_approval", terminalId: ask.terminalId, requestId: ask.requestId, decision: "allow_once", via: "tap" });
    if (sentSeq !== null) this.sendsBySeq.set(sentSeq, { terminalId: ask.terminalId, askDismissed: true });
    else this.restoreAskOnFailure(ask);
    return sentSeq !== null;
  }

  /** Step one of a voice allow: the Mac hands back the exact words to read out and a one-time token. */
  prepareVoiceAllow(ask: MobileApprovalAsk): Promise<{ readBack: string; token: string }> {
    const key = `${ask.terminalId}:${ask.requestId}`;
    this.voiceWaiters.get(key)?.reject(new Error("replaced"));
    return new Promise((resolve, reject) => {
      const timer = this.setTimer(() => {
        if (this.voiceWaiters.get(key)) {
          this.voiceWaiters.delete(key);
          reject(new Error("Your Mac didn't answer in time."));
        }
      }, VOICE_TIMEOUT_MS);
      this.voiceWaiters.set(key, {
        resolve: (v) => (this.clearTimer(timer), resolve(v)),
        reject: (e) => (this.clearTimer(timer), reject(e)),
      });
      this.send({ type: "prepare_voice_approval", terminalId: ask.terminalId, requestId: ask.requestId });
    });
  }

  /** Step two: what the speech recogniser heard goes to the Mac, which checks for "confirm" itself. */
  allowByVoice(ask: MobileApprovalAsk, token: string, transcript: string): void {
    this.dismissAskOptimistic(ask);
    this.patchChat(ask.terminalId, (c) => ({ ...c, running: true }));
    const seq = this.send({
      type: "answer_approval",
      terminalId: ask.terminalId,
      requestId: ask.requestId,
      decision: "allow_once",
      via: "voice",
      voiceToken: token,
      transcript: transcript.slice(0, MOBILE_LIMITS.maxTranscriptChars),
    });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: ask.terminalId, askDismissed: true });
    else this.restoreAskOnFailure(ask);
  }

  /** False when it couldn't leave the phone: the question is back on the list. */
  answer(ask: MobileQuestionAsk, answers: Record<string, string[]> | null, via: Via): boolean {
    const taskRef = parseTaskAskId(ask.requestId) ?? undefined;
    const checks = answers ? ask.questions.filter((q) => q.kind === "check" && answers[q.id]?.length) : [];
    if (answers && checks.length && !this.can("task_checks")) return this.settleChecks(ask, checks, answers, via);
    this.dismissAskOptimistic(ask);
    // Accepting finished work gives the agent nothing to do.
    const working = !answers || Object.entries(answers).some(([id, words]) => !checks.some((q) => q.id === id) || !saysLooksGood(words.join(", ")));
    if (working) this.patchChat(ask.terminalId, (c) => ({ ...c, running: true }));
    const seq = this.send({ type: "answer_question", terminalId: ask.terminalId, requestId: ask.requestId, answers, via });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: ask.terminalId, askDismissed: true, ...(taskRef ? { taskRef } : {}) });
    else {
      this.restoreAskOnFailure(ask);
      this.notify("Your Mac isn't connected.");
    }
    return seq !== null;
  }

  can(feature: MobileFeature): boolean {
    return this.state.macFeatures?.includes(feature) ?? false;
  }

  /**
   * Finished work, on a Mac that takes no answer about it: accepting closes the
   * task, and anything else is said to the agent in its chat, which is the only
   * way it hears.
   */
  private settleChecks(ask: MobileQuestionAsk, checks: MobileQuestionAsk["questions"], answers: Record<string, string[]>, via: Via): boolean {
    const task = parseTaskAskId(ask.requestId);
    if (!task) return false;
    const rest = Object.fromEntries(Object.entries(answers).filter(([id]) => !checks.some((q) => q.id === id)));
    if (Object.keys(rest).length && this.send({ type: "answer_question", terminalId: ask.terminalId, requestId: ask.requestId, answers: rest, via }) === null) return false;
    const back = checks.filter((q) => !saysLooksGood(answers[q.id].join(", ")));
    if (back.length) {
      const about = checks[0].header.split(" ")[0] || "That task";
      const sent = this.say(ask.terminalId, `${about} isn't finished yet. ${back.map((q) => answers[q.id].join(", ")).join("\n")}`, via);
      if (sent) this.dismissAskOptimistic(ask);
      return sent;
    }
    this.dismissAskOptimistic(ask);
    const seq = this.send({ type: "complete_task", workdeskId: task.workdeskId, taskId: task.taskId, done: true });
    if (seq === null) {
      this.restoreAskOnFailure(ask);
      return false;
    }
    this.sendsBySeq.set(seq, { terminalId: ask.terminalId, askDismissed: true });
    return true;
  }

  /**
   * Reconciles what an older Mac leaves out on `taskreq:` asks:
   * - Distinguishes finished work (`check`) from questions on pre-`task_checks` Macs.
   * - Filters out non-question `allow` and `stuck` task requests that older Macs
   *   emitted as fake `MobileQuestionAsk` cards.
   */
  private known(asks: readonly MobileAsk[]): MobileAsk[] {
    const out: MobileAsk[] = [];
    const olderMac = this.state.macFeatures !== null && !this.can("task_ask_kinds");
    for (const ask of asks) {
      const task = ask.kind === "question" ? parseTaskAskId(ask.requestId) : null;
      if (!task || ask.kind !== "question") {
        out.push(ask);
        continue;
      }
      let needsLookup = false;
      const questions: MobileQuestionAsk["questions"] = [];
      for (const q of ask.questions) {
        const learned = this.requestKinds.get(`${ask.requestId}|${q.id}`);
        if (learned === "allow" || learned === "stuck") continue;
        if (!learned && (kindUnknown(ask) || olderMac)) needsLookup = true;
        const kind = q.kind ?? (learned === "check" ? "check" : learned === "question" ? "question" : undefined);
        if (kind === "check") {
          questions.push({ ...q, kind, options: q.options ?? [{ label: LOOKS_GOOD, recommended: true }] });
        } else {
          questions.push(kind ? { ...q, kind } : q);
        }
      }
      if (needsLookup && !this.kindsAsked.has(ask.requestId)) {
        const seq = this.send({ type: "get_task", workdeskId: task.workdeskId, taskId: task.taskId });
        if (seq !== null) {
          this.kindsAsked.add(ask.requestId);
          this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
        }
      }
      if (questions.length > 0) {
        out.push({ ...ask, questions });
      }
    }
    return out;
  }

  private learnKinds(workdeskId: string, task: MobileTaskDetail): void {
    const requestId = taskAskId(workdeskId, task.id);
    this.kindsAsked.delete(requestId);
    for (const r of task.requests) {
      const kind = r.kind === "check" || r.kind === "allow" || r.kind === "stuck" ? r.kind : "question";
      this.requestKinds.set(`${requestId}|${r.id}`, kind);
    }
    const needsReconcile = (asks: readonly MobileAsk[]) =>
      asks.some((a) => {
        if (a.kind !== "question" || a.requestId !== requestId) return false;
        return (
          a.questions.some((q) => {
            const k = this.requestKinds.get(`${requestId}|${q.id}`);
            return k === "allow" || k === "stuck" || (k === "check" && q.kind !== "check");
          }) || kindUnknown(a)
        );
      });
    if (needsReconcile(this.state.asks)) {
      const asks = this.known(this.state.asks);
      const managers = this.state.managers.map((m) => ({ ...m, openAsks: asks.filter((a) => a.terminalId === m.terminalId).length }));
      const workdesks = this.state.workdesks.map((wd) => {
        const threads = wd.threads.map((t) => ({ ...t, openAsks: asks.filter((a) => a.terminalId === t.terminalId).length }));
        return { ...wd, threads, openAsks: threads.reduce((s, t) => s + t.openAsks, 0) };
      });
      this.set({ asks, managers, workdesks });
    }
    for (const [id, c] of Object.entries(this.state.chats)) {
      if (needsReconcile(c.asks)) this.patchChat(id, (chat) => ({ ...chat, asks: this.known(chat.asks) }));
    }
  }

  /**
   * Changes what a running chat works with. A mode that lets it do more by
   * itself needs Face ID, and the Mac checks the signature. Rejects with words
   * for the person.
   */
  async configureChat(terminalId: string, change: { model?: string | null; effort?: string | null; mode?: string }, label = "Change permissions"): Promise<void> {
    const paired = this.state.paired;
    if (!paired) throw new Error("Your Mac isn't connected.");
    if (!this.can("chat_settings")) throw new Error(refusalWords("unsupported"));
    let seq: number | undefined;
    let faceIdSignature: string | undefined;
    if (change.mode && modeNeedsFaceId(change.mode)) {
      seq = this.deps.keys.nextSeq(paired.macId);
      try {
        faceIdSignature = await this.deps.keys.signWithFaceId(modeChallenge({ macId: paired.macId, deviceId: this.deps.keys.deviceId(), terminalId, mode: change.mode, seq }), label);
      } catch {
        throw new Error("Face ID didn't go through, so nothing changed.");
      }
    }
    await this.acted({ type: "configure_chat", terminalId, ...change, ...(faceIdSignature ? { faceIdSignature } : {}) }, seq);
  }

  // ── Other hosts ──────────────────────────────────────────────

  loadPeers(): void {
    const seq = this.send({ type: "list_peers" });
    if (seq !== null) this.sendsBySeq.set(seq, { terminalId: "", silentUnsupported: true });
  }

  /** Who this Mac says it is, with a fresh relay invite for the host it's introduced to. */
  async hostCard(): Promise<HostCard> {
    this.lastHostCard = null;
    // The card comes before the result that settles this.
    await this.acted({ type: "get_host_card" });
    const card = this.lastHostCard as HostCard | null;
    this.lastHostCard = null;
    if (!card) throw new Error("Your Mac sent something this app couldn't read.");
    return card;
  }

  introducePeer(cmd: Omit<Extract<MobileCommand, { type: "introduce_peer" }>, "type">): Promise<void> {
    return this.acted({ type: "introduce_peer", ...cmd });
  }

  revokePeer(hostId: string): Promise<void> {
    return this.acted({ type: "revoke_peer", hostId });
  }

  /** Sends a command, and settles with the Mac's own answer to it. */
  private acted(cmd: MobileCommand, seq?: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const n = this.send(cmd, seq);
      if (n === null) return reject(new Error("Your Mac isn't connected."));
      const timer = this.setTimer(() => {
        if (this.actionWaiters.delete(n)) reject(new Error("Your Mac didn't respond in time."));
      }, 15_000);
      this.actionWaiters.set(n, {
        resolve: () => (this.clearTimer(timer), resolve()),
        reject: (e) => (this.clearTimer(timer), reject(e)),
      });
    });
  }

  /** A picture the Mac named in the thread. Fetched once; the screen shows it when it comes. */
  requestImage(terminalId: string, ref: string): void {
    const key = `${terminalId}|${ref}`;
    const have = this.state.images[key];
    if (have && have.state !== "missing") return;
    if (this.send({ type: "get_image", terminalId, ref }) === null) return;
    this.setImage(key, { state: "loading" });
  }

  private setImage(key: string, value: ImageState): void {
    const images = { ...this.state.images };
    delete images[key];
    images[key] = value;
    // Keep the newest few; the rest are fetched again if scrolled back to.
    const keys = Object.keys(images);
    for (const k of keys.slice(0, Math.max(0, keys.length - IMAGE_CACHE))) delete images[k];
    this.set({ images });
  }

  /** Seals and sends a command. The seq it went with, or null if there's no Mac to send to. */
  private send(cmd: MobileCommand, seq?: number): number | null {
    const paired = this.state.paired;
    if (!this.relay || !paired || !this.sessionOpen) {
      if (
        cmd.type !== "hello" &&
        cmd.type !== "list_managers" &&
        cmd.type !== "list_workdesks" &&
        cmd.type !== "list_tasks" &&
        cmd.type !== "get_task" &&
        cmd.type !== "list_artifacts" &&
        cmd.type !== "get_artifact_preview" &&
        cmd.type !== "list_notes" &&
        cmd.type !== "list_workdesk_links" &&
        cmd.type !== "list_schedules" &&
        cmd.type !== "get_schedule" &&
        cmd.type !== "get_schedule_log" &&
        cmd.type !== "list_asks" &&
        cmd.type !== "list_pull_intents" &&
        cmd.type !== "get_away_summary" &&
        cmd.type !== "list_peers" &&
        cmd.type !== "get_usage" &&
        cmd.type !== "open_chat" &&
        cmd.type !== "list_past_sessions" &&
        cmd.type !== "open_past_session" &&
        cmd.type !== "load_older_messages" &&
        cmd.type !== "get_image"
      ) {
        this.notify("Your Mac isn't connected.");
      }
      return null;
    }
    const n = seq ?? this.deps.keys.nextSeq(paired.macId);
    const envelope = { v: MOBILE_PROTOCOL_VERSION, seq: n, at: new Date(this.now()).toISOString(), cmd };
    try {
      const box = this.deps.keys.seal(paired.macId, JSON.stringify(envelope));
      this.relay.send({ kind: "cmd", from: this.deps.keys.deviceId(), box });
    } catch {
      this.notify("Something went wrong sending that.");
      return null;
    }
    return n;
  }

  // ── Events ───────────────────────────────────────────────────

  private receive(wire: MobileWire): void {
    const me = this.deps.keys.deviceId();
    if (wire.kind === "pair_result") {
      if (wire.deviceId === me && this.pairing) {
        const p = this.pairing;
        this.pairing = null;
        p.resolve(wire);
      }
      return;
    }
    if (wire.kind !== "evt" || wire.to !== me) return;
    const paired = this.state.paired;
    if (!paired || !this.sessionOpen) return;
    const plain = this.deps.keys.open(paired.macId, wire.box);
    if (!plain) return;
    let event: MobileEvent;
    try {
      event = JSON.parse(plain) as MobileEvent;
    } catch {
      return;
    }
    this.handle(event);
  }

  private handle(event: MobileEvent): void {
    switch (event.type) {
      case "hello": {
        const paired = this.state.paired;
        this.set({ macFeatures: event.features ?? [] });
        if (!this.can("task_ask_kinds") && this.state.asks.some((a) => a.kind === "question" && parseTaskAskId(a.requestId) !== null)) {
          this.known(this.state.asks);
        }
        // Now it's known whether what went unanswered can go again.
        if (this.state.macOnline) this.flushHeld();
        // Changes while this phone was away were told to nobody.
        if (this.can("introduce_peers")) this.loadPeers();
        const nextChannel = event.channel === "dev" ? ("dev" as const) : this.state.channel;
        if (paired) {
          const nameChanged = !!(event.macName && paired.macName !== event.macName);
          const channelChanged = nextChannel !== this.state.channel;
          if (nameChanged || channelChanged) {
            const next = nameChanged ? { ...paired, macName: event.macName } : paired;
            if (this.persistToKeychain && nameChanged) this.deps.keys.setPairedMac(JSON.stringify(next));
            this.set({ paired: next, ...(nextChannel ? { channel: nextChannel } : {}) });
            this.deps.onPairedChange?.(next, nextChannel);
          }
        }
        break;
      }
      case "managers": {
        const nextWorkdesks = this.state.macSupportsV2 ? this.state.workdesks : synthesizeWorkdesksFromManagers(event.managers, this.state.asks);
        const activeWorkdeskId =
          this.state.activeWorkdeskId && nextWorkdesks.some((w) => w.workdeskId === this.state.activeWorkdeskId)
            ? this.state.activeWorkdeskId
            : (nextWorkdesks.find((w) => w.active)?.workdeskId ?? nextWorkdesks[0]?.workdeskId ?? null);
        this.set({
          managers: event.managers,
          workdesks: nextWorkdesks,
          workdesksLoaded: true,
          activeWorkdeskId,
        });
        break;
      }
      case "workdesks": {
        const activeWorkdeskId =
          this.state.activeWorkdeskId && event.workdesks.some((w) => w.workdeskId === this.state.activeWorkdeskId)
            ? this.state.activeWorkdeskId
            : (event.workdesks.find((w) => w.active)?.workdeskId ?? event.workdesks[0]?.workdeskId ?? null);
        this.set({
          workdesks: event.workdesks,
          workdesksLoaded: true,
          macSupportsV2: true,
          activeWorkdeskId,
        });
        break;
      }
      case "agent_spawned": {
        if (this.lastSpawnSeq !== null) {
          const w = this.spawnWaiters.get(this.lastSpawnSeq);
          if (w) {
            this.spawnWaiters.delete(this.lastSpawnSeq);
            this.lastSpawnSeq = null;
            w.resolve(event.thread);
          }
        }
        break;
      }
      case "manager_assigned": {
        if (this.lastManagerSeq !== null) {
          const w = this.managerWaiters.get(this.lastManagerSeq);
          if (w) {
            this.managerWaiters.delete(this.lastManagerSeq);
            this.lastManagerSeq = null;
            w.resolve(event.thread);
          }
        }
        break;
      }
      case "tasks": {
        this.set({
          tasksByWorkdesk: {
            ...this.state.tasksByWorkdesk,
            [event.workdeskId]: { loaded: true, items: event.tasks },
          },
        });
        break;
      }
      case "task": {
        const key = `${event.workdeskId}|${event.task.id}`;
        this.set({
          taskDetails: {
            ...this.state.taskDetails,
            [key]: { loading: false, task: event.task },
          },
        });
        this.learnKinds(event.workdeskId, event.task);
        break;
      }
      case "artifacts": {
        this.set({
          artifactsByWorkdesk: {
            ...this.state.artifactsByWorkdesk,
            [event.workdeskId]: { loaded: true, items: event.artifacts },
          },
        });
        break;
      }
      case "artifact_preview": {
        const key = `${event.workdeskId}|${event.key}`;
        const value: ArtifactPreviewState =
          event.missing || (!event.data && !event.markdown)
            ? { state: "missing" }
            : {
                state: "ready",
                ...(event.data && event.mime ? { uri: `data:${event.mime};base64,${event.data}`, width: event.width, height: event.height } : {}),
                ...(event.markdown ? { markdown: event.markdown } : {}),
              };
        this.set({ artifactPreviews: { ...this.state.artifactPreviews, [key]: value } });
        break;
      }
      case "notes": {
        this.set({
          notesByWorkdesk: {
            ...this.state.notesByWorkdesk,
            [event.workdeskId]: { loaded: true, items: event.notes },
          },
        });
        break;
      }
      case "workdesk_links": {
        this.set({
          linksByWorkdesk: {
            ...this.state.linksByWorkdesk,
            [event.workdeskId]: {
              loaded: true,
              links: event.links,
              targets: event.targets,
              messages: event.messages,
            },
          },
        });
        break;
      }
      case "schedules": {
        this.set({
          schedulesByWorkdesk: {
            ...this.state.schedulesByWorkdesk,
            [event.workdeskId]: { loaded: true, items: event.schedules },
          },
        });
        break;
      }
      case "schedule": {
        const key = `${event.workdeskId}|${event.schedule.id}`;
        this.set({
          scheduleDetails: {
            ...this.state.scheduleDetails,
            [key]: { loading: false, schedule: event.schedule },
          },
        });
        break;
      }
      case "schedule_log": {
        const key = `${event.workdeskId}|${event.scheduleId}|${event.runId}`;
        this.set({
          scheduleLogs: {
            ...this.state.scheduleLogs,
            [key]: { loading: false, log: event.log, ...(event.truncated ? { truncated: true } : {}) },
          },
        });
        break;
      }
      case "thread":
        this.threaded.add(event.terminalId);
        this.patchChat(event.terminalId, (c) => {
          const merged = mergeThreadSnapshot(c, event);
          // If the tail snapshot reset the pagination window, invalidate any stale in-flight older_messages request.
          if (merged.nextBefore !== c.nextBefore) {
            this.olderInFlight.delete(event.terminalId);
          }
          return settle(
            {
              ...merged,
              running: event.running,
              asks: this.known(event.asks),
              activity: event.activity,
              loaded: true,
            },
            this.can("chat_queue"),
          );
        });
        this.dropSettled(event.terminalId);
        this.failUnanswered(event.terminalId);
        break;
      case "older_messages": {
        const expectedBefore = this.olderInFlight.get(event.terminalId);
        if (expectedBefore === undefined) break;
        this.olderInFlight.delete(event.terminalId);
        this.patchChat(event.terminalId, (c) => {
          // Drop stale replies if the chat's cursor moved while this request was in flight.
          if (c.nextBefore !== expectedBefore) {
            return { ...c, loadingOlder: false };
          }
          return {
            ...c,
            messages: prependOlderMessages(c.messages, event.messages),
            nextBefore: event.nextBefore,
            hasOlder: event.hasMore,
            loadingOlder: false,
          };
        });
        break;
      }
      case "past_sessions": {
        this.pastListInFlight.delete(event.workdeskId);
        const prev = this.state.pastSessionsByWorkdesk[event.workdeskId];
        let entries: MobilePastSession[];
        if (event.offset === 0 || !prev) {
          entries = [...event.entries];
        } else {
          const seen = new Set(prev.entries.map((e) => e.sessionKey));
          entries = [...prev.entries, ...event.entries.filter((e) => !seen.has(e.sessionKey))];
        }
        this.set({
          pastSessionsByWorkdesk: {
            ...this.state.pastSessionsByWorkdesk,
            [event.workdeskId]: {
              entries,
              total: event.total,
              hasMore: event.hasMore,
              loading: false,
              loaded: true,
              error: null,
            },
          },
        });
        break;
      }
      case "past_session": {
        const key = `${event.workdeskId}|${event.sessionKey}`;
        const inFlight = this.pastOpenInFlight.get(key);
        if (!inFlight) break;
        this.pastOpenInFlight.delete(key);
        const prev = this.state.pastSessions[key];
        if (inFlight.mode === "older") {
          if (!prev?.loaded || prev.nextBefore !== inFlight.before) {
            if (prev?.loadingOlder) {
              this.set({ pastSessions: { ...this.state.pastSessions, [key]: { ...prev, loadingOlder: false } } });
            }
            break;
          }
        }
        const messages = inFlight.mode === "older" && prev?.loaded ? prependOlderMessages(prev.messages, event.messages) : event.messages;
        this.set({
          pastSessions: {
            ...this.state.pastSessions,
            [key]: {
              workdeskId: event.workdeskId,
              sessionKey: event.sessionKey,
              messages,
              nextBefore: event.nextBefore,
              hasMore: event.hasMore,
              loading: false,
              loadingOlder: false,
              loaded: true,
              error: null,
            },
          },
        });
        break;
      }
      case "chat_queue":
        this.patchChat(event.terminalId, (c) => settle({ ...c, queue: event.queue }, true));
        this.dropSettled(event.terminalId);
        break;
      case "message_returned":
        this.patchChat(event.terminalId, (c) => ({ ...c, messages: c.messages.filter((m) => m.id !== event.messageId) }));
        break;
      case "reaction":
        this.patchChat(event.terminalId, (c) => withMessageReaction(c, event.messageId, event.by, event.emoji));
        break;
      case "thread_live":
        this.patchChat(event.terminalId, (c) => {
          const messages = mergeLiveMessage(c.messages, event.message);
          return settle({ ...c, messages, running: event.running }, this.can("chat_queue"));
        });
        this.dropSettled(event.terminalId);
        break;
      case "activity":
        this.patchChat(event.terminalId, (c) => ({ ...c, activity: event.activity }));
        break;
      case "image":
        this.setImage(`${event.terminalId}|${event.ref}`, { state: "ready", uri: `data:${event.mime};base64,${event.data}`, width: event.width, height: event.height });
        break;
      case "image_missing":
        this.setImage(`${event.terminalId}|${event.ref}`, { state: "missing" });
        break;
      case "pull_intents":
        this.serverPullIntents = event.intents;
        this.heldPulls = this.heldPulls.filter((h) => !event.intents.some((i) => i.requestId === h.cmd.requestId));
        this.set({ pullIntents: this.mergePullIntents() });
        break;
      case "host_card":
        this.lastHostCard = cleanHostCard(event.card);
        break;
      case "peers":
        this.set({ peers: event.peers });
        break;
      case "away_summary":
        this.set({ awaySummary: event.summary });
        break;
      case "usage_snapshot": {
        this.receiveUsage(event.snapshot, event.requestId);
        break;
      }
      // An older Mac sends only these. A newer one sends them too, alongside the thread.
      case "chat":
        if (this.threaded.has(event.terminalId)) break;
        this.patchChat(event.terminalId, (c) => settle({ ...c, messages: event.messages.map(legacyMessage), running: event.running, asks: this.known(event.asks), loaded: true }));
        this.dropSettled(event.terminalId);
        if (!event.running) this.legacyStream.delete(event.terminalId);
        break;
      case "delta": {
        if (this.threaded.has(event.terminalId)) break;
        const text = (this.legacyStream.get(event.terminalId) ?? "") + event.text;
        this.legacyStream.set(event.terminalId, text);
        this.patchChat(event.terminalId, (c) => ({ ...c, running: true, messages: withLegacyLive(c.messages, text, false) }));
        break;
      }
      case "reply_done":
        if (this.threaded.has(event.terminalId)) break;
        this.legacyStream.delete(event.terminalId);
        this.patchChat(event.terminalId, (c) => ({ ...c, messages: withLegacyLive(c.messages, event.text, true) }));
        break;
      case "turn_ended": {
        const chatBefore = this.chat(event.terminalId);
        const needsSync = chatBefore.pending.some((p) => p.state === "sent" || p.state === "sending");
        this.patchChat(event.terminalId, (c) => ({ ...c, running: false }));
        if (event.outcome === "error") this.notify(event.error ? `The manager stopped: ${event.error}` : "The manager stopped with an error.");
        // If an older Mac skipped echoing user_message via thread_live, silently resync the canonical thread once the turn ends.
        if (needsSync && this.activeChatId === event.terminalId) this.openChat(event.terminalId);
        break;
      }
      case "ask": {
        const [ask] = this.known([event.ask]);
        if (!ask) break;
        this.set({ asks: [...this.state.asks.filter((a) => !sameAsk(a, ask)), ask] });
        this.patchChat(ask.terminalId, (c) => ({ ...c, asks: [...c.asks.filter((a) => !sameAsk(a, ask)), ask] }));
        this.askArrived?.(ask);
        break;
      }
      case "ask_settled": {
        const gone = (a: MobileAsk) => a.terminalId === event.terminalId && a.requestId === event.requestId;
        this.set({ asks: this.state.asks.filter((a) => !gone(a)) });
        this.patchChat(event.terminalId, (c) => ({ ...c, asks: c.asks.filter((a) => !gone(a)) }));
        break;
      }
      case "asks": {
        const asks = this.known(event.asks);
        const chats: Record<string, ChatView> = {};
        for (const [id, c] of Object.entries(this.state.chats)) chats[id] = { ...c, asks: asks.filter((a) => a.terminalId === id) };
        this.set({ asks, chats });
        break;
      }
      case "voice_approval": {
        const key = `${event.terminalId}:${event.requestId}`;
        const w = this.voiceWaiters.get(key);
        this.voiceWaiters.delete(key);
        w?.resolve({ readBack: event.readBack, token: event.voiceToken });
        break;
      }
      case "result": {
        const sent = this.sendsBySeq.get(event.seq);
        this.sendsBySeq.delete(event.seq);
        const actionWaiter = this.actionWaiters.get(event.seq);
        if (actionWaiter) this.actionWaiters.delete(event.seq);
        if (event.ok) {
          actionWaiter?.resolve();
          if (sent?.localId) {
            this.forgetSend(sent.localId);
            this.patchChat(sent.terminalId, (c) => ({
              ...c,
              pending: c.pending.map((p) => (p.localId === sent.localId && p.state === "sending" ? { ...p, state: "sent" } : p)),
            }));
          }
          break;
        }
        const words = refusalWords(event.refusal, event.detail);
        if (actionWaiter) {
          actionWaiter.reject(new Error(words));
          break;
        }
        const spawnWaiter = this.spawnWaiters.get(event.seq);
        if (spawnWaiter) {
          this.spawnWaiters.delete(event.seq);
          if (this.lastSpawnSeq === event.seq) this.lastSpawnSeq = null;
          spawnWaiter.reject(new Error(words));
          break;
        }
        const managerWaiter = this.managerWaiters.get(event.seq);
        if (managerWaiter) {
          this.managerWaiters.delete(event.seq);
          if (this.lastManagerSeq === event.seq) this.lastManagerSeq = null;
          managerWaiter.reject(new Error(words));
          break;
        }
        if (sent?.usageRangeKey) {
          this.set({ usageByRange: usageSettled(this.state.usageByRange, sent.usageRangeKey) });
        }
        if (sent?.olderTerminalId) {
          this.olderInFlight.delete(sent.olderTerminalId);
          this.patchChat(sent.olderTerminalId, (c) => ({ ...c, loadingOlder: false }));
        }
        if (sent?.pastListWorkdeskId) {
          const wdId = sent.pastListWorkdeskId;
          this.pastListInFlight.delete(wdId);
          const prev = this.state.pastSessionsByWorkdesk[wdId];
          if (prev) {
            this.set({
              pastSessionsByWorkdesk: {
                ...this.state.pastSessionsByWorkdesk,
                [wdId]: { ...prev, loading: false, error: words },
              },
            });
          }
        }
        if (sent?.pastSessionKey) {
          const pKey = sent.pastSessionKey;
          this.pastOpenInFlight.delete(pKey);
          const prev = this.state.pastSessions[pKey];
          if (prev) {
            this.set({
              pastSessions: {
                ...this.state.pastSessions,
                [pKey]: { ...prev, loading: false, loadingOlder: false, error: words },
              },
            });
          }
        }
        if (sent?.silentUnsupported && (event.refusal === "malformed" || event.refusal === "unsupported")) {
          // Older Mac build doesn't recognize v2 commands yet; degrade gracefully without spamming notices.
          break;
        }
        if (sent?.localId) this.markFailed(sent.terminalId, sent.localId, words);
        else this.notify(words);
        if (sent?.resync) this.openChat(sent.terminalId);
        // If an optimistic ask or task-request dismissal was refused, resync canonical state from the Mac.
        if (sent?.askDismissed) {
          this.send({ type: "list_asks" });
          if (sent.terminalId && this.activeChatId === sent.terminalId) this.openChat(sent.terminalId);
        }
        if (sent?.taskRef) {
          this.loadTaskDetail(sent.taskRef.workdeskId, sent.taskRef.taskId);
          this.loadTasks(sent.taskRef.workdeskId);
        }
        // A refused prepare_voice_approval leaves its waiter hanging; let it go.
        for (const [k, w] of this.voiceWaiters) {
          this.voiceWaiters.delete(k);
          w.reject(new Error(words));
        }
        break;
      }
    }
    // Keep the list's badges in step without waiting for the next refresh.
    if (event.type === "ask" || event.type === "ask_settled" || event.type === "asks" || event.type === "managers" || event.type === "workdesks") {
      const asks = this.state.asks;
      const managers = this.state.managers.map((m) => ({ ...m, openAsks: asks.filter((a) => a.terminalId === m.terminalId).length }));
      const workdesks = this.state.workdesks.map((wd) => {
        const threads = wd.threads.map((t) => ({ ...t, openAsks: asks.filter((a) => a.terminalId === t.terminalId).length }));
        return { ...wd, threads, openAsks: threads.reduce((s, t) => s + t.openAsks, 0) };
      });
      this.set({ managers, workdesks });
    }
  }

  /** What the thread or the Mac's own line has is no longer this phone's to keep. */
  private dropSettled(terminalId: string): void {
    const shown = new Set(this.chat(terminalId).pending.map((p) => p.localId));
    for (const o of [...this.outgoing]) if (o.terminalId === terminalId && !shown.has(o.pending.localId)) this.forgetSend(o.pending.localId);
  }

  /** Voice mode hooks in here to speak a new ask. */
  askArrived: ((ask: MobileAsk) => void) | null = null;
}

function sameAsk(a: MobileAsk, b: MobileAsk): boolean {
  return a.terminalId === b.terminalId && a.requestId === b.requestId;
}

/**
 * Prepends an older message page before the currently loaded slice,
 * deduplicating by message ID so scroll retries or live refreshes never duplicate rows.
 */
export function prependOlderMessages(
  existing: readonly ChatMessage[],
  older: readonly ChatMessage[],
): ChatMessage[] {
  if (older.length === 0) return [...existing];
  const seen = new Set(existing.map((m) => m.id));
  const uniqueOlder: ChatMessage[] = [];
  for (const m of older) {
    if (!seen.has(m.id)) {
      seen.add(m.id);
      uniqueOlder.push(m);
    }
  }
  return uniqueOlder.length > 0 ? [...uniqueOlder, ...existing] : [...existing];
}

/**
 * Merges a fresh `thread` tail snapshot with any older history already scrolled up
 * in this session so live reconnects/refreshes never drop earlier loaded batches.
 */
export function mergeThreadSnapshot(
  prev: ChatView,
  event: { messages: readonly ChatMessage[]; nextBefore?: number; hasMore?: boolean },
): ChatView {
  const hasPagination = typeof event.nextBefore === "number";
  if (
    hasPagination &&
    prev.loaded &&
    prev.messages.length > 0 &&
    typeof prev.nextBefore === "number" &&
    prev.nextBefore < event.nextBefore! &&
    event.messages.length > 0
  ) {
    const firstIncomingId = event.messages[0].id;
    const overlapIdx = prev.messages.findIndex((m) => m.id === firstIncomingId);
    if (overlapIdx > 0) {
      const keptPrefix = prev.messages.slice(0, overlapIdx);
      return {
        ...prev,
        messages: prependOlderMessages(event.messages, keptPrefix),
        nextBefore: prev.nextBefore,
        hasOlder: prev.hasOlder,
        loadingOlder: false,
      };
    }
  }
  return {
    ...prev,
    messages: event.messages,
    nextBefore: hasPagination ? event.nextBefore : undefined,
    hasOlder: hasPagination ? Boolean(event.hasMore) : false,
    loadingOlder: false,
  };
}

/**
 * Merges a live `thread_live` update into the existing message list in-place.
 * Handles both deterministic IDs (exact match) and older Mac builds whose
 * streaming flush assigned a fresh `aN` ID on each tick — replacing the
 * active unfinished assistant turn (or matching first part key) in-place so
 * steps and partial replies never duplicate and collapse on refresh.
 */
export function mergeLiveMessage(messages: readonly ChatMessage[], incoming: ChatMessage): ChatMessage[] {
  const exactIdx = messages.findIndex((m) => m.id === incoming.id);
  if (exactIdx >= 0) {
    return messages.map((m, j) => (j === exactIdx ? incoming : m));
  }
  if (incoming.role === "assistant" && messages.length > 0) {
    const lastIdx = messages.length - 1;
    const last = messages[lastIdx];
    if (last.role === "assistant") {
      const sameTurnByFirstKey =
        !!incoming.parts[0]?.key &&
        !!last.parts[0]?.key &&
        last.parts[0].key === incoming.parts[0].key;
      if (!last.done || sameTurnByFirstKey) {
        return messages.map((m, j) => (j === lastIdx ? incoming : m));
      }
    }
  }
  return [...messages, incoming];
}

function withMessageReaction(c: ChatView, messageId: string, by: "user" | "agent", emoji: ChatReactionEmoji | null): ChatView {
  return {
    ...c,
    messages: c.messages.map((m) => {
      if (m.id !== messageId || m.role === "note") return m;
      const { reactions: was, ...rest } = m;
      const reactions = withReaction(was, by, emoji);
      return { ...rest, ...(reactions ? { reactions } : {}) } as ChatMessage;
    }),
  };
}

/**
 * Drops a pending message once the Mac shows it: in the thread or its line, by
 * the id it was sent with. From a Mac that keeps no ids (or once one has said
 * it's saved), a user message with the same words, sent no earlier than a
 * minute before it.
 */
function settle(c: ChatView, byId = false): ChatView {
  if (c.pending.length === 0) return c;
  const shown = new Set([...c.messages.map((m) => m.id), ...(c.queue?.items ?? []).map((i) => i.id)]);
  if (c.pending.some((p) => shown.has(p.localId))) c = { ...c, pending: c.pending.filter((p) => !shown.has(p.localId)) };
  const users = c.messages.filter((m): m is Extract<ChatMessage, { role: "user" }> => m.role === "user");
  const used = new Set<string>();
  const pending = c.pending.filter((p) => {
    if (p.state === "failed" || (byId && p.state !== "sent")) return true;
    const sentAt = Date.parse(p.at);
    const since = sentAt - 60_000;
    const match = users.find((u) => {
      // One with an id from a phone is its own message, not this one.
      if (used.has(u.id) || u.id.startsWith("local-")) return false;
      const uAt = Date.parse(u.at) || 0;
      if (uAt < since) return false;
      if (u.text.trim() === p.text) return true;
      return false;
    });
    if (!match) return true;
    used.add(match.id);
    return false;
  });
  return pending.length === c.pending.length ? c : { ...c, pending };
}

function legacyMessage(m: MobileChatMessage): ChatMessage {
  if (m.role === "user") return { role: "user", id: m.id, text: m.text, at: m.at ?? "" };
  return { role: "assistant", id: m.id, parts: [{ type: "text", key: "t", text: m.text, done: true }], done: true };
}

const LEGACY_LIVE = "legacy-live";

function withLegacyLive(messages: readonly ChatMessage[], text: string, done: boolean): ChatMessage[] {
  const rest = messages.filter((m) => m.id !== LEGACY_LIVE);
  const live: ChatMessage = { role: "assistant", id: done ? `legacy-${rest.length}` : LEGACY_LIVE, parts: [{ type: "text", key: "t", text, done }], done };
  return [...rest, live];
}

function synthesizeWorkdesksFromManagers(managers: readonly MobileManager[], asks: readonly MobileAsk[]): MobileWorkdesk[] {
  const byId = new Map<string, MobileWorkdesk>();
  for (const m of managers) {
    const openAsks = asks.filter((a) => a.terminalId === m.terminalId).length || m.openAsks;
    const thread: MobileThread = {
      terminalId: m.terminalId,
      workdeskId: m.workdeskId,
      workdeskName: m.workdeskName,
      name: m.name,
      agent: m.agent,
      isManager: true,
      chat: m.chat,
      running: m.running,
      busy: m.busy,
      openAsks,
      ...(m.lastReply ? { lastReply: m.lastReply } : {}),
      ...(m.lastAt ? { lastAt: m.lastAt } : {}),
      ...(m.execution ? { execution: m.execution } : {}),
    };
    const existing = byId.get(m.workdeskId);
    if (existing) {
      existing.threads.push(thread);
      existing.openAsks += openAsks;
    } else {
      byId.set(m.workdeskId, {
        workdeskId: m.workdeskId,
        name: m.workdeskName,
        active: byId.size === 0,
        managerId: m.terminalId,
        folders: [],
        threads: [thread],
        taskCounts: { needs: 0, working: 0, next: 0, done: 0, total: 0 },
        artifactCount: 0,
        noteCount: 0,
        openAsks,
      });
    }
  }
  return [...byId.values()];
}
