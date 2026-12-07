import test from "node:test";
import assert from "node:assert/strict";

import {
  conversationIdFromLog,
  findAntigravityConversation,
  type AntigravitySessionDeps,
} from "../electron/antigravity-session.ts";
import { antigravityLogPath } from "../shared/agent-adapters.ts";

const HOME = "/Users/me";
const CONVERSATIONS = `${HOME}/.gemini/antigravity-cli/conversations`;
const ID_A = "1939909e-0693-46c4-acd6-6fed30f695ce";
const ID_B = "2522080a-3456-4a41-8841-7511621f60d4";

// Lines as agy 1.2.12 writes them.
const LOG_WITH_A = [
  "I0927 11:55:10.636280       8 server.go:1584] Starting language server process with pid 33979",
  `I0927 11:55:14.462951     978 server.go:1239] Created conversation ${ID_A}`,
  `I0927 11:55:14.463068     978 server.go:3166] GetConversationDetail: found conversation ${ID_A} (active=true)`,
].join("\n");

function deps(files: Record<string, string>, overrides: Partial<AntigravitySessionDeps> = {}): AntigravitySessionDeps {
  return {
    homeDir: HOME,
    readFile: (file) => files[file] ?? null,
    exists: (file) => file.startsWith(CONVERSATIONS),
    ...overrides,
  };
}

test("each terminal's agy logs to a file of its own, named by the terminal", () => {
  assert.equal(
    antigravityLogPath(HOME, "1790489784638-1"),
    `${HOME}/.gemini/antigravity-cli/log/feynest-1790489784638-1.log`,
  );
  assert.equal(antigravityLogPath(HOME, "../x y"), `${HOME}/.gemini/antigravity-cli/log/feynest-___x_y.log`);
});

test("a log names its conversation; before the first message it names none", () => {
  assert.equal(conversationIdFromLog(LOG_WITH_A), ID_A);
  assert.equal(
    conversationIdFromLog("I0927 manager.go:932] Full redraw completed (rerenderAll) for conversation  (epoch 0, items 1)"),
    null,
  );
});

test("a log that moved to a newer conversation reports the newer one", () => {
  assert.equal(conversationIdFromLog(`${LOG_WITH_A}\nI0927 common.go:401] Resuming conversation ${ID_B}`), ID_B);
});

// Two terminals restored in the same second used to share agy's default log
// and were both handed the first one's conversation.
test("two terminals read two logs and get their own conversations", () => {
  const files = {
    [antigravityLogPath(HOME, "t-1")]: LOG_WITH_A,
    [antigravityLogPath(HOME, "t-2")]: `Created conversation ${ID_B}`,
  };
  assert.equal(findAntigravityConversation("t-1", deps(files))?.sessionId, ID_A);
  assert.equal(findAntigravityConversation("t-2", deps(files))?.sessionId, ID_B);
  assert.equal(findAntigravityConversation("t-3", deps(files)), null);
});

test("no conversation yet, or one agy never saved, is not a session to resume", () => {
  const log = antigravityLogPath(HOME, "t-1");
  assert.equal(findAntigravityConversation("t-1", deps({ [log]: "no conversation yet" })), null);
  assert.equal(findAntigravityConversation("t-1", deps({ [log]: LOG_WITH_A }, { exists: () => false })), null);
});

// ── Live status and title from agy's summaries database (T-91) ─────────────
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  antigravitySummariesDbPath,
  antigravityTelemetryFromSummary,
  antigravityTime,
  checkAntigravityTurnComplete,
  readAntigravitySessionTelemetry,
} from "../electron/antigravity-session.ts";
import { TelemetryService } from "../electron/telemetry-service.ts";
import { resolveSessionFile } from "../electron/session-watcher.ts";

const PROMPT_AT = "2026-12-07 10:24:06.703249+00:00";
// A row as agy 1.5.25 writes it, sampled during one interactive turn.
const ROW_RUNNING = {
  status: "CASCADE_RUN_STATUS_RUNNING",
  title: "",
  preview: "count from 1 to 8",
  step_count: 0,
  not_fully_idle: 1,
  last_modified_time: "2026-12-07 10:24:07.5+00:00",
  last_user_input_time: PROMPT_AT,
};
const ROW_TITLED = { ...ROW_RUNNING, title: "Counting From 1 To 8", step_count: 1, last_modified_time: "2026-12-07 10:24:09.1+00:00" };
const ROW_IDLE = { ...ROW_TITLED, status: "CASCADE_RUN_STATUS_IDLE", step_count: 2, not_fully_idle: 0, last_modified_time: "2026-12-07 10:24:10.409942+00:00" };

test("antigravityTime reads agy's timestamps", () => {
  assert.equal(antigravityTime("2026-12-07 10:24:10.409942+00:00"), "2026-12-07T10:24:10.409Z");
  assert.equal(antigravityTime("2026-12-07 10:24:10+00:00"), "2026-12-07T10:24:10.000Z");
  assert.equal(antigravityTime(""), undefined);
  assert.equal(antigravityTime(42), undefined);
});

test("a running agy conversation starts a turn once, then each new step is progress", () => {
  const seen = new Set<string>();
  let status: string | null = null;
  const read = (row: Record<string, unknown>, at = "2026-12-07T10:24:07.000Z") => {
    const r = antigravityTelemetryFromSummary(row, seen, status, () => at);
    r.eventKeys.forEach((k) => seen.add(k));
    status = r.status ?? null;
    return r;
  };
  const first = read(ROW_RUNNING);
  assert.deepEqual(first.events.map((e) => [e.event_type, e.turn_state, e.at]), [["user_message", "in_turn", "2026-12-07T10:24:07.000Z"]]);
  assert.equal(first.sessionTitle, undefined, "no title before agy gives one");
  assert.equal(first.firstUserPrompt, "count from 1 to 8");

  assert.deepEqual(read(ROW_RUNNING).events, [], "the same row says nothing new");

  const titled = read(ROW_TITLED);
  assert.deepEqual(titled.events.map((e) => [e.event_type, e.meaningful_progress]), [["assistant_step", true]]);
  assert.equal(titled.sessionTitle, "Counting From 1 To 8");

  const done = read(ROW_IDLE);
  assert.deepEqual(done.events.map((e) => [e.event_type, e.turn_state, e.at]), [["turn_complete", "turn_complete", "2026-12-07T10:24:10.409Z"]]);
  assert.deepEqual(read(ROW_IDLE).events, []);
});

// Sampled from agy 1.5.25 every half second during "Run the shell command
// sleep 6, then reply: done" (T-92): while the turn ran, only the status and
// not_fully_idle changed; the prompt time, steps and modified time stayed the
// last turn's until the turn ended.
const LAST_TURN_DONE = {
  ...ROW_IDLE,
  step_count: 18,
  last_modified_time: "2026-12-07 11:19:51.329448+00:00",
  last_user_input_time: "2026-12-07 11:19:29.888274+00:00",
};
const NEXT_TURN_RUNNING = { ...LAST_TURN_DONE, status: "CASCADE_RUN_STATUS_RUNNING", not_fully_idle: 1 };
const NEXT_TURN_DONE = {
  ...LAST_TURN_DONE,
  step_count: 22,
  last_modified_time: "2026-12-07 11:20:12.1+00:00",
  last_user_input_time: "2026-12-07 11:20:00.2+00:00",
};

test("agy's next turn starts when its row turns RUNNING, though the prompt time is still the last turn's (agy 1.5.25)", () => {
  const seen = new Set<string>();
  const after = (row: Record<string, unknown>, previous: string | null, at: string) => {
    const r = antigravityTelemetryFromSummary(row, seen, previous, () => at);
    r.eventKeys.forEach((k) => seen.add(k));
    return r;
  };
  assert.deepEqual(after(LAST_TURN_DONE, null, "2026-12-07T11:19:55.000Z").events.map((e) => e.event_type), ["turn_complete"]);

  const started = after(NEXT_TURN_RUNNING, "CASCADE_RUN_STATUS_IDLE", "2026-12-07T11:20:00.500Z");
  assert.deepEqual(
    started.events.map((e) => [e.event_type, e.turn_state, e.at]),
    [["user_message", "in_turn", "2026-12-07T11:20:00.500Z"]],
    "a start, timed when seen; not a step from the last turn's count",
  );
  assert.equal(started.status, "CASCADE_RUN_STATUS_RUNNING");
  assert.deepEqual(after(NEXT_TURN_RUNNING, "CASCADE_RUN_STATUS_RUNNING", "2026-12-07T11:20:05.000Z").events, [], "still the same turn");

  const progress = after({ ...NEXT_TURN_RUNNING, step_count: 19, last_modified_time: "2026-12-07 11:20:06+00:00" }, "CASCADE_RUN_STATUS_RUNNING", "2026-12-07T11:20:06.500Z");
  assert.deepEqual(progress.events.map((e) => [e.event_type, e.at]), [["assistant_step", "2026-12-07T11:20:06.000Z"]], "fresh progress after the stale baseline is still emitted");

  const ended = after(NEXT_TURN_DONE, "CASCADE_RUN_STATUS_RUNNING", "2026-12-07T11:20:13.000Z");
  assert.deepEqual(ended.events.map((e) => [e.event_type, e.at]), [["turn_complete", "2026-12-07T11:20:12.100Z"]]);

  // A third turn with the same stale row starts again: one start per RUNNING.
  const third = after({ ...NEXT_TURN_DONE, status: "CASCADE_RUN_STATUS_RUNNING", not_fully_idle: 1 }, "CASCADE_RUN_STATUS_IDLE", "2026-12-07T11:21:00.000Z");
  assert.deepEqual(third.events.map((e) => e.event_type), ["user_message"]);
});

test("an idle agy conversation with no steps yet, or not fully idle, has not finished a turn", () => {
  assert.deepEqual(antigravityTelemetryFromSummary({ ...ROW_IDLE, step_count: 0 }, new Set()).events, []);
  assert.deepEqual(antigravityTelemetryFromSummary({ ...ROW_IDLE, not_fully_idle: 1 }, new Set()).events, []);
  assert.deepEqual(antigravityTelemetryFromSummary(null, new Set()), { events: [], eventKeys: [] });
  assert.equal(antigravityTelemetryFromSummary({ ...ROW_IDLE, step_count: 0 }, new Set()).status, "CASCADE_RUN_STATUS_IDLE");
});

function writeSummariesDb(file: string, conversationId: string, row: Record<string, unknown>) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL");
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_summaries (
    conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER,
    last_modified_time TEXT, status TEXT, not_fully_idle INTEGER, last_user_input_time TEXT, workspace_uris TEXT)`);
  db.prepare(`INSERT OR REPLACE INTO conversation_summaries
    (conversation_id, title, preview, step_count, last_modified_time, status, not_fully_idle, last_user_input_time, workspace_uris)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]')`).run(
    conversationId, row.title as string, row.preview as string, row.step_count as number,
    row.last_modified_time as string, row.status as string, row.not_fully_idle as number, row.last_user_input_time as string,
  );
  db.close();
}

test("agy's summaries database is read for a conversation's turn and title", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-agy-summaries-"));
  const dbPath = path.join(dir, "conversation_summaries.db");
  try {
    writeSummariesDb(dbPath, ID_A, ROW_IDLE);
    writeSummariesDb(dbPath, ID_B, ROW_RUNNING);
    const read = readAntigravitySessionTelemetry({ dbPath, sessionId: ID_A, seenEventKeys: new Set() });
    assert.equal(read.sessionTitle, "Counting From 1 To 8");
    assert.deepEqual(read.events.map((e) => e.event_type), ["turn_complete"]);
    assert.equal(checkAntigravityTurnComplete(dbPath, ID_A), true);
    assert.equal(checkAntigravityTurnComplete(dbPath, ID_B), false);
    assert.equal(checkAntigravityTurnComplete(dbPath, "no-such-conversation"), false);
    assert.equal(checkAntigravityTurnComplete(path.join(dir, "missing.db"), ID_A), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an agy session resolves to the summaries database", () => {
  assert.equal(resolveSessionFile(ID_A, "antigravity", "/tmp/x"), antigravitySummariesDbPath(os.homedir()));
  assert.equal(antigravitySummariesDbPath(HOME), `${HOME}/.gemini/antigravity-cli/conversation_summaries.db`);
});

test("an Antigravity terminal shows agy's live status and takes its title", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-agy-telemetry-"));
  const dbPath = path.join(dir, "conversation_summaries.db");
  const service = new TelemetryService({ processPollIntervalMs: 0 });
  try {
    writeSummariesDb(dbPath, ID_A, ROW_RUNNING);
    service.registerTerminal({ terminalId: "agy-1", worktreePath: "/tmp/project", provider: "antigravity" });
    service.attachSessionSource({ terminalId: "agy-1", provider: "antigravity", sessionId: ID_A, confidence: "strong", sessionFile: dbPath });
    // Priming reports where the conversation is now; a turn left running
    // by another process isn't this one's.
    let snapshot = service.getTerminalSnapshot("agy-1");
    assert.equal(snapshot?.session_attached, true);
    assert.equal(snapshot?.first_user_prompt, "count from 1 to 8");

    // agy starts a turn in this process, names it, then finishes it.
    writeSummariesDb(dbPath, ID_A, { ...ROW_TITLED, last_user_input_time: new Date().toISOString().replace("T", " ").replace("Z", "+00:00") });
    (service as unknown as { readAntigravitySessionDelta(state: unknown): void }).readAntigravitySessionDelta(
      (service as unknown as { terminals: Map<string, unknown> }).terminals.get("agy-1"),
    );
    snapshot = service.getTerminalSnapshot("agy-1");
    assert.equal(snapshot?.turn_state, "in_turn");
    assert.equal(snapshot?.session_title, "Counting From 1 To 8");

    writeSummariesDb(dbPath, ID_A, { ...ROW_IDLE, last_user_input_time: "2026-12-07 23:59:59.0+00:00", last_modified_time: new Date().toISOString().replace("T", " ").replace("Z", "+00:00") });
    (service as unknown as { readAntigravitySessionDelta(state: unknown): void }).readAntigravitySessionDelta(
      (service as unknown as { terminals: Map<string, unknown> }).terminals.get("agy-1"),
    );
    snapshot = service.getTerminalSnapshot("agy-1");
    assert.equal(snapshot?.turn_state, "turn_complete");
    assert.equal(snapshot?.last_session_event_kind, "turn_complete");
    assert.equal(snapshot?.session_title, "Counting From 1 To 8");
  } finally {
    service.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an Antigravity terminal shows its next turn as running while agy runs it, not only when it ends (T-92)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-agy-next-turn-"));
  const dbPath = path.join(dir, "conversation_summaries.db");
  const service = new TelemetryService({ processPollIntervalMs: 0 });
  const readDelta = () =>
    (service as unknown as { readAntigravitySessionDelta(state: unknown): void }).readAntigravitySessionDelta(
      (service as unknown as { terminals: Map<string, unknown> }).terminals.get("agy-2"),
    );
  try {
    writeSummariesDb(dbPath, ID_A, LAST_TURN_DONE);
    service.registerTerminal({ terminalId: "agy-2", worktreePath: "/tmp/project", provider: "antigravity" });
    service.attachSessionSource({ terminalId: "agy-2", provider: "antigravity", sessionId: ID_A, confidence: "strong", sessionFile: dbPath });
    readDelta();
    assert.equal(service.getTerminalSnapshot("agy-2")?.turn_state, "turn_complete");

    writeSummariesDb(dbPath, ID_A, NEXT_TURN_RUNNING);
    readDelta();
    assert.equal(service.getTerminalSnapshot("agy-2")?.turn_state, "in_turn");

    writeSummariesDb(dbPath, ID_A, NEXT_TURN_DONE);
    readDelta();
    assert.equal(service.getTerminalSnapshot("agy-2")?.turn_state, "turn_complete");

    writeSummariesDb(dbPath, ID_A, { ...NEXT_TURN_DONE, status: "CASCADE_RUN_STATUS_RUNNING", not_fully_idle: 1 });
    readDelta();
    assert.equal(service.getTerminalSnapshot("agy-2")?.turn_state, "in_turn", "and the turn after that");
  } finally {
    service.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("new prompts in agy's step log reach onUserPrompt once, without reopening an idle turn", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-agy-prompts-"));
  const dbPath = path.join(dir, "conversation_summaries.db");
  const logsDir = path.join(dir, "brain", ID_A, ".system_generated", "logs");
  fs.mkdirSync(logsDir, { recursive: true });
  const logFile = path.join(logsDir, "transcript.jsonl");
  const prompts: Array<{ terminalId: string; text: string; sessionId: string | null }> = [];
  const service = new TelemetryService({
    processPollIntervalMs: 0,
    onUserPrompt: (terminalId, prompt) => prompts.push({ terminalId, ...prompt }),
  });
  const readDelta = () =>
    (service as unknown as { readAntigravitySessionDelta(state: unknown): void }).readAntigravitySessionDelta(
      (service as unknown as { terminals: Map<string, unknown> }).terminals.get("agy-3"),
    );
  try {
    writeSummariesDb(dbPath, ID_A, LAST_TURN_DONE);
    // An older prompt from before attach is primed, not re-recorded.
    fs.writeFileSync(
      logFile,
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2020-01-01T00:00:00Z",
        content: "<USER_REQUEST>\nold prompt\n</USER_REQUEST>",
      }) + "\n",
    );
    service.registerTerminal({ terminalId: "agy-3", worktreePath: "/tmp/project", provider: "antigravity" });
    service.attachSessionSource({ terminalId: "agy-3", provider: "antigravity", sessionId: ID_A, confidence: "strong", sessionFile: dbPath });
    assert.deepEqual(prompts, [], "old prompt primed on attach");
    assert.equal(service.getTerminalSnapshot("agy-3")?.turn_state, "turn_complete");

    // A new prompt lands in the step log after the summary row is already IDLE.
    fs.appendFileSync(
      logFile,
      JSON.stringify({
        step_index: 4,
        type: "USER_INPUT",
        created_at: new Date().toISOString(),
        content: "<USER_REQUEST>\ncheck the build\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>",
      }) + "\n",
    );
    readDelta();
    assert.deepEqual(prompts, [{ terminalId: "agy-3", text: "check the build", sessionId: ID_A }]);
    assert.equal(service.getTerminalSnapshot("agy-3")?.turn_state, "turn_complete", "idle turn stays complete");

    readDelta();
    assert.equal(prompts.length, 1, "same step is not emitted twice");
  } finally {
    service.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
