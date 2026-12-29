import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { JSDOM } from "jsdom";
import { EditorState, Transaction } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";

import {
  BROWSER_IDLE_DISCARD_MS,
  BROWSER_SOFT_LIVE_LIMIT,
  selectDiscardCandidates,
  useBrowserDiscardStore,
} from "../src/stores/browserDiscardStore.ts";
import { useSurfaceLeaseStore } from "../src/surfaces/surfaceLeaseStore.ts";
import type { BrowserCardData } from "../src/stores/browserCardStore.ts";
import { BrowserService, type BrowserTileContext, type GuestPage } from "../electron/browser-service.ts";
import { managedBrowserBinding } from "../shared/browser-controller.ts";
import { PageEvents } from "../electron/browser-page-events.ts";
import { StatePersistence } from "../electron/state-persistence.ts";
import { TranscriptKeeper } from "../electron/transcript-keeper.ts";
import { guessLanguage } from "../src/files/codeEditorLazy.tsx";
import {
  computeMinimalTextChange,
  detectLineSeparator,
  normalizeForCodeMirror,
  serializeDocWithLineSeparator,
} from "../src/files/CodeMirrorEditor.tsx";
import { MAX_WEBGL_CONTEXTS } from "../src/terminal/webglContextPool.ts";

function makeCard(id: string, connected = false): BrowserCardData {
  return {
    id,
    url: `https://example.test/${id}`,
    title: id,
    x: 0,
    y: 0,
    w: 800,
    h: 600,
    ...(connected
      ? {
          backend: {
            kind: "connected-tab",
            browser: "chrome",
            connectionId: "conn-1",
            tabId: 1,
          },
        }
      : {}),
  } as BrowserCardData;
}

test("Step 3B: selectDiscardCandidates respects soft limit, idle threshold, and protection invariants", () => {
  // Exercise legacy 6-browser soft limit (Living Paper rolled back to false).
  useSurfaceLeaseStore.getState().resetForTests({ enabled: false });
  try {
    const now = 1_000_000;
    const old = now - BROWSER_IDLE_DISCARD_MS - 60_000;
    const recent = now - 30_000;

    const cards = [
      makeCard("c-vis"),
      makeCard("c-proj"),
      makeCard("c-aud"),
      makeCard("c-drv"),
      makeCard("c-recent"),
      makeCard("c-conn", true),
      makeCard("c-idle-1"),
      makeCard("c-idle-2"),
      makeCard("c-idle-3"),
      makeCard("c-idle-4"),
    ];
    const mountedIds = new Set(cards.map((c) => c.id));

    // Below limit (only 5 embedded live): nothing discarded even when idle.
    const underLimit = selectDiscardCandidates({
      cards: cards.slice(0, 5),
      mountedIds,
      visibleIds: new Set(),
      projectedIds: new Set(),
      audibleIds: new Set(),
      drivenIds: new Set(),
      discardedIds: new Set(),
      lastActiveAt: Object.fromEntries(cards.map((c) => [c.id, old])),
      now,
    });
    assert.deepEqual(underLimit, []);

    // 9 live embedded cards (c-conn is connected-tab so excluded) vs soft limit 6 -> excess = 3.
    // Protected: c-vis, c-proj, c-aud, c-drv, c-recent -> eligible: c-idle-1..4.
    // Ordered oldest-first: c-idle-3 (oldest), c-idle-1, c-idle-4, leaving c-idle-2.
    const candidates = selectDiscardCandidates({
      cards,
      mountedIds,
      visibleIds: new Set(["c-vis"]),
      projectedIds: new Set(["c-proj"]),
      audibleIds: new Set(["c-aud"]),
      drivenIds: new Set(["c-drv"]),
      discardedIds: new Set(),
      lastActiveAt: {
        "c-vis": old,
        "c-proj": old,
        "c-aud": old,
        "c-drv": old,
        "c-recent": recent,
        "c-idle-1": old + 2_000,
        "c-idle-2": old + 4_000,
        "c-idle-3": old + 1_000,
        "c-idle-4": old + 3_000,
      },
      now,
      maxLive: BROWSER_SOFT_LIVE_LIMIT,
    });
    assert.deepEqual(candidates, ["c-idle-3", "c-idle-1", "c-idle-4"]);
  } finally {
    useSurfaceLeaseStore.getState().resetForTests();
  }
});

test("Step 3B: useBrowserDiscardStore discard/wake/prune lifecycle", () => {
  // Exercise legacy base64 thumbnail retention when Living Paper is rolled back.
  useSurfaceLeaseStore.getState().resetForTests({ enabled: false });
  const store = useBrowserDiscardStore;
  try {
    store.setState({ discarded: {}, lastActiveAt: {}, forcedAwake: {} });

    store.getState().discard("b-1", "data:image/jpeg;base64,abc", 1000);
    assert.equal(store.getState().discarded["b-1"]?.thumbnail, "data:image/jpeg;base64,abc");
    assert.equal(store.getState().forcedAwake["b-1"], undefined);

    store.getState().wake("b-1", 2000);
    assert.equal(store.getState().discarded["b-1"], undefined);
    assert.equal(store.getState().forcedAwake["b-1"], true);
    assert.equal(store.getState().lastActiveAt["b-1"], 2000);

    store.getState().clearForcedAwake("b-1");
    assert.equal(store.getState().forcedAwake["b-1"], undefined);

    store.getState().discard("b-2", null, 3000);
    store.getState().prune(new Set(["b-1"]));
    assert.equal(store.getState().discarded["b-2"], undefined);
    assert.equal(store.getState().lastActiveAt["b-1"], 2000);
  } finally {
    useSurfaceLeaseStore.getState().resetForTests();
  }
});

test("Step 3B: BrowserService.drive wakes a discarded managed tile before executing", async () => {
  const HOST = { id: "main-window" };
  const fakePage: GuestPage = {
    getType: () => "webview",
    isDestroyed: () => false,
    hostWebContents: HOST,
    getURL: () => "https://feynest.test/",
    getTitle: () => "Woken Page",
    loadURL: async () => {},
    executeJavaScript: async () => ({ text: "Hello from woken page", page: 1, pages: 1 }),
  } as unknown as GuestPage;

  let webContentsId: number | null = null;
  let wakeCalls = 0;

  const svc = new BrowserService({
    context: async (): Promise<BrowserTileContext> => ({
      exists: true,
      binding: managedBrowserBinding("p1"),
      webContentsId,
      permission: { allowed: true },
    }),
    pageById: (id) => (id === 42 ? fakePage : null),
    hostWebContents: () => HOST,
    connected: async () => ({ ok: true }),
    record: () => {},
    makeDriver: () =>
      ({
        dispose() {},
        eval: async () => null,
        readText: async () => ({
          url: "https://feynest.test/",
          title: "Woken Page",
          text: "Hello from woken page",
          page: 1,
          pages: 1,
        }),
      }) as never,
    wake: async () => {
      wakeCalls += 1;
      webContentsId = 42;
    },
    events: new PageEvents(),
  });

  const result = (await svc.drive("browser-discarded", "read", {}, "terminal:t1")) as {
    title?: string;
    text?: string;
  };
  assert.equal(wakeCalls, 1);
  assert.equal(result.title, "Woken Page");
});

test("Step 3A: terminal scrollback is 10,000 lines, warm workdesk parking enforces LRU=2 without destroying PTYs, and delete is isolated", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevMutationObserver = globalThis.MutationObserver;
  const prevResizeObserver = globalThis.ResizeObserver;

  const destroyedPtys: string[] = [];
  (globalThis as Record<string, unknown>).window = dom.window;
  (globalThis as Record<string, unknown>).document = dom.window.document;
  (globalThis as Record<string, unknown>).HTMLElement = dom.window.HTMLElement;
  (globalThis as Record<string, unknown>).MutationObserver = dom.window.MutationObserver;
  (globalThis as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: dom.window.navigator,
  });

  (dom.window as unknown as Record<string, unknown>).feynest = {
    app: {
      setQuitOnLastWindowClosed() {},
    },
    terminal: {
      create: async () => ({ ptyId: "pty-mock" }),
      attach: async () => ({ attached: true, replay: "", truncated: false, exited: false }),
      destroy: async (id: string) => {
        destroyedPtys.push(id);
      },
      destroyByTerminal: async (id: string) => {
        destroyedPtys.push(id);
      },
      input() {},
      resize() {},
      onOutput: () => () => {},
      onExit: () => () => {},
      waitForCliDetection: async () => null,
    },
    telemetry: {
      getTerminal: async () => null,
      detachSession: async () => {},
    },
    session: {
      onTurnComplete: () => () => {},
    },
  };

  let runtimeStore: typeof import("../src/terminal/terminalRuntimeStore.ts") | null = null;
  let canvasRegistryStore: typeof import("../src/stores/canvasRegistryStore.ts").useCanvasRegistryStore | null = null;
  let prevCanvasId: string | null = null;

  try {
    const store = await import("../src/terminal/terminalRuntimeStore.ts");
    const { useCanvasRegistryStore } = await import("../src/stores/canvasRegistryStore.ts");
    runtimeStore = store;
    canvasRegistryStore = useCanvasRegistryStore;
    prevCanvasId = useCanvasRegistryStore.getState().activeCanvasId;

    assert.equal(store.TERMINAL_SCROLLBACK_LINES, 10_000);
    store.destroyAllTerminalRuntimes();

    const makeMeta = (id: string) => ({
      projectId: "proj-1",
      worktreeId: "wt-1",
      worktreePath: "/tmp/repo",
      terminal: {
        id,
        title: id,
        type: "shell" as const,
        minimized: false,
        focused: false,
        ptyId: `pty-${id}`,
        status: "running" as const,
        x: 0,
        y: 0,
        width: 640,
        height: 400,
        tags: [],
      },
    });

    // Seed and warm-park canvas-1, canvas-2, canvas-3 in sequence.
    useCanvasRegistryStore.setState({ activeCanvasId: "canvas-1" });
    store.ensureTerminalRuntime(makeMeta("term-1"));
    store.parkWorkdeskTerminalRuntimes("canvas-1");
    assert.deepEqual([...store.getWarmParkedWorkdeskIds()], ["canvas-1"]);
    assert.ok(store.getTerminalRuntime("term-1"));

    useCanvasRegistryStore.setState({ activeCanvasId: "canvas-2" });
    store.ensureTerminalRuntime(makeMeta("term-2"));
    store.parkWorkdeskTerminalRuntimes("canvas-2");
    // Wave 2 T3 tightened warm-parked LRU cap from 2 -> 1 (evicting canvas-1 without destroying its live PTY).
    assert.deepEqual([...store.getWarmParkedWorkdeskIds()], ["canvas-2"]);
    assert.equal(store.getTerminalRuntime("term-1"), null);
    assert.ok(store.getTerminalRuntime("term-2"));

    useCanvasRegistryStore.setState({ activeCanvasId: "canvas-3" });
    store.ensureTerminalRuntime(makeMeta("term-3"));
    store.parkWorkdeskTerminalRuntimes("canvas-3");

    // LRU cap of 1 evicts canvas-2 without destroying its live PTY.
    assert.deepEqual([...store.getWarmParkedWorkdeskIds()], ["canvas-3"]);
    assert.equal(store.getTerminalRuntime("term-1"), null);
    assert.equal(store.getTerminalRuntime("term-2"), null);
    assert.ok(store.getTerminalRuntime("term-3"));
    assert.deepEqual(destroyedPtys, []);

    // Targeted deletion of canvas-3's terminals clears it cleanly.
    store.destroyTerminalRuntimesById(["term-3"]);
    assert.equal(store.getTerminalRuntime("term-3"), null);

    store.destroyAllTerminalRuntimes();
  } finally {
    runtimeStore?.destroyAllTerminalRuntimes();
    await new Promise((r) => setTimeout(r, 10));
    if (canvasRegistryStore && prevCanvasId !== null) {
      canvasRegistryStore.setState({ activeCanvasId: prevCanvasId });
    }
    dom.window.close();
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
    (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
    (globalThis as Record<string, unknown>).MutationObserver = prevMutationObserver;
    (globalThis as Record<string, unknown>).ResizeObserver = prevResizeObserver;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: prevNavigator,
    });
  }
});

test("Step 3C: CodeMirror 6 language detection and zero Monaco imports in src/", () => {
  assert.equal(guessLanguage("src/App.tsx"), "typescript");
  assert.equal(guessLanguage("scripts/run.mjs"), "javascript");
  assert.equal(guessLanguage("Cargo.toml"), "ini");
  assert.equal(guessLanguage("main.rs"), "rust");
  assert.equal(guessLanguage("handler.go"), "go");
  assert.equal(guessLanguage("README.mdx"), "markdown");
  assert.equal(guessLanguage("deploy.sh"), "shell");
  assert.equal(guessLanguage("Makefile"), "plaintext");

  const srcRoot = path.resolve(process.cwd(), "src");
  const monacoImporters: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        if (/["'](@monaco-editor\/react|monaco-editor(\/[^"']*)?)["']/.test(text)) {
          monacoImporters.push(path.relative(process.cwd(), full));
        }
      }
    }
  };
  walk(srcRoot);
  assert.deepEqual(monacoImporters, []);
});

test("Step 3D: WebGL context pool cap is lowered to 6 (Wave 2 T3)", () => {
  assert.equal(MAX_WEBGL_CONTEXTS, 6);
});

test("Round 2 P0-1: useBrowserDiscardStore.wake is idempotent and non-forced wakes don't pin forcedAwake", () => {
  const store = useBrowserDiscardStore;
  store.setState({ discarded: {}, lastActiveAt: {}, forcedAwake: {} });

  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });
  try {
    store.getState().wake("card-a", 10_000);
    const refAfterFirst = store.getState().forcedAwake;
    assert.equal(notifications, 1);

    // Repeated wake within throttle window must be a strict no-op (prevents Grid render loop).
    store.getState().wake("card-a", 10_500);
    assert.equal(notifications, 1);
    assert.strictEqual(store.getState().forcedAwake, refAfterFirst);

    // Non-forced wake clears discarded without permanently pinning forcedAwake.
    store.getState().discard("card-b", null, 11_000);
    store.getState().wake("card-b", 12_000, { force: false });
    assert.equal(store.getState().discarded["card-b"], undefined);
    assert.equal(store.getState().forcedAwake["card-b"], undefined);
    assert.equal(store.getState().lastActiveAt["card-b"], 12_000);
  } finally {
    unsub();
  }
});

test("Round 2 P1-1: StatePersistence.load does not revert indexes while saveAsync is in flight", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-sp-p1-"));
  try {
    const sp = new StatePersistence(dir);
    sp.opened();
    sp.save({
      workspace: {
        canvases: [
          {
            id: "c1",
            scene: { projects: [{ id: "p1", path: "/repo/a", worktrees: [] }] },
          },
        ],
      },
    });
    assert.deepEqual(sp.workdeskFolders(), ["/repo/a"]);

    // Queue an async save adding /repo/b, then immediately call load() before rename lands.
    const savePromise = sp.saveAsync({
      workspace: {
        canvases: [
          {
            id: "c1",
            scene: {
              projects: [
                { id: "p1", path: "/repo/a", worktrees: [] },
                { id: "p2", path: "/repo/b", worktrees: [] },
              ],
            },
          },
        ],
      },
    });
    // Reading old on-disk state mid-write must NOT clobber fresher in-memory folders.
    sp.load();
    assert.deepEqual(sp.workdeskFolders().sort(), ["/repo/a", "/repo/b"]);
    await savePromise;
    assert.deepEqual(sp.workdeskFolders().sort(), ["/repo/a", "/repo/b"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Round 2 P1-5: computeMinimalTextChange preserves cursor on line 121 and skips undo history", () => {
  const lines = Array.from({ length: 150 }, (_, i) => `line ${i + 1}: const x = ${i};`);
  const initialDoc = lines.join("\n");
  let state = EditorState.create({
    doc: initialDoc,
    extensions: [history()],
  });

  // Place cursor on line 121.
  const line121 = state.doc.line(121);
  state = state.update({ selection: { anchor: line121.from + 5 } }).state;
  assert.equal(state.doc.lineAt(state.selection.main.head).number, 121);

  // External disk edit modifies line 5.
  const updatedLines = [...lines];
  updatedLines[4] = "line 5: const editedByAgent = true;";
  const updatedDoc = updatedLines.join("\n");
  const diff = computeMinimalTextChange(state.doc.toString(), updatedDoc);
  assert.ok(diff);

  state = state.update({
    changes: diff,
    annotations: Transaction.addToHistory.of(false),
  }).state;

  // Cursor remains on line 121 (did NOT jump back to line 1).
  assert.equal(state.doc.lineAt(state.selection.main.head).number, 121);
  assert.equal(state.doc.toString(), updatedDoc);

  // Undo does NOT revert the external disk reload.
  let dispatched = false;
  undo({
    state,
    dispatch() {
      dispatched = true;
    },
  });
  assert.equal(dispatched, false);
});

test("Round 2 P1-3: background sleepLaunchFor prefers main's live sessionId over stale saved sessionId", async () => {
  const prevWindow = globalThis.window;
  (globalThis as Record<string, unknown>).window = {
    feynest: {
      app: { setQuitOnLastWindowClosed() {} },
      terminal: {
        wake: async () => {},
      },
    },
  };
  try {
    const { sleepLaunchFor, destroyAllTerminalRuntimes } = await import(
      "../src/terminal/terminalRuntimeStore.ts"
    );
    const { useCanvasRegistryStore } = await import("../src/stores/canvasRegistryStore.ts");
    const { usePreferencesStore } = await import("../src/stores/preferencesStore.ts");

    const prevCanvases = useCanvasRegistryStore.getState();
    const prevSleep = usePreferencesStore.getState().agentSleep;
    destroyAllTerminalRuntimes();
    usePreferencesStore.setState({ agentSleep: 15 });
    useCanvasRegistryStore.setState({
      activeCanvasId: "active-desk",
      canvases: [
        {
          id: "active-desk",
          name: "Active",
          scene: { projects: [] },
        } as never,
        {
          id: "bg-desk",
          name: "Background",
          scene: {
            projects: [
              {
                id: "p1",
                name: "repo",
                path: "/tmp/repo",
                worktrees: [
                  {
                    id: "wt1",
                    name: "main",
                    path: "/tmp/repo",
                    terminals: [
                      {
                        id: "bg-claude-1",
                        title: "Claude",
                        type: "claude",
                        focused: false,
                        sessionId: "old-stale-session",
                        autoApprove: false,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        } as never,
      ],
    });

    try {
      const payload = sleepLaunchFor("bg-claude-1", "new-live-session-after-clear");
      assert.ok(payload);
      const args = payload.args as string[];
      assert.ok(
        args.includes("new-live-session-after-clear"),
        `Expected live session id in args, got: ${JSON.stringify(args)}`,
      );
      assert.ok(
        !args.includes("old-stale-session"),
        `Stale saved session id should not win over live id: ${JSON.stringify(args)}`,
      );
    } finally {
      useCanvasRegistryStore.setState(prevCanvases);
      usePreferencesStore.setState({ agentSleep: prevSleep });
    }
  } finally {
    (globalThis as Record<string, unknown>).window = prevWindow;
  }
});

test("Round 3 N1: TranscriptKeeper never doubles files without a trailing newline (e.g. .meta.json or mid-write JSONL)", async () => {
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-r3-n1-src-"));
  const recDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-r3-n1-rec-"));
  try {
    const sessionFile = path.join(srcDir, "sess-n1.jsonl");
    const subDir = path.join(srcDir, "sess-n1", "subagents");
    fs.mkdirSync(subDir, { recursive: true });
    const metaFile = path.join(subDir, "agent-1.meta.json");
    // No trailing newline on either file!
    fs.writeFileSync(sessionFile, '{"line":1}\n{"line":2}');
    fs.writeFileSync(metaFile, '{"agent":"helper","ok":true}');

    const keeper = new TranscriptKeeper(recDir);
    await keeper.keep([{ provider: "claude", sessionId: "sess-n1", sessionFile }]);
    await new TranscriptKeeper(recDir).keep([{ provider: "claude", sessionId: "sess-n1", sessionFile }]);

    const copiedMeta = fs.readFileSync(
      path.join(recDir, "transcripts/claude/sess-n1/subagents/agent-1.meta.json"),
      "utf8",
    );
    assert.deepEqual(JSON.parse(copiedMeta.trim()), { agent: "helper", ok: true });

    // Now finish line 2 and add line 3 with trailing newline; subsequent keep must produce exactly 3 lines, no duplicates.
    fs.writeFileSync(sessionFile, '{"line":1}\n{"line":2,"done":true}\n{"line":3}\n');
    await new TranscriptKeeper(recDir).keep([{ provider: "claude", sessionId: "sess-n1", sessionFile }]);
    const copiedLines = fs
      .readFileSync(path.join(recDir, "transcripts/claude/sess-n1.jsonl"), "utf8")
      .trim()
      .split("\n");
    assert.equal(copiedLines.length, 3);
    assert.deepEqual(
      copiedLines.map((l) => JSON.parse(l)),
      [{ line: 1 }, { line: 2, done: true }, { line: 3 }],
    );
  } finally {
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.rmSync(recDir, { recursive: true, force: true });
  }
});

test("Round 3 N2: CodeMirror preserves CRLF line endings with zero phantom edits or extra blank lines", () => {
  const crlf = "line1\r\nline2\r\nline3\r\n";
  const lineSep = detectLineSeparator(crlf);
  assert.equal(lineSep, "\r\n");
  assert.equal(detectLineSeparator("line1\nline2\n"), "\n");

  const state = EditorState.create({
    doc: normalizeForCodeMirror(crlf),
  });
  // Initial sync sees identical normalized content -> zero diff, zero extra blank lines.
  assert.equal(computeMinimalTextChange(state.doc.toString(), normalizeForCodeMirror(crlf)), null);
  // Serializing back preserves original CRLF line endings.
  assert.equal(serializeDocWithLineSeparator(state.doc.toString(), lineSep), crlf);

  // External CRLF disk edit on line 2 updates cleanly without doubling newlines.
  const updatedCrlf = "line1\r\nline2-edited\r\nline3\r\n";
  const diff = computeMinimalTextChange(state.doc.toString(), normalizeForCodeMirror(updatedCrlf));
  assert.ok(diff);
  const next = state.update({ changes: diff }).state;
  assert.equal(next.doc.lines, 4); // 3 lines + trailing newline
  assert.equal(serializeDocWithLineSeparator(next.doc.toString(), lineSep), updatedCrlf);
});
