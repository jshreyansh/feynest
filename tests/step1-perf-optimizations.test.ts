import test from "node:test";
import assert from "node:assert/strict";

import { PtyReplay } from "../electron/pty-replay.ts";
import { partitionBrowserCardsForMount } from "../src/canvas/browserMountOrder.ts";
import {
  captureBrowserBatch,
  encodeBrowserThumbnail,
  type CapturableImage,
} from "../src/workdesk/browserSnapshots.ts";
import type { BrowserCardData } from "../src/stores/browserCardStore.ts";
import { useCanvasRegistryStore } from "../src/stores/canvasRegistryStore.ts";
import { usePreferencesStore } from "../src/stores/preferencesStore.ts";
import { sleepLaunchFor } from "../src/terminal/terminalRuntimeStore.ts";

/* ---------- PtyReplay redraw gating ---------- */

test("PtyReplay skips forced redraw for non-truncated normal screen output", () => {
  const replay = new PtyReplay(1000);
  replay.push("$ ls\r\nREADME.md\r\n");
  assert.equal(replay.inAltScreen(), false);
  assert.equal(replay.needsRedraw(), false);
});

test("PtyReplay requests redraw for active alternate screen or truncated output", () => {
  const alt = new PtyReplay(1000);
  alt.push("\x1b[?1049hTUI screen");
  assert.equal(alt.inAltScreen(), true);
  assert.equal(alt.needsRedraw(), true);
  alt.push("\x1b[?1049lBack to normal");
  assert.equal(alt.inAltScreen(), false);
  assert.equal(alt.needsRedraw(), false);

  const trunc = new PtyReplay(20);
  for (let i = 0; i < 10; i += 1) trunc.push(`line ${i}\n`);
  assert.equal(trunc.needsRedraw(), true);
});

/* ---------- Staggered browser mounting ---------- */

function card(id: string, x: number, y: number, overrides: Partial<BrowserCardData> = {}): BrowserCardData {
  return {
    id,
    url: `https://example.com/${id}`,
    title: id,
    x,
    y,
    w: 800,
    h: 600,
    identityId: "default",
    ...overrides,
  };
}

test("partitionBrowserCardsForMount mounts visible, projected, connected, and already-mounted cards immediately and sorts off-screen cards by distance", () => {
  const cards = [
    card("visible", 100, 100),
    card("far", 6000, 0),
    card("near-offscreen", 2000, 100),
    card("projected", 9000, 9000),
    card("connected", 8000, 8000, { backend: { kind: "connected-tab", tabId: 7 } }),
    card("sticky", -5000, 0),
  ];

  const result = partitionBrowserCardsForMount({
    cards,
    viewport: { x: 0, y: 0, scale: 1 },
    screenWidth: 1440,
    screenHeight: 900,
    projectedIds: new Set(["projected"]),
    alreadyMountedIds: new Set(["sticky"]),
  });

  assert.deepEqual(result.immediate, ["visible", "projected", "connected", "sticky"]);
  assert.deepEqual(result.deferred, ["near-offscreen", "far"]);
});

/* ---------- Bounded, downscaled browser snapshots ---------- */

test("encodeBrowserThumbnail downscales wide images via toDataURL without calling Node-Buffer NativeImage methods", () => {
  let resizedTo: number | undefined;
  let calledToJpeg = false;
  const img = {
    isEmpty: () => false,
    getSize: () => ({ width: 1600, height: 1200 }),
    resize(opts: { width?: number; height?: number; quality?: "good" | "better" | "best" }) {
      resizedTo = opts.width;
      return {
        isEmpty: () => false,
        toJPEG: () => {
          calledToJpeg = true;
          throw new Error("NativeImage.toJPEG crashes sandboxed renderers with SIGTRAP");
        },
        toDataURL: () => "data:image/png;base64,RESIZED",
      };
    },
    toDataURL: () => "data:image/png;base64,RAW",
  } as CapturableImage;

  const url = encodeBrowserThumbnail(img, 640);
  assert.equal(resizedTo, 640);
  assert.equal(calledToJpeg, false);
  assert.equal(url, "data:image/png;base64,RESIZED");

  const empty: CapturableImage = { isEmpty: () => true, toDataURL: () => "" };
  assert.equal(encodeBrowserThumbnail(empty), null);
});

test("captureBrowserBatch enforces concurrency limit and respects cancellation", async () => {
  let active = 0;
  let maxActive = 0;
  let started = 0;
  let cancelled = false;

  const res = await captureBrowserBatch(
    ["a", "b", "c", "d", "e"],
    async (id) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      started += 1;
      await new Promise((r) => setTimeout(r, 15));
      if (id === "b") cancelled = true;
      active -= 1;
      return `img:${id}`;
    },
    { concurrency: 2, isCancelled: () => cancelled },
  );

  assert.ok(maxActive <= 2, `expected max concurrency <= 2, got ${maxActive}`);
  assert.ok(started < 5, `expected early stop after cancel, started ${started}`);
  assert.ok(res.some(([id, url]) => id === "a" && url === "img:a"));
});

/* ---------- Background workdesk idle agent sleep ---------- */

test("sleepLaunchFor resolves background workdesk agents after T-116 detach and respects manager/policy guards", () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevPrefs = usePreferencesStore.getState().agentSleep;
  const prevCanvases = useCanvasRegistryStore.getState().canvases;
  const prevActive = useCanvasRegistryStore.getState().activeCanvasId;

  try {
    (globalThis as Record<string, unknown>).window = {
      feynest: { terminal: { wake: async () => {} } },
    };
    usePreferencesStore.setState({ agentSleep: 15 });
    useCanvasRegistryStore.getState().hydrate(
      [
        {
          id: "desk-bg",
          name: "Background",
          createdAt: 1,
          workspaceManagerTerminalId: "bg-mgr",
          scene: {
            version: 2,
            camera: { x: 0, y: 0, zoom: 1 },
            browserCards: {},
            annotations: [],
            projects: [
              {
                id: "p1",
                name: "repo",
                path: "/tmp/repo",
                worktrees: [
                  {
                    id: "w1",
                    name: "main",
                    path: "/tmp/repo",
                    isMain: true,
                    terminals: [
                      {
                        id: "bg-worker",
                        title: "Claude",
                        type: "claude",
                        x: 0,
                        y: 0,
                        width: 600,
                        height: 400,
                        focused: true, // Previously focused on inactive desk: still allowed to sleep!
                        sessionId: "sess-bg-1",
                        autoApprove: false,
                        origin: "user",
                      },
                      {
                        id: "bg-live-session",
                        title: "Codex",
                        type: "codex",
                        x: 0,
                        y: 0,
                        width: 600,
                        height: 400,
                        focused: false,
                        // No saved sessionId yet — main provides liveSessionId from telemetry!
                        autoApprove: false,
                        origin: "user",
                      },
                      {
                        id: "bg-mgr",
                        title: "Manager",
                        type: "claude",
                        x: 0,
                        y: 0,
                        width: 600,
                        height: 400,
                        focused: false,
                        sessionId: "sess-mgr",
                        autoApprove: false,
                        origin: "user",
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
        {
          id: "desk-active",
          name: "Active",
          createdAt: 2,
          scene: {
            version: 2,
            camera: { x: 0, y: 0, zoom: 1 },
            browserCards: {},
            annotations: [],
            projects: [],
          },
        },
      ],
      "desk-active",
    );

    const workerLaunch = sleepLaunchFor("bg-worker");
    assert.ok(workerLaunch, "idle background worker should be eligible to sleep");
    assert.equal(workerLaunch.terminalId, "bg-worker");
    assert.equal(workerLaunch.cwd, "/tmp/repo");
    assert.ok(Array.isArray(workerLaunch.args) && (workerLaunch.args as string[]).includes("sess-bg-1"));

    // Without liveSessionId, terminal with no saved session cannot sleep; with liveSessionId it can.
    assert.equal(sleepLaunchFor("bg-live-session"), null);
    const liveLaunch = sleepLaunchFor("bg-live-session", "sess-from-main");
    assert.ok(liveLaunch, "background worker with main's liveSessionId should sleep");
    assert.ok(Array.isArray(liveLaunch.args) && (liveLaunch.args as string[]).includes("sess-from-main"));

    // Any workdesk's manager must stay awake.
    assert.equal(sleepLaunchFor("bg-mgr"), null);

    // Turning sleep off disables it cleanly.
    usePreferencesStore.setState({ agentSleep: null });
    assert.equal(sleepLaunchFor("bg-worker"), null);
  } finally {
    usePreferencesStore.setState({ agentSleep: prevPrefs });
    useCanvasRegistryStore.getState().hydrate(prevCanvases, prevActive);
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
  }
});
