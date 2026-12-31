import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { ApiServer } from "../electron/api-server.ts";
import { DelegationLifecycle } from "../electron/delegation-lifecycle.ts";
import { DelegationStore } from "../electron/delegation-store.ts";
import { savedAgentsInState } from "../electron/state-persistence.ts";
import { TurnStore } from "../electron/turn-store.ts";
import { deriveAgentRowState, type AgentActivity } from "../shared/agent-activity.ts";
import { delegationRowFacts } from "../shared/delegation.ts";

const act = (state: "active" | "ended" | "unknown" | "waiting_human", seq: number, holding = false): AgentActivity => ({
  life: "live",
  turn: { ...(state === "ended" ? { state, outcome: "ok" as const } : { state }), seq, startedAt: seq, endedAt: state === "ended" ? seq + 1 : null },
  work: holding ? { state: "holding", jobs: [{ name: "build", class: "finite" }] } : { state: "none" },
} as AgentActivity);

const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

function rig(t: TestContext, file?: string) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  return open(t, file);
}
function open(t: TestContext, file?: string) {
  let activity: AgentActivity | null = null;
  const store = new DelegationStore({ file });
  const life = new DelegationLifecycle({ store, activityOf: () => activity, interrupt: () => {}, terminate: () => {} });
  t.after(() => life.close());
  const begin = (over = {}) => store.beginAttempt({ kind: "worker", workdeskId: "d", subscriberId: "m", targetId: "w", targetTitle: "W", turnSeq: 1, ...over });
  return {
    store, life, begin,
    set: (a: AgentActivity) => { activity = a; },
    see: (a: AgentActivity, ...kinds: string[]) => { activity = a; life.observe("w", a, kinds.map((kind) => ({ kind })) as never); },
    tick: async (ms: number, step = 15_000) => { for (let left = ms; left > 0; left -= step) { t.mock.timers.tick(Math.min(left, step)); await flush(); } },
    rec: (subscriberId = "m") => store.list({ targetId: "w", subscriberId })[0],
  };
}

test("C8: a turn whose end came after unknown, with no event, still closes the delegation", async (t) => {
  const h = rig(t);
  h.begin();
  h.see(act("active", 1), "turn_started");
  h.see(act("unknown", 1));
  await h.tick(60_000);
  assert.equal(h.rec().state, "running", "unknown closes nothing");
  h.see(act("ended", 1));
  await h.tick(3_000);
  assert.equal(h.rec().state, "completed");
});

test("an end from before the attempt's own turn doesn't close it", async (t) => {
  const h = rig(t);
  h.begin({ turnSeq: 6 });
  h.see(act("ended", 5), "turn_completed");
  await h.tick(60_000);
  assert.equal(h.rec().state, "running");
  h.see(act("active", 6), "turn_started");
  h.see(act("ended", 6), "turn_completed");
  await h.tick(3_000);
  assert.equal(h.rec().state, "completed");
});

test("C9: work left running keeps it open for ten minutes, not for ever", async (t) => {
  const h = rig(t);
  h.begin();
  h.see(act("ended", 1, true), "turn_completed");
  await h.tick(9 * 60_000);
  assert.equal(h.rec().state, "running");
  await h.tick(2 * 60_000);
  assert.deepEqual([h.rec().state, h.rec().outcomeSummary, h.rec().error], ["completed", "finished, left work running", undefined]);
});

test("C10: after a restart, a turn that ended meanwhile closes it and one still on doesn't", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reconcile-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  for (const [state, expected] of [["ended", "completed"], ["active", "running"]] as const) {
    const file = path.join(dir, `${state}.json`);
    const before = open(t, file);
    before.begin();
    before.see(act("active", 1), "turn_started");
    before.life.close();
    const after = open(t, file);
    after.store.reconcileOnRestart(new Set(["w"]));
    after.set(act(state, 1));
    after.life.reconcile();
    await after.tick(3_000);
    assert.equal(after.rec().state, expected);
  }
});

test("C10: turn numbers are kept over a restart, and a damaged file starts afresh", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turns-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "turns.json");
  const turn = { seq: 7, startedAt: 1, endedAt: 2, open: false, byPrompt: true };
  const store = new TurnStore(file);
  store.set("w", turn);
  store.flush();
  assert.deepEqual(new TurnStore(file).get("w"), turn);
  fs.writeFileSync(file, "{");
  const said: string[] = [];
  assert.equal(new TurnStore(file, (line) => said.push(line)).get("w"), null);
  assert.equal(said.length, 1);
});

test("C11: only the delegator's prompt opens its delegation again", async (t) => {
  const h = rig(t);
  h.begin();
  const finish = async (seq: number) => {
    h.see(act("active", seq), "turn_started");
    h.see(act("ended", seq), "turn_completed");
    await h.tick(3_000);
  };
  await finish(1);
  h.life.userPrompted("w");
  await finish(2);
  h.life.prompted("someone-else", "w", 2, false);
  await finish(3);
  assert.deepEqual([h.rec().attemptNumber, h.rec().state], [1, "completed"]);
  assert.equal(h.store.list({ targetId: "w" }).length, 1);

  h.life.prompted("m", "w", 3, false);
  assert.deepEqual([h.rec().attemptNumber, h.rec().state, h.rec().turnSeq], [2, "queued", 4]);
  const row = (now: number) => deriveAgentRowState({ activity: act("ended", 3) as never, ...delegationRowFacts(h.rec()), now });
  assert.deepEqual([row(Date.now()), row(Date.now() + 30_000)], ["starting", "didnt_start"]);
  await h.tick(60_000);
  assert.equal(h.rec().state, "queued", "the turn before it isn't its result");
  await finish(4);
  assert.equal(h.rec().state, "completed");
});

test("C11: a follow-up sent mid-turn opens it again when its own turn starts", async (t) => {
  const h = rig(t);
  h.begin();
  h.see(act("active", 1), "turn_started");
  h.life.prompted("m", "w", 1, true);
  h.see(act("ended", 1), "turn_completed");
  await h.tick(3_000);
  assert.equal(h.rec().state, "completed");
  h.see(act("active", 2), "turn_started");
  assert.deepEqual([h.rec().attemptNumber, h.rec().state], [2, "running"]);
});

test("a prompt sent as the last turn settles keeps both pieces of work", async (t) => {
  const h = rig(t);
  h.begin();
  h.see(act("ended", 1), "turn_completed");
  h.life.prompted("m", "w", 1, false);
  assert.deepEqual([h.rec().attemptNumber, h.rec().state], [2, "queued"]);
  h.see(act("active", 2), "turn_started");
  await h.tick(30_000);
  assert.equal(h.rec().state, "running");
});

test("C12: an answer that reached the asker acknowledges the work, even before it settled", (t) => {
  const h = rig(t);
  h.begin();
  h.see(act("ended", 1), "turn_completed");
  h.life.delivered([{ subscriberId: "m", targetId: "w" }]);
  assert.equal(h.rec().state, "acknowledged");
});

// ── Through the API agents call ─────────────────────────────────────

function apiRig(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reconcile-api-"));
  const activity = new Map<string, AgentActivity>();
  const store = new DelegationStore();
  const life = new DelegationLifecycle({ store, activityOf: (id) => activity.get(id) ?? null, interrupt: () => {}, terminate: () => {} });
  const watched: Array<{ targetTitle: string }> = [];
  const notes: unknown[][] = [];
  const api = new ApiServer({
    getWindow: () => null, wireStatePath: path.join(dir, "wire.json"), workerCaps: { terminals: 8, browsers: 8 },
    nodeEvents: { append() {} }, telemetryService: { getTerminalSnapshot: () => null }, tasks: { spokenTo() {} },
    recordDecision() {}, recordAgentPrompt() {}, delegations: store,
    activity: { activity: (id: string) => activity.get(id) ?? null, busyState: () => "idle", refresh: async () => {}, runningJobs: () => [] },
    delegationPrompted: (...a: Parameters<typeof life.prompted>) => life.prompted(...a),
    delegationDelivered: (items: Parameters<typeof life.delivered>[0]) => life.delivered(items),
    watches: {
      notePromptSent: (...a: unknown[]) => { notes.push(a); return 1; }, episodeOf: () => undefined, watchesFor: () => [], episodeKeyOf: () => "e",
      register: (w: { targetTitle: string }) => { watched.push(w); return { watch_id: "w1", state: "watching", confidence: "full" }; },
    },
  } as never);
  const inside = api as any;
  inside.requireOpenWorkdesk = async () => {};
  inside.taskTerminal = async (id: string) => ({ id, name: "Checkout tests", workdesk: "d", manager: true, here: true });
  inside.findNode = async (id: string) => ({ id, kind: "terminal", startedBy: "terminal:m", terminalType: "claude", worktreePath: "/r", ptyId: 1 });
  inside.submitToTerminal = async () => ({ ok: true });
  inside.execRenderer = async (script: string) => {
    if (script.includes("isWorkspaceManager")) return true;
    if (script.includes("getActiveCanvasId")) return "d";
    if (script.includes("listWorkspaceNodes")) return [
      { id: "w", kind: "terminal", type: "claude", status: "running" },
      { id: "sh", kind: "terminal", type: "shell", status: "running" },
      { id: "n", kind: "note" },
    ];
    if (script.includes("getNodeState")) return { id: "w", kind: "terminal", type: "claude", status: "running" };
    throw new Error(`Unexpected ${script}`);
  };
  t.after(() => { api.stop(); life.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const begin = () => store.beginAttempt({ kind: "worker", workdeskId: "d", subscriberId: "m", targetId: "w", targetTitle: "W", turnSeq: 1 });
  return { inside, activity, store, life, watched, notes, begin, rec: () => store.list({ targetId: "w" })[0] };
}

test("list_nodes and get_node_state say what an agent is doing, and leave status as it was", async (t) => {
  const h = apiRig(t);
  h.activity.set("w", act("active", 1));
  h.activity.set("sh", act("active", 1));
  const nodes = await h.inside.workspaceNodes("m", false);
  assert.deepEqual(nodes.map((n: any) => [n.status, n.state]), [["running", "working"], ["running", undefined], [undefined, undefined]]);
  h.activity.set("w", act("unknown", 1));
  const one = await h.inside.workspaceNodeState("terminal", "w", "m");
  assert.deepEqual([one.status, one.state], ["running", "unknown"]);
});

test("C13: a prompt's watch carries the agent's name and the turn from before it, and its delegation runs again", async (t) => {
  const h = apiRig(t);
  h.begin();
  h.activity.set("w", act("ended", 1));
  h.life.delivered([{ subscriberId: "m", targetId: "w" }]);
  assert.equal(h.rec().state, "acknowledged");
  await h.inside.sendPromptToNode("m", { id: "w", prompt: "More" });
  assert.equal(h.watched[0].targetTitle, "Checkout tests");
  assert.deepEqual(h.notes[0], ["w", false, { seqAtPrompt: 1 }]);
  assert.deepEqual([h.rec().state, h.rec().turnSeq, h.rec().attemptNumber], ["queued", 2, 2]);
  const [node] = await h.inside.workspaceNodes("m", false);
  assert.equal(node.state, "starting");
});

test("C12: an ask's answer, delivered to the asker, acknowledges the delegation", async (t) => {
  const h = apiRig(t);
  h.begin();
  h.activity.set("w", act("ended", 1));
  await h.inside.deliverAlongWire({ terminalId: "m", ptyId: 1, terminalType: "claude", worktreePath: "/r", text: "[Answer from W (w)]\nAll green", from: "terminal:w" });
  assert.equal(h.rec().state, "acknowledged");
});

test("where an agent is saved gives its workdesk and its own name", () => {
  const terminal = (id: string, over: object) => ({ id, type: "claude", title: "Claude", ...over });
  const saved = savedAgentsInState({ workspace: { canvases: [
    { id: "d1", scene: { projects: [{ worktrees: [{ terminals: [terminal("a", { customTitle: " Mine ", agentName: "x" }), terminal("b", { agentName: "Checkout" }), terminal("c", {})] }] }] } },
    { id: "d2", scene: { projects: [], stashedTerminals: [{ terminal: terminal("s", {}) }] } }, null,
  ] } });
  assert.deepEqual([...saved].map(([id, s]) => [id, s.workdeskId, s.name]), [["a", "d1", "Mine"], ["b", "d1", "Checkout"], ["c", "d1", ""], ["s", "d2", ""]]);
  assert.equal(savedAgentsInState(null).size, 0);
});
