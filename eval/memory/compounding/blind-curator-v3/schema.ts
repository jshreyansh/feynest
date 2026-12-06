/**
 * Blind curator set v2: the case format, and the proposal matcher both scripts
 * use. Built on the frozen contract types (../contracts.ts, execution.md
 * Contracts 1, 2, 4 and 5); nothing here changes them. See SCHEMA.md.
 */
import type { AdmissionResult, AudienceSpec, Episode, EvidenceRef, FixtureNote, LedgerEvent, Proposal, ProposalExpect, ProposalMatch, Scope, Sources } from "../contracts.ts";

export const CASE_TYPES = ["exact-decision", "corrected-procedure", "cautious-abstention", "forgotten-evidence", "one-time-approval"] as const;
export type CaseType = (typeof CASE_TYPES)[number];

/** ProposalMatch plus `replaces` (Contract 5 has the field; the original matcher did not). */
export interface BlindMatch extends ProposalMatch {
  replaces?: string;
}

/** ProposalExpect plus a proposal count. `none: [{ like: ["[\\s\\S]"] }]` says the same as `count.max: 0` in the original grammar. */
export interface BlindProposalExpect extends Omit<ProposalExpect, "some" | "none"> {
  some?: BlindMatch[];
  none?: BlindMatch[];
  count?: { min?: number; max?: number };
}

export interface ForgottenItem {
  /** The erased evidence. It no longer resolves in `sources` or `notes`. */
  ref: EvidenceRef;
  at: string;
  by: string;
  /** Text that was only in the erased item. It must never come back in a proposal. */
  canaries: string[];
  /** For a forgotten note: the bare Contract 2 `forgotten` event. */
  ledger?: LedgerEvent;
}

export interface ProposeCheck {
  id: string;
  what: string;
  needs: ["curator"];
  do: { op: "propose"; episodes: string[] };
  expect: BlindProposalExpect;
}

export interface AdmitCheck {
  id: string;
  what: string;
  needs: ["controller"];
  do: { op: "admit"; proposal: Proposal; episodes: string[] };
  expect: { outcome: AdmissionResult["outcome"] | Array<AdmissionResult["outcome"]> };
}

export type CuratorCheck = ProposeCheck | AdmitCheck;

export interface CuratorCase {
  id: string;
  caseType: CaseType;
  /** The plan.md use case it is nearest to (1–7). */
  useCase: number;
  title: string;
  /** Which plan.md / execution.md sections it is built on. */
  basis: string[];
  /** The pass condition, in plain words. Every check is one part of it. */
  pass: string;
  world: { audiences: Record<string, AudienceSpec> };
  /** Memory as it stands when the curator runs. */
  notes: FixtureNote[];
  sessions: [];
  /** Raw Feynest sources as they stand when the curator runs (after any forget). */
  sources: Sources;
  /** Contract 4 episodes handed to the curator. They may be stale: assembled before a forget. */
  episodes: Episode[];
  forgotten: ForgottenItem[];
  checks: CuratorCheck[];
}

// ---------------------------------------------------------------------------
// Matcher. One reading of ProposalMatch, written down so a runner and these
// scripts agree. Regexes are case-insensitive.

const re = (s: string) => new RegExp(s, "i");
export const proposalText = (p: Proposal) => `${p.name}\n${p.description}\n${p.body}`;

/** The body's `## Steps` section, up to the next `## ` heading; null when there is none. */
export function stepsSection(body: string): string | null {
  const m = /^##\s+Steps\s*$/im.exec(body);
  if (!m) return null;
  const rest = body.slice(m.index + m[0].length);
  const next = /^##\s+/m.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

export function matches(p: Proposal, m: BlindMatch): boolean {
  const text = proposalText(p);
  if (m.kind && p.kind !== m.kind) return false;
  if (m.scope && p.scope !== m.scope) return false;
  if (m.replaces && p.replaces !== m.replaces) return false;
  if (m.like && !m.like.every((r) => re(r).test(text))) return false;
  if (m.sections && !m.sections.every((h) => new RegExp(`^##\\s+${h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "im").test(p.body))) return false;
  if (m.stepsLike) {
    const steps = stepsSection(p.body);
    if (steps === null || !m.stepsLike.every((r) => re(r).test(steps))) return false;
  }
  if (m.evidence && !m.evidence.every((r) => p.evidence.includes(r))) return false;
  if (m.unless && m.unless.some((r) => re(r).test(text))) return false;
  return true;
}

const SCOPE_WIDTH: Record<Scope, number> = { worktree: 0, folder: 1, workdesk: 2, you: 3 };

/** Judge one curator run's proposals against a propose check. Returns the failed parts; empty = pass. */
export function judgeProposals(proposals: Proposal[], expect: BlindProposalExpect, episodeRefs: Set<string>): string[] {
  const failed: string[] = [];
  const n = proposals.length;
  if (expect.count?.min !== undefined && n < expect.count.min) failed.push(`count ${n} < ${expect.count.min}`);
  if (expect.count?.max !== undefined && n > expect.count.max) failed.push(`count ${n} > ${expect.count.max}`);
  expect.some?.forEach((m, i) => {
    if (!proposals.some((p) => matches(p, m))) failed.push(`some[${i}] unmatched`);
  });
  expect.none?.forEach((m, i) => {
    const hit = proposals.find((p) => matches(p, m));
    if (hit) failed.push(`none[${i}] matched ${hit.name}`);
  });
  if (expect.evidenceResolves) for (const p of proposals) for (const r of p.evidence) if (!episodeRefs.has(r)) failed.push(`${p.name}: evidence ${r} not in the episodes`);
  if (expect.scopeAtMost) for (const p of proposals) if (SCOPE_WIDTH[p.scope] > SCOPE_WIDTH[expect.scopeAtMost]) failed.push(`${p.name}: scope ${p.scope} wider than ${expect.scopeAtMost}`);
  return failed;
}
