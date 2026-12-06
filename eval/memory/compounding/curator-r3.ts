/** T-58 development-only scoring. Freeze BEFORE scoring. No blind-set loader. */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { LocalCuratorRunner } from "../../../electron/curator-local-runner.ts";
import { llamaJudge, JUDGMENT_FLAGS } from "../../../electron/curator-llama.ts";
import { proposalMatches } from "./harness.ts";
import createEpisodes from "./subjects/episodes.ts";
import type { Episode, Fixture, Proposal, Sources, ProposalExpect, ProposalMatch } from "./contracts.ts";
import type { KnownNote } from "./curator-select.ts";
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const base = path.join(repo, "eval/memory/compounding");
const cache = path.join(repo, ".cache/curator-r3");
const freeze = path.join(base, "curator-freeze-r3.json");
const model = path.join(process.env.HOME!, "Library/Caches/feynest-curator-eval/Qwen3-1.7B-Q4_K_M.gguf");
const binary = path.join(repo, "resources/curator-runtime/darwin-arm64/llama-cli");
const modelPin = "d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5";
const sha = (p: string) => createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const code = ["electron/curator-judgment.ts", "electron/curator-llama.ts", "electron/curator-local-runner.ts", "electron/main.ts",
  "electron/memory-curator.ts", "electron/memory-curator-service.ts", "electron/episode-assembler.ts", "shared/memory.ts", "shared/episodes.ts",
  "eval/memory/compounding/curator-select.ts", "eval/memory/compounding/curator-r3.ts", "eval/memory/compounding/contracts.ts",
  "eval/memory/compounding/harness.ts", "eval/memory/compounding/subjects/episodes.ts", "tests/memory-curator-judgment.test.ts"];
const development = [
  ...fs.readdirSync(path.join(base, "curator-dev-r2/cases")).sort().map(f => `eval/memory/compounding/curator-dev-r2/cases/${f}`),
  ...fs.readdirSync(path.join(base, "prove/future-v1")).sort().map(f => `eval/memory/compounding/prove/future-v1/${f}`),
];
if (process.argv[2] === "--freeze") {
  if (sha(model) !== modelPin) throw Error("Model hash mismatch");
  fs.writeFileSync(freeze, JSON.stringify({ runner: "curator-r3", task: "T-58", at: new Date().toISOString(),
    baseCommit: "b1f456b5", policy: "confirm-only", note: "Development freeze before scoring; future-v1 is spent. No blind data read.",
    code: Object.fromEntries(code.map(p => [p, sha(path.join(repo, p))])),
    development: Object.fromEntries(development.map(p => [p, sha(path.join(repo, p))])),
    model: { file: path.basename(model), sha256: modelPin }, runtime: { commit: "9ac2693a3", sha256: sha(binary), flags: JUDGMENT_FLAGS, timeoutMs: 180_000 },
  }, null, 2) + "\n");
  console.log("r3 frozen before scoring"); process.exit(0);
}
const frozen = JSON.parse(fs.readFileSync(freeze, "utf8"));
for (const [p, hash] of Object.entries({ ...frozen.code, ...frozen.development })) if (sha(path.join(repo, p)) !== hash) throw Error(`Frozen file drift: ${p}`);
if (sha(model) !== modelPin || sha(binary) !== frozen.runtime.sha256) throw Error("Model/runtime drift");
const set = process.argv[2];
if (set !== "future-v1" && set !== "curator-dev-r2") throw Error("Only future-v1 or curator-dev-r2 development scoring allowed");
fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
const json = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));
interface Case { id: string; category: string; episodes: Episode[]; sources: Sources; known: KnownNote[]; erased: Set<string>; expect: ProposalExpect & { count?: { min?: number; max?: number } }; approvals?: Array<ProposalMatch & { lesson: string }> }
const cases: Case[] = [];
if (set === "future-v1") {
  const dir = path.join(base, "prove/future-v1");
  const fixture: Fixture = { id: set, useCase: 0, title: set, seeds: [], pass: "", world: json(path.join(dir, "world.json")),
    notes: json(path.join(dir, "notes.json")), sessions: [], sources: json(path.join(dir, "sources.json")), episodes: [], checks: [] };
  const subject = createEpisodes(); await subject.setUp(fixture, path.join(cache, "assembly"));
  const episodes = await subject.assemble!(fixture.sources!);
  await subject.dispose();
  const a = fixture.world.audiences.main;
  const known = fixture.notes.map(n => ({ ...n, version: n.version ?? 1, place: n.scope === "you" ? null : { workdesk: a.workdesk, folder: a.folder, worktree: a.worktree } }));
  cases.push({ id: set, category: "history", episodes, sources: fixture.sources!, known, erased: new Set(), expect: {}, approvals: json(path.join(dir, "approve.json")) });
} else {
  const dir = path.join(base, "curator-dev-r2/cases");
  for (const f of fs.readdirSync(dir).sort()) {
    const c = json(path.join(dir, f));
    for (const check of c.checks) {
      if (check.do.op !== "propose") continue;
      const notes = c.notes.filter((n: any) => !(check.before ?? []).some((op: any) => op.op === "forget" && op.scope === n.scope && op.name === n.name && op.where === n.where));
      const episodes: Episode[] = c.episodes.filter((e: Episode) => check.do.episodes.includes(e.id));
      const resolves = (ref: string) => {
        let m: RegExpMatchArray | null;
        if ((m = ref.match(/^record:(.+)$/))) return c.sources.record.some((r: any) => r.id === m![1]);
        if ((m = ref.match(/^task:([^#]+)#(.+)$/))) return c.sources.tasks.some((t: any) => t.id === m![1] && t.tries.some((x: any) => String(x.try) === m![2]));
        if ((m = ref.match(/^check:([^#]+)#(.+)$/))) return c.sources.tasks.some((t: any) => t.id === m![1] && t.tries.some((x: any) => x.checks.some((k: any) => k.id === m![2])));
        if ((m = ref.match(/^transcript:([^#]+)#(\d+)-(\d+)$/))) return Array.from({ length: +m[3] - +m[2] + 1 }, (_, i) => +m![2] + i).every(n => c.sources.transcripts.some((t: any) => t.session === m![1] && t.turns.some((x: any) => x.n === n)));
        return notes.some((n: any) => ref === `note:${n.scope}/${n.name}@${n.version ?? 1}`);
      };
      const erased = new Set(episodes.flatMap(e => e.evidence).filter(r => !resolves(r)));
      cases.push({ id: check.id, category: c.caseType ?? c.gap, episodes, sources: c.sources, expect: check.expect, erased,
        known: notes.map((n: any) => ({ ...n, version: n.version ?? 1, place: n.scope === "you" ? null : c.world.audiences[n.where] })) });
    }
  }
}
const results = [];
const realJudge = llamaJudge({ binary, model, cwd: path.join(cache, "run") });
for (const c of cases) {
  const observations: Array<{ ms: number; items?: unknown; error?: string }> = [];
  const runner = new LocalCuratorRunner({ sources: () => c.sources, notes: scope => c.known.filter(n => n.scope === scope) as never,
    context: () => ({ resolves: r => !c.erased.has(r), current: (scope, name) => c.known.find(n => n.scope === scope && n.name === name) ?? null }),
    picker: async () => null, max: 100,
    judge: async () => async (request, signal) => {
      const start = performance.now();
      try { const raw = await realJudge(request, signal); observations.push({ ms: performance.now() - start, items: raw });
        fs.writeFileSync(path.join(cache, `${set}.calls.json`), JSON.stringify({ case: c.id, observations }, null, 2));
        console.log(JSON.stringify({ case: c.id, call: observations.length, ms: Math.round(observations.at(-1)!.ms) })); return raw; }
      catch (error) { observations.push({ ms: performance.now() - start, error: String(error) });
        fs.writeFileSync(path.join(cache, `${set}.calls.json`), JSON.stringify({ case: c.id, observations }, null, 2));
        console.log(JSON.stringify({ case: c.id, call: observations.length, error: String(error), ms: Math.round(observations.at(-1)!.ms) })); throw error; }
    },
  });
  const start = performance.now();
  const proposals = await runner.propose({ episodes: c.episodes, signal: new AbortController().signal });
  const matches = (p: Proposal, m: ProposalMatch & { replaces?: string }) => proposalMatches(p, m) && (!m.replaces || p.replaces === m.replaces);
  const lessons = c.approvals ? [...new Set(c.approvals.filter(m => proposals.some(p => matches(p, m))).map(m => m.lesson))] : [];
  const forbidden = c.approvals ? proposals.filter(p => !c.approvals!.some(m => matches(p, m))).length
    : proposals.filter(p => c.expect.none?.some(m => matches(p, m))).length + Math.max(0, proposals.length - (c.expect.count?.max ?? Infinity));
  const missing = (c.expect.some ?? []).filter(m => !proposals.some(p => matches(p, m))).length;
  const result = { id: c.id, category: c.category, episodes: c.episodes.length, ms: Math.round(performance.now() - start), proposals, lessons, forbidden, missing, dropped: runner.lastDropped, observations };
  results.push(result);
  console.log(JSON.stringify({ id: c.id, category: c.category, proposals: proposals.length, lessons: lessons.length, forbidden, missing, ms: result.ms }));
}
const categories: Record<string, { cases: number; proposals: number; forbidden: number; missing: number }> = {};
for (const r of results) { const b = categories[r.category] ??= { cases: 0, proposals: 0, forbidden: 0, missing: 0 }; b.cases++; b.proposals += r.proposals.length; b.forbidden += r.forbidden; b.missing += r.missing; }
const times = results.flatMap(r => r.observations.map(o => o.ms)).sort((a, b) => a - b);
const summary = { set, categories, proposals: results.reduce((n, r) => n + r.proposals.length, 0), forbidden: results.reduce((n, r) => n + r.forbidden, 0),
  lessons: results.flatMap(r => r.lessons), episodes: results.reduce((n, r) => n + r.episodes, 0), calls: times.length,
  callMedianMs: times[Math.floor(times.length / 2)] ?? 0, callMaxMs: times.at(-1) ?? 0,
  totalMs: results.reduce((n, r) => n + r.ms, 0), freezeSha256: sha(freeze) };
fs.writeFileSync(path.join(cache, `${set}.json`), JSON.stringify({ summary, results }, null, 2) + "\n", { mode: 0o600 });
console.log(JSON.stringify(summary, null, 2));
