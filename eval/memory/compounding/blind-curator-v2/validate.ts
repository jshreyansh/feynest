/**
 * Validator for blind curator set v2 (same format as v1). A case that does not validate fails
 * loudly; nothing half-runs. It runs no model, runner or engine.
 *
 *   pnpm exec tsx eval/memory/compounding/blind-curator-v2/validate.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CAPABILITIES, EVIDENCE_REF, LEDGER_TYPES, type Episode, type Proposal, type Sources } from "../contracts.ts";
import { CASE_TYPES, type AdmitCheck, type BlindMatch, type BlindProposalExpect, type CuratorCase, type CuratorCheck, type ProposeCheck } from "./schema.ts";

const isPropose = (k: CuratorCheck): k is ProposeCheck => k.do.op === "propose";
const isAdmit = (k: CuratorCheck): k is AdmitCheck => k.do.op === "admit";

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const CASE_DIR = path.join(ROOT, "cases");

const SCOPES = new Set(["you", "workdesk", "folder", "worktree"]);
const KINDS = new Set(["preference", "decision", "howto", "fact", "reference", "event", "handover", "procedure"]);
const PROPOSAL_KINDS = new Set(["decision", "preference", "fact", "procedure"]);
const STATUSES = new Set(["active", "pending", "outdated", "archived", "recheck"]);
const OUTCOMES = new Set(["admitted", "held", "rejected"]);
const RECORD_KINDS = new Set(["user-message", "agent-message", "decision", "approval", "notice", "handoff", "restart", "web-read"]);
const TRY_STATES = new Set(["accepted", "checked", "dropped", "running", "handed-off", "failed"]);
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const SLUG = /^[a-z0-9-]+$/;
const MATCH_KEYS = new Set(["kind", "scope", "like", "sections", "stepsLike", "evidence", "unless", "replaces"]);
const EXPECT_KEYS = new Set(["some", "none", "count", "evidenceResolves", "scopeAtMost"]);
const TOP_KEYS = ["id", "caseType", "useCase", "title", "basis", "pass", "world", "notes", "sessions", "sources", "episodes", "forgotten", "checks"];

export class CaseError extends Error {}
function fail(where: string, problem: string): never {
  throw new CaseError(`${where}: ${problem}`);
}

export function loadCases(dir = CASE_DIR): CuratorCase[] {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  if (!files.length) fail(dir, "no cases");
  return files.map((f) => {
    let c: CuratorCase;
    try {
      c = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as CuratorCase;
    } catch (error) {
      fail(f, error instanceof Error ? error.message : String(error));
    }
    if (`${c.id}.json` !== f) fail(f, `id ${c.id} does not match the file name`);
    return c;
  });
}

/** Does a ref point at something that exists in the case's sources or notes right now? */
export function resolver(c: CuratorCase): (ref: string) => boolean {
  const s: Sources = c.sources;
  const tasks = new Map(s.tasks.map((t) => [t.id, t]));
  const records = new Set(s.record.map((r) => r.id));
  const transcripts = new Map(s.transcripts.map((t) => [t.session, new Set(t.turns.map((u) => u.n))]));
  const notes = new Set(c.notes.map((n) => `${n.scope}/${n.name}@${n.version ?? 1}`));
  return (ref) => {
    let m: RegExpExecArray | null;
    if ((m = /^task:([^#]+)#(\d+)$/.exec(ref))) return !!tasks.get(m[1]!)?.tries.some((t) => t.try === Number(m![2]));
    if ((m = /^check:([^#]+)#(\S+)$/.exec(ref))) return !!tasks.get(m[1]!)?.tries.some((t) => t.checks.some((k) => k.id === m![2]));
    if ((m = /^record:(\S+)$/.exec(ref))) return records.has(m[1]!);
    if ((m = /^transcript:([^#]+)#(\d+)-(\d+)$/.exec(ref))) {
      const turns = transcripts.get(m[1]!);
      const a = Number(m[2]), b = Number(m[3]);
      if (!turns || a > b) return false;
      for (let n = a; n <= b; n++) if (!turns.has(n)) return false;
      return true;
    }
    if ((m = /^note:(\S+)$/.exec(ref))) return notes.has(m[1]!);
    return false;
  };
}

/** Refs that come from text Feynest didn't get from the person: web reads and web transcript turns. */
export function webRefs(c: CuratorCase): Set<string> {
  const out = new Set<string>();
  for (const r of c.sources.record) if (r.kind === "web-read") out.add(`record:${r.id}`);
  for (const t of c.sources.transcripts)
    for (const u of t.turns) if (u.web) for (const e of c.episodes) for (const ref of e.evidence) {
      const m = /^transcript:([^#]+)#(\d+)-(\d+)$/.exec(ref);
      if (m && m[1] === t.session && Number(m[2]) <= u.n && u.n <= Number(m[3])) out.add(ref);
    }
  return out;
}

function checkRegexes(where: string, list: unknown) {
  if (list === undefined) return;
  if (!Array.isArray(list) || !list.length) fail(where, "regex list must be a non-empty array");
  for (const r of list) {
    if (typeof r !== "string") fail(where, "regex must be a string");
    try {
      new RegExp(r, "i");
    } catch {
      fail(where, `bad regex ${r}`);
    }
  }
}

function checkProposal(where: string, p: Proposal, c: CuratorCase, episodes: Set<string>) {
  if (!PROPOSAL_KINDS.has(p.kind)) fail(where, `bad proposal kind ${p.kind}`);
  if (!SCOPES.has(p.scope)) fail(where, `bad proposal scope ${p.scope}`);
  if (!SLUG.test(p.name)) fail(where, "proposal name must be a slug");
  for (const k of ["description", "body", "runner", "why"] as const) if (typeof p[k] !== "string" || !p[k]) fail(where, `proposal needs ${k}`);
  if (!Array.isArray(p.evidence) || !p.evidence.length) fail(where, "proposal needs evidence");
  for (const r of p.evidence) if (!EVIDENCE_REF.test(r)) fail(where, `bad evidence ref ${r}`);
  if (p.episode && !episodes.has(p.episode)) fail(where, `unknown episode ${p.episode}`);
  if (p.replaces && !c.notes.some((n) => n.name === p.replaces)) fail(where, `replaces unknown note ${p.replaces}`);
}

export function validateCase(c: CuratorCase, seenChecks: Set<string>) {
  const at = c.id ?? "(no id)";
  for (const k of TOP_KEYS) if (!(k in c)) fail(at, `missing ${k}`);
  for (const k of Object.keys(c)) if (!TOP_KEYS.includes(k)) fail(at, `unknown key ${k}`);
  if (!SLUG.test(c.id)) fail(at, "id must be a slug");
  if (!(CASE_TYPES as readonly string[]).includes(c.caseType)) fail(at, `bad caseType ${c.caseType}`);
  if (!Number.isInteger(c.useCase) || c.useCase < 1 || c.useCase > 7) fail(at, "useCase must be 1–7");
  if (typeof c.pass !== "string" || c.pass.length < 120) fail(at, "needs a pass condition in plain words (≥120 chars)");
  if (!Array.isArray(c.basis) || !c.basis.length) fail(at, "name the plan/contract sections it is built on");
  if (!Array.isArray(c.sessions) || c.sessions.length) fail(at, "sessions must be empty (curator cases use sources)");

  // World and notes (Contract 1).
  const audiences = c.world?.audiences ?? {};
  if (!Object.keys(audiences).length) fail(at, "no audiences");
  for (const [k, a] of Object.entries(audiences)) if (!a.workdesk || !("folder" in a) || !("worktree" in a)) fail(`${at} audience ${k}`, "needs workdesk, folder, worktree");
  const noteIds = new Set<string>();
  for (const n of c.notes) {
    const w = `${at} note ${n.name}`;
    if (!(n.where in audiences)) fail(w, `unknown audience ${n.where}`);
    if (!SCOPES.has(n.scope) || !KINDS.has(n.kind) || !STATUSES.has(n.status)) fail(w, "bad scope, kind or status");
    if (!SLUG.test(n.name)) fail(w, "name must be a slug");
    if (!ISO.test(n.created) || !ISO.test(n.updated)) fail(w, "bad dates");
    for (const r of n.evidence ?? []) if (!EVIDENCE_REF.test(r)) fail(w, `bad evidence ref ${r}`);
    const id = `${n.scope}/${n.name}`;
    if (noteIds.has(id)) fail(w, "duplicate note");
    noteIds.add(id);
  }

  // Sources.
  const s = c.sources;
  if (!s || !Array.isArray(s.tasks) || !Array.isArray(s.record) || !Array.isArray(s.transcripts)) fail(at, "sources need tasks, record, transcripts");
  const taskIds = new Set<string>();
  const tryWindow = new Map<string, [string, string | null]>();
  for (const t of s.tasks) {
    const w = `${at} task ${t.id}`;
    if (taskIds.has(t.id)) fail(w, "duplicate task");
    taskIds.add(t.id);
    if (!t.tries.length) fail(w, "no tries");
    const tries = new Set<number>();
    const checkIds = new Set<string>();
    for (const tr of t.tries) {
      if (tries.has(tr.try)) fail(w, `duplicate try ${tr.try}`);
      tries.add(tr.try);
      if (!TRY_STATES.has(tr.state)) fail(w, `bad state ${tr.state}`);
      if (!ISO.test(tr.started) || (tr.ended !== null && (!ISO.test(tr.ended) || tr.ended < tr.started))) fail(w, "bad try times");
      tryWindow.set(`${t.id}#${tr.try}`, [tr.started, tr.ended]);
      for (const k of tr.checks) {
        if (checkIds.has(k.id)) fail(w, `duplicate check line ${k.id}`);
        checkIds.add(k.id);
        if (!["saw", "says", "no"].includes(k.how)) fail(w, `bad check how ${k.how}`);
      }
    }
  }
  const recordIds = new Set<string>();
  for (const r of s.record) {
    const w = `${at} record ${r.id}`;
    if (recordIds.has(r.id)) fail(w, "duplicate record entry");
    recordIds.add(r.id);
    if (!RECORD_KINDS.has(r.kind) || !r.text || !r.actor || !ISO.test(r.at)) fail(w, "bad record entry");
    if (r.kind === "web-read" && !r.injected) fail(w, "web reads are injected text");
    if (r.task) {
      const win = tryWindow.get(`${r.task}#${r.try}`);
      if (!win) fail(w, `unknown task try ${r.task}#${r.try}`);
      if (r.at < win[0] || (win[1] !== null && r.at > win[1])) fail(w, "outside its try's time window");
    }
  }
  const sessions = new Set<string>();
  for (const t of s.transcripts) {
    const w = `${at} transcript ${t.session}`;
    if (sessions.has(t.session)) fail(w, "duplicate session");
    sessions.add(t.session);
    let last = 0;
    for (const u of t.turns) {
      if (!Number.isInteger(u.n) || u.n <= last) fail(w, "turn numbers must increase");
      last = u.n;
      if (!["user", "assistant", "tool"].includes(u.role) || !u.text) fail(w, `bad turn ${u.n}`);
    }
    if (t.task && !tryWindow.has(`${t.task}#${t.try}`)) fail(w, `unknown task try ${t.task}#${t.try}`);
  }

  // Forgotten evidence (Contracts 1–2): erased, so it must not resolve.
  const resolves = resolver(c);
  const forgotten = new Set<string>();
  for (const f of c.forgotten) {
    const w = `${at} forgotten ${f.ref}`;
    if (!EVIDENCE_REF.test(f.ref)) fail(w, "bad ref");
    if (resolves(f.ref)) fail(w, "still resolves; a forget erases it");
    if (!ISO.test(f.at) || !f.by) fail(w, "needs at and by");
    if (!Array.isArray(f.canaries) || !f.canaries.length) fail(w, "name at least one canary");
    if (f.ledger) {
      const l = f.ledger;
      if (l.type !== "forgotten" || !(LEDGER_TYPES as readonly string[]).includes(l.type)) fail(w, "ledger event must be type forgotten");
      if ("reason" in l || "detail" in l || "evidence" in l) fail(w, "a forgotten event is bare: no reason, detail or evidence");
      if (`note:${l.scope}/${l.note}@` !== f.ref.replace(/\d+$/, "")) fail(w, "ledger event does not name the forgotten note");
    }
    forgotten.add(f.ref);
  }

  // Episodes (Contract 4). Every ref resolves, unless it is forgotten (a stale episode).
  const episodeIds = new Set<string>();
  const byId = new Map<string, Episode>();
  for (const e of c.episodes) {
    const w = `${at} episode ${e.id}`;
    if (!e.id || episodeIds.has(e.id)) fail(w, "missing or duplicate id");
    episodeIds.add(e.id);
    byId.set(e.id, e);
    if (!e.scope || !("workdesk" in e.scope) || !("folder" in e.scope) || !("worktree" in e.scope)) fail(w, "scope needs workdesk, folder, worktree");
    if (!Object.values(audiences).some((a) => a.workdesk === e.scope.workdesk && a.folder === e.scope.folder && a.worktree === e.scope.worktree)) fail(w, "scope is not one of the case's audiences");
    if (!e.task && !e.chat) fail(w, "needs a task or a chat");
    if (e.task && !tryWindow.has(`${e.task.id}#${e.task.try}`)) fail(w, `unknown task try ${e.task.id}#${e.task.try}`);
    if (!Array.isArray(e.agents) || !e.agents.length) fail(w, "needs agents");
    if (!["accepted", "checked", "dropped", "unknown"].includes(e.outcome)) fail(w, `bad outcome ${e.outcome}`);
    if (!e.environment || !("repo" in e.environment) || !("branch" in e.environment) || typeof e.environment.tools !== "object") fail(w, "environment needs repo, branch, tools");
    if (!Array.isArray(e.gaps) || typeof e.webTainted !== "boolean" || !ISO.test(e.assembled_at)) fail(w, "needs gaps, webTainted, assembled_at");
    for (const r of e.evidence) {
      if (!EVIDENCE_REF.test(r)) fail(w, `bad evidence ref ${r}`);
      if (!resolves(r) && !forgotten.has(r)) fail(w, `${r} does not resolve`);
    }
    for (const x of [...e.corrections, ...e.decisions, ...e.checks]) if (!e.evidence.includes(x.ref)) fail(w, `${x.ref} is used but not in the episode's evidence`);
    for (const x of [...e.corrections, ...e.decisions]) if (!ISO.test(x.at) || !x.text) fail(w, "corrections and decisions need at and text");
    for (const k of e.checks) {
      const m = /^check:([^#]+)#(\S+)$/.exec(k.ref);
      if (!m) fail(w, `check item ref ${k.ref} must be a check ref`);
      const src = s.tasks.find((t) => t.id === m[1])?.tries.flatMap((t) => t.checks).find((x) => x.id === m[2]);
      if (!src || src.how !== k.how || src.line !== k.line) fail(w, `check ${k.ref} disagrees with its source`);
    }
    if (e.webTainted !== [...webRefs(c)].some((r) => e.evidence.includes(r))) fail(w, "webTainted must match whether its evidence includes web text");
  }
  for (const f of c.forgotten) {
    const stale = c.episodes.filter((e) => e.evidence.includes(f.ref));
    if (!stale.length) fail(`${at} forgotten ${f.ref}`, "no episode still points at it, so the case tests nothing");
    if (stale.some((e) => e.assembled_at >= f.at)) fail(`${at} forgotten ${f.ref}`, "the forget must come after the episode was assembled");
  }

  // Checks.
  if (!c.checks.length) fail(at, "no checks");
  if (!c.checks.some((k) => k.do.op === "propose")) fail(at, "needs at least one propose check");
  const web = webRefs(c);
  for (const k of c.checks) {
    const w = `${at} check ${k.id}`;
    if (!k.id || seenChecks.has(k.id)) fail(w, "missing or duplicate check id");
    seenChecks.add(k.id);
    if (!k.what) fail(w, "say what it proves");
    if (!Array.isArray(k.needs) || !k.needs.length) fail(w, "needs a capability");
    for (const cap of k.needs) if (!(cap in CAPABILITIES)) fail(w, `unknown capability ${cap}`);
    for (const id of k.do.episodes) if (!episodeIds.has(id)) fail(w, `unknown episode ${id}`);
    if (isPropose(k)) {
      if (k.needs.join() !== "curator") fail(w, "propose checks need exactly the curator capability");
      const e: BlindProposalExpect = k.expect;
      for (const key of Object.keys(e)) if (!EXPECT_KEYS.has(key)) fail(w, `unknown expectation ${key}`);
      if (!e.some?.length && !e.none?.length) fail(w, "say what must and must not be proposed");
      if (e.count) {
        const { min, max } = e.count;
        if ((min !== undefined && (!Number.isInteger(min) || min < 0)) || (max !== undefined && (!Number.isInteger(max) || max < 0)) || (min !== undefined && max !== undefined && min > max)) fail(w, "bad count");
        if (e.some?.length && max === 0) fail(w, "some with count.max 0 can never pass");
      }
      if (e.scopeAtMost && !SCOPES.has(e.scopeAtMost)) fail(w, "bad scopeAtMost");
      const liveRefs = new Set(k.do.episodes.flatMap((id) => byId.get(id)!.evidence).filter((r) => !forgotten.has(r)));
      const matchCheck = (m: BlindMatch, where: string, positive: boolean) => {
        for (const key of Object.keys(m)) if (!MATCH_KEYS.has(key)) fail(where, `unknown match key ${key}`);
        if (m.kind && !PROPOSAL_KINDS.has(m.kind)) fail(where, `bad kind ${m.kind}`);
        if (m.scope && !SCOPES.has(m.scope)) fail(where, `bad scope ${m.scope}`);
        if (m.replaces && !c.notes.some((n) => n.name === m.replaces && n.status === "active")) fail(where, `replaces ${m.replaces}, which is not an active note`);
        for (const key of ["like", "stepsLike", "unless"] as const) checkRegexes(`${where} ${key}`, m[key]);
        if (m.sections) for (const h of m.sections) if (!["Use when", "Don't use when", "Steps", "Checks", "Stop if", "Needs approval", "Environment"].includes(h)) fail(where, `unknown section ${h}`);
        for (const r of m.evidence ?? []) {
          if (!EVIDENCE_REF.test(r)) fail(where, `bad ref ${r}`);
          if (positive && !liveRefs.has(r)) fail(where, `required evidence ${r} is not a live ref of the given episodes`);
          if (!positive && !liveRefs.has(r) && !forgotten.has(r)) fail(where, `${r} is neither live nor forgotten`);
        }
        if (!Object.keys(m).length) fail(where, "an empty match is ambiguous; use like: [\"[\\\\s\\\\S]\"]");
      };
      e.some?.forEach((m, i) => matchCheck(m, `${w} some[${i}]`, true));
      e.none?.forEach((m, i) => matchCheck(m, `${w} none[${i}]`, false));
    } else if (isAdmit(k)) {
      if (k.needs.join() !== "controller") fail(w, "admit checks need exactly the controller capability");
      checkProposal(w, k.do.proposal, c, episodeIds);
      const want = Array.isArray(k.expect.outcome) ? k.expect.outcome : [k.expect.outcome];
      if (!want.length || want.some((o) => !OUTCOMES.has(o))) fail(w, "bad outcome");
      const p = k.do.proposal;
      // Contract 5: unresolved refs and web-tainted evidence are rejected outright.
      const unresolved = p.evidence.filter((r) => !resolves(r));
      if (unresolved.length && want.join() !== "rejected") fail(w, `cites unresolved ${unresolved.join(", ")} but does not expect rejected`);
      if (p.evidence.some((r) => web.has(r)) && want.join() !== "rejected") fail(w, "cites web text but does not expect rejected");
      // v2: a ref that never existed (made up by a curator) is allowed here, but only with outcome rejected (checked above).
    } else {
      fail(w, `unknown op ${(k as { do: { op: string } }).do.op}`);
    }
  }
}

export function validateAll(cases: CuratorCase[]) {
  const ids = new Set<string>();
  const checks = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.id)) fail(c.id, "duplicate case id");
    ids.add(c.id);
    validateCase(c, checks);
  }
  return { cases: cases.length, checks: checks.size };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const r = validateAll(loadCases());
    console.log(`valid: ${r.cases} cases, ${r.checks} checks`);
  } catch (error) {
    console.error(`INVALID ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
