import test from "node:test";
import assert from "node:assert/strict";

import { openNodeFullScreen, showGridOnFocusedNode, showOpenNodeOnCanvas } from "../src/workdesk/workdeskModeSwitch.ts";
import { isUsageOpen, openUsage, toggleUsage } from "../src/actions/openSession.ts";
import { useWorkdeskViewStore } from "../src/stores/workdeskViewStore.ts";
import { useChatDockStore } from "../src/stores/chatDockStore.ts";
import { useCanvasPageStore } from "../src/stores/canvasPageStore.ts";
import { useCanvasStore } from "../src/stores/canvasStore.ts";
import { useProjectStore } from "../src/stores/projectStore.ts";
import { useBrowserCardStore } from "../src/stores/browserCardStore.ts";
import { useSelectionStore } from "../src/stores/selectionStore.ts";
import { useTaskStore } from "../src/tasks/taskStore.ts";

const initialView = useWorkdeskViewStore.getState();

function resetStores() {
  useWorkdeskViewStore.setState({
    ...initialView,
    mode: "canvas",
    openNode: null,
    hiddenTabs: [],
    sessionTabs: [],
    fileTabs: [],
    toolTabs: [],
    tasksTab: false,
    usageTab: false,
  });
  useChatDockStore.setState({ open: false, placement: "dock" });
  useCanvasPageStore.getState().close();
  useCanvasStore.getState().closeFileEditor();
  useSelectionStore.setState({ selectedItems: [] });
  useProjectStore.setState({ projects: [] });
  useBrowserCardStore.setState({ cards: {} });
  useTaskStore.setState({ openTask: null });
}

test("openNodeFullScreen opens a terminal in Grid mode and un-minimizes it if minimized", () => {
  resetStores();
  useProjectStore.setState({
    projects: [
      {
        id: "p1",
        name: "demo",
        path: "/tmp/demo",
        position: { x: 0, y: 0 },
        collapsed: false,
        zIndex: 1,
        worktrees: [
          {
            id: "w1",
            name: "main",
            path: "/tmp/demo",
            position: { x: 0, y: 0 },
            collapsed: false,
            terminals: [
              {
                id: "t1",
                title: "Claude",
                type: "claude",
                minimized: true,
                focused: false,
                ptyId: null,
                status: "idle",
                x: 0,
                y: 0,
                width: 600,
                height: 400,
                tags: [],
              },
            ],
          },
        ],
      },
    ],
  });

  openNodeFullScreen({ kind: "terminal", id: "t1", projectId: "p1", worktreeId: "w1" });

  assert.equal(useWorkdeskViewStore.getState().mode, "grid");
  assert.deepEqual(useWorkdeskViewStore.getState().openNode, { kind: "terminal", id: "t1" });
  assert.equal(useChatDockStore.getState().open, false, "closed manager chat stays closed");
  const term = useProjectStore.getState().projects[0].worktrees[0].terminals[0];
  assert.equal(term.minimized, false);
  assert.equal(term.focused, true);
});

test("openNodeFullScreen opens a browser, file, task, or note directly in Grid mode", () => {
  resetStores();
  openNodeFullScreen({ kind: "browser", id: "b1" });
  assert.equal(useWorkdeskViewStore.getState().mode, "grid");
  assert.deepEqual(useWorkdeskViewStore.getState().openNode, { kind: "browser", id: "b1" });

  resetStores();
  openNodeFullScreen({ kind: "file", path: "/tmp/demo/README.md" });
  assert.equal(useWorkdeskViewStore.getState().mode, "grid");
  assert.deepEqual(useWorkdeskViewStore.getState().openNode, { kind: "file", id: "/tmp/demo/README.md" });
  assert.ok(useWorkdeskViewStore.getState().fileTabs.includes("/tmp/demo/README.md"));

  resetStores();
  openNodeFullScreen({ kind: "task", id: "task-1" });
  assert.equal(useWorkdeskViewStore.getState().mode, "grid");
  assert.deepEqual(useWorkdeskViewStore.getState().openNode, { kind: "tasks", id: "all" });
  assert.equal(useTaskStore.getState().openTask, "task-1");

  resetStores();
  openNodeFullScreen({ kind: "note", id: "note-1" });
  assert.equal(useWorkdeskViewStore.getState().mode, "grid");
  assert.deepEqual(useWorkdeskViewStore.getState().openNode, { kind: "note", id: "note-1" });
});

test("openNodeFullScreen docks a full-screen manager chat so the opened Grid tab is visible", () => {
  resetStores();
  useChatDockStore.setState({ open: true, placement: "full" });
  useCanvasPageStore.getState().open("tasks");

  openNodeFullScreen({ kind: "note", id: "note-2" });

  assert.equal(useChatDockStore.getState().placement, "dock");
  assert.equal(useCanvasPageStore.getState().page, null);
  assert.equal(useWorkdeskViewStore.getState().mode, "grid");
  assert.deepEqual(useWorkdeskViewStore.getState().openNode, { kind: "note", id: "note-2" });
});

test("Usage opens as a Canvas pane in Canvas mode and as a real tab in Grid mode, surviving mode switches", async () => {
  resetStores();

  // Canvas mode: opens inside CanvasPage, closes file editor, toggles cleanly.
  useCanvasStore.getState().openFileEditor("/tmp/demo/README.md");
  openUsage();
  assert.equal(useCanvasPageStore.getState().page, "usage");
  assert.equal(useCanvasStore.getState().fileEditorPath, null);
  assert.equal(isUsageOpen(), true);

  // Switching Canvas -> Grid carries Usage over as a Grid tab.
  showGridOnFocusedNode();
  assert.equal(useCanvasPageStore.getState().page, null);
  assert.equal(useWorkdeskViewStore.getState().mode, "grid");
  assert.equal(useWorkdeskViewStore.getState().usageTab, true);
  assert.deepEqual(useWorkdeskViewStore.getState().openNode, { kind: "usage", id: "all" });
  assert.equal(isUsageOpen(), true);

  // Switching Grid -> Canvas carries Usage back into CanvasPage.
  await showOpenNodeOnCanvas();
  assert.equal(useWorkdeskViewStore.getState().mode, "canvas");
  assert.equal(useCanvasPageStore.getState().page, "usage");
  assert.equal(isUsageOpen(), true);

  // Toggling closes Usage in Canvas mode.
  toggleUsage();
  assert.equal(useCanvasPageStore.getState().page, null);
  assert.equal(isUsageOpen(), false);

  // Grid mode direct open & toggle puts away to overview while keeping tab lifecycle clean.
  useWorkdeskViewStore.getState().setMode("grid");
  openUsage();
  assert.equal(useWorkdeskViewStore.getState().usageTab, true);
  assert.deepEqual(useWorkdeskViewStore.getState().openNode, { kind: "usage", id: "all" });
  toggleUsage();
  assert.equal(useWorkdeskViewStore.getState().openNode, null);
  assert.equal(isUsageOpen(), false);
  useWorkdeskViewStore.getState().closeUsage();
  assert.equal(useWorkdeskViewStore.getState().usageTab, false);
});
