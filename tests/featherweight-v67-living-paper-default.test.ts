import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  DEFAULT_FEATHERWEIGHT_FLAGS,
  FEATHERWEIGHT_FLAG_SPECS,
  resolveFeatherweightFlags,
  resolveFeatherweightFlagsWithSources,
  serializeFeatherweightFlagConfig,
} from "../shared/featherweight-flags";
import {
  FEATHERWEIGHT_FLAGS_FILENAME,
  readFeatherweightFlagsFromDisk,
} from "../electron/startup-phases";
import {
  artifactSurfaceId,
  browserSurfaceId,
  hydrateLivingPaperFlag,
  registerSurfaceRuntimeHandle,
  useSurfaceLeaseStore,
} from "../src/surfaces/surfaceLeaseStore";
import {
  ensureLivingPaperGovernor,
  isLivingPaperGovernorRunning,
  stopLivingPaperGovernor,
} from "../src/surfaces/surfaceLifecycleDriver";
import { fetchLivingPaperFlag } from "../src/surfaces/paperBridge";
import { registerPage, setPageWanted, useLivePagesStore } from "../src/artifacts/livePages";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

// Capture the initial store state right at module load BEFORE any test resets it.
const INITIAL_LIVING_PAPER_ENABLED = useSurfaceLeaseStore.getState().livingPaperEnabled;

test("v0.67 Living Paper default: resolveFeatherweightFlags defaults livingPaper=true and all other 4 flags false", () => {
  assert.equal(DEFAULT_FEATHERWEIGHT_FLAGS.livingPaper, true);
  assert.equal(FEATHERWEIGHT_FLAG_SPECS.livingPaper.defaultValue, true);

  for (const key of ["pipeChats", "daemonUserTerminals", "compressedTranscripts", "sharedArtifactProcess"] as const) {
    assert.equal(DEFAULT_FEATHERWEIGHT_FLAGS[key], false, `${key} must remain default-off`);
    assert.equal(FEATHERWEIGHT_FLAG_SPECS[key].defaultValue, false, `${key} spec must remain default-off`);
  }

  const snap = resolveFeatherweightFlagsWithSources();
  assert.deepEqual(snap.flags, {
    pipeChats: false,
    daemonUserTerminals: false,
    livingPaper: true,
    compressedTranscripts: false,
    sharedArtifactProcess: false,
  });
  assert.deepEqual(snap.sources, {
    pipeChats: "default",
    daemonUserTerminals: "default",
    livingPaper: "default",
    compressedTranscripts: "default",
    sharedArtifactProcess: "default",
  });
  assert.deepEqual(resolveFeatherweightFlags(), snap.flags);
});

test("v0.67 Living Paper rollback: FEYNEST_FW_LIVING_PAPER=0/false and persisted config { livingPaper: false } with env > config precedence", () => {
  for (const falsy of ["0", "false", "FALSE", "no", "off"]) {
    const envRollback = resolveFeatherweightFlagsWithSources({
      env: { FEYNEST_FW_LIVING_PAPER: falsy },
    });
    assert.equal(envRollback.flags.livingPaper, false, `env=${falsy} must disable livingPaper`);
    assert.equal(envRollback.sources.livingPaper, "env");
  }

  const configRollback = resolveFeatherweightFlagsWithSources({
    config: serializeFeatherweightFlagConfig({ livingPaper: false }),
    env: {},
  });
  assert.equal(configRollback.flags.livingPaper, false);
  assert.equal(configRollback.sources.livingPaper, "config");

  // Env overrides config in both directions.
  const envOverridesConfigFalse = resolveFeatherweightFlagsWithSources({
    config: { livingPaper: false },
    env: { FEYNEST_FW_LIVING_PAPER: "1" },
  });
  assert.equal(envOverridesConfigFalse.flags.livingPaper, true);
  assert.equal(envOverridesConfigFalse.sources.livingPaper, "env");

  const envOverridesConfigTrue = resolveFeatherweightFlagsWithSources({
    config: { livingPaper: true },
    env: { FEYNEST_FW_LIVING_PAPER: "false" },
  });
  assert.equal(envOverridesConfigTrue.flags.livingPaper, false);
  assert.equal(envOverridesConfigTrue.sources.livingPaper, "env");

  // Disk flag reader honors missing file -> default true, config rollback -> false, env override -> true.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-fw-v67-"));
  try {
    const missing = readFeatherweightFlagsFromDisk({ feynestDir: tmpDir, env: {} });
    assert.equal(missing.flags.livingPaper, true);
    assert.equal(missing.sources.livingPaper, "default");

    fs.writeFileSync(
      path.join(tmpDir, FEATHERWEIGHT_FLAGS_FILENAME),
      serializeFeatherweightFlagConfig({ livingPaper: false }),
      "utf8",
    );
    const fromDisk = readFeatherweightFlagsFromDisk({ feynestDir: tmpDir, env: {} });
    assert.equal(fromDisk.flags.livingPaper, false);
    assert.equal(fromDisk.sources.livingPaper, "config");

    const fromEnv = readFeatherweightFlagsFromDisk({
      feynestDir: tmpDir,
      env: { FEYNEST_FW_LIVING_PAPER: "1" },
    });
    assert.equal(fromEnv.flags.livingPaper, true);
    assert.equal(fromEnv.sources.livingPaper, "env");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("v0.67 useSurfaceLeaseStore initializes default-on with 3 live + 1 frozen shared budget and rolls back cleanly to legacy no-op broker", () => {
  assert.equal(
    INITIAL_LIVING_PAPER_ENABLED,
    true,
    "useSurfaceLeaseStore must start with livingPaperEnabled=true out of the box",
  );

  // Exercise the default initial broker (before any resetForTests) with 4 browsers + 6 artifacts = 10 surfaces.
  const unsubs: Array<() => void> = [];
  const ids: string[] = [];
  let t = 1_000_000;
  try {
    for (let i = 0; i < 4; i += 1) {
      const id = browserSurfaceId(`v67-b-${i}`);
      ids.push(id);
      unsubs.push(
        useSurfaceLeaseStore.getState().registerSurface({
          surfaceId: id,
          kind: "browser",
          workdeskId: "wd-v67",
          initialState: "live",
          now: (t += 100),
        }),
      );
    }
    for (let i = 0; i < 6; i += 1) {
      const id = artifactSurfaceId(`v67-a-${i}`);
      ids.push(id);
      unsubs.push(
        useSurfaceLeaseStore.getState().registerSurface({
          surfaceId: id,
          kind: "artifact",
          workdeskId: "wd-v67",
          initialState: "live",
          now: (t += 100),
        }),
      );
    }

    const states = ids.map((id) => useSurfaceLeaseStore.getState().surfaces[id]?.state);
    const liveCount = states.filter((s) => s === "live").length;
    const frozenCount = states.filter((s) => s === "frozen").length;
    const paperCount = states.filter((s) => s === "paper").length;

    assert.equal(liveCount, 3, "default Wave 2 Living Paper broker caps active live surfaces at 3");
    assert.equal(frozenCount, 1, "default Wave 2 Living Paper broker keeps 1 warm frozen slot");
    assert.equal(paperCount, 6, "remaining 6 surfaces demote to paper (<= 4 total mounted webviews)");
    assert.ok(liveCount + frozenCount <= 4);

    // Flip to false (rollback): restores legacy no-op broker immediately.
    useSurfaceLeaseStore.getState().setLivingPaperEnabled(false);
    assert.equal(useSurfaceLeaseStore.getState().livingPaperEnabled, false);
    for (const id of ids) {
      assert.equal(useSurfaceLeaseStore.getState().surfaces[id]?.state, "live");
      assert.equal(useSurfaceLeaseStore.getState().isSurfaceLeased(id), true);
      assert.equal(useSurfaceLeaseStore.getState().canAnimate(id), true);
      assert.equal(useSurfaceLeaseStore.getState().freezeSurface(id), false);
      assert.equal(useSurfaceLeaseStore.getState().demoteToPaper(id), false);
    }
  } finally {
    for (const u of unsubs) u();
    useSurfaceLeaseStore.getState().resetForTests({ wave2Defaults: true });
  }
});

test("v0.67 initial-mount governor + rollback unfreezes frozen surfaces, stops governor, and wakes legacy livePages", async () => {
  stopLivingPaperGovernor();
  useSurfaceLeaseStore.getState().resetForTests({ wave2Defaults: true });

  const prevWindow = (globalThis as Record<string, unknown>).window;
  const activeCalls: Array<{ tileId: string; webContentsId: number; state: string }> = [];
  let revealedCount = 0;

  (globalThis as Record<string, unknown>).window = {
    feynest: {
      featherweight: {
        getFlags: async () => ({
          flags: { ...DEFAULT_FEATHERWEIGHT_FLAGS, livingPaper: false },
          sources: {
            pipeChats: "default",
            daemonUserTerminals: "default",
            livingPaper: "env",
            compressedTranscripts: "default",
            sharedArtifactProcess: "default",
          },
        }),
      },
      surfaces: {
        setLifecycleState: async (args: { tileId: string; webContentsId: number; state: string }) => {
          activeCalls.push(args);
          return { ok: true, mode: "cdp" };
        },
      },
    },
  };

  const unsubs: Array<() => void> = [];
  const unregPages: Array<() => void> = [];
  let unregHandle: (() => void) | null = null;
  let t = 2_000_000;

  try {
    // 1. Store starts default-on: governor attaches immediately without waiting for hydration.
    assert.equal(useSurfaceLeaseStore.getState().livingPaperEnabled, true);
    ensureLivingPaperGovernor();
    assert.equal(isLivingPaperGovernorRunning(), true);

    // 2. Register 4 surfaces so the oldest transitions to frozen before rollback hydration resolves.
    const frozenId = browserSurfaceId("v67-rollback-frozen");
    unsubs.push(
      useSurfaceLeaseStore.getState().registerSurface({
        surfaceId: frozenId,
        kind: "browser",
        workdeskId: "wd-rb",
        initialState: "live",
        now: (t += 100),
      }),
    );
    unregHandle = registerSurfaceRuntimeHandle({
      surfaceId: frozenId,
      kind: "browser",
      workdeskId: "wd-rb",
      getWebContentsId: () => 404,
      revealSync: () => {
        revealedCount += 1;
      },
    });
    for (let i = 0; i < 3; i += 1) {
      unsubs.push(
        useSurfaceLeaseStore.getState().registerSurface({
          surfaceId: artifactSurfaceId(`v67-rb-art-${i}`),
          kind: "artifact",
          workdeskId: "wd-rb",
          initialState: "live",
          now: (t += 100),
        }),
      );
    }
    assert.equal(useSurfaceLeaseStore.getState().surfaces[frozenId]?.state, "frozen");

    // Register a wanted artifact in legacy livePages that starts non-live while broker is capped.
    unregPages.push(registerPage("v67-legacy-art", () => false));
    setPageWanted("v67-legacy-art", true);

    // 3. Concurrent hydrateLivingPaperFlag() calls resolve to false (env rollback) and clean everything up.
    const [r1, r2] = await Promise.all([hydrateLivingPaperFlag(), hydrateLivingPaperFlag()]);
    assert.equal(r1, false);
    assert.equal(r2, false);
    assert.equal(useSurfaceLeaseStore.getState().livingPaperEnabled, false);
    assert.equal(isLivingPaperGovernorRunning(), false, "governor must tear down cleanly on rollback");
    assert.ok(revealedCount >= 1, "frozen surface must be synchronously revealed on rollback");
    assert.ok(
      activeCalls.some((c) => c.tileId === frozenId && c.state === "active"),
      "frozen surface must notify main CDP active on rollback",
    );

    // Wait one livePages step tick so legacy livePages wakes the wanted artifact.
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(
      useLivePagesStore.getState().live["v67-legacy-art"],
      true,
      "legacy livePages must wake wanted artifacts after livingPaper flips true -> false",
    );

    // 4. fetchLivingPaperFlag falls back to default (true) when preload omits the field.
    ((globalThis as Record<string, unknown>).window as any).feynest.featherweight.getFlags = async () => ({
      flags: {},
      sources: {},
    });
    assert.equal(await fetchLivingPaperFlag(), true);
  } finally {
    stopLivingPaperGovernor();
    unregHandle?.();
    for (const u of unregPages) u();
    for (const u of unsubs) u();
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
    useSurfaceLeaseStore.getState().resetForTests({ wave2Defaults: true });
  }
});

test("v0.67 Onboarding modal GPU IOSurface polish preserves Quiet Surface v1.0 without oversized compositing layers", () => {
  const rawCss = fs.readFileSync(path.join(REPO_ROOT, "src/index.css"), "utf8");
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");
  const obBlockMatch = css.match(/\.tc-ob\s*\{[\s\S]*?\n\}/);
  assert.ok(obBlockMatch, ".tc-ob rule must exist in src/index.css");
  const obBlock = obBlockMatch[0];

  assert.equal(/isolation\s*:\s*isolate/.test(obBlock), false, ".tc-ob must not create an isolation compositing group");
  assert.equal(/120px/.test(obBlock), false, ".tc-ob must not allocate a 120px-blur shadow IOSurface");
  assert.equal(/\.tc-ob::before\b/.test(css), false, ".tc-ob::before masked pseudo-element must be folded into flat background");
  assert.equal(/\.tc-ob::after\b/.test(css), false, ".tc-ob::after full-size overlay pseudo-element must be folded into flat background");
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(obBlock), false, ".tc-ob must use semantic tokens only (zero #hex)");
  assert.ok(obBlock.includes("var(--surface-pane)"), ".tc-ob must stay opaque on --surface-pane");
  assert.ok(obBlock.includes("var(--shadow-elev-2)"), ".tc-ob must use canonical --shadow-elev-2 elevation");
});
