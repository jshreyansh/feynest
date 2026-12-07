import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";

import {
  SessionWatcher,
  checkTurnComplete,
  parseSessionTelemetryLine,
  resolveSessionFile,
  toClaudeProjectKey,
} from "../electron/session-watcher.ts";

function withTempFile(content: string, fn: (filePath: string) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-watcher-"));
  const filePath = path.join(dir, "test.jsonl");
  fs.writeFileSync(filePath, content, "utf-8");
  try {
    fn(filePath);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

function withTempHome(fn: (homeDir: string) => void): void {
  const homeDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "session-watcher-home-"),
  );
  const previousHome = process.env.HOME;
  process.env.HOME = homeDir;
  try {
    fn(homeDir);
  } finally {
    if (previousHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = previousHome;
    }
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
}

function writeStateDbThread(
  homeDir: string,
  input: {
    sessionId: string;
    cwd: string;
    rolloutPath: string;
  },
): void {
  const dbPath = path.join(homeDir, ".codex", "state_5.sqlite");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        rollout_path TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        cwd TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0
      )
    `);
    db.prepare(`
      INSERT INTO threads (id, rollout_path, created_at, updated_at, cwd, archived)
      VALUES (?, ?, ?, ?, ?, 0)
    `).run(
      input.sessionId,
      input.rolloutPath,
      1775339237,
      1775339238,
      input.cwd,
    );
  } finally {
    db.close();
  }
}

test("claude: detects end_turn stop_reason", () => {
  const jsonl = [
    JSON.stringify({ type: "user", message: { content: "hello" } }),
    JSON.stringify({
      type: "assistant",
      message: { stop_reason: "end_turn", content: "hi" },
    }),
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "claude");
    assert.equal(result.completed, true);
  });
});

test("claude: detects turn_duration system message", () => {
  const jsonl = [
    JSON.stringify({ type: "user", message: { content: "hello" } }),
    JSON.stringify({ type: "assistant", message: { stop_reason: "end_turn" } }),
    JSON.stringify({ type: "system", subtype: "turn_duration", duration: 5.2 }),
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "claude");
    assert.equal(result.completed, true);
  });
});

test("claude: not completed when assistant has no end_turn", () => {
  const jsonl = [
    JSON.stringify({ type: "user", message: { content: "hello" } }),
    JSON.stringify({
      type: "assistant",
      message: { stop_reason: "max_tokens", content: "..." },
    }),
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "claude");
    assert.equal(result.completed, false);
  });
});

test("claude: not completed when only user messages", () => {
  const jsonl = JSON.stringify({
    type: "user",
    message: { content: "hello" },
  });

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "claude");
    assert.equal(result.completed, false);
  });
});

test("codex: detects task_complete event", () => {
  const jsonl = [
    JSON.stringify({ type: "event_msg", payload: { type: "task_start" } }),
    JSON.stringify({ type: "event_msg", payload: { type: "task_complete" } }),
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "codex");
    assert.equal(result.completed, true);
  });
});

test("codex resolveSessionFile prefers rollout_path from state db before the file exists", () => {
  withTempHome((homeDir) => {
    const sessionId = "db-session";
    const rolloutPath = path.join(
      homeDir,
      ".codex",
      "sessions",
      "2026",
      "04",
      "20",
      `rollout-2026-04-20T03-00-00-${sessionId}.jsonl`,
    );

    writeStateDbThread(homeDir, {
      sessionId,
      cwd: "/tmp/project-db",
      rolloutPath,
    });

    assert.equal(fs.existsSync(rolloutPath), false);
    assert.equal(
      resolveSessionFile(sessionId, "codex", "/tmp/project-db"),
      rolloutPath,
    );
  });
});

test("codex: detects turn_complete alias event", () => {
  const jsonl = [
    JSON.stringify({ type: "event_msg", payload: { type: "task_start" } }),
    JSON.stringify({ type: "event_msg", payload: { type: "turn_complete" } }),
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "codex");
    assert.equal(result.completed, true);
  });
});

test("codex: not completed without task_complete", () => {
  const jsonl = [
    JSON.stringify({ type: "event_msg", payload: { type: "task_start" } }),
    JSON.stringify({ type: "event_msg", payload: { type: "output" } }),
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "codex");
    assert.equal(result.completed, false);
  });
});

test("returns false for empty file", () => {
  withTempFile("", (filePath) => {
    const result = checkTurnComplete(filePath, "claude");
    assert.equal(result.completed, false);
  });
});

test("returns false for nonexistent file", () => {
  const result = checkTurnComplete("/nonexistent/path.jsonl", "claude");
  assert.equal(result.completed, false);
});

test("returns false for invalid JSON lines", () => {
  withTempFile("not valid json\nalso not json\n", (filePath) => {
    const result = checkTurnComplete(filePath, "claude");
    assert.equal(result.completed, false);
  });
});

test("claude: detects completion with mixed valid/invalid lines at tail", () => {
  const jsonl = [
    "invalid line",
    JSON.stringify({
      type: "assistant",
      message: { stop_reason: "end_turn", content: "done" },
    }),
    "another invalid line",
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "claude");
    assert.equal(result.completed, true);
  });
});

test("claude project key normalizes POSIX paths", () => {
  assert.equal(
    toClaudeProjectKey("/Users/foo/my.app"),
    "-Users-foo-my-app",
  );
});

test("claude project key normalizes Windows paths", () => {
  assert.equal(
    toClaudeProjectKey("C:\\Users\\foo\\project"),
    "C--Users-foo-project",
  );
});

test("claude telemetry parser marks thinking and tool_pending distinctly", () => {
  const events = parseSessionTelemetryLine(
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-03-26T00:00:00.000Z",
      message: {
        stop_reason: "tool_use",
        content: [
          { type: "thinking", thinking: "working" },
          { type: "tool_use", name: "Bash" },
        ],
      },
    }),
    "claude",
  );

  assert.deepEqual(
    events.map((event) => [event.event_type, event.turn_state]),
    [
      ["thinking", "thinking"],
      ["tool_use", "tool_running"],
      ["assistant_stop", "tool_pending"],
    ],
  );
});

test("claude telemetry parser treats tool_result as meaningful progress", () => {
  const events = parseSessionTelemetryLine(
    JSON.stringify({
      type: "user",
      timestamp: "2026-03-26T00:00:02.000Z",
      toolUseResult: { status: "async_launched" },
      message: {
        content: [{ type: "tool_result", content: "started" }],
      },
    }),
    "claude",
  );

  assert.equal(events.length, 1);
  assert.equal(events[0].event_type, "tool_result");
  assert.equal(events[0].turn_state, "tool_running");
  assert.equal(events[0].meaningful_progress, true);
});

test("codex telemetry parser extracts token totals and thinking state", () => {
  const tokenEvents = parseSessionTelemetryLine(
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-03-26T00:00:03.000Z",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 10,
            output_tokens: 20,
            cached_input_tokens: 3,
            reasoning_output_tokens: 7,
          },
        },
      },
    }),
    "codex",
  );
  const reasoningEvents = parseSessionTelemetryLine(
    JSON.stringify({
      type: "response_item",
      timestamp: "2026-03-26T00:00:04.000Z",
      payload: { type: "reasoning", summary: [] },
    }),
    "codex",
  );

  assert.equal(tokenEvents[0].token_total, 40);
  assert.equal(reasoningEvents[0].turn_state, "thinking");
  assert.equal(reasoningEvents[0].meaningful_progress, true);
});

test("codex telemetry parser captures exec_command_end lifecycle and status", () => {
  const events = parseSessionTelemetryLine(
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-03-26T00:00:05.000Z",
      payload: {
        type: "exec_command_end",
        call_id: "call-1",
        status: "completed",
      },
    }),
    "codex",
  );

  assert.equal(events.length, 1);
  assert.equal(events[0].event_type, "exec_command_end");
  assert.equal(events[0].tool_name, "exec_command");
  assert.equal(events[0].call_id, "call-1");
  assert.equal(events[0].lifecycle, "end");
  assert.equal(events[0].event_subtype, "completed");
  assert.equal(events[0].turn_state, "in_turn");
});

test("wuu: detects completion when the latest relevant line is a plain assistant reply", () => {
  const jsonl = [
    JSON.stringify({ role: "user", content: "你是谁", at: "2026-04-11T10:00:00Z" }),
    JSON.stringify({
      role: "assistant",
      content: "我是 Wuu。",
      at: "2026-04-11T10:00:01Z",
    }),
    JSON.stringify({ role: "meta", content: "token_usage", at: "2026-04-11T10:00:01Z" }),
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "wuu");
    assert.equal(result.completed, true);
  });
});

test("wuu: does not report completion while a tool result is the latest relevant event", () => {
  const jsonl = [
    JSON.stringify({ role: "user", content: "list files", at: "2026-04-11T10:00:00Z" }),
    JSON.stringify({
      role: "assistant",
      content: "",
      at: "2026-04-11T10:00:01Z",
      tool_calls: [{ id: "call-1", name: "list_files" }],
    }),
    JSON.stringify({
      role: "tool",
      content: "{\"entries\":[]}",
      at: "2026-04-11T10:00:02Z",
      tool_call_id: "call-1",
      name: "list_files",
    }),
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "wuu");
    assert.equal(result.completed, false);
  });
});

test("wuu telemetry parser tracks tool lifecycle and final assistant completion", () => {
  const toolStart = parseSessionTelemetryLine(
    JSON.stringify({
      role: "assistant",
      content: "",
      at: "2026-04-11T10:00:01Z",
      tool_calls: [{ id: "call-1", name: "list_files" }],
    }),
    "wuu",
  );
  const toolEnd = parseSessionTelemetryLine(
    JSON.stringify({
      role: "tool",
      content: "{\"entries\":[]}",
      at: "2026-04-11T10:00:02Z",
      tool_call_id: "call-1",
      name: "list_files",
    }),
    "wuu",
  );
  const assistantReply = parseSessionTelemetryLine(
    JSON.stringify({
      role: "assistant",
      content: "Done.",
      at: "2026-04-11T10:00:03Z",
    }),
    "wuu",
  );

  assert.deepEqual(toolStart, [
    {
      at: "2026-04-11T10:00:01Z",
      event_type: "tool_use",
      role: "assistant",
      tool_name: "list_files",
      call_id: "call-1",
      lifecycle: "start",
      turn_state: "tool_running",
      meaningful_progress: true,
    },
  ]);
  assert.deepEqual(toolEnd, [
    {
      at: "2026-04-11T10:00:02Z",
      event_type: "tool_result",
      role: "tool",
      tool_name: "list_files",
      call_id: "call-1",
      lifecycle: "end",
      turn_state: "in_turn",
      meaningful_progress: true,
    },
  ]);
  assert.deepEqual(assistantReply, [
    {
      at: "2026-04-11T10:00:03Z",
      event_type: "assistant_message",
      role: "assistant",
      turn_state: "turn_complete",
      meaningful_progress: true,
    },
  ]);
});

test("kimi: detects completion when assistant has no tool_calls", () => {
  const jsonl = [
    JSON.stringify({ role: "user", content: "hello" }),
    JSON.stringify({ role: "assistant", content: "hi there" }),
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "kimi");
    assert.equal(result.completed, true);
  });
});

test("kimi: not completed when assistant has pending tool_calls", () => {
  const jsonl = [
    JSON.stringify({ role: "user", content: "hello" }),
    JSON.stringify({
      role: "assistant",
      content: "",
      tool_calls: [{ id: "call-1", type: "function", function: { name: "read_file" } }],
    }),
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "kimi");
    assert.equal(result.completed, false);
  });
});

test("kimi: not completed when last message is user", () => {
  const jsonl = [
    JSON.stringify({ role: "assistant", content: "hi" }),
    JSON.stringify({ role: "user", content: "hello" }),
  ].join("\n");

  withTempFile(jsonl, (filePath) => {
    const result = checkTurnComplete(filePath, "kimi");
    assert.equal(result.completed, false);
  });
});

test("kimi telemetry parser tracks tool lifecycle and assistant completion", () => {
  const lines = [
    JSON.stringify({ role: "user", content: "run test", timestamp: "2026-04-11T10:00:00Z" }),
    JSON.stringify({
      role: "assistant",
      content: "I'll run that",
      tool_calls: [{ id: "call-1", type: "function", function: { name: "exec" } }],
      timestamp: "2026-04-11T10:00:01Z",
    }),
    JSON.stringify({ role: "tool", content: "ok", tool_call_id: "call-1", timestamp: "2026-04-11T10:00:02Z" }),
    JSON.stringify({ role: "assistant", content: "Done", timestamp: "2026-04-11T10:00:03Z" }),
  ];

  const events = lines.flatMap((line) => parseSessionTelemetryLine(line, "kimi"));
  assert.equal(events.length, 5);

  const [userMsg, toolStart, toolEnd, assistantReply] = [
    events.filter((e) => e.event_type === "user_message"),
    events.filter((e) => e.event_type === "tool_use"),
    events.filter((e) => e.event_type === "tool_result"),
    events.filter((e) => e.event_type === "assistant_message"),
  ];

  assert.equal(userMsg.length, 1);
  assert.equal(toolStart.length, 1);
  assert.equal(toolEnd.length, 1);
  assert.equal(assistantReply.length, 2); // one after tool_start, one final

  assert.equal(toolStart[0]?.lifecycle, "start");
  assert.equal(toolStart[0]?.tool_name, "exec");
  assert.equal(toolEnd[0]?.lifecycle, "end");
  assert.equal(toolEnd[0]?.call_id, "call-1");
  assert.equal(assistantReply[1]?.turn_state, "turn_complete");
});

// Real lines from Codex 0.157.1 sessions: a model the account can't use, and
// a usage limit. Both end the turn with no reply and an `error`.
const CODEX_REJECTED_MODEL = String.raw`{"timestamp":"2026-10-11T10:34:18.197Z","ordinal":8,"type":"event_msg","payload":{"type":"task_complete","turn_id":"01a12a87-016e-7931-a9cf-4e04a836808a","last_agent_message":null,"error":{"message":"{\"type\":\"error\",\"status\":400,\"error\":{\"type\":\"invalid_request_error\",\"message\":\"The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.\"}}","codex_error_info":"other"},"started_at":1791714853,"completed_at":1791714858,"duration_ms":4956}}`;
const CODEX_USAGE_LIMIT = String.raw`{"timestamp":"2026-09-19T08:46:34.697Z","ordinal":7027,"type":"event_msg","payload":{"type":"task_complete","turn_id":"01a0b8d8-80db-7c73-b0ec-b8568a794bdb","last_agent_message":null,"error":{"message":"You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 2:16 PM.","codex_error_info":"usage_limit_exceeded"},"started_at":1789807591,"completed_at":1789807594,"duration_ms":2827}}`;

test("codex telemetry parser carries why a turn ended on an error", () => {
  const [rejected] = parseSessionTelemetryLine(CODEX_REJECTED_MODEL, "codex");
  assert.equal(rejected.turn_state, "turn_complete");
  assert.equal(rejected.error, "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.");

  const [limited] = parseSessionTelemetryLine(CODEX_USAGE_LIMIT, "codex");
  assert.match(limited.error ?? "", /^You’ve hit your usage limit\./);

  const [clean] = parseSessionTelemetryLine(
    JSON.stringify({ type: "event_msg", payload: { type: "task_complete", last_agent_message: "READY" } }),
    "codex",
  );
  assert.equal(clean.turn_state, "turn_complete");
  assert.equal(clean.error, undefined);
});

test("claude telemetry parser passes on the session's title", () => {
  const [ai] = parseSessionTelemetryLine(
    JSON.stringify({ type: "ai-title", aiTitle: "Feynest-wait-test temp folder cleanup", sessionId: "s" }),
    "claude",
  );
  assert.equal(ai.event_type, "session_title");
  assert.equal(ai.title, "Feynest-wait-test temp folder cleanup");
  const [custom] = parseSessionTelemetryLine(JSON.stringify({ type: "custom-title", customTitle: "Codex limit exceeded" }), "claude");
  assert.equal(custom.title, "Codex limit exceeded");
});

test("opencode: a turn's end is noticed when only the database's -wal file changed", (t) => {
  // OpenCode writes into opencode.db-wal; opencode.db itself changes only at
  // a checkpoint. Watching the database's time alone, a finished turn was
  // never noticed and rules on OpenCode's replies never ran (29 Oct).
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "session-watcher-opencode-"));
  const previousXdg = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = path.join(home, "data");
  t.after(() => {
    if (previousXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = previousXdg;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const dbPath = path.join(home, "data", "opencode", "opencode.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
  `);
  db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?)").run("ses_1", "/work/project", 1, 1);
  const add = db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)");
  add.run("u1", "ses_1", "user", 1, 1, 1, JSON.stringify({ text: "hi" }));
  db.close();
  const wal = `${dbPath}-wal`;
  fs.writeFileSync(wal, "");
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(dbPath, old, old);
  fs.utimesSync(wal, old, old);

  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const watcher = new SessionWatcher();
  t.after(() => watcher.unwatchAll());
  let turnsEnded = 0;
  const logs = t.mock.method(console, "log", () => {});
  assert.equal(watcher.watch("ses_1", "opencode", "/work/project", () => turnsEnded++).ok, true);
  assert.equal(turnsEnded, 0, "mid-turn when watching starts");

  // The turn ends. The rows land in the database file here, but its time is
  // put back: as far as the watcher can tell, only the -wal file changed.
  const again = new DatabaseSync(dbPath);
  again.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    "a1", "ses_1", "assistant", 2, 2, 2, JSON.stringify({ content: [{ type: "text", text: "hello" }], finish: "stop" }),
  );
  again.close();
  fs.utimesSync(dbPath, old, old);
  const now = new Date();
  fs.utimesSync(wal, now, now);

  t.mock.timers.tick(0); // polling starts at once for OpenCode
  t.mock.timers.tick(3_000);
  assert.equal(turnsEnded, 1, "the turn's end wasn't noticed within one poll");
  logs.mock.restore();
});

test("Codex's own thread name counts, its preview of the first message doesn't (T-87)", async () => {
  const { codexOwnTitle, readCodexThreadTitle } = await import("../electron/session-watcher.ts");
  const first = "Lantern is a plain static site in this folder (index.html, styles.css, app.js), served at http://127.0.0.1:5393.";
  // Codex CLI names a new thread with the start of its first message.
  assert.equal(codexOwnTitle("Lantern is a plain static site in this folder (index.html,…", first), null);
  assert.equal(codexOwnTitle("Reply with only: ok", "Reply with only: ok"), null);
  // A rename, or a title Codex's app generated, is a name.
  assert.equal(codexOwnTitle("Lantern dark mode", first), "Lantern dark mode");
  assert.equal(codexOwnTitle("  Debug daily\ncron job ", "can you check why the cron that post 4 times"), "Debug daily cron job");
  assert.equal(codexOwnTitle(null, first), null);
  assert.equal(codexOwnTitle("   ", first), null);

  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-title-home-"));
  try {
    assert.equal(readCodexThreadTitle("t1", homeDir), null, "no Codex state database");
    fs.mkdirSync(path.join(homeDir, ".codex"));
    const db = new DatabaseSync(path.join(homeDir, ".codex", "state_5.sqlite"));
    db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, title TEXT NOT NULL, first_user_message TEXT NOT NULL DEFAULT '', name TEXT)");
    const insert = db.prepare("INSERT INTO threads (id, rollout_path, title, first_user_message, name) VALUES (?, ?, ?, ?, ?)");
    insert.run("t1", "/r1", first, first, "Lantern is a plain static site in this folder (index.html,…");
    insert.run("t2", "/r2", first, first, "Lantern dark mode");
    insert.run("t3", "/r3", first, first, null);
    db.close();
    assert.equal(readCodexThreadTitle("t1", homeDir), null);
    assert.equal(readCodexThreadTitle("t2", homeDir), "Lantern dark mode");
    assert.equal(readCodexThreadTitle("t3", homeDir), null);
    assert.equal(readCodexThreadTitle("missing", homeDir), null);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});
