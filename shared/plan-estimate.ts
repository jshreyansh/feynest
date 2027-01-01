/**
 * What a plan would start, read from the `Workers:` list the manager is asked
 * to end a multi-worker plan with (shared/manager-role.ts). One reading for
 * the line on the plan card and for the number Feynest then holds it to, so
 * the two can't disagree. Never a price, tokens or minutes: nobody knows
 * those before the work.
 */
import { listAgentAdapters } from "./agent-adapters";

export interface PlanEstimate {
  workers: number;
  /** The agents it names, once each, in the plan's order. */
  agents: string[];
  use: "moderate" | "heavy";
}

const HEADING = /^\s{0,3}(?:#{1,6}\s*)?(?:\*\*|__)?\s*workers\s*:?\s*(?:\*\*|__)?\s*:?\s*$/i;
const ITEM = /^(\s*)(?:[-*+•]|\d{1,2}[.)])\s+(\S.*)$/;
const MAX_WORKERS = 24;

const NAMES = listAgentAdapters().filter((a) => !a.retired).map((a) => {
  const label = a.displayName.replace(/ Code$/, "");
  return { label, pattern: new RegExp(`\\b${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i") };
});

/** Null without a readable list, or with a single worker: there's nothing to say or hold it to. */
export function estimatePlan(plan: string): PlanEstimate | null {
  const lines = plan.split(/\r?\n/);
  const start = lines.reduce((last, line, i) => (HEADING.test(line) ? i : last), -1);
  if (start < 0) return null;
  const agents: string[] = [];
  let workers = 0;
  let margin: number | null = null;
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) continue;
    const item = ITEM.exec(line);
    if (!item) {
      // Words carried over from the item above, or the end of the list.
      if (margin !== null && /^\s/.test(line)) continue;
      break;
    }
    const indent = item[1].length;
    margin ??= indent;
    // A list inside an item is about that worker.
    if (indent > margin) continue;
    workers += 1;
    // Before the colon: what follows may name other agents ("checks Codex's work").
    const head = item[2].split(/:\s|\s[–—-]\s/)[0];
    for (const { label, pattern } of NAMES) if (pattern.test(head) && !agents.includes(label)) agents.push(label);
  }
  if (workers < 2 || workers > MAX_WORKERS) return null;
  return { workers, agents, use: workers >= 3 ? "heavy" : "moderate" };
}
