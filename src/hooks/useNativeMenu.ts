import { useEffect } from "react";
import type { NativeMenuCommand, NativeMenuState } from "../../shared/native-menu";
import { openAllTasks, openUsage } from "../actions/openSession";
import { openFolderTool, workdeskArtifactsTool, workdeskMemoryTool } from "../actions/folderTools";
import { useT } from "../i18n/useT";
import { useCanvasManagerStore } from "../stores/canvasManagerStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { useDockStore } from "../stores/dockStore";
import { useSettingsModalStore } from "../stores/settingsModalStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useTaskStore } from "../tasks/taskStore";
import { showGridOnFocusedNode, showOpenNodeOnCanvas } from "../workdesk/workdeskModeSwitch";

/** Use the same actions as the rail and palette, so native navigation keeps their UX. */
export function runNativeMenuCommand(command: NativeMenuCommand): void {
  const registry = useCanvasRegistryStore.getState();
  switch (command.kind) {
    case "switch-workdesk":
      if (registry.canvases.some((desk) => desk.id === command.id)) registry.switchCanvas(command.id);
      return;
    case "new-workdesk": useCanvasManagerStore.getState().openNewCanvas(); return;
    case "settings": useSettingsModalStore.getState().openSettings(); return;
    case "command-palette": useDockStore.getState().openTray({ tab: "commands" }); return;
    case "new-task":
      openAllTasks();
      useTaskStore.getState().compose({});
      return;
    case "view": {
      const dock = useChatDockStore.getState();
      // Fullscreen chat steps aside for another destination, just as the rail does.
      if (command.view !== "manager" && dock.open && dock.placement === "full") dock.setPlacement("dock");
      switch (command.view) {
        case "manager": dock.showFace("chat"); return;
        case "canvas":
          if (useWorkdeskViewStore.getState().mode === "grid") {
            void showOpenNodeOnCanvas();
          } else if (useCanvasPageStore.getState().page) {
            useCanvasPageStore.getState().close();
          }
          return;
        case "grid":
          if (useWorkdeskViewStore.getState().mode === "canvas") showGridOnFocusedNode();
          return;
        case "tasks": openAllTasks(); return;
        case "usage": openUsage(); return;
        case "memory": openFolderTool(workdeskMemoryTool(registry.activeCanvasId)); return;
        case "artifacts": openFolderTool(workdeskArtifactsTool(registry.activeCanvasId)); return;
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
    let previous = "";
    const sync = () => {
      const registry = useCanvasRegistryStore.getState();
      const state: NativeMenuState = {
        workdesks: registry.canvases.map(({ id, name }) => ({ id, name })),
        activeWorkdeskId: registry.activeCanvasId,
        labels: t.nativeMenu,
      };
      const fingerprint = JSON.stringify(state);
      if (fingerprint === previous) return;
      previous = fingerprint;
      void menu.syncWorkdesks(state).catch(() => {});
    };
    const offCommand = menu.onCommand(runNativeMenuCommand);
    const offRegistry = useCanvasRegistryStore.subscribe(sync);
    sync();
    return () => { offCommand(); offRegistry(); };
  }, [t]);
}
