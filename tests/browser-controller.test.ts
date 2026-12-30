import test from "node:test";
import assert from "node:assert/strict";
import {
  BrowserController,
  BrowserService,
  checkBrowserCaller,
  changesPage,
  type BrowserTarget,
  type BrowserTileContext,
  type Driver,
  type DriverState,
  type GuestPage,
} from "../electron/browser-service";
import { managedBrowserBinding, normalizeBrowserNodeBinding } from "../shared/browser-controller";
import { PageEvents } from "../electron/browser-page-events";
import type { BrowserActRules, BrowserApproval, BrowserAsk, ClickInfo, TaskWords } from "../shared/browser-permission";

const managed: BrowserTarget = { binding: managedBrowserBinding("identity-default"), page: null };

test("controller validates requests before invoking an adapter", async () => {
  let calls = 0;
  const controller = new BrowserController();
  controller.register({ kind: "managed", capabilities: new Set(["navigate"]), async execute() { calls += 1; return { ok: true }; } });
  const result = await controller.execute(managed, "navigate", {});
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "invalid_request");
  assert.equal(calls, 0);
});

test("missing capabilities fail clearly before execution", async () => {
  const controller = new BrowserController();
  controller.register({ kind: "managed", capabilities: new Set(["inspect"]), async execute() { throw new Error("must not run"); } });
  const result = await controller.execute(managed, "click", { selector: "button" });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, "capability_missing");
    assert.match(result.error.message, /click/);
  }
});

test("controller routes a valid action through the matching backend", async () => {
  const controller = new BrowserController();
  controller.register({
    kind: "managed",
    capabilities: new Set(["inspect"]),
    async execute(target, request) {
      assert.equal(target.binding.kind, "managed");
      assert.equal(request.action, "read");
      return { text: "hello" };
    },
  });
  assert.deepEqual(await controller.execute(managed, "read"), { ok: true, backend: "managed", capability: "inspect", data: { text: "hello" } });
});

test("eval is explicitly negotiated as a non-portable escape hatch", async () => {
  const controller = new BrowserController();
  controller.register({ kind: "managed", capabilities: new Set(["non_portable_eval"]), async execute() { return 42; } });
  const result = await controller.execute(managed, "eval", { script: "6 * 7" });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.capability, "non_portable_eval");
});

test("malformed persisted backend bindings fall back to the safe managed identity", () => {
  assert.deepEqual(normalizeBrowserNodeBinding({ kind: "connected-tab", connectionId: "spoof", tabBindingId: "" }, "identity-safe"), {
    kind: "managed",
    engine: "legacy-webview",
    identityId: "identity-safe",
  });
});

// --- The service in main: which page, whose profile, what's recorded. ---

const HOST = { id: "feynest-window" };
function page(over: Partial<GuestPage> = {}): GuestPage & { loaded: string[]; ran: string[] } {
  const loaded: string[] = [];
  const ran: string[] = [];
  let url = "https://example.com/";
  return {
    loaded,
    ran,
    isDestroyed: () => false,
    getType: () => "webview",
    hostWebContents: HOST,
    loadURL: async (u: string) => { loaded.push(u); url = u; },
    getURL: () => url,
    getTitle: () => "Example",
    executeJavaScript: async (code: string) => { ran.push(code); return code.includes("innerText") ? "Hello" : true; },
    navigationHistory: { goBack() {}, goForward() {} },
    reload() {},
    ...over,
  };
}
/** A driver that answers reading and records input, for the service's own logic. */
function fakeDriver(over: Partial<Driver> = {}): Driver & { inputs: string[] } {
  const inputs: string[] = [];
  // Like PageDriver.input: the service's checkpoint before each input event.
  const input = (what: string) => { drv.checkpoint?.(); inputs.push(what); };
  const drv = {
    inputs,
    checkpoint: null,
    isOwnInput: () => false,
    focusIsPassword: async () => false,
    dialog: null,
    snapshot: async () => ({ url: "https://example.com/", title: "Example", text: "- button \"Save\" [e1]", lines: ['- button "Save" [e1]'], truncated: false }),
    find: async () => [],
    screenshot: async () => ({ id: "s1", data: "", mimeType: "image/jpeg", width: 10, height: 10, scale: 1 }),
    readText: async () => ({ url: "https://feynest.test/", title: "Example", text: "Hello", page: 1, pages: 1 }),
    waitFor: async () => "ok",
    handleDialog: async () => "ok",
    pointOf: async () => ({ x: 10, y: 20 }),
    pointFromShot: (_id, x, y) => ({ x, y }),
    mouse: async (x, y) => input(`click ${x},${y}`),
    hover: async () => {},
    drag: async () => {},
    wheel: async () => {},
    press: async (k) => input(`press ${k}`),
    typeKeys: async (t) => input(`type ${t}`),
    insertText: async (t) => input(`insert ${t}`),
    viewportCenter: async () => ({ x: 0, y: 0 }),
    drawable: async () => true,
    refIsPassword: async () => false,
    refIsEditable: async () => true,
    describe: async (r) => r,
    clearField: async () => {},
    selectOptions: async () => ["A"],
    isChecked: async () => false,
    setFiles: async () => {},
    clickInfoOf: async () => null,
    clickInfoAt: async () => null,
    scriptTargets: async () => ({ controls: [], broad: true }),
    focusInfo: async () => null,
    ...over,
  } as Driver & { inputs: string[] };
  return drv;
}

function service(opts: { ctx?: Partial<BrowserTileContext>; pages?: Record<number, GuestPage>; host?: unknown; driver?: Driver; now?: () => number; events?: PageEvents; levels?: BrowserActRules | (() => BrowserActRules); askWaitMs?: number; notify?: (cardId: string, state: DriverState) => void; keepApproval?: (a: BrowserApproval) => void; taskOf?: (actor: string) => TaskWords | null } = {}) {
  const records: Array<Record<string, unknown>> = [];
  const connected: unknown[] = [];
  const s = new BrowserService({
    context: async () => ({ exists: true, binding: managedBrowserBinding("p1"), webContentsId: 7, permission: { allowed: true }, ...opts.ctx }) as BrowserTileContext,
    pageById: (id) => (opts.pages ?? {})[id] ?? null,
    hostWebContents: () => ("host" in opts ? opts.host : HOST),
    connected: async (...args) => { connected.push(args); return { ok: true }; },
    record: (e) => void records.push(e),
    makeDriver: () => opts.driver ?? fakeDriver(),
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.levels ? { levels: async () => (typeof opts.levels === "function" ? opts.levels() : opts.levels!) } : {}),
    ...(opts.keepApproval ? { keepApproval: opts.keepApproval } : {}),
    ...(opts.taskOf ? { taskOf: opts.taskOf } : {}),
    ...(opts.askWaitMs ? { askWaitMs: opts.askWaitMs } : {}),
    ...(opts.notify ? { notify: opts.notify } : {}),
    events: opts.events ?? new PageEvents(),
  });
  return { s, records, connected };
}

test("a tile's action runs on its page in main, and is recorded with who asked", async () => {
  const p = page();
  const { s, records } = service({ pages: { 7: p } });
  assert.deepEqual(await s.drive("browser-1", "navigate", { url: "https://feynest.test/" }, "terminal:t1"), { url: "https://feynest.test/", title: "Example" });
  assert.deepEqual(p.loaded, ["https://feynest.test/"]);
  assert.deepEqual(await s.drive("browser-1", "read", {}, "terminal:t1"), { url: "https://feynest.test/", title: "Example", text: "Hello", page: 1, pages: 1 });
  assert.deepEqual(records.map((r) => [r.node, r.action, r.by, r.ok]), [
    ["browser:browser-1", "navigate", "terminal:t1", true],
    ["browser:browser-1", "read", "terminal:t1", true],
  ]);
});

test("only a guest of Feynest's own window is acted on: another page, a destroyed one, or no window are refused", async () => {
  for (const [label, pages, host] of [
    ["another window's page", { 7: page({ hostWebContents: { id: "elsewhere" } }) }, HOST],
    ["not a guest page", { 7: page({ getType: () => "window" }) }, HOST],
    ["destroyed", { 7: page({ isDestroyed: () => true }) }, HOST],
    ["no such page", {}, HOST],
    ["no window", { 7: page() }, null],
  ] as const) {
    const { s, records } = service({ pages, host });
    await assert.rejects(s.drive("browser-1", "navigate", { url: "https://x.test/" }, "terminal:t1"), /not found or not mounted/, label);
    assert.equal(records[0].ok, false, label);
  }
});

test("a profile that no longer lets agents act stops the action, and the refusal is recorded", async () => {
  const p = page();
  const { s, records } = service({ pages: { 7: p }, ctx: { permission: { allowed: false, code: "profile_revoked", message: "You took this profile back." } } });
  await assert.rejects(s.drive("browser-1", "navigate", { url: "https://x.test/" }, "terminal:t1"), (e: { status: number; code: string }) => e.status === 403 && e.code === "profile_revoked");
  assert.deepEqual(p.loaded, []);
  assert.equal(records[0].ok, false);
});

test("a connected tab goes to the broker, never to a page, and refuses scripts", async () => {
  const { s, connected } = service({
    ctx: { binding: { kind: "connected-tab", connectionId: "c1", tabBindingId: "tb1", browser: "chrome", profileLabel: "Me" }, webContentsId: null },
  });
  assert.deepEqual(await s.drive("browser-1", "read", {}, "terminal:t1"), { ok: true });
  assert.deepEqual(connected, [["tb1", "read", {}]]);
  await assert.rejects(s.drive("browser-1", "eval", { script: "1" }, "terminal:t1"), (e: { status: number }) => e.status === 400);
});

test("an unknown tile is a 404, not a crash", async () => {
  const { s } = service({ ctx: { exists: false, binding: null } });
  await assert.rejects(s.drive("nope", "read", {}, "terminal:t1"), (e: { status: number }) => e.status === 404);
});

test("only a terminal that proved who it is may drive a browser, and only as itself", () => {
  assert.equal(checkBrowserCaller("t1", undefined), "terminal:t1");
  assert.equal(checkBrowserCaller("t1", "terminal:t1"), "terminal:t1");
  assert.throws(() => checkBrowserCaller(null, "terminal:t1"), (e: { status: number; code: string }) => e.status === 401 && e.code === "unverified_terminal");
  assert.throws(() => checkBrowserCaller(null, undefined), (e: { code: string }) => e.code === "unverified_terminal", "no claim at all isn't 'system' any more");
  assert.throws(() => checkBrowserCaller("t1", "terminal:t2"), (e: { status: number; code: string }) => e.status === 403 && e.code === "caller_mismatch");
});

test("real input: a click on a ref, then typing, goes to the page's driver in order, with what changed", async () => {
  const d = fakeDriver();
  const { s } = service({ pages: { 7: page() }, driver: d });
  const r = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }, { do: "type", text: "Name" }, { do: "press", keys: ["Tab"] }] }, "terminal:t1")) as { ok: boolean; steps: Array<{ ok: boolean }> };
  assert.equal(r.ok, true);
  assert.deepEqual(d.inputs, ["click 10,20", "type Name", "press Tab"]);
});

test("a step that fails stops the rest, and says why", async () => {
  const d = fakeDriver({ pointOf: async () => { throw Object.assign(new Error('button "Save" is covered by dialog "Cookies".'), { code: "covered" }); } });
  const { s } = service({ pages: { 7: page() }, driver: d });
  const r = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }, { do: "type", text: "x" }] }, "terminal:t1")) as { ok: boolean; steps: Array<{ ok: boolean; error?: string }> };
  assert.equal(r.ok, false);
  assert.equal(r.steps.length, 1);
  assert.match(r.steps[0].error!, /covered by dialog "Cookies"/);
  assert.deepEqual(d.inputs, []);
});

test("passwords are the person's: fill or type into a password field is refused", async () => {
  const d = fakeDriver({ refIsPassword: async () => true });
  const { s } = service({ pages: { 7: page() }, driver: d });
  const r = (await s.drive("browser-1", "act", { steps: [{ do: "fill", ref: "e2", text: "hunter2" }] }, "terminal:t1")) as { ok: boolean; steps: Array<{ error?: string }> };
  assert.equal(r.ok, false);
  assert.match(r.steps[0].error!, /password/);
  assert.deepEqual(d.inputs, []);
});

test("one agent changes a page at a time; another may still read it, and gets the page back when the first goes quiet", async () => {
  let t = 1_000_000;
  const { s } = service({ pages: { 7: page() }, now: () => t });
  await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a");
  await assert.rejects(s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:b"), (e: { status: number; code: string }) => e.status === 409 && e.code === "busy");
  assert.ok(await s.drive("browser-1", "snapshot", {}, "terminal:b"), "reading never waits");
  assert.equal(s.driverOf("browser-1").driver, "terminal:a");
  t += 31_000;
  await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:b");
  assert.equal(s.driverOf("browser-1").driver, "terminal:b");
});

test("the person wins: Stop keeps agents off until Resume; the person's own Send still works", async () => {
  let t = 1_000_000;
  const { s } = service({ pages: { 7: page() }, now: () => t });
  await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a");
  s.hold("browser-1", "stopped", 120_000);
  await assert.rejects(s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a"), (e: { code: string }) => e.code === "stopped_by_user");
  assert.ok(await s.drive("browser-1", "read", {}, "user"), "the person isn't held off");
  s.release("browser-1");
  await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a");
});

test("a tile off screen is woken before it's driven, and refused plainly if it can't be", async () => {
  let drawn = false;
  const woken: string[] = [];
  const d = fakeDriver({ drawable: async () => drawn });
  const records: unknown[] = [];
  const s = new BrowserService({
    context: async () => ({ exists: true, binding: managedBrowserBinding("p1"), webContentsId: 7, permission: { allowed: true } }),
    pageById: () => page(),
    hostWebContents: () => HOST,
    connected: async () => ({}),
    record: (e) => void records.push(e),
    makeDriver: () => d,
    wake: async (id) => { woken.push(id); drawn = true; },
    sleep: async () => {},
  });
  await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a");
  assert.deepEqual(woken, ["browser-1"]);
  assert.deepEqual(d.inputs, ["click 10,20"]);
  const never = new BrowserService({
    context: async () => ({ exists: true, binding: managedBrowserBinding("p1"), webContentsId: 7, permission: { allowed: true } }),
    pageById: () => page(),
    hostWebContents: () => HOST,
    connected: async () => ({}),
    record: () => {},
    makeDriver: () => fakeDriver({ drawable: async () => false }),
  });
  await assert.rejects(never.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a"), (e: { code: string }) => e.code === "hidden");
});

test("while a tile is driven, it and Feynest's window keep drawing though the window is covered", async () => {
  const calls: string[] = [];
  const host = {};
  const guest = page({ hostWebContents: host, setBackgroundThrottling: (on: boolean) => void calls.push(`page ${on}`) });
  const s = new BrowserService({
    context: async () => ({ exists: true, binding: managedBrowserBinding("p1"), webContentsId: 7, permission: { allowed: true } }),
    pageById: () => guest,
    hostWebContents: () => host,
    connected: async () => ({}),
    record: () => {},
    makeDriver: () => fakeDriver(),
    windowActive: () => void calls.push("window active"),
    holdWindowActive: () => { calls.push("hold"); return () => void calls.push("release"); },
  });
  await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a");
  // The window's switch is the coordinator's: asked to stay active, at the start and the end.
  assert.deepEqual(calls, ["hold", "window active", "page false", "window active", "release"]);
  // Reading needs no drawing, and changes nothing.
  await s.drive("browser-1", "snapshot", {}, "terminal:a");
  assert.deepEqual(calls, ["hold", "window active", "page false", "window active", "release"]);
});

test("a failed browser wake releases its host-window drawing hold", async () => {
  let holds = 0;
  const guest = page();
  const s = new BrowserService({
    context: async () => ({ exists: true, binding: managedBrowserBinding("p1"), webContentsId: 7, permission: { allowed: true } }),
    pageById: () => guest, hostWebContents: () => HOST,
    connected: async () => ({}), record: () => {},
    makeDriver: () => fakeDriver({ drawable: async () => false }),
    holdWindowActive: () => { holds++; return () => { holds--; }; },
  });
  await assert.rejects(s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a"), /isn't on screen/);
  assert.equal(holds, 0);
});

test("Stop stops an agent mid-way: the next input event is refused, and nothing more is typed", async () => {
  let s!: BrowserService;
  const d = fakeDriver({ mouse: async () => { d.inputs.push("click"); s.hold("browser-1", "stopped", 120_000); } });
  ({ s } = service({ pages: { 7: page() }, driver: d }));
  const r = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }, { do: "type", text: "secret plan" }] }, "terminal:a")) as { ok: boolean; steps: Array<{ ok: boolean; error?: string }> };
  assert.equal(r.ok, false);
  assert.match(r.steps[1].error!, /pressed Stop/);
  assert.deepEqual(d.inputs, ["click"]);
});

test("an action waiting its turn is checked again when the turn comes: a profile taken away meanwhile stops it", async () => {
  let asked = 0;
  const s = new BrowserService({
    context: async () => ({ exists: true, binding: managedBrowserBinding("p1"), webContentsId: 7, permission: ++asked === 1 ? { allowed: true } : { allowed: false, code: "profile_blocked", message: "Agents may not use this profile now." } }) as BrowserTileContext,
    pageById: () => page(),
    hostWebContents: () => HOST,
    connected: async () => ({}),
    record: () => {},
    makeDriver: () => fakeDriver(),
  });
  await assert.rejects(s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a"), (e: { status: number; code: string }) => e.status === 403 && e.code === "profile_blocked");
});

test("pastes on two tiles at once each paste their own text, and the person's clipboard comes back", async () => {
  let board = "the person's own";
  const seen: string[] = [];
  const pages: Record<number, GuestPage> = { 7: page(), 8: page() };
  const drivers: Record<string, Driver> = {};
  const s = new BrowserService({
    context: async (card) => ({ exists: true, binding: managedBrowserBinding("p1"), webContentsId: card === "a" ? 7 : 8, permission: { allowed: true } }) as BrowserTileContext,
    pageById: (id) => pages[id] ?? null,
    hostWebContents: () => HOST,
    connected: async () => ({}),
    record: () => {},
    clipboardFor: (text) => { const was = board; board = text; return () => { board = was; }; },
    makeDriver: (p) => (drivers[p === pages[7] ? "a" : "b"] = fakeDriver({ press: async () => { await new Promise((r) => setTimeout(r, 20)); seen.push(board); } })),
  });
  await Promise.all([
    s.drive("a", "act", { steps: [{ do: "paste", text: "A" }] }, "terminal:a"),
    s.drive("b", "act", { steps: [{ do: "paste", text: "B" }] }, "terminal:b"),
  ]);
  assert.deepEqual(seen.sort(), ["A", "B"]);
  assert.equal(board, "the person's own");
});

test("an agent can't paste the person's clipboard with a key: only its own text, with paste", async () => {
  const d = fakeDriver();
  const { s } = service({ pages: { 7: page() }, driver: d });
  for (const keys of [["Meta+V"], ["ctrl+v"], ["Shift+Insert"], ["Meta+Shift+V"]]) {
    await assert.rejects(s.drive("browser-1", "act", { steps: [{ do: "press", keys }] }, "terminal:a"), (e: { status: number; message: string }) => e.status === 400 && /clipboard/.test(e.message));
  }
  assert.deepEqual(d.inputs, []);
});

test("text never goes into a password field, however it gets the keyboard: a click then typing, a key, a paste", async () => {
  const d = fakeDriver({ focusIsPassword: async () => true });
  const { s } = service({ pages: { 7: page() }, driver: d });
  for (const step of [{ do: "type", text: "hunter2" }, { do: "press", keys: ["h"] }, { do: "paste", text: "hunter2" }]) {
    const r = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e5" }, step] }, "terminal:a")) as { ok: boolean; steps: Array<{ reason?: string }> };
    assert.equal(r.ok, false);
    assert.equal(r.steps[1].reason, "password");
  }
  assert.ok(d.inputs.every((i) => i.startsWith("click")), "only the clicks went in");
  // Keys that don't type (Enter to submit what the person typed) still work.
  const ok = (await s.drive("browser-1", "act", { steps: [{ do: "press", keys: ["Enter"] }] }, "terminal:a")) as { ok: boolean };
  assert.equal(ok.ok, true);
});

test("the person's own clicks and keys hold agents off, with or without an agent on the page, and each one renews it", async () => {
  let t = 1_000_000;
  let fire: (input: { type: string }) => void = () => {};
  const own = new Set<number>();
  let n = 0;
  const d = fakeDriver({ isOwnInput: () => own.has(n) });
  const guest = page({ on: ((_ev: string, l: (e: unknown, input: { type: string }) => void) => { fire = (input) => l({}, input); }) as GuestPage["on"] });
  const { s } = service({ pages: { 7: guest }, driver: d, now: () => t });
  await s.drive("browser-1", "snapshot", {}, "terminal:a"); // the driver is made, listening
  fire({ type: "mouseDown" }); // the person, before any agent holds the page
  await assert.rejects(s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a"), (e: { code: string }) => e.code === "user_driving");
  t += 16_000;
  await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a");
  fire({ type: "keyDown" });
  assert.equal(s.driverOf("browser-1").held, "user");
  t += 10_000;
  fire({ type: "keyDown" }); // still typing: renewed
  t += 10_000;
  assert.equal(s.driverOf("browser-1").held, "user", "15 s after the last key, not the first");
  await assert.rejects(s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a"), (e: { code: string }) => e.code === "user_driving");
  // Resume lets agents back at once, though the person clicked just now.
  s.hold("browser-1", "stopped", 120_000);
  s.release("browser-1");
  await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a");
  // The agent's own presses, reported back by the page, aren't the person's.
  t += 16_000;
  own.add(++n);
  fire({ type: "mouseDown" });
  await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a");
});

test("a read at the same time doesn't take away a change's Stop check, and a step with no keys is stopped too", async () => {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let first = true;
  const d = fakeDriver({ press: async (k) => { d.checkpoint?.(); d.inputs.push(`press ${k}`); if (first) { first = false; await gate; } } });
  const { s } = service({ pages: { 7: page() }, driver: d });
  const running = s.drive("browser-1", "act", { steps: [{ do: "press", keys: ["a"] }, { do: "select", ref: "e4", values: ["B"] }] }, "terminal:a");
  await new Promise((r) => setTimeout(r, 20));
  await s.drive("browser-1", "snapshot", {}, "terminal:b"); // a read, alongside
  s.hold("browser-1", "stopped", 120_000);
  open();
  const r = (await running) as { ok: boolean; steps: Array<{ ok: boolean; error?: string }> };
  assert.equal(r.ok, false);
  assert.match(r.steps[1].error!, /pressed Stop/, "choosing an option is a change too");
});

test("a Tab in typed text that lands in a password field stops the typing there", async () => {
  let inPassword = false;
  const d = fakeDriver({
    focusIsPassword: async () => inPassword,
    typeKeys: async (t) => { d.inputs.push(`type ${JSON.stringify(t)}`); if (t === "\t") inPassword = true; },
  });
  const { s } = service({ pages: { 7: page() }, driver: d });
  const r = (await s.drive("browser-1", "act", { steps: [{ do: "type", text: "ada\thunter2" }] }, "terminal:a")) as { ok: boolean; steps: Array<{ reason?: string }> };
  assert.equal(r.ok, false);
  assert.equal(r.steps[0].reason, "password");
  assert.deepEqual(d.inputs, ['type "ada"', 'type "\\t"']);
});

test("the person's input before any agent came to the page counts: the page is watched from when it's attached", async () => {
  let t = 1_000_000;
  let fire: (input: { type: string }) => void = () => {};
  const guest = page({ id: 7, on: ((_ev: string, l: (e: unknown, input: { type: string }) => void) => { fire = (input) => l({}, input); }) as GuestPage["on"] });
  const { s } = service({ pages: { 7: guest }, now: () => t });
  s.watch(guest, 7);
  fire({ type: "keyDown" });
  await assert.rejects(s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a"), (e: { code: string }) => e.code === "user_driving");
  t += 16_000;
  await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a");
});

test("Resume clears the person's earlier input even when it refused an agent's very first change", async () => {
  let t = 1_000_000;
  let fire: (input: { type: string }) => void = () => {};
  const guest = page({ id: 7, on: ((_ev: string, l: (e: unknown, input: { type: string }) => void) => { fire = (input) => l({}, input); }) as GuestPage["on"] });
  const { s } = service({ pages: { 7: guest }, now: () => t });
  s.watch(guest, 7);
  fire({ type: "mouseDown" });
  await assert.rejects(s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a"), (e: { code: string }) => e.code === "user_driving");
  s.release("browser-1");
  await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:a");
});

test("what counts as changing a page", () => {
  assert.equal(changesPage("snapshot", {}), false);
  assert.equal(changesPage("screenshot", {}), false);
  assert.equal(changesPage("act", { steps: [{ do: "wait", ms: 10 }] }), false);
  assert.equal(changesPage("act", { steps: [{ do: "wait", ms: 10 }, { do: "click", ref: "e1" }] }), true);
  assert.equal(changesPage("navigate", { url: "x" }), true);
});

test("uploads only of the workdesk's files", async () => {
  const given: string[][] = [];
  const s = new BrowserService({
    context: async () => ({ exists: true, binding: managedBrowserBinding("p1"), webContentsId: 7, permission: { allowed: true } }),
    pageById: () => page(),
    hostWebContents: () => HOST,
    connected: async () => ({}),
    record: () => {},
    makeDriver: () => fakeDriver({ setFiles: async (_r, f) => void given.push([...f]) }),
    fileAllowed: (p) => p.startsWith("/work/"),
  });
  const bad = (await s.drive("browser-1", "act", { steps: [{ do: "upload", ref: "e3", paths: ["/etc/passwd"] }] }, "terminal:a")) as { ok: boolean; steps: Array<{ error?: string }> };
  assert.equal(bad.ok, false);
  assert.match(bad.steps[0].error!, /workdesk's folders/);
  await s.drive("browser-1", "act", { steps: [{ do: "upload", ref: "e3", paths: ["/work/a.pdf"] }] }, "terminal:a");
  assert.deepEqual(given, [["/work/a.pdf"]]);
});

test("a file a step downloads is in the result: its name, where it went, and that it finished", async () => {
  const events = new PageEvents();
  const d = fakeDriver({
    mouse: async () => {
      const id = events.downloadStarted(7, { file: "report.csv", path: "/Users/me/Downloads/report.csv", url: "https://x.test/r.csv", total: 120 });
      setTimeout(() => events.downloadUpdated(7, id, { state: "completed", bytes: 120 }), 30);
    },
  });
  const { s } = service({ pages: { 7: page({ id: 7 }) }, driver: d, events });
  const r = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1")) as { ok: boolean; downloads?: unknown[] };
  assert.equal(r.ok, true);
  assert.deepEqual(r.downloads, [{ file: "report.csv", path: "/Users/me/Downloads/report.csv", state: "completed", bytes: 120 }], "the act waits a little for it to finish");
});

test("waiting for a download: it finishes, it never starts, or it fails", async () => {
  const events = new PageEvents();
  let state: "completed" | "interrupted" = "completed";
  const d = fakeDriver({
    mouse: async () => {
      setTimeout(() => {
        const id = events.downloadStarted(7, { file: "big.zip", path: "/d/big.zip", url: "https://x.test/big.zip", total: 0 });
        setTimeout(() => events.downloadUpdated(7, id, { state, bytes: 5 }), 40);
      }, 40);
    },
  });
  const { s } = service({ pages: { 7: page({ id: 7 }) }, driver: d, events });
  type R = { ok: boolean; steps: Array<{ ok: boolean; note?: string; reason?: string }> };
  let r = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }, { do: "wait", download: true }] }, "terminal:t1")) as R;
  assert.equal(r.ok, true);
  assert.equal(r.steps[1].note, "downloaded big.zip (5 bytes) to /d/big.zip");
  state = "interrupted";
  r = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }, { do: "wait", download: true }] }, "terminal:t1")) as R;
  assert.equal(r.steps[1].reason, "download_failed");
});

test("a window a click opens is in the result, saying where it went", async () => {
  const events = new PageEvents();
  const d = fakeDriver({ mouse: async () => events.opened(7, "https://x.test/help", "tile") });
  const { s } = service({ pages: { 7: page({ id: 7 }) }, driver: d, events });
  const r = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1")) as { opened?: Array<{ url: string; as: string }> };
  assert.equal(r.opened?.[0].url, "https://x.test/help");
  assert.match(r.opened![0].as, /new browser tile/);
  // What another page did isn't this one's.
  events.opened(8, "https://x.test/other", "tile");
  const r2 = (await s.drive("browser-1", "act", { steps: [{ do: "press", keys: ["Tab"] }] }, "terminal:t1")) as { opened?: unknown };
  assert.equal(r2.opened, undefined);
});

test("a download that starts after the act returned is told in the next result, once", async () => {
  const events = new PageEvents();
  const { s } = service({ pages: { 7: page({ id: 7 }) }, driver: fakeDriver(), events });
  const first = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1")) as { downloads?: unknown };
  assert.equal(first.downloads, undefined);
  const id = events.downloadStarted(7, { file: "late.txt", path: "/d/late.txt", url: "https://x.test/late.txt", total: 4 });
  events.downloadUpdated(7, id, { state: "completed", bytes: 4 });
  const look = (await s.drive("browser-1", "snapshot", {}, "terminal:t1")) as { downloads?: Array<{ file: string }> };
  assert.equal(look.downloads?.[0].file, "late.txt");
  const again = (await s.drive("browser-1", "snapshot", {}, "terminal:t1")) as { downloads?: unknown };
  assert.equal(again.downloads, undefined, "told once");
});


// Asking before risky steps (shared/browser-permission.ts).

const SEND: ClickInfo = { name: "Send \u202a(\u2318Enter)\u202c", role: "button", tag: "div" };
const BUY: ClickInfo = { name: "Buy now", role: "button", tag: "button" };
const PLAIN: ClickInfo = { name: "Bold", role: "button", tag: "button" };

/** A service whose page has buttons by ref, and the asks it shows. */
function asking(levels: BrowserActRules | (() => BrowserActRules), buttons: Record<string, ClickInfo>, askWaitMs = 2000, keepApproval?: (a: BrowserApproval) => void, taskOf?: (actor: string) => TaskWords | null) {
  const p = page();
  const shown: BrowserAsk[][] = [];
  const driver = fakeDriver({ clickInfoOf: async (ref: string) => buttons[ref] ?? null });
  const { s, records } = service({ pages: { 7: p }, driver, levels, askWaitMs, notify: (_c, state) => shown.push(state.asks), keepApproval, taskOf });
  const asked = async () => {
    for (let i = 0; i < 100; i++) {
      const open = s.pendingAsks();
      if (open.length) return open[0];
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("nothing was asked");
  };
  return { s, p, driver, shown, records, asked };
}

test("an ask says which workdesk its tile is on, so only that workdesk's manager shows it", async () => {
  const { s } = service({ pages: { 7: page() }, driver: fakeDriver({ clickInfoOf: async () => SEND }), levels: {}, askWaitMs: 2000, ctx: { workdeskId: "desk-b" } });
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1");
  for (let i = 0; i < 100 && s.pendingAsks().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  const [ask] = s.pendingAsks();
  assert.equal(ask.workdeskId, "desk-b");
  s.answer(ask.id, "once");
  await run;
});

test("at Ask for big steps, a click on Send waits for the person; Allow once lets it through", async () => {
  const { s, driver, asked, shown } = asking({}, { e1: SEND, e2: PLAIN });
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e2" }, { do: "click", ref: "e1" }] }, "terminal:t1");
  const ask = await asked();
  assert.equal(ask.kind, "send");
  assert.match(ask.what, /^Click "Send"$/);
  assert.equal(ask.actor, "terminal:t1");
  assert.equal(driver.inputs.length, 1, "the plain click before it ran; Send waits");
  assert.ok(shown.some((a) => a.length === 1), "the tile was told");
  assert.equal(s.answer(ask.id, "once"), true);
  const out = (await run) as { ok: boolean };
  assert.equal(out.ok, true);
  assert.equal(driver.inputs.length, 2);
  assert.deepEqual(s.pendingAsks(), []);
});

test("Don't allow stops the step and every one after it; nothing is clicked", async () => {
  const { s, driver, asked, records } = asking({}, { e1: SEND });
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }, { do: "press", keys: ["Tab"] }] }, "terminal:t1");
  s.answer((await asked()).id, "deny");
  const out = (await run) as { ok: boolean; steps: Array<{ ok: boolean; reason?: string; error?: string }> };
  assert.equal(out.ok, false);
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].reason, "not_allowed");
  assert.match(out.steps[0].error ?? "", /didn't allow/);
  assert.deepEqual(driver.inputs, []);
  assert.ok(records.some((r) => r.action === "ask" && r.ok === false));
});

test("unanswered, the agent is told it's waiting; an answer given later goes with its next try", async () => {
  const { s, driver } = asking({}, { e1: SEND }, 30);
  const first = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1")) as { ok: boolean; steps: Array<{ reason?: string; error?: string }> };
  assert.equal(first.ok, false);
  assert.equal(first.steps[0].reason, "awaiting_approval");
  assert.match(first.steps[0].error ?? "", /Waiting for the person/);
  const [ask] = s.pendingAsks();
  assert.ok(ask, "the ask stays on the tile");
  s.answer(ask.id, "once");
  const again = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1")) as { ok: boolean };
  assert.equal(again.ok, true);
  assert.equal(driver.inputs.length, 1);
  // Once means once: the next Send asks again.
  const third = (await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1")) as { steps: Array<{ reason?: string }> };
  assert.equal(third.steps[0].reason, "awaiting_approval");
});

test("Full access doesn't ask for Send, but paying always asks", async () => {
  const { s, driver, asked } = asking({ workdesk: "full" }, { e1: SEND, e2: BUY });
  assert.equal(((await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1")) as { ok: boolean }).ok, true);
  assert.deepEqual(s.pendingAsks(), []);
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e2" }] }, "terminal:t1");
  const ask = await asked();
  assert.equal(ask.kind, "pay");
  s.answer(ask.id, "deny");
  await run;
  assert.equal(driver.inputs.length, 1);
});

test("Ask for every step asks once for the whole batch, listing its steps; navigating asks too", async () => {
  const { s, driver, asked } = asking({ workdesk: "every" }, { e1: PLAIN });
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }, { do: "type", text: "hi" }] }, "terminal:t1");
  const ask = await asked();
  assert.equal(ask.kind, null);
  assert.deepEqual(ask.steps, ["click e1", 'type "hi"']);
  s.answer(ask.id, "once");
  assert.equal(((await run) as { ok: boolean }).ok, true);
  assert.equal(driver.inputs.length, 2);
  const nav = s.drive("browser-1", "navigate", { url: "https://feynest.test/" }, "terminal:t1");
  const navAsk = await asked();
  assert.match(navAsk.what, /^Go to https:\/\/feynest\.test\//);
  s.answer(navAsk.id, "deny");
  await assert.rejects(nav, (e: { status: number; code: string }) => e.status === 403 && e.code === "not_allowed");
});

test("the more guarded of the agent's and the tile's level wins", async () => {
  const { s, asked } = asking({ workdesk: "full", tile: "full", agent: "look" }, { e1: PLAIN });
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1");
  const ask = await asked();
  assert.equal(ask.level, "look");
  s.answer(ask.id, "deny");
  // A batch asked about as a whole is refused as a whole.
  await assert.rejects(run, (e: { status: number; code: string }) => e.status === 403 && e.code === "not_allowed");
});

test("Stop answers what agents were asking on that tile: no", async () => {
  const { s, driver, asked } = asking({}, { e1: SEND });
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1");
  await asked();
  s.hold("browser-1", "stopped", 1000);
  const out = (await run) as { steps: Array<{ reason?: string }> };
  assert.equal(out.steps[0].reason, "not_allowed");
  assert.deepEqual(s.pendingAsks(), []);
  assert.deepEqual(driver.inputs, []);
});

test("a key that would send asks: Cmd+Enter in a message box", async () => {
  const { s, driver, asked } = asking({}, {});
  (driver as { focusInfo: Driver["focusInfo"] }).focusInfo = async () => ({ tag: "div", editable: true, singleLine: false, inForm: false, action: "Send" });
  const run = s.drive("browser-1", "act", { steps: [{ do: "press", keys: ["Meta+Enter"] }] }, "terminal:t1");
  const ask = await asked();
  assert.equal(ask.kind, "send");
  assert.match(ask.what, /^Press Meta\+Enter/);
  s.answer(ask.id, "deny");
  await run;
  assert.deepEqual(driver.inputs, []);
});

test("the person's own Send on a wire never asks", async () => {
  const { s, driver } = asking({ workdesk: "look" }, { e1: SEND });
  assert.equal(((await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "user")) as { ok: boolean }).ok, true);
  assert.equal(driver.inputs.length, 1);
  assert.deepEqual(s.pendingAsks(), []);
});


// Preview, and approvals for this task / always on this site (shared/browser-permission.ts).

test("the ask shows what will happen: the fields the step sends and the page with where it lands", async () => {
  const send: ClickInfo = { ...SEND, fields: [{ label: "", value: "ada@example.com", kind: "to" }, { label: "Subject", value: "Hello" }, { label: "Message Body", value: "Hi Ada" }] };
  const { s, driver, asked } = asking({}, { e1: send });
  (driver as { screenshot: Driver["screenshot"] }).screenshot = async () => ({ id: "s1", data: "JPEG", mimeType: "image/jpeg", width: 560, height: 350, scale: 0.5 });
  (driver as { pointOf: Driver["pointOf"] }).pointOf = async () => ({ x: 300, y: 100 });
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1");
  const ask = await asked();
  assert.deepEqual(ask.preview?.fields, send.fields);
  assert.deepEqual(ask.preview?.shot, { data: "JPEG", width: 560, height: 350, mark: { x: 150, y: 50 } });
  s.answer(ask.id, "deny");
  await run;
});

test("a page script's ask shows the script", async () => {
  const { s, asked } = asking({}, {});
  const run = s.drive("browser-1", "eval", { script: "document.forms[0].submit()" }, "terminal:t1");
  const ask = await asked();
  assert.deepEqual(ask.preview?.fields, [{ label: "Script", value: "document.forms[0].submit()", kind: "code" }]);
  s.answer(ask.id, "deny");
  await assert.rejects(run);
});

/** Runs a script on a tile whose page has these controls; resolves to the kind it asked about (answered no), or null. */
async function scriptAsk(levels: BrowserActRules, script: string, controls: ClickInfo[] = [], broad = false) {
  const p = page();
  const { s } = service({ pages: { 7: p }, driver: fakeDriver({ scriptTargets: async () => ({ controls, broad }) }), levels, askWaitMs: 2000 });
  let done = false;
  const run = s.drive("browser-1", "eval", { script }, "terminal:t1").then(() => { done = true; }, () => { done = true; });
  while (!done && s.pendingAsks().length === 0) await new Promise((r) => setTimeout(r, 2));
  const [ask] = s.pendingAsks();
  if (ask) s.answer(ask.id, "deny");
  await run;
  assert.equal(p.ran.includes(script), !ask, "it runs only when nothing was asked");
  return ask ? { kind: ask.kind, answers: ask.answers } : null;
}

test("page scripts at Full access don't ask, however often, whether the tile, the workdesk or the site says so", async () => {
  for (const levels of [{ tile: "full" }, { workdesk: "full" }, { siteRules: { "example.com": { level: "full" } } }] as BrowserActRules[]) {
    for (const script of ["document.title", "document.querySelector('#more').click()", "fetch('/api/items')"]) assert.equal(await scriptAsk(levels, script, [PLAIN]), null, script);
  }
});

test("page scripts at Ask for big steps ask once per site when the person says so; Look only and Ask for every step always ask", async () => {
  assert.equal((await scriptAsk({}, "document.title"))?.kind, "script");
  const approvals: BrowserApproval[] = [{ id: "a1", scope: "site", actor: "terminal:t1", host: "example.com", kind: "script", what: "Run a script on the page", at: 1 }];
  assert.equal(await scriptAsk({ approvals }, "document.title"), null);
  assert.ok(await scriptAsk({ workdesk: "every", approvals }, "document.title"));
  assert.ok(await scriptAsk({ workdesk: "look", approvals }, "document.title"));
  assert.ok(await scriptAsk({ tile: "full", agent: "every" }, "document.title"), "the more guarded wins");
});

test("a script that would pay or change a password asks at every level, once only, whatever was approved before", async () => {
  const approvals: BrowserApproval[] = [{ id: "a1", scope: "site", actor: "terminal:t1", host: "example.com", kind: "script", what: "Run a script on the page", at: 1 }];
  for (const workdesk of ["look", "every", "big", "full"] as const) {
    const levels = { workdesk, approvals };
    assert.deepEqual(await scriptAsk(levels, "document.querySelector('#go').click()", [BUY]), { kind: "pay", answers: ["once", "deny"] }, workdesk);
    assert.deepEqual(await scriptAsk(levels, "fetch('/account/change-password', { method: 'POST' })"), { kind: "security", answers: ["once", "deny"] }, workdesk);
  }
});

test("if the page can't be looked at, a script that acts doesn't run", async () => {
  const p = page();
  const { s } = service({ pages: { 7: p }, driver: fakeDriver({ scriptTargets: async () => { throw new Error("gone"); } }), levels: { tile: "full" } });
  await assert.rejects(s.drive("browser-1", "eval", { script: "document.querySelector('#go').click()" }, "terminal:t1"), /gone/);
  assert.deepEqual(p.ran, []);
});

test("Allow for this task: the same agent's next Send on this site goes ahead without asking, and that's recorded", async () => {
  const kept: BrowserApproval[] = [];
  const { s, driver, asked, records } = asking(() => ({ approvals: kept }), { e1: SEND }, 2000, (a) => kept.push(a));
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1");
  const ask = await asked();
  assert.deepEqual(ask.answers, ["once", "task", "site", "deny"]);
  assert.equal(s.answer(ask.id, "task"), true);
  assert.equal(((await run) as { ok: boolean }).ok, true);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].scope, "task");
  assert.equal(kept[0].actor, "terminal:t1");
  assert.equal(kept[0].host, "example.com");
  assert.equal(kept[0].kind, "send");
  assert.ok((kept[0].until ?? 0) > Date.now() + 60 * 60_000, "lasts up to two hours");
  assert.equal(((await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1")) as { ok: boolean }).ok, true);
  assert.deepEqual(s.pendingAsks(), []);
  assert.equal(driver.inputs.length, 2);
  assert.ok(records.some((r) => r.action === "ask" && r.ok === true && r.approval === `task:${kept[0].id}`), "the approval it used is in the record");
  // Another agent still asks (once the first one's hold on the tile is let go).
  s.release("browser-1");
  const other = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t2");
  const second = await asked();
  assert.equal(second.actor, "terminal:t2");
  s.answer(second.id, "deny");
  await other;
});

test("a task approval given mid-batch covers the rest of that batch", async () => {
  const kept: BrowserApproval[] = [];
  const { s, driver, asked } = asking({}, { e1: SEND }, 2000, (a) => kept.push(a));
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }, { do: "click", ref: "e1" }] }, "terminal:t1");
  s.answer((await asked()).id, "task");
  assert.equal(((await run) as { ok: boolean }).ok, true);
  assert.equal(driver.inputs.length, 2);
});

test("Always on this site: any agent on this workdesk, this site and kind; another site or kind still asks", async () => {
  const site: BrowserApproval = { id: "appr-1", scope: "site", actor: "terminal:t1", host: "example.com", kind: "send", what: 'Click "Send"', at: 1 };
  const DEL: ClickInfo = { name: "Delete", role: "button", tag: "button" };
  const { s, p, driver, asked } = asking({ approvals: [site] }, { e1: SEND, e2: DEL });
  assert.equal(((await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t9")) as { ok: boolean }).ok, true);
  assert.equal(driver.inputs.length, 1);
  const del = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e2" }] }, "terminal:t9");
  s.answer((await asked()).id, "deny");
  await del;
  await p.loadURL("https://mail.example.org/");
  const elsewhere = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t9");
  const ask = await asked();
  assert.equal(ask.kind, "send");
  s.answer(ask.id, "deny");
  await elsewhere;
});

test("answering Always on this site hands the window a site approval to keep", async () => {
  const kept: BrowserApproval[] = [];
  const { s, asked } = asking({}, { e1: SEND }, 2000, (a) => kept.push(a));
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1");
  s.answer((await asked()).id, "site");
  await run;
  assert.equal(kept.length, 1);
  assert.equal(kept[0].scope, "site");
  assert.equal(kept[0].until, undefined);
});

test("paying is only ever allowed once: no standing answer is offered or taken, and a saved one isn't used", async () => {
  const forged: BrowserApproval = { id: "appr-x", scope: "site", actor: "terminal:t1", host: "example.com", kind: "pay", what: "Buy", at: 1 };
  const kept: BrowserApproval[] = [];
  const { s, driver, asked } = asking({ workdesk: "full", approvals: [forged] }, { e2: BUY }, 2000, (a) => kept.push(a));
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e2" }] }, "terminal:t1");
  const ask = await asked();
  assert.deepEqual(ask.answers, ["once", "deny"]);
  assert.equal(s.answer(ask.id, "site"), false, "not an answer this ask offers");
  assert.equal(s.answer(ask.id, "task"), false);
  assert.equal(s.pendingAsks().length, 1, "still asking");
  s.answer(ask.id, "deny");
  await run;
  assert.deepEqual(kept, []);
  assert.deepEqual(driver.inputs, []);
});

test("at Look only and Ask for every step, standing approvals don't skip the ask, and only once is offered", async () => {
  const site: BrowserApproval = { id: "appr-1", scope: "site", actor: "terminal:t1", host: "example.com", kind: "send", what: 'Click "Send"', at: 1 };
  const { s, driver, asked } = asking({ workdesk: "every", approvals: [site] }, { e1: SEND });
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1");
  const ask = await asked();
  assert.equal(ask.kind, null);
  assert.deepEqual(ask.answers, ["once", "deny"]);
  s.answer(ask.id, "deny");
  await assert.rejects(run);
  assert.deepEqual(driver.inputs, []);
});


// Site rules and the check that a step matches the agent's task (shared/browser-permission.ts).

const SHARE: ClickInfo = { name: "Share", role: "button", tag: "button" };

test("a site's rule takes the workdesk's place: Full access on the site lets Send through", async () => {
  const { s, driver } = asking({ workdesk: "big", siteRules: { "example.com": { level: "full" } } }, { e1: SEND });
  assert.equal(((await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1")) as { ok: boolean }).ok, true);
  assert.deepEqual(s.pendingAsks(), []);
  assert.equal(driver.inputs.length, 1);
});

test("a bank starts Look only, though the workdesk and the tile are Full access", async () => {
  const { s, p, driver, asked } = asking({ workdesk: "full", tile: "full" }, { e1: PLAIN });
  await p.loadURL("https://online.mybank.com/accounts");
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1");
  const ask = await asked();
  assert.equal(ask.level, "look");
  s.answer(ask.id, "deny");
  await assert.rejects(run);
  assert.deepEqual(driver.inputs, []);
});

test("a site may stop sharing asking under Full access; paying there still asks", async () => {
  const { s, driver, asked } = asking({ workdesk: "full", siteRules: { "example.com": { level: "full", allow: ["share"] } } }, { e1: SHARE, e2: BUY });
  assert.equal(((await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1")) as { ok: boolean }).ok, true);
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e2" }] }, "terminal:t1");
  const ask = await asked();
  assert.equal(ask.kind, "pay");
  s.answer(ask.id, "deny");
  await run;
  assert.equal(driver.inputs.length, 1);
});

test("a step the agent's task goes against asks even at Full access, says why, and no standing yes answers it", async () => {
  const site: BrowserApproval = { id: "appr-1", scope: "site", actor: "terminal:t1", host: "example.com", kind: "send", what: 'Click "Send"', at: 1 };
  const task: TaskWords = { title: "Hand test on the Gmail draft", body: "Use Don't allow only.", leaveAlone: "Never send a real email or submit the GoToGuy form." };
  const { s, driver, asked } = asking({ workdesk: "full", approvals: [site] }, { e1: SEND, e2: PLAIN }, 2000, undefined, (actor) => (actor === "terminal:t1" ? task : null));
  const run = s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e2" }, { do: "click", ref: "e1" }] }, "terminal:t1");
  const ask = await asked();
  assert.equal(ask.kind, "send");
  assert.equal(ask.mismatch, "Never send a real email or submit the GoToGuy form.");
  assert.deepEqual(ask.answers, ["once", "deny"]);
  assert.equal(driver.inputs.length, 1, "the plain click went ahead");
  s.answer(ask.id, "deny");
  await run;
  assert.equal(driver.inputs.length, 1);
  // Another agent, on no task, has the site's yes.
  s.release("browser-1");
  assert.equal(((await s.drive("browser-1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t2")) as { ok: boolean }).ok, true);
});
