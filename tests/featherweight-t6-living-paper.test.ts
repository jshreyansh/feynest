import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildPaperUrl,
  computePaperDimensions,
  encodePaperNativeImage,
  handlePaperProtocolRequest,
  PAPER_MAX_DECODED_RGBA_BYTES,
  PAPER_MAX_ENTRIES,
  PAPER_MAX_HEIGHT,
  PAPER_MAX_WIDTH,
  PaperSnapshotStore,
  parsePaperUrl,
  type NativeImageFactory,
  type NativeImageLike,
} from "../electron/paper-protocol";
import {
  DebuggerHubError,
  GuestDebuggerHub,
  type DebuggableWebContents,
} from "../electron/guest-debugger-hub";
import {
  AUDIO_GUARD_GRACE_MS,
  evaluateCaptureGuard,
  evaluateEvictionGuard,
  FORM_DIRTY_FREEZE_GRACE_MS,
  registerSurfaceLifecycleIpc,
  SurfaceLifecycleController,
  type LifecycleWebContents,
} from "../electron/surface-lifecycle";
import {
  artifactSurfaceId,
  browserSurfaceId,
  LIVING_PAPER_MAX_LIVE_PAGES,
  LivingPaperLeaseBroker,
  useSurfaceLeaseStore,
} from "../src/surfaces/surfaceLeaseStore";
import { createHoverWakeController } from "../src/surfaces/hoverWake";
import {
  BROWSER_SOFT_LIVE_LIMIT,
  selectDiscardCandidates,
  useBrowserDiscardStore,
} from "../src/stores/browserDiscardStore";
import { ARTIFACT_SOFT_LIVE_LIMIT, pagesToUnload, type LivePage } from "../src/artifacts/livePages";
import type { BrowserCardData } from "../src/stores/browserCardStore";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function makeFakeNativeImage(width: number, height: number, alpha = 255): NativeImageLike {
  const create = (w: number, h: number): NativeImageLike => ({
    isEmpty: () => w <= 0 || h <= 0,
    getSize: () => ({ width: w, height: h }),
    resize: (opts) => create(opts.width ?? w, opts.height ?? h),
    toBitmap: () => {
      const buf = Buffer.alloc(w * h * 4);
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = 40;
        buf[i + 1] = 80;
        buf[i + 2] = 120;
        buf[i + 3] = alpha;
      }
      return buf;
    },
    toJPEG: (q) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, q & 0xff, (w >> 8) & 0xff, w & 0xff, (h >> 8) & 0xff, h & 0xff, 0xff, 0xd9]),
  });
  return create(width, height);
}

const fakeImageFactory: NativeImageFactory = {
  createFromBitmap(buf, size) {
    return {
      isEmpty: () => buf.byteLength === 0,
      getSize: () => size,
      resize: () => {
        throw new Error("unexpected resize after flatten");
      },
      toBitmap: () => buf,
      toJPEG: (q) => {
        // Verify alpha channel was flattened to 255 on first pixel.
        assert.equal(buf[3], 255, "alpha must be flattened before JPEG encode");
        return Buffer.from([0xff, 0xd8, 0xff, 0xe0, q & 0xff, 0xff, 0xd9]);
      },
    };
  },
};

interface MockDebuggerWebContents extends LifecycleWebContents {
  attachCount: number;
  detachCount: number;
  captureCount: number;
  commands: Array<{ method: string; params?: Record<string, unknown> }>;
  backgroundThrottling: boolean | null;
  triggerDetach(): void;
  triggerDestroyed(): void;
}

function makeMockWebContents(
  id: number,
  opts: {
    type?: string;
    alreadyAttached?: boolean;
    devtoolsOpen?: boolean;
    audible?: boolean;
    beingCaptured?: boolean;
    rejectFreeze?: boolean;
    captureDelayMs?: number;
    onCaptureStart?: () => void;
    captureSize?: { width: number; height: number };
  } = {},
): MockDebuggerWebContents {
  let attached = Boolean(opts.alreadyAttached);
  let destroyed = false;
  const dbgListeners = new Map<string, Set<(...args: any[]) => void>>();
  const wcListeners = new Map<string, Set<(...args: any[]) => void>>();

  const wc: MockDebuggerWebContents = {
    id,
    attachCount: 0,
    detachCount: 0,
    captureCount: 0,
    commands: [],
    backgroundThrottling: null,
    getType: () => opts.type ?? "webview",
    isDestroyed: () => destroyed,
    isDevToolsOpened: () => Boolean(opts.devtoolsOpen),
    isCurrentlyAudible: () => Boolean(opts.audible),
    isBeingCaptured: () => Boolean(opts.beingCaptured),
    setBackgroundThrottling: (allowed: boolean) => {
      wc.backgroundThrottling = allowed;
    },
    capturePage: async () => {
      wc.captureCount++;
      opts.onCaptureStart?.();
      if (opts.captureDelayMs) {
        await new Promise((r) => setTimeout(r, opts.captureDelayMs));
      }
      const sz = opts.captureSize ?? { width: 2880, height: 1800 };
      return makeFakeNativeImage(sz.width, sz.height, 128);
    },
    debugger: {
      isAttached: () => attached,
      attach: () => {
        if (attached) throw new Error("Debugger is already attached");
        attached = true;
        wc.attachCount++;
      },
      detach: () => {
        if (!attached) return;
        attached = false;
        wc.detachCount++;
        for (const fn of [...(dbgListeners.get("detach") ?? [])]) fn();
      },
      sendCommand: async <T = unknown>(method: string, params?: Record<string, unknown>) => {
        wc.commands.push({ method, params });
        if (opts.rejectFreeze && method === "Page.setWebLifecycleState" && params?.state === "frozen") {
          throw new Error("Cannot freeze visible page");
        }
        return {} as T;
      },
      on: (ev, fn) => {
        const set = dbgListeners.get(ev) ?? new Set();
        set.add(fn);
        dbgListeners.set(ev, set);
      },
      removeListener: (ev, fn) => {
        dbgListeners.get(ev)?.delete(fn);
      },
    },
    once: (ev, fn) => {
      const set = wcListeners.get(ev) ?? new Set();
      set.add(fn);
      wcListeners.set(ev, set);
    },
    removeListener: (ev, fn) => {
      wcListeners.get(ev)?.delete(fn);
    },
    triggerDetach: () => {
      attached = false;
      for (const fn of [...(dbgListeners.get("detach") ?? [])]) fn();
    },
    triggerDestroyed: () => {
      destroyed = true;
      for (const fn of [...(wcListeners.get("destroyed") ?? [])]) fn();
    },
  };
  return wc;
}

// ── 1. feynest-paper:// Protocol & Bounded LRU Store ─────────────────────────

test("feynest-paper:// enforces <= 40 LRU eviction, disk cleanup, and workdesk cleanup", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fw-t6-paper-"));
  try {
    const store = new PaperSnapshotStore({ maxEntries: 50, storageDir: dir }); // clamped to PAPER_MAX_ENTRIES (40)
    assert.equal(store.maxEntries, PAPER_MAX_ENTRIES);

    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0xff, 0xd9]);
    for (let i = 1; i <= 40; i++) {
      store.put({ workdeskId: "wd-1", tileId: `browser:b${i}`, jpeg: jpg, width: 800, height: 600 });
    }
    assert.equal(store.stats().count, 40);

    // Touch b1 so it becomes MRU; b2 is now the oldest LRU entry.
    assert.ok(store.get("wd-1", "browser:b1"));

    // Insert 41st entry -> evicts b2 (NOT b1!).
    store.put({ workdeskId: "wd-1", tileId: "browser:b41", jpeg: jpg, width: 800, height: 600 });
    assert.equal(store.stats().count, 40);
    assert.ok(store.get("wd-1", "browser:b1"), "recently touched entry survives LRU eviction");
    assert.equal(store.get("wd-1", "browser:b2"), null, "oldest untouched entry evicted");

    // Put entries for wd-2 and clearWorkdesk("wd-1") -> cleans up wd-1 disk files without touching wd-2.
    const wd2Meta = store.put({ workdeskId: "wd-2", tileId: "artifact:a1", jpeg: jpg, width: 640, height: 480 });
    const removed = store.clearWorkdesk("wd-1");
    assert.equal(removed, 39);
    assert.equal(store.stats().count, 1);
    assert.ok(store.get("wd-2", "artifact:a1", wd2Meta.version));

    // Verify disk directory for wd-1 was removed and only 1 workdesk directory remains.
    const remainingDirs = fs.readdirSync(dir);
    assert.equal(remainingDirs.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("feynest-paper:// enforces <= 1280x960 / <= 4.9 MB decoded RGBA cap and alpha-flattens JPEG", () => {
  // 2880x1800 Retina capture downscales strictly within 1280x960 and <= 4,915,200 bytes.
  const dims = computePaperDimensions(2880, 1800);
  assert.ok(dims.width <= PAPER_MAX_WIDTH);
  assert.ok(dims.height <= PAPER_MAX_HEIGHT);
  assert.equal(dims.width, 1280);
  assert.equal(dims.height, 800);
  assert.ok(dims.decodedRgbaBytes <= PAPER_MAX_DECODED_RGBA_BYTES);

  // Tall 1000x3000 capture is height-clamped to 960.
  const tall = computePaperDimensions(1000, 3000);
  assert.ok(tall.height <= PAPER_MAX_HEIGHT);
  assert.ok(tall.width <= PAPER_MAX_WIDTH);
  assert.ok(tall.decodedRgbaBytes <= PAPER_MAX_DECODED_RGBA_BYTES);

  // Encode alpha-flattens and enforces JPEG quality 82.
  const encoded = encodePaperNativeImage(makeFakeNativeImage(2880, 1800, 120), fakeImageFactory);
  assert.ok(encoded);
  assert.equal(encoded.width, 1280);
  assert.equal(encoded.height, 800);
  assert.ok(encoded.decodedRgbaBytes <= PAPER_MAX_DECODED_RGBA_BYTES);

  // Store rejects direct put() exceeding 1280x960.
  const store = new PaperSnapshotStore();
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  assert.throws(() => store.put({ workdeskId: "wd1", tileId: "browser:b1", jpeg: jpg, width: 1281, height: 800 }));
  assert.throws(() => store.put({ workdeskId: "wd1", tileId: "browser:b1", jpeg: jpg, width: 800, height: 961 }));
});

test("feynest-paper:// serves binary JPEG with Cache-Control: no-store and strictly rejects invalid URLs / version mismatches", async () => {
  const store = new PaperSnapshotStore();
  const payload = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x42, 0xff, 0xd9]);
  const meta = store.put({ workdeskId: "wd-Main", tileId: "browser:card-1", jpeg: payload, width: 640, height: 480 });
  assert.equal(meta.url, buildPaperUrl("wd-Main", "browser:card-1", 1));

  // Valid request returns raw JPEG bytes + Cache-Control: no-store.
  const ok = await handlePaperProtocolRequest({ url: meta.url }, store);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "image/jpeg");
  assert.equal(ok.headers.get("cache-control"), "no-store");
  assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()), payload);

  // Wrong version returns 404 (strict version match).
  const stale = await handlePaperProtocolRequest({ url: buildPaperUrl("wd-Main", "browser:card-1", 2) }, store);
  assert.equal(stale.status, 404);
  assert.equal(stale.headers.get("cache-control"), "no-store");

  // Non-GET/HEAD method returns 405.
  const post = await handlePaperProtocolRequest({ url: meta.url, method: "POST" }, store);
  assert.equal(post.status, 405);

  // Invalid / traversal / malformed URLs rejected with 400.
  const badUrls = [
    "feynest-paper://paper/wd-Main/../secret?v=1",
    "feynest-paper://paper/wd-Main/%2e%2e?v=1",
    "feynest-paper://paper/wd-Main/tile%2fescape?v=1",
    "feynest-paper://paper/wd-Main/tile%5cescape?v=1",
    "feynest-paper://paper/wd-Main/browser:card-1", // missing v
    "feynest-paper://paper/wd-Main/browser:card-1?v=0", // non-positive v
    "feynest-paper://paper/wd-Main/browser:card-1?v=-1",
    "feynest-paper://paper/wd-Main/browser:card-1?v=1&extra=2",
    "feynest-paper://otherhost/wd-Main/browser:card-1?v=1",
    "feynest-paper://paper/wd-Main/bad..tile?v=1",
    "https://example.com/paper.jpg",
  ];
  for (const url of badUrls) {
    assert.equal(parsePaperUrl(url), null, `parsePaperUrl must reject ${url}`);
    const res = await handlePaperProtocolRequest({ url }, store);
    assert.equal(res.status, 400, `handler must return 400 for ${url}`);
  }
});

// ── 2. Ref-Counted GuestDebuggerHub ──────────────────────────────────────────

test("GuestDebuggerHub shares one attachment across consumers and detaches only on last release or destroy", async () => {
  const hub = new GuestDebuggerHub();
  const wc = makeMockWebContents(101);

  const driverLease = hub.acquire(wc, "driver");
  const lifecycleLease = hub.acquire(wc, "lifecycle");
  const captureLease = hub.acquire(wc, "capture");

  assert.equal(wc.attachCount, 1, "debugger.attach called exactly once across 3 consumers");
  assert.equal(hub.getRefCount(101), 3);
  assert.deepEqual(hub.getConsumers(101).sort(), ["capture", "driver", "lifecycle"]);

  await lifecycleLease.sendCommand("Page.setWebLifecycleState", { state: "frozen" });
  assert.equal(wc.commands.length, 1);

  // Releasing 2 of 3 consumers keeps debugger attached (never breaks active driver).
  lifecycleLease.release();
  lifecycleLease.release(); // idempotent!
  captureLease.release();
  assert.equal(hub.getRefCount(101), 1);
  assert.equal(wc.debugger.isAttached(), true);
  assert.equal(wc.detachCount, 0);

  // Released lease rejects further CDP commands.
  await assert.rejects(() => lifecycleLease.sendCommand("Page.enable"), DebuggerHubError);

  // Final release detaches cleanly.
  driverLease.release();
  assert.equal(hub.getRefCount(101), 0);
  assert.equal(wc.debugger.isAttached(), false);
  assert.equal(wc.detachCount, 1);

  // Pre-existing external attachment: hub adopts it without calling attach() or detaching on release.
  const extWc = makeMockWebContents(102, { alreadyAttached: true });
  const extLease = hub.acquire(extWc, "lifecycle");
  assert.equal(extWc.attachCount, 0);
  extLease.release();
  assert.equal(extWc.debugger.isAttached(), true, "must not detach pre-existing external attachment");
  assert.equal(extWc.detachCount, 0);

  // Destroyed event invalidates outstanding leases cleanly with zero detach crash.
  const dyingWc = makeMockWebContents(103);
  const lease = hub.acquire(dyingWc, "driver");
  dyingWc.triggerDestroyed();
  assert.equal(lease.active, false);
  assert.equal(hub.getRefCount(103), 0);
  lease.release(); // safe no-op after destroy

  // DevTools-open guard.
  const dtWc = makeMockWebContents(104, { devtoolsOpen: true });
  assert.throws(
    () => hub.acquire(dtWc, "lifecycle", { refuseIfDevToolsOpen: true }),
    (err: unknown) => err instanceof DebuggerHubError && err.code === "devtools_open",
  );
});

// ── 3. Capture Guard Matrix & SurfaceLifecycleController ─────────────────────

test("Capture guard matrix refuses capture on secretLocks, auth, audio/media, downloads, dialogs, form input, and agent leases", async () => {
  const guardedScenarios: Array<{
    name: string;
    signals: Parameters<typeof evaluateCaptureGuard>[0];
    expectedReason: string;
    expectedPlaceholder: "redacted" | "live-busy";
  }> = [
    { name: "secretLocks", signals: { secretLocked: true }, expectedReason: "secret_lock", expectedPlaceholder: "redacted" },
    { name: "auth flow", signals: { authOrLoginInProgress: true }, expectedReason: "auth_in_progress", expectedPlaceholder: "redacted" },
    { name: "audible audio", signals: { audible: true }, expectedReason: "audio_playing", expectedPlaceholder: "live-busy" },
    { name: "playing media", signals: { mediaPlaying: true }, expectedReason: "media_playing", expectedPlaceholder: "live-busy" },
    { name: "WebRTC call", signals: { webrtcOrCapture: true }, expectedReason: "webrtc_active", expectedPlaceholder: "live-busy" },
    { name: "active download", signals: { activeDownload: true }, expectedReason: "active_download", expectedPlaceholder: "live-busy" },
    { name: "JS dialog open", signals: { dialogOpen: true }, expectedReason: "dialog_open", expectedPlaceholder: "live-busy" },
    { name: "active form input", signals: { activeFormInput: true }, expectedReason: "active_form_input", expectedPlaceholder: "live-busy" },
    { name: "active agent lease", signals: { agentActive: true }, expectedReason: "agent_lease_active", expectedPlaceholder: "live-busy" },
  ];

  for (const sc of guardedScenarios) {
    const decision = evaluateCaptureGuard(sc.signals);
    assert.equal(decision.allowed, false, `${sc.name} must refuse capture`);
    if (!decision.allowed) {
      assert.ok(decision.reasons.includes(sc.expectedReason as any));
      assert.equal(decision.placeholder, sc.expectedPlaceholder);
    }
  }
  assert.equal(evaluateCaptureGuard({}).allowed, true);

  // Eviction matrix: dirty form blocks discard permanently and delays freeze until grace expires.
  const dirtyEarly = evaluateEvictionGuard({ formDirty: true }, { idleMs: 60_000 });
  assert.equal(dirtyEarly.canDiscard, false);
  assert.equal(dirtyEarly.canFreeze, false);
  const dirtyLater = evaluateEvictionGuard({ formDirty: true }, { idleMs: FORM_DIRTY_FREEZE_GRACE_MS });
  assert.equal(dirtyLater.canDiscard, false);
  assert.equal(dirtyLater.canFreeze, true);

  // Muted video: never discard, blocks freeze on-screen, allows freeze off-screen.
  assert.equal(evaluateEvictionGuard({ mediaPlaying: true, onScreen: true }).canFreeze, false);
  assert.equal(evaluateEvictionGuard({ mediaPlaying: true, onScreen: true }).canDiscard, false);
  assert.equal(evaluateEvictionGuard({ mediaPlaying: true, onScreen: false }).canFreeze, true);
  assert.equal(evaluateEvictionGuard({ mediaPlaying: true, onScreen: false }).canDiscard, false);
});

test("SurfaceLifecycleController blocks secretLocks pre- and mid-capture, enforces audio grace tail, and handles CDP freeze fallback", async () => {
  let now = 10_000;
  let secretLocked = true;
  let flipSecretMidCapture = false;
  const store = new PaperSnapshotStore({ now: () => now });
  const hub = new GuestDebuggerHub();

  const wcNormal = makeMockWebContents(201, {
    onCaptureStart: () => {
      if (flipSecretMidCapture) secretLocked = true;
    },
  });
  const wcRejectFreeze = makeMockWebContents(202, { rejectFreeze: true });

  const controller = new SurfaceLifecycleController({
    paperStore: store,
    debuggerHub: hub,
    now: () => now,
    nativeImageFactory: fakeImageFactory,
    getWebContents: (id) => (id === 201 ? wcNormal : id === 202 ? wcRejectFreeze : null),
    guards: {
      isSecretLocked: () => secretLocked,
    },
  });

  // 1. Pre-capture secretLocks refuses without touching capturePage().
  const blocked = await controller.capturePaper({ workdeskId: "wd1", tileId: "browser:b1", webContentsId: 201 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);
  if (!blocked.ok && blocked.blocked) assert.equal(blocked.placeholder, "redacted");
  assert.equal(wcNormal.captureCount, 0, "capturePage must NEVER be called while secretLocks is active");
  assert.equal(store.stats().count, 0);

  // 2. Post-capture race: secretLocks flips ON during capturePage() -> frame discarded, never stored!
  secretLocked = false;
  flipSecretMidCapture = true;
  const raced = await controller.capturePaper({ workdeskId: "wd1", tileId: "browser:b1", webContentsId: 201 });
  assert.equal(raced.ok, false);
  assert.equal(raced.blocked, true);
  if (!raced.ok && raced.blocked) assert.equal(raced.placeholder, "redacted");
  assert.equal(store.stats().count, 0, "raced credential capture must NEVER be persisted");

  // 3. Clean capture stores bounded <= 1280x960 JPEG in PaperSnapshotStore.
  secretLocked = false;
  flipSecretMidCapture = false;
  const okCap = await controller.capturePaper({ workdeskId: "wd1", tileId: "browser:b1", webContentsId: 201 });
  assert.equal(okCap.ok, true);
  if (okCap.ok) {
    assert.ok(okCap.url.startsWith("feynest-paper://paper/wd1/browser:b1?v="));
    assert.ok(okCap.width <= PAPER_MAX_WIDTH);
    assert.ok(okCap.height <= PAPER_MAX_HEIGHT);
    assert.ok(okCap.decodedRgbaBytes <= PAPER_MAX_DECODED_RGBA_BYTES);
  }

  // 4. Audio grace tail (3s after audio stops) still blocks capture/freeze, then unblocks after 3s.
  controller.setAudible(201, true);
  controller.setAudible(201, false);
  now += AUDIO_GUARD_GRACE_MS - 1;
  assert.equal(controller.getGuardSignals("browser:b1", 201).audible, true);
  now += 2;
  assert.equal(controller.getGuardSignals("browser:b1", 201).audible, false);

  // 5. CDP freeze succeeds while sharing debugger with active "driver" (never detaches driver!).
  const driverLease = hub.acquire(wcNormal, "driver");
  const frozenRes = await controller.setLifecycleState({ tileId: "browser:b1", webContentsId: 201, state: "frozen" });
  assert.deepEqual(frozenRes, { ok: true, mode: "cdp-frozen" });
  assert.equal(wcNormal.backgroundThrottling, true);
  assert.equal(hub.getRefCount(201), 1, "driver lease remains intact after lifecycle freeze");
  assert.equal(wcNormal.debugger.isAttached(), true);
  driverLease.release();

  // 6. Electron 41 hidden-state fallback: CDP freeze rejection returns mode: "throttled-hidden".
  const fallbackRes = await controller.setLifecycleState({ tileId: "browser:b2", webContentsId: 202, state: "frozen" });
  assert.deepEqual(fallbackRes, { ok: true, mode: "throttled-hidden" });
  assert.equal(wcRejectFreeze.backgroundThrottling, true);
});

test("P1 regression: mid-capture secretLocks ABA (false -> true -> false) pulse discards snapshot via secretLockEpoch", async () => {
  let secretLocked = false;
  let externalEpoch = 0;
  const store = new PaperSnapshotStore();
  let controller!: SurfaceLifecycleController;

  // Case A: ABA pulse notified via controller.notifySecretLock() during capturePage().
  const wcA = makeMockWebContents(301, {
    captureDelayMs: 5,
    onCaptureStart: () => {
      // Simulate brief autofill pulse that starts AND finishes before capturePage() resolves.
      secretLocked = true;
      controller.notifySecretLock("browser:aba-a", 301);
      secretLocked = false;
    },
  });

  // Case B: ABA pulse tracked via external getSecretLockEpoch provider callback.
  const wcB = makeMockWebContents(302, {
    captureDelayMs: 5,
    onCaptureStart: () => {
      secretLocked = true;
      externalEpoch += 1;
      secretLocked = false;
    },
  });

  controller = new SurfaceLifecycleController({
    paperStore: store,
    nativeImageFactory: fakeImageFactory,
    getWebContents: (id) => (id === 301 ? wcA : id === 302 ? wcB : null),
    guards: {
      isSecretLocked: () => secretLocked,
      getSecretLockEpoch: (tileId) => (tileId === "browser:aba-b" ? externalEpoch : 0),
    },
  });

  const resA = await controller.capturePaper({ workdeskId: "wd1", tileId: "browser:aba-a", webContentsId: 301 });
  assert.equal(resA.ok, false);
  assert.equal(resA.blocked, true);
  if (!resA.ok && resA.blocked) {
    assert.deepEqual(resA.reasons, ["secret_lock"]);
    assert.equal(resA.placeholder, "redacted");
  }
  assert.equal(store.stats().count, 0, "ABA pulse via notifySecretLock must never persist snapshot");

  const resB = await controller.capturePaper({ workdeskId: "wd1", tileId: "browser:aba-b", webContentsId: 302 });
  assert.equal(resB.ok, false);
  assert.equal(resB.blocked, true);
  if (!resB.ok && resB.blocked) {
    assert.deepEqual(resB.reasons, ["secret_lock"]);
    assert.equal(resB.placeholder, "redacted");
  }
  assert.equal(store.stats().count, 0, "ABA pulse via getSecretLockEpoch provider must never persist snapshot");
});

test("P1 regression: IPC & controller reject self-targeting mainWindow and non-webview WebContents", async () => {
  const store = new PaperSnapshotStore();
  const mainWinWc = makeMockWebContents(999, { type: "window" });
  const guestWc = makeMockWebContents(401, { type: "webview" });
  const controller = new SurfaceLifecycleController({
    paperStore: store,
    nativeImageFactory: fakeImageFactory,
    getWebContents: (id) => (id === 999 ? mainWinWc : id === 401 ? guestWc : null),
  });

  // Controller directly rejects non-webview WebContents type ("window").
  const nonWebviewCapture = await controller.capturePaper({ workdeskId: "wd1", tileId: "browser:b1", webContentsId: 999 });
  assert.equal(nonWebviewCapture.ok, false);
  assert.equal(nonWebviewCapture.blocked, false);
  if (!nonWebviewCapture.ok && !nonWebviewCapture.blocked) {
    assert.equal(nonWebviewCapture.reason, "invalid_target");
  }
  assert.equal(mainWinWc.captureCount, 0);

  const nonWebviewFreeze = await controller.setLifecycleState({ tileId: "browser:b1", webContentsId: 999, state: "frozen" });
  assert.deepEqual(nonWebviewFreeze, { ok: false, mode: "blocked", reasons: ["invalid_target"] });
  assert.equal(mainWinWc.backgroundThrottling, null);

  // IPC rejects webContentsId === event.sender.id even if target were a webview id.
  const handlers = new Map<string, (event: any, ...args: any[]) => any>();
  registerSurfaceLifecycleIpc({
    ipcMain: {
      handle: (channel: string, fn: any) => handlers.set(channel, fn),
    } as any,
    controller,
    isAppSender: () => true,
  });

  const senderEvent = { sender: { id: 401 } };
  const selfCapture = await handlers.get("surface:capture-paper")!(senderEvent, {
    workdeskId: "wd1",
    tileId: "browser:b1",
    webContentsId: 401,
  });
  assert.equal(selfCapture.ok, false);
  assert.equal(selfCapture.reason, "invalid_target");
  assert.equal(guestWc.captureCount, 0, "IPC must refuse capturing event.sender.id");

  const selfFreeze = await handlers.get("surface:set-lifecycle-state")!(senderEvent, {
    tileId: "browser:b1",
    webContentsId: 401,
    state: "frozen",
  });
  assert.deepEqual(selfFreeze, { ok: false, mode: "blocked", reasons: ["self_target_forbidden"] });
  assert.equal(guestWc.backgroundThrottling, null, "IPC must refuse freezing event.sender.id");

  // Valid guest webview (different from sender) still succeeds cleanly.
  const validSenderEvent = { sender: { id: 999 } };
  const okCapture = await handlers.get("surface:capture-paper")!(validSenderEvent, {
    workdeskId: "wd1",
    tileId: "browser:b1",
    webContentsId: 401,
  });
  assert.equal(okCapture.ok, true);
});

test("P1 regression: 4 pinned canvas tiles + 2 projected Grid browsers never evict either projected browser", () => {
  let clock = 10_000;
  useSurfaceLeaseStore.getState().resetForTests({ enabled: true, now: () => clock });
  const store = useSurfaceLeaseStore.getState();

  const unsubs: Array<() => void> = [];
  // Register and pin 4 canvas tiles.
  for (let i = 1; i <= 4; i++) {
    clock += 100;
    const id = browserSurfaceId(`pin-${i}`);
    unsubs.push(store.registerSurface({ surfaceId: id, kind: "browser", workdeskId: "wd1", initialState: "live", now: clock }));
    useSurfaceLeaseStore.getState().setPinLive(id, true, clock);
  }

  // Register 2 Grid-projected browser tiles.
  const grid1 = browserSurfaceId("grid-proj-1");
  const grid2 = browserSurfaceId("grid-proj-2");
  clock += 100;
  unsubs.push(store.registerSurface({ surfaceId: grid1, kind: "browser", workdeskId: "wd1", initialState: "paper", now: clock }));
  useSurfaceLeaseStore.getState().setProjected(grid1, true, clock);
  clock += 100;
  unsubs.push(store.registerSurface({ surfaceId: grid2, kind: "browser", workdeskId: "wd1", initialState: "paper", now: clock }));
  useSurfaceLeaseStore.getState().setProjected(grid2, true, clock);

  assert.equal(useSurfaceLeaseStore.getState().surfaces[grid1]?.state, "live");
  assert.equal(useSurfaceLeaseStore.getState().surfaces[grid2]?.state, "live");

  // Wake two additional canvas tiles and run reconcile well past idle thresholds ->
  // all 4 pinned tiles AND both projected Grid browsers MUST stay live!
  const extra1 = artifactSurfaceId("extra-art-1");
  const extra2 = browserSurfaceId("extra-br-2");
  clock += 100;
  unsubs.push(store.registerSurface({ surfaceId: extra1, kind: "artifact", workdeskId: "wd1", initialState: "live", now: clock }));
  clock += 100;
  unsubs.push(store.registerSurface({ surfaceId: extra2, kind: "browser", workdeskId: "wd1", initialState: "live", now: clock }));

  clock += 10 * 60_000;
  useSurfaceLeaseStore.getState().reconcile(clock);

  // Explicit demoteToPaper / freezeSurface on projected Grid browsers must also be refused.
  assert.equal(useSurfaceLeaseStore.getState().demoteToPaper(grid1), false);
  assert.equal(useSurfaceLeaseStore.getState().freezeSurface(grid2), false);

  assert.equal(useSurfaceLeaseStore.getState().surfaces[grid1]?.state, "live", "projected Grid browser 1 must never be evicted");
  assert.equal(useSurfaceLeaseStore.getState().surfaces[grid2]?.state, "live", "projected Grid browser 2 must never be evicted");
  for (let i = 1; i <= 4; i++) {
    assert.equal(useSurfaceLeaseStore.getState().surfaces[browserSurfaceId(`pin-${i}`)]?.state, "pinned");
  }

  // Once unprojected, demotion becomes allowed again.
  useSurfaceLeaseStore.getState().setProjected(grid1, false, clock);
  useSurfaceLeaseStore.getState().releaseSurfaceLease(grid1, "focus", clock);
  assert.equal(useSurfaceLeaseStore.getState().demoteToPaper(grid1), true);
  assert.equal(useSurfaceLeaseStore.getState().surfaces[grid1]?.state, "paper");

  for (const u of unsubs) u();
  useSurfaceLeaseStore.getState().resetForTests({ enabled: false });
});

// ── 4. Unified 4-Page Pool, Pin-Live, Hover/Click Wake & Rollback ────────────

test("Unified 4-page live pool spans mixed browsers + artifacts, protects pinned/guarded tiles, and supports rollback", () => {
  let clock = 1_000;
  useSurfaceLeaseStore.getState().resetForTests({ enabled: true, now: () => clock });
  const store = useSurfaceLeaseStore.getState();

  // Register 4 browsers + 6 artifacts (= 10 tiles total).
  const unsubs: Array<() => void> = [];
  for (let i = 1; i <= 4; i++) {
    clock += 100;
    unsubs.push(
      store.registerSurface({
        surfaceId: browserSurfaceId(`b${i}`),
        kind: "browser",
        workdeskId: "wd1",
        initialState: "live",
        now: clock,
      }),
    );
  }
  for (let i = 1; i <= 6; i++) {
    clock += 100;
    unsubs.push(
      store.registerSurface({
        surfaceId: artifactSurfaceId(`a${i}`),
        kind: "artifact",
        workdeskId: "wd1",
        initialState: "live",
        now: clock,
      }),
    );
  }

  const all = Object.values(useSurfaceLeaseStore.getState().surfaces);
  const liveOrPinned = all.filter((r) => r.state === "live" || r.state === "pinned" || r.state === "waking");
  assert.equal(liveOrPinned.length, LIVING_PAPER_MAX_LIVE_PAGES, "unified pool caps mixed browsers+artifacts at 4");
  assert.equal(all.filter((r) => r.state === "paper").length, 6);

  // Pin an older browser tile -> stays pinned and protected across new wakes!
  clock += 100;
  useSurfaceLeaseStore.getState().setPinLive(browserSurfaceId("b1"), true, clock);
  assert.equal(useSurfaceLeaseStore.getState().surfaces[browserSurfaceId("b1")]?.state, "pinned");
  assert.equal(useSurfaceLeaseStore.getState().isSurfaceLeased(browserSurfaceId("b1")), true);
  assert.equal(useSurfaceLeaseStore.getState().canAnimate(browserSurfaceId("b1")), true);

  // Mark b2 audible (`media_playing`) -> protected from eviction.
  clock += 100;
  useSurfaceLeaseStore.getState().setGuardReason(browserSurfaceId("b2"), "media_playing", true, clock);

  // Wake several other tiles via hover/click -> pinned b1 & audible b2 MUST stay live!
  for (const id of [browserSurfaceId("b3"), browserSurfaceId("b4"), artifactSurfaceId("a1"), artifactSurfaceId("a2")]) {
    clock += 100;
    useSurfaceLeaseStore.getState().wakeSurface(id, "hover", { now: clock });
    useSurfaceLeaseStore.getState().markSurfaceLive(id, clock + 10);
  }
  assert.equal(useSurfaceLeaseStore.getState().surfaces[browserSurfaceId("b1")]?.state, "pinned");
  assert.equal(useSurfaceLeaseStore.getState().surfaces[browserSurfaceId("b2")]?.state, "live");

  // Unleased paper surfaces report leased=false and canAnimate=false (Wave 2 T8 hook).
  const paperTile = Object.values(useSurfaceLeaseStore.getState().surfaces).find((r) => r.state === "paper");
  assert.ok(paperTile);
  assert.equal(useSurfaceLeaseStore.getState().isSurfaceLeased(paperTile.surfaceId), false);
  assert.equal(useSurfaceLeaseStore.getState().canAnimate(paperTile.surfaceId), false);

  // Zero base64 data URLs retained in Living Paper store or browserDiscardStore!
  useSurfaceLeaseStore.getState().updateSnapshot(paperTile.surfaceId, {
    snapshotPath: "data:image/png;base64,AAAA",
  });
  assert.equal(useSurfaceLeaseStore.getState().surfaces[paperTile.surfaceId]?.snapshot.snapshotPath, null);

  useSurfaceLeaseStore.getState().updateSnapshot(paperTile.surfaceId, {
    snapshotPath: "feynest-paper://paper/wd1/browser:b3?v=1",
  });
  assert.equal(
    useSurfaceLeaseStore.getState().surfaces[paperTile.surfaceId]?.snapshot.snapshotPath,
    "feynest-paper://paper/wd1/browser:b3?v=1",
  );

  useBrowserDiscardStore.setState({ discarded: {}, lastActiveAt: {}, forcedAwake: {} });
  useBrowserDiscardStore.getState().discard("b3", "data:image/png;base64,LEAK", clock);
  assert.equal(useBrowserDiscardStore.getState().discarded["b3"]?.thumbnail, null, "base64 stripped under Living Paper");

  // Even when 4 tiles are pinned, an interactive unpinned tile can still wake.
  for (const id of [browserSurfaceId("b1"), browserSurfaceId("b2"), browserSurfaceId("b3"), browserSurfaceId("b4")]) {
    clock += 100;
    useSurfaceLeaseStore.getState().setPinLive(id, true, clock);
  }
  clock += 100;
  useSurfaceLeaseStore.getState().wakeSurface(artifactSurfaceId("a1"), "focus", { now: clock, immediateLive: true });
  assert.equal(useSurfaceLeaseStore.getState().surfaces[artifactSurfaceId("a1")]?.state, "live");
  for (const id of [browserSurfaceId("b1"), browserSurfaceId("b2"), browserSurfaceId("b3"), browserSurfaceId("b4")]) {
    assert.equal(useSurfaceLeaseStore.getState().surfaces[id]?.state, "pinned");
  }

  // Rollback: livingPaper=false restores legacy behavior (canAnimate=true, legacy caps 6 & 6).
  useSurfaceLeaseStore.getState().setLivingPaperEnabled(false);
  assert.equal(useSurfaceLeaseStore.getState().canAnimate(paperTile.surfaceId), true);
  assert.equal(useSurfaceLeaseStore.getState().isSurfaceLeased(paperTile.surfaceId), true);

  // Verify legacy browserDiscardStore & livePages caps are untouched when livingPaper=false.
  const cards = Array.from({ length: BROWSER_SOFT_LIVE_LIMIT }, (_, i) => ({
    id: `c${i}`,
    url: "https://example.test",
    title: `c${i}`,
    x: 0,
    y: 0,
    w: 800,
    h: 600,
    identityId: "default",
  })) as BrowserCardData[];
  assert.deepEqual(
    selectDiscardCandidates({
      cards,
      mountedIds: new Set(cards.map((c) => c.id)),
      visibleIds: new Set(),
      projectedIds: new Set(),
      audibleIds: new Set(),
      drivenIds: new Set(),
      discardedIds: new Set(),
      lastActiveAt: {},
      now: 10_000_000,
    }),
    [],
  );
  const legacyArtPages = new Map<string, LivePage>(
    Array.from({ length: ARTIFACT_SOFT_LIVE_LIMIT }, (_, i) => [
      `p${i}`,
      { live: true, wanted: false, seenAt: 0, used: false, audible: () => false },
    ]),
  );
  assert.deepEqual(pagesToUnload(legacyArtPages, 10_000_000), []);

  for (const u of unsubs) u();
  useSurfaceLeaseStore.getState().resetForTests({ enabled: false });
});

test("Hover-intent wake ignores fast fly-overs and canvas animations, wakes after 120 ms dwell", () => {
  let now = 1000;
  let wakes = 0;
  let canWake = true;
  let scheduledFn: (() => void) | null = null;
  let scheduledMs = 0;

  const ctrl = createHoverWakeController({
    dwellMs: 120,
    maxSpeedPxPerSec: 400,
    canWake: () => canWake,
    onWake: () => { wakes++; },
    now: () => now,
    setTimer: (fn, ms) => {
      scheduledFn = fn;
      scheduledMs = ms;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: () => {
      scheduledFn = null;
    },
  });

  // 1. Enter and leave before 120 ms -> zero wakes.
  ctrl.onPointerEnter(10, 10);
  assert.equal(scheduledMs, 120);
  ctrl.onPointerLeave();
  assert.equal(scheduledFn, null);
  assert.equal(wakes, 0);

  // 2. Fast fly-over (> 400 px/s) resets dwell timer.
  ctrl.onPointerEnter(0, 0);
  const firstTimer = scheduledFn;
  now += 50; // 100px in 0.05s = 2000 px/s
  ctrl.onPointerMove(100, 0);
  assert.notEqual(scheduledFn, firstTimer, "fast fly-over must reset timer");

  // 3. Animating canvas suppresses wake even if timer fires.
  canWake = false;
  scheduledFn?.();
  assert.equal(wakes, 0);

  // 4. Steady hover dwell >= 120 ms fires wake once.
  canWake = true;
  ctrl.onPointerEnter(50, 50);
  now += 20;
  ctrl.onPointerMove(51, 50); // 50 px/s (slow)
  scheduledFn?.();
  assert.equal(wakes, 1);
});

test("LivingPaperLeaseBroker reconcile respects freeze-first when preferFreezeBeforePaper is enabled", () => {
  let now = 100_000;
  const broker = new LivingPaperLeaseBroker({
    budgetOverrides: { maxLive: 2, maxFrozen: 1, idleFreezeMs: 1000, idlePaperMs: 5000 },
    preferFreezeBeforePaper: true,
    now: () => now,
  });

  broker.register({ surfaceId: "browser:b1", kind: "browser", workdeskId: "wd1", initialState: "live", now: 1000 });
  broker.register({ surfaceId: "artifact:a1", kind: "artifact", workdeskId: "wd1", initialState: "live", now: 2000 });
  // 3rd live tile evicts oldest (b1) to frozen first (not paper).
  broker.register({ surfaceId: "browser:b2", kind: "browser", workdeskId: "wd1", initialState: "live", now: 3000 });
  assert.equal(broker.getSurface("browser:b1")?.state, "frozen");

  // 4th live tile evicts a1 to frozen, pushing frozen over maxFrozen (1) -> b1 demotes to paper.
  broker.register({ surfaceId: "artifact:a2", kind: "artifact", workdeskId: "wd1", initialState: "live", now: 4000 });
  assert.equal(broker.getSurface("artifact:a1")?.state, "frozen");
  assert.equal(broker.getSurface("browser:b1")?.state, "paper");
});

test("Static renderer safety & Quiet Surface v1.0 checks on Living Paper files", () => {
  const rendererFiles = [
    "src/surfaces/paperBridge.ts",
    "src/surfaces/hoverWake.ts",
    "src/surfaces/surfaceLeaseStore.ts",
    "src/surfaces/SurfacePaperOverlay.tsx",
    "src/surfaces/surfaces.css",
    "src/workdesk/browserSnapshots.ts",
    "src/artifacts/artifactPartition.ts",
  ];

  for (const rel of rendererFiles) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    const stripped = rel.endsWith(".css") ? raw.replace(/\/\*[\s\S]*?\*\//g, "") : raw;
    // Never call sandbox-crashing NativeImage binary buffer encoders in renderer!
    assert.equal(/\.toJPEG\s*\(|\.toPNG\s*\(|\.toBitmap\s*\(/.test(stripped), false, `${rel} must never call NativeImage buffer encoders`);
    // Quiet Surface v1.0 compliance: zero hex colors, zero backdrop-filter, zero .tc-float.
    if (rel.startsWith("src/surfaces/")) {
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(stripped), false, `${rel} must not contain hardcoded hex colors`);
      assert.equal(/backdrop-filter|backdropFilter/.test(stripped), false, `${rel} must not use backdrop-filter`);
      assert.equal(/\btc-float\b/.test(stripped), false, `${rel} must not use .tc-float`);
    }
  }
});
