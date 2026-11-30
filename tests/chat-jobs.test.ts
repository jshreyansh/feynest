import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_JOBS, countJobs, cutOffAll, patchJob, readableAgentLog, settleRunning, type ChatJob } from "../shared/chat-jobs";
import { replayChat } from "../shared/chat-transcript";

const shell = (id: string, extra: Partial<ChatJob> = {}) => ({ id, kind: "shell" as const, name: `cmd ${id}`, canStop: true, ...extra });

test("a job is created when first seen, and changed after", () => {
  let jobs = patchJob([], shell("a"), "2026-11-30T10:00:00.000Z");
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].state, "running");
  assert.equal(jobs[0].startedAt, "2026-11-30T10:00:00.000Z");
  jobs = patchJob(jobs, { id: "a", state: "failed", exitCode: 2 }, "2026-11-30T10:01:00.000Z");
  assert.equal(jobs[0].state, "failed");
  assert.equal(jobs[0].exitCode, 2);
  assert.equal(jobs[0].endedAt, "2026-11-30T10:01:00.000Z");
  assert.equal(jobs[0].name, "cmd a");
});

test("an ended job stays ended when a late report says it runs", () => {
  let jobs = patchJob([], shell("a"));
  jobs = patchJob(jobs, { id: "a", state: "done" });
  jobs = patchJob(jobs, { id: "a", state: "running" });
  assert.equal(jobs[0].state, "done");
});

test("the agent's full list ends whatever running job isn't in it", () => {
  let jobs = patchJob(patchJob([], shell("a")), shell("b"));
  jobs = patchJob(jobs, { id: "b", stopping: true });
  jobs = settleRunning(jobs, [], "2026-11-30T10:02:00.000Z");
  assert.deepEqual(
    jobs.map((j) => [j.id, j.state, j.stopping]),
    [
      ["a", "done", undefined],
      ["b", "stopped", undefined],
    ],
  );
  assert.equal(jobs[0].endedAt, "2026-11-30T10:02:00.000Z");
});

test("the list keeps jobs it names running", () => {
  const jobs = settleRunning(patchJob([], shell("a")), ["a"]);
  assert.equal(jobs[0].state, "running");
});

test("when the agent exits, what it ran is cut off", () => {
  const jobs = cutOffAll(patchJob(patchJob([], shell("a")), { ...shell("b"), state: "done" }));
  assert.deepEqual(
    jobs.map((j) => [j.state, j.cutOff]),
    [
      ["stopped", true],
      ["done", undefined],
    ],
  );
});

test("old finished jobs go first, running ones stay", () => {
  let jobs: ChatJob[] = patchJob([], shell("keep"));
  for (let i = 0; i < MAX_JOBS + 5; i++) jobs = patchJob(jobs, { ...shell(`j${i}`), state: "done" });
  assert.equal(jobs.length, MAX_JOBS);
  assert.equal(jobs[0].id, "keep");
  assert.equal(jobs[jobs.length - 1].id, `j${MAX_JOBS + 4}`);
});

test("counts for the closed bar", () => {
  let jobs = patchJob([], shell("a", { awaited: true }));
  jobs = patchJob(jobs, { id: "m", kind: "monitor", name: "watch", canStop: true });
  jobs = patchJob(jobs, { id: "g", kind: "agent", name: "Explore", canStop: false });
  jobs = patchJob(jobs, { ...shell("d"), state: "done" });
  jobs = patchJob(jobs, { ...shell("f"), state: "failed" });
  assert.deepEqual(countJobs(jobs), { awaited: 1, shells: 1, monitors: 1, agents: 1, other: 0, done: 1, failed: 1 });
});

test("the transcript folds job events, and an exit cuts running jobs off", () => {
  const t = replayChat([
    { kind: "job", job: shell("a") },
    { kind: "job", job: shell("b") },
    { kind: "jobs_running", ids: ["b"] },
    { kind: "exited", code: 0 },
  ]);
  assert.deepEqual(
    t.jobs.map((j) => [j.id, j.state, j.cutOff]),
    [
      ["a", "done", undefined],
      ["b", "stopped", true],
    ],
  );
});

test("a subagent's log reads as what it did", () => {
  const log = [
    'ntId":"a0bb","cut":"half a line from the start of the tail"}',
    JSON.stringify({ type: "api-request", params: { model: "x" } }),
    JSON.stringify({ isSidechain: true, message: { role: "assistant", content: [{ type: "text", text: "Counting." }, { type: "tool_use", name: "Bash", input: { command: "ls /tmp | wc -l", description: "Count" } }] } }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: "39" }] } }),
    JSON.stringify({ isSidechain: true, message: { role: "assistant", content: [{ type: "tool_use", name: "SubagentHandback", input: { message: "39" } }] } }),
  ].join("\n");
  assert.equal(readableAgentLog(log), "Counting.\n› Bash ls /tmp | wc -l\n→ 39");
  assert.equal(readableAgentLog("tick 1\ntick 2\n"), null);
});
