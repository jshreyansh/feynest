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
import { findViewedImage } from "../../shared/viewed-image";
import { classifyFailure, FALLBACK_DISABLED, fallbackNotice, failureHeadline, isStaleModel, pickAutoFallbackModel, RETRY_LIMIT, retryable, retryDelay, staleModelNotice, wantsFallback, type ChatFailureKind } from "../../shared/chat-failure";
import { startAntigravityDriver, type AntigravityAnswerStore } from "./antigravity-driver";
import type { AntigravityQuotaFetchResult } from "../../src/types";
import { agentCapabilities, agentReplaysHistory, findAgentAdapter } from "../../shared/agent-adapters";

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

interface AskLedgerEntry {
  state: "open" | "settled";
  outcome?: AskOutcome;
  kind: "question" | "approval";
  stamp: AskStamp;
  afterTurn?: boolean;
}

interface ChatSession {
  agent: ChatAgent;
  profileId?: string;
  customAgentId?: string;
  accountId?: string;
  driver: ChatDriver | null;
  events: ChatEvent[];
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
  /** Sent while it compacted: they go, in order, once compaction ends or a new driver starts. */
  held?: { text: string; attachments: readonly ChatAttachment[] }[];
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
const KEPT_ACROSS_HISTORY: ReadonlySet<ChatEvent["kind"]> = new Set(["session", "capabilities", "settings", "rate_limit", "context", "usage", "context_controls", "context_policy"]);

/** Events kept per chat; the oldest go first. Deltas are merged, so this is a long conversation. */
const MAX_EVENTS = 20_000;

/** Adds an event, merging it into the last one when both are deltas of the same block. */
export function appendEvent(events: ChatEvent[], event: ChatEvent): void {
  if (event.kind === "usage") {
    const at = events.findIndex((e) => e.kind === "usage" && e.usage.id === event.usage.id);
    if (at >= 0) { events[at] = event; return; }
  }
  const last = events[events.length - 1];
  if (event.kind === "retry" && last?.kind === "retry") {
    events[events.length - 1] = event;
    return;
  }
  if (last && last.kind === event.kind && "key" in last && "key" in event && last.key === event.key) {
    if (event.kind === "text_delta" && last.kind === "text_delta") {
      events[events.length - 1] = { ...last, text: last.text + event.text };
      return;
    }
    if (event.kind === "thinking_delta" && last.kind === "thinking_delta") {
      events[events.length - 1] = { ...last, text: last.text + event.text };
      return;
    }
    if (event.kind === "tool_input_delta" && last.kind === "tool_input_delta") {
      events[events.length - 1] = { ...last, json: last.json + event.json };
      return;
    }
  }
  events.push(event);
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
}

function reduceControl(view: ChatTranscript, event: ChatEvent): ChatTranscript {
  if (view.retry && (event.kind === "text_delta" || event.kind === "thinking_delta" || event.kind === "tool_result")) {
    return { ...view, retry: null };
  }
  if (!["session", "context", "context_controls", "context_policy", "compaction", "compacted", "settings", "user_message", "block_start", "turn_ended", "exited", "approval_request", "approval_settled", "question_request", "question_settled", "rate_limit", "started", "retry", "fallback_model", "capabilities"].includes(event.kind)) return view;
  const next = reduceChat(view, event);
  return { ...next, messages: [], usage: {}, jobs: [] };
}

export class ChatEngine {
  private readonly sessions = new Map<string, ChatSession>();
  private readonly starting = new Map<string, Promise<void>>();

  constructor(private readonly deps: ChatEngineDeps) {}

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
    // History replacement and event trimming must not replace the folded jobs.
    return [
      ...(session?.events ?? []).filter((e) => e.kind !== "job" && e.kind !== "jobs_running"),
      ...this.jobs(terminalId).map((job): ChatEvent => ({ kind: "job", job })),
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
    const session: ChatSession = existing ?? {
      agent: request.agent,
      profileId: request.profileId,
      customAgentId: request.customAgentId,
      accountId: request.accountId,
      driver: null,
      events: [],
      control: EMPTY_TRANSCRIPT,
      run: 0,
      askLedger: new Map(),
      sessionId: request.sessionId,
      cwd: request.cwd,
      jobs: this.restoredJobs(request.terminalId),
      generation: null,
    };
    session.run += 1;
    session.agent = request.agent;
    session.profileId = request.profileId;
    session.customAgentId = request.customAgentId;
    if (request.accountId) session.accountId = request.accountId;
    session.cwd = request.cwd;
    session.sessionId = cloudLocation ? cloudLocation.cloudSessionId ?? null : request.sessionId ?? session.sessionId;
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
          session.events = [...history];
          session.control = history.reduce(reduceControl, EMPTY_TRANSCRIPT);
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
      session.askLedger.set(`${session.run}:${q.requestId}`, { state: "open", kind: "question", stamp, afterTurn: true });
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
    const driverOptions = {
      command: launch.command,
      bridgeArgs: launch.bridgeArgs,
      cwd: request.cwd,
      ...(launch.extraRoots ? { extraRoots: launch.extraRoots } : {}),
      ...(launch.memoryBrief !== undefined ? { memoryBrief: launch.memoryBrief } : {}),
      env: launch.env,
      sessionId: session.sessionId,
      spawn: this.deps.spawn,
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
    this.releaseHeld(request.terminalId, session);
  }

  private ledgerKey(session: ChatSession, requestId: string): string {
    return `${session.run}:${requestId}`;
  }

  private settleOpenLedger(session: ChatSession, predicate: (entry: AskLedgerEntry) => boolean, outcome: AskOutcome): void {
    const prefix = `${session.run}:`;
    for (const [key, entry] of session.askLedger) {
      if (!key.startsWith(prefix) || entry.state !== "open") continue;
      if (!predicate(entry)) continue;
      entry.state = "settled";
      entry.outcome = outcome;
    }
  }

  private record(terminalId: string, event: ChatEvent, disconnectReason: "agent" | "restart" = "agent"): void {
    const session = this.sessions.get(terminalId);
    if (!session) return;
    const cloud = this.deps.cloudRegistry?.get(terminalId);
    if (cloud?.location.kind === "vendor_cloud") {
      if (event.kind === "session") this.deps.cloudRegistry?.update(terminalId, { cloudSessionId: event.sessionId });
      if (event.kind === "exited") this.deps.cloudRegistry?.update(terminalId, {
        observation: { attachment: "detached", certainty: "last_known", ...(event.error ? { remoteState: "unknown", reason: event.error } : {}) },
      });
    }
    // Ask ledger gate: runs BEFORE reducing, recording, or broadcasting so a
    // settled request can never reopen or leak to any surface.
    if (event.kind === "question_request" || event.kind === "approval_request") {
      const lkey = this.ledgerKey(session, event.requestId);
      const existing = session.askLedger.get(lkey);
      if (existing?.state === "settled") {
        this.deps.log?.(`[chat] dropped reopened ${event.kind} ${event.requestId} on ${terminalId} (already ${existing.outcome ?? "settled"})`);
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
          kind: event.kind === "question_request" ? "question" : "approval",
          stamp,
          ...(event.kind === "question_request" && event.afterTurn ? { afterTurn: true } : {}),
        });
        event = { ...event, ask: stamp };
      }
    } else if (event.kind === "question_settled" || event.kind === "approval_settled") {
      const lkey = this.ledgerKey(session, event.requestId);
      const existing = session.askLedger.get(lkey);
      const outcome: AskOutcome = event.outcome ?? "answered";
      if (existing) {
        if (existing.state === "settled") return;
        existing.state = "settled";
        existing.outcome = outcome;
        // Codex settles all server requests (including questions) via approval_settled:
        // normalize to question_settled when the open ask was a question.
        if (existing.kind === "question" && event.kind === "approval_settled") {
          event = { kind: "question_settled", requestId: event.requestId, outcome };
        } else {
          event = { ...event, outcome };
        }
      }
    } else if (event.kind === "user_message" && !event.answersAsk) {
      this.settleOpenLedger(session, (e) => e.kind === "question" && !!e.afterTurn, "answered");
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
    if (event.kind === "session") session.sessionId = event.sessionId;
    if (event.kind === "exited") {
      this.settleOpenLedger(session, () => true, "cancelled");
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
      session.events = [...event.events, ...session.events.filter((e) => KEPT_ACROSS_HISTORY.has(e.kind) && !(incoming.has(e.kind) && (e.kind === "context" || e.kind === "context_controls")))];
      // What was said before is over, however the record of it ends: the same
      // as the chat shows it (reduceChat's "history").
      session.control = { ...session.events.reduce(reduceControl, EMPTY_TRANSCRIPT), running: false, approvals: [] };
      const nowIso = (this.deps.now?.() ?? new Date()).toISOString();
      if (session.control.questions.length > 0) {
        session.control = {
          ...session.control,
          questions: session.control.questions.map((q) => {
            const stamp: AskStamp = q.ask ?? { key: `${terminalId}:${session.run}:${q.requestId}`, at: nowIso };
            session.askLedger.set(this.ledgerKey(session, q.requestId), { state: "open", kind: "question", stamp, afterTurn: q.afterTurn });
            session.driver?.restoreAsyncQuestion?.(q);
            return { ...q, ask: stamp };
          }),
        };
      }
      this.deps.onEvent(terminalId, event);
      if (pendingBeforeHistory.length > 0) {
        const replayedIds = new Set(
          event.events.filter((e): e is Extract<ChatEvent, { kind: "user_message" }> => e.kind === "user_message").map((e) => e.id),
        );
        let reapplied = false;
        for (const msg of pendingBeforeHistory) {
          if (replayedIds.has(msg.id)) continue;
          session.control = reduceControl(session.control, msg);
          appendEvent(session.events, msg);
          this.deps.onEvent(terminalId, msg);
          reapplied = true;
        }
        if (reapplied) this.tellTurn(terminalId, session);
      }
      return;
    }
    if (session.awaitingHistory && event.kind === "user_message") {
      (session.preHistoryUserMessages ??= []).push(event);
    }
    event = this.watchTurn(terminalId, session, event);
    if (event.kind === "turn_ended" && !event.housekeeping) {
      const dropOutcome: AskOutcome = event.outcome === "success" ? "expired" : "cancelled";
      this.settleOpenLedger(
        session,
        (e) => e.kind === "approval" || !e.afterTurn || event.outcome !== "success",
        dropOutcome,
      );
      session.ended = endedAs(event);
    }
    else if (event.kind === "exited" && session.turnTold && session.turnTold.state !== "ended") {
      session.ended = session.stopping ? { state: "ended", outcome: "aborted" } : { state: "ended", outcome: "error", error: event.error ?? event.failure?.raw ?? "The agent stopped unexpectedly." };
    }
    session.control = reduceControl(session.control, event);
    appendEvent(session.events, event);
    this.deps.onEvent(terminalId, event);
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
    // Before what was held goes: that starts the next turn.
    this.tellTurn(terminalId, session);
    if (event.kind === "exited" && session.live) {
      session.live = false;
      this.deps.onRuntime?.(terminalId, false);
    }
    this.releaseHeld(terminalId, session);
    if (event.kind === "turn_ended" && event.outcome === "success") {
      // Let native queues and the renderer's queued messages settle first. Recheck
      // generation and activity when executing, never interrupt a newly started turn.
      const generation = session.generation;
      setTimeout(() => {
        if (!generation || this.sessions.get(terminalId) !== session || session.generation !== generation || session.autoCompactFailed) return;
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

  /** Messages held during a compaction go once it and its turn have ended and an agent is running. */
  private releaseHeld(terminalId: string, session: ChatSession): void {
    if (!session.held?.length || !session.driver || session.control.compaction?.status === "running" || session.control.running) return;
    const held = session.held;
    session.held = [];
    // `onUserTurn` already fired when the message was first accepted into `held`.
    for (const message of held) this.send(terminalId, message.text, message.attachments, { fromHost: true });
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
   * chat. While it compacts the message is held, not refused, and goes when
   * compaction ends (or with the next driver if the agent exits).
   * Pass `{ fromHost: true }` for automated host wakes so they don't clear
   * a user Stop pause.
   */
  send(
    terminalId: string,
    text: string,
    attachments: readonly ChatAttachment[] = [],
    opts?: { fromHost?: boolean },
  ): boolean {
    const session = this.sessions.get(terminalId);
    if (!session?.driver) return false;
    if (text.trim() === "/compact" && attachments.length === 0) return this.compact(terminalId).ok;
    if (!opts?.fromHost) this.deps.onUserTurn?.(terminalId);
    const view = session.control;
    if (view.compaction?.status === "running") {
      (session.held ??= []).push({ text, attachments: [...attachments] });
      return true;
    }
    // A new message calls off a retry of the last one, and the work goes on with it.
    this.holdingTurn(session, () => this.cancelRetry(terminalId, session, "new message"));
    session.retry = undefined;
    this.record(terminalId, {
      kind: "user_message",
      id: randomUUID(),
      text,
      at: (this.deps.now?.() ?? new Date()).toISOString(),
      ...(attachments.length ? { attachments: [...attachments] } : {}),
    });
    const rehydration = session.pendingRehydrationNote;
    session.pendingRehydrationNote = undefined;
    const driverText = rehydration ? `${rehydration}\n\n${text}` : text;
    session.driver.send(driverText, attachments);
    return true;
  }

  /**
   * Sends a message immediately: on ACP drivers that cannot steer mid-turn,
   * cancels the open prompt first and dispatches this message as soon as the
   * cancelled prompt settles (via `releaseHeld`, keeping transcript ordering
   * and `turnWatch` exact). On steering drivers, steers immediately.
   */
  sendNow(terminalId: string, text: string, attachments: readonly ChatAttachment[] = []): boolean {
    const session = this.sessions.get(terminalId);
    if (!session?.driver) return false;
    if (text.trim() === "/compact" && attachments.length === 0) return this.compact(terminalId).ok;
    this.deps.onUserTurn?.(terminalId);
    if (session.driver.interruptAndSend && session.control.running) {
      this.holdingTurn(session, () => this.cancelRetry(terminalId, session, "new message"));
      session.retry = undefined;
      (session.held ??= []).push({ text, attachments: [...attachments] });
      session.driver.interrupt();
      return true;
    }
    return this.send(terminalId, text, attachments);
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
    if (session.held?.length && session.control.compaction?.status !== "running") session.held = [];
    if (session.awaitingHistory && session.preHistoryUserMessages?.length) {
      const dropped = session.preHistoryUserMessages.map((m) => m.text);
      session.preHistoryUserMessages = undefined;
      this.deps.onPreHistoryInterrupted?.(terminalId, dropped);
    } else if (session.awaitingHistory) {
      session.preHistoryUserMessages = undefined;
    }
    const waiting = !!session.retry?.timer;
    this.cancelRetry(terminalId, session, "stopped");
    session.retry = undefined;
    // Waiting, there's no turn to stop; the agent isn't told anything.
    if (!waiting || session.control.running) session.driver?.interrupt();
  }

  answer(terminalId: string, requestId: string, decision: ApprovalDecision, note?: string): SettleAskResult {
    const session = this.sessions.get(terminalId);
    if (!session) return { ok: false, reason: "gone" };
    const lkey = this.ledgerKey(session, requestId);
    const entry = session.askLedger.get(lkey);
    if (entry?.state === "settled") return { ok: false, reason: "already_settled", outcome: entry.outcome ?? "answered" };
    if (!session.driver) return { ok: false, reason: "gone" };
    const syntheticPlan = requestId.startsWith("codex-plan-") || requestId.startsWith("acp-plan-");
    if (!entry && !syntheticPlan) return { ok: false, reason: "gone" };
    const status = session.driver.answer(requestId, decision, note);
    if (status === "gone") {
      if (entry) this.record(terminalId, { kind: "approval_settled", requestId, outcome: "expired" });
      return { ok: false, reason: "gone" };
    }
    if (!entry) {
      session.askLedger.set(lkey, {
        state: "settled",
        outcome: "answered",
        kind: "approval",
        stamp: { key: `${terminalId}:${session.run}:${requestId}`, at: (this.deps.now?.() ?? new Date()).toISOString() },
      });
    } else if (entry.state === "open") {
      this.record(terminalId, { kind: "approval_settled", requestId, outcome: "answered" });
    }
    return { ok: true, outcome: "answered" };
  }

  answerQuestion(terminalId: string, requestId: string, answers: ChatAnswers | null): SettleAskResult {
    const session = this.sessions.get(terminalId);
    if (!session) return { ok: false, reason: "gone" };
    const entry = session.askLedger.get(this.ledgerKey(session, requestId));
    if (entry?.state === "settled") return { ok: false, reason: "already_settled", outcome: entry.outcome ?? "answered" };
    if (!entry || !session.driver) return { ok: false, reason: "gone" };
    const status = session.driver.answerQuestion(requestId, answers);
    const outcome = answers === null ? "skipped" : "answered";
    if (status === "gone") {
      this.record(terminalId, { kind: "question_settled", requestId, outcome: "expired" });
      return { ok: false, reason: "gone" };
    }
    if (entry.state === "open") {
      this.record(terminalId, { kind: "question_settled", requestId, outcome });
    }
    return { ok: true, outcome };
  }

  /** Every chat's currently open approvals and questions, for initial dock hydration (T-114). */
  openAsks(): OpenAsk[] {
    const fallbackAt = (this.deps.now ?? (() => new Date()))().toISOString();
    const list: OpenAsk[] = [];
    for (const [terminalId, session] of this.sessions.entries()) {
      const t = session.control;
      for (const approval of t.approvals) {
        list.push({
          key: approval.ask?.key ?? `${terminalId}:0:${approval.requestId}`,
          terminalId,
          requestId: approval.requestId,
          at: approval.ask?.at ?? fallbackAt,
          blocking: true,
          kind: "approval",
          approval,
        });
      }
      for (const question of t.questions) {
        list.push({
          key: question.ask?.key ?? `${terminalId}:0:${question.requestId}`,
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
    this.stop(terminalId);
    this.sessions.delete(terminalId);
    this.deps.jobState?.delete(terminalId);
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

  /** Reduced transcript view for one chat (used by Notch Mini-Chat). */
  transcriptOf(terminalId: string): ChatTranscript | null {
    const session = this.sessions.get(terminalId);
    if (!session) return null;
    return session.events.reduce(reduceChat, EMPTY_TRANSCRIPT);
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
