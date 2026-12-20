import test from "node:test";
import assert from "node:assert/strict";
import { folderToolId, parseFolderToolId } from "../src/actions/folderTools";

test("a folder view's id carries its kind, folder and the file to open first", () => {
  assert.equal(folderToolId({ kind: "changes", path: "/code/feynest" }), "changes:/code/feynest");
  assert.equal(folderToolId({ kind: "changes", path: "/code/feynest", focus: "src/a.ts" }), "changes:/code/feynest#src/a.ts");
  assert.deepEqual(parseFolderToolId("changes:/code/feynest#src/a.ts"), { kind: "changes", path: "/code/feynest", focus: "src/a.ts" });
  assert.deepEqual(parseFolderToolId("history:/code/feynest"), { kind: "history", path: "/code/feynest" });
  assert.deepEqual(parseFolderToolId("files:/code/feynest"), { kind: "files", path: "/code/feynest" });
  assert.deepEqual(parseFolderToolId("memory:/code/feynest"), { kind: "memory", path: "/code/feynest" });
});

test("ids that aren't a folder view read as nothing", () => {
  assert.equal(parseFolderToolId("unknown:/code/feynest"), null);
  assert.equal(parseFolderToolId("changes:"), null);
  assert.deepEqual(parseFolderToolId(folderToolId({kind: "files", path: "/code/app#test"})), {kind: "files", path: "/code/app#test"});
  assert.equal(parseFolderToolId("nonsense"), null);
});
