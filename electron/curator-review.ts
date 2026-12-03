import type { CuratorReviewItem, CuratorReviews } from "../shared/curator";
import type { MemoryNoteDetail } from "../shared/memory";
import type { CuratorEpisode, ReviewBatch } from "./memory-curator";
import type { MemoryPlace } from "./memory-store";

/**
 * The curator's review batches as the Memory view shows them: one entry per
 * proposal, with the person's own words it cites and the tasks it learned
 * from. Read-only; approving and rejecting go through the controller.
 */
export interface CuratorSnapshot {
  batches: Array<{ batch: ReviewBatch; place: MemoryPlace; episodes: readonly CuratorEpisode[] }>;
  audit: Array<{ at: string; type: string; by: string; batch?: string; item?: string }>;
}

function quotesFor(evidence: readonly string[], episodes: readonly CuratorEpisode[]): Array<{ text: string; at: string }> {
  const out: Array<{ text: string; at: string }> = [];
  for (const e of episodes) for (const d of [...e.corrections, ...e.decisions]) {
    if (evidence.includes(d.ref) && !out.some((q) => q.text === d.text)) out.push({ text: d.text, at: d.at });
  }
  return out;
}

function tasksFor(evidence: readonly string[], episodes: readonly CuratorEpisode[]): Array<{ id: string; n: number; try: number }> {
  const out: Array<{ id: string; n: number; try: number }> = [];
  for (const e of episodes) {
    if (!e.task || !e.evidence.some((ref) => evidence.includes(ref))) continue;
    if (!out.some((t) => t.id === e.task!.id && t.try === e.task!.try)) out.push({ id: e.task.id, n: e.task.n, try: e.task.try });
  }
  return out;
}

/** The proposals for one workdesk (and every you-scope one), newest run first. */
export function reviewItems(snapshot: CuratorSnapshot, workdeskId: string | null, now = new Date()): CuratorReviews {
  const proposedAt = new Map<string, string>();
  for (const a of snapshot.audit) if (a.item && (a.type === "proposed" || a.type === "rejected") && !proposedAt.has(a.item)) proposedAt.set(a.item, a.at);
  const items: CuratorReviewItem[] = [];
  for (const saved of snapshot.batches) {
    if (workdeskId && saved.place.workdeskId !== workdeskId) continue;
    for (const item of saved.batch.items) {
      const p = item.validation.proposal;
      // A proposal the controller refused outright never reaches the person.
      if (!p) continue;
      if (item.state === "rejected" && item.validation.outcome === "rejected") continue;
      items.push({
        batch: saved.batch.id,
        item: item.id,
        state: item.state,
        kind: p.kind,
        scope: p.scope,
        place: { workdeskId: saved.place.workdeskId ?? null, folder: saved.place.folder ?? null, worktree: saved.place.worktree ?? null },
        name: p.name,
        description: p.description,
        body: p.body,
        why: p.why,
        quotes: quotesFor(p.evidence, saved.episodes),
        tasks: tasksFor(p.evidence, saved.episodes),
        review: item.validation.review ?? null,
        tainted: item.validation.tainted === true,
        replaces: p.replaces ?? null,
        runner: p.runner,
        at: proposedAt.get(item.id) ?? null,
        error: item.error ?? null,
      });
    }
  }
  items.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const day = now.toISOString().slice(0, 10);
  const mine = new Set(items.map((i) => i.item));
  const today = { proposed: 0, saved: 0, rejected: 0 };
  for (const a of snapshot.audit) {
    if (!a.at.startsWith(day) || (a.item && !mine.has(a.item))) continue;
    if (a.type === "proposed") today.proposed += 1;
    else if (a.type === "admitted") today.saved += 1;
    else if (a.type === "rejected" && a.by === "you") today.rejected += 1;
  }
  const log = snapshot.audit
    .filter((a) => !a.item || mine.has(a.item))
    .slice(-8)
    .reverse()
    .map((a) => ({ at: a.at, type: a.type, by: a.by }));
  return { items, today, log };
}

/** Why the curator proposed a note it admitted: its reason and cited words. */
export function curatorWhy(snapshot: CuratorSnapshot, itemId: string): MemoryNoteDetail["curator"] {
  for (const saved of snapshot.batches) {
    const item = saved.batch.items.find((i) => i.id === itemId);
    const p = item?.validation.proposal;
    if (p) return { why: p.why, quotes: quotesFor(p.evidence, saved.episodes), runner: p.runner };
  }
  return null;
}
