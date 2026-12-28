#!/usr/bin/env node
/**
 * Packaging diet hook: prunes unused Chromium/Electron `.lproj` localization
 * directories from a macOS `.app` bundle before fuses and code signing.
 *
 * Locked product decision (Featherweight Feynest Wave 1 / Track T10):
 * - Keep only Feynest's supported locales (English & Chinese + Base.lproj).
 * - Keep the offline memory engine, V8 snapshots, ICU data, and all Electron
 *   security fuses / entitlements 100% untouched.
 * - Refuse any symlink traversal or paths escaping `context.appOutDir`.
 *
 * Runs automatically from `afterPack` (`scripts/check-curator-runtime-package.cjs`)
 * before `scripts/check-package-size.cjs`, `@electron/fuses`, and `mac.sign`.
 */
const fs = require("node:fs");
const path = require("node:path");

const MB = 1024 * 1024;

/** Strict allowlist matching Feynest's supported UI locales (`en` and `zh`). */
const ALLOWED_LPROJ_DIRS = Object.freeze(
  new Set([
    "Base.lproj",
    "en.lproj",
    "en_US.lproj",
    "en_GB.lproj",
    "zh_CN.lproj",
    "zh_TW.lproj",
    "zh-Hans.lproj",
    "zh-Hant.lproj",
  ]),
);

/**
 * Relative directory paths inside a macOS `.app` bundle that contain `.lproj`
 * locale bundles. Explicitly targets `Versions/A/Resources` (real directory)
 * rather than the top-level `Resources` framework symlink.
 */
const MAC_LOCALE_RESOURCE_DIRS = Object.freeze([
  ["Contents", "Frameworks", "Electron Framework.framework", "Versions", "A", "Resources"],
  ["Contents", "Resources"],
]);

/** Returns true iff `candidate` is strictly inside `root` (never equal, never escaping). */
function isPathStrictlyInside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Rejects product filenames containing path separators or traversal segments. */
function assertSafeFilename(filename, label = "productFilename") {
  if (
    typeof filename !== "string" ||
    filename.length === 0 ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("\0") ||
    filename === "." ||
    filename === ".." ||
    filename.includes("..")
  ) {
    throw new Error(`locale diet: unsafe ${label}: ${String(filename)}`);
  }
}

/**
 * Resolves a real directory under `rootReal` while verifying that no component
 * along `segments` is a symlink and that the resolved path stays inside `rootReal`.
 * Returns `null` if any segment does not exist.
 */
function resolveContainedRealSubdir(rootReal, segments) {
  let current = rootReal;
  for (const seg of segments) {
    current = path.join(current, seg);
    let st;
    try {
      st = fs.lstatSync(current);
    } catch (err) {
      if (err && err.code === "ENOENT") return null;
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw new Error(`locale diet: refusing to traverse symlink inside app bundle: ${current}`);
    }
    if (!st.isDirectory()) {
      throw new Error(`locale diet: expected directory inside app bundle: ${current}`);
    }
  }
  const resolved = fs.realpathSync(current);
  if (!isPathStrictlyInside(rootReal, resolved)) {
    throw new Error(`locale diet: resource directory escapes app bundle: ${resolved}`);
  }
  return resolved;
}

/**
 * Validates that a `.lproj` directory and every descendant are real (no symlinks)
 * and contained within `parentReal`, returning total logical bytes inside it.
 */
function measureAndValidateLocaleDir(entryPath, parentReal) {
  const topStat = fs.lstatSync(entryPath);
  if (topStat.isSymbolicLink()) {
    throw new Error(`locale diet: refusing to prune symlinked locale entry: ${entryPath}`);
  }
  if (!topStat.isDirectory()) {
    return null;
  }
  const entryReal = fs.realpathSync(entryPath);
  if (!isPathStrictlyInside(parentReal, entryReal)) {
    throw new Error(`locale diet: locale directory escapes resource directory: ${entryPath}`);
  }

  let bytes = 0;
  const stack = [entryReal];
  while (stack.length > 0) {
    const cur = stack.pop();
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    for (const child of entries) {
      const childPath = path.join(cur, child.name);
      const st = fs.lstatSync(childPath);
      if (st.isSymbolicLink()) {
        throw new Error(`locale diet: refusing to prune locale directory containing symlink: ${childPath}`);
      }
      if (st.isDirectory()) {
        const childReal = fs.realpathSync(childPath);
        if (!isPathStrictlyInside(entryReal, childReal)) {
          throw new Error(`locale diet: nested directory escapes locale root: ${childPath}`);
        }
        stack.push(childReal);
      } else if (st.isFile()) {
        bytes += st.size;
      }
    }
  }
  return { entryReal, bytes };
}

/** Validates `appPath` is a real directory strictly contained within `appOutDir`. */
function resolveContainedAppPath(appPath, appOutDir) {
  if (typeof appOutDir !== "string" || appOutDir.length === 0) {
    throw new Error("locale diet: appOutDir is required");
  }
  if (typeof appPath !== "string" || appPath.length === 0) {
    throw new Error("locale diet: appPath is required");
  }
  const resolvedOutDir = path.resolve(appOutDir);
  const resolvedAppPath = path.resolve(appPath);
  if (!isPathStrictlyInside(resolvedOutDir, resolvedAppPath)) {
    throw new Error(`locale diet: refusing to touch app path outside appOutDir (${resolvedAppPath} not inside ${resolvedOutDir})`);
  }

  const outReal = fs.realpathSync(resolvedOutDir);
  const outStat = fs.lstatSync(outReal);
  if (!outStat.isDirectory()) {
    throw new Error(`locale diet: appOutDir is not a directory: ${resolvedOutDir}`);
  }

  const appStat = fs.lstatSync(resolvedAppPath);
  if (appStat.isSymbolicLink()) {
    throw new Error(`locale diet: refusing to prune symlinked app bundle: ${resolvedAppPath}`);
  }
  if (!appStat.isDirectory()) {
    throw new Error(`locale diet: app bundle is not a directory: ${resolvedAppPath}`);
  }
  const appReal = fs.realpathSync(resolvedAppPath);
  if (!isPathStrictlyInside(outReal, appReal)) {
    throw new Error(`locale diet: resolved app bundle escapes appOutDir (${appReal} not inside ${outReal})`);
  }
  return { outReal, appReal };
}

/**
 * Inspects a macOS `.app` bundle and returns any non-allowlisted `.lproj`
 * directories still present (read-only audit helper for `check-package-size.cjs`).
 */
function findUnexpectedLocales(appPath, options = {}) {
  const allowlist = options.allowedLocales ?? ALLOWED_LPROJ_DIRS;
  const appReal = fs.realpathSync(path.resolve(appPath));
  const unexpected = [];
  for (const segments of MAC_LOCALE_RESOURCE_DIRS) {
    const dir = resolveContainedRealSubdir(appReal, segments);
    if (!dir) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.name.endsWith(".lproj")) continue;
      if (!allowlist.has(entry.name)) {
        unexpected.push(path.relative(appReal, path.join(dir, entry.name)));
      }
    }
  }
  unexpected.sort();
  return unexpected;
}

/**
 * Prunes unused `*.lproj` directories from a macOS `.app` bundle strictly inside
 * `appOutDir`, returning exact removed/kept counts and reclaimed bytes.
 */
function pruneMacAppLocales({ appPath, appOutDir, allowedLocales = ALLOWED_LPROJ_DIRS, dryRun = false }) {
  const { appReal } = resolveContainedAppPath(appPath, appOutDir);

  const removed = [];
  const kept = [];
  const scannedDirs = [];
  let reclaimedBytes = 0;

  for (let idx = 0; idx < MAC_LOCALE_RESOURCE_DIRS.length; idx += 1) {
    const segments = MAC_LOCALE_RESOURCE_DIRS[idx];
    const isFrameworkResources = idx === 0;
    const dir = resolveContainedRealSubdir(appReal, segments);
    if (!dir) continue;
    scannedDirs.push(path.relative(appReal, dir));

    const entries = fs.readdirSync(dir, { withFileTypes: true });
    let dirLprojTotal = 0;
    let dirKeptEn = false;

    // Validate all `.lproj` entries before deleting anything so a bad symlink
    // fails closed without partially mutating the bundle.
    const toRemove = [];
    for (const entry of entries) {
      if (!entry.name.endsWith(".lproj")) continue;
      dirLprojTotal += 1;
      const entryPath = path.join(dir, entry.name);
      const st = fs.lstatSync(entryPath);
      if (st.isSymbolicLink()) {
        throw new Error(`locale diet: refusing to process symlinked locale entry: ${entryPath}`);
      }
      if (!st.isDirectory()) continue;

      const entryReal = fs.realpathSync(entryPath);
      if (!isPathStrictlyInside(dir, entryReal)) {
        throw new Error(`locale diet: locale entry escapes resource directory: ${entryPath}`);
      }

      if (allowedLocales.has(entry.name)) {
        kept.push({ dir: path.relative(appReal, dir), name: entry.name });
        if (entry.name === "en.lproj") dirKeptEn = true;
      } else {
        const validated = measureAndValidateLocaleDir(entryPath, dir);
        if (validated) {
          toRemove.push({
            dir: path.relative(appReal, dir),
            name: entry.name,
            fullPath: validated.entryReal,
            bytes: validated.bytes,
          });
        }
      }
    }

    if (isFrameworkResources && dirLprojTotal > 0 && !dirKeptEn) {
      throw new Error(
        `locale diet: refusing to prune ${dir} because required en.lproj is missing`,
      );
    }

    for (const item of toRemove) {
      if (!dryRun) {
        fs.rmSync(item.fullPath, { recursive: true, force: false });
      }
      removed.push({ dir: item.dir, name: item.name, bytes: item.bytes });
      reclaimedBytes += item.bytes;
    }
  }

  const keptLocaleNames = [...new Set(kept.map((k) => k.name))].sort();
  return {
    appPath: appReal,
    scannedDirs,
    removedCount: removed.length,
    keptCount: kept.length,
    keptLocaleNames,
    removed,
    kept,
    reclaimedBytes,
    reclaimedMb: Math.round((reclaimedBytes / MB) * 100) / 100,
    dryRun,
  };
}

/** electron-builder `afterPack` hook. */
async function afterPack(context) {
  if (!context || context.electronPlatformName !== "darwin") {
    return { skipped: true, reason: "non-darwin" };
  }
  const productFilename = context.packager?.appInfo?.productFilename;
  assertSafeFilename(productFilename, "productFilename");
  const appPath = path.join(context.appOutDir, `${productFilename}.app`);
  const result = pruneMacAppLocales({
    appPath,
    appOutDir: context.appOutDir,
  });
  console.log(
    `packaged locale diet: removed ${result.removedCount} unused .lproj dir(s) ` +
      `(kept ${result.keptCount}: ${result.keptLocaleNames.join(", ") || "none"}), ` +
      `reclaimed ${(result.reclaimedBytes / MB).toFixed(1)} MB`,
  );
  return result;
}

if (require.main === module) {
  const target = process.argv[2];
  if (!target) {
    console.error("Usage: node scripts/prune-electron-locales.cjs <path-to-Feynest.app> [--dry-run]");
    process.exit(2);
  }
  const dryRun = process.argv.includes("--dry-run");
  const resolved = path.resolve(target);
  const result = pruneMacAppLocales({
    appPath: resolved,
    appOutDir: path.dirname(resolved),
    dryRun,
  });
  console.log(
    `${dryRun ? "[dry-run] " : ""}locale diet: removed ${result.removedCount} unused .lproj dir(s) ` +
      `(kept ${result.keptCount}: ${result.keptLocaleNames.join(", ") || "none"}), ` +
      `reclaimed ${(result.reclaimedBytes / MB).toFixed(2)} MB`,
  );
}

module.exports = afterPack;
module.exports.ALLOWED_LPROJ_DIRS = ALLOWED_LPROJ_DIRS;
module.exports.MAC_LOCALE_RESOURCE_DIRS = MAC_LOCALE_RESOURCE_DIRS;
module.exports.isPathStrictlyInside = isPathStrictlyInside;
module.exports.findUnexpectedLocales = findUnexpectedLocales;
module.exports.pruneMacAppLocales = pruneMacAppLocales;
