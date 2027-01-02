import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

registerHooks({ resolve: (specifier, context, next) => /\.(png|svg|css|webp|jpg)$/.test(specifier)
  ? { url: 'data:text/javascript,export default "x"', shortCircuit: true } : next(specifier, context) });
const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true });
const { usePastSessions } = await import("../src/toolbar/usePastSessions");
type Page = { entries: Array<{ sessionId: string }>; total: number };
const requests: Array<{ dirs: string[]; offset: number; limit: number; resolve: (page: Page) => void }> = [];
let changed: (payload: { projectDirs: string[] }) => void = () => {};
Object.assign(dom.window, { feynest: {
  search: { listSessionsPage: (dirs: string[], { offset, limit }: { offset: number; limit: number }) => new Promise<Page>(resolve => requests.push({ dirs, offset, limit, resolve })) },
  sessions: { onHistoryChanged: (cb: (payload: { projectDirs: string[] }) => void) => { changed = cb; return () => {}; } },
} });
let value: ReturnType<typeof usePastSessions>;
function Probe({ dirs }: { dirs: string[] }) { value = usePastSessions(dirs); return null; }
const root = createRoot(document.getElementById("root")!);
const render = (dir: string) => act(async () => root.render(createElement(Probe, { dirs: [dir] })));
const resolve = (i: number, ids: string[], total: number) => act(async () => requests[i].resolve({ entries: ids.map(sessionId => ({ sessionId })), total }));

test("history pagination rejects stale requests, locks synchronously, and refreshes its prefix without offset drift", async () => {
  try {
    await render("/a");
    await resolve(0, ["a"], 6);
    await act(async () => { value.loadMore(); value.loadMore(); });
    assert.equal(requests.length, 2, "double clicks share the in-flight page");
    await render("/b");
    assert.equal(value.entries.length, 0, "old workdesk rows clear while loading");
    await resolve(2, ["b"], 6);
    await act(async () => value.loadMore());
    await resolve(1, ["stale-a"], 6);
    assert.equal(value.loadingMore, true, "old finally cannot unlock the new request");
    assert.deepEqual(value.entries.map(e => e.sessionId), ["b"]);
    await resolve(3, ["new-b", "b", "c"], 6);
    assert.deepEqual(value.entries.map(e => e.sessionId), ["new-b", "b", "c"]);
    assert.equal(value.remaining, 3, "remaining updates after the fetched prefix grows");
    await act(async () => value.loadMore());
    assert.equal(requests[4].offset, 0);
    assert.equal(requests[4].limit, 103, "new entries cannot shift the next request past an unseen row");
    // Refresh the index while a page is still loading.
    await act(async () => { changed({ projectDirs: ["/b"] }); await new Promise(r => setTimeout(r, 170)); });
    await resolve(5, ["fresh-b"], 1);
    await resolve(4, ["stale-b"], 6);
    assert.deepEqual(value.entries.map(e => e.sessionId), ["fresh-b"]);
    assert.equal(value.remaining, 0);
    await render("/c");
    await resolve(6, ["c"], 3);
    await act(async () => value.loadMore());
    await resolve(7, ["c", "c2", "c3"], 3);
    assert.equal(value.remaining, 0, "every valid earlier row is reachable");
    await render("/many");
    const many = Array.from({ length: 350 }, (_, i) => `s${i}`);
    await resolve(8, many.slice(0, 250), 350);
    await act(async () => value.loadMore());
    assert.equal(requests[9].limit, 350);
    await resolve(9, many, 350);
    await act(async () => { changed({ projectDirs: ["/many"] }); await new Promise(r => setTimeout(r, 170)); });
    assert.equal(requests[10].limit, 350, "activity refresh preserves the number of loaded rows");
    await resolve(10, many, 350);
    assert.equal(value.entries.length, 350);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});
