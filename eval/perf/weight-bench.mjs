#!/usr/bin/env node
/**
 * Featherweight Feynest Weight Benchmark & Gate Harness (Track T1 / Wave 0).
 *
 * Measures memory footprint, startup latency (including offline/signed-in auth
 * stall simulation), renderer/main bundle weight, accelerated replay growth,
 * and app/transcript disk weight in a completely isolated profile & mock
 * keychain. NEVER touches ~/.feynest, real user data, or /Applications/Feynest.app,
 * and preserves macOS feynest:// LaunchServices protocol registration.
 *
 * Usage:
 *   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN -u CLAUDECODE \
 *     node eval/perf/weight-bench.mjs \
 *       [--mode all|bundle|idle|startup|heavy|replay|disk] \
 *       [--app <path/to/Feynest.app>] \
 *       [--runs 3] \
 *       [--out eval/perf/baselines/wave0-main.json] \
 *       [--gate eval/perf/baselines/wave0-main.json] \
 *       [--wave 1|2|final]
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { wait, until, freePort } from "../../tests/browser-e2e/lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "../..");
const FAKE_CLAUDE = path.join(HERE, "fake-streaming-claude.mjs");
const STALL_PROBE = path.join(HERE, "stall-probe.mjs");
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

export const SCHEMA_VERSION = "feynest/weight-bench/v1";
export const VALID_MODES = ["bundle", "idle", "startup", "heavy", "replay", "disk"];
export const DEFAULT_STEADY_STALL_MS = 50;

/**
 * Target thresholds from docs/research/2026-12-29-featherweight-feynest-architecture.md (Section 4.4).
 */
export const SECTION_4_4_GATES = [
  {
    id: "idle_total_mb",
    mode: "idle",
    metricPath: "idle.median.totalMb",
    label: "Empty workdesk, total memory",
    unit: "MB",
    docNow: 503,
    wave1Target: 380,
    wave2Target: 380,
    finalTarget: 380,
    owner: "T5, T11",
    direction: "lower",
    regressionTolerancePct: 5,
    regressionFloor: 15,
    requiresSteady: true,
  },
  {
    id: "heavy_total_mb",
    mode: "heavy",
    metricPath: "heavy.median.totalMb",
    label: "3 chats + 10 local pages, total memory",
    unit: "MB",
    docNow: 799,
    wave1Target: 700,
    wave2Target: 550,
    finalTarget: 550,
    owner: "T6",
    direction: "lower",
    regressionTolerancePct: 5,
    regressionFloor: 20,
    requiresSteady: true,
  },
  {
    id: "replay_renderer_growth_mb",
    mode: "replay",
    metricPath: "replay.median.rendererGrowthMb",
    label: "Window growth in accelerated replay",
    unit: "MB",
    docNow: 600,
    wave1Target: 150,
    wave2Target: 150,
    finalTarget: 150,
    owner: "T7",
    direction: "lower",
    regressionTolerancePct: 10,
    regressionFloor: 20,
    requiresSteady: true,
  },
  {
    id: "replay_main_after_mb",
    mode: "replay",
    metricPath: "replay.median.mainAfterMb",
    label: "Main process after replay",
    unit: "MB",
    docNow: 430,
    wave1Target: 180,
    wave2Target: 180,
    finalTarget: 180,
    owner: "T11",
    direction: "lower",
    regressionTolerancePct: 5,
    regressionFloor: 15,
    requiresSteady: true,
  },
  {
    id: "replay_workdesk_return_ms",
    mode: "replay",
    metricPath: "replay.median.workdeskReturnMs",
    label: "Return to workdesk with 3 chats",
    unit: "ms",
    docNow: 290,
    wave1Target: 150,
    wave2Target: 150,
    finalTarget: 150,
    owner: "T7",
    direction: "lower",
    regressionTolerancePct: 10,
    regressionFloor: 20,
    requiresSteady: true,
  },
  {
    id: "startup_signed_out_first_pixels_ms",
    mode: "startup",
    metricPath: "startup.signedOut.median.firstPixelsMs",
    label: "Second start, first pixels (signed out)",
    unit: "ms",
    docNow: 1035,
    wave1Target: 700,
    wave2Target: 700,
    finalTarget: 700,
    owner: "T11, T0",
    direction: "lower",
    regressionTolerancePct: 10,
    regressionFloor: 50,
    requiresSteady: true,
  },
  {
    id: "startup_offline_signed_in_first_pixels_ms",
    mode: "startup",
    metricPath: "startup.offlineSignedIn.median.firstPixelsMs",
    label: "Second start, first pixels (signed in, offline)",
    unit: "ms",
    docNow: null,
    wave1Target: 700,
    wave2Target: 700,
    finalTarget: 700,
    owner: "T11, T0",
    direction: "lower",
    regressionTolerancePct: 10,
    regressionFloor: 50,
    requiresSteady: true,
  },
  {
    id: "bundle_renderer_entry_mb",
    mode: "bundle",
    metricPath: "bundle.rendererEntryJsMb",
    label: "Window code loaded at start",
    unit: "MB",
    docNow: 3.92,
    wave1Target: 2.5,
    wave2Target: 2.5,
    finalTarget: 2.5,
    owner: "T5",
    direction: "lower",
    regressionTolerancePct: 3,
    regressionFloor: 0.05,
    requiresSteady: false,
  },
  {
    id: "disk_app_bundle_mb",
    mode: "disk",
    metricPath: "disk.appBundleMb",
    label: "Packaged .app size",
    unit: "MB",
    docNow: 351,
    wave1Target: 305,
    wave2Target: 305,
    finalTarget: 305,
    owner: "T10",
    direction: "lower",
    regressionTolerancePct: 2,
    regressionFloor: 5,
    requiresSteady: false,
    optionalWithoutApp: true,
  },
  {
    id: "disk_transcript_roundtrip_ok",
    mode: "disk",
    metricPath: "disk.transcriptCompression.roundTripExact",
    label: "Transcript compression byte-for-byte restore",
    unit: "bool",
    docNow: true,
    wave1Target: true,
    wave2Target: true,
    finalTarget: true,
    owner: "T9",
    direction: "exact",
    requiresSteady: false,
  },
];

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit testing)
// ---------------------------------------------------------------------------

export function round(value, digits = 2) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function median(values) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const mid = nums.length >> 1;
  const raw = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return round(raw, 2);
}

export function summarizeSamples(samples, keys) {
  const list = Array.isArray(samples) ? samples : [];
  const steadyList = list.filter((s) => s && s.steady !== false);
  const med = {};
  const min = {};
  const max = {};
  for (const key of keys) {
    const vals = list.map((s) => s?.[key]).filter((v) => typeof v === "number" && Number.isFinite(v));
    med[key] = median(vals);
    min[key] = vals.length ? round(Math.min(...vals), 2) : null;
    max[key] = vals.length ? round(Math.max(...vals), 2) : null;
  }
  return {
    runs: list.length,
    steadyRuns: steadyList.length,
    steady: list.length > 0 && steadyList.length === list.length,
    median: med,
    min,
    max,
    samples: list,
  };
}

export function isForbiddenAppPath(appPath) {
  if (!appPath || typeof appPath !== "string") return false;
  const resolved = path.resolve(appPath).toLowerCase();
  const forbidden = "/applications/feynest.app";
  return resolved === forbidden || resolved.startsWith(`${forbidden}/`);
}

export function parseArgs(argv) {
  const opts = {
    modes: [...VALID_MODES],
    app: null,
    runs: 3,
    out: null,
    gate: null,
    input: null,
    wave: "final",
    authStallMs: 1500,
    replayRounds: 10,
    replayDurationMs: 0,
    transcriptSample: null,
    allowUnsteady: false,
    allowMissing: false,
    keepTemp: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return argv[i];
    };
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--mode" || arg.startsWith("--mode=")) {
      const raw = arg.includes("=") ? arg.slice("--mode=".length) : next();
      const parts = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (parts.length === 0) throw new Error("Empty --mode value");
      if (parts.includes("all")) {
        opts.modes = [...VALID_MODES];
      } else {
        for (const m of parts) {
          if (!VALID_MODES.includes(m)) {
            throw new Error(`Unknown mode "${m}". Valid modes: all, ${VALID_MODES.join(", ")}`);
          }
        }
        opts.modes = [...new Set(parts)];
      }
    } else if (arg === "--app" || arg.startsWith("--app=")) {
      const raw = arg.includes("=") ? arg.slice("--app=".length) : next();
      if (isForbiddenAppPath(raw)) {
        throw new Error(`Refusing to touch installed app ${raw}. Pass a separate build or omit --app to benchmark this checkout.`);
      }
      opts.app = path.resolve(raw);
    } else if (arg === "--runs" || arg.startsWith("--runs=")) {
      const raw = Number(arg.includes("=") ? arg.slice("--runs=".length) : next());
      if (!Number.isInteger(raw) || raw < 1 || raw > 25) {
        throw new Error(`Invalid --runs value "${raw}". Must be an integer between 1 and 25.`);
      }
      opts.runs = raw;
    } else if (arg === "--out" || arg.startsWith("--out=")) {
      opts.out = path.resolve(arg.includes("=") ? arg.slice("--out=".length) : next());
    } else if (arg === "--gate" || arg.startsWith("--gate=")) {
      opts.gate = path.resolve(arg.includes("=") ? arg.slice("--gate=".length) : next());
    } else if (arg === "--input" || arg.startsWith("--input=")) {
      opts.input = path.resolve(arg.includes("=") ? arg.slice("--input=".length) : next());
    } else if (arg === "--wave" || arg.startsWith("--wave=")) {
      const raw = (arg.includes("=") ? arg.slice("--wave=".length) : next()).toLowerCase();
      if (!["1", "2", "final"].includes(raw)) {
        throw new Error(`Invalid --wave "${raw}". Expected 1, 2, or final.`);
      }
      opts.wave = raw;
    } else if (arg === "--auth-stall-ms" || arg.startsWith("--auth-stall-ms=")) {
      const raw = Number(arg.includes("=") ? arg.slice("--auth-stall-ms=".length) : next());
      if (!Number.isFinite(raw) || raw < 100 || raw > 30_000) {
        throw new Error(`Invalid --auth-stall-ms "${raw}". Expected 100..30000.`);
      }
      opts.authStallMs = Math.round(raw);
    } else if (arg === "--replay-rounds" || arg.startsWith("--replay-rounds=")) {
      const raw = Number(arg.includes("=") ? arg.slice("--replay-rounds=".length) : next());
      if (!Number.isInteger(raw) || raw < 1 || raw > 500) {
        throw new Error(`Invalid --replay-rounds "${raw}". Expected integer 1..500.`);
      }
      opts.replayRounds = raw;
    } else if (arg === "--replay-duration-ms" || arg.startsWith("--replay-duration-ms=")) {
      const raw = Number(arg.includes("=") ? arg.slice("--replay-duration-ms=".length) : next());
      if (!Number.isFinite(raw) || raw < 0) {
        throw new Error(`Invalid --replay-duration-ms "${raw}".`);
      }
      opts.replayDurationMs = Math.round(raw);
    } else if (arg === "--transcript-sample" || arg.startsWith("--transcript-sample=")) {
      opts.transcriptSample = path.resolve(arg.includes("=") ? arg.slice("--transcript-sample=".length) : next());
    } else if (arg === "--allow-unsteady") {
      opts.allowUnsteady = true;
    } else if (arg === "--allow-missing") {
      opts.allowMissing = true;
    } else if (arg === "--keep-temp") {
      opts.keepTemp = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

export function parseFootprintOutput(output) {
  if (!output || typeof output !== "string") return null;
  const m = /Footprint:\s*([\d.]+)\s*(B|KB|MB|GB)/i.exec(output);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = m[2].toUpperCase();
  if (unit === "B") return n / (1024 * 1024);
  if (unit === "KB") return n / 1024;
  if (unit === "GB") return n * 1024;
  return n;
}

export function parseVmmapFootprint(output) {
  if (!output || typeof output !== "string") return null;
  const m = /Physical footprint:\s*([\d.]+)\s*([KMG])?/i.exec(output);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] ?? "M").toUpperCase();
  if (unit === "K") return n / 1024;
  if (unit === "G") return n * 1024;
  return n;
}

export function classifyProcess(proc, mainPid, mainWindowPid) {
  const cmd = String(proc?.command ?? "");
  if (proc?.pid === mainPid) return "main";
  if (/fake-streaming-claude|claude\b|codex\b|opencode\b/.test(cmd) && !/--type=/.test(cmd)) {
    return "agentCli";
  }
  if (/--type=gpu-process/.test(cmd)) return "gpu";
  if (/--type=renderer/.test(cmd)) {
    return proc?.pid === mainWindowPid ? "renderer" : "webviews";
  }
  if (/--type=utility|--type=zygote|--type=crashpad|memory-worker|feynest-worker-daemon|feynest-mcp/.test(cmd)) {
    return "helpers";
  }
  if (!/--type=/.test(cmd) && /Electron|Feynest/.test(cmd)) return "main";
  return "helpers";
}

export function aggregateProcessFootprints(procs, mainPid) {
  const renderers = procs
    .filter((p) => /--type=renderer/.test(String(p.command ?? "")))
    .sort((a, b) => (b.mb ?? b.rssMb ?? 0) - (a.mb ?? a.rssMb ?? 0));
  const mainWindowPid = renderers[0]?.pid ?? null;

  const buckets = {
    mainMb: 0,
    rendererMb: 0,
    gpuMb: 0,
    webviewsMb: 0,
    helpersMb: 0,
    agentCliMb: 0,
  };

  const detail = [];
  for (const proc of procs) {
    const mb = typeof proc.mb === "number" && Number.isFinite(proc.mb) ? proc.mb : (proc.rssMb ?? 0);
    const role = classifyProcess(proc, mainPid, mainWindowPid);
    const key = `${role}Mb`;
    buckets[key] = (buckets[key] ?? 0) + mb;
    detail.push({
      pid: proc.pid,
      ppid: proc.ppid,
      role,
      mb: round(mb, 2),
      source: proc.source ?? "unknown",
    });
  }

  const totalMb =
    buckets.mainMb +
    buckets.rendererMb +
    buckets.gpuMb +
    buckets.webviewsMb +
    buckets.helpersMb;

  return {
    mainMb: round(buckets.mainMb, 1),
    rendererMb: round(buckets.rendererMb, 1),
    gpuMb: round(buckets.gpuMb, 1),
    webviewsMb: round(buckets.webviewsMb, 1),
    helpersMb: round(buckets.helpersMb, 1),
    totalMb: round(totalMb, 1),
    agentCliMb: round(buckets.agentCliMb, 1),
    processCount: detail.filter((d) => d.role !== "agentCli").length,
    processes: detail,
  };
}

export function createMockExpiredSession() {
  const b64url = (obj) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
  const header = b64url({ alg: "HS256", typ: "JWT" });
  const payload = b64url({
    aud: "authenticated",
    exp: 1_000_000_000, // 2001-09-09 — guaranteed expired, forcing Supabase token refresh
    iat: 999_990_000,
    sub: "00000000-0000-4000-8000-000000000001",
    email: "bench@feynest.invalid",
    role: "authenticated",
    user_metadata: { user_name: "weight-bench" },
  });
  const sig = b64url({ bench: "sig" });
  return {
    access_token: `${header}.${payload}.${sig}`,
    refresh_token: "bench-mock-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: 1_000_000_000,
    user: {
      id: "00000000-0000-4000-8000-000000000001",
      email: "bench@feynest.invalid",
      user_metadata: { user_name: "weight-bench" },
    },
  };
}

/**
 * Patches ONLY a temporary staged copy of dist-electron/main-*.js so that
 * offline/signed-in startup tests hit a local stalling mock auth endpoint even
 * when the repo was built without VITE_SUPABASE_URL in .env.
 */
export function patchMainBundleForMockAuth(source, mockUrl, mockAnonKey = "bench-mock-anon-key") {
  const re = /(const\s+[$\w]+\s*=\s*!!process\.env\.VITE_DEV_SERVER_URL,\s*)([$\w]+)\s*=\s*"[^"]*"(,\s*)([$\w]+)\s*=\s*"[^"]*"(,\s*[$\w]+\s*=\s*[$\w]+\.join\([^)]*"auth\.json"\))/;
  if (!re.test(source)) {
    return { patched: false, source };
  }
  const patchedSource = source.replace(
    re,
    `$1$2 = ${JSON.stringify(mockUrl)}$3$4 = ${JSON.stringify(mockAnonKey)}$5`,
  );
  return { patched: true, source: patchedSource };
}

export function getByPath(obj, dotPath) {
  let cur = obj;
  for (const part of dotPath.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

export function gateTargetForWave(gate, wave = "final") {
  if (wave === "1") return gate.wave1Target;
  if (wave === "2") return gate.wave2Target;
  return gate.finalTarget;
}

export function evaluateGates(report, options = {}) {
  const {
    baseline = null,
    wave = "final",
    allowUnsteady = false,
    requiredModes = null,
  } = options;
  const requiredModeSet = Array.isArray(requiredModes) ? new Set(requiredModes) : null;
  const checks = [];
  let failedTarget = 0;
  let failedRegression = 0;
  let failedMissing = 0;
  let failedInvalid = 0;
  let skippedUnsteady = 0;
  let passedCount = 0;
  let notMeasured = 0;

  const isPackagedTarget =
    report?.target?.kind === "packaged-app" ||
    Boolean(report?.target?.appPath) ||
    Boolean(report?.disk?.appPath);

  for (const gate of SECTION_4_4_GATES) {
    const actual = getByPath(report, gate.metricPath);
    const baseVal = baseline ? getByPath(baseline, gate.metricPath) : undefined;
    const target = gateTargetForWave(gate, wave);
    const isRequired =
      requiredModeSet !== null &&
      requiredModeSet.has(gate.mode) &&
      (!gate.optionalWithoutApp || isPackagedTarget);

    if (actual === undefined || actual === null) {
      if (isRequired) {
        failedMissing += 1;
        checks.push({
          id: gate.id,
          mode: gate.mode,
          label: gate.label,
          owner: gate.owner,
          unit: gate.unit,
          actual: null,
          baseline: baseVal ?? null,
          target,
          deltaFromBaseline: null,
          meetsTarget: false,
          regressed: false,
          detail: `Required metric "${gate.metricPath}" missing for mode "${gate.mode}".`,
          status: "fail_missing",
        });
      } else {
        notMeasured += 1;
        checks.push({
          id: gate.id,
          mode: gate.mode,
          label: gate.label,
          owner: gate.owner,
          unit: gate.unit,
          actual: null,
          baseline: baseVal ?? null,
          target,
          deltaFromBaseline: null,
          meetsTarget: null,
          regressed: false,
          status: "not_measured",
        });
      }
      continue;
    }

    const modeSection = report?.[gate.mode];
    const isModeSteady =
      gate.mode === "startup"
        ? (gate.id.includes("offline")
          ? modeSection?.offlineSignedIn?.steady !== false
          : modeSection?.signedOut?.steady !== false)
        : modeSection?.steady !== false;

    if (gate.requiresSteady && !isModeSteady && !allowUnsteady) {
      skippedUnsteady += 1;
      checks.push({
        id: gate.id,
        mode: gate.mode,
        label: gate.label,
        owner: gate.owner,
        unit: gate.unit,
        actual,
        baseline: baseVal ?? null,
        target,
        deltaFromBaseline: typeof actual === "number" && typeof baseVal === "number" ? round(actual - baseVal, 2) : null,
        meetsTarget: null,
        regressed: false,
        status: "skip_unsteady",
      });
      continue;
    }

    if (gate.id === "startup_offline_signed_in_first_pixels_ms") {
      const mockActive = report?.startup?.offlineAuthMockActive === true;
      const authHits = report?.startup?.offlineSignedIn?.median?.authRequestsObserved;
      const hasAuthHits = typeof authHits === "number" && Number.isFinite(authHits) && authHits >= 1;
      if (!mockActive || !hasAuthHits) {
        failedInvalid += 1;
        const detail = !mockActive
          ? "Offline auth mock was not active (startup.offlineAuthMockActive !== true); startup latency cannot verify non-blocking auth."
          : `Offline auth mock observed ${authHits ?? 0} requests (expected >= 1); auth refresh path was not exercised.`;
        checks.push({
          id: gate.id,
          mode: gate.mode,
          label: gate.label,
          owner: gate.owner,
          unit: gate.unit,
          actual,
          baseline: baseVal ?? null,
          target,
          deltaFromBaseline: typeof actual === "number" && typeof baseVal === "number" ? round(actual - baseVal, 2) : null,
          meetsTarget: false,
          regressed: false,
          detail,
          status: "fail_invalid_measurement",
        });
        continue;
      }
    }

    let meetsTarget = true;
    let regressed = false;
    let deltaFromBaseline = null;

    if (gate.direction === "exact") {
      meetsTarget = actual === target;
      regressed = baseVal === true && actual !== true;
    } else {
      meetsTarget = actual <= target;
      if (typeof baseVal === "number" && Number.isFinite(baseVal)) {
        deltaFromBaseline = round(actual - baseVal, 2);
        const pctAllowance = Math.abs(baseVal) * ((gate.regressionTolerancePct ?? 5) / 100);
        const allowedMax = baseVal + Math.max(pctAllowance, gate.regressionFloor ?? 0);
        regressed = actual > allowedMax;
      }
    }

    let status = "pass";
    if (!meetsTarget) {
      status = "fail_target";
      failedTarget += 1;
    } else if (regressed) {
      status = "fail_regression";
      failedRegression += 1;
    } else {
      passedCount += 1;
    }

    checks.push({
      id: gate.id,
      mode: gate.mode,
      label: gate.label,
      owner: gate.owner,
      unit: gate.unit,
      actual,
      baseline: baseVal ?? null,
      target,
      deltaFromBaseline,
      meetsTarget,
      regressed,
      status,
    });
  }

  const evaluated = passedCount + failedTarget + failedRegression + failedInvalid;
  const unsteady = skippedUnsteady > 0;
  const noGatesEvaluated = evaluated === 0 && failedMissing === 0 && !unsteady;
  const hasFailures =
    failedTarget > 0 ||
    failedRegression > 0 ||
    failedMissing > 0 ||
    failedInvalid > 0 ||
    noGatesEvaluated;
  const exitCode = hasFailures ? 1 : unsteady ? 2 : 0;

  return {
    passed: exitCode === 0,
    unsteady,
    exitCode,
    wave,
    ...(noGatesEvaluated ? { reason: "no_gates_evaluated" } : {}),
    summary: {
      total: checks.length,
      evaluated,
      passed: passedCount,
      failedTarget,
      failedRegression,
      failedMissing,
      failedInvalid,
      skippedUnsteady,
      notMeasured,
    },
    checks,
  };
}

// ---------------------------------------------------------------------------
// Bundle measurement (pure filesystem, no Electron needed)
// ---------------------------------------------------------------------------

function resolveStaticJsImports(entryFile, baseDir, visited = new Set()) {
  const abs = path.resolve(entryFile);
  if (visited.has(abs) || !fs.existsSync(abs)) return visited;
  visited.add(abs);
  const src = fs.readFileSync(abs, "utf8");
  const importRe = /(?:^|\n)\s*import\s+(?:[^"']*?\s+from\s+)?["'](\.[^"']+\.(?:m?js|cjs))["']/g;
  let m;
  while ((m = importRe.exec(src)) !== null) {
    const target = path.resolve(path.dirname(abs), m[1]);
    if (target.startsWith(baseDir)) resolveStaticJsImports(target, baseDir, visited);
  }
  return visited;
}

export function measureBundleWeight(rootDir = ROOT) {
  const distDir = path.join(rootDir, "dist");
  const assetsDir = path.join(distDir, "assets");
  const indexHtmlPath = path.join(distDir, "index.html");
  const electronDir = path.join(rootDir, "dist-electron");

  if (!fs.existsSync(indexHtmlPath) || !fs.existsSync(electronDir)) {
    throw new Error(`Build artifacts missing in ${distDir} or ${electronDir}. Run "pnpm build" first.`);
  }

  const html = fs.readFileSync(indexHtmlPath, "utf8");
  const entryScripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  const modulePreloads = [...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)].map((m) => m[1]);
  const stylesheets = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map((m) => m[1]);

  const fileSize = (rel) => {
    const p = path.resolve(distDir, rel);
    return fs.existsSync(p) ? fs.statSync(p).size : 0;
  };

  const rendererEntryFiles = entryScripts.map((rel) => ({ file: rel, bytes: fileSize(rel) }));
  const rendererPreloadFiles = modulePreloads.map((rel) => ({ file: rel, bytes: fileSize(rel) }));
  const rendererCssFiles = stylesheets.map((rel) => ({ file: rel, bytes: fileSize(rel) }));

  const rendererEntryJsBytes = rendererEntryFiles.reduce((s, f) => s + f.bytes, 0);
  const rendererPreloadJsBytes = rendererPreloadFiles.reduce((s, f) => s + f.bytes, 0);
  const rendererEagerJsBytes = rendererEntryJsBytes + rendererPreloadJsBytes;
  const rendererCssBytes = rendererCssFiles.reduce((s, f) => s + f.bytes, 0);

  const allAssetJs = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir)
      .filter((f) => f.endsWith(".js"))
      .map((f) => ({ file: `assets/${f}`, bytes: fs.statSync(path.join(assetsDir, f)).size }))
      .sort((a, b) => b.bytes - a.bytes)
    : [];
  const rendererTotalJsBytes = allAssetJs.reduce((s, f) => s + f.bytes, 0);

  const mainEntryPath = path.join(electronDir, "main.js");
  const mainStaticFiles = [...resolveStaticJsImports(mainEntryPath, electronDir)]
    .map((abs) => ({ file: path.relative(electronDir, abs), bytes: fs.statSync(abs).size }))
    .sort((a, b) => b.bytes - a.bytes);
  const mainEntryJsBytes = mainStaticFiles.reduce((s, f) => s + f.bytes, 0);

  const allElectronJs = fs.readdirSync(electronDir)
    .filter((f) => f.endsWith(".js") || f.endsWith(".cjs"))
    .map((f) => ({ file: f, bytes: fs.statSync(path.join(electronDir, f)).size }))
    .sort((a, b) => b.bytes - a.bytes);
  const mainTotalJsBytes = allElectronJs.reduce((s, f) => s + f.bytes, 0);

  // Use decimal MB (1e6) to match Vite's output and Section 1.4/4.4 ("3.92 MB" for 3,924,633 bytes).
  return {
    steady: true,
    rendererEntryJsBytes,
    rendererEntryJsMb: round(rendererEntryJsBytes / 1e6, 2),
    rendererEagerJsBytes,
    rendererEagerJsMb: round(rendererEagerJsBytes / 1e6, 2),
    rendererTotalJsBytes,
    rendererTotalJsMb: round(rendererTotalJsBytes / 1e6, 2),
    rendererCssBytes,
    rendererCssKb: round(rendererCssBytes / 1e3, 1),
    mainEntryJsBytes,
    mainEntryJsMb: round(mainEntryJsBytes / 1e6, 2),
    mainTotalJsBytes,
    mainTotalJsMb: round(mainTotalJsBytes / 1e6, 2),
    eagerRendererFiles: [...rendererEntryFiles, ...rendererPreloadFiles],
    eagerCssFiles: rendererCssFiles,
    staticMainFiles: mainStaticFiles,
    topRendererChunks: allAssetJs.slice(0, 8),
    topMainChunks: allElectronJs.slice(0, 8),
  };
}

// ---------------------------------------------------------------------------
// macOS protocol safety, memory probing, and system steadiness
// ---------------------------------------------------------------------------

function readProtocolHandler(scheme = "feynest") {
  if (process.platform !== "darwin") return null;
  try {
    const py = `
import ctypes
cs = ctypes.CDLL("/System/Library/Frameworks/CoreServices.framework/CoreServices")
cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
cf.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
cf.CFStringCreateWithCString.restype = ctypes.c_void_p
cf.CFStringGetCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32]
cf.CFStringGetCString.restype = ctypes.c_bool
cs.LSCopyDefaultHandlerForURLScheme.argtypes = [ctypes.c_void_p]
cs.LSCopyDefaultHandlerForURLScheme.restype = ctypes.c_void_p
s = cf.CFStringCreateWithCString(None, ${JSON.stringify(scheme)}.encode(), 0x08000100)
h = cs.LSCopyDefaultHandlerForURLScheme(s)
if h:
    buf = ctypes.create_string_buffer(256)
    cf.CFStringGetCString(h, buf, 256, 0x08000100)
    print(buf.value.decode())
`;
    const out = execFileSync("python3", ["-c", py], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function restoreProtocolHandler(scheme, bundleId) {
  if (process.platform !== "darwin" || !bundleId) return false;
  try {
    const py = `
import ctypes
cs = ctypes.CDLL("/System/Library/Frameworks/CoreServices.framework/CoreServices")
cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
cf.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
cf.CFStringCreateWithCString.restype = ctypes.c_void_p
cs.LSSetDefaultHandlerForURLScheme.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
cs.LSSetDefaultHandlerForURLScheme.restype = ctypes.c_int32
s = cf.CFStringCreateWithCString(None, ${JSON.stringify(scheme)}.encode(), 0x08000100)
b = cf.CFStringCreateWithCString(None, ${JSON.stringify(bundleId)}.encode(), 0x08000100)
rc = cs.LSSetDefaultHandlerForURLScheme(s, b)
print(rc)
`;
    const out = execFileSync("python3", ["-c", py], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out === "0";
  } catch {
    return false;
  }
}

function unregisterTempBundle(bundlePath) {
  if (process.platform !== "darwin" || !bundlePath || isForbiddenAppPath(bundlePath)) return;
  if (!fs.existsSync(LSREGISTER)) return;
  try {
    execFileSync(LSREGISTER, ["-u", bundlePath], { stdio: "ignore" });
  } catch {
    // Best-effort cleanup of LaunchServices entry for temp bundle.
  }
}

function speedCheckMs() {
  const t = performance.now();
  let x = 0;
  for (let i = 0; i < 3e8; i += 1) x += i % 7;
  return x ? Math.round(performance.now() - t) : 0;
}

function readAllProcesses() {
  const out = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,time=,command="], { encoding: "utf8" });
  const list = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const cpuSec = m[4].split(":").reduce((s, x) => s * 60 + Number(x), 0);
    list.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      rssMb: Number(m[3]) / 1024,
      cpuSec,
      command: m[5],
    });
  }
  return list;
}

function readFootprintMb(pid) {
  try {
    const out = execFileSync("footprint", ["-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    });
    const mb = parseFootprintOutput(out);
    if (mb !== null) return { mb, source: "footprint" };
  } catch {}
  try {
    const out = execFileSync("vmmap", ["--summary", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    });
    const mb = parseVmmapFootprint(out);
    if (mb !== null) return { mb, source: "vmmap" };
  } catch {}
  return null;
}

function sampleAppMemory(mainPid, userDataDir) {
  const all = readAllProcesses();
  const byParent = new Map();
  for (const p of all) {
    if (!byParent.has(p.ppid)) byParent.set(p.ppid, []);
    byParent.get(p.ppid).push(p);
  }
  const matched = new Map();
  // BFS from mainPid + match any process tagged with our isolated userDataDir
  const queue = all.filter((p) => p.pid === mainPid || p.command.includes(userDataDir));
  for (const p of queue) {
    if (matched.has(p.pid)) continue;
    matched.set(p.pid, p);
    for (const child of byParent.get(p.pid) ?? []) queue.push(child);
  }

  const enriched = [...matched.values()].map((p) => {
    const fp = readFootprintMb(p.pid);
    return {
      ...p,
      mb: fp ? fp.mb : p.rssMb,
      source: fp ? fp.source : "rss",
    };
  });
  return aggregateProcessFootprints(enriched, mainPid);
}

async function startStallProbe() {
  const probe = spawn(process.execPath, [STALL_PROBE], { stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  probe.stdout.on("data", (d) => {
    out += d;
  });
  await until("stall probe ready", () => out.includes("ready"), 5000, 20);
  const t0 = Date.now();
  const cpuBefore = new Map(readAllProcesses().map((p) => [p.pid, p]));
  return {
    pid: probe.pid,
    async stop(ownPids = new Set()) {
      probe.kill("SIGTERM");
      await new Promise((r) => probe.once("close", r));
      const elapsedSec = Math.max(0.1, (Date.now() - t0) / 1000);
      const cpuAfter = readAllProcesses();
      let othersCpuPct = 0;
      const busiest = [];
      for (const p of cpuAfter) {
        if (ownPids.has(p.pid) || p.pid === process.pid || p.pid === probe.pid) continue;
        const prev = cpuBefore.get(p.pid)?.cpuSec ?? p.cpuSec;
        const pct = ((p.cpuSec - prev) / elapsedSec) * 100;
        if (pct > 1) {
          othersCpuPct += pct;
          busiest.push([Math.round(pct), path.basename(p.command.split(/\s+/)[0] || "?")]);
        }
      }
      busiest.sort((a, b) => b[0] - a[0]);
      const line = out.split("\n")[1];
      let parsed = { usual: 0, slow: 0, worst: 0 };
      try {
        if (line) parsed = JSON.parse(line);
      } catch {}
      return {
        ...parsed,
        steady: parsed.worst <= DEFAULT_STEADY_STALL_MS,
        othersCpuPct: Math.round(othersCpuPct),
        busiestOthers: busiest.slice(0, 3).map(([c, n]) => `${n} ${c}%`),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Isolated app runner (checkout production build OR packaged .app)
// ---------------------------------------------------------------------------

function resolveElectronBinary() {
  const local = path.join(ROOT, "node_modules", ".bin", "electron");
  if (fs.existsSync(local)) return local;
  throw new Error(`Electron binary not found at ${local}`);
}

function sanitizedEnv(baseEnv, overrides) {
  const env = { ...baseEnv };
  for (const k of Object.keys(env)) {
    if (/^(FEYNEST_(PORT_FILE|SOCKET|TERMINAL_ID|TERMINAL_TOKEN|API_URL|TOKEN|DEV_USER_DATA|DEV_UI_CDP_PORT))$|^CLAUDECODE$|^CLAUDE_CODE_|^VITE_DEV_SERVER_URL$/.test(k)) {
      delete env[k];
    }
  }
  return { ...env, NODE_ENV: "production", ...overrides };
}

function createIsolatedProfile(runRoot, label) {
  const dir = path.join(runRoot, label);
  const home = path.join(dir, "home");
  const userData = path.join(dir, "userdata");
  const repo = path.join(dir, "work", "harbor");
  const logs = path.join(dir, "logs");
  const bin = path.join(home, ".local", "bin");
  const feynestDir = path.join(home, ".feynest");
  for (const d of [home, userData, repo, logs, bin, path.join(home, "Library", "Application Support")]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.writeFileSync(
    path.join(bin, "claude"),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_CLAUDE)} "$@"\n`,
    { mode: 0o755 },
  );
  for (const rc of [".zshenv", ".zshrc", ".zprofile", ".bash_profile"]) {
    fs.writeFileSync(path.join(home, rc), `export PATH=${JSON.stringify(bin)}:"$PATH"\n`);
  }
  return {
    dir,
    home,
    userData,
    repo,
    logs,
    bin,
    feynestDir,
    makeRepo() {
      if (fs.existsSync(path.join(repo, ".git"))) return;
      fs.writeFileSync(path.join(repo, "README.md"), "# Weight Bench Harbor\n");
      const git = (...a) => execFileSync("git", ["-c", "user.name=bench", "-c", "user.email=bench@feynest.invalid", ...a], { cwd: repo, stdio: "ignore" });
      git("init", "-q", "-b", "main");
      git("add", ".");
      git("commit", "-qm", "init");
    },
  };
}

function prepareOfflineCheckoutStage(stageDir, mockUrl) {
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, "package.json"), path.join(stageDir, "package.json"));
  for (const linkName of ["dist", "node_modules", "feynest-bridge", "dist-cli", "resources", "skills", "public"]) {
    const src = path.join(ROOT, linkName);
    if (fs.existsSync(src)) {
      fs.symlinkSync(src, path.join(stageDir, linkName));
    }
  }
  const destElectron = path.join(stageDir, "dist-electron");
  fs.cpSync(path.join(ROOT, "dist-electron"), destElectron, { recursive: true });

  let patched = false;
  for (const name of fs.readdirSync(destElectron)) {
    if (!name.startsWith("main") || !name.endsWith(".js")) continue;
    const full = path.join(destElectron, name);
    const content = fs.readFileSync(full, "utf8");
    const res = patchMainBundleForMockAuth(content, mockUrl);
    if (res.patched) {
      fs.writeFileSync(full, res.source, "utf8");
      patched = true;
      break;
    }
  }
  return { stageDir, patched };
}

async function startStallingAuthServer(stallMs) {
  let requests = 0;
  const openSockets = new Set();
  const server = http.createServer((req, res) => {
    requests += 1;
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "offline_auth_bench_stall" }));
      }
    }, stallMs);
    res.on("close", () => clearTimeout(timer));
  });
  server.on("connect", (_req, clientSocket) => {
    requests += 1;
    openSockets.add(clientSocket);
    const timer = setTimeout(() => {
      try {
        clientSocket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
        clientSocket.destroy();
      } catch {}
    }, stallMs);
    clientSocket.on("close", () => {
      clearTimeout(timer);
      openSockets.delete(clientSocket);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    getRequests: () => requests,
    resetRequests: () => {
      requests = 0;
    },
    close: () => {
      for (const s of openSockets) {
        try { s.destroy(); } catch {}
      }
      return new Promise((r) => server.close(() => r()));
    },
  };
}

async function connectCdp(cdpPort, predicate) {
  const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const target = list.find(predicate);
  if (!target) throw new Error(`No matching CDP target on port ${cdpPort}`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (evt) => {
    const msg = JSON.parse(evt.data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p[1](new Error(msg.error.message));
    else p[0](msg.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, [resolve, reject]);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const ev = async (expression) => {
    const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    }
    return res?.result?.value;
  };
  return { send, ev, close: () => ws.close() };
}

async function launchIsolatedApp({ profile, appPath, appDir, label, extraEnv = {}, waitReady = true }) {
  const cdpPort = await freePort();
  const realLocalBin = path.join(os.homedir(), ".local", "bin");
  const PATH = [
    profile.bin,
    ...String(process.env.PATH ?? "").split(":").filter((p) => p && p !== realLocalBin),
  ].join(":");

  const env = sanitizedEnv(process.env, {
    PATH,
    HOME: profile.home,
    CFFIXED_USER_HOME: profile.home,
    FEYNEST_SKIP_LOCK: "1",
    ...extraEnv,
  });

  const logPath = path.join(profile.logs, `app-${label}.log`);
  const logFd = fs.openSync(logPath, "a");
  const portFile = path.join(profile.feynestDir, "port");
  try { fs.rmSync(portFile, { force: true }); } catch {}

  const commonFlags = [
    `--user-data-dir=${profile.userData}`,
    "--use-mock-keychain",
    `--remote-debugging-port=${cdpPort}`,
  ];

  const spawnEpochMs = Date.now();
  const spawnPerfMs = performance.now();
  let child;
  if (appPath) {
    const exe = path.join(appPath, "Contents", "MacOS", "Feynest");
    if (!fs.existsSync(exe)) throw new Error(`Packaged binary not found: ${exe}`);
    child = spawn(exe, commonFlags, { detached: true, stdio: ["ignore", logFd, logFd], env });
  } else {
    const electronBin = resolveElectronBinary();
    const targetDir = appDir ?? ROOT;
    child = spawn(electronBin, [targetDir, ...commonFlags], {
      cwd: targetDir,
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env,
    });
  }
  fs.closeSync(logFd);

  let exited = false;
  child.once("exit", () => {
    exited = true;
  });

  const stop = async () => {
    if (!exited) {
      try { process.kill(-child.pid, "SIGTERM"); } catch {}
      const deadline = Date.now() + 4000;
      while (!exited && Date.now() < deadline) await wait(100);
      if (!exited) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
      }
    }
    // Sweep any leftover helpers carrying this isolated userData dir
    for (const p of readAllProcesses()) {
      if (p.command.includes(profile.userData)) {
        try { process.kill(p.pid, "SIGKILL"); } catch {}
      }
    }
    await wait(300);
  };

  let cdp = null;
  let firstPixelsMs = null;
  let usableWindowMs = null;
  let conn = null;

  const isMainPage = (t) =>
    t.type === "page" &&
    typeof t.url === "string" &&
    t.url.includes("index.html") &&
    !t.url.includes("notch");

  try {
    await until(
      "main window CDP target",
      async () => {
        if (exited) throw new Error(`Electron exited prematurely; see ${logPath}`);
        try {
          const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
          return list.some(isMainPage);
        } catch {
          return false;
        }
      },
      60_000,
      20,
    );

    cdp = await connectCdp(cdpPort, isMainPage);
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });

    // Wait for first paint entry (or first rAF if paint timing isn't exposed yet)
    const paintEpoch = await until(
      "first pixels paint",
      async () => {
        const res = await cdp.ev(`(() => {
          const paints = performance.getEntriesByType("paint");
          const fcp = paints.find((e) => e.name === "first-contentful-paint") || paints[0];
          if (fcp) return { epoch: performance.timeOrigin + fcp.startTime, kind: fcp.name };
          if (document.readyState === "complete" && document.querySelector("#root")?.childElementCount > 0) {
            return { epoch: Date.now(), kind: "root-mounted" };
          }
          return null;
        })()`);
        return res;
      },
      45_000,
      15,
    );
    firstPixelsMs = Math.max(1, Math.round(paintEpoch.epoch - spawnEpochMs));

    if (waitReady) {
      await until(
        "window usable (__tcApi mounted)",
        async () =>
          cdp.ev(
            `!!window.__tcApi && typeof window.__tcApi.getProjects === "function" && (document.querySelector("#root")?.childElementCount ?? 0) > 0`,
          ),
        45_000,
        20,
      );
      usableWindowMs = Math.max(firstPixelsMs, Math.round(performance.now() - spawnPerfMs));

      await until(
        "local API port file",
        () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").trim().split("\n").length >= 3,
        30_000,
        50,
      );
      const [apiPort, , auth] = fs.readFileSync(portFile, "utf8").trim().split("\n");
      conn = { apiPort, auth };
    }
  } catch (err) {
    try { cdp?.close(); } catch {}
    await stop();
    throw err;
  }

  const api = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${conn.apiPort}${route}`, {
      method,
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${conn.auth}`,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };

  return {
    pid: child.pid,
    cdpPort,
    cdp,
    conn,
    api,
    firstPixelsMs,
    usableWindowMs,
    logPath,
    async close() {
      try { cdp?.close(); } catch {}
      await stop();
    },
  };
}

// ---------------------------------------------------------------------------
// Benchmark modes
// ---------------------------------------------------------------------------

async function runIdleMode(runRoot, opts) {
  const samples = [];
  for (let i = 1; i <= opts.runs; i += 1) {
    const profile = createIsolatedProfile(runRoot, `idle-${i}`);
    const probe = await startStallProbe();
    const app = await launchIsolatedApp({
      profile,
      appPath: opts.app,
      label: `idle-${i}`,
    });
    try {
      await wait(5000);
      const mem = sampleAppMemory(app.pid, profile.userData);
      const ownPids = new Set(mem.processes.map((p) => p.pid));
      const steadiness = await probe.stop(ownPids);
      samples.push({
        run: i,
        steady: steadiness.steady,
        stallWorstMs: steadiness.worst,
        othersCpuPct: steadiness.othersCpuPct,
        mainMb: mem.mainMb,
        rendererMb: mem.rendererMb,
        gpuMb: mem.gpuMb,
        webviewsMb: mem.webviewsMb,
        helpersMb: mem.helpersMb,
        totalMb: mem.totalMb,
        processCount: mem.processCount,
      });
      console.log(`[idle ${i}/${opts.runs}] total=${mem.totalMb} MB (main=${mem.mainMb}, win=${mem.rendererMb}, gpu=${mem.gpuMb}, webviews=${mem.webviewsMb}, helpers=${mem.helpersMb}) steady=${steadiness.steady} (worst=${steadiness.worst}ms)`);
    } finally {
      await app.close();
      if (!opts.keepTemp) fs.rmSync(profile.dir, { recursive: true, force: true });
    }
  }
  return summarizeSamples(samples, ["mainMb", "rendererMb", "gpuMb", "webviewsMb", "helpersMb", "totalMb"]);
}

async function runStartupMode(runRoot, opts) {
  const signedOutSamples = [];
  const offlineSignedInSamples = [];

  // 1) Signed-out second-start: warm up once on a clean profile, then measure N cold-process warm-profile starts.
  const signedOutProfile = createIsolatedProfile(runRoot, "startup-signed-out");
  try {
    const warm = await launchIsolatedApp({ profile: signedOutProfile, appPath: opts.app, label: "warmup-out" });
    await wait(1500);
    await warm.close();

    for (let i = 1; i <= opts.runs; i += 1) {
      const probe = await startStallProbe();
      const app = await launchIsolatedApp({ profile: signedOutProfile, appPath: opts.app, label: `out-${i}` });
      try {
        const mem = sampleAppMemory(app.pid, signedOutProfile.userData);
        const steadiness = await probe.stop(new Set(mem.processes.map((p) => p.pid)));
        signedOutSamples.push({
          run: i,
          steady: steadiness.steady,
          stallWorstMs: steadiness.worst,
          othersCpuPct: steadiness.othersCpuPct,
          firstPixelsMs: app.firstPixelsMs,
          usableWindowMs: app.usableWindowMs,
        });
        console.log(`[startup:signed-out ${i}/${opts.runs}] firstPixels=${app.firstPixelsMs} ms, usable=${app.usableWindowMs} ms, steady=${steadiness.steady} (worst=${steadiness.worst}ms)`);
      } finally {
        await app.close();
      }
    }
  } finally {
    if (!opts.keepTemp) fs.rmSync(signedOutProfile.dir, { recursive: true, force: true });
  }

  // 2) Offline / signed-in second-start: seed expired auth.json + local stalling auth endpoint
  const authServer = await startStallingAuthServer(opts.authStallMs);
  const offlineProfile = createIsolatedProfile(runRoot, "startup-offline-signed-in");
  const stageDir = path.join(runRoot, "offline-app-stage");
  let stagePatched = false;

  try {
    let appDir = null;
    let extraEnv = {};
    if (!opts.app) {
      const staged = prepareOfflineCheckoutStage(stageDir, authServer.url);
      appDir = staged.stageDir;
      stagePatched = staged.patched;
    } else {
      stagePatched = true;
      extraEnv = {
        NODE_USE_ENV_PROXY: "1",
        HTTPS_PROXY: authServer.url,
        HTTP_PROXY: authServer.url,
      };
    }

    // Warm up profile without auth.json first so userData is initialized cleanly
    const warm = await launchIsolatedApp({
      profile: offlineProfile,
      appPath: opts.app,
      appDir,
      label: "warmup-offline",
    });
    await wait(1200);
    await warm.close();

    for (let i = 1; i <= opts.runs; i += 1) {
      // Seed expired session before EVERY launch (since a failed refresh clears auth.json)
      fs.mkdirSync(offlineProfile.feynestDir, { recursive: true });
      fs.writeFileSync(
        path.join(offlineProfile.feynestDir, "auth.json"),
        JSON.stringify(createMockExpiredSession(), null, 2),
        { mode: 0o600 },
      );
      authServer.resetRequests();

      const probe = await startStallProbe();
      const app = await launchIsolatedApp({
        profile: offlineProfile,
        appPath: opts.app,
        appDir,
        label: `offline-${i}`,
        extraEnv,
      });
      try {
        // Give background initAuth a brief moment to send its request if non-blocking
        await wait(250);
        const authRequests = authServer.getRequests();
        const mem = sampleAppMemory(app.pid, offlineProfile.userData);
        const steadiness = await probe.stop(new Set(mem.processes.map((p) => p.pid)));
        offlineSignedInSamples.push({
          run: i,
          steady: steadiness.steady,
          stallWorstMs: steadiness.worst,
          othersCpuPct: steadiness.othersCpuPct,
          firstPixelsMs: app.firstPixelsMs,
          usableWindowMs: app.usableWindowMs,
          authStallMs: opts.authStallMs,
          authRequestsObserved: authRequests,
        });
        console.log(`[startup:offline-signed-in ${i}/${opts.runs}] firstPixels=${app.firstPixelsMs} ms, usable=${app.usableWindowMs} ms, authHits=${authRequests}, steady=${steadiness.steady} (worst=${steadiness.worst}ms)`);
      } finally {
        await app.close();
      }
    }
  } finally {
    await authServer.close();
    if (!opts.keepTemp) {
      fs.rmSync(offlineProfile.dir, { recursive: true, force: true });
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  const signedOut = summarizeSamples(signedOutSamples, ["firstPixelsMs", "usableWindowMs"]);
  const offlineSignedIn = summarizeSamples(offlineSignedInSamples, ["firstPixelsMs", "usableWindowMs", "authRequestsObserved"]);
  const authDeltaMs =
    typeof offlineSignedIn.median.firstPixelsMs === "number" && typeof signedOut.median.firstPixelsMs === "number"
      ? round(offlineSignedIn.median.firstPixelsMs - signedOut.median.firstPixelsMs, 1)
      : null;

  return {
    steady: signedOut.steady && offlineSignedIn.steady,
    authStallMs: opts.authStallMs,
    offlineAuthMockActive: stagePatched,
    authBlockingDeltaMs: authDeltaMs,
    signedOut,
    offlineSignedIn,
  };
}

function writeLocalArtifact(repoDir, idx) {
  const dir = path.join(repoDir, "artifacts", `weight-bench-${idx}`);
  fs.mkdirSync(dir, { recursive: true });
  const rows = Array.from({ length: 120 }, (_, r) => `<li>Artifact ${idx} row ${r}</li>`).join("");
  fs.writeFileSync(
    path.join(dir, "index.html"),
    `<!doctype html><meta charset="utf-8"><title>Artifact ${idx}</title><body style="font-family:system-ui;margin:16px"><h1>Artifact ${idx}</h1><ul>${rows}</ul></body>`,
  );
  const manifest = {
    schema: "feynest/artifact/v1",
    id: `weight-bench-${idx}`,
    title: `Bench Artifact ${idx}`,
    kind: "page",
    entry: "index.html",
    version: 1,
    size: 4096,
    updatedAt: Date.now(),
  };
  const manifestPath = path.join(dir, "artifact.json");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return manifestPath;
}

async function startLocalPagesServer() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>Bench ${req.url}</title><body style="font-family:system-ui;padding:16px"><h1>Local Page ${req.url}</h1>${"<p>Lightweight benchmark paragraph for Featherweight Feynest.</p>".repeat(80)}</body>`,
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    port: server.address().port,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

async function setupChatsAndFolder(app, profile, chatCount = 3) {
  await app.api("POST", "/project/add", { path: profile.repo });
  await until(
    "folder added to workdesk",
    () => app.cdp.ev(`window.__tcApi.getProjects().length > 0`),
    30_000,
    100,
  );
  // Dismiss onboarding if shown
  await app.cdp.ev(`(() => { [...document.querySelectorAll("button")].find((b) => /skip setup/i.test(b.textContent ?? ""))?.click(); return true; })()`);
  const cwd = await app.cdp.ev(`window.__tcApi.getProjects()[0].worktrees[0].path`);
  const ids = [];
  for (let i = 0; i < chatCount; i += 1) {
    const created = await app.api("POST", "/terminal/create", { worktree: cwd, type: "claude" });
    const id = created.id ?? created.terminalId ?? created.terminal?.id;
    ids.push(id);
    const res = await app.cdp.ev(`window.__tcApi.mobileStartChat(${JSON.stringify(id)})`);
    if (!res?.ok) throw new Error(`Failed to start chat ${id}: ${JSON.stringify(res)}`);
  }
  const say = (id, text) => app.cdp.ev(`window.feynest.chat.send(${JSON.stringify(id)}, ${JSON.stringify(text)}).then(() => true)`);
  const waitQuiet = (id) =>
    until(
      `chat ${id} turn complete`,
      () =>
        app.cdp.ev(`window.feynest.chat.snapshot(${JSON.stringify(id)}).then((s) => {
          const evs = s?.events ?? [];
          return evs.length > 0 && evs.slice(-4).some((e) => e.kind === "turn_ended");
        })`),
      60_000,
      150,
    );
  return { cwd, ids, say, waitQuiet };
}

async function runHeavyMode(runRoot, opts) {
  const site = await startLocalPagesServer();
  const samples = [];
  try {
    for (let i = 1; i <= opts.runs; i += 1) {
      const profile = createIsolatedProfile(runRoot, `heavy-${i}`);
      profile.makeRepo();
      const manifests = Array.from({ length: 6 }, (_, idx) => writeLocalArtifact(profile.repo, idx));
      const app = await launchIsolatedApp({ profile, appPath: opts.app, label: `heavy-${i}` });
      try {
        const { ids, say, waitQuiet } = await setupChatsAndFolder(app, profile, 3);
        // Wait for state.json so artifact sandbox knows the workdesk folder
        const stateFile = path.join(profile.feynestDir, "state.json");
        await until("workdesk saved", () => fs.existsSync(stateFile) && fs.readFileSync(stateFile, "utf8").includes(ids[0]), 30_000, 200);

        // 3 chats x 150 tool calls each
        await Promise.all(ids.map((id) => say(id, "tools 150 400")));
        for (const id of ids) await waitQuiet(id);

        // 4 browser tiles positioned within the default viewport (Living Paper default-on
        // shares a <= 4 mounted webview budget across browsers + artifacts)
        for (let b = 0; b < 4; b += 1) {
          await app.cdp.ev(`window.__tcApi.addBrowserCard("http://127.0.0.1:${site.port}/browser-${b}", ${(b % 2) * 520}, ${420 + Math.floor(b / 2) * 320})`);
        }

        // 6 artifact tiles
        for (let a = 0; a < manifests.length; a += 1) {
          await app.cdp.ev(
            `window.__tcApi.placeArtifactTile({ requesterTerminalId: ${JSON.stringify(ids[0])}, path: ${JSON.stringify(manifests[a])}, title: ${JSON.stringify(`Bench Artifact ${a}`)}, focus: false })`,
          );
        }

        // Allow webviews and artifacts to render and settle while stall probe runs
        const probe = await startStallProbe();
        await wait(7000);
        const domCounts = await app.cdp.ev(`(() => {
          const surfaceStates = { live: 0, frozen: 0, paper: 0, waking: 0, pinned: 0 };
          for (const el of document.querySelectorAll("[data-surface-tile]")) {
            const st = el.getAttribute("data-surface-state");
            if (st && st in surfaceStates) surfaceStates[st] += 1;
          }
          return {
            webviews: document.querySelectorAll("webview").length,
            artifactTiles: document.querySelectorAll("[data-artifact-tile]").length,
            chatMessages: document.querySelectorAll("[data-msg-id]").length,
            surfaceStates,
          };
        })()`);
        const mem = sampleAppMemory(app.pid, profile.userData);
        const steadiness = await probe.stop(new Set(mem.processes.map((p) => p.pid)));

        samples.push({
          run: i,
          steady: steadiness.steady,
          stallWorstMs: steadiness.worst,
          othersCpuPct: steadiness.othersCpuPct,
          mainMb: mem.mainMb,
          rendererMb: mem.rendererMb,
          gpuMb: mem.gpuMb,
          webviewsMb: mem.webviewsMb,
          helpersMb: mem.helpersMb,
          totalMb: mem.totalMb,
          agentCliMb: mem.agentCliMb,
          processCount: mem.processCount,
          liveWebviews: domCounts.webviews,
          artifactTiles: domCounts.artifactTiles,
          chatMessages: domCounts.chatMessages,
          surfaceStates: domCounts.surfaceStates,
        });
        const ss = domCounts.surfaceStates;
        console.log(
          `[heavy ${i}/${opts.runs}] total=${mem.totalMb} MB (main=${mem.mainMb}, win=${mem.rendererMb}, gpu=${mem.gpuMb}, webviews=${mem.webviewsMb}, helpers=${mem.helpersMb}; clis=${mem.agentCliMb}) webviews=${domCounts.webviews} (live=${ss.live}, frozen=${ss.frozen}, paper=${ss.paper}) steady=${steadiness.steady} (worst=${steadiness.worst}ms)`,
        );
      } finally {
        await app.close();
        if (!opts.keepTemp) fs.rmSync(profile.dir, { recursive: true, force: true });
      }
    }
  } finally {
    await site.close();
  }

  return summarizeSamples(samples, [
    "mainMb",
    "rendererMb",
    "gpuMb",
    "webviewsMb",
    "helpersMb",
    "totalMb",
    "agentCliMb",
    "liveWebviews",
  ]);
}

async function runReplayMode(runRoot, opts) {
  const site = await startLocalPagesServer();
  const samples = [];
  try {
    for (let i = 1; i <= opts.runs; i += 1) {
      const profile = createIsolatedProfile(runRoot, `replay-${i}`);
      profile.makeRepo();
      const app = await launchIsolatedApp({ profile, appPath: opts.app, label: `replay-${i}` });
      try {
        await app.cdp.send("Performance.enable");
        const { ids, say, waitQuiet } = await setupChatsAndFolder(app, profile, 3);
        for (let b = 0; b < 2; b += 1) {
          await app.cdp.ev(`window.__tcApi.addBrowserCard("http://127.0.0.1:${site.port}/replay-${b}", ${b * 720}, 860)`);
        }

        // Create a second workdesk via UI menu so switching works identically in production & packaged apps
        const deskA = await app.cdp.ev(`window.__tcApi.getActiveCanvasId()`);
        await app.cdp.ev(`(async () => {
          const waitFor = async (fn, ms = 2000) => {
            const end = performance.now() + ms;
            while (performance.now() < end) {
              const v = fn();
              if (v) return v;
              await new Promise((r) => setTimeout(r, 50));
            }
            return null;
          };
          const skipBtn = [...document.querySelectorAll("button")].find((b) => /skip setup/i.test(b.textContent ?? ""));
          if (skipBtn) {
            skipBtn.click();
            await new Promise((r) => setTimeout(r, 150));
          }
          const findTrigger = () =>
            [...document.querySelectorAll('button[aria-haspopup="menu"][title]')].find((b) =>
              /workdesk/i.test(b.getAttribute("title") ?? ""),
            );
          let trigger = findTrigger();
          if (!trigger) {
            const navToggle = document.querySelector("[data-nav-toggle]");
            if (navToggle) navToggle.click();
            trigger = await waitFor(findTrigger, 2000);
          }
          if (trigger) {
            trigger.click();
            const newBtn = await waitFor(() =>
              [...document.querySelectorAll("button")].find((b) => /new workdesk/i.test(b.textContent ?? "")),
            );
            if (newBtn) {
              newBtn.click();
              const createBtn = await waitFor(() =>
                [...document.querySelectorAll('[role="dialog"] button')].find((b) => /create/i.test(b.textContent ?? "")),
              );
              if (createBtn) {
                createBtn.click();
              } else {
                const input = await waitFor(() =>
                  document.querySelector('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])'),
                );
                if (input) {
                  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
                }
              }
            }
          }
          return true;
        })()`);
        await wait(400);
        const deskAfterCreate = await app.cdp.ev(`window.__tcApi.getActiveCanvasId()`);
        const hasSecondDesk = deskAfterCreate !== deskA;
        const cycleWorkdesk = async () => {
          if (!hasSecondDesk) return null;
          return app.cdp.ev(`new Promise((resolve) => {
            const t0 = performance.now();
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "]", code: "BracketRight", metaKey: true, shiftKey: true, bubbles: true }));
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.round((performance.now() - t0) * 10) / 10)));
          })`);
        };
        if (hasSecondDesk) {
          await cycleWorkdesk(); // return to deskA
          await wait(300);
        }

        const settledSnapshot = async () => {
          for (let g = 0; g < 2; g += 1) {
            await app.cdp.send("HeapProfiler.collectGarbage");
            await wait(400);
          }
          const perf = Object.fromEntries((await app.cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
          const mem = sampleAppMemory(app.pid, profile.userData);
          return {
            ...mem,
            jsHeapUsedMb: round((perf.JSHeapUsedSize ?? 0) / 1e6, 2),
            domNodes: perf.Nodes ?? 0,
            jsEventListeners: perf.JSEventListeners ?? 0,
          };
        };

        // Initial warm baseline before replay
        await Promise.all(ids.map((id) => say(id, "tools 20 300")));
        for (const id of ids) await waitQuiet(id);
        const before = await settledSnapshot();

        const probe = await startStallProbe();
        const returnLatencies = [];
        const startedAt = Date.now();
        let roundsCompleted = 0;

        for (let r = 1; r <= opts.replayRounds; r += 1) {
          if (opts.replayDurationMs > 0 && Date.now() - startedAt >= opts.replayDurationMs) break;
          await Promise.all(ids.map((id) => say(id, r % 2 === 0 ? "tools 25 500" : "stream 35 1.5")));
          for (const id of ids) await waitQuiet(id);

          if (hasSecondDesk) {
            await cycleWorkdesk(); // deskA -> deskB
            await wait(250);
            const returnMs = await cycleWorkdesk(); // deskB -> deskA
            if (typeof returnMs === "number") returnLatencies.push(returnMs);
            await wait(250);
          }
          roundsCompleted = r;
        }

        const after = await settledSnapshot();
        const steadiness = await probe.stop(new Set(after.processes.map((p) => p.pid)));

        const rendererGrowthMb = round(after.rendererMb - before.rendererMb, 1);
        const mainGrowthMb = round(after.mainMb - before.mainMb, 1);
        const totalGrowthMb = round(after.totalMb - before.totalMb, 1);
        const workdeskReturnMs = median(returnLatencies);

        samples.push({
          run: i,
          steady: steadiness.steady,
          stallWorstMs: steadiness.worst,
          othersCpuPct: steadiness.othersCpuPct,
          roundsCompleted,
          rendererBeforeMb: before.rendererMb,
          rendererAfterMb: after.rendererMb,
          rendererGrowthMb,
          mainBeforeMb: before.mainMb,
          mainAfterMb: after.mainMb,
          mainGrowthMb,
          totalBeforeMb: before.totalMb,
          totalAfterMb: after.totalMb,
          totalGrowthMb,
          jsHeapBeforeMb: before.jsHeapUsedMb,
          jsHeapAfterMb: after.jsHeapUsedMb,
          workdeskReturnMs,
        });
        console.log(
          `[replay ${i}/${opts.runs}] rounds=${roundsCompleted} winDelta=${rendererGrowthMb >= 0 ? "+" : ""}${rendererGrowthMb} MB (after=${after.rendererMb}), mainAfter=${after.mainMb} MB (delta=${mainGrowthMb >= 0 ? "+" : ""}${mainGrowthMb}), returnMs=${workdeskReturnMs ?? "n/a"}, steady=${steadiness.steady}`,
        );
      } finally {
        await app.close();
        if (!opts.keepTemp) fs.rmSync(profile.dir, { recursive: true, force: true });
      }
    }
  } finally {
    await site.close();
  }

  return summarizeSamples(samples, [
    "rendererGrowthMb",
    "rendererAfterMb",
    "mainAfterMb",
    "mainGrowthMb",
    "totalGrowthMb",
    "workdeskReturnMs",
  ]);
}

function dirSizeBytes(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return 0;
  try {
    const out = execFileSync("du", ["-sk", dirPath], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const kb = Number(out.split(/\s+/)[0]);
    if (Number.isFinite(kb)) return kb * 1024;
  } catch {}
  let total = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop();
    const st = fs.lstatSync(cur);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(cur)) stack.push(path.join(cur, name));
    } else {
      total += st.size;
    }
  }
  return total;
}

function deterministicNoiseBase64(seed, byteLen) {
  const buf = Buffer.allocUnsafe(byteLen);
  let x = (seed >>> 0) || 1;
  for (let i = 0; i < byteLen; i += 1) {
    // xorshift32: realistic incompressible image entropy mixed with occasional repeating runs
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    buf[i] = (i & 15) < 4 ? (seed & 0xff) : (x & 0xff);
  }
  return buf.toString("base64");
}

function createSyntheticTranscriptCorpus(dir) {
  fs.mkdirSync(dir, { recursive: true });
  // Deterministic synthetic transcripts mirroring Section 1.6 (~70% base64 image payloads with ~50% repeats + JSONL tool calls)
  const uniqueImages = Array.from({ length: 4 }, (_, i) => deterministicNoiseBase64(101 + i * 37, 40 * 1024));
  const files = [];
  for (let s = 0; s < 3; s += 1) {
    const lines = [];
    for (let t = 0; t < 24; t += 1) {
      lines.push(
        JSON.stringify({
          type: "assistant",
          session_id: `bench-session-${s}`,
          turn: t,
          text: `Inspecting module ${t} for Featherweight Feynest transcript compression benchmark. `.repeat(6),
        }),
      );
      if (t % 3 === 0) {
        // Repeat images across turns (~50% duplicates, matching Section 1.6)
        const img = uniqueImages[(t / 3) % uniqueImages.length];
        lines.push(
          JSON.stringify({
            type: "user",
            session_id: `bench-session-${s}`,
            content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: img } }],
          }),
        );
      }
    }
    const p = path.join(dir, `synthetic-session-${s}.jsonl`);
    fs.writeFileSync(p, `${lines.join("\n")}\n`, "utf8");
    files.push(p);
  }
  return files;
}

async function runDiskMode(runRoot, opts) {
  const result = {
    steady: true,
    appPath: null,
    appBundleBytes: null,
    appBundleMb: null,
    appBreakdownMb: null,
    transcriptCompression: null,
  };

  // Measure packaged .app ONLY if explicitly provided via --app (never /Applications/Feynest.app)
  // or if a local release build exists in this worktree's release/ directory.
  const candidateApp =
    opts.app ??
    [
      path.join(ROOT, "release", "mac-arm64", "Feynest.app"),
      path.join(ROOT, "release", "mac", "Feynest.app"),
    ].find((p) => fs.existsSync(p)) ??
    null;

  if (candidateApp && !isForbiddenAppPath(candidateApp) && fs.existsSync(candidateApp)) {
    const totalBytes = dirSizeBytes(candidateApp);
    const frameworkBytes = dirSizeBytes(
      path.join(candidateApp, "Contents", "Frameworks", "Electron Framework.framework"),
    );
    const resourcesDir = path.join(candidateApp, "Contents", "Resources");
    const memoryEngineBytes = dirSizeBytes(path.join(resourcesDir, "memory-engine"));
    const appAsarPath = path.join(resourcesDir, "app.asar");
    const appAsarBytes = fs.existsSync(appAsarPath) ? fs.statSync(appAsarPath).size : 0;

    result.appPath = candidateApp;
    result.appBundleBytes = totalBytes;
    result.appBundleMb = round(totalBytes / 1e6, 1);
    result.appBreakdownMb = {
      electronFrameworkMb: round(frameworkBytes / 1e6, 1),
      memoryEngineMb: round(memoryEngineBytes / 1e6, 1),
      appAsarMb: round(appAsarBytes / 1e6, 1),
    };
  }

  // Transcript compression & byte-for-byte restoration check
  const synthDir = path.join(runRoot, "synthetic-transcripts");
  let sampleSource = "synthetic";
  let files = [];
  if (opts.transcriptSample && fs.existsSync(opts.transcriptSample)) {
    sampleSource = "custom";
    const walk = (d) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".jsonl") && files.length < 20) files.push(full);
      }
    };
    walk(opts.transcriptSample);
  }
  if (files.length === 0) {
    sampleSource = "synthetic";
    files = createSyntheticTranscriptCorpus(synthDir);
  }

  let hasZstd = false;
  try {
    execFileSync("zstd", ["--version"], { stdio: "ignore" });
    hasZstd = true;
  } catch {}

  let rawBytes = 0;
  let gzipBytes = 0;
  let zstdBytes = hasZstd ? 0 : null;
  let roundTripExact = true;

  for (const file of files) {
    const raw = fs.readFileSync(file);
    const rawHash = createHash("sha256").update(raw).digest("hex");
    rawBytes += raw.length;

    const gz = gzipSync(raw, { level: 6 });
    gzipBytes += gz.length;
    const gzRestored = gunzipSync(gz);
    if (createHash("sha256").update(gzRestored).digest("hex") !== rawHash) {
      roundTripExact = false;
    }

    if (hasZstd) {
      const zstPath = path.join(runRoot, `${path.basename(file)}.zst`);
      const outPath = path.join(runRoot, `${path.basename(file)}.restored`);
      execFileSync("zstd", ["-q", "-f", "-3", file, "-o", zstPath]);
      zstdBytes += fs.statSync(zstPath).size;
      execFileSync("zstd", ["-q", "-f", "-d", zstPath, "-o", outPath]);
      const zstHash = createHash("sha256").update(fs.readFileSync(outPath)).digest("hex");
      if (zstHash !== rawHash) roundTripExact = false;
      fs.rmSync(zstPath, { force: true });
      fs.rmSync(outPath, { force: true });
    }
  }

  if (!opts.keepTemp) fs.rmSync(synthDir, { recursive: true, force: true });

  result.transcriptCompression = {
    source: sampleSource,
    fileCount: files.length,
    rawBytes,
    rawMb: round(rawBytes / 1e6, 2),
    gzipBytes,
    gzipMb: round(gzipBytes / 1e6, 2),
    gzipRatio: rawBytes > 0 ? round(rawBytes / gzipBytes, 2) : null,
    zstdBytes,
    zstdMb: zstdBytes !== null ? round(zstdBytes / 1e6, 2) : null,
    zstdRatio: zstdBytes && zstdBytes > 0 ? round(rawBytes / zstdBytes, 2) : null,
    roundTripExact,
  };

  console.log(
    `[disk] app=${result.appBundleMb !== null ? `${result.appBundleMb} MB` : "n/a"} transcripts(${sampleSource}, ${files.length} files): raw=${result.transcriptCompression.rawMb} MB -> gzip=${result.transcriptCompression.gzipMb} MB (${result.transcriptCompression.gzipRatio}x)${zstdBytes !== null ? `, zstd=${result.transcriptCompression.zstdMb} MB (${result.transcriptCompression.zstdRatio}x)` : ""}, roundTripExact=${roundTripExact}`,
  );
  return result;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function formatSummaryTable(report, gateResult = null) {
  const lines = [];
  lines.push("");
  lines.push("=== Featherweight Feynest Weight Benchmark Summary ===");
  lines.push(`Timestamp : ${report.timestamp}`);
  lines.push(`Target    : ${report.target?.kind ?? "unknown"} (${report.target?.gitCommit ?? "unknown"})`);
  lines.push(`Host      : ${report.host?.platform}/${report.host?.arch}, ${report.host?.totalMemGb} GB RAM, speedCheck=${report.host?.speedCheckMs} ms`);
  lines.push("");

  const rows = [];
  if (report.bundle) {
    rows.push(["Bundle: renderer entry JS", `${report.bundle.rendererEntryJsMb} MB`, "≤ 2.5 MB"]);
    rows.push(["Bundle: renderer eager JS (+preload)", `${report.bundle.rendererEagerJsMb} MB`, "—"]);
    rows.push(["Bundle: renderer CSS", `${report.bundle.rendererCssKb} KB`, "—"]);
    rows.push(["Bundle: main static entry JS", `${report.bundle.mainEntryJsMb} MB`, "—"]);
    rows.push(["Bundle: main total JS", `${report.bundle.mainTotalJsMb} MB`, "—"]);
  }
  if (report.idle) {
    const m = report.idle.median;
    rows.push([
      `Idle empty workdesk (${report.idle.runs} runs)`,
      `${m.totalMb} MB (main ${m.mainMb}, win ${m.rendererMb}, gpu ${m.gpuMb}, other ${round((m.webviewsMb ?? 0) + (m.helpersMb ?? 0), 1)})`,
      "≤ 380 MB",
    ]);
  }
  if (report.heavy) {
    const m = report.heavy.median;
    const wvSuffix = typeof m.liveWebviews === "number" ? `, ${m.liveWebviews} mounted webviews` : "";
    rows.push([
      `Heavy 3 chats + 10 pages (${report.heavy.runs} runs)`,
      `${m.totalMb} MB (main ${m.mainMb}, win ${m.rendererMb}, gpu ${m.gpuMb}, webviews ${m.webviewsMb}, helpers ${m.helpersMb}${wvSuffix})`,
      "≤ 700 (W1) / ≤ 550 (W2)",
    ]);
  }
  if (report.startup) {
    const so = report.startup.signedOut.median;
    const off = report.startup.offlineSignedIn.median;
    rows.push([
      `Startup 2nd launch, signed-out (${report.startup.signedOut.runs} runs)`,
      `firstPixels ${so.firstPixelsMs} ms / usable ${so.usableWindowMs} ms`,
      "≤ 700 ms",
    ]);
    rows.push([
      `Startup 2nd launch, offline signed-in`,
      `firstPixels ${off.firstPixelsMs} ms / usable ${off.usableWindowMs} ms (stall ${report.startup.authStallMs} ms)`,
      "≤ 700 ms",
    ]);
  }
  if (report.replay) {
    const m = report.replay.median;
    rows.push([
      `Replay window growth (${report.replay.runs} runs)`,
      `${m.rendererGrowthMb >= 0 ? "+" : ""}${m.rendererGrowthMb} MB (main after ${m.mainAfterMb} MB, return ${m.workdeskReturnMs ?? "n/a"} ms)`,
      "≤ +150 MB / main ≤ 180 MB",
    ]);
  }
  if (report.disk) {
    const tc = report.disk.transcriptCompression;
    if (report.disk.appBundleMb !== null) {
      rows.push(["Disk: packaged .app", `${report.disk.appBundleMb} MB`, "≤ 305 MB"]);
    }
    if (tc) {
      rows.push([
        `Disk: transcripts (${tc.source})`,
        `${tc.rawMb} MB -> ${tc.zstdMb !== null ? `zstd ${tc.zstdMb} MB (${tc.zstdRatio}x)` : `gzip ${tc.gzipMb} MB (${tc.gzipRatio}x)`} exact=${tc.roundTripExact}`,
        "exact round-trip",
      ]);
    }
  }

  const col1 = Math.max(24, ...rows.map((r) => r[0].length));
  const col2 = Math.max(12, ...rows.map((r) => r[1].length));
  lines.push(`${"Metric".padEnd(col1)}  ${"Measured".padEnd(col2)}  Target (Sec 4.4)`);
  lines.push(`${"-".repeat(col1)}  ${"-".repeat(col2)}  ${"-".repeat(22)}`);
  for (const [k, v, t] of rows) {
    lines.push(`${k.padEnd(col1)}  ${v.padEnd(col2)}  ${t}`);
  }

  if (gateResult) {
    lines.push("");
    lines.push(`=== Gate Check (wave=${gateResult.wave}, exit=${gateResult.exitCode}) ===`);
    if (gateResult.reason === "no_gates_evaluated") {
      lines.push("  FAIL(no_gates)   No gates were evaluated (empty or unmeasured report).");
    }
    for (const c of gateResult.checks) {
      if (c.status === "not_measured") continue;
      const tag =
        c.status === "pass"
          ? "PASS"
          : c.status === "skip_unsteady"
            ? "SKIP(unsteady)"
            : c.status === "fail_missing"
              ? "FAIL(missing)"
              : c.status === "fail_invalid_measurement"
                ? "FAIL(invalid)"
                : c.status === "fail_regression"
                  ? "FAIL(regression)"
                  : "FAIL(target)";
      const baseStr = c.baseline !== null ? ` base=${c.baseline}` : "";
      const detailStr = c.detail ? ` — ${c.detail}` : "";
      lines.push(`  ${tag.padEnd(16)} ${c.label}: actual=${c.actual}${c.unit === "bool" ? "" : ` ${c.unit}`} target=${c.target}${baseStr} [${c.owner}]${detailStr}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function readGitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "unknown";
  }
}

function readPackageVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version ?? "unknown";
  } catch {
    return "unknown";
  }
}

function usage() {
  return `Usage: node eval/perf/weight-bench.mjs [options]

Options:
  --mode <list>             all | bundle | idle | startup | heavy | replay | disk (comma-separated allowed)
  --app <path>              Packaged Feynest.app path (never /Applications/Feynest.app)
  --runs <n>                Iterations per runtime mode (default: 3)
  --out <path>              Write structured JSON report to <path>
  --gate <baseline.json>    Evaluate Section 4.4 targets & regression check vs baseline
  --input <report.json>     Evaluate --gate against an existing report without running benchmarks
  --wave <1|2|final>        Target wave for --gate (default: final)
  --auth-stall-ms <ms>      Offline signed-in auth stall duration (default: 1500)
  --replay-rounds <n>       Replay iterations (default: 10)
  --replay-duration-ms <ms> Optional replay time cap (default: 0 = unlimited)
  --transcript-sample <dir> Optional read-only transcript dir for disk mode
  --allow-unsteady          Do not skip/fail gates when Mac background stalls > 50ms
  --allow-missing           Allow missing mode metrics during --gate checks
  --keep-temp               Keep isolated temp profile directory after run
  --help                    Show this help
`;
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usage());
    return;
  }

  // Offline gate-only evaluation against an existing report file
  if (opts.input) {
    if (!opts.gate) throw new Error("--input requires --gate <baseline.json>");
    const report = JSON.parse(fs.readFileSync(opts.input, "utf8"));
    const baseline = JSON.parse(fs.readFileSync(opts.gate, "utf8"));
    const gateResult = evaluateGates(report, {
      baseline,
      wave: opts.wave,
      allowUnsteady: opts.allowUnsteady,
      requiredModes: opts.allowMissing ? null : opts.modes,
    });
    console.log(formatSummaryTable(report, gateResult));
    process.exitCode = gateResult.exitCode;
    return;
  }

  const runRoot = process.env.WEIGHT_BENCH_DIR
    ? path.resolve(process.env.WEIGHT_BENCH_DIR)
    : fs.mkdtempSync(path.join(os.tmpdir(), "feynest-weight-bench-"));
  fs.mkdirSync(runRoot, { recursive: true });

  const protocolBefore = readProtocolHandler("feynest");
  let protocolRestored = false;
  let protocolAfter = protocolBefore;

  const report = {
    schema: SCHEMA_VERSION,
    timestamp: new Date().toISOString(),
    target: {
      kind: opts.app ? "packaged-app" : "checkout-production-build",
      appPath: opts.app ?? null,
      version: readPackageVersion(),
      gitCommit: readGitCommit(),
    },
    host: {
      platform: process.platform,
      arch: process.arch,
      cpus: os.cpus().length,
      totalMemGb: round(os.totalmem() / 1024 ** 3, 1),
      speedCheckMs: speedCheckMs(),
    },
    config: {
      modes: opts.modes,
      runs: opts.runs,
      authStallMs: opts.authStallMs,
      replayRounds: opts.replayRounds,
      steadyStallThresholdMs: DEFAULT_STEADY_STALL_MS,
    },
    isolation: {
      isolatedProfile: true,
      mockKeychain: true,
      realFeynestUntouched: true,
      protocolHandlerBefore: protocolBefore,
      protocolHandlerAfter: protocolBefore,
      protocolRestored: false,
    },
  };

  try {
    if (opts.modes.includes("bundle")) {
      report.bundle = measureBundleWeight(ROOT);
      console.log(
        `[bundle] rendererEntry=${report.bundle.rendererEntryJsMb} MB, rendererEager=${report.bundle.rendererEagerJsMb} MB, css=${report.bundle.rendererCssKb} KB, mainEntry=${report.bundle.mainEntryJsMb} MB, mainTotal=${report.bundle.mainTotalJsMb} MB`,
      );
    }
    if (opts.modes.includes("idle")) {
      report.idle = await runIdleMode(runRoot, opts);
    }
    if (opts.modes.includes("startup")) {
      report.startup = await runStartupMode(runRoot, opts);
    }
    if (opts.modes.includes("heavy")) {
      report.heavy = await runHeavyMode(runRoot, opts);
    }
    if (opts.modes.includes("replay")) {
      report.replay = await runReplayMode(runRoot, opts);
    }
    if (opts.modes.includes("disk")) {
      report.disk = await runDiskMode(runRoot, opts);
    }
  } finally {
    // Always restore feynest:// LaunchServices default handler if any launched app mutated it
    protocolAfter = readProtocolHandler("feynest");
    if (protocolBefore && protocolAfter !== protocolBefore) {
      protocolRestored = restoreProtocolHandler("feynest", protocolBefore);
      protocolAfter = readProtocolHandler("feynest");
    }
    if (opts.app && opts.app.startsWith(os.tmpdir())) {
      unregisterTempBundle(opts.app);
    }
    report.isolation.protocolHandlerAfter = protocolAfter;
    report.isolation.protocolRestored = protocolRestored;
    if (!opts.keepTemp) {
      fs.rmSync(runRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    }
  }

  let gateResult = null;
  if (opts.gate) {
    const baseline = JSON.parse(fs.readFileSync(opts.gate, "utf8"));
    gateResult = evaluateGates(report, {
      baseline,
      wave: opts.wave,
      allowUnsteady: opts.allowUnsteady,
      requiredModes: opts.allowMissing ? null : opts.modes,
    });
    report.gate = gateResult;
    process.exitCode = gateResult.exitCode;
  }

  if (opts.out) {
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(`Wrote baseline report to ${opts.out}`);
  }

  console.log(formatSummaryTable(report, gateResult));
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    console.error(err?.stack ?? String(err));
    process.exit(1);
  });
}
