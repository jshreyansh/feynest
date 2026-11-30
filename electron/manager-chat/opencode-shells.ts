import fs from "node:fs";
import { createRequire } from "node:module";
import type { ChatJobPatch } from "../../shared/chat-jobs";
import { acpShellEnded } from "../../shared/chat-stream-acp";
import { getOpenCodeDbPath } from "../opencode-session";

/**
 * When OpenCode's own background shells end (T-3). OpenCode 2.1.4 tells
 * only its model, with a `synthetic` session message, and sends the ACP
 * client nothing, so this reads that message from OpenCode's database,
 * read-only, as electron/opencode-session.ts already does for history.
 * The driver asks only while one of its shells runs. A failed read throws,
 * for the driver to log; it asks again on its next check.
 */

interface Statement {
  all(...params: unknown[]): unknown;
}
interface Database {
  prepare(sql: string): Statement;
  close(): void;
}
type DatabaseCtor = new (file: string, options?: { readonly?: boolean }) => Database;

const require = createRequire(import.meta.url);
let ctor: DatabaseCtor | null | undefined;

function databaseCtor(): DatabaseCtor | null {
  if (ctor !== undefined) return ctor;
  try {
    const mod = require("node:sqlite") as { DatabaseSync?: DatabaseCtor };
    ctor = typeof mod.DatabaseSync === "function" ? mod.DatabaseSync : null;
  } catch {
    ctor = null;
  }
  return ctor;
}

/**
 * The ends of the given shells written since `sinceMs`. A subagent's
 * shell ends in its own session, so this goes by shell id, not session.
 */
export function readOpenCodeShellEnds(shellIds: readonly string[], sinceMs: number, dbPath = getOpenCodeDbPath()): ChatJobPatch[] {
  const wanted = new Set(shellIds);
  const Database = databaseCtor();
  if (wanted.size === 0 || !Database || !fs.existsSync(dbPath)) return [];
  let db: Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
    const rows = db
      .prepare("SELECT data FROM session_message WHERE time_created >= ? AND type = 'synthetic' AND data LIKE '%\"source\":\"shell\"%' ORDER BY time_created")
      .all(Math.floor(sinceMs)) as Array<{ data?: unknown }>;
    const ends = new Map<string, ChatJobPatch>();
    for (const row of rows) {
      const end = acpShellEnded(row.data);
      if (end && wanted.has(end.id)) ends.set(end.id, end);
    }
    return [...ends.values()];
  } finally {
    db?.close();
  }
}
