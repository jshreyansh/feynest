import test from "node:test";
import assert from "node:assert/strict";
import { classOfJob, isSettled, lifeOf, runningChatJobs, shellJobsOf, turnOfSnapshot, workOf, type AgentActivity } from "../shared/agent-activity";
import { claude, rig, settle } from "./agent-activity-rig";

// What an agent is doing, the same whether it's in its terminal or its chat
// (shared/agent-activity.ts, electron/agent-activity.ts).

test("a chat's agent is as alive as a terminal's, and one between the two is moving, not closed", () => {
  assert.equal(lifeOf({ pty_alive: true }), "live");
  assert.equal(lifeOf({ pty_alive: false, chat_alive: true }), "live");
  assert.equal(lifeOf({ pty_alive: true, moving: true }), "moving");
  assert.equal(lifeOf({ moving: true }), "moving");
  assert.equal(lifeOf({ pty_alive: false, chat_alive: false, moving: false }), "closed");
});

test("a job's class comes from what its agent declared, never from its command", () => {
  assert.equal(classOfJob({ kind: "agent" }), "finite");
  assert.equal(classOfJob({ kind: "workflow" }), "finite");
  assert.equal(classOfJob({ kind: "monitor" }), "service");
  assert.equal(classOfJob({ kind: "shell" }), "unknown");
  assert.equal(classOfJob({ kind: "shell", awaited: true }), "finite");
  const jobs = [
    { id: "a", kind: "shell", name: "npm run dev", state: "running" },
    { id: "b", kind: "agent", name: "Review", state: "completed" },
  ] as unknown as Parameters<typeof runningChatJobs>[0];
  assert.deepEqual(runningChatJobs(jobs), [{ name: "npm run dev", class: "unknown" }]);
});

test("an agent is settled once its turn ended and nothing it left can bring it back; a service can't", () => {
  const activity = (over: Partial<AgentActivity>): AgentActivity => ({ life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" }, ...over });
  const work = (...classes: Array<"finite" | "service" | "unknown">) => workOf(classes.map((c) => ({ name: c, class: c })));
  assert.equal(isSettled(activity({})), true);
  assert.equal(isSettled(activity({ turn: { state: "ended", outcome: "error", error: "x" } })), true);
  assert.equal(isSettled(activity({ work: work("service") })), true);
  assert.equal(work("service").state, "left_running");
  assert.equal(isSettled(activity({ work: work("unknown") })), false);
  assert.equal(isSettled(activity({ work: work("service", "finite") })), false);
  for (const turn of [{ state: "active" }, { state: "waiting_human" }, { state: "unknown" }] as const) assert.equal(isSettled(activity({ turn })), false, turn.state);
  assert.equal(isSettled(activity({ life: "moving" })), false);
  assert.equal(isSettled(activity({ life: "closed" })), false);
});

test("a telemetry snapshot's turn reads as one of four states, with how it ended", () => {
  for (const turn_state of ["thinking", "in_turn", "tool_running", "tool_pending"]) assert.deepEqual(turnOfSnapshot({ turn_state }), { state: "active" }, turn_state);
  assert.deepEqual(turnOfSnapshot({ turn_state: "awaiting_input" }), { state: "waiting_human" });
  assert.deepEqual(turnOfSnapshot({ turn_state: "turn_complete" }), { state: "ended", outcome: "ok" });
  assert.deepEqual(turnOfSnapshot({ turn_state: "turn_complete", last_hook_error: "529" }), { state: "ended", outcome: "error", error: "529" });
  assert.deepEqual(turnOfSnapshot({ turn_state: "turn_aborted" }), { state: "ended", outcome: "aborted" });
  assert.deepEqual(turnOfSnapshot({}), { state: "unknown" });
});

// As `ps` showed it on 15 Dec 2026, with the folder names changed.
const claudeShell = (command: string, home = "/Users/me") =>
  `/bin/zsh -c source ${home}/.claude/shell-snapshots/snapshot-zsh-1796000000000-ab12cd.sh 2>/dev/null || true && \\builtin setopt NO_EXTENDED_GLOB 2>/dev/null || true && { \\builtin unalias -- 'which'; \\builtin unset -f -- 'which'; } >/dev/null 2>&1 || true && { { \\builtin test -x ${home}/.claude/rm-guard/rm && \\builtin export PATH=${home}/.claude/rm-guard:$PATH; } || true; } && eval '${command}' < /dev/null && pwd -P >| /tmp/claude-a248-cwd`;

test("the commands Claude left running are told from the processes that are always there", () => {
  const always = [
    `/bin/sh -c exec 3<&0; "$@" & wait git status`,
    "(node)",
    "/Applications/Feynest.app/Contents/Resources/feynest-mcp",
    "caffeinate -i -t 300",
    "npm exec @modelcontextprotocol/server",
  ];
  assert.deepEqual(shellJobsOf("claude", always), []);
  assert.deepEqual(shellJobsOf("claude", [...always, claudeShell("npm run dev")]), [{ name: "npm run dev", class: "unknown" }]);
  assert.deepEqual(shellJobsOf("claude", [claudeShell("npm run dev", "/Users/Jo Smith")]).map((j) => j.name), ["npm run dev"]);
  assert.deepEqual(shellJobsOf("claude", [claudeShell(`echo '"'"'hi'"'"' \\012 sleep 5`)]).map((j) => j.name), ["echo 'hi' sleep 5"]);
  // A pipeline forks the shell, which shows the same command line.
  assert.equal(shellJobsOf("claude", [claudeShell("a | b"), claudeShell("a | b")]).length, 1);
  assert.deepEqual(shellJobsOf("codex", ["/bin/zsh -lc pnpm build", "/usr/bin/codex"]).map((j) => j.name), ["pnpm build"]);
  // What the person runs in a plain shell isn't an agent's job.
  assert.deepEqual(shellJobsOf("unknown", [claudeShell("npm run dev")]), []);
});

test("from terminal to chat and back, an agent is never closed, and keeps its place in the events", async (t) => {
  const x = rig(t);
  const first = x.startTerminal();
  x.hook("UserPromptSubmit", { prompt: "hi" });
  x.hook("Stop");
  assert.equal(x.tracker.activity(x.id)?.life, "live");

  x.tracker.expectMove(x.id);
  assert.equal(x.tracker.activity(x.id)?.life, "moving", "before its process has stopped");
  x.telemetry.recordPtyExitByPtyId(first, 129);
  assert.equal(x.tracker.activity(x.id)?.life, "moving");
  assert.equal(x.telemetry.getTerminalSnapshot(x.id)?.exit_code, undefined, "how the stopped process went isn't news");
  await x.startChat();
  assert.equal(x.tracker.activity(x.id)?.life, "live");

  // Back: the `chat:stop` handler, then the tile's terminal.
  x.tracker.expectMove(x.id);
  await x.engine.stopAndWait(x.id);
  assert.equal(x.tracker.activity(x.id)?.life, "moving");
  x.startTerminal();
  assert.equal(x.tracker.activity(x.id)?.life, "live");
  assert.ok(!x.kinds().some((k) => k.startsWith("closed") || k.startsWith("errored")), x.kinds().join(", "));
});

test("a move that leads nowhere does close it, once", async (t) => {
  const x = rig(t, { windowMs: 15 });
  const pty = x.startTerminal();
  x.tracker.expectMove(x.id);
  x.telemetry.recordPtyExitByPtyId(pty, 0);
  assert.deepEqual(x.kinds().filter((k) => k === "closed"), []);
  await settle(15);
  assert.deepEqual(x.kinds().filter((k) => k === "closed"), ["closed"]);
  assert.equal(x.tracker.activity(x.id)?.life, "closed");
});

test("a chat that takes longer than the window to start is still on its way; one refused isn't", async (t) => {
  const slow = rig(t, { windowMs: 5, engine: { prepare: async () => (await settle(15), { command: "claude", bridgeArgs: [], env: {} }) } });
  await slow.startChat();
  assert.ok(!slow.kinds().includes("closed"));
  assert.equal(slow.tracker.activity(slow.id)?.life, "live");

  const refused = rig(t, { windowMs: 5, engine: { prepare: async () => { throw new Error("no claude here"); } } });
  const pty = refused.startTerminal();
  refused.tracker.expectMove(refused.id);
  refused.telemetry.recordPtyExitByPtyId(pty, 0);
  await refused.startChat().catch(() => {});
  await settle(10);
  assert.deepEqual(refused.kinds().filter((k) => k === "closed"), ["closed"]);
});

test("closing a chat's tile closes it at once, without waiting for a move", async (t) => {
  const x = rig(t);
  await x.startChat();
  x.tracker.closing(x.id);
  x.engine.forget(x.id);
  assert.equal(x.tracker.activity(x.id)?.life, "closed");
  assert.equal(x.kinds().at(-1), "closed");
});

test("a late exit of the old terminal, or a stop with nothing running, doesn't touch the chat that took over", async (t) => {
  const x = rig(t);
  const pty = x.startTerminal();
  x.tracker.expectMove(x.id);
  await x.startChat();
  x.telemetry.recordPtyExitByPtyId(pty, 129);
  assert.equal(x.tracker.activity(x.id)?.life, "live");
  assert.equal(x.telemetry.getTerminalSnapshot(x.id)?.exit_code, undefined);

  const gone = rig(t);
  gone.tracker.expectMove("nobody");
  assert.equal(gone.tracker.activity("nobody"), null);
});

test("what a chat left running shows in its activity, by class, after its turn ended", async (t) => {
  const x = rig(t);
  await x.startChat();
  x.engine.send(x.id, "start the server");
  x.agent().print({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "toolu_1", description: "npm run dev", task_type: "local_bash", is_backgrounded: true });
  x.agent().print(claude.done);
  await settle();
  const activity = x.tracker.activity(x.id)!;
  const { startedAt, endedAt, ...turn } = activity.turn;
  assert.deepEqual(turn, { state: "ended", outcome: "ok", seq: 1 });
  assert.ok(startedAt !== null && endedAt !== null && endedAt >= startedAt);
  assert.equal(activity.work.state, "holding");
  assert.equal(isSettled(activity), false);
  assert.equal(x.tracker.busyState("claude", x.id), "busy");
  assert.equal(x.tracker.busyState("shell", x.id), "idle");
});

test("a subagent a terminal's turn left behind counts until it says it finished", (t) => {
  const x = rig(t);
  x.startTerminal();
  x.hook("UserPromptSubmit", { prompt: "review" });
  x.hook("SubagentStart", { agent_id: "a1", agent_type: "Explore" });
  x.hook("Stop");
  assert.deepEqual(x.tracker.runningJobs(x.id), [{ name: "Explore subagent", class: "finite" }]);
  assert.equal(x.tracker.busyState("claude", x.id), "busy");
  x.hook("SubagentStop", { agent_id: "a1" });
  assert.deepEqual(x.tracker.runningJobs(x.id), []);
  assert.equal(x.tracker.busyState("claude", x.id), "idle");
});

test("mail still goes when the turn ends, whatever it left running", async (t) => {
  const x = rig(t);
  await x.startChat();
  x.engine.send(x.id, "serve");
  x.agent().print({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "toolu_1", description: "npm run dev", task_type: "local_bash", is_backgrounded: true });
  x.agent().print(claude.done);
  await settle();
  assert.equal(x.tracker.busyState("claude", x.id), "busy");
  assert.deepEqual(await x.tell("next"), { ok: true }, "delivered, not queued");
});
