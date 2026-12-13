import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChatJob } from "../shared/chat-jobs";
import type { Task } from "../shared/task";
import {
  FINISHED_SHOWN,
  RECENT_MS,
  buildJobBar,
  canTile,
  formatDuration,
  jobItem,
  lastLines,
  tasksOf,
  workersOf,
  type WorkerInput,
} from "../src/toolbar/chat/jobBarModel";

const NOW = Date.parse("2026-11-30T12:00:00.000Z");
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();

const job = (id: string, extra: Partial<ChatJob> = {}): ChatJob => ({
  id,
  kind: "shell",
  name: `cmd ${id}`,
  state: "running",
  canStop: true,
  startedAt: ago(60),
  ...extra,
});
const ended = (id: string, endedSecondsAgo: number, extra: Partial<ChatJob> = {}) =>
  job(id, { state: "done", startedAt: ago(endedSecondsAgo + 30), endedAt: ago(endedSecondsAgo), ...extra });

const groupsOf = (view: ReturnType<typeof buildJobBar>) => Object.fromEntries(view.groups.map((g) => [g.group, g.items.map((i) => i.key)]));

test("nothing running and nothing recent: the bar is hidden", () => {
  assert.equal(buildJobBar({ jobs: [], now: NOW }).hidden, true);
  // Finished long ago, and fine: nothing to say.
  assert.equal(buildJobBar({ jobs: [ended("old", RECENT_MS / 1000 + 60)], now: NOW }).hidden, true);
  // Finished a minute ago: still shown.
  assert.equal(buildJobBar({ jobs: [ended("fresh", 60)], now: NOW }).hidden, false);
  // Failed long ago and not dismissed: still shown.
  assert.equal(buildJobBar({ jobs: [ended("bad", 99_999, { state: "failed", exitCode: 2 })], now: NOW }).hidden, false);
});

test("groups: waiting on, running, agents/workers/tasks, finished", () => {
  const view = buildJobBar({
    jobs: [
      job("e2e", { awaited: true }),
      job("dev"),
      job("watch", { kind: "monitor", detail: "4 events" }),
      job("explore", { kind: "agent", canStop: false }),
      job("flow", { kind: "workflow" }),
      ended("tc", 30, { state: "failed", exitCode: 2 }),
      ended("test", 20),
    ],
    workers: [{ id: "w1", name: "Codex", type: "codex", state: "active" }],
    tasks: [{ id: "t3", n: 3, title: "Background job cards", column: "working", partsDone: 2, partsTotal: 5 }],
    now: NOW,
  });
  assert.deepEqual(groupsOf(view), {
    waiting: ["job:e2e"],
    running: ["job:dev", "job:watch"],
    delegated: ["job:explore", "job:flow", "worker:w1", "task:t3"],
    finished: ["job:tc", "job:test"],
  });
  assert.deepEqual(
    view.groups.map((g) => g.group),
    ["waiting", "running", "delegated", "finished"],
  );
});

test("counts: kinds include what's waited on; workers and tasks counted apart", () => {
  const { counts } = buildJobBar({
    jobs: [
      job("e2e", { awaited: true }),
      job("dev"),
      job("watch", { kind: "monitor" }),
      job("explore", { kind: "agent" }),
      job("x", { kind: "other" }),
      ended("a", 10),
      ended("b", 10),
      ended("c", 10, { state: "failed" }),
      ended("d", 10, { state: "stopped", cutOff: true }),
      ended("e", 10, { state: "stopped" }),
    ],
    workers: [
      { id: "w1", name: "a", type: "codex", state: "active" },
      { id: "w2", name: "b", type: "claude", state: "attention" },
      { id: "w3", name: "c", type: "claude", state: "idle" },
    ],
    tasks: [{ id: "t", n: 1, title: "t", column: "needs", partsDone: 0, partsTotal: 0 }],
    now: NOW,
  });
  assert.deepEqual(counts, {
    waiting: 1,
    shells: 2,
    monitors: 1,
    agents: 1,
    other: 1,
    workers: 2,
    workerTypes: ["codex", "claude"],
    tasks: 1,
    // A job the person stopped ended fine; one cut off by a restart did not.
    done: 3,
    failed: 2,
    running: 5 + 2 + 1,
  });
});

test("finished: failed first, then newest; older ones fold behind +N more", () => {
  const jobs = [ended("a", 500), ended("b", 100), ended("c", 300), ended("d", 200), ended("e", 400), ended("bad", 600, { state: "failed" })];
  const view = buildJobBar({ jobs, now: NOW });
  const finished = groupsOf(view).finished;
  // The failed one always shows, and takes one of the places.
  assert.deepEqual(finished, ["job:bad", "job:b", "job:d"]);
  assert.equal(finished.length, FINISHED_SHOWN);
  assert.equal(view.folded, 3);
  // Clear takes the folded ones too.
  assert.deepEqual([...view.finishedKeys].sort(), ["job:a", "job:b", "job:bad", "job:c", "job:d", "job:e"]);

  const all = buildJobBar({ jobs, now: NOW, showAll: true });
  assert.deepEqual(groupsOf(all).finished, ["job:bad", "job:b", "job:d", "job:c", "job:e", "job:a"]);
  assert.equal(all.folded, 0);
});

test("failed ones are never folded, however many", () => {
  const jobs = [1, 2, 3, 4, 5].map((n) => ended(`f${n}`, n * 10, { state: "failed" })).concat([ended("ok", 5)]);
  const view = buildJobBar({ jobs, now: NOW });
  assert.equal(groupsOf(view).finished.length, 5);
  assert.equal(view.folded, 1);
});

test("dismissed finished jobs go; a running one can't be dismissed", () => {
  const view = buildJobBar({
    jobs: [job("dev"), ended("bad", 10, { state: "failed" })],
    dismissed: new Set(["job:bad", "job:dev"]),
    now: NOW,
  });
  assert.deepEqual(groupsOf(view), { running: ["job:dev"] });
  assert.equal(view.counts.failed, 0);
  // With only the dismissed failure, nothing is left to show.
  assert.equal(buildJobBar({ jobs: [ended("bad", 10, { state: "failed" })], dismissed: new Set(["job:bad"]), now: NOW }).hidden, true);
});

test("workers and tasks merge in: working first, idle workers last, closed tasks out", () => {
  const workers: WorkerInput[] = [
    { id: "idle", name: "Claude 2", type: "claude", state: "idle" },
    { id: "busy", name: "Codex", type: "codex", state: "active" },
    { id: "asks", name: "Claude", type: "claude", state: "attention" },
  ];
  const view = buildJobBar({
    jobs: [],
    workers,
    tasks: [
      { id: "open", n: 3, title: "Open", column: "working", partsDone: 0, partsTotal: 2 },
      { id: "needs", n: 4, title: "Needs", column: "needs", partsDone: 0, partsTotal: 0 },
      { id: "shut", n: 5, title: "Done", column: "done", partsDone: 2, partsTotal: 2 },
    ],
    now: NOW,
  });
  assert.deepEqual(groupsOf(view).delegated, ["worker:asks", "task:needs", "worker:busy", "task:open", "worker:idle"]);
  // Only idle workers: nothing is running, so the bar stays out of the way.
  assert.equal(buildJobBar({ jobs: [], workers: [workers[0]], now: NOW }).hidden, true);
});

test("a running job keeps its stop state and kind; workflows count as agents", () => {
  assert.equal(jobItem(job("w", { kind: "workflow" })).kind, "agent");
  assert.equal(jobItem(job("s", { stopping: true })).job?.stopping, true);
  assert.equal(jobItem(job("a", { kind: "agent", awaited: true })).group, "waiting");
  assert.equal(jobItem(ended("c", 1, { state: "stopped", cutOff: true })).failed, true);
});

test("Tile supports file-backed and driver-held job output", () => {
  assert.equal(canTile(jobItem(job("f", { outputFile: "/tmp/x.output" }))), true);
  assert.equal(canTile(jobItem(job("n"))), true, "driver-held output can open a read-only tile");
  // An ACP-owned job can also use the read-only output view.
  assert.equal(canTile(jobItem(job("l", { live: true }))), true);
});

test("durations read like the agents' own", () => {
  assert.equal(formatDuration(ago(40), NOW), "40s");
  assert.equal(formatDuration(ago(192), NOW), "3m 12s");
  assert.equal(formatDuration(ago(720), NOW), "12m");
  assert.equal(formatDuration(ago(7500), NOW), "2h 5m");
  assert.equal(formatDuration(undefined, NOW), null);
});

test("last lines: colours gone, carriage-return progress split, trailing blanks dropped", () => {
  assert.deepEqual(lastLines("a\n\x1b[32mok\x1b[0m\n\n"), ["a", "ok"]);
  assert.deepEqual(lastLines("1\n2\n3\n4", 2), ["3", "4"]);
  assert.deepEqual(lastLines("10%\r50%\r100%\n"), ["10%", "50%", "100%"]);
  assert.deepEqual(lastLines(null), []);
});

test("workers are the terminals an agent opened from this chat, not the person's tiles", () => {
  const projects = [
    {
      worktrees: [
        {
          terminals: [
            { id: "chat", type: "claude", title: "Claude" },
            { id: "w1", type: "codex", title: "Codex", origin: "agent" as const, parentTerminalId: "chat" },
            { id: "tile", type: "shell", title: "pnpm dev", origin: "user" as const, parentTerminalId: "chat" },
            { id: "other", type: "codex", title: "Codex", origin: "agent" as const, parentTerminalId: "elsewhere" },
            { id: "gone", type: "claude", title: "Claude", origin: "agent" as const, parentTerminalId: "chat", stashed: true },
          ],
        },
      ],
    },
  ];
  const workers = workersOf(projects, "chat", (id) => (id === "w1" ? "active" : "idle"));
  assert.deepEqual(workers, [{ id: "w1", name: "Codex", type: "codex", state: "active" }]);
});

test("tasks are the open ones this chat's terminal is on", () => {
  const base = { workdesk: "w", body: "", kind: "build", priority: "normal", folder: null, doneWhen: [], leaveAlone: "", startFrom: [], allowed: "", check: "auto", wait: "next", seen: true, requests: [], decisions: [], report: null, messages: [], history: [], updated: ago(0) };
  const tryOn = (terminal: string, state: string) => ({ id: `${terminal}-${state}`, n: 1, part: null, terminal, name: terminal, state, at: ago(10) });
  const tasks = {
    a: { ...base, id: "a", n: 3, title: "Mine", closed: null, parts: [{ id: "p1", text: "x", state: "done" }, { id: "p2", text: "y", state: "doing" }], tries: [tryOn("chat", "working")] },
    b: { ...base, id: "b", n: 4, title: "Someone else's", closed: null, parts: [], tries: [tryOn("w1", "working")] },
    c: { ...base, id: "c", n: 5, title: "Mine, closed", closed: { as: "done", at: ago(1), by: "user", how: "" }, parts: [], tries: [tryOn("chat", "working")] },
    d: { ...base, id: "d", n: 6, title: "Mine, try ended", closed: null, parts: [], tries: [tryOn("chat", "ended")] },
  } as unknown as Record<string, Task>;
  assert.deepEqual(tasksOf(tasks, "chat"), [{ id: "a", n: 3, title: "Mine", column: "working", partsDone: 1, partsTotal: 2 }]);
});
