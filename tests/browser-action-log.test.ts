import test from "node:test";
import assert from "node:assert/strict";
import {
  BrowserActionLog,
  MAX_ENTRIES_PER_TILE,
  MAX_PICTURED_PER_TILE,
  MAX_TILES,
  actionLine,
} from "../shared/browser-action-log";
import { BrowserActionRecorder, within, type PictureSource } from "../electron/browser-action-log";
import { BrowserService, type BrowserTileContext, type Driver, type GuestPage } from "../electron/browser-service";
import { managedBrowserBinding } from "../shared/browser-controller";
import { PageEvents } from "../electron/browser-page-events";

const pic = (n: number) => ({ data: "x".repeat(n), width: 480, height: 300 });

test("a tile keeps its latest entries, and pictures only on the newest", () => {
  const log = new BrowserActionLog();
  const ids: string[] = [];
  for (let i = 0; i < MAX_ENTRIES_PER_TILE + 5; i++) {
    const e = log.add({ cardId: "b1", actor: "terminal:t1", kind: "change", action: "click", what: [`click ${i}`] });
    log.picture(e.id, "before", pic(10));
    log.picture(e.id, "after", pic(10));
    ids.push(e.id);
  }
  const list = log.list("b1");
  assert.equal(list.length, MAX_ENTRIES_PER_TILE);
  assert.equal(list[0].what[0], `click ${MAX_ENTRIES_PER_TILE + 4}`, "newest first");
  assert.equal(list.filter((e) => e.pictures.before && e.pictures.after).length, MAX_PICTURED_PER_TILE);
  assert.ok(list[list.length - 1].picturesDropped, "the oldest lost theirs");
  assert.equal(log.size, MAX_PICTURED_PER_TILE * 20);
  assert.equal(log.pictureOf("b1", ids[0], "before"), null, "an entry no longer kept has no picture");
  assert.equal(log.pictureOf("b1", ids[ids.length - 1], "after")?.data.length, 10);
});

test("the tile changed longest ago is forgotten first, and clear forgets a tile", () => {
  const log = new BrowserActionLog();
  for (let i = 0; i <= MAX_TILES; i++) {
    const e = log.add({ cardId: `b${i}`, actor: "terminal:t1", kind: "change", action: "navigate", what: ["go"] });
    log.picture(e.id, "before", pic(5));
  }
  assert.equal(log.list("b0").length, 0);
  assert.equal(log.list(`b${MAX_TILES}`).length, 1);
  assert.equal(log.size, MAX_TILES * 5);
  log.clear(`b${MAX_TILES}`);
  assert.equal(log.list(`b${MAX_TILES}`).length, 0);
  assert.equal(log.size, (MAX_TILES - 1) * 5);
});

test("long lines are cut, and a change is named as the person reads it", () => {
  const log = new BrowserActionLog();
  const e = log.add({ cardId: "b1", actor: "terminal:t1", kind: "change", action: "act", what: ["y".repeat(500)] });
  assert.ok(e.what[0].length <= 160);
  assert.equal(actionLine("navigate", { url: "https://x.test/" }), "go to https://x.test/");
  assert.equal(actionLine("act", { steps: [{}, {}] }), "2 steps");
  assert.equal(actionLine("dialog", { accept: false }), "dismiss the page's dialog");
});

test("within gives up on a slow or failing promise without throwing", async () => {
  assert.equal(await within(new Promise(() => {}), 20), undefined);
  assert.equal(await within(Promise.reject(new Error("no")), 20), undefined);
  assert.equal(await within(Promise.resolve(3), 20), 3);
});

function source(over: Partial<PictureSource> = {}): PictureSource & { shots: number } {
  const s = {
    shots: 0,
    drawable: async () => true,
    screenshot: async (o: { remember?: boolean }) => {
      assert.equal(o.remember, false, "the record's pictures never take the agent's screenshot ids");
      s.shots += 1;
      return { data: `pic${s.shots}`, width: 480, height: 300 };
    },
    ...over,
  };
  return s;
}

test("the recorder takes a picture before and after, and skips them on a page that isn't drawn", async () => {
  const r = new BrowserActionRecorder({ settleMs: 1, pictureMs: 50 });
  const src = source();
  const id = r.start("b1", "terminal:t1", "click", ["click Save"], "https://a.test/");
  await r.before(id, "b1", src, true);
  r.end(id, "b1", { ok: true, urlAfter: "https://a.test/saved" }, src, { drawn: false, settle: true });
  await r.settled("b1");
  const [e] = r.log.list("b1");
  assert.deepEqual([e.state, e.urlBefore, e.urlAfter, e.pictures], ["done", "https://a.test/", "https://a.test/saved", { before: true, after: true }]);
  assert.equal(r.log.pictureOf("b1", e.id, "before")?.data, "pic1");
  assert.equal(r.log.pictureOf("b1", e.id, "after")?.data, "pic2");

  const hidden = source({ drawable: async () => false });
  const id2 = r.start("b1", "terminal:t1", "navigate", ["go to x"]);
  await r.before(id2, "b1", hidden, false);
  r.end(id2, "b1", { ok: false, error: "nope", reason: "not_allowed" }, hidden, { drawn: false, settle: false });
  await r.settled("b1");
  const e2 = r.log.list("b1")[0];
  assert.deepEqual([e2.state, e2.reason, e2.pictures, hidden.shots], ["failed", "not_allowed", { before: false, after: false }, 0]);
});

test("a picture that hangs is given up on quickly, and the entry goes without", async () => {
  const r = new BrowserActionRecorder({ settleMs: 1, pictureMs: 30 });
  const stuck = source({ screenshot: () => new Promise(() => {}) });
  const id = r.start("b1", "terminal:t1", "act", ["1 step"]);
  const t0 = Date.now();
  await r.before(id, "b1", stuck, true);
  assert.ok(Date.now() - t0 < 500);
  assert.equal(r.log.list("b1")[0].pictures.before, false);
});

test("the next change on a tile waits for the last one's picture after", async () => {
  const order: string[] = [];
  const r = new BrowserActionRecorder({ settleMs: 30, pictureMs: 200 });
  const src = source({ screenshot: async () => { order.push("shot"); return { data: "p", width: 1, height: 1 }; } });
  const a = r.start("b1", "terminal:t1", "click", ["a"]);
  r.end(a, "b1", { ok: true }, src, { drawn: true, settle: true });
  const b = r.start("b1", "terminal:t1", "click", ["b"]);
  await r.before(b, "b1", src, true);
  order.push("b began");
  assert.deepEqual(order, ["shot", "shot", "b began"]);
});

// The service: entries come from drive() and from the person's answers.
const HOST = { id: "host" };
function page(): GuestPage {
  let url = "https://feynest.test/";
  return {
    id: 7,
    isDestroyed: () => false,
    getType: () => "webview",
    hostWebContents: HOST,
    loadURL: async (u: string) => { url = u; },
    getURL: () => url,
    getTitle: () => "Example",
    executeJavaScript: async () => true,
    navigationHistory: { goBack() {}, goForward() {} },
    reload() {},
  };
}
function driver(over: Partial<Driver> = {}): Driver {
  let shots = 0;
  return {
    checkpoint: null,
    isOwnInput: () => false,
    focusIsPassword: async () => false,
    dialog: null,
    snapshot: async () => ({ url: "https://feynest.test/", title: "Example", text: "", lines: [], truncated: false }),
    find: async () => [],
    screenshot: async () => ({ id: "", data: `shot${++shots}`, mimeType: "image/jpeg", width: 480, height: 300, scale: 1 }),
    readText: async () => ({ url: "", title: "", text: "", page: 1, pages: 1 }),
    waitFor: async () => "ok",
    handleDialog: async () => "ok",
    pointOf: async () => ({ x: 1, y: 1 }),
    pointFromShot: (_id: string, x: number, y: number) => ({ x, y }),
    mouse: async () => {},
    hover: async () => {},
    drag: async () => {},
    wheel: async () => {},
    press: async () => {},
    typeKeys: async () => {},
    insertText: async () => {},
    viewportCenter: async () => ({ x: 0, y: 0 }),
    drawable: async () => true,
    refIsPassword: async (r: string) => r === "e9",
    refIsEditable: async () => true,
    describe: async (r: string) => `button "${r}"`,
    clearField: async () => {},
    selectOptions: async () => [],
    isChecked: async () => false,
    setFiles: async () => {},
    clickInfoOf: async () => null,
    clickInfoAt: async () => null,
    focusInfo: async () => null,
    ...over,
  } as Driver;
}
function service(levels = {}) {
  const changed: string[] = [];
  const s = new BrowserService({
    context: async () => ({ exists: true, binding: managedBrowserBinding("p1"), webContentsId: 7, permission: { allowed: true } }) as BrowserTileContext,
    pageById: () => p,
    hostWebContents: () => HOST,
    connected: async () => ({ ok: true }),
    record: () => {},
    makeDriver: () => d,
    levels: async () => levels,
    askWaitMs: 5_000,
    actionsChanged: (e) => void changed.push(`${e.action}:${e.state}`),
    events: new PageEvents(),
  });
  const p = page();
  const d = driver();
  return { s, changed };
}

test("an agent's changes on a tile are in its record with the steps named and pictures before and after; reads aren't", async () => {
  const { s, changed } = service();
  await s.drive("b1", "act", { steps: [{ do: "click", ref: "e1" }] }, "terminal:t1");
  await s.drive("b1", "navigate", { url: "https://feynest.test/next" }, "terminal:t1");
  await s.drive("b1", "read", {}, "terminal:t1");
  await s.drive("b1", "navigate", { url: "https://feynest.test/mine" }, "user");
  await s.actions.settled("b1");
  const list = s.actions.log.list("b1");
  assert.deepEqual(list.map((e) => [e.action, e.state, e.what[0]]), [
    ["navigate", "done", "go to https://feynest.test/next"],
    ["act", "done", 'click button "e1"'],
  ]);
  assert.deepEqual(list.map((e) => e.pictures), [{ before: true, after: true }, { before: true, after: true }]);
  assert.equal(list[0].urlAfter, "https://feynest.test/next");
  assert.ok(changed.includes("act:running") && changed.includes("act:done"));
});

test("a refused step is in the record as failed, with its reason", async () => {
  const { s } = service();
  const r = (await s.drive("b1", "act", { steps: [{ do: "fill", ref: "e9", text: "secret" }] }, "terminal:t1")) as { ok: boolean };
  assert.equal(r.ok, false, "the hard refusal still holds");
  await s.actions.settled("b1");
  const [e] = s.actions.log.list("b1");
  assert.deepEqual([e.action, e.state, e.reason], ["act", "failed", "password"]);
  assert.equal(e.what[0], 'fill button "e9" with "secret"');
});

test("the person's answer to an ask is in the tile's record, and the step after it too", async () => {
  const { s } = service({ workdesk: "look" });
  const going = s.drive("b1", "act", { steps: [{ do: "click", ref: "e5" }] }, "terminal:t1");
  for (let i = 0; i < 50 && !s.pendingAsks().length; i++) await new Promise((r) => setTimeout(r, 10));
  const [ask] = s.pendingAsks();
  assert.ok(ask, "it asked");
  s.answer(ask.id, "deny");
  // At Look only the batch is asked about as a whole, before any step: the call is refused.
  await assert.rejects(going, /didn't allow/);
  await s.actions.settled("b1");
  const list = s.actions.log.list("b1");
  const askEntry = list.find((e) => e.kind === "ask");
  const change = list.find((e) => e.kind === "change");
  assert.deepEqual([askEntry?.answer, askEntry?.state, change?.state, change?.reason], ["deny", "failed", "failed", "not_allowed"]);
});
