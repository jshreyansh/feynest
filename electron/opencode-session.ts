import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import type {
  NormalizedSessionTelemetryEvent,
  TelemetryProvider,
} from "../shared/telemetry.ts";
import type { ActivityJob } from "../shared/agent-activity.ts";
import type { ReplyExtraction } from "../shared/agent-reply.ts";
import {
  isFailedToolResult,
  type ReplayTimeline,
  type SessionInfo,
  type TimelineEvent,
} from "../shared/sessions.ts";

export interface OpenCodeFoundSession {
  sessionId: string;
  filePath: string;
  confidence: "strong" | "medium" | "weak";
}

export interface OpenCodeTelemetryRead {
  events: NormalizedSessionTelemetryEvent[];
  eventKeys: string[];
  firstUserPrompt?: string;
  /** OpenCode's own title for the session, once it has named it (T-87). */
  sessionTitle?: string;
}

interface SqliteStatement {
  all(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type DatabaseSyncCtor = new (
  filePath: string,
  options?: { readOnly?: boolean },
) => SqliteDatabase;

interface OpenCodeSessionRow {
  id?: string;
  project_id?: string;
  directory?: string;
  time_created?: number;
  time_updated?: number;
}

interface OpenCodeMessageRow {
  id?: string;
  session_id?: string;
  time_created?: number;
  time_updated?: number;
  data?: string;
}

interface OpenCodePartRow {
  id?: string;
  message_id?: string;
  session_id?: string;
  time_created?: number;
  time_updated?: number;
  data?: string;
  message_data?: string;
}

const require = createRequire(import.meta.url);
const OPEN_CODE_EVENT_LIMIT = 500;
const FIRST_PROMPT_MAX_LENGTH = 100;
const HISTORY_PROMPT_MAX_LENGTH = 200;
const REPLAY_TEXT_MAX_CHARS = 16_000;
const LIVE_THRESHOLD_MS = 60_000;
const OPENCODE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{3,127}$/;

export interface OpenCodeHistoryEntry {
  sessionId: string;
  projectDir: string;
  filePath: string;
  firstPrompt: string;
  startedAt: string;
  lastActivityAt: string;
  estimatedMessageCount: number;
  fileSize: number;
}

/**
 * Canonical virtual locator for an OpenCode session stored inside SQLite:
 * `<dbPath>#<sessionId>`. Keeps a real filesystem prefix (for validation and
 * "Show session file") while uniquely addressing each session in the DB.
 */
export function formatOpenCodeSessionRef(dbPath: string, sessionId: string): string {
  return `${dbPath}#${sessionId}`;
}

export function parseOpenCodeSessionRef(
  filePath: unknown,
): { dbPath: string; sessionId: string } | null {
  if (typeof filePath !== "string") return null;
  const hashIdx = filePath.lastIndexOf("#");
  if (hashIdx <= 0) return null;
  const dbPath = filePath.slice(0, hashIdx);
  const sessionId = filePath.slice(hashIdx + 1);
  if (!/opencode\.db$/i.test(dbPath.replace(/\\/g, "/"))) return null;
  if (!OPENCODE_SESSION_ID_RE.test(sessionId)) return null;
  return { dbPath, sessionId };
}

/**
 * Normalizes a directory path for matching against `session_v2.directory`,
 * resolving symlinks (e.g. macOS `/tmp` -> `/private/tmp`) even when the
 * leaf path doesn't exist yet by resolving its nearest existing ancestor.
 */
export function canonicalPathKey(dir: string): string {
  const trimmed = dir.trim();
  if (!trimmed) return "";
  const resolved = path.resolve(trimmed);
  try {
    return fs.realpathSync(resolved);
  } catch {
    // Resolve the nearest existing ancestor so symlinked prefixes like /tmp
    // still canonicalize consistently for test or deleted worktree paths.
    const trailing: string[] = [];
    let cursor = resolved;
    while (true) {
      const parent = path.dirname(cursor);
      if (parent === cursor) return resolved;
      trailing.unshift(path.basename(cursor));
      cursor = parent;
      try {
        return path.join(fs.realpathSync(cursor), ...trailing);
      } catch {
        // Keep climbing.
      }
    }
  }
}

export function directoriesMatch(a: string | undefined | null, b: string): boolean {
  if (typeof a !== "string" || !a || !b) return false;
  if (a === b) return true;
  return canonicalPathKey(a) === canonicalPathKey(b);
}

let cachedDatabaseSyncCtor: DatabaseSyncCtor | null | undefined;

function getDatabaseSyncCtor(): DatabaseSyncCtor | null {
  if (cachedDatabaseSyncCtor !== undefined) {
    return cachedDatabaseSyncCtor;
  }

  try {
    const mod = require("node:sqlite") as { DatabaseSync?: DatabaseSyncCtor };
    cachedDatabaseSyncCtor =
      typeof mod.DatabaseSync === "function" ? mod.DatabaseSync : null;
  } catch {
    cachedDatabaseSyncCtor = null;
  }

  return cachedDatabaseSyncCtor;
}

export function getOpenCodeDataDir(homeDir = os.homedir(), xdgDataHomeOverride?: string): string {
  const xdgData = xdgDataHomeOverride?.trim() || process.env.XDG_DATA_HOME || path.join(homeDir, ".local", "share");
  return path.join(xdgData, "opencode");
}

export function getOpenCodeDbPath(homeDir = os.homedir(), xdgDataHomeOverride?: string): string {
  return path.join(getOpenCodeDataDir(homeDir, xdgDataHomeOverride), "opencode.db");
}

function withOpenCodeDb<T>(
  dbPath: string,
  callback: (db: SqliteDatabase) => T,
): T | null {
  const DatabaseSync = getDatabaseSyncCtor();
  if (!DatabaseSync || !fs.existsSync(dbPath)) return null;

  let db: SqliteDatabase | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    return callback(db);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function safeParseObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function getObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function getString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function toIso(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return new Date(value).toISOString();
}

function collapseAndTruncate(value: string, maxLength: number): string {
  const normalized = value.trim().replace(/\s+/g, " ");
  if (!normalized) return "";
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function textFromOpenCodePart(part: Record<string, unknown>): string {
  return typeof part.text === "string" ? part.text : "";
}

function buildEvent(
  event: Omit<NormalizedSessionTelemetryEvent, "at"> & { at?: string },
): NormalizedSessionTelemetryEvent {
  return {
    meaningful_progress: false,
    ...event,
  };
}

/**
 * T-16: what an assistant step's call read, from OpenCode's own accounting
 * (input excludes the cache, so reads and writes are added). Only a finished
 * step has its full count; anything missing is unknown, not zero.
 */
function openCodeContextEvent(
  row: { time_updated?: number | null; time_created?: number | null },
  message: Record<string, unknown>,
): NormalizedSessionTelemetryEvent | null {
  const time = getObject(message.time);
  if (!getString(message.finish) && typeof time?.completed !== "number") return null;
  const tokens = getObject(message.tokens), cache = getObject(tokens?.cache);
  const parts = [tokens?.input, cache?.read, cache?.write];
  if (!parts.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) return null;
  const total = (parts as number[]).reduce((a, n) => a + n, 0);
  return total > 0 ? buildEvent({ at: toIso(row.time_updated ?? row.time_created), event_type: "context_size", context_tokens: Math.round(total) }) : null;
}

function eventFromOpenCodeMessage(
  row: OpenCodeMessageRow,
  message: Record<string, unknown>,
): NormalizedSessionTelemetryEvent[] {
  const role = getString(message.role);
  if (role !== "assistant") return [];

  const finish = getString(message.finish);
  const error = getObject(message.error);
  if (error) {
    return [
      buildEvent({
        at: toIso(row.time_updated ?? row.time_created),
        event_type: "error",
        role: "assistant",
        event_subtype: getString(error.name) ?? getString(error.message),
        turn_state: "turn_aborted",
        meaningful_progress: true,
      }),
    ];
  }

  if (!finish) return [];
  if (finish !== "stop") {
    return [
      buildEvent({
        at: toIso(row.time_updated ?? row.time_created),
        event_type: "assistant_step",
        event_subtype: finish,
        role: "assistant",
        turn_state: "in_turn",
        meaningful_progress: true,
      }),
    ];
  }

  return [
    buildEvent({
      at: toIso(row.time_updated ?? row.time_created),
      event_type: "turn_complete",
      event_subtype: finish,
      role: "assistant",
      turn_state: "turn_complete",
      meaningful_progress: true,
    }),
  ];
}

function eventFromOpenCodePart(
  row: OpenCodePartRow,
  part: Record<string, unknown>,
  message: Record<string, unknown> | null,
): NormalizedSessionTelemetryEvent[] {
  const type = getString(part.type);
  const role = getString(message?.role);
  const at = toIso(row.time_updated ?? row.time_created);

  if (role === "user" && type === "text" && textFromOpenCodePart(part).trim()) {
    return [
      buildEvent({
        at,
        event_type: "user_message",
        role: "user",
        turn_state: "in_turn",
        // OpenCode has no prompt hook, so this is how the record gets the
        // words. A synthetic part is OpenCode's own (a file it attached), not
        // something typed.
        ...(part.synthetic === true ? {} : { prompt_text: textFromOpenCodePart(part) }),
      }),
    ];
  }

  if (role !== "assistant") return [];

  if (type === "reasoning") {
    return [
      buildEvent({
        at,
        event_type: "reasoning",
        role: "assistant",
        turn_state: "thinking",
        meaningful_progress: true,
      }),
    ];
  }

  if (type === "text" && textFromOpenCodePart(part).trim()) {
    return [
      buildEvent({
        at,
        event_type: "assistant_message",
        role: "assistant",
        turn_state: "in_turn",
        meaningful_progress: true,
      }),
    ];
  }

  if (type === "tool") {
    const state = getObject(part.state);
    const status = getString(state?.status);
    const toolName = getString(part.tool) ?? getString(part.name) ?? "tool";
    const callId = getString(part.id);
    if (status === "pending" || status === "running") {
      return [
        buildEvent({
          at,
          event_type: "tool_use",
          event_subtype: status,
          role: "assistant",
          tool_name: toolName,
          call_id: callId,
          lifecycle: "start",
          turn_state: "tool_running",
          meaningful_progress: true,
        }),
      ];
    }
    if (status === "completed" || status === "error") {
      return [
        buildEvent({
          at,
          event_type: "tool_result",
          event_subtype: status,
          role: "tool",
          tool_name: toolName,
          call_id: callId,
          lifecycle: "end",
          turn_state: status === "error" ? "turn_aborted" : "in_turn",
          meaningful_progress: true,
        }),
      ];
    }
  }

  if (type === "step-start") {
    return [
      buildEvent({
        at,
        event_type: "step_start",
        role: "assistant",
        turn_state: "in_turn",
        meaningful_progress: true,
      }),
    ];
  }

  if (type === "step-finish") {
    return [
      buildEvent({
        at,
        event_type: "step_finish",
        event_subtype: getString(part.reason),
        role: "assistant",
        turn_state: "in_turn",
        meaningful_progress: true,
      }),
    ];
  }

  return [];
}

/**
 * OpenCode 2.0 keeps a session as one ordered list of entries
 * (`session_message`: user, assistant, idle, system) under `session_v2`, and
 * copied older sessions there; the 1.x `message`/`part` tables stop
 * changing. A database with the new tables is read from them.
 */
function isOpenCodeV2(db: SqliteDatabase): boolean {
  return Boolean(
    db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'session_message'").get(),
  );
}

function sessionTable(db: SqliteDatabase): string {
  return isOpenCodeV2(db) ? "session_v2" : "session";
}

export interface OpenCodeEntryRow {
  id?: string;
  type?: string;
  seq?: number;
  time_created?: number;
  time_updated?: number;
  data?: string;
}

/** One 2.0 entry's events, each with the key that marks it seen. */
function eventsFromOpenCodeEntry(
  row: OpenCodeEntryRow,
  entry: Record<string, unknown>,
): Array<{ key: string; events: NormalizedSessionTelemetryEvent[] }> {
  const at = toIso(row.time_updated ?? row.time_created);
  const id = row.id ?? "";
  if (row.type === "user") {
    const text = getString(entry.text) ?? "";
    if (!text.trim()) return [];
    // OpenCode has no prompt hook, so this is how the record gets the words.
    // Attached files are kept apart from the typed text in 2.0.
    return [{
      key: `entry:${id}:user`,
      events: [buildEvent({ at, event_type: "user_message", role: "user", turn_state: "in_turn", prompt_text: text })],
    }];
  }
  if (row.type !== "assistant") return [];

  const out: Array<{ key: string; events: NormalizedSessionTelemetryEvent[] }> = [];
  const content = Array.isArray(entry.content) ? entry.content : [];
  content.forEach((value, index) => {
    const item = getObject(value);
    if (!item) return;
    const type = getString(item.type);
    if (type === "reasoning") {
      out.push({
        key: `entry:${id}:${index}:reasoning`,
        events: [buildEvent({ at, event_type: "reasoning", role: "assistant", turn_state: "thinking", meaningful_progress: true })],
      });
    } else if (type === "text" && textFromOpenCodePart(item).trim()) {
      out.push({
        key: `entry:${id}:${index}:text`,
        events: [buildEvent({ at, event_type: "assistant_message", role: "assistant", turn_state: "in_turn", meaningful_progress: true })],
      });
    } else if (type === "tool") {
      const status = getString(getObject(item.state)?.status);
      const toolName = getString(item.name) ?? getString(item.tool) ?? "tool";
      const callId = getString(item.id);
      const key = `entry:${id}:${index}:tool:${status ?? ""}`;
      if (status === "pending" || status === "running") {
        out.push({
          key,
          events: [buildEvent({
            at, event_type: "tool_use", event_subtype: status, role: "assistant", tool_name: toolName,
            call_id: callId, lifecycle: "start", turn_state: "tool_running", meaningful_progress: true,
          })],
        });
      } else if (status === "completed" || status === "error") {
        out.push({
          key,
          events: [buildEvent({
            at, event_type: "tool_result", event_subtype: status, role: "tool", tool_name: toolName,
            call_id: callId, lifecycle: "end", turn_state: status === "error" ? "turn_aborted" : "in_turn",
            meaningful_progress: true,
          })],
        });
      }
    }
  });
  // How the step ended, worked out as in 1.x from the error and finish.
  const ending = eventFromOpenCodeMessage(row, { ...entry, role: "assistant" });
  if (ending.length > 0) out.push({ key: `entry:${id}:end:${ending[0]?.event_type}`, events: ending });
  return out;
}

function readOpenCodeEntries(
  db: SqliteDatabase,
  dbPath: string,
  sessionId: string,
  seenEventKeys: ReadonlySet<string>,
): OpenCodeTelemetryRead {
  const rows = (db
    .prepare(
      `
      SELECT id, type, seq, time_created, time_updated, data
      FROM session_message
      WHERE session_id = ?
      ORDER BY seq DESC
      LIMIT ?
    `,
    )
    .all(sessionId, OPEN_CODE_EVENT_LIMIT) as OpenCodeEntryRow[]).reverse();
  const events: NormalizedSessionTelemetryEvent[] = [];
  const eventKeys: string[] = [];
  for (const row of rows) {
    const entry = safeParseObject(row.data);
    if (!row.id || !entry) continue;
    const sized = row.type === "assistant" ? openCodeContextEvent(row, entry) : null;
    const items = sized ? [...eventsFromOpenCodeEntry(row, entry), { key: `context:${row.id}:${row.time_updated ?? row.time_created ?? 0}`, events: [sized] }] : eventsFromOpenCodeEntry(row, entry);
    for (const item of items) {
      if (seenEventKeys.has(item.key)) continue;
      eventKeys.push(item.key);
      events.push(...item.events);
    }
  }
  return { events, eventKeys, firstUserPrompt: extractOpenCodeFirstUserPrompt(dbPath, sessionId) };
}

// ------------------------------------------------------- the final reply

function replyOf(text: string, turn: string | undefined): ReplyExtraction {
  if (!text.trim()) return { status: "no-reply" };
  return turn ? { status: "ready", text, turn } : { status: "ready", text };
}

/** What the user sees of an assistant step: its text, not reasoning or tools. */
function visibleOpenCodeText(items: readonly unknown[]): string {
  return items
    .map((value) => getObject(value))
    .filter((item): item is Record<string, unknown> => item !== null && getString(item.type) === "text" && item.synthetic !== true)
    .map(textFromOpenCodePart)
    .filter((text) => text.trim())
    .join("\n");
}

/** Entries that say where a 2.0 turn is; the rest (system notices, model switches) don't. */
const OPEN_CODE_TURN_ENTRIES = new Set(["user", "assistant", "idle"]);

/**
 * OpenCode 2.0: a turn ends with an `idle` entry. The reply is the text of
 * the turn's last assistant step that has any; a turn ending any way but
 * "succeeded" (interrupted, failed) has no reply to pass on. `rows` are one
 * session's entries in order.
 */
export function finalReplyFromOpenCodeEntries(rows: readonly OpenCodeEntryRow[]): ReplyExtraction {
  let end = rows.length - 1;
  while (end >= 0 && !OPEN_CODE_TURN_ENTRIES.has(rows[end]?.type ?? "")) end -= 1;
  if (end < 0) return { status: "no-reply" };
  const last = rows[end]!;
  if (last.type !== "idle") return { status: "mid-task" };
  if (getString(safeParseObject(last.data)?.outcome) !== "succeeded") return { status: "no-reply" };
  for (let index = end - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.type === "user") break;
    if (row.type !== "assistant") continue;
    const entry = safeParseObject(row.data);
    const text = visibleOpenCodeText(Array.isArray(entry?.content) ? entry.content : []);
    if (text.trim()) return replyOf(text, last.id);
  }
  return { status: "no-reply" };
}

/**
 * OpenCode 1.x: the last message decides. An assistant message that
 * finished with `stop` is the reply; one still going, or that stopped to
 * call tools, is mid-task. `messages` are in order, `parts` keyed by message.
 */
export function finalReplyFromOpenCodeMessages(
  messages: ReadonlyArray<{ id: string; data: Record<string, unknown> }>,
  parts: ReadonlyMap<string, readonly Record<string, unknown>[]>,
): ReplyExtraction {
  const last = messages.at(-1);
  if (!last) return { status: "no-reply" };
  if (getString(last.data.role) !== "assistant") return { status: "mid-task" };
  if (getObject(last.data.error)) return { status: "no-reply" };
  if (getString(last.data.finish) !== "stop") return { status: "mid-task" };
  return replyOf(visibleOpenCodeText(parts.get(last.id) ?? []), last.id);
}

/**
 * The reply an OpenCode session's last finished turn ended with, read from
 * its database (it keeps no transcript file). Null when the database can't
 * be read.
 */
export function readOpenCodeFinalReply(dbPath: string, sessionId: string): ReplyExtraction | null {
  return withOpenCodeDb(dbPath, (db) => {
    if (isOpenCodeV2(db)) {
      const rows = (db
        .prepare("SELECT id, type, seq, time_created, time_updated, data FROM session_message WHERE session_id = ? ORDER BY seq DESC LIMIT ?")
        .all(sessionId, OPEN_CODE_EVENT_LIMIT) as OpenCodeEntryRow[]).reverse();
      return finalReplyFromOpenCodeEntries(rows);
    }
    const messages = (db
      .prepare("SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created DESC, id DESC LIMIT 1")
      .all(sessionId) as OpenCodeMessageRow[])
      .map((row) => ({ id: row.id ?? "", data: safeParseObject(row.data) ?? {} }))
      .filter((row) => row.id);
    const last = messages[0];
    const parts = new Map<string, Record<string, unknown>[]>();
    if (last) {
      const rows = db
        .prepare("SELECT data FROM part WHERE message_id = ? ORDER BY time_created ASC, id ASC")
        .all(last.id) as OpenCodePartRow[];
      parts.set(last.id, rows.map((row) => safeParseObject(row.data)).filter((p): p is Record<string, unknown> => p !== null));
    }
    return finalReplyFromOpenCodeMessages(messages, parts);
  });
}

/**
 * Reads running background jobs/shells for an OpenCode terminal session from
 * its SQLite DB (T-108 Phase 3). Supports both v2 (`session_message` tool parts
 * and synthetic shell notifications) and v1 (`part` table with `status: running`).
 */
export function readOpenCodeActiveTerminalJobs(dbPath: string, sessionId: string): ActivityJob[] {
  if (!dbPath || !sessionId) return [];
  const found = withOpenCodeDb(dbPath, (db) => {
    const active = new Map<string, ActivityJob>();
    const labelOf = (tool: string, input: Record<string, unknown> | null): string => {
      const raw =
        (typeof input?.description === "string" && input.description) ||
        (typeof input?.command === "string" && input.command) ||
        tool;
      const line = raw.replace(/\s+/g, " ").trim();
      return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line || "a background command";
    };
    const classOf = (tool: string): ActivityJob["class"] =>
      tool === "task" || tool === "agent" || tool === "subagent" ? "finite" : "unknown";

    if (isOpenCodeV2(db)) {
      const rows = db
        .prepare("SELECT id, type, data FROM session_message WHERE session_id = ? ORDER BY seq DESC LIMIT 200")
        .all(sessionId) as Array<{ id?: string; type?: string; data?: string }>;
      const endedShells = new Set<string>();
      for (const row of rows) {
        const parsed = safeParseObject(row.data);
        if (!parsed) continue;
        if (row.type === "synthetic" && parsed.source === "shell") {
          const shellId = typeof parsed.shellId === "string" ? parsed.shellId : typeof parsed.id === "string" ? parsed.id : null;
          if (shellId && (parsed.status === "completed" || parsed.status === "failed" || parsed.status === "exited" || typeof parsed.exitCode === "number")) {
            endedShells.add(shellId);
          }
          continue;
        }
        const parts = Array.isArray(parsed.parts) ? parsed.parts : [parsed];
        for (const p of parts) {
          const part = getObject(p);
          if (!part || part.type !== "tool") continue;
          const tool = typeof part.tool === "string" ? part.tool.toLowerCase() : "";
          if (!["bash", "shell", "task", "agent", "subagent"].includes(tool)) continue;
          const state = getObject(part.state);
          const status = typeof state?.status === "string" ? state.status.toLowerCase() : "";
          const callId = (typeof part.callID === "string" && part.callID) || (typeof part.id === "string" && part.id) || row.id || "";
          if (status === "running" || status === "pending") {
            if (!callId || !endedShells.has(callId)) {
              const name = labelOf(tool, getObject(state?.input));
              active.set(callId || name, { name, class: classOf(tool) });
            }
          }
        }
      }
      return [...active.values()];
    }

    // v1 schema: `part` table
    const rows = db
      .prepare("SELECT id, data FROM part WHERE session_id = ? ORDER BY time_created DESC LIMIT 200")
      .all(sessionId) as Array<{ id?: string; data?: string }>;
    for (const row of rows) {
      const part = safeParseObject(row.data);
      if (!part || part.type !== "tool") continue;
      const tool = typeof part.tool === "string" ? part.tool.toLowerCase() : "";
      if (!["bash", "shell", "task", "agent", "subagent"].includes(tool)) continue;
      const state = getObject(part.state);
      const status = typeof state?.status === "string" ? state.status.toLowerCase() : "";
      if (status !== "running" && status !== "pending") continue;
      const name = labelOf(tool, getObject(state?.input));
      active.set(row.id || name, { name, class: classOf(tool) });
    }
    return [...active.values()];
  });
  return found ?? [];
}

export function resolveOpenCodeSessionFile(
  sessionId: string,
  cwd: string,
  homeDir = os.homedir(),
  xdgDataHomeOverride?: string,
): string | null {
  const dbPath = getOpenCodeDbPath(homeDir, xdgDataHomeOverride);
  return withOpenCodeDb(dbPath, (db) => {
    const row = db
      .prepare(
        `
        SELECT id, directory
        FROM ${sessionTable(db)}
        WHERE id = ?
        LIMIT 1
      `,
      )
      .get(sessionId) as OpenCodeSessionRow | undefined;
    if (!row?.id) return null;
    if (typeof row.directory === "string" && !directoriesMatch(row.directory, cwd)) return null;
    return dbPath;
  });
}

export function findBestOpenCodeSession(
  cwd: string,
  startedAt?: string,
  homeDir = os.homedir(),
  /**
   * Sessions other terminals already run. Without this, a second OpenCode
   * terminal in the same folder, before its first message, took the first
   * terminal's session: it is the one still being written to.
   */
  exclude: ReadonlySet<string> = new Set(),
  xdgDataHomeOverride?: string,
): OpenCodeFoundSession | null {
  const dbPath = getOpenCodeDbPath(homeDir, xdgDataHomeOverride);
  const startedMs = startedAt ? new Date(startedAt).getTime() : NaN;

  return withOpenCodeDb(dbPath, (db) => {
    // Query recent rows and match via canonicalPathKey so symlinked paths
    // (/tmp vs /private/tmp) or trailing slashes never miss an active session.
    const rows = (db
      .prepare(
        `
        SELECT id, directory, time_created, time_updated
        FROM ${sessionTable(db)}
        ORDER BY time_updated DESC
        LIMIT 200
      `,
      )
      .all() as OpenCodeSessionRow[])
      .filter((row) => directoriesMatch(row.directory, cwd));

    const candidates = rows
      .map((row) => {
        if (typeof row.id !== "string" || row.id.length === 0) return null;
        if (exclude.has(row.id)) return null;
        const createdMs =
          typeof row.time_created === "number" ? row.time_created : 0;
        const updatedMs =
          typeof row.time_updated === "number" ? row.time_updated : createdMs;
        const activityMs = Math.max(createdMs, updatedMs);
        if (Number.isFinite(startedMs) && activityMs < startedMs - 1_000) {
          return null;
        }
        const anchorMs =
          Number.isFinite(startedMs) && createdMs < startedMs
            ? activityMs
            : createdMs || activityMs;
        const distance = Number.isFinite(startedMs)
          ? Math.abs(anchorMs - startedMs)
          : 0;
        return { sessionId: row.id, anchorMs, activityMs, distance };
      })
      .filter(
        (candidate): candidate is {
          sessionId: string;
          anchorMs: number;
          activityMs: number;
          distance: number;
        } => candidate !== null,
      )
      .sort((left, right) => {
        if (left.distance !== right.distance) {
          return left.distance - right.distance;
        }
        if (left.activityMs !== right.activityMs) {
          return right.activityMs - left.activityMs;
        }
        return right.anchorMs - left.anchorMs;
      });

    const match = candidates[0];
    if (!match) return null;
    return {
      sessionId: match.sessionId,
      filePath: dbPath,
      confidence: Number.isFinite(startedMs) ? "medium" : "weak",
    };
  });
}

export function extractOpenCodeFirstUserPrompt(
  dbPath: string,
  sessionId: string,
): string | undefined {
  return (
    withOpenCodeDb(dbPath, (db) => {
      if (isOpenCodeV2(db)) {
        const entry = db
          .prepare("SELECT data FROM session_message WHERE session_id = ? AND type = 'user' ORDER BY seq ASC LIMIT 1")
          .get(sessionId) as { data?: string } | undefined;
        const text = getString(safeParseObject(entry?.data)?.text) ?? "";
        return text.trim() ? collapseAndTruncate(text, FIRST_PROMPT_MAX_LENGTH) : undefined;
      }
      const row = db
        .prepare(
          `
          SELECT part.data AS data
          FROM part
          JOIN message ON message.id = part.message_id
          WHERE part.session_id = ?
            AND json_extract(message.data, '$.role') = 'user'
            AND json_extract(part.data, '$.type') = 'text'
          ORDER BY part.time_created ASC, part.id ASC
          LIMIT 1
        `,
        )
        .get(sessionId) as { data?: string } | undefined;
      const part = safeParseObject(row?.data);
      const text = part ? textFromOpenCodePart(part) : "";
      return text ? collapseAndTruncate(text, FIRST_PROMPT_MAX_LENGTH) : undefined;
    }) ?? undefined
  );
}

export function readOpenCodeSessionTelemetry(
  input: {
    dbPath: string;
    sessionId: string;
    seenEventKeys: ReadonlySet<string>;
  },
): OpenCodeTelemetryRead {
  return (
    withOpenCodeDb(input.dbPath, (db) => {
      if (isOpenCodeV2(db)) {
        const read = readOpenCodeEntries(db, input.dbPath, input.sessionId, input.seenEventKeys);
        const title = readOpenCodeSessionTitleFrom(db, input.sessionId);
        return title ? { ...read, sessionTitle: title } : read;
      }
      const messages = db
        .prepare(
          `
          SELECT id, session_id, time_created, time_updated, data
          FROM message
          WHERE session_id = ?
          ORDER BY time_updated DESC, id DESC
          LIMIT ?
        `,
        )
        .all(input.sessionId, OPEN_CODE_EVENT_LIMIT) as OpenCodeMessageRow[];
      const parts = db
        .prepare(
          `
          SELECT
            part.id,
            part.message_id,
            part.session_id,
            part.time_created,
            part.time_updated,
            part.data,
            message.data AS message_data
          FROM part
          JOIN message ON message.id = part.message_id
          WHERE part.session_id = ?
          ORDER BY part.time_updated DESC, part.id DESC
          LIMIT ?
        `,
        )
        .all(input.sessionId, OPEN_CODE_EVENT_LIMIT) as OpenCodePartRow[];

      const items = [
        ...messages.map((row) => ({ kind: "message" as const, row })),
        ...parts.map((row) => ({ kind: "part" as const, row })),
      ].sort((left, right) => {
        const leftTime = left.row.time_updated ?? left.row.time_created ?? 0;
        const rightTime = right.row.time_updated ?? right.row.time_created ?? 0;
        if (leftTime !== rightTime) return leftTime - rightTime;
        if (left.kind !== right.kind) return left.kind === "part" ? -1 : 1;
        return String(left.row.id ?? "").localeCompare(String(right.row.id ?? ""));
      });

      const events: NormalizedSessionTelemetryEvent[] = [];
      const eventKeys: string[] = [];

      for (const item of items) {
        const row = item.row;
        const part = item.kind === "part" ? safeParseObject(row.data) : null;
        const partState = part ? getObject(part.state) : null;
        const key = [
          item.kind,
          row.id ?? "",
          row.time_updated ?? row.time_created ?? 0,
          getString(partState?.status) ?? "",
        ].join(":");
        if (!row.id || input.seenEventKeys.has(key)) continue;

        let nextEvents: NormalizedSessionTelemetryEvent[] = [];
        if (item.kind === "message") {
          const message = safeParseObject(row.data);
          if (message) {
            nextEvents = eventFromOpenCodeMessage(row, message);
            const sized = getString(message.role) === "assistant" ? openCodeContextEvent(row, message) : null;
            if (sized) nextEvents.push(sized);
          }
        } else {
          const message = safeParseObject(item.row.message_data);
          if (part) nextEvents = eventFromOpenCodePart(row, part, message);
        }

        eventKeys.push(key);
        events.push(...nextEvents);
      }

      const sessionTitle = readOpenCodeSessionTitleFrom(db, input.sessionId);
      return {
        events,
        eventKeys,
        firstUserPrompt: extractOpenCodeFirstUserPrompt(input.dbPath, input.sessionId),
        ...(sessionTitle ? { sessionTitle } : {}),
      };
    }) ?? { events: [], eventKeys: [] }
  );
}

/**
 * OpenCode's own name for a session, or null while it hasn't given one
 * (T-87). OpenCode names a session itself after its first message; until
 * then 1.x stores a placeholder ("New session - 2026-10-14T17:11:28.951Z",
 * "Child session - …") and 2.0 stores nothing.
 */
export function openCodeOwnTitle(title: unknown): string | null {
  if (typeof title !== "string") return null;
  const line = title.replace(/\s+/g, " ").trim();
  if (!line) return null;
  if (/^(?:New|Child) session - \d{4}-\d{2}-\d{2}T/.test(line)) return null;
  return line;
}

function readOpenCodeSessionTitleFrom(db: SqliteDatabase, sessionId: string): string | null {
  try {
    const row = db.prepare(`SELECT title FROM ${sessionTable(db)} WHERE id = ? LIMIT 1`).get(sessionId) as { title?: unknown } | undefined;
    return openCodeOwnTitle(row?.title);
  } catch {
    // A database without a title column: no title to show.
    return null;
  }
}

/** OpenCode's own title for a session, read from its database. */
export function readOpenCodeSessionTitle(dbPath: string, sessionId: string): string | null {
  return withOpenCodeDb(dbPath, (db) => readOpenCodeSessionTitleFrom(db, sessionId));
}

export function isOpenCodeProvider(
  provider: TelemetryProvider,
): provider is "opencode" {
  return provider === "opencode";
}

export function checkOpenCodeTurnComplete(
  dbPath: string,
  sessionId: string,
): boolean {
  const read = readOpenCodeSessionTelemetry({
    dbPath,
    sessionId,
    seenEventKeys: new Set(),
  });
  for (let index = read.events.length - 1; index >= 0; index -= 1) {
    const event = read.events[index];
    if (event?.turn_state === "turn_complete") return true;
    if (
      event?.turn_state === "in_turn" ||
      event?.turn_state === "thinking" ||
      event?.turn_state === "tool_running" ||
      event?.turn_state === "tool_pending"
    ) {
      return false;
    }
  }
  return false;
}

/**
 * One OpenCode session as JSON lines, oldest first: its messages and their
 * parts, each with its row data parsed. OpenCode keeps sessions in its
 * database rather than a file, so this is what a transcript copy holds.
 * Null when the database can't be read.
 */
export function exportOpenCodeSession(dbPath: string, sessionId: string): string[] | null {
  return withOpenCodeDb(dbPath, (db) => {
    if (isOpenCodeV2(db)) {
      const entries = db
        .prepare("SELECT id, type, seq, time_created, time_updated, data FROM session_message WHERE session_id = ? ORDER BY seq ASC")
        .all(sessionId) as Array<{ id: string; type: string; seq: number; time_created: number; time_updated: number; data: string }>;
      return entries.map(({ data, ...row }) => JSON.stringify({ ...row, data: safeParseObject(data) ?? data }));
    }
    const messages = db
      .prepare("SELECT id, time_created, time_updated, data FROM message WHERE session_id = ?")
      .all(sessionId) as Array<{ id: string; time_created: number; time_updated: number; data: string }>;
    const parts = db
      .prepare("SELECT id, message_id, time_created, time_updated, data FROM part WHERE session_id = ?")
      .all(sessionId) as Array<{ id: string; message_id: string; time_created: number; time_updated: number; data: string }>;
    const rows = [
      ...messages.map((row) => ({ type: "message", ...row })),
      ...parts.map((row) => ({ type: "part", ...row })),
    ].sort((a, b) => a.time_created - b.time_created || (a.type === b.type ? a.id.localeCompare(b.id) : a.type === "message" ? -1 : 1));
    return rows.map(({ data, ...row }) => JSON.stringify({ ...row, data: safeParseObject(data) ?? data }));
  });
}

// ------------------------------------------------------- history & replay

function extractOpenCodeToolPreview(
  toolName: string | undefined,
  state: Record<string, unknown> | null,
): { inputPreview: string; outputPreview: string; filePath?: string; isError: boolean } {
  const input = getObject(state?.input);
  let inputPreview = "";
  let filePath: string | undefined;
  if (input) {
    if (typeof input.command === "string") {
      inputPreview = `$ ${input.command.slice(0, 180)}`;
    } else if (typeof input.filePath === "string") {
      filePath = input.filePath;
      inputPreview = input.filePath;
    } else if (typeof input.file_path === "string") {
      filePath = input.file_path;
      inputPreview = input.file_path;
    } else if (typeof input.path === "string") {
      filePath = input.path;
      inputPreview = input.path;
    } else if (typeof input.pattern === "string") {
      inputPreview = input.pattern;
    } else {
      try {
        inputPreview = JSON.stringify(input).slice(0, 400);
      } catch {
        inputPreview = "";
      }
    }
  }
  const status = getString(state?.status);
  const rawOutput =
    typeof state?.output === "string"
      ? state.output
      : typeof state?.error === "string"
        ? state.error
        : "";
  const outputPreview = rawOutput.slice(0, REPLAY_TEXT_MAX_CHARS);
  const explicitError = status === "error";
  const isError = explicitError || (Boolean(outputPreview) && isFailedToolResult({ explicitError, text: outputPreview }));
  if (!filePath && toolName && input && typeof input.target === "string") {
    filePath = input.target;
  }
  return { inputPreview, outputPreview, filePath, isError };
}

function isEditToolName(toolName: string | undefined): boolean {
  if (!toolName) return false;
  const lower = toolName.toLowerCase();
  return lower === "edit" || lower === "write" || lower === "apply_patch" || lower === "multiedit";
}

function extractEntryTokens(entry: Record<string, unknown>): number {
  const tokens = getObject(entry.tokens);
  if (!tokens) return 0;
  const cache = getObject(tokens.cache);
  const nums = [tokens.input, tokens.output, tokens.reasoning, cache?.read, cache?.write];
  let sum = 0;
  for (const n of nums) {
    if (typeof n === "number" && Number.isFinite(n) && n > 0) sum += n;
  }
  return Math.round(sum);
}

/**
 * Loads a full replay timeline for one OpenCode session from `opencode.db`
 * (supporting both 2.0 `session_v2`/`session_message` and 1.x `session`/`message`/`part`).
 */
export function loadOpenCodeReplay(
  dbPath: string,
  sessionId: string,
): ReplayTimeline {
  const filePath = formatOpenCodeSessionRef(dbPath, sessionId);
  const fallback: ReplayTimeline = {
    sessionId,
    projectDir: "",
    filePath,
    events: [],
    editIndices: [],
    totalTokens: 0,
    startedAt: "",
    endedAt: "",
  };

  return (
    withOpenCodeDb(dbPath, (db) => {
      const table = sessionTable(db);
      const sessionRow = db
        .prepare(`SELECT id, directory, time_created, time_updated FROM ${table} WHERE id = ? LIMIT 1`)
        .get(sessionId) as OpenCodeSessionRow | undefined;
      if (!sessionRow?.id) return fallback;

      const projectDir = typeof sessionRow.directory === "string" ? sessionRow.directory : "";
      const events: TimelineEvent[] = [];
      const editIndices: Array<{ index: number; filePath: string }> = [];
      let totalTokens = 0;

      const push = (event: Omit<TimelineEvent, "index">): number => {
        const index = events.length;
        events.push({ index, ...event });
        return index;
      };

      if (isOpenCodeV2(db)) {
        const rows = db
          .prepare("SELECT id, type, seq, time_created, time_updated, data FROM session_message WHERE session_id = ? ORDER BY seq ASC")
          .all(sessionId) as OpenCodeEntryRow[];

        for (const row of rows) {
          const entry = safeParseObject(row.data);
          if (!entry) continue;
          const timestamp = toIso(row.time_updated ?? row.time_created) ?? new Date().toISOString();

          if (row.type === "user") {
            const text = (getString(entry.text) ?? "").trim();
            if (text) {
              push({
                timestamp,
                type: "user_prompt",
                textPreview: text.slice(0, REPLAY_TEXT_MAX_CHARS),
              });
            }
            continue;
          }

          if (row.type === "idle") {
            const outcome = getString(entry.outcome);
            if (outcome === "succeeded") {
              push({ timestamp, type: "turn_complete", textPreview: "" });
            } else if (outcome && outcome !== "interrupted") {
              push({ timestamp, type: "error", textPreview: outcome });
            }
            continue;
          }

          if (row.type !== "assistant") continue;

          const entryTokens = extractEntryTokens(entry);
          if (entryTokens > 0) totalTokens += entryTokens;

          const content = Array.isArray(entry.content) ? entry.content : [];
          for (const value of content) {
            const item = getObject(value);
            if (!item) continue;
            const kind = getString(item.type);
            if (kind === "reasoning") {
              const reasoning = textFromOpenCodePart(item).trim();
              if (reasoning) {
                push({
                  timestamp,
                  type: "thinking",
                  textPreview: reasoning.slice(0, REPLAY_TEXT_MAX_CHARS),
                });
              }
            } else if (kind === "text" && item.synthetic !== true) {
              const text = textFromOpenCodePart(item).trim();
              if (text) {
                push({
                  timestamp,
                  type: "assistant_text",
                  textPreview: text.slice(0, REPLAY_TEXT_MAX_CHARS),
                  ...(entryTokens > 0 ? { tokenDelta: entryTokens } : {}),
                });
              }
            } else if (kind === "tool") {
              const toolName = getString(item.name) ?? getString(item.tool) ?? "tool";
              const state = getObject(item.state);
              const status = getString(state?.status);
              const { inputPreview, outputPreview, filePath: toolFilePath, isError } =
                extractOpenCodeToolPreview(toolName, state);
              const useIdx = push({
                timestamp,
                type: "tool_use",
                toolName,
                ...(toolFilePath ? { filePath: toolFilePath } : {}),
                textPreview: inputPreview,
              });
              if (toolFilePath && isEditToolName(toolName)) {
                editIndices.push({ index: useIdx, filePath: toolFilePath });
              }
              if (status === "completed" || status === "error") {
                push({
                  timestamp,
                  type: "tool_result",
                  toolName,
                  ...(toolFilePath ? { filePath: toolFilePath } : {}),
                  textPreview: outputPreview,
                  ...(isError ? { isError: true as const } : {}),
                });
              }
            }
          }

          const error = getObject(entry.error);
          if (error) {
            push({
              timestamp,
              type: "error",
              textPreview: getString(error.message) ?? getString(error.name) ?? "Error",
            });
          }
        }
      } else {
        const messages = db
          .prepare("SELECT id, session_id, time_created, time_updated, data FROM message WHERE session_id = ? ORDER BY time_created ASC, id ASC")
          .all(sessionId) as OpenCodeMessageRow[];
        const allParts = db
          .prepare("SELECT id, message_id, session_id, time_created, time_updated, data FROM part WHERE session_id = ? ORDER BY time_created ASC, id ASC")
          .all(sessionId) as OpenCodePartRow[];
        const partsByMsg = new Map<string, OpenCodePartRow[]>();
        for (const p of allParts) {
          if (!p.message_id) continue;
          const list = partsByMsg.get(p.message_id) ?? [];
          list.push(p);
          partsByMsg.set(p.message_id, list);
        }

        for (const msgRow of messages) {
          if (!msgRow.id) continue;
          const msg = safeParseObject(msgRow.data) ?? {};
          const role = getString(msg.role);
          const msgTimestamp = toIso(msgRow.time_updated ?? msgRow.time_created) ?? new Date().toISOString();
          const msgTokens = role === "assistant" ? extractEntryTokens(msg) : 0;
          if (msgTokens > 0) totalTokens += msgTokens;

          const parts = partsByMsg.get(msgRow.id) ?? [];
          for (const partRow of parts) {
            const part = safeParseObject(partRow.data);
            if (!part) continue;
            const kind = getString(part.type);
            const ts = toIso(partRow.time_updated ?? partRow.time_created) ?? msgTimestamp;

            if (role === "user" && kind === "text" && part.synthetic !== true) {
              const text = textFromOpenCodePart(part).trim();
              if (text) {
                push({ timestamp: ts, type: "user_prompt", textPreview: text.slice(0, REPLAY_TEXT_MAX_CHARS) });
              }
            } else if (role === "assistant") {
              if (kind === "reasoning") {
                const text = textFromOpenCodePart(part).trim();
                if (text) push({ timestamp: ts, type: "thinking", textPreview: text.slice(0, REPLAY_TEXT_MAX_CHARS) });
              } else if (kind === "text" && part.synthetic !== true) {
                const text = textFromOpenCodePart(part).trim();
                if (text) {
                  push({
                    timestamp: ts,
                    type: "assistant_text",
                    textPreview: text.slice(0, REPLAY_TEXT_MAX_CHARS),
                    ...(msgTokens > 0 ? { tokenDelta: msgTokens } : {}),
                  });
                }
              } else if (kind === "tool") {
                const toolName = getString(part.tool) ?? getString(part.name) ?? "tool";
                const state = getObject(part.state);
                const status = getString(state?.status);
                const { inputPreview, outputPreview, filePath: toolFilePath, isError } =
                  extractOpenCodeToolPreview(toolName, state);
                const useIdx = push({
                  timestamp: ts,
                  type: "tool_use",
                  toolName,
                  ...(toolFilePath ? { filePath: toolFilePath } : {}),
                  textPreview: inputPreview,
                });
                if (toolFilePath && isEditToolName(toolName)) {
                  editIndices.push({ index: useIdx, filePath: toolFilePath });
                }
                if (status === "completed" || status === "error") {
                  push({
                    timestamp: ts,
                    type: "tool_result",
                    toolName,
                    ...(toolFilePath ? { filePath: toolFilePath } : {}),
                    textPreview: outputPreview,
                    ...(isError ? { isError: true as const } : {}),
                  });
                }
              }
            }
          }

          if (role === "assistant") {
            const error = getObject(msg.error);
            if (error) {
              push({
                timestamp: msgTimestamp,
                type: "error",
                textPreview: getString(error.message) ?? getString(error.name) ?? "Error",
              });
            } else if (getString(msg.finish) === "stop") {
              push({ timestamp: msgTimestamp, type: "turn_complete", textPreview: "" });
            }
          }
        }
      }

      const startedAt =
        events[0]?.timestamp ?? toIso(sessionRow.time_created) ?? "";
      const endedAt =
        events[events.length - 1]?.timestamp ?? toIso(sessionRow.time_updated ?? sessionRow.time_created) ?? startedAt;

      return {
        sessionId,
        projectDir,
        filePath,
        events,
        editIndices,
        totalTokens,
        startedAt,
        endedAt,
      };
    }) ?? fallback
  );
}

interface OpenCodeSummaryRow {
  id?: string;
  directory?: string;
  title?: string;
  time_created?: number;
  time_updated?: number;
  message_count?: number;
  first_user_data?: string | null;
}

function listOpenCodeSessionSummaries(
  dbPath: string,
  options: { projectDirs?: readonly string[]; sinceMs?: number; limit?: number },
): Array<{
  sessionId: string;
  projectDir: string;
  filePath: string;
  firstPrompt: string;
  startedAt: string;
  lastActivityAt: string;
  messageCount: number;
  updatedMs: number;
}> {
  return (
    withOpenCodeDb(dbPath, (db) => {
      const v2 = isOpenCodeV2(db);
      const limit = options.limit ?? 500;
      const sinceMs = options.sinceMs ?? 0;

      let rows: OpenCodeSummaryRow[];
      if (v2) {
        const hasTitle = Boolean(
          db.prepare("SELECT 1 FROM pragma_table_info('session_v2') WHERE name = 'title'").get(),
        );
        const titleExpr = hasTitle ? "s.title" : "NULL AS title";
        rows = db
          .prepare(
            `
            SELECT
              s.id,
              s.directory,
              ${titleExpr},
              s.time_created,
              s.time_updated,
              (SELECT COUNT(*) FROM session_message sm WHERE sm.session_id = s.id AND sm.type IN ('user', 'assistant')) AS message_count,
              (SELECT sm.data FROM session_message sm WHERE sm.session_id = s.id AND sm.type = 'user' ORDER BY sm.seq ASC LIMIT 1) AS first_user_data
            FROM session_v2 s
            WHERE COALESCE(s.time_updated, s.time_created, 0) >= ?
            ORDER BY COALESCE(s.time_updated, s.time_created, 0) DESC
            LIMIT ?
          `,
          )
          .all(sinceMs, limit) as OpenCodeSummaryRow[];
      } else {
        const hasTitle = Boolean(
          db.prepare("SELECT 1 FROM pragma_table_info('session') WHERE name = 'title'").get(),
        );
        const titleExpr = hasTitle ? "s.title" : "NULL AS title";
        rows = db
          .prepare(
            `
            SELECT
              s.id,
              s.directory,
              ${titleExpr},
              s.time_created,
              s.time_updated,
              (SELECT COUNT(*) FROM message m WHERE m.session_id = s.id) AS message_count,
              (
                SELECT p.data
                FROM part p
                JOIN message m ON m.id = p.message_id
                WHERE p.session_id = s.id
                  AND json_extract(m.data, '$.role') = 'user'
                  AND json_extract(p.data, '$.type') = 'text'
                ORDER BY p.time_created ASC, p.id ASC
                LIMIT 1
              ) AS first_user_data
            FROM session s
            WHERE COALESCE(s.time_updated, s.time_created, 0) >= ?
            ORDER BY COALESCE(s.time_updated, s.time_created, 0) DESC
            LIMIT ?
          `,
          )
          .all(sinceMs, limit) as OpenCodeSummaryRow[];
      }

      const projectKeyToRequested = new Map<string, string>();
      if (options.projectDirs) {
        for (const dir of options.projectDirs) {
          projectKeyToRequested.set(canonicalPathKey(dir), dir);
        }
      }

      const results: Array<{
        sessionId: string;
        projectDir: string;
        filePath: string;
        firstPrompt: string;
        startedAt: string;
        lastActivityAt: string;
        messageCount: number;
        updatedMs: number;
      }> = [];

      for (const row of rows) {
        if (typeof row.id !== "string" || !OPENCODE_SESSION_ID_RE.test(row.id)) continue;
        if (typeof row.directory !== "string" || !row.directory) continue;
        const messageCount = typeof row.message_count === "number" ? row.message_count : 0;
        if (messageCount === 0) continue;

        let matchedProjectDir = row.directory;
        if (options.projectDirs) {
          const canonical = canonicalPathKey(row.directory);
          const requested = projectKeyToRequested.get(canonical)
            ?? [...projectKeyToRequested].find(([key]) => canonical.startsWith(`${key}${path.sep}.worktrees${path.sep}`))?.[1];
          if (!requested) continue;
          // Return the caller's worktree path spelling so exact string matches
          // in the UI (resumeTargetFor, project filters) always succeed.
          matchedProjectDir = canonical === canonicalPathKey(requested) ? requested : row.directory;
        }

        const parsedUser = safeParseObject(row.first_user_data);
        const rawPrompt = parsedUser ? textFromOpenCodePart(parsedUser) : "";
        const ownTitle = openCodeOwnTitle(row.title);
        const firstPrompt = rawPrompt.trim()
          ? collapseAndTruncate(rawPrompt, HISTORY_PROMPT_MAX_LENGTH)
          : ownTitle ?? "";

        const createdMs = typeof row.time_created === "number" ? row.time_created : 0;
        const updatedMs = typeof row.time_updated === "number" ? row.time_updated : createdMs;
        results.push({
          sessionId: row.id,
          projectDir: matchedProjectDir,
          filePath: formatOpenCodeSessionRef(dbPath, row.id),
          firstPrompt,
          startedAt: toIso(createdMs) ?? new Date(0).toISOString(),
          lastActivityAt: toIso(updatedMs) ?? new Date(0).toISOString(),
          messageCount,
          updatedMs,
        });
      }

      return results;
    }) ?? []
  );
}

/** Lists non-empty OpenCode sessions belonging to any of `projectDirs`, newest first. */
export function listOpenCodeSessionsForProjects(
  projectDirs: readonly string[],
  homeDir = os.homedir(),
  xdgDataHomeOverride?: string,
): OpenCodeHistoryEntry[] {
  if (projectDirs.length === 0) return [];
  const dbPath = getOpenCodeDbPath(homeDir, xdgDataHomeOverride);
  return listOpenCodeSessionSummaries(dbPath, { projectDirs, limit: Number.MAX_SAFE_INTEGER }).map((entry) => ({
    sessionId: entry.sessionId,
    projectDir: entry.projectDir,
    filePath: entry.filePath,
    firstPrompt: entry.firstPrompt,
    startedAt: entry.startedAt,
    lastActivityAt: entry.lastActivityAt,
    estimatedMessageCount: entry.messageCount,
    fileSize: entry.messageCount * 500,
  }));
}

/** Lists recent OpenCode sessions (since `sinceMs`) as `SessionInfo` for `SessionScanner`. */
export function listRecentOpenCodeSessions(
  sinceMs: number,
  homeDir = os.homedir(),
  xdgDataHomeOverride?: string,
): SessionInfo[] {
  const now = Date.now();
  const dbPath = getOpenCodeDbPath(homeDir, xdgDataHomeOverride);
  return listOpenCodeSessionSummaries(dbPath, { sinceMs }).map((entry) => ({
    sessionId: entry.sessionId,
    projectDir: entry.projectDir,
    filePath: entry.filePath,
    isLive: now - entry.updatedMs < LIVE_THRESHOLD_MS,
    isManaged: false,
    status: "idle",
    startedAt: entry.startedAt,
    lastActivityAt: entry.lastActivityAt,
    messageCount: entry.messageCount,
    tokenTotal: 0,
  }));
}
