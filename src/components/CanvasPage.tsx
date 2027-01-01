import { lazy, Suspense, useEffect } from "react";
import { useT } from "../i18n/useT";
import { useCanvasStore } from "../stores/canvasStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useSessionStore } from "../stores/sessionStore";
import { TasksView } from "../tasks/TasksView";
import { UsageView } from "./UsageOverlay";
import { NotePage } from "../tasks/NotePage";
import { useTaskStore } from "../tasks/taskStore";
import { useNote } from "../board/notes";
import { PaneAsideButton, PaneFrame } from "./PaneFrame";
import { FolderToolView, folderToolTitle } from "./FolderToolView";
import { parseFolderToolId } from "../actions/folderTools";
import { ReadThroughButton } from "./RightPanel/ReadThrough";
import { PebbleIcon, type PebbleName } from "../icons/pebbles/PebbleIcon";
import { TOOL_ICON } from "../workdesk/TabIcon";

const LazySessionReader = lazy(() =>
  import("../toolbar/SessionReader").then((m) => ({ default: m.SessionReader })),
);

/**
 * The tasks, a note, a finished session, or a folder's changes, history or memory, in the pane: beside the panels on the
 * left, over the canvas (which never moves), never inside the manager's
 * chat. One thing at a time: opening a file replaces it, as it replaces a
 * file. In the grid the same things are tabs.
 */
export function CanvasPage() {
  const t = useT();
  const page = useCanvasPageStore((s) => s.page);
  const close = useCanvasPageStore((s) => s.close);
  const filePath = useCanvasStore((s) => s.fileEditorPath);
  const sessionId = useSessionStore((s) => s.replayTimeline?.sessionId ?? null);
  const toolId = useCanvasPageStore((s) => s.toolId);
  const noteId = useCanvasPageStore((s) => s.noteId);
  const note = useNote(noteId);

  // Its sticky was deleted, or another workdesk opened.
  useEffect(() => {
    if (page === "note" && !note) close();
  }, [page, note, close]);

  // A file opened: it takes the pane (preserving any returnToolId already set by openFileInView).
  // When the file editor closes through any other path, clear any leftover returnToolId so
  // a later unrelated file open doesn't show a stale "‹ Files" back button.
  useEffect(() => {
    const state = useCanvasPageStore.getState();
    if (filePath) {
      if (state.page) state.yieldToFile(state.returnToolId);
    } else if (state.returnToolId) {
      state.clearReturnTool();
    }
  }, [filePath]);

  useEffect(() => {
    if (!page) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // From a task, or a new one, back to the board first.
      const tasks = useTaskStore.getState();
      if (page === "tasks" && (tasks.openTask || tasks.composing)) tasks.open(null);
      else close();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [page, close]);
  if (!page) return null;
  const tool = toolId ? parseFolderToolId(toolId) : null;
  const title = page === "tasks" ? t.tb.navTasks : page === "usage" ? t.usage_title : page === "note" ? (note?.title ?? t.tb.noteLabel) : page === "tool" ? folderToolTitle(toolId ? parseFolderToolId(toolId) : null, t) : t.nav_page_session;
  const pebble: PebbleName = page === "tasks" ? "tasks" : page === "usage" ? "usage" : page === "note" ? "note" : TOOL_ICON[(toolId ? parseFolderToolId(toolId)?.kind : null) ?? "files"];
  const glowKey = page === "tasks" ? "tasks" : page === "usage" ? "usage" : page === "note" ? `note:${noteId ?? ""}` : page === "tool" ? `tool:${toolId ?? ""}` : `session:${sessionId ?? ""}`;
  return (
    <PaneFrame label={title} title={title} glowKey={glowKey} wide={page !== "session"}>
      {page !== "session" ? (
        <>
          <div className="flex h-[var(--pane-header-height)] shrink-0 items-center gap-2 border-b border-[var(--divider)] bg-[var(--surface-pane)] pl-4 pr-2">
            {/* The page's own icon, as in the rail and the grid's heading. */}
            <span data-pb-host="" className="inline-flex shrink-0 cursor-default">
              <PebbleIcon name={pebble} size={20} />
            </span>
            <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-[var(--text-primary)]">{title}</span>
            {page === "tool" && tool?.kind === "changes" && <ReadThroughButton folder={tool.path} />}
            <PaneAsideButton />
            <button
              type="button"
              className="tc-sq-ctl inline-flex h-8 w-8 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              onClick={close}
              title={`${t.close} (Esc)`}
              aria-label={t.close}
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">
            {page === "tasks" ? <TasksView /> : page === "usage" ? <UsageView /> : page === "note" ? noteId && <NotePage key={noteId} id={noteId} onCanvas /> : toolId && <FolderToolView key={toolId} toolId={toolId} headed />}
          </div>
        </>
      ) : (
        <Suspense fallback={null}>
          <LazySessionReader headerExtra={<PaneAsideButton />} />
        </Suspense>
      )}
    </PaneFrame>
  );
}
