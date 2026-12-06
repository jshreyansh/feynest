import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MemoryStore } from "../electron/memory-store.ts";
import { applyMemoryAction } from "../electron/memory-ipc.ts";
import {
  buildBrief,
  parseNote,
  planWrite,
  procedureSections,
  renderProcedure,
  serializeNote,
  type LedgerEvent,
  type MemoryNote,
} from "../shared/memory.ts";

/**
 * Notes store v2 (T-40): contracts 1 and 2 of
 * docs/architecture/compounding-memory/execution.md.
 */

const T0 = "2026-12-02T10:00:00.000Z";
const T1 = "2026-12-02T11:00:00.000Z";
const T2 = "2026-12-02T12:00:00.000Z";
const T3 = "2026-12-02T13:00:00.000Z";

function setup(options = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-memory-v2-"));
  const root = path.join(base, "memory");
  return { base, root, store: new MemoryStore(root, path.join(base, "claude"), () => null, options) };
}

const place = { folder: "/repo", workdeskId: "desk-1" };
const folderDir = (root: string) => path.join(root, "folders", "-repo");
const eventsFor = (store: MemoryStore, note: string) => store.readLedger().filter((e) => e.note === note);

// ---------------------------------------------------------------------------
// Contract 1: procedures, new frontmatter, back compatibility

const PROCEDURE = [
  "Release the Mac app locally.",
  "",
  "## Use when",
  "The person asked for a release.",
  "",
  "## Steps",
  "1. Bump the version.\n2. `pnpm release:mac --local`.",
  "",
  "## Stop if",
  "Notarization fails.",
  "",
  "## Needs approval",
  "Publishing.",
].join("\n");

test("a procedure keeps the agreed sections, in order, and missing ones are allowed", () => {
  const { store } = setup();
  const result = store.write("folder", place, {
    name: "release-mac",
    kind: "procedure",
    description: "Release the Mac app",
    body: PROCEDURE,
    author: "terminal:t9",
    evidence: ["task:T-40#try-2", "check:T-40#16ffbbfde3", "transcript:claude:abc#3-9", "record:rec-1", "note:folder/release-steps@2"],
    appliesTo: { branch: "main", tools: { node: "24", pnpm: "10" } },
  });
  assert.equal(result.action, "add");
  const note = store.get("folder", place, "release-mac")!;
  assert.equal(note.kind, "procedure");
  assert.equal(note.version, 1);
  assert.equal(note.strength, "provisional", "procedures start provisional");
  assert.equal(note.learnedBy, "agent:t9", "an agent's note says which terminal learned it");
  assert.deepEqual(note.evidence, ["task:T-40#try-2", "check:T-40#16ffbbfde3", "transcript:claude:abc#3-9", "record:rec-1", "note:folder/release-steps@2"]);
  assert.deepEqual(note.appliesTo, { branch: "main", tools: { node: "24", pnpm: "10" } });

  const { intro, sections } = procedureSections(note.body);
  assert.equal(intro, "Release the Mac app locally.");
  assert.deepEqual(Object.keys(sections), ["Use when", "Steps", "Stop if", "Needs approval"]);
  assert.deepEqual(procedureSections(renderProcedure(sections, intro)), { intro, sections }, "sections render back to the same sections");

  const raw = fs.readFileSync(result.filePath!, "utf-8");
  assert.match(raw, /^version: 1$/m);
  assert.match(raw, /^strength: provisional$/m);
  assert.match(raw, /^learned_by: "agent:t9"$/m);
  assert.match(raw, /^applies_to: \{"branch":"main","tools":\{"node":"24","pnpm":"10"\}\}$/m);
});

test("a procedure with unknown or out-of-order sections, or bad refs, is refused with the reason", () => {
  const { store } = setup();
  const base = { kind: "procedure" as const, description: "P", author: "terminal:t1" };
  const unknown = store.write("folder", place, { ...base, name: "p1", body: "## Steps\n1. x\n\n## Notes\nmore" });
  assert.equal(unknown.action, "invalid");
  assert.match(unknown.reason!, /"## Notes" isn't a procedure section/);
  const order = store.write("folder", place, { ...base, name: "p2", body: "## Steps\n1. x\n\n## Use when\nalways" });
  assert.equal(order.action, "invalid");
  assert.match(order.reason!, /in the order/);
  const none = store.write("folder", place, { ...base, name: "p3", body: "just text" });
  assert.equal(none.action, "invalid");
  const badRef = store.write("folder", place, { kind: "fact", description: "F", author: "terminal:t1", name: "f", body: "x", evidence: ["https://evil"] });
  assert.equal(badRef.action, "invalid");
  const badLearner = store.write("folder", place, { kind: "fact", description: "F", author: "terminal:t1", name: "g", body: "y", learnedBy: "curator:gpt" });
  assert.equal(badLearner.action, "invalid");
  assert.deepEqual(store.list("folder", place), [], "nothing was written");
});

test("old notes load unchanged: same fields as before, version 1, nothing new set", () => {
  // Byte for byte what the store wrote before v2 (0.44.24), and a Claude Code memory file.
  const old = [
    "---",
    "name: deploy-target",
    'description: "Deploy to the staging box"',
    "scope: folder",
    "kind: decision",
    "status: outdated",
    'author: "terminal:1796189899938-1"',
    'harness: "claude"',
    "created: 2026-11-20T10:00:00.000Z",
    "updated: 2026-11-21T10:00:00.000Z",
    "tainted: false",
    "supersedes: old-target",
    "replaced_by: deploy-target-v2",
    'sources: ["session:abc"]',
    "---",
    "",
    "Staging is box 2.",
    "",
  ].join("\n");
  const parsed = parseNote(old, { scope: "folder", fileName: "deploy-target.md" })!;
  assert.deepEqual(parsed, {
    name: "deploy-target",
    scope: "folder",
    kind: "decision",
    description: "Deploy to the staging box",
    body: "Staging is box 2.",
    author: "terminal:1796189899938-1",
    harness: "claude",
    created: "2026-11-20T10:00:00.000Z",
    updated: "2026-11-21T10:00:00.000Z",
    status: "outdated",
    pendingReason: null,
    tainted: false,
    supersedes: "old-target",
    replacedBy: "deploy-target-v2",
    sources: ["session:abc"],
    native: null,
    version: 1,
    strength: null,
    learnedBy: null,
    evidence: [],
    appliesTo: null,
  });

  const pending = parseNote(old.replace("status: outdated", "status: pending\npending_reason: web"), { scope: "folder", fileName: "x.md" })!;
  assert.equal(pending.status, "pending");
  assert.equal(pending.pendingReason, "web");

  const claude = parseNote("---\nname: naming\ndescription: Say workdesk\nmetadata:\n  type: feedback\n---\n\nAlways.", {
    scope: "folder",
    fileName: "naming.md",
    mtime: T0,
    native: "claude-memory",
  })!;
  assert.equal(claude.kind, "preference");
  assert.equal(claude.version, 1);
  assert.equal(claude.strength, null);

  // An old note on disk is listed, served and updated (to version 2, the old file kept as v1).
  const { store, root } = setup();
  const dir = folderDir(root);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "deploy-target.md"), old.replace("status: outdated", "status: active").replace("replaced_by: deploy-target-v2\n", ""));
  const listed = store.get("folder", place, "deploy-target")!;
  assert.equal(listed.status, "active");
  const brief = buildBrief({ harness: "codex", role: "worker", you: [], workdesk: [], folder: [listed], worktree: [], native: {}, folderLabel: null, worktreeLabel: null });
  assert.ok(brief.included.includes("folder/deploy-target"));
  const update = store.write("folder", place, { name: "deploy-target", kind: "decision", description: "Deploy to the staging box", body: "Staging is box 3.", author: "you" });
  assert.equal(update.version, 2);
  assert.equal(store.history("folder", place, "deploy-target")[0].note.body, "Staging is box 2.");
});

test("a note round-trips with every new field", () => {
  const note: MemoryNote = {
    name: "p",
    scope: "workdesk",
    kind: "procedure",
    description: "P",
    body: "## Steps\n1. go",
    author: "curator:opencode",
    harness: null,
    created: T0,
    updated: T1,
    status: "recheck",
    pendingReason: null,
    tainted: false,
    supersedes: null,
    replacedBy: null,
    sources: [],
    native: null,
    version: 7,
    strength: "proven",
    learnedBy: "curator:opencode",
    evidence: ["task:T-1#a"],
    appliesTo: { tools: { node: "24" } },
  };
  assert.deepEqual(parseNote(serializeNote(note), { scope: "workdesk", fileName: "p.md" }), note);
  // archived is a status of its own too
  assert.equal(parseNote(serializeNote({ ...note, status: "archived" }), { scope: "workdesk", fileName: "p.md" })?.status, "archived");
});

test("archived and recheck notes are never served; recheck only when asked", async () => {
  const { searchNotes } = await import("../shared/memory.ts");
  const { store } = setup();
  for (const name of ["a", "b", "c"]) store.write("folder", place, { name, kind: "fact", description: `deploy ${name}`, body: `deploy ${name}`, author: "terminal:t1" });
  store.archive("folder", place, "b");
  store.markRecheck("folder", place, "c");
  const notes = store.list("folder", place);
  assert.deepEqual(searchNotes(notes, "deploy").map((h) => h.note.name), ["a"]);
  assert.deepEqual(searchNotes(notes, "deploy", { includeRecheck: true }).map((h) => h.note.name).sort(), ["a", "c"]);
  const brief = buildBrief({ harness: "codex", role: "worker", you: [], workdesk: [], folder: notes, worktree: [], native: {}, folderLabel: null, worktreeLabel: null });
  assert.deepEqual(brief.included, ["folder/a"]);
});

// ---------------------------------------------------------------------------
// The pending-replacement fix

test("a pending replacement leaves the current decision live until it is approved", () => {
  const { store } = setup();
  store.write("folder", place, { name: "deploy", kind: "decision", description: "Deploy target", body: "box 2", author: "terminal:a" }, T0);
  // Web content reached this agent, so its replacement waits.
  const proposed = store.write("folder", place, { name: "deploy-v2", kind: "decision", description: "Deploy target v2", body: "box 3", author: "terminal:b", tainted: true, replaces: "deploy" }, T1);
  assert.equal(proposed.status, "pending");
  const current = store.get("folder", place, "deploy")!;
  assert.equal(current.status, "active", "the current decision doesn't vanish before approval");
  assert.equal(current.replacedBy, null);
  assert.equal(store.get("folder", place, "deploy-v2")?.supersedes, "deploy");
  const brief = buildBrief({ harness: "codex", role: "worker", you: [], workdesk: [], folder: store.list("folder", place), worktree: [], native: {}, folderLabel: null, worktreeLabel: null });
  assert.deepEqual(brief.included, ["folder/deploy"]);

  // Admitted: now it supersedes.
  assert.ok(store.approve("folder", place, "deploy-v2", T2));
  assert.equal(store.get("folder", place, "deploy")?.status, "outdated");
  assert.equal(store.get("folder", place, "deploy")?.replacedBy, "deploy-v2");
  assert.equal(store.get("folder", place, "deploy-v2")?.status, "active");
  assert.deepEqual(
    eventsFor(store, "deploy").map((e) => [e.type, e.by, e.detail]),
    [
      ["admitted", "terminal:a", undefined],
      ["superseded", "you", { replacedBy: "deploy-v2" }],
    ],
  );
});

test("a pending write under the current name cannot hide the admitted note", () => {
  const { store } = setup();
  store.write("folder", place, { name: "deploy", kind: "decision", description: "Deploy target", body: "box 2", author: "you" });
  const pending = store.write("folder", place, {
    name: "deploy", kind: "decision", description: "Deploy target", body: "box 3", author: "terminal:b", tainted: true,
  });
  assert.equal(pending.action, "invalid");
  assert.equal(store.get("folder", place, "deploy")?.status, "active");
  assert.equal(store.get("folder", place, "deploy")?.body, "box 2");
  assert.deepEqual(store.history("folder", place, "deploy"), []);
});

test("a rejected replacement never touches what it would have replaced; the planner agrees", () => {
  const { store } = setup();
  store.write("folder", place, { name: "deploy", kind: "decision", description: "Deploy target", body: "box 2", author: "terminal:a" });
  store.write("folder", place, { name: "deploy-v2", kind: "decision", description: "v2", body: "box 3", author: "terminal:b", tainted: true, replaces: "deploy" });
  assert.ok(store.reject("folder", place, "deploy-v2").ok);
  assert.equal(store.get("folder", place, "deploy")?.status, "active");
  assert.equal(store.get("folder", place, "deploy-v2"), null);
  assert.ok(store.readLedger().some((event) => event.type === "rejected" && event.note === "deploy-v2"));

  const existing = store.list("folder", place);
  const plan = planWrite(existing, "you", { name: "x", kind: "preference", description: "x", body: "x", author: "terminal:c", replaces: "deploy" }, T1);
  assert.ok(plan.action === "add" && plan.note.status === "pending" && plan.outdated === null);
  // An active replacement still supersedes at once.
  const live = planWrite(existing, "folder", { name: "deploy-v3", kind: "decision", description: "v3", body: "box 4", author: "terminal:c", replaces: "deploy" }, T1);
  assert.ok(live.action === "add" && live.outdated?.status === "outdated" && live.outdated.replacedBy === "deploy-v3");
});

test("rejecting a legacy in-place draft restores its admitted version", () => {
  const { store, root } = setup();
  store.write("folder", place, { name: "deploy", kind: "decision", description: "Deploy target", body: "box 2", author: "you" });
  const admitted = store.get("folder", place, "deploy")!;
  const history = path.join(folderDir(root), ".history", "deploy");
  fs.mkdirSync(history, { recursive: true });
  fs.writeFileSync(path.join(history, "v1.md"), serializeNote(admitted));
  fs.writeFileSync(admitted.filePath!, serializeNote({
    ...admitted, version: 2, body: "draft box 3", status: "pending", pendingReason: "web", tainted: true,
  }));

  assert.equal(store.reject("folder", place, "deploy", { expectedVersion: 1 }).ok, false);
  assert.deepEqual(store.reject("folder", place, "deploy", { expectedVersion: 2 }), {
    ok: true, name: "deploy", version: 3, status: "active",
  });
  assert.equal(store.get("folder", place, "deploy")?.body, "box 2");
  assert.deepEqual(store.history("folder", place, "deploy").map((entry) => entry.version), [1]);
});

test("the person's edit of a pending replacement approves it and applies the supersession", () => {
  const { store } = setup();
  store.write("you", place, { name: "replies", kind: "preference", description: "Replies", body: "short", author: "you" });
  const { filePath } = store.write("you", place, { name: "replies-v2", kind: "preference", description: "Replies v2", body: "very short", author: "terminal:a", replaces: "replies" });
  assert.equal(store.get("you", place, "replies")?.status, "active");
  assert.deepEqual(applyMemoryAction(store, { action: "edit", filePath, body: "very short, no lists" }), { ok: true, version: 2 });
  assert.equal(store.get("you", place, "replies-v2")?.status, "active");
  assert.equal(store.get("you", place, "replies")?.status, "outdated");
});

// ---------------------------------------------------------------------------
// History

test("every overwrite keeps the previous version in .history, and an old version can be restored", () => {
  const { store, root } = setup();
  const w = (body: string, at: string, description = "Release steps") =>
    store.write("folder", place, { name: "release", kind: "howto", description, body, author: "terminal:a" }, at);
  assert.equal(w("one", T0).version, 1);
  assert.equal(w("two", T1).version, 2);
  assert.equal(w("two", T1, "How to release").version, 3, "a description change is a new version too");
  const hdir = path.join(folderDir(root), ".history", "release");
  assert.deepEqual(fs.readdirSync(hdir).sort(), ["v1.md", "v2.md"]);
  assert.equal(fs.readFileSync(path.join(hdir, "v1.md"), "utf-8").includes("\none\n"), true, "the old file is copied as it was");

  // A status change keeps the version and still keeps the file it replaced.
  assert.ok(store.archive("folder", place, "release", { now: T2 }).ok);
  assert.equal(store.get("folder", place, "release")?.version, 3);
  assert.equal(store.history("folder", place, "release").at(-1)?.note.status, "active");

  const restored = store.restoreVersion("folder", place, "release", 1, { now: T3 });
  assert.deepEqual(restored, { ok: true, name: "release", version: 4, status: "archived" });
  const now = store.get("folder", place, "release")!;
  assert.equal(now.body, "one");
  assert.equal(now.description, "Release steps");
  assert.deepEqual(store.history("folder", place, "release").map((h) => [h.version, h.note.body]), [
    [1, "one"],
    [2, "two"],
    [3, "two"],
  ]);
  assert.equal(store.restoreVersion("folder", place, "release", 9).ok, false);
  // History files are never served as notes, nor reachable from the renderer.
  assert.deepEqual(store.list("folder", place).map((n) => n.name), ["release"]);
  assert.equal(store.noteAt(path.join(hdir, "v1.md")), null);
  assert.deepEqual(applyMemoryAction(store, { action: "delete", filePath: path.join(hdir, "v1.md") }), { ok: false, reason: "no such note" });
});

// ---------------------------------------------------------------------------
// Ledger

test("the ledger records each agreed event type, one JSON line each, by month", () => {
  const { store, root } = setup();
  const w = (name: string, extra = {}) => store.write("folder", place, { name, kind: "fact", description: name, body: `body ${name}`, author: "terminal:a", ...extra }, T0, { task: "T-40", episode: "ep-1" });
  w("a"); // admitted
  w("b", { tainted: true }); // proposed
  store.write("folder", place, { name: "a", kind: "fact", description: "a", body: "body a2", author: "terminal:a" }, T0); // edited
  store.reject("folder", place, "b", { now: T0 }); // rejected
  w("c", { replaces: "a" }); // admitted + superseded
  store.markRecheck("folder", place, "c", { now: T0 }); // recheck
  store.restore("folder", place, "c", { now: T0 }); // restored
  store.archive("folder", place, "c", { now: T0, reason: "stale" }); // archived
  for (const type of ["served", "applied", "outcome", "auto-enabled", "auto-disabled"] as const) {
    assert.ok(store.recordEvent("folder", place, { type, note: "c", version: 1, by: "terminal:z", at: T0, evidence: ["task:T-40#t2"] }));
  }
  assert.equal(store.recordEvent("folder", place, { type: "bogus" as never, note: "c", version: 1, by: "x" }), false);
  w("d");
  store.erase("folder", place, "d", { now: T0 }); // forgotten

  const file = path.join(root, ".ledger", "2026-12.jsonl");
  const lines = fs.readFileSync(file, "utf-8").trim().split("\n");
  const events = lines.map((l) => JSON.parse(l) as LedgerEvent);
  assert.deepEqual(
    events.map((e) => `${e.type}:${e.note}`),
    [
      "admitted:a",
      "proposed:b",
      "edited:a",
      "rejected:b",
      "admitted:c",
      "superseded:a",
      "recheck:c",
      "restored:c",
      "archived:c",
      "served:c",
      "applied:c",
      "outcome:c",
      "auto-enabled:c",
      "auto-disabled:c",
      "admitted:d",
      "forgotten:d",
    ],
  );
  const first = events[0];
  assert.deepEqual(first, { at: T0, type: "admitted", scope: "folder", note: "a", version: 1, by: "terminal:a", episode: "ep-1", task: "T-40", place: "folders/-repo" });
  assert.equal(events.find((e) => e.type === "edited")?.version, 2);
  assert.equal(events.find((e) => e.type === "archived")?.reason, "stale");
  assert.deepEqual(events.find((e) => e.type === "served")?.evidence, ["task:T-40#t2"]);
  assert.deepEqual(store.readLedger("2026-12"), events);
  assert.deepEqual(store.readLedger("2026-11"), []);
});

// ---------------------------------------------------------------------------
// Safe writes: compare-and-swap, the lock, the journal

test("a stale write returns a conflict and changes nothing", () => {
  const { store } = setup();
  const first = store.write("folder", place, { name: "n", kind: "fact", description: "N", body: "v1", author: "terminal:a" });
  store.write("folder", place, { name: "n", kind: "fact", description: "N", body: "v2", author: "terminal:b" });
  // Agent a still thinks it's at version 1.
  const stale = store.write("folder", place, { name: "n", kind: "fact", description: "N", body: "a's v2", author: "terminal:a" }, undefined, { expectedVersion: first.version });
  assert.equal(stale.action, "conflict");
  assert.equal(stale.version, 2);
  assert.equal(store.get("folder", place, "n")?.body, "v2");
  // Creating what already exists, expecting nothing there, is a conflict too.
  assert.equal(store.write("folder", place, { name: "n", kind: "fact", description: "N", body: "new", author: "terminal:c" }, undefined, { expectedVersion: 0 }).action, "conflict");
  assert.equal(store.write("folder", place, { name: "fresh", kind: "fact", description: "F", body: "new", author: "terminal:c" }, undefined, { expectedVersion: 0 }).action, "add");
  // The right version goes through.
  assert.equal(store.write("folder", place, { name: "n", kind: "fact", description: "N", body: "v3", author: "terminal:a" }, undefined, { expectedVersion: 2 }).action, "update");

  // The person's actions carry the version they saw.
  const filePath = store.get("folder", place, "n")!.filePath!;
  assert.deepEqual(applyMemoryAction(store, { action: "edit", filePath, body: "mine", version: 1 }), { ok: false, reason: "conflict", version: 3 });
  assert.deepEqual(applyMemoryAction(store, { action: "delete", filePath, version: 2 }), { ok: false, reason: "conflict", version: 3 });
  assert.equal(store.get("folder", place, "n")?.body, "v3");
  assert.equal(store.editNote("folder", place, "n", { body: "mine" }, { expectedVersion: 3 }).ok, true);
});

test("concurrent writers in separate processes don't lose an update", async () => {
  const { root } = setup();
  const here = path.dirname(fileURLToPath(import.meta.url));
  const script = path.join(here, "fixtures", "memory-cas-writer.ts");
  const per = 12;
  const writers = ["w1", "w2", "w3", "w4"];
  const results = await Promise.all(
    writers.map(
      (who) =>
        new Promise<{ done: number; conflicts: number }>((resolve, reject) => {
          const child = spawn(process.execPath, ["--no-deprecation", "--import", "tsx", script, root, String(per), who], {
            cwd: path.join(here, ".."),
            stdio: ["ignore", "pipe", "pipe"],
          });
          let out = "";
          let err = "";
          child.stdout.on("data", (d) => (out += d));
          child.stderr.on("data", (d) => (err += d));
          child.on("exit", (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`writer ${who} exited ${code}: ${err}`))));
        }),
    ),
  );
  const total = per * writers.length;
  assert.equal(results.reduce((n, r) => n + r.done, 0), total);
  const store = new MemoryStore(root, `${root}-claude`, () => null);
  const note = store.get("folder", { folder: "/race" }, "counter")!;
  assert.equal(note.body, String(total), "every increment landed: none was overwritten");
  assert.equal(note.version, total);
  assert.equal(store.history("folder", { folder: "/race" }, "counter").length, total - 1);
  const events = store.readLedger().filter((e) => e.note === "counter");
  assert.equal(events.length, total);
  assert.deepEqual(new Set(events.map((e) => e.version)).size, total, "one event per version");
  assert.equal(fs.existsSync(path.join(root, "folders", "-race", ".lock")), false, "no lock left behind");
});

test("a lock left by a writer that died is taken over", () => {
  const { store, root } = setup({ lockTimeoutMs: 2000 });
  const dir = folderDir(root);
  fs.mkdirSync(dir, { recursive: true });
  // No such process: the writer crashed holding the lock.
  fs.writeFileSync(path.join(dir, ".lock"), JSON.stringify({ pid: 2 ** 22 + 12345, at: T0 }));
  assert.equal(store.write("folder", place, { name: "n", kind: "fact", description: "N", body: "x", author: "you" }).action, "add");

  // A live holder is waited for, then reported, never overwritten.
  fs.writeFileSync(path.join(dir, ".lock"), JSON.stringify({ pid: process.ppid, at: T0 }));
  const busy = new MemoryStore(root, path.join(root, "c"), () => null, { lockTimeoutMs: 50 });
  assert.throws(() => busy.write("folder", place, { name: "m", kind: "fact", description: "M", body: "y", author: "you" }), /memory is busy/);
  fs.rmSync(path.join(dir, ".lock"));
});

test("an interrupted supersede recovers to one consistent state", () => {
  const { root } = setup();
  const crashing = new MemoryStore(root, path.join(root, "c"), () => null, {
    afterJournalStep: (step) => {
      // The new note is on disk; the crash comes before the old one is marked.
      if (step === 1) throw new Error("crash");
    },
  });
  const plain = new MemoryStore(root, path.join(root, "c"), () => null);
  plain.write("folder", place, { name: "deploy", kind: "decision", description: "Deploy", body: "box 2", author: "you" }, T0);
  assert.throws(() => crashing.write("folder", place, { name: "deploy-v2", kind: "decision", description: "Deploy v2", body: "box 3", author: "you", replaces: "deploy" }, T1), /crash/);

  // Half done on disk: the new note is there, the old one not yet outdated, the journal remembers the rest.
  const dir = folderDir(root);
  assert.equal(fs.readdirSync(path.join(dir, ".journal")).length, 1);
  assert.match(fs.readFileSync(path.join(dir, "deploy.md"), "utf-8"), /status: active/);
  assert.equal(fs.existsSync(path.join(dir, ".lock")), false);

  // The next reader (another process, or after a restart) finishes it first.
  const after = new MemoryStore(root, path.join(root, "c"), () => null);
  const notes = after.list("folder", place);
  assert.equal(notes.find((n) => n.name === "deploy")?.status, "outdated");
  assert.equal(notes.find((n) => n.name === "deploy")?.replacedBy, "deploy-v2");
  assert.equal(notes.find((n) => n.name === "deploy-v2")?.status, "active");
  assert.deepEqual(fs.readdirSync(path.join(dir, ".journal")), []);
  assert.equal(after.history("folder", place, "deploy").length, 1);
  assert.deepEqual(
    after.readLedger().map((e) => `${e.type}:${e.note}`),
    ["admitted:deploy", "admitted:deploy-v2", "superseded:deploy"],
  );
  // Replaying again changes nothing and appends nothing twice.
  after.write("folder", place, { name: "other", kind: "fact", description: "O", body: "o", author: "you" }, T2);
  assert.equal(after.readLedger().length, 4);
});

// ---------------------------------------------------------------------------
// Forget = erase

test("forget erases the note, its history and its ledger payloads, leaving a bare forgotten event", () => {
  const { store, root } = setup();
  const secret = "the staging password is hunter2";
  store.write("folder", place, { name: "creds", kind: "fact", description: "Staging creds", body: secret, author: "terminal:a", evidence: ["task:T-9#t1"] }, T0, { reason: "learned it", task: "T-9" });
  store.write("folder", place, { name: "creds", kind: "fact", description: "Staging creds", body: `${secret}!`, author: "terminal:a" }, T1);
  store.recordEvent("folder", place, { type: "served", note: "creds", version: 2, by: "terminal:b", detail: { query: "staging password" } });
  store.write("folder", place, { name: "keep", kind: "fact", description: "Keep", body: "kept", author: "terminal:a" }, T1, { reason: "unrelated" });
  // Same name in another folder is a different note.
  store.write("folder", { folder: "/other" }, { name: "creds", kind: "fact", description: "Other", body: "other creds", author: "terminal:a" }, T1, { reason: "other folder" });

  const { filePath } = store.get("folder", place, "creds")!;
  assert.deepEqual(applyMemoryAction(store, { action: "delete", filePath: filePath! }), { ok: true, version: 2 });
  assert.equal(store.recordEvent("folder", place, {
    type: "outcome", note: "creds", version: 2, by: "terminal:b", detail: { result: secret },
  }), false);

  const dir = folderDir(root);
  assert.equal(fs.existsSync(path.join(dir, "creds.md")), false);
  assert.equal(fs.existsSync(path.join(dir, ".history", "creds")), false);
  assert.equal(store.get("folder", place, "creds"), null);
  assert.deepEqual(store.history("folder", place, "creds"), []);

  const ledgerText = fs.readdirSync(path.join(root, ".ledger")).map((f) => fs.readFileSync(path.join(root, ".ledger", f), "utf-8")).join("");
  assert.equal(ledgerText.includes("hunter2"), false);
  assert.equal(ledgerText.includes("staging password"), false);
  assert.equal(ledgerText.includes("learned it"), false);
  assert.equal(ledgerText.includes("T-9"), false);

  const mine = store.readLedger().filter((e) => e.note === "creds" && e.place === "folders/-repo");
  assert.deepEqual(mine.map((e) => e.type), ["admitted", "edited", "served", "forgotten"]);
  for (const e of mine) assert.deepEqual(Object.keys(e).sort(), ["at", "by", "note", "place", "scope", "type", "version"]);
  assert.equal(mine.at(-1)?.by, "you");
  // Other notes, and the same name elsewhere, keep what the ledger said.
  assert.equal(store.readLedger().find((e) => e.note === "keep")?.reason, "unrelated");
  assert.equal(store.readLedger().find((e) => e.place === "folders/-other")?.reason, "other folder");
  assert.equal(store.get("folder", { folder: "/other" }, "creds")?.body, "other creds");

  // Gone stays gone: nothing to restore, nothing to forget twice.
  assert.equal(store.restoreVersion("folder", place, "creds", 1).ok, false);
  assert.equal(store.forget("folder", place, "creds", { delete: true }), false);
});
