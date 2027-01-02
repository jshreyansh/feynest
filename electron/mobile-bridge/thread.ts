import { belongsTo } from "../../shared/task-scope";
/**
 * The chat as the phone gets it (T-mobile v2): the Mac's own transcript
 * messages, trimmed to travel, with pictures named by refs the phone asks
 * for, and the activity beside the chat (its plan, jobs and tasks).
 *
 * Pure, so what leaves the Mac is tested without a relay.
 */

import type { ChatAttachment } from "../../shared/chat-events";
import type { ChatMessage, ChatPart, ChatTranscript } from "../../shared/chat-transcript";
import type { ChatQueue } from "../../shared/chat-outbox";
import { MOBILE_LIMITS, modeNeedsFaceId, type MobileActivity, type MobileChatSettings, type MobileImageRef, type MobileThreadMessage } from "../../shared/mobile-protocol";
import { columnOf, type Task } from "../../shared/task";
import { viewedImagePath } from "../../shared/viewed-image";

/** A picture an agent took that isn't a file, such as a browser screenshot: kept here so the phone can ask for it. */
export interface Shot {
  ref: MobileImageRef;
  /** The assistant message it belongs to, and the part it comes after. */
  messageId: string;
  afterKey: string | null;
  mime: string;
  data: string;
  width?: number;
  height?: number;
}

function clipText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** A tool's input, small enough to travel: long strings clipped, at most a few levels. */
function clipInput(input: unknown, budget: number = MOBILE_LIMITS.toolInputChars): unknown {
  if (input === undefined) return undefined;
  if (typeof input === "string") return clipText(input, budget);
  if (typeof input !== "object" || input === null) return input;
  let json: string;
  try {
    json = JSON.stringify(input);
  } catch {
    return {};
  }
  if (json.length <= budget) return input;
  if (Array.isArray(input)) return input.slice(0, 20).map((v) => clipInput(v, Math.floor(budget / 4)));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>).slice(0, 30)) {
    out[k] = typeof v === "string" ? clipText(v, Math.floor(budget / 3)) : clipInput(v, Math.floor(budget / 4));
  }
  return out;
}

function trimPart(part: ChatPart): ChatPart {
  switch (part.type) {
    case "text":
      return part;
    case "thinking":
      return { ...part, text: part.text.length > MOBILE_LIMITS.thinkingChars ? `…${part.text.slice(-MOBILE_LIMITS.thinkingChars)}` : part.text };
    case "tool": {
      const input = part.input !== undefined ? clipInput(part.input) : undefined;
      return {
        ...part,
        // The streamed JSON only until the final input is known.
        inputJson: part.input !== undefined ? "" : clipText(part.inputJson, MOBILE_LIMITS.toolInputChars),
        ...(input !== undefined ? { input } : {}),
        ...(part.output !== undefined ? { output: clipText(part.output, MOBILE_LIMITS.toolOutputChars) } : {}),
      };
    }
  }
}

/** The ref for a picture a user sent: its message and place. */
export function attachmentRef(messageId: string, index: number): MobileImageRef {
  return `att:${messageId}:${index}`;
}

/** The ref for a picture a tool call viewed (a Read of a .png, ViewImage). */
export function viewedRef(toolCallId: string): MobileImageRef {
  return `tool:${toolCallId}`;
}

/** Without paths or inline previews: the phone asks for an image by ref. */
function withRefs<T extends { id: string; attachments?: ChatAttachment[] }>(message: T): T {
  if (!message.attachments?.length) return message;
  return { ...message, attachments: message.attachments.map((a, i) => ({ id: attachmentRef(message.id, i), name: a.name, path: "", kind: a.kind })) };
}

/** What waits in a chat, trimmed to travel. Words the phone can send whole; longer ones, written on the Mac, are clipped only when all of it is too much. */
export function trimQueue(queue: ChatQueue, maxBytes: number = MOBILE_LIMITS.threadMaxBytes): ChatQueue {
  const items = queue.items.map(withRefs);
  let max: number = MOBILE_LIMITS.maxTextChars;
  let out: ChatQueue = { ...queue, items: items.map((i) => ({ ...i, text: clipText(i.text, max) })) };
  while (jsonBytes(out) > maxBytes && max > 100) {
    max = Math.floor(max / 2);
    out = { ...queue, items: items.map((i) => ({ ...i, text: clipText(i.text, max) })) };
  }
  return out;
}

/** One message, trimmed to travel. Shots of this message are placed after the part they came after. */
export function trimMessage(message: ChatMessage, shots: readonly Shot[] = []): MobileThreadMessage {
  if (message.role === "user") return withRefs(message);
  if (message.role === "note") {
    return message.text ? { ...message, text: clipText(message.text, MOBILE_LIMITS.detailChars) } : message;
  }
  const mine = shots.filter((s) => s.messageId === message.id);
  const parts: ChatPart[] = [];
  const placed = new Set<string>();
  const imagePart = (s: Shot) => ({ type: "image", key: s.ref, ref: s.ref }) as unknown as ChatPart;
  for (const part of message.parts) {
    parts.push(trimPart(part));
    for (const shot of mine) {
      if (shot.afterKey === part.key && !placed.has(shot.ref)) {
        parts.push(imagePart(shot));
        placed.add(shot.ref);
      }
    }
  }
  for (const shot of mine) if (!placed.has(shot.ref)) parts.push(imagePart(shot));
  return { ...message, parts, ...(message.error ? { error: clipText(message.error, 300) } : {}) };
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/** Slims down an assistant message's bulky tool outputs and thinking while keeping the reply text and step titles. */
function compactMessage(message: MobileThreadMessage, aggressive = false): MobileThreadMessage {
  if (message.role === "user") {
    return aggressive && message.text.length > 8_000 ? { ...message, text: clipText(message.text, 8_000) } : message;
  }
  if (message.role === "note") {
    return message.text ? { ...message, text: clipText(message.text, 400) } : message;
  }
  const inputBudget = aggressive ? 160 : 300;
  let parts = message.parts.map((part) => {
    if (part.type === "thinking") return { ...part, text: "" };
    if (part.type === "tool") {
      const { output: _drop, ...rest } = part;
      const input = rest.input !== undefined ? clipInput(rest.input, inputBudget) : undefined;
      return {
        ...rest,
        inputJson: rest.input !== undefined ? "" : clipText(rest.inputJson, inputBudget),
        ...(input !== undefined ? { input } : {}),
      };
    }
    return part;
  });
  if (aggressive) {
    // Keep all reply text/images plus at most the newest 30 tool steps.
    const toolIndices: number[] = [];
    parts.forEach((p, idx) => {
      if (p.type === "tool") toolIndices.push(idx);
    });
    if (toolIndices.length > 30) {
      const drop = new Set(toolIndices.slice(0, toolIndices.length - 30));
      parts = parts.filter((_, idx) => !drop.has(idx));
    }
  }
  return { ...message, parts };
}

/** Ensures a single message fits under the relay's frame budget even for an extreme turn. */
export function fitSingleMessage(message: MobileThreadMessage, maxBytes: number = MOBILE_LIMITS.threadMaxBytes): MobileThreadMessage {
  if (jsonBytes(message) <= maxBytes) return message;
  let out = compactMessage(message, false);
  if (jsonBytes(out) <= maxBytes) return out;
  out = compactMessage(out, true);
  if (jsonBytes(out) <= maxBytes || out.role !== "assistant") return out;
  // Last resort: drop tool/thinking parts and clip text so the latest reply still reaches the phone.
  const textParts = out.parts.filter((p) => p.type === "text" || (p as { type: string }).type === "image");
  let perText = Math.max(500, Math.floor((Math.max(1_000, Math.floor(maxBytes * 0.75))) / Math.max(1, textParts.length)));
  let clipped: MobileThreadMessage = {
    ...out,
    parts: textParts.map((p) => (p.type === "text" ? { ...p, text: clipText(p.text, perText) } : p)),
  };
  // Re-check serialized UTF-8 byte length so multi-byte / CJK replies never exceed the relay cap.
  while (jsonBytes(clipped) > maxBytes && perText > 200) {
    perText = Math.floor(perText * 0.65);
    clipped = {
      ...out,
      parts: textParts.map((p) => (p.type === "text" ? { ...p, text: clipText(p.text, perText) } : p)),
    };
  }
  return clipped;
}

/** The last messages of a chat, trimmed and budgeted so the sealed frame never exceeds the relay limit. */
export function threadMessages(
  transcript: ChatTranscript,
  shots: readonly Shot[] = [],
  limit: number = MOBILE_LIMITS.threadMessages,
  maxBytes: number = MOBILE_LIMITS.threadMaxBytes,
): MobileThreadMessage[] {
  const out = transcript.messages.slice(-limit).map((m) => trimMessage(m, shots));
  if (out.length === 0 || jsonBytes(out) <= maxBytes) return out;

  // Stage 1: compact older turns first, preserving full tool details on the newest 3 turns.
  const keepFull = Math.min(3, out.length);
  for (let i = 0; i < out.length - keepFull; i++) {
    out[i] = compactMessage(out[i], false);
    if (jsonBytes(out) <= maxBytes) return out;
  }

  // Stage 2: compact the newest turns too if still over budget.
  for (let i = Math.max(0, out.length - keepFull); i < out.length; i++) {
    out[i] = compactMessage(out[i], false);
    if (jsonBytes(out) <= maxBytes) return out;
  }

  // Stage 3: drop oldest messages until it fits, always keeping at least the newest message.
  while (out.length > 1 && jsonBytes(out) > maxBytes) {
    out.shift();
  }
  if (jsonBytes(out) <= maxBytes) return out;

  // Stage 4: aggressively fit the single newest message.
  out[0] = fitSingleMessage(out[0], maxBytes);
  return out;
}

/** What runs beside the chat. */
export function activityOf(transcript: ChatTranscript | null, tasks: MobileActivity["tasks"] = []): MobileActivity {
  const jobs = (transcript?.jobs ?? []).slice(-30).map((j) => ({
    id: j.id,
    kind: j.kind,
    name: clipText(j.name, 200),
    state: j.state,
    ...(j.detail ? { detail: clipText(j.detail, 120) } : {}),
    ...(j.summary ? { summary: clipText(j.summary, 300) } : {}),
    ...(j.startedAt ? { startedAt: j.startedAt } : {}),
    ...(j.endedAt ? { endedAt: j.endedAt } : {}),
  }));
  const plan = transcript?.plan?.length ? transcript.plan.slice(0, 30).map((s) => ({ text: clipText(s.text, 200), status: s.status })) : null;
  return { plan, jobs, tasks: tasks.slice(0, 20) };
}

const PHONE_MODELS = 60;

/** What the agent runs with and offers, for the phone. Null until the agent has said. */
export function chatSettingsOf(transcript: ChatTranscript | null): MobileChatSettings | null {
  const caps = transcript?.capabilities;
  if (!transcript || !caps || (caps.models.length === 0 && caps.modes.length === 0)) return null;
  const { model, effort, mode, appliedMode } = transcript.settings;
  // The one in use is always among them, however long the list.
  const shown = caps.models.filter((m, i) => i < PHONE_MODELS || m.id === model);
  return {
    models: shown.map((m) => ({
      id: m.id,
      label: clipText(m.label, 80),
      ...(m.description ? { description: clipText(m.description, 140) } : {}),
      efforts: m.efforts.slice(0, 10),
      ...(m.defaultEffort ? { defaultEffort: m.defaultEffort } : {}),
      ...(m.isDefault ? { isDefault: true } : {}),
    })),
    modes: caps.modes.slice(0, 20).map((m) => ({
      id: m.id,
      label: clipText(m.label, 60),
      ...(m.description ? { description: clipText(m.description, 140) } : {}),
      needsFaceId: modeNeedsFaceId(m.id),
    })),
    model,
    effort,
    mode,
    ...(appliedMode && appliedMode !== mode ? { appliedMode } : {}),
  };
}

/** A change the phone asked for, if this agent offers all of it. Null when it doesn't, so none of it applies. */
export function offeredChange(
  transcript: ChatTranscript | null,
  cmd: { model?: unknown; effort?: unknown; mode?: unknown },
): { model?: string | null; effort?: string | null; mode?: string } | null {
  const caps = transcript?.capabilities;
  if (!transcript || !caps) return null;
  const out: { model?: string | null; effort?: string | null; mode?: string } = {};
  if (cmd.model !== undefined) {
    if (cmd.model !== null && !caps.models.some((m) => m.id === cmd.model)) return null;
    out.model = cmd.model as string | null;
  }
  if (cmd.effort !== undefined) {
    const id = out.model !== undefined ? out.model : transcript.settings.model;
    const model = caps.models.find((m) => m.id === id) ?? caps.models.find((m) => m.isDefault) ?? caps.models[0];
    if (cmd.effort !== null && !model?.efforts.includes(cmd.effort as string)) return null;
    out.effort = cmd.effort as string | null;
  }
  if (cmd.mode !== undefined) {
    if (!caps.modes.some((m) => m.id === cmd.mode)) return null;
    out.mode = cmd.mode as string;
  }
  return Object.keys(out).length ? out : null;
}

/** Where the picture a ref names lives on this Mac, checked against the chat's own record. Never a path the phone sent. */
export type ImageSource = { kind: "file"; path: string; name: string } | { kind: "shot"; shot: Shot } | null;

export function imageSource(
  ref: unknown,
  transcript: ChatTranscript | null,
  shots: readonly Shot[],
  viewedImage?: (toolCallId: string) => string | null,
): ImageSource {
  if (typeof ref !== "string" || ref.length > MOBILE_LIMITS.maxIdChars) return null;
  if (ref.startsWith("shot:")) {
    const shot = shots.find((s) => s.ref === ref);
    return shot ? { kind: "shot", shot } : null;
  }
  if (!transcript) return null;
  if (ref.startsWith("att:")) {
    const rest = ref.slice(4);
    const cut = rest.lastIndexOf(":");
    if (cut < 0) return null;
    const messageId = rest.slice(0, cut);
    const index = Number(rest.slice(cut + 1));
    // In the conversation, or still waiting to go there.
    const said = transcript.messages.find((m) => m.id === messageId);
    const message = said?.role === "user" ? said : transcript.queue.items.find((i) => i.id === messageId);
    if (!message || !Number.isInteger(index)) return null;
    const a = message.attachments?.[index];
    return a && a.kind === "image" && a.path ? { kind: "file", path: a.path, name: a.name } : null;
  }
  if (ref.startsWith("tool:")) {
    const callId = ref.slice(5);
    const fromEngine = viewedImage?.(callId) ?? null;
    if (fromEngine) return { kind: "file", path: fromEngine, name: fromEngine.split(/[\\/]/).pop() ?? "image" };
    // Without the engine's answer, only a call this chat recorded, by its own input.
    for (const m of transcript.messages) {
      if (m.role !== "assistant") continue;
      for (const p of m.parts) {
        if (p.type !== "tool" || p.callId !== callId) continue;
        const file = viewedImagePath(p.name, p.input);
        return file ? { kind: "file", path: file, name: file.split(/[\\/]/).pop() ?? "image" } : null;
      }
    }
  }
  return null;
}

/** Whether a phone's picture is one the Mac takes: a small JPEG or PNG, in base64. */
export function cleanAttachments(raw: unknown): { name: string; mime: "image/jpeg" | "image/png"; data: Buffer }[] | null | undefined {
  if (raw === undefined) return null;
  if (!Array.isArray(raw) || raw.length > MOBILE_LIMITS.attachmentsPerMessage) return undefined;
  let total = 0;
  const out: { name: string; mime: "image/jpeg" | "image/png"; data: Buffer }[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return undefined;
    const a = item as Record<string, unknown>;
    if (a.mime !== "image/jpeg" && a.mime !== "image/png") return undefined;
    if (typeof a.data !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(a.data)) return undefined;
    total += a.data.length;
    if (total > MOBILE_LIMITS.attachmentChars) return undefined;
    const data = Buffer.from(a.data, "base64");
    const png = data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const jpeg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    if ((a.mime === "image/png" && !png) || (a.mime === "image/jpeg" && !jpeg)) return undefined;
    const base = typeof a.name === "string" ? a.name.replace(/[^\w.\- ]+/g, "").trim().slice(0, 80) : "";
    const ext = a.mime === "image/png" ? ".png" : ".jpg";
    out.push({ name: (base || "photo").replace(/\.(png|jpe?g)$/i, "") + ext, mime: a.mime, data });
  }
  return out;
}

/**
 * The board tasks a chat is running, for the phone's activity line: those it
 * holds or handed out a part of, still open. Newest first, a handful.
 */
export function chatTasks(tasks: readonly Task[], terminalId: string, limit = 8, workers: ReadonlySet<string> = new Set()): MobileActivity["tasks"] {
  return tasks
    .filter((task) => belongsTo(task, { chat: terminalId, workers }))
    .sort((a, b) => b.n - a.n)
    .slice(0, limit)
    .map((task) => ({
      id: task.id,
      n: task.n,
      title: clipText(task.title, 200),
      column: columnOf(task),
      partsDone: task.parts.filter((p) => p.state === "done").length,
      partsTotal: task.parts.length,
    }));
}

/** A backwards page. Advance only over messages actually sent after byte budgeting. */
export function threadMessagePage(transcript: ChatTranscript, before = transcript.messages.length, limit: number = MOBILE_LIMITS.threadMessages, shots: readonly Shot[] = []) {
  const end = Math.min(before, transcript.messages.length);
  const messages = threadMessages({ ...transcript, messages: transcript.messages.slice(Math.max(0, end - limit), end) }, shots, limit);
  const nextBefore = end - messages.length;
  return { messages, nextBefore, hasMore: nextBefore > 0 };
}
