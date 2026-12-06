import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { MemoryStore } from "../electron/memory-store.ts";
import { applyMemoryAction, readMemoryView, readNoteDetail } from "../electron/memory-ipc.ts";
import { curatorWhy, reviewItems, type CuratorSnapshot } from "../electron/curator-review.ts";
import type { CuratorReviewItem, CuratorSetupStatus } from "../shared/curator.ts";
import type { LaunchBrief, LedgerEvent, MemoryNote } from "../shared/memory.ts";
import {
  briefMarks,
  curatorPill,
  eventLine,
  eyeSummary,
  givenCounts,
  heldCount,
  kindBar,
  learnedFrom,
  markOf,
  noteMatches,
  parseHandover,
  procedureSteps,
  proposalsFor,
  replacedBy,
  runPosition,
  shelvesOf,
  splitByStatus,
} from "../src/components/memory/memoryModel.ts";
import { memoryWords } from "../src/i18n/memory.en.ts";

/**
 * T-62: the Memory panel's view model (src/components/memory/memoryModel.ts)
 * and the reads and actions it was given: keep, restore a version, a note's
 * detail, usage, and the curator's suggestions for a workdesk.
 */

const T0 = "2026-12-03T09:00:00.000Z";
const T1 = "2026-12-03T10:00:00.000Z";
const T2 = "2026-12-03T11:00:00.000Z";

function note(partial: Partial<MemoryNote> & Pick<MemoryNote, "name">): MemoryNote {
  return {
    scope: "workdesk",
    kind: "decision",
    description: partial.name,
    body: "",
    author: "you",
    harness: null,
    created: T0,
    updated: T0,
    status: "active",
    pendingReason: null,
    tainted: false,
    supersedes: null,
    replacedBy: null,
    sources: [],
    native: null,
    version: 1,
    strength: null,
    learnedBy: "you",
    evidence: [],
    appliesTo: null,
    ...partial,
  };
}

// ---------------------------------------------------------------------------
// Layers and shelves

test("a layer's notes split by status, newest first; recheck counts as live", () => {
  const split = splitByStatus([
    note({ name: "a", updated: T0 }),
    note({ name: "b", updated: T2, status: "recheck" }),
    note({ name: "c", status: "pending" }),
    note({ name: "d", status: "outdated" }),
    note({ name: "e", status: "archived" }),
  ]);
  assert.deepEqual(split.live.map((n) => n.name), ["b", "a"]);
  assert.deepEqual(split.pending.map((n) => n.name), ["c"]);
  assert.deepEqual(split.outdated.map((n) => n.name), ["d"]);
  assert.deepEqual(split.archived.map((n) => n.name), ["e"]);
});

test("shelves follow the mockup: handover, rules, procedures, facts, events; the kind bar keeps that order", () => {
  const live = [
    note({ name: "f", kind: "fact" }),
    note({ name: "h", kind: "handover" }),
    note({ name: "p", kind: "procedure" }),
    note({ name: "d", kind: "decision" }),
    note({ name: "pref", kind: "preference" }),
    note({ name: "how", kind: "howto" }),
    note({ name: "ev", kind: "event" }),
  ];
  const s = shelvesOf(live);
  assert.equal(s.handover?.name, "h");
  assert.deepEqual(s.rules.map((n) => n.name), ["d", "pref"]);
  assert.deepEqual(s.procedures.map((n) => n.name), ["p"]);
  assert.deepEqual(s.facts.map((n) => n.name), ["f", "how"]);
  assert.deepEqual(s.events.map((n) => n.name), ["ev"]);
  assert.deepEqual(kindBar(live).map((k) => k.kind), ["handover", "preference", "decision", "procedure", "howto", "fact", "event"]);
});

test("a handover's sections become columns with a tone; list markers drop", () => {
  const cols = parseHandover("Intro line\n\n## Now\n- T-61 redesign\n- T-62 build\n\n## Waiting on you\n1. Pick a direction\n\n## Don't\n* push\n\n## Empty\n");
  assert.deepEqual(cols.map((c) => [c.title, c.tone, c.lines]), [
    ["", "other", ["Intro line"]],
    ["Now", "now", ["T-61 redesign", "T-62 build"]],
    ["Waiting on you", "waiting", ["Pick a direction"]],
    ["Don't", "dont", ["push"]],
  ]);
});

test("procedure steps come from the Steps section", () => {
  const body = "Intro\n\n## Use when\nAlways\n\n## Steps\n1. Build\n2. Test\n- Ship\n\n## Checks\n- It runs";
  assert.deepEqual(procedureSteps(body), ["Build", "Test", "Ship"]);
  assert.deepEqual(procedureSteps("1. Only\n2. Two"), ["Only", "Two"]);
});

// ---------------------------------------------------------------------------
// Who learned it

test("learned from: you, an agent, the curator, a CLI's own memory; the task from evidence", () => {
  assert.deepEqual(learnedFrom(note({ name: "a", learnedBy: "you" })).who, { kind: "you" });
  assert.deepEqual(learnedFrom(note({ name: "s", learnedBy: null, author: "curator", sources: ["runner:codex"] })).who, { kind: "curator", runner: "codex" });
  const agent = learnedFrom(note({ name: "b", learnedBy: "agent:term-7", author: "terminal:term-7", evidence: ["record:x", "task:task-55#2"] }));
  assert.deepEqual(agent, { who: { kind: "agent", terminal: "term-7" }, task: { id: "task-55", try: "2" } });
  assert.deepEqual(learnedFrom(note({ name: "c", learnedBy: "curator:claude", evidence: ["check:task-9#line"] })), {
    who: { kind: "curator", runner: "claude" },
    task: { id: "task-9", try: "line" },
  });
  assert.deepEqual(learnedFrom(note({ name: "d", learnedBy: null, author: "terminal:t2" })).who, { kind: "agent", terminal: "t2" });
  assert.deepEqual(learnedFrom(note({ name: "e", native: "claude-memory", learnedBy: null, author: "claude-memory" })).who, { kind: "cli", cli: "claude-memory" });
});

test("a live note lists the outdated notes it replaced, in the same layer only", () => {
  const notes = [
    note({ name: "new" }),
    note({ name: "old", status: "outdated", replacedBy: "new" }),
    note({ name: "older", status: "outdated", replacedBy: "new" }),
    note({ name: "orphan", status: "outdated", replacedBy: "gone" }),
    note({ name: "elsewhere", scope: "you", status: "outdated", replacedBy: "new" }),
  ];
  const map = replacedBy(notes);
  assert.deepEqual([...map.keys()], ["new"]);
  assert.deepEqual(map.get("new")!.map((n) => n.name), ["old", "older"]);
});

// ---------------------------------------------------------------------------
// What an agent started with

const brief = (items: Array<[string, string, boolean]>, extra: Partial<LaunchBrief> = {}): LaunchBrief => ({
  at: T1,
  harness: "claude",
  words: 800,
  omitted: 0,
  items: items.map(([scope, name, listed]) => ({ scope: scope as MemoryNote["scope"], name, description: name, native: null, listed })),
  ...extra,
});

test("brief marks: in full, title only, and not given; nobody picked means no marks", () => {
  const marks = briefMarks(brief([["workdesk", "a", false], ["folder", "b", true]]));
  assert.equal(markOf(marks, { scope: "workdesk", name: "a" }), "full");
  assert.equal(markOf(marks, { scope: "folder", name: "b" }), "title");
  assert.equal(markOf(marks, { scope: "folder", name: "c" }), "none");
  assert.equal(markOf(null, { scope: "folder", name: "c" }), null);
  const native = briefMarks({ ...brief([]), items: [{ scope: "folder", name: "x", description: "x", native: "claude-memory", listed: false }] });
  assert.equal(native.size, 0, "a CLI's own memory isn't a layer note");
});

test("given counts per note across agents, and the eye banner's numbers", () => {
  const a = brief([["workdesk", "a", false], ["workdesk", "b", true]]);
  const b = brief([["workdesk", "a", false]]);
  const counts = givenCounts([a, b, null]);
  assert.equal(counts.get("workdesk/a"), 2);
  assert.equal(counts.get("workdesk/b"), 1);
  const all = [note({ name: "a" }), note({ name: "b", status: "outdated" })];
  assert.deepEqual(eyeSummary(a, all), { full: 1, title: 1, goneOutdated: 1 });
});

test("search matches every word, in title, text or name", () => {
  const n = note({ name: "release-steps", description: "How to release", body: "Run pnpm release:mac --local" });
  assert.equal(noteMatches(n, "release local"), true);
  assert.equal(noteMatches(n, "RELEASE steps"), true, "the name's words count");
  assert.equal(noteMatches(n, "release windows"), false);
  assert.equal(noteMatches(n, "   "), true);
});

// ---------------------------------------------------------------------------
// Curator suggestions on the shelf

const item = (partial: Partial<CuratorReviewItem>): CuratorReviewItem => ({
  batch: "b1",
  item: "i1",
  state: "held",
  kind: "decision",
  scope: "workdesk",
  place: { workdeskId: "desk-1", folder: "/repo", worktree: null },
  name: "n",
  description: "d",
  body: "b",
  why: "w",
  quotes: [],
  tasks: [],
  review: null,
  tainted: false,
  replaces: null,
  runner: "claude",
  at: T1,
  error: null,
  ...partial,
});

test("suggestions wait on the layer they'd join, at the picked place; decided ones leave the shelf", () => {
  const items = [
    item({ item: "w" }),
    item({ item: "other-desk", place: { workdeskId: "desk-2", folder: null, worktree: null } }),
    item({ item: "you", scope: "you", place: { workdeskId: "desk-9", folder: null, worktree: null } }),
    item({ item: "f", scope: "folder" }),
    item({ item: "t", scope: "worktree", place: { workdeskId: "desk-1", folder: "/repo", worktree: "/repo-wt" } }),
    item({ item: "done", state: "admitted" }),
    item({ item: "saving", state: "applying" }),
  ];
  const place = { workdeskId: "desk-1", folder: "/repo", worktree: "/repo-wt" };
  assert.deepEqual(proposalsFor(items, "workdesk", place).map((i) => i.item), ["w", "saving"]);
  assert.deepEqual(proposalsFor(items, "you", place).map((i) => i.item), ["you"]);
  assert.deepEqual(proposalsFor(items, "folder", place).map((i) => i.item), ["f"]);
  assert.deepEqual(proposalsFor(items, "worktree", place).map((i) => i.item), ["t"]);
  assert.deepEqual(proposalsFor(items, "worktree", { ...place, worktree: null }), []);
  assert.equal(heldCount(items), 5);
  assert.deepEqual(runPosition(items, items[3]), { index: 4, of: 7 });
});

test("the curator pill: none, blocked, busy, deferred, failed, idle", () => {
  const status = (choice: CuratorSetupStatus["choice"], state: CuratorSetupStatus["curator"]["state"], blocked: string | null = null) =>
    ({ choice, blocked, curator: { state, runner: null, configured: true } }) as unknown as CuratorSetupStatus;
  const agent = { runner: "agent", terminal: "t", cli: "claude" } as const;
  assert.equal(curatorPill(null), "none");
  assert.equal(curatorPill(status({ runner: "none" }, "unconfigured")), "none");
  assert.equal(curatorPill(status(agent, "busy", "gone")), "blocked");
  assert.equal(curatorPill(status(agent, "busy")), "busy");
  assert.equal(curatorPill(status(agent, "deferred")), "deferred");
  assert.equal(curatorPill(status(agent, "failed")), "failed");
  assert.equal(curatorPill(status(agent, "review")), "idle");
});

test("ledger events read as plain sentences", () => {
  const e = (type: LedgerEvent["type"], extra: Partial<LedgerEvent> = {}): LedgerEvent => ({ at: T1, type, scope: "workdesk", note: "x", version: 2, by: "you", ...extra });
  const nameOf = (by: string) => (by === "terminal:t7" ? "Claude 7" : by);
  const titleOf = (name: string) => (name === "new" ? "The new rule" : name);
  const w = memoryWords.ev;
  assert.equal(eventLine(e("admitted"), w, nameOf, titleOf), "You saved it.");
  assert.equal(eventLine(e("proposed", { by: "terminal:t7" }), w, nameOf, titleOf), "Suggested by Claude 7.");
  assert.equal(eventLine(e("superseded", { detail: { replacedBy: "new" } }), w, nameOf, titleOf), "Replaced by “The new rule”.");
  assert.equal(eventLine(e("superseded_inferred", { detail: { replacedBy: "new" } }), w, nameOf, titleOf), "Feynest guessed it was replaced by “The new rule”.");
  assert.equal(eventLine(e("edited"), w, nameOf, titleOf), "Edited (v2).");
  assert.equal(eventLine(e("restored"), w, nameOf, titleOf), "Made current again.");
  assert.equal(eventLine(e("restored", { version: 3, detail: { fromVersion: 1 } }), w, nameOf, titleOf), "Restored v1 as v3.");
  assert.equal(eventLine(e("outcome", { detail: { ok: false } }), w, nameOf, titleOf), "Checked after use: it didn't work.");
});

// ---------------------------------------------------------------------------
// The reads and actions the panel uses

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-memory-panel-"));
  const root = path.join(base, "memory");
  const repo = path.join(base, "repo");
  fs.mkdirSync(repo);
  return { base, repo, store: new MemoryStore(root, path.join(base, "claude"), () => null) };
}

test("keep: an outdated note replaced by another is current again, through the real unsupersede", () => {
  const { store } = setup();
  const place = { workdeskId: "desk-1", folder: null };
  store.write("workdesk", place, { name: "old", kind: "decision", description: "Old rule", body: "one", author: "you" }, T0);
  store.write("workdesk", place, { name: "new", kind: "decision", description: "New rule", body: "two", author: "you", replaces: "old" }, T1);
  const old = store.get("workdesk", place, "old")!;
  assert.equal(old.status, "outdated");
  assert.equal(old.replacedBy, "new");

  assert.equal(applyMemoryAction(store, { action: "keep", filePath: old.filePath!, version: old.version + 5 }).ok, false, "a stale version is a conflict");
  assert.equal(applyMemoryAction(store, { action: "keep", filePath: old.filePath! }).ok, true);
  const kept = store.get("workdesk", place, "old")!;
  assert.equal(kept.status, "active");
  assert.equal(kept.replacedBy, null);
  assert.equal(store.get("workdesk", place, "new")!.status, "active");
  assert.equal(applyMemoryAction(store, { action: "keep", filePath: kept.filePath! }).ok, false, "only an outdated, replaced note can be kept");
});

test("restore-version brings an earlier version back as a new one; the detail lists versions and events", () => {
  const { store } = setup();
  const place = { workdeskId: "desk-1", folder: null };
  const { filePath } = store.write("workdesk", place, { name: "rule", kind: "decision", description: "Rule", body: "one", author: "you" }, T0);
  store.write("workdesk", place, { name: "rule", kind: "decision", description: "Rule", body: "two", author: "you" }, T1);
  assert.equal(applyMemoryAction(store, { action: "restore-version", filePath: filePath!, from: 0 }).ok, false);
  assert.deepEqual(applyMemoryAction(store, { action: "restore-version", filePath: filePath!, from: 1 }), { ok: true, version: 3 });
  assert.equal(store.get("workdesk", place, "rule")!.body, "one");

  const detail = readNoteDetail(store, filePath)!;
  assert.equal(detail.note.version, 3);
  assert.deepEqual(detail.versions.map((v) => [v.version, v.body]), [
    [2, "two"],
    [1, "one"],
  ]);
  assert.deepEqual(detail.events.map((e) => [e.type, e.version]), [
    ["admitted", 1],
    ["edited", 2],
    ["restored", 3],
  ]);
  assert.equal(detail.curator, null);
  assert.equal(readNoteDetail(store, "/elsewhere/x.md"), null);
});

test("the view carries usage: procedure serves and verified outcomes, keyed by file", () => {
  const { store, repo } = setup();
  const place = { workdeskId: "desk-1", folder: repo };
  const { filePath } = store.write("folder", place, { name: "ship", kind: "procedure", description: "Ship", body: "## Steps\n1. Build", author: "you" }, T0);
  store.recordEvent("folder", place, { type: "served", note: "ship", version: 1, by: "terminal:a" });
  store.recordEvent("folder", place, { type: "served", note: "ship", version: 1, by: "terminal:b" });
  store.recordEvent("folder", place, { type: "outcome", note: "ship", version: 1, by: "you", detail: { verified: true, ok: true } });
  const view = readMemoryView(store, { workdeskId: "desk-1", folder: repo, worktrees: [] });
  const usage = view.usage?.[filePath!];
  assert.ok(usage);
  assert.equal(usage!.served, 2);
  assert.equal(usage!.verified, 1);
  assert.equal(usage!.worked, 1);
});

test("curator review items: one workdesk's suggestions with cited words and task numbers", () => {
  const episode = {
    id: "ep1",
    scope: { workdesk: "desk-1", folder: null, worktree: null },
    task: { id: "task-58", n: 58, try: 1 },
    agents: [],
    outcome: "accepted",
    corrections: [{ at: T0, text: "use opencode for the testing", ref: "record:r1" }],
    decisions: [],
    checks: [],
    environment: { repo: null, branch: null, tools: {} },
    evidence: ["record:r1", "task:task-58#1"],
    gaps: [],
    webTainted: false,
    assembled_at: T0,
  };
  const proposal = (name: string) => ({ kind: "decision", scope: "workdesk", name, description: name, body: "b", evidence: ["record:r1"], runner: "claude", why: "You said so" });
  const snapshot = {
    batches: [
      {
        batch: {
          id: "b1",
          items: [
            { id: "i1", state: "held", expectedVersion: 0, validation: { outcome: "held", reason: "", proposal: proposal("first") } },
            { id: "i2", state: "rejected", expectedVersion: 0, validation: { outcome: "rejected", reason: "bad", proposal: proposal("refused") } },
          ],
        },
        place: { workdeskId: "desk-1", folder: null },
        episodes: [episode],
      },
      { batch: { id: "b2", items: [{ id: "i3", state: "held", expectedVersion: 0, validation: { outcome: "held", reason: "", proposal: proposal("elsewhere") } }] }, place: { workdeskId: "desk-2", folder: null }, episodes: [] },
    ],
    audit: [
      { at: T1, type: "proposed", by: "curator:claude", batch: "b1", item: "i1" },
      { at: T2, type: "admitted", by: "you", batch: "b2", item: "i3" },
    ],
  } as unknown as CuratorSnapshot;
  const reviews = reviewItems(snapshot, "desk-1", new Date(T2));
  assert.deepEqual(reviews.items.map((i) => i.item), ["i1"], "a refused proposal and another workdesk's stay out");
  assert.deepEqual(reviews.items[0].quotes, [{ text: "use opencode for the testing", at: T0 }]);
  assert.deepEqual(reviews.items[0].tasks, [{ id: "task-58", n: 58, try: 1 }]);
  assert.deepEqual(reviews.today, { proposed: 1, saved: 0, rejected: 0 });
  assert.deepEqual(reviews.log.map((l) => l.type), ["proposed"]);
  assert.equal(curatorWhy(snapshot, "i1")?.why, "You said so");
  assert.equal(curatorWhy(snapshot, "nope"), null);
});
