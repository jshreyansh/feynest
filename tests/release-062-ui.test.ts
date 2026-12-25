import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import type { DelegationRecord } from "../shared/delegation";
import type { WorkerDaemonStatus } from "../shared/worker-daemon";
import type { WorkdeskMessageCard } from "../shared/workdesk-links";

/**
 * The UI findings of the 0.62.0 audit. Components are the real ones, drawn
 * into jsdom, which lays nothing out: how things fit and look is checked in
 * the running app, and here only what the stylesheets say.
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


const never = () => () => {};
let records: DelegationRecord[] = [];
let changed: (() => void) | null = null;
let cancel: (id: string) => Promise<{ ok: boolean }> = async () => ({ ok: true });
const cancelled: string[] = [];
let status: WorkerDaemonStatus = { enabled: false, connected: false, liveCount: 0, sessions: [] };
let asked = 0;
let stops = 0;

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useWorkdeskLinksStore } = await import("../src/stores/workdeskLinksStore.ts");
const { useWakeVisibilityStore } = await import("../src/stores/wakeVisibilityStore.ts");
const { useDelegationsStore } = await import("../src/stores/delegationsStore.ts");
const { buildChatWork } = await import("../src/toolbar/chat/chatWorkModel.ts");
const { Activity } = await import("../src/toolbar/chat/Activity.tsx");
const { WorkdeskLinkCard } = await import("../src/toolbar/chat/WorkdeskLinkCard.tsx");
const { WorkerServiceSettings } = await import("../src/components/WorkerServiceSettings.tsx");
const { en } = await import("../src/i18n/en.ts");
// After the stores load: they read the rest of the preload as they start.
(w as unknown as { feynest: unknown }).feynest = {
  wakes: { snapshot: async () => ({ updatedAt: 1, bySubscriber: {} }), onChanged: never },
  delegations: {
    list: async () => records,
    cancel: (id: string) => (cancelled.push(id), cancel(id)),
    onChanged: (cb: () => void) => ((changed = cb), () => {}),
  },
  daemon: {
    status: async () => (asked++, status),
    shutdown: async () => (stops++, (status = { ...status, connected: false, liveCount: 0, sessions: [] }), { ok: true }),
  },
};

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

const button = (host: Element, name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name) as HTMLButtonElement | undefined;
const click = (el: HTMLElement | undefined) => act(async () => { assert.ok(el, "the button is there"); el.click(); });
const rec = (id: string, over: Partial<DelegationRecord> = {}): DelegationRecord => ({
  delegationId: `d-${id}`, attemptId: `a-${id}`, attemptNumber: 1, deliveryId: `v-${id}`, kind: "worker", workdeskId: "desk", subscriberId: "mgr",
  targetId: id, targetTitle: `Agent ${id}`, state: "running", createdAt: Date.now(), updatedAt: Date.now(), ...over,
});

// ── Delegations with Cancel ─────────────────────────────────────────

test("delegation rows: each agent once, open ones first, ended ones only while they're news", () => {
  const now = 10_000_000;
  const at = { createdAt: now - 10, updatedAt: now - 10 };
  const work = (records: DelegationRecord[]) =>
    buildChatWork({
      chat: "mgr", terminals: [{ id: "listed", type: "claude", name: "Agent listed" }], activity: () => undefined, openAsk: () => false, records,
      wakes: { subscriberId: "mgr", pausedAfterStop: false, held: [], recent: [] }, hidden: {}, onTasks: new Set(["listed"]), dismissed: new Set(), now,
    });
  const listed = work([
    rec("listed", at), rec("queued", { ...at, state: "queued" }),
    rec("gone", { ...at, state: "cancelled", completedAt: now - 5 }), rec("gone", { ...at, delegationId: "older", state: "failed", updatedAt: now - 20, completedAt: now - 20 }),
    rec("told", { ...at, state: "completed", completedAt: now - 5 }), rec("old", { ...at, state: "cancelled", updatedAt: 1, completedAt: 1 }),
  ]);
  assert.deepEqual(listed.all.map((r) => r.terminalId), ["queued", "told", "gone", "listed"]);
  assert.deepEqual(listed.all.filter((r) => r.open).map((r) => r.terminalId).sort(), ["listed", "queued"]);
  assert.equal(listed.all.find((r) => r.terminalId === "gone")!.record!.delegationId, "d-gone");
  assert.deepEqual([...listed.onTasks.keys()], ["listed"], "one on a task is under the task only");
  assert.equal(listed.counts.ended, 1);
  assert.ok(Object.values(work([]).counts).every((n) => n === 0));
});

/** The one line above a chat's message box, with no tasks and nothing asked. */
const activityOf = (terminalId: string) =>
  createElement(Activity, { terminalId, agent: "Claude", tray: { rows: [], shown: new Set<string>() }, asks: [], askOpen: false, interruptsOnSendNow: false, onSendNow() {}, onJumpToAsk() {} });

test("Activity lists a chat's delegations and cancels one, saying so when it can't", async () => {
  records = [rec("one"), rec("two", { state: "queued" }), rec("elsewhere", { subscriberId: "another" })];
  const { host } = await draw(activityOf("mgr"));
  await click(host.querySelector<HTMLButtonElement>(".tc-dock-act-line")!);
  assert.match(host.textContent!, /Agent one/);
  assert.match(host.textContent!, new RegExp(en.orch.state.queued));
  assert.doesNotMatch(host.textContent!, /elsewhere/);

  cancel = async () => ({ ok: false });
  await click(button(host, en.orch.cancelNamed("Agent one")));
  assert.equal(host.querySelector('[role="alert"]')?.textContent?.trim(), en.orch.cancelFailed);
  cancel = async () => { throw new Error("The worker is gone."); };
  await click(button(host, en.orch.cancelNamed("Agent one")));
  assert.match(host.querySelector('[role="alert"]')!.textContent!, /The worker is gone\./);

  cancel = async (id) => ((records = records.map((r) => (r.delegationId === id ? { ...r, state: "cancelled", completedAt: Date.now(), updatedAt: Date.now() } : r))), { ok: true });
  await click(button(host, en.orch.cancelNamed("Agent one")));
  assert.deepEqual(cancelled, ["d-one", "d-one", "d-one"]);
  assert.equal(host.querySelector('[role="alert"]'), null);
  assert.match(host.textContent!, new RegExp(en.orch.state.cancelled));
  assert.equal(button(host, en.orch.cancelNamed("Agent one")), undefined, "one that's over has nothing to cancel");
  assert.ok(button(host, en.orch.cancelNamed("Agent two")));

  // Rows of agents that are gone keep full contrast, with buttons beside them or not.
  const undimmed = /([^{}]*)\{ opacity: 1; \}/.exec(read("../src/toolbar/chat/composerDock.css").replace(/\/\*[\s\S]*?\*\//g, ""))![1].trim();
  const gone = [...host.querySelectorAll('.tc-row[aria-disabled="true"]')];
  assert.equal(gone.length, 2);
  for (const row of gone) assert.ok(row.matches(undimmed), row.textContent!);

  // The main process says when the ledger changes.
  records = [];
  await act(async () => changed!());
  assert.equal(host.querySelector(".tc-dock-activity"), null);
  assert.deepEqual(useDelegationsStore.getState().cancelling, {});
});

test("the wait is its own part, so a narrow line cuts the words and not the time", async () => {
  const since = Date.now() - 12 * 60_000;
  useWakeVisibilityStore.setState({
    bySubscriber: { waits: { subscriberId: "waits", pausedAfterStop: false, recent: [], held: [{ key: "k", subscriberId: "waits", workdesk: "d", source: "watch", summary: "done", enqueuedAt: since, heldReason: "draft", heldSince: since, tries: 0 }] } },
  });
  const { host } = await draw(activityOf("waits"));
  const age = host.querySelector(".tc-act-age");
  assert.match(age!.textContent!, /12m/);
  assert.equal(age!.closest(".tc-act-words"), null);
  const css = read("../src/toolbar/chat/composerDock.css");
  assert.match(rule(css, ".tc-act-words"), /text-overflow: ellipsis/);
  assert.match(rule(css, ".tc-act-age"), /flex: none/);
});

// ── The background service in Settings ──────────────────────────────

test("Settings says nothing of the background service while it's off, and asks once", async () => {
  status = { enabled: false, connected: false, liveCount: 0, sessions: [] };
  asked = 0;
  const { host } = await draw(createElement(WorkerServiceSettings));
  assert.equal(host.innerHTML, "");
  assert.equal(asked, 1);
});

test("Settings shows the running service, and stops it only once that's confirmed", async () => {
  status = { enabled: true, connected: true, liveCount: 2, sessions: [] };
  const { host, render } = await draw(createElement(WorkerServiceSettings));
  assert.match(host.textContent!, /2 agents running/);
  await click(button(host, en.worker_service.stop));
  assert.equal(stops, 0);
  const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!;
  assert.match(dialog.textContent!, /The 2 agents running in it stop now\./);
  await click(button(dialog, en.worker_service.stop));
  assert.equal(stops, 1);
  assert.match(host.textContent!, new RegExp(en.worker_service.notRunning));
  assert.equal(button(host, en.worker_service.stop), undefined);
  await render(null as never);

  status = { enabled: true, connected: false, liveCount: 0, sessions: [], incompatible: { pid: 1, protocolVersion: 1, liveCount: 1 } };
  const old = await draw(createElement(WorkerServiceSettings));
  assert.match(old.host.textContent!, new RegExp(en.worker_service.oldVersion));
  assert.ok(button(old.host, en.worker_service.stop));
  await old.render(null as never);
});

// ── The linked message card ─────────────────────────────────────────

test("a linked message keeps this workdesk's name whole and gives both in full on hover", async () => {
  useWorkdeskLinksStore.setState({ activeWorkdeskId: "me" });
  const card = (from: string, to: string, hostId = "self", fromLabel = `Desk ${from}`): WorkdeskMessageCard => ({
    id: "m", linkId: "l", from: { hostId, workdeskId: from }, to: { hostId: "self", workdeskId: to }, fromLabel, toLabel: `Desk ${to}`,
    body: "Hello", status: "sent", createdAt: 1, updatedAt: 1,
  });
  const classes = async (c: WorkdeskMessageCard) => {
    const { host } = await draw(createElement(WorkdeskLinkCard, { card: c }));
    return [c.fromLabel, c.toLabel].map((l) => /shrink-0/.test(host.querySelector(`[title="${l}"]`)!.className));
  };
  assert.deepEqual(await classes(card("me", "other")), [true, false]);
  assert.deepEqual(await classes(card("other", "me")), [false, true]);
  assert.deepEqual(await classes(card("me", "me", "another-mac", "Far desk")), [false, true], "another Mac's workdesk isn't this one");
});

// ── Stylesheets, both themes ────────────────────────────────────────

function read(file: string): string {
  return fs.readFileSync(new URL(file, import.meta.url), "utf8");
}
/** The declarations of the first rule with exactly this selector. */
function rule(css: string, selector: string): string {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (m[1].trim() === selector) return m[2];
  assert.fail(`no rule for ${selector}`);
}
const index = read("../src/index.css");
const palettes = { dark: index.slice(0, index.indexOf("--surface-pane: #f5f4f0")), light: index.slice(index.lastIndexOf("{", index.indexOf("--surface-pane: #f5f4f0"))) };
const token = (theme: "dark" | "light", name: string) => new RegExp(`${name}: (#[0-9a-f]{6});`).exec(palettes[theme])![1];
function contrast(a: string, b: string): number {
  const l = (hex: string) =>
    [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [l(a), l(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("the activity tray's count reads at 4.5:1 or better in both themes, and its shadow isn't cut", () => {
  assert.match(rule(read("../src/toolbar/chat/jobBar.css"), ".tc-jobs-n"), /color: var\(--text-metadata\)/);
  for (const theme of ["dark", "light"] as const)
    for (const surface of ["--surface-pane", "--surface-card", "--surface-inset"]) {
      const ratio = contrast(token(theme, "--text-metadata"), token(theme, surface));
      assert.ok(ratio >= 4.5, `${theme} ${surface}: ${ratio.toFixed(2)}`);
    }
  assert.match(rule(index, ".tc-composer-sheets .tc-behind"), /box-shadow: none/);
  assert.match(rule(index, ".tc-composer-sheets .tc-behind"), /border-bottom: 1px solid var\(--border-hover\)/);
});

test("the selected Settings tab is a raised card, apart from the hover colour", () => {
  const active = rule(index, ".tc-settings-rail-item.is-active");
  assert.match(active, /background: var\(--surface-card\)/);
  assert.match(active, /inset 0 0 0 1px var\(--divider-strong\)/);
  assert.match(rule(index, ".tc-settings-rail-item:hover"), /background: var\(--surface-hover\)/);
  assert.ok(contrast(token("light", "--surface-card"), token("light", "--surface-inset")) > 1.25);
});

test("Overview's filters wrap beside a docked chat instead of scrolling out of sight", () => {
  const css = read("../src/workdesk/overviewDesign.css");
  for (const selector of [".tc-overview-toolbar", ".tc-overview-facets"]) assert.match(rule(css, selector), /flex-wrap: wrap/);
  assert.doesNotMatch(rule(css, ".tc-overview-facets"), /overflow/);
});

test("the Agent tab's account colours follow the theme", () => {
  for (const file of ["AccountsSettings", "HarnessProfilesSettings"]) {
    const source = read(`../src/components/${file}.tsx`);
    assert.deepEqual(source.match(/\b(?:text|bg|border)-(?:emerald|amber|red|sky|green|yellow)-\d+/g), null, file);
  }
});
