import { lazy, Suspense } from "react";
import { parseFolderToolId, WORKDESK_MEMORY_PREFIX, type FolderTool } from "../actions/folderTools";
import { useT } from "../i18n/useT";
import { useProjectStore } from "../stores/projectStore";
import { MemoryView } from "./MemoryView";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";

const LazyFilesPanelView = lazy(() =>
  import("../files/FilesPanelView").then((m) => ({ default: m.FilesPanelView })),
);
const LazyDiffContent = lazy(() =>
  import("./RightPanel/DiffContent").then((m) => ({ default: m.DiffContent })),
);
const LazyGitContent = lazy(() =>
  import("./RightPanel/GitContent").then((m) => ({ default: m.GitContent })),
);
const LazyArtifactsView = lazy(() =>
  import("../artifacts/ArtifactsView").then((m) => ({ default: m.ArtifactsView })),
);

/** A folder view's name: "Changes · feynest", "History · feynest", "Memory · feynest". */
export function folderToolTitle(tool: FolderTool | null, t: ReturnType<typeof useT>): string {
  if (!tool) return "";
  if (tool.kind === "activity") return t.mem_title;
  if (tool.kind === "memory" && tool.path.startsWith(WORKDESK_MEMORY_PREFIX)) return t.mem_title;
  if (tool.kind === "artifacts" && tool.path.startsWith(WORKDESK_MEMORY_PREFIX)) return t.art.title;
  const folder = tool.path.split(/[\\/]/).filter(Boolean).pop() ?? tool.path;
  const what = tool.kind === "files" ? t.nav_files : tool.kind === "changes" ? t.nav_changes : tool.kind === "history" ? t.nav_history : tool.kind === "artifacts" ? t.art.title : t.nav_memory;
  return `${what} · ${folder}`;
}

/** A folder's changes, history, memory or artifacts: in the pane on the canvas, or a grid tab. */
export function FolderToolView({ toolId, headed = false }: { toolId: string; /** The pane has its own heading, with the view's actions in it. */ headed?: boolean }) {
  const t = useT();
  const tool = parseFolderToolId(toolId);
  if (!tool) return <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--text-muted)]">{t.no_worktree_selected}</div>;
  if (tool.kind === "files") {
    return (
      <Suspense fallback={null}>
        <LazyFilesPanelView key={toolId} root={tool.path} />
      </Suspense>
    );
  }
  if (tool.kind === "changes") {
    return (
      <Suspense fallback={null}>
        <LazyDiffContent key={toolId} worktreePath={tool.path} isGitRepo focusFile={tool.focus} headed={headed} />
      </Suspense>
    );
  }
  if (tool.kind === "history") {
    return (
      <Suspense fallback={null}>
        <LazyGitContent key={toolId} worktreePath={tool.path} />
      </Suspense>
    );
  }
  if (tool.kind === "artifacts") {
    return (
      <Suspense fallback={null}>
        <LazyArtifactsView key={toolId} place={tool.path.startsWith(WORKDESK_MEMORY_PREFIX) ? null : tool.path} />
      </Suspense>
    );
  }
  if (tool.kind === "activity") return <FolderMemoryTool key={toolId} path={tool.path} initialHistory />;
  return <FolderMemoryTool key={toolId} path={tool.path} />;
}

/** A folder's memory with its worktrees', or (for the workdesk path) the workdesk's own. */
function FolderMemoryTool({ path, initialHistory = false }: { path: string; initialHistory?: boolean }) {
  const activeWorkdesk = useCanvasRegistryStore((s) => s.activeCanvasId);
  const worktrees = useProjectStore((s) => {
    const project = s.projects.find((p) => p.path === path || p.worktrees.some((w) => w.path === path));
    return project ? project.worktrees.map((w) => w.path).join("\n") : "";
  });
  if (path.startsWith(WORKDESK_MEMORY_PREFIX)) {
    return <MemoryView key={activeWorkdesk ?? path} initialHistory={initialHistory} target={{ mode: "workdesk", workdeskId: activeWorkdesk ?? path.slice(WORKDESK_MEMORY_PREFIX.length) }} />;
  }
  return <MemoryView target={{ mode: "folder", folder: path, worktrees: worktrees ? worktrees.split("\n") : [] }} />;
}
