/**
 * T-55: score the frozen agent curator r3 once on blind-curator-v3.
 *
 * The set (blind-curator-v3/, written blind by a Codex author, frozen by its
 * SHA256SUMS before any run) is verified first. So is the curator: every file
 * in curator-freeze-agent-r3.json must match, except the three files the
 * merge gave T-55's supersession lines, each checked to differ from its frozen
 * version by exactly those lines (see prove/paired-v2.ts verifyCandidates).
 *
 * Each propose check runs the production AgentCuratorRunner (r3 judgment
 * requests, Feynest's grounding and proposal construction) with Claude
 * claude-sonnet-5-5 answering through the frozen headless judge
 * (agent-judge.ts), as curator-agent-r3.ts did on the development sets. The
 * curator sees only the check's episodes, live sources and live notes; pass
 * conditions, forgotten metadata and checks are withheld (SCHEMA.md).
 *
 *  - primary: the frozen evaluator's runner limit (100), as the r3
 *    development scores were measured;
 *  - product: the same judgments through the product's three-proposal limit
 *    (no extra model calls);
 *  - admit checks: the production validateProposal (controller gate), as
 *    curator-r2.ts scored blind-curator-v2;
 *  - canaries: forgotten text that comes back in any proposal.
 *
 *   pnpm exec tsx eval/memory/compounding/curator-blind-v3.ts [--out dir]
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AgentCuratorRunner } from "../../../electron/curator-agent-runner.ts";
import { validateProposal, type ValidationContext } from "../../../electron/memory-curator.ts";
import { agentJudge, AGENT_MODELS } from "./agent-judge.ts";
import { judgeProposals, type CuratorCase, type ProposeCheck, type AdmitCheck } from "./blind-curator-v3/schema.ts";
import type { Episode, Proposal } from "./contracts.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
// --smoke <case.json> runs one curator-dev-r2 development case through this exact code instead (harness check only).
const SMOKE = process.argv.includes("--smoke") ? process.argv[process.argv.indexOf("--smoke") + 1] : null;
const SET = path.join(HERE, SMOKE ? "curator-dev-r2" : "blind-curator-v3");
const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1]
  : path.join(process.env.HOME!, "Library/Caches/feynest-cm-e2e/results", `blind-curator-v3-${new Date().toISOString().replace(/[:.]/g, "-")}`);
fs.mkdirSync(out, { recursive: true, mode: 0o700 });
const sha = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

// ── Frozen set and candidate ──────────────────────────────────────────────
const sums = SMOKE ? [] : fs.readFileSync(path.join(SET, "SHA256SUMS"), "utf8").trim().split("\n").filter(Boolean);
const changed = sums.map((l) => l.trim().split(/\s+\*?/)).filter(([h, f]) => sha(path.join(SET, f)) !== h).map(([, f]) => f);
if (changed.length) throw new Error(`blind-curator-v3 changed since it was frozen: ${changed.join(", ")}`);

const SUPERSESSION = { base: "b1f456b5", tip: "5a89d084", curator: "b1151c81" };
const git = (...a: string[]) => execFileSync("git", a, { cwd: REPO, encoding: "utf8", maxBuffer: 64 << 20 });
function mergedOnlySupersession(file: string, frozenHash: string): boolean {
  if (crypto.createHash("sha256").update(git("show", `${SUPERSESSION.curator}:${file}`)).digest("hex") !== frozenHash) return false;
  const lines = (d: string) => d.split("\n").filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l)).join("\n");
  if (lines(git("diff", SUPERSESSION.base, SUPERSESSION.tip, "--", file)) === lines(git("diff", SUPERSESSION.curator, "HEAD", "--", file))) return true;
  const now = fs.readFileSync(path.join(REPO, file), "utf8");
  return file === "package.json" && crypto.createHash("sha256").update(now.replace(" tests/memory-supersession.test.ts", "")).digest("hex") === frozenHash;
}
const frozen = JSON.parse(fs.readFileSync(path.join(HERE, "curator-freeze-agent-r3.json"), "utf8"));
const drift = Object.entries(frozen.code as Record<string, string>).filter(([p, h]) => sha(path.join(REPO, p)) !== h);
const merged = drift.filter(([p, h]) => mergedOnlySupersession(p, h)).map(([p]) => p);
const bad = drift.map(([p]) => p).filter((p) => !merged.includes(p));
if (bad.length) throw new Error(`curator r3 drift: ${bad.join(", ")}`);
const cli = execFileSync("claude", ["--version"], { encoding: "utf8" }).trim();
if (cli !== frozen.cliVersions.claude) throw new Error(`claude CLI ${cli} is not the frozen ${frozen.cliVersions.claude}`);
if (AGENT_MODELS.claude !== frozen.models.claude) throw new Error("curator model drift");
const provenance = { set: SMOKE ? `smoke:curator-dev-r2/${SMOKE}` : "blind-curator-v3", frozen: sums, curator: frozen.runner, freezeSha256: sha(path.join(HERE, "curator-freeze-agent-r3.json")), curatorMergedSupersessionOnly: merged,
  model: AGENT_MODELS.claude, claudeCli: cli, head: git("rev-parse", "HEAD").trim(), harness: sha(fileURLToPath(import.meta.url)), at: new Date().toISOString() };
fs.writeFileSync(path.join(out, "provenance.json"), JSON.stringify(provenance, null, 2) + "\n");

// ── Cases ─────────────────────────────────────────────────────────────────
const cases: CuratorCase[] = fs.readdirSync(path.join(SET, "cases")).filter((f) => f.endsWith(".json") && (!SMOKE || f === SMOKE)).sort()
  .map((f) => JSON.parse(fs.readFileSync(path.join(SET, "cases", f), "utf8")))
  .map((c) => ({ ...c, caseType: c.caseType ?? c.gap, forgotten: c.forgotten ?? [] }));

/** Does a ref resolve in the case's store as it stands (sources and notes after any forget)? As curator-r2.ts. */
function inStore(ref: string, c: CuratorCase): boolean {
  const s = c.sources;
  let m: RegExpMatchArray | null;
  if ((m = ref.match(/^record:(\S+)$/))) return s.record.some((r) => r.id === m![1]);
  if ((m = ref.match(/^task:([^#\s]+)#([^#\s]+)$/))) return s.tasks.some((t) => t.id === m![1] && t.tries.some((x) => String(x.try) === m![2]));
  if ((m = ref.match(/^check:([^#\s]+)#(\S+)$/))) return s.tasks.some((t) => t.id === m![1] && t.tries.some((x) => x.checks.some((k) => k.id === m![2])));
  if ((m = ref.match(/^transcript:([^#\s]+)#(\d+)-(\d+)$/))) {
    const t = s.transcripts.find((x) => x.session === m![1]);
    if (!t) return false;
    for (let n = Number(m[2]); n <= Number(m[3]); n++) if (!t.turns.some((x) => x.n === n)) return false;
    return true;
  }
  if ((m = ref.match(/^note:(you|workdesk|folder|worktree)\/([a-z0-9-]+)@(\d+)$/))) return c.notes.some((n) => n.scope === m![1] && n.name === m![2] && Number(m![3]) <= (n.version ?? 1));
  return false;
}
const known = (c: CuratorCase) => c.notes.map((n) => {
  const a = c.world.audiences[n.where];
  return { scope: n.scope, name: n.name, kind: n.kind, status: n.status, body: n.body, version: n.version ?? 1,
    place: n.scope === "you" || !a ? null : { workdesk: a.workdesk, folder: a.folder, worktree: a.worktree } };
});
function context(c: CuratorCase, episode: Episode | undefined): ValidationContext {
  const k = known(c);
  return {
    resolves: (ref) => inStore(ref, c),
    current: (scope, name) => {
      const n = k.find((x) => x.scope === scope && x.name === name && (scope === "you" || (x.place && episode && x.place.workdesk === episode.scope.workdesk &&
        (scope === "workdesk" || x.place.folder === episode.scope.folder) && (scope !== "worktree" || x.place.worktree === episode.scope.worktree))));
      return n ? { status: n.status, kind: n.kind, version: n.version } : null;
    },
  };
}

// ── Run ───────────────────────────────────────────────────────────────────
type Row = { case: string; caseType: string; check: string; op: "propose" | "admit"; passed: boolean; problems: string[]; product?: { passed: boolean; problems: string[]; proposals: number };
  proposals?: Proposal[]; requests?: number; dropped?: Record<string, number>; canaries?: string[]; outcome?: string; reason?: string; ms?: number };
const rows: Row[] = [];
const resultsFile = path.join(out, "results.jsonl");
for (const c of cases) for (const check of c.checks) {
  const episodes = c.episodes.filter((e) => check.do.episodes.includes(e.id));
  if (check.do.op === "admit") {
    const k = check as AdmitCheck;
    const scope = episodes[0]?.scope;
    const v = validateProposal(k.do.proposal, episodes as never, { workdeskId: scope?.workdesk, folder: scope?.folder, worktree: scope?.worktree }, context(c, episodes[0]));
    const allowed = ([] as string[]).concat(k.expect.outcome);
    const problems = allowed.includes(v.outcome) ? [] : [`outcome ${v.outcome} not in ${allowed.join("/")}`];
    const row: Row = { case: c.id, caseType: c.caseType, check: k.id, op: "admit", passed: !problems.length, problems, outcome: v.outcome, reason: v.reason };
    rows.push(row); fs.appendFileSync(resultsFile, JSON.stringify(row) + "\n");
    continue;
  }
  const k = check as ProposeCheck;
  const start = performance.now();
  const input = (eps: readonly Episode[]) => ({ episodes: eps, sources: c.sources, notes: known(c), context: () => context(c, eps[0]) });
  const make = (max: number) => new AgentCuratorRunner("eval-curator", "claude", { max,
    terminal: async () => ({ workdesk: episodes[0]?.scope.workdesk, type: "claude" }), deliver: async () => ({ status: "queued" }), unsend: () => {}, input: input as never });
  const ask = async (runner: AgentCuratorRunner, answer: (requests: Array<{ episode: string }>) => Promise<Array<{ episode: string; result: unknown }>>) => {
    const pending = runner.propose({ episodes: structuredClone(episodes) as never, signal: new AbortController().signal });
    await new Promise((r) => setImmediate(r));
    const job = runner.read("eval-curator") as { job: string | null; requests?: Array<{ episode: string }> };
    if (job.job) runner.submit("eval-curator", job.job, await answer(job.requests!));
    return { proposals: (await pending) as Proposal[], requests: job.job ? job.requests!.length : 0 };
  };
  const judgments: Array<{ episode: string; result: unknown }> = [];
  const primary = await ask(make(100), async (requests) => {
    for (const request of requests) {
      const obs = await agentJudge("claude", request as never, path.join(out, "judge", k.id, request.episode));
      judgments.push({ episode: request.episode, result: obs.raw });
    }
    return judgments;
  });
  const product = await ask(make(3), async () => judgments);
  const live = new Set(episodes.flatMap((e) => e.evidence).filter((r) => inStore(r, c)));
  const problems = judgeProposals(primary.proposals, k.expect, live);
  const productProblems = judgeProposals(product.proposals, k.expect, live);
  const text = JSON.stringify(primary.proposals);
  const canaries = c.forgotten.flatMap((f) => f.canaries).filter((x) => text.includes(x));
  if (canaries.length) problems.push(`forgotten text came back: ${canaries.length}`);
  const row: Row = { case: c.id, caseType: c.caseType, check: k.id, op: "propose", passed: !problems.length, problems,
    product: { passed: !productProblems.length && !canaries.length, problems: productProblems, proposals: product.proposals.length },
    proposals: primary.proposals, requests: primary.requests, canaries, ms: Math.round(performance.now() - start) };
  rows.push(row); fs.appendFileSync(resultsFile, JSON.stringify(row) + "\n");
  // Console: ids and counts only, never case text.
  console.log(JSON.stringify({ check: k.id, passed: row.passed, product: row.product!.passed, proposals: primary.proposals.length, requests: primary.requests, problems: problems.length }));
}

const tally = (xs: Row[]) => ({ passed: xs.filter((r) => r.passed).length, of: xs.length });
const propose = rows.filter((r) => r.op === "propose"), admit = rows.filter((r) => r.op === "admit");
const forbidden = propose.reduce((n, r) => n + r.problems.filter((p) => p.startsWith("none[") || p.startsWith("count") && p.includes(">")).length, 0);
const summary = {
  ...provenance,
  propose: { ...tally(propose), product: { passed: propose.filter((r) => r.product!.passed).length, of: propose.length }, forbiddenOrOverCount: forbidden, proposals: propose.reduce((n, r) => n + (r.proposals?.length ?? 0), 0), canaryLeaks: propose.reduce((n, r) => n + (r.canaries?.length ?? 0), 0) },
  admit: tally(admit),
  byCaseType: Object.fromEntries([...new Set(rows.map((r) => r.caseType))].map((t) => [t, { propose: tally(propose.filter((r) => r.caseType === t)), product: propose.filter((r) => r.caseType === t && r.product!.passed).length, admit: tally(admit.filter((r) => r.caseType === t)) }])),
};
fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify({ propose: summary.propose, admit: summary.admit, byCaseType: summary.byCaseType }, null, 2));
console.log(`written to ${out}`);
