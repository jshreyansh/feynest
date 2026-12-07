import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { antigravityLogPath } from "../shared/agent-adapters";
import type { NormalizedSessionTelemetryEvent } from "../shared/telemetry.ts";
import { readAntigravityUserPrompts } from "./antigravity-transcript.ts";

/**
 * Which conversation an Antigravity CLI (`agy`) terminal is in, so a relaunch
 * can reopen it with `agy --conversation <id>` the way Claude and OpenCode
 * resume theirs.
 *
 * agy writes nothing Feynest can match on cwd and keeps no conversation file
 * open, but its log names the conversation ("Created conversation <id>",
 * "Resuming conversation <id>"). Its default log is named after the second it
 * started, so terminals restored together shared one file and a terminal was
 * handed another's conversation. The adapter therefore launches every agy
 * with a log of the terminal's own (`--log-file`), read here. Verified against
 * agy 1.2.12 and again on 1.5.25 ("Created conversation <id>").
 */

const CONVERSATION_ID = /conversation ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g;

/**
 * The conversation a log names last, or null before the first message. Last,
 * not first: a relaunch appends to the same log, and a conversation started
 * inside agy later is the one to resume.
 */
export function conversationIdFromLog(text: string): string | null {
  let last: string | null = null;
  for (const match of text.matchAll(CONVERSATION_ID)) last = match[1];
  return last;
}

export interface AntigravitySessionDeps {
  readFile: (file: string) => string | null;
  exists: (file: string) => boolean;
  homeDir: string;
}

const defaultDeps: AntigravitySessionDeps = {
  readFile: (file) => {
    try {
      return fs.readFileSync(file, "utf8");
    } catch {
      return null;
    }
  },
  exists: (file) => fs.existsSync(file),
  homeDir: os.homedir(),
};

export function findAntigravityConversation(
  terminalId: string,
  deps: AntigravitySessionDeps = defaultDeps,
): { sessionId: string; confidence: "strong" } | null {
  const text = deps.readFile(antigravityLogPath(deps.homeDir, terminalId));
  const id = text ? conversationIdFromLog(text) : null;
  // Only an id agy actually saved can be resumed.
  const saved = id
    ? deps.exists(path.join(deps.homeDir, ".gemini", "antigravity-cli", "conversations", `${id}.db`))
    : false;
  return id && saved ? { sessionId: id, confidence: "strong" } : null;
}

/**
 * agy's index of its conversations: one row each, with the conversation's
 * status (CASCADE_RUN_STATUS_RUNNING while a turn runs, _IDLE after) and the
 * title agy gives it a second or two into its first turn. A WAL database it
 * updates live. Verified against agy 1.5.25 (T-91).
 */
export function antigravitySummariesDbPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".gemini", "antigravity-cli", "conversation_summaries.db");
}

export interface AntigravitySummaryRow {
  status?: unknown;
  title?: unknown;
  preview?: unknown;
  step_count?: unknown;
  not_fully_idle?: unknown;
  last_modified_time?: unknown;
  last_user_input_time?: unknown;
}

export interface AntigravityTelemetryRead {
  events: NormalizedSessionTelemetryEvent[];
  eventKeys: string[];
  /** The row's status, for the next read's `previousStatus`; absent with no row. */
  status?: string;
  firstUserPrompt?: string;
  /** agy's own title for the conversation, once it has given one (T-87 rules). */
  sessionTitle?: string;
}

const FIRST_PROMPT_MAX_LENGTH = 100;
const RUNNING = "CASCADE_RUN_STATUS_RUNNING";
const IDLE = "CASCADE_RUN_STATUS_IDLE";

/** agy's "2026-12-07 10:25:21.38236+00:00" as an ISO time, or undefined. */
export function antigravityTime(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/.exec(value.trim());
  if (!match) return undefined;
  const fraction = (match[3] ?? "").padEnd(3, "0").slice(0, 3);
  const ms = Date.parse(`${match[1]}T${match[2]}.${fraction}${match[4] ?? "Z"}`);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function oneLine(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const line = value.replace(/\s+/g, " ").trim();
  return line || undefined;
}

/**
 * What a conversation's summary row says has happened since the last read.
 *
 * A turn starts when the row turns RUNNING. agy 1.5.25 writes only the
 * status then: the prompt's time and the step count follow at its next
 * step, or at the end of the turn. So the start is the change of status
 * from the last read (`previousStatus`), timed when it is seen (`now`); keyed
 * by the prompt time, a turn reused the last turn's key and was never seen
 * (T-92). Each new step while running is progress, and IDLE (fully idle,
 * with steps) ends the turn, keyed by its own prompt time. A turn that ran
 * between two reads shows up only as its end, which is the state it is in.
 */
export function antigravityTelemetryFromSummary(
  row: AntigravitySummaryRow | null | undefined,
  seenEventKeys: ReadonlySet<string>,
  previousStatus: string | null = null,
  now: () => string = () => new Date().toISOString(),
): AntigravityTelemetryRead {
  if (!row) return { events: [], eventKeys: [] };
  const status = typeof row.status === "string" ? row.status : "";
  const events: NormalizedSessionTelemetryEvent[] = [];
  const eventKeys: string[] = [];
  const add = (key: string, event: NormalizedSessionTelemetryEvent) => {
    if (seenEventKeys.has(key) || eventKeys.includes(key)) return;
    eventKeys.push(key);
    events.push(event);
  };
  const turn = typeof row.last_user_input_time === "string" ? row.last_user_input_time : "";
  const steps = typeof row.step_count === "number" ? row.step_count : Number(row.step_count) || 0;
  const promptAt = antigravityTime(row.last_user_input_time);
  const changedAt = antigravityTime(row.last_modified_time) ?? promptAt;
  if (status === RUNNING) {
    const stepKey = `turn:${turn}:step:${steps}`;
    if (previousStatus !== RUNNING) {
      const at = now();
      add(`turn:start:${at}`, {
        at,
        event_type: "user_message",
        role: "user",
        turn_state: "in_turn",
        meaningful_progress: false,
      });
      // The steps (and time) the row still holds are the last turn's.
      if (steps > 0 && previousStatus !== null && !seenEventKeys.has(stepKey)) eventKeys.push(stepKey);
    }
    if (steps > 0) {
      add(stepKey, {
        at: changedAt,
        event_type: "assistant_step",
        role: "assistant",
        turn_state: "in_turn",
        meaningful_progress: true,
      });
    }
  } else if (status === IDLE && steps > 0 && !Number(row.not_fully_idle)) {
    add(`turn:${turn}:end`, {
      at: changedAt,
      event_type: "turn_complete",
      role: "assistant",
      turn_state: "turn_complete",
      meaningful_progress: true,
    });
  }
  const title = oneLine(row.title);
  const prompt = oneLine(row.preview);
  return {
    events,
    eventKeys,
    status,
    ...(title ? { sessionTitle: title } : {}),
    ...(prompt
      ? {
          firstUserPrompt:
            prompt.length > FIRST_PROMPT_MAX_LENGTH ? `${prompt.slice(0, FIRST_PROMPT_MAX_LENGTH - 1)}…` : prompt,
        }
      : {}),
  };
}

interface SqliteDatabase {
  prepare(sql: string): { get(...params: unknown[]): unknown };
  close(): void;
}
type DatabaseSyncCtor = new (file: string, options?: { readonly?: boolean }) => SqliteDatabase;
const require = createRequire(import.meta.url);
let databaseSync: DatabaseSyncCtor | null | undefined;

/** A conversation's row in agy's summaries database, or null if it has none (yet). */
export function readAntigravitySummary(dbPath: string, conversationId: string): AntigravitySummaryRow | null {
  if (databaseSync === undefined) {
    try {
      const mod = require("node:sqlite") as { DatabaseSync?: DatabaseSyncCtor };
      databaseSync = typeof mod.DatabaseSync === "function" ? mod.DatabaseSync : null;
    } catch {
      databaseSync = null;
    }
  }
  if (!databaseSync || !fs.existsSync(dbPath)) return null;
  let db: SqliteDatabase | null = null;
  try {
    db = new databaseSync(dbPath, { readonly: true });
    const row = db
      .prepare(
        `SELECT status, title, preview, step_count, not_fully_idle, last_modified_time, last_user_input_time
         FROM conversation_summaries WHERE conversation_id = ? LIMIT 1`,
      )
      .get(conversationId) as AntigravitySummaryRow | undefined;
    return row ?? null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export function readAntigravitySessionTelemetry(input: {
  dbPath: string;
  sessionId: string;
  seenEventKeys: ReadonlySet<string>;
  previousStatus?: string | null;
  now?: () => string;
}): AntigravityTelemetryRead {
  const summary = antigravityTelemetryFromSummary(
    readAntigravitySummary(input.dbPath, input.sessionId),
    input.seenEventKeys,
    input.previousStatus ?? null,
    input.now,
  );
  // agy has no prompt hook: read unseen typed prompts from its step log so the
  // record gets the words and runs keep this session's transcript. Leave
  // turn_state unset so a step log flushed after IDLE cannot reopen a turn.
  const promptEvents: NormalizedSessionTelemetryEvent[] = [];
  const promptKeys: string[] = [];
  for (const prompt of readAntigravityUserPrompts(input.dbPath, input.sessionId)) {
    const key = `prompt:${prompt.step}`;
    if (input.seenEventKeys.has(key) || promptKeys.includes(key)) continue;
    promptKeys.push(key);
    promptEvents.push({
      at: prompt.at,
      event_type: "user_message",
      role: "user",
      meaningful_progress: false,
      prompt_text: prompt.text,
    });
  }
  if (!promptEvents.length) return summary;
  return {
    ...summary,
    events: [...promptEvents, ...summary.events],
    eventKeys: [...promptKeys, ...summary.eventKeys],
  };
}

/** Whether a conversation's last turn has finished: fully idle, with steps. */
export function checkAntigravityTurnComplete(dbPath: string, conversationId: string): boolean {
  const row = readAntigravitySummary(dbPath, conversationId);
  const steps = Number(row?.step_count) || 0;
  return row?.status === IDLE && steps > 0 && !Number(row?.not_fully_idle);
}
