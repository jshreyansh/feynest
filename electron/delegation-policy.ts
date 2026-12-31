import path from "node:path";
import fs from "node:fs";

/** Host-owned launch provenance. A wire is deliberately not an ownership grant. */
export interface DelegationTerminal {
  id: string;
  type: string;
  here: boolean;
  manager: boolean;
  workdesk: string;
  worktree: string | null;
  origin?: "user" | "agent";
  openedBy?: string | null;
  delegationRootId?: string;
  delegationDepth?: number;
  autoApprove?: boolean;
}

export const CODING_WORKERS = new Set(["claude", "codex", "antigravity", "opencode"]);
export const APPROVED_WORKERS = new Set([...CODING_WORKERS, "shell", "lazygit"]);

export function delegationDenied(code: string, message: string): never {
  throw Object.assign(new Error(message), { status: 403, code });
}

export function requireActor(caller: string | null, claimed: string): void {
  if (!caller || caller !== claimed) delegationDenied("actor_mismatch", "This operation requires the calling terminal's own credentials.");
}

export function requireOwnedNode(caller: string, node: { id: string; startedBy?: string } | null, self = false): void {
  if (!node) throw Object.assign(new Error("That node is not on the open workdesk."), { status: 404, code: "not_found" });
  if (!(self && node.id === caller) && node.startedBy !== `terminal:${caller}`) {
    delegationDenied("not_owner", "Only the workdesk manager or the agent that started this node can control it.");
  }
}

/** A selected subfolder may not escape through a symlink. The unchanged cwd needs no resolution. */
export function requireRealFolderScope(caller: DelegationTerminal, folder?: string): void {
  if (caller.manager || !folder || folder === caller.worktree) return;
  if (!caller.worktree) delegationDenied("folder_not_permitted", "The parent has no folder scope.");
  let parent: string, target: string;
  try {
    parent = fs.realpathSync(caller.worktree);
    target = fs.realpathSync(folder);
  } catch {
    throw Object.assign(new Error("The worker folder must exist before it can be delegated."), { status: 400, code: "folder_unavailable" });
  }
  const rel = path.relative(parent, target);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) delegationDenied("folder_not_permitted", "The selected folder resolves outside the parent's scope.");
}

/** Resolve old parent links too, but never promote an orphan/unknown worker to a root. */
export async function launchPolicy(
  caller: DelegationTerminal,
  type: string,
  lookup: (id: string) => Promise<DelegationTerminal | null>,
  approved = false,
  folder?: string,
): Promise<{ delegationRootId: string; delegationDepth: number; autoApprove: boolean }> {
  if (!caller.workdesk || !caller.workdesk.trim()) delegationDenied("workdesk_not_open", "Your workdesk isn't open.");
  if (!APPROVED_WORKERS.has(type)) delegationDenied("unsupported_worker", "That worker type cannot be delegated.");
  let node = caller;
  let traversed = 0;
  const seen = new Set<string>();
  while (node.openedBy) {
    if (seen.has(node.id) || seen.size >= 64) delegationDenied("invalid_lineage", "Worker ancestry is invalid.");
    seen.add(node.id);
    const parent = await lookup(node.openedBy);
    if (!parent || parent.workdesk !== caller.workdesk) delegationDenied("orphaned_worker", "This worker's parent is gone. Ask the user or manager to recover it; it cannot expand its workers.");
    node = parent;
    traversed += 1;
  }
  if (node.origin === "agent" || (node.delegationDepth ?? 0) > 0) delegationDenied("orphaned_worker", "Worker ancestry is incomplete; it cannot expand its workers.");
  const depth = Math.max(traversed, caller.delegationDepth ?? 0);
  if (!approved && (depth > 0 || !CODING_WORKERS.has(type))) {
    delegationDenied("spawn_approval_required", "This launch needs user approval. Use request_agent on your task; coding workers may be spawned directly only by a user-started root agent.");
  }
  if (!caller.manager && folder) {
    const rel = caller.worktree ? path.relative(caller.worktree, folder) : "..";
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) delegationDenied("folder_not_permitted", "A worker must stay within its parent's folder scope.");
  }
  // Full Access is opt-in from this parent, never a global saved default.
  // Different providers cannot be assumed to implement equivalent policies.
  return { delegationRootId: caller.delegationRootId ?? node.id, delegationDepth: depth + 1, autoApprove: caller.autoApprove === true && caller.type === type };
}
