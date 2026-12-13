import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * A text copy of an Antigravity (`agy`) conversation for Feynest's record, so
 * History, Memory search and episodes can read it the way they read Claude's,
 * Codex's and OpenCode's.
 *
 * agy's own conversation files (`conversations/<id>.db`) are binary, but it
 * also writes a JSON line per step to
 * `brain/<id>/.system_generated/logs/transcript.jsonl` beside its summaries
 * database (verified on agy 1.5.25):
 *   { step_index, source, type, status, created_at, content?, tool_calls?,
 *     model?, input_tokens?, cache_read_tokens?, output_tokens?, thinking? }
 * with type USER_INPUT (what was typed, wrapped in <USER_REQUEST>),
 * PLANNER_RESPONSE (the model's reply and tool calls), GENERIC (a tool's
 * result) and SYSTEM_MESSAGE. It names no folder; the summaries row does
 * (`workspace_uris`).
 *
 * Each step becomes one line with the common shape the record's readers
 * share: `type`, `timestamp`, `cwd` and `message: { role, content }`. Thinking
 * and system notices are left out.
 */

/** Where agy keeps a conversation's step log, beside its summaries database. */
export function antigravityTranscriptFile(summariesDb: string, conversationId: string): string {
  return path.join(path.dirname(summariesDb), "brain", conversationId, ".system_generated", "logs", "transcript.jsonl");
}

interface AgyStep {
  step_index?: unknown;
  type?: unknown;
  created_at?: unknown;
  content?: unknown;
  tool_calls?: unknown;
  model?: unknown;
}

/** The person's words in a USER_INPUT step: inside <USER_REQUEST> when agy wrapped them. */
function typedText(content: string): string {
  const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(content);
  return (match ? match[1] : content).trim();
}

export interface AntigravityUserPrompt {
  step: string;
  at?: string;
  text: string;
}

/**
 * Prompts typed into an agy conversation, from its step log beside the
 * summaries database. agy has no prompt hook, so telemetry reads these the way
 * it reads OpenCode's user messages: one prompt event per step, so runs record
 * the prompt and keep the session's transcript when the run ends.
 */
export function readAntigravityUserPrompts(summariesDb: string, conversationId: string): AntigravityUserPrompt[] {
  let raw: string;
  try {
    raw = fs.readFileSync(antigravityTranscriptFile(summariesDb, conversationId), "utf8");
  } catch {
    return [];
  }
  const prompts: AntigravityUserPrompt[] = [];
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.includes('"USER_INPUT"')) continue;
    let step: AgyStep;
    try {
      step = JSON.parse(line);
    } catch {
      continue;
    }
    if (step.type !== "USER_INPUT" || typeof step.content !== "string") continue;
    const text = typedText(step.content);
    if (!text) continue;
    prompts.push({
      step: String(step.step_index ?? i),
      ...(typeof step.created_at === "string" ? { at: step.created_at } : {}),
      text,
    });
  }
  return prompts;
}

/** Decodes agy's JSON-encoded string values (e.g. `"\"feynest\""`, `"{\"all\":true}"`) inside tool call args. */
function decodeJsonStringValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  const first = trimmed[0];
  if (first !== '"' && first !== "{" && first !== "[") return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function decodeToolCallArgs(raw: unknown): unknown {
  const unwrapped = decodeJsonStringValue(raw);
  if (!unwrapped || typeof unwrapped !== "object" || Array.isArray(unwrapped)) return unwrapped;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(unwrapped as Record<string, unknown>)) {
    out[k] = decodeJsonStringValue(v);
  }
  return out;
}

function decodeAntigravityToolCalls(toolCalls: readonly unknown[]): unknown[] {
  return toolCalls.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
    const call = entry as Record<string, unknown>;
    const patched: Record<string, unknown> = { ...call };
    if ("arguments" in call) patched.arguments = decodeToolCallArgs(call.arguments);
    if ("args" in call) patched.args = decodeToolCallArgs(call.args);
    return patched;
  });
}

/** agy's step log as the record's lines; steps that can't be read or carry nothing are skipped. */
export function antigravityTranscriptLines(text: string, cwd: string | null): string[] {
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    let step: AgyStep;
    try {
      step = JSON.parse(raw);
    } catch {
      continue;
    }
    const timestamp = typeof step.created_at === "string" ? step.created_at : undefined;
    const content = typeof step.content === "string" ? step.content : "";
    const base = { step: step.step_index, timestamp, ...(cwd ? { cwd } : {}) };
    if (step.type === "USER_INPUT") {
      const said = typedText(content);
      if (said) lines.push(JSON.stringify({ type: "user", ...base, message: { role: "user", content: said } }));
    } else if (step.type === "PLANNER_RESPONSE") {
      const tools = Array.isArray(step.tool_calls) ? decodeAntigravityToolCalls(step.tool_calls) : undefined;
      if (!content.trim() && !tools?.length) continue;
      lines.push(JSON.stringify({
        type: "assistant",
        ...base,
        ...(typeof step.model === "string" ? { model: step.model } : {}),
        message: { role: "assistant", content },
        ...(tools?.length ? { tool_calls: tools } : {}),
      }));
    } else if (step.type === "GENERIC") {
      if (content.trim()) lines.push(JSON.stringify({ type: "tool", ...base, message: { role: "tool", content } }));
    }
  }
  return lines;
}

interface SqliteDatabase {
  prepare(sql: string): { get(...params: unknown[]): unknown };
  close(): void;
}
type DatabaseSyncCtor = new (file: string, options?: { readonly?: boolean }) => SqliteDatabase;
const require = createRequire(import.meta.url);

/** The one folder agy's summaries row names for a conversation, or null when it names none or several. */
export function antigravityConversationFolder(summariesDb: string, conversationId: string): string | null {
  let DatabaseSync: DatabaseSyncCtor | undefined;
  try {
    DatabaseSync = (require("node:sqlite") as { DatabaseSync?: DatabaseSyncCtor }).DatabaseSync;
  } catch {
    return null;
  }
  if (typeof DatabaseSync !== "function" || !fs.existsSync(summariesDb)) return null;
  let db: SqliteDatabase | null = null;
  try {
    db = new DatabaseSync(summariesDb, { readonly: true });
    const row = db
      .prepare("SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ? LIMIT 1")
      .get(conversationId) as { workspace_uris?: unknown } | undefined;
    const uris = typeof row?.workspace_uris === "string" ? JSON.parse(row.workspace_uris) : null;
    if (!Array.isArray(uris) || uris.length !== 1 || typeof uris[0] !== "string" || !uris[0].startsWith("file://")) return null;
    const folder = fileURLToPath(uris[0]);
    return path.isAbsolute(folder) ? folder : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/**
 * A conversation's lines for the record, or null when agy kept no step log
 * for it. `summariesDb` is the session file Feynest holds for agy sessions.
 */
export function exportAntigravitySession(summariesDb: string, conversationId: string): string[] | null {
  let text: string;
  try {
    text = fs.readFileSync(antigravityTranscriptFile(summariesDb, conversationId), "utf8");
  } catch {
    return null;
  }
  return antigravityTranscriptLines(text, antigravityConversationFolder(summariesDb, conversationId));
}
