/** The offer to make a repeated request a schedule, and the folder map's shelf, mounted for real. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";

registerHooks({
  resolve: (specifier, context, next) =>
    /\.(png|svg|css|webp|jpg)(\?.*)?$/.test(specifier) ? { url: `data:text/javascript,export default ""`, shortCircuit: true } : next(specifier, context),
});

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost", pretendToBeVisual: true });
const g = globalThis as unknown as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
for (const name of ["HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "Element", "Node", "CustomEvent", "Event", "KeyboardEvent", "localStorage", "MutationObserver", "getComputedStyle"]) g[name] = (dom.window as unknown as Record<string, unknown>)[name];
g.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
g.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
(dom.window as unknown as Record<string, unknown>).ResizeObserver = g.ResizeObserver;
g.IS_REACT_ACT_ENVIRONMENT = true;
const quiet = new Proxy({}, { get: (_t, name) => (String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(undefined)) });
const bridge: Record<string, unknown> = {};
(dom.window as unknown as { feynest: unknown }).feynest = new Proxy(bridge, { get: (t, name) => t[String(name)] ?? quiet });
after(() => dom.window.close());

const PROMPT = "Check the open pull requests\nand tell me what's stuck";

async function mount(node: unknown) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await React.act(async () => root.render(node as React.ReactNode));
  const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name) as HTMLButtonElement | undefined;
  return {
    host,
    button,
    render: (next: unknown) => React.act(async () => root.render(next as React.ReactNode)),
    click: (name: string) => React.act(async () => button(name)!.click()),
    act: (fn: () => unknown) => React.act(async () => void (await fn())),
    done: async () => { await React.act(async () => root.unmount()); host.remove(); },
  };
}

test("an offer opens the schedule form filled in and makes nothing; Not now settles it", async () => {
  const React = await import("react");
  const { RepeatOffer } = await import("../src/toolbar/chat/RepeatOffer");
  const { useRepeatOfferStore } = await import("../src/stores/repeatOfferStore");
  const { useCanvasRegistryStore } = await import("../src/stores/canvasRegistryStore");
  const calls: unknown[][] = [];
  let answer: unknown = null;
  bridge.schedules = {
    typed: async (...a: unknown[]) => { calls.push(["typed", ...a]); return answer; },
    settleRepeat: async (...a: unknown[]) => { calls.push(["settle", ...a]); return true; },
    create: async (...a: unknown[]) => { calls.push(["create", ...a]); return { ok: false, error: "no" }; },
  };
  useCanvasRegistryStore.setState({ activeCanvasId: "desk" });
  const ui = await mount(React.createElement(RepeatOffer, { terminalId: "chat" }));
  await ui.act(() => useRepeatOfferStore.getState().typed("chat", PROMPT));
  assert.equal(ui.host.textContent, "");
  answer = { key: "k", times: 3 };
  await ui.act(() => useRepeatOfferStore.getState().typed("chat", PROMPT));
  assert.match(ui.host.textContent!, /You've asked this 3 times\. Make it a schedule\?/);
  await ui.click("Schedule it");
  assert.equal(document.querySelector<HTMLInputElement>(".tc-sched-title-input")!.value, "Check the open pull requests");
  assert.equal(document.querySelector<HTMLTextAreaElement>(".tc-sched-prompt-input")!.value, PROMPT);
  assert.ok(!calls.some((c) => c[0] !== "typed"), "nothing is made or settled by opening it");
  await ui.click("Cancel");
  assert.match(ui.host.textContent!, /3 times/, "closing the form keeps the offer");
  // On another workdesk it isn't this one's to make.
  await ui.act(() => useCanvasRegistryStore.setState({ activeCanvasId: "other" }));
  assert.equal(ui.host.textContent, "");
  await ui.act(() => useCanvasRegistryStore.setState({ activeCanvasId: "desk" }));
  await ui.click("Not now");
  assert.equal(ui.host.textContent, "");
  assert.deepEqual(calls.at(-1), ["settle", "desk", "k"]);
  await ui.done();
});

test("the map's shelf: assign a curator, map on click, then the map itself", async () => {
  const React = await import("react");
  const { FolderMap } = await import("../src/components/memory/FolderMap");
  const { PanelCtx } = await import("../src/components/memory/panelContext");
  const { memoryWords: w } = await import("../src/i18n/memory.en");
  const calls: string[] = [];
  let finish: (r: unknown) => void = () => {};
  let diffs: unknown[] = [];
  bridge.curator = {
    mapFolder: (desk: string, folder: string) => { calls.push(`map ${desk} ${folder}`); return new Promise((r) => (finish = r)); },
    nightlyStatus: async () => ({ config: {}, diffs }),
    onChanged: () => () => {},
  };
  const ctx = (runner: string) => ({
    w, place: { workdeskId: "desk", folder: "/repo", worktree: null }, curator: { choice: { runner } }, selected: null,
    openCurator: () => calls.push("open curator"), select: (f: string) => calls.push(`select ${f}`), markFor: () => null, when: () => "today",
  });
  const view = (runner: string, note: unknown) => React.createElement(PanelCtx.Provider, { value: ctx(runner) as never }, React.createElement(FolderMap, { note: note as never }));
  const ui = await mount(view("none", null));
  assert.equal(ui.button("Map this folder"), undefined);
  await ui.click("Assign one");
  await ui.render(view("agent", null));
  assert.deepEqual(calls, ["open curator"], "nothing runs until it's asked for");
  await ui.click("Map this folder");
  assert.equal(ui.button("Mapping…")!.disabled, true);
  await ui.act(() => finish({ ok: false, reason: "not_read_only", error: "OpenCode" }));
  assert.match(ui.host.textContent!, /OpenCode can't be held to read-only/);
  await ui.click("Change curator");

  const note = { filePath: "/m/architecture-map.md", description: "Map", body: ["## Where things are", ...Array.from({ length: 10 }, (_, i) => `- \`d${i}/\`: Part ${i}.`)].join("\n"), updated: "" };
  diffs = [{ status: "pending", kind: "architecture_map", targetFilePath: note.filePath }];
  await ui.done();
  const made = await mount(view("agent", note));
  assert.match(made.host.textContent!, /d0\/Part 0\./);
  assert.match(made.host.textContent!, /2 more/);
  await made.click("Map again");
  await made.act(() => finish({ ok: true, made: "proposed" }));
  assert.match(made.host.textContent!, /Nothing changes until you keep it/);
  await made.act(() => made.host.querySelector<HTMLButtonElement>(".mp-map")!.click());
  assert.equal(calls.at(-1), "select /m/architecture-map.md");
  await made.done();
});
