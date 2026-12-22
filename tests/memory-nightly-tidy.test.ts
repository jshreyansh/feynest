import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryStore } from "../electron/memory-store";
import { MemoryNightlyTidyService } from "../electron/memory-nightly-tidy";
function fixture(t: Parameters<Parameters<typeof test>[1]>[0]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tidy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new MemoryStore(path.join(root, "memory"));
  const place = { workdeskId: "desk", folder: null, worktree: null };
  const file = path.join(root, "state.json");
  const deps = { file, store, places: () => [place, place] };
  const service = new MemoryNightlyTidyService(deps);
  const write = (name: string, body: string, at: string) => store.write("workdesk", place, { name, kind: "fact", description: "Keep build guidance", body, author: "you" }, at);
  return { store, service, write, deps };
}
test("duplicates propose, keep, and undo with private persisted backup", t => {
  const { store, service, write, deps } = fixture(t);
  const older = write("old", "Build carefully.\nUnique old line.", "2026-01-01T00:00:00Z");
  const newer = write("new", "Build carefully.\nUnique new line.", "2026-02-01T00:00:00Z");
  const result = service.runNow();
  assert.equal(result.created, 1);
  const diff = result.diffs[0];
  assert.equal(diff.kind, "merge_duplicates"); assert.equal(diff.status, "pending");
  assert.ok(diff.before && diff.after && diff.why);
  assert.equal(diff.targetFilePath, newer.filePath);
  assert.equal(service.runNow().created, 0);
  const original = store.noteAt(newer.filePath!)!.body;
  assert.deepEqual(service.resolve(diff.id, "keep"), { ok: true });
  assert.match(store.noteAt(newer.filePath!)!.body, /Unique old line/);
  assert.equal(store.noteAt(older.filePath!)!.status, "archived");
  assert.equal("backup" in service.status().diffs[0], false);
  const reloaded = new MemoryNightlyTidyService(deps); reloaded.load();
  assert.deepEqual(reloaded.resolve(diff.id, "undo"), { ok: true });
  assert.equal(store.noteAt(newer.filePath!)!.body, original);
  assert.equal(store.noteAt(older.filePath!)!.status, "active");
  assert.equal(reloaded.resolve(diff.id, "undo").ok, false);
});
test("dismiss pending proposal leaves notes unchanged", t => {
  const { service, store, write } = fixture(t);
  write("old", "Unique earlier detail.", "2026-01-01T00:00:00Z");
  const newer = write("new", "Unique later detail.", "2026-02-01T00:00:00Z");
  const before = store.noteAt(newer.filePath!);
  const diff = service.runNow().diffs[0];
  assert.deepEqual(service.resolve(diff.id, "undo"), { ok: true });
  assert.deepEqual(store.noteAt(newer.filePath!), before);
  assert.equal(service.runNow().created, 0);
});
test("config persists and invalid hours are rejected", t => {
  const { service, deps } = fixture(t);
  service.setConfig({ enabled: true, hour: 8 });
  assert.equal(fs.statSync(deps.file).mode & 0o777, 0o600);
  const reloaded = new MemoryNightlyTidyService(deps);
  assert.deepEqual(reloaded.load().config, service.status().config);
  for (const hour of [-1, 24, 3.5]) assert.throws(() => service.setConfig({ hour }));
});
test("scheduled checks skip busy, disabled, catch-up hour, and same local day", async t => {
  const { deps } = fixture(t);
  let idle = false, changes = 0;
  let now = new Date(2026, 5, 2, 3);
  const service = new MemoryNightlyTidyService({ ...deps, idle: () => idle, now: () => now, onChange: () => changes++ });
  t.after(() => service.stop());
  const tick = () => new Promise(resolve => setTimeout(resolve, 25));
  service.start(5); await tick(); assert.equal(changes, 0);
  service.setConfig({ enabled: true }); await tick(); assert.equal(changes, 1);
  idle = true; now = new Date(2026, 5, 2, 4); await tick(); assert.equal(changes, 2);
  now = new Date(2026, 5, 2, 3); await tick(); assert.equal(changes, 2);
  await tick(); assert.equal(changes, 2);
  now = new Date(2026, 5, 3, 3); await tick(); assert.equal(changes, 3);
});

test("keeping a proposal refuses to overwrite intervening edits", t => {
 const {service,store,write}=fixture(t);
 write("old","Same guidance. Earlier detail.","2026-01-01T00:00:00Z");
 const note=write("new","Same guidance. Later detail.","2026-02-01T00:00:00Z");
 const proposal=service.runNow(); assert.equal(proposal.summary,"Found 1 suggested cleanup.");
 store.actOnNote(note.filePath!,{body:"User edited this."});
 assert.equal(service.resolve(proposal.diffs[0].id,"keep").ok,false);
 assert.equal(store.noteAt(note.filePath!)?.body,"User edited this.");
});
