import test from "node:test";
import assert from "node:assert/strict";
import {
  findFallbackDropEndpoint,
  orientManualEndpoints,
  type DropRect,
} from "../src/canvas/wireDropTarget.ts";

test("orientManualEndpoints auto-orients browser -> terminal to terminal -> browser only", () => {
  const b2t = orientManualEndpoints(
    { kind: "browser", id: "b1" },
    { kind: "terminal", id: "t1" },
  );
  assert.deepEqual(b2t, {
    from: { kind: "terminal", id: "t1" },
    to: { kind: "browser", id: "b1" },
    reoriented: true,
  });

  const t2b = orientManualEndpoints(
    { kind: "terminal", id: "t1" },
    { kind: "browser", id: "b1" },
  );
  assert.deepEqual(t2b, {
    from: { kind: "terminal", id: "t1" },
    to: { kind: "browser", id: "b1" },
    reoriented: false,
  });

  // note -> terminal means "instructs" (standing context) and must keep direction
  const n2t = orientManualEndpoints(
    { kind: "note", id: "n1" },
    { kind: "terminal", id: "t1" },
  );
  assert.deepEqual(n2t, {
    from: { kind: "note", id: "n1" },
    to: { kind: "terminal", id: "t1" },
    reoriented: false,
  });
});

test("findFallbackDropEndpoint snaps to target connector-dot margin and skips source", () => {
  const rects: DropRect[] = [
    { kind: "terminal", id: "t1", x: 0, y: 0, w: 400, h: 300 },
    { kind: "browser", id: "b1", x: 500, y: 0, w: 600, h: 400 },
  ];

  // Dropping 12px left of browser's left border (outer half of its connector dot)
  const hit = findFallbackDropEndpoint(
    { x: 488, y: 200 },
    rects,
    { kind: "terminal", id: "t1" },
    20,
  );
  assert.deepEqual(hit, { kind: "browser", id: "b1" });

  // Dropping too far away -> null
  const miss = findFallbackDropEndpoint(
    { x: 460, y: 200 },
    rects,
    { kind: "terminal", id: "t1" },
    20,
  );
  assert.equal(miss, null);

  // Dropping on the source node itself -> null
  const self = findFallbackDropEndpoint(
    { x: 200, y: 150 },
    rects,
    { kind: "terminal", id: "t1" },
    20,
  );
  assert.equal(self, null);
});

test("createConnectionInScene auto-orients manual browser -> terminal and skips PTY wait for chatMode agents", async () => {
  const globalAny = globalThis as Record<string, unknown>;
  globalAny.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    innerWidth: 1440,
    innerHeight: 900,
    feynest: {
      app: {
        setQuitOnLastWindowClosed: () => {},
      },
      capture: {
        record: () => {},
        getHealth: () => Promise.resolve(null),
      },
      browser: {
        notifyWired: async () => {
          throw new Error("should not call PTY notifyWired for chatMode agent");
        },
      },
    },
  };

  const { useProjectStore } = await import("../src/stores/projectStore.ts");
  const { useConnectionStore } = await import("../src/stores/connectionStore.ts");
  const { useNotificationStore } = await import("../src/stores/notificationStore.ts");
  const { useBrowserCardStore } = await import("../src/stores/browserCardStore.ts");
  const { createConnectionInScene } = await import("../src/actions/sceneConnectionActions.ts");

  useConnectionStore.setState({ connections: {}, pending: null });
  useNotificationStore.setState({ notifications: [] });
  useBrowserCardStore.setState({
    cards: {
      b1: {
        id: "b1",
        x: 500,
        y: 0,
        w: 800,
        h: 600,
        tabs: [{ id: "tab1", url: "https://example.com", title: "Example", loading: false }],
        activeTabId: "tab1",
      } as never,
    },
  });
  useProjectStore.setState({
    projects: [
      {
        id: "p1",
        name: "tacit",
        path: "/repo",
        worktrees: [
          {
            id: "w1",
            name: "main",
            path: "/repo",
            isMain: true,
            terminals: [
              {
                id: "t-chat",
                title: "Claude 1",
                type: "claude",
                chatMode: true,
                x: 0,
                y: 0,
                width: 400,
                height: 300,
                minimized: false,
                focused: false,
                ptyId: null,
                status: "idle",
                span: { cols: 1, rows: 1 },
              } as never,
            ],
          },
        ],
      },
    ],
  });

  const startedAt = Date.now();
  const id = createConnectionInScene(
    { kind: "browser", id: "b1" },
    { kind: "terminal", id: "t-chat" },
  );
  assert.ok(id);

  // Give microtasks a tick so notifyWireEnds settles
  await new Promise((r) => setTimeout(r, 25));
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 1_000, `chatMode wire notice should not stall 20s (took ${elapsed}ms)`);

  const conn = useConnectionStore.getState().connections[id!];
  assert.deepEqual(conn?.from, { kind: "terminal", id: "t-chat" });
  assert.deepEqual(conn?.to, { kind: "browser", id: "b1" });
  assert.equal(conn?.type, "controls");

  // Zero warning toast about "terminal isn't ready yet"
  const warns = useNotificationStore.getState().notifications.filter((n) => n.type === "warn");
  assert.equal(warns.length, 0);
});
