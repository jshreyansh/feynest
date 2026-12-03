import test from "node:test";
import assert from "node:assert/strict";
import { routeSelectAll } from "../electron/select-all-shortcut.ts";
import { performContextualSelectAll } from "../src/utils/contextualSelectAll.ts";

function contents(id: number, type = "window", hostId?: number) {
  const calls: string[] = [];
  return {
    id,
    getType: () => type,
    hostWebContents: hostId === undefined ? null : { id: hostId } as Electron.WebContents,
    selectAll: () => { calls.push("native"); },
    send: (channel: string) => { calls.push(channel); },
    calls,
  };
}

test("focused browser bypasses the host DOM that previously swallowed select all", () => {
  // Reproduce the old menu -> host IPC -> renderer path with a focused webview.
  assert.equal(performContextualSelectAll({ tagName: "WEBVIEW" } as unknown as EventTarget,
    () => { throw new Error("must not select a stale terminal"); }), "ignored");
  const host = contents(1);
  const browser = contents(2, "webview", 1);
  assert.equal(routeSelectAll(host, browser), "browser");
  assert.deepEqual(browser.calls, ["native"]);
  assert.deepEqual(host.calls, []);
});

test("host focus preserves contextual input, contenteditable and terminal handling", () => {
  const host = contents(1);
  assert.equal(routeSelectAll(host, host), "host");
  assert.deepEqual(host.calls, ["menu:select-all"]);
});

test("menu activation without focused contents retains the host fallback", () => {
  const host = contents(1);
  assert.equal(routeSelectAll(host, null), "host");
  assert.deepEqual(host.calls, ["menu:select-all"]);
});

test("focus in another window, its guest or devtools never selects this host", () => {
  const host = contents(1);
  for (const other of [contents(3), contents(4, "webview", 3), contents(5, "remote", 1)]) {
    assert.equal(routeSelectAll(host, other), "ignored");
    assert.deepEqual(other.calls, []);
  }
  assert.deepEqual(host.calls, []);
});
