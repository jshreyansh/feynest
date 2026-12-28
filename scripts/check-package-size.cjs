#!/usr/bin/env node
/**
 * Packaging manifest audit & release size gate for Feynest.
 *
 * Runs automatically from `afterPack` (scripts/check-curator-runtime-package.cjs)
 * and standalone against any built `.app` bundle:
 *   node scripts/check-package-size.cjs /path/to/Feynest.app
 *
 * Enforces three invariants:
 * 1. Strict node_modules allowlist inside app.asar: Vite-bundled UI libraries
 *    and dead/dev packages must never leak back into the shipped app.
 * 2. Startup safety: every non-builtin external import in dist-electron/*.js
 *    must exist inside app.asar's node_modules (prevents ERR_MODULE_NOT_FOUND).
 * 3. Hard size ceilings for node_modules inside app.asar and the whole .app.
 */
const fs = require("node:fs");
const path = require("node:path");
const { builtinModules } = require("node:module");
const { findUnexpectedLocales } = require("./prune-electron-locales.cjs");

const MB = 1024 * 1024;
const BUILTINS = new Set([
  "electron",
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]);

/**
 * UI, build, test, or dead packages that are bundled by Vite or dev-only and
 * must never be shipped inside app.asar's node_modules.
 */
const BANNED_PACKAGES = new Set([
  "@aws-sdk/client-s3",
  "@assistant-ui/react",
  "@codemirror/state",
  "@codemirror/view",
  "@monaco-editor/react",
  "@pierre/trees",
  "@wterm/core",
  "@wterm/dom",
  "@wterm/ghostty",
  "@wterm/react",
  "@xterm/addon-fit",
  "@xterm/addon-image",
  "@xterm/addon-search",
  "@xterm/addon-serialize",
  "@xterm/addon-web-links",
  "@xterm/addon-webgl",
  "@xterm/xterm",
  "@xyflow/react",
  "esbuild",
  "geist",
  "lucide-react",
  "monaco-editor",
  "playwright",
  "playwright-core",
  "radix-ui",
  "react",
  "react-dom",
  "tailwindcss",
  "typescript",
  "vite",
]);

/** Budgets (bytes). Update only with an explicit architecture decision.
 * Lowered by 45 MiB in Featherweight Feynest Wave 1 (Track T10) after pruning
 * unused Electron `.lproj` packs (~44 MiB) and minifying main-process bundles (~2 MiB). */
const DEFAULT_LIMITS = {
  maxAsarNodeModulesBytes: 25 * MB,
  maxAppBytesArm64: 315 * MB,
  maxAppBytesX64: 345 * MB,
};

/** Reads the JSON directory header from an Electron .asar archive. */
function readAsarHeader(asarPath) {
  const fd = fs.openSync(asarPath, "r");
  try {
    const pre = Buffer.alloc(16);
    fs.readSync(fd, pre, 0, 16, 0);
    // Electron ASAR pickle header: [u32 dataSize=4, u32 headerSize, u32 headerPayloadSize, u32 jsonByteLength]
    const jsonByteLength = pre.readUInt32LE(12);
    if (!Number.isFinite(jsonByteLength) || jsonByteLength <= 0 || jsonByteLength > 100 * MB) {
      throw new Error(`Invalid ASAR header length (${jsonByteLength}) in ${asarPath}`);
    }
    const jsonBuf = Buffer.alloc(jsonByteLength);
    fs.readSync(fd, jsonBuf, 0, jsonByteLength, 16);
    return JSON.parse(jsonBuf.toString("utf8"));
  } finally {
    fs.closeSync(fd);
  }
}

function sumNodeBytes(node) {
  if (!node || typeof node !== "object") return 0;
  if (typeof node.size === "number") return node.unpacked ? 0 : node.size;
  if (!node.files || typeof node.files !== "object") return 0;
  let total = 0;
  for (const child of Object.values(node.files)) total += sumNodeBytes(child);
  return total;
}

/** Enumerates top-level package names (handling @scope/pkg) inside app.asar node_modules. */
function listAsarNodeModules(header) {
  const nm = header?.files?.node_modules?.files;
  if (!nm || typeof nm !== "object") return [];
  const pkgs = [];
  for (const [name, entry] of Object.entries(nm)) {
    if (name.startsWith(".")) continue;
    if (name.startsWith("@") && entry?.files) {
      for (const [sub, subEntry] of Object.entries(entry.files)) {
        pkgs.push({ name: `${name}/${sub}`, bytes: sumNodeBytes(subEntry) });
      }
    } else {
      pkgs.push({ name, bytes: sumNodeBytes(entry) });
    }
  }
  pkgs.sort((a, b) => b.bytes - a.bytes);
  return pkgs;
}

function summarizeAsarHeader(header) {
  const files = header?.files ?? {};
  const nodeModules = listAsarNodeModules(header);
  return {
    totalPackedBytes: sumNodeBytes(header),
    distBytes: sumNodeBytes(files.dist),
    distElectronBytes: sumNodeBytes(files["dist-electron"]),
    nodeModulesBytes: sumNodeBytes(files.node_modules),
    nodeModuleCount: nodeModules.length,
    nodeModules,
  };
}

/** Extracts top-level non-builtin package names imported by a built JS string. */
function extractExternalPackages(jsSource) {
  const pkgs = new Set();
  const add = (spec) => {
    if (!spec || spec.startsWith(".") || spec.startsWith("/") || BUILTINS.has(spec)) return;
    const pkg = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
    if (!BUILTINS.has(pkg)) pkgs.add(pkg);
  };
  // Matches both unminified (`import x from "pkg"`) and minified (`import"pkg"`, `import{x}from"pkg"`, `import*as x from"pkg"`).
  for (const m of jsSource.matchAll(/(?:^|[;\n])\s*import(?:\s+|(?=["'{*]))(?:[^"';]*?\bfrom\s*)?["']([^"']+)["']/g)) {
    add(m[1]);
  }
  for (const m of jsSource.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
    add(m[1]);
  }
  // Ignore property calls like JXA `ObjC.import("AppKit")`, while catching JS dynamic `import("pkg")`.
  for (const m of jsSource.matchAll(/(?<![.\w$])import\(\s*["']([^"']+)["']\s*\)/g)) {
    add(m[1]);
  }
  return [...pkgs].sort();
}

/** Scans built dist-electron/*.{js,cjs,mjs} for Vite's top-level optional-peer-dep throws (which crash Electron on load). */
function findViteOptionalPeerDepThrows(distElectronDir) {
  const hits = [];
  if (!fs.existsSync(distElectronDir)) return hits;
  const re = /throw new Error\(\s*[`'"]Could not resolve \\?"([^"\\]+)\\?" imported by \\?"([^"\\]+)\\?"/g;
  for (const entry of fs.readdirSync(distElectronDir)) {
    if (!/\.(js|cjs|mjs)$/.test(entry)) continue;
    const src = fs.readFileSync(path.join(distElectronDir, entry), "utf8");
    for (const m of src.matchAll(re)) {
      hits.push(`${entry}: unresolved optional peer dep "${m[1]}" imported by "${m[2]}"`);
    }
  }
  return hits;
}

/** Reads every built dist-electron/*.{js,cjs,mjs} from a directory and returns required runtime packages. */
function collectDistElectronExternals(distElectronDir) {
  const required = new Set();
  if (!fs.existsSync(distElectronDir)) return [];
  for (const entry of fs.readdirSync(distElectronDir)) {
    if (!/\.(js|cjs|mjs)$/.test(entry)) continue;
    const src = fs.readFileSync(path.join(distElectronDir, entry), "utf8");
    for (const pkg of extractExternalPackages(src)) {
      // Optional Ajv validator paths inside bundled @modelcontextprotocol/sdk are guarded by try/catch.
      if (pkg === "ajv" || pkg === "ajv-formats") continue;
      required.add(pkg);
    }
  }
  return [...required].sort();
}

function dirBytes(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {}
      }
    }
  }
  return total;
}

/** Validates packed node_modules against banned list, required runtime externals, and byte budget. */
function validateAsarPackages({ summary, requiredExternals, maxNodeModulesBytes = DEFAULT_LIMITS.maxAsarNodeModulesBytes }) {
  const errors = [];
  const present = new Set(summary.nodeModules.map((p) => p.name));

  const leaked = summary.nodeModules.filter((p) => BANNED_PACKAGES.has(p.name));
  if (leaked.length > 0) {
    errors.push(
      `Banned UI/dev/dead packages leaked into app.asar/node_modules: ${leaked.map((p) => `${p.name} (${(p.bytes / MB).toFixed(1)} MB)`).join(", ")}`,
    );
  }

  const missing = requiredExternals.filter((pkg) => !present.has(pkg));
  if (missing.length > 0) {
    errors.push(
      `dist-electron imports external packages missing from app.asar/node_modules (would crash on startup): ${missing.join(", ")}`,
    );
  }

  if (summary.nodeModulesBytes > maxNodeModulesBytes) {
    const top = summary.nodeModules.slice(0, 8).map((p) => `${p.name}=${(p.bytes / MB).toFixed(1)}MB`).join(", ");
    errors.push(
      `app.asar/node_modules is ${(summary.nodeModulesBytes / MB).toFixed(1)} MB (limit ${(maxNodeModulesBytes / MB).toFixed(0)} MB). Top: ${top}`,
    );
  }

  return errors;
}

function formatMb(bytes) {
  return `${(bytes / MB).toFixed(1)} MB`;
}

/** Audits an unpacked macOS .app bundle and returns { report, errors }. */
function auditMacApp(appPath, options = {}) {
  const arch = options.arch ?? process.arch;
  const projectDir = options.projectDir ?? path.resolve(__dirname, "..");
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };

  const resourcesDir = path.join(appPath, "Contents", "Resources");
  const frameworksDir = path.join(appPath, "Contents", "Frameworks");
  const asarPath = path.join(resourcesDir, "app.asar");
  const unpackedDir = path.join(resourcesDir, "app.asar.unpacked");

  if (!fs.existsSync(asarPath)) {
    return { report: null, errors: [`Missing app.asar at ${asarPath}`] };
  }

  const header = readAsarHeader(asarPath);
  const summary = summarizeAsarHeader(header);
  const distElectronDir = path.join(projectDir, "dist-electron");
  const requiredExternals = collectDistElectronExternals(distElectronDir);
  const optionalPeerDepThrows = findViteOptionalPeerDepThrows(distElectronDir);

  const errors = validateAsarPackages({
    summary,
    requiredExternals,
    maxNodeModulesBytes: limits.maxAsarNodeModulesBytes,
  });
  for (const hit of optionalPeerDepThrows) {
    errors.push(`dist-electron contains a top-level Vite optional-peer-dep throw (would crash on startup; mark the parent package external in vite.config.ts): ${hit}`);
  }

  const unexpectedLocales = findUnexpectedLocales(appPath);
  if (unexpectedLocales.length > 0) {
    const sample = unexpectedLocales.slice(0, 6).join(", ");
    errors.push(
      `Packaged .app still contains ${unexpectedLocales.length} unpruned Electron locale dir(s) (expected prune-electron-locales.cjs in afterPack): ${sample}${unexpectedLocales.length > 6 ? ", ..." : ""}`,
    );
  }

  const appBytes = dirBytes(appPath);
  const frameworksBytes = dirBytes(frameworksDir);
  const asarBytes = fs.statSync(asarPath).size;
  const unpackedBytes = dirBytes(unpackedDir);
  const memoryEngineBytes = dirBytes(path.join(resourcesDir, "memory-engine"));
  const cliBytes = dirBytes(path.join(resourcesDir, "cli"));
  const bridgeBytes = dirBytes(path.join(resourcesDir, "feynest-bridge"));

  const maxAppBytes = arch === "x64" ? limits.maxAppBytesX64 : limits.maxAppBytesArm64;
  if (appBytes > maxAppBytes) {
    errors.push(`Packaged ${arch} .app is ${formatMb(appBytes)} (budget ${formatMb(maxAppBytes)})`);
  }

  const report = {
    arch,
    appBytes,
    frameworksBytes,
    asarBytes,
    unpackedBytes,
    memoryEngineBytes,
    cliBytes,
    bridgeBytes,
    requiredExternals,
    unexpectedLocales,
    asar: summary,
  };
  return { report, errors };
}

function printReport(report) {
  console.log(`packaged app size (${report.arch}): ${formatMb(report.appBytes)}`);
  console.log(`  Frameworks:          ${formatMb(report.frameworksBytes)}`);
  console.log(`  app.asar:            ${formatMb(report.asarBytes)} (dist ${formatMb(report.asar.distBytes)}, dist-electron ${formatMb(report.asar.distElectronBytes)}, node_modules ${formatMb(report.asar.nodeModulesBytes)} across ${report.asar.nodeModuleCount} pkgs)`);
  console.log(`  app.asar.unpacked:   ${formatMb(report.unpackedBytes)}`);
  console.log(`  Resources/memory:    ${formatMb(report.memoryEngineBytes)}`);
  console.log(`  Resources/cli+mcp:   ${formatMb(report.cliBytes + report.bridgeBytes)}`);
  if (report.asar.nodeModules.length > 0) {
    const top = report.asar.nodeModules.slice(0, 6).map((p) => `${p.name} (${formatMb(p.bytes)})`).join(", ");
    console.log(`  Top node_modules:    ${top}`);
  }
}

async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;
  const arch = context.arch === 3 ? "arm64" : context.arch === 1 ? "x64" : null;
  if (!arch) throw new Error("package size check: unsupported Mac architecture");
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const { report, errors } = auditMacApp(appPath, {
    arch,
    projectDir: context.packager.projectDir,
  });
  if (report) printReport(report);
  if (errors.length > 0) {
    throw new Error(`Package size/allowlist check failed:\n- ${errors.join("\n- ")}`);
  }
}

if (require.main === module) {
  const target = process.argv[2];
  if (!target) {
    console.error("Usage: node scripts/check-package-size.cjs <path-to-Feynest.app> [--arch arm64|x64] [--warn-only]");
    process.exit(2);
  }
  const warnOnly = process.argv.includes("--warn-only");
  const archIdx = process.argv.indexOf("--arch");
  const arch = archIdx >= 0 ? process.argv[archIdx + 1] : process.arch;
  const { report, errors } = auditMacApp(path.resolve(target), { arch });
  if (report) printReport(report);
  if (errors.length > 0) {
    console.error(`\nPackage check found ${errors.length} issue(s):\n- ${errors.join("\n- ")}`);
    if (!warnOnly) process.exit(1);
  } else {
    console.log("\nPackage size & allowlist check passed.");
  }
}

module.exports = afterPack;
module.exports.BANNED_PACKAGES = BANNED_PACKAGES;
module.exports.DEFAULT_LIMITS = DEFAULT_LIMITS;
module.exports.readAsarHeader = readAsarHeader;
module.exports.summarizeAsarHeader = summarizeAsarHeader;
module.exports.extractExternalPackages = extractExternalPackages;
module.exports.collectDistElectronExternals = collectDistElectronExternals;
module.exports.findViteOptionalPeerDepThrows = findViteOptionalPeerDepThrows;
module.exports.validateAsarPackages = validateAsarPackages;
module.exports.auditMacApp = auditMacApp;
