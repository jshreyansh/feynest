import type { HistoryItem } from "../../../shared/history";

export type HistoryFilter = "all" | "waiting" | "gaps";

export function historyMatches(item: HistoryItem, query: string, filter: HistoryFilter): boolean {
  if (filter === "waiting" && item.learning.waiting === 0) return false;
  if (filter === "gaps" && item.gaps.length === 0) return false;
  const text = [item.title, item.task ? `T-${item.task.n}` : "", ...item.agents].join(" ").toLocaleLowerCase();
  return query.trim().toLocaleLowerCase().split(/\s+/).every(word => text.includes(word));
}

export function historyDay(iso: string, now = new Date()): "today" | "yesterday" | string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  if (date.toDateString() === now.toDateString()) return "today";
  const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
  return date.toDateString() === yesterday.toDateString() ? "yesterday" : date.toLocaleDateString(undefined, {day:"numeric",month:"short",year:date.getFullYear() === now.getFullYear() ? undefined : "numeric"});
}

export function historyTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString(undefined, {hour:"2-digit",minute:"2-digit"});
}
