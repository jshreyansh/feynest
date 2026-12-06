import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ChatEvent } from "../shared/chat-events";
import { codexJobOutput, codexJobsListed, createCodexStreamState, parseCodexMessage, type CodexStreamState } from "../shared/chat-stream-codex";
import { replayChat } from "../shared/chat-transcript";
import { startCodexDriver } from "../electron/manager-chat/drivers";

/*
 * Codex's background terminals (T-3), from what codex-cli 0.172.0 sent
 * live (tests/fixtures/chat-jobs/codex-*.jsonl: the server's lines, with
 * the answers to Feynest's thread/backgroundTerminals/* requests).
 */

type Json = Record<string, unknown>;

function fixture(name: string): Json[] {
  return readFileSync(new URL(`./fixtures/chat-jobs/${name}`, import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Json);
}

const isList = (line: Json) => typeof line.result === "object" && line.result !== null && Array.isArray((line.result as Json).data);

/** Feeds lines as the driver does: notifications to the parser, list answers to codexJobsListed. */
function feed(state: CodexStreamState, lines: Json[], onLine?: (line: Json) => void): ChatEvent[] {
  const events: ChatEvent[] = [];
  lines.forEach((line, i) => {
    onLine?.(line);
    const at = new Date(Date.UTC(2026, 10, 30, 10, 0, i)).toISOString();
    if (typeof line.method === "string") events.push(...parseCodexMessage(state, line, at));
    else if (isList(line)) events.push(...codexJobsListed(state, line.result, at));
  });
  return events;
}

const jobEvents = (events: ChatEvent[]) => events.filter((e) => e.kind === "job" || e.kind === "jobs_running");

test("background terminals become jobs once the turn ends without them, and end as Codex reports", () => {
  const lines = fixture("codex-background-terminals.jsonl");
  const state = createCodexStreamState();
  const turnEnd = lines.findIndex((l) => l.method === "turn/completed");

  // During the turn: commands only, no job yet (nothing was listed but an empty list).
  const during = feed(state, lines.slice(0, turnEnd));
  assert.deepEqual(jobEvents(during), []);
  // The tool card for each command is open and has no result while it runs.
  assert.equal(during.filter((e) => e.kind === "block_start" && e.toolCallId?.startsWith("exec-")).length, 3);
  assert.equal(during.filter((e) => e.kind === "tool_result").length, 0);

  const ended = feed(state, [lines[turnEnd]]);
  assert.ok(ended.some((e) => e.kind === "turn_ended"));
  assert.equal(state.wantJobs, true, "the turn's end asks for the list");

  // The first list after the turn: all three, by the command as the agent wrote it.
  const firstList = lines.findIndex((l, i) => i > turnEnd && isList(l));
  const listed = feed(state, [lines[firstList]]);
  assert.deepEqual(
    listed.map((e) => (e.kind === "job" ? [e.job.id, e.job.name, e.job.kind, e.job.state, e.job.canStop, e.job.toolCallId] : e.kind)),
    [
      ["66027", "python3 -m http.server 0", "shell", "running", true, "exec-7ae8dbeb-fd9e-453e-9826-cf32175d46ae"],
      ["77699", "sleep 25", "shell", "running", true, "exec-54ed61c1-c38b-4ad4-98b8-59e36c532475"],
      ["94990", "sleep 600", "shell", "running", true, "exec-c0b7ef3b-4f8e-4acb-9df0-704a8536dd4b"],
    ],
  );
  // The same list again changes nothing (and adds nothing to the chat's record).
  assert.deepEqual(feed(state, [lines[firstList + 1]]), []);
  assert.match(codexJobOutput(state, "66027") ?? "", /Serving HTTP/);

  // The rest: sleep 25 ends by itself, Feynest terminates sleep 600, clean ends the server.
  const rest = feed(state, lines.slice(firstList + 2), (line) => {
    if ((line.result as Json | undefined)?.terminated === true) state.stopRequested.add("94990");
  });
  const all = [...during, ...ended, ...listed, ...rest];
  const t = replayChat(all);
  const byId = Object.fromEntries(t.jobs.map((j) => [j.id, j]));
  assert.equal(t.jobs.length, 3);
  assert.equal(byId["77699"].state, "done");
  assert.equal(byId["77699"].exitCode, 0);
  assert.equal(byId["94990"].state, "stopped");
  assert.equal(byId["94990"].cutOff, undefined, "a requested Stop is not a failure");
  assert.equal(byId["66027"].state, "stopped", "clean kills it: exit -1");
  assert.equal(byId["66027"].exitCode, -1);
  assert.ok(t.jobs.every((j) => j.endedAt && j.startedAt));
  assert.equal(state.runningJobs.size, 0);
  // Each command's card got its result when its process ended.
  assert.equal(all.filter((e) => e.kind === "tool_result").length, 3);
  // Its output stays to read after it ended.
  assert.match(codexJobOutput(state, "66027") ?? "", /Serving HTTP on/);
});

test("a command the agent waits on is never a job; the one it went on without is", () => {
  const lines = fixture("codex-ticker-terminate.jsonl");
  const state = createCodexStreamState();
  const lists = lines.map((l, i) => (isList(l) ? i : -1)).filter((i) => i >= 0);
  // Listed right as the ticker started: the agent may still wait on it.
  const first = feed(state, lines.slice(0, lists[0] + 1));
  assert.deepEqual(jobEvents(first), []);
  // Then it started `sleep 3` and waited: the ticker is a job, `sleep 3` (also listed) isn't.
  const upToSleep = lines.findIndex((l) => (l.params as Json | undefined)?.item && ((l.params as Json).item as Json).command === "/bin/zsh -lc 'sleep 3; echo fg-done'");
  const next = feed(state, lines.slice(lists[0] + 1, lists.find((i) => i > upToSleep)! + 1));
  assert.deepEqual(
    jobEvents(next).map((e) => (e.kind === "job" ? [e.job.id, e.job.name] : e.kind)),
    [["47550", "for i in $(seq 1 200); do echo tick $i; sleep 1; done"]],
  );
  const rest = feed(state, lines.slice(lists.find((i) => i > upToSleep)! + 1), (line) => {
    if ((line.result as Json | undefined)?.terminated === true) state.stopRequested.add("47550");
    // Its output keeps coming after the turn, before it's stopped.
    if (line.method === "item/completed" && ((line.params as Json).item as Json).id === "exec-76c9c531-01f2-488b-ba88-76dfaa0d82fa") {
      assert.match(codexJobOutput(state, "47550") ?? "", /^tick 2\n[^]*tick 22\n$/);
    }
  });
  const t = replayChat([...first, ...next, ...rest]);
  assert.deepEqual(
    t.jobs.map((j) => [j.id, j.state, j.cutOff, j.exitCode]),
    [["47550", "stopped", undefined, -1]],
  );
  // Stopped after its turn: its call gets its result, and no turn starts that never ends.
  assert.equal(t.running, false);
  assert.ok(t.messages.some((m) => m.role === "assistant" && m.parts.some((p) => p.type === "tool" && p.callId === "exec-76c9c531-01f2-488b-ba88-76dfaa0d82fa" && p.status !== "running")));
  assert.ok(!jobEvents(rest).some((e) => e.kind === "job" && e.job.id === "34694"), "sleep 3 never shows as a job");
  // The whole output, from its end, the first line too.
  assert.match(codexJobOutput(state, "47550") ?? "", /^tick 1\n/);
});

test("a job missing from the list has ended; an older list doesn't bring it back", () => {
  const state = createCodexStreamState();
  const entry = { itemId: "exec-a", processId: "11", command: "sleep 9", cwd: "/tmp", osPid: null, cpuPercent: null, rssKb: null };
  // A thread rejoined: its start wasn't seen, and no turn runs.
  const [job] = codexJobsListed(state, { data: [entry] }, "2026-11-30T10:00:00.000Z");
  assert.equal(job.kind === "job" && job.job.name, "sleep 9");
  const gone = codexJobsListed(state, { data: [] }, "2026-11-30T10:00:10.000Z");
  assert.deepEqual(gone, [{ kind: "jobs_running", ids: [], at: "2026-11-30T10:00:10.000Z" }]);
  let t = replayChat([job, ...gone]);
  assert.equal(t.jobs[0].state, "done");
  t = replayChat(codexJobsListed(state, { data: [entry] }), t);
  assert.equal(t.jobs[0].state, "done");
  // While a turn runs, a process whose start wasn't seen waits to be listed again.
  const busy = createCodexStreamState();
  busy.turnId = "turn-1";
  assert.deepEqual(codexJobsListed(busy, { data: [{ ...entry, itemId: "exec-b", processId: "12" }] }), []);
});

/** A stand-in for `codex app-server`: lines Feynest writes, and lines to send back. */
function fakeCodex() {
  const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: () => boolean };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => {
    setImmediate(() => child.emit("exit", null));
    return true;
  };
  const sent: Json[] = [];
  const waiting: Array<{ method: string; resolve: (m: Json) => void }> = [];
  let buffer = "";
  child.stdin.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    let n;
    while ((n = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, n)) as Json;
      buffer = buffer.slice(n + 1);
      sent.push(message);
      const i = waiting.findIndex((w) => w.method === message.method);
      if (i >= 0) waiting.splice(i, 1)[0].resolve(message);
    }
  });
  const next = (method: string) =>
    new Promise<Json>((resolve) => {
      const seen = sent.find((m) => m.method === method && !(m as { taken?: boolean }).taken);
      if (seen) {
        (seen as { taken?: boolean }).taken = true;
        resolve(seen);
      } else waiting.push({ method, resolve: (m) => ((m as { taken?: boolean }).taken = true, resolve(m)) });
    });
  const send = (message: Json) => child.stdout.write(`${JSON.stringify(message)}\n`);
  const answer = async (method: string, result: unknown) => {
    const request = await next(method);
    send({ id: request.id, result });
    return request;
  };
  return { child: child as unknown as ChildProcessWithoutNullStreams, send, answer, next, sent };
}

test("the driver lists background terminals after the turn, stops one with terminate, and holds its output", async () => {
  const lines = fixture("codex-background-terminals.jsonl");
  const fake = fakeCodex();
  const events: ChatEvent[] = [];
  const driver = startCodexDriver({
    command: "codex",
    bridgeArgs: [],
    cwd: "/tmp/t3-codex/work",
    env: {},
    sessionId: null,
    spawn: () => fake.child,
    emit: (event) => events.push(event),
  });
  await fake.answer("initialize", {});
  await fake.answer("thread/start", { thread: { id: "01a228bf-d401-7042-a449-15ff37627864" } });
  await fake.answer("model/list", { data: [] });
  await fake.answer("account/rateLimits/read", {});

  const turnEnd = lines.findIndex((l) => l.method === "turn/completed");
  for (const line of lines.slice(0, turnEnd + 1)) if (typeof line.method === "string") fake.send(line);
  // Shortly after the turn's end, Feynest asks for the list.
  const firstList = lines.findIndex((l, i) => i > turnEnd && isList(l));
  const asked = await fake.answer("thread/backgroundTerminals/list", lines[firstList].result);
  assert.deepEqual(asked.params, { threadId: "01a228bf-d401-7042-a449-15ff37627864" });
  await new Promise((r) => setTimeout(r, 20));
  const t = replayChat(events);
  assert.deepEqual(
    t.jobs.map((j) => [j.id, j.state]),
    [
      ["66027", "running"],
      ["77699", "running"],
      ["94990", "running"],
    ],
  );
  assert.match(driver.jobOutput?.("66027") ?? "", /Serving HTTP/);

  // Stop: Codex's terminate, by process id; the end comes as the command's end.
  driver.stopJob?.("94990");
  const terminate = await fake.answer("thread/backgroundTerminals/terminate", { terminated: true });
  assert.deepEqual(terminate.params, { threadId: "01a228bf-d401-7042-a449-15ff37627864", processId: "94990" });
  fake.send(lines.find((l) => l.method === "item/completed" && ((l.params as Json).item as Json).id === "exec-c0b7ef3b-4f8e-4acb-9df0-704a8536dd4b")!);
  await new Promise((r) => setTimeout(r, 20));
  const stopped = replayChat(events).jobs.find((j) => j.id === "94990");
  assert.equal(stopped?.state, "stopped");
  assert.equal(stopped?.cutOff, undefined, "a requested stop is not an interruption");

  // A process Codex didn't end is no longer shown as stopping.
  driver.stopJob?.("66027");
  await fake.answer("thread/backgroundTerminals/terminate", { terminated: false });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(events.some((e) => e.kind === "job" && e.job.id === "66027" && e.job.stopping === false));
  // A job it doesn't know isn't sent to Codex at all.
  const before = fake.sent.length;
  driver.stopJob?.("nope");
  assert.equal(fake.sent.length, before);

  driver.stop();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(events.some((e) => e.kind === "exited"));
});
