import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { historyStatements, judgmentRequest, proposalsFromJudgment, type JudgmentInput } from "../electron/curator-judgment";
import { LocalCuratorRunner } from "../electron/curator-local-runner";
const fixture = JSON.parse(fs.readFileSync("eval/memory/compounding/curator-dev-r2/cases/dev-proc-retry.json", "utf8"));
const input = (): JudgmentInput => ({ episodes: structuredClone(fixture.episodes), sources: structuredClone(fixture.sources), notes: [], context: () => ({ resolves: () => true }) });
const judgment = (overrides = {}) => ({ items: [{ basis: "Correction with a witnessed successful retry", ref: "record:r-3-1", durable: true, retracted: false, temporary: false, duplicate: false, permission: false, scope: "folder", kind: "procedure", description: "Seed database with pinned runtime pnpm exec tsx", replaces: "", steps: ["Use pnpm exec tsx scripts/seed.ts", "so the pinned runtime runs it."], ...overrides }] });
test("r3 constructs ordered multi-step evidence with witnessed retry check; remains held", () => {
  const i = input();
  const text = "Run pnpm install. Then use pnpm exec tsx scripts/seed.ts. Stop if seeding fails.";
  i.sources!.record[0].text = text;
  i.episodes[0].corrections[0].text = text;
  const r = proposalsFromJudgment(judgment({ steps: ["Run pnpm install.", "Then use pnpm exec tsx scripts/seed.ts.", "Stop if seeding fails."] }), i, i.episodes[0]);
  assert.deepEqual(r.dropped, []);
  assert.equal(r.proposals.length, 1);
  assert.match(r.proposals[0].body, /1\. Run pnpm install\. \[record:r-3-1\]\n2\. Then use pnpm exec tsx scripts\/seed.ts\. \[record:r-3-1\]\n3\. Stop if seeding fails\./);
  assert.match(r.proposals[0].body, /## Checks\nSeed rows present\n\n## Stop if/);
  assert.ok(r.proposals[0].evidence.includes("task:K-3#2"));
});
test("r3 fails closed for missing, extra and mistyped judgment fields", () => {
  const i = input();
  for (const raw of [null, { items: [] , admitted: true }, { items: [{ ref: "record:r-3-1" }] }, judgment({ durable: "true" })]) {
    assert.equal(proposalsFromJudgment(raw, i, i.episodes[0]).proposals.length, 0);
  }
});
test("r3 semantic exclusion flags each suppress a proposal", () => {
  const i = input();
  for (const flag of ["retracted", "temporary", "duplicate", "permission"]) assert.equal(proposalsFromJudgment(judgment({ [flag]: true }), i, i.episodes[0]).proposals.length, 0);
  assert.equal(proposalsFromJudgment(judgment({ durable: false }), i, i.episodes[0]).proposals.length, 0);
});
test("r3 rejects invented, reordered, foreign and erased procedure evidence", () => {
  for (const overrides of [{ steps: ["pnpm delete everything"] }, { steps: ["runtime runs it.", "Use pnpm"] }, { ref: "record:unknown" }, { scope: "you" }, { replaces: "unknown" }]) {
    const i = input(); assert.equal(proposalsFromJudgment(judgment(overrides), i, i.episodes[0]).proposals.length, 0);
  }
  const i = input(); i.context = () => ({ resolves: r => r !== "record:r-3-1" });
  assert.equal(historyStatements(i).length, 0);
  assert.equal(proposalsFromJudgment(judgment(), i, i.episodes[0]).proposals.length, 0);
});
test("r3 cannot use approval, injected, agent or web sources as user evidence", () => {
  for (const overrides of [{ kind: "approval" }, { actor: "agent" }, { injected: true }, { kind: "web-read" }]) {
    const i = input(); Object.assign(i.sources!.record[0], overrides);
    assert.equal(historyStatements(i).length, 0);
  }
  const i = input(); i.episodes[0].webTainted = true;
  assert.equal(historyStatements(i).length, 0);
});
test("r3 requires a live witnessed successful check", () => {
  for (const change of ["failed", "erased", "unseen"]) {
    const i = input();
    if (change === "failed") i.episodes[1].outcome = "dropped";
    if (change === "erased") i.context = () => ({ resolves: r => !r.startsWith("check:") });
    if (change === "unseen") i.episodes[1].checks[0].how = "says";
    assert.equal(proposalsFromJudgment(judgment(), i, i.episodes[0]).proposals.length, 0);
  }
});
test("r3 prompt includes later retraction and active notes for model judgment", () => {
  const i = input(); i.sources!.record.push({ id: "later", at: "2026-12-02", kind: "user-message", actor: "you", text: "That seed advice is withdrawn." });
  i.episodes[1].evidence.push("record:later");
  const r = judgmentRequest(i, i.episodes[0]);
  assert.match(r.prompt, /seed advice is withdrawn/);
  assert.match(r.prompt, /retracted/);
  assert.equal(JSON.parse(r.schema).additionalProperties, false);
});
test("r3 local runner does not fall back to r2 on invalid model output or cancellation", async () => {
  const i = input(); let calls = 0;
  const runner = new LocalCuratorRunner({ sources: () => i.sources, notes: () => [], context: () => ({}), picker: async () => { throw Error("legacy path used"); }, judge: async () => async () => { calls++; return { bad: true }; } });
  assert.deepEqual(await runner.propose({ episodes: i.episodes, signal: new AbortController().signal }), []);
  assert.equal(calls, 1);
  assert.equal(runner.lastDropped["invalid judgment schema"], 1);
  const c = new AbortController(); c.abort();
  await assert.rejects(runner.propose({ episodes: i.episodes, signal: c.signal }), /cancelled/);
});

import { parseJudgment } from "../electron/curator-llama";
test("r3 parses response after multiline echoed history, not a prompt blank line", () => {
  const raw = 'banner\n> read these notes\n\n## Steps\nold instruction\n\n{\n  "items": []\n}\n\n[ Prompt: 100 t/s | Generation: 50 t/s ]\nExiting...';
  assert.deepEqual(parseJudgment(raw), { items: [] });
  assert.throws(() => parseJudgment('> prompt\n\n{"items": ['), /isn.t JSON/);
});

test("r3 decoding schema pins refs, replacement names and validator-supported scopes", () => {
  const i = input();
  const s = JSON.parse(judgmentRequest(i, i.episodes[0]).schema).properties.items.items.properties;
  assert.deepEqual(s.ref.enum, ["record:r-3-1"]);
  assert.deepEqual(s.replaces.enum, [""]);
  assert.deepEqual(s.scope.enum, ["folder", "you"]);
  assert.equal(s.steps.items.maxLength, undefined); // b7690 rejects large bounded repetitions.
});


test("agent r3: reconstruct steps across same-task person spans, rejecting foreign or non-person steps", () => {
  const i = input();
  const later = "Check the seeded rows. Stop if any row is missing.";
  i.sources!.record.push({ id: "later-fix", at: "2026-12-02", kind: "user-message", actor: "you", text: later });
  i.episodes[1].evidence.push("record:later-fix");
  const raw = judgment({ steps: ["Use pnpm exec tsx scripts/seed.ts", "Check the seeded rows.", "Stop if any row is missing."] });
  const r = proposalsFromJudgment(raw, i, i.episodes[0]);
  assert.equal(r.proposals.length, 1);
  assert.match(r.proposals[0].body, /2\. Check the seeded rows\. \[record:later-fix\]/);
  assert.ok(r.proposals[0].evidence.includes("record:later-fix"));
  for (const change of ["foreign-task", "agent", "web", "erased"]) {
    const other = structuredClone({ episodes: i.episodes, sources: i.sources });
    const j: JudgmentInput = { ...i, ...other };
    if (change === "foreign-task") j.episodes[1].task!.id = "foreign";
    if (change === "agent") j.sources!.record[1].actor = "agent";
    if (change === "web") j.episodes[1].webTainted = true;
    if (change === "erased") j.context = () => ({ resolves: r => r !== "record:later-fix" });
    assert.equal(proposalsFromJudgment(raw, j, j.episodes[0]).proposals.length, 0, change);
  }
});
