import fs from "node:fs";
import { maskSecrets } from "../shared/secret-mask";
import path from "node:path";
import { AssignmentManager } from "../axiom/src/assignment/manager.ts";
import type { AssignmentRecord } from "../axiom/src/assignment/types.ts";
import { validateRunResult } from "../axiom/src/protocol.ts";
import {
  loadWorkbench,
  type WorkbenchRecord,
} from "../axiom/src/workflow-store.ts";
import { getProcessSnapshot, listeningAncestorPids, readListeningPids, type ProcessSnapshot } from "./process-detector.ts";
import { classifyTerminalJobs, hasRuntime, isLive, parseClaudeTranscriptBackgroundJobs, shellJobCommandFor, type ActivityJob, type ChatTurn } from "../shared/agent-activity.ts";
import {
  extractOpenCodeFirstUserPrompt,
  isOpenCodeProvider,
  readOpenCodeActiveTerminalJobs,
  readOpenCodeSessionTelemetry,
} from "./opencode-session.ts";
import { readAntigravitySessionTelemetry } from "./antigravity-session.ts";
import { TurnClock, type SavedTurn } from "./turn-clock.ts";
import { parseSessionTelemetryLine, readCodexThreadTitle } from "./session-watcher.ts";
import type {
  NormalizedSessionTelemetryEvent,
  SessionAttachConfidence,
  TelemetryDerivedStatus,
  TelemetryEvent,
  TelemetryEventPage,
  TelemetryProcessInfo,
  TelemetryProvider,
  TelemetryTaskStatus,
  TelemetryTaskStatusSource,
  TelemetryTurnState,
  TerminalTelemetrySnapshot,
  WorkflowTelemetrySnapshot,
} from "../shared/telemetry.ts";
import type { SessionInfo } from "../shared/sessions.ts";
import { draftAfterInput, terminalCompactBlocker, type TerminalCompactBlocker } from "../shared/context-size.ts";
import { TerminalFailureScanner } from "../shared/terminal-failure.ts";
import {
  CLAUDE_PRE_TOOL_USE_FALLBACK_MS,
  CODEX_PRE_TOOL_USE_AWAITING_INPUT_MS,
  DEFAULT_CLAUDE_STALL_MS,
  DEFAULT_CODEX_STALL_MS,
  DEFAULT_KIMI_STALL_MS,
  DEFAULT_PROCESS_POLL_INTERVAL_MS,
  DEFAULT_SESSION_HEARTBEAT_MS,
  DEFAULT_SESSION_POLL_INTERVAL_MS,
  PRE_TOOL_USE_STALE_RESET_MS,
  TOOL_STILL_DRAWING_MS,
} from "../shared/lifecycleThresholds.ts";

const DEFAULT_EVENT_LIMIT = 200;

interface ActiveToolCall {
  callId: string;
  toolName?: string;
  eventType: string;
  startedAt: string;
}

interface TerminalState {
  id: string;
  activeToolCalls: Map<string, ActiveToolCall>;
  events: TelemetryEvent[];
  nextEventId: number;
  lastTerminalTurnAtMs: number | null;
  lastContractKey: string | null;
  lastHookToolAt: number;
  lastProcessKey: string | null;
  pendingPreToolUse: boolean;
  pendingPreToolUseAt: number;
  /** The pending PreToolUse came after the turn had ended: no prompt started it. */
  pendingPreToolUseAfterTurn: boolean;
  /** This Codex sends PermissionRequest: a long tool is just long, not a missed approval (T-35). */
  permissionHook: boolean;
  awaitingInputTimer: NodeJS.Timeout | null;
  lastTokenTotal: number | null;
  /** Events already read from OpenCode's or agy's database. */
  openCodeEventKeys: Set<string>;
  /** agy's conversation status at the last read: a change to RUNNING starts a turn. */
  antigravityStatus: string | null;
  processPollTimer: NodeJS.Timeout | null;
  ptyId: number | null;
  sessionFile: string | null;
  sessionPollTimer: NodeJS.Timeout | null;
  sessionReadInFlight: boolean;
  sessionRemainder: string;
  /** True while skipping the remainder of a single line exceeding MAX_SESSION_REMAINDER_BYTES. */
  discardingOversizedLine: boolean;
  /** Prevents re-scanning the session head for first_user_prompt on every poll tick. */
  firstPromptScannedOnce: boolean;
  sessionWatcher: fs.FSWatcher | null;
  /** OpenCode's or agy's -wal file, watched directly; see startSessionTracking. */
  sessionWalWatcher: fs.FSWatcher | null;
  /** A watcher-triggered read waiting to run; see startSessionTracking. */
  sessionWatchTimer: ReturnType<typeof setTimeout> | null;
  /** Numbers its turns. */
  turns: TurnClock;
  /** Replaying a newly attached session's history; see primeSessionFromTail. */
  priming: boolean;
  /** When its process began (ms): what its session said before that, another process did. */
  ptySince: number | null;
  /** When Feynest started watching this terminal (ms). */
  watchingSince: number;
  /** The attached session's title as last seen; Claude repeats it every turn. */
  sessionTitle: string | null;
  /** When Codex's thread name was last read (ms); it lives in Codex's state database, not the session file. */
  codexTitleReadAtMs: number;
  /** Something typed in the terminal and not yet sent (T-16): Feynest never types over it. */
  draftPending: boolean;
  /** When Feynest last typed /compact here (T-16): busy until the boundary arrives, or for at most COMPACT_PENDING_MS. */
  compactRequestedAtMs: number | null;
  sessionOffset: number;
  shellPid: number | null;
  /** Registered as an agent's terminal, not a plain shell (T-107). */
  agentTerminal: boolean;
  /** Reads an agent terminal's output for failures it prints; made on first output. */
  outputScanner: TerminalFailureScanner | null;
  /** In a chat: its turn as the chat's engine knows it, which outranks what hooks and timers guess. */
  chatTurn: ChatTurn | null;
  /** Claude's subagents started in a turn and not reported finished: id to type and when last heard from (ms). */
  openSubagents: Map<string, { type: string | null; at: number }>;
  /** Descendant PIDs (expanded to ancestor wrappers) listening on a TCP port (service hint). */
  listeningPids: Set<number>;
  snapshot: TerminalTelemetrySnapshot;
}

interface RegisterTerminalInput {
  terminalId: string;
  worktreePath: string;
  provider?: TelemetryProvider;
  workflowId?: string;
  assignmentId?: string;
  repoPath?: string;
  ptyId?: number | null;
  shellPid?: number | null;
  /** It runs an agent (any but a plain shell): its output is read for failures it prints (T-107). */
  agentTerminal?: boolean;
  /** Its process is about to start: registering it doesn't read as one that exited. */
  moving?: boolean;
}

interface UpdateTerminalInput {
  terminalId: string;
  worktreePath?: string;
  provider?: TelemetryProvider;
  workflowId?: string;
  assignmentId?: string;
  repoPath?: string;
  ptyId?: number | null;
  shellPid?: number | null;
}

interface SessionAttachInput {
  terminalId: string;
  provider: TelemetryProvider;
  sessionId: string;
  confidence: SessionAttachConfidence;
  sessionFile?: string;
  at?: string;
}

interface ContractState {
  resultExists: boolean;
  resultValid?: boolean;
  contractActivityAt?: string;
}

function isoNow(now: () => number): string {
  return new Date(now()).toISOString();
}

function cloneSnapshot(
  snapshot: TerminalTelemetrySnapshot,
): TerminalTelemetrySnapshot {
  return {
    ...snapshot,
    descendant_processes: snapshot.descendant_processes.map((process) => ({
      ...process,
    })),
  };
}

function latestIso(...values: Array<string | undefined>): string | undefined {
  return values
    .filter((value): value is string => typeof value === "string")
    .sort()
    .at(-1);
}

function safeMtime(filePath: string): string | undefined {
  try {
    return new Date(fs.statSync(filePath).mtimeMs).toISOString();
  } catch {
    return undefined;
  }
}

function summarizeProcesses(processes: TelemetryProcessInfo[]): string {
  return JSON.stringify(
    processes.map((process) => ({
      pid: process.pid,
      command: process.command,
      cli_type: process.cli_type ?? null,
    })),
  );
}

function isTerminalTurnState(state: TelemetryTurnState): boolean {
  return state === "turn_complete" || state === "turn_aborted";
}

function isActiveTurnState(state: TelemetryTurnState): boolean {
  return (
    state === "thinking" ||
    state === "in_turn" ||
    state === "tool_running" ||
    state === "tool_pending"
  );
}

function isClaudeToolResultEvent(
  event: NormalizedSessionTelemetryEvent,
): boolean {
  return event.event_type === "tool_result" && event.role === "user";
}

function shouldMarkClaudeNotificationAwaitingInput(
  event: {
    notification_type?: unknown;
    message?: unknown;
  },
  pendingPreToolUse: boolean,
): boolean {
  const notificationType =
    typeof event.notification_type === "string"
      ? event.notification_type
      : undefined;

  if (
    notificationType === "permission_prompt" ||
    notificationType === "elicitation_dialog"
  ) {
    return true;
  }

  if (
    notificationType === "idle_prompt" ||
    notificationType === "auth_success"
  ) {
    return false;
  }

  if (pendingPreToolUse) {
    return true;
  }

  const message =
    typeof event.message === "string" ? event.message.toLowerCase() : "";
  return (
    message.includes("needs your permission") ||
    message.includes("requires your permission")
  );
}

function sentWhileWatching(at: string | undefined, watchingSince: number): boolean {
  const ms = at ? new Date(at).getTime() : Number.NaN;
  return Number.isFinite(ms) && ms >= watchingSince;
}

/**
 * Agents whose session is a row in a SQLite database it writes through a
 * -wal file (OpenCode, agy), rather than a transcript file it appends to.
 */
function isSqliteSessionProvider(provider: TelemetryProvider): boolean {
  return provider === "opencode" || provider === "antigravity";
}

/** How long OpenCode database events are gathered before one read. */
const OPENCODE_WATCH_COALESCE_MS = 500;

function toSessionProvider(
  provider: TelemetryProvider,
): "claude" | "codex" | "kimi" | "wuu" | "opencode" | null {
  if (
    provider === "claude" ||
    provider === "codex" ||
    provider === "kimi" ||
    provider === "wuu" ||
    provider === "opencode"
  ) {
    return provider;
  }
  return null;
}

/**
 * Whether its turn comes from a chat's engine rather than being read from a
 * terminal: no heartbeat, output or stall heuristic applies. The same while
 * it moves with nothing running.
 */
function turnIsKnown(snapshot: TerminalTelemetrySnapshot): boolean {
  return snapshot.chat_alive === true || (!snapshot.pty_alive && snapshot.moving === true);
}

export function deriveTelemetryStatus(
  snapshot: TerminalTelemetrySnapshot,
  nowMs = Date.now(),
  stallThresholdMs?: number,
  sessionHeartbeatMs = DEFAULT_SESSION_HEARTBEAT_MS,
): TelemetryDerivedStatus {
  const effectiveStallThresholdMs =
    stallThresholdMs ??
    (snapshot.provider === "codex"
      ? DEFAULT_CODEX_STALL_MS
      : snapshot.provider === "kimi"
        ? DEFAULT_KIMI_STALL_MS
        : DEFAULT_CLAUDE_STALL_MS);

  if (!isLive(snapshot)) {
    return "exited";
  }

  // In a chat, or between a chat and a terminal, the turn is known, not guessed.
  if (turnIsKnown(snapshot)) {
    if (snapshot.turn_state === "turn_complete" && snapshot.last_hook_error) return "error";
    if (snapshot.turn_state === "turn_complete" && snapshot.assignment_id && !snapshot.result_exists) return "awaiting_contract";
    return isActiveTurnState(snapshot.turn_state) || snapshot.turn_state === "awaiting_input" ? "progressing" : "idle";
  }

  // The agent printed that its turn failed (T-107): signed out, model, quota, service.
  if (snapshot.output_failure) {
    return "error";
  }

  if (
    snapshot.provider === "unknown" &&
    !snapshot.workflow_id &&
    !snapshot.session_attached
  ) {
    return "idle";
  }

  if (snapshot.turn_state === "turn_complete" && snapshot.last_hook_error) {
    return "error";
  }

  if (
    snapshot.turn_state === "turn_complete" &&
    snapshot.assignment_id &&
    !snapshot.result_exists
  ) {
    return "awaiting_contract";
  }

  if (
    snapshot.turn_state === "turn_complete" ||
    snapshot.turn_state === "turn_aborted"
  ) {
    return "idle";
  }

  if (
    !snapshot.session_attached &&
    !snapshot.last_input_at &&
    !snapshot.last_output_at &&
    !snapshot.last_meaningful_progress_at
  ) {
    return "starting";
  }

  // Hard evidence from hooks: tool calls are actively running
  if (snapshot.active_tool_calls > 0) {
    return "progressing";
  }

  if (
    snapshot.turn_state === "thinking" ||
    snapshot.turn_state === "tool_running" ||
    snapshot.turn_state === "tool_pending" ||
    snapshot.turn_state === "awaiting_input" ||
    !!snapshot.foreground_tool
  ) {
    return "progressing";
  }

  // Codex doesn't emit "thinking" — in_turn with an attached session
  // means the model is reasoning between tool calls.  Guard with a
  // recency check so stale sessions (e.g. CLI crashed without Stop
  // hook) don't stay "progressing" forever.
  if (snapshot.turn_state === "in_turn" && snapshot.session_attached) {
    const anchor =
      snapshot.last_session_event_at ?? snapshot.last_meaningful_progress_at;
    if (anchor) {
      const anchorMs = new Date(anchor).getTime();
      if (Number.isFinite(anchorMs) && nowMs - anchorMs <= sessionHeartbeatMs) {
        return "progressing";
      }
    }
  }

  if (snapshot.last_session_event_at) {
    const lastSessionEventMs = new Date(
      snapshot.last_session_event_at,
    ).getTime();
    if (
      Number.isFinite(lastSessionEventMs) &&
      nowMs - lastSessionEventMs <= sessionHeartbeatMs
    ) {
      return "progressing";
    }
  }

  if (snapshot.last_meaningful_progress_at) {
    const lastProgressMs = new Date(
      snapshot.last_meaningful_progress_at,
    ).getTime();
    if (
      Number.isFinite(lastProgressMs) &&
      nowMs - lastProgressMs <= effectiveStallThresholdMs
    ) {
      return "progressing";
    }
  }

  // PTY output alone isn't evidence of a stall — a freshly-opened Codex
  // or Claude prints a banner before the user has typed anything, and we
  // shouldn't fire the yellow "attention / stall" badge on a terminal
  // that has never even been asked to do work. For agent terminals,
  // require some signal that the agent actually tried to progress.
  // Shell terminals keep the looser behaviour: their ps descendants
  // reliably bump meaningful_progress, and without that, PTY output is
  // the only stall signal we have.
  const isAgentSnapshot =
    snapshot.provider === "claude" ||
    snapshot.provider === "codex" ||
    snapshot.provider === "kimi" ||
    snapshot.provider === "wuu" ||
    snapshot.provider === "opencode" ||
    snapshot.provider === "antigravity";
  const hasAgentActivity =
    !!snapshot.last_session_event_at ||
    snapshot.active_tool_calls > 0 ||
    !!snapshot.last_meaningful_progress_at;
  const stallEligible = !isAgentSnapshot || hasAgentActivity;

  if ((snapshot.last_output_at || snapshot.last_input_at) && stallEligible) {
    return "stall_candidate";
  }

  return "starting";
}

/**
 * A tool's hook can arrive after the session file already shows the turn
 * ended: Claude's PostToolUseFailure for a command that exited 1 came 6 s
 * late (9 Oct). The tool belonged to the turn that ended, so the hook must
 * not reopen it; a new turn starts only with a new prompt.
 */
function turnHasEnded(turnState: TerminalTelemetrySnapshot["turn_state"]): boolean {
  return turnState === "turn_complete" || turnState === "turn_aborted";
}

export function deriveTelemetryTaskStatus(
  snapshot: TerminalTelemetrySnapshot,
  nowMs = Date.now(),
  sessionHeartbeatMs = DEFAULT_SESSION_HEARTBEAT_MS,
): { status: TelemetryTaskStatus; source: TelemetryTaskStatusSource } {
  if (turnIsKnown(snapshot)) {
    const running = isActiveTurnState(snapshot.turn_state) || snapshot.turn_state === "awaiting_input";
    return { status: running ? "running" : "idle", source: "turn_state" };
  }

  if (snapshot.active_tool_calls > 0) {
    return { status: "running", source: "active_tool_calls" };
  }

  if (
    snapshot.turn_state === "tool_running" ||
    snapshot.turn_state === "tool_pending" ||
    snapshot.turn_state === "thinking" ||
    snapshot.turn_state === "awaiting_input" ||
    snapshot.turn_state === "in_turn"
  ) {
    return { status: "running", source: "turn_state" };
  }

  if (
    snapshot.turn_state === "turn_complete" ||
    snapshot.turn_state === "turn_aborted"
  ) {
    return { status: "idle", source: "turn_state" };
  }

  if (snapshot.session_attached && snapshot.last_session_event_at) {
    const lastSessionEventMs = new Date(
      snapshot.last_session_event_at,
    ).getTime();
    if (
      Number.isFinite(lastSessionEventMs) &&
      nowMs - lastSessionEventMs <= sessionHeartbeatMs
    ) {
      return { status: "running", source: "session_heartbeat" };
    }
  }

  if (!snapshot.pty_alive) {
    return { status: "idle", source: "none" };
  }

  return { status: "unknown", source: "none" };
}

/** The agent session a terminal runs, and where the agent keeps it. */
export interface SessionLink {
  provider: TelemetryProvider;
  sessionId: string;
  /** Claude's and Codex's transcript file; OpenCode's database. */
  sessionFile: string | null;
}

/** A background subagent that wrote within this long is still working. */
export const SUBAGENT_ACTIVE_MS = 90_000;

/**
 * Claude keeps a subagent's transcript in `<session>/subagents/agent-*.jsonl`,
 * next to the session file, and writes to it as the subagent works. One run
 * in the background goes on after the parent's turn has ended.
 */
export function claudeSubagentActive(sessionFile: string | undefined, nowMs: number): boolean {
  if (!sessionFile?.endsWith(".jsonl")) return false;
  const dir = path.join(sessionFile.slice(0, -".jsonl".length), "subagents");
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return false; // No subagents in this session.
  }
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    try {
      if (nowMs - fs.statSync(path.join(dir, name)).mtimeMs < SUBAGENT_ACTIVE_MS) return true;
    } catch {
      // Removed while we looked: not working.
    }
  }
  return false;
}

const CLAUDE_BG_TAIL_BYTES = 256 * 1024;

/**
 * Reads the tail of a Claude Code `.jsonl` transcript for active background
 * tasks/shells/monitors that haven't emitted a `<task-notification>` completion.
 */
export function claudeTranscriptBackgroundJobs(sessionFile: string | undefined): ActivityJob[] {
  if (!sessionFile?.endsWith(".jsonl")) return [];
  let fd: number | null = null;
  try {
    const size = fs.statSync(sessionFile).size;
    if (size === 0) return [];
    const readSize = Math.min(CLAUDE_BG_TAIL_BYTES, size);
    const buf = Buffer.alloc(readSize);
    fd = fs.openSync(sessionFile, "r");
    fs.readSync(fd, buf, 0, readSize, size - readSize);
    return parseClaudeTranscriptBackgroundJobs(buf.toString("utf8"));
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error on read-only handle.
      }
    }
  }
}

const HEAD_LINES_FOR_FIRST_PROMPT = 40;
const FIRST_PROMPT_MAX_LENGTH = 100;
export const FIRST_PROMPT_HEAD_MAX_BYTES = 64 * 1024;
export const MAX_DELTA_READ_BYTES = 1024 * 1024;
export const MAX_SESSION_REMAINDER_BYTES = 256 * 1024;
export const MAX_SEEN_EVENT_KEYS = 5_000;

/**
 * Adds a key to an insertion-ordered Set while keeping its size capped at
 * `MAX_SEEN_EVENT_KEYS` by evicting the oldest entries.
 */
export function rememberSeenEventKey(
  seen: Set<string>,
  key: string,
  maxKeys = MAX_SEEN_EVENT_KEYS,
): void {
  if (seen.has(key)) return;
  seen.add(key);
  if (seen.size > maxKeys) {
    const excess = seen.size - maxKeys;
    let removed = 0;
    for (const oldest of seen) {
      seen.delete(oldest);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

/**
 * Pattern that matches auto-injected context messages from both Claude Code
 * and Codex (AGENTS.md, environment context, skills, etc.).  These are sent
 * as role:"user" but are not actual user input.
 */
const INJECTED_CONTEXT_PATTERN =
  /^(?:\s*#\s*AGENTS\.md\s|<(?:environment_context|skill|user_instructions|apps_instructions|skills_instructions|plugins_instructions|collaboration_mode|realtime_conversation|system-reminder)[>\s]|\s*<[a-z][\w-]*[\s>]|\[Request interrupted by user)/;

/**
 * Reads at most `maxBytes` (default 64 KiB) from the head of a file and splits
 * into up to `maxLines` lines, avoiding full-file `readFileSync` on huge JSONLs.
 */
function readBoundedHeadLines(
  filePath: string,
  maxLines: number,
  maxBytes = FIRST_PROMPT_HEAD_MAX_BYTES,
): { lines: string[]; bytesRead: number } {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const buffer = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buffer, 0, maxBytes, 0);
    if (bytesRead <= 0) return { lines: [], bytesRead: 0 };
    const lines = buffer
      .subarray(0, bytesRead)
      .toString("utf-8")
      .split("\n")
      .slice(0, maxLines);
    return { lines, bytesRead };
  } catch {
    return { lines: [], bytesRead: 0 };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error on read-only handle.
      }
    }
  }
}

/**
 * Read the head of a session JSONL file (bounded to 64 KiB) and return the
 * first meaningful user prompt text.  Handles both Claude (`{type:"user",message:…}`)
 * and Codex (`{type:"response_item",payload:{type:"message",role:"user",…}}`)
 * formats.  Provider-agnostic: format is detected per line.
 */
export function extractFirstUserPrompt(
  filePath: string,
  provider?: TelemetryProvider,
  sessionId?: string,
): string | undefined {
  if (provider === "opencode" && sessionId) {
    return extractOpenCodeFirstUserPrompt(filePath, sessionId);
  }
  if (provider === "antigravity") {
    // Read with the rest of the conversation's row; see readAntigravitySessionDelta.
    return undefined;
  }

  const { lines } = readBoundedHeadLines(
    filePath,
    HEAD_LINES_FOR_FIRST_PROMPT,
    FIRST_PROMPT_HEAD_MAX_BYTES,
  );
  if (lines.length === 0) {
    return undefined;
  }

  for (const line of lines) {
    if (!line.trim()) continue;
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(line);
    } catch {
      continue;
    }

    // Claude format: { type: "user", message: { role: "user", content: ... } }
    if (raw.type === "user") {
      // Skip metadata entries (hook output, IDE context, etc.)
      if (raw.isMeta === true || raw.isCompactSummary === true) continue;
      const message = raw.message as Record<string, unknown> | undefined;
      if (!message) continue;
      const text = extractTextFromMessageContent(message.content);
      if (!text || INJECTED_CONTEXT_PATTERN.test(text)) continue;
      return collapseAndTruncate(text, FIRST_PROMPT_MAX_LENGTH);
    }

    // Codex event_msg format: { type: "event_msg", payload: { type: "user_message", message: "..." } }
    if (raw.type === "event_msg") {
      const payload = raw.payload as Record<string, unknown> | undefined;
      if (
        payload?.type === "user_message" &&
        typeof payload.message === "string" &&
        payload.message.trim()
      ) {
        if (INJECTED_CONTEXT_PATTERN.test(payload.message)) continue;
        return collapseAndTruncate(payload.message, FIRST_PROMPT_MAX_LENGTH);
      }
    }

    // Codex response_item format: { type: "response_item", payload: { type: "message", role: "user", content: [...] } }
    if (raw.type === "response_item") {
      const payload = raw.payload as Record<string, unknown> | undefined;
      if (payload?.type === "message" && payload.role === "user") {
        const text = extractTextFromMessageContent(payload.content);
        if (!text || INJECTED_CONTEXT_PATTERN.test(text)) continue;
        return collapseAndTruncate(text, FIRST_PROMPT_MAX_LENGTH);
      }
    }

    if (raw.role === "user") {
      const text = extractTextFromMessageContent(raw.content);
      if (!text || INJECTED_CONTEXT_PATTERN.test(text)) continue;
      return collapseAndTruncate(text, FIRST_PROMPT_MAX_LENGTH);
    }
  }

  return undefined;
}

function extractTextFromMessageContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const entry = block as Record<string, unknown>;
    // Claude: { type: "text", text: "..." }
    if (entry.type === "text" && typeof entry.text === "string")
      return entry.text;
    // Codex: { type: "input_text", text: "..." }
    if (entry.type === "input_text" && typeof entry.text === "string")
      return entry.text;
    if (entry.type === "tool_result") continue;
  }
  return "";
}

function collapseAndTruncate(value: string, maxLength: number): string {
  const normalized = value.trim().replace(/\s+/g, " ");
  if (!normalized) return "";
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function buildBaseSnapshot(
  input: RegisterTerminalInput,
): TerminalTelemetrySnapshot {
  return {
    terminal_id: input.terminalId,
    worktree_path: input.worktreePath,
    provider: input.provider ?? "unknown",
    workflow_id: input.workflowId,
    assignment_id: input.assignmentId,
    repo_path: input.repoPath,
    session_attached: false,
    session_attach_confidence: "none",
    turn_state: "unknown",
    pty_alive: false,
    shell_pid: null,
    descendant_processes: [],
    active_tool_calls: 0,
    task_status: "unknown",
    task_status_source: "none",
    result_exists: false,
    derived_status: "starting",
  };
}

/** A process as telemetry keeps it: every string in it masked (shared/secret-mask.ts). */
export function maskProcess<T extends object>(process: T): T {
  const out = { ...process } as Record<string, unknown>;
  for (const [key, value] of Object.entries(out)) if (typeof value === "string") out[key] = maskSecrets(value);
  return out as T;
}

const COMPACT_PENDING_MS = 5 * 60_000;
/** A subagent that never said it finished, not heard from for this long, isn't counted as working. */
const SUBAGENT_SILENT_MS = 10 * 60_000;
/** How often a Codex thread's name is read from Codex's state database (T-87). */
const CODEX_TITLE_READ_MS = 5_000;

export class TelemetryService {
  private readonly eventLimit: number;
  private readonly now: () => number;
  private readonly processPollIntervalMs: number;
  private readonly sessionPollIntervalMs: number;
  private readonly sessionPrimeBytes: number;
  private readonly stallThresholdMs: number | undefined;
  private readonly sessionHeartbeatMs: number;
  private readonly ptyToTerminal = new Map<number, string>();
  private readonly terminals = new Map<string, TerminalState>();
  private readonly onSnapshotChanged?: (
    terminalId: string,
    snapshot: TerminalTelemetrySnapshot,
  ) => void;
  private readonly onSessionTitle?: (terminalId: string, title: string) => void;
  private readonly codexTitleReader: (sessionId: string) => string | null;
  private readonly onUserPrompt?: (terminalId: string, prompt: { text: string; sessionId: string | null }) => void;
  private readonly onToolUse?: (terminalId: string, tool: string, at: string) => void;
  private readonly onSessionLinked?: (terminalId: string, session: SessionLink) => void;
  private readonly readProcesses: (shellPid: number) => Promise<ProcessSnapshot>;
  private readonly turnStore?: { get(terminalId: string): SavedTurn | null; set(terminalId: string, turn: SavedTurn): void };
  private readonly readListening: (pids: readonly number[]) => Promise<Set<number>>;

  constructor(options?: {
    eventLimit?: number;
    now?: () => number;
    processPollIntervalMs?: number;
    sessionPollIntervalMs?: number;
    sessionPrimeBytes?: number;
    stallThresholdMs?: number;
    sessionHeartbeatMs?: number;
    onSnapshotChanged?: (
      terminalId: string,
      snapshot: TerminalTelemetrySnapshot,
    ) => void;
    /** The agent titled its session (Claude's ai-title), as it happens. */
    onSessionTitle?: (terminalId: string, title: string) => void;
    /** A prompt read from the session store, for harnesses with no prompt hook. */
    onUserPrompt?: (terminalId: string, prompt: { text: string; sessionId: string | null }) => void;
    /** An agent started (or, seen only afterwards, ran) a tool; not called while priming. */
    onToolUse?: (terminalId: string, tool: string, at: string) => void;
    /** A terminal's agent session was found or changed, for the record. */
    onSessionLinked?: (terminalId: string, session: SessionLink) => void;
    /** Reads a Codex thread's own name; Codex's state database unless a test gives one. */
    codexTitleReader?: (sessionId: string) => string | null;
    /** Reads what runs under a terminal's process; `ps` unless a test gives one. */
    readProcesses?: (shellPid: number) => Promise<ProcessSnapshot>;
    readListeningPids?: (pids: readonly number[]) => Promise<Set<number>>;
    /** Keeps turn numbers across app restarts (electron/turn-store.ts). */
    turnStore?: { get(terminalId: string): SavedTurn | null; set(terminalId: string, turn: SavedTurn): void };
  }) {
    this.eventLimit = options?.eventLimit ?? DEFAULT_EVENT_LIMIT;
    this.now = options?.now ?? Date.now;
    this.processPollIntervalMs =
      options?.processPollIntervalMs ?? DEFAULT_PROCESS_POLL_INTERVAL_MS;
    this.sessionPollIntervalMs =
      options?.sessionPollIntervalMs ?? DEFAULT_SESSION_POLL_INTERVAL_MS;
    this.sessionPrimeBytes = options?.sessionPrimeBytes ?? 262_144;
    this.stallThresholdMs = options?.stallThresholdMs;
    this.sessionHeartbeatMs =
      options?.sessionHeartbeatMs ?? DEFAULT_SESSION_HEARTBEAT_MS;
    this.onSnapshotChanged = options?.onSnapshotChanged;
    this.turnStore = options?.turnStore;
    this.onSessionTitle = options?.onSessionTitle;
    this.onUserPrompt = options?.onUserPrompt;
    this.onToolUse = options?.onToolUse;
    this.onSessionLinked = options?.onSessionLinked;
    this.readProcesses = options?.readProcesses ?? getProcessSnapshot;
    this.readListening = options?.readListeningPids ?? readListeningPids;
    this.codexTitleReader = options?.codexTitleReader ?? ((sessionId) => readCodexThreadTitle(sessionId));
  }

  registerTerminal(input: RegisterTerminalInput): TerminalTelemetrySnapshot {
    const state = this.ensureState(input.terminalId, input);
    state.snapshot.worktree_path = input.worktreePath;
    state.snapshot.provider = input.provider ?? state.snapshot.provider;
    state.snapshot.workflow_id = input.workflowId ?? state.snapshot.workflow_id;
    state.snapshot.assignment_id =
      input.assignmentId ?? state.snapshot.assignment_id;
    state.snapshot.repo_path = input.repoPath ?? state.snapshot.repo_path;
    if (input.agentTerminal !== undefined) state.agentTerminal = input.agentTerminal;
    if (input.moving !== undefined) state.snapshot.moving = input.moving;
    if (input.ptyId !== undefined) {
      if (state.ptyId !== null && state.ptyId !== input.ptyId) {
        this.ptyToTerminal.delete(state.ptyId);
      }
      state.ptyId = input.ptyId;
      state.snapshot.pty_alive = input.ptyId !== null;
      if (input.ptyId !== null) {
        this.ptyToTerminal.set(input.ptyId, input.terminalId);
      }
    }
    if (input.shellPid !== undefined) {
      state.shellPid = input.shellPid;
      state.snapshot.shell_pid = input.shellPid;
    }
    return this.getTerminalSnapshot(input.terminalId)!;
  }

  updateTerminal(input: UpdateTerminalInput): TerminalTelemetrySnapshot {
    const state = this.ensureState(input.terminalId);
    if (input.worktreePath !== undefined) {
      state.snapshot.worktree_path = input.worktreePath;
    }
    if (input.provider !== undefined) {
      const previousProvider = state.snapshot.provider;
      const upgradingToAgent =
        previousProvider === "unknown" &&
        (input.provider === "claude" ||
          input.provider === "codex" ||
          input.provider === "kimi" ||
          input.provider === "wuu" ||
          input.provider === "opencode" ||
          input.provider === "antigravity");
      state.snapshot.provider = input.provider;
      if (upgradingToAgent) {
        // Between terminal creation (provider "unknown") and CLI
        // detection upgrading us to an agent type, ps-driven state
        // treats the terminal like a shell: descendant churn bumps
        // last_meaningful_progress_at, and the descendant command
        // leaks into foreground_tool. Once we realise this is an
        // agent, those values are noise — they reflect the agent's
        // infrastructure booting up (MCP daemons, shell wrapper
        // process), not the agent doing work. Leaving them in place
        // persistently traps derived_status in "progressing" even
        // when the agent never received a prompt. Reset them so the
        // agent lifecycle starts from a clean slate and only real
        // signals (session events, hooks) can promote it back to
        // active states.
        state.snapshot.last_meaningful_progress_at = undefined;
        state.snapshot.foreground_tool = undefined;
      }
    }
    state.snapshot.workflow_id = input.workflowId ?? state.snapshot.workflow_id;
    state.snapshot.assignment_id =
      input.assignmentId ?? state.snapshot.assignment_id;
    state.snapshot.repo_path = input.repoPath ?? state.snapshot.repo_path;
    if (input.ptyId !== undefined) {
      if (state.ptyId !== null && state.ptyId !== input.ptyId) {
        this.ptyToTerminal.delete(state.ptyId);
      }
      state.ptyId = input.ptyId;
      state.snapshot.pty_alive = input.ptyId !== null;
      if (input.ptyId !== null) {
        this.ptyToTerminal.set(input.ptyId, input.terminalId);
      }
    }
    if (input.shellPid !== undefined) {
      state.shellPid = input.shellPid;
      state.snapshot.shell_pid = input.shellPid;
    }
    this.updateDerivedStatus(state);
    return cloneSnapshot(state.snapshot);
  }

  recordPtyCreated(input: {
    terminalId: string;
    ptyId: number;
    shellPid?: number | null;
    at?: string;
  }): void {
    const state = this.ensureState(input.terminalId);
    if (state.ptyId !== null && state.ptyId !== input.ptyId) {
      this.ptyToTerminal.delete(state.ptyId);
    }
    state.ptyId = input.ptyId;
    state.shellPid = input.shellPid ?? state.shellPid;
    state.snapshot.shell_pid = state.shellPid;
    state.activeToolCalls.clear();
    state.lastTerminalTurnAtMs = null;
    state.snapshot.pty_alive = true;
    state.snapshot.exit_code = undefined;
    state.snapshot.active_tool_calls = 0;
    const since = Date.parse(input.at ?? "");
    state.ptySince = Number.isFinite(since) ? since : this.now();
    this.endTurnOfAnotherProcess(state);
    // What ran under the last process isn't this one's.
    state.openSubagents.clear();
    state.snapshot.descendant_processes = [];
    this.ptyToTerminal.set(input.ptyId, input.terminalId);
    this.appendEvent(state, input.at, "pty", "pty_created", {
      pty_id: input.ptyId,
      shell_pid: input.shellPid ?? null,
    });
    if (typeof input.shellPid === "number") {
      this.startProcessPolling(input.terminalId, input.shellPid);
    }
    this.updateDerivedStatus(state);
  }

  recordPtyInput(terminalId: string, data: string, at?: string): void {
    const state = this.ensureState(terminalId);
    const timestamp = at ?? isoNow(this.now);
    state.snapshot.last_input_at = timestamp;
    state.draftPending = draftAfterInput(state.draftPending, data);
    // Sent something (Enter): the failure it printed is behind it.
    if (state.snapshot.output_failure && /[\r\n]/.test(data)) state.snapshot.output_failure = undefined;
    this.appendEvent(state, timestamp, "pty", "pty_input", {
      bytes: data.length,
    });
    this.updateDerivedStatus(state);
  }

  /** The terminal a PTY belongs to, as registered; null when none is. */
  terminalForPty(ptyId: number): string | null {
    return this.ptyToTerminal.get(ptyId) ?? null;
  }

  /**
   * T-16: why Feynest may not type the agent's /compact into this terminal
   * now, or null when it may (idle between turns, nothing unsent typed).
   */
  terminalCompactBlocker(terminalId: string, agentRunning: boolean): TerminalCompactBlocker | null {
    const state = this.terminals.get(terminalId);
    if (!state) return "not_attached";
    const blocker = terminalCompactBlocker(state.snapshot, state.draftPending, agentRunning);
    // Claude's /compact doesn't change the turn state: one already asked for
    // is running until its boundary is written.
    if (!blocker && state.compactRequestedAtMs !== null && this.now() - state.compactRequestedAtMs < COMPACT_PENDING_MS) return "busy";
    return blocker;
  }

  /** Feynest typed the agent's /compact into this terminal. */
  noteCompactRequested(terminalId: string): void {
    const state = this.terminals.get(terminalId);
    if (state) state.compactRequestedAtMs = this.now();
  }

  recordPtyInputByPtyId(ptyId: number, data: string, at?: string): void {
    const terminalId = this.ptyToTerminal.get(ptyId);
    if (!terminalId) return;
    this.recordPtyInput(terminalId, data, at);
  }

  recordPtyOutput(terminalId: string, data: string, at?: string): void {
    const state = this.ensureState(terminalId);
    const timestamp = at ?? isoNow(this.now);
    state.snapshot.last_output_at = timestamp;
    this.appendEvent(state, timestamp, "pty", "pty_output", {
      bytes: data.length,
    });
    // An agent's terminal (never a plain shell): what it prints may say its turn failed (T-107).
    if (state.agentTerminal || state.snapshot.provider !== "unknown") {
      const found = (state.outputScanner ??= new TerminalFailureScanner()).feed(data);
      if (found && state.snapshot.output_failure?.line !== found.line) {
        state.snapshot.output_failure = { ...found, at: timestamp };
        this.appendEvent(state, timestamp, "pty", "output_failure", { kind: found.kind, line: found.line });
      }
    }
    this.updateDerivedStatus(state);
  }

  recordPtyOutputByPtyId(ptyId: number, data: string, at?: string): void {
    const terminalId = this.ptyToTerminal.get(ptyId);
    if (!terminalId) return;
    this.recordPtyOutput(terminalId, data, at);
  }

  recordPtyExit(terminalId: string, exitCode: number, at?: string): void {
    const state = this.ensureState(terminalId);
    const timestamp = at ?? isoNow(this.now);
    if (state.ptyId !== null) {
      this.ptyToTerminal.delete(state.ptyId);
    }
    state.ptyId = null;
    state.activeToolCalls.clear();
    state.lastTerminalTurnAtMs = null;
    state.snapshot.pty_alive = false;
    state.openSubagents.clear();
    // Stopped so its agent can go on in the chat: its turn ends here, and how
    // the process went isn't news.
    if (state.snapshot.moving) this.endTurnOfAnotherProcess(state);
    state.snapshot.exit_code = state.snapshot.moving || state.snapshot.chat_alive ? undefined : exitCode;
    state.snapshot.active_tool_calls = 0;
    state.snapshot.foreground_tool = undefined;
    this.stopProcessPolling(state);
    this.appendEvent(state, timestamp, "pty", "pty_exit", {
      exit_code: exitCode,
    });
    this.updateDerivedStatus(state);
  }

  recordPtyExitByPtyId(ptyId: number, exitCode: number, at?: string): void {
    const terminalId = this.ptyToTerminal.get(ptyId);
    if (!terminalId) return;
    const state = this.terminals.get(terminalId);
    if (state?.ptyId !== ptyId) {
      this.ptyToTerminal.delete(ptyId);
      return;
    }
    this.recordPtyExit(terminalId, exitCode, at);
  }

  /**
   * A chat's agent started or stopped. `moving` on the way out says another
   * process is expected: set in the same change, so nobody sees it closed
   * in between.
   */
  recordChatRuntime(terminalId: string, live: boolean, options?: { moving?: boolean }): void {
    if (!live && !this.terminals.has(terminalId)) return;
    const state = this.ensureState(terminalId);
    if (!live && !state.snapshot.chat_alive && options?.moving === undefined) return;
    state.chatTurn = null;
    state.openSubagents.clear();
    if (live) {
      state.snapshot.exit_code = undefined;
      state.snapshot.output_failure = undefined;
      state.snapshot.last_hook_error = undefined;
      state.snapshot.last_hook_error_details = undefined;
    }
    this.endTurnOfAnotherProcess(state);
    state.snapshot.chat_alive = live;
    if (options?.moving !== undefined) state.snapshot.moving = options.moving;
    this.appendEvent(state, isoNow(this.now), "session", live ? "chat_started" : "chat_stopped", {});
    this.updateDerivedStatus(state, { force: true });
  }

  /** A chat's turn changed, as its engine knows it. */
  recordChatTurn(terminalId: string, turn: ChatTurn): void {
    const state = this.terminals.get(terminalId);
    if (!state?.snapshot.chat_alive) return;
    const at = isoNow(this.now);
    const began = turn.state !== "ended" && (state.chatTurn === null || state.chatTurn.state === "ended");
    state.chatTurn = turn;
    if (began) {
      state.turns.seen(this.now());
      state.snapshot.turn_started_at = at;
      state.snapshot.last_reply = undefined;
      state.snapshot.last_hook_error = undefined;
      state.snapshot.last_hook_error_details = undefined;
    }
    state.snapshot.last_meaningful_progress_at = at;
    this.appendEvent(state, at, "session", "chat_turn", { state: turn.state, ...(turn.state === "ended" ? { outcome: turn.outcome } : {}) });
    this.updateDerivedStatus(state, { force: true });
  }

  /** Whether it's between two processes: see `moving` in shared/telemetry.ts. */
  setMoving(terminalId: string, moving: boolean): void {
    const state = this.terminals.get(terminalId);
    if (!state || (state.snapshot.moving === true) === moving) return;
    state.snapshot.moving = moving;
    this.updateDerivedStatus(state, { force: true });
  }

  /** True when the user has unsent typed input sitting in this terminal's prompt. */
  hasDraftPending(terminalId: string): boolean {
    return this.terminals.get(terminalId)?.draftPending === true;
  }

  /**
   * What an agent in a terminal left running: the commands under its process
   * (with TCP listening-port service hint), Claude's subagents & transcript
   * background tasks (`<task-notification>`), and OpenCode's DB-tracked active jobs.
   */
  backgroundJobs(terminalId: string): ActivityJob[] {
    const state = this.terminals.get(terminalId);
    if (!state?.snapshot.pty_alive) return [];
    const { provider, descendant_processes, session_file, session_id } = state.snapshot;
    const extraJobs: ActivityJob[] = [];
    const nowMs = this.now();
    for (const [id, agent] of state.openSubagents) {
      if (nowMs - agent.at > SUBAGENT_SILENT_MS) state.openSubagents.delete(id);
      else extraJobs.push({ name: agent.type ? `${agent.type} subagent` : "a subagent", class: "finite" });
    }
    if (provider === "claude") {
      if (state.openSubagents.size === 0 && claudeSubagentActive(session_file, nowMs)) {
        extraJobs.push({ name: "a subagent", class: "finite" });
      }
      extraJobs.push(...claudeTranscriptBackgroundJobs(session_file));
    } else if (provider === "opencode" && session_file && session_id) {
      extraJobs.push(...readOpenCodeActiveTerminalJobs(session_file, session_id));
    }
    return classifyTerminalJobs({
      provider,
      descendants: descendant_processes,
      listeningPids: state.listeningPids,
      extraJobs,
    });
  }

  /** Looks at what runs under a terminal now, rather than at the next poll. */
  async refreshProcesses(terminalId: string): Promise<void> {
    const state = this.terminals.get(terminalId);
    if (!state?.snapshot.pty_alive || state.shellPid === null) return;
    await this.pollProcesses(terminalId, state.shellPid);
    this.updateDerivedStatus(state, { force: true });
  }

  /**
   * The terminal's agent was put to sleep (electron/pty-manager.ts): no
   * process to watch until it wakes, which records a new one. The terminal
   * is still there, so it hasn't exited.
   */
  recordPtySlept(ptyId: number): void {
    const terminalId = this.ptyToTerminal.get(ptyId);
    if (!terminalId) return;
    const state = this.terminals.get(terminalId);
    if (!state || state.ptyId !== ptyId) return;
    this.stopProcessPolling(state);
    state.shellPid = null;
    state.snapshot.shell_pid = null;
    state.snapshot.descendant_processes = [];
    state.snapshot.foreground_tool = undefined;
    state.activeToolCalls.clear();
    state.snapshot.active_tool_calls = 0;
    this.updateDerivedStatus(state);
  }

  recordSessionAttached(input: SessionAttachInput): void {
    const state = this.ensureState(input.terminalId);
    const timestamp = input.at ?? isoNow(this.now);
    const firstAttach = !state.snapshot.session_attached;
    const newSession = state.snapshot.session_id !== input.sessionId;
    if (newSession) {
      state.sessionTitle = null;
      state.snapshot.session_title = undefined;
      state.codexTitleReadAtMs = 0;
    }
    state.snapshot.provider = input.provider;
    state.snapshot.session_attached = true;
    state.snapshot.session_attach_confidence = input.confidence;
    state.snapshot.session_id = input.sessionId;
    state.snapshot.session_file = input.sessionFile;
    if (firstAttach) {
      // Until this moment we didn't know the terminal was a real agent,
      // so ps-driven state treated it like a shell: any descendant
      // churn between terminal creation and session-attach bumped
      // last_meaningful_progress_at, and the descendant command leaked
      // into foreground_tool. Those values are infrastructure noise
      // (shell wrapper, MCP daemons booting, CLI banner output), not
      // agent work. Clear them so derived_status starts clean the
      // instant we recognise this as an agent session; real work will
      // refill them through primeSessionFromTail / future session
      // events / hook events.
      state.snapshot.last_meaningful_progress_at = undefined;
      state.snapshot.foreground_tool = undefined;
    }
    this.appendEvent(state, timestamp, "session", "session_attached", {
      provider: input.provider,
      session_id: input.sessionId,
      session_attach_confidence: input.confidence,
      session_file: input.sessionFile ?? null,
    });
    this.updateDerivedStatus(state);
    if (newSession && input.sessionId) {
      this.onSessionLinked?.(input.terminalId, {
        provider: input.provider,
        sessionId: input.sessionId,
        sessionFile: input.sessionFile ?? null,
      });
    }
  }

  attachSessionSource(input: SessionAttachInput): void {
    const state = this.ensureState(input.terminalId);
    const sessionChanged =
      state.snapshot.session_id !== input.sessionId ||
      state.snapshot.session_file !== input.sessionFile;

    this.recordSessionAttached(input);
    this.stopSessionTracking(state);
    state.sessionFile = input.sessionFile ?? null;
    state.sessionOffset = 0;
    state.sessionRemainder = "";
    state.discardingOversizedLine = false;
    state.firstPromptScannedOnce = false;
    state.openCodeEventKeys.clear();
    state.antigravityStatus = null;
    if (sessionChanged) {
      state.snapshot.first_user_prompt = undefined;
    }
    if (!state.sessionFile) {
      return;
    }
    this.primeSessionFromTail(state);
    this.readCodexTitle(state);
    this.startSessionTracking(state);

    // Extract first user prompt for display in the session panel title.
    const prompt = extractFirstUserPrompt(
      state.sessionFile,
      state.snapshot.provider,
      state.snapshot.session_id,
    );
    if (prompt) {
      state.firstPromptScannedOnce = true;
      if (state.snapshot.first_user_prompt !== prompt) {
        state.snapshot.first_user_prompt = prompt;
        this.updateDerivedStatus(state, { force: true });
      }
    } else {
      try {
        const size = fs.statSync(state.sessionFile).size;
        if (size >= FIRST_PROMPT_HEAD_MAX_BYTES) {
          state.firstPromptScannedOnce = true;
        }
      } catch {
        // File may not exist yet; allow one retry when data arrives.
      }
    }
  }

  recordSessionAttachFailed(
    terminalId: string,
    reason: string,
    at?: string,
  ): void {
    const state = this.ensureState(terminalId);
    const timestamp = at ?? isoNow(this.now);
    this.appendEvent(state, timestamp, "session", "session_attach_failed", {
      reason,
    });
    this.updateDerivedStatus(state);
  }

  detachSessionSource(terminalId: string): void {
    const state = this.terminals.get(terminalId);
    if (!state) return;
    this.stopSessionTracking(state);
    state.sessionFile = null;
    state.sessionOffset = 0;
    state.sessionRemainder = "";
    state.discardingOversizedLine = false;
    state.firstPromptScannedOnce = false;
    state.sessionTitle = null;
    state.snapshot.session_title = undefined;
    state.openCodeEventKeys.clear();
    state.antigravityStatus = null;
    state.activeToolCalls.clear();
    state.pendingPreToolUse = false;
    state.pendingPreToolUseAt = 0;
    if (state.awaitingInputTimer) {
      clearTimeout(state.awaitingInputTimer);
      state.awaitingInputTimer = null;
    }
    state.snapshot.session_attached = false;
    state.snapshot.session_attach_confidence = "none";
    state.snapshot.session_id = undefined;
    state.snapshot.session_file = undefined;
    state.snapshot.first_user_prompt = undefined;
    state.snapshot.last_session_event_at = undefined;
    state.snapshot.last_session_event_kind = undefined;
    state.snapshot.turn_state = "unknown";
    state.turns.forget();
    state.snapshot.turn_started_at = undefined;
    state.snapshot.foreground_tool = undefined;
    state.snapshot.active_tool_calls = 0;
    state.snapshot.pending_tool_use_at = undefined;
    state.snapshot.last_tool_event_at = undefined;
    this.updateDerivedStatus(state, { force: true });
  }

  recordSessionTelemetry(
    terminalId: string,
    events: NormalizedSessionTelemetryEvent[],
  ): void {
    const state = this.ensureState(terminalId);
    let contextChanged = false;
    for (const event of events) {
      // A title says nothing about the turn. Only a new one is news: Claude
      // writes the same title again after every turn, and one replayed from
      // an old session on attach was already there.
      if (event.event_type === "session_title") {
        if (!event.title || event.title === state.sessionTitle) continue;
        state.sessionTitle = event.title;
        // On the snapshot too, so the tile can go by it (T-87). One replayed
        // on attach counts: it's still the session's name.
        state.snapshot.session_title = event.title;
        if (!state.priming) {
          this.onSessionTitle?.(terminalId, event.title);
          this.updateDerivedStatus(state, { force: true });
        }
        continue;
      }
      // T-16: the size the last model call read, or unknown after compaction.
      if (event.context_tokens !== undefined) {
        const next = event.context_tokens ?? undefined;
        if (next === undefined) state.compactRequestedAtMs = null;
        if (next !== state.snapshot.context_tokens) {
          state.snapshot.context_tokens = next;
          state.snapshot.context_tokens_at = next === undefined ? undefined : event.at ?? isoNow(this.now);
          contextChanged = true;
        }
        if (event.event_type === "context_size") continue;
      }
      // One replayed on attach was typed before Feynest was looking, unless
      // it is newer than the terminal: OpenCode only creates a session when
      // its first prompt is sent, so that prompt arrives in the replay.
      if (event.prompt_text && (!state.priming || sentWhileWatching(event.at, state.watchingSince))) {
        this.onUserPrompt?.(terminalId, { text: event.prompt_text, sessionId: state.snapshot.session_id ?? null });
      }
      const timestamp = event.at ?? isoNow(this.now);
      const eventAtMs = new Date(timestamp).getTime();
      const previousTurnState = state.snapshot.turn_state;
      state.snapshot.last_session_event_at = timestamp;
      state.snapshot.last_session_event_kind = event.event_type;

      // Any event naming a tool: one that ran between two reads of the
      // session shows only its end, and Codex's web search has no start.
      if (event.tool_name && !state.priming) {
        this.onToolUse?.(terminalId, event.tool_name, timestamp);
      }
      // A tool call from a turn that already ended (Codex's Stop hook comes
      // before Feynest reads the session file) isn't work under way: counted,
      // it would end the turn, start it and end it again.
      const fromEndedTurn =
        isTerminalTurnState(state.snapshot.turn_state) &&
        state.lastTerminalTurnAtMs !== null &&
        Number.isFinite(eventAtMs) &&
        eventAtMs <= state.lastTerminalTurnAtMs;
      if (event.call_id && event.lifecycle) {
        state.snapshot.last_tool_event_at = timestamp;
        if (event.lifecycle === "start" && !fromEndedTurn) {
          state.activeToolCalls.set(event.call_id, {
            callId: event.call_id,
            toolName: event.tool_name,
            eventType: event.event_type,
            startedAt: timestamp,
          });
          if (!state.pendingPreToolUse && event.tool_name) {
            state.snapshot.foreground_tool = event.tool_name;
          }
        } else if (event.lifecycle === "end") {
          state.activeToolCalls.delete(event.call_id);
          if (!state.pendingPreToolUse && state.activeToolCalls.size === 0) {
            state.snapshot.foreground_tool = undefined;
          }
        }
      }
      state.snapshot.active_tool_calls = state.activeToolCalls.size;

      if (
        state.snapshot.provider === "claude" &&
        state.pendingPreToolUse &&
        isClaudeToolResultEvent(event)
      ) {
        // Claude only writes `tool_result` after the approval gate is
        // past and the tool has returned (or been launched async). If
        // PostToolUse never arrives, this session event is still
        // authoritative enough to retire the pending PreToolUse state.
        state.pendingPreToolUse = false;
        state.snapshot.pending_tool_use_at = undefined;
        if (state.awaitingInputTimer) {
          clearTimeout(state.awaitingInputTimer);
          state.awaitingInputTimer = null;
        }
        if (
          state.activeToolCalls.size === 0 &&
          event.turn_state !== "tool_running"
        ) {
          state.snapshot.foreground_tool = undefined;
        }
      }

      if (event.turn_state) {
        // Preserve awaiting_input set by the PreToolUse fallback timer
        // — late-arriving JSONL events written before the permission
        // dialog showed up would otherwise clobber the state with a
        // stale `in_turn` / `tool_running`.
        //
        // BUT: terminal turn states (`turn_complete` / `turn_aborted`)
        // are always authoritative. If the session JSONL says the
        // turn ended, any PreToolUse we had queued is moot — the hook
        // pipeline may have missed a PostToolUse (Codex path: user
        // declined exec approval, Codex kept reasoning, never fired
        // PostToolUse; Stop hook racy or absent). Without this escape
        // hatch the tile sits at red `awaiting_input` until the 5-
        // minute `PRE_TOOL_USE_STALE_RESET_MS` safety net clears it.
        const preserveAwaitingInput =
          state.pendingPreToolUse &&
          state.snapshot.turn_state === "awaiting_input" &&
          !isTerminalTurnState(event.turn_state);
        const preserveTerminalTurnState =
          isTerminalTurnState(state.snapshot.turn_state) &&
          isActiveTurnState(event.turn_state) &&
          state.lastTerminalTurnAtMs !== null &&
          Number.isFinite(eventAtMs) &&
          eventAtMs <= state.lastTerminalTurnAtMs;
        // The end of an earlier turn, read after the next one's prompt hook.
        const endOfEarlierTurn = isTerminalTurnState(event.turn_state) && Number.isFinite(eventAtMs) && state.turns.isStaleEnd(eventAtMs);
        if (!preserveAwaitingInput && !preserveTerminalTurnState && !endOfEarlierTurn) {
          state.snapshot.turn_state = event.turn_state;
          // A turn that ended on an error (Codex: a rejected model, a usage
          // limit) is reported the way a StopFailure hook is, so the manager
          // hears "errored" rather than "finished".
          if (isTerminalTurnState(event.turn_state) && event.error) {
            state.snapshot.last_hook_error = event.error;
          }
          if (
            isTerminalTurnState(event.turn_state) &&
            Number.isFinite(eventAtMs)
          ) {
            state.lastTerminalTurnAtMs = eventAtMs;
            // The turn is over per JSONL; anything the hook pipeline
            // left half-open (pendingPreToolUse + its fallback timer,
            // pending_tool_use_at) will never get reconciled by a
            // hook because the turn won't emit more hooks. Clean up
            // now so the next render matches the authoritative "turn
            // ended" state.
            if (state.pendingPreToolUse) {
              state.pendingPreToolUse = false;
              state.snapshot.pending_tool_use_at = undefined;
              if (state.awaitingInputTimer) {
                clearTimeout(state.awaitingInputTimer);
                state.awaitingInputTimer = null;
              }
            }
          }
        }
      }

      if (!state.snapshot.chat_alive && Number.isFinite(eventAtMs)) this.clockSessionEvent(state, event, eventAtMs);

      let meaningfulProgress = event.meaningful_progress === true;
      if (
        event.event_type === "token_count" &&
        typeof event.token_total === "number"
      ) {
        if (
          state.lastTokenTotal === null ||
          event.token_total > state.lastTokenTotal
        ) {
          meaningfulProgress = true;
        }
        state.lastTokenTotal = event.token_total;
      }

      if (meaningfulProgress) {
        state.snapshot.last_meaningful_progress_at = timestamp;
      }

      this.appendEvent(state, timestamp, "session", "session_event", {
        event_type: event.event_type,
        event_subtype: event.event_subtype ?? null,
        role: event.role ?? null,
        tool_name: event.tool_name ?? null,
        call_id: event.call_id ?? null,
        lifecycle: event.lifecycle ?? null,
        active_tool_calls: state.snapshot.active_tool_calls,
        token_total: event.token_total ?? null,
        raw_ref: event.raw_ref ?? null,
        ...(event.error ? { error: event.error } : {}),
      });

      if (
        event.turn_state &&
        state.snapshot.turn_state === event.turn_state &&
        event.turn_state !== previousTurnState
      ) {
        // Track when a turn begins for elapsed-time display
        const enteringTurn = isActiveTurnState(event.turn_state);
        const wasTurnComplete =
          previousTurnState === "turn_complete" ||
          previousTurnState === "turn_aborted" ||
          previousTurnState === "unknown";
        if (enteringTurn && wasTurnComplete) {
          state.snapshot.turn_started_at = timestamp;
          // The last turn's error belonged to that turn.
          state.snapshot.output_failure = undefined;
          state.snapshot.last_hook_error = undefined;
          state.snapshot.last_hook_error_details = undefined;
        }
        if (
          event.turn_state === "turn_complete" ||
          event.turn_state === "turn_aborted"
        ) {
          state.snapshot.turn_started_at = undefined;
        }

        this.appendEvent(
          state,
          timestamp,
          "session",
          "session_turn_state_changed",
          {
            from: previousTurnState,
            to: event.turn_state,
          },
        );
      }
    }

    this.updateDerivedStatus(state, contextChanged ? { force: true } : undefined);
  }

  recordProcessSnapshot(
    terminalId: string,
    snapshot: {
      descendantProcesses: TelemetryProcessInfo[];
      foregroundTool: string | null;
    },
    at?: string,
  ): void {
    const state = this.ensureState(terminalId);
    const timestamp = at ?? isoNow(this.now);
    const processKey = summarizeProcesses(snapshot.descendantProcesses);
    const previousForegroundTool = state.snapshot.foreground_tool;
    const hasMeaningfulChange =
      state.lastProcessKey !== processKey ||
      previousForegroundTool !== (snapshot.foregroundTool ?? undefined);

    state.lastProcessKey = processKey;
    state.snapshot.process_snapshot_at = timestamp;
    // Command lines can carry secrets (an agent's flags, a credential in an
    // argument): masked before they're kept or shown to anyone.
    const descendants = snapshot.descendantProcesses.map((process) => maskProcess(process));
    state.snapshot.descendant_processes = descendants;

    // Deciding what to do with the process-derived foreground_tool is
    // subtle because agents (claude/codex/wuu) and plain shell terminals
    // want opposite behaviour:
    //
    //   - Shell terminals have no hook / session signal, so the
    //     descendant process tree IS the primary source of truth for
    //     "which tool is the user currently running". We keep that.
    //
    //   - Agent terminals get their authoritative foreground_tool from
    //     hooks (PreToolUse → tool_name) or from session events. Outside
    //     of an actual tool call, descendant processes are long-lived
    //     infrastructure (MCP servers like playwright-mcp, and the
    //     Chromium children they spawn) that aren't tools the agent is
    //     running — but they'd pollute the session panel into a perma-
    //     "running <mcp>" yellow state otherwise.
    const provider = state.snapshot.provider;
    const isAgentTerminal =
      provider === "claude" ||
      provider === "codex" ||
      provider === "wuu" ||
      provider === "opencode" ||
      provider === "antigravity";
    const hasActiveHookTool = state.pendingPreToolUse;
    const hasActiveSessionTool =
      state.activeToolCalls.size > 0 ||
      state.snapshot.turn_state === "tool_running" ||
      state.snapshot.turn_state === "tool_pending";

    if (hasActiveHookTool) {
      // Hook already knows the exact tool name; ps data is noisier and
      // can't improve on it. Only intervene on the stale-recovery path.
      // A tool still drawing on screen is a long one (a render, a build),
      // not a missed PostToolUse: it stays running (T-81).
      const drewAt = Date.parse(state.snapshot.last_output_at ?? "") || 0;
      const stillDrawing = this.now() - drewAt < TOOL_STILL_DRAWING_MS;
      if (
        this.now() - state.pendingPreToolUseAt >
          PRE_TOOL_USE_STALE_RESET_MS &&
        !stillDrawing
      ) {
        console.warn(
          `[Telemetry] Resetting stale pendingPreToolUse for terminal=${terminalId} (>5min without PostToolUse, and its screen quiet)`,
        );
        state.pendingPreToolUse = false;
        state.snapshot.pending_tool_use_at = undefined;
        state.snapshot.turn_state = "unknown";
        state.snapshot.foreground_tool = snapshot.foregroundTool ?? undefined;
        if (state.awaitingInputTimer) {
          clearTimeout(state.awaitingInputTimer);
          state.awaitingInputTimer = null;
        }
      }
    } else if (!isAgentTerminal) {
      // Plain shell — ps is the only signal we have.
      state.snapshot.foreground_tool = snapshot.foregroundTool ?? undefined;
    } else if (hasActiveSessionTool) {
      // Agent, session says a tool is running, hook has not claimed one.
      // ps-derived tool name fills the gap (e.g. hook-less agent flows).
      state.snapshot.foreground_tool = snapshot.foregroundTool ?? undefined;
    } else {
      // Agent, idle: descendants are daemons (MCP servers etc). Drop
      // anything ps might have picked up so the panel doesn't invent a
      // running tool where there isn't one.
      state.snapshot.foreground_tool = undefined;
    }

    // Whether ps churn counts as "meaningful progress" depends on the
    // same gate as foreground_tool. A shell's descendant processes ARE
    // the signal, but an agent's descendants (MCP servers spawning
    // their own children, Playwright's Chromium tree churning, etc.)
    // would otherwise keep `last_meaningful_progress_at` refreshed
    // forever, which feeds derived_status="progressing" and paints the
    // panel green "thinking" on a freshly opened Codex that literally
    // hasn't been asked to do anything. Genuine agent work still gets
    // tracked through session events and hook-set timestamps — those
    // don't flow through this branch.
    const processChangeCountsAsProgress =
      !isAgentTerminal || hasActiveHookTool || hasActiveSessionTool;
    if (hasMeaningfulChange && processChangeCountsAsProgress) {
      state.snapshot.last_meaningful_progress_at = timestamp;
    }

    this.appendEvent(state, timestamp, "process", "process_snapshot", {
      descendant_processes: descendants,
      foreground_tool: snapshot.foregroundTool,
    });

    if (previousForegroundTool !== state.snapshot.foreground_tool) {
      this.appendEvent(state, timestamp, "process", "foreground_tool_changed", {
        from: previousForegroundTool ?? null,
        to: state.snapshot.foreground_tool ?? null,
      });
    }

    this.updateDerivedStatus(state);
  }

  recordGitActivity(terminalId: string, at?: string): void {
    const state = this.ensureState(terminalId);
    const timestamp = at ?? isoNow(this.now);
    state.snapshot.git_activity_at = timestamp;
    state.snapshot.worktree_activity_at = timestamp;
    state.snapshot.last_meaningful_progress_at = timestamp;
    this.appendEvent(state, timestamp, "worktree", "git_activity", {
      worktree_path: state.snapshot.worktree_path,
    });
    this.updateDerivedStatus(state);
  }

  /** Whether any live terminal is mid-turn: a run doesn't go idle under one. */
  /**
   * Whether any agent is working: mid-turn (a subagent it waits on included,
   * as a pending tool call), waiting on a permission prompt, or running a
   * Claude background subagent after its own turn ended.
   */
  anyTerminalRunning(): boolean {
    const nowMs = this.now();
    for (const state of this.terminals.values()) {
      if (!hasRuntime(state.snapshot)) continue;
      if (state.snapshot.task_status === "running") return true;
      if (state.snapshot.provider === "claude" && claudeSubagentActive(state.snapshot.session_file, nowMs)) return true;
    }
    return false;
  }

  /**
   * Sessions of `provider` that other live terminals already run, so a
   * terminal still looking for its own doesn't take one of them.
   */
  sessionsHeldByOthers(provider: string, terminalId: string | null): Set<string> {
    const held = new Set<string>();
    for (const [id, state] of this.terminals) {
      if (id === terminalId || !isLive(state.snapshot)) continue;
      if (state.snapshot.provider === provider && state.snapshot.session_id) held.add(state.snapshot.session_id);
    }
    return held;
  }

  /** Live terminals a Axiom workbench dispatched, with where their assignment lives. */
  axiomWorkers(): Array<{ terminalId: string; workflowId: string; assignmentId: string; repoPath: string }> {
    const out: Array<{ terminalId: string; workflowId: string; assignmentId: string; repoPath: string }> = [];
    for (const [id, state] of this.terminals) {
      const { workflow_id, assignment_id, repo_path } = state.snapshot;
      if (!hasRuntime(state.snapshot) || !workflow_id || !assignment_id || !repo_path) continue;
      out.push({ terminalId: id, workflowId: workflow_id, assignmentId: assignment_id, repoPath: repo_path });
    }
    return out;
  }

  /** Other live agent terminals working in `worktreePath`, and whether each is mid-turn. */
  agentsIn(worktreePath: string, exceptTerminalId: string): Array<{ terminalId: string; provider: string; running: boolean }> {
    const out: Array<{ terminalId: string; provider: string; running: boolean }> = [];
    for (const [id, state] of this.terminals) {
      const { provider, worktree_path, task_status } = state.snapshot;
      if (id === exceptTerminalId || !hasRuntime(state.snapshot) || provider === "unknown" || worktree_path !== worktreePath) continue;
      out.push({ terminalId: id, provider, running: task_status === "running" });
    }
    return out;
  }

  getTerminalSnapshot(terminalId: string): TerminalTelemetrySnapshot | null {
    const state = this.terminals.get(terminalId);
    if (!state) return null;
    this.syncContractState(state);
    this.updateDerivedStatus(state);
    return cloneSnapshot(state.snapshot);
  }

  /** Terminals that run an agent, not a plain shell. */
  agentTerminalIds(): string[] {
    return [...this.terminals.keys()].filter((id) => this.isAgentTerminal(id));
  }

  isAgentTerminal(terminalId: string): boolean {
    const state = this.terminals.get(terminalId);
    return !!state && (state.agentTerminal || state.snapshot.provider !== "unknown");
  }

  /** All live terminal snapshots for cross-app status surfaces (e.g. Notch Island). */
  listTerminalSnapshots(): TerminalTelemetrySnapshot[] {
    const out: TerminalTelemetrySnapshot[] = [];
    for (const state of this.terminals.values()) {
      this.syncContractState(state);
      this.updateDerivedStatus(state);
      out.push(cloneSnapshot(state.snapshot));
    }
    return out;
  }

  listTerminalEvents(input: {
    terminalId: string;
    limit?: number;
    cursor?: string;
  }): TelemetryEventPage {
    const state = this.terminals.get(input.terminalId);
    if (!state) return { events: [] };
    const limit = Math.max(1, input.limit ?? 50);
    const allEvents = state.events;
    const cursorIndex = input.cursor
      ? allEvents.findIndex((event) => event.id === input.cursor)
      : allEvents.length;
    const end = cursorIndex >= 0 ? cursorIndex : allEvents.length;
    const start = Math.max(0, end - limit);
    const events = allEvents.slice(start, end);
    return {
      events: events.map((event) => ({ ...event, data: { ...event.data } })),
      next_cursor: start > 0 ? allEvents[start].id : undefined,
    };
  }

  getWorkflowSnapshot(
    repoPath: string,
    workflowId: string,
  ): WorkflowTelemetrySnapshot | null {
    const workflow = loadWorkbench(repoPath, workflowId);
    if (!workflow) return null;

    // Dispatch ids and assignment ids are the same in the current Axiom
    // schema, so derive the active assignment from the current dispatch map.
    const activeDispatchId = Object.entries(workflow.dispatches ?? {}).find(
      ([, dispatch]) => dispatch.status === "dispatched",
    )?.[0];
    const assignmentId = activeDispatchId
      ?? Object.keys(workflow.dispatches ?? {}).at(-1);
    if (!assignmentId) return null;

    const assignment = new AssignmentManager(repoPath, workflowId).load(
      assignmentId,
    );
    if (!assignment) return null;

    const run = assignment.active_run_id
      ? assignment.runs.find((r) => r.id === assignment.active_run_id)
      : assignment.runs[assignment.runs.length - 1];
    const terminalId = run?.terminal_id ?? null;
    const terminal = terminalId ? this.getTerminalSnapshot(terminalId) : null;
    const contract = this.probeContractState(assignment, workflowId);
    const lastMeaningfulProgressAt = latestIso(
      terminal?.last_meaningful_progress_at,
      contract.contractActivityAt,
    );

    const startedAt = run?.started_at ?? workflow.updated_at;
    const startedMs = new Date(startedAt).getTime();
    const timeoutMinutes =
      assignment.timeout_minutes ?? workflow.default_timeout_minutes;
    const deadlineMs =
      Number.isFinite(startedMs) && typeof timeoutMinutes === "number"
        ? startedMs + timeoutMinutes * 60_000
        : undefined;

    return {
      workflow_id: workflow.id,
      repo_path: workflow.repo_path,
      workflow_status: workflow.status,
      current_assignment_id: assignment.id,
      terminal_id: terminalId,
      terminal,
      contract: {
        result_exists: contract.resultExists,
        result_valid: contract.resultValid,
        contract_activity_at: contract.contractActivityAt,
      },
      last_meaningful_progress_at: lastMeaningfulProgressAt,
      retry_budget: {
        used: assignment.retry_count,
        max: assignment.max_retries,
        remaining: Math.max(0, assignment.max_retries - assignment.retry_count),
      },
      timeout_budget: {
        minutes: timeoutMinutes,
        started_at: startedAt,
        deadline_at: deadlineMs
          ? new Date(deadlineMs).toISOString()
          : undefined,
        remaining_ms:
          deadlineMs !== undefined
            ? Math.max(0, deadlineMs - this.now())
            : undefined,
      },
      advisory_status: terminal?.derived_status ?? "unavailable",
    };
  }

  /** Tokens its session has used so far, where its CLI's log says; null where it doesn't. */
  tokensUsed(terminalId: string): number | null {
    return this.terminals.get(terminalId)?.lastTokenTotal ?? null;
  }

  recordHookEvent(
    terminalId: string,
    event: {
      hook_event_name: string;
      session_id?: string;
      transcript_path?: string;
      cwd?: string;
      [key: string]: unknown;
    },
  ): void {
    const state = this.ensureState(terminalId);
    const at = isoNow(this.now);

    // A subagent's tool calls (Claude marks them with agent_id) aren't the
    // terminal's: its own call (Agent) stays open while they run, and a
    // background helper Claude runs after a turn can start one it never
    // finishes, which would leave a finished terminal shown as busy.
    if (
      typeof event.agent_id === "string" && event.agent_id &&
      (event.hook_event_name === "PreToolUse" || event.hook_event_name === "PostToolUse" || event.hook_event_name === "PostToolUseFailure")
    ) {
      if (event.hook_event_name === "PreToolUse" && typeof event.tool_name === "string" && event.tool_name) {
        // What a subagent reads still reaches the agent that asked for it.
        this.onToolUse?.(terminalId, event.tool_name, at);
      }
      const agent = state.openSubagents.get(event.agent_id);
      if (agent) agent.at = this.now();
      this.appendEvent(state, at, "session", "hook_subagent_tool", {
        hook: event.hook_event_name,
        agent_id: event.agent_id,
        tool_name: event.tool_name ?? null,
      });
      return;
    }

    switch (event.hook_event_name) {
      case "SessionStart":
        if (event.session_id) {
          const provider = state.snapshot.provider || "claude";
          this.recordSessionAttached({
            terminalId,
            provider,
            sessionId: event.session_id as string,
            confidence: "strong",
            sessionFile: (event.transcript_path as string) ?? undefined,
          });
          if (event.transcript_path) {
            this.attachSessionSource({
              terminalId,
              provider,
              sessionId: event.session_id as string,
              confidence: "strong",
              sessionFile: event.transcript_path as string,
            });
          }
        }
        state.snapshot.last_hook_error = undefined;
        state.snapshot.last_hook_error_details = undefined;
        state.snapshot.turn_started_at = at;
        this.appendEvent(state, at, "session", "hook_session_start", {
          session_id: event.session_id ?? null,
          source: event.source ?? null,
          model: event.model ?? null,
        });
        break;

      case "Stop":
        if (state.awaitingInputTimer) {
          clearTimeout(state.awaitingInputTimer);
          state.awaitingInputTimer = null;
        }
        state.pendingPreToolUse = false;
        state.snapshot.pending_tool_use_at = undefined;
        state.activeToolCalls.clear();
        state.lastTerminalTurnAtMs = this.now();
        state.snapshot.active_tool_calls = 0;
        state.snapshot.foreground_tool = undefined;
        state.snapshot.last_hook_error = undefined;
        state.snapshot.last_hook_error_details = undefined;
        state.snapshot.turn_state = "turn_complete";
        state.snapshot.turn_started_at = undefined;
        state.snapshot.last_meaningful_progress_at = at;
        state.snapshot.last_reply =
          typeof event.last_assistant_message === "string"
            ? event.last_assistant_message.trim().slice(0, 1000) || undefined
            : undefined;
        this.appendEvent(state, at, "session", "hook_stop", {
          last_assistant_message: event.last_assistant_message ?? null,
        });
        // What's still running now is what it left running, not the turn's.
        void this.refreshProcesses(terminalId);
        break;

      case "StopFailure":
        if (state.awaitingInputTimer) {
          clearTimeout(state.awaitingInputTimer);
          state.awaitingInputTimer = null;
        }
        state.pendingPreToolUse = false;
        state.snapshot.pending_tool_use_at = undefined;
        state.activeToolCalls.clear();
        state.lastTerminalTurnAtMs = this.now();
        state.snapshot.active_tool_calls = 0;
        state.snapshot.foreground_tool = undefined;
        state.snapshot.turn_state = "turn_complete";
        state.snapshot.turn_started_at = undefined;
        state.snapshot.last_hook_error =
          typeof event.error === "string" ? event.error : "unknown";
        state.snapshot.last_hook_error_details =
          typeof event.error_details === "string"
            ? event.error_details
            : undefined;
        this.appendEvent(state, at, "session", "hook_stop_failure", {
          error: event.error ?? null,
          error_details: event.error_details ?? null,
          last_assistant_message: event.last_assistant_message ?? null,
        });
        break;

      case "PreToolUse": {
        if (state.pendingPreToolUse) {
          console.warn(
            `[Telemetry] Missed PostToolUse for terminal=${terminalId} (new PreToolUse arrived while pending)`,
          );
        }
        if (state.awaitingInputTimer) {
          clearTimeout(state.awaitingInputTimer);
        }
        state.pendingPreToolUseAfterTurn = !state.pendingPreToolUse && turnHasEnded(state.snapshot.turn_state);
        state.pendingPreToolUse = true;
        state.pendingPreToolUseAt = this.now();
        state.snapshot.pending_tool_use_at = at;
        state.snapshot.active_tool_calls = 1;
        state.snapshot.turn_state = "tool_running";
        state.snapshot.last_meaningful_progress_at = at;
        state.snapshot.foreground_tool = event.tool_name as string | undefined;
        state.snapshot.foreground_tool_detail = toolDetail(event.tool_input);
        state.lastHookToolAt = this.now();
        if (typeof event.tool_name === "string" && event.tool_name) this.onToolUse?.(terminalId, event.tool_name, at);
        // Provider-specific fallback timer. The primary signals are Claude's
        // Notification hook and Codex's PermissionRequest hook (see below);
        // the timer covers a Codex too old to send its hook.
        const fallbackMs =
          state.snapshot.provider === "codex"
            ? CODEX_PRE_TOOL_USE_AWAITING_INPUT_MS
            : CLAUDE_PRE_TOOL_USE_FALLBACK_MS;
        // A Codex that sends PermissionRequest says when it waits; the timer would only
        // mistake a long approved command for a second approval.
        // A prompt waiting on the person is a still screen; a tool still
        // drawing (a long render or build) is running, so it's looked at
        // again later rather than shown as needing you (T-81).
        const fallback = () => {
          state.awaitingInputTimer = null;
          if (!state.pendingPreToolUse) return;
          const drewAt = Date.parse(state.snapshot.last_output_at ?? "") || 0;
          if (this.now() - drewAt < TOOL_STILL_DRAWING_MS) {
            state.awaitingInputTimer = setTimeout(fallback, TOOL_STILL_DRAWING_MS);
            return;
          }
          state.snapshot.turn_state = "awaiting_input";
          this.updateDerivedStatus(state, { force: true });
        };
        state.awaitingInputTimer = state.snapshot.provider === "codex" && state.permissionHook ? null : setTimeout(fallback, fallbackMs);
        this.appendEvent(state, at, "session", "hook_pre_tool", {
          tool_name: event.tool_name ?? null,
        });
        // Claude's question tool only ever waits for the person's answer.
        if (event.tool_name === "AskUserQuestion") {
          if (state.awaitingInputTimer) clearTimeout(state.awaitingInputTimer);
          state.awaitingInputTimer = null;
          state.snapshot.turn_state = "awaiting_input";
          this.updateDerivedStatus(state, { force: true });
        }
        break;
      }

      // Codex is about to ask for an approval.
      case "PermissionRequest":
        if (state.awaitingInputTimer) {
          clearTimeout(state.awaitingInputTimer);
          state.awaitingInputTimer = null;
        }
        state.permissionHook = true;
        state.snapshot.turn_state = "awaiting_input";
        state.snapshot.last_meaningful_progress_at = at;
        if (typeof event.tool_name === "string" && event.tool_name) state.snapshot.foreground_tool = event.tool_name;
        state.snapshot.foreground_tool_detail = toolDetail(event.tool_input) ?? state.snapshot.foreground_tool_detail;
        this.appendEvent(state, at, "session", "hook_permission_request", {
          tool_name: event.tool_name ?? null,
        });
        this.updateDerivedStatus(state, { force: true });
        break;

      case "Notification": {
        // Claude Code multiplexes several notification flavors through
        // the same hook. Only the ones that actually block on user
        // action should surface as awaiting_input; generic completion /
        // auth notices must not resurrect a finished turn into a red
        // attention state.
        //
        // Codex does not emit this hook, so Codex paths never reach
        // here; it relies on the PreToolUse fallback timer instead.
        const message =
          typeof event.message === "string" ? event.message : undefined;
        const notificationType =
          typeof event.notification_type === "string"
            ? event.notification_type
            : undefined;
        const awaitingInput = shouldMarkClaudeNotificationAwaitingInput(
          {
            notification_type: event.notification_type,
            message: event.message,
          },
          state.pendingPreToolUse,
        );
        if (awaitingInput) {
          if (state.awaitingInputTimer) {
            clearTimeout(state.awaitingInputTimer);
            state.awaitingInputTimer = null;
          }
          state.snapshot.turn_state = "awaiting_input";
          state.snapshot.last_meaningful_progress_at = at;
        }
        this.appendEvent(state, at, "session", "hook_notification", {
          message: message ?? null,
          notification_type: notificationType ?? null,
        });
        if (awaitingInput) {
          this.updateDerivedStatus(state, { force: true });
        }
        break;
      }

      case "PostToolUse":
        if (state.awaitingInputTimer) {
          clearTimeout(state.awaitingInputTimer);
          state.awaitingInputTimer = null;
        }
        state.pendingPreToolUse = false;
        state.snapshot.pending_tool_use_at = undefined;
        state.snapshot.active_tool_calls = 0;
        if (!turnHasEnded(state.snapshot.turn_state)) state.snapshot.turn_state = "in_turn";
        state.snapshot.last_meaningful_progress_at = at;
        state.snapshot.foreground_tool = undefined;
        state.lastHookToolAt = this.now();
        this.appendEvent(state, at, "session", "hook_post_tool", {
          tool_name: event.tool_name ?? null,
        });
        break;

      case "PostToolUseFailure":
        if (state.awaitingInputTimer) {
          clearTimeout(state.awaitingInputTimer);
          state.awaitingInputTimer = null;
        }
        state.pendingPreToolUse = false;
        state.snapshot.pending_tool_use_at = undefined;
        state.snapshot.active_tool_calls = 0;
        if (!turnHasEnded(state.snapshot.turn_state)) state.snapshot.turn_state = "in_turn";
        state.snapshot.foreground_tool = undefined;
        this.appendEvent(state, at, "session", "hook_post_tool_failure", {
          tool_name: event.tool_name ?? null,
          error: event.error ?? null,
          is_interrupt: event.is_interrupt ?? null,
        });
        break;

      case "UserPromptSubmit":
        // /compact is work on the session, not a turn: nothing would end it.
        if (typeof event.prompt === "string" && /^\/compact(?:\s|$)/.test(event.prompt.trim())) {
          this.appendEvent(state, at, "session", "hook_compact_command", {});
          break;
        }
        if (!state.snapshot.chat_alive) state.turns.prompted(this.now());
        state.snapshot.turn_state = "in_turn";
        state.snapshot.turn_started_at = at;
        state.snapshot.last_meaningful_progress_at = at;
        state.snapshot.last_reply = undefined;
        this.appendEvent(state, at, "session", "hook_user_prompt", {
          prompt: event.prompt ?? null,
        });
        break;

      case "SessionEnd":
        if (state.awaitingInputTimer) {
          clearTimeout(state.awaitingInputTimer);
          state.awaitingInputTimer = null;
        }
        state.pendingPreToolUse = false;
        state.snapshot.pending_tool_use_at = undefined;
        state.activeToolCalls.clear();
        state.snapshot.active_tool_calls = 0;
        state.snapshot.foreground_tool = undefined;
        // If the session ends while we were still flagged
        // `awaiting_input` (timer fired before a tool completed, then
        // the session wrapped without Stop/PostToolUse), that signal
        // is now stale — no user approval is reachable with the
        // session gone. Drive the turn state to a terminal value so
        // the session panel drops the red attention badge.
        if (state.snapshot.turn_state === "awaiting_input") {
          state.snapshot.turn_state = "turn_aborted";
          state.lastTerminalTurnAtMs = this.now();
        }
        this.appendEvent(state, at, "session", "hook_session_end", {
          reason: event.reason ?? null,
        });
        break;

      case "SubagentStart":
        // One started with no turn on is Claude's own helper, not work it was given.
        if (typeof event.agent_id === "string" && event.agent_id && !turnHasEnded(state.snapshot.turn_state)) {
          const type = typeof event.agent_type === "string" && event.agent_type ? maskSecrets(event.agent_type).slice(0, 60) : null;
          state.openSubagents.set(event.agent_id, { type, at: this.now() });
        }
        state.snapshot.last_meaningful_progress_at = at;
        this.appendEvent(state, at, "session", "hook_subagent_start", {
          agent_id: event.agent_id ?? null,
          agent_type: event.agent_type ?? null,
        });
        break;

      case "SubagentStop":
        if (typeof event.agent_id === "string") state.openSubagents.delete(event.agent_id);
        // A tool call that began after the turn ended, with no prompt, was
        // the subagent's (Claude's after-turn helper), even when the hook
        // didn't say so; it won't report finishing, and the turn is over.
        if (state.pendingPreToolUse && state.pendingPreToolUseAfterTurn) {
          if (state.awaitingInputTimer) {
            clearTimeout(state.awaitingInputTimer);
            state.awaitingInputTimer = null;
          }
          state.pendingPreToolUse = false;
          state.pendingPreToolUseAfterTurn = false;
          state.snapshot.pending_tool_use_at = undefined;
          state.snapshot.active_tool_calls = state.activeToolCalls.size;
          state.snapshot.foreground_tool = undefined;
          state.snapshot.turn_state = "turn_complete";
        }
        this.appendEvent(state, at, "session", "hook_subagent_stop", {
          agent_id: event.agent_id ?? null,
          agent_type: event.agent_type ?? null,
        });
        break;

      case "PreCompact":
        this.appendEvent(state, at, "session", "hook_pre_compact", {
          trigger: event.trigger ?? null,
        });
        break;

      case "PostCompact":
        state.snapshot.last_meaningful_progress_at = at;
        this.appendEvent(state, at, "session", "hook_post_compact", {
          trigger: event.trigger ?? null,
        });
        break;

      default:
        this.appendEvent(
          state,
          at,
          "session",
          `hook_${event.hook_event_name}`,
          {},
        );
        break;
    }

    this.updateDerivedStatus(state);
  }

  /**
   * Stops all watchers/timers and removes a closed terminal from `terminals`
   * and `ptyToTerminal` so closed sessions never leak memory in Main.
   */
  unregisterTerminal(terminalId: string): boolean {
    const state = this.terminals.get(terminalId);
    if (!state) return false;

    this.stopProcessPolling(state);
    this.stopSessionTracking(state);
    if (state.awaitingInputTimer) {
      clearTimeout(state.awaitingInputTimer);
      state.awaitingInputTimer = null;
    }

    if (state.ptyId !== null && this.ptyToTerminal.get(state.ptyId) === terminalId) {
      this.ptyToTerminal.delete(state.ptyId);
    }
    for (const [ptyId, mappedTerminalId] of this.ptyToTerminal.entries()) {
      if (mappedTerminalId === terminalId) {
        this.ptyToTerminal.delete(ptyId);
      }
    }

    state.activeToolCalls.clear();
    state.openCodeEventKeys.clear();
    state.openSubagents.clear();
    state.listeningPids.clear();
    state.events.length = 0;
    state.outputScanner = null;
    state.sessionRemainder = "";
    state.sessionFile = null;

    this.terminals.delete(terminalId);
    return true;
  }

  dispose(): void {
    for (const state of this.terminals.values()) {
      this.stopProcessPolling(state);
      this.stopSessionTracking(state);
      if (state.awaitingInputTimer) {
        clearTimeout(state.awaitingInputTimer);
        state.awaitingInputTimer = null;
      }
    }
  }

  private ensureState(
    terminalId: string,
    registration?: RegisterTerminalInput,
  ): TerminalState {
    const existing = this.terminals.get(terminalId);
    if (existing) return existing;
    const state: TerminalState = {
      id: terminalId,
      activeToolCalls: new Map<string, ActiveToolCall>(),
      events: [],
      nextEventId: 1,
      lastTerminalTurnAtMs: null,
      lastContractKey: null,
      lastHookToolAt: 0,
      lastProcessKey: null,
      pendingPreToolUse: false,
      pendingPreToolUseAt: 0,
      pendingPreToolUseAfterTurn: false,
      permissionHook: false,
      awaitingInputTimer: null,
      lastTokenTotal: null,
      openCodeEventKeys: new Set<string>(),
      antigravityStatus: null,
      processPollTimer: null,
      ptyId: registration?.ptyId ?? null,
      sessionFile: null,
      sessionPollTimer: null,
      sessionReadInFlight: false,
      sessionRemainder: "",
      discardingOversizedLine: false,
      firstPromptScannedOnce: false,
      sessionWatcher: null,
      sessionWalWatcher: null,
      sessionWatchTimer: null,
      turns: new TurnClock(this.turnStore?.get(terminalId)),
      priming: false,
      ptySince: null,
      watchingSince: this.now(),
      sessionTitle: null,
      codexTitleReadAtMs: 0,
      draftPending: false,
      compactRequestedAtMs: null,
      sessionOffset: 0,
      shellPid: registration?.shellPid ?? null,
      agentTerminal: registration?.agentTerminal ?? false,
      outputScanner: null,
      chatTurn: null,
      openSubagents: new Map(),
      listeningPids: new Set(),
      snapshot: buildBaseSnapshot(
        registration ?? {
          terminalId,
          worktreePath: "",
        },
      ),
    };
    this.terminals.set(terminalId, state);
    this.stampTurn(state, false);
    if (state.ptyId !== null) {
      this.ptyToTerminal.set(state.ptyId, terminalId);
    }
    return state;
  }

  private appendEvent(
    state: TerminalState,
    at: string | undefined,
    source: TelemetryEvent["source"],
    kind: string,
    data: Record<string, unknown>,
  ): void {
    const event: TelemetryEvent = {
      id: `${state.snapshot.terminal_id}:${state.nextEventId++}`,
      at: at ?? isoNow(this.now),
      terminal_id: state.snapshot.terminal_id,
      workflow_id: state.snapshot.workflow_id,
      assignment_id: state.snapshot.assignment_id,
      source,
      kind,
      data,
    };
    state.events.push(event);
    if (state.events.length > this.eventLimit) {
      state.events.splice(0, state.events.length - this.eventLimit);
    }
  }

  private probeContractState(
    assignment: AssignmentRecord,
    workflowId: string,
  ): ContractState {
    const run = assignment.active_run_id
      ? assignment.runs.find((r) => r.id === assignment.active_run_id)
      : assignment.runs[assignment.runs.length - 1];
    if (!run) {
      return { resultExists: false };
    }

    const resultExists = fs.existsSync(run.result_file);
    let resultValid: boolean | undefined;

    if (resultExists) {
      try {
        const raw = JSON.parse(fs.readFileSync(run.result_file, "utf-8"));
        validateRunResult(raw, {
          workbench_id: workflowId,
          assignment_id: assignment.id,
          run_id: run.id,
        });
        resultValid = true;
      } catch {
        resultValid = false;
      }
    }

    return {
      resultExists,
      resultValid,
      contractActivityAt: safeMtime(run.result_file),
    };
  }

  private syncContractState(state: TerminalState): void {
    if (
      !state.snapshot.repo_path ||
      !state.snapshot.assignment_id ||
      !state.snapshot.workflow_id
    ) {
      return;
    }

    const assignment = new AssignmentManager(
      state.snapshot.repo_path,
      state.snapshot.workflow_id,
    ).load(state.snapshot.assignment_id);
    if (!assignment) return;

    const contract = this.probeContractState(
      assignment,
      state.snapshot.workflow_id,
    );
    const contractKey = JSON.stringify(contract);
    const previousActivityAt = state.snapshot.contract_activity_at;

    state.snapshot.result_exists = contract.resultExists;
    state.snapshot.result_valid = contract.resultValid;
    state.snapshot.contract_activity_at = contract.contractActivityAt;

    if (contractKey !== state.lastContractKey) {
      state.lastContractKey = contractKey;
      if (contract.contractActivityAt) {
        state.snapshot.last_meaningful_progress_at =
          contract.contractActivityAt;
      }

      if (contract.resultExists) {
        this.appendEvent(
          state,
          contract.contractActivityAt,
          "contract",
          "result_written",
          {},
        );
      }
      if (contract.resultValid === false) {
        this.appendEvent(
          state,
          contract.contractActivityAt,
          "contract",
          "contract_invalid",
          {
            result_valid: false,
          },
        );
      } else if (contract.resultValid) {
        this.appendEvent(
          state,
          contract.contractActivityAt,
          "contract",
          "contract_validated",
          {
            result_valid: true,
          },
        );
      }
    } else if (
      contract.contractActivityAt &&
      contract.contractActivityAt !== previousActivityAt
    ) {
      state.snapshot.last_meaningful_progress_at = contract.contractActivityAt;
    }
  }

  private updateDerivedStatus(
    state: TerminalState,
    options?: { force?: boolean },
  ): void {
    if (state.snapshot.chat_alive) this.applyChatTurn(state);
    // While a history is replayed its ends are old ones: the events' own times decide.
    if (!state.priming && turnHasEnded(state.snapshot.turn_state)) state.turns.end(this.now());
    const turnChanged = this.stampTurn(state);
    const prev = state.snapshot.derived_status;
    const prevTurn = state.snapshot.turn_state;
    const prevTool = state.snapshot.foreground_tool;
    const prevTaskStatus = state.snapshot.task_status;
    const prevTaskStatusSource = state.snapshot.task_status_source;

    const taskStatus = deriveTelemetryTaskStatus(
      state.snapshot,
      this.now(),
      this.sessionHeartbeatMs,
    );
    state.snapshot.task_status = taskStatus.status;
    state.snapshot.task_status_source = taskStatus.source;

    state.snapshot.derived_status = deriveTelemetryStatus(
      state.snapshot,
      this.now(),
      this.stallThresholdMs,
      this.sessionHeartbeatMs,
    );

    if (
      this.onSnapshotChanged &&
      !state.priming &&
      (options?.force ||
        state.snapshot.derived_status !== prev ||
        turnChanged ||
        state.snapshot.turn_state !== prevTurn ||
        state.snapshot.foreground_tool !== prevTool ||
        state.snapshot.task_status !== prevTaskStatus ||
        state.snapshot.task_status_source !== prevTaskStatusSource)
    ) {
      this.onSnapshotChanged(state.id, { ...state.snapshot });
    }
  }

  /** Copies the turn's number to the snapshot, and saves it. True when it changed. */
  private stampTurn(state: TerminalState, save = true): boolean {
    const { seq, startedAt, endedAt } = state.turns.stamp();
    const snapshot = state.snapshot;
    if (snapshot.turn_seq === seq && snapshot.turn_began_at === (startedAt ?? undefined) && snapshot.turn_ended_at === (endedAt ?? undefined)) return false;
    snapshot.turn_seq = seq;
    snapshot.turn_began_at = startedAt ?? undefined;
    snapshot.turn_ended_at = endedAt ?? undefined;
    if (save) this.turnStore?.set(state.id, state.turns.saved());
    return true;
  }

  /**
   * What a session file's line says about which turn it is. A line replayed
   * on attach counts only if it was written while Feynest was looking.
   */
  private clockSessionEvent(state: TerminalState, event: NormalizedSessionTelemetryEvent, at: number): void {
    if (event.event_type === "compacted" || event.event_type === "context_compacted") {
      state.turns.compaction();
      return;
    }
    if (event.turn_state && isTerminalTurnState(event.turn_state)) {
      state.turns.end(at);
      return;
    }
    const mayStart = !state.priming || at >= Math.max(state.watchingSince, state.ptySince ?? 0);
    if (!mayStart || event.event_type === "token_count") return;
    if (event.event_type === "task_started" || event.event_type === "turn_started") {
      state.turns.maybe(at);
      return;
    }
    const fromPerson = event.role === "user" && (event.event_type === "user_message" || event.event_type === "message");
    if (state.turns.undecided) {
      // Compacting thinks and writes too; only a message to it or a tool shows work.
      if (fromPerson || event.tool_name) state.turns.seen(at);
      return;
    }
    if (event.turn_state && isActiveTurnState(event.turn_state)) state.turns.seen(at);
  }

  /**
   * In a chat the engine's word stands: hooks, session files and the
   * waiting-for-you timer also write the turn, and can be late, or wrong
   * about a turn that failed and is about to be tried again.
   */
  private applyChatTurn(state: TerminalState): void {
    const turn = state.chatTurn;
    const snapshot = state.snapshot;
    if (turn === null) {
      this.endTurnOfAnotherProcess(state);
      return;
    }
    if (turn.state === "active") {
      if (!isActiveTurnState(snapshot.turn_state)) snapshot.turn_state = "in_turn";
      return;
    }
    if (turn.state === "waiting_human") {
      snapshot.turn_state = "awaiting_input";
      return;
    }
    this.clearTurnTools(state);
    snapshot.turn_state = turn.outcome === "aborted" ? "turn_aborted" : "turn_complete";
    snapshot.last_hook_error = turn.outcome === "error" ? maskSecrets(turn.error ?? "unknown") : undefined;
    if (turn.outcome !== "error") snapshot.last_hook_error_details = undefined;
  }

  private async pollProcesses(terminalId: string, shellPid: number): Promise<void> {
    try {
      const snapshot = await this.readProcesses(shellPid);
      // Another process took its place while we looked.
      const state = this.terminals.get(terminalId);
      if (!state || state.shellPid !== shellPid) return;
      // Only probe listening TCP ports when there is at least one shell-wrapper
      // background job under this terminal (zero overhead when idle).
      const hasShellJobs = snapshot.descendantProcesses.some(
        (p) => shellJobCommandFor(state.snapshot.provider, p.command) !== null,
      );
      if (hasShellJobs) {
        const directListening = await this.readListening(snapshot.descendantProcesses.map((p) => p.pid)).catch(() => new Set<number>());
        if (this.terminals.get(terminalId)?.shellPid !== shellPid) return;
        state.listeningPids = listeningAncestorPids(snapshot.descendantProcesses, directListening);
      } else {
        state.listeningPids = new Set();
      }
      this.recordProcessSnapshot(terminalId, {
        descendantProcesses: snapshot.descendantProcesses.map((process) => ({
          pid: process.pid,
          command: process.command,
          cli_type: process.cliType,
        })),
        foregroundTool: snapshot.foregroundTool,
      });
    } catch {
      // `ps` failed: the next poll looks again.
    }
  }

  private startProcessPolling(terminalId: string, shellPid: number): void {
    if (this.processPollIntervalMs <= 0) {
      return;
    }
    const state = this.ensureState(terminalId);
    this.stopProcessPolling(state);
    state.shellPid = shellPid;
    state.snapshot.shell_pid = shellPid;
    void this.pollProcesses(terminalId, shellPid);
    state.processPollTimer = setInterval(() => {
      void this.pollProcesses(terminalId, shellPid);
    }, this.processPollIntervalMs);
  }

  private stopProcessPolling(state: TerminalState): void {
    if (state.processPollTimer) {
      clearInterval(state.processPollTimer);
      state.processPollTimer = null;
    }
  }

  private startSessionTracking(state: TerminalState): void {
    if (!state.sessionFile) return;
    const read = () => {
      void this.readSessionDelta(state);
    };
    // A database write arrives as a burst of events; one read covers it,
    // and none can pile up faster than this.
    const coalescedRead = () => {
      if (state.sessionWatchTimer) return;
      state.sessionWatchTimer = setTimeout(() => {
        state.sessionWatchTimer = null;
        read();
      }, OPENCODE_WATCH_COALESCE_MS);
    };
    // OpenCode writes into the -wal file while it runs. On macOS a watch on
    // the directory misses those writes (seen 14 Oct: about 30 writes during
    // one reply, the directory watch fired only when OpenCode exited), so a
    // prompt waited for the poll. A watch on the file itself sees each one.
    // SQLite replaces the file now and then, which ends that watch; it is set
    // up again then, and when the directory shows the file reappearing.
    const walFile = `${state.sessionFile}-wal`;
    const watchWal = () => {
      state.sessionWalWatcher?.close();
      state.sessionWalWatcher = null;
      if (!state.sessionPollTimer) return; // Tracking stopped.
      try {
        const watcher = fs.watch(walFile, (event) => {
          if (event === "rename") watchWal();
          coalescedRead();
        });
        state.sessionWalWatcher = watcher;
        watcher.on("error", (err) => {
          console.warn(`[telemetry] watching ${walFile} failed; reading it on the poll instead:`, err);
          watcher.close();
          if (state.sessionWalWatcher === watcher) state.sessionWalWatcher = null;
        });
      } catch (err) {
        // No -wal file yet; the directory watch sets this up when it appears.
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          console.warn(`[telemetry] can't watch ${walFile}; reading it on the poll instead:`, err);
        }
      }
    };

    state.sessionPollTimer = setInterval(read, this.sessionPollIntervalMs);
    const openCodeAtStart = isSqliteSessionProvider(state.snapshot.provider);
    if (openCodeAtStart) watchWal();
    try {
      const directory = path.dirname(state.sessionFile);
      const basename = path.basename(state.sessionFile);
      const watcher = fs.watch(directory, (_event, changedFile) => {
        const openCode = isSqliteSessionProvider(state.snapshot.provider);
        if (changedFile) {
          const changed = String(changedFile);
          if (openCode) {
            if (!changed.startsWith(basename)) return;
            // SQLite updates the -shm index whenever the database is read,
            // our own reads included. Reacting to it re-read the database,
            // which touched -shm again: a loop that held Feynest's main process
            // at 100% CPU for as long as an OpenCode terminal was open.
            if (changed.endsWith("-shm")) return;
            if (changed === path.basename(walFile) && !state.sessionWalWatcher) watchWal();
          } else if (changed !== basename) {
            return;
          }
        }
        if (!openCode) {
          read();
          return;
        }
        coalescedRead();
      });
      state.sessionWatcher = watcher;
      // Unhandled, a failed watch is an uncaught exception in the main
      // process; the session is still read on the poll.
      watcher.on("error", (err) => {
        console.warn(`[telemetry] watching ${directory} failed; reading the session on the poll instead:`, err);
        watcher.close();
        if (state.sessionWatcher === watcher) state.sessionWatcher = null;
      });
    } catch (err) {
      // A session's folder may not exist yet; the poll reads it once it does.
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn(`[telemetry] can't watch the folder of ${state.sessionFile}; reading the session on the poll instead:`, err);
      }
      state.sessionWatcher = null;
    }
  }

  private stopSessionTracking(state: TerminalState): void {
    if (state.sessionPollTimer) {
      clearInterval(state.sessionPollTimer);
      state.sessionPollTimer = null;
    }
    state.sessionWatcher?.close();
    state.sessionWatcher = null;
    state.sessionWalWatcher?.close();
    state.sessionWalWatcher = null;
    if (state.sessionWatchTimer) {
      clearTimeout(state.sessionWatchTimer);
      state.sessionWatchTimer = null;
    }
    state.sessionReadInFlight = false;
    state.sessionOffset = 0;
    state.sessionRemainder = "";
  }

  /**
   * Reads a newly attached session's recent history to learn where it is
   * now. Only the state it ends in is reported: replaying a finished turn
   * passes through "running" and back to "idle", and reporting each step
   * told the node event log (and the record) that every restored worker had
   * just finished a turn, on every app restart (seen 10 Oct).
   */
  private primeSessionFromTail(state: TerminalState): void {
    state.priming = true;
    try {
      this.replaySessionTail(state);
    } finally {
      state.priming = false;
      const last = Date.parse(state.snapshot.last_session_event_at ?? "");
      // Its file doesn't have the turn a prompt just began yet: it's still on.
      if (state.turns.isOpen && turnHasEnded(state.snapshot.turn_state) && !(last >= (state.turns.stamp().startedAt ?? 0))) {
        state.snapshot.turn_state = "in_turn";
      }
      const ownTurn = state.turns.isOpen && (state.turns.stamp().startedAt ?? 0) >= (state.ptySince ?? 0);
      if (state.ptySince !== null && !(last >= state.ptySince) && !ownTurn) this.endTurnOfAnotherProcess(state);
      this.updateDerivedStatus(state, { force: true });
    }
  }

  /**
   * A turn its session left open was the last process's, which is gone: one
   * opened again (a workdesk you came back to, a restart) waits for you, not
   * on the tool the old one was stopped in.
   */
  private endTurnOfAnotherProcess(state: TerminalState): void {
    const turn = state.snapshot.turn_state;
    if (!isActiveTurnState(turn) && turn !== "awaiting_input") {
      // One still counted as open from before a restart is over too, or the next would be taken for it.
      const before = state.snapshot.chat_alive || state.ptySince === null || (state.turns.stamp().startedAt ?? 0) < state.ptySince;
      if (state.turns.isOpen && before) state.turns.forget();
      return;
    }
    this.clearTurnTools(state);
    state.lastTerminalTurnAtMs = this.now();
    state.snapshot.turn_state = "turn_aborted";
  }

  /** The turn is over: no tool of it is running or waiting for you. */
  private clearTurnTools(state: TerminalState): void {
    if (state.awaitingInputTimer) {
      clearTimeout(state.awaitingInputTimer);
      state.awaitingInputTimer = null;
    }
    state.pendingPreToolUse = false;
    state.activeToolCalls.clear();
    state.snapshot.pending_tool_use_at = undefined;
    state.snapshot.active_tool_calls = 0;
    state.snapshot.foreground_tool = undefined;
    state.snapshot.turn_started_at = undefined;
  }

  private replaySessionTail(state: TerminalState): void {
    if (!state.sessionFile) return;
    if (isOpenCodeProvider(state.snapshot.provider)) {
      this.readOpenCodeSessionDelta(state);
      return;
    }
    if (state.snapshot.provider === "antigravity") {
      this.readAntigravitySessionDelta(state);
      return;
    }
    try {
      const stat = fs.statSync(state.sessionFile);
      const size = stat.size;
      if (size === 0) return;
      const readStart = Math.max(0, size - this.sessionPrimeBytes);
      const fd = fs.openSync(state.sessionFile, "r");
      const buffer = Buffer.alloc(size - readStart);
      fs.readSync(fd, buffer, 0, size - readStart, readStart);
      fs.closeSync(fd);

      const content = buffer.toString("utf-8");
      let lines = content.split("\n");
      if (readStart > 0 && !content.startsWith("\n")) {
        lines = lines.slice(1);
      }
      const trailing = lines.at(-1) ?? "";
      const completeLines = trailing === "" ? lines : lines.slice(0, -1);
      for (const line of completeLines) {
        if (!line.trim()) continue;
        const provider = toSessionProvider(state.snapshot.provider);
        if (!provider) continue;
        this.recordSessionTelemetry(
          state.snapshot.terminal_id,
          parseSessionTelemetryLine(line, provider),
        );
      }
      if (
        trailing !== "" &&
        Buffer.byteLength(trailing, "utf-8") > MAX_SESSION_REMAINDER_BYTES
      ) {
        state.sessionRemainder = "";
        state.discardingOversizedLine = true;
      } else {
        state.sessionRemainder = trailing === "" ? "" : trailing;
        state.discardingOversizedLine = false;
      }
      state.sessionOffset = size;
    } catch {}
  }

  private readOpenCodeSessionDelta(state: TerminalState): void {
    if (!state.sessionFile || !state.snapshot.session_id) return;
    const read = readOpenCodeSessionTelemetry({
      dbPath: state.sessionFile,
      sessionId: state.snapshot.session_id,
      seenEventKeys: state.openCodeEventKeys,
    });
    for (const key of read.eventKeys) {
      rememberSeenEventKey(state.openCodeEventKeys, key);
    }
    if (read.events.length > 0) {
      this.recordSessionTelemetry(state.snapshot.terminal_id, read.events);
    }
    if (read.sessionTitle && read.sessionTitle !== state.sessionTitle) {
      this.recordSessionTelemetry(state.snapshot.terminal_id, [
        { event_type: "session_title", title: read.sessionTitle, meaningful_progress: false },
      ]);
    }
    if (
      read.firstUserPrompt &&
      state.snapshot.first_user_prompt !== read.firstUserPrompt
    ) {
      state.snapshot.first_user_prompt = read.firstUserPrompt;
      this.updateDerivedStatus(state, { force: true });
    }
  }

  /**
   * agy keeps each conversation's status and title in one row of its
   * summaries database (T-91): its turn starts and ends, and its own title,
   * become this terminal's telemetry the way OpenCode's database rows do.
   */
  private readAntigravitySessionDelta(state: TerminalState): void {
    if (!state.sessionFile || !state.snapshot.session_id) return;
    const read = readAntigravitySessionTelemetry({
      dbPath: state.sessionFile,
      sessionId: state.snapshot.session_id,
      seenEventKeys: state.openCodeEventKeys,
      previousStatus: state.antigravityStatus,
      now: () => isoNow(this.now),
    });
    for (const key of read.eventKeys) {
      rememberSeenEventKey(state.openCodeEventKeys, key);
    }
    if (read.status !== undefined) state.antigravityStatus = read.status;
    if (read.events.length > 0) {
      this.recordSessionTelemetry(state.snapshot.terminal_id, read.events);
    }
    if (read.sessionTitle && read.sessionTitle !== state.sessionTitle) {
      this.recordSessionTelemetry(state.snapshot.terminal_id, [
        { event_type: "session_title", title: read.sessionTitle, meaningful_progress: false },
      ]);
    }
    if (read.firstUserPrompt && state.snapshot.first_user_prompt !== read.firstUserPrompt) {
      state.snapshot.first_user_prompt = read.firstUserPrompt;
      this.updateDerivedStatus(state, { force: true });
    }
  }

  /**
   * Codex keeps a thread's name in its state database, not the session
   * file, and a rename there doesn't touch the file: read it on the
   * session poll, no more than every CODEX_TITLE_READ_MS (T-87).
   */
  private readCodexTitle(state: TerminalState): void {
    if (state.snapshot.provider !== "codex" || !state.snapshot.session_id) return;
    const now = this.now();
    if (now - state.codexTitleReadAtMs < CODEX_TITLE_READ_MS) return;
    state.codexTitleReadAtMs = now;
    const title = this.codexTitleReader(state.snapshot.session_id);
    if (title && title !== state.sessionTitle) {
      this.recordSessionTelemetry(state.snapshot.terminal_id, [
        { event_type: "session_title", title, meaningful_progress: false },
      ]);
    }
  }

  private async readSessionDelta(state: TerminalState): Promise<void> {
    if (!state.sessionFile || state.sessionReadInFlight) return;
    if (isOpenCodeProvider(state.snapshot.provider)) {
      this.readOpenCodeSessionDelta(state);
      return;
    }
    if (state.snapshot.provider === "antigravity") {
      this.readAntigravitySessionDelta(state);
      return;
    }
    this.readCodexTitle(state);
    if (this.now() - state.lastHookToolAt < 2_000) return;
    state.sessionReadInFlight = true;
    try {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(state.sessionFile);
      } catch {
        return;
      }
      if (stat.size < state.sessionOffset) {
        state.sessionOffset = 0;
        state.sessionRemainder = "";
        state.discardingOversizedLine = false;
      }
      if (stat.size === state.sessionOffset) {
        return;
      }

      const byteLength = Math.min(
        stat.size - state.sessionOffset,
        MAX_DELTA_READ_BYTES,
      );
      const buffer = Buffer.allocUnsafe(byteLength);
      let bytesRead = 0;
      const fd = fs.openSync(state.sessionFile, "r");
      try {
        bytesRead = fs.readSync(fd, buffer, 0, byteLength, state.sessionOffset);
      } finally {
        fs.closeSync(fd);
      }
      if (bytesRead <= 0) {
        return;
      }

      state.sessionOffset += bytesRead;
      let text = buffer.subarray(0, bytesRead).toString("utf-8");

      if (state.discardingOversizedLine) {
        const nlIdx = text.indexOf("\n");
        if (nlIdx === -1) {
          state.sessionRemainder = "";
          return;
        }
        text = text.slice(nlIdx + 1);
        state.discardingOversizedLine = false;
      }

      const chunk = `${state.sessionRemainder}${text}`;
      const lines = chunk.split("\n");
      const trailing = lines.pop() ?? "";
      if (Buffer.byteLength(trailing, "utf-8") > MAX_SESSION_REMAINDER_BYTES) {
        state.sessionRemainder = "";
        state.discardingOversizedLine = true;
      } else {
        state.sessionRemainder = trailing;
      }

      for (const line of lines) {
        if (!line.trim()) continue;
        const provider = toSessionProvider(state.snapshot.provider);
        if (!provider) continue;
        this.recordSessionTelemetry(
          state.snapshot.terminal_id,
          parseSessionTelemetryLine(line, provider),
        );
      }

      // Retry first-user-prompt extraction at most once after initial attach
      // missed it (e.g. file was empty at attach), so missing prompts never
      // trigger repeated head scans on every subsequent tick.
      if (
        !state.snapshot.first_user_prompt &&
        !state.firstPromptScannedOnce &&
        state.sessionFile
      ) {
        state.firstPromptScannedOnce = true;
        const prompt = extractFirstUserPrompt(
          state.sessionFile,
          state.snapshot.provider,
          state.snapshot.session_id,
        );
        if (prompt) {
          state.snapshot.first_user_prompt = prompt;
        }
      }
    } finally {
      state.sessionReadInFlight = false;
    }
  }

  getManagedSessions(): SessionInfo[] {
    const results: SessionInfo[] = [];
    for (const [_terminalId, state] of this.terminals) {
      const snap = state.snapshot;
      if (!snap.session_id || !snap.session_file) continue;

      const sessionEvents = state.events.filter((e) => e.source === "session");
      const startedAt =
        sessionEvents[0]?.at ??
        snap.last_meaningful_progress_at ??
        new Date().toISOString();

      results.push({
        sessionId: snap.session_id,
        projectDir: snap.worktree_path,
        filePath: snap.session_file,
        isLive: isLive(snap),
        isManaged: true,
        status: this.mapTurnStateToStatus(snap.turn_state, snap.derived_status),
        currentTool: snap.foreground_tool,
        startedAt,
        lastActivityAt:
          snap.last_meaningful_progress_at ?? new Date().toISOString(),
        messageCount: sessionEvents.length,
        tokenTotal: state.lastTokenTotal ?? 0,
      });
    }
    return results;
  }

  private mapTurnStateToStatus(
    turn: TelemetryTurnState,
    derived: TelemetryDerivedStatus,
  ): SessionInfo["status"] {
    if (derived === "error") return "error";
    if (turn === "tool_running" || turn === "tool_pending")
      return "tool_running";
    if (turn === "thinking" || turn === "in_turn") {
      // Only report "generating" when derived status confirms the agent is
      // actively progressing.  Stale turn_state (e.g. from a previous session
      // that didn't fire a Stop hook) should not show as "Thinking".
      return derived === "progressing" ? "generating" : "idle";
    }
    if (turn === "turn_complete") return "turn_complete";
    return "idle";
  }
}

/** What a tool call is about, in one line: its command or file, so one approval reads apart from the next. */
export function toolDetail(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const o = input as Record<string, unknown>;
  const raw = Array.isArray(o.command) ? o.command.filter((x) => typeof x === "string").join(" ") : o.command ?? o.cmd ?? o.file_path ?? o.path ?? o.url;
  if (typeof raw !== "string") return undefined;
  const line = raw.replace(/\s+/g, " ").trim();
  if (!line) return undefined;
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}
