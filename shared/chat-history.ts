import { splitMentions } from "./chat-attachments";
import type { TimelineEvent } from "./sessions";
import type { ChatAnswers, ChatEvent, ChatQuestion } from "./chat-events";
import { CODEX_ASK_ASYNC_TOOL, CODEX_ASYNC_QUESTION_PREFIX, codexAsyncQuestions, codexQuestionResult, parseCodexAsyncReply } from "./chat-stream-codex";

/**
 * A session's history, read from the agent's own record of it (Claude's
 * session file, Codex's rollout) through the replay timeline, as chat
 * events. The chat opens on this, so what was said before it, in the
 * terminal or before a restart, is there; live events then add to it.
 *
 * The timeline keeps previews rather than full tool inputs, so a past tool
 * call shows its command, file or arguments, not every field. Results pair
 * with calls in order, as both agents write them.
 */

function toolInput(preview: string): Record<string, unknown> {
  const text = preview.trim();
  if (text.startsWith("$ ")) return { command: text.slice(2) };
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Arguments cut off at the preview limit: shown as text below.
    }
  }
  if (text && !/\s/.test(text) && /[\\/]/.test(text)) return { file_path: text };
  return text ? { description: text } : {};
}

/**
 * Codex models that call tools from code write `tools.<name>({...})` inside
 * one `exec` call; the chat shows each tool it called, as it did live, with
 * the string fields of its (JavaScript, not JSON) argument.
 */
function unwrapCodeCalls(preview: string): Array<{ name: string; input: Record<string, unknown> }> {
  const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
  for (const call of preview.matchAll(/\btools\.([A-Za-z0-9_]+)\(\s*(\{[\s\S]*?\})?/g)) {
    const input: Record<string, unknown> = {};
    for (const field of (call[2] ?? "").matchAll(/["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
      try {
        input[field[1]] = JSON.parse(`"${field[2]}"`);
      } catch {
        input[field[1]] = field[2];
      }
    }
    if (call[1] === "exec_command") calls.push({ name: "Shell", input: { command: input.cmd ?? input.command ?? "" } });
    else calls.push({ name: call[1], input });
  }
  return calls;
}

/**
 * An `exec` script's output, shared out among the tools it called: when it
 * printed one line per call (`text(await tools.x(...))` for each), each call
 * gets its own line; otherwise the last call gets all of it.
 */
export function splitCodeOutput(output: string, calls: number): string[] {
  const header = /^Script completed[^\n]*\n(?:Wall time[^\n]*\n)?Output:\n?/.exec(output);
  const body = header ? output.slice(header[0].length) : output;
  const lines = body.split("\n").filter((l) => l.trim());
  if (calls > 1 && lines.length === calls) return lines;
  return Array.from({ length: calls }, (_, i) => (i === calls - 1 ? output : ""));
}

const INTERRUPT_MARKER = /^\[Request interrupted by user( for tool use)?\]$/;

/**
 * A session carried over into Codex from another agent keeps that agent's
 * tool calls and results as text in its replies:
 *
 *     [external_agent_tool_call: Bash]
 *     description: Wait 8 seconds
 *     command: sleep 8 && echo slept
 *     [/external_agent_tool_call]
 *     [external_agent_tool_result]          (or `[external_agent_tool_result: error]`)
 *     slept
 *     [/external_agent_tool_result]
 *
 * Split back into what they were: text, a tool call with its fields, its result.
 */
export type CarriedPart =
  | { kind: "text"; text: string }
  | { kind: "call"; name: string; input: Record<string, unknown> }
  | { kind: "result"; isError: boolean; output: string };

const CARRIED = /\[external_agent_tool_(call|result)(?::\s*([^\]\n]*))?\]\n?([\s\S]*?)(?:\n?\[\/external_agent_tool_\1\]|$)/g;

/** `key: value` lines; a line that doesn't start a field continues the one before. */
function carriedFields(body: string): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  let last: string | null = null;
  for (const line of body.split("\n")) {
    const field = /^([A-Za-z_][A-Za-z0-9_-]*):\s?(.*)$/.exec(line);
    if (field && !(field[1] in input)) {
      last = field[1];
      input[last] = field[2];
    } else if (last) {
      input[last] = `${input[last]}\n${line}`;
    } else if (line.trim()) {
      input.description = line;
      last = "description";
    }
  }
  return input;
}

export function splitCarriedTools(text: string): CarriedPart[] {
  if (!text.includes("[external_agent_tool_")) return [{ kind: "text", text }];
  const parts: CarriedPart[] = [];
  let at = 0;
  for (const m of text.matchAll(CARRIED)) {
    const before = text.slice(at, m.index).trim();
    if (before) parts.push({ kind: "text", text: before });
    if (m[1] === "call") {
      const input = carriedFields(m[3]);
      // Read, Edit and Write name their file `file`; the chat reads `file_path`, as Claude writes it.
      if (typeof input.file === "string" && !("file_path" in input)) {
        input.file_path = input.file;
        delete input.file;
      }
      parts.push({ kind: "call", name: m[2]?.trim() || "tool", input });
    }
    else parts.push({ kind: "result", isError: m[2]?.trim() === "error", output: m[3] });
    at = m.index + m[0].length;
  }
  const after = text.slice(at).trim();
  if (after) parts.push({ kind: "text", text: after });
  return parts;
}

/** Longest a background report's line gets: an event can be a whole burst of output. */
const REPORT_MAX = 300;

/**
 * What Claude's background jobs told it, from a message Claude Code wrote
 * as the person's but that the person didn't send: one or more
 * `<task-notification>` blocks (a Monitor's event, a job that ended). Each
 * is its summary, and a Monitor's event after it: `Monitor event: "tick
 * lines" · tick 19`. Only the summary and event are read, so the
 * instructions Claude Code adds after them never show. Null when the
 * message isn't one.
 */
export function taskNotificationReports(text: string): string[] | null {
  if (!text.trimStart().startsWith("<task-notification>")) return null;
  const reports: string[] = [];
  for (const m of text.matchAll(/<task-notification>([\s\S]*?)(?:<\/task-notification>|$)/g)) {
    const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`).exec(m[1])?.[1].replace(/\s+/g, " ").trim() ?? "";
    const line = [tag("summary"), tag("event")].filter(Boolean).join(" · ");
    reports.push(line.length > REPORT_MAX ? `${line.slice(0, REPORT_MAX - 1)}…` : line);
  }
  return reports;
}

export function timelineToChatEvents(timeline: readonly TimelineEvent[], idPrefix = "h"): ChatEvent[] {
  const out: ChatEvent[] = [];
  // One entry per call in the record; an `exec` that called several tools holds them all.
  const openCalls: Array<string | string[]> = [];
  // Codex's request_user_input_async questions, answered by a later message.
  let asked: { callId: string; questions: ChatQuestion[]; answers: ChatAnswers } | null = null;
  let inTurn = false;
  let block = 0;
  const endTurn = (outcome: "success" | "interrupted" = "success") => {
    if (!inTurn) return;
    // A call the record never answered (the turn was stopped) closes with it.
    for (const callId of openCalls.splice(0).flat()) out.push({ kind: "tool_result", toolCallId: callId, isError: false, output: "" });
    out.push({ kind: "turn_ended", outcome });
    inTurn = false;
  };
  for (const ev of timeline) {
    switch (ev.type) {
      case "user_prompt":
        // Claude records a stop as a message from the person; it's the turn ending.
        if (INTERRUPT_MARKER.test(ev.textPreview.trim())) {
          endTurn("interrupted");
          break;
        }
        endTurn();
        {
          // A background job reported and Claude took a turn on its own: a note, not the person's message.
          const reports = taskNotificationReports(ev.textPreview);
          if (reports) {
            for (const text of reports) out.push({ kind: "background_report", ...(text ? { text } : {}) });
            inTurn = true;
            break;
          }
        }
        {
          // Answers to Codex's async questions go on their card; the
          // message shows the answers.
          const replies = asked ? parseCodexAsyncReply(ev.textPreview) : null;
          if (asked && replies) {
            const { callId, questions, answers } = asked;
            for (const reply of replies) {
              const index = reply.index ?? questions.findIndex((q) => q.question === reply.question);
              if (questions[index]) answers[questions[index].id] = [reply.answer];
            }
            const requestId = `${CODEX_ASYNC_QUESTION_PREFIX}${callId}`;
            out.push(
              { kind: "tool_result", toolCallId: callId, isError: false, output: JSON.stringify(codexQuestionResult(answers)) },
              { kind: "user_message", id: `${idPrefix}u${ev.index}`, text: replies.map((r) => r.answer).join("\n"), at: ev.timestamp, answersAsk: requestId },
            );
            asked = null;
            inTurn = true;
            break;
          }
          // Any other user message after an async question also supersedes it.
          asked = null;
          // Files sent with it are mentions on its last lines.
          const { text, attachments } = splitMentions(ev.textPreview);
          out.push({ kind: "user_message", id: `${idPrefix}u${ev.index}`, text, at: ev.timestamp, ...(attachments.length ? { attachments } : {}) });
        }
        inTurn = true;
        break;
      case "assistant_text":
        if (!ev.textPreview.trim()) break;
        inTurn = true;
        // Tool calls carried over from another agent, written as text, show as the calls they were.
        splitCarriedTools(ev.textPreview).forEach((part, i) => {
          block += 1;
          const partKey = `${idPrefix}${block}`;
          if (part.kind === "text") {
            out.push({ kind: "block_start", key: partKey, block: "text" }, { kind: "block_done", key: partKey, text: part.text });
          } else if (part.kind === "call") {
            const callId = `${idPrefix}x${ev.index}-${i}`;
            openCalls.push(callId);
            out.push({ kind: "block_start", key: partKey, block: "tool", toolCallId: callId, toolName: part.name }, { kind: "block_done", key: partKey, input: part.input });
          } else {
            const callId = openCalls.shift();
            for (const id of [callId ?? []].flat()) out.push({ kind: "tool_result", toolCallId: id, isError: part.isError, output: part.output });
          }
        });
        break;
      case "thinking":
        // Codex keeps its reasoning encrypted: nothing to show.
        if (!ev.textPreview.trim()) break;
        inTurn = true;
        block += 1;
        // Keyed after the count moves on: a text part just before used the old count's key.
        out.push({ kind: "block_start", key: `${idPrefix}${block}`, block: "thinking" }, { kind: "block_done", key: `${idPrefix}${block}`, text: ev.textPreview });
        break;
      case "tool_use": {
        inTurn = true;
        const unwrapped = ev.toolName === "exec" ? unwrapCodeCalls(ev.textPreview) : [];
        if (unwrapped.length > 1) {
          const ids = unwrapped.map((call, i) => {
            block += 1;
            const callKey = `${idPrefix}${block}`;
            const callId = `${idPrefix}c${ev.index}-${i}`;
            out.push({ kind: "block_start", key: callKey, block: "tool", toolCallId: callId, toolName: call.name }, { kind: "block_done", key: callKey, input: call.input });
            return callId;
          });
          openCalls.push(ids);
          break;
        }
        block += 1;
        const callId = `${idPrefix}c${ev.index}`;
        openCalls.push(callId);
        const single = unwrapped[0] ?? null;
        const input = single?.input ?? (ev.filePath && !ev.textPreview ? { file_path: ev.filePath } : toolInput(ev.textPreview));
        // Its own key: one shared with the text before it folds the call into that text, and the call is lost.
        const callKey = `${idPrefix}${block}`;
        out.push(
          { kind: "block_start", key: callKey, block: "tool", toolCallId: callId, toolName: single?.name ?? ev.toolName ?? "tool" },
          { kind: "block_done", key: callKey, input },
        );
        if (ev.toolName === CODEX_ASK_ASYNC_TOOL) asked = { callId, questions: codexAsyncQuestions(input.questions), answers: {} };
        break;
      }
      case "tool_result": {
        const callId = openCalls.shift();
        if (Array.isArray(callId)) {
          const outputs = splitCodeOutput(ev.textPreview, callId.length);
          callId.forEach((id, i) => out.push({ kind: "tool_result", toolCallId: id, isError: !!ev.isError, output: outputs[i] }));
        } else if (callId) out.push({ kind: "tool_result", toolCallId: callId, isError: !!ev.isError, output: ev.textPreview });
        break;
      }
      case "turn_complete":
        endTurn();
        break;
      case "error":
        break;
    }
  }
  // Restore an unanswered Codex `request_user_input_async` across restart if no user prompt followed it.
  if (asked && asked.questions.length > 0) {
    out.push({
      kind: "question_request",
      requestId: `${CODEX_ASYNC_QUESTION_PREFIX}${asked.callId}`,
      questions: asked.questions,
      afterTurn: true,
      toolCallId: asked.callId,
    });
  }
  endTurn();
  return out;
}
