/**
 * The chat as the phone gets it (T-mobile v2): the Mac's own transcript
 * messages, trimmed to travel, with pictures named by refs the phone asks
 * for, and the activity beside the chat (its plan, jobs and tasks).
 *
 * Pure, so what leaves the Mac is tested without a relay.
 */

import type { ChatMessage, ChatPart, ChatTranscript } from "../../shared/chat-transcript";
import { MOBILE_LIMITS, type MobileActivity, type MobileImageRef, type MobileThreadMessage } from "../../shared/mobile-protocol";
import { columnOf, currentTries, type Task } from "../../shared/task";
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

/** One message, trimmed to travel. Shots of this message are placed after the part they came after. */
export function trimMessage(message: ChatMessage, shots: readonly Shot[] = []): MobileThreadMessage {
  if (message.role === "user") {
    if (!message.attachments?.length) return message;
    return {
      ...message,
      // No paths and no inline previews: the phone asks for an image by ref.
      attachments: message.attachments.map((a, i) => ({ id: attachmentRef(message.id, i), name: a.name, path: "", kind: a.kind })),
    };
  }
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

/** The last messages of a chat, trimmed. */
export function threadMessages(transcript: ChatTranscript, shots: readonly Shot[] = [], limit: number = MOBILE_LIMITS.threadMessages): MobileThreadMessage[] {
  return transcript.messages.slice(-limit).map((m) => trimMessage(m, shots));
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
    const message = transcript.messages.find((m) => m.id === messageId);
    if (!message || message.role !== "user" || !Number.isInteger(index)) return null;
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
export function chatTasks(tasks: readonly Task[], terminalId: string, limit = 8): MobileActivity["tasks"] {
  const actor = `terminal:${terminalId}`;
  return tasks
    .filter((task) => !task.closed && currentTries(task).some((t) => t.terminal === terminalId || t.by === actor))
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
