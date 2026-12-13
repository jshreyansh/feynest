import { DEFAULT_CONTEXT_POLICY, contextPolicy, type ContextPolicy } from "../../shared/chat-context";
import { EMPTY_TRANSCRIPT, reduceChat, type ChatTranscript } from "../../shared/chat-transcript";
import { randomUUID } from "node:crypto";
import type { ApprovalDecision, ChatAnswers, ChatAttachment, ChatEvent, ChatSettings } from "../../shared/chat-events";
import { JOB_ID, readableAgentLog, cutOffAll, patchJob, settleRunning, type ChatJob } from "../../shared/chat-jobs";
import { startClaudeDriver, startCodexDriver, startGenericAcpDriver, startOpenCodeDriver, type ChatDriver, type SpawnFn } from "./drivers";
import type { AcpMcpServer } from "./acp-driver";
import { findViewedImage } from "../../shared/viewed-image";
import { startAntigravityDriver } from "./antigravity-driver";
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
  spawn: SpawnFn;
  /** The command, Feynest's bridge wiring and environment for this manager. */
  prepare: (request: ChatStartRequest) => Promise<ChatLaunch>;
  onEvent: (terminalId: string, event: ChatEvent) => void;
  /** A turn ended: telemetry needs to hear it, since stream-json fires no Stop hook. */
  onTurnEnded?: (terminalId: string, sessionId: string | null) => void;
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

interface ChatSession {
  agent: ChatAgent;
  profileId?: string;
  customAgentId?: string;
  accountId?: string;
  driver: ChatDriver | null;
  events: ChatEvent[];
  /** Bounded control state: never replay the full transcript on every send or turn end. */
  control: ChatTranscript;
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
  if (!["session", "context", "context_controls", "context_policy", "compaction", "compacted", "settings", "user_message", "block_start", "turn_ended", "exited", "approval_request", "approval_settled", "question_request", "question_settled", "rate_limit"].includes(event.kind)) return view;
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
    const existing = this.sessions.get(request.terminalId);
    const session: ChatSession = existing ?? { agent: request.agent, profileId: request.profileId, customAgentId: request.customAgentId, accountId: request.accountId, driver: null, events: [], control: EMPTY_TRANSCRIPT, sessionId: request.sessionId, cwd: request.cwd, jobs: this.restoredJobs(request.terminalId), generation: null };
    session.agent = request.agent;
    session.profileId = request.profileId;
    session.customAgentId = request.customAgentId;
    if (request.accountId) session.accountId = request.accountId;
    session.cwd = request.cwd;
    session.sessionId = request.sessionId ?? session.sessionId;
    this.sessions.set(request.terminalId, session);
    const generation = Symbol(request.terminalId);
    session.generation = generation;
    session.autoCompactFailed = false;
    const ownsSession = () => this.sessions.get(request.terminalId) === session && session.generation === generation;
    if (session.sessionId && this.deps.loadHistory && !replaysHistory(request.agent)) {
      try {
        const history = await this.deps.loadHistory(request.agent, session.sessionId, request.profileId, session.accountId);
        if (!ownsSession()) return;
        if (history) { session.events = [...history]; session.control = history.reduce(reduceControl, EMPTY_TRANSCRIPT); }
      } catch (error) {
        this.deps.log?.(`[chat] history for ${request.terminalId} unreadable: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (!ownsSession()) return;
    this.record(request.terminalId, { kind: "context_policy", policy: this.contextPolicyFor(request.terminalId) });
    this.record(request.terminalId, { kind: "context_controls", controls: { compact: false } });
    session.control = { ...session.control, contextStale: true, running: false, approvals: [], questions: [], compaction: null };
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
    const driver =
      request.agent === "codex" ? startCodexDriver(driverOptions)
      : request.agent === "opencode" ? startOpenCodeDriver(driverOptions)
      : request.agent === "antigravity" ? startAntigravityDriver(driverOptions, { fetchQuota: this.deps.fetchAntigravityQuota })
      : request.agent === "custom" ? startGenericAcpDriver(driverOptions, {
          name: launch.acpName ?? request.customAgentId ?? "Custom ACP",
          logPrefix: request.customAgentId ?? "acp",
          mcpServers: launch.acpMcpServers,
        })
      : startClaudeDriver(driverOptions);
    // A synchronous spawn failure may already have ended this generation.
    if (!ownsSession()) return;
    session.driver = driver;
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

  private record(terminalId: string, event: ChatEvent, disconnectReason: "agent" | "restart" = "agent"): void {
    const session = this.sessions.get(terminalId);
    if (!session) return;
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
    }
    if (event.kind === "context" && session.awaitingPostCompactionContext) {
      session.postCompactionContext = event.used;
      session.awaitingPostCompactionContext = false;
    }
    if (event.kind === "turn_ended" || event.kind === "exited") {
      const view = session.control;
      if (view.compaction?.status === "running") this.record(terminalId, { kind: "compaction", compaction: { status: event.kind === "exited" || event.outcome === "interrupted" ? "interrupted" : "failed", error: "The agent ended without confirming compaction." } });
    }
    if (event.kind === "session") session.sessionId = event.sessionId;
    if (event.kind === "exited") {
      session.driver = null;
      session.requestedCompaction = false;
      session.generation = null;
      session.jobs = cutOffAll(session.jobs, (this.deps.now?.() ?? new Date()).toISOString(), disconnectReason);
    }
    if (event.kind === "job") session.jobs = patchJob(session.jobs, event.job, event.at);
    if (event.kind === "jobs_running") session.jobs = settleRunning(session.jobs, event.ids, event.at);
    if (session.jobs !== previousJobs) this.deps.jobState?.set(terminalId, session.jobs.map((job) => ({ ...job })));
    if (event.kind === "rate_limit") this.deps.limits?.set(chatLimitScope(session.agent, session.profileId, session.customAgentId, session.accountId), event);
    if (event.kind === "history") {
      // Replaces the conversation held; what the agent said about itself stays.
      const incoming = new Set(event.events.map((e) => e.kind));
      session.events = [...event.events, ...session.events.filter((e) => KEPT_ACROSS_HISTORY.has(e.kind) && !(incoming.has(e.kind) && (e.kind === "context" || e.kind === "context_controls")))];
      session.control = session.events.reduce(reduceControl, EMPTY_TRANSCRIPT);
      this.deps.onEvent(terminalId, event);
      return;
    }
    session.control = reduceControl(session.control, event);
    appendEvent(session.events, event);
    this.deps.onEvent(terminalId, event);
    this.releaseHeld(terminalId, session);
    if (event.kind === "turn_ended" && !event.housekeeping) this.deps.onTurnEnded?.(terminalId, session.sessionId);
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
    for (const message of held) this.send(terminalId, message.text, message.attachments);
  }

  /**
   * Sends the person's message and its files. False when no agent is running
   * for this manager. While it compacts the message is held, not refused, and
   * goes when compaction ends (or with the next driver if the agent exits).
   */
  send(terminalId: string, text: string, attachments: readonly ChatAttachment[] = []): boolean {
    const session = this.sessions.get(terminalId);
    if (!session?.driver) return false;
    if (text.trim() === "/compact" && attachments.length === 0) return this.compact(terminalId).ok;
    const view = session.control;
    if (view.compaction?.status === "running") {
      (session.held ??= []).push({ text, attachments: [...attachments] });
      return true;
    }
    this.record(terminalId, {
      kind: "user_message",
      id: randomUUID(),
      text,
      at: (this.deps.now?.() ?? new Date()).toISOString(),
      ...(attachments.length ? { attachments: [...attachments] } : {}),
    });
    session.driver.send(text, attachments);
    return true;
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

  interrupt(terminalId: string): void {
    this.sessions.get(terminalId)?.driver?.interrupt();
  }

  answer(terminalId: string, requestId: string, decision: ApprovalDecision, note?: string): void {
    this.sessions.get(terminalId)?.driver?.answer(requestId, decision, note);
  }

  answerQuestion(terminalId: string, requestId: string, answers: ChatAnswers | null): void {
    this.sessions.get(terminalId)?.driver?.answerQuestion(requestId, answers);
  }

  /** The model, effort or mode the person picked; kept, and set again if the agent restarts. */
  configure(terminalId: string, settings: Partial<ChatSettings>): void {
    const session = this.sessions.get(terminalId);
    if (!session) return;
    session.chosen = { ...session.chosen, ...settings };
    const kept = keptMode(settings.mode);
    if (kept) this.deps.modes?.set(session.agent, kept);
    if (settings.mode) {
      this.deps.log?.(`[chat] ${terminalId} (${session.agent}) mode -> ${settings.mode}`);
      this.deps.modes?.setChat?.(terminalId, chatMode(settings.mode));
    }
    session.driver?.configure(settings);
  }

  /** Stops the agent; the conversation so far is kept for the chat to show. */
  stop(terminalId: string, reason: "agent" | "restart" = "agent"): void {
    const session = this.sessions.get(terminalId);
    if (!session) return;
    const driver = session.driver;
    const active = session.generation !== null;
    // Invalidate before stop(): killing may emit synchronously or much later.
    session.generation = null;
    session.driver = null;
    this.starting.delete(terminalId);
    if (active) this.record(terminalId, { kind: "exited", code: null }, reason);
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
        failure: session.control.failure,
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
}
