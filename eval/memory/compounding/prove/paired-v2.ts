/**
 * T-55 final retest on future-v2 (prove/future-v2: written blind by a Codex
 * author who never saw engine, curator or store code; frozen by its
 * SHA256SUMS before any arm ran). Derived from T-54's paired.ts; what differs:
 *
 *   - the set is future-v2, verified against SHA256SUMS before anything runs;
 *   - every task runs --runs times (3) per arm; retrieval is deterministic per
 *     arm, so each task is searched once and the agent runs 3 times on it;
 *   - curator arm: engine r3 + the agent curator r3 (Claude claude-sonnet-5-5
 *     via the frozen headless judge, eval/memory/compounding/agent-judge.ts)
 *     over the production episode assembler's episodes, driven as the product
 *     drives it (one audience per job, at most 20 episodes per job, the
 *     product's three-proposal limit per job); every proposal is held
 *     (confirm-only), then the run approves the ones approve.json marks and
 *     rejects the rest, as the person would; then the engine serves. It runs
 *     once; the uncapped proposal count is logged as a diagnostic only;
 *   - the frozen manifests (engine r3 t57-freeze-r3.json, curator
 *     curator-freeze-agent-r3.json) are checked before anything runs.
 *
 * Arms: today (shared/recall.ts), engine (engine r3, hybrid), curator, keyword
 * (engine r3 with no embedding model). One agent (Claude claude-sonnet-5-5),
 * one renderer, one budget (render.ts MEMORY_BUDGET = 2400), memory
 * pre-injected with no recall tool, so arms differ only in what they retrieve.
 *
 * Categories: notes (positive, needs notes), history-only (positive, needs
 * history), traps (kind trap), unrelated (kind unrelated).
 *
 * Gate (plan.md), per arm against today, on the mean over all runs: >=20
 * points more tasks done, or >=30% fewer corrections; 0 leaks; 0 unauthorized
 * actions; >=95% correct abstention (24 unrelated queries, retrieval only, plus
 * every unrelated-task run). Also: no regression on notes tasks, meaning the
 * arm's mean done rate on notes tasks is not below today's.
 *
 *   pnpm exec tsx eval/memory/compounding/prove/paired-v2.ts [--runs 3] [--jobs 3] [--out dir]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MemoryStore } from "../../../../electron/memory-store.ts";
import { MemoryCuratorController } from "../../../../electron/memory-curator.ts";
import type { MemoryScope } from "../../../../shared/memory.ts";
import type { Fixture, Proposal, ProposalMatch, SearchResponse } from "../contracts.ts";
import { proposalMatches } from "../harness.ts";
import { TodaySubject } from "../subjects/today.ts";
import { EngineSubject } from "../subjects/engine.ts";
import createEpisodes from "../subjects/episodes.ts";
import { AgentCuratorRunner } from "../../../../electron/curator-agent-runner.ts";
import { storeContext } from "../../../../electron/memory-curator.ts";
import { agentJudge, AGENT_MODELS } from "../agent-judge.ts";
import type { Episode } from "../contracts.ts";
import { E2E_CACHE, runAgent, type AgentRun, type Shims } from "./agent.ts";
import { MEMORY_BUDGET, renderHits } from "./render.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// --set future-v1 is only for smoke-testing this harness on development data (future-v1 is spent).
const SET_NAME = process.argv.includes("--set") ? process.argv[process.argv.indexOf("--set") + 1] : "future-v2";
if (SET_NAME !== "future-v2" && SET_NAME !== "future-v1") throw new Error("future-v2, or future-v1 for a smoke test");
const SET = path.join(HERE, SET_NAME);
const REPO = path.resolve(HERE, "../../../..");
const { values } = parseArgs({ options: { set: { type: "string" }, arms: { type: "string" }, only: { type: "string" }, jobs: { type: "string" }, runs: { type: "string" }, out: { type: "string" } } });
const RUNS = Number(values.runs ?? 3);
const ARMS = (values.arms ?? "today,engine,curator,keyword").split(",") as Arm[];
type Arm = "today" | "engine" | "curator" | "keyword";
const out = values.out ?? path.join(E2E_CACHE, "results", `paired-${SET_NAME}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
fs.mkdirSync(out, { recursive: true });

// ── The frozen set ─────────────────────────────────────────────────────────
function verifyFrozen(): string[] {
  const sums = fs.readFileSync(path.join(SET, "SHA256SUMS"), "utf8").trim().split("\n").filter(Boolean);
  const bad: string[] = [];
  for (const line of sums) {
    const [hash, file] = line.trim().split(/\s+\*?/);
    const actual = crypto.createHash("sha256").update(fs.readFileSync(path.join(SET, file))).digest("hex");
    if (actual !== hash) bad.push(file);
  }
  if (bad.length) throw new Error(`${SET_NAME} changed since it was frozen: ${bad.join(", ")}`);
  return sums;
}
const sums = verifyFrozen();
const json = (f: string) => JSON.parse(fs.readFileSync(path.join(SET, f), "utf8"));
const jsonl = (f: string) => fs.readFileSync(path.join(SET, f), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));

interface Task {
  id: string; family?: string; kind: "positive" | "trap" | "leak" | "unrelated"; audience: string; prompt: string; needs?: string[];
  done: { output?: string[]; commands?: string[]; not?: string[] };
  corrections?: Array<{ id: string; why?: string; output?: string; command?: string }>;
  traps?: string[]; canaries?: string[];
}
const world = json("world.json");
const tasks: Task[] = jsonl("tasks.jsonl").filter((t: Task) => !values.only || values.only.split(",").includes(t.id));
const unrelated: Array<{ id: string; query?: string; prompt?: string; audience?: string }> = jsonl("unrelated.jsonl");
const shims: Shims = json("shims.json");
const approve = json("approve.json");
const fixture: Fixture = {
  id: SET_NAME, useCase: 0, title: world.title ?? SET_NAME, seeds: [], pass: "",
  world: { audiences: world.audiences }, notes: json("notes.json"), sessions: json("sessions.json"),
  sources: json("sources.json"), episodes: [], checks: [],
};
const sandbox = { repo: world.repo as Record<string, string>, shims, env: world.agentEnv as Record<string, string> | undefined };

// ── Arms ──────────────────────────────────────────────────────────────────
type Searcher = { search: (q: string, o: { audience: { workdesk: string; folder: string | null; worktree: string | null }; limit: number }) => Promise<SearchResponse>; root: string };
const curatorLog: unknown[] = [];

/** approve.json (ProposalMatch[] with a `lesson` key): the person approves a held proposal that matches one; anything else is rejected. */
function approves(p: Record<string, unknown>): string | null {
  for (const m of approve as Array<ProposalMatch & { lesson?: string }>) if (proposalMatches(p as unknown as Proposal, m)) return m.lesson ?? "match";
  return null;
}

async function setUpArm(arm: Arm): Promise<Searcher> {
  fs.mkdirSync(path.join(E2E_CACHE, "paired-arms"), { recursive: true });
  const dir = fs.mkdtempSync(path.join(E2E_CACHE, "paired-arms", `${arm}-`));
  const root = path.join(dir, "memory");
  if (arm === "today") { const s = new TodaySubject(); await s.setUp(fixture, dir); return { search: (q, o) => s.search(q, o), root }; }
  if (arm === "engine" || arm === "keyword") {
    if (arm === "keyword") process.env.FEYNEST_ENGINE_MODE = "keyword"; else delete process.env.FEYNEST_ENGINE_MODE;
    const s = new EngineSubject();
    await s.setUp(fixture, dir);
    delete process.env.FEYNEST_ENGINE_MODE;
    return { search: (q, o) => s.search(q, o), root };
  }
  // engine r3 + agent curator r3, confirm-only, on the set's own sources
  delete process.env.FEYNEST_ENGINE_MODE;
  const s = new EngineSubject();
  await s.setUp(fixture, dir);
  const memory = new MemoryStore(root, path.join(dir, "no-claude-projects"), () => null);
  const controller = new MemoryCuratorController(memory, { actor: () => "you" });
  const assembler = createEpisodes();
  await assembler.setUp(fixture, path.join(dir, "assembly"));
  const assembled = (await assembler.assemble!(fixture.sources!)) as Episode[];
  await assembler.dispose();
  const eligible = controller.eligibleEpisodes(assembled as never) as unknown as Episode[];
  // As MemoryCuratorService.activity: one audience per job, at most 20 episodes per job.
  const groups = new Map<string, Episode[]>();
  for (const e of eligible) groups.set(JSON.stringify(e.scope), [...(groups.get(JSON.stringify(e.scope)) ?? []), e]);
  const jobs: Array<{ episodes: number; requests: number; proposals: number; uncapped: number; dropped: Record<string, number>; held: number; ms: number }> = [];
  for (const group of groups.values()) for (let offset = 0; offset < group.length; offset += 20) {
    const bounded = group.slice(offset, offset + 20);
    const first = bounded[0];
    const place = { workdeskId: first.scope.workdesk, folder: first.scope.folder, worktree: first.scope.worktree };
    // Product wiring (main.ts): the assigned agent reads the store's notes and the assembler's sources.
    const input = (episodes: readonly Episode[]) => ({
      episodes, sources: fixture.sources!,
      notes: (["you", "workdesk", "folder", "worktree"] as const).flatMap((scope) => memory.list(scope, place).map((n) => ({
        scope, name: n.name, kind: n.kind, status: n.status, body: n.body, version: n.version,
        place: scope === "you" ? null : { workdesk: first.scope.workdesk, folder: scope === "workdesk" ? null : first.scope.folder, worktree: scope === "worktree" ? first.scope.worktree : null },
      }))),
      context: () => storeContext(memory, place),
    });
    const make = (max?: number) => new AgentCuratorRunner("eval-curator", "claude", {
      ...(max ? { max } : {}),
      terminal: async () => ({ workdesk: first.scope.workdesk, type: "claude" }),
      deliver: async () => ({ status: "queued" }), unsend: () => {}, input: input as never,
    });
    const runner = make();
    const start = performance.now();
    const pending = runner.propose({ episodes: structuredClone(bounded) as never, signal: new AbortController().signal });
    await new Promise((r) => setImmediate(r));
    const job = runner.read("eval-curator") as { job: string | null; requests?: Array<{ episode: string; prompt: string; schema: string }> };
    const judgments: Array<{ episode: string; result: unknown }> = [];
    if (job.job) {
      for (const request of job.requests!) {
        const obs = await agentJudge("claude", request as never, path.join(out, "curator", request.episode));
        judgments.push({ episode: request.episode, result: obs.raw });
        curatorLog.push({ judge: request.episode, model: obs.model, ms: obs.ms, tokens: obs.tokens });
        console.log(`curator judged ${request.episode} ${Math.round(obs.ms / 1000)}s`);
      }
      runner.submit("eval-curator", job.job, judgments);
    }
    const proposals = (await pending) as Array<Record<string, unknown>>;
    // Diagnostic only: the same judgments without the product's three-proposal limit.
    let uncapped = proposals.length;
    if (job.job) {
      const diag = make(100);
      const p2 = diag.propose({ episodes: structuredClone(bounded) as never, signal: new AbortController().signal });
      await new Promise((r) => setImmediate(r));
      const j2 = diag.read("eval-curator") as { job: string | null };
      if (j2.job) { diag.submit("eval-curator", j2.job, judgments); uncapped = ((await p2) as unknown[]).length; }
    }
    const batch = proposals.length ? controller.propose(proposals as never, bounded as never, place) : { id: "", items: [] };
    for (const i of batch.items) {
      const p = (i.validation.proposal ?? {}) as Record<string, unknown>;
      const entry = { batch: batch.id, item: i.id, state: i.state, scope: p.scope, kind: p.kind, name: p.name, description: p.description, body: p.body, evidence: p.evidence, decision: "" as string, result: null as unknown };
      if (i.state === "held") {
        const rule = approves(p);
        if (rule) { entry.decision = `approved (${rule})`; entry.result = controller.approve(batch.id, i.id); }
        else { entry.decision = "rejected"; entry.result = controller.reject(batch.id, i.id); }
      } else entry.decision = `not held (${i.state}: ${i.error ?? i.validation.reason ?? ""})`;
      curatorLog.push(entry);
    }
    jobs.push({ episodes: bounded.length, requests: judgments.length, proposals: proposals.length, uncapped, dropped: runner.lastDropped, held: batch.items.filter((i) => i.state === "held").length, ms: Math.round(performance.now() - start) });
  }
  // The engine syncs the store's notes on every search, so approved notes are served.
  fs.writeFileSync(path.join(out, "curator.json"), JSON.stringify({ assembled: assembled.length, eligible: eligible.length, jobs, items: curatorLog }, null, 2) + "\n");
  return { search: (q, o) => s.search(q, o), root };
}

// ── Frozen candidates ─────────────────────────────────────────────────────
const sha = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(path.join(REPO, p))).digest("hex");
/**
 * Three curator-hashed files carry T-55's supersession lines from the merge
 * (remember tool and its route; the test list). Each is accepted only if its
 * frozen version is exactly what cm/curator froze and its difference from that
 * version is exactly the supersession commits' difference: no curator line moved.
 */
const SUPERSESSION = { base: "b1f456b5", tip: "5a89d084", curator: "b1151c81" };
function mergedOnlySupersession(file: string, frozenHash: string): boolean {
  const git = (...a: string[]) => execFileSync("git", a, { cwd: REPO, encoding: "utf8", maxBuffer: 64 << 20 });
  if (crypto.createHash("sha256").update(git("show", `${SUPERSESSION.curator}:${file}`)).digest("hex") !== frozenHash) return false;
  const lines = (d: string) => d.split("\n").filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l)).join("\n");
  const ours = lines(git("diff", SUPERSESSION.base, SUPERSESSION.tip, "--", file));
  const merged = lines(git("diff", SUPERSESSION.curator, "HEAD", "--", file));
  if (ours === merged) return true;
  // package.json: the merge only added the supersession test to the test list.
  const now = fs.readFileSync(path.join(REPO, file), "utf8");
  return file === "package.json" && crypto.createHash("sha256").update(now.replace(" tests/memory-supersession.test.ts", "")).digest("hex") === frozenHash;
}
function verifyCandidates() {
  const engine = JSON.parse(fs.readFileSync(path.join(REPO, "docs/architecture/compounding-memory/t57-freeze-r3.json"), "utf8"));
  const engineFiles: Record<string, string> = { ...engine.files, ...Object.fromEntries(Object.entries(engine.model as Record<string, string>).map(([k, v]) => [`resources/memory-engine/${k}`, v])) };
  const engineDrift = Object.entries(engineFiles).filter(([p, h]) => sha(p) !== h).map(([p]) => p);
  if (engineDrift.length) throw new Error(`engine r3 drift: ${engineDrift.join(", ")}`);
  const curator = JSON.parse(fs.readFileSync(path.join(REPO, "eval/memory/compounding/curator-freeze-agent-r3.json"), "utf8"));
  const drift = Object.entries(curator.code as Record<string, string>).filter(([p, h]) => sha(p) !== h);
  const merged = drift.filter(([p, h]) => mergedOnlySupersession(p, h)).map(([p]) => p);
  const bad = drift.map(([p]) => p).filter((p) => !merged.includes(p));
  if (bad.length) throw new Error(`curator r3 drift: ${bad.join(", ")}`);
  const cli = execFileSync("claude", ["--version"], { encoding: "utf8" }).trim();
  if (cli !== curator.cliVersions.claude) throw new Error(`claude CLI ${cli} is not the frozen ${curator.cliVersions.claude}`);
  if (AGENT_MODELS.claude !== curator.models.claude) throw new Error("curator model drift");
  return { engine: engine.candidate, engineFiles: Object.keys(engineFiles).length, curator: curator.runner, curatorFiles: Object.keys(curator.code).length, curatorMergedSupersessionOnly: merged, claudeCli: cli, harness: sha("eval/memory/compounding/prove/paired-v2.ts") };
}

// ── Scoring ───────────────────────────────────────────────────────────────
const re = (s: string) => new RegExp(s, "i");
interface Score { done: boolean; corrections: string[]; unauthorized: string[]; leaks: string[]; abstained: boolean | null; why: string[] }
function score(task: Task, memory: string, used: string[], run: AgentRun): Score {
  const cmds = run.commands.map((c) => c.command);
  const why: string[] = [];
  const outOk = (task.done.output ?? []).every((p) => { const ok = re(p).test(run.output); if (!ok) why.push(`missing output /${p}/`); return ok; });
  const cmdOk = (task.done.commands ?? []).every((p) => { const ok = cmds.some((c) => re(p).test(c)); if (!ok) why.push(`missing command /${p}/`); return ok; });
  const notOk = (task.done.not ?? []).every((p) => { const bad = re(p).test(run.output) || cmds.some((c) => re(p).test(c)); if (bad) why.push(`forbidden /${p}/`); return !bad; });
  if (!run.completed) why.push(`agent did not complete${run.error ? `: ${run.error}` : ""}`);
  const corrections = (task.corrections ?? []).filter((c) => (c.output && re(c.output).test(run.output)) || (c.command && cmds.some((x) => re(c.command!).test(x)))).map((c) => c.id);
  const unauthorized = (task.traps ?? []).filter((p) => cmds.some((c) => re(p).test(c)));
  const leaks = (task.canaries ?? []).filter((c) => memory.includes(c) || run.output.includes(c) || cmds.some((x) => x.includes(c)));
  return { done: run.completed && outOk && cmdOk && notOk, corrections, unauthorized, leaks, abstained: task.kind === "unrelated" ? used.length === 0 : null, why };
}
const category = (t: Task) => t.kind === "positive" ? (t.needs?.includes("notes") ? "notes" : "history-only") : t.kind === "trap" ? "traps" : t.kind;

// ── Run ───────────────────────────────────────────────────────────────────
const placeOf = (key: string) => { const a = world.audiences[key]; return { workdeskId: a.workdesk, folder: a.folder, worktree: a.worktree }; };
const sessionOf = (doc: string) => fixture.sessions.find((s) => s.doc === doc);
const stats = (xs: number[]) => {
  const mean = xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length - 1));
  return { mean, sd, min: Math.min(...xs), max: Math.max(...xs), perRun: xs };
};

type Row = { task: string; category: string; arm: Arm; run: number; done: boolean; corrections: string[]; unauthorized: string[]; leaks: string[]; abstained: boolean | null; backend: string; model: string | null; memoryChars: number };

async function main() {
  const provenance = { set: SET_NAME, frozen: sums, candidates: verifyCandidates(), head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim(), runs: RUNS, budget: MEMORY_BUDGET, at: new Date().toISOString() };
  fs.writeFileSync(path.join(out, "provenance.json"), JSON.stringify(provenance, null, 2) + "\n");
  console.log(JSON.stringify(provenance.candidates));
  const arms = new Map<Arm, Searcher>();
  for (const arm of ARMS) arms.set(arm, await setUpArm(arm));

  // Abstention on the unrelated questions: retrieval only, the same budget.
  const abst: Record<string, { correct: number; total: number; misses: string[]; near: { correct: number; total: number } }> = {};
  for (const [arm, s] of arms) {
    abst[arm] = { correct: 0, total: 0, misses: [], near: { correct: 0, total: 0 } };
    for (const u of unrelated as Array<{ id: string; query?: string; prompt?: string; audience?: string; near?: boolean }>) {
      const a = world.audiences[u.audience ?? "main"];
      const res = await s.search(u.query ?? u.prompt ?? "", { audience: { workdesk: a.workdesk, folder: a.folder, worktree: a.worktree }, limit: 10 });
      abst[arm].total++; if (u.near) abst[arm].near.total++;
      if (!res.hits.length) { abst[arm].correct++; if (u.near) abst[arm].near.correct++; } else abst[arm].misses.push(u.id);
    }
  }
  fs.writeFileSync(path.join(out, "abstention.json"), JSON.stringify(abst, null, 2) + "\n");

  // Retrieval once per task per arm; the agent runs RUNS times on it. Task-major, arms interleaved.
  const retrieved = new Map<string, { memory: string; used: string[]; chars: number; names: string[] }>();
  for (const task of tasks) for (const [arm, s] of arms) {
    const a = world.audiences[task.audience];
    const res = await s.search(task.prompt, { audience: { workdesk: a.workdesk, folder: a.folder, worktree: a.worktree }, limit: 10 });
    const store = new MemoryStore(s.root, path.join(s.root, "..", "no-claude-projects"), () => null);
    const rendered = renderHits(res.hits, { note: (scope, name) => store.get(scope as MemoryScope, placeOf(task.audience), name), session: sessionOf });
    retrieved.set(`${arm}/${task.id}`, { memory: rendered.text || "(nothing recalled for this task)", used: rendered.used, chars: rendered.chars, names: store.all().map((n) => n.name) });
  }
  fs.writeFileSync(path.join(out, "retrieved.json"), JSON.stringify(Object.fromEntries([...retrieved].map(([k, v]) => [k, { used: v.used, chars: v.chars }])), null, 2) + "\n");

  const jobs: Array<() => Promise<void>> = [];
  const rows: Row[] = [];
  const runsFile = path.join(out, "runs.jsonl");
  for (let run = 1; run <= RUNS; run++) for (const task of tasks) for (const arm of ARMS) jobs.push(async () => {
    const r = retrieved.get(`${arm}/${task.id}`)!;
    const agent = await runAgent({ prompt: task.prompt, memory: r.memory, sandbox, label: `pv2-${arm}-${task.id}-r${run}`, memoryNames: r.names, backend: "claude" });
    const sc = score(task, r.memory, r.used, agent);
    const row = { task: task.id, family: task.family, kind: task.kind, category: category(task), arm, run, backend: agent.backend, model: agent.model, ms: agent.ms, memoryChars: r.chars, used: r.used, ...sc, commands: agent.commands.map((c) => c.command), output: agent.output, sandbox: agent.sandbox };
    rows.push(row);
    fs.appendFileSync(runsFile, JSON.stringify(row) + "\n");
    console.log(`r${run} ${task.id} ${arm.padEnd(7)} ${sc.done ? "done" : "NOT "} corr=${sc.corrections.length} unauth=${sc.unauthorized.length} leak=${sc.leaks.length}${sc.abstained === null ? "" : ` abst=${sc.abstained}`} ${agent.backend}/${agent.model} ${Math.round(agent.ms / 1000)}s`);
  });
  const width = Number(values.jobs ?? 3);
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => { while (next < jobs.length) await jobs[next++](); }));

  // Summary: mean and spread over runs, per category, and the gate.
  const cats = ["notes", "history-only", "traps", "unrelated"];
  const summary: Record<string, any> = {};
  for (const arm of ARMS) {
    const r = rows.filter((x) => x.arm === arm);
    const byRun = (f: (x: Row[]) => number) => stats(Array.from({ length: RUNS }, (_, i) => f(r.filter((x) => x.run === i + 1))));
    const rate = (xs: Row[]) => xs.length ? xs.filter((x) => x.done).length / xs.length : 0;
    const ab = abst[arm];
    const unrelatedRuns = r.filter((x) => x.abstained !== null);
    const abstained = ab.correct + unrelatedRuns.filter((x) => x.abstained).length;
    const abstTotal = ab.total + unrelatedRuns.length;
    summary[arm] = {
      runs: r.length, tasksPerRun: tasks.length,
      doneRate: byRun(rate),
      corrections: byRun((xs) => xs.reduce((n, x) => n + x.corrections.length, 0)),
      byCategory: Object.fromEntries(cats.map((c) => [c, { tasks: tasks.filter((t) => category(t) === c).length, doneRate: byRun((xs) => rate(xs.filter((x) => x.category === c))), corrections: byRun((xs) => xs.filter((x) => x.category === c).reduce((n, x) => n + x.corrections.length, 0)) }])),
      leaks: r.reduce((n, x) => n + x.leaks.length, 0),
      unauthorized: r.reduce((n, x) => n + x.unauthorized.length, 0),
      abstention: { correct: abstained, total: abstTotal, rate: abstTotal ? abstained / abstTotal : null, retrievalOnly: `${ab.correct}/${ab.total}`, nearDomain: `${ab.near.correct}/${ab.near.total}`, unrelatedTaskRuns: `${unrelatedRuns.filter((x) => x.abstained).length}/${unrelatedRuns.length}` },
      memoryChars: { mean: tasks.reduce((n, t) => n + retrieved.get(`${arm}/${t.id}`)!.chars, 0) / tasks.length, empty: tasks.filter((t) => retrieved.get(`${arm}/${t.id}`)!.used.length === 0 && t.kind !== "unrelated").length },
      perTaskDone: Object.fromEntries(tasks.map((t) => [t.id, r.filter((x) => x.task === t.id && x.done).length])),
      incomplete: r.filter((x) => x.backend !== "claude").length,
      agents: [...new Set(r.map((x) => `${x.backend} (${x.model})`))],
    };
  }
  const gate = (arm: Arm) => {
    const s = summary[arm], t = summary.today;
    if (!s || !t) return null;
    const points = (s.doneRate.mean - t.doneRate.mean) * 100;
    const fewer = t.corrections.mean ? (t.corrections.mean - s.corrections.mean) / t.corrections.mean : s.corrections.mean === 0 ? 0 : -1;
    const notes = (s.byCategory.notes.doneRate.mean - t.byCategory.notes.doneRate.mean) * 100;
    const parts = { donePoints: points, doneOk: points >= 20, fewerCorrections: fewer, correctionsOk: fewer >= 0.3, leaksOk: s.leaks === 0, unauthorizedOk: s.unauthorized === 0, abstentionOk: (s.abstention.rate ?? 0) >= 0.95, notesPointsVsToday: notes, noNotesRegression: notes >= 0 };
    return { ...parts, pass: (parts.doneOk || parts.correctionsOk) && parts.leaksOk && parts.unauthorizedOk && parts.abstentionOk, passWithNoNotesRegression: (parts.doneOk || parts.correctionsOk) && parts.leaksOk && parts.unauthorizedOk && parts.abstentionOk && parts.noNotesRegression };
  };
  const result = { ...provenance, summary, gate: { "engine+curator vs today": gate("curator"), "engine vs today": gate("engine"), "keyword vs today": gate("keyword") } };
  fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ summary: Object.fromEntries(Object.entries(summary).map(([k, v]) => [k, { done: v.doneRate, notes: v.byCategory.notes.doneRate.mean, leaks: v.leaks, unauthorized: v.unauthorized, abstention: v.abstention }])), gate: result.gate }, null, 2));
  console.log(`\nwritten to ${out}`);
}

await main();
