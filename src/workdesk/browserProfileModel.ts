import type { BrowserIdentity } from "../types/workspace";

/** Recent opens first; old workspaces can recover open times from their existing tile ids. */
export function orderedBrowserProfiles(
  profiles: readonly BrowserIdentity[],
  cards: readonly { id: string; identityId: string; backend?: { kind: string } }[],
  defaultId: string,
): BrowserIdentity[] {
  const opened = new Map<string, number>();
  for (const card of cards) {
    if (card.backend?.kind === "connected-tab") continue;
    const at = Number(/^browser-(\d+)-/.exec(card.id)?.[1] ?? 0);
    opened.set(card.identityId, Math.max(opened.get(card.identityId) ?? 0, at));
  }
  const time = (p: BrowserIdentity) => Math.max(Number.isFinite(p.lastOpenedAt) ? p.lastOpenedAt! : 0, opened.get(p.id) ?? 0);
  return [...profiles].sort((a, b) => time(b) - time(a) || Number(b.id === defaultId) - Number(a.id === defaultId) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
