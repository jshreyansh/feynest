import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CaptureService } from "../electron/capture-service.ts";
import { EpisodeService } from "../electron/episode-service.ts";
import { EpisodeStore } from "../electron/episode-store.ts";
import { TranscriptKeeper } from "../electron/transcript-keeper.ts";
import { makeTask } from "../shared/task-ops.ts";
import { buildCaptureEnvelope, normalizeCaptureEntry, type CaptureEvent, type CaptureRecordContext } from "../shared/capture.ts";

const start = "2026-12-02T10:00:00.000Z", end = "2026-12-02T10:10:00.000Z";
function setup(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tacit-episodes-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const record = path.join(root, "record"), store = new EpisodeStore(path.join(root, "episodes"));
  const service = new EpisodeService(record, store);
  const capture = new CaptureService(record, undefined, { harnessOf: () => "opencode" });
  const write = (event: CaptureEvent, at = start, context: CaptureRecordContext = {}, desk = "desk") => assert.equal(capture.record(event, desk, new Date(at), { taskId: "run-1", ...context }), true);
  const task = makeTask({ title: "Check local work", folder: "/fixture/repo" }, { id: "task-1", n: 1, workdesk: "desk" }, { at: start, by: "user", newId: () => "line-1" });
  task.tries = [{ id: "try-1", n: 1, part: null, terminal: "agent", name: "Ada", state: "reported", at: start, ended: end, worktree: "/fixture/worktree" }];
  task.doneWhen = [{ id: "line-1", text: "Checks pass", proof: { src: "saw", text: "passed", at: end } }];
  task.report = { try: "try-1", by: "terminal:agent", byName: "Ada", at: end, summary: "done", facts: [], files: [], reasons: [] };
  return { root, record, store, service, write, task };
}

test("real task joins masked copies and user provenance without copying transcripts", async (t) => {
  const { root, record, store, service, write, task } = setup(t);
  write({ kind: "prompt", actor: "terminal:agent", session: "s1", text: "Use the dev board; password: hunter2" }, start, { eventId: "correction", intent: "correction" });
  write({ kind: "prompt", actor: "terminal:agent", session: "s1", source: "app", text: "CANARY injected instructions" }, start, { eventId: "app" });
  write({ kind: "prompt", actor: "terminal:agent", session: "s1", text: "CANARY other workdesk" }, start, {}, "private");
  write({ kind: "session", node: "terminal:agent", session_id: "s1", provider: "opencode" });
  // Use the keeper's real masking path. Claude-format copy here exercises
  // timestamped span selection; production OpenCode exports are tested below.
  const source = path.join(root, "native.jsonl");
  fs.writeFileSync(source, [
    { type: "user", timestamp: "2026-12-02T09:59:00.000Z", message: { role: "user", content: "CANARY before span" } },
    { type: "assistant", timestamp: start, message: { role: "assistant", content: "password: hunter2; TRANSCRIPT BODY" } },
    { type: "assistant", timestamp: end, message: { role: "assistant", content: "WebFetch https://example.test" } },
  ].map((r) => JSON.stringify(r)).join("\n"));
  const keeper = new TranscriptKeeper(record);
  await keeper.keep([{ provider: "claude", sessionId: "s1", sessionFile: source }]);
  await keeper.whenIdle();
  write({ kind: "session", node: "terminal:agent", session_id: "s1", provider: "claude" }, end);
  const [ep] = service.task(task, new Date(end));
  assert.equal(ep.outcome, "checked");
  assert.equal(ep.webTainted, true);
  assert.deepEqual(ep.scope, { workdesk: "desk", folder: "/fixture/repo", worktree: "/fixture/worktree" });
  assert.equal(ep.corrections[0].ref, "record:correction");
  assert.match(ep.corrections[0].text, /\[masked:password\]/);
  assert.ok(ep.evidence.includes("transcript:claude:s1#2-3"));
  assert.ok(ep.gaps.some((g) => g.includes("opencode:s1")));
  assert.equal(ep.decisions.length, 0);
  const persisted = JSON.stringify(new EpisodeStore(path.join(root, "episodes")).list("desk"));
  for (const secret of ["hunter2", "CANARY other", "TRANSCRIPT BODY", "CANARY injected"]) assert.ok(!persisted.includes(secret));
  assert.equal(store.list("desk").length, 1);
  service.task(task, new Date(end));
  assert.equal(store.list("desk").length, 1, "refresh is idempotent");
  const file = path.join(root, "episodes", "desk", `${ep.id}.json`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("retry checks, stale reports, drops, and user acceptance remain distinct", (t) => {
  const { service, task } = setup(t);
  task.tries.unshift({ ...task.tries[0], id: "old-try", n: 0, ended: start });
  let eps = service.task(task, new Date(end));
  assert.equal(eps[0].outcome, "unknown");
  assert.deepEqual(eps[0].checks, []);
  assert.equal(eps[1].outcome, "checked");
  task.report!.stale = true;
  assert.equal(service.task(task, new Date(end))[1].outcome, "unknown");
  task.report!.stale = false;
  task.closed = { as: "done", at: end, by: "user", how: "Looks good" };
  assert.equal(service.task(task, new Date(end))[1].outcome, "accepted");
  task.closed.as = "dropped";
  assert.equal(service.task(task, new Date(end))[1].outcome, "dropped");
});

test("bounded chat is workdesk scoped, injected text excluded, idle end is unknown", (t) => {
  const { service, store, write } = setup(t);
  write({ kind: "run_started", run_id: "run-1", goal: null, started_by: "auto" });
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "Keep requests compact" });
  write({ kind: "run_ended", run_id: "run-1", reason: "idle", by: "system" }, end);
  const [ep] = service.endedRun("desk", "run-1", end);
  assert.equal(ep.outcome, "unknown");
  assert.equal(ep.scope.folder, null);
  assert.deepEqual(ep.chat, { terminal: "agent", from: start, to: end });
  assert.equal(ep.decisions.length, 1);
  assert.ok(ep.gaps.some((g) => g.includes("no masked transcript")));
  assert.equal(store.list("private").length, 0);
});

test("overlapping assignments withhold ambiguous capture; task chat cannot widen scope", (t) => {
  const { service, write, task } = setup(t);
  write({ kind: "run_started", run_id: "run-1", goal: null, started_by: "auto" });
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "CANARY other folder" });
  write({ kind: "run_ended", run_id: "run-1", reason: "ended", by: "user" }, end);
  const other = { ...task, id: "other-task", folder: "/private/repo" };
  const [ep] = service.task(task, new Date(end), [task, other]);
  assert.deepEqual(ep.decisions, []);
  assert.ok(ep.gaps.some((g) => g.includes("overlapping")));
  assert.deepEqual(service.endedRun("desk", "run-1", end, [task]), []);
});

test("OpenCode kept export rows produce bounded refs and propagate tool-part taint", (t) => {
  const { service, record, write, task } = setup(t);
  const dir = path.join(record, "transcripts", "opencode");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "s1.jsonl"), [
    { type: "message", time_created: Date.parse(start), data: { role: "user" } },
    { type: "part", time_created: Date.parse(start), data: { type: "tool", tool: "WebFetch" } },
    { type: "message", time_created: Date.parse(start) - 1, data: { role: "user", text: "CANARY outside span" } },
    { type: "message", time_created: Date.parse(end), data: { role: "assistant" } },
  ].map((r) => JSON.stringify(r)).join("\n"));
  write({ kind: "session", node: "terminal:agent", session_id: "s1", provider: "opencode" });
  const [ep] = service.task(task, new Date(end));
  assert.ok(ep.evidence.includes("transcript:opencode:s1#1-1"));
  assert.ok(ep.evidence.includes("transcript:opencode:s1#3-3"));
  assert.ok(!ep.evidence.includes("transcript:opencode:s1#1-3"), "never bridge an out-of-scope message");
  assert.equal(ep.webTainted, true);
});

test("episode paths reject traversal and persisted scope mismatches", (t) => {
  const { service, store, task, root } = setup(t);
  const [ep] = service.task(task, new Date(end));
  assert.throws(() => store.list("../private"));
  assert.throws(() => store.save({ ...ep, id: "../bad" }));
  fs.writeFileSync(path.join(root, "episodes", "desk", `${ep.id}.json`), JSON.stringify({ ...ep, scope: { ...ep.scope, workdesk: "private" } }));
  assert.throws(() => store.list("desk"), /scope mismatch/);
});

test("session envelopes preserve session IDs, including legacy normalization", () => {
  const event = { kind: "session" as const, node: "terminal:agent", provider: "opencode", session_id: "ses_123" };
  assert.equal(buildCaptureEnvelope(event, "desk", start, "event").session_id, "ses_123");
  assert.equal(normalizeCaptureEntry({ ...event, at: start, canvas: "desk", schema_version: 1 }).session_id, "ses_123");
});

test("actor-linked browser reads taint tasks and partial observed checks never mean checked", (t) => {
  const { service, write, task } = setup(t);
  write({ kind: "browser_action", node: "browser:web", by: "terminal:agent", backend: "managed", action: "read", ok: true });
  task.doneWhen.push({ id: "missing", text: "Other required check" });
  const [ep] = service.task(task, new Date(end));
  assert.equal(ep.webTainted, true);
  assert.equal(ep.outcome, "unknown");
});
