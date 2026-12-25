import { useCanvasStore } from "../stores/canvasStore";
import { useProjectStore } from "../stores/projectStore";
import { getVisibleCanvasWorldRect } from "../canvas/viewportBounds";
import { createCloudTerminalInScene, createTerminalInScene } from "./terminalSceneActions";
import { addBrowserCardToScene } from "./sceneCardActions";
import { addNote as createNote, openNote } from "../board/notes";
import { newTask } from "../tasks/taskActions";
import type { TerminalType } from "../types";
import { openNewAgentAsSet } from "./managerChatMode";
import type { CloudVendor } from "../../shared/execution-target";
import { buildCloudRequest, cloudApi, type CloudLaunchInput } from "../stores/cloudExecutionStore";
import { useNotificationStore } from "../stores/notificationStore";
import { getTranslations } from "../i18n/useT";

/**
 * The "add something to the canvas" actions, separated from the control that
 * offers them.
 *
 * They used to live in AddNodeDock.tsx, which meant the onboarding sequence
 * imported a toolbar component to spawn an agent. When the dock became the
 * left rail that import would have pointed at a different component for no
 * reason, so the actions moved to where they belong: callers ask for the
 * behaviour, not for the button that used to own it.
 */

/** Centre of the currently visible canvas area, in flow coordinates — same
 * viewport/panel bookkeeping createTerminalInScene already uses for its own
 * auto-placement, just reduced to a single point rather than full
 * collision-aware placement (each create action still resolves its own
 * final spot from there). */
export function visibleCanvasCenter(): { x: number; y: number } {
  const canvasState = useCanvasStore.getState();
  const rect = getVisibleCanvasWorldRect(
    canvasState.viewport,
    canvasState.rightPanelCollapsed,
    canvasState.rightPanelWidth,
  );
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

/** The folder asked for, else the focused one, else the first; null with no project open. */
function placeFor(where?: { projectId: string; worktreeId: string }): { projectId: string; worktreeId: string } | null {
  const { focusedProjectId, focusedWorktreeId, projects } = useProjectStore.getState();
  const projectId = where?.projectId ?? focusedProjectId;
  const worktreeId = where?.worktreeId ?? focusedWorktreeId;
  if (projectId && worktreeId) return { projectId, worktreeId };
  const project = projects[0];
  const worktree = project?.worktrees[0];
  return project && worktree ? { projectId: project.id, worktreeId: worktree.id } : null;
}

/** Adds a terminal (or an agent's) to the canvas; its id, or null with no project open. */
export function addTerminal(
  type: TerminalType,
  where?: { projectId: string; worktreeId: string },
  options?: { profileId?: string; customAgentId?: string; accountId?: string; title?: string; role?: string },
): string | null {
  const place = placeFor(where);
  if (!place) return null;
  const id = createTerminalInScene({
    ...place,
    type,
    ...(options?.title ? { title: options.title } : {}),
    ...(options?.role ? { role: options.role } : {}),
    ...(options?.profileId ? { profileId: options.profileId } : {}),
    ...(options?.customAgentId ? { customAgentId: options.customAgentId } : {}),
    ...(options?.accountId ? { accountId: options.accountId } : {}),
    position: visibleCanvasCenter(),
  }).id;
  openNewAgentAsSet(id);
  return id;
}

/**
 * Starts a vendor's agent in its Cloud, from the given folder; its terminal's
 * id, or null when it didn't start (the person is told why). It doesn't
 * follow the "new agents open in" setting: Codex is a chat, and Claude and
 * Antigravity ask for consent in their own terminal.
 */
export async function addCloudTerminal(
  provider: CloudVendor,
  where?: { projectId: string; worktreeId: string },
  options?: { input?: CloudLaunchInput; accountId?: string },
): Promise<string | null> {
  const t = getTranslations();
  const { notify } = useNotificationStore.getState();
  const place = placeFor(where);
  const folder = useProjectStore
    .getState()
    .projects.find((p) => p.id === place?.projectId)
    ?.worktrees.find((w) => w.id === place?.worktreeId);
  if (!place || !folder) {
    notify("warn", t.workdesk_add_no_project);
    return null;
  }
  // Without main to record it, it would run on this Mac.
  if (!cloudApi()) {
    notify("warn", t.cloud_unavailable);
    return null;
  }
  try {
    const created = await createCloudTerminalInScene({
      ...place,
      cloud: buildCloudRequest(provider, folder.path, options?.input, place.projectId),
      ...(options?.accountId ? { accountId: options.accountId } : {}),
      position: visibleCanvasCenter(),
    });
    return created.id;
  } catch (error) {
    notify("error", t.cloud_launch_failed(error instanceof Error ? error.message : String(error)));
    return null;
  }
}

/** Adds a browser, in the given profile or the default one; its id. */
export function addBrowser(identityId?: string): string {
  return addBrowserCardToScene(visibleCanvasCenter(), undefined, "user", identityId);
}

/** A new task, to write; it goes on the canvas only if you put it there. */
export function addTask(): null {
  newTask();
  return null;
}

/** Adds a note to the canvas, ready to type in; its id. */
export function addNote(): string {
  const id = createNote("", visibleCanvasCenter());
  openNote(id);
  return id;
}
