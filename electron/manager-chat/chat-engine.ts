import { SubagentTraces, type TraceContext, type TraceRequest } from "./subagent-traces";
import { isSubagentActive, type SubagentRun } from "../../shared/chat-subagents";
import { startCodexCloudDriver } from "../cloud-sessions/codex-cloud-driver";
import type { CloudRegistry } from "../cloud-sessions/cloud-registry";
import type { AgentCapabilitiesCache } from "../agent-capabilities-cache";
import { capabilityKeyFor } from "../../shared/agent-capabilities";
import { DEFAULT_CONTEXT_POLICY, contextPolicy, type ContextPolicy } from "../../shared/chat-context";
import type { ChatTurn } from "../../shared/agent-activity";
import { EMPTY_TRANSCRIPT, reduceChat, type ChatTranscript, type OpenAsk } from "../../shared/chat-transcript";
import { randomUUID } from "node:crypto";
import type { ApprovalDecision, AskOutcome, AskStamp, ChatAnswers, ChatAttachment, ChatEvent, ChatModelOption, ChatSettings, SettleAskResult } from "../../shared/chat-events";
import { JOB_ID, readableAgentLog, cutOffAll, patchJob, settleRunning, type ChatJob } from "../../shared/chat-jobs";
import { startClaudeDriver, startCodexDriver, startGenericAcpDriver, startOpenCodeDriver, type ChatDriver, type SpawnFn } from "./drivers";
import type { AcpMcpServer } from "./acp-driver";
import { approvalWhat } from "../../shared/chat-stream-codex";
import {
  computeActionHash,
  DurableApprovalLedger,
  ledgerOutcomeToAskOutcome,
  makeAskId,
  parseAskId,
  type ApprovalSettlementSource,
} from "./approval-ledger";
import {
  DaemonPipeProcess,
  type DaemonPipeClient,
  type PipeChatPointer,
  type PipeChatPointerStore,
} from "./daemon-pipe-process";
import { findViewedImage } from "../../shared/viewed-image";
import { classifyFailure, FALLBACK_DISABLED, fallbackNotice, failureHeadline, isStaleModel, pickAutoFallbackModel, RETRY_LIMIT, retryable, retryDelay, staleModelNotice, wantsFallback, type ChatFailureKind } from "../../shared/chat-failure";
import { startAntigravityDriver, type AntigravityAnswerStore } from "./antigravity-driver";
import type { AntigravityQuotaFetchResult } from "../../src/types";
import { agentCapabilities, agentReplaysHistory, findAgentAdapter } from "../../shared/agent-adapters";
import { MAX_QUEUED, mayRelease } from "../../shared/chat-outbox";
import { reactionNote, withoutReactionNote, type ChatReactionEmoji } from "../../shared/chat-reactions";
import { ChatOutbox, timesSaid } from "./chat-outbox";
import type { ChatOutboxStore, OutboxItem } from "./outbox-store";
import { anchorOf, findAnchored, MAX_REACTIONS, type ChatReactionStore } from "./reaction-store";

/**
 * Chats with managers that run in chat mode (T6.2): one agent process per
 * manager terminal, under that terminal's id so Feynest's tools, hooks and
 * record treat it as the manager it is. The terminal's tile shows the
 * manager is in the chat; only one of the two runs the session at a time
 * (the renderer swaps them).
 *
 * The conversation opens on the session's history, read from the agent's
 * own record of it, so what was said in the terminal or before a restart is
 * there; every live event is then kept, deltas merged, so a window that
 * reloads replays the conversation so far.
 */

export type ChatAgent = "claude" | "codex" | "opencode" | "antigravity" | "custom";

/**
 * The program a chat runs for its agent: the adapter's command, which is not
 * always the agent's id. Antigravity's is `agy`; run by its id, its chat
 * failed with "Executable not found: antigravity" (T-92).
 */
export function chatAgentCommand(agent: ChatAgent): string {
  return findAgentAdapter(agent)?.command ?? agent;
}

/** Capability-driven history replay check (T-97): ACP agents replay on session/load. */
function replaysHistory(agent: ChatAgent): boolean {
  return agent === "custom" || agentReplaysHistory(agent);
}

export interface ChatStartRequest {
  terminalId: string;
  agent: ChatAgent;
  cwd: string;
  /** The agent session to resume: the terminal's, so the chat continues it. */
  sessionId: string | null;
  /** Starting permission choice from the tile; a saved per-chat choice wins. */
  fullAccess?: boolean;
  /** Optional Named Harness Profile id (T-98) resolved in the main process. */
  profileId?: string;
  /** Registered ACP Registry or Custom ACP agent id when `agent === "custom"` (T-99). */
  customAgentId?: string;
  /** Bound subscription sign-in account id (T-105) persisted at first launch. */
  accountId?: string;
}

export interface ChatLaunch {
  command: string;
  bridgeArgs: string[];
  env: Record<string, string>;
  /** Additional workdesk folders for workspace-scoped auto-edits (T-97). */
  extraRoots?: readonly string[];
  /** Rendered Feynest memory brief for native protocol system-prompt append (T-97). */
  memoryBrief?: string | null;
  /** Initial model requested by a Named Harness Profile (T-98). */
  initialModel?: string;
  /** Human-readable name for generic ACP agents (T-99). */
  acpName?: string;
  /** Standard ACP MCP servers passed in `session/new` / `session/load` (T-99). */
  acpMcpServers?: readonly AcpMcpServer[];
}

export interface ChatEngineDeps {
  cloudRegistry?: Pick<CloudRegistry, "get" | "update"> & Partial<Pick<CloudRegistry, "claimCreate" | "getLaunchRequest">>;
  capabilities?: Pick<AgentCapabilitiesCache, "get" | "record">;
  spawn: SpawnFn;
  subagentTraceContext?: (agent: ChatAgent, sessionId: string, profileId?: string, accountId?: string) => TraceContext;
  /** Optional session-file fork hook (defaults to `electron/session-fork.ts`). */
  forkSession?: (sourceFilePath: string, turnIndex: number, targetProvider?: "claude" | "codex") => Promise<{ newSessionId: string; newFilePath: string }>;
  /** The command, Feynest's bridge wiring and environment for this manager. */
  prepare: (request: ChatStartRequest) => Promise<ChatLaunch>;
  onEvent: (terminalId: string, event: ChatEvent) => void;
  /**
   * The chat's turn changed: working, waiting for the person, or ended and
   * how. A failed turn that will be tried again is still being worked on, so
   * `error` is said once the retries and the fallback are used up. Feynest's
   * own compactions aren't turns.
   */
  onTurn?: (terminalId: string, turn: ChatTurn) => void;
  /** The chat's agent started, or is gone (stopped or died). */
  onRuntime?: (terminalId: string, live: boolean) => void;
  /** The person sent a new message (not a host-delivered wake). */
  onUserTurn?: (terminalId: string) => void;
  /** The person said yes to a plan, in the app or from the phone. */
  onPlanApproved?: (terminalId: string, plan: string) => void;
  /** The person pressed Stop on this chat. */
  onInterrupt?: (terminalId: string) => void;
  /** Optional notification when Stop clears pre-history messages during ACP session/load. */
  onPreHistoryInterrupted?: (terminalId: string, messages: readonly string[]) => void;
  /**
   * The session's history from the agent's own record, as chat events: null
   * when there's no record to read. It replaces what the chat held, since
   * the record has everything, including what was said outside the chat.
   */
  loadHistory?: (agent: ChatAgent, sessionId: string, profileId?: string, accountId?: string) => Promise<ChatEvent[] | null>;
  /**
   * The agent's (or profile's) last usage-limit reading, kept across chats and
   * restarts: built-in subscriptions and custom-connection profiles keep
   * independent limit scopes so e.g. Claude subscription limits don't bleed
   * into `Claude · OpenRouter`.
   */
  limits?: {
    get: (scope: string) => ChatLimitEvent | null;
    set: (scope: string, limit: ChatLimitEvent) => void;
  };
  /**
   * The mode last picked for the agent's chats, kept across chats and
   * restarts, so a new chat starts in it. Not every mode is kept (keptMode).
   */
  modes?: {
    get: (agent: ChatAgent) => string | null;
    set: (agent: ChatAgent, mode: string) => void;
    /** The mode picked for one chat, kept across restarts (T-11): Full access included. */
    getContext?: (terminalId: string) => ContextPolicy | null;
    setContext?: (terminalId: string, policy: ContextPolicy) => void;
    getChat?: (terminalId: string) => string | null;
    setChat?: (terminalId: string, mode: string | null) => void;
    /**
     * The model an agent's chats may switch to when theirs is unavailable or
     * out of quota (T-107 step 3), keyed by `fallbackScope`. Opt-in: unset, never.
     */
    getFallback?: (scope: string) => string | null;
    setFallback?: (scope: string, model: string | null) => void;
  };
  /**
   * The policy for a chat nobody set one for (T-16): the workdesk manager's
   * compacts earlier. A per-chat setting always wins.
   */
  defaultContext?: (terminalId: string) => ContextPolicy;
  log?: (line: string) => void;
  now?: () => Date;
  /** The last `bytes` of a job's output file, or null when it can't be read (T-3). */
  readTail?: (path: string, bytes: number) => Promise<string | null>;
  /** Main-owned job snapshots; restored lifecycle states are decided by the store. */
  jobState?: {
    get(terminalId: string): ChatJob[];
    set(terminalId: string, jobs: readonly ChatJob[]): void;
    delete(terminalId: string): void;
  };
  /** Messages accepted and not yet read by the agent, kept across restarts (T-147). */
  outbox?: ChatOutboxStore;
  /** Reactions, which no agent's own record keeps (T-147). */
  reactions?: ChatReactionStore;
  /** A file a waiting message carries is still there. */
  fileExists?: (path: string) => boolean;
  /** Optional zero-cost Antigravity quota reader (`agy usage --json`) for the composer meter. */
  fetchAntigravityQuota?: () => Promise<AntigravityQuotaFetchResult>;
  /** Optional bounded store for settled Antigravity `ask_question` outputs across `session/load` replay. */
  antigravityAnswers?: AntigravityAnswerStore;
  /** The wait before retry `attempt`; tests shorten it. Defaults to shared retryDelay. */
  retryDelay?: (attempt: number) => number;
  /**
   * Optional active-delegation summary injected onto the next turn after
   * native compaction so a Manager never loses awareness of running workers,
   * held wakes, pending handoffs, or active isolated worktrees.
   */
  getCompactionRehydration?: (terminalId: string) => string | null;
  /**
   * Feature gate for daemon-hosted pipe chat sessions (Track T4, default `false`).
   * When false, ChatEngine preserves 100% of direct `child_process.spawn` behavior.
   */
  pipeChats?: boolean | (() => boolean);
  /** Protocol v3 WorkerDaemonClient used when `pipeChats` is enabled. */
  workerDaemon?: DaemonPipeClient;
  /** Minimal reattach pointer store (`terminalId`, `instanceId`, `lastSeq`, `agent`, `cwd`, `sessionId`). */
  pipePointers?: PipeChatPointerStore;
  /**
   * Durable single-settlement CAS ledger for pending & settled asks (Audit 2 Section 2.2).
   * Always enforced; defaults to an in-memory DurableApprovalLedger when omitted.
   */
  approvalLedger?: DurableApprovalLedger;
  /**
   * Live check for whether the desktop BrowserWindow is currently open (Audit 2 Section 2.2).
   * Passed into all drivers so NO auto-approve ever fires while the window is closed.
   */
  isWindowOpen?: () => boolean;
  /** Notified when a new pending approval/question enters PENDING_WAIT (e.g. for closed-window Mac/tray alerts). */
  onPendingApproval?: (info: {
    terminalId: string;
    askId: string;
    instanceId: string;
    requestId: string;
    actionHash: string;
    kind: "approval" | "question";
    agent: ChatAgent;
    toolName: string;
    input: unknown;
    windowOpen: boolean;
  }) => void;
  /** Notified whenever a pending ask settles so badge/tray counts stay exact. */
  onAskSettled?: (info: { terminalId: string; askId: string; remainingOpenCount: number }) => void;
  /** Optional override for global in-memory event ceiling (defaults to MAX_CHAT_ENGINE_MEMORY_BYTES = 32 MiB). */
  maxTotalMemoryBytes?: number;
}

export interface AnswerAskVerifyOptions {
  askId?: string;
  instanceId?: string;
  actionHash?: string;
  source?: ApprovalSettlementSource;
}

export type VerifiedSettleAskResult =
  | { ok: true; outcome: "answered"; askId: string; actionHash: string }
  | {
      ok: false;
      reason: "already_settled" | "action_hash_mismatch" | "instance_mismatch" | "forbidden_decision" | "gone";
      outcome?: AskOutcome;
    };

export type EnrichedOpenAsk = OpenAsk & {
  /** Globally unique `${instanceId}:${requestId}` ask identifier (Audit 2 Section 2.2). */
  askId: string;
  /** Daemon or process-local UUID binding this ask to one exact OS process. */
  instanceId: string;
  /** SHA-256 hex digest of the canonical tool/input payload. */
  actionHash: string;
};

export interface ReattachPipeSessionsResult {
  reattached: string[];
  exited: string[];
  truncated: string[];
  missing: string[];
}

/** How much of a job's output the chat shows: its latest lines. */
export const JOB_OUTPUT_BYTES = 64 * 1024;

/**
 * Modes a new chat may start in because an earlier one picked them. Plan
 * is for one piece of work; explicit permission choices, including Full
 * access, are remembered for later chats (T-94).
 */
const NOT_KEPT_MODES = new Set(["plan"]);

/** The mode a chat keeps for itself: any it was set to except Plan, which is for one piece of work. */
export function chatMode(mode: string | null | undefined): string | null {
  return mode && mode !== "plan" ? mode : null;
}

export function keptMode(mode: string | null | undefined): string | null {
  return mode && !NOT_KEPT_MODES.has(mode) ? mode : null;
}

/** A model, effort or mode name: OpenCode's models name their provider (`opencode/big-pickle`). */
const SETTING_NAME = /^[A-Za-z0-9._:[\]/@ -]{1,120}$/;

/** A settings change from the renderer, checked: null when it isn't one, so nothing of it applies. */
export function chatSettingsChange(settings: unknown): Partial<ChatSettings> | null {
  if (typeof settings !== "object" || settings === null) return null;
  const out: Partial<ChatSettings> = {};
  for (const key of ["model", "effort", "mode"] as const) {
    const value = (settings as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (value !== null && (typeof value !== "string" || !SETTING_NAME.test(value))) return null;
    out[key] = value;
  }
  return out;
}

export type ChatLimitEvent = Extract<ChatEvent, { kind: "rate_limit" }>;

/** A kept reading still holds until its window resets. */
export function limitStillHolds(limit: ChatLimitEvent, now: Date): boolean {
  if (!limit.resetsAt) return false;
  const at = Date.parse(limit.resetsAt);
  return Number.isFinite(at) && at > now.getTime();
}

/** Limit cache key: profiles, custom agents & accounts keep independent rate-limit scopes. */
export function chatLimitScope(
  agent: ChatAgent,
  profileId?: string,
  customAgentId?: string,
  accountId?: string,
): string {
  if (profileId) return accountId ? `${agent}:profile:${profileId}:account:${accountId}` : `${agent}:profile:${profileId}`;
  if (customAgentId) return `${agent}:custom:${customAgentId}`;
  if (accountId) return `${agent}:account:${accountId}`;
  return agent;
}

function planWords(input: unknown): string {
  const plan = (input as { plan?: unknown } | null | undefined)?.plan;
  return typeof plan === "string" ? plan : "";
}

interface AskLedgerEntry {
  state: "open" | "settled";
  outcome?: AskOutcome;
  kind: "question" | "approval";
  stamp: AskStamp;
  askId: string;
  instanceId: string;
  actionHash: string;
  afterTurn?: boolean;
  /** A plan waiting for a yes: its words. */
  plan?: string;
}

interface ChatSession {
  agent: ChatAgent;
  profileId?: string;
  customAgentId?: string;
  accountId?: string;
  fullAccess?: boolean;
  driver: ChatDriver | null;
  /** Daemon pipe wrapper when this chat is hosted inside the detached v3 C daemon. */
  pipeProcess?: DaemonPipeProcess;
  /** Globally unique per-OS-process identifier (daemon instanceId or fresh UUID). */
  instanceId: string;
  /** Highest daemon pipe sequence number processed for this instance. */
  lastSeq: number;
  /** True if daemon reported ring-buffer truncation on attach (fail-closed degraded state). */
  truncated?: boolean;
  events: ChatEvent[];
  /** Cached reduced transcript invalidated whenever `events` mutates (Audit B2). */
  cachedTranscript?: ChatTranscript | null;
  /** Monotonic access timestamp for global 32 MiB LRU eviction across sessions. */
  lastAccessAt: number;
  /** Bounded control state: never replay the full transcript on every send or turn end. */
  control: ChatTranscript;
  /** Monotonic process run counter so per-process ids (`codex-0`, `acp-1`) never collide across restarts. */
  run: number;
  /** Ask ledger keyed by `${run}:${requestId}`: a settled ask never reopens within its run. */
  askLedger: Map<string, AskLedgerEntry>;
  sessionId: string | null;
  cwd: string;
  /** What the person picked (model, effort, mode), set again when the agent restarts. */
  chosen?: Partial<ChatSettings>;
  /** What it runs in the background, folded from its job events: what stop and output may name. */
  jobs: ChatJob[];
  /** Only this launch may emit into the session. Null once stopped or exited. */
  generation: symbol | null;
  requestedCompaction?: boolean;
  /** Queued messages that go the moment the agent is free: sent while it compacted, or "send now". */
  urgent: Set<string>;
  /** The message that began the turn in progress. */
  turnStarter?: string;
  /** What the person themselves sent, not Feynest: what the agent's reaction goes on. */
  fromPerson: Set<string>;
  autoCompactFailed?: boolean;
  lastCompactionAt?: number;
  postCompactionContext?: number;
  awaitingPostCompactionContext?: boolean;
  /** True while an ACP session resume is waiting for its `session/load` history replay. */
  awaitingHistory?: boolean;
  /** User messages recorded during `session/load` before `history` arrives so replay does not wipe them. */
  preHistoryUserMessages?: Extract<ChatEvent, { kind: "user_message" }>[];
  /** Structured active-delegation summary queued on `compacted` to prepend to the next turn. */
  pendingRehydrationNote?: string;
  /** The turn in progress, watched for one that ends with nothing said or done (T-107). */
  turnWatch?: TurnWatch;
  /** The turn that ended last, as watched: whether it is safe to send again. */
  lastTurn?: TurnWatch;
  /**
   * The message that began the current turn, kept to send again on a retry
   * or a fallback (T-107 step 3). Gone when a message steers the turn: two
   * messages in one turn can't be sent again as one.
   */
  lastPrompt?: { text: string; attachments: readonly ChatAttachment[] };
  /** Feynest's own retries of the current message: how many, and the wait for the next. */
  retry?: { attempt: number; timer: ReturnType<typeof setTimeout> | null };
  /** It switched to the fallback model for the current message: a second failure isn't chased. */
  fellBack?: boolean;
  /** `onRuntime` was told its agent is there. */
  live?: boolean;
  /** The turn as last told to `onTurn`; null since the agent started. */
  turnTold?: ChatTurn | null;
  /** How the last turn ended, told once nothing will try it again. */
  ended?: Extract<ChatTurn, { state: "ended" }>;
  /** Above zero while a change is half made, so what's in between isn't told. */
  turnHold?: number;
  /** Feynest is stopping it: its exit isn't a failure. */
  stopping?: boolean;
}

/** Where a fallback model is kept: per agent, and per custom agent or profile, whose models differ. */
export function fallbackScope(agent: ChatAgent, profileId?: string, customAgentId?: string): string {
  return chatLimitScope(agent, profileId, customAgentId);
}

/**
 * What the engine knows of the turn in progress. `userTurn`: it began from
 * the person's own message, not a slash command, a background report or a
 * message sent mid-turn: only such a turn is expected to answer.
 */
interface TurnWatch {
  userTurn: boolean;
  acted: boolean;
  limited: boolean;
}

/**
 * Whether an event is the agent doing something: words, thinking, a tool, a
 * question, a job. Bookkeeping (usage, context, settings, a block opening
 * with nothing in it yet) is not.
 */
export function isTurnActivity(event: ChatEvent): boolean {
  switch (event.kind) {
    case "text_delta":
    case "thinking_delta":
      return event.text.trim().length > 0;
    case "block_start":
      return event.block === "tool";
    case "block_done":
      return !!event.text?.trim() || event.input !== undefined;
    case "tool_input_delta":
    case "tool_result":
    case "subagent_activity":
    case "approval_request":
    case "auto_allowed":
    case "question_request":
    case "compacted":
    case "compaction":
    case "background_report":
    case "plan":
    case "job":
      return true;
    default:
      return false;
  }
}

/**
 * A turn the person started that ended "successfully" with nothing said or
 * done is not a success (T-107): agy, for one, ends a turn normally when
 * its executor failed. Anything else, a housekeeping turn, an interrupted
 * one, one that asked something or ran a tool, is left as it is.
 */
export function silentStop(watch: TurnWatch | undefined, event: Extract<ChatEvent, { kind: "turn_ended" }>, pending: { approvals: number; questions: number }): Extract<ChatEvent, { kind: "turn_ended" }> | null {
  if (!watch?.userTurn || watch.acted) return null;
  if (event.outcome !== "success" || event.housekeeping) return null;
  if (pending.approvals > 0 || pending.questions > 0) return null;
  const failure = watch.limited
    ? classifyFailure("The agent's usage limit was reached, so it couldn't answer.", "out_of_quota")
    : { ...classifyFailure(null, "silent_stop"), raw: "The agent ended its turn without saying or doing anything." };
  return { ...event, outcome: "error", error: failure.raw, failure };
}

function endedAs(event: Extract<ChatEvent, { kind: "turn_ended" }>): Extract<ChatTurn, { state: "ended" }> {
  if (event.outcome === "success") return { state: "ended", outcome: "ok" };
  if (event.outcome === "interrupted") return { state: "ended", outcome: "aborted" };
  return { state: "ended", outcome: "error", error: event.error ?? event.failure?.raw ?? "The turn failed." };
}

/** Where a chat's turn is; null when there has been none to speak of. */
function turnNow(session: ChatSession): ChatTurn | null {
  const { running, approvals, questions } = session.control;
  if (running) {
    // A compaction Feynest asked for between turns.
    if (session.requestedCompaction && !session.turnWatch) return null;
    return { state: approvals.length > 0 || questions.length > 0 ? "waiting_human" : "active" };
  }
  if (approvals.length > 0 || questions.length > 0) return { state: "waiting_human" };
  if (session.retry) return { state: "active" };
  return session.ended ?? null;
}

function sameTurn(a: ChatTurn | null | undefined, b: ChatTurn): boolean {
  if (!a || a.state !== b.state) return false;
  return a.state !== "ended" || b.state !== "ended" || (a.outcome === b.outcome && a.error === b.error);
}

/** What a replayed history doesn't replace: the agent's own state, not the conversation. */
const KEPT_ACROSS_HISTORY: ReadonlySet<ChatEvent["kind"]> = new Set(["session", "capabilities", "settings", "rate_limit", "context", "usage", "context_controls", "context_policy", "subagent_run"]);

export interface SendOptions {
  /** Feynest's own message (a wake, a wire): it doesn't lift the pause Stop left. */
  fromHost?: boolean;
  /** The person's, from their phone: passed on like a host message, but theirs. */
  fromPhone?: boolean;
  /** `after`: once the turn is over, even if it could steer it. */
  when?: "after";
  /** The sender's own id for it: the same one again is the same message. */
  id?: string;
}

/** Events kept per chat; the oldest go first. Deltas are merged, so this is a long conversation. */
const MAX_EVENTS = 20_000;

/** Runtime Leak Audit B2: strict global 32 MiB ceiling across all ChatEngine sessions. */
export const MAX_CHAT_ENGINE_MEMORY_BYTES = 32 * 1024 * 1024;
export const MAX_CHAT_EVENT_BYTES = 8 * 1024 * 1024;
export const MAX_CHAT_SINGLE_EVENT_BYTES = 256 * 1024;
const MIN_LIVE_TAIL_EVENTS = 16;
const MAX_INLINE_PREVIEW_CHARS = 32 * 1024;
const eventBytes = new WeakMap<ChatEvent[], number>();
// Include the array separator; the surrounding array needs one more byte.
const sizeOf = (event: ChatEvent) => Buffer.byteLength(JSON.stringify(event), "utf8") + 1;

function bytesOfEvents(events: ChatEvent[]): number {
  let bytes = eventBytes.get(events);
  if (bytes === undefined) {
    bytes = events.reduce((n, e) => n + sizeOf(e), 0);
    eventBytes.set(events, bytes);
  }
  return bytes;
}

/** Bound displayed content while leaving protocol ids, approvals and settings intact. */
export function boundChatEvent<T extends ChatEvent>(event: T): T {
  // Audit B2: strip oversized inline base64 previews from user_message attachments before storing in RAM.
  if (event.kind === "user_message" && event.attachments?.some((a) => a.preview && a.preview.length > MAX_INLINE_PREVIEW_CHARS)) {
    const strippedAttachments = event.attachments.map((a) =>
      a.preview && a.preview.length > MAX_INLINE_PREVIEW_CHARS
        ? { id: a.id, name: a.name, path: a.path, kind: a.kind }
        : a,
    );
    event = { ...event, attachments: strippedAttachments } as T;
  }
  if (
    !["tool_result", "text_delta", "thinking_delta", "tool_input_delta", "block_done", "user_message"].includes(event.kind) ||
    sizeOf(event) <= MAX_CHAT_SINGLE_EVENT_BYTES
  ) {
    return event;
  }
  let limit = 8192;
  const shrink = (value: unknown): unknown => {
    if (typeof value === "string") return value.length > limit ? value.slice(0, limit) + "\n[truncated for memory budget]" : value;
    if (Array.isArray(value)) return value.slice(0, Math.min(32, limit)).map(shrink);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).slice(0, Math.min(32, limit)).map(([k, v]) => [k, shrink(v)]));
    return value;
  };
  const trim = (): T => {
    if (event.kind === "tool_result") return { ...event, output: shrink(event.output) } as T;
    if (event.kind === "text_delta" || event.kind === "thinking_delta") return { ...event, text: shrink(event.text) } as T;
    if (event.kind === "tool_input_delta") return { ...event, json: shrink(event.json) } as T;
    if (event.kind === "block_done") return { ...event, ...(event.text !== undefined ? { text: shrink(event.text) } : {}), ...(event.input !== undefined ? { input: shrink(event.input) } : {}) } as T;
    if (event.kind === "user_message") return { ...event, text: shrink(event.text) } as T;
    return event;
  };
  let bounded = trim();
  while (sizeOf(bounded) > MAX_CHAT_SINGLE_EVENT_BYTES && limit > 1) {
    limit = Math.max(1, Math.floor(limit / 4));
    bounded = trim();
  }
  return bounded;
}
function replaceEvents(events: ChatEvent[], at: number, count: number, ...added: ChatEvent[]): void {
  const bounded = added.map(boundChatEvent);
  const removed = events.splice(at, count, ...bounded);
  const prev = eventBytes.get(events) ?? 0;
  const next = prev - removed.reduce((n, e) => n + sizeOf(e), 0) + bounded.reduce((n, e) => n + sizeOf(e), 0);
  eventBytes.set(events, Math.max(0, next));
}
export function appendEvent(events: ChatEvent[], event: ChatEvent): void {
  if (!eventBytes.has(events)) eventBytes.set(events, events.reduce((n, e) => n + sizeOf(e), 0));
  appendEventInner(events, boundChatEvent(event));
  while ((eventBytes.get(events) ?? 0) + 1 > MAX_CHAT_EVENT_BYTES && events.length) replaceEvents(events, 0, 1);
}
function boundedHistory(history: ChatEvent[]): ChatEvent[] {
  const events: ChatEvent[] = [];
  for (const event of history) appendEvent(events, event);
  return events;
}

/** Adds an event, merging it into the last one when both are deltas of the same block (O(1) accurate JSON bytes). */
function appendEventInner(events: ChatEvent[], event: ChatEvent): void {
  if (event.kind === "usage") {
    const at = events.findIndex((e) => e.kind === "usage" && e.usage.id === event.usage.id);
    if (at >= 0) { replaceEvents(events, at, 1, event); return; }
  }
  if (event.kind === "message_returned") {
    const at = events.findIndex((e) => e.kind === "user_message" && e.id === event.id);
    if (at >= 0) replaceEvents(events, at, 1);
    return;
  }
  if (event.kind === "reaction") {
    const at = events.findIndex((e) => e.kind === "reaction" && e.messageId === event.messageId && e.by === event.by);
    if (at >= 0) replaceEvents(events, at, 1);
  }
  const last = events[events.length - 1];
  if (event.kind === "retry" && last?.kind === "retry") {
    replaceEvents(events, events.length - 1, 1, event);
    return;
  }
  if (last && last.kind === event.kind && "key" in last && "key" in event && last.key === event.key) {
    if (event.kind === "text_delta" && last.kind === "text_delta") {
      const mergedText = last.text + event.text;
      // B8: Accurate JSON-encoded delta bytes (handles escaped quotes/newlines/UTF-8 without drift).
      const addedJsonBytes = Buffer.byteLength(JSON.stringify(event.text), "utf8") - 2;
      const mergedByteBound = Buffer.byteLength(mergedText, "utf8") * 2;
      if (mergedByteBound < MAX_CHAT_SINGLE_EVENT_BYTES) {
        events[events.length - 1] = { ...last, text: mergedText };
        eventBytes.set(events, (eventBytes.get(events) ?? 0) + addedJsonBytes);
      } else {
        replaceEvents(events, events.length - 1, 1, { ...last, text: mergedText });
      }
      return;
    }
    if (event.kind === "thinking_delta" && last.kind === "thinking_delta") {
      const mergedText = last.text + event.text;
      const addedJsonBytes = Buffer.byteLength(JSON.stringify(event.text), "utf8") - 2;
      const mergedByteBound = Buffer.byteLength(mergedText, "utf8") * 2;
      if (mergedByteBound < MAX_CHAT_SINGLE_EVENT_BYTES) {
        events[events.length - 1] = { ...last, text: mergedText };
        eventBytes.set(events, (eventBytes.get(events) ?? 0) + addedJsonBytes);
      } else {
        replaceEvents(events, events.length - 1, 1, { ...last, text: mergedText });
      }
      return;
    }
    if (event.kind === "tool_input_delta" && last.kind === "tool_input_delta") {
      const mergedJson = last.json + event.json;
      const addedJsonBytes = Buffer.byteLength(JSON.stringify(event.json), "utf8") - 2;
      const mergedByteBound = Buffer.byteLength(mergedJson, "utf8") * 2;
      if (mergedByteBound < MAX_CHAT_SINGLE_EVENT_BYTES) {
        events[events.length - 1] = { ...last, json: mergedJson };
        eventBytes.set(events, (eventBytes.get(events) ?? 0) + addedJsonBytes);
      } else {
        replaceEvents(events, events.length - 1, 1, { ...last, json: mergedJson });
      }
      return;
    }
  }
  replaceEvents(events, events.length, 0, event);
  if (events.length > MAX_EVENTS) replaceEvents(events, 0, events.length - MAX_EVENTS);
}

function reduceControl(view: ChatTranscript, event: ChatEvent): ChatTranscript {
  if (view.retry && (event.kind === "text_delta" || event.kind === "thinking_delta" || event.kind === "tool_result")) {
    return { ...view, retry: null };
  }
  if (!["session", "context", "context_controls", "context_policy", "compaction", "compacted", "settings", "user_message", "block_start", "turn_ended", "exited", "approval_request", "approval_settled", "question_request", "question_settled", "rate_limit", "started", "retry", "fallback_model", "capabilities", "subagent_run"].includes(event.kind)) return view;
  const next = reduceChat(view, event);
  return { ...next, messages: [], usage: {}, jobs: [] };
}

/** A message read back from the agent's record as the person wrote it, without the note Feynest put on it. */
function asSaid(event: ChatEvent): ChatEvent {
  return event.kind === "user_message" ? { ...event, text: withoutReactionNote(event.text) } : event;
}

function saidIn(events: readonly ChatEvent[]): string[] {
  return events.flatMap((e) => (e.kind === "user_message" ? [e.text] : []));
}

export class ChatEngine {
  private subagentTraces = new SubagentTraces();
  private readonly sessions = new Map<string, ChatSession>();
  private readonly starting = new Map<string, Promise<void>>();
  private readonly approvalLedger: DurableApprovalLedger;
  private readonly maxTotalMemoryBytes: number;
  private accessTick = 0;
  private evictedEventsCount = 0;

  private readonly outbox: ChatOutbox;
  /** The queue as last told, per chat. */
  private readonly queueTold = new Map<string, string>();
  private readonly releases = new Map<string, ReturnType<typeof setImmediate>>();
  private readonly waits = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly deps: ChatEngineDeps) {
    this.outbox = new ChatOutbox(deps.outbox, (line) => deps.log?.(line));
    this.approvalLedger = deps.approvalLedger ?? new DurableApprovalLedger({ now: deps.now, log: deps.log });
    this.maxTotalMemoryBytes = Math.max(64 * 1024, deps.maxTotalMemoryBytes ?? MAX_CHAT_ENGINE_MEMORY_BYTES);
  }

  private nowIso(): string {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }

  private isWindowOpen(): boolean {
    return this.deps.isWindowOpen ? this.deps.isWindowOpen() : true;
  }

  private isPipeChatsEnabled(): boolean {
    const flag = typeof this.deps.pipeChats === "function" ? this.deps.pipeChats() : this.deps.pipeChats === true;
    return Boolean(flag && this.deps.workerDaemon);
  }

  getApprovalLedger(): DurableApprovalLedger {
    return this.approvalLedger;
  }

  instanceIdOf(terminalId: string): string | null {
    return this.sessions.get(terminalId)?.instanceId ?? null;
  }

  /**
   * Audit 2 B1: Call whenever the desktop BrowserWindow closes or reopens.
   * Immediately syncs CLI-native permission modes across every live driver (downgrading
   * auto modes on close, restoring on open), and on close re-notifies `onPendingApproval`
   * for any asks that opened while the window was open and remain unsettled.
   */
  onWindowOpenChanged(open: boolean): void {
    for (const [terminalId, session] of this.sessions.entries()) {
      session.driver?.syncWindowOpen?.(open);
      if (!open) {
        for (const approval of session.control.approvals) {
          const entry = session.askLedger.get(this.ledgerKey(session, approval.requestId));
          this.deps.onPendingApproval?.({
            terminalId,
            askId: entry?.askId ?? makeAskId(session.instanceId, approval.requestId),
            instanceId: entry?.instanceId ?? session.instanceId,
            requestId: approval.requestId,
            actionHash: entry?.actionHash ?? computeActionHash({ kind: "approval", toolName: approval.toolName, input: approval.input }),
            kind: "approval",
            agent: session.agent,
            toolName: approval.toolName,
            input: approval.input,
            windowOpen: false,
          });
        }
        for (const question of session.control.questions) {
          const entry = session.askLedger.get(this.ledgerKey(session, question.requestId));
          this.deps.onPendingApproval?.({
            terminalId,
            askId: entry?.askId ?? makeAskId(session.instanceId, question.requestId),
            instanceId: entry?.instanceId ?? session.instanceId,
            requestId: question.requestId,
            actionHash: entry?.actionHash ?? computeActionHash({ kind: "question", toolName: "question", input: question.questions }),
            kind: "question",
            agent: session.agent,
            toolName: "question",
            input: question.questions,
            windowOpen: false,
          });
        }
      }
    }
  }

  /** Total estimated bytes retained in `session.events` across all ChatEngine sessions. */
  totalMemoryBytes(): number {
    let total = 0;
    for (const session of this.sessions.values()) {
      total += bytesOfEvents(session.events);
    }
    return total;
  }

  /** Diagnostic memory telemetry for the 32 MiB global ChatEngine event ceiling (Audit B2). */
  memoryStats(): { totalBytes: number; maxBytes: number; sessionCount: number; evictedEvents: number } {
    return {
      totalBytes: this.totalMemoryBytes(),
      maxBytes: this.maxTotalMemoryBytes,
      sessionCount: this.sessions.size,
      evictedEvents: this.evictedEventsCount,
    };
  }

  private touchSession(session: ChatSession): void {
    session.lastAccessAt = ++this.accessTick;
  }

  private isProtectedEvent(session: ChatSession, event: ChatEvent): boolean {
    if (event.kind === "subagent_run") return false;
    if (KEPT_ACROSS_HISTORY.has(event.kind)) return true;
    if (event.kind === "approval_request") {
      return session.control.approvals.some((a) => a.requestId === event.requestId);
    }
    if (event.kind === "question_request") {
      return session.control.questions.some((q) => q.requestId === event.requestId);
    }
    return false;
  }

  /**
   * Runtime Leak Audit B2: enforces the strict 32 MiB global in-memory event ceiling
   * across all sessions by evicting oldest non-essential events from idle/non-running
   * sessions first, preserving disk transcripts, unsettled asks, metadata, and live tails.
   */
  private enforceGlobalMemoryCap(protectTerminalId?: string): void {
    let total = this.totalMemoryBytes();
    if (total <= this.maxTotalMemoryBytes) return;

    const candidates = [...this.sessions.entries()].map(([id, session]) => {
      const hasOpenAsks = session.control.approvals.length > 0 || session.control.questions.length > 0;
      const idle = !session.control.running && !hasOpenAsks;
      const priority =
        idle && id !== protectTerminalId
          ? 0
          : id !== protectTerminalId
            ? 1
            : 2;
      return { id, session, priority, idle, hasOpenAsks };
    });
    candidates.sort((a, b) => a.priority - b.priority || a.session.lastAccessAt - b.session.lastAccessAt);

    // Clear cached transcripts on idle sessions so stale reduced views do not pin heap.
    for (const { id, session, idle } of candidates) {
      if (idle && id !== protectTerminalId) session.cachedTranscript = null;
    }

    // Pass 1: preserve live tail on running/active sessions; allow full non-essential offload on idle sessions.
    for (const preserveTail of [true, false]) {
      if (total <= this.maxTotalMemoryBytes) break;
      for (const { id, session, idle } of candidates) {
        if (total <= this.maxTotalMemoryBytes) break;
        const events = session.events;
        if (events.length === 0) continue;
        const keepTail = preserveTail ? (idle && id !== protectTerminalId ? 0 : MIN_LIVE_TAIL_EVENTS) : (id === protectTerminalId ? 4 : 0);
        const evictableEnd = Math.max(0, events.length - keepTail);
        if (evictableEnd === 0) continue;

        const beforeBytes = bytesOfEvents(events);
        const kept: ChatEvent[] = [];
        let evictedHere = 0;
        let currentSessionBytes = beforeBytes;

        for (let i = 0; i < events.length; i++) {
          const ev = events[i];
          const canEvict = i < evictableEnd && total > this.maxTotalMemoryBytes && !this.isProtectedEvent(session, ev);
          if (canEvict) {
            const sz = sizeOf(ev);
            currentSessionBytes = Math.max(0, currentSessionBytes - sz);
            total = Math.max(0, total - sz);
            evictedHere += 1;
          } else {
            kept.push(ev);
          }
        }
        if (evictedHere > 0) {
          session.events = kept;
          eventBytes.set(kept, currentSessionBytes);
          session.cachedTranscript = null;
          this.evictedEventsCount += evictedHere;
        }
      }
    }
  }

  isRunning(terminalId: string): boolean {
    return this.sessions.get(terminalId)?.driver != null;
  }

  /** Open chat count (running or idle) per bound accountId (T-105) so removal blocks while sessions are bound. */
  activeAccountCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const session of this.sessions.values()) {
      if (session.accountId) {
        counts.set(session.accountId, (counts.get(session.accountId) ?? 0) + 1);
      }
    }
    return counts;
  }

  accountOf(terminalId: string): string | undefined {
    return this.sessions.get(terminalId)?.accountId;
  }

  /** Chat processes have no PTY; discovery still must respect their sessions. */
  sessionsHeldByOthers(agent: ChatAgent, exceptTerminal: string | null): Set<string> {
    const held = new Set<string>();
    for (const [id, session] of this.sessions) {
      if (id !== exceptTerminal && session.agent === agent && session.driver && session.sessionId) held.add(session.sessionId);
    }
    return held;
  }

  /** The picture a tool call in this chat looked at (T-80), found in the chat's own events: never a path the page names. */
  viewedImage(terminalId: string, toolCallId: string): string | null {
    const session = this.sessions.get(terminalId);
    return session ? findViewedImage(session.events, toolCallId) : null;
  }

  /** The chat's events so far, for a window catching up. */
  snapshot(terminalId: string): ChatEvent[] {
    const session = this.sessions.get(terminalId);
    if (session) this.touchSession(session);
    const queue = this.outbox.shown(terminalId);
    // History replacement and event trimming must not replace the folded jobs.
    return [
      ...this.getSubagentRuns(terminalId).map((patch): ChatEvent => ({ kind: "subagent_run", patch, at: patch.observedAt })),
      ...(session?.events ?? []).filter((e) => e.kind !== "job" && e.kind !== "jobs_running"),
      ...this.jobs(terminalId).map((job): ChatEvent => ({ kind: "job", job })),
      ...(queue.items.length > 0 || queue.waitUntil ? [{ kind: "queue", queue } satisfies ChatEvent] : []),
    ];
  }

  /** Starts the manager's agent in chat mode; a second call while it runs does nothing. */
  start(request: ChatStartRequest): Promise<void> {
    if (this.isRunning(request.terminalId)) return Promise.resolve();
    const inFlight = this.starting.get(request.terminalId);
    if (inFlight) return inFlight;
    const run = this.launch(request).finally(() => {
      if (this.starting.get(request.terminalId) === run) this.starting.delete(request.terminalId);
    });
    this.starting.set(request.terminalId, run);
    return run;
  }

  private async launch(request: ChatStartRequest): Promise<void> {
    const cloud = this.deps.cloudRegistry?.get(request.terminalId);
    const cloudLocation = cloud?.location.kind === "vendor_cloud" ? cloud.location : null;
    if (cloudLocation && (cloudLocation.provider !== "codex" || request.agent !== "codex")) throw new Error("This cloud provider requires its PTY surface");
    const existing = this.sessions.get(request.terminalId);
    if (existing && (existing.agent !== request.agent || (request.sessionId && existing.sessionId !== request.sessionId))) {
      existing.control = { ...existing.control, subagentRuns: {} };
      existing.events = existing.events.filter(event => event.kind !== "subagent_run");
      existing.cachedTranscript = null;
      this.subagentTraces.forget(request.terminalId);
    }
    const session: ChatSession = existing ?? {
      agent: request.agent,
      profileId: request.profileId,
      customAgentId: request.customAgentId,
      accountId: request.accountId,
      fullAccess: request.fullAccess,
      driver: null,
      instanceId: randomUUID(),
      lastSeq: 0,
      events: [],
      cachedTranscript: null,
      lastAccessAt: ++this.accessTick,
      control: EMPTY_TRANSCRIPT,
      run: 0,
      askLedger: new Map(),
      urgent: new Set(),
      fromPerson: new Set(),
      sessionId: request.sessionId,
      cwd: request.cwd,
      jobs: this.restoredJobs(request.terminalId),
      generation: null,
    };
    session.run += 1;
    session.instanceId = randomUUID();
    session.lastSeq = 0;
    session.pipeProcess = undefined;
    session.truncated = false;
    session.agent = request.agent;
    session.profileId = request.profileId;
    session.customAgentId = request.customAgentId;
    if (request.accountId) session.accountId = request.accountId;
    if (request.fullAccess !== undefined) session.fullAccess = request.fullAccess;
    session.cwd = request.cwd;
    session.sessionId = cloudLocation ? cloudLocation.cloudSessionId ?? null : request.sessionId ?? session.sessionId;
    this.touchSession(session);
    this.sessions.set(request.terminalId, session);
    const generation = Symbol(request.terminalId);
    session.generation = generation;
    session.autoCompactFailed = false;
    session.awaitingHistory = Boolean(!cloudLocation && session.sessionId && replaysHistory(request.agent));
    session.preHistoryUserMessages = undefined;
    const ownsSession = () => this.sessions.get(request.terminalId) === session && session.generation === generation;
    if (!cloudLocation && session.sessionId && this.deps.loadHistory && !replaysHistory(request.agent)) {
      try {
        const history = await this.deps.loadHistory(request.agent, session.sessionId, request.profileId, session.accountId);
        if (!ownsSession()) return;
        if (history) {
          session.events = boundedHistory(history.map(asSaid));
          session.cachedTranscript = null;
          session.control = { ...session.events.reduce(reduceControl, EMPTY_TRANSCRIPT), subagentRuns: session.control.subagentRuns };
          this.enforceGlobalMemoryCap(request.terminalId);
          this.settleWithHistory(request.terminalId, session);
        }
      } catch (error) {
        this.deps.log?.(`[chat] history for ${request.terminalId} unreadable: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (!ownsSession()) return;
    this.record(request.terminalId, { kind: "context_policy", policy: this.contextPolicyFor(request.terminalId) });
    this.record(request.terminalId, { kind: "context_controls", controls: { compact: false } });
    // Preserve any restored unanswered afterTurn question loaded from history.
    const restoredAfterTurn = session.control.questions.filter((q) => q.afterTurn);
    const stampedAfterTurn = restoredAfterTurn.map((q) => {
      const stamp: AskStamp = q.ask ?? { key: `${request.terminalId}:${session.run}:${q.requestId}`, at: (this.deps.now?.() ?? new Date()).toISOString() };
      const actionHash = computeActionHash({ kind: "question", toolName: "question", input: q.questions });
      const askId = makeAskId(session.instanceId, q.requestId);
      this.approvalLedger.recordPending({
        terminalId: request.terminalId,
        instanceId: session.instanceId,
        requestId: q.requestId,
        kind: "question",
        toolName: "question",
        input: q.questions,
        actionHash,
        windowStateAtRequest: this.isWindowOpen() ? "window_open" : "window_closed",
        openedAt: stamp.at,
        afterTurn: true,
      });
      session.askLedger.set(`${session.run}:${q.requestId}`, {
        state: "open",
        kind: "question",
        stamp,
        askId,
        instanceId: session.instanceId,
        actionHash,
        afterTurn: true,
      });
      return { ...q, ask: stamp };
    });
    session.control = { ...session.control, contextStale: true, running: false, approvals: [], questions: stampedAfterTurn, compaction: null };
    const kept = this.deps.limits?.get(chatLimitScope(request.agent, request.profileId, request.customAgentId, session.accountId));
    if (kept && limitStillHolds(kept, this.deps.now?.() ?? new Date())) this.record(request.terminalId, kept);
    let launch: ChatLaunch;
    try {
      launch = await this.deps.prepare(request);
    } catch (error) {
      if (ownsSession()) this.record(request.terminalId, { kind: "exited", code: null, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (!ownsSession()) return;
    const useDaemonPipe = !cloudLocation && this.isPipeChatsEnabled();
    const spawnForDriver: SpawnFn = useDaemonPipe
      ? (command, args, spawnOpts) => {
          const daemon = this.deps.workerDaemon!;
          const envRecord: Record<string, string> = {};
          for (const [k, v] of Object.entries(spawnOpts.env ?? {})) {
            if (typeof v === "string") envRecord[k] = v;
          }
          const cwdStr =
            typeof spawnOpts.cwd === "string"
              ? spawnOpts.cwd
              : spawnOpts.cwd instanceof URL
                ? spawnOpts.cwd.pathname
                : request.cwd;
          const pipeProc = DaemonPipeProcess.spawn(daemon, {
            terminalId: request.terminalId,
            file: command,
            args,
            cwd: cwdStr,
            env: envRecord,
            meta: {
              provider: request.agent,
              chatId: request.terminalId,
              ...(session.sessionId ? { agentSessionId: session.sessionId } : {}),
            },
            onReady: ({ instanceId, truncated }) => {
              if (!ownsSession()) return;
              const prevInstanceId = session.instanceId;
              session.instanceId = instanceId;
              // B3: Re-key any open pre-ready asks (e.g. restored afterTurn questions) to the daemon's real instanceId.
              if (prevInstanceId !== instanceId) {
                this.approvalLedger.rekeyInstance(prevInstanceId, instanceId);
                for (const entry of session.askLedger.values()) {
                  if (entry.instanceId === prevInstanceId && entry.state === "open") {
                    const parsed = parseAskId(entry.askId);
                    if (parsed) {
                      entry.instanceId = instanceId;
                      entry.askId = makeAskId(instanceId, parsed.requestId);
                    }
                  }
                }
              }
              if (truncated) session.truncated = true;
              this.persistPipePointer(request.terminalId, session);
            },
            onSeqAdvance: (instanceId, lastSeq) => {
              if (!ownsSession()) return;
              session.lastSeq = Math.max(session.lastSeq, lastSeq);
              this.deps.pipePointers?.updateSeq(request.terminalId, instanceId, session.lastSeq);
            },
            onTruncated: () => {
              if (!ownsSession()) return;
              this.markSessionTruncated(request.terminalId, session);
            },
            log: this.deps.log,
          });
          session.pipeProcess = pipeProc;
          return pipeProc.asChildProcess();
        }
      : this.deps.spawn;

    const driverOptions = {
      command: launch.command,
      bridgeArgs: launch.bridgeArgs,
      cwd: request.cwd,
      ...(launch.extraRoots ? { extraRoots: launch.extraRoots } : {}),
      ...(launch.memoryBrief !== undefined ? { memoryBrief: launch.memoryBrief } : {}),
      env: launch.env,
      sessionId: session.sessionId,
      spawn: spawnForDriver,
      isWindowOpen: () => this.isWindowOpen(),
      emit: (event: ChatEvent) => {
        if (ownsSession()) this.record(request.terminalId, event);
      },
      log: this.deps.log,
    };
    const launchRequest = cloudLocation ? this.deps.cloudRegistry?.getLaunchRequest?.(request.terminalId) ?? null : null;
    const driver =
      cloudLocation ? startCodexCloudDriver({
        ...driverOptions,
        bridgeArgs: [],
        environmentId: cloudLocation.environmentId,
        models: this.deps.capabilities?.get("codex").models,
        initialSettings: {
          model: launchRequest?.model ?? launch.initialModel ?? null,
          effort: launchRequest?.effort ?? null,
        },
        onCreateAttempt: () => { this.deps.cloudRegistry?.claimCreate?.(request.terminalId); },
        onObservation: (remoteState, reason) => {
          if (ownsSession()) this.deps.cloudRegistry?.update(request.terminalId, {
            lifeV1: remoteState === "starting" ? "starting" : remoteState === "unknown" ? "unknown" : "live",
            observation: {
              remoteState, attachment: "attached", certainty: remoteState === "unknown" ? "unknown" : "authoritative",
              lastConfirmedAt: Date.now(), reason: reason ?? "Cloud state observed by the vendor CLI.",
            },
          });
        },
      })
      : request.agent === "codex" ? startCodexDriver(driverOptions)
      : request.agent === "opencode" ? startOpenCodeDriver(driverOptions)
      : request.agent === "antigravity" ? startAntigravityDriver(driverOptions, { fetchQuota: this.deps.fetchAntigravityQuota, answers: this.deps.antigravityAnswers })
      : request.agent === "custom" ? startGenericAcpDriver(driverOptions, {
          name: launch.acpName ?? request.customAgentId ?? "Custom ACP",
          logPrefix: request.customAgentId ?? "acp",
          customAgentId: request.customAgentId,
          mcpServers: launch.acpMcpServers,
        })
      : startClaudeDriver(driverOptions);
    // A synchronous spawn failure may already have ended this generation.
    if (!ownsSession()) return;
    session.driver = driver;
    for (const q of stampedAfterTurn) {
      driver.restoreAsyncQuestion?.(q);
    }
    session.live = true;
    session.turnTold = null;
    session.ended = undefined;
    this.deps.onRuntime?.(request.terminalId, true);
    this.tellTurn(request.terminalId, session);
    // What failed before is behind it: the card goes until something fails again.
    if (session.control.failure || session.control.problem) this.record(request.terminalId, { kind: "started", at: (this.deps.now?.() ?? new Date()).toISOString() });
    this.cancelRetry(request.terminalId, session, "restarted");
    const fallback = this.fallbackFor(session);
    if (fallback !== session.control.fallbackModel) this.record(request.terminalId, { kind: "fallback_model", model: fallback });
    const remembered = keptMode(this.deps.modes?.get(request.agent));
    const caps = agentCapabilities(request.agent);
    const startMode = chatMode(this.deps.modes?.getChat?.(request.terminalId)) ??
      (request.fullAccess !== undefined && caps?.stickyFullAccess
        ? (request.fullAccess
            ? "full-access"
            : caps.protocol === "codex-app-server"
              ? caps.defaultSafeMode
              : remembered === "full-access"
                ? caps.defaultSafeMode
                : remembered)
        : remembered);
    const chosen = {
      ...(launch.initialModel ? { model: launch.initialModel } : {}),
      ...(startMode ? { mode: startMode } : {}),
      ...session.chosen,
    };
    if (Object.keys(chosen).length > 0) driver.configure(chosen);
    this.showQueue(request.terminalId);
    this.releaseUrgent(request.terminalId, session);
    this.releaseSoon(request.terminalId);
  }

  private persistPipePointer(terminalId: string, session: ChatSession): void {
    if (!this.deps.pipePointers || !session.pipeProcess || !session.instanceId) return;
    const pointer: PipeChatPointer = {
      terminalId,
      instanceId: session.instanceId,
      lastSeq: session.lastSeq,
      agent: session.agent,
      cwd: session.cwd,
      sessionId: session.sessionId,
      ...(session.profileId ? { profileId: session.profileId } : {}),
      ...(session.customAgentId ? { customAgentId: session.customAgentId } : {}),
      ...(session.accountId ? { accountId: session.accountId } : {}),
      ...(session.fullAccess !== undefined ? { fullAccess: session.fullAccess } : {}),
      inTurn: session.control.running,
      updatedAt: this.nowIso(),
    };
    this.deps.pipePointers.set(pointer);
  }

  private markSessionTruncated(terminalId: string, session: ChatSession): void {
    if (session.truncated) return;
    session.truncated = true;
    this.record(terminalId, {
      kind: "notice",
      id: `daemon-truncated-${session.instanceId}`,
      text: "Daemon output buffer overflowed while Feynest was detached. Review recent output before approving any action.",
      tone: "warn",
    });
  }

  /**
   * Detaches all pipe-hosted daemon chats cleanly on app shutdown WITHOUT killing
   * their running agent processes, persisting minimal reattach pointers and flushing
   * the durable approval ledger atomically. Invalidates in-flight launches (B4).
   * Non-pipe sessions stop normally.
   */
  detachForShutdown(): { detached: number; stopped: number } {
    let detached = 0;
    let stopped = 0;
    for (const [terminalId, session] of [...this.sessions.entries()]) {
      if (session.pipeProcess && session.driver) {
        this.persistPipePointer(terminalId, session);
        const driver = session.driver;
        const pipeProc = session.pipeProcess;
        this.cancelRetry(terminalId, session, "chat stopped");
        session.generation = null;
        session.driver = null;
        session.pipeProcess = undefined;
        session.live = false;
        this.starting.delete(terminalId);
        if (driver.detach) driver.detach();
        else pipeProc.detach();
        detached += 1;
      } else if (session.driver) {
        this.stop(terminalId, "restart");
        stopped += 1;
      } else {
        // B4: Invalidate any in-flight `start()` / `prepare()` launch where driver === null.
        const pipeProc = session.pipeProcess;
        session.generation = null;
        session.pipeProcess = undefined;
        this.starting.delete(terminalId);
        pipeProc?.detach();
      }
    }
    this.starting.clear();
    this.deps.pipePointers?.flushSync();
    this.approvalLedger.flushSync();
    return { detached, stopped };
  }

  /**
   * Reattaches live pipe-hosted chats from persisted pointers using atomic `afterSeq`
   * cursor replay (zero duplicates, zero lost lines, zero `\x1bc`), rehydrating any
   * pre-quit pending approvals so they remain answerable after reopen (B4).
   * Gated behind `pipeChats` flag (default `false`).
   */
  async reattachPipeSessions(): Promise<ReattachPipeSessionsResult> {
    const result: ReattachPipeSessionsResult = {
      reattached: [],
      exited: [],
      truncated: [],
      missing: [],
    };
    if (!this.isPipeChatsEnabled() || !this.deps.workerDaemon || !this.deps.pipePointers) {
      return result;
    }
    const daemon = this.deps.workerDaemon;
    const pointers = this.deps.pipePointers.list();

    for (const pointer of pointers) {
      // B4: Guard per-terminalId attach with `this.starting` so concurrent reattach/start never double-attach.
      if (this.isRunning(pointer.terminalId) || this.starting.has(pointer.terminalId)) continue;
      const attachTask = this.reattachSinglePointer(daemon, pointer, result).finally(() => {
        if (this.starting.get(pointer.terminalId) === attachTask) {
          this.starting.delete(pointer.terminalId);
        }
      });
      this.starting.set(pointer.terminalId, attachTask);
      await attachTask;
    }

    return result;
  }

  private async reattachSinglePointer(
    daemon: DaemonPipeClient,
    pointer: PipeChatPointer,
    result: ReattachPipeSessionsResult,
  ): Promise<void> {
    let attached: Awaited<ReturnType<typeof DaemonPipeProcess.attach>>;
    try {
      attached = await DaemonPipeProcess.attach(daemon, {
        terminalId: pointer.terminalId,
        instanceId: pointer.instanceId,
        afterSeq: pointer.lastSeq,
        takeControl: true,
        onSeqAdvance: (instanceId, lastSeq) => {
          const cur = this.sessions.get(pointer.terminalId);
          if (!cur || cur.instanceId !== instanceId) return;
          cur.lastSeq = Math.max(cur.lastSeq, lastSeq);
          this.deps.pipePointers?.updateSeq(pointer.terminalId, instanceId, cur.lastSeq);
        },
        onTruncated: () => {
          const cur = this.sessions.get(pointer.terminalId);
          if (cur) this.markSessionTruncated(pointer.terminalId, cur);
        },
        log: this.deps.log,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.deps.log?.(`[chat] pipe reattach failed for ${pointer.terminalId} (${pointer.instanceId}): ${msg}`);
      // Quick Hardening: Only delete pointer & cancel asks on definitive missing/mismatched instance,
      // NOT transient daemon socket or timeout errors.
      const isDefinitiveMissing = /session_not_found|instance_mismatch/i.test(msg);
      if (isDefinitiveMissing) {
        this.approvalLedger.cancelAllForInstance(pointer.instanceId, "cancelled", "system");
        this.deps.pipePointers?.delete(pointer.terminalId);
      }
      result.missing.push(pointer.terminalId);
      return;
    }

    const existing = this.sessions.get(pointer.terminalId);
    const session: ChatSession = existing ?? {
      agent: pointer.agent,
      profileId: pointer.profileId,
      customAgentId: pointer.customAgentId,
      accountId: pointer.accountId,
      fullAccess: pointer.fullAccess,
      driver: null,
      instanceId: attached.info.instanceId,
      lastSeq: pointer.lastSeq,
      events: [],
      cachedTranscript: null,
      lastAccessAt: ++this.accessTick,
      control: EMPTY_TRANSCRIPT,
      run: 0,
      askLedger: new Map(),
      urgent: new Set(),
      fromPerson: new Set(),
      sessionId: pointer.sessionId,
      cwd: pointer.cwd,
      jobs: this.restoredJobs(pointer.terminalId),
      generation: null,
    };
    session.run += 1;
    session.agent = pointer.agent;
    session.cwd = pointer.cwd;
    session.sessionId = pointer.sessionId;
    session.instanceId = attached.info.instanceId;
    session.lastSeq = Math.max(pointer.lastSeq, attached.process.lastSeq);
    session.pipeProcess = attached.process;
    session.truncated = false;
    if (pointer.inTurn) {
      session.control = { ...session.control, running: true };
    }
    this.touchSession(session);
    this.sessions.set(pointer.terminalId, session);

    const generation = Symbol(`reattach:${pointer.terminalId}`);
    session.generation = generation;
    const ownsSession = () => this.sessions.get(pointer.terminalId) === session && session.generation === generation;

    const driverOptions = {
      command: chatAgentCommand(pointer.agent),
      bridgeArgs: [] as string[],
      cwd: pointer.cwd,
      env: {},
      sessionId: pointer.sessionId,
      spawn: () => attached.process.asChildProcess(),
      isWindowOpen: () => this.isWindowOpen(),
      reattached: true,
      initialInTurn: pointer.inTurn === true,
      emit: (event: ChatEvent) => {
        if (ownsSession()) this.record(pointer.terminalId, event);
      },
      log: this.deps.log,
    };

    const driver =
      pointer.agent === "codex"
        ? startCodexDriver(driverOptions)
        : pointer.agent === "opencode"
          ? startOpenCodeDriver(driverOptions)
          : pointer.agent === "antigravity"
            ? startAntigravityDriver(driverOptions, {
                fetchQuota: this.deps.fetchAntigravityQuota,
                answers: this.deps.antigravityAnswers,
              })
            : pointer.agent === "custom"
              ? startGenericAcpDriver(driverOptions, {
                  name: pointer.customAgentId ?? "Custom ACP",
                  logPrefix: pointer.customAgentId ?? "acp",
                  customAgentId: pointer.customAgentId,
                })
              : startClaudeDriver(driverOptions);

    session.driver = driver;
    if (attached.process.truncated) {
      // Fail closed on pre-detach pending asks when daemon ring overflowed while detached.
      this.approvalLedger.cancelAllForInstance(attached.info.instanceId, "cancelled", "system");
      this.markSessionTruncated(pointer.terminalId, session);
      result.truncated.push(pointer.terminalId);
    } else if (attached.alive) {
      // B4: Rehydrate pre-quit pending approvals from durable ledger into driver + session.control + askLedger!
      const preDetachPending = this.approvalLedger
        .listPending(pointer.terminalId)
        .filter((rec) => rec.instanceId === attached.info.instanceId && rec.kind === "approval");
      for (const rec of preDetachPending) {
        const lkey = this.ledgerKey(session, rec.requestId);
        if (session.askLedger.has(lkey)) continue;
        driver.restorePendingApproval?.({
          requestId: rec.requestId,
          toolName: rec.toolName,
          rpcMeta: rec.rpcMeta,
        });
        const stamp: AskStamp = {
          key: `${pointer.terminalId}:${session.run}:${rec.requestId}`,
          at: rec.openedAt,
        };
        session.askLedger.set(lkey, {
          state: "open",
          kind: "approval",
          stamp,
          askId: rec.askId,
          instanceId: rec.instanceId,
          actionHash: rec.actionHash,
        });
        const hydratedInput = rec.displaySummary ? { summary: rec.displaySummary } : {};
        const askEvent: ChatEvent = {
          kind: "approval_request",
          requestId: rec.requestId,
          toolName: rec.toolName,
          input: hydratedInput,
          ...(rec.rpcMeta?.toolCallId ? { toolCallId: rec.rpcMeta.toolCallId } : {}),
          ask: stamp,
        };
        session.control = reduceControl(session.control, askEvent);
        appendEvent(session.events, askEvent);
        session.cachedTranscript = null;
        this.deps.onEvent(pointer.terminalId, askEvent);
        this.deps.onPendingApproval?.({
          terminalId: pointer.terminalId,
          askId: rec.askId,
          instanceId: rec.instanceId,
          requestId: rec.requestId,
          actionHash: rec.actionHash,
          kind: "approval",
          agent: session.agent,
          toolName: rec.toolName,
          input: hydratedInput,
          windowOpen: this.isWindowOpen(),
        });
      }
    }

    if (attached.alive) {
      session.live = true;
      session.turnTold = null;
      this.deps.onRuntime?.(pointer.terminalId, true);
      this.persistPipePointer(pointer.terminalId, session);
      result.reattached.push(pointer.terminalId);
    } else {
      this.deps.pipePointers?.delete(pointer.terminalId);
      void daemon.clearExited?.(pointer.terminalId, attached.info.instanceId).catch(() => {});
      result.exited.push(pointer.terminalId);
    }
  }

  private ledgerKey(session: ChatSession, requestId: string): string {
    return `${session.run}:${requestId}`;
  }

  private settleOpenLedger(session: ChatSession, predicate: (entry: AskLedgerEntry) => boolean, outcome: AskOutcome): AskLedgerEntry[] {
    const settled: AskLedgerEntry[] = [];
    const prefix = `${session.run}:`;
    for (const [key, entry] of session.askLedger) {
      if (!key.startsWith(prefix) || entry.state !== "open") continue;
      if (!predicate(entry)) continue;
      entry.state = "settled";
      entry.outcome = outcome;
      this.approvalLedger.cancel(
        entry.askId,
        outcome === "expired" ? "expired" : outcome === "answered" ? "answered" : outcome === "skipped" ? "skipped" : "cancelled",
        "system",
      );
      settled.push(entry);
    }
    return settled;
  }

  private record(terminalId: string, event: ChatEvent, disconnectReason: "agent" | "restart" = "agent"): void {
    const session = this.sessions.get(terminalId);
    if (!session) return;
    this.touchSession(session);
    if (event.kind === "message_returned") {
      this.takeBack(terminalId, session, event.id);
      return;
    }
    if (event.kind === "session" && session.sessionId && event.sessionId !== session.sessionId) {
      this.subagentTraces.forget(terminalId);
      session.control = { ...session.control, subagentRuns: {} };
    }
    if (event.kind === "subagent_run") {
      const { source, trace, ...publicEvent } = event;
      const patch = { ...event.patch, chatId: terminalId, processGeneration: session.instanceId };
      const next = reduceChat(session.control, { ...publicEvent, patch });
      const context = session.sessionId ? this.deps.subagentTraceContext?.(session.agent, session.sessionId, session.profileId, session.accountId) : undefined;
      this.subagentTraces.record(terminalId, next.subagentRuns[patch.id], trace, source, context);
      event = { ...publicEvent, patch };
    }
    // Compute canonical actionHash BEFORE boundChatEvent may truncate oversized display input.
    const rawActionHash =
      event.kind === "approval_request"
        ? computeActionHash({ kind: "approval", toolName: event.toolName, input: event.input })
        : event.kind === "question_request"
          ? computeActionHash({ kind: "question", toolName: "question", input: event.questions })
          : undefined;
    const rawApprovalInput =
      event.kind === "approval_request"
        ? event.input
        : event.kind === "question_request"
          ? event.questions
          : undefined;
    if (event.kind === "history") event = { ...event, events: boundedHistory(event.events.map(asSaid)) };
    else event = boundChatEvent(event);
    const cloud = this.deps.cloudRegistry?.get(terminalId);
    if (cloud?.location.kind === "vendor_cloud") {
      if (event.kind === "session") this.deps.cloudRegistry?.update(terminalId, { cloudSessionId: event.sessionId });
      if (event.kind === "exited") this.deps.cloudRegistry?.update(terminalId, {
        observation: { attachment: "detached", certainty: "last_known", ...(event.error ? { remoteState: "unknown", reason: event.error } : {}) },
      });
    }
    // Ask ledger gate (in-memory + durable disk CAS ledger): runs BEFORE reducing,
    // recording, or broadcasting so a settled request can never reopen or leak to any surface.
    let pendingNotifyPayload:
      | {
          askId: string;
          requestId: string;
          actionHash: string;
          kind: "approval" | "question";
          toolName: string;
          input: unknown;
        }
      | null = null;
    let bulkSettledAsks: AskLedgerEntry[] = [];
    if (event.kind === "question_request" || event.kind === "approval_request") {
      const lkey = this.ledgerKey(session, event.requestId);
      const existing = session.askLedger.get(lkey);
      if (existing?.state === "settled") {
        this.deps.log?.(`[chat] dropped reopened ${event.kind} ${event.requestId} on ${terminalId} (already ${existing.outcome ?? "settled"})`);
        return;
      }
      const askKind = event.kind === "question_request" ? "question" : "approval";
      const toolName = event.kind === "approval_request" ? event.toolName : "question";
      const actionHash =
        rawActionHash ?? computeActionHash({ kind: askKind, toolName, input: rawApprovalInput });
      const rpcMeta =
        event.kind === "approval_request"
          ? (() => {
              const meta = session.driver?.getPendingApprovalRpcMeta?.(event.requestId) ?? undefined;
              if (!meta) return undefined;
              return event.toolCallId ? { ...meta, toolCallId: event.toolCallId } : meta;
            })()
          : undefined;
      const displaySummary =
        event.kind === "approval_request" ? approvalWhat(event.toolName, rawApprovalInput) : undefined;
      const durableRes = this.approvalLedger.recordPending({
        terminalId,
        instanceId: session.instanceId,
        requestId: event.requestId,
        kind: askKind,
        toolName,
        input: rawApprovalInput,
        ...(displaySummary ? { displaySummary } : {}),
        ...(rpcMeta ? { rpcMeta } : {}),
        actionHash,
        windowStateAtRequest: this.isWindowOpen() ? "window_open" : "window_closed",
        openedAt: event.ask?.at ?? this.nowIso(),
        ...(event.kind === "question_request" && event.afterTurn ? { afterTurn: true } : {}),
      });
      if (durableRes.status === "already_settled") {
        this.deps.log?.(
          `[chat] dropped replayed settled ${event.kind} ${durableRes.record.askId} on ${terminalId} (durable ledger: ${durableRes.record.outcome ?? "settled"})`,
        );
        return;
      }
      if (existing?.state === "open") {
        // Allow an open question to upgrade to afterTurn (e.g. agy form fallback), keeping its stamp and draft key.
        if (event.kind === "question_request" && existing.kind === "question" && event.afterTurn && !existing.afterTurn) {
          existing.afterTurn = true;
          event = { ...event, ask: existing.stamp };
        } else {
          return;
        }
      } else {
        const stamp: AskStamp = event.ask ?? {
          key: `${terminalId}:${session.run}:${event.requestId}`,
          at: (this.deps.now?.() ?? new Date()).toISOString(),
        };
        session.askLedger.set(lkey, {
          state: "open",
          kind: askKind,
          stamp,
          askId: durableRes.record.askId,
          instanceId: session.instanceId,
          actionHash: durableRes.record.actionHash,
          ...(event.kind === "question_request" && event.afterTurn ? { afterTurn: true } : {}),
          ...(toolName === "ExitPlanMode" ? { plan: planWords(rawApprovalInput) } : {}),
        });
        event = { ...event, ask: stamp };
        pendingNotifyPayload = {
          askId: durableRes.record.askId,
          requestId: event.requestId,
          actionHash: durableRes.record.actionHash,
          kind: askKind,
          toolName,
          input: rawApprovalInput,
        };
      }
    } else if (event.kind === "question_settled" || event.kind === "approval_settled") {
      const lkey = this.ledgerKey(session, event.requestId);
      const existing = session.askLedger.get(lkey);
      const outcome: AskOutcome = event.outcome ?? "answered";
      if (existing) {
        if (existing.state === "settled") return;
        existing.state = "settled";
        existing.outcome = outcome;
        this.approvalLedger.cancel(
          existing.askId,
          outcome === "expired" ? "expired" : outcome === "skipped" ? "skipped" : outcome === "answered" ? "answered" : "cancelled",
          "agent",
        );
        // Codex settles all server requests (including questions) via approval_settled:
        // normalize to question_settled when the open ask was a question.
        if (existing.kind === "question" && event.kind === "approval_settled") {
          event = { kind: "question_settled", requestId: event.requestId, outcome };
        } else {
          event = { ...event, outcome };
        }
      }
    } else if (event.kind === "user_message" && !event.answersAsk) {
      bulkSettledAsks = this.settleOpenLedger(session, (e) => e.kind === "question" && !!e.afterTurn, "answered");
    }
    const previousJobs = session.jobs;
    if (event.kind === "turn_ended" && session.requestedCompaction) {
      event = { ...event, housekeeping: true };
      session.requestedCompaction = false;
    }
    if (event.kind === "compaction" && (event.compaction.status === "failed" || event.compaction.status === "interrupted")) session.autoCompactFailed = true;
    if (event.kind === "compacted") {
      session.autoCompactFailed = false;
      session.lastCompactionAt = (this.deps.now?.() ?? new Date()).getTime();
      session.awaitingPostCompactionContext = true;
      const summary = this.deps.getCompactionRehydration?.(terminalId)?.trim();
      if (summary) session.pendingRehydrationNote = summary;
    }
    if (event.kind === "context" && session.awaitingPostCompactionContext) {
      session.postCompactionContext = event.used;
      session.awaitingPostCompactionContext = false;
    }
    if (event.kind === "turn_ended" || event.kind === "exited") {
      const view = session.control;
      const status = event.kind === "exited" || event.outcome === "interrupted" ? "interrupted" : "failed";
      if (view.compaction?.status === "running") this.holdingTurn(session, () => this.record(terminalId, { kind: "compaction", compaction: { status, error: "The agent ended without confirming compaction." } }));
    }
    if (event.kind === "session") {
      session.sessionId = event.sessionId;
      this.persistPipePointer(terminalId, session);
    }
    if (event.kind === "exited") {
      bulkSettledAsks = [...bulkSettledAsks, ...this.settleOpenLedger(session, () => true, "cancelled")];
      this.approvalLedger.cancelAllForInstance(session.instanceId, "cancelled", "system");
      if (session.pipeProcess) {
        const exitedInstanceId = session.instanceId;
        session.pipeProcess = undefined;
        this.deps.pipePointers?.delete(terminalId);
        void this.deps.workerDaemon?.clearExited?.(terminalId, exitedInstanceId).catch(() => {});
      }
      if (session.retry?.timer) clearTimeout(session.retry.timer);
      session.retry = undefined;
      session.driver = null;
      session.requestedCompaction = false;
      session.awaitingHistory = false;
      session.preHistoryUserMessages = undefined;
      session.generation = null;
      session.jobs = cutOffAll(session.jobs, (this.deps.now?.() ?? new Date()).toISOString(), disconnectReason);
    }
    if (event.kind === "job") session.jobs = patchJob(session.jobs, event.job, event.at);
    if (event.kind === "jobs_running") session.jobs = settleRunning(session.jobs, event.ids, event.at);
    if (session.jobs !== previousJobs) {
      this.deps.jobState?.set(terminalId, session.jobs.map((job) => ({ ...job })));
      const turn = turnNow(session);
      if (turn) this.deps.onTurn?.(terminalId, turn);
    }
    if (event.kind === "rate_limit") this.deps.limits?.set(chatLimitScope(session.agent, session.profileId, session.customAgentId, session.accountId), event);
    if (event.kind === "history") {
      const pendingBeforeHistory = session.preHistoryUserMessages ?? [];
      session.awaitingHistory = false;
      session.preHistoryUserMessages = undefined;
      // If OpenCode's ACP session/load returned an empty replay for an existing
      // session, fall back once to loading its messages from opencode.db so the
      // user never sees a blanked-out conversation.
      if (
        event.events.length === 0 &&
        session.agent === "opencode" &&
        session.sessionId &&
        this.deps.loadHistory
      ) {
        const expectedGen = session.generation;
        const sid = session.sessionId;
        void this.deps
          .loadHistory("opencode", sid, session.profileId, session.accountId)
          .then((fallback) => {
            if (!fallback || fallback.length === 0) return;
            const current = this.sessions.get(terminalId);
            if (!current || current !== session || current.generation !== expectedGen) return;
            if (current.events.some((e) => e.kind === "user_message" || e.kind === "text_delta")) return;
            this.record(terminalId, { kind: "history", events: fallback });
          })
          .catch((error) => {
            this.deps.log?.(`[chat] opencode fallback history for ${terminalId} unreadable: ${error instanceof Error ? error.message : String(error)}`);
          });
      }
      // Replaces the conversation held; what the agent said about itself stays.
      const incoming = new Set(event.events.map((e) => e.kind));
      session.events = boundedHistory([...event.events, ...session.events.filter((e) => KEPT_ACROSS_HISTORY.has(e.kind) && !(incoming.has(e.kind) && (e.kind === "context" || e.kind === "context_controls")))]);
      session.cachedTranscript = null;
      // What was said before is over, however the record of it ends: the same
      // as the chat shows it (reduceChat's "history").
      session.control = { ...session.events.reduce(reduceControl, EMPTY_TRANSCRIPT), running: false, approvals: [] };
      const nowIso = (this.deps.now?.() ?? new Date()).toISOString();
      if (session.control.questions.length > 0) {
        session.control = {
          ...session.control,
          questions: session.control.questions.map((q) => {
            const stamp: AskStamp = q.ask ?? { key: `${terminalId}:${session.run}:${q.requestId}`, at: nowIso };
            const actionHash = computeActionHash({ kind: "question", toolName: "question", input: q.questions });
            const askId = makeAskId(session.instanceId, q.requestId);
            this.approvalLedger.recordPending({
              terminalId,
              instanceId: session.instanceId,
              requestId: q.requestId,
              kind: "question",
              toolName: "question",
              input: q.questions,
              actionHash,
              windowStateAtRequest: this.isWindowOpen() ? "window_open" : "window_closed",
              openedAt: stamp.at,
              ...(q.afterTurn ? { afterTurn: true } : {}),
            });
            session.askLedger.set(this.ledgerKey(session, q.requestId), {
              state: "open",
              kind: "question",
              stamp,
              askId,
              instanceId: session.instanceId,
              actionHash,
              afterTurn: q.afterTurn,
            });
            session.driver?.restoreAsyncQuestion?.(q);
            return { ...q, ask: stamp };
          }),
        };
      }
      this.enforceGlobalMemoryCap(terminalId);
      this.deps.onEvent(terminalId, { ...event, events: [...session.events] });
      if (pendingBeforeHistory.length > 0) {
        const replayedIds = new Set(
          event.events.filter((e): e is Extract<ChatEvent, { kind: "user_message" }> => e.kind === "user_message").map((e) => e.id),
        );
        let reapplied = false;
        for (const msg of pendingBeforeHistory) {
          if (replayedIds.has(msg.id)) continue;
          session.control = reduceControl(session.control, msg);
          appendEvent(session.events, msg);
          session.cachedTranscript = null;
          this.deps.onEvent(terminalId, msg);
          reapplied = true;
        }
        if (reapplied) {
          this.enforceGlobalMemoryCap(terminalId);
          this.tellTurn(terminalId, session);
        }
      }
      this.settleWithHistory(terminalId, session);
      this.showQueue(terminalId);
      this.releaseSoon(terminalId);
      return;
    }
    if (session.awaitingHistory && event.kind === "user_message") {
      (session.preHistoryUserMessages ??= []).push(event);
    }
    if (event.kind === "user_message" && !session.control.running) session.turnStarter = event.id;
    const cutOff = session.control.running;
    event = this.watchTurn(terminalId, session, event);
    if (event.kind === "turn_ended" && !event.housekeeping) {
      const succeeded = event.outcome === "success";
      const dropOutcome: AskOutcome = succeeded ? "expired" : "cancelled";
      bulkSettledAsks = [
        ...bulkSettledAsks,
        ...this.settleOpenLedger(
          session,
          (e) => e.kind === "approval" || !e.afterTurn || !succeeded,
          dropOutcome,
        ),
      ];
      session.ended = endedAs(event);
    }
    else if (event.kind === "exited" && session.turnTold && session.turnTold.state !== "ended") {
      session.ended = session.stopping ? { state: "ended", outcome: "aborted" } : { state: "ended", outcome: "error", error: event.error ?? event.failure?.raw ?? "The agent stopped unexpectedly." };
    }
    session.control = reduceControl(session.control, event);
    appendEvent(session.events, event);
    session.cachedTranscript = null;
    this.enforceGlobalMemoryCap(terminalId);
    this.deps.onEvent(terminalId, boundChatEvent(event));
    if (pendingNotifyPayload) {
      this.deps.onPendingApproval?.({
        terminalId,
        askId: pendingNotifyPayload.askId,
        instanceId: session.instanceId,
        requestId: pendingNotifyPayload.requestId,
        actionHash: pendingNotifyPayload.actionHash,
        kind: pendingNotifyPayload.kind,
        agent: session.agent,
        toolName: pendingNotifyPayload.toolName,
        input: pendingNotifyPayload.input,
        windowOpen: this.isWindowOpen(),
      });
    } else if (event.kind === "approval_settled" || event.kind === "question_settled") {
      this.deps.onAskSettled?.({
        terminalId,
        askId: makeAskId(session.instanceId, event.requestId),
        remainingOpenCount: session.control.approvals.length + session.control.questions.length,
      });
    } else if (bulkSettledAsks.length > 0) {
      // B6: Notify badge/tray listeners whenever turn_ended or exited clears open asks.
      const remainingOpenCount = session.control.approvals.length + session.control.questions.length;
      for (const settled of bulkSettledAsks) {
        this.deps.onAskSettled?.({
          terminalId,
          askId: settled.askId,
          remainingOpenCount,
        });
      }
    }
    if (event.kind === "capabilities") {
      this.dropStaleModel(terminalId, session, event.models);
      if (cloud?.location.kind !== "vendor_cloud") {
        this.deps.capabilities?.record(capabilityKeyFor(session.agent, session.customAgentId), event.models, event.modes);
      }
    }
    if ((event.kind === "turn_ended" || event.kind === "exited") && event.failure?.kind === "model_unavailable" && session.chosen?.model) {
      // Started again, it shouldn't ask for the same missing model.
      this.deps.log?.(`[chat] ${terminalId} (${session.agent}) model ${session.chosen.model} unavailable; dropped from what the chat picked`);
      const { model: _dropped, ...rest } = session.chosen;
      session.chosen = rest;
    }
    if (event.kind === "turn_ended" && !event.housekeeping) {
      const failed = event;
      if (event.outcome === "error") this.holdingTurn(session, () => this.recover(terminalId, session, failed));
      // Through, or stopped by the person: no more tries for it.
      else session.retry = undefined;
    }
    if (event.kind === "exited" && session.retry) {
      // Nobody left to send it to again: it failed.
      if (session.retry.timer) clearTimeout(session.retry.timer);
      session.retry = undefined;
    }
    this.settleHanded(terminalId, session, event, cutOff);
    // Before what was held goes: that starts the next turn.
    this.tellTurn(terminalId, session);
    if (event.kind === "exited" && session.live) {
      session.live = false;
      this.deps.onRuntime?.(terminalId, false);
    }
    this.releaseUrgent(terminalId, session);
    // Ahead of the compaction below, which waits for a chat with nothing to do.
    this.releaseSoon(terminalId);
    if (event.kind === "turn_ended" && event.outcome === "success") {
      // Let native queues and the renderer's queued messages settle first. Recheck
      // generation and activity when executing, never interrupt a newly started turn.
      const generation = session.generation;
      setTimeout(() => {
        if (!generation || this.sessions.get(terminalId) !== session || session.generation !== generation || session.autoCompactFailed || this.nextToGo(terminalId)) return;
        const view = session.control;
        if (view.contextPolicy.mode !== "auto" || view.contextStale || !view.context || !Number.isFinite(view.context.used) || view.context.used < view.contextPolicy.threshold || view.limit?.status === "limited") return;
        const now = (this.deps.now?.() ?? new Date()).getTime();
        if (session.lastCompactionAt !== undefined && now - session.lastCompactionAt < 5 * 60_000) return;
        if (session.postCompactionContext !== undefined && view.context.used - session.postCompactionContext < 50_000) return;
        this.compact(terminalId);
      }, 0);
    }
  }

  /** Runs a change made of several records; its turn is told when the whole of it is done. */
  private holdingTurn(session: ChatSession, change: () => void): void {
    session.turnHold = (session.turnHold ?? 0) + 1;
    try {
      change();
    } finally {
      session.turnHold -= 1;
    }
  }

  /** Tells `onTurn` where the turn is, if that changed. */
  private tellTurn(terminalId: string, session: ChatSession): void {
    if (!session.live || session.turnHold) return;
    const turn = turnNow(session);
    if (!turn || sameTurn(session.turnTold, turn)) return;
    session.turnTold = turn;
    this.deps.onTurn?.(terminalId, turn);
  }

  /** A turn failed and its message goes again shortly: sent now, another message starts the next turn. */
  waitingToRetry(terminalId: string): boolean {
    const session = this.sessions.get(terminalId);
    return !!session?.retry?.timer && !session.control.running;
  }

  private contextPolicyFor(terminalId: string): ContextPolicy {
    return this.deps.modes?.getContext?.(terminalId) ?? this.deps.defaultContext?.(terminalId) ?? DEFAULT_CONTEXT_POLICY;
  }

  /** The manager role moved: a chat with no setting of its own takes its new default. */
  refreshContextPolicy(terminalId: string): void {
    const session = this.sessions.get(terminalId);
    if (!session) return;
    const policy = this.contextPolicyFor(terminalId), current = session.control.contextPolicy;
    if (current.mode !== policy.mode || current.threshold !== policy.threshold) this.record(terminalId, { kind: "context_policy", policy });
  }

  configureContext(terminalId: string, raw: unknown): { ok: boolean; reason?: string } {
    const policy = contextPolicy(raw);
    if (!policy || !this.sessions.has(terminalId)) return { ok: false, reason: "Invalid chat context settings." };
    try { this.deps.modes?.setContext?.(terminalId, policy); }
    catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
    this.record(terminalId, { kind: "context_policy", policy });
    return { ok: true };
  }

  /** A native compaction is an operation on this session, never arbitrary command text. */
  compact(terminalId: string): { ok: boolean; reason?: string } {
    const session = this.sessions.get(terminalId);
    if (!session?.driver?.compact) return { ok: false, reason: "This chat is not ready for compaction." };
    const view = session.control;
    if (!view.contextControls?.compact) return { ok: false, reason: "This agent has not advertised native compaction." };
    if (view.running || view.approvals.length || view.questions.length || session.jobs.some((j) => j.state === "running")) return { ok: false, reason: "Wait for this chat's turn, questions and background jobs to finish." };
    session.requestedCompaction = true;
    this.record(terminalId, { kind: "compaction", compaction: { status: "running" } });
    session.driver.compact();
    return { ok: true };
  }

  /** True while it compacts: what's sent now waits until compaction ends. */
  compacting(terminalId: string): boolean {
    return this.sessions.get(terminalId)?.control.compaction?.status === "running";
  }

  /** An event about messages rather than from the agent: kept and told, and it changes no turn. */
  private tell(terminalId: string, event: Extract<ChatEvent, { kind: "queue" | "message_returned" | "reaction" }>): void {
    const session = this.sessions.get(terminalId);
    if (session && event.kind !== "queue") {
      appendEvent(session.events, event);
      session.cachedTranscript = null;
      this.enforceGlobalMemoryCap(terminalId);
    }
    this.deps.onEvent(terminalId, event);
  }

  /** Saves the outbox and tells the queue, if what the person sees of it changed. */
  private showQueue(terminalId: string): boolean {
    const saved = this.outbox.save(terminalId);
    const queue = this.outbox.shown(terminalId);
    const now = JSON.stringify(queue);
    if (now !== (this.queueTold.get(terminalId) ?? JSON.stringify(EMPTY_TRANSCRIPT.queue))) {
      this.queueTold.set(terminalId, now);
      this.tell(terminalId, { kind: "queue", queue });
    }
    return saved;
  }

  /** One the driver still held when the turn was stopped: the agent never saw it, so it waits again. */
  private takeBack(terminalId: string, session: ChatSession, id: string): void {
    const box = this.outbox.of(terminalId);
    const shown = session.events.find((e): e is Extract<ChatEvent, { kind: "user_message" }> => e.kind === "user_message" && e.id === id);
    // One the driver sent itself (a note on a plan) is only in the conversation.
    const item: OutboxItem | undefined = box.handed.find((i) => i.id === id) ??
      (shown && { id, text: shown.text, at: shown.at, when: "next", ...(shown.attachments ? { attachments: shown.attachments } : {}) });
    if (!item) return;
    box.handed = box.handed.filter((i) => i !== item);
    const { before: _before, ...waiting } = item;
    // Stopped while the chat was waking: whoever sent it is told (onPreHistoryInterrupted), and it isn't theirs to resend.
    if (!(item.host && session.awaitingHistory)) this.outbox.putBack(terminalId, waiting);
    if (session.urgent.size === 0) box.paused ??= "stopped";
    session.preHistoryUserMessages = session.preHistoryUserMessages?.filter((m) => m.id !== id);
    const idle = session.turnStarter === id && session.control.running;
    if (idle) {
      session.control = { ...session.control, running: false };
      session.turnWatch = undefined;
      session.turnStarter = undefined;
      session.lastPrompt = undefined;
      session.ended = { state: "ended", outcome: "aborted" };
    }
    this.showQueue(terminalId);
    this.tell(terminalId, { kind: "message_returned", id, ...(idle ? { idle } : {}) });
    this.tellTurn(terminalId, session);
  }

  /**
   * Follows what was handed over until something shows the agent read it: the
   * turn it began does something, or the turn it steered ends. When the agent
   * goes away first, it is back in the queue for the person to decide on.
   */
  private settleHanded(terminalId: string, session: ChatSession, event: ChatEvent, cutOff: boolean): void {
    const box = this.outbox.of(terminalId);
    if (event.kind === "exited") {
      const lost = this.outbox.unconfirm(terminalId);
      session.turnStarter = undefined;
      // A crash or a failed start leaves the rest to the person; Feynest stopping it doesn't.
      if (box.items.length > 0 && !session.stopping && (event.error || cutOff)) box.paused ??= "failed";
      this.showQueue(terminalId);
      for (const item of lost) this.tell(terminalId, { kind: "message_returned", id: item.id });
      return;
    }
    if (event.kind === "turn_ended" && !event.housekeeping) {
      if (session.retry) return;
      const { paused: was } = box;
      if (event.outcome === "success") delete box.paused;
      else if (box.items.length > 0 && session.urgent.size === 0) box.paused = event.outcome === "interrupted" ? "stopped" : "failed";
      session.turnStarter = undefined;
      if (box.handed.length === 0 && box.paused === was) return;
      box.handed = [];
      this.showQueue(terminalId);
      return;
    }
    if (session.turnStarter && isTurnActivity(event) && box.handed.some((i) => i.id === session.turnStarter)) {
      box.handed = box.handed.filter((i) => i.id !== session.turnStarter);
      this.outbox.save(terminalId);
    }
  }

  /** A conversation read back: which unconfirmed messages it shows were read, and the reactions put on it. */
  private settleWithHistory(terminalId: string, session: ChatSession): void {
    this.outbox.settle(terminalId, saidIn(session.events));
    const kept = this.deps.reactions?.get(terminalId);
    if (!kept?.length) return;
    const { messages } = session.events.reduce(reduceChat, EMPTY_TRANSCRIPT);
    for (const reaction of kept) {
      const on = findAnchored(messages, reaction);
      if (on) this.tell(terminalId, { kind: "reaction", messageId: on.id, by: reaction.by, emoji: reaction.emoji });
    }
  }

  /** The agent is there and has nothing in hand. */
  private isFree(session: ChatSession | undefined): session is ChatSession & { driver: ChatDriver } {
    return !!session?.driver && !session.control.running && session.control.compaction?.status !== "running";
  }

  /** A turn runs that a message can steer. */
  private steers(session: ChatSession): session is ChatSession & { driver: ChatDriver } {
    return !!session.driver && session.control.running && !session.driver.oneAtATime && session.control.compaction?.status !== "running";
  }

  private asksMidTurn(session: ChatSession): boolean {
    return session.control.approvals.length > 0 || session.control.questions.some((q) => !q.afterTurn);
  }

  /** What was sent while it compacted or asked something, or sent now over a running turn, goes in order the moment it can. */
  private releaseUrgent(terminalId: string, session: ChatSession): void {
    if (session.urgent.size === 0) return;
    if (!this.isFree(session) && !(this.steers(session) && !this.asksMidTurn(session))) return;
    for (const item of this.outbox.of(terminalId).items) {
      if (!session.urgent.has(item.id) || item.held) continue;
      if (session.control.running && session.driver.oneAtATime) break;
      this.handOver(terminalId, session, item);
    }
  }

  /** The queued message that may go now; null when there's none, or something holds them. */
  private nextToGo(terminalId: string): OutboxItem | null {
    const session = this.sessions.get(terminalId);
    if (!this.isFree(session) || session.awaitingHistory) return null;
    const { limit, approvals, questions } = session.control;
    const box = this.outbox.of(terminalId);
    const now = (this.deps.now?.() ?? new Date()).getTime();
    const may = (paused: boolean) => mayRelease({
      running: false,
      asking: approvals.length > 0 || questions.length > 0,
      retrying: !!session.retry,
      limited: limit?.status === "limited" && !(limit.resetsAt && Date.parse(limit.resetsAt) <= now),
      paused,
      waitUntil: box.waitUntil ?? null,
      now,
    });
    // A failed turn leaves the person's messages to them; Feynest's own, which they don't see, go on.
    return box.items.find((i) => !i.held && may(box.paused === "stopped" || (!!box.paused && !i.host))) ?? null;
  }

  /** The next queued message, once the driver is done with the turn that just ended. */
  private releaseSoon(terminalId: string): void {
    if (this.releases.has(terminalId) || !this.outbox.of(terminalId).items.some((i) => !i.held)) return;
    this.releases.set(terminalId, setImmediate(() => {
      this.releases.delete(terminalId);
      this.releaseNext(terminalId);
    }));
  }

  private releaseNext(terminalId: string): void {
    this.awaitLimit(terminalId);
    // One that can't go (a file is gone) is set aside, and the next has its turn.
    for (let next = this.nextToGo(terminalId); next; next = this.nextToGo(terminalId)) {
      const box = this.outbox.of(terminalId);
      if (box.waitUntil) {
        delete box.waitUntil;
        delete box.paused;
      }
      if (this.handOver(terminalId, this.sessions.get(terminalId)!, next)) return;
    }
  }

  /** Wakes the queue when the wait for a usage limit is over. */
  private awaitLimit(terminalId: string): void {
    clearTimeout(this.waits.get(terminalId));
    this.waits.delete(terminalId);
    const until = this.outbox.of(terminalId).waitUntil;
    const ms = until ? Date.parse(until) - (this.deps.now?.() ?? new Date()).getTime() : 0;
    if (ms <= 0) return;
    const timer = setTimeout(() => this.releaseNext(terminalId), Math.min(ms + 1000, 2 ** 31 - 1));
    timer.unref?.();
    this.waits.set(terminalId, timer);
  }

  /** Gives a queued message to the agent; false when it can't go, and it stays in the queue saying so. */
  private handOver(terminalId: string, session: ChatSession, item: OutboxItem): boolean {
    session.urgent.delete(item.id);
    const isCompact = item.text.trim() === "/compact" && !item.attachments?.length;
    const gone = item.attachments?.some((a) => this.deps.fileExists?.(a.path) === false) ?? false;
    if (gone || (isCompact && session.control.running)) {
      item.held = "failed";
      this.showQueue(terminalId);
      return false;
    }
    if (isCompact) {
      this.outbox.take(terminalId, item.id);
      this.showQueue(terminalId);
      return this.compact(terminalId).ok;
    }
    this.deliver(terminalId, session, item);
    return true;
  }

  /** The message goes to the agent now, and is in the conversation. */
  private deliver(terminalId: string, session: ChatSession, item: OutboxItem): void {
    const driver = session.driver;
    if (!driver) return;
    const { held: _held, ...handed } = item;
    // A new message calls off a retry of the last one, and the work goes on with it.
    this.holdingTurn(session, () => this.cancelRetry(terminalId, session, "new message"));
    session.retry = undefined;
    // On record as handed over before it is, so a crash in between leaves it unconfirmed and not lost.
    this.outbox.take(terminalId, item.id);
    this.outbox.of(terminalId).handed.push({ ...handed, before: timesSaid(saidIn(session.events), item.text) });
    this.outbox.save(terminalId);
    if (!item.host) session.fromPerson.add(item.id);
    this.record(terminalId, {
      kind: "user_message",
      id: item.id,
      text: item.text,
      at: this.nowIso(),
      ...(item.attachments?.length ? { attachments: [...item.attachments] } : {}),
    });
    this.showQueue(terminalId);
    const rehydration = session.pendingRehydrationNote;
    session.pendingRehydrationNote = undefined;
    const text = item.host || item.text.trim().startsWith("/") ? item.text : item.text + this.untoldReactions(terminalId);
    driver.send(rehydration ? `${rehydration}\n\n${text}` : text, item.attachments ?? [], item.id);
  }

  /** True when this chat currently holds an open approval or question (mid-turn or afterTurn). */
  hasOpenAsk(terminalId: string): boolean {
    const session = this.sessions.get(terminalId);
    if (!session) return false;
    return session.control.approvals.length > 0 || session.control.questions.length > 0;
  }

  /**
   * True when the chat shouldn't receive a host-delivered wake right now
   * (mid-turn, waiting for approval/question including afterTurn, retrying, or compacting).
   */
  isBusy(terminalId: string): boolean {
    const session = this.sessions.get(terminalId);
    if (!session) return false;
    const view = session.control;
    return (
      view.running ||
      view.compaction?.status === "running" ||
      view.approvals.length > 0 ||
      view.questions.length > 0 ||
      !!session.retry?.timer
    );
  }

  /**
   * Sends a message and its files. False when no agent is running for this
   * chat, or it couldn't be saved. True means it is with the agent or in the
   * saved queue: while the agent compacts, or works and takes one message at a
   * time, it waits there and goes as soon as it can be read.
   * Pass `{ fromHost: true }` for automated host wakes so they don't clear
   * a user Stop pause.
   */
  send(terminalId: string, text: string, attachments: readonly ChatAttachment[] = [], opts: SendOptions = {}): boolean {
    const session = this.sessions.get(terminalId);
    if (opts.id && this.outbox.isRecent(terminalId, opts.id)) return true;
    if (!session?.driver) return false;
    if (text.trim() === "/compact" && attachments.length === 0) return this.compact(terminalId).ok;
    const item = this.newItem(text, attachments, opts);
    const compacting = this.compacting(terminalId);
    // Asked something mid-turn, the agent reads nothing until it's answered: this goes the moment it is.
    const asking = this.steers(session) && this.asksMidTurn(session);
    const working = asking || (session.control.running && (opts.when === "after" || !!session.driver.oneAtATime));
    // Free, with others about to go: it takes its place behind them.
    const behind = this.nextToGo(terminalId) !== null;
    if (compacting || working || behind) {
      if (!this.accept(terminalId, item, opts)) return false;
      if ((compacting || asking) && opts.when !== "after") session.urgent.add(item.id);
      if (!opts.fromHost) this.deps.onUserTurn?.(terminalId);
      this.releaseSoon(terminalId);
      return true;
    }
    if (!opts.fromHost) this.deps.onUserTurn?.(terminalId);
    if (opts.id) this.outbox.remember(terminalId, opts.id);
    this.deliver(terminalId, session, item);
    return true;
  }

  /**
   * Puts a message in the queue for after this turn, whether or not an agent
   * is running to take it: it goes once one is, and is free.
   */
  queue(terminalId: string, text: string, attachments: readonly ChatAttachment[] = [], opts: Pick<SendOptions, "id"> = {}): boolean {
    if (opts.id && this.outbox.isRecent(terminalId, opts.id)) return true;
    if (!this.accept(terminalId, this.newItem(text, attachments, { when: "after", ...opts }), opts)) return false;
    this.releaseSoon(terminalId);
    return true;
  }

  private newItem(text: string, attachments: readonly ChatAttachment[], opts: SendOptions): OutboxItem {
    return {
      id: opts.id ?? randomUUID(),
      text,
      at: this.nowIso(),
      ...(attachments.length ? { attachments: [...attachments] } : {}),
      when: opts.when ?? "next",
      ...(opts.fromHost && !opts.fromPhone ? { host: true as const } : {}),
    };
  }

  private accept(terminalId: string, item: OutboxItem, opts: Pick<SendOptions, "id">, at?: "first"): boolean {
    const { recent } = this.outbox.of(terminalId);
    if (opts.id) this.outbox.remember(terminalId, opts.id);
    if (!this.outbox.add(terminalId, item, at)) {
      this.outbox.of(terminalId).recent = recent;
      return false;
    }
    this.showQueue(terminalId);
    return true;
  }

  /**
   * Sends a message immediately: where a running turn can't be steered, it is
   * cancelled first and this message goes as soon as it settles, ahead of the
   * rest of the queue, which stays. On steering drivers, steers immediately.
   */
  sendNow(terminalId: string, text: string, attachments: readonly ChatAttachment[] = [], opts: Pick<SendOptions, "id"> = {}): boolean {
    const session = this.sessions.get(terminalId);
    if (opts.id && this.outbox.isRecent(terminalId, opts.id)) return true;
    if (!session?.driver) return false;
    if (!session.control.running || !session.driver.oneAtATime || this.compacting(terminalId) || text.trim() === "/compact") return this.send(terminalId, text, attachments, opts);
    const item = this.newItem(text, attachments, opts);
    if (!this.accept(terminalId, item, opts, "first")) return false;
    this.deps.onUserTurn?.(terminalId);
    this.cutIn(terminalId, session, item.id);
    return true;
  }

  private cutIn(terminalId: string, session: ChatSession, id: string): void {
    this.holdingTurn(session, () => this.cancelRetry(terminalId, session, "new message"));
    session.retry = undefined;
    session.urgent.add(id);
    // A driver that can't cancel for a message (a cloud turn) reads it when the turn is over.
    if (session.driver?.interruptAndSend) session.driver.interrupt();
  }

  /** A queued message goes now, ahead of the others: into the running turn, or by cutting it short. */
  sendQueued(terminalId: string, id: string): boolean {
    const session = this.sessions.get(terminalId);
    const box = this.outbox.of(terminalId);
    const item = box.items.find((i) => i.id === id);
    if (!session?.driver || !item) return false;
    if (item.attachments?.some((a) => this.deps.fileExists?.(a.path) === false)) {
      item.held = "failed";
      this.showQueue(terminalId);
      return false;
    }
    delete item.held;
    this.deps.onUserTurn?.(terminalId);
    const compacting = this.compacting(terminalId);
    if (compacting || (session.control.running && session.driver.oneAtATime)) {
      box.items = [item, ...box.items.filter((i) => i !== item)];
      if (compacting) session.urgent.add(id);
      else this.cutIn(terminalId, session, id);
      this.showQueue(terminalId);
      return true;
    }
    return this.handOver(terminalId, session, item);
  }

  /** Changes a message still in the queue; false when it has gone. */
  editQueued(terminalId: string, id: string, text: string): boolean {
    const item = this.outbox.of(terminalId).items.find((i) => i.id === id && !i.host);
    if (!item) return false;
    const was = item.text;
    item.text = text;
    if (this.showQueue(terminalId)) return true;
    item.text = was;
    this.showQueue(terminalId);
    return false;
  }

  removeQueued(terminalId: string, id: string): boolean {
    if (!this.outbox.of(terminalId).items.some((i) => i.id === id && !i.host)) return false;
    this.outbox.take(terminalId, id);
    this.sessions.get(terminalId)?.urgent.delete(id);
    this.showQueue(terminalId);
    return true;
  }

  /** Out of usage: the queue holds until then, and goes by itself after. Null: it no longer waits for that. */
  waitForLimit(terminalId: string, until: string | null): boolean {
    const box = this.outbox.of(terminalId);
    if (until) box.waitUntil = until;
    else delete box.waitUntil;
    const saved = this.showQueue(terminalId);
    this.awaitLimit(terminalId);
    this.releaseSoon(terminalId);
    return saved;
  }

  /** Whether a message with this id was already taken, so one sent again after a lost answer is only answered again. */
  accepted(terminalId: string, id: string): boolean {
    return this.outbox.isRecent(terminalId, id);
  }

  /**
   * Forks a live chat session into a new independent session id:
   * - Claude & Codex: turn-level JSONL fork via `session-fork.ts` (including cross-provider Claude ↔ Codex).
   * - ACP agents (OpenCode, Antigravity, ACP Registry): native `session/fork` when advertised.
   */
  async fork(
    terminalId: string,
    opts?: { turnIndex?: number; targetProvider?: "claude" | "codex" },
  ): Promise<
    | { ok: true; sessionId: string; agent: ChatAgent; customAgentId?: string; accountId?: string; profileId?: string }
    | { ok: false; error: string }
  > {
    const session = this.sessions.get(terminalId);
    if (!session || !session.sessionId) {
      return { ok: false, error: "No active session to fork yet." };
    }
    if (session.agent === "claude" || session.agent === "codex") {
      const target = opts?.targetProvider ?? session.agent;
      if (target !== "claude" && target !== "codex") {
        return { ok: false, error: `Unsupported fork target: ${String(target)}` };
      }
      const context = this.deps.subagentTraceContext?.(session.agent, session.sessionId, session.profileId, session.accountId);
      const sessionFile = context?.sessionFile;
      if (!sessionFile) {
        return { ok: false, error: "The session record isn't on disk yet. Try again once the turn settles." };
      }
      let turnIndex = opts?.turnIndex;
      if (turnIndex === undefined) {
        const messages = this.transcriptOf(terminalId)?.messages ?? [];
        const userPrompts = messages.filter((m) => m.role === "user" || (m.role === "note" && m.kind === "briefing")).length;
        turnIndex = Math.max(0, userPrompts - 1);
      }
      if (!Number.isInteger(turnIndex) || turnIndex < 0) {
        return { ok: false, error: "Invalid turn index for fork." };
      }
      try {
        const runFork = this.deps.forkSession ?? (await import("../session-fork")).forkSession;
        const forked = await runFork(sessionFile, turnIndex, target);
        const sameProvider = target === session.agent;
        return {
          ok: true,
          sessionId: forked.newSessionId,
          agent: target,
          ...(sameProvider && session.accountId ? { accountId: session.accountId } : {}),
          ...(sameProvider && session.profileId ? { profileId: session.profileId } : {}),
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    if (session.driver?.fork) {
      const res = await session.driver.fork();
      if (!res.ok) return res;
      return {
        ok: true,
        sessionId: res.sessionId,
        agent: session.agent,
        ...(session.customAgentId ? { customAgentId: session.customAgentId } : {}),
        ...(session.accountId ? { accountId: session.accountId } : {}),
        ...(session.profileId ? { profileId: session.profileId } : {}),
      };
    }
    return { ok: false, error: "This agent doesn't support forking conversations." };
  }

  /**
   * The person reacts to something the agent said, or takes it back. Kept,
   * and passed on with their next message: a reaction alone starts no turn.
   */
  react(terminalId: string, messageId: string, emoji: ChatReactionEmoji | null): boolean {
    return this.putReaction(terminalId, messageId, "user", emoji);
  }

  /** The agent reacts to the last message the person sent. */
  reactAsAgent(terminalId: string, emoji: ChatReactionEmoji): boolean {
    const session = this.sessions.get(terminalId);
    if (!session) return false;
    const said = (this.transcriptOf(terminalId)?.messages ?? []).filter((m) => m.role === "user");
    const last = said.filter((m) => session.fromPerson.has(m.id)).at(-1) ?? said.at(-1);
    return last ? this.putReaction(terminalId, last.id, "agent", emoji) : false;
  }

  private putReaction(terminalId: string, messageId: string, by: "user" | "agent", emoji: ChatReactionEmoji | null): boolean {
    const messages = this.transcriptOf(terminalId)?.messages ?? [];
    const message = messages.find((m) => m.id === messageId);
    if (!message || message.role === "note" || message.role !== (by === "user" ? "assistant" : "user")) return false;
    // Still being written: its words, which the reaction is kept by, aren't settled.
    if (message.role === "assistant" && !message.done) return false;
    if ((message.reactions?.[by] ?? null) === emoji) return true;
    const anchor = anchorOf(messages, message);
    const others = (this.deps.reactions?.get(terminalId) ?? []).filter((r) => r.by !== by || r.role !== anchor.role || r.words !== anchor.words || r.nth !== anchor.nth);
    try {
      this.deps.reactions?.set(terminalId, [...others, ...(emoji ? [{ ...anchor, by, emoji }] : [])].slice(-MAX_REACTIONS));
    } catch (error) {
      this.deps.log?.(`[chat] reaction in ${terminalId} couldn't be saved: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    this.tell(terminalId, { kind: "reaction", messageId, by, emoji });
    return true;
  }

  /** The person's reactions the agent hasn't been told of, as a note for the end of this message. */
  private untoldReactions(terminalId: string): string {
    const kept = this.deps.reactions?.get(terminalId) ?? [];
    const untold = kept.filter((r) => r.by === "user" && !r.told);
    if (untold.length === 0) return "";
    try {
      this.deps.reactions?.set(terminalId, kept.map((r) => (r.by === "user" ? { ...r, told: true } : r)));
    } catch {
      // Told again next time.
    }
    return reactionNote(untold.slice(-5).map((r) => ({ emoji: r.emoji, excerpt: r.words.length > 80 ? `${r.words.slice(0, 79)}…` : r.words })));
  }

  getSubagentRuns(terminalId: string): SubagentRun[] {
    return Object.values(this.sessions.get(terminalId)?.control.subagentRuns ?? {}).map(run => structuredClone(run));
  }

  async getSubagentTrace(request: TraceRequest) {
    const run = this.sessions.get(request.terminalId)?.control.subagentRuns[request.runId];
    if (!run) return { ok: false, runId: request.runId, completeness: "unavailable" as const, reason: "Unknown subagent run for this chat", entries: [] };
    const session = this.sessions.get(request.terminalId)!;
    const context = session.sessionId ? this.deps.subagentTraceContext?.(session.agent, session.sessionId, session.profileId, session.accountId) : undefined;
    this.subagentTraces.record(request.terminalId, run, [], {}, context);
    return this.subagentTraces.getTracePage(request);
  }

  stopSubagent(request: { terminalId: string; runId: string }): { ok: boolean; reason?: string } {
    const session = this.sessions.get(request.terminalId), run = session?.control.subagentRuns[request.runId];
    if (!run || !isSubagentActive(run.state) || !run.observation.live || !run.capabilities.stop || !session?.driver?.stopJob) return { ok: false, reason: "This subagent cannot be stopped through this session" };
    const nativeId = run.native?.taskId;
    if (!nativeId || !JOB_ID.test(nativeId) || run.processGeneration !== session.instanceId) return { ok: false, reason: "No live scoped provider task" };
    session.driver.stopJob(nativeId);
    return { ok: true };
  }

  /** What the chat's agent runs in the background now and ran before, oldest first. */
  jobs(terminalId: string): ChatJob[] {
    return (this.sessions.get(terminalId)?.jobs ?? this.restoredJobs(terminalId)).map((job) => ({ ...job }));
  }

  private restoredJobs(terminalId: string): ChatJob[] {
    // Old native ids are never stoppable merely because a new driver starts.
    return (this.deps.jobState?.get(terminalId) ?? []).map((job) => ({ ...job, canStop: false }));
  }

  /**
   * Stops one of the chat's running jobs. False when the chat has no such
   * running job or its agent gives no way to stop it; the job shows as
   * stopping until the agent says it ended.
   */
  stopJob(terminalId: string, jobId: string): boolean {
    if (!JOB_ID.test(jobId)) return false;
    const session = this.sessions.get(terminalId);
    const job = session?.jobs.find((j) => j.id === jobId);
    if (!session?.driver?.stopJob || !job || job.state !== "running" || !job.canStop) return false;
    this.record(terminalId, { kind: "job", job: { id: jobId, stopping: true } });
    session.driver.stopJob(jobId);
    return true;
  }

  /** A job's latest output: what the driver holds, or the end of the file the agent named for it. */
  async jobOutput(terminalId: string, jobId: string): Promise<string | null> {
    if (!JOB_ID.test(jobId)) return null;
    const session = this.sessions.get(terminalId);
    const job = this.jobs(terminalId).find((j) => j.id === jobId);
    if (!job) return null;
    const held = session?.driver?.jobOutput?.(jobId);
    if (held != null) return held;
    if (!job.outputFile || !this.deps.readTail) return null;
    const text = await this.deps.readTail(job.outputFile, JOB_OUTPUT_BYTES);
    // A subagent's output file is its own log, one JSON record a line: shown as what it did.
    return text !== null && (job.kind === "agent" || job.kind === "workflow") ? (readableAgentLog(text) ?? text) : text;
  }

  /** The folder the chat's agent works in. */
  cwdOf(terminalId: string): string | null {
    return this.sessions.get(terminalId)?.cwd ?? null;
  }

  /** Stops the turn; a retry waiting to go is called off too (T-107 step 3). */
  interrupt(terminalId: string): void {
    const session = this.sessions.get(terminalId);
    if (!session) return;
    this.deps.onInterrupt?.(terminalId);
    // Sent now or not, what waits is left to the person. (Sent during a compaction, it still goes after it.)
    const box = this.outbox.of(terminalId);
    if (session.control.compaction?.status !== "running") {
      session.urgent.clear();
      if (box.items.length > 0) box.paused = "stopped";
    }
    if (session.awaitingHistory && session.preHistoryUserMessages?.length) {
      const dropped = session.preHistoryUserMessages.map((m) => m.text);
      this.deps.onPreHistoryInterrupted?.(terminalId, dropped);
    }
    const waiting = !!session.retry?.timer;
    this.cancelRetry(terminalId, session, "stopped");
    session.retry = undefined;
    // Waiting, there's no turn to stop; the agent isn't told anything.
    if (!waiting || session.control.running) session.driver?.interrupt();
    this.showQueue(terminalId);
  }

  /**
   * Replay-proof, actionHash-verified single-settlement CAS approval handler
   * (Audit 2 Section 2.2 Bugs 3 & 4).
   */
  answerVerified(opts: {
    terminalId: string;
    askId: string;
    decision: ApprovalDecision;
    actionHash: string;
    note?: string;
    source?: ApprovalSettlementSource;
  }): VerifiedSettleAskResult {
    const session = this.sessions.get(opts.terminalId);
    if (!session) return { ok: false, reason: "gone" };
    const parsed = parseAskId(opts.askId);
    if (!parsed) return { ok: false, reason: "instance_mismatch" };
    if (parsed.instanceId !== session.instanceId) {
      const prior = this.approvalLedger.get(opts.askId);
      if (prior?.state === "settled") {
        return { ok: false, reason: "already_settled", outcome: ledgerOutcomeToAskOutcome(prior.outcome) };
      }
      return { ok: false, reason: "instance_mismatch" };
    }
    const rawRequestId = parsed.requestId;
    const lkey = this.ledgerKey(session, rawRequestId);
    const entry = session.askLedger.get(lkey);
    if (entry?.state === "settled") {
      return { ok: false, reason: "already_settled", outcome: entry.outcome ?? "answered" };
    }
    if (!session.driver) return { ok: false, reason: "gone" };

    const cas = this.approvalLedger.settle(opts.askId, opts.decision, opts.actionHash, {
      source: opts.source ?? "desktop",
      note: opts.note,
      expectedInstanceId: session.instanceId,
      expectedTerminalId: opts.terminalId,
    });
    if (!cas.ok) {
      if (cas.reason === "already_settled") {
        return { ok: false, reason: "already_settled", outcome: ledgerOutcomeToAskOutcome(cas.outcome) };
      }
      if (cas.reason === "action_hash_mismatch") {
        return { ok: false, reason: "action_hash_mismatch" };
      }
      if (cas.reason === "instance_mismatch") {
        return { ok: false, reason: "instance_mismatch" };
      }
      if (cas.reason === "forbidden_decision") {
        return { ok: false, reason: "forbidden_decision" };
      }
      return { ok: false, reason: "gone" };
    }

    // First: its next step can already be opening workers.
    if (entry?.plan !== undefined && opts.decision !== "deny") this.deps.onPlanApproved?.(opts.terminalId, entry.plan);
    const status = session.driver.answer(rawRequestId, opts.decision, opts.note);
    if (status === "gone") {
      if (entry) this.record(opts.terminalId, { kind: "approval_settled", requestId: rawRequestId, outcome: "expired" });
      return { ok: false, reason: "gone" };
    }
    if (!entry) {
      session.askLedger.set(lkey, {
        state: "settled",
        outcome: "answered",
        kind: "approval",
        stamp: { key: `${opts.terminalId}:${session.run}:${rawRequestId}`, at: this.nowIso() },
        askId: cas.record.askId,
        instanceId: session.instanceId,
        actionHash: cas.record.actionHash,
      });
    } else if (entry.state === "open") {
      this.record(opts.terminalId, { kind: "approval_settled", requestId: rawRequestId, outcome: "answered" });
    }
    return { ok: true, outcome: "answered", askId: cas.record.askId, actionHash: cas.record.actionHash };
  }

  private resolveAskIdentity(
    session: ChatSession,
    requestId: string,
    verify?: AnswerAskVerifyOptions,
  ): { ok: true; rawRequestId: string } | { ok: false; result: SettleAskResult } {
    let rawRequestId = requestId;
    let parsedFromAskId: { instanceId: string; requestId: string } | null = null;
    const explicitAskId = verify?.askId ?? (this.approvalLedger.get(requestId) ? requestId : undefined);
    if (explicitAskId) {
      parsedFromAskId = parseAskId(explicitAskId);
      if (!parsedFromAskId) {
        return { ok: false, result: { ok: false, reason: "invalid", problem: "malformed" } };
      }
      // B7: Reject conflicting verify.instanceId vs parsed askId instanceId!
      if (verify?.instanceId !== undefined && parsedFromAskId.instanceId !== verify.instanceId) {
        return { ok: false, result: { ok: false, reason: "gone" } };
      }
      rawRequestId = parsedFromAskId.requestId;
    } else if (!session.askLedger.has(this.ledgerKey(session, requestId))) {
      const maybeParsed = parseAskId(requestId);
      if (maybeParsed) {
        if (verify?.instanceId !== undefined && maybeParsed.instanceId !== verify.instanceId) {
          return { ok: false, result: { ok: false, reason: "gone" } };
        }
        if (maybeParsed.instanceId !== session.instanceId) {
          const prior = this.approvalLedger.get(requestId);
          if (prior?.state === "settled") {
            return {
              ok: false,
              result: { ok: false, reason: "already_settled", outcome: ledgerOutcomeToAskOutcome(prior.outcome) },
            };
          }
          return { ok: false, result: { ok: false, reason: "gone" } };
        }
        rawRequestId = maybeParsed.requestId;
        parsedFromAskId = maybeParsed;
      }
    }

    const expectedInstanceId = verify?.instanceId ?? parsedFromAskId?.instanceId;
    if (expectedInstanceId !== undefined && expectedInstanceId !== session.instanceId) {
      const prior = !expectedInstanceId.includes(":")
        ? this.approvalLedger.get(makeAskId(expectedInstanceId, rawRequestId))
        : null;
      if (prior?.state === "settled") {
        return {
          ok: false,
          result: { ok: false, reason: "already_settled", outcome: ledgerOutcomeToAskOutcome(prior.outcome) },
        };
      }
      return { ok: false, result: { ok: false, reason: "gone" } };
    }
    return { ok: true, rawRequestId };
  }

  answer(
    terminalId: string,
    requestId: string,
    decision: ApprovalDecision,
    note?: string,
    verify?: AnswerAskVerifyOptions,
  ): SettleAskResult {
    const session = this.sessions.get(terminalId);
    if (!session) return { ok: false, reason: "gone" };
    this.touchSession(session);

    const resolved = this.resolveAskIdentity(session, requestId, verify);
    if (!resolved.ok) return resolved.result;
    const rawRequestId = resolved.rawRequestId;

    const lkey = this.ledgerKey(session, rawRequestId);
    let entry = session.askLedger.get(lkey);
    if (entry?.state === "settled") return { ok: false, reason: "already_settled", outcome: entry.outcome ?? "answered" };
    if (!session.driver) return { ok: false, reason: "gone" };

    // B7: No unrecorded CAS bypass! Only permit legacy unverified open-window Codex keep-planning `"deny"`
    // compatibility path (still routed strictly through durable CAS — NEVER allow_once / allow_always!).
    if (!entry) {
      const legacyCodexPlanDeny =
        !verify &&
        this.isWindowOpen() &&
        decision === "deny" &&
        rawRequestId.startsWith("codex-plan-");
      if (!legacyCodexPlanDeny) return { ok: false, reason: "gone" };
      const actionHash = computeActionHash({ kind: "approval", toolName: "ExitPlanMode", input: null });
      const durable = this.approvalLedger.recordPending({
        terminalId,
        instanceId: session.instanceId,
        requestId: rawRequestId,
        kind: "approval",
        toolName: "ExitPlanMode",
        actionHash,
        windowStateAtRequest: "window_open",
        openedAt: this.nowIso(),
      });
      if (durable.status === "already_settled") {
        return { ok: false, reason: "already_settled", outcome: ledgerOutcomeToAskOutcome(durable.record.outcome) };
      }
      entry = {
        state: "open",
        kind: "approval",
        stamp: { key: `${terminalId}:${session.run}:${rawRequestId}`, at: durable.record.openedAt },
        askId: durable.record.askId,
        instanceId: session.instanceId,
        actionHash: durable.record.actionHash,
      };
      session.askLedger.set(lkey, entry);
    }

    // Enforce durable CAS + actionHash + phone policy before writing a single byte to stdin!
    const expectedHash = verify?.actionHash ?? entry.actionHash;
    const cas = this.approvalLedger.settle(entry.askId, decision, expectedHash, {
      source: verify?.source ?? "desktop",
      note,
      expectedInstanceId: session.instanceId,
      expectedTerminalId: terminalId,
    });
    if (!cas.ok) {
      if (cas.reason === "already_settled") {
        return { ok: false, reason: "already_settled", outcome: ledgerOutcomeToAskOutcome(cas.outcome) };
      }
      if (cas.reason === "action_hash_mismatch" || cas.reason === "forbidden_decision") {
        return { ok: false, reason: "invalid", problem: "malformed" };
      }
      return { ok: false, reason: "gone" };
    }

    // First: its next step can already be opening workers.
    if (entry.plan !== undefined && decision !== "deny") this.deps.onPlanApproved?.(terminalId, entry.plan);
    const status = session.driver.answer(rawRequestId, decision, note);
    if (status === "gone") {
      this.record(terminalId, { kind: "approval_settled", requestId: rawRequestId, outcome: "expired" });
      return { ok: false, reason: "gone" };
    }
    if (entry.state === "open") {
      this.record(terminalId, { kind: "approval_settled", requestId: rawRequestId, outcome: "answered" });
    }
    return { ok: true, outcome: "answered" };
  }

  answerQuestion(
    terminalId: string,
    requestId: string,
    answers: ChatAnswers | null,
    verify?: AnswerAskVerifyOptions,
  ): SettleAskResult {
    const session = this.sessions.get(terminalId);
    if (!session) return { ok: false, reason: "gone" };
    this.touchSession(session);

    // B7: Apply identical composite askId / verify.askId / verify.instanceId checks as answer().
    const resolved = this.resolveAskIdentity(session, requestId, verify);
    if (!resolved.ok) return resolved.result;
    const rawRequestId = resolved.rawRequestId;

    const entry = session.askLedger.get(this.ledgerKey(session, rawRequestId));
    if (entry?.state === "settled") return { ok: false, reason: "already_settled", outcome: entry.outcome ?? "answered" };
    if (!entry || !session.driver) return { ok: false, reason: "gone" };
    const outcome = answers === null ? "skipped" : "answered";
    const cas = this.approvalLedger.settleQuestion(entry.askId, outcome, verify?.actionHash, {
      source: verify?.source ?? "desktop",
      expectedInstanceId: session.instanceId,
      expectedTerminalId: terminalId,
    });
    if (!cas.ok) {
      if (cas.reason === "already_settled") {
        return { ok: false, reason: "already_settled", outcome: ledgerOutcomeToAskOutcome(cas.outcome) };
      }
      if (cas.reason === "action_hash_mismatch") {
        return { ok: false, reason: "invalid", problem: "malformed" };
      }
      return { ok: false, reason: "gone" };
    }
    const status = session.driver.answerQuestion(rawRequestId, answers);
    if (status === "gone") {
      this.record(terminalId, { kind: "question_settled", requestId: rawRequestId, outcome: "expired" });
      return { ok: false, reason: "gone" };
    }
    if (entry.state === "open") {
      this.record(terminalId, { kind: "question_settled", requestId: rawRequestId, outcome });
    }
    return { ok: true, outcome };
  }

  /** Every chat's currently open approvals and questions, enriched with replay-proof `askId` & `actionHash` (T-114 + Audit 2). */
  openAsks(): EnrichedOpenAsk[] {
    const fallbackAt = (this.deps.now ?? (() => new Date()))().toISOString();
    const list: EnrichedOpenAsk[] = [];
    for (const [terminalId, session] of this.sessions.entries()) {
      const t = session.control;
      for (const approval of t.approvals) {
        const entry = session.askLedger.get(this.ledgerKey(session, approval.requestId));
        list.push({
          key: approval.ask?.key ?? `${terminalId}:0:${approval.requestId}`,
          askId: entry?.askId ?? makeAskId(session.instanceId, approval.requestId),
          instanceId: entry?.instanceId ?? session.instanceId,
          actionHash: entry?.actionHash ?? computeActionHash({ kind: "approval", toolName: approval.toolName, input: approval.input }),
          terminalId,
          requestId: approval.requestId,
          at: approval.ask?.at ?? fallbackAt,
          blocking: true,
          kind: "approval",
          approval,
        });
      }
      for (const question of t.questions) {
        const entry = session.askLedger.get(this.ledgerKey(session, question.requestId));
        list.push({
          key: question.ask?.key ?? `${terminalId}:0:${question.requestId}`,
          askId: entry?.askId ?? makeAskId(session.instanceId, question.requestId),
          instanceId: entry?.instanceId ?? session.instanceId,
          actionHash: entry?.actionHash ?? computeActionHash({ kind: "question", toolName: "question", input: question.questions }),
          terminalId,
          requestId: question.requestId,
          at: question.ask?.at ?? fallbackAt,
          blocking: !question.afterTurn,
          kind: "question",
          question,
        });
      }
    }
    return list;
  }

  /** Follows the turn in progress; a turn that ends silent comes back as the failure it is. */
  private watchTurn(terminalId: string, session: ChatSession, event: ChatEvent): ChatEvent {
    if (event.kind === "user_message") {
      if (session.control.running) {
        // Sent mid-turn: it steers a turn already answering.
        if (session.turnWatch) session.turnWatch.userTurn = false;
        session.lastPrompt = undefined;
      } else {
        session.turnWatch = { userTurn: !event.text.trim().startsWith("/"), acted: false, limited: false };
        session.lastPrompt = { text: event.text, attachments: [...(event.attachments ?? [])] };
        session.fellBack = false;
      }
      return event;
    }
    const watch = session.turnWatch;
    if (!watch) return event;
    if (event.kind === "background_report") watch.userTurn = false;
    if (event.kind === "rate_limit" && event.status === "limited") watch.limited = true;
    if (isTurnActivity(event)) watch.acted = true;
    if (event.kind === "exited") session.turnWatch = undefined;
    if (event.kind !== "turn_ended") return event;
    session.turnWatch = undefined;
    session.lastTurn = watch;
    const silent = silentStop(watch, event, { approvals: session.control.approvals.length, questions: session.control.questions.filter((q) => !q.afterTurn).length });
    if (!silent) return event;
    this.deps.log?.(`[chat] ${terminalId} (${session.agent}) turn ended with nothing said or done: ${silent.failure?.kind}`);
    return silent;
  }

  /** A model the person picked earlier that the agent no longer offers: dropped, and said so once. */
  private dropStaleModel(terminalId: string, session: ChatSession, models: readonly ChatModelOption[]): void {
    const model = session.chosen?.model;
    if (!model || !isStaleModel(model, models)) return;
    const { model: _dropped, ...rest } = session.chosen ?? {};
    session.chosen = rest;
    const name = findAgentAdapter(session.agent)?.displayName ?? session.agent;
    const fallback = this.fallbackFor(session);
    if (fallback && fallback !== FALLBACK_DISABLED && fallback !== model && models.some((m) => m.id === fallback)) {
      // The person pinned a specific fallback model: use it instead of the agent's default.
      session.chosen = { ...rest, model: fallback };
      this.deps.log?.(`[chat] ${terminalId} (${session.agent}) remembered model ${model} isn't offered; switching to fallback ${fallback}`);
      this.record(terminalId, fallbackNotice(model, fallback, name, (this.deps.now?.() ?? new Date()).toISOString(), false));
      session.driver?.configure({ model: fallback });
      return;
    }
    this.deps.log?.(`[chat] ${terminalId} (${session.agent}) remembered model ${model} isn't offered (${models.length} offered); using the agent's default`);
    this.record(terminalId, staleModelNotice(model, name));
    session.driver?.configure({ model: null });
  }

  private fallbackFor(session: ChatSession): string | null {
    return this.deps.modes?.getFallback?.(fallbackScope(session.agent, session.profileId, session.customAgentId)) ?? null;
  }

  /**
   * Fallback preference for this agent's chats when their model fails (T-107):
   * `null` = Auto (next available offered model), `FALLBACK_DISABLED` = never
   * switch automatically, or a specific offered model id.
   */
  setFallbackModel(terminalId: string, model: string | null): { ok: boolean; reason?: string } {
    const session = this.sessions.get(terminalId);
    if (!session) return { ok: false, reason: "No chat is open here." };
    if (model !== null && model !== FALLBACK_DISABLED) {
      const models = session.control.capabilities?.models ?? [];
      if (models.length === 0) return { ok: false, reason: "This agent hasn't said which models it offers yet." };
      if (!models.some((m) => m.id === model)) return { ok: false, reason: "This agent doesn't offer that model." };
    }
    try {
      this.deps.modes?.setFallback?.(fallbackScope(session.agent, session.profileId, session.customAgentId), model);
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    this.deps.log?.(`[chat] ${terminalId} (${session.agent}) fallback model -> ${model === FALLBACK_DISABLED ? "disabled" : model ?? "auto"}`);
    // Every open chat of the same agent shares it.
    const scope = fallbackScope(session.agent, session.profileId, session.customAgentId);
    for (const [id, other] of this.sessions) {
      if (fallbackScope(other.agent, other.profileId, other.customAgentId) === scope && other.control.fallbackModel !== model) this.record(id, { kind: "fallback_model", model });
    }
    return { ok: true };
  }

  /**
   * A turn that failed: tried again after a server or network failure, or on
   * the person's fallback model when its own is unavailable or out of quota
   * (T-107 step 3). Only a turn that began from a message and did nothing
   * yet is sent again: what it did would otherwise be done twice.
   */
  private recover(terminalId: string, session: ChatSession, event: Extract<ChatEvent, { kind: "turn_ended" }>): void {
    // A cloud create can have succeeded remotely even when the client failed.
    if (this.deps.cloudRegistry?.get(terminalId)?.location.kind === "vendor_cloud") {
      session.retry = undefined;
      return;
    }
    const failure = event.failure ?? classifyFailure(event.error);
    const turn = session.lastTurn;
    const prompt = session.lastPrompt;
    if (!turn?.userTurn || turn.acted || !prompt || !session.driver) {
      session.retry = undefined;
      return;
    }
    if (wantsFallback(failure.kind) && this.fallBack(terminalId, session, failure.kind)) return;
    if (!retryable(failure.kind)) {
      session.retry = undefined;
      return;
    }
    const attempt = (session.retry?.attempt ?? 0) + 1;
    if (attempt > RETRY_LIMIT) {
      this.deps.log?.(`[chat] ${terminalId} (${session.agent}) still failing after ${RETRY_LIMIT} retries; left to the person`);
      session.retry = undefined;
      return;
    }
    const delay = Math.max(0, this.deps.retryDelay?.(attempt) ?? retryDelay(attempt));
    const dueAt = new Date((this.deps.now?.() ?? new Date()).getTime() + delay).toISOString();
    const generation = session.generation;
    const timer = setTimeout(() => {
      if (session.retry?.timer !== timer) return;
      session.retry.timer = null;
      this.resend(terminalId, session, generation, attempt, RETRY_LIMIT);
    }, delay);
    session.retry = { attempt, timer };
    this.deps.log?.(`[chat] ${terminalId} (${session.agent}) ${failure.kind}; retry ${attempt}/${RETRY_LIMIT} in ${delay}ms`);
    this.record(terminalId, { kind: "retry", status: "waiting", attempt, max: RETRY_LIMIT, dueAt });
  }

  /** Switches to the fallback model (explicit or Auto) and sends the message again; false when disabled or none available. */
  private fallBack(terminalId: string, session: ChatSession, failureKind: ChatFailureKind): boolean {
    const pref = this.fallbackFor(session);
    if (pref === FALLBACK_DISABLED || session.fellBack || !session.driver) return false;
    const models = session.control.capabilities?.models ?? [];
    const from = session.control.settings.model ?? session.chosen?.model ?? null;
    let to: string | null = null;
    let auto = false;
    if (pref !== null) {
      if (!models.some((m) => m.id === pref)) {
        this.deps.log?.(`[chat] ${terminalId} (${session.agent}) fallback ${pref} isn't offered now; not switching`);
        return false;
      }
      if (from === pref) return false;
      to = pref;
    } else {
      to = pickAutoFallbackModel(models, from, failureKind);
      if (!to) return false;
      auto = true;
    }
    session.fellBack = true;
    session.chosen = { ...session.chosen, model: to };
    const name = findAgentAdapter(session.agent)?.displayName ?? session.agent;
    this.deps.log?.(`[chat] ${terminalId} (${session.agent}) model ${from ?? "default"} failed (${failureKind}); switching to ${auto ? "auto " : ""}fallback ${to}`);
    this.record(terminalId, fallbackNotice(from, to, name, (this.deps.now?.() ?? new Date()).toISOString(), auto));
    session.driver.configure({ model: to });
    // Next tick: the driver settles the turn that failed before it takes another.
    const generation = session.generation;
    const timer = setTimeout(() => {
      if (session.retry?.timer !== timer) return;
      session.retry = undefined;
      this.resend(terminalId, session, generation, 1, 1);
    }, 0);
    session.retry = { attempt: 0, timer };
    return true;
  }

  /** Sends the turn's message again, if this chat is still the one that failed and is idle. */
  private resend(terminalId: string, session: ChatSession, generation: symbol | null, attempt: number, max: number): void {
    const prompt = session.lastPrompt;
    if (this.sessions.get(terminalId) !== session || !generation || session.generation !== generation || !session.driver || session.control.running || !prompt) {
      session.retry = undefined;
      // It isn't tried again after all: the turn ended as it failed.
      if (this.sessions.get(terminalId) === session) this.tellTurn(terminalId, session);
      return;
    }
    this.record(terminalId, { kind: "retry", status: "sending", attempt, max });
    session.turnWatch = { userTurn: true, acted: false, limited: false };
    session.driver.send(prompt.text, prompt.attachments);
  }

  /** Calls off a retry waiting to go; one already sent runs its course. */
  private cancelRetry(terminalId: string, session: ChatSession, why: "new message" | "stopped" | "chat stopped" | "restarted"): void {
    const retry = session.retry;
    if (!retry?.timer) return;
    clearTimeout(retry.timer);
    session.retry = undefined;
    if (why !== "new message") session.ended = { state: "ended", outcome: "aborted" };
    this.deps.log?.(`[chat] ${terminalId} (${session.agent}) retry ${retry.attempt}/${RETRY_LIMIT} called off: ${why}`);
    this.record(terminalId, { kind: "retry", status: "cancelled", attempt: retry.attempt, max: RETRY_LIMIT });
  }

  /** The model, effort or mode the person picked; kept, and set again if the agent restarts. */
  configure(terminalId: string, settings: Partial<ChatSettings>): void {
    const session = this.sessions.get(terminalId);
    if (!session) return;
    session.chosen = { ...session.chosen, ...settings };
    const kept = keptMode(settings.mode);
    if (kept) this.deps.modes?.set(session.agent, kept);
    const changed = (["model", "effort", "mode"] as const).filter((key) => settings[key] !== undefined).map((key) => `${key} -> ${settings[key] ?? "default"}`);
    if (changed.length > 0) this.deps.log?.(`[chat] ${terminalId} (${session.agent}) ${changed.join(", ")}`);
    if (settings.mode) this.deps.modes?.setChat?.(terminalId, chatMode(settings.mode));
    session.driver?.configure(settings);
  }

  /** Stops the agent; the conversation so far is kept for the chat to show. */
  stop(terminalId: string, reason: "agent" | "restart" = "agent"): void {
    const session = this.sessions.get(terminalId);
    if (!session) return;
    const driver = session.driver;
    const active = session.generation !== null;
    session.stopping = true;
    this.cancelRetry(terminalId, session, "chat stopped");
    // Invalidate before stop(): killing may emit synchronously or much later.
    session.generation = null;
    session.driver = null;
    this.starting.delete(terminalId);
    if (active) this.record(terminalId, { kind: "exited", code: null }, reason);
    session.stopping = false;
    driver?.stop();
  }

  /**
   * Stops the agent and waits briefly for its child process to exit so session
   * files / SQLite locks flush cleanly before a terminal PTY resumes the same
   * session. Never hangs past `timeoutMs`.
   */
  async stopAndWait(terminalId: string, timeoutMs = 1500): Promise<void> {
    const driver = this.sessions.get(terminalId)?.driver;
    const wait = driver?.waitForExit;
    this.stop(terminalId);
    if (!wait) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    try {
      await Promise.race([
        wait.catch(() => {}),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve();
          }, timeoutMs);
        }),
      ]);
      if (timedOut) {
        this.deps.log?.(`chat-engine: ${terminalId} did not exit within ${timeoutMs}ms; sending SIGKILL`);
        driver?.forceKill?.();
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Forgets a manager entirely (its terminal was closed). */
  forget(terminalId: string): void {
    this.deps.modes?.setChat?.(terminalId, null);
    this.deps.pipePointers?.delete(terminalId);
    this.stop(terminalId);
    this.sessions.delete(terminalId);
    this.subagentTraces.forget(terminalId);
    this.deps.jobState?.delete(terminalId);
    clearImmediate(this.releases.get(terminalId));
    this.releases.delete(terminalId);
    clearTimeout(this.waits.get(terminalId));
    this.waits.delete(terminalId);
    this.queueTold.delete(terminalId);
    this.outbox.forget(terminalId);
    this.deps.reactions?.delete(terminalId);
  }

  stopAll(reason: "agent" | "restart" = "agent"): void {
    for (const id of [...this.sessions.keys()]) this.stop(id, reason);
  }

  agentOf(terminalId: string): ChatAgent | null {
    return this.sessions.get(terminalId)?.agent ?? null;
  }

  /** Live permission/collaboration mode of a chat session, if active. */
  modeOf(terminalId: string): string | null {
    const session = this.sessions.get(terminalId);
    if (!session) return null;
    return session.chosen?.mode ?? session.control.settings.mode ?? this.deps.modes?.getChat?.(terminalId) ?? null;
  }

  sessionIdOf(terminalId: string): string | null {
    return this.sessions.get(terminalId)?.sessionId ?? null;
  }

  /** Read-only view of all active/known chat sessions for cross-app surfaces (e.g. Notch Island). */
  listSessions(): Array<{
    terminalId: string;
    agent: ChatAgent;
    profileId?: string;
    customAgentId?: string;
    accountId?: string;
    cwd: string;
    running: boolean;
    turnRunning: boolean;
    approvals: ChatTranscript["approvals"];
    questions: ChatTranscript["questions"];
    limit: ChatTranscript["limit"];
    failure: string | null;
    /** The failure in its shared kind, set with `failure` (T-107). */
    problem: ChatTranscript["problem"];
    /** Active reconnect/retry state when retrying mid-turn or after failure. */
    retry: ChatTranscript["retry"];
  }> {
    const out: Array<{
      terminalId: string;
      agent: ChatAgent;
      profileId?: string;
      customAgentId?: string;
      accountId?: string;
      cwd: string;
      running: boolean;
      turnRunning: boolean;
      approvals: ChatTranscript["approvals"];
      questions: ChatTranscript["questions"];
      limit: ChatTranscript["limit"];
      failure: string | null;
      problem: ChatTranscript["problem"];
      retry: ChatTranscript["retry"];
    }> = [];
    for (const [terminalId, session] of this.sessions) {
      out.push({
        terminalId,
        agent: session.agent,
        ...(session.profileId ? { profileId: session.profileId } : {}),
        ...(session.customAgentId ? { customAgentId: session.customAgentId } : {}),
        ...(session.accountId ? { accountId: session.accountId } : {}),
        cwd: session.cwd,
        running: session.driver != null,
        turnRunning: session.control.running,
        approvals: session.control.approvals,
        questions: session.control.questions,
        limit: session.control.limit,
        // A failed turn needs the person as an ended process does (T-107).
        failure: session.control.failure ?? (session.control.problem ? failureHeadline(session.control.problem, findAgentAdapter(session.agent)?.displayName ?? session.agent) : null),
        problem: session.control.problem,
        retry: session.control.retry,
      });
    }
    return out;
  }

  /** Full disk history for a transient mobile page; never installs it in the bounded live cache. */
  async historyTranscriptOf(terminalId: string): Promise<ChatTranscript | null> {
    const session = this.sessions.get(terminalId);
    if (!session) return null;
    if (session.sessionId && this.deps.loadHistory) {
      const history = await this.deps.loadHistory(session.agent, session.sessionId, session.profileId, session.accountId);
      if (history?.length) {
        const disk = history.map(asSaid).reduce(reduceChat, EMPTY_TRANSCRIPT);
        const live = this.transcriptOf(terminalId);
        if (!live?.messages.length) return { ...disk, messages: disk.messages.map(m => ({ ...m, id: `disk:${m.id}` })) };
        return mergeDiskAndLiveTranscript(disk, live);
      }
    }
    return this.transcriptOf(terminalId);
  }

  /** Reduced transcript view for one chat (cached until `session.events` mutates — Audit B2). */
  transcriptOf(terminalId: string): ChatTranscript | null {
    const session = this.sessions.get(terminalId);
    if (!session) return null;
    if (!session.cachedTranscript) {
      session.cachedTranscript = session.events.reduce(reduceChat, EMPTY_TRANSCRIPT);
    }
    return { ...session.cachedTranscript, subagentRuns: session.control.subagentRuns, queue: this.outbox.shown(terminalId) };
  }

  /**
   * Final assistant reply text from the live chat transcript (T-108 Phase 3).
   * Gives Antigravity and Custom ACP chats reliable replies for `ask` and
   * `watch_node` without needing a disk transcript parser.
   */
  lastAssistantReply(terminalId: string): { text: string; turn?: string } | null {
    const transcript = this.transcriptOf(terminalId);
    if (!transcript) return null;
    for (let i = transcript.messages.length - 1; i >= 0; i--) {
      const msg = transcript.messages[i];
      if (msg.role !== "assistant") continue;
      const parts = msg.parts
        .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text" && typeof p.text === "string" && p.text.trim().length > 0)
        .map((p) => p.text.trim());
      if (parts.length > 0) {
        return { text: parts.join("\n\n"), turn: msg.id };
      }
    }
    return null;
  }

  /**
   * Assistant reply text that follows the most recent user message containing
   * `marker` (used to match a cross-workdesk message's card id even when other
   * turns ran before it).
   */
  assistantReplyAfter(terminalId: string, marker: string): { seenPrompt: boolean; text: string | null } {
    const transcript = this.transcriptOf(terminalId);
    if (!transcript) return { seenPrompt: false, text: null };
    let promptIdx = -1;
    for (let i = transcript.messages.length - 1; i >= 0; i--) {
      const msg = transcript.messages[i];
      if (msg.role === "user" && msg.text.includes(marker)) {
        promptIdx = i;
        break;
      }
    }
    if (promptIdx < 0) return { seenPrompt: false, text: null };
    const replies: string[] = [];
    for (let i = promptIdx + 1; i < transcript.messages.length; i++) {
      const msg = transcript.messages[i];
      if (msg.role === "user") break;
      if (msg.role !== "assistant") continue;
      const parts = msg.parts
        .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text" && typeof p.text === "string" && p.text.trim().length > 0)
        .map((p) => p.text.trim());
      if (parts.length > 0) replies.push(parts.join("\n\n"));
    }
    return { seenPrompt: true, text: replies.length > 0 ? replies.join("\n\n") : null };
  }
}

const DISK_LIVE_JOIN_WINDOW_MS = 5 * 60_000;

function normalizePromptText(text: string): string {
  return text.trim().replace(/\r\n/g, "\n");
}

function parseIsoMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function prevUserPromptText(messages: ChatTranscript["messages"], beforeIdx: number): string | null {
  for (let i = beforeIdx - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") return normalizePromptText(m.text);
  }
  return null;
}

/**
 * Joins full disk history with the bounded live in-memory transcript without
 * duplicating turns already flushed to disk (even when live IDs and JSONL/SQLite
 * write timestamps differ from `ChatEngine.send()`'s local ID and `nowIso()`).
 */
export function mergeDiskAndLiveTranscript(disk: ChatTranscript, live: ChatTranscript): ChatTranscript {
  if (!disk.messages.length) return live;
  if (!live.messages.length || !live.messages.some((m) => m.role === "user")) {
    return { ...disk, messages: disk.messages.map((m) => ({ ...m, id: `disk:${m.id}` })) };
  }

  let diskEnd = -1;
  let liveStart = -1;

  for (let i = live.messages.length - 1; i >= 0 && diskEnd < 0; i--) {
    const message = live.messages[i];
    if (message.role !== "user") continue;
    const normText = normalizePromptText(message.text);
    const liveMs = parseIsoMs(message.at);

    // Tier 1: exact ID or exact ISO timestamp match with identical text.
    for (let j = disk.messages.length - 1; j >= 0; j--) {
      const prior = disk.messages[j];
      if (prior.role !== "user" || normalizePromptText(prior.text) !== normText) continue;
      if (prior.id === message.id || (Boolean(prior.at) && prior.at === message.at)) {
        diskEnd = j;
        liveStart = i;
        break;
      }
    }
    if (diskEnd >= 0) break;

    // Tier 2: identical normalized prompt text with provider flush timestamp within ±5 min.
    if (liveMs !== null) {
      let bestIdx = -1;
      let bestDelta = Infinity;
      for (let j = disk.messages.length - 1; j >= 0; j--) {
        const prior = disk.messages[j];
        if (prior.role !== "user" || normalizePromptText(prior.text) !== normText) continue;
        const priorMs = parseIsoMs(prior.at);
        if (priorMs === null) continue;
        const delta = Math.abs(priorMs - liveMs);
        if (delta <= DISK_LIVE_JOIN_WINDOW_MS && delta < bestDelta) {
          bestDelta = delta;
          bestIdx = j;
        }
      }
      if (bestIdx >= 0) {
        diskEnd = bestIdx;
        liveStart = i;
        break;
      }
    }

    // Tier 3: timestamp-less fallback (e.g. providers omitting timestamps), preferring matching prior turn context.
    const livePrevText = prevUserPromptText(live.messages, i);
    let fallbackIdx = -1;
    for (let j = disk.messages.length - 1; j >= 0; j--) {
      const prior = disk.messages[j];
      if (prior.role !== "user" || normalizePromptText(prior.text) !== normText) continue;
      const priorMs = parseIsoMs(prior.at);
      if (liveMs !== null && priorMs !== null) continue;
      if (livePrevText !== null && prevUserPromptText(disk.messages, j) === livePrevText) {
        fallbackIdx = j;
        break;
      }
      if (fallbackIdx < 0) fallbackIdx = j;
    }
    if (fallbackIdx >= 0) {
      diskEnd = fallbackIdx;
      liveStart = i;
      break;
    }
  }

  if (diskEnd >= 0 && liveStart >= 0) {
    return {
      ...live,
      messages: [
        ...disk.messages.slice(0, diskEnd).map((m) => ({ ...m, id: `disk:${m.id}` })),
        ...live.messages.slice(liveStart),
      ],
    };
  }

  // No shared user turn found: only prepend disk when it is strictly older than
  // live's earliest user prompt (e.g., evicted old turns + unflushed newest turn).
  const firstLiveUser = live.messages.find((m) => m.role === "user");
  const firstLiveMs = parseIsoMs(firstLiveUser?.at);
  let lastDiskMs: number | null = null;
  for (let j = disk.messages.length - 1; j >= 0; j--) {
    const m = disk.messages[j];
    const ms = m.role === "user" ? parseIsoMs(m.at) : null;
    if (ms !== null) {
      lastDiskMs = ms;
      break;
    }
  }
  if (firstLiveMs !== null && lastDiskMs !== null && lastDiskMs < firstLiveMs) {
    return {
      ...live,
      messages: [
        ...disk.messages.map((m) => ({ ...m, id: `disk:${m.id}` })),
        ...live.messages,
      ],
    };
  }

  return live;
}
