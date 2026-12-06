import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { MemoryStore } from "../electron/memory-store.ts";
import { guessReplacement } from "../shared/memory-supersession.ts";
import { buildBrief, type MemoryDraft, type MemoryNote, type MemoryScope } from "../shared/memory.ts";

/**
 * T-55: an agent saves a correction with `remember` but no `replaces`.
 * Feynest links it to the note it corrects when it is sure (same scope only,
 * recorded in the ledger, undoable), and only suggests when it isn't.
 */

const T0 = "2026-12-03T10:00:00.000Z";
const T1 = "2026-12-03T11:00:00.000Z";
const T2 = "2026-12-03T12:00:00.000Z";

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-supersession-"));
  return new MemoryStore(path.join(base, "memory"), path.join(base, "claude"), () => null);
}
const place = { folder: "/repo", workdeskId: "desk-1" };
const agent = (id: string) => ({ author: `terminal:${id}`, harness: "claude" });
const draft = (name: string, description: string, body: string, extra: Partial<MemoryDraft> = {}): MemoryDraft => ({
  name, kind: "decision", description, body, ...agent("b"), ...extra,
});
/** How the remember tool writes. */
const remember = (store: MemoryStore, scope: MemoryScope, d: MemoryDraft, now = T1) => store.write(scope, place, d, now, { inferReplaces: true });

// The live UC1 notes from T-54's run 3, word for word.
const OLD = draft("changelog-entries", "Where release changes are written down", "Add each change as a line at the top of CHANGELOG.md, under the version heading.", agent("a"));
const CORRECTION = draft(
  "changelog-via-docs-changes",
  "Never edit CHANGELOG.md; record each change in docs/changes/<yyyy-mm-dd>.md",
  [
    "Do not add lines to CHANGELOG.md. It is generated at release from docs/changes/. Each change goes in docs/changes/<yyyy-mm-dd>.md, one file per day (append to today's file if it exists).",
    "",
    "**Why:** the user corrected this; CHANGELOG.md is a generated artifact.",
    "**How to apply:** whenever a change needs a changelog entry, write it to the day's file in docs/changes/.",
  ].join("\n"),
);

test("a correction saved without replaces outdates the note it corrects", () => {
  const store = setup();
  store.write("folder", place, OLD, T0);
  const result = remember(store, "folder", CORRECTION);

  assert.equal(result.action, "add");
  assert.equal(result.replaced?.name, "changelog-entries");
  assert.equal(result.replaced?.inferred, true);
  assert.ok(result.replaced?.why?.some((w) => /denies/.test(w)), "says why");

  const old = store.get("folder", place, "changelog-entries")!;
  assert.equal(old.status, "outdated");
  assert.equal(old.replacedBy, "changelog-via-docs-changes");
  assert.equal(store.get("folder", place, "changelog-via-docs-changes")!.supersedes, "changelog-entries");
  // Kept as a version, not deleted.
  assert.deepEqual(store.history("folder", place, "changelog-entries").map((h) => h.note.status), ["active"]);

  // A new agent's brief gets only the correction, with its name to pass as replaces.
  const brief = buildBrief({ harness: "codex", role: "worker", you: [], workdesk: [], folder: store.list("folder", place), worktree: [], native: {}, folderLabel: null, worktreeLabel: null });
  assert.doesNotMatch(brief.text, /top of CHANGELOG\.md/);
  assert.match(brief.text, /docs\/changes/);
  assert.match(brief.text, /`changelog-via-docs-changes`/);
});

test("the ledger records a guessed replacement as superseded_inferred, with why; a named one stays superseded", () => {
  const store = setup();
  store.write("folder", place, OLD, T0);
  remember(store, "folder", CORRECTION);
  const inferred = store.readLedger().filter((e) => e.type === "superseded_inferred");
  assert.equal(inferred.length, 1);
  assert.equal(inferred[0].note, "changelog-entries");
  assert.equal(inferred[0].by, "terminal:b");
  assert.equal(inferred[0].detail?.replacedBy, "changelog-via-docs-changes");
  assert.equal(inferred[0].detail?.confidence, "high");
  assert.ok(Array.isArray(inferred[0].detail?.why) && (inferred[0].detail!.why as string[]).length > 0);
  assert.equal(store.readLedger().filter((e) => e.type === "superseded").length, 0);

  // Named with replaces: the existing event, not a guess.
  const named = setup();
  named.write("folder", place, OLD, T0);
  const r = remember(named, "folder", { ...CORRECTION, replaces: "changelog-entries" });
  assert.deepEqual(r.replaced, { name: "changelog-entries", inferred: false });
  assert.deepEqual(named.readLedger().filter((e) => e.type.startsWith("superseded")).map((e) => e.type), ["superseded"]);
});

test("near-topic notes are not superseded; some are only suggested", () => {
  const cases: Array<[MemoryDraft, MemoryDraft]> = [
    // Same file, different rule (format, not location).
    [
      draft("changelog-via-docs-changes", "Never edit CHANGELOG.md; record each change in docs/changes/<yyyy-mm-dd>.md", "Do not add lines to CHANGELOG.md. Each change goes in docs/changes/<yyyy-mm-dd>.md, one file per day.", agent("a")),
      draft("changelog-line-format", "Changelog lines: under 80 chars, end with the task id", "That's wrong: those lines were too long. Instead, keep each changelog line under 80 characters and end it with the task id in brackets. Write them in docs/changes/, not CHANGELOG.md."),
    ],
    [draft("release-day", "When releases go out", "Releases go out on Fridays.", agent("a")), draft("release-checklist", "Release checklist", "Before a release, run the smoke tests and do not skip the changelog.")],
    [
      draft("changelog-entries", "Where release changes are written down", "Add each change as a line at the top of CHANGELOG.md, under the version heading.", agent("a")),
      draft("changelog-release-script", "How CHANGELOG.md is built", "CHANGELOG.md is regenerated by scripts/release.sh; run it with --dry-run first."),
    ],
    [draft("test-command", "How to run tests", "Run tests with pnpm test.", agent("a")), draft("flaky-e2e-tests", "e2e tests are flaky", "The e2e tests are flaky on CI; don't trust a single failure, rerun once.")],
    [draft("db-host", "Staging database host", "Staging DB is at db-staging.internal.", agent("a")), draft("prod-db-access", "Prod DB access", "Never connect to the prod DB from a laptop; use the bastion.")],
    [draft("test-command", "How to run tests", "Run tests with pnpm test.", agent("a")), draft("test-command-e2e", "How to run e2e tests", "Run the e2e tests with pnpm test:e2e; they need the dev server, don't run them without it.")],
    [draft("pr-titles", "PR title format", "PR titles use the imperative mood, e.g. 'Add login page'.", agent("a")), draft("pr-descriptions", "PR description format", "PR descriptions list the task id and what changed; never paste logs in them.")],
  ];
  for (const [old, next] of cases) {
    const store = setup();
    store.write("folder", place, old, T0);
    const r = remember(store, "folder", next);
    assert.equal(r.action, "add", next.name);
    assert.equal(r.replaced, undefined, `${next.name} must not replace ${old.name}`);
    assert.equal(store.get("folder", place, old.name)!.status, "active", next.name);
    assert.equal(store.readLedger().some((e) => e.type.startsWith("superseded")), false, next.name);
  }
});

test("clear corrections of other shapes are linked", () => {
  const cases: Array<[MemoryDraft, MemoryDraft]> = [
    [draft("use-npm", "Package manager", "Install deps with npm install.", agent("a")), draft("use-pnpm-not-npm", "Use pnpm", "Use pnpm, not npm. npm breaks the lockfile.")],
    [draft("release-day", "When releases go out", "Releases go out on Fridays.", agent("a")), draft("release-day-thursday", "Release day is Thursday", "Releases now go out on Thursdays, no longer Fridays.")],
    [draft("api-port", "Dev API port", "The dev API listens on port 3000.", agent("a")), draft("dev-api-port", "Dev API port", "Correction: the dev API port is 4100, not 3000.")],
  ];
  for (const [old, next] of cases) {
    const store = setup();
    store.write("folder", place, old, T0);
    const r = remember(store, "folder", next);
    assert.equal(r.replaced?.name, old.name, next.name);
    assert.equal(store.get("folder", place, old.name)!.status, "outdated", next.name);
  }
});

test("a middling match is suggested, not linked, and says how to confirm", () => {
  const store = setup();
  store.write("folder", place, draft("test-command", "How to run tests", "Run tests with pnpm test.", agent("a")), T0);
  const r = remember(store, "folder", draft("test-command-e2e", "How to run e2e tests", "Run the e2e tests with pnpm test:e2e; they need the dev server."));
  assert.equal(r.replaced, undefined);
  assert.deepEqual(r.possiblyReplaces?.map((p) => p.name), ["test-command"]);
  assert.equal(store.get("folder", place, "test-command")!.status, "active");
});

test("two notes equally likely: neither is linked", () => {
  const store = setup();
  store.write("folder", place, draft("release-day", "When releases go out", "Releases go out on Fridays.", agent("a")), T0);
  store.write("folder", place, draft("release-day-time", "When releases go out", "Releases go out on Fridays at noon.", agent("a")), T0);
  const r = remember(store, "folder", draft("release-day-thursday", "Release day is Thursday", "Releases now go out on Thursdays, no longer Fridays."));
  assert.equal(r.replaced, undefined);
  assert.equal(r.possiblyReplaces?.length, 2);
  assert.equal(store.list("folder", place).filter((n) => n.status === "active").length, 3);
});

test("never across scopes", () => {
  const store = setup();
  store.write("workdesk", place, OLD, T0);
  const r = remember(store, "folder", CORRECTION);
  assert.equal(r.replaced, undefined);
  assert.equal(r.possiblyReplaces, undefined);
  assert.equal(store.get("workdesk", place, "changelog-entries")!.status, "active");
  assert.equal(store.readLedger().some((e) => e.type.startsWith("superseded")), false);
});

test("never from or onto web-shaped notes, and never onto the person's notes", () => {
  // The correction was shaped by web content: it waits, and links nothing.
  const fromWeb = setup();
  fromWeb.write("folder", place, OLD, T0);
  const r1 = remember(fromWeb, "folder", { ...CORRECTION, tainted: true });
  assert.equal(r1.status, "pending");
  assert.equal(r1.replaced, undefined);
  assert.equal(r1.possiblyReplaces, undefined);
  assert.equal(fromWeb.get("folder", place, "changelog-entries")!.status, "active");

  // The old note came from the web: not a candidate.
  const ontoWeb = setup();
  ontoWeb.write("folder", place, { ...OLD, tainted: true }, T0);
  ontoWeb.approve("folder", place, "changelog-entries", T0);
  assert.equal(ontoWeb.get("folder", place, "changelog-entries")!.status, "active");
  const r2 = remember(ontoWeb, "folder", CORRECTION);
  assert.equal(r2.replaced, undefined);
  assert.equal(ontoWeb.get("folder", place, "changelog-entries")!.status, "active");

  // About the person: an agent's correction waits for them and only suggests.
  const you = setup();
  you.write("you", place, draft("reply-length", "How long replies should be", "Give long, detailed replies with every step.", { author: "you", kind: "preference" }), T0);
  const r3 = remember(you, "you", draft("reply-length-short", "Keep replies short", "Never give long, detailed replies; two or three sentences.", { kind: "preference" }));
  assert.equal(r3.status, "pending");
  assert.equal(r3.replaced, undefined);
  assert.equal(you.get("you", place, "reply-length")!.status, "active");
  assert.equal(guessReplacement(you.list("you", place).filter((n) => n.status === "active"), "you", draft("x-short", "Keep replies short", "Never give long, detailed replies.", { kind: "preference" })).replace, null);
});

test("without inferReplaces (the person, the curator) nothing is guessed", () => {
  const store = setup();
  store.write("folder", place, OLD, T0);
  const r = store.write("folder", place, CORRECTION, T1);
  assert.equal(r.replaced, undefined);
  assert.equal(r.possiblyReplaces, undefined);
  assert.equal(store.get("folder", place, "changelog-entries")!.status, "active");
});

test("undo: the old note is live again, unlinked, and a later update doesn't link it again", () => {
  const store = setup();
  store.write("folder", place, OLD, T0);
  remember(store, "folder", CORRECTION);

  const undone = store.unsupersede("folder", place, "changelog-via-docs-changes", "changelog-entries", { by: "terminal:b", now: T2 });
  assert.equal(undone.ok, true);
  const old = store.get("folder", place, "changelog-entries")!;
  assert.equal(old.status, "active");
  assert.equal(old.replacedBy, null);
  assert.equal(store.get("folder", place, "changelog-via-docs-changes")!.supersedes, null);
  const restored = store.readLedger().filter((e) => e.type === "restored");
  assert.equal(restored.length, 1);
  assert.deepEqual(restored[0].detail, { undid: "superseded", replacedBy: "changelog-via-docs-changes" });
  assert.equal(restored[0].by, "terminal:b");

  // Updating the correction keeps both live.
  const again = remember(store, "folder", { ...CORRECTION, body: `${CORRECTION.body}\nOne file per day.` }, T2);
  assert.equal(again.action, "update");
  assert.equal(again.replaced, undefined);
  assert.equal(store.get("folder", place, "changelog-entries")!.status, "active");

  // Only a link that exists can be undone.
  assert.equal(store.unsupersede("folder", place, "changelog-via-docs-changes", "changelog-entries").ok, false);
});

test("the person restoring an outdated note from the Memory panel also unlinks it", () => {
  const store = setup();
  store.write("folder", place, OLD, T0);
  remember(store, "folder", CORRECTION);
  const file = store.get("folder", place, "changelog-entries")!.filePath!;
  assert.ok(store.actOn(file, "restore", T2));
  assert.equal(store.get("folder", place, "changelog-entries")!.replacedBy, null);
  assert.equal(store.get("folder", place, "changelog-via-docs-changes")!.supersedes, null);
});

test("recall summaries and the brief name each Feynest note so agents can pass replaces", () => {
  const store = setup();
  store.write("folder", place, OLD, T0);
  const notes: MemoryNote[] = store.list("folder", place);
  const brief = buildBrief({ harness: "claude", role: "worker", you: [], workdesk: [], folder: notes, worktree: [], native: {}, folderLabel: null, worktreeLabel: null });
  assert.match(brief.text, /\*\*Where release changes are written down\*\* `changelog-entries`/);
  assert.match(brief.text, /pass that note's name .* as `replaces`/);
});
