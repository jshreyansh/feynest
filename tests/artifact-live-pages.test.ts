import assert from "node:assert/strict";
import { test } from "node:test";
import { ARTIFACT_SOFT_LIVE_LIMIT, USED_PAGE_KEEP_MS, pagesToUnload, type LivePage } from "../src/artifacts/livePages";

const NOW = 10_000_000;
const page = (over: Partial<LivePage> = {}): LivePage => ({ live: true, wanted: false, seenAt: 0, used: false, audible: () => false, ...over });
const set = (list: LivePage[]) => new Map(list.map((p, i) => [`p${i}`, p]));

test("nothing unloads up to the limit", () => {
  assert.deepEqual(pagesToUnload(set(Array.from({ length: ARTIFACT_SOFT_LIVE_LIMIT }, () => page())), NOW), []);
});

test("past the limit, the pages longest out of view go first", () => {
  assert.deepEqual(pagesToUnload(set([page({ seenAt: 3 }), page({ seenAt: 1 }), page({ seenAt: 2 })]), NOW, 1), ["p1", "p2"]);
});

test("pages in view stay, however many there are", () => {
  assert.deepEqual(pagesToUnload(set([page({ wanted: true }), page({ wanted: true }), page({ wanted: true })]), NOW, 1), []);
});

test("a page playing sound or used lately stays; one used long ago goes", () => {
  const pages = set([
    page({ audible: () => true }),
    page({ used: true, seenAt: NOW - USED_PAGE_KEEP_MS + 1 }),
    page({ used: true, seenAt: NOW - USED_PAGE_KEEP_MS }),
  ]);
  assert.deepEqual(pagesToUnload(pages, NOW, 0), ["p2"]);
});

test("pages that aren't loaded don't count", () => {
  assert.deepEqual(pagesToUnload(set([page({ live: false }), page()]), NOW, 1), []);
});
