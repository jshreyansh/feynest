import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import {
  classifyTerminalJobs,
  isSettled,
  parseClaudeTranscriptBackgroundJobs,
  workOf,
} from "../shared/agent-activity.ts";
import {
  agentSupportsMidTurnSteer,
  agentTracksTurns,
  watchConfidenceFor,
} from "../shared/agent-adapters.ts";
import { listeningAncestorPids } from "../electron/process-detector.ts";
import { readOpenCodeActiveTerminalJobs } from "../electron/opencode-session.ts";
import { TelemetryService } from "../electron/telemetry-service.ts";
import { AgentActivityTracker } from "../electron/agent-activity.ts";
import { AttentionNotifier } from "../electron/attention-notifier.ts";
import { NodeEventLog } from "../electron/node-events.ts";
import { waitForNodes } from "../electron/node-wait.ts";
import { ApiServer } from "../electron/api-server.ts";
import { WakeOutbox } from "../electron/wake-outbox.ts";
import { NodeWatches } from "../electron/node-watches.ts";

const require = createRequire(import.meta.url);

test("parseClaudeTranscriptBackgroundJobs tracks active background tasks and removes completed <task-notification>s", () => {
  const lines = [
    // Background Monitor (service) - still running
    JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", id: "tu-mon", name: "Monitor", input: { description: "Watch dev server logs", command: "tail -f dev.log" } },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      toolUseResult: { backgroundTaskId: "mon-1" },
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu-mon", content: "Started monitor with ID: mon-1" }] },
    }),
    // Background Agent (finite) - completed via <task-notification>
    JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", id: "tu-ag1", name: "Agent", input: { description: "Audit Phase 1", run_in_background: true } },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      toolUseResult: { backgroundTaskId: "ag-1" },
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu-ag1", content: "Launched agent ag-1" }] },
    }),
    JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content: "<task-notification><task-id>ag-1</task-id><status>completed</status><summary>Done</summary></task-notification>",
      },
    }),
    // Background Agent (finite) - still running
    JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", id: "tu-ag2", name: "Agent", input: { description: "Run E2E suite", run_in_background: true } },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      toolUseResult: { backgroundTaskId: "ag-2" },
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu-ag2", content: "Launched agent ag-2" }] },
    }),
  ];

  const active = parseClaudeTranscriptBackgroundJobs(lines.join("\n"));
  assert.deepEqual(active, [
    { name: "Watch dev server logs", class: "service" },
    { name: "Run E2E suite", class: "finite" },
  ]);
});

test("readOpenCodeActiveTerminalJobs reads running jobs from both v1 and v2 OpenCode SQLite DBs", (t) => {
  const { DatabaseSync } = require("node:sqlite") as {
    DatabaseSync: new (filePath: string) => { exec(sql: string): void; prepare(sql: string): { run(...args: unknown[]): void }; close(): void };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-jobs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // v1 schema (`part` table)
  const dbV1Path = path.join(dir, "v1.db");
  const dbV1 = new DatabaseSync(dbV1Path);
  dbV1.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
  `);
  dbV1.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?)").run(
    "p1",
    "m1",
    "sess-1",
    1000,
    JSON.stringify({ type: "tool", tool: "bash", state: { status: "running", input: { command: "pnpm dev" } } }),
  );
  dbV1.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?)").run(
    "p2",
    "m1",
    "sess-1",
    1001,
    JSON.stringify({ type: "tool", tool: "task", state: { status: "running", input: { description: "Subagent search" } } }),
  );
  dbV1.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?)").run(
    "p3",
    "m1",
    "sess-1",
    1002,
    JSON.stringify({ type: "tool", tool: "bash", state: { status: "completed", input: { command: "echo hi" } } }),
  );
  dbV1.close();

  const v1Jobs = readOpenCodeActiveTerminalJobs(dbV1Path, "sess-1");
  assert.equal(v1Jobs.length, 2);
  assert.ok(v1Jobs.some((j) => j.name === "pnpm dev" && j.class === "unknown"));
  assert.ok(v1Jobs.some((j) => j.name === "Subagent search" && j.class === "finite"));

  // v2 schema (`session_v2` + `session_message`)
  const dbV2Path = path.join(dir, "v2.db");
  const dbV2 = new DatabaseSync(dbV2Path);
  dbV2.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, seq INTEGER, type TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
  `);
  dbV2.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    "e1",
    "sess-2",
    1,
    "assistant",
    1000,
    1000,
    JSON.stringify({
      parts: [
        { type: "tool", callID: "sh-1", tool: "bash", state: { status: "running", input: { command: "pnpm build" } } },
        { type: "tool", callID: "sh-2", tool: "bash", state: { status: "running", input: { command: "pnpm test" } } },
      ],
    }),
  );
  // Synthetic completion for sh-2 -> only sh-1 remains active!
  dbV2.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    "e2",
    "sess-2",
    2,
    "synthetic",
    1010,
    1010,
    JSON.stringify({ source: "shell", shellId: "sh-2", status: "completed" }),
  );
  dbV2.close();

  const v2Jobs = readOpenCodeActiveTerminalJobs(dbV2Path, "sess-2");
  assert.deepEqual(v2Jobs, [{ name: "pnpm build", class: "unknown" }]);
});

test("job classification ladder: listening TCP port promotes shell wrapper to service; declared report_background overrides", async () => {
  const descendants = [
    { pid: 100, ppid: 50, command: "/bin/zsh -c source /u/.claude/shell-snapshots/snapshot-1.sh && eval 'pnpm dev'" },
    { pid: 101, ppid: 100, command: "node vite --port 5173" },
    { pid: 200, ppid: 50, command: "/bin/zsh -c source /u/.claude/shell-snapshots/snapshot-1.sh && eval 'pnpm build'" },
  ];
  const expanded = listeningAncestorPids(descendants, new Set([101]));
  assert.equal(expanded.has(100), true, "child listening PID bubbles up to shell wrapper");
  assert.equal(expanded.has(200), false, "sibling build wrapper not marked listening");

  const classified = classifyTerminalJobs({
    provider: "claude",
    descendants,
    listeningPids: expanded,
  });
  assert.deepEqual(classified, [
    { name: "pnpm dev", class: "service" },
    { name: "pnpm build", class: "unknown" },
  ]);

  // Explicit `report_background` declaration overrides `unknown` -> `finite`, and surfaces custom label if unmatched.
  const telemetry = new TelemetryService({
    processPollIntervalMs: 0,
    readProcesses: async () => ({
      descendantProcesses: [
        { pid: 100, ppid: 50, command: descendants[0].command, cliType: null, depth: 1 },
        { pid: 101, ppid: 100, command: descendants[1].command, cliType: null, depth: 2 },
      ],
      foregroundTool: null,
    }),
    readListeningPids: async () => new Set([101]),
  });
  telemetry.registerTerminal({ terminalId: "t1", worktreePath: "/p", provider: "claude", ptyId: 1, shellPid: 50 });
  telemetry.recordHookEvent("t1", { hook_event_name: "Stop" });
  const tracker = new AgentActivityTracker({
    telemetry,
    chat: { running: () => false, jobs: () => [] },
  });
  await tracker.refresh("t1");
  const actBefore = tracker.activity("t1")!;
  assert.equal(actBefore.work.state, "left_running", "listening dev server classifies as service -> left_running");
  assert.equal(isSettled(actBefore), true, "turn ended with only service left running is settled");

  // Agent declares a finite build explicitly via report_background -> now holding!
  tracker.declareBackgroundJob("t1", { kind: "finite", label: "macOS release build" });
  const actAfter = tracker.activity("t1")!;
  assert.equal(actAfter.work.state, "holding");
  assert.equal(isSettled(actAfter), false);
  tracker.dispose();
  telemetry.dispose();
});

test("per-adapter capabilities and honest Custom CLI process_only degradation", async () => {
  assert.equal(watchConfidenceFor("claude", false), "full");
  assert.equal(watchConfidenceFor("claude", true), "full");
  assert.equal(watchConfidenceFor("codex", false), "full");
  assert.equal(watchConfidenceFor("opencode", false), "full");
  assert.equal(watchConfidenceFor("opencode", true), "full");
  assert.equal(watchConfidenceFor("antigravity", false), "turn_only");
  assert.equal(watchConfidenceFor("antigravity", true), "turn_only");
  assert.equal(watchConfidenceFor("custom", true), "turn_only");
  assert.equal(watchConfidenceFor("custom", false), "process_only");
  assert.equal(watchConfidenceFor("shell", false), "process_only");

  assert.equal(agentSupportsMidTurnSteer("claude"), true);
  assert.equal(agentSupportsMidTurnSteer("codex"), true);
  assert.equal(agentSupportsMidTurnSteer("opencode"), false);
  assert.equal(agentSupportsMidTurnSteer("antigravity"), false);
  assert.equal(agentSupportsMidTurnSteer("custom"), false);

  assert.equal(agentTracksTurns("custom", true), true);
  assert.equal(agentTracksTurns("custom", false), false);

  // waitForNodes honors adapter capabilities (accepts custom ACP chat, rejects custom CLI terminal for turns).
  const log = new NodeEventLog();
  await assert.rejects(
    () =>
      waitForNodes(
        {
          findNode: async () => ({ kind: "terminal", id: "cli1", terminalType: "custom" }),
          log,
          isInChat: () => false,
        },
        { nodes: ["cli1"], events: ["turn_completed"], timeout_s: 0 },
      ),
    (err: Error & { code?: string }) => err.code === "unsupported_harness",
  );
  const chatWait = await waitForNodes(
    {
      findNode: async () => ({ kind: "terminal", id: "acp1", terminalType: "custom" }),
      log,
      isInChat: () => true,
    },
    { nodes: ["acp1"], events: ["turn_completed"], timeout_s: 0 },
  );
  assert.equal(chatWait.timed_out, true, "custom ACP chat accepted for turn waits");
});

test("smart notification routing: suppresses routine watched-worker finished alerts, always surfaces waiting & errored", () => {
  const notices: Array<{ kind: string; target: unknown }> = [];
  let watched = true;
  const notifier = new AttentionNotifier({
    isFocused: () => false,
    harnessOf: () => "claude",
    startedByAgent: () => false,
    isWatchedByActiveManager: (id) => watched && id === "w1",
    requestText: (n) => notices.push({ kind: n.kind, target: n.target }),
    show: () => {},
    setBadge: () => {},
  });
  notifier.configure({ prefs: { waiting: true, finished: true, failed: true, needsYou: true, workersFinished: true }, needsYouTasks: 0 });

  // Routine turn_completed on watched worker -> suppressed!
  notifier.observeTerminal("w1", { pty_alive: true, turn_state: "turn_complete" }, [{ kind: "turn_completed" }]);
  assert.equal(notices.length, 0, "routine finished alert suppressed when watched by active manager");

  // waiting_for_human -> ALWAYS surfaces!
  notifier.observeTerminal("w1", { pty_alive: true, turn_state: "awaiting_input" }, [{ kind: "waiting_for_human" }]);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, "waiting");

  // Final errored -> ALWAYS surfaces!
  notifier.observeTerminal("w1", { pty_alive: true, turn_state: "turn_complete" }, [{ kind: "errored", detail: "Quota exhausted" }]);
  assert.equal(notices.length, 2);
  assert.equal(notices[1].kind, "failed");

  // If the user typed that turn themselves, finished STILL surfaces!
  notifier.observeTerminal("w1", { pty_alive: true, turn_state: "in_turn" }, [{ kind: "turn_started" }]);
  notifier.promptTyped("w1");
  notifier.observeTerminal("w1", { pty_alive: true, turn_state: "turn_complete" }, [{ kind: "turn_completed" }]);
  assert.equal(notices.length, 3);
  assert.equal(notices[2].kind, "finished");

  // Unwatched worker -> finished surfaces normally.
  watched = false;
  notifier.observeTerminal("w1", { pty_alive: true, turn_state: "in_turn" }, [{ kind: "turn_started" }]);
  notifier.observeTerminal("w1", { pty_alive: true, turn_state: "turn_complete" }, [{ kind: "turn_completed" }]);
  assert.equal(notices.length, 4);
  assert.equal(notices[3].kind, "finished");
});

test("workOf classifies services cleanly as left_running vs finite/unknown as holding", () => {
  assert.equal(workOf([{ name: "vite", class: "service" }]).state, "left_running");
  assert.equal(workOf([{ name: "vite", class: "service" }, { name: "build", class: "finite" }]).state, "holding");
  assert.equal(workOf([]).state, "none");
});

test("Antigravity & Custom ACP chat replies work for ask and watch_node without a disk transcript, and ask suppresses duplicate watch wake", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-reply-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const deliveredToAsker: Array<{ id: string; text: string }> = [];
  const wakeDelivered: Array<{ to: string; text: string }> = [];
  const chats = new Set(["asker", "agy1"]);
  let replyText = "First reply";
  const snaps = new Map<string, { provider: string; session_id: string; worktree_path: string; chat_alive: boolean; turn_state?: string }>([
    ["agy1", { provider: "antigravity", session_id: "agy-sess", worktree_path: dir, chat_alive: true, turn_state: "in_turn" }],
    ["asker", { provider: "claude", session_id: "c-sess", worktree_path: dir, chat_alive: true, turn_state: "turn_complete" }],
  ]);

  let now = 1_000_000;
  const outbox = new WakeOutbox({
    recipient: async (id) => ({ id, name: id, running: true, inChat: true }),
    isBusy: () => false,
    hasDraft: () => false,
    deliver: async (to, text) => {
      wakeDelivered.push({ to: to.id, text });
      return { status: "delivered" };
    },
    coalesceMs: 50,
    now: () => now,
  });
  const watches = new NodeWatches({
    launchId: "launch-agy",
    outbox,
    activityOf: () => ({ life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } }),
    titleOf: (id) => (id === "agy1" ? "Antigravity Worker" : id),
    settleDelayMs: 0,
    now: () => now,
  });
  t.after(() => {
    watches.dispose();
    outbox.stop();
  });

  const api = new ApiServer({
    getWindow: () => null,
    wireStatePath: path.join(dir, "wire-state.json"),
    telemetryService: { getTerminalSnapshot: (id: string) => snaps.get(id) ?? null, axiomWorkers: () => [] },
    tasks: { spokenTo: () => {} },
    recordAgentPrompt: () => {},
    watches,
    wakeOutbox: outbox,
    chat: {
      running: (id: string) => chats.has(id),
      send: (id: string, text: string) => {
        deliveredToAsker.push({ id, text });
        return true;
      },
      steers: () => false,
      lastReply: (id: string) => (id === "agy1" ? { text: replyText, turn: "msg-2" } : null),
    },
  } as unknown as ConstructorParameters<typeof ApiServer>[0]);
  t.after(() => api.stop?.());

  // Override findNode so wireAsks.answer can locate the asker without a BrowserWindow.
  (api as unknown as { findNode: (id: string) => Promise<unknown> }).findNode = async (id: string) => ({
    kind: "terminal",
    id,
    ptyId: null,
    terminalType: id === "agy1" ? "antigravity" : "claude",
    worktreePath: dir,
  });

  // readReplySummary returns live Antigravity chat reply even with no disk transcript.
  replyText = "Antigravity live answer from ACP chat!";
  assert.equal(api.readReplySummary("agy1"), "Antigravity live answer from ACP chat!");

  // Register both a watch AND an ask for the same (asker, agy1, ep 1): ask wins and suppresses watch wake!
  watches.notePromptSent("agy1");
  watches.register({
    subscriberId: "asker",
    targetId: "agy1",
    targetTitle: "Antigravity Worker",
    workdesk: "wd",
    sinceEpisode: 1,
    confidence: "turn_only",
  });
  const wireAsks = (api as unknown as {
    wireAsks: {
      register(a: object): void;
      started(id: string): void;
      turnEnded(targetId: string): Promise<void>;
    };
  }).wireAsks;
  // Speed up settle wait in WireAsks for unit test.
  (wireAsks as unknown as { deps: { wait: (ms: number) => Promise<void> } }).deps.wait = async () => {};
  wireAsks.register({
    id: "ask-agy-1",
    askerId: "asker",
    askerTitle: "Manager",
    targetId: "agy1",
    targetTitle: "Antigravity Worker",
    question: "What did you find?",
    cwd: dir,
    at: now,
  });
  replyText = "Old reply before ask";
  wireAsks.started("ask-agy-1");
  replyText = "Fresh Antigravity ACP answer!";

  await wireAsks.turnEnded("agy1");
  assert.equal(deliveredToAsker.length, 1);
  assert.match(deliveredToAsker[0].text, /Fresh Antigravity ACP answer!/);

  // Now watch observes the same episode 1 ending -> suppressed because ask already answered (asker, agy1:1)!
  watches.observeActivity(
    "agy1",
    { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } },
    [{ kind: "turn_completed" }],
  );
  now += 100;
  await outbox.flush();
  assert.equal(wakeDelivered.length, 0, "duplicate watch wake suppressed after ask answered the same episode");
});
