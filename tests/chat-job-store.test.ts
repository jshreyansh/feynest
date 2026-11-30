import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chatJobStore } from "../electron/manager-chat/job-store";
import type { ChatJob } from "../shared/chat-jobs";

test("restart retains job metadata and marks unconfirmed jobs disconnected without native Stop", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-jobs-"));
  const file = path.join(dir, "jobs.json");
  const errors: string[] = [];
  try {
    const store = chatJobStore(file, (s) => errors.push(s));
    const jobs: ChatJob[] = [
      { id: "live", kind: "shell", name: "ticker", state: "running", canStop: true, stopping: true, outputFile: "/tmp/job.output" },
      { id: "done", kind: "shell", name: "finished", state: "done", canStop: true, exitCode: 0 },
    ];
    store.set("chat-1", jobs);
    assert.equal(store.get("chat-1")[0].state, "running", "current process keeps its live state");
    const restored = chatJobStore(file, (s) => errors.push(s), () => new Date("2026-11-30T00:00:00Z"));
    const [live, done] = restored.get("chat-1");
    assert.equal(live.connectionLost, "restart");
    assert.equal(live.canStop, false);
    assert.equal(live.stopping, undefined);
    assert.equal(live.outputFile, "/tmp/job.output");
    assert.equal(live.endedAt, "2026-11-30T00:00:00.000Z");
    assert.deepEqual(done, jobs[1], "confirmed end is kept");
    live.name = "mutated";
    assert.equal(restored.get("chat-1")[0].name, "ticker");
    restored.delete("chat-1");
    assert.deepEqual(chatJobStore(file, (s) => errors.push(s)).get("chat-1"), []);
    assert.deepEqual(errors, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("corrupt saved job state is reported and cannot restore arbitrary shapes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-jobs-bad-"));
  const file = path.join(dir, "jobs.json");
  const errors: string[] = [];
  try {
    fs.writeFileSync(file, "{");
    assert.deepEqual(chatJobStore(file, (s) => errors.push(s)).get("chat-1"), []);
    assert.match(errors[0], /Could not restore/);
    fs.writeFileSync(file, JSON.stringify({ version: 1, chats: [{ terminalId: "chat-1", jobs: [{ id: "x", kind: "shell", name: "bad", state: "running", canStop: true, outputFile: 123 }] }] }));
    assert.deepEqual(chatJobStore(file, (s) => errors.push(s)).get("chat-1"), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
