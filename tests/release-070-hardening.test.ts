import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
for (const name of ["HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "Element", "Node", "CustomEvent", "Event", "KeyboardEvent", "localStorage", "MutationObserver", "getComputedStyle"]) {
  g[name] = (dom.window as unknown as Record<string, unknown>)[name];
}
g.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
g.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
(dom.window as unknown as Record<string, unknown>).ResizeObserver = g.ResizeObserver;
g.IS_REACT_ACT_ENVIRONMENT = true;

const quiet = new Proxy({}, { get: (_t, name) => (String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(undefined)) });
const bridge: Record<string, unknown> = {};
(dom.window as unknown as { feynest: unknown }).feynest = new Proxy(bridge, { get: (t, name) => t[String(name)] ?? quiet });
after(() => dom.window.close());

async function mount(node: unknown) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await React.act(async () => root.render(node as React.ReactNode));
  return {
    host,
    render: (next: unknown) => React.act(async () => root.render(next as React.ReactNode)),
    act: (fn: () => unknown) => React.act(async () => void (await fn())),
    done: async () => { await React.act(async () => root.unmount()); host.remove(); },
  };
}

test("C2 · toolFailureKind does not false-positive on timestamp, line too long, or --timeout", async () => {
  const { toolFailureKind } = await import("../src/toolbar/chat/ToolPayload");
  assert.equal(toolFailureKind("expected timestamp 12 in timestamps list"), "failed");
  assert.equal(toolFailureKind("ESLint: line too long (132 > 120)"), "failed");
  assert.equal(toolFailureKind("Error: unknown option --timeout"), "failed");
  assert.equal(toolFailureKind("command timed out after 30s"), "timeout");
  assert.equal(toolFailureKind("connect ETIMEDOUT 10.0.0.1:443"), "timeout");
  assert.equal(toolFailureKind("Timeout 30000ms exceeded"), "timeout");
  assert.equal(toolFailureKind("request timed-out waiting for server"), "timeout");
  assert.equal(toolFailureKind("aborted due to timeout"), "timeout");
  assert.equal(toolFailureKind("a".repeat(5000) + "\nError: command timed out after 120s"), "timeout");
  assert.equal(toolFailureKind({ status: "timed_out", detail: "took too long" }), "timeout");
  assert.equal(toolFailureKind("validation error: bad field"), "invalid");
});

test("Codex C3 Round 2 · ToolPayload handles scalar -> object -> scalar transitions without hook errors", async () => {
  const React = await import("react");
  const { ToolPayload } = await import("../src/toolbar/chat/ToolPayload");
  const ui = await mount(React.createElement(ToolPayload, { label: "Output", value: { data: "scalar" } }));
  assert.match(ui.host.textContent!, /scalar/);
  await ui.render(React.createElement(ToolPayload, { label: "Output", value: { data: { nested: 1 } } }));
  assert.match(ui.host.textContent!, /\{1\}/);
  await ui.render(React.createElement(ToolPayload, { label: "Output", value: { data: "back-to-scalar" } }));
  assert.match(ui.host.textContent!, /back-to-scalar/);
  await ui.done();
});

test("Codex C5 Round 2 · stale folderMapStore reply after forget+restart does not clear newer running flag", async () => {
  const { useFolderMapStore } = await import("../src/stores/folderMapStore");
  const resolvers: Array<(v: unknown) => void> = [];
  bridge.curator = {
    mapFolder: () => new Promise((r) => { resolvers.push(r); }),
  };
  const first = useFolderMapStore.getState().map("desk", "/race");
  useFolderMapStore.getState().forget("/race");
  const second = useFolderMapStore.getState().map("desk", "/race");
  assert.equal(useFolderMapStore.getState().running["/race"], true);
  resolvers[0]({ ok: false, reason: "failed", error: "stale" });
  await first;
  assert.equal(useFolderMapStore.getState().running["/race"], true, "newer run must remain marked running");
  assert.equal(useFolderMapStore.getState().problems["/race"], undefined);
  resolvers[1]({ ok: true, made: "created" });
  await second;
  assert.equal(useFolderMapStore.getState().running["/race"], undefined);
  assert.equal(useFolderMapStore.getState().made["/race"], "created");
});

test("Claude R1 · RepeatOfferScheduleHost survives dock unmount and settles originating workdesk offer", async () => {
  const React = await import("react");
  const { RepeatOffer, RepeatOfferScheduleHost } = await import("../src/toolbar/chat/RepeatOffer");
  const { useRepeatOfferStore } = await import("../src/stores/repeatOfferStore");
  const { useCanvasRegistryStore } = await import("../src/stores/canvasRegistryStore");

  const settledCalls: unknown[][] = [];
  bridge.schedules = {
    typed: async (desk: string) => ({ key: desk === "desk-A" ? "kA" : "kB", times: 3 }),
    settleRepeat: async (...args: unknown[]) => { settledCalls.push(args); return true; },
    create: async () => ({ ok: true, value: { id: "s1", workdeskId: "desk-A", title: "Audit nightly builds" } }),
  };
  useRepeatOfferStore.setState({ byChat: {}, draft: null, hostMounted: false });
  useCanvasRegistryStore.setState({ activeCanvasId: "desk-A" });
  const ui = await mount(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(RepeatOfferScheduleHost),
      React.createElement(RepeatOffer, { terminalId: "chat-A" }),
    ),
  );
  await ui.act(() => useRepeatOfferStore.getState().typed("chat-A", "Audit nightly builds"));
  const btn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Schedule it")!;
  await ui.act(() => btn.click());

  // Switch to desk-B and unmount the dock completely: modal stays mounted at app host.
  await ui.act(() => useCanvasRegistryStore.setState({ activeCanvasId: "desk-B" }));
  await ui.act(() => useRepeatOfferStore.getState().typed("chat-B", "Check sentry errors"));
  await ui.render(React.createElement(RepeatOfferScheduleHost));
  assert.ok(document.querySelector<HTMLInputElement>(".tc-sched-title-input"), "modal survives dock unmount");

  // Saving settles desk-A's kA, leaving desk-B's kB untouched.
  const saveBtn = [...document.querySelectorAll("button")].find((b) => /save|create/i.test(b.textContent?.trim() ?? ""))!;
  await ui.act(() => saveBtn.click());
  assert.deepEqual(settledCalls, [["desk-A", "kA"]]);
  assert.equal(useRepeatOfferStore.getState().byChat["chat-A"], undefined);
  assert.equal(useRepeatOfferStore.getState().byChat["chat-B"]?.key, "kB");
  await ui.done();
});

test("C3/C4 · ToolPayload paginates huge objects, handles empty values cleanly, and reports long text length", async () => {
  const React = await import("react");
  const { ToolPayload, hasToolInput } = await import("../src/toolbar/chat/ToolPayload");

  assert.equal(hasToolInput(undefined, undefined), false);
  assert.equal(hasToolInput("", {}), false);
  assert.equal(hasToolInput("{}", {}), false);
  assert.equal(hasToolInput('{"cmd":"ls"}', { cmd: "ls" }), true);

  const big: Record<string, number> = {};
  for (let i = 0; i < 10_000; i += 1) big[`k${i}`] = i;
  const started = performance.now();
  const ui = await mount(React.createElement(ToolPayload, { label: "Output", value: big }));
  const elapsed = performance.now() - started;
  assert.equal(ui.host.querySelectorAll(".tc-tool-payload-field").length, 100);
  assert.match(ui.host.textContent!, /Show more \(9900 remaining\)/);
  assert.ok(elapsed < 1000, `expected fast paginated mount, got ${elapsed}ms`);

  // Clicking Show more loads the next 100 entries.
  const moreBtn = ui.host.querySelector<HTMLButtonElement>(".tc-tool-payload-more")!;
  await ui.act(() => moreBtn.click());
  assert.equal(ui.host.querySelectorAll(".tc-tool-payload-field").length, 200);
  await ui.done();

  // Empty nested values render as plain text without an empty disclosure button.
  const emptyUi = await mount(React.createElement(ToolPayload, { label: "Input", value: { a: {}, b: [] } }));
  assert.equal(emptyUi.host.querySelectorAll(".tc-tool-payload-disclosure").length, 0);
  assert.match(emptyUi.host.textContent!, /\{\}/);
  assert.match(emptyUi.host.textContent!, /\[\]/);
  await emptyUi.done();

  // Long text shows character count + Show all action.
  const longText = "x".repeat(12_000);
  const longUi = await mount(React.createElement(ToolPayload, { label: "Output", value: longText }));
  assert.match(longUi.host.textContent!, /Showing 8,000 of 12,000 characters/);
  const showAll = [...longUi.host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Show all")!;
  await longUi.act(() => showAll.click());
  assert.equal(longUi.host.querySelector("pre")!.textContent!.length, 12_000);
  await longUi.done();
});

test("D2 · Activity hint shows ↓ in both English and Chinese", async () => {
  const { en } = await import("../src/i18n/en");
  const { zh } = await import("../src/i18n/zh");
  assert.ok(en.dock.showActivity.includes("↓") && !en.dock.showActivity.includes("↑"));
  assert.ok(zh.dock.showActivity.includes("↓") && !zh.dock.showActivity.includes("↑"));
});

test("D5 · RepeatOffer preserves an open NewScheduleModal draft when a secret ask arrives or workdesk switches", async () => {
  const React = await import("react");
  const { RepeatOffer } = await import("../src/toolbar/chat/RepeatOffer");
  const { useRepeatOfferStore } = await import("../src/stores/repeatOfferStore");
  const { useCanvasRegistryStore } = await import("../src/stores/canvasRegistryStore");

  bridge.schedules = {
    typed: async () => ({ key: "k1", times: 3 }),
    settleRepeat: async () => true,
  };
  useCanvasRegistryStore.setState({ activeCanvasId: "desk-1" });
  const ui = await mount(React.createElement(RepeatOffer, { terminalId: "chat-d5", hidden: false }));
  await ui.act(() => useRepeatOfferStore.getState().typed("chat-d5", "Review open pull requests every morning"));

  const scheduleBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Schedule it")!;
  await ui.act(() => scheduleBtn.click());
  const titleInput = document.querySelector<HTMLInputElement>(".tc-sched-title-input")!;
  assert.ok(titleInput);

  // Simulate user editing the title via React's controlled value setter.
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  await ui.act(() => {
    setter.call(titleInput, "My custom morning PR sweep");
    titleInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal(titleInput.value, "My custom morning PR sweep");

  // Secret ask arrives (hidden=true) and workdesk switches: modal and draft survive intact.
  await ui.render(React.createElement(RepeatOffer, { terminalId: "chat-d5", hidden: true }));
  await ui.act(() => useCanvasRegistryStore.setState({ activeCanvasId: "desk-2" }));
  assert.equal(document.querySelector(".tc-dock-repeat"), null);
  assert.equal(document.querySelector<HTMLInputElement>(".tc-sched-title-input")?.value, "My custom morning PR sweep");

  await ui.done();
});

test("M1/M2/M3/M5 · Native menu Canvas & Views clear overlays/settings/aside and sanitize odd names", async () => {
  const { buildNativeMenuState, runNativeMenuCommand } = await import("../src/hooks/useNativeMenu");
  const { readNativeMenuState, DEFAULT_MENU_LABELS } = await import("../shared/native-menu");
  const { useCanvasRegistryStore } = await import("../src/stores/canvasRegistryStore");
  const { useCanvasPageStore } = await import("../src/stores/canvasPageStore");
  const { useCanvasStore } = await import("../src/stores/canvasStore");
  const { usePaneStore } = await import("../src/stores/paneStore");
  const { useSettingsModalStore } = await import("../src/stores/settingsModalStore");
  const { useWorkdeskViewStore } = await import("../src/stores/workdeskViewStore");

  // M5: control characters and >500-char names sanitize to a valid NativeMenuState.
  const sanitized = buildNativeMenuState(
    [{ id: "d1", name: "Tab\tName\n" + "x".repeat(600) }],
    "d1",
    DEFAULT_MENU_LABELS,
  );
  assert.ok(sanitized);
  assert.ok(readNativeMenuState(sanitized));

  // M1: Grid mode with Tasks open + file editor open + Settings open + aside=true -> Canvas clears all of them.
  useCanvasRegistryStore.setState({ activeCanvasId: "d1", canvases: [{ id: "d1", name: "Desk" } as never] });
  useWorkdeskViewStore.getState().setMode("grid");
  useWorkdeskViewStore.getState().openTasks();
  useCanvasStore.getState().openFileEditor("/tmp/a.ts");
  useSettingsModalStore.getState().openSettings("general");
  usePaneStore.getState().setAside(true);

  runNativeMenuCommand({ kind: "view", view: "canvas" });
  assert.equal(useWorkdeskViewStore.getState().mode, "canvas");
  assert.equal(useCanvasPageStore.getState().page, null);
  assert.equal(useCanvasStore.getState().fileEditorPath, null);
  assert.equal(useSettingsModalStore.getState().open, false);
  assert.equal(usePaneStore.getState().aside, false);

  // M2/M3: Menu Tasks closes file editor, closes Settings, and brings pane back from aside.
  useCanvasStore.getState().openFileEditor("/tmp/b.ts");
  useSettingsModalStore.getState().openSettings("general");
  usePaneStore.getState().setAside(true);
  runNativeMenuCommand({ kind: "view", view: "tasks" });
  assert.equal(useCanvasPageStore.getState().page, "tasks");
  assert.equal(useCanvasStore.getState().fileEditorPath, null);
  assert.equal(useSettingsModalStore.getState().open, false);
  assert.equal(usePaneStore.getState().aside, false);
});

test("Codex C4 · secret-scan scales linearly on thousands of secret lines", async () => {
  const { scanSecrets } = await import("../shared/secret-scan");
  const lines = Array.from({ length: 4_000 }, (_, i) => `const k${i} = "${["sk", "live", "1234567890abcdefghijklmnop"].join("_")}${String(i).padStart(4, "0")}";`);
  const text = lines.join("\n");
  const t0 = performance.now();
  const hits = scanSecrets("src/config.ts", text);
  const elapsed = performance.now() - t0;
  assert.equal(hits.length, 4_000);
  assert.equal(hits[0].line, 1);
  assert.equal(hits[3999].line, 4_000);
  assert.ok(elapsed < 500, `expected <500ms linear scan, took ${elapsed.toFixed(1)}ms`);
});

test("Codex C5/C6 · renderer caches stay bounded and secretAskStore ignores stale startup list replies", async () => {
  const { useReadThroughStore } = await import("../src/stores/readThroughStore");
  const { useFolderMapStore } = await import("../src/stores/folderMapStore");
  const { startSecretAsks, useSecretAskStore } = await import("../src/stores/secretAskStore");

  bridge.project = {
    readThrough: async (folder: string) => ({ ok: true, walk: { key: folder, by: "Claude", summary: "ok", steps: [] } }),
    readThroughCurrent: async () => true,
  };
  bridge.curator = {
    mapFolder: async () => ({ ok: false, reason: "no_curator" }),
  };

  for (let i = 0; i < 60; i += 1) {
    const f = `/tmp/removed-wt-${i}`;
    useReadThroughStore.getState().show(f, true);
    useReadThroughStore.getState().show(f, false);
    await useFolderMapStore.getState().map("desk", f);
  }
  assert.ok(Object.keys(useReadThroughStore.getState().byFolder).length <= 24);
  assert.ok(Object.keys(useFolderMapStore.getState().problems).length <= 24);

  // C6: live onChanged event arriving before list() resolves is never overwritten.
  let resolveList!: (asks: unknown[]) => void;
  let emitChanged!: (asks: unknown[]) => void;
  bridge.secretShield = {
    list: () => new Promise((r) => { resolveList = r; }),
    onChanged: (cb: (asks: unknown[]) => void) => { emitChanged = cb; return () => {}; },
  };
  useSecretAskStore.setState({ asks: [] });
  const stop = startSecretAsks();
  emitChanged([{ id: "ask-live", terminalId: "t1", action: "commit", folder: "/repo", items: [], createdAt: Date.now() }]);
  resolveList([]);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(useSecretAskStore.getState().asks.length, 1);
  assert.equal(useSecretAskStore.getState().asks[0].id, "ask-live");
  stop();
});

test("Codex C1/C2 · ReadonlyWorkQueue bounds concurrency and TaskRunner.stop aborts verifiers", async () => {
  const { ReadonlyWorkQueue } = await import("../electron/readonly-agent-run");
  const queue = new ReadonlyWorkQueue(2);
  let active = 0;
  let peak = 0;
  const controllers: AbortController[] = [];
  const tasks = Array.from({ length: 10 }, (_, i) => {
    const c = new AbortController();
    controllers.push(c);
    return queue.run(async (signal) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      if (signal?.aborted) throw new Error("Cancelled.");
      active -= 1;
      return i;
    }, c.signal);
  });
  const results = await Promise.all(tasks);
  assert.equal(results.length, 10);
  assert.equal(peak, 2);

  // Abort cancels a queued item immediately.
  const holdA = new AbortController();
  const holdB = new AbortController();
  let releaseA!: () => void;
  let releaseB!: () => void;
  const pA = queue.run(() => new Promise<void>((r) => { releaseA = r; }), holdA.signal);
  const pB = queue.run(() => new Promise<void>((r) => { releaseB = r; }), holdB.signal);
  const queuedAbort = new AbortController();
  const pC = queue.run(async () => "never", queuedAbort.signal);
  queuedAbort.abort();
  await assert.rejects(pC, /Cancelled/);
  releaseA();
  releaseB();
  await Promise.all([pA, pB]);
});

test("Codex C7 · RepeatOffers asyncSave persists compact settled keys and supports workdesk removal", async (t) => {
  const { RepeatOffers } = await import("../electron/repeat-offers");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "repeat-async-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "repeat-offers.json");
  let dayNum = 1;
  const offers = new RepeatOffers({ file, now: () => new Date(2026, 5, dayNum, 9), asyncSave: true });
  for (const d of [1, 2, 3]) {
    dayNum = d;
    offers.typed("desk-a", "Check the release pipeline status today");
  }
  const offer = offers.typed("desk-a", "Check the release pipeline status today");
  assert.ok(offer);
  assert.equal(offers.settle("desk-a", offer.key), true);
  await offers.flush();

  const reloaded = new RepeatOffers({ file, now: () => new Date(2026, 5, 4, 9) });
  assert.equal(reloaded.typed("desk-a", "Check the release pipeline status today"), null);
  reloaded.removeWorkdesk("desk-a");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).settled["desk-a"], undefined);
});

test("Composer popovers beat unlayered .tc-menu-pop { position: fixed } regardless of CSS bundle order", () => {
  const composerCss = fs.readFileSync(path.join(process.cwd(), "src/toolbar/chat/composerBar.css"), "utf8");
  for (const cls of ["tc-cbar-pop", "tc-ctx-pop", "tc-send-menu"]) {
    const compound = new RegExp(`\\.tc-menu-pop\\.${cls}\\s*\\{[^}]*position:\\s*absolute`, "s");
    assert.match(
      composerCss,
      compound,
      `.${cls} must use .tc-menu-pop.${cls} (0,2,0) so src/index.css's later .tc-menu-pop { position: fixed } cannot push composer popovers off-screen`,
    );
  }

  // Also ensure no TSX element pairs tc-menu-pop with un-important Tailwind `absolute`,
  // which loses to unlayered `.tc-menu-pop { position: fixed }` in CSS Cascade Layers.
  const srcRoot = path.join(process.cwd(), "src");
  const badFiles: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".tsx")) {
        const text = fs.readFileSync(full, "utf8");
        for (const m of text.matchAll(/className=["'`][^"'`]*\btc-menu-pop\b[^"'`]*["'`]/g)) {
          if (/(?:^|\s)absolute(?:\s|["'`])/.test(m[0]) && !m[0].includes("!absolute")) {
            badFiles.push(`${path.relative(process.cwd(), full)}: ${m[0]}`);
          }
        }
      }
    }
  };
  walk(srcRoot);
  assert.deepEqual(badFiles, []);
});
