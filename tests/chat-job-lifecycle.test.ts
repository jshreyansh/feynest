import test from "node:test";
import assert from "node:assert/strict";
import { useManagerChatStore } from "../src/stores/managerChatStore";
import { stopChatJobs } from "../src/actions/chatJobLifecycle";
import { EMPTY_TRANSCRIPT } from "../shared/chat-transcript";
import type { ChatJob } from "../shared/chat-jobs";

const job: ChatJob = { id: "shell-1", kind: "shell", name: "sleep", state: "running", canStop: true };
function setup(stopJob: (terminalId: string, jobId: string) => Promise<boolean>, patch: Partial<ChatJob> = {}) {
  Object.defineProperty(globalThis, "window", { configurable: true, value: { setTimeout, clearTimeout, feynest: { chat: { stopJob } } } });
  useManagerChatStore.setState({ transcripts: { t3: { ...EMPTY_TRANSCRIPT, jobs: [{ ...job, ...patch }] } } });
}

test("leaving waits for the job's confirmed end, not the Stop request acknowledgement", async () => {
  setup(async () => true);
  let resolved = false;
  const stopping = stopChatJobs("t3", 1000).then((ok) => { resolved = true; return ok; });
  await new Promise((r) => setImmediate(r));
  assert.equal(resolved, false);
  useManagerChatStore.getState().apply("t3", { kind: "job", job: { id: job.id, state: "stopped" } });
  assert.equal(await stopping, true);
});

test("an unsupported or rejected Stop keeps the owner alive", async () => {
  let calls = 0;
  setup(async () => { calls++; return true; }, { canStop: false });
  assert.equal(await stopChatJobs("t3", 10), false);
  assert.equal(calls, 0);
  setup(async () => false);
  assert.equal(await stopChatJobs("t3", 10), false);
  assert.equal(useManagerChatStore.getState().transcripts.t3.jobs[0].state, "running");
});

test("a missing acknowledgement or disconnected observer is not a confirmed stop", async () => {
  setup(async () => true);
  assert.equal(await stopChatJobs("t3", 10), false);
  setup(async () => true);
  const stopped = stopChatJobs("t3", 10);
  useManagerChatStore.getState().apply("t3", { kind: "exited", code: null });
  assert.equal(await stopped, false);
});
