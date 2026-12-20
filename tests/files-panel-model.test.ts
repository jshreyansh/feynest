import test from "node:test";
import assert from "node:assert/strict";
import { childPath, columnPaths, DEFAULT_FILES_PREFERENCES as defaults, kindLabel, navigateHistory, parseFilesPreferences, validEntryName, visibleEntries, type FileEntry, openFolders, withoutDropNoOps } from "../src/files/filesPanelModel";
const file = (name: string, size = 1, mtimeMs = 1, isDirectory = false): FileEntry => ({ name, size, mtimeMs, isDirectory, isSymlink: false });
const entries = [file("z", 0, 1, true), file("file10.ts", 5, 30), file("file2.md", 20, 10), file(".secret", 10, 20)];
test("preferences validate persisted input and tolerate corrupt or old storage", () => {
  for (const raw of [null, "broken", "null", "[]", '{"view":"unknown","sort":"bad","showHidden":1}']) assert.deepEqual(parseFilesPreferences(raw), defaults);
  const p = { view: "columns", sort: "mtimeMs", descending: true, showHidden: true };
  assert.deepEqual(parseFilesPreferences(JSON.stringify(p)), p);
});
test("sorts numerically by name, keeps folders first in both directions, never mutates input", () => {
  assert.deepEqual(visibleEntries(entries, defaults).map(e => e.name), ["z", "file2.md", "file10.ts"]);
  assert.deepEqual(visibleEntries(entries, { ...defaults, descending: true }).map(e => e.name), ["z", "file10.ts", "file2.md"]);
  assert.equal(entries[1].name, "file10.ts");
  assert.deepEqual(visibleEntries(entries, { ...defaults, sort: "size" }).map(e => e.name), ["z", "file10.ts", "file2.md"]);
  assert.deepEqual(visibleEntries(entries, { ...defaults, sort: "mtimeMs", descending: true }).map(e => e.name), ["z", "file10.ts", "file2.md"]);
  assert.equal(visibleEntries(entries, { ...defaults, sort: "kind" })[1].name, "file2.md");
});
test("filters hidden files, case-insensitive search and changes including parent folders", () => {
  assert.equal(visibleEntries(entries, { ...defaults, showHidden: true }).length, 4);
  assert.deepEqual(visibleEntries(entries, defaults, "FILE2").map(e => e.name), ["file2.md"]);
  assert.deepEqual(visibleEntries(entries, defaults, "", new Set(["z/deep/x", "file10.ts"])).map(e => e.name), ["z", "file10.ts"]);
  assert.deepEqual(visibleEntries(entries, defaults, "", new Set(["src/file2.md"]), "src/").map(e => e.name), ["file2.md"]);
  assert.equal(visibleEntries(entries, defaults, "", new Set()).length, 0);
});
test("breadcrumbs and Miller columns stay under the exact root", () => {
  assert.deepEqual(columnPaths("/work/app", "/work/app/src/lib"), ["/work/app", "/work/app/src", "/work/app/src/lib"]);
  for (const path of ["/work/apple", "/work/app/../other", "/elsewhere"]) assert.deepEqual(columnPaths("/work/app", path), ["/work/app"]);
  assert.deepEqual(columnPaths("/", "/src/lib"), ["/", "/src", "/src/lib"]);
  assert.equal(childPath("/", "file"), "/file");
});
test("navigation truncates forward history only on a fresh navigation", () => {
  assert.deepEqual(navigateHistory(["a", "b", "c"], 1, "d"), { history: ["a", "b", "d"], index: 2 });
  assert.deepEqual(navigateHistory(["a", "b", "c"], 1, "b"), { history: ["a", "b", "c"], index: 1 });
});
test("new names cannot escape the chosen directory", () => {
  for (const name of ["", " ", ".", "..", "../file", "a/b", "a\\b", "\0"]) assert.equal(validEntryName(name), false);
  assert.equal(validEntryName("file with spaces.md"), true);
  assert.equal(kindLabel(file("readme.md")), "MD file");
  assert.equal(kindLabel(file("folder", 0, 0, true)), "Folder");
});

test("list view lists and watches only expanded folders still on screen", () => {
  const listings: Record<string, string[]> = { "/r": ["a", "b"], "/r/a": ["deep"] };
  const listed = (parent: string, name: string) => listings[parent]?.includes(name);
  // /r/b/x: its parent /r/b is collapsed. /r/gone: no longer in /r's listing.
  const expanded = ["/r/a", "/r/a/deep", "/r/b/x", "/r/gone", "/elsewhere/a"];
  assert.deepEqual(openFolders("/r", expanded, listed), ["/r/a", "/r/a/deep"]);
  // A parent not listed yet doesn't hide its expanded child.
  assert.deepEqual(openFolders("/r", ["/r/new"], () => undefined), ["/r/new"]);
  assert.deepEqual(openFolders("/r/", ["/r/a"], listed), ["/r/a"]);
});

test("a drop onto where it came from copies nothing", () => {
  assert.deepEqual(withoutDropNoOps(["/r/a.txt"], "/r"), []);
  assert.deepEqual(withoutDropNoOps(["/r/dir"], "/r/dir"), []);
  assert.deepEqual(withoutDropNoOps(["/r/dir"], "/r/dir/sub"), []);
  assert.deepEqual(withoutDropNoOps(["/r/dir", "/r/a.txt", "/other/b.png"], "/r/dir2"), ["/r/dir", "/r/a.txt", "/other/b.png"]);
  assert.deepEqual(withoutDropNoOps(["/a.txt"], "/"), []);
});
