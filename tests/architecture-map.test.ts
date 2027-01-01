import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ArchitectureMaps, pathKindIn, topFoldersOf } from "../electron/architecture-map.ts";
import { MemoryNightlyTidyService } from "../electron/memory-nightly-tidy.ts";
import { MemoryStore } from "../electron/memory-store.ts";
import { MAP_NOTE } from "../shared/architecture-map.ts";
import type { CuratorChoice } from "../shared/curator.ts";

const ANSWER = {
  summary: "A small app.",
  areas: [{ path: "src", what: "The app's code." }, { path: "lib/", what: "Shared helpers." }, { path: "made-up", what: "Nothing." }, { path: "../outside", what: "Elsewhere." }, { path: "/etc", what: "The system." }],
  start: [{ path: "src/main.ts", what: "Starts the app." }, { path: "src/gone.ts", what: "Not there." }],
  how: ["`src/main.ts` calls into `lib`.", "It saves through `src/store.ts`.", "The client/server split is simple."],
};

function setup(t: { after: (fn: () => void) => void }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "map-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "repo");
  const write = (name: string, text = "x") => { fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); fs.writeFileSync(path.join(folder, name), text); };
  for (const f of ["src/main.ts", "lib/a.ts", "docs/readme.md"]) write(f);
  fs.mkdirSync(path.join(root, "outside"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", "-c", "commit.gpgsign=false", ...args], { cwd: folder, stdio: "pipe" });
  const commit = () => { git("add", "-A"); git("commit", "-qm", "x", "--no-verify"); };
  git("init", "-q"); commit();
  const store = new MemoryStore(path.join(root, "memory"));
  const place = { workdeskId: "desk", folder, worktree: null };
  const deps = { file: path.join(root, "tidy.json"), store, places: () => [{ ...place, folder: null }, place] };
  const tidy = new MemoryNightlyTidyService(deps);
  const state = { choice: { runner: "agent", terminal: "t1", cli: "claude" } as CuratorChoice, answer: ANSWER as unknown, prompts: [] as string[] };
  const maps = new ArchitectureMaps({
    choice: () => state.choice,
    tidy,
    runCli: async (spec) => { state.prompts.push(spec.prompt); return { stdout: `Here it is:\n${JSON.stringify(state.answer)}`, exitCode: 0 }; },
  });
  const note = () => store.get("folder", place, MAP_NOTE);
  return { root, folder, write, commit, store, tidy, deps, state, maps, note, make: () => maps.make({ workdeskId: "desk", folder }) };
}

test("only paths that are there reach the map, and every top folder is on it", async (t) => {
  const { make, note, state } = setup(t);
  assert.deepEqual(await make(), { ok: true, made: "written" });
  const body = note()!.body;
  assert.match(body, /- `src\/`: The app's code\./);
  assert.match(body, /- `lib\/`: Shared helpers\./);
  assert.match(body, /- `docs\/`: Not described yet\./);
  assert.match(body, /client\/server split/);
  for (const gone of ["made-up", "outside", "/etc", "gone.ts", "store.ts"]) assert.ok(!body.includes(gone), gone);
  assert.equal(note()!.learnedBy, "curator:claude");
  assert.match(state.prompts[0], /src\/main\.ts/);
});

test("a link out of the folder isn't part of it", (t) => {
  const { folder, root } = setup(t);
  fs.symlinkSync(path.join(root, "outside"), path.join(folder, "link"));
  assert.equal(pathKindIn(folder)("link"), null);
  assert.equal(pathKindIn(folder)("src"), "folder");
});

test("undoing the first map puts the note away; mapping again brings a new one", async (t) => {
  const { make, note, tidy, deps } = setup(t);
  await make();
  const [diff] = tidy.status("desk").diffs;
  assert.equal(diff.kind, "architecture_map");
  assert.equal(diff.status, "kept");
  const reloaded = new MemoryNightlyTidyService(deps);
  reloaded.load();
  assert.deepEqual(reloaded.resolve(diff.id, "undo"), { ok: true });
  assert.equal(note()!.status, "archived");
  tidy.load();
  assert.deepEqual(await make(), { ok: true, made: "written" });
  assert.equal(note()!.status, "active");
});

test("a later map waits to be kept, and undoing it brings the old one back", async (t) => {
  const { make, note, tidy, state } = setup(t);
  await make();
  const first = note()!.body;
  assert.deepEqual(await make(), { ok: true, made: "same" });
  state.answer = { ...ANSWER, summary: "A better summary." };
  assert.deepEqual(await make(), { ok: true, made: "proposed" });
  assert.equal(note()!.body, first);
  const diff = tidy.status().diffs.find((d) => d.status === "pending")!;
  assert.deepEqual(tidy.resolve(diff.id, "keep"), { ok: true });
  assert.match(note()!.body, /A better summary/);
  assert.deepEqual(tidy.resolve(diff.id, "undo"), { ok: true });
  assert.equal(note()!.body, first);
});

test("undo never throws away an edit made since, for a map or a merge", async (t) => {
  const { make, note, tidy, store } = setup(t);
  await make();
  const first = tidy.status().diffs[0];
  store.actOnNote(note()!.filePath!, { body: "My own map." });
  assert.equal(tidy.resolve(first.id, "undo").ok, false);
  assert.equal(note()!.body, "My own map.");
  assert.equal(note()!.status, "active");

  const desk = { workdeskId: "desk", folder: null, worktree: null };
  const write = (name: string, body: string, at: string) => store.write("workdesk", desk, { name, kind: "fact", description: "Keep build guidance", body, author: "you" }, at);
  const old = write("old", "Build carefully.\nUnique old line.", "2026-01-01T00:00:00Z");
  const kept = write("new", "Build carefully.\nUnique new line.", "2026-02-01T00:00:00Z");
  const merge = tidy.runNow().diffs.find((d) => d.kind === "merge_duplicates")!;
  assert.deepEqual(tidy.resolve(merge.id, "keep"), { ok: true });
  store.actOnNote(kept.filePath!, { body: "Rewritten by me." });
  assert.equal(tidy.resolve(merge.id, "undo").ok, false);
  assert.equal(store.noteAt(kept.filePath!)!.body, "Rewritten by me.");
  assert.equal(store.noteAt(old.filePath!)!.status, "archived");
});

test("the nightly tidy proposes an update only when the top folders changed, and a dismissed one stays away", async (t) => {
  const { make, note, tidy, folder, write, commit } = setup(t);
  await make();
  const before = note()!.body;
  assert.equal(tidy.runNow().created, 0);
  write("src/deeper/thing.ts"); commit();
  assert.equal(tidy.runNow().created, 0);
  write("server/index.ts"); fs.rmSync(path.join(folder, "lib"), { recursive: true }); commit();
  assert.deepEqual(topFoldersOf(folder), ["docs", "server", "src"]);
  const { diffs } = tidy.runNow();
  assert.equal(diffs.length, 1);
  assert.equal(note()!.body, before);
  assert.match(diffs[0].after, /- `server\/`: New since this map was made/);
  assert.ok(!diffs[0].after.includes("- `lib/`"));
  assert.match(diffs[0].why, /New: server\. Gone: lib\./);
  assert.equal(tidy.runNow().created, 0);
  assert.deepEqual(tidy.resolve(diffs[0].id, "undo"), { ok: true });
  assert.equal(tidy.runNow().created, 0);
});

test("a folder that can't be read doesn't lose its map", async (t) => {
  const { make, tidy, folder } = setup(t);
  await make();
  fs.renameSync(folder, `${folder}-moved`);
  assert.equal(tidy.runNow().created, 0);
});

test("no curator, one that can't be read-only, and a useless answer each say so and write nothing", async (t) => {
  const { make, note, state } = setup(t);
  state.choice = { runner: "none" };
  assert.deepEqual(await make(), { ok: false, reason: "no_curator" });
  state.choice = { runner: "agent", terminal: "t1", cli: "opencode" };
  assert.deepEqual(await make(), { ok: false, reason: "not_read_only", error: "OpenCode" });
  assert.equal(state.prompts.length, 0);
  state.choice = { runner: "agent", terminal: "t1", cli: "codex" };
  state.answer = { areas: [{ path: "nope", what: "x" }] };
  const result = await make();
  assert.ok(!result.ok && result.reason === "failed");
  assert.equal(note(), null);
});
