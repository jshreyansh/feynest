import test from "node:test";
import assert from "node:assert/strict";

import { busyStateOf, closeNode, type BusyState, type NodeCloseDeps } from "../electron/node-close.ts";
import type { PromptTargetNode } from "../electron/node-prompt.ts";
import { claude, rig, settle } from "./agent-activity-rig.ts";

const MANAGER = "mgr";

function setup(nodes: PromptTargetNode[], busy: BusyState = "idle", closeOk = true) {
  const closed: Array<{ kind: string; id: string; reason?: string }> = [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const deps: NodeCloseDeps = {
    findNode: async (id) => byId.get(id) ?? null,
    busyState: () => busy,
    close: async (input) => {
      closed.push(input);
      return closeOk ? { ok: true } : { ok: false, reason: "not_found" };
    },
  };
  return { deps, closed };
}

const terminal = (id: string, startedBy = `terminal:${MANAGER}`): PromptTargetNode => ({ kind: "terminal", id, ptyId: 1, terminalType: "claude", worktreePath: "/r", startedBy });
const browser = (id: string, startedBy = `terminal:${MANAGER}`): PromptTargetNode => ({ kind: "browser", id, startedBy });

async function rejectsWith(promise: Promise<unknown>, status: number, code: string) {
  await assert.rejects(promise, (err: { status?: number; code?: string; message: string }) => {
    assert.equal(err.status, status, err.message);
    assert.equal(err.code, code, err.message);
    return true;
  });
}

test("closes the named terminal and no other, with the reason", async () => {
  const { deps, closed } = setup([terminal("a"), terminal("b")]);
  const result = await closeNode(deps, MANAGER, { kind: "terminal", id: "b", reason: " done " });
  assert.deepEqual(result, { ok: true, kind: "terminal", id: "b" });
  assert.deepEqual(closed, [{ kind: "terminal", id: "b", reason: "done" }]);
});

test("closes a browser, whatever its page is doing", async () => {
  const { deps, closed } = setup([browser("br")], "busy");
  await closeNode(deps, MANAGER, { kind: "browser", id: "br" });
  assert.deepEqual(closed, [{ kind: "browser", id: "br" }]);
});

test("a terminal in the middle of a task is refused unless forced", async () => {
  const busy = setup([terminal("a")], "busy");
  await rejectsWith(closeNode(busy.deps, MANAGER, { kind: "terminal", id: "a" }), 409, "busy");
  assert.equal(busy.closed.length, 0);
  await closeNode(busy.deps, MANAGER, { kind: "terminal", id: "a", force: true });
  assert.equal(busy.closed.length, 1);
});

test("a terminal whose state Feynest can't tell is refused unless forced, and says why", async () => {
  const { deps, closed } = setup([terminal("a")], "unknown");
  await rejectsWith(closeNode(deps, MANAGER, { kind: "terminal", id: "a" }), 409, "status_unknown");
  await assert.rejects(closeNode(deps, MANAGER, { kind: "terminal", id: "a" }), /force: true/);
  assert.equal(closed.length, 0);
});

test("unknown id, or one already gone, is a 404 naming it", async () => {
  const { deps } = setup([]);
  await rejectsWith(closeNode(deps, MANAGER, { kind: "terminal", id: "ghost" }), 404, "not_found");
  await assert.rejects(closeNode(deps, MANAGER, { kind: "terminal", id: "ghost" }), /"ghost"/);
  const raced = setup([terminal("a")], "idle", false);
  await rejectsWith(closeNode(raced.deps, MANAGER, { kind: "terminal", id: "a" }), 404, "not_found");
});

test("the wrong kind for an id is refused before anything is closed", async () => {
  const { deps, closed } = setup([browser("br"), { kind: "note", id: "pn" }]);
  await rejectsWith(closeNode(deps, MANAGER, { kind: "terminal", id: "br" }), 400, "wrong_kind");
  await assert.rejects(closeNode(deps, MANAGER, { kind: "browser", id: "pn" }), /is a note/);
  assert.equal(closed.length, 0);
});

test("the manager can't close itself, and bad input is refused", async () => {
  const { deps } = setup([terminal(MANAGER)]);
  await rejectsWith(closeNode(deps, MANAGER, { kind: "terminal", id: MANAGER }), 400, "self_target");
  await rejectsWith(closeNode(deps, MANAGER, { kind: "note", id: "x" }), 400, "invalid_kind");
  await rejectsWith(closeNode(deps, MANAGER, { kind: "terminal" }), 400, "invalid_id");
  await rejectsWith(closeNode(deps, MANAGER, { kind: "terminal", id: "a", force: "yes" }), 400, "invalid_force");
});

test("busy state: agents by their turn, shells by a running command, the rest unknown", () => {
  const alive = { pty_alive: true };
  assert.equal(busyStateOf("claude", { ...alive, task_status: "running" }), "busy");
  assert.equal(busyStateOf("claude", { ...alive, task_status: "idle" }), "idle");
  assert.equal(busyStateOf("antigravity", { ...alive, task_status: "unknown" }), "unknown");
  assert.equal(busyStateOf("shell", { ...alive, task_status: "unknown", foreground_tool: "npm" }), "busy");
  assert.equal(busyStateOf("shell", { ...alive, task_status: "unknown" }), "idle");
  assert.equal(busyStateOf("claude", { pty_alive: false, task_status: "running" }), "idle");
  assert.equal(busyStateOf("claude", null), "unknown");
});

// Decided at the end-of-T3 review (9 Oct): a manager closes only what agents
// started. The person's own terminals and browsers are off-limits, force or not.
test("a terminal or browser the user opened is never closed by a manager, even with force", async () => {
  const { deps, closed } = setup([terminal("mine", "user"), browser("page", "user"), terminal("legacy")]);
  await rejectsWith(closeNode(deps, MANAGER, { kind: "terminal", id: "mine", force: true }), 403, "user_node");
  await rejectsWith(closeNode(deps, MANAGER, { kind: "browser", id: "page" }), 403, "user_node");
  assert.deepEqual(closed, []);
});

test("a node with no startedBy is treated as the user's", async () => {
  const { deps, closed } = setup([{ kind: "terminal", id: "old", ptyId: 1, terminalType: "shell", worktreePath: "/r" }]);
  await rejectsWith(closeNode(deps, MANAGER, { kind: "terminal", id: "old", force: true }), 403, "user_node");
  assert.deepEqual(closed, []);
});

test("a worker another agent started can be closed by the manager", async () => {
  const { deps, closed } = setup([terminal("w", "terminal:earlier-manager")]);
  await closeNode(deps, MANAGER, { kind: "terminal", id: "w" }, { isManager: true });
  assert.deepEqual(closed, [{ kind: "terminal", id: "w" }]);
});

test("a non-manager agent can close terminals and browsers it started itself", async () => {
  const WORKER = "worker-1";
  const { deps, closed } = setup([
    browser("b-own", `terminal:${WORKER}`),
    terminal("t-own", `terminal:${WORKER}`),
  ]);
  await closeNode(deps, WORKER, { kind: "browser", id: "b-own", reason: "done checking" }, { isManager: false });
  await closeNode(deps, WORKER, { kind: "terminal", id: "t-own" }, { isManager: false });
  assert.deepEqual(closed, [
    { kind: "browser", id: "b-own", reason: "done checking" },
    { kind: "terminal", id: "t-own" },
  ]);
});

test("a non-manager agent cannot close nodes started by another agent or the user, even with force", async () => {
  const WORKER = "worker-1";
  const { deps, closed } = setup([
    browser("b-other", `terminal:${MANAGER}`),
    terminal("t-other", "terminal:worker-2"),
    browser("b-user", "user"),
  ]);
  await rejectsWith(closeNode(deps, WORKER, { kind: "browser", id: "b-other", force: true }, { isManager: false }), 403, "not_owner");
  await rejectsWith(closeNode(deps, WORKER, { kind: "terminal", id: "t-other", force: true }, { isManager: false }), 403, "not_owner");
  await rejectsWith(closeNode(deps, WORKER, { kind: "browser", id: "b-user", force: true }, { isManager: false }), 403, "user_node");
  await rejectsWith(closeNode(deps, WORKER, { kind: "terminal", id: WORKER }, { isManager: false }), 400, "self_target");
  assert.deepEqual(closed, []);
});

test("a non-manager closing its own busy terminal still requires force", async () => {
  const WORKER = "worker-1";
  const { deps, closed } = setup([terminal("t-own", `terminal:${WORKER}`)], "busy");
  await rejectsWith(closeNode(deps, WORKER, { kind: "terminal", id: "t-own" }, { isManager: false }), 409, "busy");
  assert.equal(closed.length, 0);
  await closeNode(deps, WORKER, { kind: "terminal", id: "t-own", force: true }, { isManager: false });
  assert.equal(closed.length, 1);
});

// Through the tools' own path, with real telemetry and activity (agent-activity-rig.ts).

const claudeShell = (command: string) =>
  `/bin/zsh -c source /Users/me/.claude/shell-snapshots/snapshot-zsh-1-ab.sh 2>/dev/null || true && eval '${command}' < /dev/null && pwd -P >| /tmp/claude-1-cwd`;

test("a chat in the middle of a turn is refused without force, and closes when idle", async (t) => {
  const x = rig(t);
  await x.startChat();
  x.engine.send(x.id, "hi");
  assert.equal((await x.nodeState()).busy, "busy");
  await rejectsWith(x.close(), 409, "busy");
  assert.deepEqual(x.closed, []);
  await x.close(true);
  assert.deepEqual(x.closed, [x.id]);
  x.agent().print(claude.says("Hi."));
  x.agent().print(claude.done);
  await settle();
  assert.equal((await x.nodeState()).busy, "idle");
  await x.close();
  assert.equal(x.closed.length, 2);
});

test("a chat with a background job is refused without force, and the refusal names it", async (t) => {
  const x = rig(t);
  await x.startChat();
  x.engine.send(x.id, "start it");
  x.agent().print({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "toolu_1", description: "npm run dev", task_type: "local_bash", is_backgrounded: true });
  x.agent().print(claude.done);
  await settle();
  const state = await x.nodeState();
  assert.equal(state.busy, "busy");
  assert.deepEqual(state.background_jobs, [{ name: "npm run dev", class: "unknown" }]);
  await rejectsWith(x.close(), 409, "busy");
  await assert.rejects(x.close(), /npm run dev/);
  await x.close(true);
  assert.deepEqual(x.closed, [x.id]);
});

test("a terminal whose turn ended with a command still running is refused without force, until it ends", async (t) => {
  const x = rig(t);
  x.startTerminal();
  x.hook("UserPromptSubmit", { prompt: "serve" });
  x.hook("Stop");
  // Started since Feynest last looked: closing looks again first.
  x.processes.list = ["(node)", claudeShell("npm run dev")];
  await rejectsWith(x.close(), 409, "busy");
  await assert.rejects(x.close(), /npm run dev/);
  assert.equal((await x.nodeState()).busy, "busy");
  x.processes.list = ["(node)"];
  const idle = await x.nodeState();
  assert.equal(idle.busy, "idle");
  assert.equal("background_jobs" in idle, false);
  await x.close();
  assert.deepEqual(x.closed, [x.id]);
});
