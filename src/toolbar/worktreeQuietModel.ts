import { isAgentTerminalType } from "../../shared/agent-adapters";
import type { WorktreeData } from "../types";

/**
 * Pure helpers for quiet folders and idle worktrees in the index panel:
 * - A folded folder shows how many live chats it holds.
 * - Worktrees with a live chat or git changes come before the idle ones.
 */

export function foldedFolderLiveCount(open: boolean, liveCount: number): number | null {
  if (open || !Number.isFinite(liveCount) || liveCount <= 0) return null;
  return liveCount;
}

export function worktreeHasLiveChat(worktree: Pick<WorktreeData, "terminals">): boolean {
  return worktree.terminals.some((term) => !term.stashed && isAgentTerminalType(term.type));
}

export function partitionQuietWorktrees<T extends Pick<WorktreeData, "path" | "terminals">>(
  worktrees: readonly T[],
  changedPaths: ReadonlySet<string>,
): { active: T[]; idle: T[] } {
  const active: T[] = [];
  const idle: T[] = [];
  for (const w of worktrees) {
    if (worktreeHasLiveChat(w) || changedPaths.has(w.path)) {
      active.push(w);
    } else {
      idle.push(w);
    }
  }
  return { active, idle };
}
