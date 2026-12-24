import test from "node:test";
import assert from "node:assert/strict";
import { applyDeclaredBackgroundJobs, type DeclaredBackgroundJob, type AgentActivity } from "../shared/agent-activity";
import { WireMailbox, type MailItem } from "../electron/wire-mailbox";
import { NodeWatches } from "../electron/node-watches";
import { WakeOutbox } from "../electron/wake-outbox";
import { HANDOFF_WORKBENCH_ID, TrackedHandoffs } from "../electron/tracked-handoff";
import { WorkdeskReplyTracker } from "../electron/workdesk-bridge/reply-tracker";
import { RESULT_SCHEMA_VERSION } from "../axiom/src/protocol";

test("observed finite declarations stop holding after the process disappears", () => {
  const declarations: DeclaredBackgroundJob[] = [{ job: "build", label: "build", class: "finite" }];
  assert.equal(applyDeclaredBackgroundJobs([{ name: "build", class: "unknown" }], declarations)[0].class, "finite");
  assert.deepEqual(applyDeclaredBackgroundJobs([], declarations), []);
});

test("restored mail releases on explicit readiness and survives delivery throws", async () => {
  let ready = false;
  let fail = true;
  const box = new WireMailbox({ isBusy: () => false, isReady: () => ready, turnStartedAt: () => null, changed: () => {}, now: () => 0,
    deliver: async () => { if (fail) throw Error("handoff failed"); return { ok: true }; },
  });
  const item: MailItem = { id: "one", terminalId: "worker", text: "task", from: "manager", preview: "task", at: 0 };
  box.holdAfterRestart([item]);
  await box.poke("worker");
  assert.equal(box.waiting("worker").length, 1);
  ready = true;
  await assert.rejects(box.poke("worker"), /handoff failed/);
  assert.equal(box.waiting("worker").length, 1);
  fail = false;
  await box.poke("worker");
  assert.equal(box.waiting("worker").length, 0);
});

test("second finite job re-arms settle delay and queued prompt awaits a later episode", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let activity: AgentActivity = { life: "live", turn: { state: "active" }, work: { state: "none" } };
  let now = 10000;
  const outbox = new WakeOutbox({ recipient: async () => ({ id: "mgr", name: "Manager", running: true, inChat: true }), isBusy: () => false, hasDraft: () => false, deliver: async () => ({ status: "delivered" }), now: () => now });
  const watches = new NodeWatches({ launchId: "test", outbox, activityOf: () => activity, titleOf: (id) => id, now: () => now, settleDelayMs: 100 });
  t.after(() => { watches.dispose(); outbox.stop(); });
  watches.observeActivity("worker", activity, [{ kind: "turn_started" }]);
  const next = watches.notePromptSent("worker");
  assert.equal(next, 2);
  watches.register({ subscriberId: "mgr", targetId: "worker", targetTitle: "Worker", workdesk: "desk", confidence: "full", until: "settled", sinceEpisode: 1 });
  activity = { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "holding", jobs: [{ name: "first", class: "finite" }] } };
  watches.observeActivity("worker", activity, [{ kind: "turn_completed" }]);
  activity = { ...activity, work: { state: "none" } };
  watches.observeActivity("worker", activity);
  t.mock.timers.tick(50);
  activity = { ...activity, work: { state: "holding", jobs: [{ name: "second", class: "finite" }] } };
  watches.observeActivity("worker", activity);
  t.mock.timers.tick(100);
  assert.equal(outbox.waiting().length, 0);
  activity = { ...activity, work: { state: "none" } };
  watches.observeActivity("worker", activity);
  t.mock.timers.tick(100);
  assert.equal(outbox.waiting().length, 1);
});

test("a queued follow-up watch cannot complete on the previous turn", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let activity: AgentActivity = { life: "live", turn: { state: "active" }, work: { state: "none" } };
  const outbox = new WakeOutbox({ recipient: async () => null, isBusy: () => false, hasDraft: () => false, deliver: async () => ({ status: "failed" }), now: () => 10000 });
  const watches = new NodeWatches({ launchId: "follow-up", outbox, activityOf: () => activity, titleOf: id => id, now: () => 10000, settleDelayMs: 100 });
  t.after(() => { watches.dispose(); outbox.stop(); });
  watches.observeActivity("worker", activity, [{ kind: "turn_started" }]);
  assert.equal(watches.notePromptSent("worker", false), 1, "an immediate initial send stays on its current turn");
  const next = watches.notePromptSent("worker", true);
  watches.register({ subscriberId: "mgr", targetId: "worker", targetTitle: "Worker", workdesk: "desk", confidence: "full", until: "settled", sinceEpisode: next });
  activity = { ...activity, turn: { state: "ended", outcome: "ok" } };
  watches.observeActivity("worker", activity, [{ kind: "turn_completed" }]);
  t.mock.timers.tick(100);
  assert.equal(outbox.waiting().length, 0);
  activity = { ...activity, turn: { state: "active" } };
  watches.observeActivity("worker", activity, [{ kind: "turn_started" }]);
  activity = { ...activity, turn: { state: "ended", outcome: "ok" } };
  watches.observeActivity("worker", activity, [{ kind: "turn_completed" }]);
  t.mock.timers.tick(100);
  assert.equal(outbox.waiting().length, 1);
});

test("reusing an auto-watch on a queued follow-up advances sinceEpisode so turn 2 wakes Manager", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let activity: AgentActivity = { life: "live", turn: { state: "active" }, work: { state: "none" } };
  const outbox = new WakeOutbox({ recipient: async () => null, isBusy: () => false, hasDraft: () => false, deliver: async () => ({ status: "failed" }), now: () => 10000 });
  const watches = new NodeWatches({ launchId: "reuse-followup", outbox, activityOf: () => activity, titleOf: (id) => id, now: () => 10000, settleDelayMs: 50 });
  t.after(() => { watches.dispose(); outbox.stop(); });

  // Flow 1: spawn_terminal(watch: true) auto-watch on turn 1, then send_prompt_to_node while busy.
  const ep1 = watches.notePromptSent("worker", false);
  const w1 = watches.register({ subscriberId: "mgr", targetId: "worker", targetTitle: "Worker", workdesk: "desk", confidence: "full", until: "settled", sinceEpisode: ep1 });
  watches.observeActivity("worker", activity, [{ kind: "turn_started" }]);
  const ep2 = watches.notePromptSent("worker", true);
  assert.equal(ep2, 2);
  const w2 = watches.register({ subscriberId: "mgr", targetId: "worker", targetTitle: "Worker", workdesk: "desk", confidence: "full", until: "settled", sinceEpisode: ep2 });
  assert.equal(w2.watch_id, w1.watch_id, "reuses existing watch without leaking duplicates");

  // Turn 1 ends -> must NOT consume the watch!
  activity = { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } };
  watches.observeActivity("worker", activity, [{ kind: "turn_completed" }]);
  t.mock.timers.tick(50);
  assert.equal(outbox.waiting().length, 0, "turn 1 must not resolve turn 2 watch");

  // Turn 2 completes (even if turn_started was missed by telemetry) -> wakes Manager!
  watches.observeActivity("worker", activity, [{ kind: "turn_completed" }]);
  t.mock.timers.tick(50);
  assert.equal(outbox.waiting().length, 1, "turn 2 must wake Manager");
});

test("explicit watch_node without sinceEpisode consults queued prompt floor while target is active", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let activity: AgentActivity = { life: "live", turn: { state: "active" }, work: { state: "none" } };
  const outbox = new WakeOutbox({ recipient: async () => null, isBusy: () => false, hasDraft: () => false, deliver: async () => ({ status: "failed" }), now: () => 10000 });
  const watches = new NodeWatches({ launchId: "active-floor", outbox, activityOf: () => activity, titleOf: (id) => id, now: () => 10000, settleDelayMs: 50 });
  t.after(() => { watches.dispose(); outbox.stop(); });

  watches.observeActivity("worker", activity, [{ kind: "turn_started" }]);
  watches.notePromptSent("worker", true); // reserves episode 2 while turn 1 is active
  // Explicit watch_node omits sinceEpisode:
  watches.register({ subscriberId: "mgr", targetId: "worker", targetTitle: "Worker", workdesk: "desk", confidence: "full", until: "settled" });

  // Turn 1 ends -> must NOT wake yet.
  activity = { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } };
  watches.observeActivity("worker", activity, [{ kind: "turn_completed" }]);
  t.mock.timers.tick(50);
  assert.equal(outbox.waiting().length, 0);

  // Turn 2 runs and ends -> wakes Manager.
  activity = { life: "live", turn: { state: "active" }, work: { state: "none" } };
  watches.observeActivity("worker", activity, [{ kind: "turn_started" }]);
  activity = { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } };
  watches.observeActivity("worker", activity, [{ kind: "turn_completed" }]);
  t.mock.timers.tick(50);
  assert.equal(outbox.waiting().length, 1);
});

test("default watch wakes Manager after permission stall grace period without spamming quick approvals", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let activity: AgentActivity = { life: "live", turn: { state: "active" }, work: { state: "none" } };
  const outbox = new WakeOutbox({ recipient: async () => null, isBusy: () => false, hasDraft: () => false, deliver: async () => ({ status: "failed" }), now: () => 10000 });
  const watches = new NodeWatches({ launchId: "perm-stall", outbox, activityOf: () => activity, titleOf: (id) => id, now: () => 10000, settleDelayMs: 50, waitingGraceMs: 500 });
  t.after(() => { watches.dispose(); outbox.stop(); });

  watches.observeActivity("worker", activity, [{ kind: "turn_started" }]);
  watches.register({ subscriberId: "mgr", targetId: "worker", targetTitle: "Worker", workdesk: "desk", confidence: "full", includeWaiting: false });

  // Quick approval (resolved in 200ms < 500ms grace) -> zero wake spam.
  activity = { life: "live", turn: { state: "waiting_human" }, work: { state: "none" } };
  watches.observeActivity("worker", activity, [{ kind: "waiting_for_human" }]);
  t.mock.timers.tick(200);
  activity = { life: "live", turn: { state: "active" }, work: { state: "none" } };
  watches.observeActivity("worker", activity);
  t.mock.timers.tick(500);
  assert.equal(outbox.waiting().length, 0, "quick user approval must not wake Manager");

  // Prolonged stall (still waiting_human after 500ms) -> wakes Manager once, watch stays armed.
  activity = { life: "live", turn: { state: "waiting_human" }, work: { state: "none" } };
  watches.observeActivity("worker", activity, [{ kind: "waiting_for_human" }]);
  t.mock.timers.tick(500);
  assert.equal(outbox.waiting().length, 1, "stalled permission prompt must wake Manager");
  assert.match(outbox.waiting()[0].text, /waiting for the user/);

  // Later approved and finishes -> watch still fires completion!
  activity = { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } };
  watches.observeActivity("worker", activity, [{ kind: "turn_completed" }]);
  t.mock.timers.tick(50);
  assert.equal(outbox.waiting().length, 2, "watch remains active until worker finishes");
});

test("TrackedHandoffs prevents concurrent double-delivery, preserves failed deliveries, and contains report_file", async () => {
  const files = new Map<string, string>();
  const dir = "/repo/.axiom/handoffs/h1";
  files.set("/etc/passwd", "TOP_SECRET");
  files.set(`${dir}/result.json`, JSON.stringify({
    schema_version: RESULT_SCHEMA_VERSION,
    workbench_id: HANDOFF_WORKBENCH_ID,
    assignment_id: "h1",
    run_id: "h1",
    outcome: "completed",
    report_file: "../../../../etc/passwd",
  }));

  let failSend = true;
  let releaseSend!: () => void;
  const sent: string[] = [];
  const recorded: string[] = [];
  const tracker = new TrackedHandoffs({
    writeFile: (f, c) => files.set(f, c),
    readFile: (f) => files.get(f) ?? null,
    modifiedAt: () => 1,
    tellSender: async (_h, text) => {
      if (failSend) throw new Error("sender gone");
      await new Promise<void>((resolve) => { releaseSend = resolve; });
      sent.push(text);
    },
    tellTarget: async () => {},
    flag: () => {},
    record: (_h, state) => recorded.push(state),
    now: () => 100,
    join: (...parts) => parts.join("/"),
    changed: () => {},
  });

  tracker.start({
    handoff: { id: "h1", senderId: "mgr", senderTitle: "Manager", targetId: "w1", targetTitle: "Worker", dir, startedAt: 0 },
    work: "Audit",
    why: "typed",
  });

  // 1. Failed tellSender must keep handoff pending and not record prematurely.
  await tracker.sweep();
  assert.equal(tracker.pendingFor("w1").length, 1);
  assert.equal(recorded.length, 0);

  // 2. Concurrent sweeps must not double-deliver; traversal report_file must not be read.
  failSend = false;
  const s1 = tracker.sweep();
  const s2 = tracker.sweep();
  await Promise.resolve();
  releaseSend();
  await Promise.all([s1, s2]);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0], /TOP_SECRET/);
  assert.match(sent[0], /\(no report\)/);
  assert.equal(recorded.length, 1);
  assert.equal(tracker.pendingFor("w1").length, 0);
});

test("WorkdeskReplyTracker guards concurrent chat turn-end delivery and preserves failed error delivery", async () => {
  const replies: string[] = [];
  let releaseReply!: () => void;
  let failFailure = true;
  const failures: string[] = [];
  const tracker = new WorkdeskReplyTracker({
    onReply: async (_entry, text) => {
      await new Promise<void>((resolve) => { releaseReply = resolve; });
      replies.push(text);
    },
    onFailure: async (_entry, err) => {
      if (failFailure) throw new Error("delivery offline");
      failures.push(err);
    },
  });

  tracker.track({ cardId: "c1", fromWorkdeskId: "wd-a", fromLabel: "A", toWorkdeskId: "wd-b", toLabel: "B", targetManagerId: "m-b", sentAt: 1 });
  const p1 = tracker.onChatTurnEnded("m-b", () => ({ seenPrompt: true, text: "hello" }));
  const p2 = tracker.onChatTurnEnded("m-b", () => ({ seenPrompt: true, text: "hello" }));
  await Promise.resolve();
  releaseReply();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, true);
  assert.equal(r2, false);
  assert.deepEqual(replies, ["hello"]);

  tracker.track({ cardId: "c2", fromWorkdeskId: "wd-a", fromLabel: "A", toWorkdeskId: "wd-b", toLabel: "B", targetManagerId: "m-b", sentAt: 2 });
  await assert.rejects(
    tracker.onChatTurnEnded("m-b", () => ({ seenPrompt: true, text: "" }), { failed: true, error: "boom" }),
    /delivery offline/,
  );
  assert.equal(tracker.hasPending("m-b"), true, "entry remains pending if onFailure throws");
  failFailure = false;
  assert.equal(await tracker.onChatTurnEnded("m-b", () => ({ seenPrompt: true, text: "" }), { failed: true, error: "boom" }), true);
  assert.deepEqual(failures, ["boom"]);
  assert.equal(tracker.hasPending("m-b"), false);
});
