/**
 * Feynest on the phone, as the Mac sees it: the workdesk managers to list,
 * their chats to read and write, and their questions and permissions to
 * answer, under the rules in approval-policy.ts.
 *
 * Transport-free: it takes wire messages in and hands wire messages out, so
 * the relay (relay-client.ts) can change and the tests need no network.
 */

import { CHAT_ANSWER_LIMITS, type ApprovalDecision, type ChatAttachment, type ChatAnswers, type ChatEvent, type ChatQuestion, type SettleAskResult } from "../../shared/chat-events";
import { EMPTY_QUEUE, MESSAGE_ID } from "../../shared/chat-outbox";
import { isReaction, type ChatReactionEmoji } from "../../shared/chat-reactions";
import type { ChatTranscript, OpenAsk } from "../../shared/chat-transcript";
import { buildAwaySummary } from "../../shared/away-summary";
import {
  INTRODUCTION_LIMITS,
  cleanGrants,
  cleanHostCard,
  commandGrant,
  eventFor,
  introductionChallenge,
  isIntroductionId,
  mayCommand,
  type HostGrant,
  type HostPeer,
} from "../../shared/host-protocol";
import { getVendorCloudProfile, isAllowedVendorCloudUrl, isCloudCreateProven, type CloudVendor, type ExecutionTargetV1 } from "../../shared/execution-target";
import { clampUsageRelaySnapshot, normalizeUsageRelayRange, type NormalizedUsageRelayRangeV1, type UsageRelaySnapshotV1 } from "../../shared/usage-relay";
import {
  MOBILE_LIMITS,
  MOBILE_PROTOCOL_VERSION,
  approvalChallenge,
  MOBILE_FEATURES,
  modeChallenge,
  modeNeedsFaceId,
  parseTaskAskId,
  pairingReplyTranscript,
  pairingTranscript,
  pullOnWakeChallenge,
  type MobileActivity,
  type MobileAgent,
  type MobileArtifactSummary,
  type MobileAsk,
  type MobileAwaySummary,
  type MobileChatMessage,
  type MobileCommand,
  type MobileCommandEnvelope,
  type MobileEvent,
  type MobileFolder,
  type MobileLinkCanSend,
  type MobileLinkWhenAsleep,
  type MobileLinkWhoCanStart,
  type MobileManager,
  type MobileNoteSummary,
  type MobilePullIntent,
  type MobileQuestionAsk,
  type MobileRefusal,
  type MobileScheduleDetail,
  type MobileScheduleSummary,
  type MobileSpawnableAgent,
  type MobileTaskDetail,
  type MobileTaskSummary,
  type MobileTerminalActivity,
  type MobileThread,
  type MobileThreadExecution,
  type MobileWire,
  type MobileWorkdesk,
  type MobileWorkdeskLink,
  type MobileWorkdeskLinkMessage,
  type MobileWorkdeskLinkTarget,
} from "../../shared/mobile-protocol";
import type { PushAlert, PushMeta } from "../../shared/relay-protocol";
import { approvalAsk, judgeApproval } from "./approval-policy";
import { hmac, keyFromX963, newPairingCode, newToken, normalisePairingCode, open as openBox, sameMac, seal, sharedKey, verifyFaceId } from "./device-crypto";
import { grantsOf, type DeviceStore, type PairedDevice } from "./device-store";
import { activityOf, chatSettingsOf, cleanAttachments, fitSingleMessage, imageSource, offeredChange, threadMessagePage, threadMessages, trimMessage, type Shot, trimQueue } from "./thread";

export interface ManagerRef {
  terminalId: string;
  workdeskId: string;
  workdeskName: string;
  name: string;
  agent: MobileAgent;
  /** In chat mode, so the phone can drive it. */
  chat: boolean;
  /** Supports Chat mode (so a PTY worker can be moved into Chat mode from the phone). */
  canChat?: boolean;
  /** Parent terminal that spawned this worker, when any. */
  parentTerminalId?: string;
  /** Who started this terminal on the Mac ("agent" for spawned workers, "user" otherwise). */
  origin?: "agent" | "user";
  /** Live PTY runtime state for terminal-mode workers (chat === false). */
  ptyRunning?: boolean;
  ptyBusy?: boolean;
  /** Honest telemetry-backed turn state for terminal-mode workers (chat === false). */
  terminalActivity?: MobileTerminalActivity;
  /** Active foreground tool name when a terminal-mode worker is working. */
  terminalTool?: string;
  /** Unified activity state overlaid by host `ActivityPublisher` (`overlayThreadActivity`). */
  agentState?: MobileThread["agentState"];
  stateSince?: string;
  isManager?: boolean;
  folderId?: string;
  folderName?: string;
  /** Optional Cloud / remote execution details attached by main or tests. */
  execution?: MobileThreadExecution;
}

export interface WorkdeskRef {
  workdeskId: string;
  name: string;
  active: boolean;
  managerId: string | null;
  folders: MobileFolder[];
  threads: ManagerRef[];
  noteCount: number;
}

export type SpawnAgentResult =
  | { ok: true; thread: ManagerRef }
  | { ok: false; refusal: MobileRefusal; detail?: string };

export interface ArtifactPreviewOut {
  image?: ImageOut;
  markdown?: string;
}

export interface BridgeChat {
  running(terminalId: string): boolean;
  busy(terminalId: string): boolean;
  transcript(terminalId: string): ChatTranscript | null;
  historyTranscript?(terminalId: string): Promise<ChatTranscript | null>;
  /** True once the message is saved, whether it went to the agent or waits. */
  send(terminalId: string, text: string, attachments?: ChatAttachment[], opts?: { id?: string; when?: "after" }): boolean;
  /** Whether a message with this id was already taken. */
  accepted?(terminalId: string, messageId: string): boolean;
  sendQueued?(terminalId: string, messageId: string): boolean;
  editQueued?(terminalId: string, messageId: string, text: string): boolean;
  removeQueued?(terminalId: string, messageId: string): boolean;
  react?(terminalId: string, messageId: string, emoji: ChatReactionEmoji | null): boolean;
  interrupt(terminalId: string): void;
  answer(terminalId: string, requestId: string, decision: ApprovalDecision, note?: string): SettleAskResult;
  answerQuestion(terminalId: string, requestId: string, answers: ChatAnswers | null): SettleAskResult;
  openAsks(): OpenAsk[];
  lastReply(terminalId: string): string | null;
  /** The picture a tool call in this chat looked at (T-80), by the call's id. */
  viewedImage?(terminalId: string, toolCallId: string): string | null;
}

/** An id from the thread itself: the agent's messages carry ids that aren't MESSAGE_ID. */
function isMessageId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= MOBILE_LIMITS.maxIdChars;
}

/** A picture, ready for the phone: a JPEG no larger than MOBILE_LIMITS allows, or null when it can't be read. */
export type ImageOut = { mime: string; data: Buffer; width?: number; height?: number } | null;

export interface MobileBridgeDeps {
  devices: DeviceStore;
  macName: () => string;
  /** Only "dev" on local dev builds; undefined on normal production apps. */
  channel?: () => "dev" | undefined;
  managers: () => Promise<ManagerRef[]>;
  /** Full workdesk inventory (folders, manager, all chat threads). Falls back to synthesizing from managers(). */
  workdesks?: () => Promise<WorkdeskRef[]>;
  history?: Pick<import("./history").MobileHistory, "list" | "open" | "continue">;
  /** Scoped spawn of a new chat agent on a registered workdesk folder. Never accepts raw paths. */
  spawnAgent?: (req: {
    workdeskId: string;
    folderId: string;
    agent: MobileSpawnableAgent;
    name?: string;
    prompt?: string;
  }) => Promise<SpawnAgentResult>;
  /** Scoped spawn of a vendor Cloud session on a registered workdesk folder, using the same path desktop uses. */
  spawnCloudAgent?: (req: {
    workdeskId: string;
    folderId: string;
    provider: CloudVendor;
    name?: string;
    prompt?: string;
    environmentId?: string;
    projectRef?: string;
    useLocalBundle?: boolean;
  }) => Promise<SpawnAgentResult>;
  /** Wakes an unstarted chat-mode agent, or moves a chat-capable PTY worker into Chat mode. */
  startChat?: (terminalId: string) => Promise<{ ok: true } | { ok: false; refusal?: MobileRefusal; detail?: string }>;
  /** Changes a running chat's model, effort or mode, the way the Mac's own picker does. Already checked against what the agent offers. */
  configureChat?: (
    terminalId: string,
    change: { model?: string | null; effort?: string | null; mode?: string },
  ) => Promise<{ ok: true } | { ok: false; refusal?: MobileRefusal; detail?: string }>;
  /** Seats an existing agent or starts a new agent as the workdesk manager. */
  assignManager?: (req: {
    workdeskId: string;
    terminalId?: string;
    folderId?: string;
    agent?: MobileSpawnableAgent;
    name?: string;
  }) => Promise<SpawnAgentResult>;
  /** Clears the workdesk manager seat (leaving agents running). */
  removeManager?: (req: {
    workdeskId: string;
  }) => Promise<{ ok: true } | { ok: false; refusal?: MobileRefusal; detail?: string }>;
  /** Tasks belonging to a workdesk. */
  workdeskTasks?: (workdeskId: string) => MobileTaskSummary[];
  /** Full task detail for one task on a workdesk. */
  taskDetail?: (workdeskId: string, taskId: string) => MobileTaskDetail | null;
  /** Artifacts registered on a workdesk. */
  workdeskArtifacts?: (workdeskId: string) => Promise<MobileArtifactSummary[]>;
  /** Preview image (thumb or mobile capture) and/or markdown text for one artifact. */
  artifactPreview?: (workdeskId: string, key: string, theme: "dark" | "light") => Promise<ArtifactPreviewOut | null>;
  /** Notes on a workdesk canvas. */
  workdeskNotes?: (workdeskId: string) => Promise<MobileNoteSummary[]>;
  /** Open task board requests (ask_user / ask_approval) belonging to a chat's active tasks. */
  taskAsks?: (terminalId: string) => MobileQuestionAsk[];
  /** Answers one task request on the Mac (via taskRunner.answer) and returns updated task detail. */
  answerTaskRequest?: (req: {
    workdeskId: string;
    taskId: string;
    requestId: string;
    text: string;
  }) => Promise<{ ok: true; task?: MobileTaskDetail } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  /** Creates a new task on a registered workdesk. */
  createTask?: (req: {
    workdeskId: string;
    title: string;
    body?: string;
  }) => Promise<{ ok: true; task: MobileTaskDetail } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  /** Starts / hands over a task to the workdesk manager (or chosen terminal). */
  startTask?: (req: {
    workdeskId: string;
    taskId: string;
    terminalId: string;
  }) => Promise<{ ok: true; task?: MobileTaskDetail } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  /** Posts a user reply onto a task thread (and delivers it to the active agent). */
  replyTask?: (req: {
    workdeskId: string;
    taskId: string;
    text: string;
  }) => Promise<{ ok: true; task?: MobileTaskDetail } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  /** Marks a task done or reopens it. */
  completeTask?: (req: {
    workdeskId: string;
    taskId: string;
    done: boolean;
  }) => Promise<{ ok: true; task?: MobileTaskDetail } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  /** Approves or dismisses a pending `Then` follow-up clause on a task. */
  resolveThenClause?: (req: {
    workdeskId: string;
    taskId: string;
    clauseId: string;
    action: "approve" | "dismiss";
  }) => Promise<{ ok: true; task?: MobileTaskDetail } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  /** Linked workdesks, linkable targets, and recent cross-workdesk messages for one workdesk. */
  workdeskLinks?: (workdeskId: string) => {
    links: MobileWorkdeskLink[];
    targets: MobileWorkdeskLinkTarget[];
    messages: MobileWorkdeskLinkMessage[];
  };
  createWorkdeskLink?: (req: {
    workdeskId: string;
    partnerHostId: string;
    partnerWorkdeskId: string;
    userApproved: true;
    whoCanStart?: MobileLinkWhoCanStart;
    canSend?: MobileLinkCanSend;
    whenAsleep?: MobileLinkWhenAsleep;
  }) => Promise<{ ok: true } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  updateWorkdeskLink?: (req: {
    workdeskId: string;
    linkId: string;
    whoCanStart?: MobileLinkWhoCanStart;
    canSend?: MobileLinkCanSend;
    whenAsleep?: MobileLinkWhenAsleep;
  }) => Promise<{ ok: true } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  removeWorkdeskLink?: (req: {
    workdeskId: string;
    linkId: string;
  }) => Promise<{ ok: true } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  sendToLinkedWorkdesk?: (req: {
    workdeskId: string;
    toHostId: string;
    toWorkdeskId: string;
    body: string;
  }) => Promise<{ ok: true } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  resolveAsleepLinkMessage?: (req: {
    workdeskId: string;
    messageId: string;
    action: "wake" | "hold";
  }) => Promise<{ ok: true } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  /** Hybrid Scheduled Tasks for a workdesk (never includes Memory Curator nightly tidy). */
  workdeskSchedules?: (workdeskId: string) => MobileScheduleSummary[];
  scheduleDetail?: (workdeskId: string, scheduleId: string) => MobileScheduleDetail | null;
  scheduleLog?: (workdeskId: string, scheduleId: string, runId: string) => { log: string; truncated?: boolean } | null;
  runScheduleNow?: (req: {
    workdeskId: string;
    scheduleId: string;
  }) => Promise<{ ok: true; schedule?: MobileScheduleDetail } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  toggleSchedule?: (req: {
    workdeskId: string;
    scheduleId: string;
    enabled: boolean;
  }) => Promise<{ ok: true; schedule?: MobileScheduleDetail } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  chat: BridgeChat;
  /** live: live text that isn't worth keeping for a phone that's away. */
  send: (wire: MobileWire, opts?: { live?: boolean }) => void;
  /** Wake the phones with a push and optional non-secret routing/context metadata. */
  push?: (to: string, alert: PushAlert, meta?: PushMeta) => void;
  /** Tell the relay to drop a device: removed here, or one that failed to pair. */
  forget?: (deviceId: string) => void;
  /** Where this host's room is. Without it, a phone can't introduce hosts here. */
  relayUrl?: () => string | null;
  /** A one-time relay invite for another host, registered with the room. */
  newInvite?: (expiresAt: number) => string;
  /** The hosts introduced here changed: connect to them, or leave them. */
  peersChanged?: () => void;
  /** A host was removed, from either side or a phone: nothing it sent is kept. */
  peerRemoved?: (hostId: string) => void;
  /** Whether this device is in the room now. */
  online?: (deviceId: string) => boolean;
  now?: () => number;
  /** Keep a picture the phone sent as a file the agent can read. */
  saveAttachment?: (name: string, mime: string, data: Buffer) => Promise<ChatAttachment | null>;
  /** Read a picture the chat names, made small for the phone. */
  readImage?: (path: string) => Promise<ImageOut>;
  /** Shrink a picture the agent took (base64) for the phone. */
  shrinkImage?: (data: Buffer, mime: string) => Promise<ImageOut>;
  /** The board tasks a chat is on. */
  tasks?: (terminalId: string) => MobileActivity["tasks"];
  /** Live Cloud / remote execution state for a terminal, owned by main's CloudRegistry. */
  executionOf?: (terminalId: string) => ExecutionTargetV1 | null;
  /** Durable pull-on-wake queue operations (always into a separate worktree, never merged). */
  listPullIntents?: () => MobilePullIntent[];
  requestPullOnWake?: (req: {
    requestId: string;
    deviceId: string;
    terminalId: string;
    remoteBranch?: string;
    commitOid?: string;
    expectedOwnershipEpoch: number;
    expiresAt: number;
  }) => Promise<{ ok: true; intent: MobilePullIntent } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  cancelPullOnWake?: (intentId: string) => Promise<{ ok: true; intent: MobilePullIntent } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  /** Pull-on-wake confirmation after local resume conflict. */
  confirmPullOnWake?: (req: {
    intentId: string;
    requestId: string;
    deviceId: string;
    expiresAt: number;
  }) => Promise<{ ok: true; intent: MobilePullIntent } | { ok: false; refusal: MobileRefusal; detail?: string }>;
  /** Compact read-only usage & quota snapshot for this host (served over E2EE relay). */
  getUsage?: (range: NormalizedUsageRelayRangeV1) => Promise<UsageRelaySnapshotV1 | null>;
  /** A phone paired, or was removed: for the settings screen. */
  changed?: () => void;
  log?: (line: string) => void;
}

interface VoiceToken {
  deviceId: string;
  terminalId: string;
  requestId: string;
  expiresAt: number;
}

interface Pairing {
  code: string;
  expiresAt: number;
  tries: number;
}

const CHAT_HISTORY_MESSAGES = 40;
const SPAWNABLE_AGENTS: ReadonlySet<string> = new Set(["claude", "codex", "opencode", "antigravity"]);
const LINK_WHO_CAN_START_SET: ReadonlySet<string> = new Set(["both", "this_only", "partner_only"]);
const LINK_CAN_SEND_SET: ReadonlySet<string> = new Set(["messages_only", "messages_and_followups"]);
const LINK_WHEN_ASLEEP_SET: ReadonlySet<string> = new Set(["ask", "wake", "hold"]);

export class MobileBridge {
  private keys = new Map<string, Buffer>();
  private managerCache = new Map<string, ManagerRef>();
  private workdeskCache = new Map<string, WorkdeskRef>();
  private voiceTokens = new Map<string, VoiceToken>();
  private pairing: Pairing | null = null;
  private deltas = new Map<string, string>();
  /** Chats whose last message changed since the last flush. */
  private liveDirty = new Set<string>();
  private activityDirty = new Set<string>();
  /** Pictures agents took that aren't files (browser screenshots), newest last, per chat. */
  private shots = new Map<string, Shot[]>();
  private shotSeq = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: MobileBridgeDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ── Pairing ─────────────────────────────────────────────────────

  /** A code to type on the phone. A new one replaces the last. */
  startPairing(): { macId: string; code: string; expiresAt: string } {
    this.pairing = { code: newPairingCode(), expiresAt: this.now() + MOBILE_LIMITS.pairingCodeMs, tries: 0 };
    return { macId: this.deps.devices.macId, code: this.pairing.code, expiresAt: new Date(this.pairing.expiresAt).toISOString() };
  }

  cancelPairing(): void {
    this.pairing = null;
  }

  get pairingOpen(): boolean {
    return !!this.pairing && this.pairing.expiresAt > this.now();
  }

  removeDevice(deviceId: string): boolean {
    const device = this.deps.devices.get(deviceId);
    // Only this host's own connection may be left, with no device here.
    const hostId = device
      ? device.kind === "host" ? device.hostId : undefined
      : this.deps.devices.peers().find((p) => p.roomId === deviceId)?.macId;
    this.keys.delete(deviceId);
    for (const [token, v] of this.voiceTokens) if (v.deviceId === deviceId) this.voiceTokens.delete(token);
    const removed = this.deps.devices.remove(deviceId);
    this.deps.forget?.(deviceId);
    if (removed && hostId) {
      this.peersUpdated();
      this.deps.peerRemoved?.(hostId);
    }
    if (removed) this.deps.changed?.();
    return removed;
  }

  /** Change what a paired client may do, from this host's Settings. It's told at once. */
  setGrants(deviceId: string, grants: readonly HostGrant[]): boolean {
    if (!this.deps.devices.setGrants(deviceId, grants)) return false;
    const device = this.deps.devices.get(deviceId);
    if (device) this.tell(device, this.helloFor(device));
    if (device?.kind === "host") this.peersUpdated();
    this.deps.changed?.();
    return true;
  }

  // ── Other hosts ─────────────────────────────────────────────────

  private hostPeers(): HostPeer[] {
    return this.deps.devices
      .list()
      .filter((d) => d.kind === "host" && d.hostId)
      .map((d) => ({
        hostId: d.hostId!,
        name: d.name,
        grants: grantsOf(d),
        introducedAt: d.pairedAt,
        ...(d.lastSeenAt ? { lastSeenAt: d.lastSeenAt } : {}),
        ...(this.deps.online ? { online: this.deps.online(d.deviceId) } : {}),
      }));
  }

  /** Phones only: one host never learns which others this one knows. */
  private peersUpdated(): void {
    this.deps.peersChanged?.();
    const peers = this.hostPeers();
    for (const d of this.deps.devices.list()) if (d.kind !== "host") this.tell(d, { type: "peers", peers });
  }

  /**
   * A phone paired here introduces another host. Counts only with that
   * phone's Face ID signature over both hosts' keys, once, and in time.
   */
  private introducePeer(device: PairedDevice, seq: number, cmd: Extract<MobileCommand, { type: "introduce_peer" }>): void {
    const relayUrl = this.deps.relayUrl?.();
    if (!relayUrl) return this.refuse(device, seq, "unsupported");
    const { devices } = this.deps;
    const peer = cleanHostCard(cmd.peer);
    const grants = cleanGrants(cmd.grants);
    if (!peer || !isIntroductionId(cmd.introductionId) || !Number.isSafeInteger(cmd.expiresAt) || typeof cmd.faceIdSignature !== "string") {
      return this.refuse(device, seq, "malformed");
    }
    if (!grants.length || grants.length !== cmd.grants.length) return this.refuse(device, seq, "malformed");
    if (peer.macId === devices.macId || peer.roomId === devices.roomId || devices.get(peer.roomId)?.kind === "phone") return this.refuse(device, seq, "malformed");
    try {
      keyFromX963(peer.agreeKey);
    } catch {
      return this.refuse(device, seq, "malformed");
    }
    const now = this.now();
    if (cmd.expiresAt <= now || cmd.expiresAt > now + INTRODUCTION_LIMITS.maxMs + MOBILE_LIMITS.clockSkewMs) return this.refuse(device, seq, "introduction_expired");
    const challenge = introductionChallenge({
      deviceId: device.deviceId,
      introductionId: cmd.introductionId,
      hosts: [{ macId: devices.macId, roomId: devices.roomId, agreeKey: devices.macKey.publicKey, relayUrl }, peer],
      grants,
      expiresAt: cmd.expiresAt,
    });
    if (!verifyFaceId(device.faceIdKey, challenge, cmd.faceIdSignature)) return this.refuse(device, seq, "face_id_signature_bad");
    if (devices.introductionUsed(cmd.introductionId)) return this.refuse(device, seq, "introduction_used");
    const others = devices.peers().filter((p) => p.macId !== peer.macId);
    if (others.length >= INTRODUCTION_LIMITS.maxPeers) return this.refuse(device, seq, "failed", `This host is already connected to ${INTRODUCTION_LIMITS.maxPeers} others.`);
    const replaced = devices.introduce(peer, grants, { id: cmd.introductionId, expiresAt: cmd.expiresAt }, now);
    for (const id of [peer.roomId, ...replaced]) this.keys.delete(id);
    for (const id of replaced) this.deps.forget?.(id);
    this.deps.log?.("[mobile] a phone introduced another host");
    this.peersUpdated();
    this.deps.changed?.();
    this.ok(device, seq);
  }

  private handlePair(req: Extract<MobileWire, { kind: "pair_request" }>): void {
    const deviceId = typeof req.deviceId === "string" ? req.deviceId : "";
    if (!deviceId || deviceId.length > MOBILE_LIMITS.maxIdChars) return;
    // A refusal also takes a device the relay let in with the QR token back
    // out of the room, unless it was already paired here.
    const reply = (wire: MobileWire) => {
      this.deps.send(wire);
      if (wire.kind === "pair_result" && !wire.ok && !this.deps.devices.get(deviceId)) this.deps.forget?.(deviceId);
    };
    const pending = this.pairing;
    if (!pending || pending.expiresAt <= this.now()) {
      this.pairing = null;
      reply({ kind: "pair_result", deviceId, ok: false, reason: "expired" });
      return;
    }
    try {
      keyFromX963(req.agreeKey);
      keyFromX963(req.faceIdKey);
    } catch {
      reply({ kind: "pair_result", deviceId, ok: false, reason: "malformed" });
      return;
    }
    const macId = this.deps.devices.macId;
    const expected = hmac(normalisePairingCode(pending.code), pairingTranscript({ macId, deviceId, agreeKey: req.agreeKey, faceIdKey: req.faceIdKey }));
    if (typeof req.proof !== "string" || !sameMac(expected, req.proof)) {
      pending.tries += 1;
      if (pending.tries >= MOBILE_LIMITS.pairingTries) {
        this.pairing = null;
        reply({ kind: "pair_result", deviceId, ok: false, reason: "too_many_tries" });
      } else {
        reply({ kind: "pair_result", deviceId, ok: false, reason: "bad_code" });
      }
      return;
    }
    this.pairing = null;
    const name = typeof req.deviceName === "string" && req.deviceName.trim() ? req.deviceName.trim().slice(0, 80) : "iPhone";
    this.deps.devices.add({ deviceId, name, agreeKey: req.agreeKey, faceIdKey: req.faceIdKey, pairedAt: new Date(this.now()).toISOString() });
    this.keys.delete(deviceId);
    const macAgreeKey = this.deps.devices.macKey.publicKey;
    reply({
      kind: "pair_result",
      deviceId,
      ok: true,
      macAgreeKey,
      proof: hmac(normalisePairingCode(pending.code), pairingReplyTranscript({ macId, deviceId, macAgreeKey })),
    });
    this.deps.log?.(`[mobile] paired ${name}`);
    this.deps.changed?.();
  }

  // ── Wire in ─────────────────────────────────────────────────────

  /**
   * from: the device id the relay vouches for (its key's hash). A message
   * that claims to be from another device is dropped.
   */
  async handleWire(raw: unknown, from?: string): Promise<void> {
    if (!raw || typeof raw !== "object") return;
    const wire = raw as MobileWire;
    if (wire.kind === "pair_request") {
      if (from !== undefined && wire.deviceId !== from) return;
      return this.handlePair(wire);
    }
    if (wire.kind !== "cmd" || typeof wire.from !== "string" || !wire.box) return;
    if (from !== undefined && wire.from !== from) return;
    const device = this.deps.devices.get(wire.from);
    if (!device) return;
    const key = this.keyFor(device);
    const plain = openBox(key, wire.box);
    if (plain === null) return;
    let envelope: MobileCommandEnvelope;
    try {
      envelope = JSON.parse(plain) as MobileCommandEnvelope;
    } catch {
      return;
    }
    if (envelope?.v !== MOBILE_PROTOCOL_VERSION || !envelope.cmd || typeof envelope.at !== "string") return;
    const at = Date.parse(envelope.at);
    if (!Number.isFinite(at) || Math.abs(at - this.now()) > MOBILE_LIMITS.clockSkewMs) {
      // Reply with explicit too_old (after replay protection) so the phone shows a clear state instead of hanging.
      if (this.deps.devices.takeSeq(device.deviceId, envelope.seq, new Date(this.now()).toISOString())) {
        this.refuse(device, envelope.seq, "too_old");
      }
      return;
    }
    if (!this.deps.devices.takeSeq(device.deviceId, envelope.seq, new Date(this.now()).toISOString())) return;
    try {
      await this.dispatch(device, envelope.seq, envelope.cmd);
    } catch (error) {
      this.deps.log?.(`[mobile] command failed: ${error instanceof Error ? error.message : String(error)}`);
      this.tell(device, { type: "result", seq: envelope.seq, ok: false, refusal: "failed" });
    }
  }

  private keyFor(device: PairedDevice): Buffer {
    let key = this.keys.get(device.deviceId);
    if (!key) {
      key = sharedKey(this.deps.devices.macKey, device.agreeKey, this.deps.devices.macId, device.deviceId);
      this.keys.set(device.deviceId, key);
    }
    return key;
  }

  /** The one way out to a client, so what it isn't granted never leaves, whoever asked for it. */
  private tell(device: PairedDevice, event: MobileEvent, live = false): void {
    // Read again: it may have been removed, or held to less, while a command ran.
    const current = this.deps.devices.get(device.deviceId);
    const allowed = current && eventFor(grantsOf(current), event);
    if (!allowed) return;
    this.deps.send({ kind: "evt", to: current.deviceId, box: seal(this.keyFor(current), JSON.stringify(allowed)) }, live ? { live: true } : undefined);
  }

  /** Wake the phones that may see this. Hosts have no push. */
  private pushAll(alert: PushAlert, meta: PushMeta): void {
    if (!this.deps.push) return;
    const phones = this.deps.devices.list().filter((d) => d.kind !== "host");
    const needed: HostGrant = alert === "reply" ? "view" : "answer";
    const allowed = phones.filter((d) => grantsOf(d).includes(needed));
    if (allowed.length === phones.length) return this.deps.push("*", alert, meta);
    for (const d of allowed) this.deps.push(d.deviceId, alert, meta);
  }

  private tellAll(event: MobileEvent, live = false): void {
    for (const device of this.deps.devices.list()) this.tell(device, event, live);
  }

  private ok(device: PairedDevice, seq: number): void {
    this.tell(device, { type: "result", seq, ok: true });
  }

  private refuse(device: PairedDevice, seq: number, refusal: MobileRefusal, detail?: string): void {
    this.tell(device, { type: "result", seq, ok: false, refusal, ...(detail ? { detail } : {}) });
  }

  // ── Commands ────────────────────────────────────────────────────

  async refreshManagers(): Promise<ManagerRef[]> {
    const [managers, workdesks] = await Promise.all([
      this.deps.managers(),
      this.deps.workdesks ? this.deps.workdesks().catch(() => [] as WorkdeskRef[]) : Promise.resolve([] as WorkdeskRef[]),
    ]);
    const next = new Map<string, ManagerRef>();
    for (const m of managers) next.set(m.terminalId, { ...m, isManager: m.isManager ?? true });
    this.workdeskCache.clear();
    for (const wd of workdesks) {
      this.workdeskCache.set(wd.workdeskId, { ...wd, folders: wd.folders.filter((f, i, all) => all.findIndex(other => other.folderId === f.folderId) === i) });
      for (const t of wd.threads) next.set(t.terminalId, t);
    }
    this.managerCache = next;
    return managers;
  }

  private async manager(terminalId: unknown): Promise<ManagerRef | null> {
    if (typeof terminalId !== "string" || terminalId.length > MOBILE_LIMITS.maxIdChars) return null;
    if (!this.managerCache.has(terminalId)) await this.refreshManagers();
    return this.managerCache.get(terminalId) ?? null;
  }

  private executionFor(m: Pick<ManagerRef, "terminalId" | "execution">): MobileThreadExecution | undefined {
    const live = toMobileExecution(this.deps.executionOf?.(m.terminalId));
    return live ?? m.execution;
  }

  private toMobileThread(m: ManagerRef, asks: readonly OpenAsk[]): MobileThread {
    const execution = this.executionFor(m);
    const cloud = execution?.kind === "vendor_cloud";
    const cloudConfirmedWorking =
      cloud &&
      execution.attachment === "attached" &&
      execution.certainty === "authoritative" &&
      (execution.remoteState === "working" || execution.remoteState === "starting");
    const running = m.chat ? this.deps.chat.running(m.terminalId) : m.ptyRunning === true;
    const busy = cloud
      ? cloudConfirmedWorking
      : m.chat
        ? running && this.deps.chat.busy(m.terminalId)
        : m.terminalActivity !== undefined
          ? m.terminalActivity === "working"
          : m.ptyBusy === true;
    const transcript = m.chat ? this.deps.chat.transcript(m.terminalId) : null;
    const last = transcript ? lastAssistantText(transcript) : null;
    const lastAt = transcript ? lastTranscriptAt(transcript) : null;
    const chatAskCount = asks.filter((a) => a.terminalId === m.terminalId).length;
    const taskAskCount = this.deps.taskAsks?.(m.terminalId).length ?? 0;
    return {
      terminalId: m.terminalId,
      workdeskId: m.workdeskId,
      workdeskName: m.workdeskName,
      ...(m.folderId ? { folderId: m.folderId } : {}),
      ...(m.folderName ? { folderName: m.folderName } : {}),
      ...(m.parentTerminalId ? { parentTerminalId: m.parentTerminalId } : {}),
      ...(m.origin ? { origin: m.origin } : {}),
      name: m.name,
      agent: m.agent,
      isManager: m.isManager === true,
      chat: m.chat,
      ...(m.canChat !== undefined ? { canChat: m.canChat } : {}),
      running,
      busy,
      ...(m.agentState ? { agentState: m.agentState } : {}),
      ...(m.stateSince ? { stateSince: m.stateSince } : {}),
      ...(!m.chat && m.terminalActivity ? { terminalActivity: m.terminalActivity } : {}),
      ...(!m.chat && m.terminalActivity === "working" && m.terminalTool ? { terminalTool: m.terminalTool } : {}),
      openAsks: chatAskCount + taskAskCount,
      ...(last ? { lastReply: clip(last, 160) } : {}),
      ...(lastAt ? { lastAt } : {}),
      ...(execution ? { execution } : {}),
    };
  }

  /** Pushes the freshest workdesk + thread + manager snapshot to every paired phone. */
  async broadcastWorkdesks(): Promise<void> {
    if (this.deps.devices.list().length === 0) return;
    const [managers, workdesks] = await Promise.all([
      this.managerList(),
      this.deps.workdesks ? this.workdeskList() : Promise.resolve(null),
    ]);
    this.tellAll({ type: "managers", managers }, true);
    if (workdesks) this.tellAll({ type: "workdesks", workdesks }, true);
  }

  async managerList(): Promise<MobileManager[]> {
    const list = await this.refreshManagers();
    const asks = this.deps.chat.openAsks();
    return list.map((m) => {
      const t = this.toMobileThread({ ...m, isManager: true }, asks);
      return {
        terminalId: t.terminalId,
        workdeskId: t.workdeskId,
        workdeskName: t.workdeskName,
        name: t.name,
        agent: t.agent,
        chat: t.chat,
        running: t.running,
        busy: t.busy,
        openAsks: t.openAsks,
        ...(t.lastReply ? { lastReply: t.lastReply } : {}),
        ...(t.lastAt ? { lastAt: t.lastAt } : {}),
        ...(t.execution ? { execution: t.execution } : {}),
      };
    });
  }

  async workdeskList(): Promise<MobileWorkdesk[]> {
    const managers = await this.refreshManagers();
    const asks = this.deps.chat.openAsks();
    const refs: WorkdeskRef[] = this.workdeskCache.size > 0
      ? [...this.workdeskCache.values()]
      : synthesizeWorkdesks(managers);

    return Promise.all(
      refs.map(async (wd) => {
        const threads = wd.threads.map((t) => this.toMobileThread(t, asks));
        const tasks = this.deps.workdeskTasks?.(wd.workdeskId) ?? [];
        const taskCounts = { needs: 0, working: 0, next: 0, done: 0, total: tasks.length };
        for (const t of tasks) {
          if (t.column === "needs") taskCounts.needs += 1;
          else if (t.column === "working") taskCounts.working += 1;
          else if (t.column === "next" || t.column === "later") taskCounts.next += 1;
          else if (t.column === "done") taskCounts.done += 1;
        }
        const artifacts = this.deps.workdeskArtifacts ? await this.deps.workdeskArtifacts(wd.workdeskId).catch(() => []) : [];
        const openAsks = threads.reduce((sum, t) => sum + t.openAsks, 0);
        return {
          workdeskId: wd.workdeskId,
          name: wd.name,
          active: wd.active,
          managerId: wd.managerId,
          folders: wd.folders,
          threads,
          taskCounts,
          artifactCount: artifacts.length,
          noteCount: wd.noteCount,
          openAsks,
        };
      }),
    );
  }

  private asksFor(terminalIds: Set<string>): MobileAsk[] {
    const out: MobileAsk[] = [];
    for (const ask of this.deps.chat.openAsks()) {
      if (!terminalIds.has(ask.terminalId)) continue;
      out.push(ask.kind === "approval"
        ? approvalAsk(ask.terminalId, ask.requestId, ask.approval.toolName, ask.approval.input, ask.at)
        : questionAsk(ask.terminalId, ask.requestId, ask.question.questions, ask.at));
    }
    if (this.deps.taskAsks) {
      for (const tid of terminalIds) {
        for (const ask of this.deps.taskAsks(tid)) out.push(ask);
      }
    }
    return out;
  }

  private findAsk(terminalId: string, requestId: unknown): OpenAsk | null {
    if (typeof requestId !== "string" || requestId.length > MOBILE_LIMITS.maxRequestIdChars) return null;
    return this.deps.chat.openAsks().find((a) => a.terminalId === terminalId && a.requestId === requestId) ?? null;
  }

  /** Broadcast updated Mac identity (e.g. after editing "This Mac's name" in Settings). */
  broadcastHello(): void {
    for (const device of this.deps.devices.list()) this.tell(device, this.helloFor(device));
  }

  private helloFor(device: PairedDevice): Extract<MobileEvent, { type: "hello" }> {
    const channel = this.deps.channel?.();
    return {
      type: "hello",
      macName: this.deps.macName(),
      version: MOBILE_PROTOCOL_VERSION,
      features: [...MOBILE_FEATURES],
      grants: grantsOf(device),
      ...(channel === "dev" ? { channel: "dev" } : {}),
    };
  }

  private async dispatch(device: PairedDevice, seq: number, cmd: MobileCommand): Promise<void> {
    const grants = grantsOf(device);
    if (commandGrant(cmd.type) === undefined) return this.refuse(device, seq, "malformed");
    if (!mayCommand(grants, cmd.type)) return this.refuse(device, seq, "not_granted");
    switch (cmd.type) {
      case "hello": {
        this.tell(device, this.helloFor(device));
        this.tell(device, { type: "managers", managers: await this.managerList() });
        if (this.deps.workdesks) {
          this.tell(device, { type: "workdesks", workdesks: await this.workdeskList() });
        }
        if (this.deps.listPullIntents) {
          this.tell(device, { type: "pull_intents", intents: this.deps.listPullIntents().slice(-60) });
        }
        this.tell(device, { type: "away_summary", summary: this.buildCurrentAwaySummary() });
        return this.ok(device, seq);
      }
      case "unpair": {
        this.ok(device, seq);
        this.removeDevice(device.deviceId);
        return;
      }
      case "list_managers": {
        this.tell(device, { type: "managers", managers: await this.managerList() });
        return this.ok(device, seq);
      }
      case "list_workdesks": {
        this.tell(device, { type: "workdesks", workdesks: await this.workdeskList() });
        return this.ok(device, seq);
      }
      case "spawn_agent": {
        if (!this.deps.spawnAgent) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.folderId !== "string" || cmd.folderId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.agent !== "string" || !SPAWNABLE_AGENTS.has(cmd.agent)) return this.refuse(device, seq, "malformed");
        if (cmd.prompt !== undefined && (typeof cmd.prompt !== "string" || cmd.prompt.length > MOBILE_LIMITS.maxTextChars)) {
          return this.refuse(device, seq, cmd.prompt && typeof cmd.prompt === "string" ? "too_long" : "malformed");
        }
        if (cmd.name !== undefined && (typeof cmd.name !== "string" || cmd.name.length > 80)) return this.refuse(device, seq, "malformed");
        await this.refreshManagers();
        const wd = this.workdeskCache.get(cmd.workdeskId);
        if (!wd) return this.refuse(device, seq, "unknown_workdesk");
        if (!wd.folders.some((f) => f.folderId === cmd.folderId)) return this.refuse(device, seq, "unknown_folder");
        const created = await this.deps.spawnAgent({
          workdeskId: cmd.workdeskId,
          folderId: cmd.folderId,
          agent: cmd.agent as MobileSpawnableAgent,
          ...(cmd.name?.trim() ? { name: cmd.name.trim().slice(0, 60) } : {}),
          ...(cmd.prompt?.trim() ? { prompt: cmd.prompt } : {}),
        });
        if (!created.ok) return this.refuse(device, seq, created.refusal, created.detail);
        this.managerCache.set(created.thread.terminalId, created.thread);
        const thread = this.toMobileThread(created.thread, this.deps.chat.openAsks());
        this.tellAll({ type: "agent_spawned", workdeskId: cmd.workdeskId, thread });
        this.tellAll({ type: "workdesks", workdesks: await this.workdeskList() });
        return this.ok(device, seq);
      }
      case "spawn_cloud_agent": {
        if (!this.deps.spawnCloudAgent) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.folderId !== "string" || cmd.folderId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.provider !== "string") return this.refuse(device, seq, "malformed");
        if (!isCloudCreateProven(cmd.provider)) return this.refuse(device, seq, "unsupported", "This provider does not have a proven Cloud launch.");
        if (cmd.prompt !== undefined && (typeof cmd.prompt !== "string" || cmd.prompt.length > MOBILE_LIMITS.maxTextChars)) {
          return this.refuse(device, seq, typeof cmd.prompt === "string" ? "too_long" : "malformed");
        }
        if (cmd.name !== undefined && (typeof cmd.name !== "string" || cmd.name.length > 80)) return this.refuse(device, seq, "malformed");
        if (cmd.environmentId !== undefined && (typeof cmd.environmentId !== "string" || cmd.environmentId.length > 512 || cmd.environmentId.includes("\0"))) {
          return this.refuse(device, seq, "malformed");
        }
        if (cmd.projectRef !== undefined && (typeof cmd.projectRef !== "string" || cmd.projectRef.length > 512 || cmd.projectRef.includes("\0"))) {
          return this.refuse(device, seq, "malformed");
        }
        if (cmd.useLocalBundle !== undefined && typeof cmd.useLocalBundle !== "boolean") return this.refuse(device, seq, "malformed");
        await this.refreshManagers();
        const wd = this.workdeskCache.get(cmd.workdeskId);
        if (!wd) return this.refuse(device, seq, "unknown_workdesk");
        if (!wd.folders.some((f) => f.folderId === cmd.folderId)) return this.refuse(device, seq, "unknown_folder");
        const created = await this.deps.spawnCloudAgent({
          workdeskId: cmd.workdeskId,
          folderId: cmd.folderId,
          provider: cmd.provider,
          ...(cmd.name?.trim() ? { name: cmd.name.trim().slice(0, 60) } : {}),
          ...(cmd.prompt?.trim() ? { prompt: cmd.prompt } : {}),
          ...(cmd.provider === "codex" && cmd.environmentId?.trim() ? { environmentId: cmd.environmentId.trim() } : {}),
          ...(cmd.provider === "antigravity" && cmd.projectRef?.trim() ? { projectRef: cmd.projectRef.trim() } : {}),
          ...(cmd.provider === "claude" && cmd.useLocalBundle ? { useLocalBundle: true } : {}),
        });
        if (!created.ok) return this.refuse(device, seq, created.refusal, created.detail);
        this.managerCache.set(created.thread.terminalId, created.thread);
        const thread = this.toMobileThread(created.thread, this.deps.chat.openAsks());
        this.tellAll({ type: "agent_spawned", workdeskId: cmd.workdeskId, thread });
        this.tellAll({ type: "workdesks", workdesks: await this.workdeskList() });
        return this.ok(device, seq);
      }
      case "list_pull_intents": {
        if (!this.deps.listPullIntents) return this.refuse(device, seq, "unsupported");
        this.tell(device, { type: "pull_intents", intents: this.deps.listPullIntents().slice(-60) });
        return this.ok(device, seq);
      }
      case "get_away_summary": {
        await this.refreshManagers();
        this.tell(device, { type: "away_summary", summary: this.buildCurrentAwaySummary() });
        return this.ok(device, seq);
      }
      case "get_usage": {
        if (!this.deps.getUsage) return this.refuse(device, seq, "unsupported");
        if (cmd.requestId !== undefined && (typeof cmd.requestId !== "string" || cmd.requestId.length > MOBILE_LIMITS.maxRequestIdChars)) {
          return this.refuse(device, seq, "malformed");
        }
        const normalizedRange = normalizeUsageRelayRange(cmd.range, new Date(this.now()));
        if (!normalizedRange) return this.refuse(device, seq, "malformed");
        const snapshot = await this.deps.getUsage(normalizedRange);
        if (!snapshot) return this.refuse(device, seq, "failed", "Usage snapshot unavailable.");
        this.tell(device, {
          type: "usage_snapshot",
          ...(cmd.requestId ? { requestId: cmd.requestId } : {}),
          snapshot: clampUsageRelaySnapshot(snapshot),
        });
        return this.ok(device, seq);
      }
      case "request_pull_on_wake": {
        if (!this.deps.requestPullOnWake) return this.refuse(device, seq, "unsupported");
        if (
          typeof cmd.requestId !== "string" ||
          !cmd.requestId ||
          cmd.requestId.length > 128 ||
          typeof cmd.terminalId !== "string" ||
          !cmd.terminalId ||
          cmd.terminalId.length > MOBILE_LIMITS.maxIdChars ||
          !Number.isSafeInteger(cmd.expectedOwnershipEpoch) ||
          cmd.expectedOwnershipEpoch < 1 ||
          !Number.isSafeInteger(cmd.expiresAt)
        ) {
          return this.refuse(device, seq, "malformed");
        }
        if (cmd.remoteBranch !== undefined && (typeof cmd.remoteBranch !== "string" || cmd.remoteBranch.length > 255)) {
          return this.refuse(device, seq, "malformed");
        }
        if (cmd.commitOid !== undefined && (typeof cmd.commitOid !== "string" || cmd.commitOid.length > 64)) {
          return this.refuse(device, seq, "malformed");
        }
        const challenge = pullOnWakeChallenge({
          macId: this.deps.devices.macId,
          deviceId: device.deviceId,
          requestId: cmd.requestId,
          terminalId: cmd.terminalId,
          remoteBranch: cmd.remoteBranch,
          commitOid: cmd.commitOid,
          expectedOwnershipEpoch: cmd.expectedOwnershipEpoch,
          expiresAt: cmd.expiresAt,
        });
        if (!cmd.faceIdSignature || !verifyFaceId(device.faceIdKey, challenge, cmd.faceIdSignature)) {
          return this.refuse(device, seq, "face_id_signature_bad");
        }
        if (cmd.expiresAt <= this.now()) {
          return this.refuse(device, seq, "pull_request_expired");
        }
        const result = await this.deps.requestPullOnWake({
          requestId: cmd.requestId,
          deviceId: device.deviceId,
          terminalId: cmd.terminalId,
          ...(cmd.remoteBranch ? { remoteBranch: cmd.remoteBranch } : {}),
          ...(cmd.commitOid ? { commitOid: cmd.commitOid } : {}),
          expectedOwnershipEpoch: cmd.expectedOwnershipEpoch,
          expiresAt: cmd.expiresAt,
        });
        if (!result.ok) return this.refuse(device, seq, result.refusal, result.detail);
        this.broadcastPullIntents();
        return this.ok(device, seq);
      }
      case "cancel_pull_on_wake": {
        if (!this.deps.cancelPullOnWake) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.intentId !== "string" || !cmd.intentId || cmd.intentId.length > 128) {
          return this.refuse(device, seq, "malformed");
        }
        const cancelled = await this.deps.cancelPullOnWake(cmd.intentId);
        if (!cancelled.ok) return this.refuse(device, seq, cancelled.refusal, cancelled.detail);
        this.broadcastPullIntents();
        return this.ok(device, seq);
      }
      case "confirm_pull_on_wake": {
        if (!this.deps.confirmPullOnWake || !this.deps.listPullIntents) return this.refuse(device, seq, "unsupported");
        if (
          typeof cmd.intentId !== "string" ||
          !cmd.intentId ||
          cmd.intentId.length > 128 ||
          typeof cmd.requestId !== "string" ||
          !cmd.requestId ||
          cmd.requestId.length > 128 ||
          !Number.isSafeInteger(cmd.expiresAt)
        ) {
          return this.refuse(device, seq, "malformed");
        }
        const existing = this.deps.listPullIntents().find((i) => i.intentId === cmd.intentId);
        if (!existing) return this.refuse(device, seq, "unknown_pull_intent");
        const epoch = this.deps.executionOf?.(existing.terminalId)?.ownership.epoch ?? 1;
        const challenge = pullOnWakeChallenge({
          macId: this.deps.devices.macId,
          deviceId: device.deviceId,
          requestId: cmd.requestId,
          terminalId: existing.terminalId,
          remoteBranch: existing.remoteBranch,
          commitOid: existing.commitOid,
          expectedOwnershipEpoch: epoch,
          expiresAt: cmd.expiresAt,
        });
        if (!cmd.faceIdSignature || !verifyFaceId(device.faceIdKey, challenge, cmd.faceIdSignature)) {
          return this.refuse(device, seq, "face_id_signature_bad");
        }
        if (cmd.expiresAt <= this.now()) {
          return this.refuse(device, seq, "pull_request_expired");
        }
        const confirmed = await this.deps.confirmPullOnWake({
          intentId: cmd.intentId,
          requestId: cmd.requestId,
          deviceId: device.deviceId,
          expiresAt: cmd.expiresAt,
        });
        if (!confirmed.ok) return this.refuse(device, seq, confirmed.refusal, confirmed.detail);
        this.broadcastPullIntents();
        return this.ok(device, seq);
      }
      case "start_chat": {
        if (!this.deps.startChat) return this.refuse(device, seq, "unsupported");
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        const started = await this.deps.startChat(m.terminalId);
        if (!started.ok) return this.refuse(device, seq, started.refusal ?? "failed", started.detail);
        await this.refreshManagers();
        const updated = this.managerCache.get(m.terminalId) ?? { ...m, chat: true };
        const transcript = this.deps.chat.transcript(updated.terminalId);
        const running = this.deps.chat.running(updated.terminalId) && this.deps.chat.busy(updated.terminalId);
        const asks = this.asksFor(new Set([updated.terminalId]));
        this.tell(device, {
          type: "thread",
          terminalId: updated.terminalId,
          messages: transcript ? threadMessages(transcript, this.shots.get(updated.terminalId)) : [],
          running,
          asks,
          activity: this.activity(updated.terminalId),
        });
        await this.broadcastWorkdesks();
        return this.ok(device, seq);
      }
      case "assign_manager": {
        if (!this.deps.assignManager) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (cmd.terminalId !== undefined && (typeof cmd.terminalId !== "string" || cmd.terminalId.length > MOBILE_LIMITS.maxIdChars)) {
          return this.refuse(device, seq, "malformed");
        }
        if (cmd.folderId !== undefined && (typeof cmd.folderId !== "string" || cmd.folderId.length > MOBILE_LIMITS.maxIdChars)) {
          return this.refuse(device, seq, "malformed");
        }
        if (cmd.agent !== undefined && (typeof cmd.agent !== "string" || !SPAWNABLE_AGENTS.has(cmd.agent))) {
          return this.refuse(device, seq, "malformed");
        }
        if (cmd.name !== undefined && (typeof cmd.name !== "string" || cmd.name.length > 80)) {
          return this.refuse(device, seq, "malformed");
        }
        if (!cmd.terminalId && !cmd.agent) return this.refuse(device, seq, "malformed");
        await this.refreshManagers();
        const wd = this.workdeskCache.get(cmd.workdeskId);
        if (!wd) return this.refuse(device, seq, "unknown_workdesk");
        if (cmd.folderId && !wd.folders.some((f) => f.folderId === cmd.folderId)) {
          return this.refuse(device, seq, "unknown_folder");
        }
        if (cmd.terminalId && !wd.threads.some((t) => t.terminalId === cmd.terminalId)) {
          return this.refuse(device, seq, "unknown_manager");
        }
        const assigned = await this.deps.assignManager({
          workdeskId: cmd.workdeskId,
          ...(cmd.terminalId ? { terminalId: cmd.terminalId } : {}),
          ...(cmd.folderId ? { folderId: cmd.folderId } : {}),
          ...(cmd.agent ? { agent: cmd.agent as MobileSpawnableAgent } : {}),
          ...(cmd.name?.trim() ? { name: cmd.name.trim().slice(0, 60) } : {}),
        });
        if (!assigned.ok) return this.refuse(device, seq, assigned.refusal, assigned.detail);
        this.managerCache.set(assigned.thread.terminalId, { ...assigned.thread, isManager: true });
        const thread = this.toMobileThread({ ...assigned.thread, isManager: true }, this.deps.chat.openAsks());
        this.tellAll({ type: "manager_assigned", workdeskId: cmd.workdeskId, thread });
        await this.broadcastWorkdesks();
        return this.ok(device, seq);
      }
      case "remove_manager": {
        if (!this.deps.removeManager) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        await this.refreshManagers();
        if (!this.workdeskCache.has(cmd.workdeskId)) return this.refuse(device, seq, "unknown_workdesk");
        const removed = await this.deps.removeManager({ workdeskId: cmd.workdeskId });
        if (!removed.ok) return this.refuse(device, seq, removed.refusal ?? "failed", removed.detail);
        await this.broadcastWorkdesks();
        return this.ok(device, seq);
      }
      case "list_tasks": {
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        const tasks = this.deps.workdeskTasks?.(cmd.workdeskId) ?? [];
        this.tell(device, { type: "tasks", workdeskId: cmd.workdeskId, tasks: tasks.slice(0, 120) });
        return this.ok(device, seq);
      }
      case "get_task": {
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.taskId !== "string" || cmd.taskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        const task = this.deps.taskDetail?.(cmd.workdeskId, cmd.taskId) ?? null;
        if (!task) return this.refuse(device, seq, "unknown_task");
        this.tell(device, { type: "task", workdeskId: cmd.workdeskId, task });
        return this.ok(device, seq);
      }
      case "create_task": {
        if (!this.deps.createTask) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.title !== "string" || !cmd.title.trim()) return this.refuse(device, seq, "malformed");
        if (cmd.title.length > 300) return this.refuse(device, seq, "too_long");
        if (cmd.body !== undefined && (typeof cmd.body !== "string" || cmd.body.length > MOBILE_LIMITS.maxTextChars)) {
          return this.refuse(device, seq, typeof cmd.body === "string" ? "too_long" : "malformed");
        }
        await this.refreshManagers();
        if (!this.workdeskCache.has(cmd.workdeskId)) return this.refuse(device, seq, "unknown_workdesk");
        const created = await this.deps.createTask({
          workdeskId: cmd.workdeskId,
          title: cmd.title.trim().slice(0, 200),
          ...(cmd.body?.trim() ? { body: cmd.body.trim() } : {}),
        });
        if (!created.ok) return this.refuse(device, seq, created.refusal, created.detail);
        this.broadcastTaskUpdate(cmd.workdeskId, created.task.id, created.task);
        return this.ok(device, seq);
      }
      case "start_task": {
        if (!this.deps.startTask) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.taskId !== "string" || cmd.taskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (cmd.terminalId !== undefined && (typeof cmd.terminalId !== "string" || cmd.terminalId.length > MOBILE_LIMITS.maxIdChars)) {
          return this.refuse(device, seq, "malformed");
        }
        await this.refreshManagers();
        const wd = this.workdeskCache.get(cmd.workdeskId);
        if (!wd) return this.refuse(device, seq, "unknown_workdesk");
        const targetTerminal = cmd.terminalId ?? wd.managerId ?? wd.threads.find((t) => t.chat)?.terminalId ?? null;
        if (!targetTerminal || !this.managerCache.has(targetTerminal)) return this.refuse(device, seq, "unknown_manager");
        const started = await this.deps.startTask({ workdeskId: cmd.workdeskId, taskId: cmd.taskId, terminalId: targetTerminal });
        if (!started.ok) return this.refuse(device, seq, started.refusal, started.detail);
        this.broadcastTaskUpdate(cmd.workdeskId, cmd.taskId, started.task);
        return this.ok(device, seq);
      }
      case "reply_task": {
        if (!this.deps.replyTask) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.taskId !== "string" || cmd.taskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.text !== "string" || !cmd.text.trim()) return this.refuse(device, seq, "malformed");
        if (cmd.text.length > MOBILE_LIMITS.maxTextChars) return this.refuse(device, seq, "too_long");
        const replied = await this.deps.replyTask({
          workdeskId: cmd.workdeskId,
          taskId: cmd.taskId,
          text: cmd.text.trim().slice(0, 4_000),
        });
        if (!replied.ok) return this.refuse(device, seq, replied.refusal, replied.detail);
        this.broadcastTaskUpdate(cmd.workdeskId, cmd.taskId, replied.task);
        return this.ok(device, seq);
      }
      case "complete_task": {
        if (!this.deps.completeTask) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.taskId !== "string" || !cmd.taskId || cmd.taskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.done !== "boolean") return this.refuse(device, seq, "malformed");
        const res = await this.deps.completeTask({ workdeskId: cmd.workdeskId, taskId: cmd.taskId, done: cmd.done });
        if (!res.ok) return this.refuse(device, seq, res.refusal, res.detail);
        this.broadcastTaskUpdate(cmd.workdeskId, cmd.taskId, res.task);
        return this.ok(device, seq);
      }
      case "resolve_then_clause": {
        if (!this.deps.resolveThenClause) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.taskId !== "string" || !cmd.taskId || cmd.taskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.clauseId !== "string" || !cmd.clauseId || cmd.clauseId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (cmd.action !== "approve" && cmd.action !== "dismiss") return this.refuse(device, seq, "malformed");
        const res = await this.deps.resolveThenClause({
          workdeskId: cmd.workdeskId,
          taskId: cmd.taskId,
          clauseId: cmd.clauseId,
          action: cmd.action,
        });
        if (!res.ok) return this.refuse(device, seq, res.refusal, res.detail);
        this.broadcastTaskUpdate(cmd.workdeskId, cmd.taskId, res.task);
        return this.ok(device, seq);
      }
      case "list_workdesk_links": {
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        const data = this.deps.workdeskLinks?.(cmd.workdeskId) ?? { links: [], targets: [], messages: [] };
        this.tell(device, {
          type: "workdesk_links",
          workdeskId: cmd.workdeskId,
          links: data.links.slice(0, 60),
          targets: data.targets.slice(0, 120),
          messages: data.messages.slice(0, 40),
        });
        return this.ok(device, seq);
      }
      case "create_workdesk_link": {
        if (!this.deps.createWorkdeskLink) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.partnerHostId !== "string" || !cmd.partnerHostId || cmd.partnerHostId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.partnerWorkdeskId !== "string" || !cmd.partnerWorkdeskId || cmd.partnerWorkdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (cmd.userApproved !== true) return this.refuse(device, seq, "malformed", "Explicit approval is required to link workdesks.");
        if (cmd.whoCanStart !== undefined && !LINK_WHO_CAN_START_SET.has(cmd.whoCanStart)) return this.refuse(device, seq, "malformed");
        if (cmd.canSend !== undefined && !LINK_CAN_SEND_SET.has(cmd.canSend)) return this.refuse(device, seq, "malformed");
        if (cmd.whenAsleep !== undefined && !LINK_WHEN_ASLEEP_SET.has(cmd.whenAsleep)) return this.refuse(device, seq, "malformed");
        const created = await this.deps.createWorkdeskLink({
          workdeskId: cmd.workdeskId,
          partnerHostId: cmd.partnerHostId,
          partnerWorkdeskId: cmd.partnerWorkdeskId,
          userApproved: true,
          ...(cmd.whoCanStart ? { whoCanStart: cmd.whoCanStart } : {}),
          ...(cmd.canSend ? { canSend: cmd.canSend } : {}),
          ...(cmd.whenAsleep ? { whenAsleep: cmd.whenAsleep } : {}),
        });
        if (!created.ok) return this.refuse(device, seq, created.refusal, created.detail);
        this.broadcastWorkdeskLinks(cmd.workdeskId);
        if (cmd.partnerHostId === "self") this.broadcastWorkdeskLinks(cmd.partnerWorkdeskId);
        return this.ok(device, seq);
      }
      case "update_workdesk_link": {
        if (!this.deps.updateWorkdeskLink) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.linkId !== "string" || !cmd.linkId || cmd.linkId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (cmd.whoCanStart !== undefined && !LINK_WHO_CAN_START_SET.has(cmd.whoCanStart)) return this.refuse(device, seq, "malformed");
        if (cmd.canSend !== undefined && !LINK_CAN_SEND_SET.has(cmd.canSend)) return this.refuse(device, seq, "malformed");
        if (cmd.whenAsleep !== undefined && !LINK_WHEN_ASLEEP_SET.has(cmd.whenAsleep)) return this.refuse(device, seq, "malformed");
        const updated = await this.deps.updateWorkdeskLink({
          workdeskId: cmd.workdeskId,
          linkId: cmd.linkId,
          ...(cmd.whoCanStart ? { whoCanStart: cmd.whoCanStart } : {}),
          ...(cmd.canSend ? { canSend: cmd.canSend } : {}),
          ...(cmd.whenAsleep ? { whenAsleep: cmd.whenAsleep } : {}),
        });
        if (!updated.ok) return this.refuse(device, seq, updated.refusal, updated.detail);
        this.broadcastAllWorkdeskLinks(cmd.workdeskId);
        return this.ok(device, seq);
      }
      case "remove_workdesk_link": {
        if (!this.deps.removeWorkdeskLink) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.linkId !== "string" || !cmd.linkId || cmd.linkId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        const removed = await this.deps.removeWorkdeskLink({ workdeskId: cmd.workdeskId, linkId: cmd.linkId });
        if (!removed.ok) return this.refuse(device, seq, removed.refusal, removed.detail);
        this.broadcastAllWorkdeskLinks(cmd.workdeskId);
        return this.ok(device, seq);
      }
      case "send_to_linked_workdesk": {
        if (!this.deps.sendToLinkedWorkdesk) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.toHostId !== "string" || !cmd.toHostId || cmd.toHostId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.toWorkdeskId !== "string" || !cmd.toWorkdeskId || cmd.toWorkdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.body !== "string" || !cmd.body.trim()) return this.refuse(device, seq, "malformed");
        if (cmd.body.trim().length > 16_000) return this.refuse(device, seq, "too_long");
        const sent = await this.deps.sendToLinkedWorkdesk({
          workdeskId: cmd.workdeskId,
          toHostId: cmd.toHostId,
          toWorkdeskId: cmd.toWorkdeskId,
          body: cmd.body.trim(),
        });
        if (!sent.ok) return this.refuse(device, seq, sent.refusal, sent.detail);
        this.broadcastWorkdeskLinks(cmd.workdeskId);
        if (cmd.toHostId === "self") this.broadcastWorkdeskLinks(cmd.toWorkdeskId);
        return this.ok(device, seq);
      }
      case "resolve_asleep_link_message": {
        if (!this.deps.resolveAsleepLinkMessage) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.messageId !== "string" || !cmd.messageId || cmd.messageId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (cmd.action !== "wake" && cmd.action !== "hold") return this.refuse(device, seq, "malformed");
        const resolved = await this.deps.resolveAsleepLinkMessage({
          workdeskId: cmd.workdeskId,
          messageId: cmd.messageId,
          action: cmd.action,
        });
        if (!resolved.ok) return this.refuse(device, seq, resolved.refusal, resolved.detail);
        this.broadcastAllWorkdeskLinks(cmd.workdeskId);
        return this.ok(device, seq);
      }
      case "list_schedules": {
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        const schedules = this.deps.workdeskSchedules?.(cmd.workdeskId) ?? [];
        this.tell(device, { type: "schedules", workdeskId: cmd.workdeskId, schedules: schedules.slice(0, 80) });
        return this.ok(device, seq);
      }
      case "get_schedule": {
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.scheduleId !== "string" || !cmd.scheduleId || cmd.scheduleId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        const schedule = this.deps.scheduleDetail?.(cmd.workdeskId, cmd.scheduleId) ?? null;
        if (!schedule) return this.refuse(device, seq, "unknown_schedule");
        this.tell(device, { type: "schedule", workdeskId: cmd.workdeskId, schedule });
        return this.ok(device, seq);
      }
      case "get_schedule_log": {
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.scheduleId !== "string" || !cmd.scheduleId || cmd.scheduleId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.runId !== "string" || !cmd.runId || cmd.runId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        const res = this.deps.scheduleLog?.(cmd.workdeskId, cmd.scheduleId, cmd.runId) ?? null;
        if (!res) return this.refuse(device, seq, "unknown_schedule");
        const MAX_LOG = 64_000;
        const truncated = res.truncated || res.log.length > MAX_LOG;
        const log = res.log.length > MAX_LOG ? res.log.slice(-MAX_LOG) : res.log;
        this.tell(device, { type: "schedule_log", workdeskId: cmd.workdeskId, scheduleId: cmd.scheduleId, runId: cmd.runId, log, ...(truncated ? { truncated: true } : {}) }, true);
        return this.ok(device, seq);
      }
      case "run_schedule_now": {
        if (!this.deps.runScheduleNow) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.scheduleId !== "string" || !cmd.scheduleId || cmd.scheduleId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        const res = await this.deps.runScheduleNow({ workdeskId: cmd.workdeskId, scheduleId: cmd.scheduleId });
        if (!res.ok) return this.refuse(device, seq, res.refusal, res.detail);
        this.broadcastScheduleUpdate(cmd.workdeskId, cmd.scheduleId, res.schedule);
        return this.ok(device, seq);
      }
      case "toggle_schedule": {
        if (!this.deps.toggleSchedule) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || !cmd.workdeskId || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.scheduleId !== "string" || !cmd.scheduleId || cmd.scheduleId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.enabled !== "boolean") return this.refuse(device, seq, "malformed");
        const res = await this.deps.toggleSchedule({ workdeskId: cmd.workdeskId, scheduleId: cmd.scheduleId, enabled: cmd.enabled });
        if (!res.ok) return this.refuse(device, seq, res.refusal, res.detail);
        this.broadcastScheduleUpdate(cmd.workdeskId, cmd.scheduleId, res.schedule);
        return this.ok(device, seq);
      }
      case "list_artifacts": {
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        const artifacts = this.deps.workdeskArtifacts ? await this.deps.workdeskArtifacts(cmd.workdeskId) : [];
        this.tell(device, { type: "artifacts", workdeskId: cmd.workdeskId, artifacts: artifacts.slice(0, 80) });
        return this.ok(device, seq);
      }
      case "get_artifact_preview": {
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.key !== "string" || cmd.key.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        const theme = cmd.theme === "light" ? "light" : "dark";
        const preview = this.deps.artifactPreview ? await this.deps.artifactPreview(cmd.workdeskId, cmd.key, theme) : null;
        if (!preview) {
          this.tell(device, { type: "artifact_preview", workdeskId: cmd.workdeskId, key: cmd.key, missing: true }, true);
          return this.ok(device, seq);
        }
        const img = preview.image;
        const data = img?.data.toString("base64");
        const hasImg = !!img && !!data && data.length <= MOBILE_LIMITS.imageChars;
        const markdown = typeof preview.markdown === "string" ? preview.markdown.slice(0, 120_000) : undefined;
        this.tell(
          device,
          {
            type: "artifact_preview",
            workdeskId: cmd.workdeskId,
            key: cmd.key,
            ...(hasImg ? { mime: img!.mime, data, ...(img!.width ? { width: img!.width } : {}), ...(img!.height ? { height: img!.height } : {}) } : {}),
            ...(markdown ? { markdown } : {}),
            ...(!hasImg && !markdown ? { missing: true } : {}),
          },
          true,
        );
        return this.ok(device, seq);
      }
      case "list_notes": {
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        const notes = this.deps.workdeskNotes ? await this.deps.workdeskNotes(cmd.workdeskId) : [];
        this.tell(device, { type: "notes", workdeskId: cmd.workdeskId, notes: notes.slice(0, 60) });
        return this.ok(device, seq);
      }
      case "list_asks": {
        await this.refreshManagers();
        this.tell(device, { type: "asks", asks: this.asksFor(new Set(this.managerCache.keys())) });
        return this.ok(device, seq);
      }
      case "list_past_sessions":
      case "open_past_session":
      case "continue_past_session": {
        if (!isMessageId(cmd.workdeskId)) return this.refuse(device, seq, "malformed");
        await this.refreshManagers();
        if (!this.workdeskCache.has(cmd.workdeskId)) return this.refuse(device, seq, "unknown_workdesk");
        if (!this.deps.history) return this.refuse(device, seq, "unsupported");
        if (cmd.type === "list_past_sessions") {
          if (!validPageNumber(cmd.offset) || !validPageNumber(cmd.limit, true)) return this.refuse(device, seq, "malformed");
          const offset = cmd.offset ?? 0;
          const page = await this.deps.history.list(cmd.workdeskId, offset, Math.min(cmd.limit ?? 40, 100));
          this.tell(device, { type: "past_sessions", workdeskId: cmd.workdeskId, offset, ...page });
        } else {
          if (!isMessageId(cmd.sessionKey)) return this.refuse(device, seq, "malformed");
          if (cmd.type === "continue_past_session") {
            const result = await this.deps.history.continue(cmd.workdeskId, cmd.sessionKey);
            if (!result.ok) return this.refuse(device, seq, result.refusal, result.detail);
            await this.refreshManagers();
            this.tell(device, { type: "agent_spawned", workdeskId: cmd.workdeskId, thread: this.toMobileThread(result.thread, this.deps.chat.openAsks()) });
            void this.broadcastWorkdesks().catch(() => {});
          } else {
            if (!validPageNumber(cmd.before) || !validPageNumber(cmd.limit, true)) return this.refuse(device, seq, "malformed");
            const transcript = await this.deps.history.open(cmd.workdeskId, cmd.sessionKey);
            if (!transcript) return this.refuse(device, seq, "failed", "Session unavailable.");
            this.tell(device, { type: "past_session", workdeskId: cmd.workdeskId, sessionKey: cmd.sessionKey,
              ...threadMessagePage(transcript, cmd.before, Math.min(cmd.limit ?? 40, 100)) });
          }
        }
        return this.ok(device, seq);
      }
      case "load_older_messages": {
        if (!isMessageId(cmd.terminalId) || !validPageNumber(cmd.before) || cmd.before === undefined || !validPageNumber(cmd.limit, true)) return this.refuse(device, seq, "malformed");
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) return this.refuse(device, seq, "not_a_chat");
        const transcript = this.deps.chat.historyTranscript
          ? await this.deps.chat.historyTranscript(m.terminalId) : this.deps.chat.transcript(m.terminalId);
        if (!transcript) return this.refuse(device, seq, "not_a_chat");
        this.tell(device, { type: "older_messages", terminalId: m.terminalId,
          ...threadMessagePage(transcript, cmd.before, Math.min(cmd.limit ?? 40, 100), this.shots.get(m.terminalId)) });
        return this.ok(device, seq);
      }
      case "open_chat": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) {
          // PTY terminal worker: return a clean empty thread snapshot so the phone can show
          // its live status and offer 1-tap "Open in Chat mode" instead of an error toast.
          const asks = this.asksFor(new Set([m.terminalId]));
          this.tell(device, {
            type: "thread",
            terminalId: m.terminalId,
            messages: [],
            running: m.terminalActivity !== undefined ? m.terminalActivity === "working" : m.ptyBusy === true,
            asks,
            activity: this.activity(m.terminalId),
          });
          return this.ok(device, seq);
        }
        // Auto-wake dormant chat agents (like an inactive workdesk's manager) on open,
        // matching desktop Feynest's ensureManagerChat behavior so history hydrates immediately.
        // Starting an agent is work: a client that may only look reads what's there.
        if (grants.includes("drive") && !this.deps.chat.running(m.terminalId) && this.deps.startChat) {
          const woke = await this.deps.startChat(m.terminalId).catch(() => ({ ok: false as const }));
          if (woke.ok) void this.broadcastWorkdesks().catch(() => {});
        }
        const transcript = this.deps.chat.historyTranscript
          ? await this.deps.chat.historyTranscript(m.terminalId) : this.deps.chat.transcript(m.terminalId);
        const running = this.deps.chat.running(m.terminalId) && this.deps.chat.busy(m.terminalId);
        const asks = this.asksFor(new Set([m.terminalId]));
        // Send `thread` first so Expo phones mark the chat threaded and skip the legacy `chat` duplicate.
        this.tell(device, {
          type: "thread",
          terminalId: m.terminalId,
          ...(transcript ? threadMessagePage(transcript, undefined, MOBILE_LIMITS.threadMessages, this.shots.get(m.terminalId)) : { messages: [], nextBefore: 0, hasMore: false }),
          running,
          asks,
          activity: this.activity(m.terminalId),
        });
        this.tell(device, { type: "chat_queue", terminalId: m.terminalId, queue: trimQueue(transcript?.queue ?? EMPTY_QUEUE) });
        this.tell(device, {
          type: "chat",
          terminalId: m.terminalId,
          messages: transcript ? fitLegacyMessages(chatMessages(transcript).slice(-CHAT_HISTORY_MESSAGES)) : [],
          running,
          asks,
        });
        return this.ok(device, seq);
      }
      case "send": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) return this.refuse(device, seq, "not_a_chat");
        const pictures = cleanAttachments(cmd.attachments);
        if (pictures === undefined) return this.refuse(device, seq, "malformed");
        // A photo can go on its own; otherwise there must be words.
        if (typeof cmd.text !== "string" || (!cmd.text.trim() && !pictures?.length)) return this.refuse(device, seq, "malformed");
        if (cmd.text.length > MOBILE_LIMITS.maxTextChars) return this.refuse(device, seq, "too_long");
        if (cmd.id !== undefined && (typeof cmd.id !== "string" || !MESSAGE_ID.test(cmd.id))) return this.refuse(device, seq, "malformed");
        if (cmd.when !== undefined && cmd.when !== "after") return this.refuse(device, seq, "malformed");
        // Sent again because its answer was lost: it's here, and the photos needn't be saved twice.
        if (cmd.id && this.deps.chat.accepted?.(m.terminalId, cmd.id)) return this.ok(device, seq);
        if (!this.deps.chat.running(m.terminalId)) {
          // Auto-wake dormant chat agents (e.g. an inactive workdesk's manager like Content Factory).
          if (!this.deps.startChat) return this.refuse(device, seq, "not_running");
          const woke = await this.deps.startChat(m.terminalId);
          if (!woke.ok || !this.deps.chat.running(m.terminalId)) {
            return this.refuse(device, seq, woke.ok ? "not_running" : (woke.refusal ?? "not_running"), woke.ok ? undefined : woke.detail);
          }
          void this.broadcastWorkdesks().catch(() => {});
        }
        const attachments: ChatAttachment[] = [];
        if (pictures?.length) {
          if (!this.deps.saveAttachment) return this.refuse(device, seq, "failed");
          for (const p of pictures) {
            const saved = await this.deps.saveAttachment(p.name, p.mime, p.data);
            if (!saved) return this.refuse(device, seq, "failed");
            attachments.push(saved);
          }
        }
        const opts = cmd.id || cmd.when ? { ...(cmd.id ? { id: cmd.id } : {}), ...(cmd.when ? { when: cmd.when } : {}) } : undefined;
        const sent = opts
          ? this.deps.chat.send(m.terminalId, cmd.text, attachments, opts)
          : attachments.length ? this.deps.chat.send(m.terminalId, cmd.text, attachments) : this.deps.chat.send(m.terminalId, cmd.text);
        return sent ? this.ok(device, seq) : this.refuse(device, seq, "failed");
      }
      case "queue_change": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) return this.refuse(device, seq, "not_a_chat");
        if (!isMessageId(cmd.messageId)) return this.refuse(device, seq, "malformed");
        const { chat } = this.deps;
        let done: boolean | undefined;
        if (cmd.action === "send") done = chat.sendQueued?.(m.terminalId, cmd.messageId);
        else if (cmd.action === "remove") done = chat.removeQueued?.(m.terminalId, cmd.messageId);
        else if (cmd.action === "edit") {
          if (typeof cmd.text !== "string") return this.refuse(device, seq, "malformed");
          if (cmd.text.length > MOBILE_LIMITS.maxTextChars) return this.refuse(device, seq, "too_long");
          done = chat.editQueued?.(m.terminalId, cmd.messageId, cmd.text);
        } else return this.refuse(device, seq, "malformed");
        return done ? this.ok(device, seq) : this.refuse(device, seq, "failed");
      }
      case "react": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) return this.refuse(device, seq, "not_a_chat");
        if (!isMessageId(cmd.messageId) || (cmd.emoji !== null && !isReaction(cmd.emoji))) return this.refuse(device, seq, "malformed");
        return this.deps.chat.react?.(m.terminalId, cmd.messageId, cmd.emoji) ? this.ok(device, seq) : this.refuse(device, seq, "failed");
      }
      case "get_image": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) return this.refuse(device, seq, "not_a_chat");
        const shots = this.shots.get(m.terminalId) ?? [];
        const viewed = (id: string) => this.deps.chat.viewedImage?.(m.terminalId, id) ?? null;
        let source = imageSource(cmd.ref, this.deps.chat.transcript(m.terminalId), shots, viewed);
        if (!source && this.deps.chat.historyTranscript) {
          source = imageSource(cmd.ref, await this.deps.chat.historyTranscript(m.terminalId), shots, viewed);
        }
        const ref = String(cmd.ref);
        let out: ImageOut = null;
        if (source?.kind === "file") out = (await this.deps.readImage?.(source.path)) ?? null;
        else if (source?.kind === "shot") {
          const s = source.shot;
          out = s.data.length <= MOBILE_LIMITS.imageChars
            ? { mime: s.mime, data: Buffer.from(s.data, "base64"), ...(s.width ? { width: s.width } : {}), ...(s.height ? { height: s.height } : {}) }
            : ((await this.deps.shrinkImage?.(Buffer.from(s.data, "base64"), s.mime)) ?? null);
        }
        const data = out?.data.toString("base64");
        if (!out || !data || data.length > MOBILE_LIMITS.imageChars) {
          this.tell(device, { type: "image_missing", terminalId: m.terminalId, ref });
          return this.ok(device, seq);
        }
        this.tell(device, { type: "image", terminalId: m.terminalId, ref, mime: out.mime, data, ...(out.width ? { width: out.width } : {}), ...(out.height ? { height: out.height } : {}) }, true);
        return this.ok(device, seq);
      }
      case "interrupt": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) return this.refuse(device, seq, "not_a_chat");
        this.deps.chat.interrupt(m.terminalId);
        return this.ok(device, seq);
      }
      case "configure_chat": {
        if (!this.deps.configureChat) return this.refuse(device, seq, "unsupported");
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) return this.refuse(device, seq, "not_a_chat");
        if (!this.deps.chat.running(m.terminalId)) return this.refuse(device, seq, "not_running");
        const change = offeredChange(this.deps.chat.transcript(m.terminalId), cmd);
        if (!change) return this.refuse(device, seq, "malformed");
        if (change.mode && modeNeedsFaceId(change.mode)) {
          const challenge = modeChallenge({ macId: this.deps.devices.macId, deviceId: device.deviceId, terminalId: m.terminalId, mode: change.mode, seq });
          if (!cmd.faceIdSignature || !verifyFaceId(device.faceIdKey, challenge, cmd.faceIdSignature)) {
            return this.refuse(device, seq, "face_id_signature_bad");
          }
        }
        const done = await this.deps.configureChat(m.terminalId, change);
        if (!done.ok) return this.refuse(device, seq, done.refusal ?? "failed", done.detail);
        this.tellAll({ type: "activity", terminalId: m.terminalId, activity: this.activity(m.terminalId) }, true);
        return this.ok(device, seq);
      }
      case "prepare_voice_approval": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        const open = this.findAsk(m.terminalId, cmd.requestId);
        if (!open || open.kind !== "approval") return this.refuse(device, seq, "ask_gone");
        const ask = approvalAsk(open.terminalId, open.requestId, open.approval.toolName, open.approval.input, open.at);
        if (ask.risk) return this.refuse(device, seq, "risky_needs_face_id", ask.risk);
        this.sweepTokens();
        const voiceToken = newToken();
        const expiresAt = this.now() + MOBILE_LIMITS.voiceTokenMs;
        this.voiceTokens.set(voiceToken, { deviceId: device.deviceId, terminalId: m.terminalId, requestId: open.requestId, expiresAt });
        this.tell(device, { type: "voice_approval", terminalId: m.terminalId, requestId: open.requestId, readBack: ask.readBack, voiceToken, expiresAt: new Date(expiresAt).toISOString() });
        return this.ok(device, seq);
      }
      case "answer_approval": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        const open = this.findAsk(m.terminalId, cmd.requestId);
        if (!open || open.kind !== "approval") return this.refuse(device, seq, "ask_gone");
        const ask = approvalAsk(open.terminalId, open.requestId, open.approval.toolName, open.approval.input, open.at);
        const verdict = judgeApproval(ask, cmd);
        if (!verdict.ok) return this.refuse(device, seq, verdict.refusal);
        if (verdict.decision === "allow_once" && cmd.via === "voice") {
          const token = cmd.voiceToken ? this.voiceTokens.get(cmd.voiceToken) : undefined;
          if (cmd.voiceToken) this.voiceTokens.delete(cmd.voiceToken);
          if (!token || token.deviceId !== device.deviceId || token.terminalId !== m.terminalId || token.requestId !== open.requestId || token.expiresAt <= this.now()) {
            return this.refuse(device, seq, "voice_token_stale");
          }
        }
        if (verdict.decision === "allow_once" && ask.risk) {
          // Another host has no Face ID to answer with: that's for the phone, or this Mac.
          if (device.kind === "host") return this.refuse(device, seq, "risky_needs_face_id", ask.risk);
          const challenge = approvalChallenge({ macId: this.deps.devices.macId, deviceId: device.deviceId, terminalId: m.terminalId, requestId: open.requestId, seq });
          if (!cmd.faceIdSignature || !verifyFaceId(device.faceIdKey, challenge, cmd.faceIdSignature)) {
            return this.refuse(device, seq, "face_id_signature_bad");
          }
        }
        return this.settled(device, seq, this.deps.chat.answer(m.terminalId, open.requestId, verdict.decision));
      }
      case "answer_question": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        const taskAsk = typeof cmd.requestId === "string" ? parseTaskAskId(cmd.requestId) : null;
        if (taskAsk) {
          if (!this.deps.answerTaskRequest) return this.refuse(device, seq, "unsupported");
          const answers = cleanAnswers(cmd.answers);
          if (answers === undefined) return this.refuse(device, seq, "malformed");
          if (answers === null) {
            // Skipping a task question just dismisses the tray locally without answering the task.
            return this.ok(device, seq);
          }
          const entries = Object.entries(answers).filter(([, picks]) => picks.some((p) => p.trim()));
          if (entries.length === 0) return this.refuse(device, seq, "malformed");
          let lastTask: MobileTaskDetail | undefined;
          let answeredAny = false;
          for (const [reqId, picks] of entries) {
            const text = picks.map((p) => p.trim()).filter(Boolean).join(", ").slice(0, 1000);
            if (!text) continue;
            const res = await this.deps.answerTaskRequest({
              workdeskId: taskAsk.workdeskId,
              taskId: taskAsk.taskId,
              requestId: reqId,
              text,
            });
            if (!res.ok) {
              if (!answeredAny) return this.refuse(device, seq, res.refusal, res.detail);
              break;
            }
            answeredAny = true;
            if (res.task) lastTask = res.task;
          }
          if (!answeredAny) return this.refuse(device, seq, "ask_gone");
          this.broadcastTaskUpdate(taskAsk.workdeskId, taskAsk.taskId, lastTask);
          return this.ok(device, seq);
        }
        const open = this.findAsk(m.terminalId, cmd.requestId);
        if (!open || open.kind !== "question") return this.refuse(device, seq, "ask_gone");
        if (open.question.questions.some((q) => q.secret)) return this.refuse(device, seq, "secret_answer_on_mac");
        const answers = cleanAnswers(cmd.answers);
        if (answers === undefined) return this.refuse(device, seq, "malformed");
        return this.settled(device, seq, this.deps.chat.answerQuestion(m.terminalId, open.requestId, answers));
      }
      case "answer_task_request": {
        if (!this.deps.answerTaskRequest) return this.refuse(device, seq, "unsupported");
        if (typeof cmd.workdeskId !== "string" || cmd.workdeskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.taskId !== "string" || cmd.taskId.length > MOBILE_LIMITS.maxIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.requestId !== "string" || cmd.requestId.length > MOBILE_LIMITS.maxRequestIdChars) return this.refuse(device, seq, "malformed");
        if (typeof cmd.text !== "string" || !cmd.text.trim()) return this.refuse(device, seq, "malformed");
        if (cmd.text.trim().length > 1000) return this.refuse(device, seq, "too_long");
        const res = await this.deps.answerTaskRequest({
          workdeskId: cmd.workdeskId,
          taskId: cmd.taskId,
          requestId: cmd.requestId,
          text: cmd.text.trim(),
        });
        if (!res.ok) return this.refuse(device, seq, res.refusal, res.detail);
        this.broadcastTaskUpdate(cmd.workdeskId, cmd.taskId, res.task);
        return this.ok(device, seq);
      }
      // Which hosts this one knows is between it and its phones, whatever a host is granted.
      case "get_host_card":
      case "introduce_peer":
      case "list_peers":
      case "revoke_peer": {
        if (device.kind === "host") return this.refuse(device, seq, "not_granted");
        return this.peerCommand(device, seq, cmd);
      }
      default:
        return this.refuse(device, seq, "malformed");
    }
  }

  private peerCommand(device: PairedDevice, seq: number, cmd: Extract<MobileCommand, { type: "get_host_card" | "introduce_peer" | "list_peers" | "revoke_peer" }>): void {
    switch (cmd.type) {
      case "get_host_card": {
        const relayUrl = this.deps.relayUrl?.();
        if (!relayUrl || !this.deps.newInvite) return this.refuse(device, seq, "unsupported");
        const { devices } = this.deps;
        const inviteExpiresAt = this.now() + INTRODUCTION_LIMITS.maxMs;
        this.tell(device, {
          type: "host_card",
          card: {
            macId: devices.macId,
            macName: this.deps.macName(),
            roomId: devices.roomId,
            agreeKey: devices.macKey.publicKey,
            relayUrl,
            ...(this.deps.channel?.() === "dev" ? { channel: "dev" } : {}),
            invite: this.deps.newInvite(inviteExpiresAt),
            inviteExpiresAt,
          },
        });
        return this.ok(device, seq);
      }
      case "introduce_peer":
        return this.introducePeer(device, seq, cmd);
      case "list_peers":
        this.tell(device, { type: "peers", peers: this.hostPeers() });
        return this.ok(device, seq);
      case "revoke_peer": {
        const peer = this.deps.devices.list().find((d) => d.kind === "host" && d.hostId === cmd.hostId);
        if (!peer) return this.refuse(device, seq, "unknown_peer");
        this.removeDevice(peer.deviceId);
        return this.ok(device, seq);
      }
    }
  }

  private settled(device: PairedDevice, seq: number, result: SettleAskResult): void {
    if (result.ok) return this.ok(device, seq);
    if (result.reason === "already_settled" || result.reason === "gone") return this.refuse(device, seq, "ask_gone");
    if (result.reason === "invalid") return this.refuse(device, seq, result.problem === "too_long" ? "too_long" : "malformed");
    return this.refuse(device, seq, "failed");
  }

  private sweepTokens(): void {
    const now = this.now();
    for (const [token, v] of this.voiceTokens) if (v.expiresAt <= now) this.voiceTokens.delete(token);
  }

  // ── Events out ──────────────────────────────────────────────────

  /** Every chat event Feynest records; only managers' reach the phone. */
  onChatEvent(terminalId: string, event: ChatEvent): void {
    if (!this.managerCache.has(terminalId) || this.deps.devices.list().length === 0) return;
    switch (event.kind) {
      case "text_delta":
        this.deltas.set(terminalId, (this.deltas.get(terminalId) ?? "") + event.text);
        this.markLive(terminalId);
        return;
      case "user_message": {
        // Send user_message immediately so a fast block_start doesn't overwrite transcript.messages.at(-1) before flush.
        const transcript = this.deps.chat.transcript(terminalId);
        const last = transcript?.messages.at(-1);
        if (last?.role === "user") {
          const running = this.deps.chat.running(terminalId) && this.deps.chat.busy(terminalId);
          this.tellAll({ type: "thread_live", terminalId, message: fitSingleMessage(trimMessage(last, this.shots.get(terminalId))), running }, false);
        } else {
          this.markLive(terminalId);
        }
        return;
      }
      case "queue":
        this.tellAll({ type: "chat_queue", terminalId, queue: trimQueue(event.queue) });
        return;
      case "message_returned":
        this.tellAll({ type: "message_returned", terminalId, messageId: event.id });
        return;
      case "reaction":
        this.tellAll({ type: "reaction", terminalId, messageId: event.messageId, by: event.by, emoji: event.emoji });
        return;
      case "tool_result":
        this.markLive(terminalId);
        // When a manager spawns a worker, immediately sync workdesks so the phone sees the new agent right away.
        if (event.toolCallId) {
          const transcript = this.deps.chat.transcript(terminalId);
          const last = transcript?.messages.at(-1);
          const toolPart =
            last?.role === "assistant"
              ? last.parts.find((p) => p.type === "tool" && p.key === event.toolCallId)
              : undefined;
          if (toolPart?.type === "tool" && /spawn_(?:terminal|worker)$/.test(toolPart.name)) {
            void this.broadcastWorkdesks().catch(() => {});
          }
        }
        return;
      case "block_start":
      case "thinking_delta":
      case "tool_input_delta":
      case "block_done":
      case "subagent_activity":
      case "started":
        this.markLive(terminalId);
        return;
      case "job":
      case "jobs_running":
      case "plan":
      case "capabilities":
      case "settings":
        this.activityDirty.add(terminalId);
        this.flushTimer ??= setTimeout(() => this.flush(), MOBILE_LIMITS.deltaFlushMs);
        return;
      case "approval_request": {
        this.flush();
        const ask = approvalAsk(terminalId, event.requestId, event.toolName, event.input, event.ask?.at ?? new Date(this.now()).toISOString());
        this.tellAll({ type: "ask", ask });
        this.pushAll("approval", this.pushMetaFor(terminalId, "approval", { toolName: event.toolName }));
        return;
      }
      case "question_request": {
        this.flush();
        const ask = questionAsk(terminalId, event.requestId, event.questions, event.ask?.at ?? new Date(this.now()).toISOString());
        this.tellAll({ type: "ask", ask });
        this.pushAll("question", this.pushMetaFor(terminalId, "question", { count: event.questions.length }));
        return;
      }
      case "approval_settled":
      case "question_settled":
        for (const [token, v] of this.voiceTokens) if (v.terminalId === terminalId && v.requestId === event.requestId) this.voiceTokens.delete(token);
        this.tellAll({ type: "ask_settled", terminalId, requestId: event.requestId });
        return;
      case "turn_ended": {
        if (event.housekeeping) return;
        this.liveDirty.add(terminalId);
        this.activityDirty.add(terminalId);
        this.flush();
        const reply = this.deps.chat.lastReply(terminalId);
        if (reply && event.outcome === "success") {
          this.tellAll({ type: "reply_done", terminalId, text: reply });
          this.pushAll("reply", this.pushMetaFor(terminalId, "reply"));
        }
        this.tellAll({ type: "turn_ended", terminalId, outcome: event.outcome, ...(event.error ? { error: clip(event.error, 300) } : {}) });
        return;
      }
      default:
        return;
    }
  }

  private markLive(terminalId: string): void {
    this.liveDirty.add(terminalId);
    this.flushTimer ??= setTimeout(() => this.flush(), MOBILE_LIMITS.deltaFlushMs);
  }

  private activity(terminalId: string): MobileActivity {
    const transcript = this.deps.chat.transcript(terminalId);
    const activity = activityOf(transcript, this.deps.tasks?.(terminalId) ?? []);
    const settings = this.deps.configureChat && this.deps.chat.running(terminalId) ? chatSettingsOf(transcript) : null;
    const execution = this.executionFor({ terminalId, execution: this.managerCache.get(terminalId)?.execution });
    return {
      ...activity,
      ...(settings ? { settings } : {}),
      ...(execution ? { execution } : {}),
    };
  }

  /**
   * A picture an agent took that isn't a file (a browser screenshot, by the
   * terminal that asked for it). Kept for the phone to ask for, and shown in
   * the reply after the tool call that took it.
   */
  onScreenshot(terminalId: string, shot: { data: string; mime?: string; width?: number; height?: number }): void {
    if (!this.managerCache.has(terminalId) || this.deps.devices.list().length === 0) return;
    if (typeof shot.data !== "string" || !shot.data) return;
    const transcript = this.deps.chat.transcript(terminalId);
    const last = transcript?.messages.at(-1);
    if (!last || last.role !== "assistant") return;
    const running = [...last.parts].reverse().find((p) => p.type === "tool");
    const list = this.shots.get(terminalId) ?? [];
    list.push({
      ref: `shot:${++this.shotSeq}`,
      messageId: last.id,
      afterKey: running?.key ?? null,
      mime: shot.mime ?? "image/jpeg",
      data: shot.data,
      ...(shot.width ? { width: shot.width } : {}),
      ...(shot.height ? { height: shot.height } : {}),
    });
    // The newest few, so a long browsing session doesn't grow without end.
    this.shots.set(terminalId, list.slice(-12));
    this.markLive(terminalId);
  }

  private pushMetaFor(
    terminalId: string,
    alert: PushAlert,
    extra?: { toolName?: string; count?: number },
  ): PushMeta {
    const ref = this.managerCache.get(terminalId);
    const mac = clip(this.deps.macName(), 36);
    const wd = ref?.workdeskName ? clip(ref.workdeskName, 36) : "";
    const agent = ref?.name ? clip(ref.name, 40) : "Manager";
    const title = wd ? `${mac} · ${wd}` : mac;
    let body: string;
    if (alert === "approval") {
      const tool = extra?.toolName ? clip(extra.toolName, 32) : "";
      body = tool ? `${agent} needs approval · ${tool}` : `${agent} needs approval`;
    } else if (alert === "question") {
      const n = extra?.count ?? 1;
      body = n > 1 ? `${agent} asked ${n} questions` : `${agent} has a question for you`;
    } else {
      body = `${agent} replied`;
    }
    return {
      title,
      body,
      collapseId: `${alert === "reply" ? "reply" : "ask"}:${terminalId}`.slice(0, 64),
      threadId: terminalId.slice(0, 64),
      terminalId,
      // Who a ring shows as on the phone: the agent and its workdesk, never what it said.
      ...(alert === "reply" ? {} : { callerName: clip(wd ? `${agent} · ${wd}` : agent, 60) }),
    };
  }

  /** Push updated tasks, task detail, activity, and task-sourced asks whenever a Mac task changes. */
  onTaskChanged(workdeskId: string, taskId: string, opts?: { notifyNewAsk?: boolean }): void {
    if (this.deps.devices.list().length === 0) return;
    const detail = this.deps.taskDetail?.(workdeskId, taskId) ?? undefined;
    this.broadcastTaskUpdate(workdeskId, taskId, detail);
    if (opts?.notifyNewAsk) {
      const wd = this.workdeskCache.get(workdeskId);
      const mac = clip(this.deps.macName(), 36);
      const wdName = wd?.name ? clip(wd.name, 36) : "";
      const title = wdName ? `${mac} · ${wdName}` : mac;
      const body = detail ? `${detail.ownerName ? clip(detail.ownerName, 28) : "Task"} needs input · T-${detail.n}` : "A task needs your input";
      this.pushAll("question", {
        title,
        body,
        collapseId: `task:${taskId}`.slice(0, 64),
        threadId: (detail?.ownerTerminalId ?? workdeskId).slice(0, 64),
        ...(detail?.ownerTerminalId ? { terminalId: detail.ownerTerminalId } : {}),
        callerName: clip([detail?.ownerName ? clip(detail.ownerName, 28) : "Task", wdName].filter(Boolean).join(" · "), 60),
      });
    }
  }

  /** Push updated links/messages for every known workdesk whenever links change on the Mac. */
  onWorkdeskLinksChanged(workdeskId?: string): void {
    if (this.deps.devices.list().length === 0 || !this.deps.workdeskLinks) return;
    if (workdeskId) this.broadcastWorkdeskLinks(workdeskId);
    else this.broadcastAllWorkdeskLinks();
  }

  /** Push updated pull-on-wake intents and away summary to every paired phone. */
  onPullIntentsChanged(): void {
    this.broadcastPullIntents();
  }

  /** Push updated away summary to every paired phone. */
  onAwaySummaryChanged(): void {
    if (this.deps.devices.list().length === 0) return;
    this.tellAll({ type: "away_summary", summary: this.buildCurrentAwaySummary() }, true);
  }

  private buildCurrentAwaySummary(): MobileAwaySummary {
    const asks = this.deps.chat.openAsks();
    const threads = [...this.managerCache.values()].map((m) => this.toMobileThread(m, asks));
    const pullIntents = this.deps.listPullIntents?.() ?? [];
    return buildAwaySummary({ threads, pullIntents, now: this.now() });
  }

  private broadcastPullIntents(): void {
    if (this.deps.devices.list().length === 0 || !this.deps.listPullIntents) return;
    this.tellAll({ type: "pull_intents", intents: this.deps.listPullIntents().slice(-60) }, true);
    this.tellAll({ type: "away_summary", summary: this.buildCurrentAwaySummary() }, true);
  }

  /** Push updated schedules whenever schedules or runs change on the Mac. */
  onSchedulesChanged(workdeskId?: string, scheduleId?: string): void {
    if (this.deps.devices.list().length === 0 || !this.deps.workdeskSchedules) return;
    if (workdeskId) {
      this.broadcastScheduleUpdate(workdeskId, scheduleId);
      return;
    }
    for (const wdId of this.workdeskCache.keys()) {
      this.broadcastScheduleUpdate(wdId);
    }
  }

  private broadcastWorkdeskLinks(workdeskId: string): void {
    if (this.deps.devices.list().length === 0 || !this.deps.workdeskLinks) return;
    const data = this.deps.workdeskLinks(workdeskId);
    this.tellAll(
      {
        type: "workdesk_links",
        workdeskId,
        links: data.links.slice(0, 60),
        targets: data.targets.slice(0, 120),
        messages: data.messages.slice(0, 40),
      },
      true,
    );
  }

  private broadcastAllWorkdeskLinks(ensureWorkdeskId?: string): void {
    const ids = new Set(this.workdeskCache.keys());
    if (ensureWorkdeskId) ids.add(ensureWorkdeskId);
    for (const id of ids) this.broadcastWorkdeskLinks(id);
  }

  private broadcastScheduleUpdate(workdeskId: string, scheduleId?: string, detail?: MobileScheduleDetail): void {
    if (this.deps.devices.list().length === 0) return;
    const schedules = this.deps.workdeskSchedules?.(workdeskId);
    if (schedules) this.tellAll({ type: "schedules", workdeskId, schedules: schedules.slice(0, 80) }, true);
    if (scheduleId) {
      const resolved = detail ?? this.deps.scheduleDetail?.(workdeskId, scheduleId);
      if (resolved) this.tellAll({ type: "schedule", workdeskId, schedule: resolved }, true);
    }
  }

  private broadcastTaskUpdate(workdeskId: string, taskId: string, detail?: MobileTaskDetail): void {
    if (this.deps.devices.list().length === 0) return;
    const tasks = this.deps.workdeskTasks?.(workdeskId);
    if (tasks) this.tellAll({ type: "tasks", workdeskId, tasks: tasks.slice(0, 120) }, true);
    const resolved = detail ?? this.deps.taskDetail?.(workdeskId, taskId);
    if (resolved) this.tellAll({ type: "task", workdeskId, task: resolved }, true);
    const knownTerminals = new Set(this.managerCache.keys());
    if (knownTerminals.size > 0) {
      this.tellAll({ type: "asks", asks: this.asksFor(knownTerminals) });
      for (const tid of knownTerminals) {
        const ref = this.managerCache.get(tid);
        if (ref?.workdeskId === workdeskId) {
          this.tellAll({ type: "activity", terminalId: tid, activity: this.activity(tid) }, true);
        }
      }
    }
  }

  flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const pending = [...this.deltas];
    this.deltas.clear();
    for (const [terminalId, text] of pending) if (text) this.tellAll({ type: "delta", terminalId, text }, true);
    const live = [...this.liveDirty];
    this.liveDirty.clear();
    for (const terminalId of live) {
      const transcript = this.deps.chat.transcript(terminalId);
      const last = transcript?.messages.at(-1);
      if (!transcript || !last) continue;
      const running = this.deps.chat.running(terminalId) && this.deps.chat.busy(terminalId);
      // While a turn runs it's only worth something live; its end is kept for a phone that's away.
      this.tellAll({ type: "thread_live", terminalId, message: fitSingleMessage(trimMessage(last, this.shots.get(terminalId))), running }, running);
    }
    const acts = [...this.activityDirty];
    this.activityDirty.clear();
    for (const terminalId of acts) this.tellAll({ type: "activity", terminalId, activity: this.activity(terminalId) }, true);
  }

  stop(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.deltas.clear();
    this.liveDirty.clear();
    this.activityDirty.clear();
    this.shots.clear();
    this.voiceTokens.clear();
    this.keys.clear();
    this.pairing = null;
  }
}

// ── Helpers ───────────────────────────────────────────────────────

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** Projects main's ExecutionTargetV1 into safe optional phone metadata. Omitted for local Mac threads. */
export function toMobileExecution(execution: ExecutionTargetV1 | null | undefined): MobileThreadExecution | undefined {
  if (!execution || execution.location.kind === "local") return undefined;
  const obs = execution.observation;
  const lastConfirmedAt =
    typeof obs.lastConfirmedAt === "number" && Number.isFinite(obs.lastConfirmedAt) && obs.lastConfirmedAt >= 0
      ? obs.lastConfirmedAt
      : null;
  if (execution.location.kind === "vendor_cloud") {
    const provider = execution.location.provider;
    const cloudUrl = execution.location.cloudUrl && isAllowedVendorCloudUrl(execution.location.cloudUrl)
      ? execution.location.cloudUrl.trim()
      : undefined;
    return {
      kind: "vendor_cloud",
      provider,
      remoteState: obs.remoteState,
      attachment: obs.attachment,
      certainty: obs.certainty,
      lastConfirmedAt,
      ...(cloudUrl ? { cloudUrl } : {}),
      ...(execution.location.cloudSessionId ? { cloudSessionId: execution.location.cloudSessionId } : {}),
      ...(execution.location.handoffBranch ? { handoffBranch: execution.location.handoffBranch } : {}),
      ...(obs.reason ? { reason: clip(obs.reason, 240) } : {}),
      ownershipEpoch: execution.ownership.epoch,
      surface: getVendorCloudProfile(provider).surface,
    };
  }
  return {
    kind: execution.location.kind,
    remoteState: obs.remoteState,
    attachment: obs.attachment,
    certainty: obs.certainty,
    lastConfirmedAt,
    ...(obs.reason ? { reason: clip(obs.reason, 240) } : {}),
    ownershipEpoch: execution.ownership.epoch,
  };
}

export function questionAsk(terminalId: string, requestId: string, questions: readonly ChatQuestion[], at: string): MobileQuestionAsk {
  return {
    kind: "question",
    terminalId,
    requestId,
    at,
    secret: questions.some((q) => q.secret),
    questions: questions.map((q) => ({
      id: q.id,
      header: q.header,
      question: q.question,
      options: q.options,
      multiSelect: q.multiSelect,
      allowOther: q.allowOther,
    })),
  };
}

export function chatMessages(transcript: ChatTranscript): MobileChatMessage[] {
  const out: MobileChatMessage[] = [];
  for (const m of transcript.messages) {
    if (m.role === "user") out.push({ id: m.id, role: "user", text: m.text, at: m.at });
    else if (m.role === "assistant") {
      const text = m.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n\n").trim();
      if (text) out.push({ id: m.id, role: "assistant", text });
    }
  }
  return out;
}

function fitLegacyMessages(messages: MobileChatMessage[], maxBytes: number = MOBILE_LIMITS.threadMaxBytes): MobileChatMessage[] {
  const out = [...messages];
  while (out.length > 1 && Buffer.byteLength(JSON.stringify(out), "utf8") > maxBytes) out.shift();
  if (out.length === 1 && Buffer.byteLength(JSON.stringify(out), "utf8") > maxBytes) {
    out[0] = { ...out[0], text: clip(out[0].text, Math.floor(maxBytes * 0.75)) };
  }
  return out;
}

function lastAssistantText(transcript: ChatTranscript): string | null {
  const messages = chatMessages(transcript);
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "assistant") return messages[i].text;
  return null;
}

function lastTranscriptAt(transcript: ChatTranscript): string | null {
  for (let i = transcript.messages.length - 1; i >= 0; i--) {
    const m = transcript.messages[i] as { at?: unknown };
    if (typeof m.at === "string" && m.at) return m.at;
  }
  return null;
}

function synthesizeWorkdesks(managers: ManagerRef[]): WorkdeskRef[] {
  const map = new Map<string, WorkdeskRef>();
  for (const m of managers) {
    let wd = map.get(m.workdeskId);
    if (!wd) {
      wd = { workdeskId: m.workdeskId, name: m.workdeskName, active: false, managerId: m.terminalId, folders: [], threads: [], noteCount: 0 };
      map.set(m.workdeskId, wd);
    }
    wd.threads.push({ ...m, isManager: true });
  }
  return [...map.values()];
}

/** The answers, bounded as the Mac's own screen bounds them; undefined when malformed. */
function cleanAnswers(raw: unknown): ChatAnswers | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > CHAT_ANSWER_LIMITS.maxQuestions) return undefined;
  const out: ChatAnswers = {};
  for (const [id, picks] of entries) {
    if (id.length > CHAT_ANSWER_LIMITS.maxIdChars || !Array.isArray(picks) || picks.length > CHAT_ANSWER_LIMITS.maxPicks) return undefined;
    if (!picks.every((p) => typeof p === "string" && p.length <= CHAT_ANSWER_LIMITS.maxAnswerChars)) return undefined;
    out[id] = picks as string[];
  }
  return out;
}

function validPageNumber(value: unknown, positive = false): boolean {
  return value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= (positive ? 1 : 0));
}
