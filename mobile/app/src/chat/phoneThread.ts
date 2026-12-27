import { queueReceipt, type ChatQueue, type QueueReceipt } from "../../../../shared/chat-outbox";
import type { ChatReactions } from "../../../../shared/chat-reactions";
import type { ChatMessage, ChatPart } from "../../../../shared/chat-transcript";
import type { MobileAsk } from "../../../../shared/mobile-protocol";
import { hostWakeSummary, hostWakeView, readHostWake, withoutTerminalIds } from "../../../../shared/wake-message-format";
import { askedView, isAskedTool, withoutAnswerEchoes, type AskedView } from "../../../../src/toolbar/chat/askedModel";
import { spawnedTerminalId, workerSpawn } from "../../../../src/toolbar/chat/threadMessages";
import { currentPhase, toolPhase, type Phase } from "../../../../src/toolbar/chat/workingPhase";
import { turnStartedAt } from "../../../../src/toolbar/chat/workingModel";
import type { ChatView, PendingSend } from "../link/macLink";

/**
 * How a chat reads on the phone, the way Claude's own apps show a turn: the
 * reply up front, and everything the agent did to get there (its thinking,
 * the commands it ran, the files it read) folded into one line you can tap.
 * While it works, one live line says what it's doing now.
 *
 * Pure, so it's tested without React. The rows are assistant-ui
 * ThreadMessageLike, typed structurally so this file needs nothing from the
 * library.
 */

/** One thing the agent did, as the steps sheet lists it. */
export type Step =
  | { kind: "thought"; key: string; text: string; live: boolean }
  /** Words it said between steps ("Let me check the tests"). */
  | { kind: "said"; key: string; text: string }
  | {
      kind: "tool";
      key: string;
      title: string;
      /** The command, the file, the query: one line. */
      detail: string | null;
      /** What came back, clipped by the Mac. */
      output: string | null;
      status: "running" | "done" | "error";
      /** Steps a helper agent took inside this one. */
      subagentSteps: number;
      /** What sort of action it was ("reading", "command"), for grouping steps into chapters. */
      family?: Phase["kind"];
      /** A helper's own steps, when a Mac that knows them sends them (older Macs never do). */
      children?: Step[];
    }
  | { kind: "picture"; key: string; ref: string };

export interface WorkSummary {
  steps: Step[];
  running: boolean;
  /** "Ran 12 steps", "Thought for a moment". */
  label: string;
  /**
   * The newest thing the agent said between steps ("Found it, now running the tests").
   * While a turn runs it stays on screen as a quiet checkpoint under the live line,
   * instead of vanishing into the steps the moment the next tool starts.
   */
  checkpoint: string | null;
  /** How long the turn took, when the Mac says so (newer Macs only). */
  durationMs?: number;
}

export interface WorkerCardData {
  readonly key: string;
  readonly agent: string | null;
  readonly title: string;
  readonly terminalId: string | null;
  readonly status: "running" | "done" | "error";
  readonly error?: string;
}

export type PhonePart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "data-work"; readonly data: WorkSummary }
  /** Answered interactive question tool call, rendered inline inside the turn just like Desktop. */
  | { readonly type: "data-asked"; readonly data: { readonly key: string; readonly view: AskedView } }
  /** A worker spawned by this agent (spawn_terminal / spawn_worker), with 1-tap Show agent. */
  | { readonly type: "data-worker"; readonly data: WorkerCardData }
  /** A picture the Mac names by ref; the screen fetches it. */
  | { readonly type: "data-picture"; readonly data: { readonly ref: string } }
  /** A picture on this phone that's on its way (a file:// uri, which assistant-ui's own image part won't take). */
  | { readonly type: "data-photo"; readonly data: { readonly uri: string; readonly width: number; readonly height: number } }
  | { readonly type: "data-turn-note"; readonly data: { readonly kind: "interrupted" | "error"; readonly error?: string } }
  | { readonly type: "data-note"; readonly data: { readonly text: string; readonly details?: string } };

export interface PhoneMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: readonly PhonePart[];
  readonly createdAt?: Date;
  readonly status?: { readonly type: "running" } | { readonly type: "complete"; readonly reason: "stop" } | { readonly type: "incomplete"; readonly reason: "cancelled" | "error"; readonly error?: string };
  readonly metadata?: {
    readonly custom: {
      readonly note?: boolean;
      /** Feynest woke the agent with this: it begins a turn, as a message from the person does. */
      readonly wake?: boolean;
      readonly steered?: boolean;
      /** User message answering an interactive question card. */
      readonly answered?: boolean;
      /** A message from this phone the Mac hasn't put in the thread yet. */
      readonly pending?: PendingSend["state"];
      readonly localId?: string;
      /** Saved on the Mac and waiting there: what its receipt says. */
      readonly queued?: QueueReceipt;
      readonly reactions?: ChatReactions;
      readonly error?: string;
    };
  };
}

type Input = Record<string, unknown>;
type ToolPart = Extract<ChatPart, { type: "tool" }>;
/** A picture the Mac placed in an assistant message (electron/mobile-bridge/thread.ts). */
type ImagePart = { type: "image"; key: string; ref: string };
type AnyPart = ChatPart | ImagePart;

function inputOf(part: ToolPart): Input {
  if (part.input && typeof part.input === "object" && !Array.isArray(part.input)) return part.input as Input;
  try {
    const parsed = JSON.parse(part.inputJson) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Input) : {};
  } catch {
    return {};
  }
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function oneLine(s: string | null, max = 160): string | null {
  if (!s) return null;
  const line = s.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line || null;
}

/** The one line that says what a tool call worked on. */
function detailOf(name: string, input: Input): string | null {
  const cmd = input.command ?? input.cmd;
  if (Array.isArray(cmd)) return oneLine(cmd.join(" "));
  const path = str(input.file_path) ?? str(input.path) ?? str(input.notebook_path) ?? str(input.filePath);
  return oneLine(
    str(cmd) ??
      path ??
      str(input.query) ??
      str(input.pattern) ??
      str(input.url) ??
      str(input.description) ??
      str(input.prompt) ??
      str(input.title) ??
      (Object.keys(input).length ? JSON.stringify(input) : null),
  );
}

/** A phase in words, as the live line says it ("Running a command"). */
export function phaseWords(p: Phase): string {
  switch (p.kind) {
    case "waiting": return "Waiting for you";
    case "starting":
    case "thinking": return "Thinking";
    case "writing": return "Writing";
    case "planning": return "Planning";
    case "reading": return p.name ? `Reading ${p.name}` : "Reading files";
    case "searching": return "Searching the code";
    case "editing": return p.name ? `Editing ${p.name}` : "Editing files";
    case "tests": return "Running tests";
    case "building": return "Building";
    case "git": return "Using git";
    case "installing": return "Installing packages";
    case "command": return "Running a command";
    case "web_search": return "Searching the web";
    case "web_page": return p.host ? `Reading ${p.host}` : "Reading a web page";
    case "browsing": return p.host ? `Browsing ${p.host}` : "Using the browser";
    case "agent_start": return "Starting an agent";
    case "agent_message": return "Messaging an agent";
    case "agent_wait": return "Waiting on its agents";
    case "helper": return "Starting a helper";
    case "canvas_draw": return "Drawing on the canvas";
    case "canvas_read": return "Looking at the canvas";
    case "memory": return "Checking memory";
    case "remember": return "Saving to memory";
    case "tasks": return "Updating tasks";
    case "tool": return `Using ${p.tool}`;
  }
}

/** The same, once it's done ("Ran a command"), for the steps sheet. */
export function doneWords(p: Phase): string {
  switch (p.kind) {
    case "reading": return p.name ? `Read ${p.name}` : "Read files";
    case "searching": return "Searched the code";
    case "editing": return p.name ? `Edited ${p.name}` : "Edited files";
    case "tests": return "Ran tests";
    case "building": return "Built";
    case "git": return "Used git";
    case "installing": return "Installed packages";
    case "command": return "Ran a command";
    case "web_search": return "Searched the web";
    case "web_page": return p.host ? `Read ${p.host}` : "Read a web page";
    case "browsing": return p.host ? `Browsed ${p.host}` : "Used the browser";
    case "agent_start": return "Started an agent";
    case "agent_message": return "Messaged an agent";
    case "agent_wait": return "Waited on its agents";
    case "helper": return "Started a helper";
    case "canvas_draw": return "Drew on the canvas";
    case "canvas_read": return "Looked at the canvas";
    case "memory": return "Checked memory";
    case "remember": return "Saved to memory";
    case "tasks": return "Updated tasks";
    case "planning": return "Made a plan";
    case "tool": return `Used ${p.tool}`;
    default: return phaseWords(p);
  }
}

function isToolPart(v: unknown): v is ToolPart {
  if (!v || typeof v !== "object") return false;
  const p = v as Partial<ToolPart>;
  return p.type === "tool" && typeof p.key === "string" && typeof p.name === "string";
}

function toolStep(part: ToolPart, depth = 0): Step {
  const input = inputOf(part);
  const phase = toolPhase(part.name, input);
  // Tolerant: today's wire has no nested steps; a future Mac may send a helper's own tool calls.
  const nested = (part as { children?: unknown }).children;
  const children = depth < 2 && Array.isArray(nested) ? nested.filter(isToolPart).map((c) => toolStep(c, depth + 1)) : [];
  return {
    kind: "tool",
    key: part.key,
    title: part.status === "running" ? phaseWords(phase) : doneWords(phase),
    detail: detailOf(part.name, input),
    output: part.output ? part.output : null,
    status: part.status === "running" || part.status === "error" ? part.status : "done",
    family: phase.kind,
    subagentSteps: typeof part.subagentSteps === "number" ? part.subagentSteps : children.length,
    ...(children.length ? { children } : {}),
  };
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function workLabel(steps: Step[], running: boolean): string {
  const tools = steps.filter((s) => s.kind === "tool").length;
  if (running) return tools ? `Working · ${plural(tools, "step")} so far` : "Working";
  if (tools) return `Ran ${plural(tools, "step")}`;
  return "Thought it through";
}

function makeWorkSummary(steps: Step[], running: boolean, durationMs?: number): WorkSummary {
  let checkpoint: string | null = null;
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (s.kind === "said" && s.text.trim()) {
      checkpoint = s.text.trim();
      break;
    }
  }
  return {
    steps,
    running,
    label: workLabel(steps, running),
    checkpoint,
    ...(typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0 ? { durationMs } : {}),
  };
}

/**
 * An assistant turn in true chronological order: tool/thinking runs fold into
 * compact `data-work` pills segmented cleanly around inline milestone cards
 * (`Asked`, `Started worker`) and before the final reply text. Simple turns
 * without mid-turn cards produce the exact same single `[data-work, text]` pair.
 */
function assistantParts(parts: readonly AnyPart[], running: boolean, durationMs?: number): PhonePart[] {
  const isInlineCardTool = (p: AnyPart) => {
    if (p.type !== "tool") return false;
    return isAskedTool(p.name) || !!workerSpawn(p.name, inputOf(p));
  };
  let lastWork = -1;
  parts.forEach((p, i) => {
    if ((p.type === "tool" && !isInlineCardTool(p)) || p.type === "thinking") lastWork = i;
  });

  const out: PhonePart[] = [];
  let pendingSteps: Step[] = [];
  let hasFinalText = false;

  const flushWork = (segmentRunning: boolean) => {
    if (pendingSteps.length === 0) return;
    out.push({ type: "data-work", data: makeWorkSummary(pendingSteps, segmentRunning) });
    pendingSteps = [];
  };

  parts.forEach((p, i) => {
    if (p.type === "image") {
      if (i < lastWork) pendingSteps.push({ kind: "picture", key: p.key, ref: p.ref });
      else flushWork(false);
      out.push({ type: "data-picture", data: { ref: p.ref } });
      return;
    }
    if (p.type === "tool") {
      const inp = inputOf(p);
      if (isAskedTool(p.name)) {
        const asked = askedView(p.name, inp, p.output);
        if (asked?.settled) {
          flushWork(false);
          out.push({ type: "data-asked", data: { key: p.key, view: asked } });
        }
        return;
      }
      const spawn = workerSpawn(p.name, inp);
      if (spawn) {
        const tid = spawnedTerminalId(p.output);
        flushWork(false);
        out.push({
          type: "data-worker",
          data: {
            key: p.key,
            agent: spawn.agent,
            title: withoutTerminalIds(spawn.title).trim(),
            terminalId: tid,
            status: p.status,
            ...(p.status === "error" && p.output ? { error: oneLine(withoutTerminalIds(p.output), 160) ?? undefined } : {}),
          },
        });
        return;
      }
      pendingSteps.push(toolStep(p));
      return;
    }
    if (p.type === "thinking") {
      if (p.done && !p.text.trim()) return; // Codex's encrypted thoughts: nothing to show
      pendingSteps.push({ kind: "thought", key: p.key, text: p.text, live: !p.done });
      return;
    }
    if (!p.text) return;
    if (i < lastWork) {
      pendingSteps.push({ kind: "said", key: p.key, text: p.text });
    } else {
      flushWork(false);
      hasFinalText = true;
      out.push({ type: "text", text: p.text });
    }
  });

  // Trailing work stays live while the turn runs and final reply text has not begun.
  const workRunning = running && !hasFinalText;
  flushWork(workRunning);

  // Attach turn-level durationMs only when the whole turn is one unified work segment.
  if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0) {
    const workIndices = out.reduce<number[]>((acc, item, idx) => (item.type === "data-work" ? [...acc, idx] : acc), []);
    if (workIndices.length === 1) {
      const wi = workIndices[0];
      const existing = out[wi];
      if (existing.type === "data-work") {
        out[wi] = { type: "data-work", data: { ...existing.data, durationMs } };
      }
    }
  }

  return out;
}

function noteText(m: Extract<ChatMessage, { role: "note" }>): string | null {
  switch (m.kind) {
    case "compacted": return "Earlier messages were summarized to make room";
    case "briefing": return "Feynest briefed the manager on its role";
    case "background": return m.text ? `A background job reported: ${oneLine(m.text, 200)}` : "A background job reported";
    case "allowed": return m.text ?? null;
    case "notice": return m.text ?? null;
  }
}

/** Formats a pending local send as a PhoneMessage. */
function pendingToPhone(p: PendingSend): PhoneMessage {
  return {
    id: p.localId,
    role: "user",
    content: [
      ...p.pictures.map((x) => ({ type: "data-photo" as const, data: { uri: x.uri, width: x.width, height: x.height } })),
      ...(p.text ? [{ type: "text" as const, text: p.text }] : []),
    ],
    createdAt: new Date(p.at),
    metadata: {
      custom: {
        pending: p.state,
        localId: p.localId,
        ...(p.error ? { error: p.error } : {}),
      },
    },
  };
}

/** What waits on the Mac, as bubbles for the end of the chat: apart from the thread, so they never split a reply being written. */
export function queuedMessages(queue: ChatQueue | undefined): PhoneMessage[] {
  return (queue?.items ?? []).map((item) => ({
    id: item.id,
    role: "user",
    content: [
      ...(item.attachments ?? []).filter((a) => a.kind === "image" && a.id).map((a) => ({ type: "data-picture" as const, data: { ref: a.id! } })),
      ...(item.text ? [{ type: "text" as const, text: item.text }] : []),
    ],
    createdAt: new Date(item.at),
    metadata: { custom: { queued: queueReceipt(queue!, item) } },
  }));
}

/** What a waiting message's receipt says: only what is known. */
export const QUEUE_WORDS: Record<QueueReceipt, string> = {
  next: "Saved · will read next",
  after: "Saved · goes after this turn",
  limit: "Saved · goes when the limit resets",
  paused: "Saved · waiting for you to send it",
  unconfirmed: "Not sure this was read",
  failed: "Not sent · a file with it is gone",
};

/** The chat as the phone lists it, oldest first. */
export function phoneMessages(chat: Pick<ChatView, "messages" | "pending" | "running">): PhoneMessage[] {
  const out: PhoneMessage[] = [];
  const visible = withoutAnswerEchoes(chat.messages);
  const last = visible.length - 1;
  const placedPending = new Set<string>();

  // Pending messages anchored before any server message existed go at the start.
  for (const p of chat.pending) {
    if (p.afterMessageId === null) {
      out.push(pendingToPhone(p));
      placedPending.add(p.localId);
    }
  }

  visible.forEach((m, i) => {
    if (m.role === "user") {
      const host = readHostWake(m.text, !!m.attachments?.length);
      const text = host ? host.rest : m.text;
      host?.wakes.forEach((wake, n) => {
        const { details } = hostWakeView(wake);
        out.push({
          // The person's words keep the message's id when there are any.
          id: n === 0 && !text && !m.attachments?.length ? m.id : `${m.id}:wake-${n}`,
          role: "assistant",
          content: [{ type: "data-note", data: { text: hostWakeSummary(wake), ...(details ? { details } : {}) } }],
          createdAt: m.at ? new Date(m.at) : undefined,
          status: { type: "complete", reason: "stop" },
          metadata: { custom: { note: true, wake: true } },
        });
      });
      const pictures: PhonePart[] = (m.attachments ?? []).filter((a) => a.kind === "image" && a.id).map((a) => ({ type: "data-picture", data: { ref: a.id! } }));
      if (pictures.length > 0 || text.trim()) {
        out.push({
          id: m.id,
          role: "user",
          content: [...pictures, ...(text ? [{ type: "text" as const, text }] : [])],
          createdAt: m.at ? new Date(m.at) : undefined,
          ...(m.steered || m.reactions ? { metadata: { custom: { ...(m.steered ? { steered: true } : {}), ...(m.reactions ? { reactions: m.reactions } : {}) } } } : {}),
        });
      }
    } else if (m.role === "note") {
      const text = noteText(m);
      if (text) out.push({ id: m.id, role: "assistant", content: [{ type: "data-note", data: { text } }], status: { type: "complete", reason: "stop" }, metadata: { custom: { note: true } } });
    } else {
      const live = !m.done && chat.running && i === last;
      const content = assistantParts(m.parts as readonly AnyPart[], live, m.durationMs);
      if (m.done && m.outcome === "interrupted") content.push({ type: "data-turn-note", data: { kind: "interrupted" } });
      if (m.done && m.outcome === "error") content.push({ type: "data-turn-note", data: { kind: "error", ...(m.error ? { error: m.error } : {}) } });
      if (content.length || live) {
        out.push({
          id: m.id,
          role: "assistant",
          content,
          status: live
            ? { type: "running" }
            : m.outcome === "error"
              ? { type: "incomplete", reason: "error", ...(m.error ? { error: m.error } : {}) }
              : m.outcome === "interrupted"
                ? { type: "incomplete", reason: "cancelled" }
                : { type: "complete", reason: "stop" },
          ...(m.reactions ? { metadata: { custom: { reactions: m.reactions } } } : {}),
        });
      }
    }
    // Insert any pending sends anchored right after this server message so new assistant replies never jump above them.
    for (const p of chat.pending) {
      if (!placedPending.has(p.localId) && p.afterMessageId === m.id) {
        out.push(pendingToPhone(p));
        placedPending.add(p.localId);
      }
    }
  });

  // Any remaining pending send whose anchor message aged out: place chronologically by timestamp
  // so an older unsynced item can never jump below newer turns.
  for (const p of chat.pending) {
    if (placedPending.has(p.localId)) continue;
    const pAt = Date.parse(p.at) || 0;
    const msg = pendingToPhone(p);
    const newerIdx = pAt > 0 ? out.findIndex((existing) => existing.createdAt && existing.createdAt.getTime() > pAt) : -1;
    if (newerIdx >= 0) out.splice(newerIdx, 0, msg);
    else out.push(msg);
  }
  return out;
}

export interface LiveStatus {
  /** "Running a command", "Thinking", "Waiting for you". */
  label: string;
  /** When this turn began, for the timer. */
  startedAt: number | null;
  /** The plan step it's on, if it keeps a plan. */
  step: { n: number; of: number; text: string } | null;
  waiting: boolean;
}

/** The live line at the top while the manager works; null when it's idle. */
export function liveStatus(chat: Pick<ChatView, "messages" | "running" | "asks" | "activity" | "pending">): LiveStatus | null {
  const waiting = chat.asks.some((a: MobileAsk) => a.kind === "approval" || a.kind === "question");
  const sending = chat.pending.some((p) => p.state === "sending" || p.state === "waiting");
  if (!chat.running && !waiting && !sending) return null;
  const messages = chat.messages as ChatMessage[];
  const phase: Phase = waiting ? { kind: "waiting" } : sending && !chat.running ? { kind: "starting" } : currentPhase({ messages, approvals: [], questions: [] });
  const plan = chat.activity?.plan ?? [];
  const i = plan.findIndex((s) => s.status === "active");
  return {
    label: phaseWords(phase),
    startedAt: turnStartedAt({ messages, running: true }),
    step: i < 0 || waiting ? null : { n: i + 1, of: plan.length, text: plan[i].text },
    waiting,
  };
}

/** 8s, 1m 05s, 1h 02m. */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
