import type { HistoryItem, HistoryStatus } from "../../../shared/history";
import type { MemoryScope } from "../../../shared/memory";

/**
 * T-66: the Memory panel shows one place at a time: You, the workdesk, a
 * folder, or one of a folder's linked worktrees. Notes and History are two
 * views of that place. A folder's main checkout has no layer of its own, so
 * work recorded there belongs to the folder (worktree null).
 */
export type Place = { kind: "you" } | { kind: "workdesk" } | { kind: "folder"; folder: string } | { kind: "worktree"; folder: string; worktree: string };
export type PlaceView = "notes" | "history";

export const samePath = (a: string | null | undefined, b: string | null | undefined): boolean => !!a && !!b && a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

export const placeKey = (p: Place): string => (p.kind === "folder" ? `folder:${p.folder}` : p.kind === "worktree" ? `worktree:${p.worktree}` : p.kind);

/** The layer a place's notes are. */
export const scopeOf = (p: Place): MemoryScope => p.kind;

/**
 * A folder as the panel knows it: its path from the workdesk, the path
 * Memory resolved it to, and its linked worktrees (both spellings too).
 */
export interface FolderInfo {
  path: string;
  resolved: string | null;
  name: string;
  worktrees: Array<{ path: string; resolved: string | null; name: string }>;
}

const matches = (path: string | null | undefined, ...known: Array<string | null | undefined>) => known.some((k) => samePath(path, k));

/** Where an item ran, as one of the panel's folders and worktrees, or null when it isn't one of them. */
export function locate(item: Pick<HistoryItem, "place">, folders: readonly FolderInfo[], fallback?: { folder: string; worktree: string | null } | null): { folder: FolderInfo; worktree: FolderInfo["worktrees"][number] | null } | null {
  const where = item.place ?? fallback ?? null;
  if (!where) return null;
  for (const f of folders) {
    const tree = where.worktree ? f.worktrees.find((w) => matches(where.worktree, w.path, w.resolved)) : null;
    if (tree) return { folder: f, worktree: tree };
    if (matches(where.folder, f.path, f.resolved)) return { folder: f, worktree: null };
  }
  return null;
}

/** Whether recorded work belongs to a place's History. The workdesk has all of it; You has its own list. */
export function inPlace(item: Pick<HistoryItem, "place">, place: Place, folders: readonly FolderInfo[], fallback?: { folder: string; worktree: string | null } | null): boolean {
  if (place.kind === "you" || place.kind === "workdesk") return true;
  const at = locate(item, folders, fallback);
  if (!at) return false;
  if (place.kind === "folder") return samePath(at.folder.path, place.folder);
  return !!at.worktree && samePath(at.worktree.path, place.worktree);
}

export type HistoryFilter = "all" | "waiting" | "suggestions" | "failed" | "gaps";
export const HISTORY_FILTERS: readonly HistoryFilter[] = ["all", "waiting", "suggestions", "failed", "gaps"];

export function passesFilter(item: Pick<HistoryItem, "status" | "learning" | "gaps">, filter: HistoryFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "waiting":
      return item.status === "waiting";
    case "suggestions":
      return item.learning.waiting > 0;
    case "failed":
      return item.status === "failed";
    case "gaps":
      return item.gaps.length > 0;
  }
}

/** How the learning chip reads: only what the record and the curator say. */
export type LearnState = "saved" | "waiting" | "live" | "gap" | "reviewed" | "unreviewed" | "unknown";
export function learnState(item: Pick<HistoryItem, "learning" | "gaps" | "status">): LearnState {
  if (item.learning.waiting > 0) return "waiting";
  if (item.learning.saved > 0) return "saved";
  if (item.status === "live") return "live";
  if (item.gaps.length > 0) return "gap";
  if (item.learning.state === "reviewed") return "reviewed";
  if (item.learning.state === "unreviewed") return "unreviewed";
  return "unknown";
}

export const STATUS_TONE: Record<HistoryStatus, "live" | "ok" | "need" | "bad" | "plain"> = {
  live: "live",
  waiting: "need",
  open: "plain",
  failed: "bad",
  done: "ok",
  dropped: "plain",
  ended: "ok",
  unfinished: "plain",
};

/** "05:02" to "05:26" as "24m", "1h 12m"; empty when it hasn't ended or either end is unknown. */
export function duration(from: string, to: string | null, now?: number): string {
  const a = Date.parse(from);
  const b = to ? Date.parse(to) : (now ?? NaN);
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return "";
  const m = Math.round((b - a) / 60_000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.round(h / 24)}d`;
}

/** Search words in one item: title, task number, agents and its recent steps. */
export function itemMatches(item: Pick<HistoryItem, "title" | "task" | "agents" | "participants" | "steps">, query: string): boolean {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [item.title, item.task ? `T-${item.task.n}` : "", ...item.agents, ...item.participants.flatMap((p) => [p.name ?? "", p.cli ?? ""]), ...item.steps.recent.map((s) => s.text)].join(" ").toLocaleLowerCase();
  return words.every((w) => text.includes(w));
}
