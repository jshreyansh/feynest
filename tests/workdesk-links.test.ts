import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkdeskLinkStore } from "../electron/workdesk-bridge/link-store.js";
import { WorkdeskBridgeService } from "../electron/workdesk-bridge/bridge-service.js";
import { WorkdeskReplyTracker } from "../electron/workdesk-bridge/reply-tracker.js";
import { registerWorkdeskLinksIpc } from "../electron/workdesk-bridge/links-ipc.js";
import { TaskStore } from "../electron/task-store.js";
import type { WorkdeskPartnerStatus, WorkdeskMessageStatus } from "../shared/workdesk-links.js";
import type { Task } from "../shared/task.js";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "workdesk-links-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const a = { hostId: "self", workdeskId: "a" }, b = { hostId: "self", workdeskId: "b" };
function fixture(status: WorkdeskPartnerStatus = "online") {
  const file = path.join(root, `${++n}.json`), linkStore = new WorkdeskLinkStore(file);
  const states: WorkdeskMessageStatus[] = []; let wakes = 0, deliveries = 0;
  const taskStore = new TaskStore(path.join(root, `tasks-${n}`));
  const deps = { linkStore, taskStore, listLocalWorkdesks: () => [{ id: "a", name: "Alpha", status: "online" as const }, { id: "b", name: "Beta", status }], listRemoteWorkdesks: () => [{ hostId: "remote", hostName: "Other Mac", workdeskId: "c", name: "Gamma", status: "offline" as const }], wakeWorkdesk: async () => { wakes++; return true; }, deliverToManager: async () => { deliveries++; return { status: "working" as const }; }, emitMessageChanged: (c: { status: WorkdeskMessageStatus }) => states.push(c.status) };
  const service = new WorkdeskBridgeService(deps);
  return { file, linkStore, service, taskStore, deps, states, counts: () => ({ wakes, deliveries }), link: () => service.createLink({ fromWorkdeskId: "a", partner: b, userApproved: true }) };
}
test("canonical pair persists, projects both ways, updates and unlinks symmetrically", () => {
  const f = fixture(); let events = 0; const unsubscribe = f.linkStore.subscribe(() => events++);
  const link = f.service.createLink({ fromWorkdeskId: "b", partner: a, whoCanStart: "partner_only", userApproved: true });
  assert.deepEqual(link.link.a, a); assert.equal(f.service.listLinks("a")[0].whoCanStart, "this_only");
  assert.equal(f.service.listLinks("b")[0].whoCanStart, "partner_only");
  assert.deepEqual(new WorkdeskLinkStore(f.file).get(link.id), link.link);
  assert.throws(() => f.link(), { code: "already_linked" });
  f.service.updateLink({ linkId: link.id, viewerWorkdeskId: "b", whoCanStart: "this_only", canSend: "messages_only" });
  assert.equal(f.service.listLinks("a")[0].whoCanStart, "partner_only");
  assert.equal(f.service.listLinks("a")[0].canSend, "messages_only");
  assert.throws(() => f.linkStore.removeLink(link.id, { hostId: "self", workdeskId: "outsider" }), { code: "not_member" });
  assert.equal(f.service.listTargets("a").find(t => t.name === "Beta")?.linked, true);
  assert.equal(f.service.listTargets("a").find(t => t.name === "Gamma")?.hostName, "Other Mac");
  assert.deepEqual(f.service.removeLink(link.id, "b"), { removed: true });
  assert.equal(f.service.listLinks("a").length, 0); assert.equal(f.service.listLinks("b").length, 0);
  assert.equal(events, 3); unsubscribe();
  assert.deepEqual(new WorkdeskLinkStore(f.file).all(), []);
});
test("consent, self-links, immutable snapshots and newer-only sync", () => {
  const f = fixture();
  assert.throws(() => f.service.createLink({ fromWorkdeskId: "a", partner: b, userApproved: false }), { code: "consent_required" });
  assert.throws(() => f.service.createLink({ fromWorkdeskId: "a", partner: a, userApproved: true }), { code: "self_link" });
  const link = f.link().link;
  assert.equal(f.linkStore.applyRemoteSync({ upsert: link }), false);
  assert.equal(f.linkStore.applyRemoteSync({ upsert: { ...link, updatedAt: link.updatedAt + 1, whenAsleep: "hold" } }), true);
  link.a.workdeskId = "mutated"; assert.deepEqual(f.linkStore.all()[0].a, a);
  assert.equal(f.linkStore.applyRemoteSync({ removeLinkId: link.id }), true);
  assert.equal(f.linkStore.applyRemoteSync({ removeLinkId: link.id }), false);
});
test("messages enforce link and direction and validate body", async () => {
  const f = fixture(); const send = (body = "hello") => f.service.sendMessage({ fromWorkdeskId: "a", to: b, body });
  await assert.rejects(send(), { code: "not_linked" });
  const link = f.link(); f.service.updateLink({ linkId: link.id, viewerWorkdeskId: "a", whoCanStart: "partner_only" });
  await assert.rejects(send(), { code: "not_allowed_to_start" });
  f.service.updateLink({ linkId: link.id, viewerWorkdeskId: "a", whoCanStart: "both" });
  await assert.rejects(send("  "), { code: "invalid_body" }); await assert.rejects(send("x".repeat(16001)), { code: "invalid_body" });
  const card = await send(" hello "); assert.equal(card.body, "hello"); assert.equal(card.status, "working");
  assert.equal(f.service.recordReply(card.id, "done", [{ title: "Report" }])?.status, "replied");
  assert.equal(f.service.listMessages("b")[0].reply, "done"); assert.deepEqual(f.service.listMessages("elsewhere"), []);
  for (let i = 0; i < 201; i++) await send();
  assert.equal(f.service.listMessages("a").length, 201);
  assert.ok(f.service.listMessages("a").every(card => card.status === "working"));
});
test("asleep ask can hold then wake; hold and automatic wake policies", async () => {
  for (const status of ["asleep", "offline"] as const) {
    const f = fixture(status), link = f.link();
    const send = () => f.service.sendMessage({ fromWorkdeskId: "a", to: b, body: "hello" });
    const card = await send(); assert.equal(card.status, "asleep");
    assert.equal((await f.service.resolveAsleepMessage(card.id, "hold")).status, "held");
    assert.equal((await f.service.resolveAsleepMessage(card.id, "wake")).status, "working");
    assert.equal(f.service.recordReply(card.id, "done")?.status, "replied");
    assert.deepEqual(f.states, ["sent", "asleep", "held", "waking", "working", "replied"]);
    f.service.updateLink({ linkId: link.id, viewerWorkdeskId: "a", whenAsleep: "hold" }); assert.equal((await send()).status, "held");
    f.service.updateLink({ linkId: link.id, viewerWorkdeskId: "a", whenAsleep: "wake" }); assert.equal((await send()).status, "working");
    assert.deepEqual(f.counts(), { wakes: 2, deliveries: 2 });
    const failed = new WorkdeskBridgeService({ ...f.deps, wakeWorkdesk: async () => false }); assert.equal((await failed.sendMessage({ fromWorkdeskId: "a", to: b, body: "hi" })).status, "failed");
  }
});
function source(f: ReturnType<typeof fixture>): Task {
  const task = f.taskStore.create("a", { title: "Source", doneWhen: ["Checked"], then: [{ target: b, title: "Follow-up", body: "Scoped brief", doneWhen: ["Published"] }] }, "user");
  return f.taskStore.change("a", task.id, "user", t => ({ ...t, closed: { as: "done", at: new Date().toISOString(), by: "user", how: "checked" } }));
}
test("Then requires proof and link permission, creates Made from once, syncs only status", () => {
  const f = fixture(), link = f.link(); let task = source(f);
  assert.equal(f.service.evaluateTaskThenClauses(task)[0].action, "skipped_unproved");
  task = f.taskStore.change("a", task.id, "user", t => ({ ...t, doneWhen: t.doneWhen.map(l => ({ ...l, proof: { src: "no", text: "unproved" } })) }));
  assert.equal(f.service.evaluateTaskThenClauses(task)[0].action, "skipped_unproved");
  task = f.taskStore.change("a", task.id, "user", t => ({ ...t, doneWhen: t.doneWhen.map(l => ({ ...l, proof: { src: "saw", text: "Tests passed" } })) }));
  f.service.updateLink({ linkId: link.id, viewerWorkdeskId: "a", canSend: "messages_only" });
  assert.equal(f.service.evaluateTaskThenClauses(task)[0].action, "skipped_disallowed"); assert.equal(f.taskStore.all().length, 1);
  f.service.updateLink({ linkId: link.id, viewerWorkdeskId: "a", canSend: "messages_and_followups" });
  const result = f.service.evaluateTaskThenClauses(task)[0]; assert.equal(result.action, "created");
  let downstream = f.taskStore.get("b", result.taskId!)!;
  assert.deepEqual(downstream.madeFrom, { kind: "task", label: `T-${task.n} Source`, target: task.id, hostId: "self", workdeskId: "a", workdeskName: "Alpha", taskId: task.id });
  assert.equal(f.taskStore.get("a", task.id)?.then?.[0].createdTaskRef?.taskId, downstream.id);
  f.taskStore.change("a", task.id, "user", t => ({ ...t, closed: null }));
  task = f.taskStore.change("a", task.id, "user", t => ({ ...t, closed: { as: "done", by: "user", at: new Date().toISOString(), how: "again" } }));
  assert.equal(new WorkdeskBridgeService(f.deps).evaluateTaskThenClauses(task)[0].action, "skipped_already_created");
  assert.equal(f.service.evaluateTaskThenClauses(task)[0].action, "skipped_already_created"); assert.equal(f.taskStore.all().length, 2);
  const before = f.taskStore.get("a", task.id)!;
  downstream = f.taskStore.change("b", downstream.id, "user", t => ({ ...t, body: "Private downstream words", closed: { as: "done", by: "user", at: new Date().toISOString(), how: "done" } }));
  assert.equal(f.service.syncDownstreamTaskStatus(downstream), true);
  const after = f.taskStore.get("a", task.id)!;
  assert.equal(after.then?.[0].createdTaskRef?.status, "done");
  assert.deepEqual({ ...after, then: before.then, updated: before.updated, rev: before.rev }, before);
  assert.equal(f.service.syncDownstreamTaskStatus(downstream), false);
});
test("IPC denies unauthorized calls and rejects malformed input before service", async () => {
  const f = fixture(); const handlers = new Map<string, (...args: any[]) => any>(); let allowed = false;
  registerWorkdeskLinksIpc({ handle: (channel, fn) => { handlers.set(channel, fn); }, allowed: () => allowed, service: f.service });
  assert.equal(handlers.size, 8);
  for (const handler of handlers.values()) assert.deepEqual(await handler({}), { ok: false, error: "Not allowed" });
  allowed = true;
  for (const handler of handlers.values()) assert.equal((await handler({}, null)).ok, false);
  assert.equal((await handlers.get("workdesk-links:create")!({}, { fromWorkdeskId: "a", partner: b, userApproved: true, whoCanStart: "invalid" })).ok, false);
  assert.equal((await handlers.get("workdesk-links:create")!({}, { fromWorkdeskId: "a", partner: b, userApproved: true })).ok, true);
  assert.equal((await handlers.get("workdesk-links:list")!({}, "a")).value.length, 1);
});

test("WorkdeskReplyTracker captures chat replies after marker, handles explicit reply, exit, and held replies", async () => {
  const replies: Array<{ cardId: string; text: string }> = [];
  const failures: Array<{ cardId: string; error: string }> = [];
  const tracker = new WorkdeskReplyTracker({
    onReply: (entry, text) => { replies.push({ cardId: entry.cardId, text }); },
    onFailure: (entry, error) => { failures.push({ cardId: entry.cardId, error }); },
  });
  tracker.track({
    cardId: "card-1",
    fromWorkdeskId: "a",
    fromLabel: "Default",
    toWorkdeskId: "b",
    toLabel: "Workdesk 2",
    targetManagerId: "mgr-b",
    sentAt: Date.now(),
  });
  // Prior turn ends before our message was even seen in transcript: do not pop or reply yet.
  assert.equal(await tracker.onChatTurnEnded("mgr-b", () => ({ seenPrompt: false, text: null })), false);
  assert.equal(tracker.hasPending("mgr-b"), true);
  // Now the partner finishes the turn for card-1: capture reply and clear pending.
  assert.equal(await tracker.onChatTurnEnded("mgr-b", () => ({ seenPrompt: true, text: "Classic" })), true);
  assert.deepEqual(replies, [{ cardId: "card-1", text: "Classic" }]);
  assert.equal(tracker.hasPending("mgr-b"), false);

  // Explicit reply back from Workdesk 2 consumes pending card so turn_ended will not duplicate it.
  tracker.track({
    cardId: "card-2",
    fromWorkdeskId: "a",
    fromLabel: "Default",
    toWorkdeskId: "b",
    toLabel: "Workdesk 2",
    targetManagerId: "mgr-b",
    sentAt: Date.now(),
  });
  assert.equal(tracker.consumeExplicitReply("b", "a")?.cardId, "card-2");
  assert.equal(await tracker.onChatTurnEnded("mgr-b", () => ({ seenPrompt: true, text: "Duplicate" })), false);

  // Target exits mid-turn: mark failed instead of hanging on working.
  tracker.track({
    cardId: "card-3",
    fromWorkdeskId: "a",
    fromLabel: "Default",
    toWorkdeskId: "b",
    toLabel: "Workdesk 2",
    targetManagerId: "mgr-b",
    sentAt: Date.now(),
  });
  tracker.onTargetExited("mgr-b");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].cardId, "card-3");

  // Held replies drain once when sender wakes.
  tracker.queueHeldReply("a", "reply-1");
  assert.deepEqual(tracker.drainHeldReplies("a"), ["reply-1"]);
  assert.deepEqual(tracker.drainHeldReplies("a"), []);
});

test("restarting WorkdeskBridgeService reconciles stale working cards without touching held cards", async () => {
  const f = fixture();
  const messagesFile = path.join(root, `reconcile-${++n}.json`);
  const service = new WorkdeskBridgeService({ ...f.deps, messagesFile });
  service.createLink({ fromWorkdeskId: "a", partner: b, userApproved: true });
  const card = await service.sendMessage({ fromWorkdeskId: "a", to: b, body: "hello" });
  assert.equal(card.status, "working");
  const restarted = new WorkdeskBridgeService({ ...f.deps, messagesFile });
  const loaded = restarted.listMessages("a")[0];
  assert.equal(loaded.status, "failed");
  assert.match(loaded.error ?? "", /restarted/i);
});

test("background workdesk Manager can list links and message partner using its own workdesk id", async () => {
  const { ApiServer } = await import("../electron/api-server.js");
  const f = fixture();
  f.link();
  const fake = {
    deps: {
      workdeskBridge: f.service,
      resolveManagerWorkdeskId: (tid: string) => (tid === "mgr-b" ? "b" : null),
    },
    execRenderer: async (code: string) => {
      if (code.includes("workdeskOfManager")) return null;
      return { here: false, manager: "mgr-a" };
    },
  };
  const requireAny = (ApiServer.prototype as any).requireAnyWorkdeskManager;
  const listLinked = (ApiServer.prototype as any).terminalListLinkedWorkdesks;
  const sendLinked = (ApiServer.prototype as any).terminalMessageLinkedWorkdesk;
  // Background manager "mgr-b" succeeds for workdesk "b" even though it is not the active canvas.
  const listed = await listLinked.call({ ...fake, requireAnyWorkdeskManager: requireAny }, "mgr-b");
  assert.equal(listed.workdeskId, "b");
  assert.equal(listed.links.length, 1);
  assert.equal(listed.links[0].address.workdeskId, "a");
  // Sending from background manager "mgr-b" to "a" attributes fromWorkdeskId = "b".
  const sent = await sendLinked.call({ ...fake, requireAnyWorkdeskManager: requireAny }, "mgr-b", {
    workdeskId: "a",
    message: "Hello from background workdesk",
  });
  assert.equal(sent.from.workdeskId, "b");
  assert.equal(sent.to.workdeskId, "a");
  // A non-manager worker still gets 403 not_workspace_manager.
  await assert.rejects(
    listLinked.call({ ...fake, requireAnyWorkdeskManager: requireAny }, "worker-9"),
    { status: 403, code: "not_workspace_manager" },
  );
});
