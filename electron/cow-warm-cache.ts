/**
 * Opt-in Copy-on-Write (APFS `cp -c`) Dependency Warm Cache Pilot (Phase 2 §3.4).
 *
 * Disabled by default (`enabled: false`). When explicitly opted in for a single
 * repository on macOS APFS:
 * - Clones ONLY allowlisted dependency directories (`node_modules`, `.pnpm-store`)
 * - Requires source and target to reside on the exact same volume (`stat.dev`)
 * - Explicitly blocks `.env`, `.env.*`, `.git`, sockets, special device files,
 *   and symlinks resolving outside the repository root.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const ALLOWED_WARM_CACHE_DIRS = ["node_modules", ".pnpm-store"] as const;
export type AllowedWarmCacheDir = (typeof ALLOWED_WARM_CACHE_DIRS)[number];

const ALLOWED_DIR_SET = new Set<string>(ALLOWED_WARM_CACHE_DIRS);

export interface BlockedWarmCacheEntry {
  entry: string;
  reason: string;
}

export interface CowWarmCacheOptions {
  /** Must be explicitly `true`; defaults to `false` (pilot is opt-in only). */
  enabled?: boolean;
  /** Primary repository root containing the warm dependency folders. */
  sourceRepoPath: string;
  /** Newly created worktree root where dependency folders should be cloned. */
  targetWorktreePath: string;
  /** Optional subset of directories to consider; non-allowlisted names are blocked. */
  requestedDirs?: readonly string[];
  /** Override platform for deterministic tests (defaults to `process.platform`). */
  platform?: NodeJS.Platform;
  /** Override low-level clone executor for deterministic tests. */
  execClone?: (sourcePath: string, targetPath: string) => Promise<void>;
}

export interface CowWarmCacheResult {
  ok: boolean;
  skipped: boolean;
  reason?: string;
  clonedDirs: string[];
  skippedEntries: string[];
  blockedEntries: BlockedWarmCacheEntry[];
}

function isEnvSegment(segment: string): boolean {
  return segment === ".env" || segment.startsWith(".env.");
}

/**
 * Checks whether a relative path or directory name is explicitly forbidden
 * from participating in the CoW warm cache.
 */
export function isBlockedWarmCacheEntry(relativePath: string): {
  blocked: boolean;
  reason?: string;
} {
  const normalized = relativePath.replace(/\\/g, "/").trim();
  if (!normalized || normalized === "." || normalized === "..") {
    return { blocked: true, reason: "Invalid relative path." };
  }
  const segments = normalized.split("/").filter(Boolean);
  for (const seg of segments) {
    if (seg === "..") {
      return { blocked: true, reason: "Path traversal outside repository is blocked." };
    }
    if (seg === ".git") {
      return { blocked: true, reason: "Git metadata (.git) is never cloned." };
    }
    if (isEnvSegment(seg)) {
      return { blocked: true, reason: "Environment secret files (.env*) are never cloned." };
    }
  }
  if (!ALLOWED_DIR_SET.has(segments[0])) {
    return {
      blocked: true,
      reason: `Only dependency folders (${ALLOWED_WARM_CACHE_DIRS.join(", ")}) may be cloned.`,
    };
  }
  return { blocked: false };
}

function isInsideRoot(candidatePath: string, rootPath: string): boolean {
  const resolvedRoot = path.resolve(rootPath);
  const resolvedCandidate = path.resolve(candidatePath);
  if (resolvedCandidate === resolvedRoot) return true;
  const prefix = resolvedRoot.endsWith(path.sep)
    ? resolvedRoot
    : `${resolvedRoot}${path.sep}`;
  return resolvedCandidate.startsWith(prefix);
}

/**
 * Recursively inspects a candidate dependency directory before cloning to ensure
 * it contains no `.env*` files, `.git` directories, Unix sockets/FIFOs/devices,
 * or symlinks pointing outside the source repository root.
 */
export function scanDirectoryForBlockedEntries(
  dirPath: string,
  repoRoot: string,
  maxDepth = 8,
): BlockedWarmCacheEntry[] {
  const blocked: BlockedWarmCacheEntry[] = [];
  const realRepoRoot = fs.realpathSync(repoRoot);

  const visit = (currentDir: string, depth: number) => {
    if (depth > maxDepth) {
      blocked.push({ entry: path.relative(repoRoot, currentDir), reason: "Directory exceeds inspection depth; refusing uninspected content." });
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      blocked.push({ entry: path.relative(repoRoot, currentDir), reason: "Directory could not be inspected." });
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(repoRoot, fullPath).replace(/\\/g, "/");

      if (entry.name === ".git") {
        blocked.push({
          entry: relPath,
          reason: "Git metadata (.git) is never cloned.",
        });
        continue;
      }
      if (isEnvSegment(entry.name)) {
        blocked.push({
          entry: relPath,
          reason: "Environment secret files (.env*) are never cloned.",
        });
        continue;
      }

      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(fullPath);
      } catch {
        blocked.push({ entry: relPath, reason: "Entry could not be inspected." });
        continue;
      }

      if (lstat.isSocket() || lstat.isFIFO() || lstat.isBlockDevice() || lstat.isCharacterDevice()) {
        blocked.push({
          entry: relPath,
          reason: "Sockets and special device files are never cloned.",
        });
        continue;
      }

      if (lstat.isSymbolicLink()) {
        try {
          const resolvedTarget = fs.realpathSync(fullPath);
          const targetSegments = path.relative(realRepoRoot, resolvedTarget).split(path.sep);
          if (targetSegments.some((segment) => segment === ".git" || isEnvSegment(segment))) {
            blocked.push({ entry: relPath, reason: "Symlink targets environment secrets or Git metadata." });
          } else if (!isInsideRoot(resolvedTarget, realRepoRoot)) {
            blocked.push({
              entry: relPath,
              reason: "Symlink resolves outside the repository root.",
            });
          }
        } catch {
          blocked.push({
            entry: relPath,
            reason: "Unresolvable symlink is blocked.",
          });
        }
        continue;
      }

      if (lstat.isDirectory()) {
        visit(fullPath, depth + 1);
      }
    }
  };

  visit(dirPath, 0);
  return blocked;
}

async function defaultApfsClone(sourcePath: string, targetPath: string): Promise<void> {
  // `-c` requests APFS clonefile(2) copy-on-write; `-R` clones recursively without following symlinks.
  await execFileAsync("cp", ["-cR", sourcePath, targetPath], {
    encoding: "utf8",
  });
}

/**
 * Clones allowlisted dependency folders (`node_modules`, `.pnpm-store`) from
 * `sourceRepoPath` into `targetWorktreePath` using APFS `cp -cR`.
 *
 * Disabled by default unless `options.enabled === true`.
 */
export async function warmDependencyCache(
  options: CowWarmCacheOptions,
): Promise<CowWarmCacheResult> {
  if (options.enabled !== true) {
    return {
      ok: false,
      skipped: true,
      reason: "disabled",
      clonedDirs: [],
      skippedEntries: [],
      blockedEntries: [],
    };
  }

  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") {
    return {
      ok: false,
      skipped: true,
      reason: "APFS copy-on-write warm cache is supported only on macOS.",
      clonedDirs: [],
      skippedEntries: [],
      blockedEntries: [],
    };
  }

  const sourceRepo = path.resolve(options.sourceRepoPath);
  const targetWorktree = path.resolve(options.targetWorktreePath);

  if (!fs.existsSync(sourceRepo) || !fs.existsSync(targetWorktree)) {
    return {
      ok: false,
      skipped: true,
      reason: "Source repository or target worktree does not exist.",
      clonedDirs: [],
      skippedEntries: [],
      blockedEntries: [],
    };
  }

  // Enforce same APFS volume check via stat.dev.
  const sourceStat = fs.statSync(sourceRepo);
  const targetStat = fs.statSync(targetWorktree);
  if (sourceStat.dev !== targetStat.dev) {
    return {
      ok: false,
      skipped: true,
      reason: "Source repository and target worktree are on different volumes.",
      clonedDirs: [],
      skippedEntries: [],
      blockedEntries: [],
    };
  }

  const requested = options.requestedDirs ?? ALLOWED_WARM_CACHE_DIRS;
  const clonedDirs: string[] = [];
  const skippedEntries: string[] = [];
  const blockedEntries: BlockedWarmCacheEntry[] = [];
  const execClone = options.execClone ?? defaultApfsClone;

  for (const dirName of requested) {
    const check = isBlockedWarmCacheEntry(dirName);
    if (check.blocked) {
      blockedEntries.push({
        entry: dirName,
        reason: check.reason ?? "Entry is blocked.",
      });
      continue;
    }

    const srcDir = path.join(sourceRepo, dirName);
    const dstDir = path.join(targetWorktree, dirName);

    if (!fs.existsSync(srcDir)) {
      skippedEntries.push(dirName);
      continue;
    }

    if (fs.existsSync(dstDir)) {
      skippedEntries.push(dirName);
      continue;
    }

    const srcLstat = fs.lstatSync(srcDir);
    if (srcLstat.isSymbolicLink()) {
      blockedEntries.push({
        entry: dirName,
        reason: "Top-level symlinked dependency directory is blocked.",
      });
      continue;
    }
    if (!srcLstat.isDirectory()) {
      blockedEntries.push({
        entry: dirName,
        reason: "Target entry is not a directory.",
      });
      continue;
    }

    const nestedBlocked = scanDirectoryForBlockedEntries(srcDir, sourceRepo);
    if (nestedBlocked.length > 0) {
      blockedEntries.push(...nestedBlocked);
      continue;
    }

    await execClone(srcDir, dstDir);
    clonedDirs.push(dirName);
  }

  return {
    ok: blockedEntries.length === 0,
    skipped: clonedDirs.length === 0 && blockedEntries.length === 0,
    ...(blockedEntries.length > 0
      ? { reason: "One or more blocked entries were skipped." }
      : {}),
    clonedDirs,
    skippedEntries,
    blockedEntries,
  };
}
