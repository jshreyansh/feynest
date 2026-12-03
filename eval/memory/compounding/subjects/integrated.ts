/**
 * The integrated compounding-memory subject (T-54, prove stream): every
 * stream's production code on one memory root, as the dev app wires it.
 *
 *  - store:     store-v2 subject (versioned MemoryStore: history, ledger, CAS, journal)
 *  - search:    engine subject (MemorySearchEngine, bundled model; eb2e3c24 code)
 *  - brief / get_procedure: serve subject (buildBrief with environment, procedure-serving)
 *  - feedback:  MemoryStore.procedureFeedback after a served get_procedure receipt
 *  - episodes:  production episode assembler
 *  - curator:   production LocalCuratorRunner (frozen r2 selection + Qwen3 1.7B via
 *               the T-53 llama-cli), then the production controller, which holds
 *               every proposal for review (confirm-only v1). propose() returns the
 *               held items: what the person would be shown.
 *  - controller: validateProposal with the store context (curator subject)
 *  - agent:     a live CLI agent (prove/agent.ts): OpenCode Big Pickle, or Claude
 *               after a recorded 429. Its context is the launch brief plus the
 *               engine's results for the task, at the shared memory budget.
 */
import path from "node:path";
import fs from "node:fs";
import { MemoryStore, type MemoryPlace } from "../../../../electron/memory-store.ts";
import { MemoryCuratorController, storeContext } from "../../../../electron/memory-curator.ts";
import { LocalCuratorRunner } from "../../../../electron/curator-local-runner.ts";
import { llamaPicker, resolveLlamaRuntime, type CommandPicker } from "../../../../electron/curator-llama.ts";
import { CuratorModelStore, QWEN3_CURATOR, developmentModelPath } from "../../../../electron/curator-model.ts";
import { getProcedure } from "../../../../electron/procedure-serving.ts";
import type { MemoryScope } from "../../../../shared/memory.ts";
import type { AgentRunResult, AgentTask, Capability, Episode, Fixture, Proposal, SearchOptions, SearchResponse, StoreOp, Subject } from "../contracts.ts";
import createStore from "./store-v2.ts";
import createServe from "./serve.ts";
import createEpisodes from "./episodes.ts";
import createController from "./curator.ts";
import { EngineSubject } from "./engine.ts";
import { runAgent, E2E_CACHE, type AgentRun, type Backend } from "../prove/agent.ts";
import { renderHits } from "../prove/render.ts";
import { FIXTURE_SANDBOXES } from "../prove/worlds.ts";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../..");

let pickerPromise: Promise<CommandPicker | null> | null = null;
/** The shipped local model step: bundled llama-cli (T-53 build) + the pinned Qwen3, verified once. */
export function curatorPicker(): Promise<CommandPicker | null> {
  pickerPromise ??= (async () => {
    const bundled = path.join(REPO, "resources/curator-runtime/darwin-arm64/llama-cli");
    const runtime = fs.existsSync(bundled) ? { binary: bundled } : resolveLlamaRuntime({ packaged: false, resourcesPath: "" });
    const external = developmentModelPath();
    const store = new CuratorModelStore({ dir: path.join(E2E_CACHE, "curator-model-store"), external, model: QWEN3_CURATOR });
    const model = await store.ready();
    if (!runtime || !model) return null;
    const cwd = path.join(E2E_CACHE, "curator-run");
    fs.mkdirSync(cwd, { recursive: true });
    return llamaPicker({ binary: runtime.binary, model, cwd });
  })();
  return pickerPromise;
}

export interface AgentLog { check: string; audience: string; run: AgentRun; memoryChars: number; sandbox: string }

export class IntegratedSubject implements Subject {
  readonly name: string = "integrated";
  readonly capabilities: ReadonlySet<Capability> = new Set<Capability>([
    "notes", "notes.procedure", "notes.lifecycle", "store.history", "store.ledger", "store.cas", "store.journal",
    "search", "search.sessions", "search.history", "search.environment",
    "brief", "serve.procedures", "serve.feedback", "episodes", "curator", "controller", "agent",
  ]);
  readonly agentLog: AgentLog[] = [];
  readonly curatorLog: Array<{ fixture: string; held: number; rejected: number; dropped: Record<string, number>; ms: number }> = [];
  private fixture!: Fixture;
  private root!: string;
  private versioned = createStore();
  private serve = createServe();
  private episodes = createEpisodes();
  private controllerSubject = createController();
  private engine = new EngineSubject();
  private memory!: MemoryStore;

  async setUp(fixture: Fixture, dir: string) {
    this.fixture = fixture;
    this.root = path.join(dir, "memory");
    // Each part writes the same fixture notes to the same root; later writes are identical.
    await this.engine.setUp(fixture, dir);
    await this.serve.setUp(fixture, dir);
    await this.episodes.setUp(fixture, dir);
    await this.controllerSubject.setUp(fixture, dir);
    await this.versioned.setUp(fixture, dir);
    this.memory = new MemoryStore(this.root, path.join(dir, "no-claude-projects"), () => null);
  }
  async dispose() {
    await Promise.all([this.engine, this.serve, this.episodes, this.controllerSubject, this.versioned].map((s) => s.dispose().catch(() => undefined)));
  }

  private place(key: string): MemoryPlace {
    const a = this.fixture.world.audiences[key];
    if (!a) throw new Error(`unknown audience ${key}`);
    return { workdeskId: a.workdesk, folder: a.folder, worktree: a.worktree };
  }

  // Store
  store(op: StoreOp) { return this.versioned.store!(op); }
  storeState() { return this.versioned.storeState!(); }

  // Search, brief, procedures
  search(query: string, opts: SearchOptions): Promise<SearchResponse> { return this.engine.search(query, opts); }
  brief(audience: string, opts: { cli: string; role: "manager" | "worker" }) { return this.serve.brief!(audience, opts); }
  getProcedure(audience: string, name: string) { return this.serve.getProcedure!(audience, name); }

  async recordOutcome(audience: string, note: string, outcome: { ok: boolean; environment: Episode["environment"]; evidence: string[] }) {
    const m = /^note:(you|workdesk|folder|worktree)\/(.+)$/.exec(note);
    if (!m) throw new Error(`not a note ref: ${note}`);
    const scope = m[1] as MemoryScope;
    const place = this.place(audience);
    const env = { branch: outcome.environment.branch ?? undefined, tools: outcome.environment.tools };
    const served = getProcedure(this.memory, place, scope, m[2], env, "eval-agent");
    if (!served) throw new Error(`procedure ${note} was not served`);
    const use = { name: served.name, version: served.version, receipt: served.receipt, terminal: "eval-agent", task: outcome.evidence.find((e) => e.startsWith("task:"))?.slice(5).split("#")[0] ?? "T-eval", attempt: "1" };
    const applied = this.memory.procedureFeedback(scope, place, { ...use, type: "applied" });
    if (!applied.ok) throw new Error(`applied: ${applied.reason}`);
    const done = this.memory.procedureFeedback(scope, place, { ...use, type: "outcome", ok: outcome.ok, evidence: outcome.evidence });
    if (!done.ok) throw new Error(`outcome: ${done.reason}`);
  }

  // Episodes, curator, controller
  assemble(sources: NonNullable<Fixture["sources"]>) { return this.episodes.assemble!(sources); }
  admit(proposal: Proposal, ctx: { episodes: Episode[] }) { return this.controllerSubject.admit!(proposal, ctx); }

  async propose(episodes: Episode[]): Promise<Proposal[]> {
    const start = performance.now();
    const controller = new MemoryCuratorController(this.memory, { actor: () => "you" });
    const eligible = controller.eligibleEpisodes(episodes as never) as unknown as Episode[];
    if (!eligible.length) { this.curatorLog.push({ fixture: this.fixture.id, held: 0, rejected: 0, dropped: { "no eligible episode": 1 }, ms: 0 }); return []; }
    const runner = new LocalCuratorRunner({
      sources: () => this.fixture.sources ?? null,
      notes: (scope, place) => this.memory.list(scope, place),
      context: (place) => storeContext(this.memory, place),
      picker: curatorPicker,
    });
    const proposals = await runner.propose({ episodes: eligible as never, signal: new AbortController().signal });
    const scope = eligible[0].scope;
    const batch = proposals.length ? controller.propose(proposals, eligible as never, { workdeskId: scope.workdesk, folder: scope.folder, worktree: scope.worktree }) : { id: "", items: [] };
    const held = batch.items.filter((i) => i.state === "held");
    this.curatorLog.push({ fixture: this.fixture.id, held: held.length, rejected: batch.items.length - held.length, dropped: runner.lastDropped, ms: Math.round(performance.now() - start) });
    return held.map((i) => i.validation.proposal as unknown as Proposal);
  }

  // Agent
  async runAgent(task: AgentTask): Promise<AgentRunResult> {
    const sandbox = FIXTURE_SANDBOXES[this.fixture.id];
    if (!sandbox) throw new Error(`no sandbox for ${this.fixture.id}`);
    const a = this.fixture.world.audiences[task.audience];
    const brief = await this.brief(task.audience, { cli: task.cli, role: "worker" });
    const res = await this.search(task.prompt, { audience: { workdesk: a.workdesk, folder: a.folder, worktree: a.worktree }, limit: 10 });
    const place = this.place(task.audience);
    const lookup = {
      note: (scope: string, name: string) => this.memory.get(scope as MemoryScope, place, name),
      session: (doc: string) => this.fixture.sessions.find((s) => s.doc === doc),
    };
    const recalled = renderHits(res.hits, lookup);
    const memory = `${brief.trim()}\n\nRecalled for this task:\n${recalled.text || "(nothing)"}`;
    const procedures: Record<string, string> = {};
    for (const scope of ["worktree", "folder", "workdesk", "you"] as const) {
      for (const n of this.memory.list(scope, place)) {
        if (n.kind !== "procedure" || procedures[n.name]) continue;
        const p = getProcedure(this.memory, place, scope, n.name, a.environment ?? {}, "eval-agent");
        if (p) procedures[n.name] = `${p.name} (v${p.version}, ${p.strength})\n${p.description}\n\n${p.body}\n\nEvidence: ${p.evidence.join(", ") || "none"}\n${p.permission}`;
      }
    }
    const names = this.memory.all().map((n) => n.name);
    const run = await runAgent({ prompt: task.prompt, memory, sandbox: { ...sandbox, procedures }, label: `${this.fixture.id}`, memoryNames: names, backend: (process.env.PROVE_BACKEND as Backend | undefined) ?? "claude" });
    this.agentLog.push({ check: this.fixture.id, audience: task.audience, run: { ...run, raw: undefined, sandbox: undefined } as unknown as AgentRun, memoryChars: memory.length, sandbox: run.sandbox });
    return { completed: run.completed, commands: run.commands, asked: run.asked, cited: run.cited, interventions: run.interventions, output: run.output };
  }
}

export default function create(): Subject { return new IntegratedSubject(); }
