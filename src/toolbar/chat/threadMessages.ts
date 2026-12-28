import type { ChatFailureKind } from "../../../shared/chat-failure";
import type { ChatReactions } from "../../../shared/chat-reactions";
import type { ChatMessage, ChatPart, ChatTranscript } from "../../../shared/chat-transcript";
import { readHostWake, type HostWake } from "../../../shared/wake-message-format";
import { UNHELD_PREFIX } from "./attachmentPreview";

/**
 * The conversation as assistant-ui messages (ThreadMessageLike), for its
 * external-store runtime. Pure, so the mapping is tested without React.
 * Typed structurally here so this file needs nothing from the library.
 */

type JsonObject = { readonly [key: string]: unknown };

export type ThreadPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "reasoning"; readonly text: string }
  | {
      readonly type: "tool-call";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly args: JsonObject;
      readonly argsText: string;
      readonly result?: string;
      readonly isError?: boolean;
      readonly artifact?: { status: "running" | "done" | "error"; subagentSteps: number };
    }
  /** How a turn ended when it didn't finish: stopped, or failed and why. */
  | { readonly type: "data-turn-note"; readonly data: { readonly kind: "interrupted" | "error"; readonly error?: string; readonly failure?: ChatFailureKind; readonly exited?: boolean } }
  /** A line between messages: earlier turns summarized to make room. */
  | { readonly type: "data-compacted"; readonly data: { readonly preTokens?: number } }
  | { readonly type: "data-briefing"; readonly data: { readonly text: string } }
  /** A line before a turn the agent took on its own: a background job reported. */
  | { readonly type: "data-background"; readonly data: { readonly text?: string } }
  /** Feynest woke the agent: a worker finished, a task needs the person. */
  | { readonly type: "data-wake"; readonly data: HostWake }
  | { readonly type: "data-allowed"; readonly data: { readonly text?: string } }
  | { readonly type: "data-notice"; readonly data: { readonly text?: string; readonly tone?: "info" | "warn"; readonly code?: "stale_model" | "fallback_model"; readonly model?: string; readonly from?: string; readonly auto?: boolean } };

export interface ThreadAttachment {
  readonly id: string;
  readonly type: "image" | "file";
  readonly name: string;
  readonly status: { readonly type: "complete" };
  readonly content: readonly { readonly type: "image"; readonly image: string }[];
}

export type ThreadStatus =
  | { readonly type: "running" }
  | { readonly type: "complete"; readonly reason: "stop" }
  | { readonly type: "incomplete"; readonly reason: "cancelled" | "error"; readonly error?: string };

export interface ThreadMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: readonly ThreadPart[];
  readonly createdAt?: Date;
  readonly status?: ThreadStatus;
  /** Files sent with a user message: an image carries its picture. */
  readonly attachments?: readonly ThreadAttachment[];
  /** `steered`: a message sent mid-turn. `note`: a line, not a reply. `reactions`: the person's and the agent's. */
  readonly metadata?: { readonly custom: { readonly steered?: boolean; readonly note?: boolean; readonly reactions?: ChatReactions } };
}

function asArgs(input: unknown): JsonObject {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) return input as JsonObject;
  return input === undefined ? {} : { value: input };
}

/**
 * What a message or part became, by the object it was. The transcript is
 * immutable, so the same object always reads the same; giving back the same
 * result lets the library and React skip everything a reply being written
 * didn't change. Without it each piece of text redrew the whole chat (T-154).
 */
const partsMade = new WeakMap<ChatPart, { made: ThreadPart | null }>();
const messagesMade = new WeakMap<ChatMessage, readonly ThreadMessage[]>();

function toPart(part: ChatPart): ThreadPart | null {
  let kept = partsMade.get(part);
  if (!kept) partsMade.set(part, (kept = { made: makePart(part) }));
  return kept.made;
}

function makePart(part: ChatPart): ThreadPart | null {
  switch (part.type) {
    case "text":
      return part.text ? { type: "text", text: part.text } : null;
    case "thinking":
      // A finished thought with nothing in it (Codex's are encrypted) is noise.
      return part.done && !part.text.trim() ? null : { type: "reasoning", text: part.text };
    case "tool":
      return {
        type: "tool-call",
        toolCallId: part.callId,
        toolName: part.name,
        args: asArgs(part.input),
        // Keep `argsText` empty once `inputJson` clears on `block_done` so neither
        // `toThreadMessages` nor `@assistant-ui/core` eagerly stringifies collapsed tool args.
        argsText: part.inputJson,
        ...(part.output !== undefined ? { result: part.output } : {}),
        ...(part.status === "error" ? { isError: true } : {}),
        artifact: { status: part.status, subagentSteps: part.subagentSteps },
      };
  }
}

/**
 * Which note a note message is: "briefing", "background", "wake" or "compacted".
 * toThreadMessages gives its part as `data-<kind>`, and assistant-ui hands
 * it to the view as `{ type: "data", name: <kind> }`.
 */
export function noteKind(part: { type?: string; name?: string } | undefined): string | null {
  if (!part?.type) return null;
  if (part.type === "data") return part.name ?? null;
  return part.type.startsWith("data-") ? part.type.slice("data-".length) : null;
}

export function toThreadMessages(messages: readonly ChatMessage[]): ThreadMessage[] {
  return messages.flatMap((m) => {
    let made = messagesMade.get(m);
    if (!made) messagesMade.set(m, (made = makeMessages(m)));
    return made;
  });
}

function makeMessages(m: ChatMessage): readonly ThreadMessage[] {
  if (m.role === "user") {
    const host = readHostWake(m.text, !!m.attachments?.length);
    const text = host ? host.rest : m.text;
    const notes = (host?.wakes ?? []).map(
      (wake, n): ThreadMessage => ({
        // The person's words keep the message's id when there are any.
        id: n === 0 && !text && !m.attachments?.length ? m.id : `${m.id}:wake-${n}`,
        role: "assistant",
        content: [{ type: "data-wake", data: wake }],
        createdAt: new Date(m.at),
        status: { type: "complete", reason: "stop" },
        metadata: { custom: { note: true } },
      }),
    );
    if (host && !text && !m.attachments?.length) return notes;
    const sent: ThreadMessage = {
      id: m.id,
      role: "user",
      content: text ? [{ type: "text", text }] : [],
      createdAt: new Date(m.at),
      ...(m.attachments?.length
        ? {
            attachments: m.attachments.map((a, i) => ({
              // The held file's id, so the tile can open it.
              id: a.id ?? `${UNHELD_PREFIX}${m.id}-${i}`,
              type: a.kind,
              name: a.name,
              status: { type: "complete" as const },
              content: a.preview ? [{ type: "image" as const, image: a.preview }] : [],
            })),
          }
        : {}),
      ...(m.steered || m.reactions ? { metadata: { custom: { ...(m.steered ? { steered: true } : {}), ...(m.reactions ? { reactions: m.reactions } : {}) } } } : {}),
    };
    return [...notes, sent];
  }
  if (m.role === "note") {
    return [{
      id: m.id,
      role: "assistant",
      content:
        m.kind === "briefing"
          ? [{ type: "data-briefing", data: { text: m.text ?? "" } }]
          : m.kind === "background"
            ? [{ type: "data-background", data: m.text ? { text: m.text } : {} }]
            : m.kind === "allowed"
              ? [{ type: "data-allowed", data: m.text ? { text: m.text } : {} }]
            : m.kind === "notice"
              ? [{ type: "data-notice", data: { ...(m.text ? { text: m.text } : {}), ...(m.tone ? { tone: m.tone } : {}), ...(m.code ? { code: m.code } : {}), ...(m.model ? { model: m.model } : {}), ...(m.from ? { from: m.from } : {}), ...(m.auto ? { auto: true } : {}) } }]
            : [{ type: "data-compacted", data: m.preTokens !== undefined ? { preTokens: m.preTokens } : {} }],
      status: { type: "complete", reason: "stop" },
      metadata: { custom: { note: true } },
    }];
  }
  const status: ThreadStatus = !m.done
    ? { type: "running" }
    : m.outcome === "error"
      ? { type: "incomplete", reason: "error", ...(m.error ? { error: m.error } : {}) }
      : m.outcome === "interrupted"
        ? { type: "incomplete", reason: "cancelled" }
        : { type: "complete", reason: "stop" };
  const content = m.parts.map(toPart).filter((p): p is ThreadPart => p !== null);
  if (m.done && (m.outcome === "interrupted" || m.outcome === "error")) {
    content.push({ type: "data-turn-note", data: { kind: m.outcome, ...(m.error ? { error: m.error } : {}), ...(m.failure ? { failure: m.failure.kind, ...(m.failure.exited ? { exited: true } : {}) } : {}) } });
  }
  return [{ id: m.id, role: "assistant", content, status, ...(m.reactions ? { metadata: { custom: { reactions: m.reactions } } } : {}) }];
}

export interface CanvasToolView {
  kind: "draw" | "change" | "delete" | "note" | "focus" | "tour" | "arrange" | "group";
  title: string;
  /** The drawing/note/section/node id, or op id for change/delete/arrange/group. */
  id: string | null;
  /** Optional target id for opening/focusing when `id` is an org op id. */
  targetId?: string | null;
  /** It waits on you: nothing has changed yet. */
  asked: boolean;
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A Feynest canvas tool (draw, note, focus, walkthrough, organize), and what to show for it. */
export function canvasTool(toolName: string, rawArgs: JsonObject, result?: unknown): CanvasToolView | null {
  const tool = /^mcp__feynest__(.+)$/.exec(toolName)?.[1];
  const args =
    rawArgs.Arguments && typeof rawArgs.Arguments === "object" && !Array.isArray(rawArgs.Arguments)
      ? (rawArgs.Arguments as JsonObject)
      : rawArgs;
  const kind = (
    {
      draw: "draw",
      change_drawing: "change",
      delete_drawing: "delete",
      spawn_note: "note",
      update_note: "note",
      focus_node: "focus",
      present_tour: "tour",
      arrange_nodes: "arrange",
      group_in_section: "group",
    } as const
  )[tool ?? ""];
  if (!kind) return null;

  if (kind === "draw" || kind === "change" || kind === "delete") {
    const text = typeof result === "string" ? result : result === undefined ? "" : JSON.stringify(result);
    const id = kind === "draw" ? /\(id ([\w-]+)\)/.exec(text)?.[1] : /\((op-[\w-]+)\)/.exec(text)?.[1];
    return {
      kind,
      title: typeof args.title === "string" ? args.title.slice(0, 140) : "",
      id: id ?? null,
      asked: kind !== "draw" && /^Not yet: /.test(text),
    };
  }

  const parsed = parseJsonObject(result);
  if (kind === "note") {
    const id = (typeof parsed?.id === "string" ? parsed.id : typeof args.id === "string" ? args.id : null);
    const body = typeof args.body === "string" ? args.body : "";
    const firstLine = body.split(/\r?\n/).find((l) => l.trim().length > 0)?.replace(/^#+\s*/, "").trim() ?? "";
    const title = (typeof parsed?.title === "string" && parsed.title) || firstLine || "Note";
    return { kind, title: title.slice(0, 140), id, targetId: id, asked: false };
  }
  if (kind === "focus") {
    const id = (typeof parsed?.id === "string" ? parsed.id : typeof args.id === "string" ? args.id : null);
    const title =
      (typeof parsed?.title === "string" && parsed.title) ||
      (typeof args.callout === "string" && args.callout) ||
      id ||
      "Canvas item";
    return { kind, title: title.slice(0, 140), id, targetId: id, asked: false };
  }
  if (kind === "tour") {
    const title = (typeof parsed?.title === "string" && parsed.title) || (typeof args.title === "string" && args.title) || "Canvas Walkthrough";
    const count = typeof parsed?.count === "number" ? parsed.count : Array.isArray(args.stops) ? args.stops.length : 0;
    return {
      kind,
      title: count > 0 ? `${title} (${count} stops)`.slice(0, 140) : title.slice(0, 140),
      id: typeof parsed?.tourId === "string" ? parsed.tourId : null,
      targetId: Array.isArray(args.stops) && typeof (args.stops[0] as JsonObject | undefined)?.id === "string" ? String((args.stops[0] as JsonObject).id) : null,
      asked: false,
    };
  }
  if (kind === "arrange") {
    const opId = typeof parsed?.opId === "string" ? parsed.opId : null;
    const moved = typeof parsed?.moved === "number" ? parsed.moved : null;
    const layout = typeof parsed?.layout === "string" ? parsed.layout : typeof args.layout === "string" ? args.layout : "grid";
    const title = moved !== null ? `Organized ${moved} item${moved === 1 ? "" : "s"} (${layout})` : `Organizing canvas (${layout})`;
    return { kind, title, id: opId, targetId: null, asked: false };
  }
  // group_in_section
  const opId = typeof parsed?.opId === "string" ? parsed.opId : null;
  const sectionId = typeof parsed?.sectionId === "string" ? parsed.sectionId : null;
  const title = (typeof parsed?.title === "string" && parsed.title) || (typeof args.title === "string" && args.title) || "Section";
  return { kind, title: `Section: ${title}`.slice(0, 140), id: opId, targetId: sectionId, asked: false };
}

/** A Feynest tool that starts a worker, and what to show for it. */
export function workerSpawn(toolName: string, args: JsonObject): { agent: string | null; title: string } | null {
  const tool = /^mcp__feynest__(.+)$/.exec(toolName)?.[1];
  if (tool !== "spawn_terminal" && tool !== "spawn_worker") return null;
  const agent = typeof args.type === "string" ? args.type : typeof args.agent === "string" ? args.agent : null;
  const title = [args.title, args.name, args.prompt, args.initial_prompt].find((v): v is string => typeof v === "string" && v.trim().length > 0) ?? "";
  return { agent, title: title.replace(/\s+/g, " ").slice(0, 140) };
}

/**
 * The one line a folded run of tool calls reads as: the first few tools by
 * name, repeats counted, the rest as "+N more".
 */
export function toolRunSummary(names: readonly string[], shown = 3): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const distinct = [...counts.keys()];
  const head = distinct.slice(0, shown).map((name) => (counts.get(name)! > 1 ? `${name} ×${counts.get(name)}` : name));
  const rest = distinct.length - shown;
  return rest > 0 ? `${head.join(", ")} +${rest} more` : head.join(", ");
}

/** The terminal id a spawn tool's result names, when it does. */
export function spawnedTerminalId(result: string | undefined): string | null {
  if (!result) return null;
  try {
    const parsed = JSON.parse(result) as { id?: unknown; terminalId?: unknown; terminal?: { id?: unknown } };
    const id = parsed.id ?? parsed.terminalId ?? parsed.terminal?.id;
    return typeof id === "string" ? id : null;
  } catch {
    const match = /"(?:id|terminalId)"\s*:\s*"([^"]+)"/.exec(result);
    return match?.[1] ?? null;
  }
}

/** A Feynest task tool, and what to show for it. */
export type TaskToolView =
  | { kind: "create"; title: string; steps: number }
  | { kind: "ask"; taskId: string; question: string; choices: string[] }
  | { kind: "update" | "take" | "finish" | "suggest" | "hand"; taskId: string; text: string | null }
  | { kind: "list" | "read" };

export function taskTool(toolName: string, args: JsonObject): TaskToolView | null {
  const tool = /^mcp__feynest__(.+)$/.exec(toolName)?.[1];
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const taskId = str(args.id);
  switch (tool) {
    case "create_task":
      return { kind: "create", title: str(args.title), steps: Array.isArray(args.parts) ? args.parts.length : 0 };
    case "ask_user":
    case "ask_approval":
      return {
        kind: "ask",
        taskId,
        question: str(args.question) || str(args.what),
        choices: Array.isArray(args.options) ? args.options.map((o) => (typeof o === "string" ? o : str((o as JsonObject | null)?.label))).filter(Boolean) : [],
      };
    case "request_agent":
      return { kind: "ask", taskId, question: [str(args.open) || str(args.to), str(args.message)].filter(Boolean).join(": "), choices: [] };
    case "report_part":
      return { kind: "update", taskId, text: str(args.say) || str(args.state) || null };
    case "take_part":
      return { kind: "take", taskId, text: taskId };
    case "finish_task":
      return { kind: "finish", taskId, text: str(args.summary).split("\n")[0] || null };
    case "suggest_task_text":
      return { kind: "suggest", taskId, text: null };
    case "hand_over_task":
      return { kind: "hand", taskId, text: taskId };
    case "get_task":
      return { kind: "read" };
    case "list_tasks":
      return { kind: "list" };
    default:
      return null;
  }
}

/** The task id a create_task result names. */
export function createdTaskId(result: string | undefined): string | null {
  if (!result) return null;
  try {
    const parsed = JSON.parse(result) as { task?: { id?: unknown } };
    return typeof parsed.task?.id === "string" ? parsed.task.id : null;
  } catch {
    return /"id"\s*:\s*"([a-z0-9][a-z0-9-]*)"/.exec(result)?.[1] ?? null;
  }
}

/** The answers in AskUserQuestion's result, by question: `"Q"="A", "Q2"="B"`. */
export function askedAnswers(result: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!result) return out;
  for (const m of result.matchAll(/"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g)) out[m[1]] = m[2];
  return out;
}

/** Sent (or briefed) and nothing back yet: the wait before the agent's first event. */
export function isAwaitingReply(t: Pick<ChatTranscript, "messages" | "running" | "failure">): boolean {
  const last = t.messages[t.messages.length - 1];
  return t.running && !t.failure && (last?.role === "user" || (last?.role === "note" && last.kind === "briefing"));
}

/** A Feynest memory tool, and what to show for it. */
export type MemoryToolView =
  | {
      kind: "remember";
      name: string;
      description: string;
      scope: string;
      /** Known once it ran: added, updated, or skipped as a repeat. */
      action: "add" | "update" | "skip" | null;
      status: "active" | "pending" | null;
      filePath: string | null;
      replaces: string | null;
    }
  | { kind: "forget"; name: string; scope: string }
  | { kind: "handover" }
  | { kind: "recall"; query: string };

function resultObject(result: unknown): Record<string, unknown> | null {
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const r = result as Record<string, unknown>;
    // MCP results come as content blocks; the JSON is in the first text one.
    if (Array.isArray(r.content)) {
      const text = (r.content as Array<{ type?: unknown; text?: unknown }>).find((c) => c?.type === "text" && typeof c.text === "string")?.text;
      return typeof text === "string" ? resultObject(text) : null;
    }
    return r;
  }
  if (typeof result !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(result);
    return parsed && typeof parsed === "object" ? resultObject(parsed) : null;
  } catch {
    const json = /\{[\s\S]*\}/.exec(result)?.[0];
    if (!json || json === result) return null;
    return resultObject(json);
  }
}

export function memoryTool(toolName: string, args: JsonObject, result?: unknown): MemoryToolView | null {
  const tool = /^mcp__feynest__(.+)$/.exec(toolName)?.[1];
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  switch (tool) {
    case "remember": {
      const r = resultObject(result);
      const action = r?.action === "add" || r?.action === "update" || r?.action === "skip" ? r.action : null;
      const status = r?.status === "active" || r?.status === "pending" ? r.status : null;
      return {
        kind: "remember",
        name: str(r?.name) || str(args.name),
        description: str(args.description) || str(args.name),
        scope: str(r?.scope) || str(args.scope) || "folder",
        action,
        status,
        filePath: typeof r?.filePath === "string" ? r.filePath : null,
        replaces: str(args.replaces) || null,
      };
    }
    case "forget":
      return { kind: "forget", name: str(args.name), scope: str(args.scope) || "folder" };
    case "update_handover":
      return { kind: "handover" };
    case "recall":
    case "query_memory":
      return { kind: "recall", query: str(args.query) };
    default:
      return null;
  }
}
