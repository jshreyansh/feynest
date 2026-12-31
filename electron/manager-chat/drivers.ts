import { brokenProcess, unexpectedExit } from "../../shared/chat-failure";
import { advertisedCompact } from "../../shared/chat-context";
import { randomUUID } from "node:crypto";
import type { ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from "node:child_process";
import type { ApprovalDecision, ChatAnswers, ChatAttachment, ChatEvent, ChatSettings } from "../../shared/chat-events";
import { withMentions } from "../../shared/chat-attachments";
import type { ChatJobPatch } from "../../shared/chat-jobs";
import type { AcpStreamState } from "../../shared/chat-stream-acp";
import { AcpTerminalError, AcpTerminals, commandLabel, type TerminalSpawn } from "./acp-terminals";
import { startAcpDriver, type AcpMcpServer } from "./acp-driver";
import type { PendingApprovalRpcMeta } from "./approval-ledger";
import { isDaemonPipeProcess } from "./daemon-pipe-process";
import { returnUnsent } from "./unsent";
import { readOpenCodeShellEnds } from "./opencode-shells";
import { elicitationResult, type Elicitation } from "../../shared/chat-elicitation";
import {
  claudeAnswerInput,
  claudeApprovalLine,
  claudeElicitation,
  claudeElicitationLine,
  claudeCapabilities,
  claudeControlLine,
  claudeInterruptLine,
  claudeDenyMessage,
  claudeKeepPlanningMessage,
  claudeSent,
  claudeUserLine,
  createClaudeStreamState,
  parseClaudeLine,
} from "../../shared/chat-stream-claude";
import {
  approvalWhat,
  fullAccessAllows,
  CODEX_MODES,
  CODEX_ASYNC_QUESTION_PREFIX,
  CODEX_PLAN_PREFIX,
  codexApprovalResult,
  codexAsyncReply,
  codexCapabilities,
  codexElicitationResult,
  codexJobOutput,
  codexJobsListed,
  codexQuestionResult,
  codexRateLimit,
  codexUserInput,
  createCodexStreamState,
  parseCodexMessage,
} from "../../shared/chat-stream-codex";

/**
 * The agent process behind a chat, one per manager in chat mode (T6.2).
 * Each driver starts its agent in the agent's structured protocol and
 * reports what happens as chat events; the engine (chat-engine.ts) does
 * the rest. Spawning is passed in, so tests drive these with fakes.
 */

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptionsWithoutStdio,
) => ChildProcessWithoutNullStreams;

export interface DriverOptions {
  command: string;
  /** Extra arguments: Feynest's bridge wiring from the agent's adapter. */
  bridgeArgs: readonly string[];
  cwd: string;
  /** Additional workdesk folder roots allowed for workspace-scoped auto-edits (T-97). */
  extraRoots?: readonly string[];
  /** Rendered Feynest memory brief for protocols that accept native system-prompt append (T-97). */
  memoryBrief?: string | null;
  env: Record<string, string>;
  /** The session to resume, or null for a new one. */
  sessionId: string | null;
  spawn: SpawnFn;
  emit: (event: ChatEvent) => void;
  /**
   * Audit 2 Section 2.2 Bug 2: live check for whether the desktop window is open.
   * When returning `false`, NO driver may auto-approve or auto-allow any pending ask.
   */
  isWindowOpen?: () => boolean;
  /**
   * True when attaching to an already-running daemon pipe process (Track T4).
   * Skips initial handshake (`initialize` / `thread/start` / `session/load`) so
   * the live session resumes seamlessly with cursor replay.
   */
  reattached?: boolean;
  /** True when the reattached session was mid-turn at detach time (B4 ACP reattach). */
  initialInTurn?: boolean;
  /** For the debug log; never shown in the chat. */
  log?: (line: string) => void;
}

export interface ChatDriver {
  compact?(): void;
  /**
   * The person's message, with any files sent with it. `id`: its message's;
   * one the driver still holds when it is interrupted, never given to the
   * agent, is handed back as `message_returned` with it.
   */
  send(text: string, attachments?: readonly ChatAttachment[], id?: string): void;
  /**
   * A running turn can't be steered: the engine keeps what is sent meanwhile
   * in its own saved queue rather than the driver in a private one.
   */
  oneAtATime?: boolean;
  /**
   * Cancels any open turn and sends this message immediately (ACP "Send now"
   * escape hatch when a turn cannot be steered mid-flight, e.g. an open
   * `schedule` timer).
   */
  interruptAndSend?(text: string, attachments?: readonly ChatAttachment[]): void;
  interrupt(): void;
  /** `note`: what the person said with a deny; for a plan, what they'd change while they keep planning. */
  answer(requestId: string, decision: ApprovalDecision, note?: string): "sent" | "gone";
  /** Answers the agent's questions; null skips them. */
  answerQuestion(requestId: string, answers: ChatAnswers | null): "sent" | "gone";
  /** Restores an unanswered afterTurn question loaded from history after restart (Codex). */
  restoreAsyncQuestion?(question: { requestId: string; toolCallId?: string; questions: readonly import("../../shared/chat-events").ChatQuestion[] }): void;
  /** Returns minimal non-secret RPC metadata for an open approval so it can survive detach/reattach (B4). */
  getPendingApprovalRpcMeta?(requestId: string): PendingApprovalRpcMeta | null;
  /** Restores a pre-detach pending approval into the driver's pending map after daemon reattach (B4). */
  restorePendingApproval?(ask: { requestId: string; toolName: string; rpcMeta?: PendingApprovalRpcMeta }): void;
  /**
   * Syncs CLI-native permission mode when the desktop window closes or reopens (B1).
   * Closing immediately downgrades permissive auto modes; reopening restores user's desired mode.
   */
  syncWindowOpen?(open: boolean): void;
  /** Changes the model, effort or mode from the next thing the agent does. */
  configure(settings: Partial<ChatSettings>): void;
  stop(): void;
  /**
   * Detaches from a daemon-hosted pipe process without killing the agent,
   * closing remote stdin, or cancelling pending asks (Track T4).
   */
  detach?(): void;
  /** Sends SIGKILL if the process did not exit after graceful stop(). */
  forceKill?(): void;
  /** Resolves once the driver's underlying child process has exited (or errored). */
  waitForExit?: Promise<void>;
  /** Forks the live session natively (ACP `session/fork`) into a new independent session id. */
  fork?(): Promise<{ ok: true; sessionId: string } | { ok: false; error: string }>;
  /**
   * Stops one background job by the agent's id for it (T-3). Absent when the
   * agent gives no way to; the job's end arrives as a chat event, as any end does.
   */
  stopJob?(jobId: string): void;
  /** A job's latest output when the driver holds it itself (a command Feynest runs for an ACP agent). */
  jobOutput?(jobId: string): string | null;
}

const INIT_REQUEST = "feynest-initialize";

/**
 * Audit 2 B1: Permissive Claude CLI modes that auto-approve tools inside the CLI
 * and MUST be downgraded to `"default"` whenever `!isWindowOpen()`.
 */
export const CLAUDE_AUTO_MODES: ReadonlySet<string> = new Set([
  "bypassPermissions",
  "acceptEdits",
  "auto",
  "dontAsk",
]);

/** Splits a stream into lines, keeping a partial last line for the next chunk. */
function lineReader(onLine: (line: string) => void): (chunk: Buffer | string) => void {
  let buffer = "";
  return (chunk) => {
    buffer += chunk.toString();
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) onLine(line);
      newline = buffer.indexOf("\n");
    }
  };
}

/** The tail of what the process printed to stderr, for a failure message. */
function stderrTail(): { push: (chunk: Buffer | string) => void; text: () => string } {
  let tail = "";
  return {
    push: (chunk) => {
      tail = (tail + chunk.toString()).slice(-2000);
    },
    text: () => tail.trim().split("\n").slice(-3).join("\n"),
  };
}

/** What an Always allow covers: a shell command exactly, any other tool by name. */
export function allowKey(toolName: string, input: unknown): string {
  if (toolName === "Bash" && input && typeof input === "object" && typeof (input as { command?: unknown }).command === "string") {
    return `Bash:${(input as { command: string }).command}`;
  }
  return toolName;
}

/**
 * The rules an Always allow keeps: Claude's own suggestion when it made
 * one; for an MCP tool without one (Feynest's tools come without), that
 * tool by name, in the folder's local settings. Null when there's neither,
 * so the allow holds for this chat only.
 */
export function alwaysRules(toolName: string, suggestions: unknown): unknown[] | null {
  if (Array.isArray(suggestions) && suggestions.length > 0) return suggestions;
  if (!toolName.startsWith("mcp__")) return null;
  return [{ type: "addRules", rules: [{ toolName }], behavior: "allow", destination: "localSettings" }];
}

export function claudeArgs(sessionId: string | null, bridgeArgs: readonly string[]): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--include-partial-messages",
    "--verbose",
    // Permission asks come to Feynest as control requests and show as cards.
    "--permission-prompt-tool",
    "stdio",
    ...(sessionId ? ["--resume", sessionId] : []),
    ...bridgeArgs,
  ];
}

/** Claude Code over stream-json (`claude -p`), one process for the whole chat. */
export function startClaudeDriver(options: DriverOptions): ChatDriver {
  const state = createClaudeStreamState();
  /** Inputs and suggested rules of pending approvals, to answer them. */
  const pendingInputs = new Map<string, { input: unknown; suggestions: unknown; toolName: string; elicitation?: Elicitation }>();
  /**
   * What the person chose Always allow for, for the rest of this chat: a
   * tool by name, or a shell command exactly. A kept rule goes to Claude
   * too (alwaysRules), but not every ask gets one, and Claude can ask again
   * before it reads the rule back.
   */
  const alwaysAllowed = new Set<string>();
  /** stop_task requests sent, by request id: the job each would stop. */
  const pendingStops = new Map<string, string>();
  let interrupting = false;
  let exited = false;
  let resolveExited!: () => void;
  const waitForExit = new Promise<void>((resolve) => {
    resolveExited = resolve;
  });
  /** Stopped by Feynest (moved to the terminal, closed): not a failure. */
  let stopping = false;
  let detaching = false;
  const err = stderrTail();
  const windowIsOpen = () => options.isWindowOpen?.() ?? true;

  const child = options.spawn(options.command, claudeArgs(options.sessionId, options.bridgeArgs), {
    cwd: options.cwd,
    env: options.env,
  });

  child.stdout.on(
    "data",
    lineReader((line) => {
      try {
        const raw = JSON.parse(line) as {
          type?: string;
          request_id?: string;
          request?: { subtype?: string; tool_name?: string; input?: unknown; permission_suggestions?: unknown };
        };
        // What Claude offers (its models and modes), asked for at start.
        const reply = raw as { type?: string; response?: { request_id?: string; subtype?: string; response?: unknown; error?: unknown } };
        // A stop Claude refused (an unknown or ended task, a context that can't stop it): the job isn't stopping any more.
        const stopId = reply.type === "control_response" ? reply.response?.request_id : undefined;
        const stopOf = stopId ? pendingStops.get(stopId) : undefined;
        if (stopId && stopOf) {
          pendingStops.delete(stopId);
          if (reply.response?.subtype === "error") {
            options.log?.(`claude stop_task ${stopOf} refused: ${String(reply.response.error ?? "").slice(0, 300)}`);
            options.emit({ kind: "job", job: { id: stopOf, stopping: false }, at: new Date().toISOString() });
          }
          return;
        }
        if (reply.type === "control_response" && reply.response?.request_id === INIT_REQUEST) {
          if (reply.response.subtype === "success") {
            const commands = (reply.response.response as { commands?: unknown; slash_commands?: unknown } | undefined);
            if (commands && (Array.isArray(commands.commands) || Array.isArray(commands.slash_commands))) options.emit({ kind: "context_controls", controls: { compact: advertisedCompact(commands.commands ?? commands.slash_commands) } });
            const caps = claudeCapabilities(reply.response.response);
            options.emit({ kind: "capabilities", models: caps.models, modes: caps.modes, fork: "turn" });
            // Track actual mode active on CLI (including inherited ~/.claude/settings.json).
            if (appliedMode === null) appliedMode = caps.settings.mode;
            settings = { ...caps.settings, ...withoutNulls(settings) };
            options.emit({ kind: "settings", settings });
            // B1: Downgrade any inherited permissive CLI mode immediately when window is closed.
            if (!windowIsOpen()) syncClaudePermissionMode(false);
          }
          return;
        }
        if (raw.type === "control_cancel_request" && typeof raw.request_id === "string") {
          const cancelled = pendingInputs.get(raw.request_id);
          pendingInputs.delete(raw.request_id);
          if (cancelled?.elicitation || cancelled?.toolName === "AskUserQuestion") {
            options.emit({ kind: "question_settled", requestId: raw.request_id, outcome: "cancelled" });
          } else {
            options.emit({ kind: "approval_settled", requestId: raw.request_id, outcome: "cancelled" });
          }
          return;
        }
        if (raw.type === "control_request" && raw.request?.subtype === "elicitation" && raw.request_id) {
          pendingInputs.set(raw.request_id, { input: null, suggestions: null, toolName: "elicitation", elicitation: claudeElicitation(raw.request as Record<string, unknown>) });
        }
        if (raw.type === "control_request" && raw.request?.subtype === "can_use_tool" && raw.request_id) {
          const toolName = raw.request.tool_name ?? "tool";
          // Audit 2 Section 2.2 Bug 2: NEVER auto-approve when window is closed.
          // Allowed always earlier in this chat: answered without asking again only while window is open.
          if (windowIsOpen() && alwaysAllowed.has(allowKey(toolName, raw.request.input))) {
            write(claudeApprovalLine(raw.request_id, true, raw.request.input));
            return;
          }
          pendingInputs.set(raw.request_id, { input: raw.request.input, suggestions: raw.request.permission_suggestions, toolName });
        }
        // Reattached mid-turn: message_start arrived before detach, so seed a synthetic
        // messageId & block_start before parseClaudeLine drops orphaned content_block_delta frames.
        if (options.reattached && raw.type === "stream_event") {
          const ev = (raw as { event?: { type?: string; index?: unknown; delta?: { type?: string } } }).event;
          if (ev && ev.type !== "message_start" && !state.messageId) {
            state.messageId = `reattached-${options.sessionId ?? "turn"}`;
          }
          if (ev && ev.type === "content_block_delta" && typeof ev.index === "number" && state.messageId) {
            const key = `${state.messageId}:${ev.index}`;
            if (!state.streamed.has(key)) {
              state.streamed.add(key);
              const block =
                ev.delta?.type === "thinking_delta"
                  ? "thinking"
                  : ev.delta?.type === "input_json_delta"
                    ? "tool"
                    : "text";
              options.emit({ kind: "block_start", key, block });
            }
          }
        }
      } catch {
        // parseClaudeLine ignores it too.
      }
      for (const event of parseClaudeLine(state, line)) {
        if (event.kind === "turn_ended" && interrupting) {
          interrupting = false;
          options.emit({ ...event, outcome: "interrupted" });
          continue;
        }
        // Claude's task messages carry no time: a job starts and ends when they arrive.
        if ((event.kind === "job" || event.kind === "jobs_running") && !event.at) {
          options.emit({ ...event, at: new Date().toISOString() });
          continue;
        }
        options.emit(event);
      }
    }),
  );
  child.stderr.on("data", (chunk) => err.push(chunk));
  child.on("error", (error) => {
    if (exited || detaching) return;
    exited = true;
    resolveExited();
    options.emit(stopping ? { kind: "exited", code: null, error: error.message } : brokenProcess(error.message));
  });
  child.on("exit", (code, signal) => {
    if (exited || detaching) return;
    exited = true;
    resolveExited();
    options.log?.(`claude chat exited code=${code} signal=${signal ?? ""} ${stopping ? "(asked)" : "(unexpected)"} ${err.text()}`);
    if (stopping) options.emit({ kind: "exited", code: null });
    else options.emit(unexpectedExit("Claude", code, signal, err.text()));
  });

  const write = (line: string) => {
    if (!exited && !detaching && child.stdin.writable) child.stdin.write(line);
  };
  let settings: ChatSettings = { model: null, effort: null, mode: null };
  /** Actual permission mode currently active on the Claude CLI (distinct from desired `settings.mode`). */
  let appliedMode: string | null = null;
  let controlSeq = 0;
  const control = (request: Record<string, unknown>) => write(claudeControlLine(`feynest-control-${++controlSeq}`, request));

  /**
   * Audit 2 B1: Enforces safe `"default"` mode on the Claude CLI whenever `!open`,
   * without overwriting the user's desired `settings.mode`, and restores when `open`.
   */
  const syncClaudePermissionMode = (open: boolean) => {
    if (!open) {
      if (appliedMode === null || CLAUDE_AUTO_MODES.has(appliedMode)) {
        control({ subtype: "set_permission_mode", mode: "default" });
        appliedMode = "default";
      }
      return;
    }
    if (settings.mode && settings.mode !== appliedMode) {
      control({ subtype: "set_permission_mode", mode: settings.mode });
      appliedMode = settings.mode;
    }
  };

  if (!options.reattached) {
    write(claudeControlLine(INIT_REQUEST, { subtype: "initialize" }));
  }

  return {
    compact: () => { claudeSent(state); write(claudeUserLine("/compact")); },
    // Claude reads each `@path` as an attachment: an image as an image.
    send: (text, attachments = []) => {
      // B1: Ensure CLI permission mode is safe before starting a turn while window is closed.
      if (!windowIsOpen()) syncClaudePermissionMode(false);
      // The turn it starts is the person's: no note that a background job woke Claude.
      claudeSent(state);
      write(claudeUserLine(withMentions(text, attachments.map((a) => a.path))));
    },
    getPendingApprovalRpcMeta: (requestId) => (pendingInputs.has(requestId) ? { protocol: "claude" } : null),
    restorePendingApproval: ({ requestId, toolName }) => {
      if (!pendingInputs.has(requestId)) {
        pendingInputs.set(requestId, { input: {}, suggestions: null, toolName });
      }
    },
    syncWindowOpen: (open) => {
      syncClaudePermissionMode(open);
    },
    answerQuestion: (requestId, answers) => {
      const pending = pendingInputs.get(requestId);
      if (!pending) return "gone";
      pendingInputs.delete(requestId);
      if (pending.elicitation) {
        // An MCP server's question: accepted with the values, or declined when skipped.
        write(claudeElicitationLine(requestId, elicitationResult(pending.elicitation, answers)));
        options.emit({ kind: "question_settled", requestId, outcome: answers === null ? "skipped" : "answered" });
        return "sent";
      }
      // Skipped: answered with nothing, which Claude reads as skipped.
      write(claudeApprovalLine(requestId, true, claudeAnswerInput(pending.input, answers ?? {})));
      options.emit({ kind: "question_settled", requestId, outcome: answers === null ? "skipped" : "answered" });
      return "sent";
    },
    configure: (change) => {
      if (change.model !== undefined && change.model !== settings.model && change.model) control({ subtype: "set_model", model: change.model });
      if (change.effort !== undefined && change.effort !== settings.effort && change.effort) control({ subtype: "apply_flag_settings", settings: { effortLevel: change.effort } });
      if (change.mode !== undefined && change.mode) {
        // B1: Never push ANY CLAUDE_AUTO_MODES value while window is closed; keep desired settings.mode intact.
        const effectiveMode = !windowIsOpen() && CLAUDE_AUTO_MODES.has(change.mode) ? "default" : change.mode;
        if (effectiveMode !== appliedMode) {
          control({ subtype: "set_permission_mode", mode: effectiveMode });
          appliedMode = effectiveMode;
        }
      }
      settings = { ...settings, ...change };
      options.emit({ kind: "settings", settings });
    },
    interrupt: () => {
      interrupting = true;
      write(claudeInterruptLine(`interrupt-${randomUUID()}`));
    },
    answer: (requestId, decision, note) => {
      const pending = pendingInputs.get(requestId);
      if (!pending) return "gone";
      pendingInputs.delete(requestId);
      if (decision === "allow_always") alwaysAllowed.add(allowKey(pending.toolName, pending.input));
      const rules = decision === "allow_always" ? alwaysRules(pending.toolName, pending.suggestions) : null;
      if (decision === "deny") {
        // Keep planning: Claude stays in plan mode and revises, rather than stopping.
        const message = pending.toolName === "ExitPlanMode" ? claudeKeepPlanningMessage(note) : claudeDenyMessage(note);
        write(claudeApprovalLine(requestId, false, undefined, message));
      } else if (rules) {
        // A rule Claude keeps in the folder's settings, so later chats don't ask either.
        const line = JSON.parse(claudeApprovalLine(requestId, true, pending.input));
        line.response.response.updatedPermissions = rules;
        write(`${JSON.stringify(line)}\n`);
      } else {
        write(claudeApprovalLine(requestId, true, pending.input));
      }
      options.emit({ kind: "approval_settled", requestId, outcome: "answered" });
      return "sent";
    },
    // Claude's stop_task control request (seen working live on 2.1.332 for a
    // background shell, a Monitor and a background subagent): the task's
    // task_updated (killed) and task_notification (stopped) follow, then its
    // list, and an empty success answers the request.
    stopJob: (jobId) => {
      const requestId = `feynest-stop-${++controlSeq}`;
      pendingStops.set(requestId, jobId);
      write(claudeControlLine(requestId, { subtype: "stop_task", task_id: jobId }));
    },
    stop: () => {
      if (exited || detaching) return;
      stopping = true;
      child.stdin.end();
      child.kill("SIGTERM");
    },
    detach: () => {
      if (detaching) return;
      detaching = true;
      exited = true;
      resolveExited();
      if (isDaemonPipeProcess(child)) child.detach();
    },
    forceKill: () => {
      if (exited || detaching) return;
      try {
        child.kill("SIGKILL");
      } catch {
        // already dead
      }
    },
    waitForExit,
  };
}

/** Codex over JSON-RPC (`codex app-server`), one thread for the whole chat. */
export function startCodexDriver(options: DriverOptions): ChatDriver {
  const state = createCodexStreamState();
  let nextId = 0;
  let exited = false;
  let resolveExited!: () => void;
  const waitForExit = new Promise<void>((resolve) => {
    resolveExited = resolve;
  });
  /** Stopped by Feynest (moved to the terminal, closed): not a failure. */
  let stopping = false;
  let detaching = false;
  let ready = Boolean(options.reattached);
  if (options.reattached && options.sessionId) {
    state.threadId = options.sessionId;
  }
  const windowIsOpen = () => options.isWindowOpen?.() ?? true;
  const queued: Array<{ text: string; attachments: readonly ChatAttachment[]; id?: string }> = [];
  const pending = new Map<number, (result: { result?: unknown; error?: { code?: number; message?: string } }) => void>();
  const err = stderrTail();

  const child = options.spawn(options.command, ["app-server", ...options.bridgeArgs], {
    cwd: options.cwd,
    env: options.env,
  });

  const writeMessage = (message: Record<string, unknown>) => {
    if (!exited && !detaching && child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const request = (method: string, params: unknown): Promise<{ result?: unknown; error?: { code?: number; message?: string } }> =>
    new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      writeMessage({ id, method, params });
    });

  const fail = (message: string) => options.emit({ kind: "turn_ended", outcome: "error", error: message });

  let settings: ChatSettings = { model: null, effort: null, mode: null };
  /** What the person picked; the thread keeps the rest as it was. */
  let chosen: Partial<ChatSettings> = {};
  /** The mode Codex is actually working in: what its thread started with, or the last turn/start set. A pick applies from the next turn. */
  let applied: string | null = null;
  /** Actual approvalPolicy active on the current/last Codex turn (tracks `never` to prevent unsafe `turn/steer` when closed). */
  let appliedApprovalPolicy: string | null = null;
  const emitSettings = () => options.emit({ kind: "settings", settings: { ...settings, appliedMode: applied } });
  /** What each ask on screen is about, for the line that says Full access allowed it. */
  const asking = new Map<string, string>();
  const FULL_ACCESS = "full-access";
  /**
   * Full access means no asking: an ask from a turn still on the old mode,
   * or a card already showing, is allowed here (T-11). MCP tool prompts and
   * questions aren't sandbox asks and still go to the person.
   */
  const allowForFullAccess = (requestId: string, what: string): boolean => {
    // Audit 2 Section 2.2 Bug 2: NEVER auto-approve when window is closed.
    if (!windowIsOpen()) return false;
    const held = state.approvals.get(requestId);
    if (settings.mode !== FULL_ACCESS || !held || !fullAccessAllows(held)) return false;
    state.approvals.delete(requestId);
    asking.delete(requestId);
    writeMessage({ id: held.rpcId, result: codexApprovalResult(held.method, "allow_once", held) });
    options.log?.(`codex: allowed ${held.method} under Full access`);
    options.emit({ kind: "auto_allowed", id: `allowed-${requestId}`, what });
    return true;
  };
  /** The mode before Plan, to go back to when a plan is carried out. */
  let beforePlan: string | null = null;
  /** The thread was last set to plan collaboration, so leaving it has to be said. */
  let planning = false;
  /** An approved plan, carried out once the mode to work in has been picked (or shortly after). */
  let implementTimer: ReturnType<typeof setTimeout> | null = null;
  /** What a turn sets: only what the person picked (Codex keeps it for later turns too). */
  const turnOverrides = (): Record<string, unknown> => {
    const mode = CODEX_MODES.find((m) => m.id === chosen.mode);
    const model = chosen.model ?? settings.model;
    const wantsPlan = chosen.mode === "plan";
    // Plan mode is Codex's plan collaboration mode, which needs the model to plan with.
    const collaboration =
      model && (wantsPlan || planning)
        ? { collaborationMode: { mode: wantsPlan ? "plan" : "default", settings: { model, reasoning_effort: chosen.effort ?? settings.effort ?? null, developer_instructions: null } } }
        : {};
    if (model) planning = wantsPlan;
    const closed = !windowIsOpen();
    // B1: When window is closed, UNCONDITIONALLY force `approvalPolicy: "on-request"`
    // even when `chosen.mode` is undefined (e.g. reattach/resume or ~/.codex/config.toml defaulting to "never"),
    // and cap `dangerFullAccess` (or unknown/inherited thread sandbox) to `workspaceWrite` while windowless
    // without ever widening `readOnly`.
    const approvalPolicy = closed ? "on-request" : mode?.approvalPolicy;
    const effectiveMode = mode ?? CODEX_MODES.find((m) => m.id === settings.mode);
    const sandboxPolicy = closed
      ? !effectiveMode || effectiveMode.sandboxPolicy.type === "dangerFullAccess"
        ? { type: "workspaceWrite" as const }
        : effectiveMode.sandboxPolicy
      : mode?.sandboxPolicy;
    return {
      ...(chosen.model ? { model: chosen.model } : {}),
      ...(chosen.effort ? { effort: chosen.effort } : {}),
      ...(approvalPolicy ? { approvalPolicy } : {}),
      ...(sandboxPolicy ? { sandboxPolicy } : {}),
      ...collaboration,
    };
  };
  /** Carries out the approved plan: out of Plan, into the mode picked, with Codex's own words for it. */
  const implementPlan = () => {
    if (implementTimer) clearTimeout(implementTimer);
    implementTimer = null;
    if (chosen.mode === "plan") {
      chosen = { ...chosen, mode: beforePlan ?? "auto" };
      settings = { ...settings, mode: chosen.mode ?? null };
      emitSettings();
    }
    const text = "Implement the plan.";
    options.emit({ kind: "user_message", id: randomUUID(), text, at: new Date().toISOString() });
    void startTurn(text);
  };

  const startTurn = async (text: string, attachments: readonly ChatAttachment[] = []) => {
    if (!state.threadId) return;
    const input = codexUserInput(text, attachments);
    const closed = !windowIsOpen();
    // B1: NEVER steer onto an open `approvalPolicy: "never"` turn while window is closed!
    if (state.turnId && (!closed || appliedApprovalPolicy === "on-request")) {
      // Mid-turn: steer the running turn, as Codex's own app does.
      const steered = await request("turn/steer", { threadId: state.threadId, input, expectedTurnId: state.turnId });
      if (!steered.error) return;
    }
    const overrides = turnOverrides();
    const started = await request("turn/start", { threadId: state.threadId, input, ...overrides });
    if (started.error) {
      fail(started.error.message ?? "Codex didn't start the turn.");
    } else if (typeof overrides.approvalPolicy === "string") {
      appliedApprovalPolicy = overrides.approvalPolicy;
      // B1: Never falsely record `applied = "full-access"` when downgraded to `"on-request"`.
      const effectiveMode =
        overrides.approvalPolicy === "on-request" && chosen.mode === FULL_ACCESS
          ? "auto"
          : (chosen.mode ?? applied);
      if (effectiveMode !== applied) {
        applied = effectiveMode;
        emitSettings();
      }
    }
  };

  // Its background terminals (T-3). Nothing says the list changed, so it's
  // asked for when something may have: a command ended, the agent went on
  // without one, a turn ended; and every few seconds only while a job runs.
  let jobsTimer: ReturnType<typeof setTimeout> | null = null;
  let jobsDue = 0;
  let listing = false;
  let listAgain = false;
  const askForJobs = (delayMs: number) => {
    if (exited || stopping || !state.threadId) return;
    const due = Date.now() + delayMs;
    // An earlier ask stands: a stream of command ends doesn't keep putting it off.
    if (jobsTimer && jobsDue <= due) return;
    if (jobsTimer) clearTimeout(jobsTimer);
    jobsDue = due;
    jobsTimer = setTimeout(() => {
      jobsTimer = null;
      void listJobs();
    }, delayMs);
  };
  const listJobs = async () => {
    if (listing) {
      listAgain = true;
      return;
    }
    listing = true;
    try {
      const data: unknown[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page++) {
        const listed = await request("thread/backgroundTerminals/list", { threadId: state.threadId, ...(cursor ? { cursor } : {}) });
        if (listed.error) {
          options.log?.(`codex background terminals: ${listed.error.message ?? "list failed"}`);
          return;
        }
        const result = listed.result as { data?: unknown[]; nextCursor?: string | null } | undefined;
        data.push(...(Array.isArray(result?.data) ? result.data : []));
        cursor = typeof result?.nextCursor === "string" ? result.nextCursor : null;
        if (!cursor) break;
      }
      for (const event of codexJobsListed(state, { data }, new Date().toISOString())) options.emit(event);
    } finally {
      listing = false;
      if (listAgain) {
        listAgain = false;
        askForJobs(JOBS_SOON_MS);
      } else if (state.runningJobs.size > 0) askForJobs(JOBS_POLL_MS);
    }
  };
  const stopJobsTimer = () => {
    if (jobsTimer) clearTimeout(jobsTimer);
    jobsTimer = null;
  };

  child.stdout.on(
    "data",
    lineReader((line) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      // A response to one of our requests.
      if (typeof message.id === "number" && !("method" in message)) {
        const resolve = pending.get(message.id);
        pending.delete(message.id);
        resolve?.(message as { result?: unknown; error?: { code?: number; message?: string } });
        return;
      }
      const events = parseCodexMessage(state, message, new Date().toISOString());
      if (state.wantJobs) {
        state.wantJobs = false;
        askForJobs(JOBS_SOON_MS);
      }
      // A request from Codex we can't show must still be answered, or its
      // turn waits forever.
      if ("method" in message && "id" in message && events.length === 0) {
        writeMessage({ id: message.id, error: { code: -32601, message: "Feynest doesn't handle this request." } });
        return;
      }
      for (const event of events) {
        if (event.kind === "approval_request") {
          const what = approvalWhat(event.toolName, event.input);
          if (allowForFullAccess(event.requestId, what)) continue;
          asking.set(event.requestId, what);
        }
        if (event.kind === "approval_settled") asking.delete(event.requestId);
        options.emit(event);
      }
    }),
  );
  child.stderr.on("data", (chunk) => err.push(chunk));
  child.on("error", (error) => {
    if (exited || detaching) return;
    exited = true;
    resolveExited();
    stopJobsTimer();
    options.emit(stopping ? { kind: "exited", code: null, error: error.message } : brokenProcess(error.message));
  });
  child.on("exit", (code, signal) => {
    if (exited || detaching) return;
    exited = true;
    resolveExited();
    stopJobsTimer();
    for (const resolve of pending.values()) resolve({ error: { message: "Codex exited." } });
    pending.clear();
    options.log?.(`codex chat exited code=${code} signal=${signal ?? ""} ${stopping ? "(asked)" : "(unexpected)"} ${err.text()}`);
    if (stopping) options.emit({ kind: "exited", code: null });
    else options.emit(unexpectedExit("Codex", code, signal, err.text()));
  });

  if (!options.reattached) {
    void (async () => {
      // Experimental API for plan mode (collaboration modes and plan items).
      const init = await request("initialize", {
        clientInfo: { name: "feynest", title: "Feynest", version: "1" },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      if (init.error) return fail(init.error.message ?? "Codex didn't start.");
      writeMessage({ method: "initialized" });
      const opened = options.sessionId
        ? await request("thread/resume", { threadId: options.sessionId, cwd: options.cwd })
        : await request("thread/start", { cwd: options.cwd });
      const thread = (opened.result as { thread?: { id?: string } } | undefined)?.thread;
      if (opened.error || typeof thread?.id !== "string") {
        return fail(opened.error?.message ?? "Codex didn't open the conversation.");
      }
      state.threadId = thread.id;
      options.emit({ kind: "session", sessionId: thread.id });
      // What it offers, and what this thread is on now.
      const listed = await request("model/list", {});
      const caps = codexCapabilities(listed.result, opened.result);
      options.emit({ kind: "capabilities", models: caps.models, modes: caps.modes, fork: "turn" });
      // What the thread is on now; a mode picked before it opened applies from its first turn.
      applied = caps.settings.mode;
      appliedApprovalPolicy =
        typeof (opened.result as { approvalPolicy?: unknown } | undefined)?.approvalPolicy === "string"
          ? ((opened.result as { approvalPolicy: string }).approvalPolicy)
          : caps.settings.mode === FULL_ACCESS
            ? "never"
            : null;
      settings = { ...caps.settings, ...withoutNulls(settings) };
      emitSettings();
      // How much of the usage limit is used, known before the first turn
      // (the rolling updates only come with turns).
      void request("account/rateLimits/read", { excludeResetCreditDetails: true }).then((read) => {
        const limit = codexRateLimit((read.result as { rateLimits?: unknown } | undefined)?.rateLimits);
        if (limit) options.emit(limit);
      });
      options.emit({ kind: "context_controls", controls: { compact: true } });
      ready = true;
      for (const message of queued.splice(0)) await startTurn(message.text, message.attachments);
    })();
  }

  return {
    compact: () => {
      if (!state.threadId) return;
      void request("thread/compact/start", { threadId: state.threadId }).then((r) => {
        if (r.error) {
          if (r.error.code === -32601) options.emit({ kind: "context_controls", controls: { compact: false } });
          options.emit({ kind: "compaction", compaction: { status: "failed", error: r.error.message ?? "Codex could not compact the conversation." } });
          options.emit({ kind: "turn_ended", outcome: "error", error: r.error.message });
        }
      });
    },
    send: (text, attachments = [], id) => {
      if (!ready) {
        queued.push({ text, attachments, id });
        return;
      }
      void startTurn(text, attachments);
    },
    interrupt: () => {
      returnUnsent(queued, options.emit);
      if (state.threadId && state.turnId) void request("turn/interrupt", { threadId: state.threadId, turnId: state.turnId });
    },
    answer: (requestId, decision, note) => {
      // A proposed plan is ours to act on: carry it out, or keep planning.
      if (requestId.startsWith(CODEX_PLAN_PREFIX)) {
        options.emit({ kind: "approval_settled", requestId, outcome: "answered" });
        // The card picks the mode to work in right after; carried out then,
        // or after a moment in the mode from before Plan.
        if (decision !== "deny") implementTimer = setTimeout(implementPlan, 400);
        // Keeping on planning, still in Plan: what they'd change is their next message.
        else if (note?.trim()) {
          options.emit({ kind: "user_message", id: randomUUID(), text: note.trim(), at: new Date().toISOString() });
          void startTurn(note.trim());
        }
        return "sent";
      }
      const target = state.approvals.get(requestId);
      if (!target) return "gone";
      state.approvals.delete(requestId);
      writeMessage({ id: target.rpcId, result: codexApprovalResult(target.method, decision, target) });
      options.emit({ kind: "approval_settled", requestId, outcome: "answered" });
      return "sent";
    },
    answerQuestion: (requestId, answers) => {
      // Asked as its turn ended: the answer is the next message (skipped, nothing is sent).
      if (requestId.startsWith(CODEX_ASYNC_QUESTION_PREFIX)) {
        const asked = state.asyncQuestions.get(requestId);
        if (!asked) return "gone";
        state.asyncQuestions.delete(requestId);
        options.emit({ kind: "question_settled", requestId, outcome: answers === null ? "skipped" : "answered" });
        options.emit({ kind: "tool_result", toolCallId: asked.itemId, isError: false, output: JSON.stringify(codexQuestionResult(answers)) });
        const reply = answers ? codexAsyncReply(asked.itemId, asked.questions, answers) : null;
        if (reply) {
          options.emit({ kind: "user_message", id: randomUUID(), text: reply.shown, at: new Date().toISOString(), answersAsk: requestId });
          void startTurn(reply.text);
        }
        return "sent";
      }
      const target = state.approvals.get(requestId);
      if (!target) return "gone";
      state.approvals.delete(requestId);
      const result = target.elicitation ? codexElicitationResult(target.elicitation, answers) : codexQuestionResult(answers);
      writeMessage({ id: target.rpcId, result });
      options.emit({ kind: "question_settled", requestId, outcome: answers === null ? "skipped" : "answered" });
      // The questions' card in the thread gets the answers.
      if (target.toolCallId) options.emit({ kind: "tool_result", toolCallId: target.toolCallId, isError: false, output: JSON.stringify(result) });
      return "sent";
    },
    restoreAsyncQuestion: (q) => {
      if (!q.requestId.startsWith(CODEX_ASYNC_QUESTION_PREFIX)) return;
      const itemId = q.toolCallId ?? q.requestId.slice(CODEX_ASYNC_QUESTION_PREFIX.length);
      if (!state.asyncQuestions.has(q.requestId)) {
        state.asyncQuestions.set(q.requestId, { itemId, questions: [...q.questions] });
      }
    },
    getPendingApprovalRpcMeta: (requestId) => {
      const held = state.approvals.get(requestId);
      if (!held) return null;
      return {
        protocol: "codex",
        rpcId: held.rpcId,
        method: held.method,
        ...(held.toolCallId ? { toolCallId: held.toolCallId } : {}),
      };
    },
    restorePendingApproval: ({ requestId, toolName, rpcMeta }) => {
      if (rpcMeta?.protocol !== "codex" || rpcMeta.rpcId === undefined || !rpcMeta.method) return;
      if (!state.approvals.has(requestId)) {
        state.approvals.set(requestId, {
          rpcId: rpcMeta.rpcId,
          method: rpcMeta.method,
          ...(rpcMeta.toolCallId ? { toolCallId: rpcMeta.toolCallId } : {}),
        });
        asking.set(requestId, toolName);
      }
    },
    syncWindowOpen: (open) => {
      if (!open && applied === FULL_ACCESS) {
        applied = "auto";
        emitSettings();
      }
    },
    configure: (change) => {
      if (change.mode === "plan" && chosen.mode !== "plan") beforePlan = chosen.mode ?? settings.mode ?? null;
      chosen = { ...chosen, ...change };
      settings = { ...settings, ...change };
      emitSettings();
      // Picking Full access answers what's already asking, so the cards match the mode.
      if (change.mode === FULL_ACCESS) {
        for (const [requestId, what] of [...asking]) if (allowForFullAccess(requestId, what)) options.emit({ kind: "approval_settled", requestId });
      }
      if (implementTimer && change.mode && change.mode !== "plan") implementPlan();
    },
    stop: () => {
      if (exited || detaching) return;
      stopping = true;
      stopJobsTimer();
      if (implementTimer) clearTimeout(implementTimer);
      implementTimer = null;
      child.stdin.end();
      child.kill("SIGTERM");
    },
    detach: () => {
      if (detaching) return;
      detaching = true;
      exited = true;
      resolveExited();
      stopJobsTimer();
      if (implementTimer) clearTimeout(implementTimer);
      implementTimer = null;
      pending.clear();
      if (isDaemonPipeProcess(child)) child.detach();
    },
    forceKill: () => {
      if (exited || detaching) return;
      try {
        child.kill("SIGKILL");
      } catch {
        // already dead
      }
    },
    waitForExit,
    stopJob: (jobId) => {
      if (!state.threadId || !state.runningJobs.has(jobId)) return;
      state.stopRequested.add(jobId);
      void request("thread/backgroundTerminals/terminate", { threadId: state.threadId, processId: jobId }).then((done) => {
        // Its end comes as the command's item/completed; if Codex didn't end it, it's no longer stopping.
        if ((done.result as { terminated?: boolean } | undefined)?.terminated !== true) {
          state.stopRequested.delete(jobId);
          options.log?.(`codex terminate ${jobId}: ${done.error?.message ?? "not terminated"}`);
          options.emit({ kind: "job", job: { id: jobId, stopping: false } });
        }
        askForJobs(JOBS_SOON_MS);
      });
    },
    jobOutput: (jobId) => codexJobOutput(state, jobId),
  };
}

/** How soon Codex's background terminals are listed after something may have changed them. */
const JOBS_SOON_MS = 300;
/** How often they're listed while any runs (each end also comes by itself, as the command's end). */
const JOBS_POLL_MS = 10_000;

/** Only the settings someone chose (null is "the agent's default"). */
function withoutNulls(settings: ChatSettings): Partial<ChatSettings> {
  return Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== null)) as Partial<ChatSettings>;
}

/**
 * OpenCode over the Agent Client Protocol (`opencode acp`), one session for
 * the whole chat. A session it already has is loaded, and the history it
 * replays comes as one `history` event that replaces what the chat held,
 * as Claude's and Codex's do from their session files. A prompt runs one
 * turn and there's no steering one, so a message sent mid-turn waits for
 * it. OpenCode gets Feynest's tools from its environment (the adapter's
 * OPENCODE_CONFIG_CONTENT), so the session is opened with no MCP servers
 * of its own.
 */
/** Seams for tests: how terminals spawn, and where OpenCode's shell ends are read. */
export interface OpenCodeDriverDeps {
  terminalSpawn?: TerminalSpawn;
  shellEnds?: (shellIds: readonly string[], sinceMs: number) => ChatJobPatch[];
  shellCheckMs?: number;
}

/** How often OpenCode's record is read for its shells' ends, only while one runs. */
const SHELL_CHECK_MS = 3000;
/** Read back this far before the oldest running shell started, for clocks that differ. */
const SHELL_END_SLACK_MS = 60_000;
/** The output a job shows: the end of what the command printed. */
const JOB_TAIL_BYTES = 64 * 1024;

export function startOpenCodeDriver(options: DriverOptions, deps: OpenCodeDriverDeps = {}): ChatDriver {
  let acpState: AcpStreamState | null = null;
  let currentSessionId: string | null = options.sessionId;
  let closing = false;
  const jobEvent = (job: ChatJobPatch) => options.emit({ kind: "job", job, at: new Date().toISOString() });

  /**
   * The commands OpenCode asks Feynest to run (ACP terminal/*), offered at
   * initialize: each is a job Feynest owns, so it can always be stopped.
   */
  const terminals = new AcpTerminals({
    root: options.cwd,
    sessionId: () => acpState?.sessionId ?? currentSessionId,
    env: options.env,
    ...(deps.terminalSpawn ? { spawn: deps.terminalSpawn } : {}),
    onStart: (id, command, args) => {
      acpState?.terminals.set(id, null);
      jobEvent({ id, kind: "shell", name: commandLabel(command, args), state: "running", canStop: true, live: true });
    },
    onExit: (id, status, endedBy) =>
      jobEvent({
        id,
        state: endedBy ? "stopped" : status.exitCode === 0 ? "done" : "failed",
        exitCode: status.exitCode,
        // Ended because the agent went, not by itself or by a Stop.
        ...(endedBy === "feynest" && closing ? { cutOff: true } : {}),
      }),
  });

  const answerTerminal = async (
    rpcId: number | string,
    method: string,
    params: unknown,
    writeMessage: (message: Record<string, unknown>) => void,
  ) => {
    try {
      const result =
        method === "terminal/create" ? await terminals.create(params)
        : method === "terminal/output" ? terminals.output(params)
        : method === "terminal/wait_for_exit" ? await terminals.waitForExit(params)
        : method === "terminal/kill" ? terminals.kill(params)
        : method === "terminal/release" ? terminals.release(params)
        : null;
      if (result) writeMessage({ id: rpcId, result });
      else writeMessage({ id: rpcId, error: { code: -32601, message: "Feynest doesn't handle this request." } });
    } catch (error) {
      const known = error instanceof AcpTerminalError;
      if (!known) options.log?.(`opencode ${method} failed: ${error instanceof Error ? error.message : String(error)}`);
      writeMessage({ id: rpcId, error: { code: known ? error.code : -32603, message: error instanceof Error ? error.message : String(error) } });
    }
  };

  /**
   * OpenCode's own background shells (its shell tool's `background: true`)
   * by id, with when each was seen to start. OpenCode tells the client
   * only that one started, so their ends are read from its record, every
   * few seconds while any runs and never otherwise.
   */
  const shells = new Map<string, number>();
  const shellEnds = deps.shellEnds ?? readOpenCodeShellEnds;
  let shellTimer: ReturnType<typeof setInterval> | null = null;
  let shellReadFailed = false;
  const stopShellChecks = () => {
    if (shellTimer) clearInterval(shellTimer);
    shellTimer = null;
  };
  const checkShells = () => {
    if (shells.size > 0) {
      try {
        for (const end of shellEnds([...shells.keys()], Math.min(...shells.values()) - SHELL_END_SLACK_MS)) {
          if (shells.delete(end.id)) jobEvent(end);
        }
        shellReadFailed = false;
      } catch (error) {
        if (!shellReadFailed) options.log?.(`opencode shell ends unreadable: ${error instanceof Error ? error.message : String(error)}`);
        shellReadFailed = true;
      }
    }
    if (shells.size === 0) stopShellChecks();
  };
  const watchShell = (id: string) => {
    shells.set(id, Date.now());
    if (!shellTimer) {
      shellTimer = setInterval(checkShells, deps.shellCheckMs ?? SHELL_CHECK_MS);
      shellTimer.unref?.();
    }
  };

  return startAcpDriver(options, {
    name: "OpenCode",
    logPrefix: "opencode",
    provider: "opencode",
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: true },
    underlyingModeForFullAccess: ["build", "auto", "default"],
    defaultExitPlanMode: "build",
    onSessionReady: ({ sessionId }) => {
      currentSessionId = sessionId;
    },
    onAgentMessage: (message, writeMessage, state) => {
      acpState = state;
      if (state.sessionId) currentSessionId = state.sessionId;
      if (
        typeof message.method === "string" &&
        message.method.startsWith("terminal/") &&
        (typeof message.id === "number" || typeof message.id === "string")
      ) {
        void answerTerminal(message.id, message.method, message.params ?? {}, writeMessage);
        return true;
      }
      return false;
    },
    onEmitEvent: (event, isReplay, state) => {
      acpState = state;
      // A loaded session's background shells ended with the OpenCode that ran them.
      if (isReplay && event.kind === "job") return null;
      if (event.kind === "job") {
        if (event.job.kind === "shell" && event.job.state === "running" && !state.terminals.has(event.job.id)) {
          watchShell(event.job.id);
        }
        return { ...event, at: event.at ?? new Date().toISOString() };
      }
      return event;
    },
    onDispose: (reason) => {
      if (reason === "detach") {
        stopShellChecks();
        return;
      }
      closing = true;
      terminals.releaseAll();
      stopShellChecks();
    },
    stopJob: (jobId) => {
      terminals.stop(jobId);
    },
    jobOutput: (jobId) => terminals.tail(jobId, JOB_TAIL_BYTES),
  });
}

export interface GenericAcpDriverConfig {
  /** Human-readable agent name shown in errors and logs. */
  name: string;
  /** Lowercase log prefix (defaults to "acp"). */
  logPrefix?: string;
  /** Custom / ACP Registry agent id (e.g. "acp:goose", "custom:my-acp"). */
  customAgentId?: string;
  /** Optional MCP servers passed in ACP `session/new` / `session/load`. */
  mcpServers?: readonly AcpMcpServer[];
  /** Injectable terminal spawn for testing `terminal/*` client requests. */
  terminalSpawn?: TerminalSpawn;
}

/**
 * Generic ACP driver for official ACP Registry agents and user-defined Custom
 * ACP servers (Phase 3 / T-99).
 *
 * Uses Phase 1's shared `startAcpDriver` + `acp-policy` (Full access, session
 * Always allow, symlink-safe workspace auto-edits, Plan handoffs), passes
 * Feynest's bridge via standard ACP `mcpServers`, and offers client-owned
 * `terminal/*` job execution via `AcpTerminals`.
 */
export function startGenericAcpDriver(
  options: DriverOptions,
  config: GenericAcpDriverConfig,
): ChatDriver {
  let acpState: AcpStreamState | null = null;
  let currentSessionId: string | null = options.sessionId;
  let closing = false;
  const logPrefix = config.logPrefix ?? "acp";
  const jobEvent = (job: ChatJobPatch) =>
    options.emit({ kind: "job", job, at: new Date().toISOString() });

  const terminals = new AcpTerminals({
    root: options.cwd,
    sessionId: () => acpState?.sessionId ?? currentSessionId,
    env: options.env,
    ...(config.terminalSpawn ? { spawn: config.terminalSpawn } : {}),
    onStart: (id, command, args) => {
      acpState?.terminals.set(id, null);
      jobEvent({
        id,
        kind: "shell",
        name: commandLabel(command, args),
        state: "running",
        canStop: true,
        live: true,
      });
    },
    onExit: (id, status, endedBy) =>
      jobEvent({
        id,
        state: endedBy ? "stopped" : status.exitCode === 0 ? "done" : "failed",
        exitCode: status.exitCode,
        ...(endedBy === "feynest" && closing ? { cutOff: true } : {}),
      }),
  });

  const answerTerminal = async (
    rpcId: number | string,
    method: string,
    params: unknown,
    writeMessage: (message: Record<string, unknown>) => void,
  ) => {
    try {
      const result =
        method === "terminal/create"
          ? await terminals.create(params)
          : method === "terminal/output"
            ? terminals.output(params)
            : method === "terminal/wait_for_exit"
              ? await terminals.waitForExit(params)
              : method === "terminal/kill"
                ? terminals.kill(params)
                : method === "terminal/release"
                  ? terminals.release(params)
                  : null;
      if (result) writeMessage({ id: rpcId, result });
      else
        writeMessage({
          id: rpcId,
          error: { code: -32601, message: "Feynest doesn't handle this request." },
        });
    } catch (error) {
      const known = error instanceof AcpTerminalError;
      if (!known)
        options.log?.(
          `${logPrefix} ${method} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      writeMessage({
        id: rpcId,
        error: {
          code: known ? error.code : -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  };

  return startAcpDriver(options, {
    name: config.name,
    logPrefix,
    provider: "acp",
    customAgentId: config.customAgentId,
    // Registry & custom ACP agents already carry their exact args in `bridgeArgs`.
    acpArgs: [],
    mcpServers: config.mcpServers,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: true },
    underlyingModeForFullAccess: ["bypassPermissions", "dontAsk", "yolo", "auto", "build", "default"],
    defaultExitPlanMode: "default",
    onSessionReady: ({ sessionId }) => {
      currentSessionId = sessionId;
    },
    onAgentMessage: (message, writeMessage, state) => {
      acpState = state;
      if (state.sessionId) currentSessionId = state.sessionId;
      if (
        typeof message.method === "string" &&
        message.method.startsWith("terminal/") &&
        (typeof message.id === "number" || typeof message.id === "string")
      ) {
        void answerTerminal(message.id, message.method, message.params ?? {}, writeMessage);
        return true;
      }
      return false;
    },
    onEmitEvent: (event, isReplay, state) => {
      acpState = state;
      if (isReplay && event.kind === "job") return null;
      if (event.kind === "job") {
        return { ...event, at: event.at ?? new Date().toISOString() };
      }
      return event;
    },
    onDispose: (reason) => {
      if (reason === "detach") return;
      closing = true;
      terminals.releaseAll();
    },
    stopJob: (jobId) => {
      terminals.stop(jobId);
    },
    jobOutput: (jobId) => terminals.tail(jobId, JOB_TAIL_BYTES),
  });
}
