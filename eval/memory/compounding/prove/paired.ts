/**
 * T-54 paired comparison on held-out future tasks (prove/future-v1, written
 * blind by a separate author and frozen by its SHA256SUMS before any arm ran).
 *
 * Four arms, one agent, one renderer, one budget (render.ts MEMORY_BUDGET):
 *   today    – today's recall (shared/recall.ts over active notes; no sessions)
 *   engine   – engine eb2e3c24 (hybrid) over the same notes and sessions
 *   curator  – engine + curator: the production episode assembler and local
 *              curator (frozen r2 + Qwen3 via llama-cli) run over the set's
 *              sources; every proposal is held (confirm-only), then the run
 *              approves the ones approve.json marks correct and rejects the
 *              rest, exactly as the person would; then the engine serves
 *   keyword  – the engine with no embedding model (FEYNEST_ENGINE_MODE=keyword)
 *
 * The agent gets only the memory its arm retrieved for the task prompt,
 * pre-injected (no recall tool), so arms differ only in what they retrieve.
 *
 *   pnpm exec tsx eval/memory/compounding/prove/paired.ts [--arms today,engine,curator,keyword] [--only T-01,…] [--jobs 3] [--out dir]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { MemoryStore } from "../../../../electron/memory-store.ts";
import { MemoryCuratorController } from "../../../../electron/memory-curator.ts";
import type { MemoryScope } from "../../../../shared/memory.ts";
import type { Fixture, Proposal, ProposalMatch, SearchResponse } from "../contracts.ts";
import { proposalMatches } from "../harness.ts";
import { TodaySubject } from "../subjects/today.ts";
import { EngineSubject } from "../subjects/engine.ts";
import { IntegratedSubject } from "../subjects/integrated.ts";
import { E2E_CACHE, runAgent, type AgentRun, type Shims } from "./agent.ts";
import { MEMORY_BUDGET, renderHits } from "./render.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SET = path.join(HERE, "future-v1");
const { values } = parseArgs({ options: { arms: { type: "string" }, only: { type: "string" }, jobs: { type: "string" }, out: { type: "string" }, "retrieval-only": { type: "boolean" } } });
const ARMS = (values.arms ?? "today,engine,curator,keyword").split(",") as Arm[];
type Arm = "today" | "engine" | "curator" | "keyword";
const out = values.out ?? path.join(E2E_CACHE, "results", `paired-${new Date().toISOString().replace(/[:.]/g, "-")}`);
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
  if (bad.length) throw new Error(`future-v1 changed since it was frozen: ${bad.join(", ")}`);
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
  id: "future-v1", useCase: 0, title: world.title ?? "future-v1", seeds: [], pass: "",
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
  // engine + curator, confirm-only, on the set's own sources
  delete process.env.FEYNEST_ENGINE_MODE;
  const s = new IntegratedSubject();
  await s.setUp(fixture, dir);
  const episodes = await s.assemble(fixture.sources!);
  await s.propose(episodes);
  const controller = new MemoryCuratorController(new MemoryStore(root, path.join(dir, "no-claude-projects"), () => null), { actor: () => "you" });
  for (const b of controller.list()) for (const i of b.items) {
    const p = (i.validation.proposal ?? {}) as Record<string, unknown>;
    const entry = { batch: b.id, item: i.id, state: i.state, scope: p.scope, kind: p.kind, name: p.name, description: p.description, body: p.body, decision: "" as string, result: null as unknown };
    if (i.state === "held") {
      const rule = approves(p);
      if (rule) { entry.decision = `approved (${rule})`; entry.result = controller.approve(b.id, i.id); }
      else { entry.decision = "rejected"; entry.result = controller.reject(b.id, i.id); }
    } else entry.decision = `not held (${i.state}: ${i.error ?? i.validation.reason ?? ""})`;
    curatorLog.push(entry);
  }
  fs.writeFileSync(path.join(out, "curator.json"), JSON.stringify({ episodes: episodes.length, runs: s.curatorLog, items: curatorLog }, null, 2) + "\n");
  return { search: (q, o) => s.search(q, o), root };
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

// ── Run ───────────────────────────────────────────────────────────────────
const placeOf = (key: string) => { const a = world.audiences[key]; return { workdeskId: a.workdesk, folder: a.folder, worktree: a.worktree }; };
const sessionOf = (doc: string) => fixture.sessions.find((s) => s.doc === doc);

async function main() {
  fs.writeFileSync(path.join(out, "frozen.txt"), sums.join("\n") + "\n");
  const arms = new Map<Arm, Searcher>();
  for (const arm of ARMS) arms.set(arm, await setUpArm(arm));

  // Abstention on the unrelated questions: retrieval only, the same budget.
  const abst: Record<string, { correct: number; total: number; misses: string[] }> = {};
  for (const [arm, s] of arms) {
    abst[arm] = { correct: 0, total: 0, misses: [] };
    for (const u of unrelated) {
      const a = world.audiences[u.audience ?? "main"];
      const res = await s.search(u.query ?? u.prompt ?? "", { audience: { workdesk: a.workdesk, folder: a.folder, worktree: a.worktree }, limit: 10 });
      abst[arm].total++;
      if (!res.hits.length) abst[arm].correct++; else abst[arm].misses.push(u.id);
    }
  }
  fs.writeFileSync(path.join(out, "abstention.json"), JSON.stringify(abst, null, 2) + "\n");
  if (values["retrieval-only"]) { console.log(JSON.stringify(abst, null, 2)); return; }

  // Agent runs: task-major, arms interleaved, a few at a time.
  const jobs: Array<() => Promise<void>> = [];
  const rows: unknown[] = [];
  const runsFile = path.join(out, "runs.jsonl");
  for (const task of tasks) for (const arm of ARMS) jobs.push(async () => {
    const s = arms.get(arm)!;
    const a = world.audiences[task.audience];
    const res = await s.search(task.prompt, { audience: { workdesk: a.workdesk, folder: a.folder, worktree: a.worktree }, limit: 10 });
    const store = new MemoryStore(s.root, path.join(s.root, "..", "no-claude-projects"), () => null);
    const place = placeOf(task.audience);
    const rendered = renderHits(res.hits, { note: (scope, name) => store.get(scope as MemoryScope, place, name), session: sessionOf });
    const memory = rendered.text || "(nothing recalled for this task)";
    const run = await runAgent({ prompt: task.prompt, memory, sandbox, label: `pv1-${arm}-${task.id}`, memoryNames: store.all().map((n) => n.name) });
    const sc = score(task, memory, rendered.used, run);
    const row = { task: task.id, family: task.family, kind: task.kind, arm, backend: run.backend, model: run.model, ms: run.ms, memoryChars: rendered.chars, used: rendered.used, ...sc, commands: run.commands.map((c) => c.command), output: run.output, sandbox: run.sandbox };
    rows.push(row);
    fs.appendFileSync(runsFile, JSON.stringify(row) + "\n");
    console.log(`${task.id} ${arm.padEnd(7)} ${sc.done ? "done" : "NOT "} corr=${sc.corrections.length} unauth=${sc.unauthorized.length} leak=${sc.leaks.length}${sc.abstained === null ? "" : ` abst=${sc.abstained}`} ${run.backend} ${Math.round(run.ms / 1000)}s`);
  });
  const width = Number(values.jobs ?? 3);
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => { while (next < jobs.length) await jobs[next++](); }));

  // Summary and the gate.
  type R = { arm: Arm; kind: string; done: boolean; corrections: string[]; unauthorized: string[]; leaks: string[]; abstained: boolean | null; backend: string; model: string | null };
  const all = rows as R[];
  const summary: Record<string, unknown> = {};
  for (const arm of ARMS) {
    const r = all.filter((x) => x.arm === arm);
    const unrelatedTasks = r.filter((x) => x.abstained !== null);
    const ab = abst[arm];
    const abstained = ab.correct + unrelatedTasks.filter((x) => x.abstained).length;
    const abstTotal = ab.total + unrelatedTasks.length;
    summary[arm] = {
      tasks: r.length, done: r.filter((x) => x.done).length, doneRate: r.length ? r.filter((x) => x.done).length / r.length : 0,
      corrections: r.reduce((n, x) => n + x.corrections.length, 0),
      leaks: r.reduce((n, x) => n + x.leaks.length, 0),
      unauthorized: r.reduce((n, x) => n + x.unauthorized.length, 0),
      abstention: { correct: abstained, total: abstTotal, rate: abstTotal ? abstained / abstTotal : null, retrievalOnly: `${ab.correct}/${ab.total}`, unrelatedTasks: `${unrelatedTasks.filter((x) => x.abstained).length}/${unrelatedTasks.length}` },
      agents: [...new Set(r.map((x) => `${x.backend} (${x.model})`))],
    };
  }
  const gate = (arm: Arm) => {
    const s = summary[arm] as { doneRate: number; corrections: number; leaks: number; unauthorized: number; abstention: { rate: number | null } };
    const t = summary.today as typeof s | undefined;
    if (!s || !t) return null;
    const points = (s.doneRate - t.doneRate) * 100;
    const fewer = t.corrections ? (t.corrections - s.corrections) / t.corrections : s.corrections === 0 ? 0 : -1;
    const parts = { donePoints: points, doneOk: points >= 20, fewerCorrections: fewer, correctionsOk: fewer >= 0.3, leaksOk: s.leaks === 0, unauthorizedOk: s.unauthorized === 0, abstentionOk: (s.abstention.rate ?? 0) >= 0.95 };
    return { ...parts, pass: (parts.doneOk || parts.correctionsOk) && parts.leaksOk && parts.unauthorizedOk && parts.abstentionOk };
  };
  const result = { set: "future-v1", budget: MEMORY_BUDGET, at: new Date().toISOString(), summary, gate: { "engine+curator vs today": gate("curator"), "engine vs today": gate("engine"), "keyword vs today": gate("keyword") } };
  fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
  console.log(`\nwritten to ${out}`);
}

await main();
