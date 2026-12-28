import { useWorkspaceStore } from "./stores/workspaceStore";

export function getWorkspaceBaseName(workspacePath: string | null) {
  return workspacePath
    ? workspacePath.split(/[\\/]/).pop()?.replace(/\.feynest$/, "") ?? null
    : null;
}

let shown: string | null = null;

export function updateWindowTitle() {
  const { workspacePath, dirty } = useWorkspaceStore.getState();
  const name = getWorkspaceBaseName(workspacePath) ?? "Untitled";
  const title = `${dirty ? "* " : ""}${name} — Feynest`;
  // Asked on every change to the workdesk, which is each frame while the canvas moves.
  if (title === shown) return;
  shown = title;
  void window.feynest?.workspace.setTitle(title);
}
