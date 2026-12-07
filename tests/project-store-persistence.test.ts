import test from "node:test";
import assert from "node:assert/strict";

import { useProjectStore } from "../src/stores/projectStore.ts";
import { useWorkspaceStore } from "../src/stores/workspaceStore.ts";
import type { ProjectData } from "../src/types/index.ts";

function createProject(): ProjectData {
  return {
    id: "project-1",
    name: "Project One",
    path: "/tmp/project-1",
    worktrees: [
      {
        id: "worktree-1",
        name: "main",
        path: "/tmp/project-1",
        terminals: [
          {
            id: "terminal-1",
            title: "Terminal 1",
            type: "shell",
            minimized: false,
            focused: false,
            ptyId: null,
            status: "idle",
            x: 0,
            y: 0,
            width: 640,
            height: 480,
            tags: [],
          },
        ],
      },
    ],
  };
}

function resetStores(projects: ProjectData[]) {
  useProjectStore.setState({
    projects,
    focusedProjectId: null,
    focusedWorktreeId: null,
  });
  useWorkspaceStore.setState({
    workspacePath: null,
    dirty: false,
    lastSavedAt: null,
    lastDirtyAt: null,
  });
}

test("syncWorktrees marks the workspace dirty when the project set changes", () => {
  resetStores([createProject()]);

  useProjectStore.getState().syncWorktrees("/tmp/project-1", [
    { path: "/tmp/project-1", branch: "main", isPrimary: true },
    { path: "/tmp/project-1-feature", branch: "feature", isPrimary: false },
  ]);

  assert.equal(useWorkspaceStore.getState().dirty, true);
  assert.ok(useWorkspaceStore.getState().lastDirtyAt !== null);
});

test("updateTerminalAutoApprove marks the workspace dirty", () => {
  resetStores([createProject()]);

  useProjectStore
    .getState()
    .updateTerminalAutoApprove("project-1", "worktree-1", "terminal-1", true);

  assert.equal(useWorkspaceStore.getState().dirty, true);
  assert.equal(
    useProjectStore.getState().projects[0]?.worktrees[0]?.terminals[0]
      ?.autoApprove,
    true,
  );
});

test("updateTerminalType marks the workspace dirty", () => {
  resetStores([createProject()]);

  useProjectStore
    .getState()
    .updateTerminalType("project-1", "worktree-1", "terminal-1", "codex");

  assert.equal(useWorkspaceStore.getState().dirty, true);
  assert.equal(
    useProjectStore.getState().projects[0]?.worktrees[0]?.terminals[0]?.type,
    "codex",
  );
});

test("new user and manager Codex terminals inherit the remembered choice; explicit overrides win (T-94)", async () => {
  const { usePreferencesStore } = await import("../src/stores/preferencesStore.ts");
  const { createTerminal } = await import("../src/stores/projectStore.ts");
  const old = usePreferencesStore.getState().codexFullAccess;
  const oldSize = usePreferencesStore.getState().defaultTerminalSize;
  usePreferencesStore.setState({ defaultTerminalSize: { w: 640, h: 480 } });
  try {
    usePreferencesStore.setState({ codexFullAccess: null });
    assert.equal(createTerminal("codex").autoApprove, undefined);
    usePreferencesStore.setState({ codexFullAccess: true });
    assert.equal(createTerminal("codex").autoApprove, true);
    assert.equal(createTerminal("codex", undefined, "test", undefined, "agent", "manager").autoApprove, true);
    assert.equal(createTerminal("codex", undefined, undefined, false).autoApprove, undefined);
    assert.equal(createTerminal("claude").autoApprove, undefined);
    usePreferencesStore.setState({ codexFullAccess: false });
    assert.equal(createTerminal("codex").autoApprove, undefined);
  } finally { usePreferencesStore.setState({ codexFullAccess: old, defaultTerminalSize: oldSize }); }
});

test("new user and manager Antigravity terminals inherit the remembered choice; explicit overrides win (T-95)", async () => {
  const { usePreferencesStore } = await import("../src/stores/preferencesStore.ts");
  const { createTerminal } = await import("../src/stores/projectStore.ts");
  const old = usePreferencesStore.getState().antigravityFullAccess;
  const oldSize = usePreferencesStore.getState().defaultTerminalSize;
  usePreferencesStore.setState({ defaultTerminalSize: { w: 640, h: 480 } });
  try {
    usePreferencesStore.setState({ antigravityFullAccess: null });
    assert.equal(createTerminal("antigravity").autoApprove, undefined);
    usePreferencesStore.setState({ antigravityFullAccess: true });
    assert.equal(createTerminal("antigravity").autoApprove, true);
    assert.equal(createTerminal("antigravity", undefined, "test", undefined, "agent", "manager").autoApprove, true);
    assert.equal(createTerminal("antigravity", undefined, undefined, false).autoApprove, undefined);
    assert.equal(createTerminal("claude").autoApprove, undefined);
    usePreferencesStore.setState({ antigravityFullAccess: false });
    assert.equal(createTerminal("antigravity").autoApprove, undefined);
  } finally { usePreferencesStore.setState({ antigravityFullAccess: old, defaultTerminalSize: oldSize }); }
});
