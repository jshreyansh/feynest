import test from "node:test";
import assert from "node:assert/strict";
import { fitsTaskFolder, folderKey, notAFolderHere, pickFolder, within } from "../shared/workdesk-folders.ts";

const folders = [
  { projectId: "p1", worktreeId: "main", path: "/Users/me/feynest" },
  { projectId: "p1", worktreeId: "t3", path: "/Users/me/feynest-t3" },
  { projectId: "p1", worktreeId: "wb", path: "/Users/me/feynest/.worktrees/wb-1" },
];

test("a folder path is compared whole: absolute, no trailing slash, no dot segments", () => {
  assert.equal(folderKey("/a/b/"), "/a/b");
  assert.equal(folderKey("/a/./b/../c"), "/a/c");
  assert.equal(folderKey("/"), "/");
  for (const bad of ["", "a/b", "~/x", "/a\0b", 3, null, "/x".repeat(3000)]) assert.equal(folderKey(bad), null, String(bad).slice(0, 20));
});

test("within: the same folder or inside it, never a sibling that shares a prefix", () => {
  assert.equal(within("/Users/me/feynest", "/Users/me/feynest/"), true);
  assert.equal(within("/Users/me/feynest/src", "/Users/me/feynest"), true);
  assert.equal(within("/Users/me/feynest-t3", "/Users/me/feynest"), false);
  assert.equal(within("/Users/me/feynest/../feynest-t3", "/Users/me/feynest"), false);
});

test("a worker opens only in one of the workdesk's folders, the deepest that holds the path", () => {
  assert.equal(pickFolder(folders, "/Users/me/feynest-t3")?.worktreeId, "t3");
  assert.equal(pickFolder(folders, "/Users/me/feynest-t3/")?.worktreeId, "t3");
  assert.equal(pickFolder(folders, "/Users/me/feynest/src")?.worktreeId, "main");
  assert.equal(pickFolder(folders, "/Users/me/feynest/.worktrees/wb-1/src")?.worktreeId, "wb");
  assert.equal(pickFolder(folders, "/Users/me/elsewhere"), null);
  assert.equal(pickFolder(folders, "/Users/me/feynest/../../../etc"), null);
  assert.equal(pickFolder(folders, "relative/path"), null);
  assert.match(notAFolderHere("/Users/me/elsewhere", folders), /\/Users\/me\/elsewhere isn't a folder this workdesk has[\s\S]*\/Users\/me\/feynest, \/Users\/me\/feynest-t3/);
  assert.match(notAFolderHere("/x", []), /It has no folders/);
});

test("a terminal fits a task's folder when it is that folder or holds it", () => {
  assert.equal(fitsTaskFolder(null, "/anything"), true);
  assert.equal(fitsTaskFolder("/Users/me/feynest-t3", "/Users/me/feynest"), false);
  assert.equal(fitsTaskFolder("/Users/me/feynest-t3", "/Users/me/feynest-t3/"), true);
  assert.equal(fitsTaskFolder("/Users/me/feynest/src", "/Users/me/feynest"), true);
  assert.equal(fitsTaskFolder("/Users/me/feynest", null), false);
});
