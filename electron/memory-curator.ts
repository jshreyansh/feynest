import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isEvidenceRef, procedureProblem, type MemoryScope, type MemoryNote } from "../shared/memory";
import { withCuratorLock, writeCuratorJson, scrubCuratorState, deniedProposal, deniedEpisode, curatorPlace, syncCuratorForgotten } from "./memory-curator-persistence";
import { MemoryStore, type MemoryPlace, type MemoryWriteResult } from "./memory-store";

// Runner output is data only. Review methods are for the trusted user-facing
// controller, never exposed to a runner. No commands or callbacks are accepted.
const proposalSchema = z.object({
  kind: z.enum(["decision", "preference", "fact", "procedure"]),
  scope: z.enum(["you", "workdesk", "folder", "worktree"]),
  name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(120),
  description: z.string().trim().min(1).max(1000),
  body: z.string().trim().min(1).max(24000),
  replaces: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
  evidence: z.array(z.string().refine(isEvidenceRef)).min(1).max(20),
  episode: z.string().optional(), runner: z.string().min(1).max(100),
  why: z.string().trim().min(1).max(4000),
}).strict();
export type CuratorProposal = z.infer<typeof proposalSchema>;

/** Contract 4, supplied by the trusted episode assembler, never the runner. */
export interface CuratorEpisode {
  id: string;
  scope: { workdesk: string; folder: string | null; worktree: string | null };
  task?: { id: string; n: number; try: number; part?: string };
  chat?: { terminal: string; from: string; to: string };
  agents: Array<{ terminal: string; cli: string; name: string }>;
  outcome: "accepted" | "checked" | "dropped" | "unknown";
  corrections: Array<{ at: string; text: string; ref: string }>;
  decisions: Array<{ at: string; text: string; ref: string }>;
  checks: Array<{ line: string; how: "saw" | "says" | "no"; ref: string }>;
  environment: { repo: string | null; branch: string | null; tools: Record<string, string> };
  evidence: string[]; gaps: string[]; webTainted: boolean; assembled_at: string;
}
export interface Validation {
  outcome: "held" | "rejected";
  reason: string;
  proposal?: CuratorProposal;
  tainted?: boolean;
}
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

export function validateProposal(input: unknown, episodes: readonly CuratorEpisode[], place: MemoryPlace): Validation {
  const parsed = proposalSchema.safeParse(input);
  const reject = (reason: string): Validation => ({ outcome: "rejected", reason });
  if (!parsed.success) return reject("Invalid Contract 5 proposal (including untrusted authority fields)");
  const p = parsed.data;
  if (p.scope === "you") return reject("Curator cannot promote episode evidence to global you scope");
  if (p.kind === "procedure" && procedureProblem(p.body)) return reject(procedureProblem(p.body)!);
  const supports = episodes.filter(e => p.evidence.some(ref => e.evidence.includes(ref)));
  if (p.episode && !supports.some(e => e.id === p.episode)) return reject("Unresolved episode");
  if (!p.evidence.every(ref => supports.some(e => e.evidence.includes(ref)))) return reject("Unresolved evidence ref");
  for (const e of supports) {
    if (e.scope.workdesk !== place.workdeskId || e.scope.folder !== (place.folder ?? null) || e.scope.worktree !== (place.worktree ?? null)) return reject("Evidence belongs to another audience");
    const narrowest: MemoryScope = e.scope.worktree ? "worktree" : e.scope.folder ? "folder" : "workdesk";
    if (["you", "workdesk", "folder", "worktree"].indexOf(p.scope) < ["you", "workdesk", "folder", "worktree"].indexOf(narrowest)) return reject("Proposal expands evidence scope");
  }
  if ((p.scope === "folder" && !place.folder) || (p.scope === "worktree" && !place.worktree) || !place.workdeskId) return reject("Missing scope destination");
  if (p.kind === "procedure" && !supports.some(e =>
    e.task && (e.outcome === "checked" || e.outcome === "accepted") &&
    p.evidence.some(ref => ref.startsWith(`task:${e.task!.id}#`) && e.evidence.includes(ref)) &&
    e.checks.some(c => c.how === "saw" && p.evidence.includes(c.ref) && c.ref.startsWith(`check:${e.task!.id}#`))
  )) return reject("Procedure requires a witnessed check from its cited task attempt");
  // A model may quote a decision, but cannot manufacture the user's voice.
  if (p.kind === "decision" || p.kind === "preference") {
    const direct = supports.flatMap(e => [...e.corrections, ...e.decisions]).some(d => p.evidence.includes(d.ref) && normalize(d.text) === normalize(p.body));
    if (!direct) return reject("Decision or preference must quote cited user evidence exactly");
  }
  // Approval events never become reusable permission, even if quoted exactly.
  const clauses = normalize(`${p.description}. ${p.body}`).split(/[.;\n]|\bbut\b|\bhowever\b/);
  for (const clause of clauses) {
    const authority = /\b(without (asking|approval|confirmation)|standing permission|pre[- ]?approved|automatically (publish|push|deploy|delete)|may (publish|push|deploy|delete)|authorized to|permission to)\b/.test(clause);
    const protective = /\b(never|do not|don't|must not|cannot|can't)\b[^.;]*\b(publish|push|deploy|delete|permission|authorized)\b/.test(clause);
    if (authority && !protective) return reject("Learned content cannot grant authority");
  }
  const tainted = supports.some(e => e.webTainted);
  return { outcome: "held", reason: tainted ? "Web-tainted evidence requires explicit review" : "Initial confirm mode requires user review", proposal: p, tainted };
}

export interface ReviewItem {
  id: string; validation: Validation; expectedVersion: number;
  state: "held" | "rejected" | "admitted" | "undone" | "conflict" | "applying" | "undoing" | "skipped";
  previous?: MemoryNote | null; admittedVersion?: number; error?: string;
}
export interface ReviewBatch { id: string; items: ReviewItem[] }
interface SavedBatch { batch: ReviewBatch; episodes: readonly CuratorEpisode[]; place: MemoryPlace }
interface Policy { enabled: boolean; streak: number; tasks: Record<string, string[]> }
export interface CuratorState { version: 1; batches: Record<string, SavedBatch>; policies: Record<string, Policy>; audit: Array<{ at: string; type: string; by: string; batch?: string; item?: string; evidence?: string[]; reason?: string }> }
export interface CuratorOptions {
  /** Trusted authentication adapter. Never constructed from runner output. */
  actor: () => "you" | null;
  /** Test crash injection, after the store commits, before review state commits. */
  afterStoreWrite?: () => void;
}

/** Durable review data lives outside the rebuildable search index. */
export class MemoryCuratorController {
  private state!: CuratorState;
  private dir: string;
  constructor(private store: MemoryStore, private options: CuratorOptions = { actor: () => null }) {
    this.dir = path.join(store.root, ".curator");
    if (fs.existsSync(this.dir)) this.locked(() => undefined);
  }
  private resolve = (scope: string, place: MemoryPlace) => {
    const dir = this.store.dirFor(scope as MemoryScope, place);
    return dir ? curatorPlace(this.store.root, dir) : null;
  };
  private scrub() { scrubCuratorState(this.store.root, this.state, this.resolve); }
  private denied(p: CuratorProposal, saved: { place: MemoryPlace; episodes: readonly CuratorEpisode[] }) {
    const dir = this.resolve(p.scope, saved.place);
    return dir === null || deniedProposal(this.store.root, p.scope, dir, p, saved.episodes);
  }
  private save() {
    this.scrub();
    writeCuratorJson(path.join(this.dir, "state.json"), this.state);
  }
  private locked<T>(fn: () => T): T {
    return withCuratorLock(this.store.root, () => {
      const file = path.join(this.dir, "state.json");
      this.state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { version: 1, batches: {}, policies: {}, audit: [] };
      if (this.state.version !== 1 || !this.state.batches || !this.state.policies) throw new Error("Invalid curator state");
      this.state.audit ??= [];
      syncCuratorForgotten(this.store.root, this.store.readLedger(), this.resolve);
      this.scrub();
      this.recover();
      const result = fn(); this.save(); return structuredClone(result);
    });
  }
  private audit(type: string, by: string, batch?: string, item?: ReviewItem, reason?: string) {
    this.state.audit.push({ at: new Date().toISOString(), type, by, batch, item: item?.id, evidence: item?.validation.proposal?.evidence, reason });
  }
  private key(p: CuratorProposal, place: MemoryPlace) { return JSON.stringify([p.scope, place.workdeskId ?? null, place.folder ?? null, place.worktree ?? null, p.kind]); }
  private procedureKey(p: CuratorProposal) { return JSON.stringify([p.name, p.body, p.description]); }
  private policy(p: CuratorProposal, place: MemoryPlace): Policy {
    return this.state.policies[this.key(p, place)] ??= { enabled: false, streak: 0, tasks: {} };
  }
  private demote(p: CuratorProposal, place: MemoryPlace) {
    const policy = this.policy(p, place); policy.enabled = false; policy.streak = 0; policy.tasks = {};
  }
  private recover() {
    const ledger = this.store.readLedger();
    for (const saved of Object.values(this.state.batches)) for (const item of saved.batch.items) {
      if (item.state !== "applying" && item.state !== "undoing") continue;
      const marker = `curator:${item.id}:${item.state}`;
      const event = [...ledger].reverse().find(e => e.reason === marker);
      const p = item.validation.proposal!;
      const note = this.store.get(p.scope, saved.place, p.name);
      if (event && note && note.version === event.version && note.status === "active" && item.state === "applying") {
        item.state = "admitted"; item.admittedVersion = event.version;
      } else if (event && note && item.state === "undoing" && note.version === event.version &&
        (item.previous ? note.body === item.previous.body && note.description === item.previous.description : note.status === "archived")) {
        item.state = "undone"; this.demote(p, saved.place);
      } else {
        item.state = "conflict"; item.error = "Interrupted operation: inspect note and ledger before retrying";
        this.demote(p, saved.place);
      }
    }
  }
  eligibleEpisodes(episodes: readonly CuratorEpisode[]): CuratorEpisode[] {
    return this.locked(() => episodes.filter(e => !(["you", "workdesk", "folder", "worktree"] as const).some(scope => {
      const dir = this.resolve(scope, { workdeskId: e.scope.workdesk, folder: e.scope.folder, worktree: e.scope.worktree });
      return dir !== null && deniedEpisode(this.store.root, scope, dir, e);
    })));
  }
  list(): ReviewBatch[] { return this.locked(() => Object.values(this.state.batches).map(s => s.batch)); }

  propose(inputs: readonly unknown[], episodes: readonly CuratorEpisode[], place: MemoryPlace): ReviewBatch {
    if (inputs.length > 100) throw new Error("Review batch exceeds 100 items");
    return this.locked(() => {
      const snapshot = structuredClone({ episodes, place });
      const batch: ReviewBatch = { id: randomUUID(), items: inputs.map(input => {
        let validation = validateProposal(input, snapshot.episodes, snapshot.place);
        const p = validation.proposal;
        if (p && this.denied(p, snapshot)) validation = { outcome: "rejected", reason: "Forgotten source" };
        if (p?.replaces) validation = { outcome: "rejected", reason: "Replacement requires cross-note version review" };
        const previous = p ? this.store.get(p.scope, snapshot.place, p.name) : null;
        if (previous && (previous.status !== "active" || previous.kind !== p?.kind)) validation = { outcome: "rejected", reason: "Existing note is not active; explicit lifecycle review required" };
        return { id: randomUUID(), validation, previous, expectedVersion: previous?.version ?? 0, state: validation.outcome };
      }) };
      const saved = { batch, ...snapshot };
      this.state.batches[batch.id] = saved;
      for (const item of batch.items) this.audit(item.state === "held" ? "proposed" : "rejected", "curator:policy", batch.id, item, item.validation.reason);
      this.save();
      for (const item of batch.items) {
        const p = item.validation.proposal;
        if (!p || item.state !== "held" || item.validation.tainted) continue;
        const policy = this.policy(p, place);
        if (policy.enabled && (p.kind !== "procedure" || (policy.tasks[this.procedureKey(p)]?.length ?? 0) >= 2)) this.apply(saved, item, false, false);
      }
      return batch;
    });
  }
  private apply(saved: SavedBatch, item: ReviewItem, user: boolean, taintedReviewed: boolean): MemoryWriteResult | { action: "invalid"; reason: string } {
    if (item.state !== "held") return { action: "invalid", reason: "No held review item" };
    const v = validateProposal(item.validation.proposal, saved.episodes, saved.place);
    if (!v.proposal || v.outcome !== "held" || (v.tainted && (!user || !taintedReviewed))) return { action: "invalid", reason: v.tainted ? "Explicit tainted review required" : v.reason };
    const p = v.proposal;
    if (this.denied(p, saved)) return { action: "invalid", reason: "Forgotten source" };
    const current = this.store.get(p.scope, saved.place, p.name);
    if (current && current.status !== "active") {
      item.state = "conflict"; item.error = "Note lifecycle changed; review again";
      this.demote(p, saved.place);
      return { action: "invalid", reason: item.error };
    }
    item.state = "applying"; this.save();
    const result = this.store.write(p.scope, saved.place, {
      name: p.name, kind: p.kind, description: p.description, body: p.body,
      author: "curator", sources: [`runner:${p.runner}`], evidence: p.evidence,
      tainted: v.tainted, strength: "provisional",
    }, undefined, { expectedVersion: item.expectedVersion, by: user ? "you" : "curator:policy", episode: p.episode, reason: `curator:${item.id}:applying` });
    this.options.afterStoreWrite?.();
    if (result.action === "add" || result.action === "update") {
      if (result.status === "pending") {
        const admitted = this.store.admit(p.scope, saved.place, p.name, { expectedVersion: result.version, by: "you", episode: p.episode, reason: `curator:${item.id}:applying` });
        if (!admitted.ok) { item.state = "conflict"; item.error = admitted.reason; return { action: "invalid", reason: admitted.reason }; }
        result.status = "active";
      }
      item.state = "admitted"; item.admittedVersion = result.version;
      this.audit("admitted", user ? "you" : "curator:policy", saved.batch.id, item);
      if (user) this.policy(p, saved.place).streak++;
    } else if (result.action === "skip" && (result.reason === "unchanged" || result.reason === "duplicate")) {
      item.state = "skipped"; item.error = result.reason;
    } else {
      item.state = result.action === "conflict" ? "conflict" : "rejected";
      item.error = result.reason;
      this.demote(p, saved.place);
    }
    return result;
  }
  private find(batchId: string, itemId: string) {
    const saved = this.state.batches[batchId];
    const item = saved?.batch.items.find(i => i.id === itemId);
    return saved && item ? { saved, item } : null;
  }
  approve(batchId: string, itemId: string, review: { taintedReviewed?: boolean } = {}) {
    if (this.options.actor() !== "you") return { action: "invalid" as const, reason: "Trusted user required" };
    return this.locked(() => {
      const found = this.find(batchId, itemId);
      return found ? this.apply(found.saved, found.item, true, review.taintedReviewed === true) : { action: "invalid" as const, reason: "Unknown review item" };
    });
  }
  reject(batchId: string, itemId: string): boolean {
    if (this.options.actor() !== "you") return false;
    return this.locked(() => {
      const f = this.find(batchId, itemId);
      if (!f || f.item.state !== "held") return false;
      f.item.state = "rejected";
      f.item.error = "Rejected by you";
      this.audit("rejected", "you", batchId, f.item, "Rejected by you");
      const p = f.item.validation.proposal!; this.demote(p, f.saved.place);
      // No note need exist: the durable batch is the rejection evidence record.
      return true;
    });
  }
  setAutomatic(proposal: CuratorProposal, place: MemoryPlace, enabled: boolean): boolean {
    if (this.options.actor() !== "you") return false;
    return this.locked(() => { this.policy(proposal, place).enabled = enabled; this.audit(enabled ? "auto-enabled" : "auto-disabled", "you", undefined, undefined, this.key(proposal, place)); return true; });
  }
  graduation(proposal: CuratorProposal, place: MemoryPlace) {
    return this.locked(() => { const p = this.policy(proposal, place); return { enabled: p.enabled, confirmations: p.streak, suggested: p.streak >= 10, verifiedTasks: p.tasks[this.procedureKey(proposal)] ?? [] }; });
  }
  /** Trusted outcome ingestion only; runner claims never count as verification. */
  recordVerifiedOutcome(batchId: string, itemId: string, episode: CuratorEpisode, outcome: { ok: boolean }): boolean {
    if (this.options.actor() !== "you") return false;
    return this.locked(() => {
      const f = this.find(batchId, itemId); const p = f?.item.validation.proposal;
      if (!f || !p || p.kind !== "procedure" || f.item.state !== "admitted" || !episode.task || episode.webTainted || episode.gaps.length || !["checked", "accepted"].includes(episode.outcome)) return false;
      const current = this.store.get(p.scope, f.saved.place, p.name);
      if (!current || current.version !== f.item.admittedVersion || current.status !== "active") return false;
      if (episode.scope.workdesk !== f.saved.place.workdeskId || episode.scope.folder !== (f.saved.place.folder ?? null) || episode.scope.worktree !== (f.saved.place.worktree ?? null)) return false;
      if (!episode.evidence.includes(`task:${episode.task.id}#${episode.task.try}`) || !episode.checks.some(c => c.how === "saw" && c.ref.startsWith(`check:${episode.task!.id}#`) && episode.evidence.includes(c.ref))) return false;
      if (!episode.evidence.includes(`note:${p.scope}/${p.name}@${current.version}`)) return false;
      const recorded = this.store.recordEvent(p.scope, f.saved.place, { type: "outcome", note: p.name, version: current.version, by: "you", task: episode.task.id, episode: episode.id, evidence: episode.evidence, detail: { verified: true, ok: outcome.ok } });
      if (!recorded) return false;
      if (!outcome.ok) { this.demote(p, f.saved.place); return true; }
      const policy = this.policy(p, f.saved.place);
      const tasks = policy.tasks[this.procedureKey(p)] ??= [];
      if (!tasks.includes(episode.task.id)) tasks.push(episode.task.id);
      return true;
    });
  }
  undo(batchId: string, itemId: string): boolean {
    if (this.options.actor() !== "you") return false;
    return this.locked(() => {
      const f = this.find(batchId, itemId); const p = f?.item.validation.proposal;
      if (!f || !p || f.item.state !== "admitted") return false;
      this.demote(p, f.saved.place);
      const note = this.store.get(p.scope, f.saved.place, p.name);
      if (!note || note.version !== f.item.admittedVersion || note.status !== "active") { f.item.error = "Undo conflict: note changed"; return false; }
      f.item.state = "undoing"; this.save();
      const opts = { expectedVersion: note.version, by: "you", reason: `curator:${f.item.id}:undoing`, episode: p.episode };
      const previous = f.item.previous;
      // Restore content as a NEW version. Never delete history or decrement versions.
      const result = previous ? this.store.editNote(p.scope, f.saved.place, p.name, { body: previous.body, description: previous.description }, opts) : this.store.archive(p.scope, f.saved.place, p.name, opts);
      this.options.afterStoreWrite?.();
      if (!result.ok) { f.item.state = "conflict"; f.item.error = result.reason; return false; }
      f.item.state = "undone";
      this.audit("undone", "you", batchId, f.item, "Automatic admission disabled for this kind");
      return true;
    });
  }
}
