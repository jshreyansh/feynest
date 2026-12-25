import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import type { PublishedActivity } from "../shared/agent-activity";
import type { BrowserAsk } from "../shared/browser-permission";
import type { WorkdeskMessageCard } from "../shared/workdesk-links";

// Two chats side by side: each shows its own workdesk's work and takes its own
// keys. The real Activity and message box, drawn into jsdom.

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
for (const key of ["window", "document", "HTMLElement", "Element", "Node", "MutationObserver", "ResizeObserver", "IntersectionObserver", "localStorage", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "matchMedia", "CSS", "DOMParser", "HTMLInputElement", "HTMLTextAreaElement", "Event", "CustomEvent"] as const) {
  const value = key === "window" ? w : (w as unknown as Record<string, unknown>)[key];
  if (value !== undefined) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useProjectStore } = await import("../src/stores/projectStore.ts");
const { useCanvasRegistryStore } = await import("../src/stores/canvasRegistryStore.ts");
const { useAgentActivityStore } = await import("../src/stores/agentActivityStore.ts");
const { useWorkdeskLinksStore } = await import("../src/stores/workdeskLinksStore.ts");
const { useJobBarUi } = await import("../src/toolbar/chat/useJobBar.ts");
const { dockAsks, chatTree } = await import("../src/toolbar/chat/dockModel.ts");
const { ComposerBox } = await import("../src/toolbar/chat/Composer.tsx");
const { Activity } = await import("../src/toolbar/chat/Activity.tsx");
const { en } = await import("../src/i18n/en.ts");

const never = () => () => {};
let cards: Record<string, WorkdeskMessageCard[]> = {};
let cardChanged: Array<(card: WorkdeskMessageCard) => void> = [];
(w as unknown as { feynest: unknown }).feynest = {
  wakes: { snapshot: async () => ({ updatedAt: 1, bySubscriber: {} }), onChanged: never },
  delegations: { list: async () => [], onChanged: never },
  workdeskLinks: {
    list: async () => ({ ok: true, value: [] }),
    targets: async () => ({ ok: true, value: [] }),
    messages: async (id: string) => ({ ok: true, value: cards[id] ?? [] }),
    onChanged: never,
    onMessageChanged: (cb: (card: WorkdeskMessageCard) => void) => (cardChanged.push(cb), () => (cardChanged = cardChanged.filter((x) => x !== cb))),
  },
};

const terminal = (id: string, over: object = {}) => ({ id, type: "claude", title: id, chatMode: true, ...over });
const working = (id: string) => ({ terminalId: id, workdeskId: null, life: "live", work: { state: "none" }, confidence: "full", turn: { state: "active", seq: 1, startedAt: Date.now(), endedAt: null } }) as unknown as PublishedActivity;
const attachments = { items: [], busy: false, pick() {}, addFiles() {}, addPaths() {}, addScreenshot() {}, remove() {}, clear() {} };
const tray = { rows: [], shown: new Set<string>() };

const chat = (id: string) =>
  createElement(ComposerBox, {
    value: "", onChange() {}, onSubmit() {}, placeholder: `Message ${id}`, attachments, canSend: false,
    behind: createElement(Activity, { terminalId: id, agent: "Claude", tray, asks: [], askOpen: false, interruptsOnSendNow: false, onSendNow() {}, onJumpToAsk() {} }),
  } as never);

const roots: Array<{ unmount: () => void }> = [];
async function draw(id: string) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(chat(id)));
  return host;
}
const clear = () => act(async () => roots.splice(0).forEach((r) => r.unmount()));
beforeEach(async () => {
  await clear();
  useJobBarUi.setState({ open: {}, showAll: {}, dismissed: {} });
  useWorkdeskLinksStore.setState({ messagesByWorkdesk: {}, hiddenByWorkdesk: {} });
  useProjectStore.setState({
    projects: [{ id: "p", name: "P", path: "/p", worktrees: [{ id: "w", path: "/p", branch: "b", terminals: [terminal("mgr-a"), terminal("mgr-b"), terminal("wa", { origin: "agent", parentTerminalId: "mgr-a" }), terminal("wb", { origin: "agent", parentTerminalId: "mgr-b" })] }] }] as never,
  });
  useCanvasRegistryStore.setState({ canvases: [{ id: "desk-a", name: "A", workspaceManagerTerminalId: "mgr-a" }, { id: "desk-b", name: "B", workspaceManagerTerminalId: "mgr-b" }] as never, activeCanvasId: "desk-a" });
  useAgentActivityStore.setState({ mirror: { epoch: "e", rev: 1, byId: {} }, unconfirmed: false });
});
after(async () => {
  await clear();
  dom.window.close();
});

const button = (host: Element, name: string) => [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name);
const down = (host: Element) =>
  act(async () => {
    host.querySelector("textarea")!.dispatchEvent(new w.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  });
const message = (id: string, workdesk: string, at = Date.now()): WorkdeskMessageCard => ({
  id, linkId: "l", from: { hostId: "self", workdeskId: "far" }, to: { hostId: "self", workdeskId: workdesk }, fromLabel: "Far", toLabel: workdesk, body: `Body of ${id}`, status: "working", createdAt: at, updatedAt: at,
});

test("the down key opens the Activity of the chat it was pressed in, and no other", async () => {
  useAgentActivityStore.setState({ mirror: { epoch: "e", rev: 1, byId: { wa: working("wa"), wb: working("wb") } } });
  const [a, b] = [await draw("mgr-a"), await draw("mgr-b")];
  const isOpen = (host: Element) => host.querySelector(".tc-dock-activity")!.hasAttribute("data-open");
  assert.deepEqual([isOpen(a), isOpen(b)], [false, false]);
  await down(b);
  assert.deepEqual([isOpen(a), isOpen(b)], [false, true]);
  await down(a);
  assert.deepEqual([isOpen(a), isOpen(b)], [true, true]);
  await down(b);
  assert.deepEqual([isOpen(a), isOpen(b)], [true, false]);
});

test("the down key works in a chat whose first work arrives after it was drawn", async () => {
  const a = await draw("mgr-a");
  assert.equal(a.querySelector(".tc-dock-activity"), null, "nothing going on, nothing drawn");
  await act(async () => useAgentActivityStore.setState({ mirror: { epoch: "e", rev: 2, byId: { wa: working("wa") } } }));
  await down(a);
  assert.ok(a.querySelector(".tc-dock-activity[data-open]"));
});

test("one line and one drawer per chat, each agent once", async () => {
  useAgentActivityStore.setState({ mirror: { epoch: "e", rev: 1, byId: { wa: working("wa") } } });
  const a = await draw("mgr-a");
  assert.equal(a.querySelector(".tc-dock-act-line")!.textContent, en.orch.working(1));
  await down(a);
  assert.equal(a.querySelectorAll(".tc-dock-activity").length, 1);
  assert.equal(a.querySelectorAll('[data-agent="wa"]').length, 1);
  assert.equal(a.querySelectorAll('[data-agent="wb"]').length, 0);
  assert.equal(a.querySelectorAll('[aria-live="polite"]').length, 1);
  assert.equal(a.querySelector("button button"), null);
});

test("a manager sees the browser asks of its own workdesk and of its own agents only", () => {
  const ask = (id: string, workdeskId: string, actor: string) => ({ id, cardId: `c-${id}`, workdeskId, actor, level: "big", kind: "send", what: "Click", url: "https://example.com", at: 1 }) as unknown as BrowserAsk;
  const browser = [ask("a1", "desk-a", "terminal:lone-a"), ask("b1", "desk-b", "terminal:lone-b"), ask("a2", "desk-b", "terminal:grandchild"), { ...ask("old", "", "terminal:other"), workdeskId: undefined }];
  const terminals = [{ id: "wa", parentTerminalId: "mgr-a", origin: "agent" }, { id: "grandchild", parentTerminalId: "wa", origin: "agent" }] as never;
  const seen = (chatId: string, managesWorkdesk: string | null) => dockAsks({ chat: chatId, tree: chatTree(chatId, terminals), tasks: [], asksOf: () => [], canvas: [], browser, managesWorkdesk }).map((x) => x.key).sort();
  assert.deepEqual(seen("mgr-a", "desk-a"), ["browser:a1", "browser:a2"]);
  assert.deepEqual(seen("mgr-b", "desk-b"), ["browser:a2", "browser:b1"]);
  assert.deepEqual(seen("wa", null), ["browser:a2"], "an ordinary chat sees its own agents' only");
});

test("a grandchild's question reaches every chat above it", () => {
  const terminals = [{ id: "wa", parentTerminalId: "mgr-a", origin: "agent" }, { id: "grandchild", parentTerminalId: "wa", origin: "agent" }] as never;
  const asksOf = (id: string) => (id === "grandchild" ? [{ key: "q", kind: "question", terminalId: id, requestId: "q", at: "2026-12-25T00:00:00.000Z", questions: [] }] : []) as never;
  const seen = (id: string) => dockAsks({ chat: id, tree: chatTree(id, terminals), tasks: [], asksOf, canvas: [] }).map((x) => x.terminal);
  assert.deepEqual([seen("mgr-a"), seen("wa"), seen("mgr-b")], [["grandchild"], ["grandchild"], []]);
});

test("each manager shows its own workdesk's messages, whichever workdesk is on screen", async () => {
  cards = { "desk-a": [message("m-a", "desk-a")], "desk-b": [message("m-b", "desk-b")] };
  const [a, b, worker] = [await draw("mgr-a"), await draw("mgr-b"), await draw("wa")];
  await down(a);
  await down(b);
  assert.match(a.textContent!, /Body of m-a/);
  assert.doesNotMatch(a.textContent!, /Body of m-b/);
  assert.match(b.textContent!, /Body of m-b/);
  assert.doesNotMatch(b.textContent!, /Body of m-a/);
  assert.equal(worker.querySelector(".tc-dock-activity"), null, "only a manager has linked messages");

  await act(async () => useCanvasRegistryStore.setState({ activeCanvasId: "desk-b" }));
  assert.match(a.textContent!, /Body of m-a/);

  // Another message goes only where it belongs.
  await act(async () => cardChanged.forEach((cb) => cb(message("m-b2", "desk-b"))));
  assert.match(b.textContent!, /Body of m-b2/);
  assert.doesNotMatch(a.textContent!, /Body of m-b2/);
});

test("hiding linked messages hides them in that workdesk, until one changes", async () => {
  const at = Date.now() - 1000;
  const both = { ...message("m", "desk-b", at), from: { hostId: "self", workdeskId: "desk-a" } };
  cards = { "desk-a": [both], "desk-b": [both] };
  const [a, b] = [await draw("mgr-a"), await draw("mgr-b")];
  await down(a);
  await act(async () => button(a, en.linked.hideLabel)!.click());
  assert.equal(a.querySelector(".tc-dock-activity"), null);
  assert.ok(b.querySelector(".tc-dock-activity"));
  await act(async () => cardChanged.forEach((cb) => cb({ ...both, status: "replied", reply: "Done", updatedAt: at + 500 })));
  assert.ok(a.querySelector(".tc-dock-activity"));
});
