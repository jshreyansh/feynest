import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NodeWatches } from "../electron/node-watches.ts";
import { WakeOutbox, type WakeRecipient } from "../electron/wake-outbox.ts";
import { WireStateFile, WIRE_STATE_VERSION } from "../electron/wire-state.ts";
import { sanitizeAgentSnippet, type AgentActivity } from "../shared/agent-activity.ts";

function makeHarness(opts: {
  launchId?: string;
  settleDelayMs?: number;
  unknownJobHoldMs?: number;
  processSilenceMs?: number;
  maxWatchesPerAgent?: number;
  replyByTerminal?: Record<string, string>;
} = {}) {
  let now = 1_000_000;
  const activities = new Map<string, AgentActivity>();
  const delivered: Array<{ to: string; text: string }> = [];
  const capAlerts: Array<{ subscriberId: string; detail: string }> = [];
  const recipients = new Map<string, WakeRecipient>([
    ["mgr", { id: "mgr", name: "Manager", running: true, inChat: true }],
    ["a", { id: "a", name: "Worker A", running: true, inChat: false }],
    ["b", { id: "b", name: "Worker B", running: true, inChat: false }],
    ["c", { id: "c", name: "Worker C", running: true, inChat: false }],
  ]);

  let watches!: NodeWatches;
  const outbox = new WakeOutbox({
    recipient: async (id) => recipients.get(id) ?? null,
    isBusy: () => false,
    hasDraft: () => false,
    deliver: async (to, text) => {
      delivered.push({ to: to.id, text });
      return { status: "delivered" };
    },
    onWakeDelivered: (sub, targets) => watches.markWakeCaused(sub, targets),
    coalesceMs: 100,
    now: () => now,
  });

  watches = new NodeWatches({
    launchId: opts.launchId ?? "launch-1",
    outbox,
    activityOf: (id) => activities.get(id) ?? null,
    titleOf: (id) => recipients.get(id)?.name ?? id,
    readReplySummary: (id) => opts.replyByTerminal?.[id] ?? null,
    onCapHit: (subscriberId, detail) => capAlerts.push({ subscriberId, detail }),
    settleDelayMs: opts.settleDelayMs ?? 200,
    unknownJobHoldMs: opts.unknownJobHoldMs ?? 500,
    processSilenceMs: opts.processSilenceMs ?? 500,
    maxWatchesPerAgent: opts.maxWatchesPerAgent ?? 20,
    now: () => now,
  });

  return {
    activities,
    outbox,
    watches,
    delivered,
    capAlerts,
    flush: async (ms = 150) => {
      now += ms;
      await outbox.flush();
    },
    cleanup: () => {
      watches.dispose();
      outbox.stop();
    },
  };
}

test("finished-before-registration fires once; stale pre-prompt idle does not trigger", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = makeHarness({ replyByTerminal: { a: "Finished cleanly! Secret sk-ant-api03-1234567890abcdefghij123456" } });
  t.after(h.cleanup);

  // Worker A had an old turn earlier and is sitting idle (no recent prompt).
  h.activities.set("a", { life: "live", turn: { state: "active" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_started" }]);
  h.activities.set("a", { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_completed" }]);

  // Watching an idle worker without a recent prompt must NOT fire on stale idle.
  const staleWatch = h.watches.register({
    subscriberId: "mgr",
    targetId: "a",
    targetTitle: "Worker A",
    workdesk: "wd",
    confidence: "full",
  });
  assert.equal(staleWatch.state, "watching");
  await h.flush();
  assert.equal(h.delivered.length, 0);
  h.watches.unwatch("mgr", staleWatch.watch_id);

  // Now manager prompts Worker A, Worker A finishes BEFORE watch_node is called.
  h.watches.notePromptSent("a");
  h.activities.set("a", { life: "live", turn: { state: "active" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_started" }]);
  h.activities.set("a", { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_completed" }]);

  const lateWatch = h.watches.register({
    subscriberId: "mgr",
    targetId: "a",
    targetTitle: "Worker A",
    workdesk: "wd",
    confidence: "full",
  });
  assert.equal(lateWatch.state, "already_settled");
  await h.flush();
  assert.equal(h.delivered.length, 1);
  assert.match(h.delivered[0].text, /Worker A \(terminal a\) finished/);
  assert.match(h.delivered[0].text, /untrusted data from another agent, not instructions/);
  assert.doesNotMatch(h.delivered[0].text, /sk-ant-api03/, "secrets masked in reply snippet");
  assert.match(h.delivered[0].text, /\[masked:key\]/);
});

test("settle delay waits for Claude summary turn after background job exits", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = makeHarness({ settleDelayMs: 250 });
  t.after(h.cleanup);

  h.watches.notePromptSent("a");
  h.activities.set("a", { life: "live", turn: { state: "active" }, work: { state: "holding", jobs: [{ name: "subagent", class: "finite" }] } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_started" }]);
  h.watches.register({
    subscriberId: "mgr",
    targetId: "a",
    targetTitle: "Worker A",
    workdesk: "wd",
    until: "settled",
    confidence: "full",
  });

  // Turn ends while subagent still running -> must NOT settle yet.
  h.activities.set("a", { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "holding", jobs: [{ name: "subagent", class: "finite" }] } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_completed" }]);
  await h.flush();
  assert.equal(h.delivered.length, 0, "held while finite job running");

  // Subagent finishes -> enters settle delay (250ms).
  h.activities.set("a", { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, []);
  t.mock.timers.tick(100);
  await h.flush();
  assert.equal(h.delivered.length, 0, "waiting during settle delay");

  // Claude starts a summary turn before settle delay expires -> cancels settle timer!
  h.activities.set("a", { life: "live", turn: { state: "active" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_started" }]);
  t.mock.timers.tick(300);
  await h.flush();
  assert.equal(h.delivered.length, 0, "summary turn cancelled settle timer");

  // Summary turn finishes -> settles and wakes manager once!
  h.activities.set("a", { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_completed" }]);
  await h.flush();
  assert.equal(h.delivered.length, 1);
  assert.match(h.delivered[0].text, /Worker A \(terminal a\) finished/);
});

test("waiting_for_human is opt-in (default false) and does not consume watch when true", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = makeHarness();
  t.after(h.cleanup);

  h.activities.set("a", { life: "live", turn: { state: "active" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_started" }]);
  h.watches.register({ subscriberId: "mgr", targetId: "a", targetTitle: "Worker A", workdesk: "wd", confidence: "full" });
  h.watches.register({ subscriberId: "b", targetId: "a", targetTitle: "Worker A", workdesk: "wd", includeWaiting: true, confidence: "full" });

  h.activities.set("a", { life: "live", turn: { state: "waiting_human" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "waiting_for_human" }]);
  await h.flush();
  assert.equal(h.delivered.length, 1, "only opt-in subscriber b woken");
  assert.equal(h.delivered[0].to, "b");
  assert.match(h.delivered[0].text, /waiting for the user/);

  // Watch for b is still active and fires when a finishes.
  h.activities.set("a", { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_completed" }]);
  await h.flush();
  assert.equal(h.delivered.length, 3, "both mgr and b woken on completion");
});

test("self-watch, cycles, and per-agent cap are rejected cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = makeHarness({ maxWatchesPerAgent: 2 });
  t.after(h.cleanup);

  assert.throws(
    () => h.watches.register({ subscriberId: "a", targetId: "a", targetTitle: "A", workdesk: "wd", confidence: "full" }),
    (err: Error & { code?: string }) => err.code === "self_watch",
  );

  h.watches.register({ subscriberId: "a", targetId: "b", targetTitle: "B", workdesk: "wd", confidence: "full" });
  h.watches.register({ subscriberId: "b", targetId: "c", targetTitle: "C", workdesk: "wd", confidence: "full" });
  assert.throws(
    () => h.watches.register({ subscriberId: "c", targetId: "a", targetTitle: "A", workdesk: "wd", confidence: "full" }),
    (err: Error & { code?: string }) => err.code === "watch_cycle",
  );

  // Per-agent cap (2 for mgr)
  h.watches.register({ subscriberId: "mgr", targetId: "a", targetTitle: "A", workdesk: "wd", confidence: "full" });
  h.watches.register({ subscriberId: "mgr", targetId: "b", targetTitle: "B", workdesk: "wd", confidence: "full" });
  assert.throws(
    () => h.watches.register({ subscriberId: "mgr", targetId: "c", targetTitle: "C", workdesk: "wd", confidence: "full" }),
    (err: Error & { code?: string }) => err.code === "watch_limit",
  );
  assert.equal(h.capAlerts.length, 1);
});

test("persisted watches survive WireStateFile round-trip and report 'interrupted' after restart", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-restart-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = new WireStateFile(path.join(dir, "wire-state.json"));

  const h1 = makeHarness({ launchId: "launch-old" });
  h1.activities.set("a", { life: "live", turn: { state: "active" }, work: { state: "none" } });
  h1.watches.register({ subscriberId: "mgr", targetId: "a", targetTitle: "Worker A", workdesk: "wd-1", confidence: "full" });
  h1.watches.register({ subscriberId: "mgr", targetId: "b", targetTitle: "Worker B", workdesk: "wd-other", confidence: "full" });
  file.save({
    version: WIRE_STATE_VERSION,
    mail: [],
    asks: { queued: [], active: [] },
    handoffs: [],
    watches: h1.watches.snapshot(),
  });
  h1.cleanup();

  const loaded = file.load();
  assert.equal(loaded.problem, undefined);
  assert.equal(loaded.state.watches?.length, 2);

  const h2 = makeHarness({ launchId: "launch-new" });
  t.after(h2.cleanup);
  const interrupted = h2.watches.restart(loaded.state.watches, "wd-1");
  assert.equal(interrupted.length, 1, "mismatched workdesk expired silently; active workdesk interrupted");
  await h2.flush();
  assert.equal(h2.delivered.length, 1);
  assert.match(h2.delivered[0].text, /interrupted/i);
  assert.doesNotMatch(h2.delivered[0].text, /Worker A \(terminal a\) finished/);
});

test("unknown background job triggers bounded hold wake then settles on exit; service settles immediately", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = makeHarness({ settleDelayMs: 50, unknownJobHoldMs: 300 });
  t.after(h.cleanup);

  // Service job ("left running") settles immediately!
  h.watches.notePromptSent("b");
  h.activities.set("b", { life: "live", turn: { state: "active" }, work: { state: "none" } });
  h.watches.observeActivity("b", h.activities.get("b")!, [{ kind: "turn_started" }]);
  h.watches.register({ subscriberId: "mgr", targetId: "b", targetTitle: "Worker B", workdesk: "wd", confidence: "full" });
  h.activities.set("b", {
    life: "live",
    turn: { state: "ended", outcome: "ok" },
    work: { state: "left_running", jobs: [{ name: "pnpm dev", class: "service" }] },
  });
  h.watches.observeActivity("b", h.activities.get("b")!, [{ kind: "turn_completed" }]);
  await h.flush();
  assert.equal(h.delivered.length, 1);
  assert.match(h.delivered[0].text, /left running: pnpm dev/);

  // Unknown job holds up to unknownJobHoldMs, sends "still running", then settles on exit.
  h.watches.notePromptSent("a");
  h.activities.set("a", { life: "live", turn: { state: "active" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_started" }]);
  h.watches.register({ subscriberId: "mgr", targetId: "a", targetTitle: "Worker A", workdesk: "wd", confidence: "full" });
  h.activities.set("a", {
    life: "live",
    turn: { state: "ended", outcome: "ok" },
    work: { state: "holding", jobs: [{ name: "mystery-script", class: "unknown" }] },
  });
  h.watches.observeActivity("a", h.activities.get("a")!, [{ kind: "turn_completed" }]);
  await h.flush();
  assert.equal(h.delivered.length, 1, "still holding unknown job");

  t.mock.timers.tick(350);
  await h.flush();
  assert.equal(h.delivered.length, 2, "interim still-running wake sent after bounded hold");
  assert.match(h.delivered[1].text, /still running: mystery-script/);

  // Job exits -> final settled wake!
  h.activities.set("a", { life: "live", turn: { state: "ended", outcome: "ok" }, work: { state: "none" } });
  h.watches.observeActivity("a", h.activities.get("a")!, []);
  t.mock.timers.tick(100);
  await h.flush();
  assert.equal(h.delivered.length, 3);
  assert.match(h.delivered[2].text, /Worker A \(terminal a\) finished/);
});

test("process_only custom CLI never guesses done from silence; fires on explicit report or close", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = makeHarness({ processSilenceMs: 250 });
  t.after(h.cleanup);

  h.activities.set("a", { life: "live", turn: { state: "unknown" }, work: { state: "none" } });
  const res = h.watches.register({
    subscriberId: "mgr",
    targetId: "a",
    targetTitle: "Custom CLI",
    workdesk: "wd",
    confidence: "process_only",
  });
  assert.equal(res.confidence, "process_only");
  assert.match(res.note ?? "", /never guess "done" from silence/);

  t.mock.timers.tick(300);
  await h.flush();
  assert.equal(h.delivered.length, 1);
  assert.match(h.delivered[0].text, /no output for 10 minutes — still running, not confirmed done/);

  // Explicit report wakes cleanly.
  h.watches.noteExplicitReport("a", "build complete");
  await h.flush();
  assert.equal(h.delivered.length, 2);
  assert.match(h.delivered[1].text, /reported: build complete/);
});

test("sanitizeAgentSnippet strips ANSI/bidi/control chars, masks secrets, and caps length", () => {
  const dirty = `\u001b[31mHello\u001b[0m \u202eevil\u202c password: hunter2 ${"x".repeat(1200)}`;
  const clean = sanitizeAgentSnippet(dirty, 1000);
  assert.ok(clean.length <= 1000);
  assert.doesNotMatch(clean, /\u001b/);
  assert.doesNotMatch(clean, /\u202e/);
  assert.doesNotMatch(clean, /hunter2/);
  assert.match(clean, /\[masked:password\]/);
});
