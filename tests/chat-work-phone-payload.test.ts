import test from "node:test";
import assert from "node:assert/strict";
import { deriveAgentRowState, type PublishedActivity } from "../shared/agent-activity";
import { MOBILE_PROTOCOL_VERSION } from "../shared/mobile-protocol";
import { overlayThreadActivity, workdesksFrom } from "../electron/mobile-bridge/service";
import { notchActivityStatus } from "../electron/notch-island/notch-aggregator";
import { derivePublishedTerminalState } from "../src/components/sessionPanelModel";
import { buildWorkdeskSections } from "../src/workdesk/workdeskModel";
import { chatTasks } from "../electron/mobile-bridge/thread";
import { belongsTo } from "../shared/task-scope";
import { makeTask, parseNewTask } from "../shared/task-ops";
import type { Task } from "../shared/task";

const thread = { terminalId: "worker", workdeskId: "other", workdeskName: "Other", name: "Worker", agent: "codex" as const, chat: false };
const activity = (state: "active" | "waiting_human" | "ended", outcome: "ok" | "error" | "aborted" = "ok", holding = false): PublishedActivity => ({ terminalId: "worker", workdeskId: "other", life: "live", confidence: "full", turn: { state, outcome, seq: 1, startedAt: 1000, endedAt: state === "ended" ? 2000 : null }, work: holding ? { state: "holding", jobs: [{ name: "build", class: "finite" }] } : { state: "none" } });

test("inactive-workdesk worker uses main activity; legacy readers still see working", () => {
  const desks = workdesksFrom([{ workdeskId: "other", name: "Other", active: false, threads: [{ ...thread, type: "codex", ptyRunning: false }] }]);
  const result = overlayThreadActivity(desks[0].threads[0], activity("active"));
  assert.equal(result.terminalActivity, "working");
  assert.equal(result.agentState, "working");
  assert.equal(result.ptyRunning, true);
  assert.equal(MOBILE_PROTOCOL_VERSION, 1);
  assert.equal(result.ptyBusy, true);
});

test("failure is neither idle nor a fabricated input request", () => {
  const result = overlayThreadActivity(thread, activity("ended", "error"));
  assert.equal(result.agentState, "failed");
  assert.equal(result.terminalActivity, "unknown");
  assert.equal(result.stateSince, new Date(2000).toISOString());
});

test("state matrix uses one authority across mobile, Notch and workdesk", () => {
  for (const a of [activity("active"), activity("waiting_human"), activity("ended"), activity("ended", "ok", true), activity("ended", "error"), activity("ended", "aborted"), null]) {
    const row = deriveAgentRowState({ activity: a, now: 3000 });
    const mobile = overlayThreadActivity(thread, a);
    assert.equal(mobile.agentState, row === "stopped" ? "unknown" : row);
    const panel = derivePublishedTerminalState(a);
    const notch = notchActivityStatus(a);
    assert.equal(notch, panel.state === "active" ? "running" : panel.attentionReason === "error" ? "error" : panel.state === "attention" ? "needs_you" : "idle");
    const sections = buildWorkdeskSections({ projects: [{ id: "p", name: "P", worktrees: [{ id: "w", name: "W", terminals: [{ id: "worker", type: "codex", title: "Worker" }] }] }] as any, activity: a ? { worker: a } : {}, telemetry: new Map(), browsers: [], identityNames: {}, tasks: [], notes: [], managerTerminalId: null });
    assert.equal(sections.agents[0].state, panel.state);
  }
  // Finishing a turn without a tracked handoff means idle, not task completion.
  assert.equal(deriveAgentRowState({ activity: activity("ended"), handOff: { turnSeq: 1 }, now: 3000 }), "finished");
  assert.equal(overlayThreadActivity(thread, activity("ended")).agentState, "idle");
});

test("closed, moving and idle redraws cannot become working", () => {
  const idle = activity("ended");
  assert.equal(overlayThreadActivity(thread, { ...idle, life: "closed" }).agentState, "closed");
  assert.equal(overlayThreadActivity(thread, { ...idle, life: "moving" }).agentState, "starting");
  const before = overlayThreadActivity(thread, idle);
  const redrawn = overlayThreadActivity(thread, { ...idle, tool: "spinner" });
  assert.deepEqual(redrawn, before);
});

test("phone and desktop share task ownership including maker and worker history", () => {
  const ctx = { at: "2026-12-25T00:00:00Z", by: "user", newId: () => "id" };
  const task = makeTask(parseNewTask({ title: "Audit" }), { id: "t", n: 1, workdesk: "other" }, ctx);
  const tasks = [task, { ...task, id: "made", madeFrom: { target: "worker" } }, { ...task, id: "closed", closed: true }] as Task[];
  const scope = { chat: "worker", workers: new Set<string>() };
  assert.deepEqual(chatTasks(tasks, "worker").map(t => t.id), tasks.filter(t => belongsTo(t, scope)).map(t => t.id));
});
