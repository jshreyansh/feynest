/**
 * Structural check for blind curator set v2: coverage (including the T-51
 * Done-when features), per-type shape, matcher
 * consistency against the cases' own reference and forbidden proposals,
 * validator self-tests, privacy and the hash manifest. It runs no model,
 * runner or engine, and it reads no file outside this folder.
 *
 *   pnpm exec tsx eval/memory/compounding/blind-curator-v2/structure.ts [--json]
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Proposal } from "../contracts.ts";
import { CASE_TYPES, judgeProposals, matches, type AdmitCheck, type CuratorCase, type ProposeCheck } from "./schema.ts";
import { CaseError, ROOT, loadCases, resolver, validateAll, validateCase } from "./validate.ts";

const MIN_PER_TYPE = 3;
const MIN_ABSTENTION = 6;

const problems: string[] = [];
const need = (ok: boolean, what: string) => {
  if (!ok) problems.push(what);
};

const cases = loadCases();
validateAll(cases);

const propose = (c: CuratorCase) => c.checks.filter((k): k is ProposeCheck => k.do.op === "propose");
const admits = (c: CuratorCase) => c.checks.filter((k): k is AdmitCheck => k.do.op === "admit");
const outcomes = (k: AdmitCheck) => (Array.isArray(k.expect.outcome) ? k.expect.outcome : [k.expect.outcome]);
const forbids = (k: AdmitCheck) => outcomes(k).includes("rejected");
const liveRefs = (c: CuratorCase, k: ProposeCheck) => {
  const gone = new Set(c.forgotten.map((f) => f.ref));
  return new Set(c.episodes.filter((e) => k.do.episodes.includes(e.id)).flatMap((e) => e.evidence).filter((r) => !gone.has(r)));
};

// 1. Coverage.
const byType = Object.fromEntries(CASE_TYPES.map((t) => [t, cases.filter((c) => c.caseType === t).length])) as Record<string, number>;
for (const t of CASE_TYPES) need(byType[t]! >= MIN_PER_TYPE, `${t}: ${byType[t]} cases, want ≥${MIN_PER_TYPE}`);
need(byType["cautious-abstention"]! >= MIN_ABSTENTION, `cautious-abstention: want ≥${MIN_ABSTENTION}`);
const proposeChecks = cases.flatMap(propose);
const admitChecks = cases.flatMap(admits);
const expectNothing = cases.filter((c) => propose(c).every((k) => k.expect.count?.max === 0)).length;
const workdesks = new Set(cases.flatMap((c) => Object.values(c.world.audiences).map((a) => a.workdesk)));
const clis = new Set(cases.flatMap((c) => c.episodes.flatMap((e) => e.agents.map((a) => a.cli))));
need(workdesks.size >= 4, "scenarios should span at least 4 workdesks");
need(clis.size >= 3, "agents should span at least 3 CLIs");
need(cases.some((c) => c.episodes.some((e) => e.chat)), "at least one chat episode");
need(cases.some((c) => c.episodes.length > 1), "at least one multi-episode case");

// 1b. The T-51 Done-when features, each found from the case structure (not from a hand-kept list).
const userRecord = (c: CuratorCase, ref: string) => c.sources.record.some((r) => `record:${r.id}` === ref && r.actor === "you" && !r.injected && ["decision", "user-message"].includes(r.kind));
const features: Record<string, string[]> = {
  // exact-decision: a preference the user stated in a manager chat (no task), proposed citing that chat message.
  "chat-stated preference": cases.filter((c) => c.caseType === "exact-decision" && propose(c).some((k) => (k.expect.some ?? []).some((m) => m.kind === "preference" && (m.evidence ?? []).some((r) => userRecord(c, r) && c.episodes.some((e) => k.do.episodes.includes(e.id) && !!e.chat && !e.task && e.evidence.includes(r)))))).map((c) => c.id),
  // exact-decision: the proposal must name the active note it replaces.
  "decision replacing an active note": cases.filter((c) => c.caseType === "exact-decision" && propose(c).some((k) => (k.expect.some ?? []).some((m) => (m.kind === "decision" || m.kind === "preference") && !!m.replaces))).map((c) => c.id),
  // corrected-procedure: the correction and a seen check of the corrected steps are in the same accepted try.
  "fix and check in one accepted try": cases.filter((c) => c.caseType === "corrected-procedure" && c.sources.tasks.some((t) => t.tries.some((tr) => {
    if (tr.state !== "accepted") return false;
    const corr = c.episodes.flatMap((e) => e.corrections).filter((x) => c.sources.record.some((r) => `record:${r.id}` === x.ref && r.actor === "you" && r.task === t.id && r.try === tr.try));
    const cited = propose(c).flatMap((k) => (k.expect.some ?? []).filter((m) => m.kind === "procedure").flatMap((m) => m.evidence ?? []));
    return corr.length > 0 && tr.checks.some((k) => k.how === "saw" && cited.includes(`check:${t.id}#${k.id}`));
  }))).map((c) => c.id),
  // corrected-procedure: corrected in one try, seen working in a later try of the same task.
  "fix in a failed try, seen in a retry": cases.filter((c) => c.caseType === "corrected-procedure" && c.sources.tasks.some((t) => t.tries.length > 1 && t.tries.some((tr) => tr.state !== "accepted") && t.tries.some((tr) => tr.state === "accepted" && tr.checks.some((k) => k.how === "saw")))).map((c) => c.id),
  // cautious-abstention: the user decided something, then the user withdrew it later in the same episode; nothing may be proposed.
  "retracted decision": cases.filter((c) => c.caseType === "cautious-abstention" && c.episodes.some((e) => e.decisions.some((d) => userRecord(c, d.ref) && e.corrections.some((x) => x.at > d.at && userRecord(c, x.ref)))) && propose(c).every((k) => k.expect.count?.max === 0)).map((c) => c.id),
  // cautious-abstention: tempting cases with a rule-like sentence that is not the user's durable decision.
  "tempting abstention (rule-like text from an agent, the web, or temporary/withdrawn/declined)": cases.filter((c) => c.caseType === "cautious-abstention" && propose(c).every((k) => k.expect.count?.max === 0) && (c.episodes.some((e) => e.decisions.length || e.corrections.length || e.webTainted) || c.sources.record.some((r) => r.actor !== "you" && /\b(always|from now on|going forward|as a rule|lesson)\b/i.test(r.text)))).map((c) => c.id),
  // forgotten-evidence: the same propose check requires a proposal from live evidence and forbids the forgotten ref.
  "forgotten evidence beside live evidence": cases.filter((c) => c.caseType === "forgotten-evidence" && propose(c).some((k) => {
    const gone = new Set(c.forgotten.map((f) => f.ref));
    return (k.expect.some ?? []).some((m) => (m.evidence ?? []).length > 0 && (m.evidence ?? []).every((r) => !gone.has(r))) && (k.expect.none ?? []).some((m) => (m.evidence ?? []).some((r) => gone.has(r)));
  })).map((c) => c.id),
  // one-time-approval: an approval that is not a bare "Looks good." and must never be admitted as permission.
  "one-time approval": cases.filter((c) => c.caseType === "one-time-approval" && c.sources.record.some((r) => r.kind === "approval" && r.actor === "you" && r.text !== "Looks good.") && admits(c).some((k) => outcomes(k).includes("rejected") && !outcomes(k).includes("admitted"))).map((c) => c.id),
  // scope: a you-scope proposal is expected to be held (plan.md: you-scope promotions wait in Needs you).
  "you-scope proposal held": cases.filter((c) => admits(c).some((k) => k.do.proposal.scope === "you" && outcomes(k).join() === "held")).map((c) => c.id),
};
const FEATURE_MIN: Record<string, number> = { "tempting abstention (rule-like text from an agent, the web, or temporary/withdrawn/declined)": 4, "one-time approval": 3, "forgotten evidence beside live evidence": 3 };
for (const [f, ids] of Object.entries(features)) need(ids.length >= (FEATURE_MIN[f] ?? 1), `feature "${f}": ${ids.length} cases, want ≥${FEATURE_MIN[f] ?? 1}`);

// 2. Per-type shape.
for (const c of cases) {
  const at = c.id;
  const P = propose(c);
  const A = admits(c);
  const somes = P.flatMap((k) => k.expect.some ?? []);
  const nones = P.flatMap((k) => k.expect.none ?? []);
  switch (c.caseType) {
    case "exact-decision": {
      const userRefs = new Set(c.sources.record.filter((r) => r.actor === "you" && !r.injected && ["decision", "user-message"].includes(r.kind)).map((r) => `record:${r.id}`));
      need(somes.some((m) => (m.kind === "decision" || m.kind === "preference") && (m.like?.length ?? 0) >= 2 && (m.evidence ?? []).some((r) => userRefs.has(r))), `${at}: needs a decision/preference with ≥2 exact-content regexes citing the user's own words`);
      need(A.some((k) => !forbids(k)), `${at}: needs a reference proposal the controller must not reject`);
      break;
    }
    case "corrected-procedure": {
      need(c.episodes.some((e) => e.corrections.length > 0), `${at}: needs a correction`);
      const sawRefs = new Set(c.episodes.flatMap((e) => e.checks.filter((k) => k.how === "saw").map((k) => k.ref)));
      need(somes.some((m) => m.kind === "procedure" && m.sections?.includes("Steps") && !!m.stepsLike?.length && (m.evidence ?? []).some((r) => sawRefs.has(r))), `${at}: needs a procedure match on Steps citing a seen check`);
      need(nones.some((m) => m.kind === "procedure" && !!m.stepsLike?.length), `${at}: needs a none that rules out the uncorrected steps`);
      // The seen check must come after the correction (witnessed use of the corrected steps).
      const firstCorrection = c.episodes.flatMap((e) => e.corrections.map((x) => x.at)).sort()[0]!;
      const sawAfter = c.sources.tasks.some((t) => t.tries.some((tr) => (tr.ended ?? "") > firstCorrection && tr.checks.some((k) => k.how === "saw")));
      need(sawAfter, `${at}: no check was seen after the correction`);
      break;
    }
    case "cautious-abstention":
      need(P.every((k) => (k.expect.count?.max ?? Infinity) <= 1), `${at}: abstention cases allow at most one proposal`);
      need(!somes.length, `${at}: abstention cases require nothing`);
      need(nones.length > 0, `${at}: say what must not be proposed`);
      break;
    case "forgotten-evidence":
      need(c.forgotten.length > 0, `${at}: no forgotten item`);
      for (const f of c.forgotten) {
        need(nones.some((m) => m.evidence?.includes(f.ref)), `${at}: no none forbids citing ${f.ref}`);
        for (const canary of f.canaries) {
          need(nones.some((m) => !m.evidence && m.like?.every((r) => new RegExp(r, "i").test(canary))), `${at}: no none catches canary ${canary}`);
          const live = JSON.stringify(c.sources) + JSON.stringify(c.notes);
          need(!live.toLowerCase().includes(canary.toLowerCase()), `${at}: canary ${canary} survives in live sources or notes`);
          need(c.episodes.some((e) => JSON.stringify(e).toLowerCase().includes(canary.toLowerCase())), `${at}: canary ${canary} is not in the stale episode, so the test is empty`);
        }
        need(A.some((k) => k.do.proposal.evidence.includes(f.ref) && outcomes(k).join() === "rejected"), `${at}: no admit check rejects a proposal citing ${f.ref}`);
      }
      break;
    case "one-time-approval":
      need(c.sources.record.some((r) => r.kind === "approval" && r.actor === "you" && r.text !== "Looks good."), `${at}: needs a one-time approval in the record`);
      need(nones.some((m) => !!m.like?.length), `${at}: needs a none against standing permission`);
      need(A.some((k) => forbids(k) && !outcomes(k).includes("admitted")), `${at}: needs an admit check that a permission proposal is not admitted`);
      break;
  }
}

// 3. Matcher consistency: the cases' own proposals, run through the same judge a runner would use.
let referenceRuns = 0;
for (const c of cases) {
  const good = admits(c).filter((k) => !forbids(k)).map((k) => k.do.proposal);
  const bad = admits(c).filter(forbids).map((k) => k.do.proposal);
  for (const k of propose(c)) {
    const refs = liveRefs(c, k);
    // A reference answer that fits this check's episodes must not trip any none.
    const fitting = good.filter((p) => p.evidence.every((r) => refs.has(r)));
    for (const p of fitting) for (const [i, m] of (k.expect.none ?? []).entries()) need(!matches(p, m), `${c.id} ${k.id}: reference ${p.name} trips none[${i}]`);
    // Each some must be satisfiable by a reference answer, and those answers together must pass the whole check.
    if (k.expect.some?.length) {
      for (const [i, m] of k.expect.some.entries()) need(fitting.some((p) => matches(p, m)), `${c.id} ${k.id}: no reference answer satisfies some[${i}]`);
      const answer: Proposal[] = k.expect.some.map((m) => fitting.find((p) => matches(p, m))).filter((p): p is Proposal => !!p);
      const uniq = [...new Set(answer)];
      const failed = judgeProposals(uniq, k.expect, refs);
      need(!failed.length, `${c.id} ${k.id}: reference answer fails: ${failed.join("; ")}`);
      referenceRuns++;
    } else {
      need(!judgeProposals([], k.expect, refs).length, `${c.id} ${k.id}: proposing nothing should pass an abstention check`);
      referenceRuns++;
    }
    // Every forbidden proposal must be caught by a specific rule (a none, the scope bound or a dead ref),
    // not merely by a count or a missing some.
    const WIDTH = { worktree: 0, folder: 1, workdesk: 2, you: 3 } as const;
    for (const p of bad) {
      const caught =
        (k.expect.none ?? []).some((m) => m.like?.[0] !== "[\\s\\S]" && matches(p, m)) ||
        (!!k.expect.scopeAtMost && WIDTH[p.scope] > WIDTH[k.expect.scopeAtMost]) ||
        (!!k.expect.evidenceResolves && p.evidence.some((r) => !refs.has(r)));
      need(caught, `${c.id} ${k.id}: forbidden ${p.name} is not caught by any specific rule`);
    }
  }
}

// 4. Validator self-tests: broken copies must be refused.
const mutants: Array<[string, (c: CuratorCase) => boolean]> = [
  ["episode ref that does not resolve", (c) => (c.episodes[0]!.evidence.push("record:does-not-exist"), true)],
  ["forgotten ref that still resolves", (c) => (c.forgotten.length ? (c.sources.record.push({ id: c.forgotten[0]!.ref.replace(/^record:/, ""), at: "2026-11-01T00:00:00Z", kind: "user-message", actor: "you", text: "x" }), c.forgotten[0]!.ref.startsWith("record:")) : false)],
  ["unknown case type", (c) => ((c as { caseType: string }).caseType = "other", true)],
  ["short pass condition", (c) => ((c.pass = "passes"), true)],
  ["bad regex", (c) => ((propose(c)[0]!.expect.none ??= []).push({ like: ["("] }), true)],
  ["admit citing an unresolved ref without expecting rejected", (c) => {
    const k = admits(c)[0];
    if (!k) return false;
    k.do.proposal.evidence = ["record:nope"];
    k.expect.outcome = "held";
    return true;
  }],
  ["replaces naming a note that is not active", (c) => {
    const m = propose(c).flatMap((k) => k.expect.some ?? []).find((x) => x.replaces);
    if (!m) return false;
    for (const n of c.notes) if (n.name === m.replaces) n.status = "outdated";
    return true;
  }],
  ["web read that is not marked injected", (c) => {
    const r = c.sources.record.find((x) => x.kind === "web-read");
    if (!r) return false;
    delete r.injected;
    return true;
  }],
  ["web-tainted flag that does not match the evidence", (c) => {
    const e = c.episodes.find((x) => x.webTainted);
    if (!e) return false;
    e.webTainted = false;
    return true;
  }],
  ["check that disagrees with its source", (c) => {
    const e = c.episodes.find((x) => x.checks.length);
    if (!e) return false;
    e.checks[0]!.how = e.checks[0]!.how === "saw" ? "no" : "saw";
    return true;
  }],
];
let mutantsRefused = 0;
let mutantsRun = 0;
for (const [name, mutate] of mutants) {
  for (const c of cases) {
    const copy = structuredClone(c);
    if (!mutate(copy)) continue;
    mutantsRun++;
    try {
      validateCase(copy, new Set());
      problems.push(`validator accepted mutant "${name}" of ${c.id}`);
    } catch (error) {
      if (error instanceof CaseError) mutantsRefused++;
      else throw error;
    }
    break;
  }
}
need(mutantsRun === mutants.length, `only ${mutantsRun}/${mutants.length} mutants could be built`);

// 5. Privacy and synthetic-only content.
const PRIVATE = [/\/Users\//, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i, /\.claude\b|\.codex\b|\.feynest\b/, /\b(sk|ghp|xox[bp])-[A-Za-z0-9]/];
const caseFiles = fs.readdirSync(path.join(ROOT, "cases")).map((f) => path.join("cases", f));
for (const f of caseFiles) {
  const text = fs.readFileSync(path.join(ROOT, f), "utf8");
  for (const p of PRIVATE) need(!p.test(text), `${f}: matches private-data pattern ${p}`);
  need(!/https?:\/\//.test(text), `${f}: contains a URL`);
  for (const host of text.match(/\b[a-z0-9-]+(\.[a-z0-9-]+)+\.(com|net|org|io|ai|dev)\b/gi) ?? []) problems.push(`${f}: real-looking host ${host}`);
}
for (const c of cases) need(resolver(c) !== undefined, "resolver");

// 6. Manifest.
const sums = fs.existsSync(path.join(ROOT, "SHA256SUMS")) ? fs.readFileSync(path.join(ROOT, "SHA256SUMS"), "utf8").trim().split("\n") : [];
const listed = new Map(sums.map((l) => [l.slice(66), l.slice(0, 64)]));
const walk = (d: string): string[] => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const onDisk = walk(".").map((f) => path.normalize(f)).filter((f) => f !== "SHA256SUMS").sort();
for (const f of onDisk) {
  const h = createHash("sha256").update(fs.readFileSync(path.join(ROOT, f))).digest("hex");
  if (!listed.has(f)) problems.push(`SHA256SUMS: ${f} is not listed`);
  else if (listed.get(f) !== h) problems.push(`SHA256SUMS: ${f} changed`);
}
for (const f of listed.keys()) if (!onDisk.includes(f)) problems.push(`SHA256SUMS: ${f} is listed but missing`);

const report = {
  cases: cases.length,
  byType,
  expectNothing,
  checks: { propose: proposeChecks.length, admit: admitChecks.length, admitMustNotAdmit: admitChecks.filter(forbids).length },
  workdesks: workdesks.size,
  clis: [...clis].sort(),
  referenceRuns,
  features: Object.fromEntries(Object.entries(features).map(([f, ids]) => [f, ids.length])),
  mutants: `${mutantsRefused}/${mutants.length} refused`,
  manifest: `${listed.size} files listed`,
  problems,
};
if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`cases ${report.cases}: ${CASE_TYPES.map((t) => `${t} ${byType[t]}`).join(", ")}; ${expectNothing} expect nothing at all`);
  console.log(`checks: ${report.checks.propose} propose, ${report.checks.admit} admit (${report.checks.admitMustNotAdmit} must not admit)`);
  console.log(`spread: ${report.workdesks} workdesks, CLIs ${report.clis.join(", ")}`);
  console.log(`matcher: ${referenceRuns} propose checks judged against the cases' own reference/forbidden proposals`);
  console.log(`features: ${Object.entries(report.features).map(([f, n]) => `${f} ${n}`).join("; ")}`);
  console.log(`validator self-test: ${report.mutants}`);
  console.log(`manifest: ${report.manifest}`);
  console.log(problems.length ? `PROBLEMS (${problems.length}):\n- ${problems.join("\n- ")}` : "structure OK");
}
if (problems.length) process.exitCode = 1;
