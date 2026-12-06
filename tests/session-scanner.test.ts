import test, { type TestContext } from "node:test";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { SessionScanner } from "../electron/session-scanner.ts";

async function withTempHome(fn: (homeDir: string) => Promise<void>) {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-session-scanner-home-"));
  const previousHome = process.env.HOME;
  process.env.HOME = homeDir;
  try {
    await fn(homeDir);
  } finally {
    if (previousHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = previousHome;
    }
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
}

function writeJsonl(filePath: string, lines: object[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    lines.map((line) => JSON.stringify(line)).join("\n"),
    "utf-8",
  );
}

test("session scanner includes codex history alongside claude sessions", async () => {
  await withTempHome(async (homeDir) => {
    const claudeFile = path.join(
      homeDir,
      ".claude",
      "projects",
      "-tmp-claude-project",
      "claude-session.jsonl",
    );
    writeJsonl(claudeFile, [
      {
        timestamp: "2026-04-05T10:00:00.000Z",
        type: "assistant",
        message: { content: [{ type: "text", text: "hello" }], stop_reason: "end_turn" },
      },
    ]);

    const codexFile = path.join(
      homeDir,
      ".codex",
      "sessions",
      "2026",
      "04",
      "05",
      "codex-session.jsonl",
    );
    writeJsonl(codexFile, [
      {
        timestamp: "2026-04-05T10:01:00.000Z",
        type: "session_meta",
        payload: { cwd: "/tmp/codex-project" },
      },
      {
        timestamp: "2026-04-05T10:01:01.000Z",
        type: "response_item",
        payload: {
          type: "function_call",
          name: "exec_command",
          arguments: JSON.stringify({ cmd: "pwd" }),
        },
      },
      {
        timestamp: "2026-04-05T10:01:02.000Z",
        type: "event_msg",
        payload: { type: "task_complete" },
      },
    ]);

    const scanner = new SessionScanner();
    const sessions = await new Promise<Awaited<ReturnType<SessionScanner["getSessions"]>>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        scanner.stop();
        reject(new Error("session scan timed out"));
      }, 2_000);

      scanner.start((results) => {
        clearTimeout(timeout);
        scanner.stop();
        resolve(results);
      });
    });

    assert.equal(sessions.length, 2);

    const codex = sessions.find((session) => session.sessionId === "codex-session");
    assert.ok(codex);
    assert.equal(codex.projectDir, "/tmp/codex-project");
    assert.equal(codex.status, "turn_complete");
    assert.equal(codex.currentTool, undefined);

    const claude = sessions.find((session) => session.sessionId === "claude-session");
    assert.ok(claude);
    // ecbe57e85 decodes the fallback to a usable project path for Resume.
    assert.equal(claude.projectDir, "/tmp/claude/project");
  });
});

test("session scanner loads codex replay timelines", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-session-replay-"));
  const filePath = path.join(dir, "codex-session.jsonl");

  try {
    writeJsonl(filePath, [
      {
        timestamp: "2026-04-05T11:00:00.000Z",
        type: "session_meta",
        payload: { cwd: "/tmp/codex-project" },
      },
      {
        timestamp: "2026-04-05T11:00:01.000Z",
        type: "event_msg",
        payload: { type: "user_message", message: "Fix the failing test" },
      },
      // b33baee60 reads canonical user messages; the event_msg above is a
      // lifecycle duplicate and must not create a second replay prompt.
      {
        timestamp: "2026-04-05T11:00:01.000Z",
        type: "response_item",
        payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Fix the failing test" }] },
      },
      {
        timestamp: "2026-04-05T11:00:02.000Z",
        type: "response_item",
        payload: { type: "reasoning", summary: [{ text: "Inspecting logs" }] },
      },
      {
        timestamp: "2026-04-05T11:00:03.000Z",
        type: "response_item",
        payload: {
          type: "function_call",
          name: "exec_command",
          arguments: JSON.stringify({ cmd: "npm test" }),
        },
      },
      {
        timestamp: "2026-04-05T11:00:04.000Z",
        type: "response_item",
        payload: {
          type: "function_call_output",
          output: "Process exited with code 0",
        },
      },
      {
        timestamp: "2026-04-05T11:00:05.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ text: "All green." }],
        },
      },
      {
        timestamp: "2026-04-05T11:00:06.000Z",
        type: "event_msg",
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
      },
      {
        timestamp: "2026-04-05T11:00:07.000Z",
        type: "event_msg",
        payload: { type: "task_complete" },
      },
    ]);

    const scanner = new SessionScanner();
    const timeline = await scanner.loadReplay(filePath);

    assert.equal(timeline.projectDir, "/tmp/codex-project");
    assert.equal(timeline.totalTokens, 40);
    assert.deepEqual(
      timeline.events.map((event) => event.type),
      ["user_prompt", "thinking", "tool_use", "tool_result", "assistant_text", "turn_complete"],
    );
    assert.equal(timeline.events.filter((event) => event.type === "user_prompt").length, 1);
    assert.equal(timeline.events[0].textPreview, "Fix the failing test");
    assert.equal(timeline.events[2].toolName, "exec_command");
    assert.equal(timeline.events[2].textPreview, "$ npm test");
    assert.equal(timeline.events[4].textPreview, "All green.");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

type ScannerProbe = {
  scanFiles(files: string[]): void;
  readTail(file: string, size: number): string;
  readHeadLines(file: string, count: number, strict?: boolean): string[];
  parseTail(tail: string, type: string): unknown;
  onChange: (sessions: unknown[]) => void;
  metadataCache: Map<string, unknown>;
};

function observeScanner(scanner: SessionScanner) {
  const probe = scanner as unknown as ScannerProbe;
  const counts = { tails: 0, heads: 0, parses: 0, notifications: 0 };
  const tail = probe.readTail.bind(scanner);
  const head = probe.readHeadLines.bind(scanner);
  const parse = probe.parseTail.bind(scanner);
  probe.readTail = (...args) => { counts.tails++; return tail(...args); };
  probe.readHeadLines = (...args) => { counts.heads++; return head(...args); };
  probe.parseTail = (...args) => { counts.parses++; return parse(...args); };
  probe.onChange = () => { counts.notifications++; };
  return { probe, counts };
}

const runningHistoryLine = { type: "assistant", cwd: "/tmp/project", message: { content: [{ type: "tool_use", name: "Bash", id: "tool-1", input: { command: "pwd" } }] } };

test("history cache removes unchanged tail/head reads and parse work across 24 sessions", async () => {
  await withTempHome(async (home) => {
    const files = Array.from({ length: 24 }, (_, i) => path.join(home, ".claude", "projects", "-tmp-project", `${i}.jsonl`));
    for (const file of files) writeJsonl(file, [runningHistoryLine]);
    const scanner = new SessionScanner();
    const { probe, counts } = observeScanner(scanner);
    for (let i = 0; i < 10; i++) probe.scanFiles(files);
    assert.equal(scanner.getSessions().length, 24);
    assert.deepEqual(counts, { tails: 24, heads: 24, parses: 24, notifications: 1 });
    // Before caching: 240 tails, 240 parses and 10 notifications for this workload.
    assert.equal(probe.metadataCache.size, 24);
    probe.scanFiles([]);
    assert.equal(probe.metadataCache.size, 0, "deleted/disappeared entries are evicted");
    assert.equal(scanner.getSessions().length, 0);
    assert.equal(counts.notifications, 2);
  });
});

test("history live status ages and expires even when cached content is unchanged", async (t) => {
  await withTempHome(async (home) => {
    const file = path.join(home, ".claude", "projects", "-tmp-project", "live.jsonl");
    writeJsonl(file, [runningHistoryLine]);
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    const scanner = new SessionScanner();
    const { probe, counts } = observeScanner(scanner);
    probe.scanFiles([file]);
    assert.equal(scanner.getSessions()[0].isLive, true);
    assert.equal(scanner.getSessions()[0].status, "tool_running");
    now += 61_000;
    probe.scanFiles([file]);
    assert.equal(scanner.getSessions()[0].isLive, false);
    assert.equal(scanner.getSessions()[0].status, "idle");
    assert.equal(scanner.getSessions()[0].currentTool, undefined);
    assert.equal(counts.tails, 1);
    assert.equal(counts.notifications, 2);
    now += 24 * 60 * 60 * 1000;
    probe.scanFiles([file]);
    assert.equal(scanner.getSessions().length, 0);
    assert.equal(probe.metadataCache.size, 0);
  });
});

test("history cache refreshes appended, truncated, replaced and new sessions", async () => {
  await withTempHome(async (home) => {
    const dir = path.join(home, ".claude", "projects", "-tmp-project");
    const file = path.join(dir, "changing.jsonl");
    writeJsonl(file, [runningHistoryLine]);
    const scanner = new SessionScanner();
    const { probe, counts } = observeScanner(scanner);
    probe.scanFiles([file]);
    fs.appendFileSync(file, "\n" + JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "done" }], stop_reason: "end_turn" } }));
    probe.scanFiles([file]);
    assert.equal(counts.tails, 2);
    assert.equal(scanner.getSessions()[0].status, "turn_complete");
    fs.truncateSync(file, 0);
    probe.scanFiles([file]);
    assert.equal(counts.tails, 3);
    assert.equal(scanner.getSessions()[0].messageCount, 0);
    writeJsonl(file, [runningHistoryLine]);
    probe.scanFiles([file]);
    const previous = fs.statSync(file);
    const replacement = path.join(dir, "replacement.tmp");
    writeJsonl(replacement, [{ ...runningHistoryLine, cwd: "/tmp/changed" }]);
    fs.utimesSync(replacement, previous.atime, previous.mtime);
    fs.renameSync(replacement, file);
    probe.scanFiles([file]);
    assert.equal(counts.tails, 5);
    assert.equal(scanner.getSessions()[0].projectDir, "/tmp/changed");
    const added = path.join(dir, "new.jsonl");
    writeJsonl(added, [runningHistoryLine]);
    probe.scanFiles([file, added]);
    assert.equal(counts.tails, 6);
    assert.equal(scanner.getSessions().length, 2);
    fs.unlinkSync(file);
    probe.scanFiles([file, added]);
    assert.equal(scanner.getSessions().length, 1);
    assert.equal(probe.metadataCache.size, 1);
  });
});

test("history cache does not suppress read failures or cache failed reads", async (t) => {
  await withTempHome(async (home) => {
    const file = path.join(home, ".claude", "projects", "-tmp-project", "retry.jsonl");
    writeJsonl(file, [runningHistoryLine]);
    const scanner = new SessionScanner();
    const { probe } = observeScanner(scanner);
    const original = probe.readTail;
    const warnings: unknown[][] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args));
    probe.readTail = () => { throw Object.assign(new Error("read denied"), { code: "EACCES" }); };
    probe.scanFiles([file]);
    assert.equal(warnings.length, 1);
    assert.equal(scanner.getSessions().length, 0);
    assert.equal(probe.metadataCache.size, 0);
    probe.readTail = original;
    probe.scanFiles([file]);
    assert.equal(scanner.getSessions().length, 1);
  });
});

test("history cache refreshes canonical Codex identity on same-size rewrite with restored mtime", async () => {
  await withTempHome(async (home) => {
    const file = path.join(home, ".codex", "sessions", "2026", "12", "01", "rollout-session.jsonl");
    writeJsonl(file, [{ type: "session_meta", payload: { id: "session-a", cwd: "/tmp/a" } }]);
    const scanner = new SessionScanner();
    const { probe, counts } = observeScanner(scanner);
    probe.scanFiles([]);
    assert.equal(scanner.getSessions()[0].sessionId, "session-a");
    const previous = fs.statSync(file);
    writeJsonl(file, [{ type: "session_meta", payload: { id: "session-b", cwd: "/tmp/b" } }]);
    fs.utimesSync(file, previous.atime, previous.mtime);
    probe.scanFiles([]);
    assert.equal(fs.statSync(file).size, previous.size);
    assert.equal(scanner.getSessions()[0].sessionId, "session-b");
    assert.equal(scanner.getSessions()[0].projectDir, "/tmp/b");
    assert.equal(counts.parses, 2);
  });
});

type DiscoveryCallback = (error: Error | null, stdout: string) => void;

function holdHistoryDiscovery(t: TestContext) {
  const callbacks: DiscoveryCallback[] = [];
  const mocked = t.mock.method(childProcess, "execFile", ((...args: unknown[]) => {
    assert.equal(args[0], "find");
    callbacks.push(args[3] as DiscoveryCallback);
    return {};
  }) as typeof childProcess.execFile);
  // Keep the production named import aligned with the mocked builtin export.
  syncBuiltinESMExports();
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports(); });
  t.mock.timers.enable({ apis: ["setInterval"] });
  return callbacks;
}

test("history scanning coalesces overlapping interval scans and resumes after completion", async (t) => {
  await withTempHome(async (home) => {
    const file = path.join(home, ".claude", "projects", "-tmp-project", "overlap.jsonl");
    writeJsonl(file, [runningHistoryLine]);
    const callbacks = holdHistoryDiscovery(t);
    const scanner = new SessionScanner();
    let notifications = 0;
    try {
      scanner.start(() => { notifications++; });
      assert.equal(callbacks.length, 1);
      t.mock.timers.tick(30_000);
      assert.equal(callbacks.length, 1, "pending discovery prevents three overlapping subprocesses");
      callbacks[0](null, file + "\n");
      assert.equal(notifications, 1);
      assert.equal(scanner.getSessions()[0].sessionId, "overlap");
      t.mock.timers.tick(10_000);
      assert.equal(callbacks.length, 2, "successful completion releases the scan guard");
      callbacks[1](null, file + "\n");
      assert.equal(notifications, 1, "unchanged next scan does not republish");
    } finally {
      scanner.stop();
    }
  });
});

test("history start-stop generations ignore stale success and failure without disturbing the current scan", async (t) => {
  await withTempHome(async (home) => {
    const dir = path.join(home, ".claude", "projects", "-tmp-project");
    const oldFile = path.join(dir, "old.jsonl");
    const newFile = path.join(dir, "new.jsonl");
    writeJsonl(oldFile, [runningHistoryLine]);
    writeJsonl(newFile, [runningHistoryLine]);
    const callbacks = holdHistoryDiscovery(t);
    const warnings: unknown[][] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args));
    const scanner = new SessionScanner();
    let oldNotifications = 0;
    let newNotifications = 0;
    try {
      scanner.start(() => { oldNotifications++; });
      scanner.stop();
      callbacks[0](null, oldFile);
      assert.equal(oldNotifications, 0, "stopped generation cannot publish");
      assert.deepEqual(scanner.getSessions(), []);
      t.mock.timers.tick(30_000);
      assert.equal(callbacks.length, 1, "stop removes the interval");
      scanner.start(() => { oldNotifications++; });
      scanner.start(() => { newNotifications++; });
      assert.equal(callbacks.length, 3);
      callbacks[1](new Error("stale find failure"), "");
      assert.equal(warnings.length, 0, "obsolete errors are not current discovery failures");
      t.mock.timers.tick(10_000);
      assert.equal(callbacks.length, 3, "stale completion must not clear the current scan guard");
      callbacks[2](null, newFile);
      assert.equal(oldNotifications, 0);
      assert.equal(newNotifications, 1);
      assert.equal(scanner.getSessions()[0].sessionId, "new");
      t.mock.timers.tick(10_000);
      assert.equal(callbacks.length, 4, "only the current interval remains after repeated start");
    } finally {
      scanner.stop();
    }
  });
});

test("history discovery failure warns, retains last published list, then recovers on success", async (t) => {
  await withTempHome(async (home) => {
    const dir = path.join(home, ".claude", "projects", "-tmp-project");
    const oldFile = path.join(dir, "old.jsonl");
    const newFile = path.join(dir, "new.jsonl");
    writeJsonl(oldFile, [runningHistoryLine]);
    writeJsonl(newFile, [runningHistoryLine]);
    const callbacks = holdHistoryDiscovery(t);
    const warnings: unknown[][] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args));
    const scanner = new SessionScanner();
    let notifications = 0;
    try {
      scanner.start(() => { notifications++; });
      callbacks[0](null, oldFile);
      const previous = scanner.getSessions();
      t.mock.timers.tick(10_000);
      const error = new Error("find timed out");
      callbacks[1](error, "");
      assert.equal(scanner.getSessions(), previous, "failure is not interpreted as session deletion");
      assert.equal(notifications, 1);
      assert.deepEqual(warnings, [["[session-scanner] Claude history discovery failed", error]]);
      t.mock.timers.tick(10_000);
      assert.equal(callbacks.length, 3, "failed discovery releases guard for retry");
      callbacks[2](null, newFile);
      assert.equal(notifications, 2);
      assert.equal(scanner.getSessions().length, 1);
      assert.equal(scanner.getSessions()[0].sessionId, "new");
      assert.equal(warnings.length, 1);
    } finally {
      scanner.stop();
    }
  });
});
