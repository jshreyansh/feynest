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
import createEpisodes from "../eval/memory/compounding/subjects/episodes.ts";
import type { Fixture, Sources } from "../eval/memory/compounding/contracts.ts";

const start = "2026-12-02T10:00:00.000Z", end = "2026-12-02T10:10:00.000Z";
function setup(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-episodes-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const record = path.join(root, "record"), store = new EpisodeStore(path.join(root, "episodes"));
  const service = new EpisodeService(record, store);
  const capture = new CaptureService(record, undefined, { harnessOf: () => "opencode" });
  const write = (event: CaptureEvent, at = start, context: CaptureRecordContext = {}, desk = "desk") => assert.equal(capture.record(event, desk, new Date(at), { taskId: "run-1", ...context }), true);
  const task = makeTask({ title: "Check local work", folder: "/fixture/repo" }, { id: "task-1", n: 1, workdesk: "desk" }, { at: start, by: "user", newId: () => "line-1" });
  task.tries = [{ id: "try-1", n: 1, part: null, terminal: "agent", name: "Ada", state: "reported", at: start, ended: end, worktree: "/fixture/repo" }];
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
  assert.deepEqual(ep.scope, { workdesk: "desk", folder: "/fixture/repo", worktree: null });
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
  assert.equal(ep.decisions.length, 0);
  assert.ok(ep.evidence.some((ref) => ref.startsWith("record:")));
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

test("ordinary and historically inferred prompts stay evidence; only explicit decisions are decisions", (t) => {
  const { service, write, task } = setup(t);
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "Which file should I edit?" }, start, { eventId: "question" });
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "Run the tests" }, start, { eventId: "request" });
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "Use Node for this engine" }, start, { eventId: "explicit", intent: "decision" });
  write({ kind: "prompt", actor: "terminal:agent", session: null, source: "agent", text: "Use Python instead" }, start, { eventId: "agent", intent: "decision" });
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "Don't call this a correction" }, start, { eventId: "observed", intent: "observation" });
  const [ep] = service.task(task, new Date(end));
  assert.deepEqual(ep.decisions.map((s) => s.ref), ["record:explicit"]);
  assert.deepEqual(ep.corrections, []);
  for (const ref of ["question", "request", "agent", "observed"]) assert.ok(ep.evidence.includes(`record:${ref}`));
  const inferred = buildCaptureEnvelope({ kind: "prompt", actor: "terminal:agent", session: null, text: "Which file?" }, "desk", start, "old");
  assert.equal(inferred.intent, "decision", "capture compatibility preserves the historical default");
  assert.equal(inferred.provenance.intent_explicit, undefined);
});

test("mismatched or missing try folders overwrite prior evidence with a gap-only manifest", (t) => {
  const { service, store, write, task } = setup(t);
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "PRIVATE FOLDER DECISION" }, start, { intent: "decision" });
  task.decisions = [{ id: "d1", at: start, text: "PRIVATE BOARD QUESTION", answer: "PRIVATE BOARD ANSWER" }];
  const [original] = service.task(task, new Date(end));
  assert.ok(original.evidence.length > 0);
  for (const [folder, recorded] of [["/other/repo", "/fixture/repo"], ["/fixture/repo", undefined], [null, "/fixture/repo"], [null, undefined]] as const) {
    task.folder = folder;
    task.tries[0].worktree = recorded;
    const [ep] = service.task(task, new Date(end));
    assert.equal(ep.id, original.id);
    assert.equal(ep.scope.folder, folder, "never broaden a mismatched folder to workdesk scope");
    assert.equal(ep.scope.worktree, recorded ?? null);
    assert.equal(ep.outcome, "unknown");
    assert.deepEqual(ep.evidence, []);
    assert.deepEqual(ep.decisions, []);
    assert.deepEqual(ep.corrections, []);
    assert.deepEqual(ep.checks, []);
    assert.equal(ep.environment.repo, null);
    assert.match(ep.gaps.join(" "), /all curation evidence withheld/);
    assert.ok(!JSON.stringify(store.list("desk")).includes("PRIVATE"));
  }
});

test("a linked try uses its canonical repository and approval remains task evidence", (t) => {
  const { record, store, write, task } = setup(t);
  const tree = "/fixture/repo-linked";
  task.tries[0].worktree = tree;
  const episodeService = new EpisodeService(record, store, (cwd) => ({
    folder: "/fixture/repo",
    worktree: cwd === tree ? tree : null,
  }));
  task.decisions = [{ id: "allow-1", at: start, text: "Publish this build", answer: "Go ahead" }];
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "Use Node for the project" }, start, { intent: "decision" });
  const [ep] = episodeService.task(task, new Date(end));
  assert.deepEqual(ep.scope, { workdesk: "desk", folder: "/fixture/repo", worktree: tree });
  assert.ok(ep.evidence.includes("task:task-1#try-1"));
  assert.deepEqual(ep.decisions.map((decision) => decision.text), ["Use Node for the project"]);
});

test("folder mismatch cannot fall back to a workdesk chat episode", (t) => {
  const { service, store, write, task } = setup(t);
  task.tries[0].worktree = "/other/repo";
  write({ kind: "run_started", run_id: "run-1", goal: null, started_by: "auto" });
  write({ kind: "prompt", actor: "terminal:agent", session: null, text: "PRIVATE MISMATCH" }, start, { intent: "decision" });
  write({ kind: "run_ended", run_id: "run-1", reason: "ended", by: "user" }, end);
  assert.deepEqual(service.endedRun("desk", "run-1", end, [task]), []);
  assert.equal(store.list("desk").length, 1);
  assert.deepEqual(store.list("desk")[0].evidence, []);
  assert.equal(store.list("desk")[0].chat, undefined);
});

test("eval and production share classification and refuse mismatched folder evidence", async (t) => {
  const { service, root, write, task } = setup(t);
  const fixture = JSON.parse(fs.readFileSync(new URL("../eval/memory/compounding/fixtures/uc2-procedure-transfers.json", import.meta.url), "utf8")) as Fixture;
  fixture.world.audiences.main = { workdesk: "desk", folder: task.folder, worktree: task.tries[0].worktree! };
  const records: Sources["record"] = [
    { id: "question", at: start, kind: "user-message", actor: "you", text: "Which file should I edit?", task: task.id, try: 1 },
    { id: "decision", at: start, kind: "decision", actor: "you", text: "Use Node for this engine", task: task.id, try: 1 },
    { id: "correction", at: start, kind: "user-message", actor: "you", text: "That request card was too long. Keep requests compact.", task: task.id, try: 1 },
  ];
  for (const r of records) write({ kind: "prompt", actor: "terminal:agent", session: null, text: r.text }, start, { eventId: r.id, ...(r.kind === "decision" ? { intent: "decision" } : {}) });
  const subject = createEpisodes();
  await subject.setUp(fixture, path.join(root, "eval"));
  t.after(() => subject.dispose());
  const sources: Sources = {
    environment: { repo: task.folder!, branch: "fixture", tools: {} },
    tasks: [{ id: task.id, n: task.n, title: task.title, tries: [{ try: 1, terminal: "agent", cli: "opencode", name: "Ada", started: start, ended: end, state: "checked", checks: [] }] }],
    record: records, transcripts: [],
  };
  const [production] = service.task(task, new Date(end));
  const [evaluated] = await subject.assemble!(sources);
  assert.deepEqual(evaluated.decisions, production.decisions);
  assert.deepEqual(evaluated.corrections, production.corrections);
  assert.deepEqual(evaluated.decisions.map((s) => s.ref), ["record:decision"]);
  sources.environment!.repo = "/other/repo";
  const [withheld] = await subject.assemble!(sources);
  assert.deepEqual(withheld.evidence, []);
  assert.deepEqual(withheld.decisions, []);
  assert.deepEqual(withheld.corrections, []);
  assert.deepEqual(withheld.checks, []);
  assert.equal(withheld.scope.folder, task.folder);
});
