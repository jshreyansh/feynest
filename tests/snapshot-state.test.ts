import test from "node:test";
import assert from "node:assert/strict";

function installBrowserGlobals() {
  const storage = new Map<string, string>();
  const navigator = {
    language: "en-US",
    userAgent: "node-test",
  };

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem(key: string) {
        return storage.get(key) ?? null;
      },
      setItem(key: string, value: string) {
        storage.set(key, value);
      },
      removeItem(key: string) {
        storage.delete(key);
      },
      clear() {
        storage.clear();
      },
    },
  });

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: navigator,
  });

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener() {},
      innerHeight: 900,
      innerWidth: 1440,
      navigator,
      feynest: undefined,
    },
  });
}

async function loadSnapshotState(tag: string) {
  installBrowserGlobals();
  return import(`../src/snapshotBridge.ts?${tag}`);
}

async function loadSnapshotRuntimeState(tag: string) {
  installBrowserGlobals();
  return import(`../src/snapshotState.ts?${tag}`);
}

test("readWorkspaceSnapshot migrates a legacy v1 snapshot into legacy + scene shapes", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("legacy-v1");

  const restored = readWorkspaceSnapshot({
    version: 1,
    viewport: { x: 12, y: 24, scale: 0.75 },
    projects: [
      {
        id: "project-1",
        name: "Project One",
        path: "/tmp/project-1",
        position: { x: 100, y: 200 },
        worktrees: [
          {
            id: "worktree-1",
            name: "main",
            path: "/tmp/project-1",
            terminals: [
              {
                id: "terminal-1",
                title: "Terminal",
                type: "shell",
              },
            ],
          },
        ],
      },
    ],
    drawings: [{ id: "drawing-1", type: "rect" }],
    browserCards: {
      "card-1": {
        id: "card-1",
      },
    },
  });

  assert.ok(restored);
  assert.equal(restored && "legacy" in restored, true);
  if (!restored || !("legacy" in restored)) {
    return;
  }

  assert.equal(restored.sourceVersion, 1);
  assert.deepEqual(restored.legacy.viewport, { x: 12, y: 24, scale: 0.75 });
  assert.equal(restored.legacy.projects[0].worktrees[0].terminals[0].ptyId, null);
  assert.equal(restored.scene.camera.zoom, 0.75);
  assert.equal(restored.scene.projects[0].id, "project-1");
  assert.equal(restored.scene.annotations[0]?.id, "drawing-1");
});

test("readWorkspaceSnapshot understands the future scene-first shape without requiring the new renderer", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("scene-v2");

  const restored = readWorkspaceSnapshot({
    version: 2,
    scene: {
      version: 2,
      camera: { x: 40, y: 60, zoom: 1.25 },
      projects: [
        {
          id: "project-2",
          name: "Project Two",
          path: "/tmp/project-2",
          position: { x: 0, y: 0 },
          collapsed: false,
          zIndex: 1,
          worktrees: [],
        },
      ],
      annotations: [
        {
          id: "drawing-2",
          type: "arrow",
          anchor: {
            kind: "world",
            position: { x: 10, y: 20 },
          },
          color: "#fff",
          strokeWidth: 2,
          end: { x: 50, y: 60 },
        },
      ],
      browserCards: {
        "card-2": {
          id: "card-2",
        },
      },
    },
  });

  assert.ok(restored);
  assert.equal(restored && "legacy" in restored, true);
  if (!restored || !("legacy" in restored)) {
    return;
  }

  assert.equal(restored.sourceVersion, 2);
  assert.deepEqual(restored.legacy.viewport, {
    x: 40,
    y: 60,
    scale: 1.25,
  });
  assert.equal(restored.scene.camera.zoom, 1.25);
  assert.equal(restored.legacy.projects[0].id, "project-2");
  assert.equal(restored.legacy.drawings[0]?.id, "drawing-2");
});

test("readWorkspaceSnapshot preserves entity-anchored annotations across legacy bridge round-trips", async () => {
  installBrowserGlobals();
  const {
    buildSceneDocumentFromLegacyState,
    sceneDocumentToLegacyState,
  } = await import("../src/canvas/sceneProjection.ts?entity-anchor");

  const scene = {
    version: 2 as const,
    camera: { x: 0, y: 0, zoom: 1 },
    projects: [],
    browserCards: {},
    annotations: [
      {
        id: "annotation-1",
        type: "text" as const,
        anchor: {
          kind: "entity" as const,
          entityId: "terminal-1",
          offset: { x: 12, y: 24 },
        },
        color: "#fff",
        fontSize: 14,
        content: "hello",
      },
    ],
  };

  const legacy = sceneDocumentToLegacyState(scene);
  assert.deepEqual(legacy.drawings[0]?.anchor, scene.annotations[0].anchor);

  const rebuilt = buildSceneDocumentFromLegacyState(legacy);
  assert.deepEqual(rebuilt.annotations[0]?.anchor, scene.annotations[0].anchor);
});

test("readWorkspaceSnapshot skips invalid scene annotations instead of crashing", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("scene-invalid-annotations");

  const restored = readWorkspaceSnapshot({
    version: 2,
    scene: {
      version: 2,
      camera: { x: 0, y: 0, zoom: 1 },
      projects: [],
      browserCards: {},
      annotations: [
        null,
        {
          id: "annotation-1",
          type: "rect",
          anchor: {
            kind: "world",
            position: { x: 10, y: 20 },
          },
          color: "#fff",
          strokeWidth: 1,
          width: 100,
          height: 50,
        },
        {
          id: "broken",
          type: "text",
        },
      ],
    },
  });

  assert.ok(restored);
  assert.equal(restored && "legacy" in restored, true);
  if (!restored || !("legacy" in restored)) {
    return;
  }

  assert.equal(restored.scene.annotations.length, 1);
  assert.equal(restored.scene.annotations[0]?.id, "annotation-1");
});

test("readWorkspaceSnapshot rejects unrelated JSON instead of treating it as an empty workspace", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("invalid-json");

  assert.equal(
    readWorkspaceSnapshot({
      foo: "bar",
      items: [1, 2, 3],
    }),
    null,
  );
});

test("stable agent names and every reserved name survive snapshot serialization and restore", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("stable-agent-names");
  const names = Array.from({ length: 2105 }, (_, i) => `Claude ${i + 1}`);
  const snapshot = {
    version: 3, activeCanvasId: "names", identities: [],
    canvases: [{ id: "names", name: "Names", createdAt: 1, agentNamesUsed: names, scene: {
      version: 2, camera: { x: 0, y: 0, zoom: 1 }, annotations: [], browserCards: {},
      projects: [{ id: "p", name: "Project", path: "/tmp", worktrees: [{ id: "w", name: "main", path: "/tmp", terminals: [
        { id: "a", type: "claude", title: "claude", agentName: "Reviewer", agentNameFrom: "role", customTitle: "My reviewer" },
        { id: "b", type: "codex", title: "codex", agentName: "Fix window reconnect", agentNameFrom: "prompt" },
        { id: "c", type: "claude", title: "claude", agentName: "Claude 2105", agentNameFrom: "number" },
      ] }] }],
    } }],
  };
  const first = readWorkspaceSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.ok(first);
  const second = readWorkspaceSnapshot(JSON.parse(JSON.stringify(first.workspace)));
  assert.ok(second);
  const canvas = second.workspace.canvases[0];
  assert.deepEqual(canvas.agentNamesUsed, names, "even names beyond the former 2000-name cap remain reserved");
  assert.deepEqual(canvas.scene.projects[0].worktrees[0].terminals.map((t) => [t.agentName, t.agentNameFrom, t.customTitle]), [
    ["Reviewer", "role", "My reviewer"], ["Fix window reconnect", "prompt", undefined], ["Claude 2105", "number", undefined],
  ]);
});

test("readWorkspaceSnapshot preserves imported identity provenance and category statuses", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("identity-provenance");
  const categories = Object.fromEntries([
    "profileMetadata", "cookies", "siteStorage", "history", "bookmarks",
    "savedPasswords", "openTabs", "cacheAndWorkers", "protectedState",
  ].map((name) => [name, { status: name === "cookies" ? "imported" : "unsupported", count: name === "cookies" ? 3 : 0 }]));
  const restored = readWorkspaceSnapshot({
    version: 3,
    activeCanvasId: "canvas-1",
    canvases: [{ id: "canvas-1", name: "Default", createdAt: 1, scene: { version: 2, camera: { x: 0, y: 0, zoom: 1 }, projects: [], annotations: [], browserCards: {} } }],
    identities: [{ id: "identity-00000000-0000-4000-8000-000000000001", name: "Work", createdAt: 2, lastOpenedAt: 123456, provenance: { source: "chrome", sourceProfileId: "Profile 2", sourceProfileName: "Work", importedAt: 2, categories } }],
    activeIdentityId: "identity-00000000-0000-4000-8000-000000000001",
  });
  assert.ok(restored);
  assert.equal(restored?.workspace.identities[0]?.provenance?.sourceProfileId, "Profile 2");
  assert.equal(restored?.workspace.identities[0]?.lastOpenedAt, 123456);
  assert.equal(restored?.workspace.identities[0]?.provenance?.categories.cookies.status, "imported");
  assert.equal(restored?.workspace.identities[0]?.provenance?.categories.savedPasswords.status, "unsupported");
});

test("readWorkspaceSnapshot rejects identities outside the shared safe legacy id grammar", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("unsafe-identity-id");
  const restored = readWorkspaceSnapshot({
    version: 3,
    activeCanvasId: "canvas-1",
    canvases: [{ id: "canvas-1", name: "Default", createdAt: 1, scene: { version: 2, camera: { x: 0, y: 0, zoom: 1 }, projects: [], annotations: [], browserCards: {
      "browser-1": { id: "browser-1", url: "https://example.com", title: "Example", x: 0, y: 0, w: 800, h: 600, identityId: "identity-../../escape", backend: { kind: "managed", engine: "legacy-webview", identityId: "identity-../../escape" } },
    } } }],
    identities: [{ id: "identity-../../escape", name: "Unsafe", createdAt: 2 }],
    activeIdentityId: "identity-../../escape",
  });
  assert.ok(restored);
  assert.equal(restored?.workspace.identities.length, 1);
  assert.equal(restored?.workspace.identities[0]?.id, "identity-default");
  const card = restored?.workspace.canvases[0]?.scene.browserCards["browser-1"];
  assert.equal(card?.identityId, "identity-default");
  assert.deepEqual(card?.backend, { kind: "managed", engine: "legacy-webview", identityId: "identity-default" });
});

test("scene restores keep terminal status while sanitizing runtime-only PTY ids", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("scene-status");

  const restored = readWorkspaceSnapshot({
    version: 2,
    scene: {
      version: 2,
      camera: { x: 0, y: 0, zoom: 1 },
      browserCards: {},
      annotations: [],
      projects: [
        {
          id: "project-1",
          name: "Project One",
          path: "/tmp/project-1",
          position: { x: 0, y: 0 },
          collapsed: false,
          zIndex: 0,
          worktrees: [
            {
              id: "worktree-1",
              name: "main",
              path: "/tmp/project-1",
              position: { x: 0, y: 0 },
              collapsed: false,
              terminals: [
                {
                  id: "terminal-1",
                  title: "Terminal",
                  type: "shell",
                  minimized: false,
                  focused: false,
                  ptyId: 99,
                  status: "active",
                  span: { cols: 1, rows: 1 },
                },
              ],
            },
          ],
        },
      ],
    },
  });

  assert.ok(restored);
  assert.equal(restored && "legacy" in restored, true);
  if (!restored || !("legacy" in restored)) {
    return;
  }

  assert.equal(
    restored.scene.projects[0].worktrees[0].terminals[0].status,
    "active",
  );
  assert.equal(restored.scene.projects[0].worktrees[0].terminals[0].ptyId, null);
});

test("a manager that runs in the docked chat is still there after a restart", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("scene-chat-mode");
  const terminal = (id: string, chatMode: unknown) => ({
    id,
    title: "Manager",
    type: "codex",
    minimized: false,
    focused: false,
    ptyId: null,
    status: "idle",
    span: { cols: 1, rows: 1 },
    chatMode,
  });
  const restored = readWorkspaceSnapshot({
    version: 2,
    scene: {
      version: 2,
      camera: { x: 0, y: 0, zoom: 1 },
      browserCards: {},
      annotations: [],
      projects: [
        {
          id: "project-1",
          name: "Project One",
          path: "/tmp/project-1",
          position: { x: 0, y: 0 },
          collapsed: false,
          zIndex: 0,
          worktrees: [
            {
              id: "worktree-1",
              name: "main",
              path: "/tmp/project-1",
              position: { x: 0, y: 0 },
              collapsed: false,
              terminals: [terminal("in-chat", true), terminal("in-tile", undefined), terminal("odd", "yes")],
            },
          ],
        },
      ],
    },
  });
  assert.ok(restored && "legacy" in restored);
  if (!restored || !("legacy" in restored)) return;
  const byId = new Map(restored.scene.projects[0].worktrees[0].terminals.map((t) => [t.id, t]));
  assert.equal(byId.get("in-chat")?.chatMode, true);
  assert.equal(byId.get("in-tile")?.chatMode, undefined);
  assert.equal(byId.get("odd")?.chatMode, undefined);
});

test("a terminal's last process size comes back after a restart, so it can start at it (SHR-95)", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("scene-pty-size");
  const terminal = (id: string, ptySize: unknown) => ({
    id,
    title: "Claude",
    type: "claude",
    minimized: false,
    focused: false,
    ptyId: null,
    status: "idle",
    span: { cols: 1, rows: 1 },
    ptySize,
  });
  const restored = readWorkspaceSnapshot({
    version: 2,
    scene: {
      version: 2,
      camera: { x: 0, y: 0, zoom: 1 },
      browserCards: {},
      annotations: [],
      projects: [
        {
          id: "project-1",
          name: "Project One",
          path: "/tmp/project-1",
          position: { x: 0, y: 0 },
          collapsed: false,
          zIndex: 0,
          worktrees: [
            {
              id: "worktree-1",
              name: "main",
              path: "/tmp/project-1",
              position: { x: 0, y: 0 },
              collapsed: false,
              terminals: [
                terminal("sized", { cols: 131, rows: 58 }),
                terminal("never", undefined),
                terminal("bad", { cols: "131", rows: 58 }),
                terminal("nan", { cols: 131, rows: null }),
              ],
            },
          ],
        },
      ],
    },
  });
  assert.ok(restored && "legacy" in restored);
  if (!restored || !("legacy" in restored)) return;
  const byId = new Map(restored.scene.projects[0].worktrees[0].terminals.map((t) => [t.id, t]));
  assert.deepEqual(byId.get("sized")?.ptySize, { cols: 131, rows: 58 });
  assert.equal(byId.get("never")?.ptySize, undefined);
  assert.equal(byId.get("bad")?.ptySize, undefined);
  assert.equal(byId.get("nan")?.ptySize, undefined);
});

test("readWorkspaceSnapshot preserves the skip-restore sentinel", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("skip-restore");

  assert.deepEqual(readWorkspaceSnapshot({ skipRestore: true }), {
    skipRestore: true,
  });
});

test("restoreWorkspaceSnapshot clears existing terminal runtimes before applying restored state", async () => {
  const { restoreWorkspaceSnapshot } = await loadSnapshotRuntimeState("restore-runtime");
  const { ensureTerminalRuntime, useTerminalRuntimeStore } = await import(
    "../src/terminal/terminalRuntimeStore.ts"
  );
  const { useSelectionStore } = await import("../src/stores/selectionStore.ts");
  const { useTerminalRuntimeStateStore } = await import(
    "../src/stores/terminalRuntimeStateStore.ts"
  );
  const { useBrowserCardStore } = await import("../src/stores/browserCardStore.ts");

  ensureTerminalRuntime({
    projectId: "project-live",
    terminal: {
      id: "terminal-1",
      title: "Terminal",
      type: "shell",
      minimized: false,
      focused: true,
      ptyId: null,
      status: "running",
      span: { cols: 1, rows: 1 },
    },
    worktreeId: "worktree-live",
    worktreePath: "/tmp/project-live",
  });

  assert.ok(useTerminalRuntimeStore.getState().terminals["terminal-1"]);
  useTerminalRuntimeStateStore.getState().setSessionId("terminal-1", "session-live");
  useSelectionStore.getState().setSelectedItems([
    {
      type: "terminal",
      projectId: "project-live",
      worktreeId: "worktree-live",
      terminalId: "terminal-1",
    },
  ]);

  restoreWorkspaceSnapshot({
    sourceVersion: 1,
    legacy: {
      version: 1,
      viewport: { x: 0, y: 0, scale: 1 },
      projects: [],
      drawings: [],
      browserCards: {},
    },
    scene: {
      version: 2,
      annotations: [],
      browserCards: {
        "card-1": {
          id: "card-1",
          title: "Example",
          url: "https://example.com",
          x: 10,
          y: 20,
          w: 320,
          h: 240,
        },
      },
      camera: { x: 0, y: 0, zoom: 1 },
      projects: [],
    },
  });

  assert.deepEqual(useTerminalRuntimeStore.getState().terminals, {});
  assert.deepEqual(useTerminalRuntimeStateStore.getState().terminals, {});
  assert.deepEqual(useSelectionStore.getState().selectedItems, []);
  assert.deepEqual(useBrowserCardStore.getState().cards, {
    "card-1": {
      id: "card-1",
      title: "Example",
      url: "https://example.com",
      x: 10,
      y: 20,
      w: 320,
      h: 240,
      identityId: "identity-default",
      backend: {
        kind: "managed",
        engine: "legacy-webview",
        identityId: "identity-default",
      },
    },
  });
});

test("restoreWorkspaceSnapshot merges legacy scene stashed terminals back into projectStore", async () => {
  const { restoreWorkspaceSnapshot } = await loadSnapshotRuntimeState("restore-stashed");
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { useStashStore } = await import("../src/stores/stashStore.ts");

  restoreWorkspaceSnapshot({
    sourceVersion: 2,
    legacy: {
      version: 1,
      viewport: { x: 0, y: 0, scale: 1 },
      projects: [],
      drawings: [],
      browserCards: {},
      stashedTerminals: [
        {
          projectId: "project-1",
          worktreeId: "worktree-1",
          stashedAt: 123,
          terminal: {
            id: "terminal-stashed",
            title: "Stashed",
            type: "shell",
            minimized: false,
            focused: false,
            span: { cols: 1, rows: 1 },
            starred: false,
          },
        },
      ],
    },
    scene: {
      version: 2,
      annotations: [],
      browserCards: {},
      camera: { x: 0, y: 0, zoom: 1 },
      projects: [
        {
          id: "project-1",
          name: "Project One",
          path: "/tmp/project-1",
          position: { x: 0, y: 0 },
          collapsed: false,
          zIndex: 0,
          worktrees: [
            {
              id: "worktree-1",
              name: "main",
              path: "/tmp/project-1",
              position: { x: 0, y: 0 },
              collapsed: false,
              terminals: [],
            },
          ],
        },
      ],
      stashedTerminals: [
        {
          projectId: "project-1",
          worktreeId: "worktree-1",
          stashedAt: 123,
          terminal: {
            id: "terminal-stashed",
            title: "Stashed",
            type: "shell",
            minimized: false,
            focused: false,
            span: { cols: 1, rows: 1 },
            starred: false,
          },
        },
      ],
    },
  });

  assert.equal(
    useProjectStore.getState().projects[0]?.worktrees[0]?.terminals[0]?.stashed,
    true,
  );
  assert.equal(
    useProjectStore.getState().projects[0]?.worktrees[0]?.terminals[0]?.stashedAt,
    123,
  );
  assert.equal(useStashStore.getState().items.length, 1);
  assert.equal(useStashStore.getState().items[0]?.terminal.id, "terminal-stashed");
});

test("buildSnapshotState persists overlay session ids without leaking runtime-only terminal fields", async () => {
  const { buildSnapshotState } = await loadSnapshotRuntimeState("snapshot-overlay");
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { useBrowserCardStore } = await import("../src/stores/browserCardStore.ts");
  const { useTerminalRuntimeStateStore } = await import(
    "../src/stores/terminalRuntimeStateStore.ts"
  );
  const previousState = useProjectStore.getState();
  const previousBrowserState = useBrowserCardStore.getState();

  try {
    useProjectStore.setState({
      focusedProjectId: "project-1",
      focusedWorktreeId: "worktree-1",
      projects: [
        {
          id: "project-1",
          name: "Project One",
          path: "/tmp/project-1",
          position: { x: 0, y: 0 },
          collapsed: false,
          zIndex: 0,
          worktrees: [
            {
              id: "worktree-1",
              name: "main",
              path: "/tmp/project-1",
              position: { x: 0, y: 0 },
              collapsed: false,
              terminals: [
                {
                  id: "terminal-1",
                  title: "Terminal",
                  type: "claude",
                  minimized: false,
                  focused: true,
                  ptyId: 41,
                  status: "running",
                  span: { cols: 1, rows: 1 },
                  sessionId: "stale-session",
                },
              ],
            },
          ],
        },
      ],
    });
    useBrowserCardStore.setState({
      cards: {
        "card-live": {
          id: "card-live",
          title: "Live Card",
          url: "https://example.com/live",
          x: 40,
          y: 60,
          w: 500,
          h: 320,
        },
      },
    });
    useTerminalRuntimeStateStore
      .getState()
      .setSessionId("terminal-1", "live-session");
    useTerminalRuntimeStateStore.getState().setPtyId("terminal-1", 99);
    useTerminalRuntimeStateStore.getState().setStatus("terminal-1", "active");

    const snapshot = buildSnapshotState();
    const terminal = snapshot.scene.projects[0].worktrees[0].terminals[0];

    assert.equal(terminal.sessionId, "live-session");
    assert.equal("ptyId" in terminal, false);
    assert.equal("status" in terminal, false);
    assert.deepEqual(snapshot.scene.browserCards, {
      "card-live": {
        id: "card-live",
        title: "Live Card",
        url: "https://example.com/live",
        x: 40,
        y: 60,
        w: 500,
        h: 320,
      },
    });
  } finally {
    useBrowserCardStore.setState(previousBrowserState);
    useTerminalRuntimeStateStore.getState().reset();
    useProjectStore.setState(previousState);
  }
});

test("buildSnapshotState keeps stashed terminals in the project tree without duplicating scene metadata", async () => {
  const { buildSnapshotState } = await loadSnapshotRuntimeState("snapshot-stashed");
  const { useBrowserCardStore } = await import("../src/stores/browserCardStore.ts");
  const { useCanvasStore } = await import("../src/stores/canvasStore.ts");
  const { useDrawingStore } = await import("../src/stores/drawingStore.ts");
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { useStashStore } = await import("../src/stores/stashStore.ts");

  useCanvasStore.setState({ viewport: { x: 0, y: 0, scale: 1 } });
  useDrawingStore.setState({ activeElement: null, elements: [] });
  useBrowserCardStore.setState({ cards: {} });
  useStashStore.getState().setItems([]);
  useProjectStore.setState({
    focusedProjectId: null,
    focusedWorktreeId: null,
    projects: [
      {
        id: "project-1",
        name: "Project One",
        path: "/tmp/project-1",
        position: { x: 0, y: 0 },
        collapsed: false,
        zIndex: 0,
        worktrees: [
          {
            id: "worktree-1",
            name: "main",
            path: "/tmp/project-1",
            position: { x: 0, y: 0 },
            collapsed: false,
            terminals: [
              {
                id: "terminal-stashed",
                title: "Stashed",
                type: "shell",
                minimized: false,
                focused: false,
                ptyId: null,
                status: "idle",
                span: { cols: 1, rows: 1 },
                stashed: true,
                stashedAt: 123,
              },
            ],
          },
        ],
      },
    ],
  });

  const snapshot = buildSnapshotState();
  const terminal = snapshot.scene.projects[0]?.worktrees[0]?.terminals[0];
  assert.equal(snapshot.scene.stashedTerminals, undefined);
  assert.equal(terminal?.id, "terminal-stashed");
  assert.equal(terminal?.stashed, true);
  assert.equal(terminal?.stashedAt, 123);
});

// A terminal loaded from a save was launched in an earlier run, so its
// initial prompt went out then. Without this, an agent Feynest can't resume
// (Antigravity) got its manager briefing again on every app restart.
test("readWorkspaceSnapshot marks a saved terminal's initial prompt as already sent", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("initial-prompt-sent");

  const restored = readWorkspaceSnapshot({
    version: 1,
    viewport: { x: 0, y: 0, scale: 1 },
    projects: [
      {
        id: "project-1",
        name: "Project One",
        path: "/tmp/project-1",
        position: { x: 0, y: 0 },
        worktrees: [
          {
            id: "worktree-1",
            name: "main",
            path: "/tmp/project-1",
            terminals: [
              { id: "with-prompt", title: "agy", type: "antigravity", initialPrompt: "brief" },
              { id: "no-prompt", title: "Terminal", type: "shell" },
            ],
          },
        ],
      },
    ],
  });

  assert.ok(restored && "legacy" in restored);
  if (!restored || !("legacy" in restored)) return;
  const [withPrompt, noPrompt] = restored.legacy.projects[0].worktrees[0].terminals;
  assert.equal(withPrompt.initialPrompt, "brief");
  assert.equal(withPrompt.initialPromptSent, true);
  assert.equal(noPrompt.initialPromptSent, undefined);
  const sceneTerminal = restored.scene.projects[0].worktrees[0].terminals[0];
  assert.equal(sceneTerminal.initialPromptSent, true);
});

test("read-only job tiles preserve their source across snapshot restore, including malformed sources", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("job-tiles");
  for (const source of [{ terminalId: "chat-1", jobId: "job-1" }, { terminalId: 99 }]) {
    const restored = readWorkspaceSnapshot({ version: 1, projects: [{ id: "p", name: "P", path: "/tmp/p", worktrees: [{ id: "w", name: "main", path: "/tmp/p", terminals: [{ id: "t", type: "shell", title: "output", jobSource: source }] }] }] });
    if (!restored || !("scene" in restored)) throw new Error("not restored");
    const terminal = restored.scene.projects[0].worktrees[0].terminals[0];
    assert.ok(terminal.jobSource, "the tile remains read-only");
    if (typeof source.terminalId === "string") assert.deepEqual(terminal.jobSource, source);
    else assert.deepEqual(terminal.jobSource, { terminalId: "unavailable", jobId: "unavailable" });
  }
});

test("a saved Gemini tile, from before Gemini was removed (T-91), opens as a plain shell", async () => {
  const { readWorkspaceSnapshot } = await loadSnapshotState("retired-gemini");
  const { getTerminalLaunchOptions, isTerminalType } = await import("../src/terminal/cliConfig.ts");

  const restored = readWorkspaceSnapshot({
    version: 1,
    viewport: { x: 0, y: 0, scale: 1 },
    projects: [
      {
        id: "project-g",
        name: "Project G",
        path: "/tmp/project-g",
        position: { x: 0, y: 0 },
        worktrees: [
          {
            id: "worktree-g",
            name: "main",
            path: "/tmp/project-g",
            terminals: [
              { id: "terminal-gemini", title: "Gemini", type: "gemini", sessionId: "gem-123", status: "idle" },
              { id: "terminal-agy", title: "Antigravity", type: "antigravity", sessionId: "agy-123" },
            ],
          },
        ],
      },
    ],
  });

  assert.ok(restored && "legacy" in restored);
  if (!restored || !("legacy" in restored)) return;
  const [gemini, agy] = restored.legacy.projects[0].worktrees[0].terminals;
  assert.equal(isTerminalType("gemini"), false);
  assert.equal(gemini.type, "shell");
  assert.equal(gemini.title, "Gemini", "its name is kept");
  // A plain shell launches the person's own shell, never `gemini --resume`.
  assert.equal(getTerminalLaunchOptions(gemini.type, gemini.sessionId), null);
  assert.equal(agy.type, "antigravity");
  assert.deepEqual(getTerminalLaunchOptions(agy.type, agy.sessionId)?.args, ["--conversation", "agy-123"]);


  // The canvas shape the app saves today reads the same.
  const saved = readWorkspaceSnapshot({
    version: 3, activeCanvasId: "c", identities: [],
    canvases: [{ id: "c", name: "Canvas", createdAt: 1, scene: {
      version: 2, camera: { x: 0, y: 0, zoom: 1 }, annotations: [], browserCards: {},
      projects: [{ id: "p", name: "Project", path: "/tmp", worktrees: [{ id: "w", name: "main", path: "/tmp", terminals: [
        { id: "g", type: "gemini", title: "Gemini", sessionId: "gem-456" },
      ] }] }],
    } }],
  });
  assert.ok(saved);
  assert.equal(saved.workspace.canvases[0].scene.projects[0].worktrees[0].terminals[0].type, "shell");
});
