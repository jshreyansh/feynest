import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryCuratorService, type CuratorRunner } from "../electron/memory-curator-service";
import { MemoryCuratorController } from "../electron/memory-curator";
import { MemoryStore } from "../electron/memory-store";
import { EpisodeStore } from "../electron/episode-store";
import { EpisodeService } from "../electron/episode-service";
import type { Episode } from "../shared/episodes";
import type { Task } from "../shared/task";
import { makeTask } from "../shared/task-ops";
const ep: Episode = { id: "ep", scope: { workdesk: "wd", folder: "/fixture/repo", worktree: null }, agents: [], outcome: "checked", corrections: [], decisions: [], checks: [], evidence: ["record:r1"], environment: { repo: "/fixture/repo", branch: null, tools: {} }, gaps: [], webTainted: false, assembled_at: "2026-12-02T12:00:00Z" };
const proposal = { kind: "fact", scope: "folder", name: "lesson", description: "Lesson", body: "A fixture fact", evidence: ["record:r1"], episode: "ep", runner: "fixture", why: "Fixture evidence" };
function setup(t: { after(fn: () => void): void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "curator-service-")); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new MemoryStore(path.join(root, "memory"), path.join(root, "no-native"), () => null);
  const controller = new MemoryCuratorController(store);
  const episodes = new EpisodeStore(path.join(root, "episodes")); episodes.save(ep);
  const assembler = new EpisodeService(path.join(root, "record"), episodes);
  let idle = true;
  const sourceTasks: Task[] = [];
  const service = new MemoryCuratorService({ controller, episodes, assembler, idle: () => idle, whenEvidenceIdle: async () => {}, tasks: () => sourceTasks, timeoutMs: 20 });
  return { root, service, store, controller, episodes, assembler, sourceTasks, busy: () => { idle = false; } };
}
function assign(service: MemoryCuratorService, runner: CuratorRunner) { service.assign({ runner, assigned: true, qualified: true }); }

test("unconfigured production makes no calls; qualified fixture runner holds one deduplicated batch", async t => {
  const { service, controller, store } = setup(t);
  assert.equal((await service.activity("wd")).state, "unconfigured");
  assert.equal(service.status().configured, false);
  let calls = 0;
  assign(service, { id: "fixture", propose: async ({ episodes, signal }) => { calls++; assert.equal(signal.aborted, false); assert.equal(episodes.length, 1); return [proposal]; } });
  const result = await service.activity("wd"); assert.equal(result.state, "review"); assert.equal(result.count, 1);
  assert.equal(controller.list().length, 1); assert.equal(controller.list()[0].items[0].state, "held");
  assert.equal(store.list("folder", { folder: ep.scope.folder }).length, 0);
  assert.equal((await service.activity("wd")).state, "unchanged"); assert.equal(calls, 1);
});

test("an empty runner answer finishes the group without creating a review batch", async t => {
  const { service, controller } = setup(t);
  let calls = 0;
  assign(service, { id: "fixture", propose: async () => { calls++; return []; } });
  assert.equal((await service.activity("wd")).state, "unchanged");
  assert.equal((await service.activity("wd")).state, "unchanged");
  assert.equal(controller.list().length, 0);
  assert.equal(calls, 1);
});

test("idle gating, malformed output and runner timeout are explicit; no paid fallback", async t => {
  const { service, busy, controller } = setup(t);
  assign(service, { id: "fixture", propose: async () => ({ action: "publish" }) });
  assert.equal((await service.activity("wd")).state, "failed"); assert.equal(controller.list().length, 0);
  let aborted = false;
  assign(service, { id: "hung", propose: ({ signal }) => new Promise(() => { signal.addEventListener("abort", () => { aborted = true; }); }) });
  assert.match((await service.activity("wd")).reason!, /timed out/); assert.equal(aborted, true);
  busy(); assert.equal((await service.activity("wd")).state, "deferred");
});

test("activity runner sees one audience and cannot reuse forgotten episode sources", async t => {
  const { service, store, episodes } = setup(t);
  episodes.save({ ...ep, id: "other", scope: { ...ep.scope, folder: "/fixture/other" } });
  const place = { workdeskId: "wd", folder: ep.scope.folder };
  store.write("folder", place, { ...proposal, kind: "fact", author: "curator" }); store.erase("folder", place, proposal.name);
  let calls = 0;
  assign(service, { id: "fixture", propose: async ({ episodes }) => { calls++; assert.equal(episodes.length, 1); assert.equal(episodes[0].scope.folder, "/fixture/other"); return [{ ...proposal, episode: "other" }]; } });
  assert.equal((await service.activity("wd")).state, "review"); assert.equal(calls, 1);
});

test("agent finish uses saved actor/task scope and real assembler; proposals stay held without a configured runner", async t => {
  const { service, controller, sourceTasks } = setup(t);
  const task = makeTask({ title: "A task", folder: "/fixture/repo" }, { id: "task-1", n: 1, workdesk: "wd" }, { at: "2026-12-02T12:00:00Z", by: "user", newId: () => "line" });
  task.tries = [{ id: "try-real-id", n: 1, part: null, terminal: "agent", name: "Fixture", state: "reported", at: "2026-12-02T12:00:00Z", ended: "2026-12-02T12:01:00Z", worktree: "/fixture/repo" }];
  task.doneWhen = [{ id: "check", text: "Checks pass", proof: { src: "saw", text: "Synthetic check passed", at: "2026-12-02T12:01:00Z" } }];
  task.report = { try: "try-real-id", by: "terminal:agent", byName: "Fixture", at: "2026-12-02T12:01:00Z", summary: "done", facts: [], files: [], reasons: [] };
  assert.equal((await service.atFinish(task, "try-real-id", "impostor", [proposal])).state, "failed");
  sourceTasks.push(task);
  const lesson = { ...proposal, episode: undefined, evidence: ["task:task-1#try-real-id"] };
  const result = await service.atFinish(task, "try-real-id", "agent", [lesson]);
  assert.equal(result.state, "review"); assert.equal(controller.list()[0].items[0].state, "held");
  assert.equal(service.status().configured, false);
  const procedure = { ...lesson, kind: "procedure", name: "procedure", body: "## Steps\nRun the fixture.", evidence: [...lesson.evidence, "check:task-1#check"] };
  const checked = await service.atFinish(task, "try-real-id", "agent", [procedure]);
  assert.equal(checked.state, "review");
  assert.equal(controller.list().find(b => b.id === checked.batch)?.items[0].state, "held");
  assert.equal((await service.atFinish(task, "try-real-id", "agent", Array(4).fill(lesson))).state, "failed");
});
