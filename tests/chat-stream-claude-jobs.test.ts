import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { claudeSent, createClaudeStreamState, parseClaudeLine } from "../shared/chat-stream-claude";
import { replayChat, type ChatTranscript } from "../shared/chat-transcript";
import { taskNotificationReports, timelineToChatEvents } from "../shared/chat-history";
import { extractUserPromptText } from "../electron/session-scanner.ts";
import type { TimelineEvent } from "../shared/sessions";
import { isRunning } from "../shared/chat-jobs";
import { ChatEngine } from "../electron/manager-chat/chat-engine";
import type { ChatEvent } from "../shared/chat-events";

/**
 * Claude's background tasks as jobs (T-3), replayed from lines recorded live
 * on claude 2.1.332 (`-p --input-format stream-json --output-format
 * stream-json --verbose`), trimmed: tests/fixtures/chat-jobs/claude-*.jsonl.
 */

const FIXTURES = path.join(import.meta.dirname, "fixtures", "chat-jobs");

function lines(name: string): string[] {
  return fs.readFileSync(path.join(FIXTURES, name), "utf8").split("\n").filter(Boolean);
}

function parse(input: readonly string[]): ChatEvent[] {
  const state = createClaudeStreamState();
  return input.flatMap((line) => parseClaudeLine(state, line));
}

function jobsOf(name: string) {
  return replayChat(parse(lines(name))).jobs;
}

const sys = (subtype: string, fields: object) => JSON.stringify({ type: "system", subtype, ...fields, uuid: "u", session_id: "s" });

test("a background shell shows as a job and ends stopped when stop_task stops it", () => {
  const events = parse(lines("claude-shell-stop.jsonl"));
  // The list came before task_started: the job shows from it, then the start fills it in.
  const first = events.findIndex((e) => e.kind === "job");
  const running = events.findIndex((e) => e.kind === "jobs_running");
  assert.ok(first >= 0 && first < running, "a job unseen before shows before the list that names it");

  const jobs = replayChat(events).jobs;
  assert.equal(jobs.length, 1);
  const [sleep] = jobs;
  assert.equal(sleep.id, "b7mn5igj3");
  assert.equal(sleep.kind, "shell");
  assert.equal(sleep.name, "Run sleep 600 in background");
  assert.equal(sleep.toolCallId, "toolu_01246NbPzm1rPLT18qAkNHA4");
  assert.equal(sleep.canStop, true);
  assert.equal(sleep.state, "stopped");
  assert.equal(sleep.endedAt, new Date(1795980204168).toISOString());
  assert.match(sleep.outputFile ?? "", /tasks\/b7mn5igj3\.output$/);
  // Its summary is only its description again: nothing to add.
  assert.equal(sleep.summary, undefined);
  assert.equal(sleep.awaited, undefined);
});

test("a Monitor shows as a monitor though Claude reports it as local_bash, and ends when its command does", () => {
  const jobs = jobsOf("claude-monitor.jsonl");
  assert.equal(jobs.length, 1, "the Monitor call that failed validation started nothing");
  const [monitor] = jobs;
  assert.equal(monitor.kind, "monitor");
  assert.equal(monitor.name, "Watch four-tick countdown output");
  assert.equal(monitor.toolCallId, "toolu_01BHxpZmLDo9XAEp6Ro3AoA9");
  assert.equal(monitor.state, "done");
  assert.equal(monitor.summary, 'Monitor "Watch four-tick countdown output" stream ended');
  assert.equal(monitor.exitCode, undefined);
});

test("a background subagent shows as an agent with its tool calls and its report", () => {
  const events = parse(lines("claude-subagent.jsonl"));
  const progress = events.filter((e) => e.kind === "job" && e.job.detail);
  assert.ok(progress.length >= 1, "task_progress counts its tool calls");
  const [agent] = replayChat(events).jobs;
  assert.equal(agent.kind, "agent");
  assert.equal(agent.name, "List temp dir and date");
  assert.equal(agent.canStop, true);
  assert.equal(agent.state, "done");
  assert.equal(agent.detail, "1 tool call");
  assert.match(agent.summary ?? "", /contains `agent\.jsonl`/);
});

test("a failed shell keeps its exit code, and a stopped monitor and subagent end stopped", () => {
  const jobs = jobsOf("claude-mixed-stop.jsonl");
  const byName = new Map(jobs.map((j) => [j.name, j]));
  assert.equal(jobs.length, 3);

  const failed = byName.get("Fail after two seconds");
  assert.equal(failed?.kind, "shell");
  assert.equal(failed?.state, "failed");
  assert.equal(failed?.exitCode, 3);
  assert.equal(failed?.summary, 'Background command "Fail after two seconds" failed with exit code 3');

  const helper = byName.get("Slow helper");
  assert.equal(helper?.kind, "agent");
  assert.equal(helper?.state, "stopped");

  const ticker = byName.get("Endless ticker");
  assert.equal(ticker?.kind, "monitor");
  assert.equal(ticker?.state, "stopped");
});

test("no card is left running once Claude's list is empty", () => {
  for (const name of ["claude-shell-stop.jsonl", "claude-monitor.jsonl", "claude-subagent.jsonl", "claude-mixed-stop.jsonl"]) {
    const jobs = jobsOf(name);
    assert.ok(jobs.length > 0, name);
    assert.deepEqual(jobs.filter(isRunning), [], name);
  }
});

test("the list alone ends a job whose end was never reported", () => {
  const events = parse([
    sys("background_tasks_changed", { tasks: [{ task_id: "bx", task_type: "local_bash", description: "Serve the docs" }] }),
    sys("background_tasks_changed", { tasks: [] }),
  ]);
  const [job] = replayChat(events).jobs;
  assert.equal(job.name, "Serve the docs");
  assert.equal(job.state, "done");
});

test("a foreground subagent isn't a job until Claude moves it to the background", () => {
  const state = createClaudeStreamState();
  const fg = parseClaudeLine(
    state,
    sys("task_started", { task_id: "a1", tool_use_id: "toolu_a", description: "Read the docs", task_type: "local_agent", is_backgrounded: false }),
  );
  assert.deepEqual(fg.filter(e => e.kind !== "subagent_run"), []);
  assert.ok(fg.some(e => e.kind === "subagent_run" && e.patch.background === false));
  const progress = parseClaudeLine(state, sys("task_progress", { task_id: "a1", description: "x", usage: { total_tokens: 1, tool_uses: 2, duration_ms: 1 } }));
  assert.deepEqual(progress.filter(e => e.kind !== "subagent_run"), []);
  assert.ok(progress.some(e => e.kind === "subagent_run" && e.patch.usage?.toolCalls === 2));
  const moved = parseClaudeLine(state, sys("task_updated", { task_id: "a1", patch: { is_backgrounded: true } }));
  assert.equal(moved.filter(e => e.kind === "job").length, 1);
  assert.equal(moved[0].kind, "job");
  if (moved[0].kind === "job") {
    assert.equal(moved[0].job.kind, "agent");
    assert.equal(moved[0].job.name, "Read the docs");
    assert.equal(moved[0].job.toolCallId, "toolu_a");
  }
});

test("housekeeping tasks and unknown task ids give no jobs", () => {
  const state = createClaudeStreamState();
  assert.deepEqual(parseClaudeLine(state, sys("task_started", { task_id: "h1", description: "watch", task_type: "local_bash", ambient: true })), []);
  assert.deepEqual(parseClaudeLine(state, sys("task_notification", { task_id: "nobody", status: "completed", output_file: "/tmp/x", summary: "x" })), []);
  const listed = parseClaudeLine(state, sys("background_tasks_changed", { tasks: [{ task_id: "h1", task_type: "local_bash", description: "watch", ambient: true }] }));
  assert.deepEqual(listed, [{ kind: "jobs_running", ids: ["h1"] }]);
});

test("task types map to kinds, and only the ones seen to stop offer stop", () => {
  const state = createClaudeStreamState();
  const kinds = ["local_bash", "monitor_mcp", "remote_agent", "in_process_teammate", "local_workflow", "mcp_task", "local_agent"].map((type, i) => {
    const [ev] = parseClaudeLine(state, sys("task_started", { task_id: `t${i}`, description: type, task_type: type, is_backgrounded: true }));
    assert.equal(ev?.kind, "job");
    return ev?.kind === "job" ? [ev.job.kind, ev.job.canStop] : null;
  });
  assert.deepEqual(kinds, [
    ["shell", true],
    ["monitor", false],
    ["agent", false],
    ["agent", false],
    ["workflow", false],
    ["other", false],
    ["agent", true],
  ]);
});

test("awaited only when Claude says the call waits on it", () => {
  const state = createClaudeStreamState();
  const [plain] = parseClaudeLine(state, sys("task_started", { task_id: "p", description: "p", task_type: "local_agent", is_backgrounded: true }));
  const [waited] = parseClaudeLine(state, sys("task_started", { task_id: "w", description: "w", task_type: "local_agent", is_backgrounded: true, awaited: true }));
  assert.equal(plain.kind === "job" && plain.job.awaited, undefined);
  assert.equal(waited.kind === "job" && waited.job.awaited, true);
});

/** A stand-in for the claude process: what Feynest writes is kept, what it prints is ours to feed. */
class FakeClaude extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  written: Array<Record<string, any>> = [];
  stdin = new Writable({
    write: (chunk, _enc, done) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) this.written.push(JSON.parse(line));
      done();
    },
  });
  kill() {
    this.emit("exit", null);
    return true;
  }
  print(line: string) {
    this.stdout.write(`${line}\n`);
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function engineWithClaude() {
  const child = new FakeClaude();
  const events: ChatEvent[] = [];
  const logged: string[] = [];
  const engine = new ChatEngine({
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: (_id, event) => events.push(event),
    now: () => new Date("2026-11-30T10:00:00Z"),
    log: (line) => logged.push(line),
  });
  return { child, events, logged, engine, started: engine.start({ terminalId: "t1", agent: "claude", cwd: "/tmp/t3", sessionId: null }) };
}

test("stopping a job sends Claude's stop_task, and the job ends when Claude says so", async () => {
  const { child, events, engine, started } = engineWithClaude();
  await started;
  const recorded = lines("claude-shell-stop.jsonl");
  const stopAt = recorded.findIndex((l) => l.includes('"task_updated"'));
  for (const line of recorded.slice(0, stopAt)) child.print(line);
  await tick();

  const job = events.find((e) => e.kind === "job");
  assert.ok(job?.at, "the driver stamps when a job event arrived");
  assert.deepEqual(engine.jobs("t1").map((j) => [j.id, j.state]), [["b7mn5igj3", "running"]]);

  assert.equal(engine.stopJob("t1", "b7mn5igj3"), true);
  const stop = child.written.find((m) => m.request?.subtype === "stop_task");
  assert.deepEqual(stop?.request, { subtype: "stop_task", task_id: "b7mn5igj3" });
  assert.equal(engine.jobs("t1")[0].stopping, true);

  // What Claude answered live, with the request id Feynest sent.
  for (const line of recorded.slice(stopAt)) {
    const msg = JSON.parse(line);
    if (msg.type === "control_response") msg.response.request_id = stop?.request_id;
    child.print(JSON.stringify(msg));
  }
  await tick();
  const [ended] = engine.jobs("t1");
  assert.equal(ended.state, "stopped");
  assert.equal(ended.stopping, undefined);
});

test("a stop Claude refuses leaves the job running and no longer stopping", async () => {
  const { child, engine, started, logged } = engineWithClaude();
  await started;
  child.print(sys("task_started", { task_id: "b1", tool_use_id: "toolu_1", description: "Serve", task_type: "local_bash", is_backgrounded: true }));
  await tick();
  assert.equal(engine.stopJob("t1", "b1"), true);
  const stop = child.written.find((m) => m.request?.subtype === "stop_task");
  child.print(JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: stop?.request_id, error: "stop_task is not supported in this context" } }));
  await tick();
  const [job] = engine.jobs("t1");
  assert.equal(job.state, "running");
  assert.equal(job.stopping, false);
  assert.ok(logged.some((l) => l.includes("stop_task b1 refused")));
});

test("a job Claude can't stop is never sent a stop", async () => {
  const { child, engine, started } = engineWithClaude();
  await started;
  child.print(sys("task_started", { task_id: "w1", description: "Flow", task_type: "local_workflow" }));
  await tick();
  assert.equal(engine.stopJob("t1", "w1"), false);
  assert.equal(child.written.some((m) => m.request?.subtype === "stop_task"), false);
});


test("recorded Claude shell exposes its live output file before the end notification", () => {
  const recorded = lines("claude-shell-stop.jsonl");
  const end = recorded.findIndex((line) => line.includes('"task_updated"'));
  const events = parse(recorded.slice(0, end));
  const [job] = replayChat(events).jobs;
  assert.equal(job.state, "running");
  assert.equal(job.canStop, true);
  assert.equal(job.toolCallId, "toolu_01246NbPzm1rPLT18qAkNHA4");
  assert.match(job.outputFile ?? "", /tasks\/b7mn5igj3\.output$/);
  assert.ok(events.some((event) => event.kind === "tool_result" && event.output.includes("Output is being written to:")), "the transcript still gets the complete tool result");
});

test("Claude shell output references must match the known task, caller, and task file", () => {
  const state = createClaudeStreamState();
  parseClaudeLine(state, sys("task_started", { task_id: "b1", task_type: "local_bash", tool_use_id: "toolu_1", description: "Serve" }));
  const result = (id: string, file: string, caller = "toolu_1", isError = false) => parseClaudeLine(state, JSON.stringify({
    type: "user", message: { content: [{ type: "tool_result", tool_use_id: caller, is_error: isError, content: `Command running in background with ID: ${id}. Output is being written to: ${file}. You will be notified when it completes.` }] },
  }));
  for (const events of [
    result("unknown", "/tmp/tasks/unknown.output"),
    result("b1", "/tmp/tasks/b1.output", "wrong-caller"),
    result("b1", "/tmp/tasks/b1.output", "toolu_1", true),
    result("b1", "/tmp/tasks/other.output"),
    result("b1", "/tmp/../tasks/b1.output"),
    result("b1", "relative/tasks/b1.output"),
  ]) assert.ok(!events.some((event) => event.kind === "job"));
  const valid = result("b1", "/tmp/a folder/tasks/b1.output");
  assert.equal(valid.find((event) => event.kind === "job")?.job.outputFile, "/tmp/a folder/tasks/b1.output");
});

/**
 * Turns a background job started (T-3): Claude takes a turn on its own
 * when a Monitor reports or a job ends, and its stream has no line for
 * what woke it but the turn's result names it (`origin`). Recorded live on
 * claude 2.1.332; the person's first message was sent before the lines.
 */
function chatOf(name: string, upTo?: (line: string) => boolean): ChatTranscript {
  const state = createClaudeStreamState();
  claudeSent(state);
  const recorded = lines(name);
  const end = upTo ? recorded.findIndex(upTo) : recorded.length;
  return replayChat(recorded.slice(0, end < 0 ? recorded.length : end).flatMap((line) => parseClaudeLine(state, line)));
}

const shape = (t: ChatTranscript) => t.messages.map((m) => (m.role === "note" ? `note:${m.kind}:${m.text ?? ""}` : m.role));

test("each Monitor event that wakes Claude is a note before its reply, counted on the monitor", () => {
  const t = chatOf("claude-monitor.jsonl");
  const event = ["note:background:Watch four-tick countdown output", "assistant"];
  assert.deepEqual(shape(t), [
    "assistant",
    ...event,
    ...event,
    ...event,
    ...event,
    'note:background:Monitor "Watch four-tick countdown output" stream ended',
    "assistant",
  ]);
  assert.equal(t.jobs[0].detail, "4 events");
});

test("the note shows as the woken turn begins, before Claude says what woke it", () => {
  // Up to the first woken turn's result: its reply is there, its origin isn't yet.
  let results = 0;
  const t = chatOf("claude-monitor.jsonl", (line) => line.startsWith('{"type":"result"') && ++results === 2);
  assert.deepEqual(shape(t), ["assistant", "note:background:", "assistant"]);
});

test("a subagent's end that wakes Claude is a note with its name, not its whole report", () => {
  const t = chatOf("claude-subagent.jsonl");
  assert.deepEqual(shape(t), ["assistant", "note:background:List temp dir and date", "assistant"]);
});

test("with a monitor and a subagent, each woken turn names what woke it", () => {
  const t = chatOf("claude-mixed-stop.jsonl");
  assert.deepEqual(shape(t), [
    "assistant",
    // A tick of the monitor, though the helper had just been stopped.
    "note:background:Endless ticker",
    "assistant",
    // The helper's stop, by its run id.
    "note:background:Slow helper",
    "assistant",
    // A tick that came after the monitor was stopped: no running monitor to give it to.
    "note:background:",
    "assistant",
  ]);
  assert.equal(t.jobs.find((j) => j.kind === "monitor")?.detail, "1 event");
});

test("a turn the person started has no note, and a send-less turn something else started loses its note", () => {
  const assistant = (id: string) => JSON.stringify({ type: "assistant", message: { id, role: "assistant", content: [{ type: "text", text: "hi" }] }, parent_tool_use_id: null, uuid: `u-${id}` });
  const result = (origin?: object) => JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "hi", uuid: "r", ...(origin ? { origin } : {}) });

  const state = createClaudeStreamState();
  claudeSent(state);
  const theirs = [assistant("m1"), result()].flatMap((l) => parseClaudeLine(state, l));
  assert.equal(theirs.some((e) => e.kind === "background_report"), false);

  // Another session's message (a peer), say: not a background job's report.
  const other = replayChat([assistant("m2"), result({ kind: "peer" })].flatMap((l) => parseClaudeLine(state, l)));
  assert.deepEqual(shape(other), ["assistant"]);
});

test("a woken turn the start missed still gets its note, before its reply", () => {
  const state = createClaudeStreamState();
  // A message the person sent mid-turn that the running turn took in: counted, but no turn of its own.
  claudeSent(state);
  const events = [
    JSON.stringify({ type: "assistant", message: { id: "m1", role: "assistant", content: [{ type: "text", text: "ok" }] }, parent_tool_use_id: null, uuid: "u1" }),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok", uuid: "r1", origin: { kind: "task-notification", producer: "session-task" } }),
  ].flatMap((l) => parseClaudeLine(state, l));
  assert.deepEqual(shape(replayChat(events)), ["note:background:", "assistant"]);
});

test("the driver counts the person's message: their turn gets no note", async () => {
  const { child, events, engine, started } = engineWithClaude();
  await started;
  engine.send("t1", "hello");
  child.print(JSON.stringify({ type: "assistant", message: { id: "m1", role: "assistant", content: [{ type: "text", text: "hi" }] }, parent_tool_use_id: null, uuid: "u1" }));
  child.print(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "hi", uuid: "r1" }));
  // Then a Monitor event wakes it.
  child.print(JSON.stringify({ type: "assistant", message: { id: "m2", role: "assistant", content: [{ type: "text", text: "ok" }] }, parent_tool_use_id: null, uuid: "u2" }));
  child.print(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok", uuid: "r2", origin: { kind: "task-notification", producer: "session-task" } }));
  await tick();
  const reports = events.filter((e) => e.kind === "background_report");
  assert.equal(reports.length, 1);
  assert.equal(reports[0].kind === "background_report" && reports[0].id, "bg-u2");
});

/** A session file's lines as the replay timeline reads them (electron/session-scanner.ts). */
function timelineOf(name: string): TimelineEvent[] {
  const out: TimelineEvent[] = [];
  for (const line of lines(name)) {
    const raw = JSON.parse(line) as Record<string, any>;
    const at = { index: out.length, timestamp: raw.timestamp as string };
    if (raw.type === "user") out.push({ ...at, type: "user_prompt", textPreview: extractUserPromptText(raw) });
    if (raw.type === "assistant") {
      const text = (raw.message.content as Array<{ text?: string }>).map((b) => b.text ?? "").join("");
      out.push({ ...at, type: "assistant_text", textPreview: text }, { index: out.length + 1, timestamp: at.timestamp, type: "turn_complete", textPreview: "" });
    }
  }
  return out;
}

test("history: Claude's task notifications are notes with what reported, not the person's messages", () => {
  const t = replayChat(timelineToChatEvents(timelineOf("claude-session-task-notifications.jsonl")));
  assert.deepEqual(shape(t), [
    `note:background:Background command "Wait for the count to finish, then read the terminal's output" completed (exit code 0)`,
    'note:background:Monitor event: "tick lines from the 200-tick background job" · tick 18',
    "assistant",
    "note:background:Background shell command didn't finish before the previous session ended",
  ]);
  // What Claude Code adds after the event and summary, for the model, never shows.
  const all = JSON.stringify(t.messages);
  assert.doesNotMatch(all, /PushNotification|No completion record|task-id|output-file/);
});

test("taskNotificationReports reads each notification in a message, and only notifications", () => {
  assert.equal(taskNotificationReports("fix the <task-notification> parser"), null);
  assert.deepEqual(
    taskNotificationReports(
      '<task-notification>\n<task-id>b1</task-id>\n<summary>Monitor event: "logs"</summary>\n<event>line one\nline two</event>\nIf this event is something the user would act on now, send a PushNotification.\n</task-notification>\n' +
        '<task-notification>\n<task-id>b2</task-id>\n<status>failed</status>\n<summary>Background command "build" failed with exit code 2</summary>\n</task-notification>',
    ),
    ['Monitor event: "logs" · line one line two', 'Background command "build" failed with exit code 2'],
  );
  const long = taskNotificationReports(`<task-notification><summary>s</summary><event>${"x".repeat(1000)}</event></task-notification>`);
  assert.equal(long?.[0].length, 300);
});
