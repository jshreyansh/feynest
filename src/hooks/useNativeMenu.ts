import { useEffect } from "react";
import { DEFAULT_MENU_LABELS, type NativeMenuCommand, type NativeMenuLabels, type NativeMenuState } from "../../shared/native-menu";
import { afterClosingFileEditor, openAllTasks, openUsage } from "../actions/openSession";
import { openFolderTool, workdeskArtifactsTool, workdeskMemoryTool } from "../actions/folderTools";
import { useT } from "../i18n/useT";
import { useCanvasManagerStore } from "../stores/canvasManagerStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useCanvasStore } from "../stores/canvasStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { useDockStore } from "../stores/dockStore";
import { usePaneStore } from "../stores/paneStore";
import { useSettingsModalStore } from "../stores/settingsModalStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useTaskStore } from "../tasks/taskStore";
import { showGridOnFocusedNode } from "../workdesk/workdeskModeSwitch";

function sanitizeMenuText(value: unknown, limit: number, fallback: string): string {
  const cleaned = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim() : "";
  return (cleaned || fallback).slice(0, limit);
}

/** Builds a validator-safe menu snapshot so one odd workdesk name never freezes menu sync. */
export function buildNativeMenuState(
  canvases: readonly { id: string; name: string }[],
  activeCanvasId: string,
  rawLabels: Partial<NativeMenuLabels>,
): NativeMenuState | null {
  const workdesks: NativeMenuState["workdesks"] = [];
  const seen = new Set<string>();
  for (const desk of canvases) {
    const id = sanitizeMenuText(desk.id, 500, "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    workdesks.push({ id, name: sanitizeMenuText(desk.name, 500, id) });
    if (workdesks.length >= 500) break;
  }
  const activeWorkdeskId = sanitizeMenuText(activeCanvasId, 500, "");
  if (!activeWorkdeskId || !seen.has(activeWorkdeskId)) return null;
  const labels = {} as NativeMenuLabels;
  for (const key of Object.keys(DEFAULT_MENU_LABELS) as (keyof NativeMenuLabels)[]) {
    labels[key] = sanitizeMenuText(rawLabels[key], 100, DEFAULT_MENU_LABELS[key]);
  }
  return { workdesks, activeWorkdeskId, labels };
}

/** Use the same actions as the rail and palette, so native navigation keeps their UX. */
export function runNativeMenuCommand(command: NativeMenuCommand): void {
  const registry = useCanvasRegistryStore.getState();
  switch (command.kind) {
    case "switch-workdesk":
      if (registry.canvases.some((desk) => desk.id === command.id)) registry.switchCanvas(command.id);
      return;
    case "new-workdesk":
      useSettingsModalStore.getState().closeSettings();
      useCanvasManagerStore.getState().openNewCanvas();
      return;
    case "settings":
      useSettingsModalStore.getState().openSettings();
      return;
    case "command-palette":
      useSettingsModalStore.getState().closeSettings();
      useDockStore.getState().openTray({ tab: "commands" });
      return;
    case "new-task":
      useSettingsModalStore.getState().closeSettings();
      openAllTasks();
      useTaskStore.getState().compose({});
      return;
    case "view": {
      useSettingsModalStore.getState().closeSettings();
      const dock = useChatDockStore.getState();
      // Fullscreen chat steps aside for another destination, just as the rail does.
      if (command.view !== "manager" && dock.open && dock.placement === "full") dock.setPlacement("dock");
      switch (command.view) {
        case "manager":
          dock.showFace("chat");
          return;
        case "canvas":
          // Explicit destination: show the canvas itself, never carry a Grid tab over or leave overlays mounted.
          afterClosingFileEditor(() => {
            useWorkdeskViewStore.getState().setMode("canvas");
            useCanvasPageStore.getState().close();
            useCanvasStore.getState().closeSessionsOverlay();
            usePaneStore.getState().setAside(false);
          });
          return;
        case "grid":
          if (useWorkdeskViewStore.getState().mode === "canvas") showGridOnFocusedNode();
          return;
        case "tasks":
          openAllTasks();
          return;
        case "usage":
          openUsage();
          return;
        case "memory":
          openFolderTool(workdeskMemoryTool(registry.activeCanvasId));
          return;
        case "artifacts":
          openFolderTool(workdeskArtifactsTool(registry.activeCanvasId));
          return;
      }
    }
  }
}

/** One app-window subscription; scenes can update without rebuilding the native menu. */
export function useNativeMenu(): void {
  const t = useT();
  useEffect(() => {
    const menu = window.feynest?.menu;
    if (!menu?.syncWorkdesks || !menu.onCommand) return;
    let alive = true;
    let lastSent = "";
    const sync = () => {
      const registry = useCanvasRegistryStore.getState();
      const state = buildNativeMenuState(registry.canvases, registry.activeCanvasId, t.nativeMenu);
      if (!state) return;
      const fingerprint = JSON.stringify(state);
      if (fingerprint === lastSent) return;
      lastSent = fingerprint;
      void menu.syncWorkdesks(state).then(
        (ok) => {
          if (alive && !ok && lastSent === fingerprint) lastSent = "";
        },
        () => {
          if (alive && lastSent === fingerprint) lastSent = "";
        },
      );
    };
    const offCommand = menu.onCommand(runNativeMenuCommand);
    const offRegistry = useCanvasRegistryStore.subscribe(sync);
    sync();
    return () => {
      alive = false;
      offCommand();
      offRegistry();
    };
  }, [t]);
}
