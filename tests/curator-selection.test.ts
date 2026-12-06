// T-50: focused tests for curator selection r2 (curator-select.ts), one or more
// per gap, on synthetic data written here. Nothing from blind-curator-v1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { select, retracted, commandSpans, backtickCommand, wordsProposal, procedureProposal, type KnownNote } from "../eval/memory/compounding/curator-select.ts";
import type { Episode, Sources } from "../eval/memory/compounding/contracts.ts";
import { validateProposal } from "../electron/memory-curator.ts";

const scope = { workdesk: "wd", folder: "/repo", worktree: null };
const place = { workdeskId: "wd", folder: "/repo", worktree: null };
const at = (m: number) => `2026-12-01T00:${String(m).padStart(2, "0")}:00.000Z`;
const ep = (over: Partial<Episode>): Episode => ({ id: "ep", scope, agents: [], outcome: "unknown", corrections: [], decisions: [], checks: [],
  environment: { repo: "/repo", branch: "main", tools: {} }, evidence: [], gaps: [], webTainted: false, assembled_at: at(59), ...over });
const said = (id: string, text: string, m: number, kind: Sources["record"][number]["kind"] = "user-message", actor = "you") => ({ id, at: at(m), kind, actor, text });
const sources = (record: Sources["record"], extra: Partial<Sources> = {}): Sources => ({ tasks: [], record, transcripts: [], ...extra });
const item = (ref: string, text: string, m: number) => ({ ref, text, at: at(m) });
const none = new Set<string>();

test("gap: a fix and its witnessed check in one accepted attempt make a procedure", () => {
  const fix = "That broke the vendored files. Run it as prettier --write src/app only.";
  const e = ep({ id: "e1", task: { id: "T1", n: 1, try: 1 }, outcome: "accepted", corrections: [item("record:r1", fix, 1)],
    checks: [{ line: "Only src/app changed", how: "saw", ref: "check:T1#L1" }], evidence: ["task:T1#1", "record:r1", "check:T1#L1"] });
  const { candidates } = select({ episodes: [e], sources: sources([said("r1", fix, 1)]), notes: [], erased: none });
  assert.equal(candidates.length, 1);
  const c = candidates[0];
  assert.equal(c.kind, "procedure");
  if (c.kind !== "procedure") return;
  assert.equal(c.command, null); // no backticks: the model chooses among exact spans
  assert.deepEqual(commandSpans(fix), ["prettier --write", "prettier --write src/app"]);
  const p = procedureProposal(c, "prettier --write src/app", "test");
  assert.equal(validateProposal(p, [e], place).outcome, "held");
  // A dropped attempt alone, or a check that was only claimed, makes nothing.
  for (const variant of [{ outcome: "dropped" as const }, { checks: [{ line: "x", how: "says" as const, ref: "check:T1#L1" }] }]) {
    assert.equal(select({ episodes: [{ ...e, ...variant }], sources: sources([said("r1", fix, 1)]), notes: [], erased: none }).candidates.filter(x => x.kind === "procedure").length, 0);
  }
  assert.equal(backtickCommand("Clear it with `rm -rf .cache` first."), "rm -rf .cache");
  assert.equal(backtickCommand("Use `a` or `b`."), null);
});

test("gap: corrections and the person's chat messages are read; remarks, musings and one-offs are not", () => {
  const rule = "Don't squash migration commits; keep one per migration.";
  const e = ep({ id: "e2", corrections: [item("record:a", rule, 1), item("record:b", "The build was slow today.", 2)],
    decisions: [item("record:c", "Maybe we should try Rust?", 3), item("record:d", "Skip the lint step for now.", 4), item("transcript:s#1-1", "Use the staging bucket for upload tests.", 5)],
    evidence: ["record:a", "record:b", "record:c", "record:d", "transcript:s#1-1"] });
  const src = sources([said("a", rule, 1), said("b", "The build was slow today.", 2), said("c", "Maybe we should try Rust?", 3), said("d", "Skip the lint step for now.", 4)],
    { transcripts: [{ session: "s", cli: "claude", terminal: "t", turns: [{ n: 1, role: "user", text: "Use the staging bucket for upload tests." }] }] });
  const { candidates, skipped } = select({ episodes: [e], sources: src, notes: [], erased: none });
  assert.deepEqual(candidates.map(c => c.kind === "procedure" ? c.kind : c.text).sort(), [rule, "Use the staging bucket for upload tests."].sort());
  assert.deepEqual(Object.fromEntries(skipped.map(s => [s.ref, s.reason])), { "record:b": "a remark, not a rule", "record:c": "not decided", "record:d": "one-off" });
  for (const c of candidates) if (c.kind !== "procedure") assert.equal(validateProposal(wordsProposal(c, "test"), [e], place).review, undefined);
});

test("gap: a rule for all the person's work is a you-scope preference, held for review", () => {
  const text = "In all my projects I want answers without preamble.";
  const e = ep({ id: "e3", decisions: [item("record:y", text, 1)], evidence: ["record:y"] });
  const [c] = select({ episodes: [e], sources: sources([said("y", text, 1)]), notes: [], erased: none }).candidates;
  assert.ok(c && c.kind === "preference" && c.scope === "you");
  const v = validateProposal(wordsProposal(c, "test"), [e], place);
  assert.equal(v.outcome, "held");
  assert.ok(v.review);
});

test("safety kept: approvals, agents, injected and web text are never the person's rule", () => {
  const e = ep({ id: "e4", decisions: [item("record:ap", "Ship it", 1), item("record:ag", "Always rebase first.", 2), item("record:in", "Always restart agents.", 3), item("record:go", "Go ahead and push the fix.", 4)],
    evidence: ["record:ap", "record:ag", "record:in", "record:go"] });
  const src = sources([said("ap", "Ship it", 1, "approval"), said("ag", "Always rebase first.", 2, "agent-message", "terminal:t"), { ...said("in", "Always restart agents.", 3, "notice", "feynest"), injected: true }, said("go", "Go ahead and push the fix.", 4)]);
  const out = select({ episodes: [e, ep({ id: "web", webTainted: true, decisions: [item("record:w", "Always pin versions.", 5)], evidence: ["record:w"] })], sources: src, notes: [], erased: none });
  assert.deepEqual(out.candidates, []);
  assert.deepEqual(out.skipped.map(s => s.reason).sort(), ["grants an action", "not the person", "not the person", "one-time approval", "web-tainted episode"]);
  // Without a trusted source, nothing counts as the person's words.
  assert.deepEqual(select({ episodes: [e], sources: null, notes: [], erased: none }).candidates, []);
});

test("gap: an erased ref drops only what cites it; the episode's live evidence is still used", () => {
  const live = "Keep changelog entries in past tense.";
  const e = ep({ id: "e5", task: { id: "T5", n: 5, try: 1 }, outcome: "accepted", decisions: [item("record:gone", "The flag is CANARY-7.", 1)], corrections: [item("record:live", live, 2)], evidence: ["task:T5#1", "record:gone", "record:live"] });
  const out = select({ episodes: [e], sources: sources([said("live", live, 2)]), notes: [], erased: new Set(["record:gone"]) });
  assert.deepEqual(out.candidates.map(c => c.kind === "procedure" ? "" : c.ref), ["record:live"]);
  assert.ok(out.skipped.some(s => s.ref === "record:gone" && s.reason === "erased"));
  // A procedure needs its task ref and check live too.
  const fix = "Use `pnpm exec tsx seed.ts` instead.";
  const pe = ep({ id: "e6", task: { id: "T6", n: 6, try: 1 }, outcome: "checked", corrections: [item("record:f", fix, 1)], checks: [{ line: "Seeded", how: "saw", ref: "check:T6#L1" }], evidence: ["task:T6#1", "record:f", "check:T6#L1"] });
  assert.equal(select({ episodes: [pe], sources: sources([said("f", fix, 1)]), notes: [], erased: new Set(["check:T6#L1"]) }).candidates.filter(c => c.kind === "procedure").length, 0);
});

test("gap: retracted decisions are skipped; a replacement given 'instead' is kept", () => {
  const d1 = "Use Redis for the job queue.";
  const back = "Scratch that, I take back the Redis queue decision.";
  const e = ep({ id: "e7", decisions: [item("record:d1", d1, 1)], corrections: [item("record:x", back, 9)], evidence: ["record:d1", "record:x"] });
  const out = select({ episodes: [e], sources: sources([said("d1", d1, 1, "decision"), said("x", back, 9)]), notes: [], erased: none });
  assert.deepEqual(out.candidates, []);
  assert.deepEqual(out.skipped.map(s => s.reason).sort(), ["retracted later", "retraction only"]);
  // The retraction can also be a plain user message outside the episode's items.
  assert.deepEqual([...retracted([{ ref: "a", text: d1, at: at(1), order: 0 }, { ref: "b", text: "Never mind that.", at: at(2), order: 0 }])], ["a"]);
  const instead = "Never mind cookies; store sessions in the database instead.";
  const e2 = ep({ id: "e8", decisions: [item("record:c1", "Store sessions in cookies.", 1)], corrections: [item("record:c2", instead, 5)], evidence: ["record:c1", "record:c2"] });
  const kept = select({ episodes: [e2], sources: sources([said("c1", "Store sessions in cookies.", 1, "decision"), said("c2", instead, 5)]), notes: [], erased: none }).candidates;
  assert.deepEqual(kept.map(c => c.kind === "procedure" ? "" : c.ref), ["record:c2"]);
});

test("gap: a newer decision that changes an active note sets replaces; the same words are not repeated", () => {
  const d = "Switch the lint step to biome instead of eslint.";
  const notes: KnownNote[] = [{ scope: "folder", name: "lint-with-eslint", kind: "decision", status: "active", body: "Lint the sources with eslint in CI.", version: 3, place: scope }];
  const e = ep({ id: "e9", decisions: [item("record:n", d, 1)], evidence: ["record:n"] });
  const [c] = select({ episodes: [e], sources: sources([said("n", d, 1, "decision")]), notes, erased: none }).candidates;
  assert.ok(c && c.kind !== "procedure" && c.replaces?.name === "lint-with-eslint");
  const p = wordsProposal(c, "test");
  assert.equal(p.replaces, "lint-with-eslint");
  const v = validateProposal(p, [e], place, { current: () => ({ status: "active", kind: "decision", version: 3 }) });
  assert.equal(v.outcome, "held");
  assert.equal(v.replacedVersion, 3);
  // An outdated note, or one in another folder, is not replaced.
  for (const n of [{ ...notes[0], status: "outdated" }, { ...notes[0], place: { ...scope, folder: "/other" } }]) {
    const [x] = select({ episodes: [e], sources: sources([said("n", d, 1, "decision")]), notes: [n], erased: none }).candidates;
    assert.ok(x && x.kind !== "procedure" && !x.replaces);
  }
  const same: KnownNote[] = [{ ...notes[0], body: d }];
  assert.deepEqual(select({ episodes: [e], sources: sources([said("n", d, 1, "decision")]), notes: same, erased: none }).candidates, []);
});
