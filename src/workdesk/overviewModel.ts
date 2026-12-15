import type { FileTileData } from "../stores/fileTileStore";
import type { WorkdeskSections, WorkdeskCard, TaskCard } from "./workdeskModel";

export const overviewTypes = ["all", "agents", "browsers", "tasks", "notes", "files", "terminals"] as const;
export type OverviewType = typeof overviewTypes[number];
export type OverviewState = "all" | "attention" | "running" | "done" | "idle";
export type OverviewSort = "attention" | "name" | "type";
export type OverviewCard = WorkdeskCard | TaskCard | { kind: "file"; id: string; title: string; path: string };
export function overviewType(card: OverviewCard): Exclude<OverviewType, "all"> {
  return card.kind === "terminal" ? card.isAgent ? "agents" : "terminals" : card.kind === "browser" ? "browsers" : card.kind === "task" ? "tasks" : card.kind === "note" ? "notes" : "files";
}
export function overviewState(card: OverviewCard): Exclude<OverviewState, "all"> | null {
  if (card.kind === "terminal") return card.state === "active" ? "running" : card.state;
  if (card.kind === "task") return card.column === "needs" ? "attention" : card.column === "working" ? "running" : card.column === "done" ? "done" : "idle";
  return null;
}
export function overviewInventory(sections: WorkdeskSections, files: readonly FileTileData[]): OverviewCard[] {
  return [...sections.agents, ...sections.terminals, ...sections.browserGroups.flatMap(g => g.cards), ...sections.tasks, ...sections.notes,
    ...files.map(f => ({ kind: "file" as const, id: f.id, path: f.path, title: f.path.split("/").pop() || f.path }))];
}
function searchable(card: OverviewCard): string {
  const details = card.kind === "terminal" ? `${card.label} ${card.subtitle} ${card.type}` : card.kind === "browser" ? `${card.host} ${card.url}` : card.kind === "note" ? card.body : card.kind === "file" ? card.path : `T-${card.n} ${card.note ?? ""}`;
  return `${card.title} ${overviewType(card)} ${card.kind} ${details}`.toLocaleLowerCase();
}
const priority: Record<string, number> = { attention: 0, running: 1, done: 2, idle: 3 };
export function isOverviewCardStarred(card: OverviewCard): boolean {
  return card.kind === "terminal" && card.starred === true;
}
/** Filters never mutate the source order used by tabs. Counts describe the query/state before the type facet. */
export function queryOverview(cards: readonly OverviewCard[], query: string, type: OverviewType, state: OverviewState, sort: OverviewSort, starredOnly = false) {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const baseMatching = cards.filter(card => words.every(word => searchable(card).includes(word)) && (state === "all" || overviewState(card) === state));
  const starredCount = baseMatching.filter(isOverviewCardStarred).length;
  const matching = starredOnly ? baseMatching.filter(isOverviewCardStarred) : baseMatching;
  const counts = Object.fromEntries(overviewTypes.map(key => [key, key === "all" ? matching.length : matching.filter(c => overviewType(c) === key).length])) as Record<OverviewType, number>;
  const visible = matching.filter(card => type === "all" || overviewType(card) === type).sort((a, b) => {
    if (sort === "attention") return (priority[overviewState(a) ?? ""] ?? 4) - (priority[overviewState(b) ?? ""] ?? 4);
    if (sort === "type") return overviewType(a).localeCompare(overviewType(b)) || a.title.localeCompare(b.title);
    return a.title.localeCompare(b.title);
  });
  return { visible, counts, starredCount };
}

export const TAB_MIN_WIDTH = 96;
export const TAB_WIDTH = 168;
export const TAB_GAP = 3;
export const TAB_RAIL_WIDTH = 44;
/** A narrow pane uses the expanded rail as an overlay, reserving room for usable content. */
export function navigationWidths(paneWidth: number, pinned: boolean) {
  const expanded = Math.max(TAB_RAIL_WIDTH, Math.min(220, paneWidth - 16));
  const allocated = pinned && paneWidth >= 540 ? expanded : TAB_RAIL_WIDTH;
  return { expanded, allocated };
}

/** Follow the chosen sort across sections as well as within each section. */
export function groupOverview(cards: readonly OverviewCard[]) {
  const groups = new Map<string, { key: string; type: Exclude<OverviewType, "all">; identityId?: string; cards: OverviewCard[] }>();
  for (const card of cards) {
    const type = overviewType(card);
    const identityId = card.kind === "browser" ? card.identityId : undefined;
    const key = identityId === undefined ? type : `browsers:${identityId}`;
    if (!groups.has(key)) groups.set(key, { key, type, identityId, cards: [] });
    groups.get(key)!.cards.push(card);
  }
  return [...groups.values()];
}

/** Plain activity excerpts: preserve words and code while removing Markdown presentation. */
export function overviewPlainText(text: string): string {
  return text.replace(/^\s*```[^\n]*$/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(?<!\w)\*([^*\n]+)\*(?!\w)/g, "$1")
    .replace(/\s+/g, " ").trim();
}
