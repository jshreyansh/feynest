import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { transformSync as esbuildTransformSync } from "esbuild";
import {
  measureBundleWeight,
  patchMainBundleForMockAuth,
} from "../eval/perf/weight-bench.mjs";

const require = createRequire(import.meta.url);
const pruneLocales = require("../scripts/prune-electron-locales.cjs");
const pkgSize = require("../scripts/check-package-size.cjs");
const hardening = require("../scripts/check-hardening-package.cjs");

const ROOT = path.resolve(import.meta.dirname, "..");

function makeTempDir(t: { after: (fn: () => void) => void }, prefix = "fw-t10-pack-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeMockMacApp(appOutDir: string, productName = "Feynest") {
  const appPath = path.join(appOutDir, `${productName}.app`);
  const fwResources = path.join(
    appPath,
    "Contents",
    "Frameworks",
    "Electron Framework.framework",
    "Versions",
    "A",
    "Resources",
  );
  const appResources = path.join(appPath, "Contents", "Resources");
  fs.mkdirSync(fwResources, { recursive: true });
  fs.mkdirSync(appResources, { recursive: true });

  // Allowlisted locales
  const keptLocales = ["Base.lproj", "en.lproj", "en_GB.lproj", "zh_CN.lproj", "zh_TW.lproj"];
  for (const locale of keptLocales) {
    fs.mkdirSync(path.join(fwResources, locale), { recursive: true });
    fs.writeFileSync(path.join(fwResources, locale, "locale.pak"), Buffer.alloc(1024, 0x41));
    fs.mkdirSync(path.join(appResources, locale), { recursive: true });
  }

  // Non-allowlisted locales (including grammatical-gender variants)
  const prunedLocales = [
    "fr.lproj",
    "de.lproj",
    "ja.lproj",
    "ko.lproj",
    "es.lproj",
    "es_419.lproj",
    "en_FEMININE.lproj",
    "zh_CN_MASCULINE.lproj",
  ];
  for (const locale of prunedLocales) {
    fs.mkdirSync(path.join(fwResources, locale), { recursive: true });
    fs.writeFileSync(path.join(fwResources, locale, "locale.pak"), Buffer.alloc(8192, 0x42));
    fs.mkdirSync(path.join(appResources, locale), { recursive: true });
  }

  // Non-.lproj framework & app resources that must remain 100% untouched
  fs.writeFileSync(path.join(fwResources, "icudtl.dat"), "icu-data");
  fs.writeFileSync(path.join(fwResources, "v8_context_snapshot.arm64.bin"), "v8-snapshot");
  fs.writeFileSync(path.join(fwResources, "chrome_100_percent.pak"), "chrome-pak");
  fs.writeFileSync(path.join(fwResources, "Info.plist"), "<plist/>");

  const memoryModelDir = path.join(appResources, "memory-engine", "model");
  fs.mkdirSync(memoryModelDir, { recursive: true });
  fs.writeFileSync(path.join(memoryModelDir, "model_quantized.onnx"), "onnx-model-bytes");
  fs.writeFileSync(path.join(memoryModelDir, "tokenizer.json"), "{}");

  const bridgeDir = path.join(appResources, "feynest-bridge");
  fs.mkdirSync(bridgeDir, { recursive: true });
  fs.writeFileSync(path.join(bridgeDir, "feynest-mcp"), "macho-stub");

  return { appPath, fwResources, appResources, keptLocales, prunedLocales };
}

// ── 1. Electron .lproj Locale Pruning ────────────────────────────────────────

test("pruneMacAppLocales keeps allowlisted locales & non-.lproj assets, removes unused locales, and reports reclaimed bytes", (t) => {
  const outDir = makeTempDir(t);
  const { appPath, fwResources, appResources, keptLocales, prunedLocales } = makeMockMacApp(outDir);

  assert.equal(pruneLocales.findUnexpectedLocales(appPath).length, prunedLocales.length * 2);

  // Dry run reports exact savings without mutating disk
  const dry = pruneLocales.pruneMacAppLocales({ appPath, appOutDir: outDir, dryRun: true });
  assert.equal(dry.removedCount, prunedLocales.length * 2);
  assert.equal(dry.reclaimedBytes, prunedLocales.length * 8192);
  assert.equal(fs.existsSync(path.join(fwResources, "fr.lproj")), true);

  // Real prune removes unused locales across both framework & app Resources
  const res = pruneLocales.pruneMacAppLocales({ appPath, appOutDir: outDir });
  assert.equal(res.removedCount, prunedLocales.length * 2);
  assert.equal(res.keptCount, keptLocales.length * 2);
  assert.equal(res.reclaimedBytes, prunedLocales.length * 8192);
  assert.deepEqual(res.keptLocaleNames, keptLocales.slice().sort());
  assert.deepEqual(pruneLocales.findUnexpectedLocales(appPath), []);

  for (const locale of keptLocales) {
    assert.equal(fs.existsSync(path.join(fwResources, locale, "locale.pak")), true, `kept ${locale} missing`);
    assert.equal(fs.existsSync(path.join(appResources, locale)), true, `kept app ${locale} missing`);
  }
  for (const locale of prunedLocales) {
    assert.equal(fs.existsSync(path.join(fwResources, locale)), false, `pruned ${locale} still exists`);
    assert.equal(fs.existsSync(path.join(appResources, locale)), false, `pruned app ${locale} still exists`);
  }

  // Non-.lproj Electron assets and offline memory engine remain untouched
  assert.equal(fs.readFileSync(path.join(fwResources, "icudtl.dat"), "utf8"), "icu-data");
  assert.equal(fs.readFileSync(path.join(fwResources, "v8_context_snapshot.arm64.bin"), "utf8"), "v8-snapshot");
  assert.equal(fs.readFileSync(path.join(fwResources, "chrome_100_percent.pak"), "utf8"), "chrome-pak");
  assert.equal(
    fs.readFileSync(path.join(appResources, "memory-engine", "model", "model_quantized.onnx"), "utf8"),
    "onnx-model-bytes",
  );
  assert.equal(
    fs.readFileSync(path.join(appResources, "feynest-bridge", "feynest-mcp"), "utf8"),
    "macho-stub",
  );
});

test("afterPack locale pruning hook runs on darwin and safely skips non-darwin platforms", async (t) => {
  const outDir = makeTempDir(t);
  const { fwResources } = makeMockMacApp(outDir, "Feynest");

  const linuxRes = await pruneLocales({
    electronPlatformName: "linux",
    appOutDir: outDir,
    packager: { appInfo: { productFilename: "Feynest" } },
  });
  assert.equal(linuxRes.skipped, true);
  assert.equal(fs.existsSync(path.join(fwResources, "ja.lproj")), true);

  const macRes = await pruneLocales({
    electronPlatformName: "darwin",
    appOutDir: outDir,
    packager: { appInfo: { productFilename: "Feynest" } },
  });
  assert.equal(macRes.removedCount, 16);
  assert.equal(fs.existsSync(path.join(fwResources, "ja.lproj")), false);
  assert.equal(fs.existsSync(path.join(fwResources, "en.lproj")), true);
  assert.equal(fs.existsSync(path.join(fwResources, "zh_CN.lproj")), true);
});

test("pruneMacAppLocales refuses paths outside appOutDir, traversal filenames, symlinks, and missing en.lproj", async (t) => {
  const workspace = makeTempDir(t);
  const outDir = path.join(workspace, "out");
  const outsideDir = path.join(workspace, "outside");
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const outsideSecret = path.join(outsideDir, "secret.txt");
  fs.writeFileSync(outsideSecret, "do-not-delete");

  // 1. App path outside appOutDir
  const outsideApp = makeMockMacApp(outsideDir, "Escape").appPath;
  assert.throws(
    () => pruneLocales.pruneMacAppLocales({ appPath: outsideApp, appOutDir: outDir }),
    /outside appOutDir/i,
  );
  assert.equal(fs.existsSync(path.join(outsideApp, "Contents", "Resources", "fr.lproj")), true);

  // 2. Traversal productFilename in afterPack
  await assert.rejects(
    pruneLocales({
      electronPlatformName: "darwin",
      appOutDir: outDir,
      packager: { appInfo: { productFilename: "../outside/Escape" } },
    }),
    /unsafe productFilename/i,
  );

  // 3. Symlinked .app bundle pointing outside appOutDir
  const symlinkApp = path.join(outDir, "Linked.app");
  fs.symlinkSync(outsideApp, symlinkApp);
  assert.throws(
    () => pruneLocales.pruneMacAppLocales({ appPath: symlinkApp, appOutDir: outDir }),
    /symlink/i,
  );
  fs.unlinkSync(symlinkApp);

  // 4. Symlinked .lproj entry inside framework Resources pointing outside appOutDir
  const { appPath: symEntryApp, fwResources: symEntryFw } = makeMockMacApp(outDir, "SymEntry");
  fs.symlinkSync(outsideDir, path.join(symEntryFw, "evil.lproj"));
  assert.throws(
    () => pruneLocales.pruneMacAppLocales({ appPath: symEntryApp, appOutDir: outDir }),
    /symlinked locale entry/i,
  );
  // Fail-closed: neither outside secret nor fr.lproj was mutated
  assert.equal(fs.readFileSync(outsideSecret, "utf8"), "do-not-delete");
  assert.equal(fs.existsSync(path.join(symEntryFw, "fr.lproj")), true);

  // 5. Symlink nested inside an unused .lproj directory
  const { appPath: nestedSymApp, fwResources: nestedSymFw } = makeMockMacApp(outDir, "NestedSym");
  fs.symlinkSync(outsideSecret, path.join(nestedSymFw, "fr.lproj", "escape-link"));
  assert.throws(
    () => pruneLocales.pruneMacAppLocales({ appPath: nestedSymApp, appOutDir: outDir }),
    /containing symlink/i,
  );
  assert.equal(fs.readFileSync(outsideSecret, "utf8"), "do-not-delete");
  assert.equal(fs.existsSync(path.join(nestedSymFw, "de.lproj")), true);

  // 6. Symlinked Resources directory pointing outside appOutDir
  const symResApp = path.join(outDir, "SymRes.app");
  fs.mkdirSync(path.join(symResApp, "Contents"), { recursive: true });
  fs.symlinkSync(outsideDir, path.join(symResApp, "Contents", "Resources"));
  assert.throws(
    () => pruneLocales.pruneMacAppLocales({ appPath: symResApp, appOutDir: outDir }),
    /refusing to traverse symlink/i,
  );
  assert.equal(fs.readFileSync(outsideSecret, "utf8"), "do-not-delete");

  // 7. Missing required en.lproj fails closed
  const { appPath: noEnApp, fwResources: noEnFw } = makeMockMacApp(outDir, "NoEnglish");
  fs.rmSync(path.join(noEnFw, "en.lproj"), { recursive: true, force: true });
  assert.throws(
    () => pruneLocales.pruneMacAppLocales({ appPath: noEnApp, appOutDir: outDir }),
    /required en\.lproj is missing/i,
  );
  assert.equal(fs.existsSync(path.join(noEnFw, "fr.lproj")), true);
});

test("pruneMacAppLocales works when appOutDir traverses a parent symlink (macOS /tmp -> /private/tmp) while still refusing symlinked .app", (t) => {
  const workspace = makeTempDir(t);
  const realOutDir = path.join(workspace, "private-tmp");
  const aliasOutDir = path.join(workspace, "tmp-alias");
  const outsideDir = path.join(workspace, "outside");
  fs.mkdirSync(realOutDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.symlinkSync(realOutDir, aliasOutDir);

  makeMockMacApp(realOutDir, "Feynest");
  const viaAliasApp = path.join(aliasOutDir, "Feynest.app");
  const res = pruneLocales.pruneMacAppLocales({ appPath: viaAliasApp, appOutDir: aliasOutDir });
  assert.equal(res.removedCount, 16);
  assert.equal(fs.existsSync(path.join(realOutDir, "Feynest.app", "Contents", "Resources", "fr.lproj")), false);
  assert.equal(fs.existsSync(path.join(realOutDir, "Feynest.app", "Contents", "Resources", "en.lproj")), true);

  // Symlinked .app inside the aliased appOutDir is still strictly refused
  const outsideApp = makeMockMacApp(outsideDir, "Outside").appPath;
  const linkedApp = path.join(realOutDir, "Linked.app");
  fs.symlinkSync(outsideApp, linkedApp);
  assert.throws(
    () => pruneLocales.pruneMacAppLocales({ appPath: path.join(aliasOutDir, "Linked.app"), appOutDir: aliasOutDir }),
    /symlinked app bundle/i,
  );
  assert.equal(fs.existsSync(path.join(outsideApp, "Contents", "Resources", "fr.lproj")), true);
});

// ── 2. Packaging Hooks, Budgets & Hardening Invariants ──────────────────────

test("afterPack wiring, lowered size limits, offline memory engine, and Electron hardening remain intact", () => {
  const afterPackSrc = fs.readFileSync(
    path.join(ROOT, "scripts", "check-curator-runtime-package.cjs"),
    "utf8",
  );
  const pruneIdx = afterPackSrc.indexOf("await pruneElectronLocales(context)");
  const sizeIdx = afterPackSrc.indexOf("await packageSize(context)");
  const memIdx = afterPackSrc.indexOf("await memoryEnginePackage(context)");
  const mcpIdx = afterPackSrc.indexOf("checkPackagedConnector(context)");
  const daemonIdx = afterPackSrc.indexOf("checkPackagedWorkerDaemonHelper(context)");

  assert.ok(memIdx >= 0, "afterPack must still verify memory-engine");
  assert.ok(pruneIdx > memIdx, "pruneElectronLocales must run after memory-engine verification");
  assert.ok(sizeIdx > pruneIdx, "packageSize must run after pruneElectronLocales");
  assert.ok(mcpIdx > sizeIdx && daemonIdx > sizeIdx, "hardening checks must remain in afterPack");

  // Lowered macOS .app budgets reflect the ~45 MiB locale + minification diet
  const MB = 1024 * 1024;
  assert.ok(pkgSize.DEFAULT_LIMITS.maxAppBytesArm64 <= 315 * MB);
  assert.ok(pkgSize.DEFAULT_LIMITS.maxAppBytesX64 <= 345 * MB);

  // Minified ESM import extraction catches both spaced and whitespace-stripped imports
  const minifiedSample =
    'import"adm-zip";import{WebSocket as w}from"ws";import*as pty from"node-pty";import sdk from"@anthropic-ai/sdk";';
  assert.deepEqual(pkgSize.extractExternalPackages(minifiedSample), [
    "@anthropic-ai/sdk",
    "adm-zip",
    "node-pty",
    "ws",
  ]);

  // Hardening fuses and bundled offline memory engine config remain intact
  assert.deepEqual(hardening.EXPECTED_FUSES, {
    RunAsNode: "0",
    EnableCookieEncryption: "1",
    EnableNodeOptionsEnvironmentVariable: "0",
    EnableNodeCliInspectArguments: "0",
  });
  const builderYml = fs.readFileSync(path.join(ROOT, "electron-builder.yml"), "utf8");
  assert.match(builderYml, /afterPack:\s*scripts\/check-curator-runtime-package\.cjs/);
  assert.match(builderYml, /from:\s*resources\/memory-engine\/model/);
  assert.match(builderYml, /runAsNode:\s*false/);
  assert.match(builderYml, /enableCookieEncryption:\s*true/);
});

test("auditMacApp rejects unpruned Electron locales and passes once pruneMacAppLocales runs", (t) => {
  const outDir = makeTempDir(t);
  const { appPath, appResources } = makeMockMacApp(outDir, "Feynest");

  // Write a minimal valid Electron ASAR header containing required runtime externals
  const headerObj = {
    files: {
      dist: { files: { "index.html": { size: 128, offset: "0" } } },
      "dist-electron": { files: { "main.js": { size: 128, offset: "128" } } },
      node_modules: {
        files: {
          "@anthropic-ai": { files: { sdk: { files: { "index.js": { size: 1024, offset: "256" } } } } },
          "adm-zip": { files: { "index.js": { size: 1024, offset: "1280" } } },
          "node-pty": { files: { "index.js": { size: 1024, offset: "2304" } } },
          ws: { files: { "index.js": { size: 1024, offset: "3328" } } },
        },
      },
    },
  };
  const jsonBuf = Buffer.from(JSON.stringify(headerObj), "utf8");
  const pre = Buffer.alloc(16);
  pre.writeUInt32LE(4, 0);
  pre.writeUInt32LE(jsonBuf.length + 8, 4);
  pre.writeUInt32LE(jsonBuf.length + 4, 8);
  pre.writeUInt32LE(jsonBuf.length, 12);
  fs.writeFileSync(path.join(appResources, "app.asar"), Buffer.concat([pre, jsonBuf]));

  // Before pruning: auditMacApp catches unpruned locales
  const before = pkgSize.auditMacApp(appPath, { arch: "arm64", projectDir: ROOT });
  assert.ok(before.report.unexpectedLocales.length > 0);
  assert.ok(
    before.errors.some((e: string) => /unpruned Electron locale/i.test(e)),
    `Expected unpruned locale error, got: ${before.errors.join("; ")}`,
  );

  // After pruning: auditMacApp passes cleanly
  pruneLocales.pruneMacAppLocales({ appPath, appOutDir: outDir });
  const after = pkgSize.auditMacApp(appPath, { arch: "arm64", projectDir: ROOT });
  assert.deepEqual(after.report.unexpectedLocales, []);
  assert.deepEqual(after.errors, []);
});

// ── 3. Minified Main-Process & Preload Bundle Verification ──────────────────

test("esbuild minification stays compatible with optional-peer-dep throw check, external scanning, mock-auth patching, and dev-mode gating", (t) => {
  // 1. findViteOptionalPeerDepThrows catches esbuild-minified single-quote, double-quote, and backtick throws
  const peerDepSource = [
    'if (globalThis.__a) throw new Error(`Could not resolve "bufferutil" imported by "ws". Is it installed?`);',
    'if (globalThis.__b) throw new Error("Could not resolve \\"utf-8-validate\\" imported by \\"ws\\".");',
  ].join("\n");
  const minifiedPeerDep = esbuildTransformSync(peerDepSource, {
    loader: "js",
    format: "esm",
    target: "node20",
    minify: true,
  }).code;
  // Confirm esbuild really rewrote the template literal into single quotes
  assert.ok(minifiedPeerDep.includes("'Could not resolve \"bufferutil\" imported by \"ws\""));

  const tmpDir = makeTempDir(t, "fw-t10-peer-dep-");
  fs.writeFileSync(path.join(tmpDir, "main.js"), minifiedPeerDep, "utf8");
  fs.writeFileSync(
    path.join(tmpDir, "double-quoted.js"),
    'throw new Error("Could not resolve \\"fsevents\\" imported by \\"chokidar\\".");\n',
    "utf8",
  );
  const hits = pkgSize.findViteOptionalPeerDepThrows(tmpDir);
  assert.equal(hits.length, 3);
  assert.ok(hits.some((h: string) => /bufferutil.*ws/.test(h)));
  assert.ok(hits.some((h: string) => /utf-8-validate.*ws/.test(h)));
  assert.ok(hits.some((h: string) => /fsevents.*chokidar/.test(h)));

  // 2. Minified ESM imports + mock auth pattern remain parseable and patchable
  const syntheticMain = [
    'import path from "path";',
    'import AdmZip from "adm-zip";',
    'import * as pty from "node-pty";',
    'import Anthropic from "@anthropic-ai/sdk";',
    'import WebSocket from "ws";',
    'let FEYNEST_DIR = "/tmp/feynest";',
    'export function setDir(d) { FEYNEST_DIR = d; }',
    'const isDev = !!process.env.VITE_DEV_SERVER_URL;',
    'const SUPABASE_URL = "";',
    'const SUPABASE_ANON_KEY = "";',
    'const AUTH_FILE = path.join(FEYNEST_DIR, "auth.json");',
    'export function boot() { return [isDev, SUPABASE_URL, SUPABASE_ANON_KEY, AUTH_FILE, AdmZip, pty, Anthropic, WebSocket]; }',
  ].join("\n");
  const minifiedMain = esbuildTransformSync(syntheticMain, {
    loader: "js",
    format: "esm",
    target: "node20",
    minify: true,
  }).code;

  assert.deepEqual(pkgSize.extractExternalPackages(minifiedMain), [
    "@anthropic-ai/sdk",
    "adm-zip",
    "node-pty",
    "ws",
  ]);
  const patched = patchMainBundleForMockAuth(minifiedMain, "http://127.0.0.1:45678", "t10-mock-key");
  assert.equal(patched.patched, true);
  assert.ok(patched.source.includes("http://127.0.0.1:45678"));
  assert.ok(patched.source.includes("t10-mock-key"));

  const patchedFile = path.join(tmpDir, "synthetic-patched.mjs");
  fs.writeFileSync(patchedFile, patched.source, "utf8");
  execFileSync(process.execPath, ["--check", patchedFile], { stdio: "pipe" });

  // 3. vite.config.ts gates minifyElectronEsmChunks on production builds and skips watchMode
  const viteConfigSrc = fs.readFileSync(path.join(ROOT, "vite.config.ts"), "utf8");
  assert.match(viteConfigSrc, /\.\.\.\(isBuild \? \[minifyElectronEsmChunks\(\)\] : \[\]\)/);
  assert.match(viteConfigSrc, /if \(this\.meta\.watchMode\) return;/);
});

test("minified dist-electron bundles pass node --check, shrink < 3.5 MB, and stay compatible with weight-bench mock auth", (t) => {
  const distElectron = path.join(ROOT, "dist-electron");
  const mainEntry = path.join(distElectron, "main.js");
  const rendererIndex = path.join(ROOT, "dist", "index.html");
  if (!fs.existsSync(mainEntry) || !fs.existsSync(rendererIndex)) {
    t.skip("production build outputs (dist-electron/main.js and dist/index.html) are absent; run pnpm build to verify");
    return;
  }

  const preloadPath = path.join(distElectron, "preload.cjs");
  if (fs.existsSync(preloadPath)) {
    const preloadLineCount = fs.readFileSync(preloadPath, "utf8").split("\n").length;
    if (preloadLineCount > 200) {
      t.skip(`dist-electron appears to be an unminified dev build (preload.cjs has ${preloadLineCount} lines); run pnpm build to verify`);
      return;
    }
  }

  // Every emitted JS/CJS file in dist-electron passes Node syntax check
  const electronScripts = fs
    .readdirSync(distElectron)
    .filter((f) => f.endsWith(".js") || f.endsWith(".cjs"));
  assert.ok(electronScripts.includes("main.js"));
  assert.ok(electronScripts.includes("preload.cjs"));
  assert.ok(electronScripts.includes("memory-worker.cjs"));
  assert.ok(electronScripts.includes("worker-daemon.cjs"));
  assert.ok(electronScripts.includes("browser-observer-preload.cjs"));

  for (const file of electronScripts) {
    execFileSync(process.execPath, ["--check", path.join(distElectron, file)], { stdio: "pipe" });
  }

  // weight-bench bundle scanner accurately resolves static main entry chunk and confirms minification
  const bundleWeight = measureBundleWeight(ROOT);
  assert.ok(
    bundleWeight.mainEntryJsBytes > 2_000_000,
    `Expected measureBundleWeight to resolve main static entry chunk (> 2 MB), got ${bundleWeight.mainEntryJsBytes} B`,
  );
  assert.ok(
    bundleWeight.mainEntryJsBytes < 3_500_000,
    `Expected minified main static entry < 3.5 MB (was 4.56 MB), got ${bundleWeight.mainEntryJsMb} MB`,
  );
  assert.ok(
    bundleWeight.mainTotalJsBytes < 5_100_000,
    `Expected minified dist-electron total < 5.1 MB (was 6.80 MB; raised from 5.0 MB for Wave 1+2 craft & trust upgrades), got ${bundleWeight.mainTotalJsMb} MB`,
  );

  // Offline mock auth regex in eval/perf/weight-bench.mjs still matches minified main bundle cleanly
  const mainBundleCandidates = electronScripts.filter(
    (f) => f === "main.js" || (f.startsWith("main-") && f.endsWith(".js")),
  );
  let matchedFile: string | null = null;
  let patchedSource = "";
  for (const candidate of mainBundleCandidates) {
    const src = fs.readFileSync(path.join(distElectron, candidate), "utf8");
    const patched = patchMainBundleForMockAuth(src, "http://127.0.0.1:45678", "t10-mock-key");
    if (patched.patched) {
      matchedFile = candidate;
      patchedSource = patched.source;
      break;
    }
  }
  assert.ok(
    matchedFile !== null,
    `patchMainBundleForMockAuth did not match any minified main bundle (${mainBundleCandidates.join(", ")})`,
  );
  assert.ok(patchedSource.includes("http://127.0.0.1:45678"));
  assert.ok(patchedSource.includes("t10-mock-key"));

  // Patched minified bundle remains syntactically valid ESM
  const scratchDir = makeTempDir(t, "fw-t10-auth-patch-");
  const patchedFile = path.join(scratchDir, "main-patched.mjs");
  fs.writeFileSync(patchedFile, patchedSource, "utf8");
  execFileSync(process.execPath, ["--check", patchedFile], { stdio: "pipe" });

  // External package scanning and optional-peer-dep throw check remain clean
  const externals = pkgSize.collectDistElectronExternals(distElectron);
  for (const required of ["@anthropic-ai/sdk", "adm-zip", "node-pty", "ws"]) {
    assert.ok(externals.includes(required), `Minified dist-electron lost external detection for ${required}`);
  }
  assert.deepEqual(pkgSize.findViteOptionalPeerDepThrows(distElectron), []);

  // Minified CLI & bridge outputs remain valid ESM with preserved shebangs
  const cliTargets = [
    path.join(ROOT, "dist-cli", "feyn.js"),
    path.join(ROOT, "dist-cli", "axiom.js"),
    path.join(ROOT, "dist-cli", "browse.js"),
    path.join(ROOT, "dist-cli", "agent-shims", "claude.js"),
    path.join(ROOT, "dist-cli", "agent-shims", "codex.js"),
    path.join(ROOT, "dist-cli", "agent-shims", "opencode.js"),
    path.join(ROOT, "dist-cli", "agent-shims", "agy.js"),
    path.join(ROOT, "feynest-bridge", "dist", "feynest-bridge.js"),
  ];
  for (const target of cliTargets) {
    assert.equal(fs.existsSync(target), true, `Missing built CLI/bridge artifact: ${target}`);
    const firstLine = fs.readFileSync(target, "utf8").split("\n", 1)[0];
    assert.equal(firstLine, "#!/usr/bin/env node", `Missing shebang in ${target}`);
    execFileSync(process.execPath, ["--check", target], { stdio: "pipe" });
  }
});
