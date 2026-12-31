import type { CanvasTerminalItem } from "../components/sessionPanelModel";

/** Renderer-only inbox state. Settling never closes or deletes a chat. */
export interface SettledChat { id: string; settledAt: number }
export const AUTO_SETTLE_DAYS = 3;
const DAY = 86_400_000;
const storageKey = (workdesk: string) => `feynest.nav.settledChats.v1:${encodeURIComponent(workdesk)}`;

type Chat = Pick<CanvasTerminalItem, "terminalId" | "state" | "activityAt">;

export function canSettleChat(chat: Pick<Chat, "state">): boolean {
  return chat.state === "done" || chat.state === "idle";
}

export function normalizeSettledChats(value: unknown): SettledChat[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<string, SettledChat>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { id, settledAt } = entry;
    if (typeof id !== "string" || !id.trim() || typeof settledAt !== "number" || !Number.isFinite(settledAt) || settledAt < 0) continue;
    if (settledAt >= (byId.get(id)?.settledAt ?? -1)) byId.set(id, { id, settledAt });
  }
  return [...byId.values()];
}

export function settleChat(settled: readonly SettledChat[], id: string, now: number): SettledChat[] {
  return normalizeSettledChats([...settled, { id, settledAt: now }]);
}

export function unsettleChat(settled: readonly SettledChat[], id: string): SettledChat[] {
  return normalizeSettledChats(settled.filter((entry) => entry.id !== id));
}

/** New activity always wins, including a working/needs-you state without a timestamp. */
export function isChatSettled(chat: Chat, settled: readonly SettledChat[]): boolean {
  if (!canSettleChat(chat)) return false;
  const entry = settled.find((entry) => entry.id === chat.terminalId);
  if (!entry) return false;
  const activity = Date.parse(chat.activityAt ?? "");
  return !Number.isFinite(activity) || activity <= entry.settledAt;
}

/** Called on activity and the list's shared clock, so quiet rows settle without a reload. */
export function reconcileSettledChats(
  settled: readonly SettledChat[], chats: readonly Chat[], now: number, idleDays = AUTO_SETTLE_DAYS,
  restored?: ReadonlySet<string>,
): SettledChat[] {
  const byId = new Map(normalizeSettledChats(settled).map((entry) => [entry.id, entry]));
  for (const chat of chats) {
    const entry = byId.get(chat.terminalId);
    if (entry) {
      if (!isChatSettled(chat, [entry])) byId.delete(chat.terminalId);
      continue;
    }
    if (restored?.has(chat.terminalId)) continue;
    const activity = Date.parse(chat.activityAt ?? "");
    if (canSettleChat(chat) && Number.isFinite(activity) && Number.isFinite(idleDays) && idleDays >= 0 && activity <= now - idleDays * DAY) {
      byId.set(chat.terminalId, { id: chat.terminalId, settledAt: now });
    }
  }
  return [...byId.values()];
}

export function loadSettledChats(workdesk: string): SettledChat[] {
  try { return normalizeSettledChats(JSON.parse(globalThis.localStorage?.getItem(storageKey(workdesk)) ?? "[]")); }
  catch { return []; }
}
export function saveSettledChats(workdesk: string, settled: readonly SettledChat[]): void {
  try { globalThis.localStorage?.setItem(storageKey(workdesk), JSON.stringify(normalizeSettledChats(settled))); }
  catch { /* Storage blocked or full: settling still works for this run. */ }
}
