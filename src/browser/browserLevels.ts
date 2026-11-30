import { cleanSiteRule, effectiveLevel, isBrowserLevel, isRuleHost, siteRuleFor, type BrowserActRules, type BrowserLevel, type RiskKind, type SiteRule } from "../../shared/browser-permission";
import { approvalsFor } from "./browserApprovals";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { getActiveCanvas, useCanvasRegistryStore } from "../stores/canvasRegistryStore";

/**
 * Where the window keeps how freely agents act in browser tiles
 * (shared/browser-permission.ts): the workdesk's level, each agent's on every
 * tile of it, and each tile's own. Main asks for them before every action
 * (electron/browser-service.ts guardFor) and decides there; the window only
 * keeps and shows them.
 */

const terminalOf = (actor: string): string | null => (actor.startsWith("terminal:") ? actor.slice("terminal:".length) : null);

/**
 * The levels that apply to `actor` ("terminal:<id>") on tile `cardId`, and the
 * standing approvals it may use (src/browser/browserApprovals.ts), as main asks for them.
 */
export function browserAgentLevels(cardId: string, actor: string): BrowserActRules {
  // Tiles live on the open workdesk; its levels are the ones that apply.
  const canvas = getActiveCanvas();
  const terminalId = terminalOf(actor);
  const pick = (v: unknown): BrowserLevel | null => (isBrowserLevel(v) ? v : null);
  return {
    workdesk: pick(canvas?.browserAgentLevel),
    agent: terminalId ? pick(canvas?.browserAgentLevels?.[terminalId]) : null,
    tile: pick(useBrowserCardStore.getState().cards[cardId]?.agentLevel),
    approvals: approvalsFor(actor),
    // All of them: main picks the one for each step's page, which may change during an action.
    siteRules: canvas?.browserSiteRules ?? {},
  };
}

const NO_RULES: Record<string, SiteRule> = {};

/** The open workdesk's site rules, by host. */
export function useSiteRules(): Record<string, SiteRule> {
  return useCanvasRegistryStore((s) => s.canvases.find((c) => c.id === s.activeCanvasId)?.browserSiteRules ?? NO_RULES);
}

/** The rule for a page on the open workdesk: the person's, or a bank's Look only. */
export function useSiteRuleFor(url: string) {
  const rules = useSiteRules();
  return siteRuleFor(rules, url);
}

/**
 * Sets how agents act on `host` here (null: as the workdesk), keeping what it
 * doesn't ask about under Full access unless `allow` is given. False for what
 * isn't a host or a level.
 */
export function setSiteRule(host: string, level: BrowserLevel | null, allow?: RiskKind[]): boolean {
  if (!isRuleHost(host) || (level !== null && !isBrowserLevel(level))) return false;
  const registry = useCanvasRegistryStore.getState();
  const canvas = getActiveCanvas();
  if (!canvas) return false;
  const was = canvas.browserSiteRules?.[host];
  registry.setBrowserSiteRule(canvas.id, host, cleanSiteRule({ ...(level ? { level } : {}), allow: allow ?? was?.allow ?? [] }));
  return true;
}

/** The workdesk's level as set, or null for the default. */
export function useWorkdeskBrowserLevel(): BrowserLevel | null {
  return useCanvasRegistryStore((s) => s.canvases.find((c) => c.id === s.activeCanvasId)?.browserAgentLevel ?? null);
}

/** One agent's own level here, or null when it follows the workdesk's. */
export function useAgentBrowserLevel(terminalId: string): BrowserLevel | null {
  return useCanvasRegistryStore((s) => s.canvases.find((c) => c.id === s.activeCanvasId)?.browserAgentLevels?.[terminalId] ?? null);
}

export function setWorkdeskBrowserLevel(level: BrowserLevel | null): void {
  const registry = useCanvasRegistryStore.getState();
  registry.setBrowserAgentLevel(registry.activeCanvasId, level);
}

export function setAgentBrowserLevel(terminalId: string, level: BrowserLevel | null): void {
  const registry = useCanvasRegistryStore.getState();
  registry.setBrowserAgentLevelFor(registry.activeCanvasId, terminalId, level);
}

export function setTileBrowserLevel(cardId: string, level: BrowserLevel | null): void {
  const store = useBrowserCardStore.getState();
  const card = store.cards[cardId];
  if (!card || (card.agentLevel ?? null) === level) return;
  if (level) {
    store.updateCard(cardId, { agentLevel: level });
    return;
  }
  // Removed, not set to undefined: what's saved stays as it was before a level existed.
  const { agentLevel: _was, ...rest } = card;
  useBrowserCardStore.setState((s) => ({ cards: { ...s.cards, [cardId]: rest } }));
  store.updateCard(cardId, {});
}

/** A closed agent's own level goes with it, on every workdesk. */
export function forgetAgentBrowserLevel(terminalId: string): void {
  const registry = useCanvasRegistryStore.getState();
  for (const c of registry.canvases) if (c.browserAgentLevels?.[terminalId]) registry.setBrowserAgentLevelFor(c.id, terminalId, null);
}

/** The level `terminalId` acts at on `cardId` now, at the page it shows, for showing it. */
export function levelOn(cardId: string, terminalId: string): BrowserLevel {
  const rules = browserAgentLevels(cardId, `terminal:${terminalId}`);
  const site = siteRuleFor(rules.siteRules, useBrowserCardStore.getState().cards[cardId]?.url ?? "");
  return effectiveLevel({ ...rules, site: site?.rule.level ?? null });
}

/**
 * One switch for all three, by scope, as __tcApi gives it to tests and main
 * (src/App.tsx): `id` is the terminal for "agent", the tile for "tile"; null
 * clears. The same setters the level switch on the tile uses.
 */
export function setBrowserAgentLevel(scope: "workdesk" | "agent" | "tile", level: BrowserLevel | null, id?: string): boolean {
  if (level !== null && !isBrowserLevel(level)) return false;
  if (scope === "workdesk") {
    setWorkdeskBrowserLevel(level);
    return true;
  }
  if (typeof id !== "string" || !id) return false;
  if (scope === "agent") {
    setAgentBrowserLevel(id.startsWith("terminal:") ? id.slice("terminal:".length) : id, level);
    return true;
  }
  if (scope === "tile") {
    if (!useBrowserCardStore.getState().cards[id]) return false;
    setTileBrowserLevel(id, level);
    return true;
  }
  return false;
}
