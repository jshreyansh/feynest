import { useMemo } from "react";
import { create } from "zustand";
import { isBrowserApproval, type BrowserApproval } from "../../shared/browser-permission";
import { getActiveCanvas, useCanvasRegistryStore } from "../stores/canvasRegistryStore";

/**
 * Where the window keeps the person's standing yeses to agents in browser
 * tiles (shared/browser-permission.ts BrowserApproval): main makes one when
 * they answer an ask "for this task" or "always on this site"
 * (electron/browser-service.ts answer), and reads them back before asking
 * (src/browser/browserLevels.ts browserAgentLevels). Nothing here decides.
 *
 * - "site": saved with the workdesk, for any agent on it, until removed.
 * - "task": this agent only, kept in memory: gone when its terminal closes,
 *   after TASK_APPROVAL_MS, or when Feynest restarts.
 */

interface TaskApprovals {
  /** Every agent's task approvals, oldest first. */
  list: BrowserApproval[];
}
export const useTaskApprovalStore = create<TaskApprovals>(() => ({ list: [] }));

const same = (a: BrowserApproval, b: BrowserApproval) => a.scope === b.scope && a.host === b.host && a.kind === b.kind && (a.scope === "site" || a.actor === b.actor);

/** Keeps an approval main made. Returns false for anything that isn't one (it's never read as a wider yes). */
export function keepBrowserApproval(value: unknown): boolean {
  if (!isBrowserApproval(value)) return false;
  const a: BrowserApproval = { ...value };
  if (a.scope === "site") {
    const canvas = getActiveCanvas();
    if (!canvas) return false;
    const others = (canvas.browserSiteApprovals ?? []).filter((x) => !same(x, a));
    useCanvasRegistryStore.getState().setBrowserSiteApprovals(canvas.id, [...others, a]);
    return true;
  }
  const now = Date.now();
  useTaskApprovalStore.setState((s) => ({ list: [...s.list.filter((x) => !same(x, a) && (x.until ?? 0) > now), a] }));
  return true;
}

/** Takes an approval back: the next such step asks again. */
export function removeBrowserApproval(id: string): void {
  useTaskApprovalStore.setState((s) => (s.list.some((x) => x.id === id) ? { list: s.list.filter((x) => x.id !== id) } : s));
  const registry = useCanvasRegistryStore.getState();
  for (const c of registry.canvases) {
    if (c.browserSiteApprovals?.some((x) => x.id === id)) registry.setBrowserSiteApprovals(c.id, c.browserSiteApprovals.filter((x) => x.id !== id));
  }
}

/** A closed agent's task approvals go with it. */
export function forgetAgentApprovals(terminalId: string): void {
  const actor = `terminal:${terminalId}`;
  useTaskApprovalStore.setState((s) => (s.list.some((x) => x.actor === actor) ? { list: s.list.filter((x) => x.actor !== actor) } : s));
}

/** What main reads before `actor` acts: the workdesk's site approvals and this agent's live task ones. */
export function approvalsFor(actor: string, now = Date.now()): BrowserApproval[] {
  const sites = getActiveCanvas()?.browserSiteApprovals ?? [];
  const tasks = useTaskApprovalStore.getState().list.filter((a) => a.actor === actor && (a.until ?? 0) > now);
  return [...sites, ...tasks];
}

const NONE: BrowserApproval[] = [];

/** Every standing approval on the open workdesk, for the list: site ones, then agents' task ones still running. */
export function useBrowserApprovals(now: number): BrowserApproval[] {
  const sites = useCanvasRegistryStore((s) => s.canvases.find((c) => c.id === s.activeCanvasId)?.browserSiteApprovals ?? NONE);
  const tasks = useTaskApprovalStore((s) => s.list);
  return useMemo(() => {
    const live = tasks.filter((a) => (a.until ?? 0) > now);
    return sites.length || live.length ? [...sites, ...live] : NONE;
  }, [sites, tasks, now]);
}
