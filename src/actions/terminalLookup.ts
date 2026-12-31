import { useProjectStore } from "../stores/projectStore";
import { useTerminalRuntimeStateStore } from "../stores/terminalRuntimeStateStore";
import { getTerminalPtyId } from "../terminal/terminalRuntimeStore";

/**
 * Shared by sceneConnectionActions.ts's wire-up notice and App.tsx's
 * getConnectionsForNode bridge — both need to resolve a terminal's
 * worktree/type plus its *live* ptyId, not duplicate the lookup.
 */
export function findTerminal(terminalId: string) {
  const { projects } = useProjectStore.getState();
  for (const project of projects) {
    for (const worktree of project.worktrees) {
      const terminal = worktree.terminals.find((t) => t.id === terminalId);
      if (terminal) return { terminal, worktree, project };
    }
  }
  return null;
}

/** Discovery must not adopt a session a different tile already owns. */
export function sessionHeldByOtherTerminal(provider: string, sessionId: string, terminalId?: string): boolean {
  const runtime = useTerminalRuntimeStateStore.getState().terminals;
  return useProjectStore.getState().projects.some((project) => project.worktrees.some((worktree) =>
    worktree.terminals.some((terminal) => terminal.id !== terminalId && terminal.type === provider &&
      (runtime[terminal.id] && "sessionId" in runtime[terminal.id] ? runtime[terminal.id].sessionId : terminal.sessionId) === sessionId)));
}

/**
 * The live ptyId is NOT reliably readable off `useProjectStore` — that's a
 * one-shot copy taken from whatever `terminal.ptyId` happened to be when
 * the terminal object was last built (usually still `null`, its initial
 * value). The real, continuously-updated value lives in
 * `useTerminalRuntimeStateStore` (see `setPtyId` in
 * `src/terminal/terminalRuntimeStore.ts`).
 */
export function getLivePtyId(terminalId: string): number | null {
  const patch = useTerminalRuntimeStateStore.getState().terminals[terminalId];
  if (patch && "ptyId" in patch && patch.ptyId != null) return patch.ptyId;
  return getTerminalPtyId(terminalId);
}

/** A terminal's name as the chat shows it, or null when it's gone. */
export function terminalName(terminalId: string): string | null {
  const found = findTerminal(terminalId);
  return found ? found.terminal.customTitle?.trim() || found.terminal.title : null;
}
