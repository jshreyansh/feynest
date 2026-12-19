import type { ArtifactSummary } from "../../shared/artifacts";
import { openFileInView } from "../actions/openSession";
import { tileDropped } from "../board/boardMembership";
import { confirmAsync } from "../components/ui/confirmAsync";
import { getVisibleCanvasWorldRect } from "../canvas/viewportBounds";
import { getTranslations } from "../i18n/useT";
import { useArtifactsStore } from "../stores/artifactsStore";
import { useCanvasStore } from "../stores/canvasStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useFileTileStore } from "../stores/fileTileStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { flyToBounds } from "../utils/panToTerminal";

/**
 * What the Artifacts page, a tile and the full view do with an artifact.
 * On the canvas an artifact is a file tile for its artifact.json
 * (src/canvas/FileTileNode.tsx shows it as an artifact tile); opened, it is
 * that file in the pane or a grid tab (src/components/FileEditorDrawer.tsx
 * shows the full view).
 */

export const ARTIFACT_TILE_SIZE = { w: 640, h: 460 };

export function openArtifact(a: Pick<ArtifactSummary, "manifestPath">): void {
  if (useWorkdeskViewStore.getState().mode === "canvas") useCanvasPageStore.getState().close();
  openFileInView(a.manifestPath);
}

/** Its tile, flown to; added in the middle of the view when there's none. */
export function showArtifactOnCanvas(a: Pick<ArtifactSummary, "manifestPath">): void {
  const view = useWorkdeskViewStore.getState();
  if (view.mode !== "canvas") view.setMode("canvas");
  useCanvasPageStore.getState().close();
  useCanvasStore.getState().closeFileEditor();
  const tiles = useFileTileStore.getState();
  const existing = Object.values(tiles.tiles).find((tile) => tile.path === a.manifestPath);
  if (existing) {
    flyToBounds(existing.x, existing.y, existing.w, existing.h, { preserveScale: true });
    return;
  }
  const { viewport, rightPanelCollapsed, rightPanelWidth } = useCanvasStore.getState();
  const visible = getVisibleCanvasWorldRect(viewport, rightPanelCollapsed, rightPanelWidth);
  const rect = {
    x: Math.round(visible.x + visible.w / 2 - ARTIFACT_TILE_SIZE.w / 2),
    y: Math.round(visible.y + visible.h / 2 - ARTIFACT_TILE_SIZE.h / 2),
    ...ARTIFACT_TILE_SIZE,
  };
  tileDropped(tiles.add(a.manifestPath, rect), rect);
  flyToBounds(rect.x, rect.y, rect.w, rect.h, { preserveScale: true });
}

export function revealArtifact(a: Pick<ArtifactSummary, "key">): void {
  void window.feynest?.artifacts.reveal(a.key);
}

/** To the Trash, after the person's yes; its tiles go from the canvas with it. */
export async function trashArtifact(a: Pick<ArtifactSummary, "key" | "manifestPath" | "manifest">, workdeskId: string | null): Promise<boolean> {
  const w = getTranslations().art;
  const ok = await confirmAsync({
    title: w.trashTitle(a.manifest.title),
    body: w.trashBody,
    confirmLabel: w.trash,
    confirmTone: "danger",
    focusCancel: true,
  });
  if (!ok) return false;
  const done = await window.feynest?.artifacts.trash(a.key).catch(() => false);
  const { notify } = useNotificationStore.getState();
  if (!done) {
    notify("error", w.trashFailed);
    return false;
  }
  const tiles = useFileTileStore.getState();
  for (const tile of Object.values(tiles.tiles)) if (tile.path === a.manifestPath) tiles.remove(tile.id);
  const view = useWorkdeskViewStore.getState();
  if (useCanvasStore.getState().fileEditorPath === a.manifestPath) useCanvasStore.getState().closeFileEditor();
  view.closeFile(a.manifestPath);
  notify("info", w.trashDone(a.manifest.title));
  if (workdeskId) void useArtifactsStore.getState().load(workdeskId);
  return true;
}
