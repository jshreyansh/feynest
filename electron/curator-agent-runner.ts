// The assigned-agent curator runner: a Claude, Codex or OpenCode terminal the person
// already has curates through Feynest tools only. Feynest tells the terminal that a
// job is waiting; the agent reads it with `curation_job` and answers with
// `submit_curation`. Both calls are authenticated as that terminal, and only
// the assigned terminal on the episodes' own workdesk may read or answer. What
// it returns is untrusted input: the service and controller validate it under
// Contract 5 and hold every item for the person's review.
import { randomUUID } from "node:crypto";
import type { Episode } from "../shared/episodes";
import { judgmentRequest, judgmentSchema, historyStatements, proposalsFromJudgment, type JudgmentInput, type JudgmentRequest } from "./curator-judgment";
import type { Proposal } from "../eval/memory/compounding/contracts.ts";
import type { CuratorRunner } from "./memory-curator-service";

import type { AgentCuratorCli } from "../shared/curator";
export type { AgentCuratorCli };
export const AGENT_CURATOR_CLIS: readonly AgentCuratorCli[] = ["claude", "codex", "opencode"];

export interface AgentRunnerDeps {
  input?: (episodes: readonly Episode[]) => JudgmentInput;
  /** Diagnostic limit; the product service still allows at most three. */
  max?: number;
  /** The terminal as Feynest knows it now, or null when it isn't open. */
  terminal: (id: string) => Promise<{ workdesk: string; type: string } | null>;
  /** Types the words in when its turn is over. */
  deliver: (terminal: string, text: string, tag: string) => Promise<{ status: "delivered" | "queued" | "failed"; detail?: string }>;
  /** Throws away undelivered words with this tag. */
  unsend: (terminal: string, tag: string) => void;
}

interface Job { id: string; tag: string; input: JudgmentInput; requests: Array<JudgmentRequest & { episode: string }>; resolve: (value: unknown) => void; reject: (error: Error) => void }

export const CURATION_RULES = [
  "Answer the r3 judgment requests, using only their evidence payloads. Do not read files, browse or execute commands.",
  "Submit judgments: [{episode, result: {items: [...]}}], one result for every request, including empty items when abstaining.",
  "Each result must obey its request's strict JSON schema. Do not submit Contract 5 proposals directly.",
  "For procedures extract ordered exact evidence spans, preserving commands, flags and prerequisites. Steps may cite the initiating statement or other person statements in the same task history. Invented actions are rejected.",
  "Feynest constructs and validates the notes. Every proposal waits for the person's approval; no automatic admission.",
];

export class AgentCuratorRunner implements CuratorRunner {
  readonly id: string;
  readonly timeoutMs = 10 * 60_000;
  private job: Job | null = null;
  lastDropped: Record<string, number> = {};
  constructor(readonly terminal: string, readonly cli: AgentCuratorCli, private deps: AgentRunnerDeps) {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(terminal)) throw new Error("Invalid terminal id");
    this.id = `agent:${terminal}`;
  }

  async propose({ episodes, signal }: { episodes: readonly Episode[]; signal: AbortSignal }): Promise<unknown> {
    if (this.job) throw new Error("A curation job is already waiting for the assigned agent");
    const workdesk = episodes[0]?.scope.workdesk;
    if (!workdesk) return [];
    const found = await this.deps.terminal(this.terminal);
    if (!found) throw new Error("The assigned agent's terminal isn't open");
    if (found.type !== this.cli) throw new Error("The assigned terminal no longer runs the assigned agent");
    // Scope gate: an agent never sees another workdesk's episodes.
    if (found.workdesk !== workdesk || episodes.some((e) => e.scope.workdesk !== workdesk)) throw new Error("The assigned agent is on another workdesk");
    if (signal.aborted) throw new Error("Curator run cancelled");
    this.lastDropped = {};
    const input = this.deps.input?.(episodes) ?? { episodes, sources: null, notes: [], context: () => ({}) };
    const statements = historyStatements(input);
    const requests = episodes.filter(e => !e.webTainted && statements.some(s => s.episode === e.id))
      .map(e => ({ episode: e.id, ...judgmentRequest(input, e, statements) }));
    if (!requests.length) return [];
    if (requests.length > 20 || JSON.stringify(requests).length > 512_000) throw new Error("Curation job exceeds evidence budget");
    const id = randomUUID();
    const tag = `curation:${id}`;
    const result = new Promise<unknown>((resolve, reject) => { this.job = { id, tag, input, requests, resolve, reject }; });
    const end = () => { if (this.current()?.id === id) { this.deps.unsend(this.terminal, tag); this.job!.reject(new Error("Curator run cancelled")); this.job = null; } };
    signal.addEventListener("abort", end, { once: true });
    try {
      const sent = await this.deps.deliver(this.terminal, `Feynest has a memory curation job (${id}). Call the curation_job tool to read it, then submit_curation with the schema-checked judgments for its requests. Use only Feynest tools for this.`, tag);
      if (sent.status === "failed") throw new Error(`Couldn't reach the assigned agent${sent.detail ? `: ${sent.detail}` : ""}`);
      return await result;
    } catch (error) {
      if (this.current()?.id === id) { this.deps.unsend(this.terminal, tag); this.job = null; }
      throw error;
    } finally { signal.removeEventListener("abort", end); }
  }

  private current(): Job | null { return this.job; }

  /** Recheck assignment on each authenticated bridge call, not only at job creation. */
  async authorize(caller: string | null) {
    const terminal = caller === this.terminal ? await this.deps.terminal(this.terminal) : null;
    if (!terminal || terminal.type !== this.cli || (this.job && this.job.input.episodes.some(e => e.scope.workdesk !== terminal.workdesk))) {
      this.dispose();
      throw Object.assign(new Error("The assigned curator terminal is unavailable or changed"), { status: 403 });
    }
  }

  private fresh() {
    if (!this.job || !this.deps.input) return;
    const input = this.deps.input(this.job.input.episodes);
    const statements = historyStatements(input);
    const requests = input.episodes.filter(e => !e.webTainted && statements.some(s => s.episode === e.id))
      .map(e => ({ episode: e.id, ...judgmentRequest(input, e, statements) }));
    if (JSON.stringify(requests) !== JSON.stringify(this.job.requests)) {
      this.dispose();
      throw Object.assign(new Error("Curation evidence changed; request a fresh job"), { status: 409 });
    }
    this.job.input = input;
  }

  /** `curation_job`: only the assigned terminal, authenticated by the API server. */
  read(caller: string | null): { job: string; rules: string[]; requests: Array<JudgmentRequest & { episode: string }> } | { job: null } {
    if (caller !== this.terminal) throw Object.assign(new Error("Only the assigned curator agent can read curation jobs"), { status: 403 });
    this.fresh();
    return this.job ? { job: this.job.id, rules: CURATION_RULES, requests: structuredClone(this.job.requests) } : { job: null };
  }

  /** `submit_curation`: hands the untrusted answer to the service for validation. */
  submit(caller: string | null, job: unknown, judgments: unknown): { received: number; review: string } {
    if (caller !== this.terminal) throw Object.assign(new Error("Only the assigned curator agent can submit curation"), { status: 403 });
    if (!this.job || job !== this.job.id) throw Object.assign(new Error("No such curation job; it may have timed out or been cancelled"), { status: 409 });
    this.fresh();
    const current = this.job!;
    const invalid = () => Object.assign(new Error("Submit one strict judgment result per requested episode"), { status: 400 });
    if (!Array.isArray(judgments) || judgments.length !== current.requests.length) throw invalid();
    const seen = new Set<string>();
    const out: Proposal[] = [];
    for (const row of judgments) {
      if (!row || typeof row !== "object" || Object.keys(row).sort().join(",") !== "episode,result" ||
        typeof row.episode !== "string" || seen.has(row.episode) || !current.requests.some(r => r.episode === row.episode) || !judgmentSchema.safeParse(row.result).success) throw invalid();
      seen.add(row.episode);
      const e = current.input.episodes.find(e => e.id === row.episode)!;
      const result = proposalsFromJudgment(row.result, current.input, e);
      for (const reason of result.dropped) this.lastDropped[reason] = (this.lastDropped[reason] ?? 0) + 1;
      for (const p of result.proposals) if (!out.some(q => q.kind === p.kind && q.scope === p.scope && q.body === p.body)) out.push({ ...p, runner: this.id });
    }
    this.job = null;
    this.deps.unsend(this.terminal, current.tag);
    current.resolve(out.slice(0, this.deps.max ?? 3));
    return { received: Math.min(out.length, this.deps.max ?? 3), review: "Feynest grounds and validates each proposal and holds it for the person's review." };
  }

  /** Assignment changed or the app is closing: the waiting job ends. */
  dispose() {
    if (!this.job) return;
    this.deps.unsend(this.terminal, this.job.tag);
    this.job.reject(new Error("Curator runner was unassigned"));
    this.job = null;
  }
}
