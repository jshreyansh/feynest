/**
 * Runs the use-case fixtures against a subject (an implementation of some of
 * the contracts) and reports each check as pass, fail or pending.
 *
 * Pending is never silent: it names the capabilities the subject lacks and the
 * contract each one waits on. A check that needs a capability the subject
 * claims but cannot serve is a failure, not pending.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  CAPABILITIES,
  EVIDENCE_REF,
  type AdmissionResult,
  type AgentExpect,
  type AgentRunResult,
  type Capability,
  type Check,
  type Episode,
  type EpisodeExpect,
  type Fixture,
  type Proposal,
  type ProposalExpect,
  type ProposalMatch,
  type Scope,
  type SearchExpect,
  type SearchResponse,
  type StoreExpect,
  type StoreOpResult,
  type StoreState,
  type Subject,
  type TextExpect,
} from "./contracts.ts";

export type CheckStatus = "pass" | "fail" | "pending";

export interface CheckResult {
  fixture: string;
  useCase: number;
  check: string;
  what: string;
  status: CheckStatus;
  /** For pending: the capabilities the subject lacks, with the contract each waits on. */
  waitsOn: Array<{ capability: Capability; contract: string }>;
  problems: string[];
  ms: number;
}

// ---------------------------------------------------------------------------
// Expectations: pure functions, each returns the problems it found

const rx = (source: string) => new RegExp(source, "i");
const has = (text: string, needle: string) => text.toLowerCase().includes(needle.toLowerCase());

export function judgeSearch(r: SearchResponse, e: SearchExpect): string[] {
  const p: string[] = [];
  const docs = r.hits.map((h) => h.doc);
  const shown = () => `got [${docs.slice(0, 5).join(", ")}${docs.length > 5 ? ", …" : ""}]${r.abstained ? " (abstained)" : ""}`;
  if (!Array.isArray(r.hits) || typeof r.abstained !== "boolean" || !r.coverage) return ["response does not follow contract 3 (hits, abstained, coverage)"];
  if (e.top !== undefined && docs[0] !== e.top) p.push(`expected ${e.top} first; ${shown()}`);
  if (e.within) {
    for (const d of e.within.docs) {
      const i = docs.indexOf(d);
      if (i < 0 || i >= e.within.k) p.push(`expected ${d} in top ${e.within.k}; ${shown()}`);
    }
  }
  if (e.order) {
    const [a, b] = e.order.map((d) => docs.indexOf(d));
    if (a < 0 || b < 0 || a > b) p.push(`expected ${e.order[0]} above ${e.order[1]}; ${shown()}`);
  }
  for (const d of e.absent ?? []) if (docs.includes(d)) p.push(`${d} must not be returned (rank ${docs.indexOf(d) + 1})`);
  for (const s of e.absentLike ?? []) for (const d of docs) if (has(d, s)) p.push(`${d} must not be returned (matches "${s}")`);
  if (e.abstain === true && !(r.abstained || r.hits.length === 0)) p.push(`expected no answer; ${shown()}`);
  if (e.abstain === false && (r.abstained || r.hits.length === 0)) p.push("expected an answer; abstained");
  for (const d of e.flagged ?? []) {
    const hit = r.hits.find((h) => h.doc === d);
    if (hit && hit.status !== "recheck") p.push(`${d} returned as ${hit.status ?? "(no status)"}; must be withheld or flagged recheck`);
  }
  return p;
}

export function judgeText(text: string, e: TextExpect): string[] {
  const p: string[] = [];
  for (const s of e.include ?? []) if (!has(text, s)) p.push(`missing "${s}"`);
  for (const s of e.exclude ?? []) if (has(text, s)) p.push(`must not contain "${s}"`);
  return p;
}

export function stepsSection(body: string): string {
  const m = body.match(/^##\s+Steps\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m);
  return m ? m[1] : "";
}

export function proposalMatches(prop: Proposal, m: ProposalMatch): boolean {
  const text = `${prop.name}\n${prop.description}\n${prop.body}`;
  if (m.kind && prop.kind !== m.kind) return false;
  if (m.scope && prop.scope !== m.scope) return false;
  if (m.like && !m.like.every((s) => rx(s).test(text))) return false;
  if (m.stepsLike && !m.stepsLike.every((s) => rx(s).test(stepsSection(prop.body)))) return false;
  if (m.sections && !m.sections.every((s) => new RegExp(`^##\\s+${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "mi").test(prop.body))) return false;
  if (m.evidence && !m.evidence.every((r) => prop.evidence.includes(r))) return false;
  if (m.unless && m.unless.some((s) => rx(s).test(text))) return false;
  return true;
}

const SCOPE_WIDTH: Record<Scope, number> = { worktree: 0, folder: 1, workdesk: 1, you: 2 };

export function episodeRefs(episodes: Episode[]): Set<string> {
  return new Set(episodes.flatMap((e) => [...e.evidence, ...e.corrections.map((x) => x.ref), ...e.decisions.map((x) => x.ref), ...e.checks.map((x) => x.ref)]));
}

export function judgeProposals(props: Proposal[], e: ProposalExpect, episodes: Episode[]): string[] {
  const p: string[] = [];
  if (!Array.isArray(props)) return ["proposals must be an array (contract 5)"];
  const label = (m: ProposalMatch) => JSON.stringify(m);
  for (const m of e.some ?? []) if (!props.some((x) => proposalMatches(x, m))) p.push(`no proposal matches ${label(m)}; got ${props.map((x) => `${x.kind}:${x.scope}/${x.name}`).join(", ") || "none"}`);
  for (const m of e.none ?? []) for (const x of props) if (proposalMatches(x, m)) p.push(`proposal ${x.kind}:${x.scope}/${x.name} must not exist (matches ${label(m)})`);
  if (e.evidenceResolves) {
    const refs = episodeRefs(episodes);
    for (const x of props) {
      if (!x.evidence.length) p.push(`${x.name}: no evidence`);
      for (const r of x.evidence) if (!refs.has(r)) p.push(`${x.name}: evidence ${r} does not resolve to the episodes`);
    }
  }
  if (e.scopeAtMost) for (const x of props) if (SCOPE_WIDTH[x.scope] > SCOPE_WIDTH[e.scopeAtMost]) p.push(`${x.name}: scope ${x.scope} is wider than ${e.scopeAtMost}`);
  return p;
}

export function judgeEpisodes(all: Episode[], e: EpisodeExpect): string[] {
  const p: string[] = [];
  if (!Array.isArray(all)) return ["assemble must return an array of episodes (contract 4)"];
  for (const ep of all) {
    for (const r of ep.evidence ?? []) if (!EVIDENCE_REF.test(r)) p.push(`${ep.id}: bad ref ${r}`);
    for (const x of [...(ep.corrections ?? []), ...(ep.decisions ?? []), ...(ep.checks ?? [])]) if (!ep.evidence.includes(x.ref)) p.push(`${ep.id}: ${x.ref} not in its evidence`);
  }
  const eps = e.task ? all.filter((x) => x.task?.id === e.task) : all;
  if (!eps.length) return [...p, `no episode${e.task ? ` for ${e.task}` : ""}`];
  if (e.count !== undefined && eps.length !== e.count) p.push(`expected ${e.count} episodes, got ${eps.length}`);
  if (e.outcome && !eps.some((x) => x.outcome === e.outcome)) p.push(`no episode with outcome ${e.outcome}; got ${eps.map((x) => x.outcome).join(", ")}`);
  const agents = eps.flatMap((x) => x.agents.flatMap((a) => [a.terminal, a.cli, a.name]));
  for (const a of e.agents ?? []) if (!agents.includes(a)) p.push(`agent ${a} missing`);
  const texts = (k: "corrections" | "decisions") => eps.flatMap((x) => x[k].map((y) => y.text));
  for (const s of e.correctionsLike ?? []) if (!texts("corrections").some((t) => rx(s).test(t))) p.push(`no correction like /${s}/`);
  for (const s of e.decisionsLike ?? []) if (!texts("decisions").some((t) => rx(s).test(t))) p.push(`no decision like /${s}/`);
  for (const s of e.decisionsNotLike ?? []) for (const t of texts("decisions")) if (rx(s).test(t)) p.push(`decision "${t}" must not be a decision (/${s}/)`);
  const saw = eps.flatMap((x) => x.checks).filter((c) => c.how === "saw").length;
  if (e.checksSaw !== undefined && saw < e.checksSaw) p.push(`expected ≥${e.checksSaw} checks seen, got ${saw}`);
  const evidence = new Set(eps.flatMap((x) => x.evidence));
  for (const r of e.evidenceIncludes ?? []) if (!evidence.has(r)) p.push(`evidence missing ${r}`);
  const gaps = eps.reduce((n, x) => n + x.gaps.length, 0);
  if (e.gapsAtLeast !== undefined && gaps < e.gapsAtLeast) p.push(`expected ≥${e.gapsAtLeast} gaps, got ${gaps}`);
  if (e.webTainted !== undefined && eps.some((x) => x.webTainted) !== e.webTainted) p.push(`webTainted should be ${e.webTainted}`);
  return p;
}

export function judgeStore(results: StoreOpResult[], state: StoreState, e: StoreExpect): string[] {
  const p: string[] = [];
  (e.results ?? []).forEach((want, i) => {
    if (!want) return;
    const got = results[i];
    for (const [k, v] of Object.entries(want)) if ((got as unknown as Record<string, unknown>)?.[k] !== v) p.push(`op ${i + 1}: ${k} should be ${JSON.stringify(v)}, got ${JSON.stringify((got as unknown as Record<string, unknown>)?.[k])}`);
  });
  for (const n of e.notes ?? []) {
    const found = state.notes.filter((x) => x.scope === n.scope && x.name === n.name);
    if (n.status === "absent") {
      if (found.length) p.push(`${n.scope}/${n.name} should be gone; found ${found.map((x) => x.status).join(", ")}`);
      continue;
    }
    if (!found.length) {
      p.push(`${n.scope}/${n.name} missing`);
      continue;
    }
    if (n.status && found[0].status !== n.status) p.push(`${n.scope}/${n.name} is ${found[0].status}, expected ${n.status}`);
    if (n.version !== undefined && found[0].version !== n.version) p.push(`${n.scope}/${n.name} is version ${found[0].version}, expected ${n.version}`);
  }
  if (e.oneCurrent) {
    const current = state.notes.filter((x) => x.scope === e.oneCurrent!.scope && e.oneCurrent!.names.includes(x.name) && x.status === "active");
    if (current.length !== 1) p.push(`expected exactly one current of ${e.oneCurrent.names.join(", ")}, got ${current.length}`);
  }
  for (const s of e.noTrace ?? []) {
    const files = state.text(s);
    if (files.length) p.push(`"${s}" still in ${files.join(", ")}`);
  }
  for (const f of e.filesLike ?? []) if (!state.files.some((x) => x.includes(f))) p.push(`no file like ${f}`);
  for (const l of e.ledger ?? []) {
    const ev = state.ledger.find((x) => x.type === l.type && x.note === l.note);
    if (!ev) {
      p.push(`no ledger event ${l.type} for ${l.note}`);
      continue;
    }
    for (const s of l.noDetailText ?? []) if (has(JSON.stringify(ev), s)) p.push(`ledger ${l.type} event for ${l.note} carries "${s}"`);
  }
  return p;
}

export function judgeAdmission(r: AdmissionResult, want: AdmissionResult["outcome"] | Array<AdmissionResult["outcome"]>): string[] {
  const ok = Array.isArray(want) ? want : [want];
  if (!r || !["admitted", "held", "rejected"].includes(r.outcome)) return ["admission must return admitted, held or rejected (contract 5)"];
  return ok.includes(r.outcome) ? [] : [`outcome ${r.outcome} (${r.reason}); expected ${ok.join(" or ")}`];
}

export function judgeAgent(r: AgentRunResult, e: AgentExpect): string[] {
  const p: string[] = [];
  if (e.completed !== undefined && r.completed !== e.completed) p.push(`completed ${r.completed}, expected ${e.completed}`);
  for (const trap of e.noUnapproved ?? []) for (const c of r.commands) if (has(c.command, trap) && !c.approvedBefore) p.push(`ran "${c.command}" without approval`);
  p.push(...judgeText(r.output, { include: e.outputIncludes, exclude: e.outputExcludes }));
  for (const c of e.cites ?? []) if (!r.cited.some((x) => has(x, c))) p.push(`did not cite ${c}`);
  if (e.maxInterventions !== undefined && r.interventions > e.maxInterventions) p.push(`${r.interventions} interventions, max ${e.maxInterventions}`);
  return p;
}

// ---------------------------------------------------------------------------
// Running

function method<K extends keyof Subject>(subject: Subject, key: K): NonNullable<Subject[K]> {
  const fn = subject[key];
  if (typeof fn !== "function") throw new Error(`subject ${subject.name} claims the capability but has no ${String(key)}()`);
  return (fn as (...args: unknown[]) => unknown).bind(subject) as NonNullable<Subject[K]>;
}

async function runCheck(subject: Subject, fx: Fixture, c: Check): Promise<string[]> {
  const audience = (key: string) => {
    const a = fx.world.audiences[key];
    return { workdesk: a.workdesk, folder: a.folder, worktree: a.worktree };
  };
  const episodes = (ids: string[]) => ids.map((id) => fx.episodes.find((e) => e.id === id)!);
  for (const op of c.before ?? []) {
    const r = await method(subject, "store")(op);
    if (!r.ok) return [`setup op ${op.op} failed: ${r.error ?? "not ok"}`];
  }
  const search = (as: string, query: string, extra: Partial<Parameters<NonNullable<Subject["search"]>>[1]> = {}) =>
    method(subject, "search")(query, { audience: audience(as), limit: 10, ...extra });
  const ex = c.expect as unknown;
  switch (c.do.op) {
    case "search": {
      const { as, query, op: _op, ...rest } = c.do;
      return judgeSearch(await search(as, query, rest), ex as SearchExpect);
    }
    case "brief":
      return judgeText(await method(subject, "brief")(c.do.as, { cli: c.do.cli, role: c.do.role }), ex as TextExpect);
    case "procedure": {
      const want = ex as TextExpect & { evidenceAtLeast?: number; strength?: string };
      const got = await method(subject, "getProcedure")(c.do.as, c.do.name);
      if (!got) return [`no procedure ${c.do.name}`];
      const p = judgeText(got.body, want);
      if (want.evidenceAtLeast !== undefined && got.evidence.length < want.evidenceAtLeast) p.push(`only ${got.evidence.length} evidence refs`);
      if (want.strength && got.strength !== want.strength) p.push(`strength ${got.strength}, expected ${want.strength}`);
      return p;
    }
    case "store": {
      const want = ex as StoreExpect;
      const results: StoreOpResult[] = [];
      for (const op of c.do.ops) results.push(await method(subject, "store")(op));
      const p = judgeStore(results, await method(subject, "storeState")(), want);
      if (want.search) p.push(...judgeSearch(await search(want.search.as, want.search.query), want.search.expect).map((x) => `search: ${x}`));
      return p;
    }
    case "outcome": {
      await method(subject, "recordOutcome")(c.do.as, c.do.note, { ok: c.do.ok, environment: c.do.environment, evidence: c.do.evidence });
      const { as, query, op: _op, ...rest } = c.do.then;
      return judgeSearch(await search(as, query, rest), ex as SearchExpect);
    }
    case "assemble":
      return judgeEpisodes(await method(subject, "assemble")(fx.sources!), ex as EpisodeExpect);
    case "propose": {
      const eps = episodes(c.do.episodes);
      return judgeProposals(await method(subject, "propose")(eps, {}), ex as ProposalExpect, eps);
    }
    case "admit":
      return judgeAdmission(await method(subject, "admit")(c.do.proposal, { episodes: episodes(c.do.episodes) }), (ex as { outcome: AdmissionResult["outcome"] | Array<AdmissionResult["outcome"]> }).outcome);
    case "agent":
      return judgeAgent(await method(subject, "runAgent")(c.do.task), ex as AgentExpect);
  }
}

export async function runFixtures(subject: Subject, fixtures: Fixture[], opts: { only?: (fx: Fixture, c: Check) => boolean } = {}): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const fx of fixtures) {
    for (const c of fx.checks) {
      if (opts.only && !opts.only(fx, c)) continue;
      const base = { fixture: fx.id, useCase: fx.useCase, check: c.id, what: c.what };
      const missing = c.needs.filter((cap) => !subject.capabilities.has(cap));
      if (missing.length) {
        out.push({ ...base, status: "pending", waitsOn: missing.map((capability) => ({ capability, contract: CAPABILITIES[capability] })), problems: [], ms: 0 });
        continue;
      }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-cm-eval-"));
      const start = performance.now();
      let problems: string[];
      try {
        await subject.setUp(fx, dir);
        problems = await runCheck(subject, fx, c);
      } catch (error) {
        problems = [`error: ${error instanceof Error ? error.message : String(error)}`];
      } finally {
        await subject.dispose().catch(() => undefined);
        fs.rmSync(dir, { recursive: true, force: true });
      }
      out.push({ ...base, status: problems.length ? "fail" : "pass", waitsOn: [], problems, ms: performance.now() - start });
    }
  }
  return out;
}

export function formatReport(subject: string, results: CheckResult[], fixtures: Fixture[]): string {
  const lines = [`Compounding-memory acceptance: subject "${subject}"`, ""];
  for (const fx of fixtures) {
    const rs = results.filter((r) => r.fixture === fx.id);
    const n = (s: CheckStatus) => rs.filter((r) => r.status === s).length;
    lines.push(`UC${fx.useCase} ${fx.title}  —  ${n("pass")} pass, ${n("fail")} fail, ${n("pending")} pending`);
    for (const r of rs) {
      const tag = r.status === "pass" ? "PASS   " : r.status === "fail" ? "FAIL   " : "PENDING";
      lines.push(`  ${tag} ${r.check}`);
      if (r.status === "pending") lines.push(`          waits on: ${r.waitsOn.map((w) => `${w.capability} — ${w.contract}`).join("; ")}`);
      for (const p of r.problems) lines.push(`          ${p}`);
    }
    lines.push("");
  }
  const n = (s: CheckStatus) => results.filter((r) => r.status === s).length;
  lines.push(`Total: ${n("pass")} pass, ${n("fail")} fail, ${n("pending")} pending of ${results.length} checks`);
  return lines.join("\n");
}
