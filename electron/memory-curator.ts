import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isEvidenceRef, procedureProblem, type MemoryScope } from "../shared/memory";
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
  // A model may quote a decision, but cannot manufacture the user's voice.
  if (p.kind === "decision" || p.kind === "preference") {
    const direct = supports.flatMap(e => [...e.corrections, ...e.decisions]).some(d => p.evidence.includes(d.ref) && normalize(d.text) === normalize(p.body));
    if (!direct) return reject("Decision or preference must quote cited user evidence exactly");
  }
  // Approval events never become reusable permission, even if quoted exactly.
  const text = normalize(`${p.name} ${p.description} ${p.body}`);
  if (/\b(without (asking|approval|confirmation)|standing permission|pre[- ]?approved|automatically (publish|push|deploy|delete)|may (publish|push|deploy|delete)|authorized to|permission to)\b/.test(text)) return reject("Learned content cannot grant authority");
  const tainted = supports.some(e => e.webTainted);
  return { outcome: "held", reason: tainted ? "Web-tainted evidence requires explicit review" : "Initial confirm mode requires user review", proposal: p, tainted };
}

interface ReviewItem {
  id: string; validation: Validation; expectedVersion: number;
  state: "held" | "rejected" | "admitted";
}
export interface ReviewBatch { id: string; items: ReviewItem[] }

/** In-memory review boundary; durable batches/undo belong to the next part. */
export class MemoryCuratorController {
  private batches = new Map<string, { batch: ReviewBatch; episodes: readonly CuratorEpisode[]; place: MemoryPlace }>();
  constructor(private store: MemoryStore) {}

  propose(inputs: readonly unknown[], episodes: readonly CuratorEpisode[], place: MemoryPlace): ReviewBatch {
    const snapshot = structuredClone({ episodes, place });
    const batch: ReviewBatch = { id: randomUUID(), items: inputs.map(input => {
      const validation = validateProposal(input, snapshot.episodes, snapshot.place);
      const p = validation.proposal;
      // Supersession of a different note needs a cross-note CAS the store does
      // not offer yet. Fail closed rather than overwrite a changed decision.
      if (p?.replaces) return { id: randomUUID(), validation: { outcome: "rejected", reason: "Replacement requires cross-note version review" }, expectedVersion: 0, state: "rejected" };
      return { id: randomUUID(), validation, expectedVersion: p ? this.store.get(p.scope, snapshot.place, p.name)?.version ?? 0 : 0, state: validation.outcome };
    }) };
    this.batches.set(batch.id, { batch, ...snapshot });
    return structuredClone(batch);
  }

  /** Trusted user review entry point. Revalidates the saved snapshot, never caller-supplied content. */
  approve(batchId: string, itemId: string, review: { taintedReviewed?: boolean } = {}): MemoryWriteResult | { action: "invalid"; reason: string } {
    const saved = this.batches.get(batchId);
    const item = saved?.batch.items.find(i => i.id === itemId);
    if (!saved || !item || item.state !== "held") return { action: "invalid", reason: "No held review item" };
    const v = validateProposal(item.validation.proposal, saved.episodes, saved.place);
    if (!v.proposal || v.outcome !== "held" || (v.tainted && !review.taintedReviewed)) return { action: "invalid", reason: v.tainted ? "Explicit tainted review required" : v.reason };
    const p = v.proposal;
    // Runner label is provenance text only, never an identity or capability.
    const result = this.store.write(p.scope, saved.place, {
      name: p.name, kind: p.kind, description: p.description, body: p.body,
      author: "curator", sources: [`runner:${p.runner}`], evidence: p.evidence,
      tainted: v.tainted, strength: "provisional",
    }, undefined, { expectedVersion: item.expectedVersion, by: "you", episode: p.episode, reason: `Confirmed curator proposal: ${p.why}` });
    if (result.action === "add" || result.action === "update") {
      if (result.status === "pending") {
        const admitted = this.store.admit(p.scope, saved.place, p.name, { expectedVersion: result.version, by: "you", episode: p.episode, reason: "Explicit tainted review" });
        if (!admitted.ok) return { action: "invalid", reason: `Pending admission: ${admitted.reason}` };
        result.status = "active";
      }
      item.state = "admitted";
    }
    return result;
  }

  reject(batchId: string, itemId: string): boolean {
    const item = this.batches.get(batchId)?.batch.items.find(i => i.id === itemId);
    if (!item || item.state !== "held") return false;
    item.state = "rejected";
    return true;
  }
}
