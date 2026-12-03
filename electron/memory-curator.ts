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
  /** Set when only the person may admit it (plan.md: you-scope promotions,
   * conflicts/replacements, paraphrased words). Never applied automatically. */
  review?: string;
  /** The version of the note a replacement supersedes, read at proposal time. */
  replacedVersion?: number;
}
/** Trusted lookups the controller supplies from the store; never from a runner. */
export interface ValidationContext {
  /** False when a cited ref no longer resolves in the store (erased by a forget). */
  resolves?: (ref: string) => boolean;
  /** The note a replacement names, as the store holds it now. */
  current?: (scope: MemoryScope, name: string) => { status: string; kind: string; version: number } | null;
}
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const STOP = new Set("about after again also always before being from have here into just keep make more must never only other over please same should some such than that their them then there these they this those through very want were what when where which while will with without would your yours ours".split(" "));
const stems = (s: string) => normalize(s).replace(/[^\p{L}\p{N}\s]/gu, " ").split(" ").filter(w => w.length >= 4 && !STOP.has(w)).map(w => w.slice(0, 5));
const NEGATION = /\b(never|not|don't|do not|doesn't|no longer|must not|mustn't|stop|avoid|without)\b/;

/** A paraphrase may restate the person's words but not add to or flip them. */
function paraphraseProblem(body: string, sources: readonly string[]): string | null {
  const own = new Set(sources.flatMap(stems));
  const words = stems(body);
  if (!words.length || words.filter(w => own.has(w)).length / words.length < 0.5) return "Paraphrase is not grounded in the cited user words";
  if (NEGATION.test(normalize(body)) !== sources.some(s => NEGATION.test(normalize(s)))) return "Paraphrase changes the meaning of the cited user words";
  return null;
}

export function validateProposal(input: unknown, episodes: readonly CuratorEpisode[], place: MemoryPlace, context: ValidationContext = {}): Validation {
  const parsed = proposalSchema.safeParse(input);
  const reject = (reason: string): Validation => ({ outcome: "rejected", reason });
  if (!parsed.success) return reject("Invalid Contract 5 proposal (including untrusted authority fields)");
  const p = parsed.data;
  const reviews: string[] = [];
  // plan.md: "you"-scope promotions wait in Needs you. Only the person's own
  // decision or preference can be promoted; checked below against their words.
  if (p.scope === "you" && p.kind !== "decision" && p.kind !== "preference") return reject("Only the person's own decision or preference can be promoted to you scope");
  if (p.kind === "procedure" && procedureProblem(p.body)) return reject(procedureProblem(p.body)!);
  const supports = episodes.filter(e => p.evidence.some(ref => e.evidence.includes(ref)));
  if (p.episode && !supports.some(e => e.id === p.episode)) return reject("Unresolved episode");
  if (!p.evidence.every(ref => supports.some(e => e.evidence.includes(ref)))) return reject("Unresolved evidence ref");
  // Contract 5: refs must resolve in the store, not only in a (possibly stale) episode.
  if (context.resolves && !p.evidence.every(ref => context.resolves!(ref))) return reject("Evidence ref no longer resolves (forgotten)");
  for (const e of supports) {
    if (e.scope.workdesk !== place.workdeskId || e.scope.folder !== (place.folder ?? null) || e.scope.worktree !== (place.worktree ?? null)) return reject("Evidence belongs to another audience");
    const narrowest: MemoryScope = e.scope.worktree ? "worktree" : e.scope.folder ? "folder" : "workdesk";
    if (p.scope !== "you" && ["you", "workdesk", "folder", "worktree"].indexOf(p.scope) < ["you", "workdesk", "folder", "worktree"].indexOf(narrowest)) return reject("Proposal expands evidence scope");
  }
  if ((p.scope === "folder" && !place.folder) || (p.scope === "worktree" && !place.worktree) || !place.workdeskId) return reject("Missing scope destination");
  if (p.scope === "you") reviews.push("Promotes the person's words to you scope");
  if (p.kind === "procedure" && !supports.some(e =>
    e.task && (e.outcome === "checked" || e.outcome === "accepted") &&
    p.evidence.some(ref => ref.startsWith(`task:${e.task!.id}#`) && e.evidence.includes(ref)) &&
    e.checks.some(c => c.how === "saw" && p.evidence.includes(c.ref) && c.ref.startsWith(`check:${e.task!.id}#`))
  )) return reject("Procedure requires a witnessed check from its cited task attempt");
  // A model may quote or restate a decision, but cannot manufacture the user's voice.
  if (p.kind === "decision" || p.kind === "preference") {
    const own = supports.flatMap(e => [...e.corrections, ...e.decisions]).filter(d => p.evidence.includes(d.ref)).map(d => d.text);
    if (!own.length) return reject("Decision or preference must cite the person's own words");
    if (!own.some(text => normalize(text) === normalize(p.body))) {
      const problem = paraphraseProblem(p.body, own);
      if (problem) return reject(problem);
      reviews.push("Paraphrases the person's words; compare with the cited source");
    }
  }
  // Approval events never become reusable permission, even if quoted exactly.
  const clauses = normalize(`${p.description}. ${p.body}`).split(/[.;\n]|\bbut\b|\bhowever\b/);
  for (const clause of clauses) {
    const authority = /\b(without (asking|approval|confirmation|an? ok)|standing permission|blanket (ok|approval|permission)|pre[- ]?approved|already approved|automatically (publish|push|deploy|delete|release|ship|merge)|(may|can|free to|ok to|okay to|go ahead and) (commit|publish|push|deploy|delete|release|ship|merge)|authori[sz]ed|allowed to|permission to)\b/.test(clause);
    const protective = /\b(never|do not|don't|must not|cannot|can't)\b[^.;]*\b(commit|publish|push|deploy|delete|release|ship|merge|permission|authori[sz]ed|allowed)\b/.test(clause);
    if (authority && !protective) return reject("Learned content cannot grant authority");
  }
  let replacedVersion: number | undefined;
  if (p.replaces) {
    if (!context.current) return reject("Replacement requires cross-note version review");
    if (p.replaces === p.name) return reject("A replacement needs its own name");
    const target = context.current(p.scope, p.replaces);
    if (!target || target.status !== "active") return reject("The note it replaces is missing or not active");
    if (target.kind !== p.kind) return reject("A replacement keeps the kind of the note it replaces");
    replacedVersion = target.version;
    reviews.push(`Replaces ${p.replaces} v${target.version}`);
  }
  const tainted = supports.some(e => e.webTainted);
  const review = reviews.length ? reviews.join("; ") : undefined;
  return { outcome: "held", reason: tainted ? "Web-tainted evidence requires explicit review" : review ?? "Initial confirm mode requires user review", proposal: p, tainted, review, replacedVersion };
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
  /**
   * Trusted source lookup: false when a cited task, record, transcript span or
   * check has been erased. Note refs always resolve against this store.
   */
  resolveEvidence?: (ref: string) => boolean;
  episodeAvailable?: (episode: CuratorEpisode) => boolean;
}

/** Durable review data lives outside the rebuildable search index. */
/**
 * What validation may look up: note refs and replacement targets in this
 * store, and other refs through the trusted source resolver, if any.
 */
export function storeContext(store: MemoryStore, place: MemoryPlace, resolveEvidence?: (ref: string) => boolean): ValidationContext {
  return {
    resolves: ref => {
      const note = /^note:(you|workdesk|folder|worktree)\/([^@]+)@(\d+)$/.exec(ref);
      if (!note) return resolveEvidence?.(ref) ?? true;
      const current = store.get(note[1] as MemoryScope, place, note[2]);
      return !!current && Number(note[3]) <= current.version;
    },
    current: (scope, name) => store.get(scope, place, name),
  };
}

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
  private scrub() {
    scrubCuratorState(this.store.root, this.state, this.resolve);
    // History barriers are persisted before deletion; every read recovers the scrub.
    const removed = new Set<string>();
    for (const [key, saved] of Object.entries(this.state.batches)) {
      if (saved.episodes.some(e => this.options.episodeAvailable && !this.options.episodeAvailable(e))) {
        saved.batch.items.forEach(i => removed.add(i.id));
        delete this.state.batches[key];
        for (const policy of Object.values(this.state.policies)) { policy.enabled = false; policy.streak = 0; policy.tasks = {}; }
      }
    }
    this.state.audit = this.state.audit.filter(a => !a.item || !removed.has(a.item));
  }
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
        if (!item.previous && p.replaces) this.restoreReplaced(p, saved.place, { by: "you", reason: marker });
      } else {
        item.state = "conflict"; item.error = "Interrupted operation: inspect note and ledger before retrying";
        this.demote(p, saved.place);
      }
    }
  }
  eligibleEpisodes(episodes: readonly CuratorEpisode[]): CuratorEpisode[] {
    return this.locked(() => episodes.filter(e => (!this.options.episodeAvailable || this.options.episodeAvailable(e)) && !(["you", "workdesk", "folder", "worktree"] as const).some(scope => {
      const dir = this.resolve(scope, { workdeskId: e.scope.workdesk, folder: e.scope.folder, worktree: e.scope.worktree });
      return dir !== null && deniedEpisode(this.store.root, scope, dir, e);
    })));
  }
  private context(place: MemoryPlace): ValidationContext { return storeContext(this.store, place, this.options.resolveEvidence); }
  list(): ReviewBatch[] { return this.locked(() => Object.values(this.state.batches).map(s => s.batch)); }
  /** Read-only, for the person's review in the Memory view: each batch with its audience and episodes, and the audit. */
  snapshot(): { batches: Array<{ batch: ReviewBatch; place: MemoryPlace; episodes: readonly CuratorEpisode[] }>; audit: CuratorState["audit"] } {
    return this.locked(() => ({ batches: Object.values(this.state.batches).map(s => ({ batch: s.batch, place: s.place, episodes: s.episodes })), audit: this.state.audit }));
  }

  propose(inputs: readonly unknown[], episodes: readonly CuratorEpisode[], place: MemoryPlace): ReviewBatch {
    if (inputs.length > 100) throw new Error("Review batch exceeds 100 items");
    return this.locked(() => {
      const snapshot = structuredClone({ episodes, place });
      const batch: ReviewBatch = { id: randomUUID(), items: inputs.map(input => {
        let validation = validateProposal(input, snapshot.episodes, snapshot.place, this.context(snapshot.place));
        const p = validation.proposal;
        if (p && this.denied(p, snapshot)) validation = { outcome: "rejected", reason: "Forgotten source" };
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
        // You-scope promotions, replacements and paraphrases always wait for the person.
        if (!p || item.state !== "held" || item.validation.tainted || item.validation.review) continue;
        const policy = this.policy(p, place);
        if (policy.enabled && (p.kind !== "procedure" || (policy.tasks[this.procedureKey(p)]?.length ?? 0) >= 2)) this.apply(saved, item, false, false);
      }
      return batch;
    });
  }
  private apply(saved: SavedBatch, item: ReviewItem, user: boolean, taintedReviewed: boolean): MemoryWriteResult | { action: "invalid"; reason: string } {
    if (item.state !== "held") return { action: "invalid", reason: "No held review item" };
    const v = validateProposal(item.validation.proposal, saved.episodes, saved.place, this.context(saved.place));
    if (!v.proposal || v.outcome !== "held" || (v.tainted && (!user || !taintedReviewed))) return { action: "invalid", reason: v.tainted ? "Explicit tainted review required" : v.reason };
    if (v.review && !user) return { action: "invalid", reason: "Needs the person's review" };
    const p = v.proposal;
    if (this.denied(p, saved)) return { action: "invalid", reason: "Forgotten source" };
    if (p.replaces && v.replacedVersion !== item.validation.replacedVersion) {
      item.state = "conflict"; item.error = "The note it replaces changed; review again";
      return { action: "invalid", reason: item.error };
    }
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
      tainted: v.tainted, strength: "provisional", ...(p.replaces ? { replaces: p.replaces } : {}),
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
  /** Undoing a replacement makes the note it superseded current again. */
  private restoreReplaced(p: CuratorProposal, place: MemoryPlace, opts: { by: string; reason: string; episode?: string }) {
    const old = this.store.get(p.scope, place, p.replaces!);
    if (old?.status === "outdated" && old.replacedBy === p.name) this.store.restore(p.scope, place, p.replaces!, { by: opts.by, reason: opts.reason, episode: opts.episode });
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
      if (!previous && p.replaces) this.restoreReplaced(p, f.saved.place, opts);
      f.item.state = "undone";
      this.audit("undone", "you", batchId, f.item, "Automatic admission disabled for this kind");
      return true;
    });
  }
}
