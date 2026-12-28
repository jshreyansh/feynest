import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import {
  SCHEMA_VERSION,
  VALID_MODES,
  SECTION_4_4_GATES,
  parseArgs,
  isForbiddenAppPath,
  median,
  summarizeSamples,
  parseFootprintOutput,
  parseVmmapFootprint,
  classifyProcess,
  aggregateProcessFootprints,
  createMockExpiredSession,
  patchMainBundleForMockAuth,
  evaluateGates,
  measureBundleWeight,
  formatSummaryTable,
} from "../eval/perf/weight-bench.mjs";

const BENCH_SCRIPT = path.resolve("eval/perf/weight-bench.mjs");

function makeTempDir(t: { after: (fn: () => void) => void }, prefix = "fw-t1-bench-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makePassingReport() {
  return {
    schema: SCHEMA_VERSION,
    timestamp: "2026-12-29T00:00:00.000Z",
    target: { kind: "checkout-production-build", gitCommit: "abc1234", version: "0.65.1" },
    host: { platform: "darwin", arch: "arm64", totalMemGb: 16, speedCheckMs: 420 },
    bundle: {
      steady: true,
      rendererEntryJsMb: 2.1,
      rendererEagerJsMb: 2.3,
      rendererCssKb: 410,
      mainEntryJsMb: 3.2,
      mainTotalJsMb: 4.5,
    },
    idle: {
      runs: 3,
      steadyRuns: 3,
      steady: true,
      median: { mainMb: 65, rendererMb: 70, gpuMb: 180, webviewsMb: 15, helpersMb: 10, totalMb: 340 },
    },
    heavy: {
      runs: 3,
      steadyRuns: 3,
      steady: true,
      median: { mainMb: 85, rendererMb: 110, gpuMb: 210, webviewsMb: 105, helpersMb: 15, totalMb: 525, agentCliMb: 90 },
    },
    startup: {
      steady: true,
      authStallMs: 2500,
      offlineAuthMockActive: true,
      signedOut: {
        runs: 3,
        steadyRuns: 3,
        steady: true,
        median: { firstPixelsMs: 520, usableWindowMs: 680 },
      },
      offlineSignedIn: {
        runs: 3,
        steadyRuns: 3,
        steady: true,
        median: { firstPixelsMs: 540, usableWindowMs: 700, authRequestsObserved: 1 },
      },
    },
    replay: {
      runs: 3,
      steadyRuns: 3,
      steady: true,
      median: {
        rendererGrowthMb: 95,
        rendererAfterMb: 210,
        mainAfterMb: 145,
        mainGrowthMb: 25,
        totalGrowthMb: 130,
        workdeskReturnMs: 110,
      },
    },
    disk: {
      steady: true,
      appBundleMb: 290,
      transcriptCompression: {
        source: "synthetic",
        fileCount: 3,
        rawMb: 1.5,
        gzipMb: 0.4,
        zstdMb: 0.35,
        zstdRatio: 4.29,
        roundTripExact: true,
      },
    },
  };
}

test("parseArgs parses defaults, comma-separated modes, flags, and rejects invalid inputs", () => {
  const defaults = parseArgs([]);
  assert.deepEqual(defaults.modes, VALID_MODES);
  assert.equal(defaults.runs, 3);
  assert.equal(defaults.wave, "final");
  assert.equal(defaults.authStallMs, 1500);
  assert.equal(defaults.allowUnsteady, false);

  const custom = parseArgs([
    "--mode", "bundle,idle,startup,heavy",
    "--runs=5",
    "--wave", "1",
    "--out", "eval/perf/baselines/test.json",
    "--gate", "eval/perf/baselines/wave0-main.json",
    "--auth-stall-ms", "1800",
    "--replay-rounds=8",
    "--allow-unsteady",
  ]);
  assert.deepEqual(custom.modes, ["bundle", "idle", "startup", "heavy"]);
  assert.equal(custom.runs, 5);
  assert.equal(custom.wave, "1");
  assert.equal(custom.authStallMs, 1800);
  assert.equal(custom.replayRounds, 8);
  assert.equal(custom.allowUnsteady, true);
  assert.ok(custom.out?.endsWith("eval/perf/baselines/test.json"));
  assert.ok(custom.gate?.endsWith("eval/perf/baselines/wave0-main.json"));

  assert.throws(() => parseArgs(["--mode", "bogus"]), /Unknown mode/);
  assert.throws(() => parseArgs(["--runs", "0"]), /Invalid --runs/);
  assert.throws(() => parseArgs(["--runs", "2.5"]), /Invalid --runs/);
  assert.throws(() => parseArgs(["--wave", "3"]), /Invalid --wave/);
  assert.throws(() => parseArgs(["--unknown-flag"]), /Unknown option/);
});

test("isForbiddenAppPath and parseArgs refuse /Applications/Feynest.app", () => {
  assert.equal(isForbiddenAppPath("/Applications/Feynest.app"), true);
  assert.equal(isForbiddenAppPath("/applications/feynest.app/Contents/MacOS/Feynest"), true);
  assert.equal(isForbiddenAppPath("/tmp/test-build/Feynest.app"), false);

  assert.throws(
    () => parseArgs(["--app", "/Applications/Feynest.app"]),
    /Refusing to touch installed app/,
  );
  const ok = parseArgs(["--app", "/tmp/isolated-build/Feynest.app"]);
  assert.equal(ok.app, path.resolve("/tmp/isolated-build/Feynest.app"));
});

test("median and summarizeSamples calculate accurate 3-run medians, bounds, and steadiness", () => {
  const raw = [520, 480, 503];
  assert.equal(median(raw), 503);
  assert.deepEqual(raw, [520, 480, 503], "median must not mutate input");
  assert.equal(median([10, 40, 20, 30]), 25);
  assert.equal(median([]), null);
  assert.equal(median([Number.NaN, 12.345]), 12.35);

  const summary = summarizeSamples(
    [
      { run: 1, steady: true, totalMb: 510, mainMb: 90 },
      { run: 2, steady: true, totalMb: 495, mainMb: 82 },
      { run: 3, steady: false, totalMb: 540, mainMb: 88 },
    ],
    ["totalMb", "mainMb"],
  );
  assert.equal(summary.runs, 3);
  assert.equal(summary.steadyRuns, 2);
  assert.equal(summary.steady, false);
  assert.equal(summary.median.totalMb, 510);
  assert.equal(summary.min.totalMb, 495);
  assert.equal(summary.max.totalMb, 540);
  assert.equal(summary.median.mainMb, 88);
});

test("macOS footprint/vmmap parsers and process aggregation separate agent CLIs from Feynest total", () => {
  assert.equal(Math.round((parseFootprintOutput("phys_footprint: 0\nFootprint: 512 KB\n") ?? 0) * 100) / 100, 0.5);
  assert.equal(parseFootprintOutput("Footprint: 128.5 MB"), 128.5);
  assert.equal(parseFootprintOutput("Footprint: 1.5 GB"), 1536);
  assert.equal(parseFootprintOutput("no match here"), null);

  assert.equal(parseVmmapFootprint("Physical footprint:         245.5M"), 245.5);
  assert.equal(parseVmmapFootprint("Physical footprint:         1024K"), 1);
  assert.equal(parseVmmapFootprint("Physical footprint:         2G"), 2048);

  const procs = [
    { pid: 100, ppid: 1, command: "/path/Electron . --user-data-dir=/tmp/u", mb: 85, source: "footprint" },
    { pid: 101, ppid: 100, command: "/path/Electron Helper (GPU) --type=gpu-process", mb: 240, source: "footprint" },
    { pid: 102, ppid: 100, command: "/path/Electron Helper (Renderer) --type=renderer", mb: 110, source: "footprint" },
    { pid: 103, ppid: 100, command: "/path/Electron Helper (Renderer) --type=renderer", mb: 34, source: "footprint" },
    { pid: 104, ppid: 100, command: "/path/Electron Helper (Renderer) --type=renderer", mb: 32, source: "footprint" },
    { pid: 105, ppid: 100, command: "/path/Electron Helper --type=utility", mb: 14, source: "footprint" },
    { pid: 106, ppid: 100, command: "node /repo/eval/perf/fake-streaming-claude.mjs -p", mb: 75, source: "footprint" },
  ];
  assert.equal(classifyProcess(procs[0], 100, 102), "main");
  assert.equal(classifyProcess(procs[2], 100, 102), "renderer");
  assert.equal(classifyProcess(procs[3], 100, 102), "webviews");
  assert.equal(classifyProcess(procs[6], 100, 102), "agentCli");

  const agg = aggregateProcessFootprints(procs, 100);
  assert.equal(agg.mainMb, 85);
  assert.equal(agg.gpuMb, 240);
  assert.equal(agg.rendererMb, 110);
  assert.equal(agg.webviewsMb, 66);
  assert.equal(agg.helpersMb, 14);
  assert.equal(agg.totalMb, 515);
  assert.equal(agg.agentCliMb, 75);
  assert.equal(agg.processCount, 6);
});

test("mock offline auth helpers create an expired JWT and patch staged main bundles cleanly", () => {
  const session = createMockExpiredSession();
  const parts = session.access_token.split(".");
  assert.equal(parts.length, 3);
  const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  assert.ok(payload.exp < Math.floor(Date.now() / 1000), "mock JWT must be expired");
  assert.equal(typeof session.refresh_token, "string");

  const sample = `const Hi = !!process.env.VITE_DEV_SERVER_URL, wV = "", kV = "", Ld = B.join(Fe, "auth.json"), XI = B.join(vt.homedir(), ".feynest");`;
  const patched = patchMainBundleForMockAuth(sample, "http://127.0.0.1:41234", "mock-key");
  assert.equal(patched.patched, true);
  assert.ok(patched.source.includes(`wV = "http://127.0.0.1:41234"`));
  assert.ok(patched.source.includes(`kV = "mock-key"`));
  assert.ok(patched.source.includes(`Ld = B.join(Fe, "auth.json")`));

  const unchanged = patchMainBundleForMockAuth("console.log('unrelated');", "http://127.0.0.1:1");
  assert.equal(unchanged.patched, false);
});

test("measureBundleWeight reads dist/index.html eager chunks and dist-electron static imports", (t) => {
  const dir = makeTempDir(t);
  fs.mkdirSync(path.join(dir, "dist", "assets"), { recursive: true });
  fs.mkdirSync(path.join(dir, "dist-electron"), { recursive: true });

  fs.writeFileSync(
    path.join(dir, "dist", "index.html"),
    `<!doctype html><head>
      <script type="module" src="./assets/main-abc.js"></script>
      <link rel="modulepreload" href="./assets/shared-xyz.js">
      <link rel="stylesheet" href="./assets/main-abc.css">
    </head>`,
  );
  fs.writeFileSync(path.join(dir, "dist", "assets", "main-abc.js"), Buffer.alloc(2_400_000, "a"));
  fs.writeFileSync(path.join(dir, "dist", "assets", "shared-xyz.js"), Buffer.alloc(300_000, "b"));
  fs.writeFileSync(path.join(dir, "dist", "assets", "lazy-view.js"), Buffer.alloc(500_000, "c"));
  fs.writeFileSync(path.join(dir, "dist", "assets", "main-abc.css"), Buffer.alloc(400_000, "d"));

  fs.writeFileSync(path.join(dir, "dist-electron", "main.js"), `import "./main-core.js";\n`);
  fs.writeFileSync(path.join(dir, "dist-electron", "main-core.js"), Buffer.alloc(3_100_000, "e"));
  fs.writeFileSync(path.join(dir, "dist-electron", "lazy-worker.js"), Buffer.alloc(400_000, "f"));

  const result = measureBundleWeight(dir);
  assert.equal(result.rendererEntryJsBytes, 2_400_000);
  assert.equal(result.rendererEntryJsMb, 2.4);
  assert.equal(result.rendererEagerJsMb, 2.7);
  assert.equal(result.rendererTotalJsMb, 3.2);
  assert.equal(result.rendererCssKb, 400);
  assert.equal(result.mainEntryJsMb, 3.1);
  assert.equal(result.mainTotalJsMb, 3.5);
});

test("evaluateGates enforces Section 4.4 targets, wave tiers, baseline regressions, and steadiness", () => {
  assert.ok(SECTION_4_4_GATES.length >= 9);

  // 1. Fully passing report
  const passReport = makePassingReport();
  const passRes = evaluateGates(passReport, { baseline: passReport, wave: "final" });
  assert.equal(passRes.passed, true);
  assert.equal(passRes.exitCode, 0);
  assert.equal(passRes.summary.failedTarget, 0);
  assert.equal(passRes.summary.failedRegression, 0);

  // 2. Wave 1 vs Wave 2 heavy target (650 MB passes Wave 1 <= 700, fails Wave 2 <= 550)
  const wave1Report = makePassingReport();
  wave1Report.heavy.median.totalMb = 650;
  const w1 = evaluateGates(wave1Report, { wave: "1" });
  assert.equal(w1.passed, true);
  assert.equal(w1.exitCode, 0);
  const w2 = evaluateGates(wave1Report, { wave: "2" });
  assert.equal(w2.passed, false);
  assert.equal(w2.exitCode, 1);
  assert.equal(w2.checks.find((c) => c.id === "heavy_total_mb")?.status, "fail_target");

  // 3. Offline signed-in auth stall fails startup gate
  const authBlocked = makePassingReport();
  authBlocked.startup.offlineSignedIn.median.firstPixelsMs = 3100;
  const authRes = evaluateGates(authBlocked, { wave: "1" });
  assert.equal(authRes.passed, false);
  assert.equal(authRes.exitCode, 1);
  assert.equal(authRes.checks.find((c) => c.id === "startup_offline_signed_in_first_pixels_ms")?.status, "fail_target");

  // 4. Regression against baseline fails even while still under Section 4.4 target
  const regressed = makePassingReport();
  const base = makePassingReport();
  base.bundle.rendererEntryJsMb = 1.8;
  regressed.bundle.rendererEntryJsMb = 2.2; // still <= 2.5 target, but +22% regression vs 1.8 baseline
  const regRes = evaluateGates(regressed, { baseline: base, wave: "final" });
  assert.equal(regRes.passed, false);
  assert.equal(regRes.exitCode, 1);
  assert.equal(regRes.checks.find((c) => c.id === "bundle_renderer_entry_mb")?.status, "fail_regression");

  // 5. Unsteady run exits with code 2 unless allowUnsteady is set
  const unsteadyReport = makePassingReport();
  unsteadyReport.idle.steady = false;
  const unsteadyRes = evaluateGates(unsteadyReport, { wave: "final" });
  assert.equal(unsteadyRes.passed, false);
  assert.equal(unsteadyRes.unsteady, true);
  assert.equal(unsteadyRes.exitCode, 2);
  assert.equal(unsteadyRes.checks.find((c) => c.id === "idle_total_mb")?.status, "skip_unsteady");

  const allowedRes = evaluateGates(unsteadyReport, { wave: "final", allowUnsteady: true });
  assert.equal(allowedRes.passed, true);
  assert.equal(allowedRes.exitCode, 0);

  // 6. Transcript byte-for-byte failure
  const corrupt = makePassingReport();
  corrupt.disk.transcriptCompression.roundTripExact = false;
  const corruptRes = evaluateGates(corrupt, { wave: "final" });
  assert.equal(corruptRes.passed, false);
  assert.equal(corruptRes.exitCode, 1);
  assert.equal(corruptRes.checks.find((c) => c.id === "disk_transcript_roundtrip_ok")?.status, "fail_target");
});

test("evaluateGates fails closed on empty reports, missing required modes, and inactive offline auth mock", () => {
  // 1. Empty report must fail closed (never pass when 0 gates evaluated)
  const emptyRes = evaluateGates({});
  assert.equal(emptyRes.passed, false);
  assert.equal(emptyRes.exitCode, 1);
  assert.equal(emptyRes.reason, "no_gates_evaluated");
  assert.equal(emptyRes.summary.evaluated, 0);

  // 2. Missing required mode metrics fail closed with status "fail_missing"
  const partial = makePassingReport();
  delete (partial as Record<string, unknown>).heavy;
  const missingRes = evaluateGates(partial, {
    wave: "1",
    requiredModes: ["bundle", "idle", "heavy"],
  });
  assert.equal(missingRes.passed, false);
  assert.equal(missingRes.exitCode, 1);
  assert.equal(missingRes.summary.failedMissing, 1);
  assert.equal(missingRes.checks.find((c) => c.id === "heavy_total_mb")?.status, "fail_missing");

  // 3. Checkout builds without --app do not fail on optional disk.appBundleMb when disk mode is required
  const checkoutReport = makePassingReport();
  (checkoutReport.disk as Record<string, unknown>).appBundleMb = null;
  const checkoutRes = evaluateGates(checkoutReport, {
    wave: "final",
    requiredModes: VALID_MODES,
  });
  assert.equal(checkoutRes.passed, true);
  assert.equal(checkoutRes.exitCode, 0);
  assert.equal(checkoutRes.checks.find((c) => c.id === "disk_app_bundle_mb")?.status, "not_measured");

  // 4. Offline startup gate fails closed when offlineAuthMockActive !== true
  const mockInactive = makePassingReport();
  mockInactive.startup.offlineAuthMockActive = false;
  const inactiveRes = evaluateGates(mockInactive, { wave: "1" });
  assert.equal(inactiveRes.passed, false);
  assert.equal(inactiveRes.exitCode, 1);
  assert.equal(inactiveRes.summary.failedInvalid, 1);
  const inactiveCheck = inactiveRes.checks.find((c) => c.id === "startup_offline_signed_in_first_pixels_ms");
  assert.equal(inactiveCheck?.status, "fail_invalid_measurement");
  assert.match(inactiveCheck?.detail ?? "", /offlineAuthMockActive/);

  // 5. Offline startup gate fails closed when authRequestsObserved === 0
  const zeroHits = makePassingReport();
  zeroHits.startup.offlineSignedIn.median.authRequestsObserved = 0;
  const zeroHitsRes = evaluateGates(zeroHits, { wave: "1" });
  assert.equal(zeroHitsRes.passed, false);
  assert.equal(zeroHitsRes.exitCode, 1);
  assert.equal(zeroHitsRes.summary.failedInvalid, 1);
  const zeroHitsCheck = zeroHitsRes.checks.find((c) => c.id === "startup_offline_signed_in_first_pixels_ms");
  assert.equal(zeroHitsCheck?.status, "fail_invalid_measurement");
  assert.match(zeroHitsCheck?.detail ?? "", /0 requests/);

  // 6. Offline startup gate passes when mock is active, authRequestsObserved >= 1, and latency <= target
  const validOffline = makePassingReport();
  validOffline.startup.offlineAuthMockActive = true;
  validOffline.startup.offlineSignedIn.median.authRequestsObserved = 2;
  validOffline.startup.offlineSignedIn.median.firstPixelsMs = 580;
  const validRes = evaluateGates(validOffline, { wave: "1", requiredModes: VALID_MODES });
  assert.equal(validRes.passed, true);
  assert.equal(validRes.exitCode, 0);
  assert.equal(validRes.checks.find((c) => c.id === "startup_offline_signed_in_first_pixels_ms")?.status, "pass");
});

test("CLI --input --gate exits with 0 on pass, 1 on failure/empty, 2 on unsteady and renders summary table", (t) => {
  // Syntax verification
  execFileSync(process.execPath, ["--check", BENCH_SCRIPT], { stdio: "pipe" });

  const dir = makeTempDir(t);
  const baseFile = path.join(dir, "baseline.json");
  const passFile = path.join(dir, "pass.json");
  const failFile = path.join(dir, "fail.json");
  const unsteadyFile = path.join(dir, "unsteady.json");
  const emptyFile = path.join(dir, "empty.json");

  const passReport = makePassingReport();
  const failReport = makePassingReport();
  failReport.idle.median.totalMb = 505;
  const unsteadyReport = makePassingReport();
  unsteadyReport.startup.signedOut.steady = false;

  fs.writeFileSync(baseFile, JSON.stringify(passReport, null, 2));
  fs.writeFileSync(passFile, JSON.stringify(passReport, null, 2));
  fs.writeFileSync(failFile, JSON.stringify(failReport, null, 2));
  fs.writeFileSync(unsteadyFile, JSON.stringify(unsteadyReport, null, 2));
  fs.writeFileSync(emptyFile, "{}\n");

  const table = formatSummaryTable(passReport, evaluateGates(passReport, { baseline: passReport }));
  assert.ok(table.includes("Featherweight Feynest Weight Benchmark Summary"));
  assert.ok(table.includes("PASS"));

  const runPass = spawnSync(process.execPath, [BENCH_SCRIPT, "--input", passFile, "--gate", baseFile], { encoding: "utf8" });
  assert.equal(runPass.status, 0, runPass.stderr);
  assert.ok(runPass.stdout.includes("PASS"));

  const runFail = spawnSync(process.execPath, [BENCH_SCRIPT, "--input", failFile, "--gate", baseFile], { encoding: "utf8" });
  assert.equal(runFail.status, 1);
  assert.ok(runFail.stdout.includes("FAIL(target)"));

  const runEmpty = spawnSync(process.execPath, [BENCH_SCRIPT, "--input", emptyFile, "--gate", baseFile], { encoding: "utf8" });
  assert.equal(runEmpty.status, 1);
  assert.ok(runEmpty.stdout.includes("FAIL(missing)"));

  const runEmptyAllowMissing = spawnSync(
    process.execPath,
    [BENCH_SCRIPT, "--input", emptyFile, "--gate", baseFile, "--allow-missing"],
    { encoding: "utf8" },
  );
  assert.equal(runEmptyAllowMissing.status, 1);
  assert.ok(runEmptyAllowMissing.stdout.includes("FAIL(no_gates)"));

  const runUnsteady = spawnSync(process.execPath, [BENCH_SCRIPT, "--input", unsteadyFile, "--gate", baseFile], { encoding: "utf8" });
  assert.equal(runUnsteady.status, 2);
  assert.ok(runUnsteady.stdout.includes("SKIP(unsteady)"));
});
