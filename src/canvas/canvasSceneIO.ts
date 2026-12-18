/**
 * Capture/apply helpers for swapping the live stores between canvases.
 *
 * `captureLiveCanvasScene` reads the current state of all per-canvas
 * stores (projects, viewport, drawings, browser cards, stash) and packs
 * it into a SceneDocument. `applyCanvasSceneToLive` does the inverse —
 * loads a SceneDocument back into the live stores.
 *
 * Why a separate function from `restoreWorkspaceSnapshot`: full restore
 * destroys every PTY runtime (it's used for app boot and history
 * rollback). Canvas switching wants the same in-place swap *without*
 * killing terminals on the canvas being left behind — but we're not
 * there yet. For v1, switching reuses the destroy-and-rebuild path so
 * there are no PTY leaks. The split exists so a future iteration can
 * keep PTYs alive across switches without reworking the snapshot
 * pipeline.
 */
import { clearSceneSelection } from "../actions/sceneSelectionActions";
import { restoreBrowserCardsInScene } from "../actions/sceneCardActions";
import {
  backfillLineageConnections,
  restoreConnectionsInScene,
} from "../actions/sceneConnectionActions";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useFileTileStore } from "../stores/fileTileStore";
import { useConnectionStore } from "../stores/connectionStore";
import { useCanvasStore } from "../stores/canvasStore";
import { useDrawingStore } from "../stores/drawingStore";
import { useBoardStore } from "../stores/boardStore";
import { coerceRecordPlaces, useRecordPlaceStore } from "../stores/recordPlaceStore";
import { boardToDrawings, drawingsToBoard } from "../board/boardMigration";
import { resolveDrawingElementForRender } from "./annotationGeometry";
import { useProjectStore } from "../stores/projectStore";
import { useStashStore } from "../stores/stashStore";
import { useTerminalRuntimeStateStore } from "../stores/terminalRuntimeStateStore";
import {
  destroyAllTerminalRuntimes,
  destroyTerminalRuntimesById,
  detachAllTerminalRuntimes,
  parkWorkdeskTerminalRuntimes,
  serializeAllTerminalRuntimeBuffers,
} from "../terminal/terminalRuntimeStore";
import { clearTerminalGeometryRegistry } from "../terminal/terminalGeometryRegistry";
import { normalizeProjectsFocus } from "../stores/projectFocus";
import {
  buildSceneDocument,
  sceneDocumentToLegacyState,
} from "./sceneProjection";
import { toPersistedProjectData } from "./scenePersistence";
import type { SceneDocument } from "../types/scene";
import type { ProjectData, StashedTerminal } from "../types";

function mergeStashedTerminalsIntoProjects(
  projects: ProjectData[],
  stashedTerminals: StashedTerminal[],
): ProjectData[] {
  if (stashedTerminals.length === 0) {
    return projects;
  }

  const entriesByWorktree = new Map<string, StashedTerminal[]>();
  for (const entry of stashedTerminals) {
    const key = `${entry.projectId}:${entry.worktreeId}`;
    const entries = entriesByWorktree.get(key) ?? [];
    entries.push(entry);
    entriesByWorktree.set(key, entries);
  }

  let changed = false;
  const mergedProjects = projects.map((project) => {
    let projectChanged = false;
    const worktrees = project.worktrees.map((worktree) => {
      const entries = entriesByWorktree.get(`${project.id}:${worktree.id}`);
      if (!entries || entries.length === 0) {
        return worktree;
      }

      const existingTerminalIds = new Set(
        worktree.terminals.map((terminal) => terminal.id),
      );
      const missingTerminals = entries
        .filter((entry) => !existingTerminalIds.has(entry.terminal.id))
        .map((entry) => ({
          ...entry.terminal,
          focused: false,
          stashed: true,
          stashedAt: entry.stashedAt,
        }));
      if (missingTerminals.length === 0) {
        return worktree;
      }

      changed = true;
      projectChanged = true;
      return {
        ...worktree,
        terminals: [...worktree.terminals, ...missingTerminals],
      };
    });

    return projectChanged ? { ...project, worktrees } : project;
  });

  return changed ? mergedProjects : projects;
}

function deriveStashItemsFromProjects(
  projects: ProjectData[],
): StashedTerminal[] {
  return projects.flatMap((project) =>
    project.worktrees.flatMap((worktree) =>
      worktree.terminals.flatMap((terminal) =>
        terminal.stashed
          ? [
              {
                projectId: project.id,
                worktreeId: worktree.id,
                stashedAt: terminal.stashedAt ?? 0,
                terminal,
              },
            ]
          : [],
      ),
    ),
  );
}

/**
 * Read the current state of every per-canvas store and pack it into a
 * SceneDocument. Includes any live PTY scrollback so when this scene is
 * later restored, terminals come back with the text they had on screen.
 */
export function captureLiveCanvasScene(options?: {
  /** Skip synchronous xterm serialization for live PTYs (workdesk switches). */
  skipLiveSerialization?: boolean;
  /** Restrict serialization to terminals belonging to this workdesk canvas id. */
  canvasId?: string;
}): SceneDocument {
  const scrollbacks = serializeAllTerminalRuntimeBuffers({
    skipLive: options?.skipLiveSerialization,
    canvasId: options?.canvasId,
  });
  const projects = useProjectStore.getState().projects.map((project) =>
    toPersistedProjectData(project, scrollbacks),
  );

  return buildSceneDocument({
    viewport: useCanvasStore.getState().viewport,
    projects,
    // The board, and the part of it an older build can show, the old way.
    board: useBoardStore.getState().elements,
    drawings: boardToDrawings(useBoardStore.getState().elements),
    browserCards: useBrowserCardStore.getState().cards,
    fileTiles: useFileTileStore.getState().tiles,
    recordPlaces: useRecordPlaceStore.getState().places,
    connections: useConnectionStore.getState().connections,
    sidePanelWorktreeId: useProjectStore.getState().panelWorktreeId,
  });
}

/**
 * Apply a SceneDocument to the live stores. By default (workdesk switches and
 * reloads), renderer terminal runtimes are detached while keeping main-process
 * PTYs alive so background workers keep running and reattach on return (T-116).
 * Pass `{ destroyExisting: true }` when deleting the active workdesk.
 */
export function applyCanvasSceneToLive(
  scene: SceneDocument,
  options?: {
    destroyExisting?: boolean;
    /** Outgoing canvas id on workdesk switch: parks its runtimes warm instead of detaching. */
    fromCanvasId?: string;
    /** Specific terminal ids to destroy when deleting a workdesk, leaving other warm workdesks intact. */
    destroyTerminalIds?: readonly string[];
    /** Deleted canvas id to remove from the warm-parked LRU. */
    deletedCanvasId?: string;
  },
) {
  const restored = sceneDocumentToLegacyState(scene);
  const restoredProjects = mergeStashedTerminalsIntoProjects(
    restored.projects,
    restored.stashedTerminals,
  );
  if (options?.destroyExisting) {
    if (options.destroyTerminalIds) {
      destroyTerminalRuntimesById(options.destroyTerminalIds, options.deletedCanvasId);
    } else {
      destroyAllTerminalRuntimes();
    }
  } else if (options?.fromCanvasId) {
    parkWorkdeskTerminalRuntimes(options.fromCanvasId);
  } else {
    detachAllTerminalRuntimes();
  }
  useTerminalRuntimeStateStore.getState().reset();
  clearTerminalGeometryRegistry();
  clearSceneSelection();
  useCanvasStore.getState().restoreViewport(restored.viewport);
  const focus = normalizeProjectsFocus(restoredProjects);
  // Workdesks saved before the side panel kept its own project show what the
  // focused terminal's project was.
  useProjectStore.setState({
    ...focus,
    panelWorktreeId: scene.sidePanelWorktreeId ?? focus.focusedWorktreeId,
  });
  // A workdesk saved before the board gets one made from its drawings, placed
  // where they were drawn. The old drawing store stays empty from then on.
  useBoardStore
    .getState()
    .restore(
      scene.board ??
        drawingsToBoard(
          restored.drawings.map((d) => resolveDrawingElementForRender(d, restoredProjects)),
        ),
    );
  useDrawingStore.setState({ elements: [] });
  restoreBrowserCardsInScene(restored.browserCards);
  useFileTileStore.getState().restore(scene.fileTiles ?? {});
  useRecordPlaceStore.getState().restore(coerceRecordPlaces(scene.recordPlaces));
  restoreConnectionsInScene(restored.connections);
  // Must run after both the projects and the connections are in place: it
  // reads terminals from projectStore and writes into connectionStore.
  // Idempotent, so canvases saved after this shipped just no-op through it.
  backfillLineageConnections();
  useStashStore
    .getState()
    .setItems(deriveStashItemsFromProjects(restoredProjects));
}
