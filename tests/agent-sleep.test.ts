import test from "node:test";
import assert from "node:assert/strict";

import { AgentSleeper, whyAwake, type SleepCandidate } from "../electron/agent-sleep.ts";
import { rig } from "./agent-activity-rig.ts";

/** Which idle agents are put to sleep (electron/agent-sleep.ts). */

const MIN = 60_000;
const NOW = 1_800_000_000_000;

const idle = (over: Partial<SleepCandidate> = {}): SleepCandidate => ({
  ptyId: 1,
  terminalId: "t-1",
  lastActivityAt: NOW - 30 * MIN,
  startedAt: NOW - 60 * MIN,
  snapshot: { turn_state: "turn_complete", active_tool_calls: 0 },
  mailWaiting: 0,
  awaitsAnswer: false,
  activeTask: false,
  ...over,
});

test("an agent idle for the whole time, with nothing on, may sleep", () => {
  assert.equal(whyAwake(idle(), NOW, 20 * MIN), null);
});

test("anything going on keeps an agent awake", () => {
  const after = 20 * MIN;
  assert.equal(whyAwake(idle({ lastActivityAt: NOW - 5 * MIN }), NOW, after), "active");
  assert.equal(whyAwake(idle({ lastActivityAt: null, startedAt: NOW - 5 * MIN }), NOW, after), "active", "just started, nothing since");
  for (const turn_state of ["thinking", "in_turn", "tool_running", "tool_pending", "awaiting_input"]) {
    assert.equal(whyAwake(idle({ snapshot: { turn_state } }), NOW, after), "busy", turn_state);
  }
  assert.equal(whyAwake(idle({ snapshot: { turn_state: "turn_complete", active_tool_calls: 1 } }), NOW, after), "busy");
  assert.equal(whyAwake(idle({ snapshot: { turn_state: "turn_complete", foreground_tool: "Bash" } }), NOW, after), "busy");
  assert.equal(whyAwake(idle({ mailWaiting: 2 }), NOW, after), "mail");
  assert.equal(whyAwake(idle({ awaitsAnswer: true }), NOW, after), "owes-answer");
  assert.equal(whyAwake(idle({ activeTask: true }), NOW, after), "task");
});

function sleeper(over: {
  candidates?: SleepCandidate[];
  afterMs?: number | null;
  launch?: (id: string) => Record<string, unknown> | null;
  sleeps?: boolean;
}) {
  const slept: Array<{ ptyId: number; quietSince: number }> = [];
  const asked: string[] = [];
  const s = new AgentSleeper({
    candidates: () => over.candidates ?? [idle()],
    afterMs: async () => (over.afterMs === undefined ? 20 * MIN : over.afterMs),
    launchFor: async (id) => {
      asked.push(id);
      return over.launch ? over.launch(id) : { terminalId: id, args: ["--resume", "s-1"] };
    },
    sleep: async (ptyId, _launch, quietSince) => {
      slept.push({ ptyId, quietSince });
      return over.sleeps ?? true;
    },
    now: () => NOW,
  });
  return { s, slept, asked };
}

test("the sleeper puts idle agents to sleep, judged as of now", async () => {
  const { s, slept } = sleeper({ candidates: [idle(), idle({ ptyId: 2, terminalId: "t-2", lastActivityAt: NOW - MIN })] });
  assert.deepEqual(await s.check(), ["t-1"]);
  assert.deepEqual(slept, [{ ptyId: 1, quietSince: NOW }]);
});

test("nothing sleeps when the person turned it off, or the window says no", async () => {
  const off = sleeper({ afterMs: null });
  assert.deepEqual(await off.s.check(), []);
  assert.deepEqual(off.asked, [], "not even asked");
  const no = sleeper({ launch: () => null });
  assert.deepEqual(await no.s.check(), []);
  assert.deepEqual(no.slept, []);
});

test("an agent that got input after it was judged idle isn't counted as asleep", async () => {
  const { s } = sleeper({ sleeps: false });
  assert.deepEqual(await s.check(), []);
});

test("a quiet terminal with something still running in it stays awake", async (t) => {
  assert.equal(whyAwake(idle({ runningJobs: 1 }), NOW, 20 * MIN), "jobs");
  assert.equal(whyAwake(idle({ runningJobs: 0 }), NOW, 20 * MIN), null);

  // What main.ts counts, from what runs under a terminal whose turn is over.
  const x = rig(t);
  x.startTerminal();
  x.hook("UserPromptSubmit", { prompt: "serve" });
  x.hook("Stop");
  const candidate = () => idle({ terminalId: x.id, snapshot: x.telemetry.getTerminalSnapshot(x.id), runningJobs: x.tracker.runningJobs(x.id).length });
  x.processes.list = ["(node)", "/Applications/Feynest.app/Contents/Resources/feynest-mcp"];
  await x.tracker.refresh(x.id);
  assert.equal(whyAwake(candidate(), NOW, 20 * MIN), null, "its tools' servers are always there");
  x.processes.list.push(`/bin/zsh -c source /Users/me/.claude/shell-snapshots/snapshot-zsh-1-ab.sh 2>/dev/null || true && eval 'npm run dev' < /dev/null`);
  await x.tracker.refresh(x.id);
  assert.equal(whyAwake(candidate(), NOW, 20 * MIN), "jobs");
  const { s, slept } = sleeper({ candidates: [candidate()] });
  await s.check();
  assert.deepEqual(slept, []);
});
