import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizePinnedFolders,
  orderFoldersByPin,
  togglePinnedFolder,
} from "../src/toolbar/folderPinModel";

test("normalizePinnedFolders keeps valid non-empty strings deduplicated in order", () => {
  assert.deepEqual(
    normalizePinnedFolders(["/repo/b", "", "  ", "/repo/a", "/repo/b", 42, null]),
    ["/repo/b", "/repo/a"],
  );
  assert.deepEqual(normalizePinnedFolders("not-an-array"), []);
});

test("togglePinnedFolder appends on pin and removes on unpin", () => {
  assert.deepEqual(togglePinnedFolder([], "/repo/a"), ["/repo/a"]);
  assert.deepEqual(togglePinnedFolder(["/repo/a"], "/repo/b"), ["/repo/a", "/repo/b"]);
  assert.deepEqual(togglePinnedFolder(["/repo/a", "/repo/b"], "/repo/a"), ["/repo/b"]);
});

test("orderFoldersByPin lifts pinned folders in pin order and preserves unpinned order", () => {
  const folders = [
    { name: "alpha", path: "/a" },
    { name: "beta", path: "/b" },
    { name: "gamma", path: "/c" },
    { name: "delta", path: "/d" },
  ];
  assert.deepEqual(
    orderFoldersByPin(folders, ["/d", "/b"]).map((f) => f.name),
    ["delta", "beta", "alpha", "gamma"],
  );
  assert.deepEqual(
    orderFoldersByPin(folders, []).map((f) => f.name),
    ["alpha", "beta", "gamma", "delta"],
  );
});
