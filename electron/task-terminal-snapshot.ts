import type { TaskTerminal } from "./task-runner";

type SavedTerminal = Omit<TaskTerminal, "running" | "agent">;
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const list = (x: unknown): Record<string, unknown>[] => Array.isArray(x) ? x.filter(record) : [];

/** Task tools keep working while the Mac window is closed. Metadata comes
 * from its last saved workdesk; live process ownership always comes from main. */
export function taskTerminalFromSnapshot(snapshot: unknown, id: string, ptyId: number | null): SavedTerminal | null {
  if (!record(snapshot)) return null;
  const workspace = record(snapshot.workspace) ? snapshot.workspace : snapshot;
  for (const canvas of list(workspace.canvases)) {
    if (typeof canvas.id !== "string" || !record(canvas.scene)) continue;
    for (const project of list(canvas.scene.projects)) {
      for (const worktree of list(project.worktrees)) {
        const terminal = list(worktree.terminals).find((t) => t.id === id);
        if (!terminal || typeof terminal.type !== "string") continue;
        const name = [terminal.customTitle, terminal.agentName, terminal.title].find((n) => typeof n === "string" && n.trim());
        return {
          id, name: typeof name === "string" ? name.trim() : terminal.type,
          type: terminal.type, workdesk: canvas.id,
          worktree: typeof worktree.path === "string" ? worktree.path : null,
          ptyId, manager: canvas.workspaceManagerTerminalId === id,
          here: canvas.id === workspace.activeCanvasId,
          origin: terminal.origin === "agent" ? "agent" : "user",
          autoApprove: terminal.autoApprove === true,
          delegationRootId: typeof terminal.delegationRootId === "string" ? terminal.delegationRootId : undefined,
          delegationDepth: typeof terminal.delegationDepth === "number" && Number.isSafeInteger(terminal.delegationDepth) && terminal.delegationDepth >= 0 ? terminal.delegationDepth : undefined,
          openedBy: terminal.origin === "agent" && typeof terminal.parentTerminalId === "string" ? terminal.parentTerminalId : null,
        };
      }
    }
  }
  return null;
}
