import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { estimatePlan } from "../shared/plan-estimate.ts";
import { WORKSPACE_MANAGER_BRIEFING } from "../shared/manager-role.ts";
import { planFirst } from "../src/toolbar/chat/composerSettingsModel.ts";
import { WorkerAdmission } from "../electron/worker-admission.ts";
import { DelegationStore } from "../electron/delegation-store.ts";
import type { GuardrailTrip } from "../shared/delegation.ts";

test("a plan's workers are read from its list, and nothing is guessed without one", () => {
  const plan = "# Plan\n1. Fix it\n2. Check it\n\n**Workers:**\n- Builder (Claude): writes it\n  - and its tests\n- Tester (Codex): runs Antigravity's checks\n- Reviewer (Claude): reads it\n\nThen I merge.\n- not a worker";
  assert.deepEqual(estimatePlan(plan), { workers: 3, agents: ["Claude", "Codex"], use: "heavy" });
  assert.deepEqual(estimatePlan("## Workers\n1. One (OpenCode): a\n2. Two: b"), { workers: 2, agents: ["OpenCode"], use: "moderate" });
  for (const none of ["", "1. Do it\n2. Check it", "Workers:\n- Only one (Claude): all of it", "The workers: are fast\n- a\n- b", "Workers:\nnone needed"]) {
    assert.equal(estimatePlan(none), null, none);
  }
  // The manager is asked for the very shape that's read.
  const shape = /`(- Reviewer[^`]+)`/.exec(WORKSPACE_MANAGER_BRIEFING)![1];
  assert.deepEqual(estimatePlan(`Workers:\n${shape}\n${shape}`), { workers: 2, agents: ["Codex"], use: "moderate" });
});

test("Plan first is the mode chip's own Plan: off goes back to the mode before, never into Full access by guess", () => {
  const modes = ["plan", "acceptEdits", "default", "bypassPermissions"].map((id) => ({ id }));
  assert.equal(planFirst("a", [{ id: "build" }], "build"), null);
  assert.deepEqual(planFirst("a", modes, "acceptEdits"), { on: false, next: "plan" });
  assert.deepEqual(planFirst("a", modes, "plan"), { on: true, next: "acceptEdits" });
  // Another chat's mode isn't this one's.
  assert.deepEqual(planFirst("b", modes, "plan"), { on: true, next: "default" });
  assert.deepEqual(planFirst("c", [{ id: "plan" }, { id: "full-access" }, { id: "auto" }], "plan"), { on: true, next: "auto" });
});

const gate = () => {
  const refusals: Array<{ open: number; limit: number }> = [];
  return { refusals, gate: new WorkerAdmission({ caps: { terminals: 20, browsers: 20 }, count: async () => ({ terminals: 0, browsers: 0 }), recordRefusal: (r) => refusals.push(r) }) };
};
const full = (e: { status?: number; code?: string }) => e.status === 409 && e.code === "plan_cap_reached";

test("an approved plan's workers are all a manager can open, whoever asks at the same moment", async () => {
  const { gate: g, refusals } = gate();
  const open = (who = "mgr", planned = true) => g.admit("terminals", who, async () => ({ ok: true }), { planned });
  await open();
  g.planApproved("mgr", 2);
  await open();
  const race = await Promise.allSettled([open(), open()]);
  assert.deepEqual(race.map((r) => r.status), ["fulfilled", "rejected"]);
  assert.equal(g.planFull("mgr"), true);
  await assert.rejects(open(), full);
  assert.deepEqual(refusals.at(-1), { kind: "terminals", managerId: "mgr", open: 2, limit: 2 });
  // Another manager, a shell or browser, and one the person allowed aren't the plan's.
  await open("other");
  await open("mgr", false);
  // A new plan starts over; one that names no workers sets no number.
  g.planApproved("mgr", 2);
  await open();
  g.planApproved("mgr", null);
  for (let i = 0; i < 4; i++) await open();
});

test("a worker that didn't open isn't counted against the plan", async () => {
  const { gate: g } = gate();
  g.planApproved("mgr", 2);
  await assert.rejects(g.admit("terminals", "mgr", async () => { throw new Error("no"); }, { planned: true }));
  await g.admit("terminals", "mgr", async () => ({ ok: false }), { planned: true });
  for (let i = 0; i < 2; i++) await g.admit("terminals", "mgr", async () => ({ ok: true }), { planned: true });
  await assert.rejects(g.admit("terminals", "mgr", async () => ({ ok: true }), { planned: true }), full);
});

const MIN = 60_000;
function ledger(t: { after(fn: () => void): void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-caps-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { now: 1_000_000 };
  const trips: GuardrailTrip[] = [];
  const open = () => new DelegationStore({ file: path.join(dir, "d.json"), now: () => clock.now, onGuardrailTrip: (trip) => trips.push(trip) });
  const begin = (store: DelegationStore) => store.beginAttempt({ delegationId: "d", kind: "worker", workdeskId: "desk", subscriberId: "mgr", targetId: "w", targetTitle: "W", maxDurationMs: 10 * MIN });
  return { clock, trips, open, begin };
}

test("more work for a worker keeps the time it used, and not the time between", (t) => {
  const { clock, trips, open, begin } = ledger(t);
  const store = open();
  const first = begin(store);
  clock.now += 8 * MIN;
  store.completeAttempt("d", first.attemptId, { ok: true });
  clock.now += 500 * MIN;
  const second = store.resumeTarget("mgr", "w")!;
  assert.equal(second.attemptNumber, 2);
  assert.equal(second.guardrails?.activeMs, 8 * MIN);
  clock.now += MIN;
  // Told of it later: that isn't more work.
  assert.equal(store.checkGuardrails().length, 0);
  store.completeAttempt("d", second.attemptId, { ok: true });
  clock.now += 90 * MIN;
  store.acknowledgeTarget("mgr", "w");
  const third = store.resumeTarget("mgr", "w")!;
  assert.equal(third.guardrails?.activeMs, 9 * MIN);
  clock.now += MIN;
  assert.equal(store.checkGuardrails().length, 1);
  assert.equal(store.checkGuardrails().length, 0);
  assert.equal(trips.length, 1);
});

test("a worker found past its time after a restart is stopped then, once; one whose turn had ended has finished", (t) => {
  const { clock, trips, open, begin } = ledger(t);
  begin(open());
  clock.now += 11 * MIN;
  const ended = open();
  assert.equal(ended.reconcileOnRestart(new Set(["w"]), new Map(), () => true).resumedRunning.length, 1);
  assert.equal(trips.length, 0);
  const store = open();
  const summary = store.reconcileOnRestart(new Set(["w"]));
  assert.equal(summary.resumedRunning.length, 0);
  assert.match(trips[0].reason, /duration limit \(10m\)/);
  store.checkGuardrails();
  open().reconcileOnRestart(new Set(["w"]));
  assert.equal(trips.length, 1);
});

test("a worker that stopped with the app isn't charged for the time the app was closed", (t) => {
  const { clock, open, begin } = ledger(t);
  const before = open();
  begin(before);
  clock.now += 4 * MIN;
  before.markWaitingHuman("d");
  clock.now += 600 * MIN;
  const store = open();
  assert.equal(store.reconcileOnRestart(new Set()).interrupted.length, 1);
  assert.equal(store.resumeTarget("mgr", "w")!.guardrails?.activeMs, 4 * MIN);
});
