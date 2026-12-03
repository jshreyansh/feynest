/**
 * How retrieved memory is written into an agent's context (T-54). Every arm
 * uses this one renderer with the same character budget, so arms differ only
 * in which notes and sessions they pick and in what order.
 */
import type { MemoryNote } from "../../../../shared/memory.ts";
import type { SearchHit } from "../contracts.ts";

export const MEMORY_BUDGET = 2400;

export interface Lookup {
  note: (scope: string, name: string) => MemoryNote | null | undefined;
  session: (doc: string) => { title: string; text: string } | null | undefined;
}

export function entryFor(hit: SearchHit, lookup: Lookup): string | null {
  if (hit.source === "note") {
    const m = /^note:(you|workdesk|folder|worktree)\/(.+)$/.exec(hit.doc);
    const n = m ? lookup.note(m[1], m[2]) : null;
    if (!n) return null;
    const flag = n.status && n.status !== "active" ? `, ${n.status}` : "";
    const body = n.body.replace(/\s+/g, " ").trim();
    return `- [${n.name}] (${n.scope} ${n.kind}${flag}) ${n.description}: ${body}`;
  }
  const s = lookup.session(hit.doc);
  return s ? `- [session] ${s.title}: ${s.text.replace(/\s+/g, " ").trim()}` : null;
}

/** Hits in rank order, each cut to fit, until the budget is used. */
export function renderHits(hits: SearchHit[], lookup: Lookup, budget = MEMORY_BUDGET): { text: string; used: string[]; chars: number } {
  const lines: string[] = [];
  const used: string[] = [];
  let left = budget;
  for (const hit of hits) {
    const entry = entryFor(hit, lookup);
    if (!entry || left < 80) continue;
    const line = entry.length > Math.min(left, 700) ? `${entry.slice(0, Math.min(left, 700) - 1)}…` : entry;
    lines.push(line);
    used.push(hit.doc);
    left -= line.length + 1;
  }
  const text = lines.join("\n");
  return { text, used, chars: text.length };
}
