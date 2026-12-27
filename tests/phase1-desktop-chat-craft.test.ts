import { after, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import type { RecentWakeOutcome, HeldWakeEntry, WakeVisibilitySnapshot } from "../shared/wake-visibility";
import type { ChatTranscript } from "../shared/chat-transcript";

/**
 * The desktop chat (Phase 1): the queue after a failed send, the wake store,
 * the orchestration bar, and a turn's work on one line. The components are
 * the real ones, drawn into jsdom; only pictures and stylesheets, which Vite
 * loads in the app, are left empty here.
 */
registerHooks({
  resolve: (specifier, context, next) =>
    /\.(png|svg|css|webp|jpg)(\?.*)?$/.test(specifier) ? { url: `data:text/javascript,export default ""`, shortCircuit: true } : next(specifier, context),
});

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost", pretendToBeVisual: true });
const w = dom.window as unknown as Window & typeof globalThis;
class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(w, { ResizeObserver: Observer, IntersectionObserver: Observer, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
(w.HTMLElement.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
for (const key of ["window", "document", "HTMLElement", "Element", "Node", "MutationObserver", "ResizeObserver", "IntersectionObserver", "localStorage", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "matchMedia", "CSS", "DOMParser", "HTMLInputElement", "HTMLTextAreaElement", "Event", "CustomEvent"] as const) {
  const value = key === "window" ? w : (w as unknown as Record<string, unknown>)[key];
  if (value !== undefined) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The main process's side of the wakes, as the preload hands it over.
let listener: ((s: WakeVisibilitySnapshot) => void) | null = null;
let subscriptions = 0;
const calls: unknown[][] = [];
let deliver: () => Promise<{ ok: boolean; delivered: number; remaining: number; detail?: string }> = async () => ({ ok: true, delivered: 1, remaining: 0 });
let first: WakeVisibilitySnapshot = { updatedAt: 1, bySubscriber: {} };
const wakes = {
  snapshot: async () => first,
  onChanged: (cb: (s: WakeVisibilitySnapshot) => void) => {
    subscriptions++;
    listener = cb;
    return () => {};
  },
  deliverNow: (...args: unknown[]) => (calls.push(["deliver", ...args]), deliver()),
  // The main process answers a dismiss with nothing.
  dismiss: async (...args: unknown[]) => void calls.push(["dismiss", ...args]),
  promoteToTask: async (...args: unknown[]) => (calls.push(["promote", ...args]), { ok: true, taskId: "task-9" }),
  stats: async () => ({}),
};

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useQueueSender } = await import("../src/toolbar/chat/LongRunning.tsx");
const { nextQueued } = await import("../src/toolbar/chat/longRunningModel.ts");
const { useManagerChatStore } = await import("../src/stores/managerChatStore.ts");
const { useNotificationStore } = await import("../src/stores/notificationStore.ts");
const { useChatDraftStore } = await import("../src/stores/chatDraftStore.ts");
const store = await import("../src/stores/wakeVisibilityStore.ts");
const model = await import("../src/toolbar/chat/chatWorkModel.ts");
const work = await import("../src/toolbar/chat/workRowModel.ts");
const { Activity } = await import("../src/toolbar/chat/Activity.tsx");
const { ChatThread } = await import("../src/toolbar/chat/ChatThread.tsx");
const { EMPTY_TRANSCRIPT } = await import("../shared/chat-transcript.ts");
const { en } = await import("../src/i18n/en.ts");
const { zh } = await import("../src/i18n/zh.ts");
// After the stores load: they read the rest of the preload as they start.
(w as unknown as { feynest: unknown }).feynest = { wakes };

const roots: Array<{ unmount: () => void }> = [];
async function draw(element: Parameters<ReturnType<typeof createRoot>["render"]>[0]) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(element));
  return { host, render: (next: typeof element) => act(async () => root.render(next)) };
}
after(async () => {
  await act(async () => roots.forEach((r) => r.unmount()));
  dom.window.close();
});

const held = (key: string, over: Partial<HeldWakeEntry> = {}): HeldWakeEntry => ({
  key, subscriberId: "mgr", workdesk: "d", source: "watch", summary: `${key} is done`, enqueuedAt: 0, heldReason: "draft", heldSince: 0, tries: 0, ...over,
});
const recent = (key: string, over: Partial<RecentWakeOutcome> = {}): RecentWakeOutcome => ({
  key, subscriberId: "mgr", workdesk: "d", source: "watch", summary: `${key} is done`, finishedAt: 0, deliveryState: "ready", ...over,
});
const snap = (updatedAt: number, heldList: HeldWakeEntry[], recentList: RecentWakeOutcome[] = [], pausedAfterStop = false): WakeVisibilitySnapshot => ({
  updatedAt, bySubscriber: { mgr: { subscriberId: "mgr", pausedAfterStop, held: heldList, recent: recentList } },
});

// ── a) the queue ────────────────────────────────────────────────────

test("a rejected send frees the queue: later messages go, the failed one waits for a turn and is kept", async () => {
  const id = "queue-chat";
  const sent: string[] = [];
  let fileGone = true;
  const send = async (text: string) => {
    sent.push(text);
    if (text === "with file" && fileGone) throw new Error("file is gone");
    return true;
  };
  const Probe = ({ transcript }: { transcript: ChatTranscript }) => {
    useQueueSender(id, transcript, send);
    return null;
  };
  const idle = EMPTY_TRANSCRIPT;
  const running = { ...idle, running: true };
  useManagerChatStore.getState().enqueue(id, "with file");
  useManagerChatStore.getState().enqueue(id, "second");
  const { render } = await draw(createElement(Probe, { transcript: idle }));

  // Tried once, not over and over, and the next one went without a remount.
  assert.deepEqual(sent, ["with file", "second"]);
  assert.deepEqual(useManagerChatStore.getState().queues[id].map((q) => q.text), ["with file"]);
  assert.ok(JSON.stringify(useNotificationStore.getState()).includes("file is gone"), "the failure is said");

  // The turn "second" started runs and ends: the failed one is tried again.
  fileGone = false;
  await render(createElement(Probe, { transcript: running }));
  assert.equal(sent.length, 2);
  await render(createElement(Probe, { transcript: { ...idle } }));
  assert.deepEqual(sent, ["with file", "second", "with file"]);
  assert.deepEqual(useManagerChatStore.getState().queues[id], []);
});

test("a lone rejected message isn't retried in a loop, and one queued after it still goes", async () => {
  const id = "queue-lone";
  const sent: string[] = [];
  const send = async (text: string) => {
    sent.push(text);
    if (text === "bad") throw new Error("no");
    return true;
  };
  const transcript = EMPTY_TRANSCRIPT;
  const Probe = () => (useQueueSender(id, transcript, send), null);
  useManagerChatStore.getState().enqueue(id, "bad");
  await draw(createElement(Probe));
  assert.deepEqual(sent, ["bad"]);
  await act(async () => useManagerChatStore.getState().enqueue(id, "good"));
  assert.deepEqual(sent, ["bad", "good"]);
});

test("nextQueued keeps the order and skips what's held back", () => {
  const q = [{ id: "1" }, { id: "2" }];
  assert.equal(nextQueued(q, new Set())?.id, "1");
  assert.equal(nextQueued(q, new Set(["1"]))?.id, "2");
  assert.equal(nextQueued(q, new Set(["1", "2"])), null);
});

// ── b) the wake store ───────────────────────────────────────────────

test("the store subscribes once, takes snapshots in, and drops an older one", async () => {
  first = snap(10, [held("a")]);
  store.startWakeVisibility();
  store.startWakeVisibility();
  await new Promise((r) => setTimeout(r, 0));
  const read = () => store.selectWakes("mgr")(store.useWakeVisibilityStore.getState());
  assert.equal(subscriptions, 1);
  assert.deepEqual(read().held.map((h) => h.key), ["a"]);
  listener!(snap(20, [held("a"), held("b")]));
  listener!(snap(15, []));
  assert.deepEqual(read().held.map((h) => h.key), ["a", "b"]);
});

test("selectors are stable: an unchanged chat keeps its object, and an empty one is always the same", () => {
  const read = (id: string) => store.selectWakes(id)(store.useWakeVisibilityStore.getState());
  const before = read("mgr");
  listener!(snap(30, [held("a"), held("b")]));
  assert.equal(read("mgr"), before);
  assert.equal(read("nobody"), read("someone else"));
  assert.equal(read("nobody").held, read("nobody").held);
});

test("deliverNow, dismiss and promoteToTask reach the main process, and a failure is kept until the next try", async () => {
  const s = store.useWakeVisibilityStore;
  const id = store.wakeActionId("mgr", "a");
  calls.length = 0;

  let release!: () => void;
  deliver = () => new Promise((r) => (release = () => r({ ok: false, delivered: 0, remaining: 1, detail: "offline" })));
  const going = s.getState().deliverNow("mgr", "a");
  assert.equal(s.getState().pending[id], "deliver");
  assert.equal(await s.getState().deliverNow("mgr", "a"), false, "a second press while it goes does nothing");
  release();
  assert.equal(await going, false);
  assert.deepEqual(s.getState().errors[id], { action: "deliver", detail: "offline" });
  assert.equal(s.getState().pending[id], undefined);

  deliver = async () => { throw new Error("no window"); };
  assert.equal(await s.getState().deliverNow("mgr", "a"), false);
  assert.equal(s.getState().errors[id].detail, "no window");

  deliver = async () => ({ ok: true, delivered: 1, remaining: 0 });
  assert.equal(await s.getState().deliverNow("mgr", "a"), true);
  assert.equal(s.getState().errors[id], undefined);

  assert.equal(await s.getState().promoteToTask("mgr", "a"), "task-9");
  assert.equal(await s.getState().dismiss("mgr", "a"), true, "an empty answer is not a failure");
  assert.deepEqual(calls, [["deliver", "mgr", "a"], ["deliver", "mgr", "a"], ["deliver", "mgr", "a"], ["promote", "mgr", "a"], ["dismiss", "mgr", "a"]]);
});

test("a failed read is kept and said, and cleared by one that works", async () => {
  const good = wakes.snapshot;
  wakes.snapshot = async () => { throw new Error("no handler"); };
  await store.loadWakes();
  assert.equal(store.useWakeVisibilityStore.getState().loadError, "no handler");
  wakes.snapshot = good;
  await store.loadWakes();
  assert.equal(store.useWakeVisibilityStore.getState().loadError, null);
});

// ── the bar ─────────────────────────────────────────────────────────

test("a result is listed once, a dismissed one is gone, and a delivered one leaves after a while", () => {
  const min = 60_000;
  const wakesOf = (h: HeldWakeEntry[], r: RecentWakeOutcome[]) => snap(1, h, r).bySubscriber.mgr;
  const list = model.delegationResults(
    wakesOf([held("a", { heldReason: "stopped" })], [recent("a"), recent("dismissed"), recent("b", { deliveryState: "received", deliveredAt: 5 * min }), recent("c", { deliveryState: "handed_over", finishedAt: 6 * min })]),
    {},
    7 * min,
  );
  assert.deepEqual(list.map((r) => [r.key, r.state]), [["a", "held"], ["c", "telling"], ["b", "received"]]);
  assert.deepEqual(model.delegationResults(wakesOf([], [recent("b", { deliveryState: "received", deliveredAt: 0 })]), {}, 11 * min), []);
  assert.equal(model.delegationResults(wakesOf([held("t", { source: "task" })], []), {}, 0)[0].canPromote, false);
  assert.equal(model.delegationResults(wakesOf([held("q", { heldReason: "queued" })], []), {}, 0)[0].state, "telling");
  assert.equal(model.delegationResults(wakesOf([held("q", { heldReason: "queued", tries: 2 })], []), {}, 0)[0].state, "held");
  const around = (wakes: ReturnType<typeof wakesOf>, now: number) =>
    model.buildChatWork({ chat: "mgr", terminals: [], activity: () => undefined, openAsk: () => false, records: [], wakes, hidden: {}, onTasks: new Set(), dismissed: new Set(), now });
  const mixed = around(wakesOf([held("x", { heldReason: "busy", heldSince: 3 * min }), held("y", { heldReason: "stopped", heldSince: 5 * min })], []), 7 * min);
  assert.deepEqual(mixed.held, { reason: "stopped", waitedMs: 4 * min, results: 2, allBusy: false, allQueued: false });
  assert.equal(mixed.counts.finished, 2);
  assert.equal(model.hasWork(around(wakesOf([], []), 0)), false);
  assert.deepEqual([0, 4 * min, 125 * min, 49 * 60 * min].map(model.shortAge), [null, "4m", "2h", "2d"]);
});

/** The one line above a chat's message box, with no tasks and nothing asked. */
const activityOf = (terminalId: string) =>
  createElement(Activity, { terminalId, agent: "Claude", tray: { rows: [], shown: new Set<string>() }, asks: [], askOpen: false, interruptsOnSendNow: false, onSendNow() {}, onJumpToAsk() {} });
const button = (host: Element, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text || b.getAttribute("aria-label") === text);

test("the Activity line says a held result, opens to it, and delivers it without touching the draft", async () => {
  const now = Date.now();
  const at = now - 4 * 60_000 - 5000;
  useChatDraftStore.getState().setText("mgr", "half a thought");
  const draft = JSON.stringify(useChatDraftStore.getState());
  await act(async () => listener!(snap(now, [held("one", { heldSince: at, enqueuedAt: at })])));
  const { host } = await draw(activityOf("mgr"));
  assert.match(host.textContent!, /1 finished · waiting on your draft \(4m\)/);

  await act(async () => host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
  calls.length = 0;
  await act(async () => button(host, "Deliver now")!.click());
  assert.deepEqual(calls, [["deliver", "mgr", "one"]]);
  assert.equal(JSON.stringify(useChatDraftStore.getState()), draft);

  assert.match(host.textContent!, /Waiting on your draft/);
  assert.match(host.textContent!, /one is done/);
  assert.equal(host.querySelector("button button"), null, "no button inside a button");
  calls.length = 0;
  await act(async () => button(host, "Save as task")!.click());
  await act(async () => button(host, "Dismiss")!.click());
  assert.deepEqual(calls, [["promote", "mgr", "one"], ["dismiss", "mgr", "one"]]);

  // Two waiting: one button tells the agent about both.
  await act(async () => listener!(snap(now, [held("one", { heldSince: at, enqueuedAt: at }), held("two", { heldSince: at, enqueuedAt: at })])));
  calls.length = 0;
  await act(async () => button(host, en.orch.deliverAll)!.click());
  assert.deepEqual(calls, [["deliver", "mgr", undefined]]);
  assert.equal(JSON.stringify(useChatDraftStore.getState()), draft);

  await act(async () => listener!(snap(now + 1, [held("one", { heldReason: "stopped", heldSince: now })], [], true)));
  assert.match(host.textContent!, /1 finished · paused after Stop/);
  await act(async () => listener!(snap(now + 2, [])));
  assert.equal(host.innerHTML, "", "nothing to say, nothing drawn");
});

test("a closed agent keeps its name and offers no task; one on the board opens its own", async () => {
  const { WorkerResultsInline } = await import("../src/toolbar/chat/WorkerResultsInline.tsx");
  const { useTaskStore } = await import("../src/tasks/taskStore.ts");
  const now = Date.now();
  const closed = held("bye", { kind: "closed", targetId: "gone-1", targetTitle: "Fixer", summary: "Fixer (terminal gone-1) closed.", enqueuedAt: now, heldSince: now });
  await act(async () => listener!(snap(now + 10, [closed])));
  const { host } = await draw(createElement("div", null, activityOf("mgr"), createElement(WorkerResultsInline, { terminalId: "mgr" })));
  assert.match(host.textContent!, /1 update · waiting on your draft/);
  await act(async () => host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
  const card = host.querySelector(".tc-result-card")!;
  assert.match(card.textContent!, /Fixer.*It was closed\./);
  assert.doesNotMatch(host.innerHTML, /terminal gone-1|An agent/);
  assert.equal(button(host, "Save as task"), undefined);
  assert.ok(button(host, "Deliver now") && button(host, "Dismiss"), "the real controls stay");
  assert.ok(host.querySelector(`[title="${en.orch.chipHint.draft}"]`), "the chip says why it waits");

  // Its work is a task on the board: that opens, and no second one is offered.
  await act(async () => {
    useTaskStore.setState({ tasks: { k: { id: "k", n: 1, closed: null, tries: [{ terminal: "gone-1" }] } } as never });
    listener!(snap(now + 11, [{ ...closed, key: "done", kind: "settled", summary: "Fixer (terminal gone-1) finished." }]));
  });
  assert.ok(button(host, "Open task"));
  assert.equal(button(host, "Save as task"), undefined);
  await act(async () => { useTaskStore.setState({ tasks: {} }); listener!(snap(now + 12, [])); });
});

// ── c) a turn's work ────────────────────────────────────────────────

const step = (toolName: string, status: string, args: Record<string, unknown> = {}) => ({ type: "tool-call", toolName, args, artifact: { status } });

test("work is counted, folded from two steps, and named by the call still running", () => {
  const none = () => false;
  assert.equal(work.summarizeWork([step("Read", "done")], none).folds, false);
  const live = work.summarizeWork([step("Read", "done"), { type: "reasoning" }, step("Edit", "running")], none);
  assert.deepEqual([live.steps.length, live.folds, live.running, live.failed, live.live?.toolName], [2, true, true, false, "Edit"]);
  const kept = work.summarizeWork([step("spawn", "done"), step("Read", "error")], (p) => p.toolName === "spawn");
  assert.deepEqual([kept.steps.length, kept.folds, kept.failed], [1, false, true]);
  assert.equal(work.workRuns([step("a", "done"), { type: "reasoning" }, step("b", "done")]), 1);
  assert.equal(work.workRuns([step("a", "done"), { type: "text" }, step("b", "done")]), 2);
});

test("the row's words: doing, then how long, then only the steps when no time is known", () => {
  assert.equal(work.workRowLabel(en.work, { steps: 5, doing: "Editing api-server.ts", durationMs: 1 }), "Editing api-server.ts…");
  assert.equal(work.workRowLabel(en.work, { steps: 5, doing: null, durationMs: 42_000 }), "Worked for 42s · 5 steps");
  assert.equal(work.workRowLabel(en.work, { steps: 5, doing: null, durationMs: null }), "5 steps");
});

test("in the thread: a turn's calls fold to one line across its thinking, open to every step, and a failed one stays", async () => {
  const tool = (id: string, name: string, over: Record<string, unknown> = {}) => ({ type: "tool" as const, key: id, callId: id, name, inputJson: "", input: { file_path: `/x/${id}.ts` }, status: "done" as const, output: "ok", subagentSteps: 0, ...over });
  const transcript = {
    ...EMPTY_TRANSCRIPT,
    messages: [
      { id: "u", role: "user", text: "go", at: 0 },
      { id: "m", role: "assistant", at: 0, done: true, outcome: "success", durationMs: 42_000, parts: [tool("alpha", "Read"), { type: "thinking", key: "k", text: "hmm", done: true }, tool("beta", "Edit"), tool("gamma", "Bash", { status: "error", output: "boom" }), { type: "text", key: "t", text: "All done.", done: true }] },
    ],
  } as unknown as ChatTranscript;
  const { host } = await draw(createElement(ChatThread, { transcript, agent: "claude", onSend: async () => {}, onCancel: async () => {} }));
  assert.match(host.textContent!, /Worked for 42s · 3 steps/);
  assert.match(host.textContent!, /All done\./);
  assert.doesNotMatch(host.textContent!, /alpha\.ts/);
  assert.match(host.textContent!, /boom/);
  const row = [...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find((b) => b.textContent!.includes("3 steps"))!;
  await act(async () => row.click());
  assert.match(host.textContent!, /alpha\.ts/);
  assert.match(host.textContent!, /beta\.ts/);
});

// ── d) one card per failure (T-132) ─────────────────────────────────

test("a failed session chat says it once, with every way out, and keeps other asks and older notes", async () => {
  const { SessionChatBody } = await import("../src/toolbar/chat/SessionChat.tsx");
  const { useTaskStore } = await import("../src/tasks/taskStore.ts");
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { unexpectedExit } = await import("../shared/chat-failure.ts");
  const id = "t132";
  const at = "2026-12-26T10:00:00.000Z";
  let events: unknown[] = [];
  // Every other call to the main process answers with nothing; a subscription, with its unsubscribe.
  const nothing = () => Promise.resolve(undefined);
  const quiet = new Proxy({}, { get: (_t, key) => (/^on[A-Z]/.test(String(key)) ? () => () => {} : nothing) });
  const chat = new Proxy({}, { get: (_t, key) => (key === "snapshot" ? async () => ({ events, running: true }) : key === "openAsks" ? async () => [] : Reflect.get(quiet, key)) });
  const links = new Proxy({}, { get: (_t, key) => (/^on[A-Z]/.test(String(key)) ? () => () => {} : async () => ({ ok: false, error: "not here" })) });
  // Left in place: the chats drawn here still talk to it as they're unmounted.
  (w as unknown as { feynest: unknown }).feynest = new Proxy({}, { get: (_t, key) => (key === "chat" ? chat : key === "wakes" ? wakes : /links/i.test(String(key)) ? links : quiet) });
  const terminal = (tid: string, over = {}) => ({ id: tid, title: tid, type: "codex", chatMode: true, origin: "user", ...over });
  const projects = useProjectStore.getState().projects;
  useProjectStore.setState({ projects: [{ id: "p", name: "p", path: "/r", worktrees: [{ id: "wt", name: "main", path: "/r", terminals: [terminal(id), terminal("worker", { origin: "agent", parentTerminalId: id })] }] }] as never });
  const tryOn = (tid: string, term: string) => ({ id: tid, n: 1, part: null, terminal: term, name: term, state: "failed", at, by: "user", worktree: "/r", asked: false, going: false });
  const stuck = (rid: string, tid: string, text: string) => ({ id: rid, kind: "stuck", try: tid, part: null, by: "feynest", byName: tid, text, at });
  const task = (requests: unknown[]) => ({
    id: "k", n: 128, workdesk: "d", title: "Ship it", body: "", kind: "build", priority: "normal", folder: "/r", doneWhen: [], leaveAlone: "", startFrom: [], allowed: "", check: "reason", parts: [], wait: "next", closed: null, seen: true,
    tries: [tryOn("mine", id), tryOn("theirs", "worker")], requests, decisions: [], report: null, messages: [], files: [], suggestion: null, landed: null, ledTo: [], created: at, updated: at, rev: 1,
  });
  const asked = (uid: string) => ({ kind: "user_message", id: uid, text: "go", at });
  const show = async (next: unknown[], requests: unknown[]) => {
    events = next;
    useTaskStore.setState({ tasks: { k: task(requests) } as never });
    const { host } = await draw(createElement(SessionChatBody, { key: String(next.length) + requests.length, terminalId: id, agent: "codex" }));
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    return host;
  };
  const count = (host: Element, text: string) => host.textContent!.split(text).length - 1;
  const buttons = (host: Element) => [...host.querySelectorAll("button")].map((b) => b.textContent!.trim());

  // Crashed: one red card, no note, no "is stuck" of its own; the older turn keeps its note.
  let host = await show([asked("u1"), { kind: "turn_ended", outcome: "error", error: "older boom" }, asked("u2"), unexpectedExit("Codex", 2, null, "")], [stuck("a", "mine", "It failed")]);
  assert.equal(host.querySelectorAll("[data-failure-kind]").length, 1);
  assert.equal(count(host, en.chat_failure_headline.crashed_exited("Codex")), 1);
  assert.match(host.textContent!, /older boom/);
  assert.equal(count(host, "It failed"), 0);
  for (const label of [en.chat_failure_action.restart, en.chat_failure_action.open_terminal, en.chat_failure_action.copy_diagnostics, en.chat_failure_continue_in, `T-128 · ${en.tb.startOver}`]) assert.ok(buttons(host).includes(label), label);

  // A worker's own trouble still shows under it.
  host = await show([asked("u"), unexpectedExit("Codex", 2, null, "")], [stuck("a", "mine", "It failed"), stuck("b", "theirs", "Out of usage")]);
  assert.equal(count(host, "It failed"), 0);
  assert.equal(count(host, "Out of usage"), 1);

  // Out of usage: the limit card alone, with the failure card's ways out.
  host = await show([asked("u"), { kind: "rate_limit", status: "limited", resetsAt: "2099-01-01T10:00:00.000Z" }, { kind: "turn_ended", outcome: "error", error: "Usage limit reached" }], [stuck("a", "mine", "Out of usage")]);
  assert.equal(host.querySelectorAll("[data-failure-kind]").length, 0);
  assert.equal(count(host, en.chat_limit_title("Codex")), 1);
  assert.equal(count(host, en.chat_failure_headline.out_of_quota("Codex")), 0);
  assert.equal(count(host, "Usage limit reached"), 1, "only under What it said");
  assert.equal(count(host, "Out of usage"), 0);
  const labels = buttons(host);
  for (const label of [en.chat_failure_action.sign_in, en.chat_failure_action.restart, en.chat_failure_action.copy_diagnostics, `T-128 · ${en.tb.startOver}`]) assert.ok(labels.includes(label), label);
  assert.ok(labels.some((l) => l.startsWith("Wait until")) && labels.some((l) => l.startsWith("Continue in")));

  // Nothing wrong with the chat itself: its stuck task is asked about as before.
  host = await show([], [stuck("a", "mine", "It failed")]);
  assert.equal(count(host, "It failed"), 1);

  useTaskStore.setState({ tasks: {} });
  useProjectStore.setState({ projects });
});

test("both languages have the same new words, with no em or en dashes", () => {
  const shape = (o: object): unknown => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "object" ? shape(v) : typeof v]));
  assert.deepEqual(shape(en.orch), shape(zh.orch));
  assert.deepEqual(shape(en.work), shape(zh.work));
  assert.deepEqual(shape(en.linked), shape(zh.linked));
  for (const words of [en.orch, en.work, en.linked, zh.orch, zh.work, zh.linked]) {
    const text = JSON.stringify(words, (_k, v) => (typeof v === "function" ? String(v) : v));
    assert.doesNotMatch(text, /[\u2013\u2014]/);
  }
});
