import { claudeSubagents } from "./chat-subagent-stream";
import { claudeUsage } from "./chat-usage";
import { advertisedCompact } from "./chat-context";
import { failureKindOf } from "./chat-failure";
import type { ChatAnswers, ChatEvent, ChatModeOption, ChatModelOption, ChatQuestion, ChatSettings, PlanStep } from "./chat-events";
import { elicitationOf, elicitationQuestions, type Elicitation } from "./chat-elicitation";
import type { ChatJobKind, ChatJobPatch, ChatJobState } from "./chat-jobs";

/**
 * Claude Code's stream-json output, one line at a time, as chat events.
 *
 * Seen on claude 2.1.302 (`-p --input-format stream-json --output-format
 * stream-json --include-partial-messages --verbose`): `system:init` names
 * the session; `stream_event` carries Anthropic's streaming events (message
 * and content-block start, deltas, stop); a complete `assistant` message
 * arrives for each block just before that block's stop; `user` messages
 * carry tool results; `result` ends a turn; `control_request` asks the host
 * something (`can_use_tool` for approvals). Events from a subagent carry
 * `parent_tool_use_id` and are counted on the subagent's tool call rather
 * than mixed into the reply. Fixtures: tests/fixtures/claude-stream/.
 *
 * What Claude runs in the background (T-3), seen live on claude 2.1.332:
 * `task_started`, `task_updated`, `task_progress` and `task_notification`
 * system messages for each task, and `background_tasks_changed` with the
 * whole list of live background tasks whenever it changes (it can come
 * before the task's task_started). They become `job` and `jobs_running`
 * events. Fixtures: tests/fixtures/chat-jobs/claude-*.jsonl.
 */

export interface ClaudeStreamState {
  /** The API message currently streaming, so blocks get turn-unique keys. */
  messageId: string | null;
  /** Keys of blocks opened by stream events, so a complete message doesn't add them twice. */
  streamed: Set<string>;
  /** Tool calls the driver has seen, by key, for matching complete messages. */
  toolKeys: Map<string, string>;
  /** Tokens in the context at the last reply, to pair with the window the turn's result names. */
  lastContext: number | null;
  /** Claude's tasks (its background shells, monitors, subagents) by task_id, to fold its task_* messages into jobs. */
  tasks: Map<string, ClaudeTask>;
  /** Ids of Monitor tool calls: Claude reports a monitor's task as local_bash, and only the call tells them apart. */
  monitorCalls: Set<string>;
  /** A turn is on: its first reply line came and its result hasn't. */
  inTurn: boolean;
  /** Messages the person sent since a turn last began (claudeSent): a turn with none is one Claude took on its own. */
  sentSinceTurn: number;
  /** The driver says what the person sends (claudeSent): only then can a turn's start tell it was theirs. */
  tracksSends: boolean;
  /** The note shown for this turn when no message from the person started it, filled in as the turn ends. */
  turnNote: string | null;
  /** Monitors running as this turn began: an event of the one, when only one, is what woke it. */
  monitorsAtTurnStart: string[];
}

export function createClaudeStreamState(): ClaudeStreamState {
  return {
    messageId: null,
    streamed: new Set(),
    toolKeys: new Map(),
    lastContext: null,
    tasks: new Map(),
    monitorCalls: new Set(),
    inTurn: false,
    sentSinceTurn: 0,
    tracksSends: false,
    turnNote: null,
    monitorsAtTurnStart: [],
  };
}

/** The driver sent the person's message: the next turn is theirs, not one a background job woke. */
export function claudeSent(state: ClaudeStreamState): void {
  state.tracksSends = true;
  state.sentSinceTurn += 1;
}

/** What the parser knows of one of Claude's tasks. */
interface ClaudeTask {
  kind: ChatJobKind;
  name: string;
  taskType: string;
  canStop: boolean;
  toolCallId?: string;
  awaited?: boolean;
  /** In the background: Claude registered it there or moved it there. A foreground task is the tool call itself. */
  background: boolean;
  /** Housekeeping Claude says isn't activity (ambient, skip_transcript). */
  hidden: boolean;
  /** Its job event has gone out. */
  shown: boolean;
  /** Claude's id for this run of it, which names it when its end wakes Claude. */
  runId?: string;
  /** Claude said it ended. */
  ended?: boolean;
  /** What it ended with, for the note when its end wakes Claude. */
  endText?: string;
  /** A Monitor's events that woke Claude, counted on its job. */
  events?: number;
}

const TASK_KIND: Record<string, ChatJobKind> = {
  local_bash: "shell",
  monitor: "monitor",
  monitor_ws: "monitor",
  monitor_mcp: "monitor",
  local_agent: "agent",
  remote_agent: "agent",
  in_process_teammate: "agent",
  local_workflow: "workflow",
};

/**
 * Task types that stop_task was seen to end, live on claude 2.1.332: a
 * background shell, a Monitor (reported as local_bash) and a background
 * subagent. Others may stop too; until seen, they offer no stop.
 */
const STOPPABLE = new Set(["local_bash", "local_agent"]);

/** Claude's task status, from task_updated's patch or task_notification. Pending, running and paused all still run. */
const TASK_END: Record<string, ChatJobState> = { completed: "done", failed: "failed", killed: "stopped", stopped: "stopped" };

const PLAN_STATUS: Record<string, PlanStep["status"]> = { pending: "pending", in_progress: "active", completed: "done" };

/** Claude's todo list (its TodoWrite tool) as the turn's plan. */
export function todoPlan(input: unknown): PlanStep[] | null {
  if (!isObject(input) || !Array.isArray(input.todos)) return null;
  const steps = input.todos
    .filter((todo): todo is Json => isObject(todo) && typeof todo.content === "string")
    .map((todo) => ({ text: todo.content as string, status: PLAN_STATUS[String(todo.status)] ?? "pending" }));
  return steps.length > 0 ? steps : null;
}

/** Tokens a reply's request held: its input, cached or not, and its output. */
function contextTokens(usage: unknown): number | null {
  if (!isObject(usage)) return null;
  const count = (u: Json) => ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"].reduce((sum, key) => sum + (typeof u[key] === "number" && Number.isFinite(u[key]) && (u[key] as number) >= 0 ? u[key] as number : 0), 0);
  const iterations = Array.isArray(usage.iterations) ? usage.iterations.filter(isObject) : [];
  const total = iterations.length ? Math.max(...iterations.map(count)) : count(usage);
  return total > 0 ? total : null;
}

const RATE_STATUS: Record<string, "ok" | "warning" | "limited"> = { allowed: "ok", allowed_warning: "warning", rejected: "limited" };

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (isObject(part) && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/** The events for one line. Unknown or unparsable lines give none. */
export function parseClaudeLine(state: ClaudeStreamState, line: string, now = Date.now()): ChatEvent[] {
  let msg: Json;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!isObject(parsed)) return [];
    msg = parsed;
  } catch {
    return [];
  }
  const parent = typeof msg.parent_tool_use_id === "string" ? msg.parent_tool_use_id : null;
  // A reply's first line opens a turn. A background subagent's lines carry its parent and open none.
  const woke = !parent && !state.inTurn && (msg.type === "stream_event" || msg.type === "assistant") ? turnBegins(state, msg) : [];
  const events = messageEvents(state, msg, parent, now);
  return [...woke, ...events, ...claudeSubagents(state, msg, new Date(now).toISOString())];
}

function messageEvents(state: ClaudeStreamState, msg: Json, parent: string | null, now: number): ChatEvent[] {
  switch (msg.type) {
    case "system": {
      if (parent && ["init", "status", "compact_boundary", "api_retry"].includes(String(msg.subtype))) return [];
      if (msg.subtype === "init" && typeof msg.session_id === "string") {
        return [{ kind: "session", sessionId: msg.session_id, ...(typeof msg.model === "string" ? { model: msg.model } : {}) }, ...(Array.isArray(msg.slash_commands) ? [{ kind: "context_controls" as const, controls: { compact: advertisedCompact(msg.slash_commands) } }] : [])];
      }
      if (msg.subtype === "status" && msg.status === "compacting") return [{ kind: "compaction", compaction: { status: "running" } }];
      if (msg.subtype === "status" && msg.compact_result === "failed") return [{ kind: "compaction", compaction: { status: "failed", error: typeof msg.compact_error === "string" ? msg.compact_error : "Claude could not compact the conversation." } }];
      if (msg.subtype === "api_retry") {
        const attempt = typeof msg.attempt === "number" && Number.isFinite(msg.attempt) && msg.attempt > 0 ? Math.floor(msg.attempt) : 1;
        const max = typeof msg.max_retries === "number" && Number.isFinite(msg.max_retries) && msg.max_retries > 0 ? Math.floor(msg.max_retries) : undefined;
        const delayMs = typeof msg.retry_delay_ms === "number" && Number.isFinite(msg.retry_delay_ms) && msg.retry_delay_ms > 0 ? msg.retry_delay_ms : undefined;
        const dueAt = delayMs ? new Date(now + delayMs).toISOString() : undefined;
        const statusStr = typeof msg.error_status === "number" ? `HTTP ${msg.error_status}` : "";
        const errStr =
          typeof msg.error === "string" && msg.error.trim()
            ? msg.error.trim()
            : isObject(msg.error) && typeof msg.error.message === "string" && msg.error.message.trim()
              ? msg.error.message.trim()
              : "";
        const raw = [statusStr, errStr].filter(Boolean).join(": ") || undefined;
        const failureKind = failureKindOf(raw) ?? "server_or_network";
        return [
          {
            kind: "retry",
            status: "waiting",
            source: "agent",
            attempt,
            ...(max !== undefined ? { max } : {}),
            ...(dueAt ? { dueAt } : {}),
            ...(raw ? { error: raw } : {}),
            failureKind,
          },
        ];
      }
      if (msg.subtype === "compact_boundary") {
        const meta = isObject(msg.compact_metadata) ? msg.compact_metadata : {};
        state.lastContext = null;
        return [
          {
            kind: "compacted",
            ...(meta.trigger === "auto" || meta.trigger === "manual" ? { trigger: meta.trigger } : {}),
            ...(typeof meta.pre_tokens === "number" ? { preTokens: meta.pre_tokens } : {}),
          },
        ];
      }
      return taskEvents(state, msg);
    }

    case "rate_limit_event": {
      const info = isObject(msg.rate_limit_info) ? msg.rate_limit_info : null;
      const status = info ? RATE_STATUS[String(info.status)] : undefined;
      if (!info || !status) return [];
      const kind = typeof info.rateLimitType === "string" ? info.rateLimitType : undefined;
      const windows = isObject(info.unifiedWindows) ? info.unifiedWindows : {};
      const current = kind && isObject(windows[kind]) ? (windows[kind] as Json) : null;
      return [
        {
          kind: "rate_limit",
          status,
          ...(typeof info.resetsAt === "number" ? { resetsAt: new Date(info.resetsAt * 1000).toISOString() } : {}),
          ...(typeof current?.utilization === "number" ? { usedPercent: Math.round(current.utilization * 100) } : {}),
          ...(kind ? { window: kind } : {}),
        },
      ];
    }

    case "stream_event": {
      if (parent) return [];
      const ev = isObject(msg.event) ? msg.event : null;
      if (!ev) return [];
      if (ev.type === "message_start") {
        const message = isObject(ev.message) ? ev.message : null;
        state.messageId = typeof message?.id === "string" ? message.id : `m${Date.now()}`;
        return [];
      }
      const index = typeof ev.index === "number" ? ev.index : null;
      if (index === null || !state.messageId) return [];
      const key = `${state.messageId}:${index}`;
      if (ev.type === "content_block_start") {
        const block = isObject(ev.content_block) ? ev.content_block : null;
        if (!block) return [];
        state.streamed.add(key);
        if (block.type === "text") return [{ kind: "block_start", key, block: "text" }];
        if (block.type === "thinking" || block.type === "redacted_thinking") return [{ kind: "block_start", key, block: "thinking" }];
        if (block.type === "tool_use" || block.type === "server_tool_use") {
          const id = typeof block.id === "string" ? block.id : key;
          state.toolKeys.set(id, key);
          if (block.name === "Monitor") state.monitorCalls.add(id);
          return [{ kind: "block_start", key, block: "tool", toolCallId: id, toolName: typeof block.name === "string" ? block.name : "tool" }];
        }
        return [];
      }
      if (ev.type === "content_block_delta") {
        const delta = isObject(ev.delta) ? ev.delta : null;
        if (!delta) return [];
        if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) return [{ kind: "text_delta", key, text: delta.text }];
        if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) return [{ kind: "thinking_delta", key, text: delta.thinking }];
        if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") return [{ kind: "tool_input_delta", key, json: delta.partial_json }];
        return [];
      }
      if (ev.type === "content_block_stop") return [{ kind: "block_done", key }];
      return [];
    }

    case "assistant": {
      const message = isObject(msg.message) ? msg.message : null;
      const content = Array.isArray(message?.content) ? message.content : [];
      // A subagent's Monitor too: its task is listed with the chat's.
      for (const block of content) {
        if (isObject(block) && block.type === "tool_use" && block.name === "Monitor" && typeof block.id === "string") state.monitorCalls.add(block.id);
      }
      if (parent) {
        // A subagent's step: count its tool calls on the subagent's card.
        return content
          .filter((block): block is Json => isObject(block) && block.type === "tool_use")
          .map((block) => ({ kind: "subagent_activity" as const, parentToolCallId: parent, ...(typeof block.name === "string" ? { toolName: block.name } : {}) }));
      }
      // The complete content of a block streamed just before: carry the
      // final tool input. A block nothing streamed (partial messages off)
      // is opened and closed here instead.
      const events: ChatEvent[] = [];
      const messageId = typeof message?.id === "string" ? message.id : null;
      const usage = claudeUsage(message?.id, message?.usage);
      const used = contextTokens(message?.usage);
      if (used !== null && used !== state.lastContext) {
        state.lastContext = used;
        events.push({ kind: "context", used });
      }
      if (usage && !(typeof message?.model === "string" && message.model.startsWith("<"))) events.push({ kind: "usage", usage });
      for (const block of content) {
        if (!isObject(block)) continue;
        if (block.type === "tool_use" && block.name === "TodoWrite") {
          const steps = todoPlan(block.input);
          if (steps) events.push({ kind: "plan", steps });
        }
        if (block.type === "tool_use" && typeof block.id === "string") {
          const key = state.toolKeys.get(block.id);
          if (key) {
            events.push({ kind: "block_done", key, input: block.input });
          } else {
            const fresh = `${messageId ?? "m"}:${block.id}`;
            state.toolKeys.set(block.id, fresh);
            events.push(
              { kind: "block_start", key: fresh, block: "tool", toolCallId: block.id, toolName: typeof block.name === "string" ? block.name : "tool" },
              { kind: "block_done", key: fresh, input: block.input },
            );
          }
        } else if (block.type === "text" && typeof block.text === "string" && messageId && !hasStreamed(state, messageId)) {
          const key = `${messageId}:t${events.length}`;
          events.push({ kind: "block_start", key, block: "text" }, { kind: "block_done", key, text: block.text });
        }
      }
      return events;
    }

    case "user": {
      const message = isObject(msg.message) ? msg.message : null;
      const content = Array.isArray(message?.content) ? message.content : [];
      if (parent) return [];
      return content
        .filter((block): block is Json => isObject(block) && block.type === "tool_result" && typeof block.tool_use_id === "string")
        .flatMap((block): ChatEvent[] => {
          const output = toolResultText(block.content);
          return [
            { kind: "tool_result", toolCallId: block.tool_use_id as string, isError: block.is_error === true, output },
            ...(block.is_error === true ? [] : shellOutputEvent(state, block.tool_use_id as string, output)),
          ];
        });
    }

    case "result": {
      state.messageId = null;
      state.inTurn = false;
      const origin = turnOrigin(state, msg);
      const ok = msg.subtype === "success" && msg.is_error !== true;
      // The model's context window, which only the result names.
      const models = isObject(msg.modelUsage) ? Object.values(msg.modelUsage).filter(isObject) : [];
      const window = models.map((m) => m.contextWindow).find((w): w is number => typeof w === "number" && w > 0);
      const context: ChatEvent[] = window && state.lastContext ? [{ kind: "context", used: state.lastContext, window }] : [];
      // Out of usage: said in the result's text when no limit event came first.
      const text = typeof msg.result === "string" ? msg.result : "";
      const limited: ChatEvent[] = !ok && /usage limit|hit your limit|rate limit/i.test(text) ? [{ kind: "rate_limit", status: "limited" }] : [];
      return [
        ...origin,
        ...context,
        ...limited,
        {
          kind: "turn_ended",
          outcome: ok ? "success" : "error",
          ...(ok ? {} : { error: typeof msg.result === "string" ? msg.result : String(msg.subtype ?? "error") }),
          ...(typeof msg.duration_ms === "number" ? { durationMs: msg.duration_ms } : {}),
        },
      ];
    }

    case "control_request": {
      const request = isObject(msg.request) ? msg.request : null;
      // An MCP server asking the person something: its form, as questions.
      if (request?.subtype === "elicitation" && typeof msg.request_id === "string") {
        return [{ kind: "question_request", requestId: msg.request_id, questions: elicitationQuestions(claudeElicitation(request)) }];
      }
      // Its question tool asks the person, not for permission.
      if (request?.subtype === "can_use_tool" && request.tool_name === "AskUserQuestion" && typeof msg.request_id === "string") {
        const questions = claudeQuestions(request.input);
        if (questions.length > 0) {
          return [{ kind: "question_request", requestId: msg.request_id, questions, ...(typeof request.tool_use_id === "string" ? { toolCallId: request.tool_use_id } : {}) }];
        }
      }
      if (request?.subtype === "can_use_tool" && typeof msg.request_id === "string") {
        return [
          {
            kind: "approval_request",
            requestId: msg.request_id,
            toolName: typeof request.tool_name === "string" ? request.tool_name : "tool",
            input: request.input ?? {},
            ...(typeof request.tool_use_id === "string" ? { toolCallId: request.tool_use_id } : {}),
          },
        ];
      }
      return [];
    }

    default:
      return [];
  }
}

function hasStreamed(state: ClaudeStreamState, messageId: string): boolean {
  for (const key of state.streamed) if (key.startsWith(`${messageId}:`)) return true;
  return false;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/**
 * Claude's task_* and background_tasks_changed messages as job events. A
 * task shows once it runs in the background and isn't housekeeping; a
 * foreground one (a subagent the tool call waits on) is the tool call's
 * own card, until Claude moves it to the background.
 */
function taskEvents(state: ClaudeStreamState, msg: Json): ChatEvent[] {
  switch (msg.subtype) {
    case "task_started": {
      const id = str(msg.task_id);
      if (!id) return [];
      const task = learnTask(state, id, msg);
      if (msg.is_backgrounded === false) task.background = false;
      return showTask(task, id, {});
    }

    case "task_updated": {
      const id = str(msg.task_id);
      const task = id ? state.tasks.get(id) : undefined;
      const patch = isObject(msg.patch) ? msg.patch : null;
      if (!id || !task || !patch) return [];
      if (patch.is_backgrounded === true) task.background = true;
      const description = str(patch.description);
      if (description) task.name = description;
      const ended = TASK_END[String(patch.status)];
      if (ended) endTask(task, task.name);
      return showTask(task, id, {
        ...(ended ? { state: ended } : {}),
        ...(typeof patch.end_time === "number" ? { endedAt: new Date(patch.end_time).toISOString() } : {}),
        ...(str(patch.error) ? { summary: patch.error as string } : {}),
      });
    }

    case "task_progress": {
      const id = str(msg.task_id);
      const task = id ? state.tasks.get(id) : undefined;
      if (!id || !task) return [];
      const detail = toolUses(msg.usage);
      return detail ? showTask(task, id, { detail }) : [];
    }

    case "task_notification": {
      const id = str(msg.task_id);
      const task = id ? state.tasks.get(id) : undefined;
      if (!id || !task) return [];
      const summary = str(msg.summary);
      // A shell's summary says how it ended: 'Background command "…" failed with exit code 3'.
      const exit = task.taskType === "local_bash" && summary ? /exit code (-?\d+)/.exec(summary) : null;
      const detail = toolUses(msg.usage);
      if (TASK_END[String(msg.status)]) endTask(task, summary ?? task.name);
      return showTask(task, id, {
        ...(TASK_END[String(msg.status)] ? { state: TASK_END[String(msg.status)] } : {}),
        ...(str(msg.output_file) ? { outputFile: msg.output_file as string } : {}),
        ...(str(msg.tool_use_id) ? { toolCallId: msg.tool_use_id as string } : {}),
        // Its description again says nothing new; a subagent's report or a shell's end does.
        ...(summary && summary !== task.name ? { summary } : {}),
        ...(exit ? { exitCode: Number(exit[1]) } : {}),
        ...(detail ? { detail } : {}),
      });
    }

    case "background_tasks_changed": {
      // The whole list of live background tasks: any not seen yet shows first, so the fold knows it.
      const entries = Array.isArray(msg.tasks) ? msg.tasks.filter(isObject) : [];
      const events: ChatEvent[] = [];
      const ids: string[] = [];
      for (const entry of entries) {
        const id = str(entry.task_id);
        if (!id) continue;
        ids.push(id);
        const task = state.tasks.get(id) ?? learnTask(state, id, entry);
        task.background = true;
        if (!task.shown) events.push(...showTask(task, id, {}));
      }
      // One the list no longer holds has ended, reported or not.
      for (const [id, task] of state.tasks) if (!task.ended && task.background && !ids.includes(id)) task.ended = true;
      events.push({ kind: "jobs_running", ids });
      return events;
    }

    default:
      return [];
  }
}

/** Claude's own Bash result names the output while its background shell still runs. */
function shellOutputEvent(state: ClaudeStreamState, toolCallId: string, output: string): ChatEvent[] {
  const match = /^Command running in background with ID: ([A-Za-z0-9_-]+)\. Output is being written to: (\/[^\r\n]+?\/tasks\/\1\.output)(?=\.?\s|\.?$)/.exec(output);
  if (!match) return [];
  const [, id, outputFile] = match;
  const task = state.tasks.get(id);
  if (!task || task.taskType !== "local_bash" || (task.toolCallId && task.toolCallId !== toolCallId)) return [];
  if (outputFile.includes("\0") || outputFile.split("/").some((part) => part === "." || part === "..")) return [];
  task.toolCallId = toolCallId;
  return showTask(task, id, { outputFile });
}

/** Records what a task_started or a list entry says of a task, keeping what's known when it says less. */
function learnTask(state: ClaudeStreamState, id: string, msg: Json): ClaudeTask {
  const known = state.tasks.get(id);
  const taskType = str(msg.task_type) ?? known?.taskType ?? "";
  const toolCallId = str(msg.tool_use_id) ?? known?.toolCallId;
  const kind = taskType === "local_bash" && toolCallId && state.monitorCalls.has(toolCallId) ? "monitor" : (TASK_KIND[taskType] ?? "other");
  const task: ClaudeTask = {
    kind,
    name: str(msg.description) ?? known?.name ?? id,
    taskType,
    // Work that goes on outside this process (off_host) isn't Claude's to stop here.
    canStop: STOPPABLE.has(taskType) && msg.off_host !== true,
    ...(toolCallId ? { toolCallId } : {}),
    ...(msg.awaited === true || known?.awaited ? { awaited: true } : {}),
    background: known?.background ?? true,
    hidden: msg.ambient === true || msg.skip_transcript === true || (known?.hidden ?? false),
    shown: known?.shown ?? false,
    ...(str(msg.run_id) || known?.runId ? { runId: str(msg.run_id) ?? known?.runId } : {}),
    ...(known?.ended ? { ended: true } : {}),
    ...(known?.endText ? { endText: known.endText } : {}),
    ...(known?.events ? { events: known.events } : {}),
  };
  state.tasks.set(id, task);
  return task;
}

/** A task ended: what it ended with is the note if its end wakes Claude. A subagent's report is its reply, so its name. */
function endTask(task: ClaudeTask, text: string): void {
  task.ended = true;
  task.endText = task.kind === "agent" || task.kind === "workflow" ? task.name : text;
}

/**
 * A turn begins. With no message from the person since the last one
 * began, something in the background woke Claude: a note shows before the
 * reply at once, and the turn's result says what (turnOrigin).
 */
function turnBegins(state: ClaudeStreamState, msg: Json): ChatEvent[] {
  state.inTurn = true;
  state.monitorsAtTurnStart = [...state.tasks].filter(([, t]) => t.kind === "monitor" && t.shown && !t.hidden && !t.ended).map(([id]) => id);
  const sent = state.sentSinceTurn > 0;
  state.sentSinceTurn = 0;
  state.turnNote = null;
  // Without the person's sends to go by, the turn's result alone says (turnOrigin).
  if (sent || !state.tracksSends) return [];
  const event = isObject(msg.event) && isObject(msg.event.message) ? msg.event.message : null;
  const message = isObject(msg.message) ? msg.message : event;
  state.turnNote = `bg-${str(msg.uuid) ?? str(message?.id) ?? Date.now()}`;
  return [{ kind: "background_report", id: state.turnNote }];
}

/**
 * What started the turn, as its result says (seen live on 2.1.332):
 * `origin: {kind: "task-notification", runId}` when a task's end woke
 * Claude (runId is that run's), the same without runId for a Monitor's
 * event, and no origin when the person's message did. The note gets what
 * reported; a Monitor's event is counted on it when only one ran. Any
 * other start (the person, another session, a continuation) isn't a
 * background job's report: the note shown as the turn began goes.
 */
function turnOrigin(state: ClaudeStreamState, msg: Json): ChatEvent[] {
  const note = state.turnNote;
  state.turnNote = null;
  const origin = isObject(msg.origin) ? msg.origin : null;
  if (origin?.kind !== "task-notification") return note ? [{ kind: "background_report", id: note, drop: true }] : [];
  // The turn's start didn't show it (a message the person sent was taken in by the turn before): before its reply now.
  const ref = note ? { id: note } : { id: `bg-${str(msg.uuid) ?? Date.now()}`, afterReply: true };
  const runId = str(origin.runId);
  if (runId) {
    const task = [...state.tasks.values()].find((t) => t.runId === runId && !t.hidden);
    const text = task ? (task.endText ?? task.name) : undefined;
    return [{ kind: "background_report", ...ref, ...(text ? { text } : {}) }];
  }
  const monitors = state.monitorsAtTurnStart;
  const monitor = monitors.length === 1 ? state.tasks.get(monitors[0]) : undefined;
  if (!monitor) return note ? [] : [{ kind: "background_report", ...ref }];
  monitor.events = (monitor.events ?? 0) + 1;
  return [
    { kind: "background_report", ...ref, text: monitor.name },
    ...showTask(monitor, monitors[0], { detail: `${monitor.events} event${monitor.events === 1 ? "" : "s"}` }),
  ];
}

/** The job event for a task with what changed, once it is a background job; none while it isn't. */
function showTask(task: ClaudeTask, id: string, change: Partial<ChatJobPatch>): ChatEvent[] {
  if (!task.background || task.hidden) return [];
  task.shown = true;
  const job: ChatJobPatch = {
    id,
    native: { taskId: id, ...(task.runId ? { runId: task.runId } : {}) },
    kind: task.kind,
    name: task.name,
    canStop: task.canStop,
    ...(task.toolCallId ? { toolCallId: task.toolCallId } : {}),
    ...(task.awaited ? { awaited: true } : {}),
    ...change,
  };
  return [{ kind: "job", job }];
}

/** A subagent's tool calls so far, from a task's usage. */
function toolUses(usage: unknown): string | undefined {
  const n = isObject(usage) && typeof usage.tool_uses === "number" ? usage.tool_uses : 0;
  return n > 0 ? `${n} tool call${n === 1 ? "" : "s"}` : undefined;
}

/** The stdin line that sends the person's message. */
export function claudeUserLine(text: string): string {
  return `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } })}\n`;
}

/** The stdin line that stops the running turn. */
export function claudeInterruptLine(requestId: string): string {
  return `${JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype: "interrupt" } })}\n`;
}

/** The stdin line that answers an approval. */
export function claudeApprovalLine(requestId: string, allow: boolean, input: unknown, message?: string): string {
  const response = allow
    ? { behavior: "allow", updatedInput: input ?? {} }
    : { behavior: "deny", message: message ?? "The person declined this in Feynest." };
  return `${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: requestId, response } })}\n`;
}

/**
 * What Claude hears when the person declines a tool and says what to do
 * instead; without words, the plain refusal.
 */
export function claudeDenyMessage(note?: string): string | undefined {
  const said = note?.trim();
  return said ? `The person declined this in Feynest and said what to do instead:\n\n${said}` : undefined;
}

/**
 * What Claude hears when the person keeps planning instead of starting on
 * its plan: not a plain refusal, which Claude takes as the end of it and
 * sums up, but to stay in plan mode and revise, with what they'd change.
 */
export function claudeKeepPlanningMessage(note?: string): string {
  const base = "The person wants to keep planning instead of starting on this plan. Stay in plan mode and don't make any changes.";
  const said = note?.trim();
  return said
    ? `${base} What they'd like changed:\n\n${said}\n\nRevise the plan with that, then present it again.`
    : `${base} Ask them what they'd like changed in the plan.`;
}

/** An MCP elicitation as Claude passes it on. */
export function claudeElicitation(request: Json): Elicitation {
  return elicitationOf({
    server: request.display_name ?? request.mcp_server_name,
    message: request.message,
    url: request.mode === "url" ? request.url : undefined,
    schema: request.requested_schema,
    order: request.property_order,
  });
}

/** The stdin line that answers an MCP elicitation: accepted with its values, or declined. */
export function claudeElicitationLine(requestId: string, result: { action: string; content: Record<string, unknown> | null }): string {
  const response = result.content ? { action: result.action, content: result.content } : { action: result.action };
  return `${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: requestId, response } })}\n`;
}

/** AskUserQuestion's questions, keyed by their text (the answer goes back that way). */
export function claudeQuestions(input: unknown): ChatQuestion[] {
  if (!isObject(input) || !Array.isArray(input.questions)) return [];
  return input.questions
    .filter((q): q is Json => isObject(q) && typeof q.question === "string")
    .map((q) => ({
      id: q.question as string,
      header: typeof q.header === "string" ? q.header : "",
      question: q.question as string,
      options: Array.isArray(q.options)
        ? q.options
            .filter((o): o is Json => isObject(o) && typeof o.label === "string")
            .map((o) => ({ label: o.label as string, ...(typeof o.description === "string" ? { description: o.description } : {}) }))
        : null,
      multiSelect: q.multiSelect === true,
      allowOther: true,
      secret: false,
    }));
}

/**
 * Several answers to one question, joined the way Claude's own question UI
 * joins them: ", " between them, and an answer that itself holds ", " or a
 * quote JSON-quoted, so "Redis, not Memcached" stays one answer when the
 * tool splits them back.
 */
export function joinAnswers(items: readonly string[]): string {
  return items.map((item) => (item.includes(", ") || item.includes('"') ? JSON.stringify(item) : item)).join(", ");
}

/**
 * The tool's input with the person's answers, each by its question. No
 * answers (skipped) tells Claude the person skipped, rather than refusing
 * the tool.
 */
export function claudeAnswerInput(input: unknown, answers: ChatAnswers): Json {
  const base = isObject(input) ? input : {};
  const out: Record<string, string> = {};
  for (const q of claudeQuestions(base)) {
    const picked = answers[q.id] ?? [];
    if (picked.length) out[q.question] = q.multiSelect ? joinAnswers(picked) : picked[0];
  }
  return { ...base, answers: out };
}

const CLAUDE_MODES: Array<ChatModeOption & { needsAuto?: boolean }> = [
  { id: "default", label: "Ask before edits", short: "Ask", description: "Asks before changing files or running commands" },
  { id: "acceptEdits", label: "Accept edits", short: "Edits", description: "Edits files without asking; still asks for commands" },
  { id: "plan", label: "Plan", description: "Reads and plans; changes nothing until you approve" },
  { id: "auto", label: "Auto", description: "Decides for itself what's safe to run", needsAuto: true },
];

/** What Claude's initialize reply offers: its models with their efforts, and the modes. */
export function claudeCapabilities(reply: unknown): { models: ChatModelOption[]; modes: ChatModeOption[]; settings: ChatSettings } {
  const r = isObject(reply) ? reply : {};
  const raw = Array.isArray(r.models) ? r.models.filter(isObject) : [];
  const models: ChatModelOption[] = raw
    .filter((m) => typeof m.value === "string")
    .map((m) => ({
      id: m.value as string,
      label: typeof m.displayName === "string" ? m.displayName : (m.value as string),
      ...(typeof m.description === "string" ? { description: m.description } : {}),
      // "Default (recommended)" says which model in its description: "Opus 5.5 · Best for…".
      ...(m.value === "default" && typeof m.description === "string" && m.description.split(" · ")[0].trim()
        ? { short: m.description.split(" · ")[0].trim() }
        : {}),
      efforts: m.supportsEffort === true && Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((e): e is string => typeof e === "string") : [],
      isDefault: m.value === "default",
    }));
  const auto = raw.some((m) => m.supportsAutoMode === true);
  const modes = CLAUDE_MODES.filter((m) => !m.needsAuto || auto).map(({ needsAuto: _n, ...mode }) => mode);
  const mode = typeof r.current_permission_mode === "string" ? r.current_permission_mode : null;
  return { models, modes, settings: { model: null, effort: null, mode } };
}

/** A control request line for the running chat (set_model and the like). */
export function claudeControlLine(requestId: string, request: Json): string {
  return `${JSON.stringify({ type: "control_request", request_id: requestId, request })}\n`;
}
