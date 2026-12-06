import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrateFromTacit, moveRenamedFolder } from "../electron/rename-migration.ts";

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-rename-"));
  const home = path.join(root, "home");
  const appData = path.join(home, "Library", "Application Support");
  fs.mkdirSync(appData, { recursive: true });
  return { root, home, appData };
}

test("moves ~/.tacit and the app data folder to Feynest's names and links the old paths", () => {
  const { home, appData } = sandbox();
  fs.mkdirSync(path.join(home, ".tacit", "memory"), { recursive: true });
  fs.writeFileSync(path.join(home, ".tacit", "state.json"), "{\"workdesks\":1}");
  fs.writeFileSync(path.join(home, ".tacit", "memory", "note.md"), "kept");
  fs.mkdirSync(path.join(appData, "tacit"));
  fs.writeFileSync(path.join(appData, "tacit", "Preferences"), "prefs");

  assert.equal(migrateFromTacit(false, appData, home), "done");

  assert.equal(fs.readFileSync(path.join(home, ".feynest", "state.json"), "utf8"), "{\"workdesks\":1}");
  assert.equal(fs.readFileSync(path.join(home, ".feynest", "memory", "note.md"), "utf8"), "kept");
  assert.equal(fs.readFileSync(path.join(appData, "feynest", "Preferences"), "utf8"), "prefs");
  assert.ok(fs.lstatSync(path.join(home, ".tacit")).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(home, ".tacit", "state.json"), "utf8"), "{\"workdesks\":1}");
});

test("runs once: a second launch leaves things alone", () => {
  const { home, appData } = sandbox();
  fs.mkdirSync(path.join(home, ".tacit"));
  fs.writeFileSync(path.join(home, ".tacit", "a"), "1");
  migrateFromTacit(false, appData, home);
  fs.writeFileSync(path.join(home, ".feynest", "a"), "2");
  migrateFromTacit(false, appData, home);
  assert.equal(fs.readFileSync(path.join(home, ".feynest", "a"), "utf8"), "2");
});

test("merges into a folder something already started, keeping the old data where both have a file", () => {
  const { home } = sandbox();
  const from = path.join(home, ".tacit");
  const to = path.join(home, ".feynest");
  fs.mkdirSync(path.join(from, "tasks"), { recursive: true });
  fs.writeFileSync(path.join(from, "device-id"), "old-id");
  fs.writeFileSync(path.join(from, "tasks", "t1.json"), "task");
  fs.mkdirSync(path.join(to, "tasks"), { recursive: true });
  fs.writeFileSync(path.join(to, "device-id"), "fresh-id");
  fs.writeFileSync(path.join(to, "tasks", "new.json"), "new");

  assert.equal(moveRenamedFolder({ from, to }), "moved");
  assert.equal(fs.readFileSync(path.join(to, "device-id"), "utf8"), "old-id");
  assert.equal(fs.readFileSync(path.join(to, "tasks", "t1.json"), "utf8"), "task");
  assert.equal(fs.readFileSync(path.join(to, "tasks", "new.json"), "utf8"), "new");
  assert.ok(fs.lstatSync(from).isSymbolicLink());
});

test("does nothing while Tacit is still running", () => {
  const { home, appData } = sandbox();
  fs.mkdirSync(path.join(home, ".tacit"));
  // The old app's port file names a live process (the test runner's parent).
  fs.writeFileSync(path.join(home, ".tacit", "port"), `1234\n${process.ppid}\ntoken`);
  assert.equal(migrateFromTacit(false, appData, home), "blocked");
  assert.ok(!fs.existsSync(path.join(home, ".feynest")));
  assert.ok(!fs.lstatSync(path.join(home, ".tacit")).isSymbolicLink());
});

test("a stale port file from a Tacit that has quit does not block", () => {
  const { home, appData } = sandbox();
  fs.mkdirSync(path.join(home, ".tacit"));
  fs.writeFileSync(path.join(home, ".tacit", "port"), "1234\n999999\ntoken");
  assert.equal(migrateFromTacit(false, appData, home), "done");
  assert.ok(fs.existsSync(path.join(home, ".feynest", "port")));
});

test("a development build moves only the -dev folders", () => {
  const { home, appData } = sandbox();
  fs.mkdirSync(path.join(home, ".tacit"));
  fs.mkdirSync(path.join(home, ".tacit-dev"));
  migrateFromTacit(true, appData, home);
  assert.ok(fs.existsSync(path.join(home, ".feynest-dev")));
  assert.ok(!fs.existsSync(path.join(home, ".feynest")));
  assert.ok(!fs.lstatSync(path.join(home, ".tacit")).isSymbolicLink());
});
