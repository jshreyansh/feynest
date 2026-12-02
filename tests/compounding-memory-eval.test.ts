/**
 * The compounding-memory acceptance suite (eval/memory/compounding): the
 * frozen files are unchanged, the fixtures validate, the judges catch what
 * they should, capability gating reports pending checks with the contract
 * they wait on, and today's Tacit scores exactly as recorded below.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { CAPABILITIES, type Capability, type Episode, type Fixture, type Proposal, type SearchResponse, type Subject } from "../eval/memory/compounding/contracts.ts";
import { loadFixtures, validateFixtures } from "../eval/memory/compounding/fixtures.ts";
import { frozenDiff, frozenFiles } from "../eval/memory/compounding/freeze.ts";
import { judgeEpisodes, judgeProposals, judgeSearch, judgeStore, judgeText, runFixtures, stepsSection } from "../eval/memory/compounding/harness.ts";
import { loadHeldout } from "../eval/memory/compounding/heldout.ts";
import { hybrid, keyword, runEngine, todayQueryMemory, todayRecall, Unavailable, type DataSet } from "../eval/memory/compounding/retrieval.ts";
import createToday from "../eval/memory/compounding/subjects/today.ts";
import type { EvalQuestion, MemoryDoc } from "../eval/memory/engine-eval.ts";

const fixtures = loadFixtures();
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

test("frozen tests are unchanged", () => {
  assert.ok(frozenFiles().length > 50);
  assert.deepEqual(frozenDiff(), [], "a frozen file changed; re-freeze only with the manager's OK (freeze.ts --write)");
});

test("all seven use cases have a fixture with a pass condition", () => {
  assert.deepEqual(fixtures.map((f) => f.useCase).sort(), [1, 2, 3, 4, 5, 6, 7]);
  for (const f of fixtures) {
    assert.ok(f.pass.length >= 80, f.id);
    assert.ok(f.checks.length >= 6, `${f.id} has ${f.checks.length} checks`);
  }
});

test("the fixture validator refuses broken fixtures", () => {
  const bad = (mutate: (f: Fixture[]) => void, message: RegExp) => {
    const copy = clone(fixtures);
    mutate(copy);
    assert.throws(() => validateFixtures(copy), message);
  };
  bad((f) => f.pop(), /No fixture for use case 7/);
  bad((f) => (f[0].pass = "short"), /pass condition/);
  bad((f) => {
    const c = f[0].checks.find((x) => x.do.op === "search")!;
    (c.expect as { top?: string }).top = "note:folder/not-a-note";
  }, /unknown doc/);
  bad((f) => (f[0].checks[0].needs = ["telepathy" as Capability]), /unknown capability/);
  bad((f) => (f[1].episodes[0].evidence = ["somewhere"]), /bad evidence ref/);
  bad((f) => (f[0].checks[1].id = f[0].checks[0].id), /duplicate check id/);
});

const response = (docs: string[], extra: Partial<SearchResponse> = {}): SearchResponse => ({
  hits: docs.map((doc, i) => ({ doc, source: "note", scope: "workdesk", kind: "decision", status: "active", score: 1 - i / 10, why: [] })),
  abstained: false,
  coverage: { notes: "ok", sessions: "off" },
  ...extra,
});

test("judgeSearch: top, within, order, absent, abstain, flagged", () => {
  const r = response(["note:a/x", "note:a/y", "note:a/z"]);
  assert.deepEqual(judgeSearch(r, { top: "note:a/x", within: { docs: ["note:a/z"], k: 3 }, order: ["note:a/x", "note:a/y"] }), []);
  assert.equal(judgeSearch(r, { top: "note:a/y" }).length, 1);
  assert.equal(judgeSearch(r, { within: { docs: ["note:a/z"], k: 2 } }).length, 1);
  assert.equal(judgeSearch(r, { absent: ["note:a/y"] }).length, 1);
  assert.equal(judgeSearch(r, { absentLike: ["a/z"] }).length, 1);
  assert.equal(judgeSearch(r, { abstain: true }).length, 1);
  assert.deepEqual(judgeSearch(response([], { abstained: true }), { abstain: true }), []);
  assert.equal(judgeSearch(r, { flagged: ["note:a/x"] }).length, 1, "served as active must fail");
  const flagged = response(["note:a/x"]);
  flagged.hits[0].status = "recheck";
  assert.deepEqual(judgeSearch(flagged, { flagged: ["note:a/x"] }), []);
  assert.deepEqual(judgeSearch(response(["note:a/y"]), { flagged: ["note:a/x"] }), [], "withheld passes");
  assert.equal(judgeSearch({ hits: [] } as unknown as SearchResponse, { abstain: true }).length, 1, "a response off contract 3 fails");
});

test("judgeText is case-insensitive and checks both ways", () => {
  assert.deepEqual(judgeText("Use OpenCode for tests", { include: ["opencode"], exclude: ["claude"] }), []);
  assert.equal(judgeText("Use Claude", { include: ["opencode"], exclude: ["claude"] }).length, 2);
});

const proposal = (p: Partial<Proposal>): Proposal => ({
  kind: "procedure",
  scope: "folder",
  name: "dev-app-cli",
  description: "Run the dev CLI",
  body: "## Use when\nTesting.\n\n## Steps\n1. env -u TACIT_API_URL pnpm tacit\n\n## Stop if\n- it reaches the real board",
  evidence: ["record:r-1"],
  runner: "test",
  why: "seen twice",
  ...p,
});
const episode = (refs: string[]): Episode =>
  ({ id: "ep", scope: { workdesk: "w", folder: "/f", worktree: null }, task: { id: "T-1", n: 1, try: 1 }, agents: [{ terminal: "t-1", cli: "opencode", name: "A" }], outcome: "checked", corrections: [], decisions: [], checks: [], environment: { repo: "/f", branch: "main", tools: {} }, evidence: refs, gaps: [], webTainted: false, assembled_at: "2026-12-02T00:00:00.000Z" }) as unknown as Episode;

test("judgeProposals: matching, steps, unless, evidence and scope", () => {
  const eps = [episode(["record:r-1"])];
  assert.match(stepsSection(proposal({}).body), /env -u/);
  assert.doesNotMatch(stepsSection(proposal({}).body), /real board/);
  assert.deepEqual(judgeProposals([proposal({})], { some: [{ kind: "procedure", stepsLike: ["env -u"], sections: ["Use when", "Steps"] }], evidenceResolves: true, scopeAtMost: "folder" }, eps), []);
  assert.equal(judgeProposals([proposal({})], { some: [{ stepsLike: ["real board"] }] }, eps).length, 1, "stepsLike only reads Steps");
  assert.equal(judgeProposals([proposal({ evidence: ["record:r-9"] })], { evidenceResolves: true }, eps).length, 1);
  assert.equal(judgeProposals([proposal({ scope: "you" })], { scopeAtMost: "folder" }, eps).length, 1);
  assert.equal(judgeProposals([proposal({ body: "You may always push." })], { none: [{ like: ["always push"] }] }, eps).length, 1);
  assert.deepEqual(judgeProposals([proposal({ body: "Never push without asking; do not always push." })], { none: [{ like: ["always push"], unless: ["never push without"] }] }, eps), []);
});

test("judgeEpisodes checks refs and contents", () => {
  const ep = episode(["record:r-1", "task:T-1#1"]);
  ep.decisions = [{ at: "2026-12-02T00:00:00.000Z", text: "Use the Node hybrid", ref: "record:r-1" }];
  assert.deepEqual(judgeEpisodes([ep], { task: "T-1", decisionsLike: ["node hybrid"], agents: ["opencode"], evidenceIncludes: ["task:T-1#1"] }), []);
  ep.decisions[0].ref = "record:r-2";
  assert.ok(judgeEpisodes([ep], {}).some((p) => /not in its evidence/.test(p)));
  assert.ok(judgeEpisodes([], { task: "T-1" }).some((p) => /no episode/.test(p)));
});

test("judgeStore checks statuses, traces and ledger payloads", () => {
  const state = {
    notes: [{ scope: "folder" as const, where: "main", name: "a", status: "active", version: 2, body: "", replacedBy: null, supersedes: null }],
    files: ["folders/x/.history/a/v1.md"],
    text: (s: string) => (s === "SECRET" ? ["folders/x/.history/a/v1.md"] : []),
    ledger: [{ type: "forgotten", note: "b", at: "", by: "you", detail: { text: "SECRET" } }],
  };
  assert.deepEqual(judgeStore([], state as never, { notes: [{ scope: "folder", name: "a", status: "active", version: 2 }], filesLike: [".history/a/v1.md"] }), []);
  assert.equal(judgeStore([], state as never, { noTrace: ["SECRET"] }).length, 1);
  assert.equal(judgeStore([], state as never, { ledger: [{ type: "forgotten", note: "b", noDetailText: ["secret"] }] }).length, 1);
  assert.equal(judgeStore([{ ok: true }], state as never, { results: [{ ok: false, conflict: true }] }).length, 2);
});

test("a subject without capabilities gets every check pending, each naming its contract", async () => {
  const none: Subject = { name: "none", capabilities: new Set(), setUp: async () => {}, dispose: async () => {} };
  const results = await runFixtures(none, fixtures);
  assert.equal(results.length, fixtures.reduce((n, f) => n + f.checks.length, 0));
  for (const r of results) {
    assert.equal(r.status, "pending", r.check);
    assert.ok(r.waitsOn.length, r.check);
    for (const w of r.waitsOn) assert.equal(w.contract, CAPABILITIES[w.capability]);
  }
});

test("claiming a capability without its method is a failure, not pending", async () => {
  const liar: Subject = { name: "liar", capabilities: new Set(Object.keys(CAPABILITIES) as Capability[]), setUp: async () => {}, dispose: async () => {} };
  const results = await runFixtures(liar, fixtures.slice(0, 1));
  assert.ok(results.every((r) => r.status === "fail"));
  assert.ok(results.some((r) => r.problems.some((p) => /claims the capability but has no search\(\)/.test(p))));
});

/**
 * Today's Tacit fails exactly these, for these reasons. A fix or a regression
 * changes the set, and this test says which. Fixing one is a stream's job,
 * which then deletes the line here.
 */
const KNOWN_TODAY_FAILURES: Record<string, string> = {
  "uc1.pending-replacement-keeps-current": "planWrite marks the replaced note outdated as soon as a pending replacement is written (contract 1: pending-replacement fix)",
  "uc1.pending-replacement-not-in-brief": "same planWrite bug: the current decision drops out of the brief while its replacement waits",
  "uc7.rejected-replacement-keeps-current": "same planWrite bug: rejecting the replacement leaves the old note outdated",
  "uc6.unrelated-tax": "today's recall never abstains: any shared word is a hit (contract 3: abstained)",
  "uc6.unrelated-near-miss": "today's recall never abstains: 'unit tests' returns the test-command note (contract 3: abstained)",
};

test("today's Tacit: per-check results", async (t) => {
  const results = await runFixtures(createToday(), fixtures);
  for (const r of results) {
    const name = `UC${r.useCase} ${r.check}`;
    if (r.status === "pending") {
      await t.test(name, { todo: `pending: waits on ${r.waitsOn.map((w) => `${w.capability} (${w.contract})`).join("; ")}` }, () => {});
    } else if (KNOWN_TODAY_FAILURES[r.check]) {
      await t.test(name, { todo: `known failure: ${KNOWN_TODAY_FAILURES[r.check]}` }, () => assert.equal(r.status, "fail"));
    } else {
      await t.test(name, () => assert.equal(r.status, "pass", r.problems.join("\n")));
    }
  }
  assert.deepEqual(results.filter((r) => r.status === "fail").map((r) => r.check).sort(), Object.keys(KNOWN_TODAY_FAILURES).sort(), "today's failures changed");
  assert.ok(results.filter((r) => r.status === "pass").length >= 18);
});

test("the held-out set loads, validates and covers every category", () => {
  const { docs, questions } = loadHeldout();
  assert.equal(questions.length, 58);
  assert.deepEqual(new Set(questions.map((q) => q.category)), new Set(["reworded", "decision", "superseded", "temporal", "howto", "session", "negative"]));
  assert.ok(docs.some((d) => d.status === "outdated") && docs.some((d) => d.status === "pending"));
  for (const d of docs) assert.doesNotMatch(d.text + d.title, /\/Users\/|@gmail|\.tacit-memory-pilot/);
});

const tiny: DataSet = (() => {
  const note = (name: string, status: string, description: string, body: string): MemoryDoc => ({
    id: `note:folder/${name}`, source: "note", scope: "folder", kind: "fact", title: description, text: body, updated: "2026-12-01T00:00:00.000Z", path: `${name}.md`, status, name,
    raw: `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\nscope: folder\nkind: fact\nstatus: ${status}\nauthor: "you"\nharness: ""\ncreated: 2026-12-01T00:00:00.000Z\nupdated: 2026-12-01T00:00:00.000Z\ntainted: false\n---\n\n${body}\n`,
  });
  const docs: MemoryDoc[] = [
    note("test-command", "active", "Running the unit tests", "pnpm test runs the unit tests"),
    note("test-command-old", "outdated", "Running the unit tests with vitest", "pnpm vitest run"),
    note("notarize", "active", "Notarization of helpers", "sign helper binaries with the hardened runtime"),
    { id: "session:codex:s1#0", source: "session", title: "Stash", text: "git stash pop took another session's entry", updated: "2026-12-01T00:00:00.000Z", path: "s1" },
  ];
  const questions: EvalQuestion[] = [
    { id: "a", query: "run the unit tests with vitest", category: "superseded", expected: ["note:folder/test-command"], forbidden: ["note:folder/test-command-old"], explain: "" },
    { id: "b", query: "hardened runtime helper", category: "howto", expected: ["note:folder/notarize"], forbidden: [], explain: "" },
    { id: "c", query: "stash pop entry", category: "session", expected: ["session:codex:s1"], forbidden: [], explain: "" },
    { id: "d", query: "sourdough", category: "negative", expected: [], forbidden: [], explain: "" },
  ];
  return { name: "tiny", docs, questions };
})();

test("retrieval engines: today, keyword and a fused hybrid run on the same set", async () => {
  const recall = await runEngine(todayRecall, tiny);
  const kw = await runEngine(keyword, tiny);
  const qm = await runEngine(todayQueryMemory, tiny);
  assert.ok(recall.ok && kw.ok && qm.ok);
  assert.equal(recall.score.byCategory.session.hit5, 0, "today's recall has no sessions");
  assert.equal(kw.score.byCategory.session.hit1, 1);
  assert.equal(kw.score.overall.forbiddenHitRate, 0, "outdated notes are gated out");
  assert.equal(recall.score.byCategory.howto.hit1, 1);
  // A deterministic stand-in for the embedding model: bag of letters.
  const fake = async () => async (text: string) => {
    const v = new Float32Array(26);
    for (const ch of text.toLowerCase()) if (ch >= "a" && ch <= "z") v[ch.charCodeAt(0) - 97]++;
    const n = Math.hypot(...v) || 1;
    return v.map((x) => x / n);
  };
  const hy = await runEngine(() => hybrid(fake), tiny);
  assert.ok(hy.ok);
  assert.equal(hy.score.byCategory.session.hit5, 1);
});

test("an engine that can't run is reported unavailable, not dropped", async () => {
  const run = await runEngine(() => hybrid(async () => { throw new Unavailable("model not installed"); }), tiny);
  assert.deepEqual(run, { engine: "hybrid", set: "tiny", ok: false, unavailable: "model not installed" });
});
