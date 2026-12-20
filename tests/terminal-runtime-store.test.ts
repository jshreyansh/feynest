import test from "node:test";
import assert from "node:assert/strict";
import { CLI_DETECTION_POLL_INTERVAL_MS, SESSION_POLL_INTERVAL_MS } from "../shared/lifecycleThresholds.ts";

// The IPC fixture uses the same fixed cadence as main; fake-clock tests can advance it.
async function waitForDiscoveryPoll(provider: string): Promise<void> {
  const ms = provider in SESSION_POLL_INTERVAL_MS
    ? SESSION_POLL_INTERVAL_MS[provider as keyof typeof SESSION_POLL_INTERVAL_MS]
    : SESSION_POLL_INTERVAL_MS.default;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function installRuntimeGlobals() {
  const storage = new Map<string, string>();
  const navigator = {
    language: "en-US",
    userAgent: "node-test",
    clipboard: {
      writeText: async () => {},
    },
  };
  const target = new EventTarget();
  const mockWindow = Object.assign(target, {
    navigator,
    feynest: undefined as unknown,
  }) as Window & { feynest: unknown };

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
    value: mockWindow,
  });

  return mockWindow;
}

function createTerminal() {
  return {
    id: "terminal-1",
    title: "Terminal",
    type: "shell" as const,
    minimized: false,
    focused: true,
    ptyId: 42,
    status: "running" as const,
    span: { cols: 1, rows: 1 },
  };
}

function seedProjectState(
  useProjectStore: typeof import("../src/stores/projectStore.ts").useProjectStore,
  terminal = createTerminal(),
) {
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
            terminals: [terminal],
          },
        ],
      },
    ],
  });
}

function createFakeContainer() {
  const node = {
    children: [] as Array<ReturnType<typeof createFakeContainer>>,
    parentElement: null as ReturnType<typeof createFakeContainer> | null,
    addEventListener() {},
    removeEventListener() {},
    appendChild(child: ReturnType<typeof createFakeContainer>) {
      child.parentElement?.removeChild(child);
      this.children.push(child);
      child.parentElement = this;
      return child;
    },
    removeChild(child: ReturnType<typeof createFakeContainer>) {
      this.children = this.children.filter((entry) => entry !== child);
      if (child.parentElement === this) {
        child.parentElement = null;
      }
      return child;
    },
  };

  return node;
}

function createMockXterm() {
  const stats = {
    blurCalls: 0,
    disposeCalls: 0,
    fitCalls: 0,
    focusCalls: 0,
    inputBindingDisposeCalls: 0,
    loadAddonCalls: 0,
    refreshCalls: 0,
    resizeBindingDisposeCalls: 0,
    selectAllCalls: 0,
    selectionBindingDisposeCalls: 0,
    selectionPointerCleanupCalls: 0,
    selectionSubscriptions: 0,
  };

  const xterm = {
    cols: 80,
    rows: 24,
    options: {},
    blur() {
      stats.blurCalls += 1;
    },
    dispose() {
      stats.disposeCalls += 1;
    },
    focus() {
      stats.focusCalls += 1;
    },
    getSelection() {
      return "";
    },
    loadAddon() {
      stats.loadAddonCalls += 1;
    },
    onData() {
      return {
        dispose() {
          stats.inputBindingDisposeCalls += 1;
        },
      };
    },
    onResize() {
      return {
        dispose() {
          stats.resizeBindingDisposeCalls += 1;
        },
      };
    },
    onSelectionChange() {
      stats.selectionSubscriptions += 1;
      return {
        dispose() {
          stats.selectionBindingDisposeCalls += 1;
        },
      };
    },
    refresh() {
      stats.refreshCalls += 1;
    },
    selectAll() {
      stats.selectAllCalls += 1;
    },
    scrollToBottom() {},
    write() {},
  };

  const fitAddon = {
    fit() {
      stats.fitCalls += 1;
    },
  };

  return { fitAddon, stats, xterm };
}

test("destroyTerminalRuntime clears live pty ids from runtime overlay state", async () => {
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { useTerminalRuntimeStateStore } = await import(
    "../src/stores/terminalRuntimeStateStore.ts"
  );
  const {
    destroyAllTerminalRuntimes,
    destroyTerminalRuntime,
    ensureTerminalRuntime,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousState = useProjectStore.getState();

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore);

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    mockWindow.feynest = {
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        destroy: async () => {},
      },
    };

    destroyTerminalRuntime("terminal-1");

    assert.equal(
      useTerminalRuntimeStateStore.getState().terminals["terminal-1"]?.ptyId,
      null,
    );
  } finally {
    destroyAllTerminalRuntimes();
    useTerminalRuntimeStateStore.getState().reset();
    useProjectStore.setState(previousState);
  }
});

test("projectStore runtime actions update overlay state without mutating the scene tree", async () => {
  installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const {
    resolveTerminalWithRuntimeState,
    useTerminalRuntimeStateStore,
  } = await import("../src/stores/terminalRuntimeStateStore.ts");
  const previousState = useProjectStore.getState();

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
                  type: "shell",
                  minimized: false,
                  focused: true,
                  ptyId: null,
                  status: "idle",
                  span: { cols: 1, rows: 1 },
                },
              ],
            },
          ],
        },
      ],
    });

    const store = useProjectStore.getState();
    store.updateTerminalPtyId("project-1", "worktree-1", "terminal-1", 42);
    store.updateTerminalStatus("project-1", "worktree-1", "terminal-1", "running");
    store.updateTerminalSessionId(
      "project-1",
      "worktree-1",
      "terminal-1",
      "session-live",
    );

    const rawTerminal =
      useProjectStore.getState().projects[0].worktrees[0].terminals[0];
    const liveTerminal = resolveTerminalWithRuntimeState(rawTerminal);

    assert.equal(rawTerminal.ptyId, null);
    assert.equal(rawTerminal.status, "idle");
    assert.equal(rawTerminal.sessionId, undefined);
    assert.equal(liveTerminal.ptyId, 42);
    assert.equal(liveTerminal.status, "running");
    assert.equal(liveTerminal.sessionId, "session-live");
    assert.deepEqual(
      useTerminalRuntimeStateStore.getState().terminals["terminal-1"],
      {
        ptyId: 42,
        status: "running",
        sessionId: "session-live",
      },
    );
  } finally {
    useTerminalRuntimeStateStore.getState().reset();
    useProjectStore.setState(previousState);
  }
});

test("parked runtimes keep the live xterm, dispose live bindings, reuse the host, and clear parked hosts on destroy", async () => {
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { registerTerminal } = await import("../src/terminal/terminalRegistry.ts");
  const {
    attachTerminalContainer,
    destroyAllTerminalRuntimes,
    destroyTerminalRuntime,
    detachTerminalContainer,
    ensureTerminalRuntime,
    getTerminalRuntime,
    serializeAllTerminalRuntimeBuffers,
    setTerminalRuntimeMode,
    useTerminalRuntimeStore,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousState = useProjectStore.getState();
  const resizeCalls: Array<{ cols: number; ptyId: number; rows: number }> = [];

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore);

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    mockWindow.feynest = {
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        destroy: async () => {},
        input() {},
        resize(ptyId: number, cols: number, rows: number) {
          resizeCalls.push({ cols, ptyId, rows });
        },
      },
    };

    const runtime = getTerminalRuntime("terminal-1");
    assert.ok(runtime);
    if (!runtime) {
      return;
    }

    const host = createFakeContainer();
    const liveContainer = createFakeContainer();
    const parkedContainer = createFakeContainer();
    const visibleContainer = createFakeContainer();
    const { fitAddon, stats, xterm } = createMockXterm();
    const serializeAddon = {
      serialize() {
        return "live buffer";
      },
    };

    liveContainer.appendChild(host);
    runtime.attachedContainer = liveContainer as unknown as HTMLDivElement;
    runtime.fitAddon = fitAddon as unknown as typeof runtime.fitAddon;
    runtime.hostElement = host as unknown as HTMLDivElement;
    runtime.inputDisposable = {
      dispose() {
        stats.inputBindingDisposeCalls += 1;
      },
    };
    runtime.previewAnsi = "preview fallback";
    runtime.resizeDisposable = {
      dispose() {
        stats.resizeBindingDisposeCalls += 1;
      },
    };
    runtime.selectionDisposable = {
      dispose() {
        stats.selectionBindingDisposeCalls += 1;
      },
    } as typeof runtime.selectionDisposable;
    runtime.selectionPointerCleanup = () => {
      stats.selectionPointerCleanupCalls += 1;
    };
    runtime.serializeAddon = serializeAddon as typeof runtime.serializeAddon;
    runtime.xterm = xterm as unknown as typeof runtime.xterm;

    registerTerminal(
      "terminal-1",
      runtime.xterm as NonNullable<typeof runtime.xterm>,
      serializeAddon as NonNullable<typeof runtime.serializeAddon>,
    );

    setTerminalRuntimeMode("terminal-1", "parked");

    assert.equal(useTerminalRuntimeStore.getState().terminals["terminal-1"]?.mode, "parked");
    assert.equal(runtime.xterm, xterm);
    assert.equal(stats.blurCalls, 1);
    assert.equal(stats.disposeCalls, 0);
    assert.equal(stats.inputBindingDisposeCalls, 1);
    assert.equal(stats.resizeBindingDisposeCalls, 1);
    assert.equal(stats.selectionBindingDisposeCalls, 1);
    assert.equal(stats.selectionPointerCleanupCalls, 1);
    assert.equal(runtime.selectionDisposable, null);
    assert.equal(runtime.selectionPointerCleanup, null);
    assert.equal(host.parentElement, null);
    assert.equal(serializeAllTerminalRuntimeBuffers()["terminal-1"], "live buffer");

    setTerminalRuntimeMode("terminal-1", "live");
    attachTerminalContainer("terminal-1", visibleContainer as unknown as HTMLDivElement);
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(runtime.xterm, xterm);
    assert.equal(host.parentElement, visibleContainer);
    assert.equal(stats.disposeCalls, 0);
    assert.equal(stats.selectionSubscriptions, 1);
    assert.ok(runtime.selectionDisposable);
    assert.equal(typeof runtime.selectionPointerCleanup, "function");
    assert.equal(stats.fitCalls >= 1, true);
    assert.deepEqual(resizeCalls.at(-1), {
      cols: 80,
      ptyId: 42,
      rows: 24,
    });

    detachTerminalContainer("terminal-1");
    assert.equal(host.parentElement, null);

    parkedContainer.appendChild(host);
    destroyTerminalRuntime("terminal-1");

    assert.equal(stats.disposeCalls, 1);
    assert.equal(host.parentElement, null);
    assert.equal(runtime.hostElement, null);
  } finally {
    destroyAllTerminalRuntimes();
    useProjectStore.setState(previousState);
  }
});

test("parked runtimes apply font preference updates without fitting against the parking host", async () => {
  const mockWindow = installRuntimeGlobals();
  const { buildFontFamily } = await import("../src/terminal/fontRegistry.ts");
  const { usePreferencesStore } = await import("../src/stores/preferencesStore.ts");
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const {
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
    getTerminalRuntime,
    setTerminalRuntimeMode,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousProjectState = useProjectStore.getState();
  const previousPreferencesState = usePreferencesStore.getState();

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore);
    mockWindow.feynest = {
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        create: async () => 42,
        destroy: async () => {},
        input() {},
        onExit() {
          return () => {};
        },
        onOutput() {
          return () => {};
        },
        resize() {},
      },
      session: {
        waitForDiscoveryPoll,
        onTurnComplete() {
          return () => {};
        },
      },
    };

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    const runtime = getTerminalRuntime("terminal-1");
    assert.ok(runtime);
    if (!runtime) {
      return;
    }

    const { fitAddon, stats, xterm } = createMockXterm();
    runtime.fitAddon = fitAddon as unknown as typeof runtime.fitAddon;
    runtime.xterm = xterm as unknown as typeof runtime.xterm;

    setTerminalRuntimeMode("terminal-1", "parked");
    usePreferencesStore.getState().setTerminalFontSize(18);
    usePreferencesStore.getState().setTerminalFontFamily("jetbrains-mono");

    assert.equal(runtime.mode, "parked");
    assert.equal(stats.fitCalls, 0);
    assert.equal(runtime.xterm?.options.fontSize, 18);
    assert.equal(runtime.xterm?.options.fontFamily, buildFontFamily("jetbrains-mono"));
  } finally {
    destroyAllTerminalRuntimes();
    useProjectStore.setState(previousProjectState);
    usePreferencesStore.setState(previousPreferencesState);
  }
});

test("terminal renderer preference can release and reacquire WebGL on a live runtime", async () => {
  const mockWindow = installRuntimeGlobals();
  const { usePreferencesStore } = await import("../src/stores/preferencesStore.ts");
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { releaseWebGL } = await import("../src/terminal/webglContextPool.ts");
  const {
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
    getTerminalRuntime,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousProjectState = useProjectStore.getState();
  const previousPreferencesState = usePreferencesStore.getState();

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore);
    mockWindow.feynest = {
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        create: async () => 42,
        destroy: async () => {},
        input() {},
        notifyThemeChanged() {},
        onExit() {
          return () => {};
        },
        onOutput() {
          return () => {};
        },
        resize() {},
      },
      session: {
        waitForDiscoveryPoll,
        onTurnComplete() {
          return () => {};
        },
      },
    };

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    const runtime = getTerminalRuntime("terminal-1");
    assert.ok(runtime);
    if (!runtime) {
      return;
    }

    const { stats, xterm } = createMockXterm();
    runtime.xterm = xterm as unknown as typeof runtime.xterm;

    usePreferencesStore.getState().setTerminalRenderer("dom");
    usePreferencesStore.getState().setTerminalRenderer("webgl");
    assert.equal(stats.loadAddonCalls, 1);

    usePreferencesStore.getState().setTerminalRenderer("dom");
    usePreferencesStore.getState().setTerminalRenderer("webgl");
    assert.equal(stats.loadAddonCalls, 2);
  } finally {
    destroyAllTerminalRuntimes();
    useProjectStore.setState(previousProjectState);
    usePreferencesStore.setState(previousPreferencesState);
    releaseWebGL("terminal-1");
  }
});

test("resetWebGL recreates the addon and refreshes the terminal viewport", async () => {
  installRuntimeGlobals();
  const { acquireWebGL, releaseWebGL, resetWebGL } = await import("../src/terminal/webglContextPool.ts");
  const { stats, xterm } = createMockXterm();

  try {
    assert.equal(acquireWebGL("terminal-1", xterm as never), true);
    assert.equal(stats.loadAddonCalls, 1);

    resetWebGL("terminal-1", "test_reset");

    assert.equal(stats.loadAddonCalls, 2);
    assert.equal(stats.refreshCalls, 1);
  } finally {
    releaseWebGL("terminal-1");
  }
});

test("acquireWebGL warns users to switch renderers when WebGL is unavailable", async () => {
  installRuntimeGlobals();
  const { useLocaleStore } = await import("../src/stores/localeStore.ts");
  const { useNotificationStore } = await import("../src/stores/notificationStore.ts");
  const { acquireWebGL, releaseWebGL } = await import("../src/terminal/webglContextPool.ts");
  const previousLocaleState = useLocaleStore.getState();
  const previousNotificationState = useNotificationStore.getState();
  let notified: { message: string; type: "error" | "info" | "warn" } | null = null;

  try {
    useLocaleStore.setState({ locale: "en" });
    useNotificationStore.setState({
      notifications: [],
      notify: (type, message) => {
        notified = { type, message };
      },
    });

    const xterm = {
      cols: 80,
      rows: 24,
      loadAddon() {
        throw new Error("WebGL unsupported");
      },
    };

    assert.equal(acquireWebGL("terminal-1", xterm as never), false);
    assert.deepEqual(notified, {
      type: "warn",
      message:
        "WebGL terminal rendering is unavailable. Switch to DOM in Settings > Appearance.",
    });
  } finally {
    releaseWebGL("terminal-1");
    useLocaleStore.setState(previousLocaleState);
    useNotificationStore.setState(previousNotificationState);
  }
});

test("starting a parked runtime does not fit or resize the hidden terminal host", async () => {
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const {
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
    getTerminalRuntime,
    setTerminalRuntimeMode,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousProjectState = useProjectStore.getState();
  const resizeCalls: Array<{ cols: number; ptyId: number; rows: number }> = [];
  let createCalls = 0;

  destroyAllTerminalRuntimes();

  try {
    const terminal = {
      ...createTerminal(),
      ptyId: null,
    };
    seedProjectState(useProjectStore, terminal);

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal,
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    const runtime = getTerminalRuntime("terminal-1");
    assert.ok(runtime);
    if (!runtime) {
      return;
    }

    const host = createFakeContainer();
    const liveContainer = createFakeContainer();
    const { fitAddon, stats, xterm } = createMockXterm();
    liveContainer.appendChild(host);
    runtime.attachedContainer = liveContainer as unknown as HTMLDivElement;
    runtime.fitAddon = fitAddon as unknown as typeof runtime.fitAddon;
    runtime.hostElement = host as unknown as HTMLDivElement;
    runtime.serializeAddon = {
      serialize() {
        return "live buffer";
      },
    } as typeof runtime.serializeAddon;
    runtime.xterm = xterm as unknown as typeof runtime.xterm;

    setTerminalRuntimeMode("terminal-1", "live");
    setTerminalRuntimeMode("terminal-1", "parked");

    mockWindow.feynest = {
      session: {
        waitForDiscoveryPoll,
        onTurnComplete() {
          return () => {};
        },
      },
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        create: async () => {
          createCalls += 1;
          return 100 + createCalls;
        },
        destroy: async () => {},
        input() {},
        onExit() {
          return () => {};
        },
        onOutput() {
          return () => {};
        },
        resize(ptyId: number, cols: number, rows: number) {
          resizeCalls.push({ cols, ptyId, rows });
        },
      },
    };

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal,
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(runtime.mode, "parked");
    assert.equal(runtime.attachedContainer, null);
    assert.equal(runtime.ptyId, 101);
    assert.equal(stats.fitCalls, 0);
    assert.deepEqual(resizeCalls, []);
    assert.equal(runtime.inputDisposable, null);
    assert.equal(runtime.resizeDisposable, null);
  } finally {
    destroyAllTerminalRuntimes();
    useProjectStore.setState(previousProjectState);
  }
});

test("selectAllTerminalRuntime selects the focused xterm buffer", async () => {
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const {
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
    getTerminalRuntime,
    selectAllTerminalRuntime,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousState = useProjectStore.getState();

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore);
    mockWindow.feynest = {
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        create: async () => 42,
        destroy: async () => {},
        input() {},
        onExit() {
          return () => {};
        },
        onOutput() {
          return () => {};
        },
        resize() {},
      },
      session: {
        waitForDiscoveryPoll,
        onTurnComplete() {
          return () => {};
        },
      },
    };

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    const runtime = getTerminalRuntime("terminal-1");
    assert.ok(runtime);
    if (!runtime) {
      return;
    }

    const { stats, xterm } = createMockXterm();
    runtime.xterm = xterm as unknown as typeof runtime.xterm;

    assert.equal(selectAllTerminalRuntime("terminal-1"), true);
    assert.equal(stats.selectAllCalls, 1);
    assert.equal(selectAllTerminalRuntime("missing-terminal"), false);
  } finally {
    destroyAllTerminalRuntimes();
    useProjectStore.setState(previousState);
  }
});

test("focusTerminalRuntime focuses without refresh", async () => {
  const mockWindow = installRuntimeGlobals();
  const { useCanvasStore } = await import("../src/stores/canvasStore.ts");
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const {
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
    focusTerminalRuntime,
    getTerminalRuntime,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousProjectState = useProjectStore.getState();
  const previousCanvasState = useCanvasStore.getState();

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore);
    useCanvasStore.setState({
      isAnimating: false,
      viewport: { x: 0, y: 0, scale: 0.6 },
    });

    mockWindow.feynest = {
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        create: async () => 42,
        destroy: async () => {},
        input() {},
        onExit() {
          return () => {};
        },
        onOutput() {
          return () => {};
        },
        resize() {},
      },
      session: {
        waitForDiscoveryPoll,
        onTurnComplete() {
          return () => {};
        },
      },
    };

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    const runtime = getTerminalRuntime("terminal-1");
    assert.ok(runtime);
    if (!runtime) {
      return;
    }

    const { stats, xterm } = createMockXterm();
    runtime.rendererMode = "webgl";
    runtime.xterm = xterm as unknown as typeof runtime.xterm;

    assert.equal(focusTerminalRuntime("terminal-1"), true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(stats.focusCalls, 1);
    assert.equal(stats.refreshCalls, 0);
  } finally {
    destroyAllTerminalRuntimes();
    useProjectStore.setState(previousProjectState);
    useCanvasStore.setState({
      isAnimating: previousCanvasState.isAnimating,
      viewport: previousCanvasState.viewport,
    });
  }
});

test("reattaching a parked runtime reacquires WebGL after the pool evicts it", async () => {
  const mockWindow = installRuntimeGlobals();
  const { usePreferencesStore } = await import("../src/stores/preferencesStore.ts");
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { acquireWebGL, releaseWebGL } = await import("../src/terminal/webglContextPool.ts");
  const {
    attachTerminalContainer,
    destroyAllTerminalRuntimes,
    destroyTerminalRuntime,
    ensureTerminalRuntime,
    getTerminalRuntime,
    setTerminalRuntimeMode,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousState = useProjectStore.getState();
  const previousPreferencesState = usePreferencesStore.getState();

  destroyAllTerminalRuntimes();

  try {
    usePreferencesStore.getState().setTerminalRenderer("webgl");
    seedProjectState(useProjectStore);

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    mockWindow.feynest = {
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        destroy: async () => {},
        input() {},
        resize() {},
      },
    };

    const runtime = getTerminalRuntime("terminal-1");
    assert.ok(runtime);
    if (!runtime) {
      return;
    }

    const host = createFakeContainer();
    const liveContainer = createFakeContainer();
    const visibleContainer = createFakeContainer();
    const { fitAddon, stats, xterm } = createMockXterm();
    const serializeAddon = {
      serialize() {
        return "live buffer";
      },
    };

    liveContainer.appendChild(host);
    runtime.attachedContainer = liveContainer as unknown as HTMLDivElement;
    runtime.fitAddon = fitAddon as unknown as typeof runtime.fitAddon;
    runtime.hostElement = host as unknown as HTMLDivElement;
    runtime.serializeAddon = serializeAddon as typeof runtime.serializeAddon;
    runtime.xterm = xterm as unknown as typeof runtime.xterm;

    assert.equal(
      acquireWebGL(
        "terminal-1",
        runtime.xterm as NonNullable<typeof runtime.xterm>,
      ),
      true,
    );
    assert.equal(stats.loadAddonCalls, 1);

    setTerminalRuntimeMode("terminal-1", "parked");
    releaseWebGL("terminal-1");
    setTerminalRuntimeMode("terminal-1", "live");
    attachTerminalContainer("terminal-1", visibleContainer as unknown as HTMLDivElement);

    assert.equal(host.parentElement, visibleContainer);
    assert.equal(stats.loadAddonCalls, 2);

    destroyTerminalRuntime("terminal-1");
  } finally {
    destroyAllTerminalRuntimes();
    useProjectStore.setState(previousState);
    usePreferencesStore.setState(previousPreferencesState);
    releaseWebGL("terminal-1");
  }
});

test("a tile that attaches while the workdesk view's tab has the terminal gets it back only when the tab lets go", async () => {
  // A terminal added from the workdesk view's tab: the tab borrows the view,
  // then the canvas tile mounts and attaches. The tile used to take the view,
  // leaving the tab blank.
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const {
    attachTerminalContainer,
    borrowTerminalView,
    destroyAllTerminalRuntimes,
    detachTerminalContainer,
    ensureTerminalRuntime,
    getTerminalRuntime,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousState = useProjectStore.getState();

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore);
    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });
    mockWindow.feynest = {
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        destroy: async () => {},
        input() {},
        resize() {},
      },
    };

    const runtime = getTerminalRuntime("terminal-1");
    assert.ok(runtime);
    if (!runtime) {
      return;
    }

    const host = createFakeContainer();
    const { fitAddon, xterm } = createMockXterm();
    runtime.fitAddon = fitAddon as unknown as typeof runtime.fitAddon;
    runtime.hostElement = host as unknown as HTMLDivElement;
    runtime.xterm = xterm as unknown as typeof runtime.xterm;

    const tab = Object.assign(createFakeContainer(), { isConnected: true });
    const tile = Object.assign(createFakeContainer(), { isConnected: true });

    const giveBack = borrowTerminalView("terminal-1", tab as unknown as HTMLDivElement);
    assert.ok(giveBack);
    attachTerminalContainer("terminal-1", tile as unknown as HTMLDivElement);
    assert.equal(host.parentElement, tab, "the tab keeps the view while it's open");

    giveBack?.();
    assert.equal(host.parentElement, tile, "closing the tab hands the view to the tile");

    // The tile unmounting while the tab has the view: nowhere to go back to.
    const again = borrowTerminalView("terminal-1", tab as unknown as HTMLDivElement);
    detachTerminalContainer("terminal-1", { reason: "test_tile_unmounted" });
    assert.equal(host.parentElement, tab, "a tile letting go doesn't take the view from the tab");
    again?.();
    assert.notEqual(host.parentElement, tab);
    assert.notEqual(host.parentElement, tile);
  } finally {
    destroyAllTerminalRuntimes();
    useProjectStore.setState(previousState);
  }
});

test("manual terminal viewport refresh redraws registered xterms immediately", async () => {
  const {
    registerTerminal,
    refreshRegisteredTerminalViewports,
    unregisterTerminal,
  } = await import("../src/terminal/terminalRegistry.ts");
  const first = createMockXterm();
  const second = createMockXterm();
  const serializeAddon = {
    serialize() {
      return "live buffer";
    },
  };

  try {
    registerTerminal(
      "terminal-1",
      first.xterm as unknown as import("@xterm/xterm").Terminal,
      serializeAddon as unknown as import("@xterm/addon-serialize").SerializeAddon,
    );
    registerTerminal(
      "terminal-2",
      second.xterm as unknown as import("@xterm/xterm").Terminal,
      serializeAddon as unknown as import("@xterm/addon-serialize").SerializeAddon,
    );

    refreshRegisteredTerminalViewports("terminal-1");
    assert.equal(first.stats.refreshCalls, 1);
    assert.equal(second.stats.refreshCalls, 0);

    refreshRegisteredTerminalViewports();
    assert.equal(first.stats.refreshCalls, 2);
    assert.equal(second.stats.refreshCalls, 1);

    refreshRegisteredTerminalViewports("missing-terminal");
    assert.equal(first.stats.refreshCalls, 2);
    assert.equal(second.stats.refreshCalls, 1);
  } finally {
    unregisterTerminal("terminal-1");
    unregisterTerminal("terminal-2");
  }
});

test("codex SessionStart hook cancels fallback polling and preserves the exact session", async () => {
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { useTerminalRuntimeStateStore } = await import(
    "../src/stores/terminalRuntimeStateStore.ts"
  );
  const {
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousProjectState = useProjectStore.getState();
  let sessionStartListener: ((
    payload: {
      terminalId: string;
      sessionId: string;
      transcriptPath: string | null;
      cwd: string | null;
    },
  ) => void) | null = null;
  let findCodexCalls = 0;
  const watchCalls: Array<{
    cwd: string;
    sessionId: string;
    type: string;
  }> = [];
  const attachCalls: Array<{
    confidence: string;
    cwd: string;
    provider: string;
    sessionId: string;
    terminalId: string;
  }> = [];

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore, {
      ...createTerminal(),
      ptyId: null,
      status: "idle",
      title: "codex",
      type: "codex",
    });

    mockWindow.feynest = {
      hooks: {
        getHealth: async () => ({
          eventsReceived: 0,
          lastEventAt: null,
          parseErrors: 0,
          socketPath: null,
        }),
        getSocketPath: async () => null,
        onSessionStarted(
          callback: (payload: {
            terminalId: string;
            sessionId: string;
            transcriptPath: string | null;
            cwd: string | null;
          }) => void,
        ) {
          sessionStartListener = callback;
          return () => {
            if (sessionStartListener === callback) {
              sessionStartListener = null;
            }
          };
        },
        onStopFailure() {
          return () => {};
        },
        onTurnComplete() {
          return () => {};
        },
      },
      session: {
        waitForDiscoveryPoll,
        findCodex: async () => {
          findCodexCalls += 1;
          return { confidence: "medium", sessionId: "wrong-session" };
        },
        getBypassState: async () => false,
        getCodexLatest: async () => "baseline-session",
        onTurnComplete() {
          return () => {};
        },
        unwatch: async () => {},
        watch: async (type: string, sessionId: string, cwd: string) => {
          watchCalls.push({ cwd, sessionId, type });
          return { ok: true };
        },
      },
      telemetry: {
        attachSession: async (input: {
          confidence: string;
          cwd: string;
          provider: string;
          sessionId: string;
          terminalId: string;
        }) => {
          attachCalls.push(input);
          return { ok: true, sessionFile: `/tmp/${input.sessionId}.jsonl` };
        },
        detachSession: async () => {},
        getTerminal: async () => null,
        onSnapshotChanged() {
          return () => {};
        },
      },
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        create: async () => 42,
        destroy: async () => {},
        input() {},
        notifyThemeChanged() {},
        onExit() {
          return () => {};
        },
        onOutput() {
          return () => {};
        },
        resize() {},
      },
    };

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.ok(
      sessionStartListener,
      "codex runtime should register a SessionStart hook listener",
    );

    sessionStartListener?.({
      cwd: "/tmp/project-1",
      sessionId: "correct-session",
      terminalId: "terminal-1",
      transcriptPath: "/tmp/correct-session.jsonl",
    });

    await new Promise((resolve) => setTimeout(resolve, 650));

    assert.equal(findCodexCalls, 0);
    assert.deepEqual(watchCalls, [
      {
        cwd: "/tmp/project-1",
        sessionId: "correct-session",
        type: "codex",
      },
    ]);
    assert.deepEqual(attachCalls, [
      {
        confidence: "strong",
        cwd: "/tmp/project-1",
        provider: "codex",
        sessionId: "correct-session",
        terminalId: "terminal-1",
      },
    ]);
    assert.equal(
      useTerminalRuntimeStateStore.getState().terminals["terminal-1"]?.sessionId,
      "correct-session",
    );
  } finally {
    destroyAllTerminalRuntimes();
    useTerminalRuntimeStateStore.getState().reset();
    useProjectStore.setState(previousProjectState);
  }
});

// A shell tile open a while had spent its detection attempts on its own
// output, so an agent typed into it later (OpenCode, agy: no hooks) was never
// recognised. A command entered gives detection a fresh window (T-92).
test("a shell that has used up its detection attempts recognises an agent typed into it afterwards (T-92)", async () => {
  const { useTerminalRuntimeStateStore } = await import("../src/stores/terminalRuntimeStateStore.ts");
  const previousRuntimeState = useTerminalRuntimeStateStore.getState().terminals;
  let output: ((ptyId: number, data: string) => void) | null = null;
  let typed: ((data: string) => void) | null = null;
  let found: { cliType: string; sessionName?: string } | null = null;
  let calls = 0;
  const h = await runtimeSpawningInto({}, undefined, {
    waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, 1)),
    detectCli: async () => { calls++; return found; },
    onOutput: (callback: typeof output) => { output = callback; return () => {}; },
  });
  const { xterm } = createMockXterm();
  h.runtime.xterm = {
    ...xterm,
    onData(callback: (data: string) => void) {
      typed = callback;
      return { dispose() {} };
    },
  } as unknown as typeof h.runtime.xterm;
  h.runtime.attachedContainer = createFakeContainer() as unknown as HTMLDivElement;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  try {
    await h.spawned();
    for (let i = 0; i < 100 && !typed; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(typed, "the shell listens for typing");
    const { CLI_DETECTION_MAX_ATTEMPTS } = await import("../shared/lifecycleThresholds.ts");
    h.runtime.detectAttempts = CLI_DETECTION_MAX_ATTEMPTS;
    output!(42, "a long build log");
    await settle();
    assert.equal(calls, 0, "out of attempts, the shell isn't probed");

    // Typing a command without Enter starts nothing.
    found = { cliType: "tmux", sessionName: "main" };
    typed!("tmu");
    output!(42, "tmu");
    await settle();
    assert.equal(calls, 0);

    typed!("x\r");
    output!(42, "tmux starting");
    await settle();
    assert.equal(calls, 1, "the command entered is looked at");
    assert.equal(h.runtime.meta.terminal.type, "tmux", "and what it started is recognised");
  } finally {
    h.cleanup();
    useTerminalRuntimeStateStore.setState({ terminals: previousRuntimeState });
  }
});

test("a Codex launched without a prompt times its session from the first Enter, not from launch", async (t) => {
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { useTerminalRuntimeStateStore } = await import(
    "../src/stores/terminalRuntimeStateStore.ts"
  );
  const {
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
    getTerminalRuntime,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousProjectState = useProjectStore.getState();
  const findCodexCalls: Array<{ startedAt?: string; createdSince?: string }> = [];
  let latestReads = 0;
  let typed: ((data: string) => void) | null = null;

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore, {
      ...createTerminal(),
      ptyId: null,
      status: "idle",
      title: "codex",
      type: "codex",
    });

    mockWindow.feynest = {
      hooks: {
        onSessionStarted() {
          return () => {};
        },
        onStopFailure() {
          return () => {};
        },
        onTurnComplete() {
          return () => {};
        },
      },
      session: {
        waitForDiscoveryPoll,
        findCodex: async (_cwd: string, startedAt?: string, createdSince?: string) => {
          findCodexCalls.push({ startedAt, createdSince });
          return { confidence: "medium", sessionId: "this-codex" };
        },
        getBypassState: async () => false,
        getCodexLatest: async () => {
          latestReads += 1;
          return "baseline-session";
        },
        onTurnComplete() {
          return () => {};
        },
        unwatch: async () => {},
        watch: async () => ({ ok: true }),
      },
      telemetry: {
        attachSession: async () => ({ ok: true, sessionFile: null }),
        detachSession: async () => {},
        getTerminal: async () => null,
        onSnapshotChanged() {
          return () => {};
        },
      },
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        create: async () => 42,
        destroy: async () => {},
        input() {},
        notifyThemeChanged() {},
        onExit() {
          return () => {};
        },
        onOutput() {
          return () => {};
        },
        resize() {},
      },
    };

    // Every timer is fake from before launch, so one started at launch runs out here too.
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    const flush = async (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 500) {
        t.mock.timers.tick(500);
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
      }
    };

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });
    const runtime = getTerminalRuntime("terminal-1");
    assert.ok(runtime);
    const { xterm } = createMockXterm();
    runtime.xterm = {
      ...xterm,
      onData(callback: (data: string) => void) {
        typed = callback;
        return { dispose() {} };
      },
    } as unknown as typeof runtime.xterm;
    runtime.attachedContainer = createFakeContainer() as unknown as HTMLDivElement;

    await flush(500);
    assert.ok(typed, "the runtime should listen for typing once the pty is up");
    assert.equal(latestReads, 1, "Codex's newest thread is read before it starts");

    // Nobody types for a minute: Codex has no session, and nothing is timed.
    await flush(60_000);
    assert.deepEqual(findCodexCalls, []);
    assert.equal(runtime.hookFallbackTimer, null);

    typed!("hi\r");
    const enterAt = new Date().toISOString();
    await flush(29_500);
    assert.deepEqual(findCodexCalls, [], "the hook still has its 30s");
    await flush(1_500);

    assert.deepEqual(findCodexCalls[0], { startedAt: enterAt, createdSince: enterAt });
    assert.equal(latestReads, 1, "the baseline is the one read before launch");
    assert.equal(
      useTerminalRuntimeStateStore.getState().terminals["terminal-1"]?.sessionId,
      "this-codex",
    );
    assert.equal(runtime.onSubmitCaptureSession, null, "found, so Enter stops restarting the clock");
  } finally {
    t.mock.timers.reset();
    destroyAllTerminalRuntimes();
    useTerminalRuntimeStateStore.getState().reset();
    useProjectStore.setState(previousProjectState);
  }
});

test("Claude fallback waits for Enter and rejects another tile's session until its own appears", async (t) => {
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { useTerminalRuntimeStateStore } = await import(
    "../src/stores/terminalRuntimeStateStore.ts"
  );
  const {
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
    getTerminalRuntime,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousProjectState = useProjectStore.getState();
  const findClaudeCalls: Array<string | undefined> = [];
  let candidateSession = "manager-session";
  let typed: ((data: string) => void) | null = null;

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore, {
      ...createTerminal(),
      ptyId: null,
      status: "idle",
      title: "claude",
      type: "claude",
    });

    useProjectStore.getState().projects[0].worktrees[0].terminals.push({
      ...createTerminal(), id: "manager", type: "claude", chatMode: true,
      sessionId: "manager-session",
    });

    mockWindow.feynest = {
      hooks: {
        onSessionStarted() {
          return () => {};
        },
        onStopFailure() {
          return () => {};
        },
        onTurnComplete() {
          return () => {};
        },
      },
      session: {
        waitForDiscoveryPoll,
        findClaude: async (_cwd: string, startedAt?: string, _pid?: number, terminalId?: string) => {
          assert.equal(terminalId, "terminal-1", "main lookup knows whose own session to allow");
          findClaudeCalls.push(startedAt);
          return { confidence: "strong", sessionId: candidateSession };
        },
        getBypassState: async () => false,
        getPermissionMode: async () => null,
        onTurnComplete() {
          return () => {};
        },
        unwatch: async () => {},
        watch: async () => ({ ok: true }),
      },
      telemetry: {
        attachSession: async () => ({ ok: true, sessionFile: null }),
        detachSession: async () => {},
        getTerminal: async () => null,
        onSnapshotChanged() {
          return () => {};
        },
      },
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        create: async () => 42,
        destroy: async () => {},
        getPid: async () => 4242,
        input() {},
        notifyThemeChanged() {},
        onExit() {
          return () => {};
        },
        onOutput() {
          return () => {};
        },
        resize() {},
      },
    };

    // Every timer is fake from before launch, so one started at launch runs out here too.
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
    const flush = async (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 500) {
        t.mock.timers.tick(500);
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
      }
    };

    const launchedBefore = Date.now();
    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });
    const runtime = getTerminalRuntime("terminal-1");
    assert.ok(runtime);
    const { xterm } = createMockXterm();
    runtime.xterm = {
      ...xterm,
      onData(callback: (data: string) => void) {
        typed = callback;
        return { dispose() {} };
      },
    } as unknown as typeof runtime.xterm;
    runtime.attachedContainer = createFakeContainer() as unknown as HTMLDivElement;

    await flush(500);
    assert.ok(typed, "the runtime should listen for typing once the pty is up");
    const launchedAfter = Date.now();

    // Claude asks whether to trust the folder; no answer for two minutes.
    await flush(120_000);
    assert.deepEqual(findClaudeCalls, []);

    typed!("\r");
    await flush(29_500);
    assert.deepEqual(findClaudeCalls, [], "the hook still has its 30s");
    await flush(6_000);

    assert.ok(findClaudeCalls.length > 0, "the fallback searches once the clock runs out");
    const anchoredAt = new Date(findClaudeCalls[0]!).getTime();
    assert.ok(
      anchoredAt >= launchedBefore && anchoredAt <= launchedAfter,
      "Claude is matched by when it started, not by the Enter",
    );
    assert.equal(useTerminalRuntimeStateStore.getState().terminals["terminal-1"]?.sessionId, undefined,
      "a fallback result belonging to the manager must not be saved or resumed by this tile");
    candidateSession = "this-claude";
    await flush(5_500);
    assert.equal(
      useTerminalRuntimeStateStore.getState().terminals["terminal-1"]?.sessionId,
      "this-claude",
    );
  } finally {
    t.mock.timers.reset();
    destroyAllTerminalRuntimes();
    useTerminalRuntimeStateStore.getState().reset();
    useProjectStore.setState(previousProjectState);
  }
});

test("wuu polling attaches the discovered session to telemetry", async () => {
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { useTerminalRuntimeStateStore } = await import(
    "../src/stores/terminalRuntimeStateStore.ts"
  );
  const {
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousProjectState = useProjectStore.getState();
  const watchCalls: Array<{
    cwd: string;
    sessionId: string;
    type: string;
  }> = [];
  const attachCalls: Array<{
    confidence: string;
    cwd: string;
    provider: string;
    sessionId: string;
    terminalId: string;
  }> = [];
  let findWuuCalls = 0;

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore, {
      ...createTerminal(),
      ptyId: null,
      status: "idle",
      title: "wuu",
      type: "wuu",
    });

    mockWindow.feynest = {
      session: {
        waitForDiscoveryPoll,
        findWuu: async () => {
          findWuuCalls += 1;
          return {
            confidence: "medium",
            filePath: "/tmp/project-1/.wuu/sessions/wuu-session.jsonl",
            sessionId: "wuu-session",
          };
        },
        onTurnComplete() {
          return () => {};
        },
        unwatch: async () => {},
        watch: async (type: string, sessionId: string, cwd: string) => {
          watchCalls.push({ cwd, sessionId, type });
          return { ok: true };
        },
      },
      telemetry: {
        attachSession: async (input: {
          confidence: string;
          cwd: string;
          provider: string;
          sessionId: string;
          terminalId: string;
        }) => {
          attachCalls.push(input);
          return { ok: true, sessionFile: `/tmp/${input.sessionId}.jsonl` };
        },
        detachSession: async () => {},
        getTerminal: async () => null,
        onSnapshotChanged() {
          return () => {};
        },
      },
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        create: async () => 42,
        destroy: async () => {},
        input() {},
        notifyThemeChanged() {},
        onExit() {
          return () => {};
        },
        onOutput() {
          return () => {};
        },
        resize() {},
      },
    };

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    await new Promise((resolve) => setTimeout(resolve, 1_100));

    assert.ok(findWuuCalls > 0);
    assert.deepEqual(watchCalls, [
      {
        cwd: "/tmp/project-1",
        sessionId: "wuu-session",
        type: "wuu",
      },
    ]);
    assert.deepEqual(attachCalls, [
      {
        confidence: "medium",
        cwd: "/tmp/project-1",
        provider: "wuu",
        sessionId: "wuu-session",
        terminalId: "terminal-1",
      },
    ]);
    assert.equal(
      useTerminalRuntimeStateStore.getState().terminals["terminal-1"]?.sessionId,
      "wuu-session",
    );
  } finally {
    destroyAllTerminalRuntimes();
    useTerminalRuntimeStateStore.getState().reset();
    useProjectStore.setState(previousProjectState);
  }
});

test("session discovery continues and respects cancellation with renderer timers frozen", async (t) => {
  const realTimeout = globalThis.setTimeout;
  const mockWindow = installRuntimeGlobals();
  const { pollSessionId } = await import("../src/terminal/terminalRuntimeStore.ts");
  let polls = 0;
  let cancel = false;
  const found: string[] = [];
  mockWindow.feynest = { session: {
    // Simulate IPC responses from main's independent clock.
    waitForDiscoveryPoll: async () => new Promise((resolve) => realTimeout(resolve, 1)),
    findOpenCode: async () => ++polls < 8 ? null : { sessionId: "hidden-session", confidence: "medium" },
  } };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await pollSessionId(42, "opencode", "/tmp/project-1", (match) => found.push(match.sessionId), () => cancel);
    assert.deepEqual(found, ["hidden-session"]);
    assert.equal(polls, 8, "multiple discovery cycles need no renderer timer tick");
    mockWindow.feynest.session.findOpenCode = async () => { cancel = true; return { sessionId: "stale-session" }; };
    await pollSessionId(42, "opencode", "/tmp/project-1", (match) => found.push(match.sessionId), () => cancel);
    assert.deepEqual(found, ["hidden-session"], "a late reply after cancel cannot attach");
  } finally {
    t.mock.timers.reset();
  }
});

test("opencode polling attaches the discovered session to telemetry", async () => {
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { useTerminalRuntimeStateStore } = await import(
    "../src/stores/terminalRuntimeStateStore.ts"
  );
  const {
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousProjectState = useProjectStore.getState();
  const watchCalls: Array<{
    cwd: string;
    sessionId: string;
    type: string;
  }> = [];
  const attachCalls: Array<{
    confidence: string;
    cwd: string;
    provider: string;
    sessionId: string;
    terminalId: string;
  }> = [];
  let findOpenCodeCalls = 0;

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore, {
      ...createTerminal(),
      ptyId: null,
      status: "idle",
      title: "opencode",
      type: "opencode",
    });

    mockWindow.feynest = {
      session: {
        waitForDiscoveryPoll,
        findOpenCode: async () => {
          findOpenCodeCalls += 1;
          return {
            confidence: "medium",
            filePath: "/tmp/opencode.db",
            sessionId: "ses_opencode",
          };
        },
        onTurnComplete() {
          return () => {};
        },
        unwatch: async () => {},
        watch: async (type: string, sessionId: string, cwd: string) => {
          watchCalls.push({ cwd, sessionId, type });
          return { ok: true };
        },
      },
      telemetry: {
        attachSession: async (input: {
          confidence: string;
          cwd: string;
          provider: string;
          sessionId: string;
          terminalId: string;
        }) => {
          attachCalls.push(input);
          return { ok: true, sessionFile: "/tmp/opencode.db" };
        },
        detachSession: async () => {},
        getTerminal: async () => null,
        onSnapshotChanged() {
          return () => {};
        },
      },
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        create: async () => 42,
        destroy: async () => {},
        input() {},
        notifyThemeChanged() {},
        onExit() {
          return () => {};
        },
        onOutput() {
          return () => {};
        },
        resize() {},
      },
    };

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    await new Promise((resolve) => setTimeout(resolve, 1_100));

    assert.ok(findOpenCodeCalls > 0);
    assert.deepEqual(watchCalls, [
      {
        cwd: "/tmp/project-1",
        sessionId: "ses_opencode",
        type: "opencode",
      },
    ]);
    assert.deepEqual(attachCalls, [
      {
        confidence: "medium",
        cwd: "/tmp/project-1",
        provider: "opencode",
        sessionId: "ses_opencode",
        terminalId: "terminal-1",
      },
    ]);
    assert.equal(
      useTerminalRuntimeStateStore.getState().terminals["terminal-1"]?.sessionId,
      "ses_opencode",
    );
  } finally {
    destroyAllTerminalRuntimes();
    useTerminalRuntimeStateStore.getState().reset();
    useProjectStore.setState(previousProjectState);
  }
});

test("push telemetry updates replace a live terminal's first_user_prompt when the session changes", async () => {
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const {
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
    useTerminalRuntimeStore,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousProjectState = useProjectStore.getState();
  let snapshotListener:
    | ((payload: { terminalId: string; snapshot: Record<string, unknown> }) => void)
    | null = null;

  destroyAllTerminalRuntimes();

  try {
    seedProjectState(useProjectStore, {
      ...createTerminal(),
      title: "codex",
      type: "codex",
    });

    mockWindow.feynest = {
      hooks: {
        onSessionStarted() {
          return () => {};
        },
        onStopFailure() {
          return () => {};
        },
        onTurnComplete() {
          return () => {};
        },
      },
      session: {
        waitForDiscoveryPoll,
        getBypassState: async () => false,
        getCodexLatest: async () => "baseline-session",
        onTurnComplete() {
          return () => {};
        },
        unwatch: async () => {},
        watch: async () => ({ ok: true }),
      },
      telemetry: {
        attachSession: async () => ({ ok: true, sessionFile: null }),
        detachSession: async () => {},
        getTerminal: async () => null,
        onSnapshotChanged(
          callback: (payload: {
            terminalId: string;
            snapshot: Record<string, unknown>;
          }) => void,
        ) {
          snapshotListener = callback;
          return () => {
            if (snapshotListener === callback) {
              snapshotListener = null;
            }
          };
        },
      },
      terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
        create: async () => 42,
        destroy: async () => {},
        input() {},
        notifyThemeChanged() {},
        onExit() {
          return () => {};
        },
        onOutput() {
          return () => {};
        },
        resize() {},
      },
    };

    ensureTerminalRuntime({
      projectId: "project-1",
      terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.ok(snapshotListener, "runtime should subscribe to telemetry push updates");

    snapshotListener?.({
      terminalId: "terminal-1",
      snapshot: {
        terminal_id: "terminal-1",
        worktree_path: "/tmp/project-1",
        provider: "codex",
        session_attached: true,
        session_attach_confidence: "strong",
        session_id: "session-old",
        session_file: "/tmp/session-old.jsonl",
        first_user_prompt: "旧会话标题",
        turn_state: "turn_complete",
        pty_alive: true,
        descendant_processes: [],
        active_tool_calls: 0,
        task_status: "idle",
        task_status_source: "turn_state",
        result_exists: false,
        derived_status: "idle",
      },
    });

    assert.equal(
      useTerminalRuntimeStore.getState().terminals["terminal-1"]?.telemetry
        ?.first_user_prompt,
      "旧会话标题",
    );

    snapshotListener?.({
      terminalId: "terminal-1",
      snapshot: {
        terminal_id: "terminal-1",
        worktree_path: "/tmp/project-1",
        provider: "codex",
        session_attached: true,
        session_attach_confidence: "strong",
        session_id: "session-new",
        session_file: "/tmp/session-new.jsonl",
        first_user_prompt: "新会话标题",
        turn_state: "turn_complete",
        pty_alive: true,
        descendant_processes: [],
        active_tool_calls: 0,
        task_status: "idle",
        task_status_source: "turn_state",
        result_exists: false,
        derived_status: "idle",
      },
    });

    const telemetry =
      useTerminalRuntimeStore.getState().terminals["terminal-1"]?.telemetry;
    assert.equal(telemetry?.session_id, "session-new");
    assert.equal(telemetry?.session_file, "/tmp/session-new.jsonl");
    assert.equal(telemetry?.first_user_prompt, "新会话标题");
  } finally {
    destroyAllTerminalRuntimes();
    useProjectStore.setState(previousProjectState);
  }
});

async function runtimeSpawningInto(
  terminalExtra: Record<string, unknown>,
  attach?: (terminalId: string) => Promise<unknown>,
  terminalApi: Record<string, unknown> = {},
  sessionApi: Record<string, unknown> = {},
) {
  const mockWindow = installRuntimeGlobals();
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const store = await import("../src/terminal/terminalRuntimeStore.ts");
  const previousProjectState = useProjectStore.getState();
  store.destroyAllTerminalRuntimes();
  const created: Array<{ cols?: number; rows?: number }> = [];
  const resized: Array<{ cols: number; rows: number }> = [];
  seedProjectState(useProjectStore, {
    ...createTerminal(),
    focused: false,
    ptyId: null,
    status: "idle",
    ...terminalExtra,
  } as ReturnType<typeof createTerminal>);
  mockWindow.feynest = {
    terminal: {
      waitForCliDetection: async () => new Promise((resolve) => setTimeout(resolve, CLI_DETECTION_POLL_INTERVAL_MS)),
      create: async (options: { cols?: number; rows?: number }) => {
        created.push({ cols: options.cols, rows: options.rows });
        return 42;
      },
      ...(attach ? { attach } : {}),
      destroy: async () => {},
      input() {},
      onExit() {
        return () => {};
      },
      onOutput() {
        return () => {};
      },
      resize(_ptyId: number, cols: number, rows: number) {
        resized.push({ cols, rows });
      },
      ...terminalApi,
    },
    session: {
      onTurnComplete() {
        return () => {};
      },
      ...sessionApi,
    },
  };
  store.ensureTerminalRuntime({
    projectId: "project-1",
    terminal: useProjectStore.getState().projects[0].worktrees[0].terminals[0],
    worktreeId: "worktree-1",
    worktreePath: "/tmp/project-1",
  });
  const runtime = store.getTerminalRuntime("terminal-1")!;
  const spawned = async () => {
    for (let i = 0; i < 300 && runtime.ptyId === null; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(runtime.ptyId, 42, "the process started");
  };
  const savedSize = () => useProjectStore.getState().projects[0].worktrees[0].terminals[0].ptySize;
  const cleanup = () => {
    store.destroyAllTerminalRuntimes();
    useProjectStore.setState(previousProjectState);
  };
  return { runtime, store, created, resized, spawned, savedSize, cleanup };
}

test("shell CLI detection keeps its cap and cancels main-clock waits with renderer timers frozen", async (t) => {
  const realTimeout = globalThis.setTimeout;
  let output: ((ptyId: number, data: string) => void) | null = null;
  let calls = 0;
  const h = await runtimeSpawningInto({}, undefined, {
    waitForCliDetection: async () => new Promise((resolve) => realTimeout(resolve, 1)),
    detectCli: async () => { calls++; return null; },
    onOutput: (callback: typeof output) => { output = callback; return () => {}; },
  });
  try {
    await h.spawned();
    const { CLI_DETECTION_MAX_ATTEMPTS } = await import("../shared/lifecycleThresholds.ts");
    h.runtime.detectAttempts = CLI_DETECTION_MAX_ATTEMPTS - 3;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    assert.ok(output);
    output!(42, "shell output");
    await new Promise((resolve) => realTimeout(resolve, 30));
    assert.equal(calls, 3, "classification continues without renderer timer ticks, but stays bounded");
    h.runtime.detectAttempts = 0;
    output!(42, "more output");
    h.cleanup();
    await new Promise((resolve) => realTimeout(resolve, 10));
    assert.equal(calls, 3, "a closed tile cannot start a late process lookup");
  } finally {
    t.mock.timers.reset();
    h.cleanup();
  }
});

test("a restored terminal whose tile isn't measured yet starts at the size it last had, not 80×24 (SHR-95)", async () => {
  const t = await runtimeSpawningInto({ ptySize: { cols: 131, rows: 58 } });
  try {
    await t.spawned();
    assert.deepEqual(t.created, [{ cols: 131, rows: 58 }]);
  } finally {
    t.cleanup();
  }
});

test("a tile on screen is measured before its process starts; that size is used and kept for next time (SHR-95)", async () => {
  const t = await runtimeSpawningInto({ ptySize: { cols: 131, rows: 58 } });
  try {
    // The tile attached before the staggered spawn ran.
    t.runtime.attachedContainer = createFakeContainer() as unknown as HTMLDivElement;
    t.runtime.fitAddon = { fit() {}, proposeDimensions: () => ({ cols: 150, rows: 40 }) } as unknown as typeof t.runtime.fitAddon;
    await t.spawned();
    assert.deepEqual(t.created, [{ cols: 150, rows: 40 }]);
    assert.deepEqual(t.savedSize(), { cols: 150, rows: 40 });
  } finally {
    t.cleanup();
  }
});

test("a terminal never measured and never sized starts at main's default", async () => {
  const t = await runtimeSpawningInto({});
  try {
    await t.spawned();
    assert.deepEqual(t.created, [{ cols: undefined, rows: undefined }]);
  } finally {
    t.cleanup();
  }
});

test("dragging a tile refits it every frame but tells the process twice: as the drag starts and when it settles (SHR-96)", async (context) => {
  const t = await runtimeSpawningInto({ ptySize: { cols: 120, rows: 40 } });
  try {
    await t.spawned();
    const { fitAddon, stats, xterm } = createMockXterm();
    xterm.cols = 120;
    xterm.rows = 40;
    t.runtime.attachedContainer = createFakeContainer() as unknown as HTMLDivElement;
    t.runtime.fitAddon = fitAddon as unknown as typeof t.runtime.fitAddon;
    t.runtime.xterm = xterm as unknown as typeof t.runtime.xterm;
    // Drive the drag and debounce on one clock. Real 8 ms sleeps can span
    // unrelated startup callbacks (or the 120 ms debounce) on a busy runner.
    context.mock.timers.enable({ apis: ["setTimeout"] });
    for (let frame = 1; frame <= 30; frame++) {
      xterm.rows = 40 + frame;
      t.store.fitTerminalRuntime("terminal-1");
      context.mock.timers.tick(8);
    }
    assert.equal(stats.fitCalls, 30, "the tile follows every frame");
    assert.deepEqual(t.resized, [{ cols: 120, rows: 41 }]);
    context.mock.timers.tick(200);
    assert.deepEqual(t.resized, [
      { cols: 120, rows: 41 },
      { cols: 120, rows: 70 },
    ]);
    assert.deepEqual(t.savedSize(), { cols: 120, rows: 70 });
  } finally {
    t.cleanup();
    context.mock.timers.reset();
  }
});

test("a persisted job output tile never starts a shell runtime", async () => {
  installRuntimeGlobals();
  const { ensureTerminalRuntime, getTerminalRuntime } = await import("../src/terminal/terminalRuntimeStore.ts");
  const terminal = { ...createTerminal(), id: "output-only", jobSource: { terminalId: "chat-1", jobId: "job-1" } };
  assert.equal(ensureTerminalRuntime({ projectId: "p", worktreeId: "w", worktreePath: "/tmp", terminal } as any), null);
  assert.equal(getTerminalRuntime("output-only"), null);
});

test("a tile whose process is still running after the window closed or reloaded reattaches to it, never starting another (T-22)", async () => {
  const asked: string[] = [];
  const t = await runtimeSpawningInto(
    { type: "claude", sessionId: undefined, scrollback: "saved before the window closed" },
    async (terminalId) => {
      asked.push(terminalId);
      return { ptyId: 7, pid: 4242, replay: "what it printed since\r\n", size: { cols: 120, rows: 40 }, sessionId: null };
    },
  );
  try {
    for (let i = 0; i < 300 && t.runtime.ptyId === null; i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(asked, ["terminal-1"]);
    assert.equal(t.runtime.ptyId, 7, "it shows the running process");
    // Long enough for a staggered spawn to have happened, had one been scheduled.
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(t.created, [], "no second process was started");
    assert.equal(t.store.getTerminalRuntimePreviewAnsi("terminal-1"), "what it printed since\r\n");
    assert.equal(t.runtime.wasResumeAttempt, false, "its exit later isn't taken for a failed resume");
  } finally {
    t.cleanup();
  }
});

test("an Antigravity worker started by main discovers its session after the tile reattaches (T-92)", async () => {
  const { useTerminalRuntimeStateStore } = await import("../src/stores/terminalRuntimeStateStore.ts");
  const previous = useTerminalRuntimeStateStore.getState().terminals;
  const attached: string[] = [];
  let reads = 0;
  const h = await runtimeSpawningInto(
    { type: "antigravity", sessionId: undefined },
    async () => ({ ptyId: 7, pid: 4242, replay: "worker started", sessionId: null }),
    {},
    {
      waitForDiscoveryPoll: async () => new Promise(r => setTimeout(r, 1)),
      findAntigravity: async () => ++reads === 1 ? null : { sessionId: "agy-worker", confidence: "strong" },
      watch: async () => ({ ok: true }),
      unwatch: async () => {},
    },
  );
  (window.feynest as any).telemetry = {
    attachSession: async (input: { sessionId: string }) => { attached.push(input.sessionId); return { ok: true }; },
    detachSession: async () => {},
  };
  try {
    for (let i = 0; i < 100 && !h.runtime.watchedSessionId; i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(reads >= 2, "keeps looking until the first message creates a conversation");
    assert.equal(h.runtime.watchedSessionId, "agy-worker");
    assert.deepEqual(attached, ["agy-worker"]);
    assert.deepEqual(h.created, [], "keeps the original worker process");
  } finally {
    h.cleanup();
    useTerminalRuntimeStateStore.setState({ terminals: previous });
  }
});

test("a tile with no running process to reattach to starts one as before (T-22)", async () => {
  const t = await runtimeSpawningInto({}, async () => null);
  try {
    await t.spawned();
    assert.equal(t.created.length, 1);
  } finally {
    t.cleanup();
  }
});

test("native Codex permission changes are remembered after a turn, including reverting to Auto (T-94)", async () => {
  const { usePreferencesStore } = await import("../src/stores/preferencesStore.ts");
  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const old = usePreferencesStore.getState().codexFullAccess;
  let complete: ((sessionId: string) => void) | undefined;
  let full = true;
  const h = await runtimeSpawningInto({}, undefined, {}, {
    onTurnComplete: (callback: typeof complete) => { complete = callback; return () => {}; },
    getBypassState: async () => full,
  });
  try {
    await h.spawned();
    usePreferencesStore.setState({ codexFullAccess: null });
    useProjectStore.getState().updateTerminalType("project-1", "worktree-1", "terminal-1", "codex");
    useProjectStore.getState().updateTerminalSessionId("project-1", "worktree-1", "terminal-1", "native-mode");
    h.runtime.meta.terminal = { ...h.runtime.meta.terminal, type: "codex", sessionId: "native-mode" };
    complete!("native-mode");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(usePreferencesStore.getState().codexFullAccess, true);
    full = false;
    complete!("native-mode");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(usePreferencesStore.getState().codexFullAccess, false);
  } finally {
    h.cleanup();
    usePreferencesStore.setState({ codexFullAccess: old });
  }
});

test("markTerminalAwakeNextStart prevents Chat -> Terminal from spawning asleep on unfocused tiles", async () => {
  const { usePreferencesStore } = await import("../src/stores/preferencesStore.ts");
  const { markTerminalAwakeNextStart } = await import("../src/terminal/terminalRuntimeStore.ts");
  const oldSleep = usePreferencesStore.getState().agentSleep;
  const oldApprovals = usePreferencesStore.getState().agentApprovals;
  usePreferencesStore.setState({
    agentSleep: 15,
    agentApprovals: { ...oldApprovals, "/tmp/project-1": "bypass" },
  });
  const captured: Array<{ asleep?: boolean }> = [];
  // Mark terminal-1 awake before its runtime builds (exactly what moveManagerToTerminal does).
  markTerminalAwakeNextStart("terminal-1");
  const h = await runtimeSpawningInto(
    { type: "claude", sessionId: "sess-switch-1", focused: false, autoApprove: true },
    async () => null,
    {
      wake: async () => {},
      create: async (options: { asleep?: boolean }) => {
        captured.push({ asleep: options.asleep });
        return 42;
      },
    },
    { watch: async () => ({ ok: true }), unwatch: async () => {} },
  );
  (window.feynest as any).telemetry = {
    attachSession: async () => ({ ok: true }),
    detachSession: async () => {},
  };
  try {
    await h.spawned();
    assert.equal(captured.length, 1);
    assert.notEqual(captured[0].asleep, true, "switching back from Chat must never spawn an asleep placeholder PTY");
  } finally {
    h.cleanup();
    usePreferencesStore.setState({ agentSleep: oldSleep, agentApprovals: oldApprovals });
  }
});

test("destroyTerminalRuntimeAndWait awaits the outgoing PTY destroy before resolving", async () => {
  let resolveDestroy!: () => void;
  let destroyFinished = false;
  const destroyPromise = new Promise<void>((resolve) => {
    resolveDestroy = () => {
      destroyFinished = true;
      resolve();
    };
  });
  const h = await runtimeSpawningInto(
    { type: "shell", focused: true },
    async () => null,
    { destroy: () => destroyPromise },
  );
  const { destroyTerminalRuntimeAndWait } = await import("../src/terminal/terminalRuntimeStore.ts");
  try {
    await h.spawned();
    const wait = destroyTerminalRuntimeAndWait("terminal-1", { caller: "test", reason: "terminal_moved_to_chat" });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(destroyFinished, false, "must stay pending while PTY destroy is still running");
    resolveDestroy();
    await wait;
    assert.equal(destroyFinished, true, "resolves once PTY destroy completes");
  } finally {
    h.cleanup();
  }
});

test("detachAllTerminalRuntimes keeps main PTY alive across workdesk switches and reattaches without duplicating (T-116)", async () => {
  const destroyed: number[] = [];
  let createdCount = 0;
  let attachCalls = 0;
  let livePty: { ptyId: number; pid: number; replay: string } | null = null;

  const h = await runtimeSpawningInto(
    { type: "shell", focused: true },
    async (terminalId) => {
      attachCalls += 1;
      if (terminalId === "terminal-1" && livePty) {
        return { ...livePty, size: { cols: 80, rows: 24 }, sessionId: null, asleep: false };
      }
      return null;
    },
    {
      create: async () => {
        createdCount += 1;
        livePty = { ptyId: 42, pid: 9042, replay: "still running\r\n" };
        return 42;
      },
      destroy: async (ptyId: number) => {
        destroyed.push(ptyId);
        if (livePty?.ptyId === ptyId) livePty = null;
      },
    },
  );
  const {
    detachAllTerminalRuntimes,
    destroyAllTerminalRuntimes,
    ensureTerminalRuntime,
    getTerminalPtyId,
  } = await import("../src/terminal/terminalRuntimeStore.ts");
  try {
    await h.spawned();
    assert.equal(createdCount, 1);
    assert.equal(getTerminalPtyId("terminal-1"), 42);

    // Switch away to another workdesk: renderer detaches, main PTY stays alive!
    detachAllTerminalRuntimes();
    assert.deepEqual(destroyed, []);
    assert.equal(getTerminalPtyId("terminal-1"), null);
    assert.notEqual(livePty, null);

    // Switch back: reattaches to live PTY 42 without creating a duplicate process!
    const { useProjectStore } = await import("../src/stores/projectStore.ts");
    const term = useProjectStore.getState().projects[0].worktrees[0].terminals[0];
    ensureTerminalRuntime({
      projectId: "project-1",
      worktreeId: "worktree-1",
      worktreePath: "/tmp/project-1",
      terminal: term,
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(createdCount, 1, "must not spawn a second PTY on return");
    assert.ok(attachCalls >= 2, "must reattach on return");
    assert.equal(getTerminalPtyId("terminal-1"), 42);

    // Explicit destroy (closing terminal / deleting workdesk) DOES kill the PTY.
    destroyAllTerminalRuntimes();
    assert.deepEqual(destroyed, [42]);
  } finally {
    h.cleanup();
  }
});
