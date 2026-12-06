import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  CONTEXT_LARGE,
  CONTEXT_VERY_LARGE,
  claudeContextTokens,
  codexContextTokens,
  contextSizeLevel,
  draftAfterInput,
  formatContextTokens,
  terminalCompactBlocker,
} from "../shared/context-size.ts";
import { MANAGER_CONTEXT_POLICY, DEFAULT_CONTEXT_POLICY, contextPolicy } from "../shared/chat-context.ts";
import { parseSessionTelemetryLine } from "../electron/session-watcher.ts";
import { TelemetryService } from "../electron/telemetry-service.ts";
import { readOpenCodeSessionTelemetry } from "../electron/opencode-session.ts";
import { cliRunsUnder } from "../electron/process-detector.ts";
import { summarizeSessionUsage, type UsageRecord } from "../electron/usage-collector.ts";

test("size levels: quiet from 200k, stronger from 400k, unknown is never a level", () => {
  assert.equal(CONTEXT_LARGE, 200_000);
  assert.equal(CONTEXT_VERY_LARGE, 400_000);
  assert.equal(contextSizeLevel(199_999), "normal");
  assert.equal(contextSizeLevel(200_000), "large");
  assert.equal(contextSizeLevel(399_999), "large");
  assert.equal(contextSizeLevel(400_000), "very_large");
  for (const unknown of [null, undefined, Number.NaN, Infinity, -1]) assert.equal(contextSizeLevel(unknown as number | null), null);
  assert.equal(formatContextTokens(212_400), "212k");
  assert.equal(formatContextTokens(966_000), "966k");
  assert.equal(formatContextTokens(1_240_000), "1.2M");
});

test("manager chats default to 150k, a valid policy; others keep 300k", () => {
  assert.deepEqual(MANAGER_CONTEXT_POLICY, { mode: "auto", threshold: 150_000 });
  assert.deepEqual(DEFAULT_CONTEXT_POLICY, { mode: "auto", threshold: 300_000 });
  assert.deepEqual(contextPolicy(MANAGER_CONTEXT_POLICY), MANAGER_CONTEXT_POLICY);
});

test("Claude's size is input plus cache reads and writes; anything missing is unknown", () => {
  assert.equal(claudeContextTokens({ input_tokens: 3, cache_read_input_tokens: 410_000, cache_creation_input_tokens: 2_000, output_tokens: 9 }), 412_003);
  assert.equal(claudeContextTokens({ input_tokens: 3, output_tokens: 9 }), null);
  assert.equal(claudeContextTokens(null), null);
  assert.equal(codexContextTokens({ last_token_usage: { input_tokens: 250_000, cached_input_tokens: 240_000 } }), 250_000);
  assert.equal(codexContextTokens({ total_token_usage: { input_tokens: 9_000_000 } }), null, "a running total is not the context");
  assert.equal(codexContextTokens({ last_token_usage: { input_tokens: 0 } }), null, "zeros after compaction are unknown, not 0");
  assert.equal(claudeContextTokens({ input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }), null);
});

test("session lines: Claude's last main-thread call, Codex's last token_count, and compaction clears it", () => {
  const claude = (extra: Record<string, unknown>) => JSON.stringify({
    type: "assistant", timestamp: "2026-11-30T10:00:00.000Z",
    message: { content: [{ type: "text", text: "ok" }], usage: { input_tokens: 5, cache_read_input_tokens: 300_000, cache_creation_input_tokens: 1_000, output_tokens: 1 } },
    ...extra,
  });
  const size = (line: string, type: "claude" | "codex") => parseSessionTelemetryLine(line, type).filter((e) => e.context_tokens !== undefined).map((e) => e.context_tokens);
  assert.deepEqual(size(claude({}), "claude"), [301_005]);
  assert.deepEqual(size(claude({ isSidechain: true }), "claude"), [], "a subagent's context isn't the session's");
  assert.deepEqual(size(JSON.stringify({ type: "system", subtype: "compact_boundary" }), "claude"), [null]);
  const tokenCount = JSON.stringify({ type: "event_msg", timestamp: "2026-11-30T10:00:00.000Z", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 420_000 }, total_token_usage: { input_tokens: 9_000_000 } } } });
  assert.deepEqual(size(tokenCount, "codex"), [420_000]);
  assert.deepEqual(size(JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: null } }), "codex"), []);
  assert.deepEqual(size(JSON.stringify({ type: "event_msg", payload: { type: "context_compacted" } }), "codex"), [null]);
});

test("telemetry keeps the reading on the terminal's snapshot, tells the renderer, and forgets it after compaction", () => {
  const changes: Array<number | undefined> = [];
  const service = new TelemetryService({ processPollIntervalMs: 0, onSnapshotChanged: (_id, s) => changes.push(s.context_tokens) } as ConstructorParameters<typeof TelemetryService>[0]);
  service.registerTerminal({ terminalId: "t", worktreePath: "/tmp/p", provider: "claude" });
  assert.equal(service.getTerminalSnapshot("t")?.context_tokens, undefined);
  service.recordSessionTelemetry("t", [{ at: "2026-11-30T10:00:00.000Z", event_type: "context_size", context_tokens: 412_000 }]);
  assert.equal(service.getTerminalSnapshot("t")?.context_tokens, 412_000);
  assert.equal(service.getTerminalSnapshot("t")?.context_tokens_at, "2026-11-30T10:00:00.000Z");
  assert.equal(changes.at(-1), 412_000);
  service.recordSessionTelemetry("t", [{ event_type: "compacted", context_tokens: null }]);
  assert.equal(service.getTerminalSnapshot("t")?.context_tokens, undefined);
  assert.equal(changes.at(-1), undefined);
});

test("Compact now in a terminal: only Claude/Codex, only between turns, never over unsent typing", () => {
  const idle = { provider: "claude", session_attached: true, turn_state: "turn_complete", active_tool_calls: 0 };
  assert.equal(terminalCompactBlocker(idle, false, true), null);
  assert.equal(terminalCompactBlocker({ ...idle, provider: "codex", turn_state: "turn_aborted" }, false, true), null);
  assert.equal(terminalCompactBlocker(idle, false, false), "not_running", "the agent exited: it may be a shell now");
  assert.equal(terminalCompactBlocker({ ...idle, provider: "opencode" }, false, true), "unsupported");
  assert.equal(terminalCompactBlocker({ ...idle, session_attached: false }, false, true), "not_attached");
  for (const busy of ["thinking", "in_turn", "tool_running", "tool_pending", "awaiting_input", "unknown"]) {
    assert.equal(terminalCompactBlocker({ ...idle, turn_state: busy }, false, true), "busy", busy);
  }
  assert.equal(terminalCompactBlocker({ ...idle, active_tool_calls: 1 }, false, true), "busy");
  assert.equal(terminalCompactBlocker(idle, true, true), "draft");

  assert.equal(draftAfterInput(false, "fix the"), true);
  assert.equal(draftAfterInput(true, "\r"), false, "sent");
  assert.equal(draftAfterInput(true, "\x15"), false, "Ctrl+U cleared it");
  assert.equal(draftAfterInput(true, "\x03"), false, "Ctrl+C cleared it");
  assert.equal(draftAfterInput(false, "\x1b[I\x1b[O"), false, "focus reports aren't typing");
  assert.equal(draftAfterInput(false, "\x1b[A\x1b[B"), false, "arrow keys aren't typing");
  assert.equal(draftAfterInput(false, "\x1b]11;rgb:0000/0000/0000\x07"), false, "terminal replies aren't typing");
  assert.equal(draftAfterInput(false, "\x1b[200~pasted\x1b[201~"), true, "a paste is a draft");
  assert.equal(draftAfterInput(true, "\x1b[I"), true, "focus doesn't clear one");
});

test("telemetry tracks unsent typing per terminal for the compact gate", () => {
  const service = new TelemetryService({ processPollIntervalMs: 0 });
  service.registerTerminal({ terminalId: "t", worktreePath: "/tmp/p", provider: "codex" });
  service.recordSessionAttached({ terminalId: "t", provider: "codex", sessionId: "s", confidence: "strong" });
  service.recordSessionTelemetry("t", [{ at: "2026-11-30T10:00:00.000Z", event_type: "turn_complete", turn_state: "turn_complete" }]);
  assert.equal(service.terminalCompactBlocker("t", true), null);
  service.recordPtyInput("t", "half a thought");
  assert.equal(service.terminalCompactBlocker("t", true), "draft");
  service.recordPtyInput("t", "\x15");
  assert.equal(service.terminalCompactBlocker("t", true), null);
  service.recordSessionTelemetry("t", [{ at: "2026-11-30T10:05:00.000Z", event_type: "user_message", role: "user", turn_state: "in_turn" }]);
  assert.equal(service.terminalCompactBlocker("t", true), "busy");
  assert.equal(service.terminalCompactBlocker("nobody", true), "not_attached");
});

test("a /compact Feynest typed counts as running until its boundary arrives, or five minutes pass", () => {
  let now = Date.parse("2026-11-30T10:00:00.000Z");
  const service = new TelemetryService({ processPollIntervalMs: 0, now: () => now } as ConstructorParameters<typeof TelemetryService>[0]);
  service.registerTerminal({ terminalId: "t", worktreePath: "/tmp/p", provider: "claude" });
  service.recordSessionAttached({ terminalId: "t", provider: "claude", sessionId: "s", confidence: "strong" });
  service.recordSessionTelemetry("t", [{ at: "2026-11-30T09:59:00.000Z", event_type: "turn_complete", turn_state: "turn_complete" }]);
  assert.equal(service.terminalCompactBlocker("t", true), null);
  service.noteCompactRequested("t");
  assert.equal(service.terminalCompactBlocker("t", true), "busy");
  service.recordSessionTelemetry("t", [{ event_type: "context_size", context_tokens: null }]);
  assert.equal(service.terminalCompactBlocker("t", true), null, "the boundary ends it");
  service.noteCompactRequested("t");
  now += 5 * 60_000;
  assert.equal(service.terminalCompactBlocker("t", true), null, "a compaction that never reported doesn't block forever");
});

test("OpenCode: a finished step's tokens give the size; an unfinished one gives none", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-ctx-oc-"));
  const dbPath = path.join(home, "opencode.db");
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    `);
    const add = db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)");
    add.run("a1", "ses", "assistant", 1, 1_000, 1_000, JSON.stringify({ finish: "stop", time: { created: 1, completed: 2 }, content: [], tokens: { input: 984, output: 3, reasoning: 0, cache: { read: 250_000, write: 16 } } }));
    add.run("a2", "ses", "assistant", 2, 2_000, 2_000, JSON.stringify({ time: { created: 3 }, content: [], tokens: { input: 0, output: 0, cache: { read: 0, write: 0 } } }));
    const read = readOpenCodeSessionTelemetry({ dbPath, sessionId: "ses", seenEventKeys: new Set() });
    assert.deepEqual(read.events.filter((e) => e.event_type === "context_size").map((e) => e.context_tokens), [251_000]);
  } finally {
    db.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("usage per session: all input read, the cached part, and the largest single context", () => {
  const record = (ts: string, input: number, cacheRead: number, cacheCreate5m = 0): UsageRecord => ({ ts, msgId: ts, model: "claude-opus-5-5", input, output: 1, cacheRead, cacheCreate5m, cacheCreate1h: 0, projectPath: "/Users/x/feynest" });
  const s = summarizeSessionUsage("abc", "claude", [record("2026-11-30T09:00:00Z", 10, 100_000, 5_000), record("2026-11-30T10:00:00Z", 20, 300_000)]);
  assert.deepEqual(s, { id: "abc", provider: "claude", projectPath: "/Users/x/feynest", input: 405_030, cached: 400_000, calls: 2, largestContext: 300_020, lastAt: "2026-11-30T10:00:00Z" });
  assert.equal(summarizeSessionUsage("none", "codex", []), null);
});

test("the agent counts as running as the terminal's own process or under its shell, and not after it exits", () => {
  const ps = ["  PID  PPID ARGS", "  100     1 /Users/me/.local/bin/claude --mcp-config x.json", "  200     1 -zsh", "  201   200 /opt/homebrew/bin/codex resume abc", "  300     1 -zsh"].join("\n");
  assert.equal(cliRunsUnder(ps, 100, "claude"), true, "launched directly");
  assert.equal(cliRunsUnder(ps, 200, "codex"), true, "started from a shell");
  assert.equal(cliRunsUnder(ps, 300, "claude"), false, "a bare shell");
  assert.equal(cliRunsUnder(ps, 200, "claude"), false, "a different agent");
  assert.equal(cliRunsUnder("", 100, "claude"), false, "unreadable is no");
});
