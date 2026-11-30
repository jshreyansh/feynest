import test from "node:test";
import assert from "node:assert/strict";
import { fitsTaskFolder, folderKey, notAFolderHere, pickFolder, within } from "../shared/workdesk-folders.ts";

const folders = [
  { projectId: "p1", worktreeId: "main", path: "/Users/me/tacit" },
  { projectId: "p1", worktreeId: "t3", path: "/Users/me/tacit-t3" },
  { projectId: "p1", worktreeId: "wb", path: "/Users/me/tacit/.worktrees/wb-1" },
];

test("a folder path is compared whole: absolute, no trailing slash, no dot segments", () => {
  assert.equal(folderKey("/a/b/"), "/a/b");
  assert.equal(folderKey("/a/./b/../c"), "/a/c");
  assert.equal(folderKey("/"), "/");
  for (const bad of ["", "a/b", "~/x", "/a\0b", 3, null, "/x".repeat(3000)]) assert.equal(folderKey(bad), null, String(bad).slice(0, 20));
});

test("within: the same folder or inside it, never a sibling that shares a prefix", () => {
  assert.equal(within("/Users/me/tacit", "/Users/me/tacit/"), true);
  assert.equal(within("/Users/me/tacit/src", "/Users/me/tacit"), true);
  assert.equal(within("/Users/me/tacit-t3", "/Users/me/tacit"), false);
  assert.equal(within("/Users/me/tacit/../tacit-t3", "/Users/me/tacit"), false);
});

test("a worker opens only in one of the workdesk's folders, the deepest that holds the path", () => {
  assert.equal(pickFolder(folders, "/Users/me/tacit-t3")?.worktreeId, "t3");
  assert.equal(pickFolder(folders, "/Users/me/tacit-t3/")?.worktreeId, "t3");
  assert.equal(pickFolder(folders, "/Users/me/tacit/src")?.worktreeId, "main");
  assert.equal(pickFolder(folders, "/Users/me/tacit/.worktrees/wb-1/src")?.worktreeId, "wb");
  assert.equal(pickFolder(folders, "/Users/me/elsewhere"), null);
  assert.equal(pickFolder(folders, "/Users/me/tacit/../../../etc"), null);
  assert.equal(pickFolder(folders, "relative/path"), null);
  assert.match(notAFolderHere("/Users/me/elsewhere", folders), /\/Users\/me\/elsewhere isn't a folder this workdesk has[\s\S]*\/Users\/me\/tacit, \/Users\/me\/tacit-t3/);
  assert.match(notAFolderHere("/x", []), /It has no folders/);
});

test("a terminal fits a task's folder when it is that folder or holds it", () => {
  assert.equal(fitsTaskFolder(null, "/anything"), true);
  assert.equal(fitsTaskFolder("/Users/me/tacit-t3", "/Users/me/tacit"), false);
  assert.equal(fitsTaskFolder("/Users/me/tacit-t3", "/Users/me/tacit-t3/"), true);
  assert.equal(fitsTaskFolder("/Users/me/tacit/src", "/Users/me/tacit"), true);
  assert.equal(fitsTaskFolder("/Users/me/tacit", null), false);
});
