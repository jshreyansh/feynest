/**
 * What Feynest on the Mac and Feynest on the phone say to each other.
 *
 * Everything after pairing travels sealed (AES-256-GCM, a key only the Mac
 * and that one phone hold), through the Feynest relay (relay/ in this repo,
 * protocol in relay-protocol.ts). No account or sign-in is involved. The
 * relay never sees inside a message; it only knows which devices belong to
 * which Mac, keeps a short queue for whoever is away, and sends a push with
 * fixed text when the Mac needs an answer.
 *
 * The phone can do exactly what the commands below say and nothing else.
 * There is no "always allow" and no way to answer a secret question: those
 * stay on the Mac. A chat's model, effort and permission mode can be changed
 * (configure_chat), only to what that agent offers, and a mode that lets it do
 * more without asking needs Face ID.
 */

import type { ChatJobKind, ChatJobState } from "./chat-jobs";
import type { PlanStep } from "./chat-events";
import type { ChatQueue } from "./chat-outbox";
import type { ChatReactionEmoji } from "./chat-reactions";
import type { ChatMessage } from "./chat-transcript";
import type { CloudSurfaceMode, CloudVendor, ObservationV1 } from "./execution-target";
import type { HostCard, HostGrant, HostPeer } from "./host-protocol";
import type { UsageRelayRangeV1, UsageRelaySnapshotV1 } from "./usage-relay";

export const MOBILE_PROTOCOL_VERSION = 1;

/** Where the relay lives: an https base URL, e.g. https://feynest-relay.example.workers.dev. */
export interface RelayConfig {
  url: string;
}

/** What the pairing QR code holds, as a feynest://pair link the iPhone camera opens. */
export interface PairInvite {
  macId: string;
  macName: string;
  /** The pairing code the phone proves it saw, over the sealed channel. */
  code: string;
  /** The Mac's room on the relay: the SHA-256 of its relay key. */
  roomId: string;
  /** One-time token that lets this phone join the room once. */
  invite: string;
  relayUrl: string;
  /** Only set on local dev builds; normal production apps omit this entirely. */
  channel?: "dev";
}

export function pairInviteLink(invite: PairInvite): string {
  const q = new URLSearchParams({
    v: String(MOBILE_PROTOCOL_VERSION),
    m: invite.macId,
    n: invite.macName,
    c: invite.code,
    r: invite.roomId,
    t: invite.invite,
    u: invite.relayUrl,
  });
  if (invite.channel === "dev") q.set("ch", "dev");
  return `feynest://pair?${q.toString()}`;
}

export function parsePairInvite(link: string): PairInvite | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "feynest:" || (url.hostname || url.pathname.replace(/^\/+/, "")) !== "pair") return null;
  const get = (k: string) => url.searchParams.get(k) ?? "";
  const ch = get("ch");
  const invite: PairInvite = {
    macId: get("m"),
    macName: get("n") || "Mac",
    code: get("c"),
    roomId: get("r"),
    invite: get("t"),
    relayUrl: get("u"),
    ...(ch === "dev" ? { channel: "dev" } : {}),
  };
  if (!invite.macId || !invite.code || !/^[A-Za-z0-9_-]{43}$/.test(invite.roomId)) return null;
  if (invite.invite.length < 16 || invite.invite.length > 128 || !/^https:\/\/[^\s/]+/.test(invite.relayUrl)) return null;
  return invite;
}

/** The word a person says, after the read-back, to allow a permission by voice. */
export const VOICE_CONFIRM_WORD = "confirm";

// ── What the phone sees ─────────────────────────────────────────────

export type MobileAgent = "claude" | "codex" | "opencode" | "antigravity" | "custom" | "terminal";
export type MobileSpawnableAgent = "claude" | "codex" | "opencode" | "antigravity";
/** Honest turn state for terminal-mode agents, derived from desktop telemetry. */
export type MobileTerminalActivity = "working" | "waiting" | "done" | "idle" | "unknown";

export interface MobileFolder {
  folderId: string;
  projectName: string;
  worktreeName?: string;
  isPrimary: boolean;
}

/** Optional execution details for a thread running in Cloud or another host. Absent for local Mac threads and older Macs. */
export interface MobileThreadExecution {
  kind: "local" | "paired_host" | "vendor_cloud" | "unknown";
  provider?: CloudVendor;
  remoteState: ObservationV1["remoteState"];
  attachment: ObservationV1["attachment"];
  certainty: ObservationV1["certainty"];
  /** Epoch ms when the Mac last confirmed the state, or null when never confirmed. */
  lastConfirmedAt: number | null;
  /** Safe vendor HTTPS page, validated against the allowlist on the Mac. */
  cloudUrl?: string;
  cloudSessionId?: string;
  handoffBranch?: string;
  /** Short honest note (e.g. consent prompt or auth needed). */
  reason?: string;
  /** Ownership epoch for pull-on-wake conflict checks. */
  ownershipEpoch?: number;
  /** Vendor surface mode so the phone knows whether live chat works or the browser is needed. */
  surface?: CloudSurfaceMode;
}

/** Past-session metadata. Contains no filesystem paths; keys are resolved in workdesk scope on the Mac. */
export interface MobilePastSession {
  sessionKey: string;
  sessionId: string;
  agent: "claude" | "codex" | "kimi" | "opencode";
  title: string;
  folderId: string;
  folderName: string;
  lastActivityAt: string;
  startedAt: string;
  canContinue: boolean;
}

export interface MobileThread {
  agentState?: "needs_you" | "working" | "starting" | "background" | "finished" | "idle" | "failed" | "closed" | "unknown";
  stateSince?: string;
  delivery?: "telling" | "held" | "received";
  terminalId: string;
  workdeskId: string;
  workdeskName: string;
  folderId?: string;
  folderName?: string;
  /** What Feynest calls the agent ("App Factory manager", "QA reviewer"). */
  name: string;
  agent: MobileAgent;
  isManager: boolean;
  /** A chat-mode agent: the phone can read and write it. */
  chat: boolean;
  /** Whether this agent supports Chat mode (can be switched from Terminal → Chat). */
  canChat?: boolean;
  /** Terminal id of the manager/agent that spawned this worker, when applicable. */
  parentTerminalId?: string;
  /** Who started this terminal on the Mac ("agent" for spawned workers, "user" otherwise). */
  origin?: "agent" | "user";
  running: boolean;
  busy: boolean;
  /** Honest turn state for terminal-mode threads (chat === false), when the Mac knows it. */
  terminalActivity?: MobileTerminalActivity;
  /** Active foreground tool name for a working terminal-mode thread, when known. */
  terminalTool?: string;
  /** Questions and permissions it is waiting on. */
  openAsks: number;
  lastReply?: string;
  lastAt?: string;
  /** Optional Cloud / remote execution details; omitted for local Mac threads and older Macs. */
  execution?: MobileThreadExecution;
}

export type MobilePullIntentStatus =
  | "pending"
  | "waiting_host"
  | "accepted"
  | "running"
  | "needs_review"
  | "completed"
  | "failed"
  | "expired"
  | "cancelled";

/** A signed, single-use, expiring pull-on-wake request. Always pulls into a separate worktree, never merges. */
export interface MobilePullIntent {
  intentId: string;
  requestId: string;
  terminalId: string;
  workdeskId?: string;
  threadName?: string;
  provider?: CloudVendor;
  remoteBranch?: string;
  commitOid?: string;
  status: MobilePullIntentStatus;
  createdAt: number;
  expiresAt: number;
  updatedAt: number;
  /** Isolated branch created on the Mac (never merged into main). */
  resultBranch?: string;
  /** Folder basename only (never full filesystem paths). */
  worktreeLabel?: string;
  /** Plain explanation of status, error, or why review is needed. */
  reason?: string;
  /** Set when the Mac stopped because the chat was already resumed locally and needs explicit confirmation. */
  needsConfirmation?: "already_resumed";
}

export interface MobileAwaySummaryItem {
  id: string;
  terminalId: string;
  workdeskId?: string;
  title: string;
  provider: CloudVendor;
  bucket: "finished" | "needs_review" | "failed";
  detail: string;
  at: number | null;
  intentId?: string;
  resultBranch?: string;
  worktreeLabel?: string;
  /** Safe HTTPS vendor URL validated with isAllowedVendorCloudUrl. */
  browserUrl?: string;
  /** Plain button label for opening the provider's own page in the system browser. */
  browserLabel?: string;
  /** True when the session cannot be shown directly in the phone app (e.g. Claude/Antigravity Cloud). */
  openInBrowserRecommended?: boolean;
}

/** Short return summary grouped into what finished, what needs review, and what failed. */
export interface MobileAwaySummary {
  generatedAt: number;
  finished: MobileAwaySummaryItem[];
  needsReview: MobileAwaySummaryItem[];
  failed: MobileAwaySummaryItem[];
}

export interface MobileWorkdesk {
  workdeskId: string;
  name: string;
  active: boolean;
  managerId: string | null;
  folders: MobileFolder[];
  threads: MobileThread[];
  taskCounts: { needs: number; working: number; next: number; done: number; total: number };
  artifactCount: number;
  noteCount: number;
  openAsks: number;
}

export interface MobileTaskSummary {
  id: string;
  n: number;
  workdeskId: string;
  title: string;
  bodyPreview?: string;
  column: string;
  priority: string;
  kind: string;
  partsDone: number;
  partsTotal: number;
  doneWhenTotal: number;
  doneWhenChecked: number;
  openRequests: number;
  activeAgents: string[];
  /** Terminal ID of the active or most recent agent try on this task, for 1-tap Jump to Chat. */
  ownerTerminalId?: string;
  ownerName?: string;
  statusSummary?: string;
  createdAt?: string;
  updatedAt: string;
}

export interface MobileTaskThenClause {
  id: string;
  targetHostId: string;
  targetWorkdeskId: string;
  targetWorkdeskName: string;
  title: string;
  policy: "auto" | "ask" | "off";
  createdTaskId?: string;
  createdTaskN?: number;
  createdTaskStatus?: string;
  outcome?: string;
  outcomeReason?: string;
}

export interface MobileTaskDetail extends MobileTaskSummary {
  body: string;
  leaveAlone: string;
  doneWhen: Array<{ id: string; text: string; checked: boolean; proofText?: string; src?: string }>;
  parts: Array<{ id: string; text: string; state: "todo" | "doing" | "done" }>;
  requests: Array<{
    id: string;
    kind: string;
    byName: string;
    text: string;
    why?: string;
    /** The agent's own last words when it stopped (for `stuck` requests). */
    said?: string;
    /** Terminal ID of the agent this request came from, when known. */
    terminalId?: string;
    at: string;
    multi?: boolean;
    options?: Array<{ label: string; detail?: string; recommended?: boolean }>;
  }>;
  decisions: Array<{ id: string; text: string; answer: string; at: string }>;
  report: {
    summary: string;
    left?: string;
    at: string;
    byName: string;
    reasons: string[];
    files: Array<{ path: string; kind: string }>;
    verifier?: {
      label: string;
      summary: string;
      passed: boolean;
      at: string;
      crossVendor: boolean;
    };
  } | null;
  messages: Array<{ id: string; at: string; byName: string; text: string }>;
  then?: MobileTaskThenClause[];
  madeFrom?: {
    workdeskId: string;
    workdeskName: string;
    taskId: string;
    label: string;
  };
}

export type MobileLinkWhoCanStart = "both" | "this_only" | "partner_only";
export type MobileLinkCanSend = "messages_only" | "messages_and_followups";
export type MobileLinkWhenAsleep = "ask" | "wake" | "hold";
export type MobileLinkPartnerStatus = "online" | "asleep" | "offline";

export interface MobileWorkdeskLink {
  id: string;
  partnerHostId: string;
  partnerWorkdeskId: string;
  partnerName: string;
  partnerHostName: string;
  partnerStatus: MobileLinkPartnerStatus;
  whoCanStart: MobileLinkWhoCanStart;
  canSend: MobileLinkCanSend;
  whenAsleep: MobileLinkWhenAsleep;
  canStartFromHere: boolean;
  canSendFollowupsFromHere: boolean;
  createdAt: number;
}

export interface MobileWorkdeskLinkTarget {
  hostId: string;
  workdeskId: string;
  name: string;
  hostName: string;
  status: MobileLinkPartnerStatus;
  linked: boolean;
  linkId?: string;
}

export interface MobileWorkdeskLinkMessage {
  id: string;
  linkId: string;
  fromWorkdeskId: string;
  fromLabel: string;
  toHostId: string;
  toWorkdeskId: string;
  toLabel: string;
  body: string;
  status: "sent" | "asleep" | "held" | "waking" | "working" | "replied" | "failed";
  reply?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export type MobileScheduleRunStatus =
  | "preflight_skipped"
  | "running"
  | "clean"
  | "needs_review"
  | "failed"
  | "timed_out";

export type MobileScheduleRunTrigger = "cron" | "catch_up" | "manual_run_now" | "on_done";

export interface MobileScheduleRun {
  id: string;
  scheduleId: string;
  trigger: MobileScheduleRunTrigger;
  status: MobileScheduleRunStatus;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  summary?: string;
  findings?: string[];
  diffRef?: string;
  linkedTaskId?: string;
  preflightReason?: string;
  ranLateFrom?: number;
  hasLog: boolean;
}

export interface MobileScheduleSummary {
  id: string;
  workdeskId: string;
  title: string;
  cron: string;
  cadenceLabel: string;
  timezone: string;
  folderName?: string;
  agentCli: string;
  agentModel?: string;
  enabled: boolean;
  pausedReason?: string;
  workspaceMode: "read_only" | "worktree";
  permissionProfile: "read_only_report" | "edit_in_worktree" | "full_access";
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastRunStatus?: MobileScheduleRunStatus;
  consecutiveFailures: number;
}

export interface MobileScheduleDetail extends MobileScheduleSummary {
  prompt: string;
  timeoutMs: number;
  overlapPolicy: "skip";
  maxConsecutiveFailures: number;
  boardRule: "quiet_unless_findings" | "always_post";
  runs: MobileScheduleRun[];
}

export interface MobileArtifactSummary {
  key: string;
  id: string;
  workdeskId: string;
  title: string;
  kind: string;
  version: number;
  updatedAt?: string;
  placeLabel: string;
  hasThumbnail: boolean;
  publishedUrl?: string;
}

export interface MobileNoteSummary {
  id: string;
  workdeskId: string;
  title: string;
  preview: string;
  body: string;
}

export interface MobileManager {
  terminalId: string;
  workdeskId: string;
  workdeskName: string;
  /** What Feynest calls the agent ("App Factory manager"). */
  name: string;
  agent: MobileAgent;
  /** A chat-mode manager: the phone can read and write it. A terminal one is shown, not driven. */
  chat: boolean;
  running: boolean;
  busy: boolean;
  /** Questions and permissions it is waiting on. */
  openAsks: number;
  /** The last thing it said, for the list row. */
  lastReply?: string;
  lastAt?: string;
  /** Optional Cloud / remote execution details; omitted for local Mac managers and older Macs. */
  execution?: MobileThreadExecution;
}

/** Why a permission may need more than a spoken word. */
export type RiskKind = "delete" | "push_main" | "deploy" | "payment" | "message" | "secret";

export interface MobileApprovalAsk {
  kind: "approval";
  terminalId: string;
  requestId: string;
  at: string;
  toolName: string;
  /** Short, plain, what it wants to do; read out word for word before the confirm word. */
  readBack: string;
  /** The tool's input, trimmed, for the phone to show. */
  detail: string;
  risk: RiskKind | null;
  /** How the phone may allow it. A deny is always allowed, any way. */
  allowVia: Array<"voice" | "tap" | "face_id">;
}

export interface MobileQuestionAsk {
  kind: "question";
  terminalId: string;
  requestId: string;
  at: string;
  questions: Array<{
    id: string;
    header: string;
    question: string;
    options: { label: string; description?: string; recommended?: boolean }[] | null;
    multiSelect: boolean;
    allowOther: boolean;
    /**
     * Set for a board task's requests by Macs that tell them apart. "check": the
     * work is finished and waits for a look, so it takes "Looks good" or words
     * to send it back with, not an answer.
     */
    kind?: "question" | "check";
  }>;
  /** A secret question is answered on the Mac only. */
  secret: boolean;
}

export type MobileAsk = MobileApprovalAsk | MobileQuestionAsk;

export interface MobileChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  at?: string;
}

/**
 * A message as the Mac's chat records it (shared/chat-transcript.ts), trimmed
 * to travel: tool inputs and outputs clipped, pictures named by a ref the
 * phone fetches with get_image instead of carried inline. The phone draws it
 * with the same mapping desktop Feynest uses (toThreadMessages), so a tool
 * step, a plan or a note looks the same on both.
 *
 * An assistant message may also hold `{ type: "image", key, ref }` parts:
 * a picture the agent took (a browser screenshot), placed after the tool
 * call that took it.
 */
export type MobileThreadMessage = ChatMessage;

/** A picture the phone may ask for: never a path, only what the Mac named. */
export type MobileImageRef = string;

/** What runs beside a chat: its plan, and the shells, monitors and helpers it left going (T-3). */
export interface MobileActivity {
  links?: Array<{ id: string; workdeskName: string; status: string; updatedAt: string }>;
  plan: PlanStep[] | null;
  jobs: Array<{
    id: string;
    kind: ChatJobKind;
    name: string;
    state: ChatJobState;
    detail?: string;
    summary?: string;
    startedAt?: string;
    endedAt?: string;
  }>;
  /** Board tasks this chat is on, when the Mac can tell. */
  tasks: Array<{ id: string; n: number; title: string; column: string; partsDone: number; partsTotal: number }>;
  /** What the agent runs with, and what it offers. Absent from an older Mac, or while the agent hasn't said. */
  settings?: MobileChatSettings;
  /** Optional Cloud / remote execution details for this chat. */
  execution?: MobileThreadExecution;
}

export interface MobileChatSettings {
  models: Array<{ id: string; label: string; description?: string; efforts: string[]; defaultEffort?: string; isDefault?: boolean }>;
  modes: Array<{ id: string; label: string; description?: string; needsFaceId: boolean }>;
  /** Null: the agent's own default. */
  model: string | null;
  effort: string | null;
  mode: string | null;
  /** The mode it's still working in, when `mode` only starts with its next turn. */
  appliedMode?: string;
}

/** Modes that ask before anything changes. Any other can do more by itself, so choosing it from the phone needs Face ID. */
const ASKING_MODES: ReadonlySet<string> = new Set(["default", "read-only", "plan"]);
export const modeNeedsFaceId = (mode: string): boolean => !ASKING_MODES.has(mode);

// ── A board task's requests, as asks ────────────────────────────────

const TASK_ASK_PREFIX = "taskreq:";

export function taskAskId(workdeskId: string, taskId: string): string {
  return `${TASK_ASK_PREFIX}${encodeURIComponent(workdeskId)}:${encodeURIComponent(taskId)}`;
}

export function parseTaskAskId(requestId: string): { workdeskId: string; taskId: string } | null {
  if (!requestId.startsWith(TASK_ASK_PREFIX)) return null;
  const rest = requestId.slice(TASK_ASK_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0 || sep >= rest.length - 1) return null;
  try {
    const workdeskId = decodeURIComponent(rest.slice(0, sep));
    const taskId = decodeURIComponent(rest.slice(sep + 1));
    if (!workdeskId || !taskId) return null;
    return { workdeskId, taskId };
  } catch {
    return null;
  }
}

/** A board task's request from a Mac that doesn't say whether it's a question or finished work. */
export function kindUnknown(ask: MobileAsk): ask is MobileQuestionAsk {
  return ask.kind === "question" && parseTaskAskId(ask.requestId) !== null && ask.questions.some((q) => !q.kind && !q.options?.length);
}

/** Whether words said or typed about finished work only accept it. Anything more ("looks good but…") sends it back. */
export const saysLooksGood = (text: string): boolean =>
  /^(?:yes[,.]? )?(?:(?:it |that |this )?looks (?:good|great|fine)(?: to me)?|lgtm|all good|good|great|approved?|accept(?:ed)?|done|ok(?:ay)?|yes)[.! ]*$/i.test(text.trim());

/** A picture sent with a message from the phone: a JPEG or PNG, base64. */
export interface MobileAttachmentIn {
  name: string;
  mime: "image/jpeg" | "image/png";
  data: string;
}

// ── Commands (phone → Mac), inside the sealed box ───────────────────

export type Via = "typed" | "tap" | "voice";

export type MobileCommand =
  | { type: "hello" }
  | { type: "unpair" }
  | { type: "list_managers" }
  | { type: "list_workdesks" }
  | {
      type: "spawn_agent";
      workdeskId: string;
      folderId: string;
      agent: MobileSpawnableAgent;
      name?: string;
      prompt?: string;
    }
  | {
      /** Start a vendor Cloud session while the Mac is awake. Only providers marked proven for `create` in shared/execution-target.ts are accepted. */
      type: "spawn_cloud_agent";
      workdeskId: string;
      folderId: string;
      provider: CloudVendor;
      name?: string;
      prompt?: string;
      environmentId?: string;
      projectRef?: string;
      useLocalBundle?: boolean;
    }
  | {
      /** Request a signed, single-use, expiring pull of Cloud work into a separate worktree when the Mac wakes. */
      type: "request_pull_on_wake";
      requestId: string;
      terminalId: string;
      remoteBranch?: string;
      commitOid?: string;
      expectedOwnershipEpoch: number;
      expiresAt: number;
      /** Signature over pullOnWakeChallenge(...) by the phone's Face ID key. */
      faceIdSignature: string;
    }
  | { type: "cancel_pull_on_wake"; intentId: string }
  | {
      /** Explicit confirmation after the Mac stopped because the chat was already resumed locally. Still pulls into a separate worktree only. */
      type: "confirm_pull_on_wake";
      intentId: string;
      requestId: string;
      expiresAt: number;
      /** Signature over pullOnWakeChallenge(...) with the fresh requestId and current expected epoch. */
      faceIdSignature: string;
    }
  | { type: "list_pull_intents" }
  | { type: "get_away_summary" }
  | { type: "get_usage"; requestId?: string; range?: UsageRelayRangeV1 }
  | { type: "start_chat"; terminalId: string }
  | {
      /** Change what a running chat works with. Only what `MobileActivity.settings` offers; null is the agent's default. */
      type: "configure_chat";
      terminalId: string;
      model?: string | null;
      effort?: string | null;
      mode?: string;
      /** For a mode with needsFaceId: a signature over modeChallenge(...) by the phone's Face ID key. */
      faceIdSignature?: string;
    }
  | {
      type: "assign_manager";
      workdeskId: string;
      /** Seat an existing agent on this workdesk as manager. */
      terminalId?: string;
      /** Or start a brand-new manager agent in this folder (defaults to primary folder). */
      folderId?: string;
      agent?: MobileSpawnableAgent;
      name?: string;
    }
  | { type: "remove_manager"; workdeskId: string }
  | { type: "list_tasks"; workdeskId: string }
  | { type: "get_task"; workdeskId: string; taskId: string }
  | { type: "create_task"; workdeskId: string; title: string; body?: string }
  | { type: "start_task"; workdeskId: string; taskId: string; terminalId?: string }
  | { type: "reply_task"; workdeskId: string; taskId: string; text: string; via: Via }
  | { type: "complete_task"; workdeskId: string; taskId: string; done: boolean }
  | {
      type: "resolve_then_clause";
      workdeskId: string;
      taskId: string;
      clauseId: string;
      action: "approve" | "dismiss";
    }
  | { type: "list_workdesk_links"; workdeskId: string }
  | {
      type: "create_workdesk_link";
      workdeskId: string;
      partnerHostId: string;
      partnerWorkdeskId: string;
      userApproved: true;
      whoCanStart?: MobileLinkWhoCanStart;
      canSend?: MobileLinkCanSend;
      whenAsleep?: MobileLinkWhenAsleep;
    }
  | {
      type: "update_workdesk_link";
      workdeskId: string;
      linkId: string;
      whoCanStart?: MobileLinkWhoCanStart;
      canSend?: MobileLinkCanSend;
      whenAsleep?: MobileLinkWhenAsleep;
    }
  | { type: "remove_workdesk_link"; workdeskId: string; linkId: string }
  | { type: "send_to_linked_workdesk"; workdeskId: string; toHostId: string; toWorkdeskId: string; body: string }
  | { type: "resolve_asleep_link_message"; workdeskId: string; messageId: string; action: "wake" | "hold" }
  | { type: "list_schedules"; workdeskId: string }
  | { type: "get_schedule"; workdeskId: string; scheduleId: string }
  | { type: "get_schedule_log"; workdeskId: string; scheduleId: string; runId: string }
  | { type: "run_schedule_now"; workdeskId: string; scheduleId: string }
  | { type: "toggle_schedule"; workdeskId: string; scheduleId: string; enabled: boolean }
  | { type: "list_artifacts"; workdeskId: string }
  | { type: "get_artifact_preview"; workdeskId: string; key: string; theme?: "dark" | "light" }
  | { type: "list_notes"; workdeskId: string }
  | { type: "list_past_sessions"; workdeskId: string; offset?: number; limit?: number }
  | { type: "open_past_session"; workdeskId: string; sessionKey: string; before?: number; limit?: number }
  | { type: "continue_past_session"; workdeskId: string; sessionKey: string }
  | { type: "load_older_messages"; terminalId: string; before: number; limit?: number }
  | { type: "open_chat"; terminalId: string }
  | { type: "list_asks" }
  /**
   * `id`: the phone's own for this message (MESSAGE_ID). The Mac keeps it, so a send repeated after a lost answer
   * is answered and not said twice. `when: "after"`: for when this turn is over, though it could be steered.
   * `result` ok means the Mac has it saved.
   */
  | { type: "send"; terminalId: string; text: string; via: Via; attachments?: MobileAttachmentIn[]; id?: string; when?: "after" }
  /** A message still waiting on the Mac: sent now, reworded or taken out. */
  | { type: "queue_change"; terminalId: string; messageId: string; action: "send" | "remove" }
  | { type: "queue_change"; terminalId: string; messageId: string; action: "edit"; text: string }
  /** The person's reaction on something the agent said; null takes it away. */
  | { type: "react"; terminalId: string; messageId: string; emoji: ChatReactionEmoji | null }
  /** A picture the Mac named in a thread message (a ref), sent back as an `image` event. */
  | { type: "get_image"; terminalId: string; ref: MobileImageRef }
  | { type: "interrupt"; terminalId: string }
  /** Ask the Mac for the words to read out, and a one-time token to answer with. */
  | { type: "prepare_voice_approval"; terminalId: string; requestId: string }
  | {
      type: "answer_approval";
      terminalId: string;
      requestId: string;
      decision: "allow_once" | "deny";
      via: Via;
      /** For a voice allow: the token from prepare_voice_approval. */
      voiceToken?: string;
      /** For a voice allow: the speech recogniser's transcript of what the person said. Never the model's words. */
      transcript?: string;
      /**
       * For a risky allow: a signature over approvalChallenge(...) by the
       * phone's Face ID key (Secure Enclave, biometry required to use).
       */
      faceIdSignature?: string;
    }
  | {
      type: "answer_question";
      terminalId: string;
      requestId: string;
      answers: Record<string, string[]> | null;
      via: Via;
    }
  | {
      type: "answer_task_request";
      workdeskId: string;
      taskId: string;
      requestId: string;
      text: string;
      via: Via;
    }
  /** Who this host is, with a one-time relay invite, so the phone can introduce it to another. */
  | { type: "get_host_card" }
  | {
      /** Introduce another host to this one. Only a phone can: hosts have no Face ID key. */
      type: "introduce_peer";
      introductionId: string;
      peer: HostCard;
      /** What each host may do on the other. */
      grants: HostGrant[];
      expiresAt: number;
      /** Signature over introductionChallenge(...) by the phone's Face ID key. */
      faceIdSignature: string;
    }
  | { type: "list_peers" }
  /** Take a host's access away, here and on it. */
  | { type: "revoke_peer"; hostId: string };

/** Every command is numbered, so a replayed one is dropped. */
export interface MobileCommandEnvelope {
  v: number;
  seq: number;
  at: string;
  cmd: MobileCommand;
}

// ── Events (Mac → phone), inside the sealed box ─────────────────────

export type MobileRefusal =
  | "unknown_manager"
  | "unknown_workdesk"
  | "unknown_folder"
  | "unknown_task"
  | "unknown_artifact"
  | "unknown_schedule"
  | "unknown_link"
  | "unknown_pull_intent"
  | "pull_request_used"
  | "pull_request_expired"
  | "unsupported"
  | "not_a_chat"
  | "not_running"
  | "ask_gone"
  | "always_allow_not_from_phone"
  | "secret_answer_on_mac"
  | "voice_token_missing"
  | "voice_token_stale"
  | "voice_confirm_word_missing"
  | "risky_needs_face_id"
  | "face_id_signature_bad"
  | "not_granted"
  | "introduction_used"
  | "introduction_expired"
  | "unknown_peer"
  | "too_old"
  | "too_long"
  | "malformed"
  | "failed";

/**
 * task_checks: words sent about finished work accept it or send it back.
 * task_ask_kinds: taskAsksForTerminal excludes non-question allow/stuck requests and task detail includes request terminalId/said.
 * chat_settings: a chat's model, effort and mode can be seen and changed.
 * cloud_sessions: vendor Cloud sessions can be started from the phone while the Mac is awake.
 * pull_on_wake: signed, single-use, expiring pull requests into a separate worktree on Mac wake.
 * away_summary: short summary on return of what finished, what needs review, and what failed.
 * introduce_peers: a phone paired with two hosts can connect them to each other, and take that back.
 * chat_queue: `send` takes an id and "after", `queue_change` works, and `chat_queue` says what waits.
 * chat_reactions: `react` works, and `reaction` says when one changes.
 * usage_relay: compact read-only usage & quota snapshots served over the E2EE channel.
 */
export type MobileFeature = "task_checks" | "task_ask_kinds" | "chat_settings" | "cloud_sessions" | "pull_on_wake" | "away_summary" | "introduce_peers" | "usage_relay" | "chat_queue" | "chat_reactions" | "history_pagination";
export const MOBILE_FEATURES: readonly MobileFeature[] = ["task_checks", "task_ask_kinds", "chat_settings", "cloud_sessions", "pull_on_wake", "away_summary", "introduce_peers", "usage_relay", "chat_queue", "chat_reactions", "history_pagination"];

/** The one choice a finished task takes; anything typed instead sends it back. */
export const LOOKS_GOOD = "Looks good";

export type MobileEvent =
  | { type: "hello"; macName: string; version: number; channel?: "dev"; /** What this Mac can do that older ones can't. */ features?: MobileFeature[]; /** What this client may do here. Older hosts don't say: everything. */ grants?: HostGrant[] }
  | { type: "managers"; managers: MobileManager[] }
  | { type: "workdesks"; workdesks: MobileWorkdesk[] }
  | { type: "agent_spawned"; workdeskId: string; thread: MobileThread }
  | { type: "manager_assigned"; workdeskId: string; thread: MobileThread }
  | { type: "tasks"; workdeskId: string; tasks: MobileTaskSummary[] }
  | { type: "task"; workdeskId: string; task: MobileTaskDetail }
  | { type: "artifacts"; workdeskId: string; artifacts: MobileArtifactSummary[] }
  | {
      type: "artifact_preview";
      workdeskId: string;
      key: string;
      mime?: string;
      data?: string;
      width?: number;
      height?: number;
      markdown?: string;
      missing?: boolean;
    }
  | { type: "notes"; workdeskId: string; notes: MobileNoteSummary[] }
  | {
      type: "workdesk_links";
      workdeskId: string;
      links: MobileWorkdeskLink[];
      targets: MobileWorkdeskLinkTarget[];
      messages: MobileWorkdeskLinkMessage[];
    }
  | { type: "schedules"; workdeskId: string; schedules: MobileScheduleSummary[] }
  | { type: "schedule"; workdeskId: string; schedule: MobileScheduleDetail }
  | { type: "schedule_log"; workdeskId: string; scheduleId: string; runId: string; log: string; truncated?: boolean }
  | { type: "chat"; terminalId: string; messages: MobileChatMessage[]; running: boolean; asks: MobileAsk[] }
  | { type: "delta"; terminalId: string; text: string }
  | { type: "reply_done"; terminalId: string; text: string }
  | { type: "turn_ended"; terminalId: string; outcome: "success" | "error" | "interrupted"; error?: string }
  | { type: "ask"; ask: MobileAsk }
  | { type: "ask_settled"; terminalId: string; requestId: string }
  | { type: "asks"; asks: MobileAsk[] }
  | { type: "voice_approval"; terminalId: string; requestId: string; readBack: string; voiceToken: string; expiresAt: string }
  /** The whole chat, as desktop draws it. Sent with `chat`, which older phones read. */
  | { type: "past_sessions"; workdeskId: string; entries: MobilePastSession[]; offset: number; total: number; hasMore: boolean }
  | { type: "past_session"; workdeskId: string; sessionKey: string; messages: MobileThreadMessage[]; nextBefore: number; hasMore: boolean }
  | { type: "older_messages"; terminalId: string; messages: MobileThreadMessage[]; nextBefore: number; hasMore: boolean }
  | { type: "thread"; terminalId: string; nextBefore?: number; hasMore?: boolean; messages: MobileThreadMessage[]; running: boolean; asks: MobileAsk[]; activity: MobileActivity }
  /** The message that's changing now (the reply being written, or the message just sent), as it stands. */
  | { type: "thread_live"; terminalId: string; message: MobileThreadMessage; running: boolean }
  /** What waits on the Mac to be sent in this chat: with every `thread`, and as it changes. */
  | { type: "chat_queue"; terminalId: string; queue: ChatQueue }
  /** The agent never read this message: out of the thread (it waits in the queue again, or goes once more). */
  | { type: "message_returned"; terminalId: string; messageId: string }
  | { type: "reaction"; terminalId: string; messageId: string; by: "user" | "agent"; emoji: ChatReactionEmoji | null }
  | { type: "activity"; terminalId: string; activity: MobileActivity }
  | { type: "image"; terminalId: string; ref: MobileImageRef; mime: string; data: string; width?: number; height?: number }
  | { type: "image_missing"; terminalId: string; ref: MobileImageRef }
  | { type: "pull_intents"; intents: MobilePullIntent[] }
  | { type: "away_summary"; summary: MobileAwaySummary }
  | { type: "host_card"; card: HostCard }
  | { type: "peers"; peers: HostPeer[] }
  | { type: "usage_snapshot"; requestId?: string; snapshot: UsageRelaySnapshotV1 }
  | { type: "result"; seq: number; ok: true }
  | { type: "result"; seq: number; ok: false; refusal: MobileRefusal; detail?: string };

// ── Wire (what the relay carries) ───────────────────────────────────

export interface SealedBox {
  /** base64 12-byte nonce */
  iv: string;
  /** base64 ciphertext with the 16-byte tag appended */
  ct: string;
}

export type MobileWire =
  | { kind: "cmd"; from: string; box: SealedBox }
  | { kind: "evt"; to: string; box: SealedBox }
  /** Pairing: the phone proves it saw the code on the Mac's screen. */
  | {
      kind: "pair_request";
      deviceId: string;
      deviceName: string;
      /** base64 X9.63 P-256 key-agreement public key (Secure Enclave). */
      agreeKey: string;
      /** base64 X9.63 P-256 signing key that needs Face ID to use. */
      faceIdKey: string;
      /** base64 HMAC-SHA256(code, pairingTranscript(...)). */
      proof: string;
    }
  | { kind: "pair_result"; deviceId: string; ok: true; macAgreeKey: string; proof: string }
  | { kind: "pair_result"; deviceId: string; ok: false; reason: "expired" | "bad_code" | "too_many_tries" | "malformed" };

/** What the pairing HMAC covers, in this order, so neither side can be swapped. */
export function pairingTranscript(parts: { macId: string; deviceId: string; agreeKey: string; faceIdKey: string }): string {
  return ["feynest-pair-v1", parts.macId, parts.deviceId, parts.agreeKey, parts.faceIdKey].join("\n");
}

/** What the Mac's reply HMAC covers: its own key, so the phone knows it's the Mac it saw. */
export function pairingReplyTranscript(parts: { macId: string; deviceId: string; macAgreeKey: string }): string {
  return ["feynest-pair-reply-v1", parts.macId, parts.deviceId, parts.macAgreeKey].join("\n");
}

/** What the Face ID key signs to allow one risky permission, once. */
export function approvalChallenge(parts: { macId: string; deviceId: string; terminalId: string; requestId: string; seq: number }): string {
  return ["feynest-allow-once-v1", parts.macId, parts.deviceId, parts.terminalId, parts.requestId, String(parts.seq)].join("\n");
}

/** What the Face ID key signs to let one agent do more by itself. */
export function modeChallenge(parts: { macId: string; deviceId: string; terminalId: string; mode: string; seq: number }): string {
  return ["feynest-chat-mode-v1", parts.macId, parts.deviceId, parts.terminalId, parts.mode, String(parts.seq)].join("\n");
}

/** What the Face ID key signs for one single-use, expiring pull-on-wake import into a separate worktree. */
export function pullOnWakeChallenge(parts: {
  macId: string;
  deviceId: string;
  requestId: string;
  terminalId: string;
  remoteBranch?: string;
  commitOid?: string;
  expectedOwnershipEpoch: number;
  expiresAt: number;
}): string {
  return [
    "feynest-pull-on-wake-v1",
    parts.macId,
    parts.deviceId,
    parts.requestId,
    parts.terminalId,
    parts.remoteBranch ?? "",
    parts.commitOid ?? "",
    String(parts.expectedOwnershipEpoch),
    String(parts.expiresAt),
  ].join("\n");
}

export const MOBILE_LIMITS = {
  maxTextChars: 20_000,
  maxIdChars: 256,
  maxRequestIdChars: 256,
  maxTranscriptChars: 400,
  /** How far a command's clock may be off. Offline sends are held on the phone and stamped fresh on reconnect. */
  clockSkewMs: 2 * 60_000,
  voiceTokenMs: 90_000,
  pairingCodeMs: 5 * 60_000,
  pairingTries: 5,
  /** Text deltas are sent in batches, not per token. */
  deltaFlushMs: 100,
  readBackChars: 240,
  detailChars: 2_000,
  /** A tool call's input and output on the phone; the Mac keeps the rest. */
  toolInputChars: 1_500,
  toolOutputChars: 2_000,
  thinkingChars: 4_000,
  /** Messages in a `thread` event. */
  threadMessages: 40,
  /** Plaintext JSON budget for a `thread` or `thread_live` payload (~640 KB sealed, safely under the 900 KB relay cap). */
  threadMaxBytes: 480_000,
  /** Pictures from the phone: how many per message, and their base64 in all (the relay carries 900 KB a frame). */
  attachmentsPerMessage: 4,
  attachmentChars: 600_000,
  /** Pictures to the phone: their longest side, and their base64 at most. */
  imageMaxPx: 1600,
  imageChars: 600_000,
  /** Default and max lifetime of a signed pull-on-wake request. */
  pullOnWakeDefaultMs: 24 * 60 * 60_000,
  pullOnWakeMaxMs: 7 * 24 * 60 * 60_000,
} as const;

// ── The Mac's own Settings screen ───────────────────────────────────

export type RelayState = "off" | "not_configured" | "connecting" | "live" | "error";

export interface MobileStatus {
  enabled: boolean;
  relay: RelayState;
  macName: string;
  devices: Array<{ deviceId: string; name: string; pairedAt: string; lastSeenAt?: string; online?: boolean; kind: "phone" | "host"; grants: HostGrant[] }>;
  /** The code, and the feynest://pair link the QR code shows. */
  pairing: { code: string; expiresAt: string; link: string } | null;
}
