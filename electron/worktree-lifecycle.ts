import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  allocateWorktreePort,
  buildWorktreeEnvVars,
  isSafeCopyPattern,
  sanitizeBaseBranch,
  type WorktreeEnvVars,
} from "../shared/folder-config";

const execFileAsync = promisify(execFile);
const fsp = fs.promises;

const MAX_COPY_FILE_COUNT = 200;
const MAX_SINGLE_COPY_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_TOTAL_COPY_BYTES = 100 * 1024 * 1024; // 100 MB total
const MAX_SCRIPT_OUTPUT_BYTES = 16 * 1024;

export interface CopyWorktreeFilesResult {
  copied: string[];
  skipped: string[];
  warnings: string[];
}

export interface RunWorktreeScriptResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  cancelled?: boolean;
  stdoutTail: string;
  stderrTail: string;
  durationMs: number;
  env: WorktreeEnvVars;
}

export interface WorktreeSummary {
  branch: string;
  /** The primary checkout's current checked-out branch (or null if detached). */
  primaryBranch: string | null;
  dirtyCount: number;
  ahead: number;
  behind: number;
  baseBranch: string | null;
  port: number;
}

export interface MergeWorktreeResult {
  ok: boolean;
  branch: string;
  targetBranch: string;
  summary?: string;
  conflicts?: string[];
  error?: string;
}

export type RegisteredWorktreeMatch =
  | { ok: true; repoPath: string; worktreePath: string; branch: string | null; isPrimary: boolean }
  | { ok: false; error: string };

async function safeRealpath(p: string): Promise<string> {
  const resolved = path.resolve(p);
  try {
    return await fsp.realpath(resolved);
  } catch {
    // Walk up to the nearest existing ancestor so symlinked prefixes like /tmp -> /private/tmp
    // still canonicalize cleanly even when the leaf directory has already been deleted.
    const trailing: string[] = [];
    let cur = resolved;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return resolved;
      trailing.unshift(path.basename(cur));
      cur = parent;
      try {
        const realParent = await fsp.realpath(cur);
        return path.join(realParent, ...trailing);
      } catch {
        // keep walking up
      }
    }
  }
}

/**
 * Verify that `targetPath` is a registered git worktree (primary or secondary)
 * belonging to the primary repository checkout `repoPath` via `git worktree list --porcelain`.
 */
export async function resolveRegisteredWorktree(
  repoPath: string,
  targetPath: string,
): Promise<RegisteredWorktreeMatch> {
  const resolvedRepo = path.resolve(repoPath);
  const resolvedTarget = path.resolve(targetPath);
  const [repoReal, targetReal] = await Promise.all([
    safeRealpath(resolvedRepo),
    safeRealpath(resolvedTarget),
  ]);

  let stdout = "";
  try {
    const res = await execFileAsync("git", ["worktree", "list", "--porcelain"], {
      cwd: resolvedRepo,
      encoding: "utf-8",
      maxBuffer: 4 * 1024 * 1024,
    });
    stdout = res.stdout;
  } catch {
    // Non-git folder: only the folder itself is a valid target (as primary).
    if (repoReal === targetReal) {
      return { ok: true, repoPath: repoReal, worktreePath: targetReal, branch: null, isPrimary: true };
    }
    return { ok: false, error: "Target path is not a registered worktree of this repository." };
  }

  const blocks = stdout.split(/\r?\n\r?\n/);
  let primaryReal: string | null = null;
  let matched: { worktreePath: string; branch: string | null; isPrimary: boolean } | null = null;
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let wtPath: string | null = null;
    let branch: string | null = null;
    for (const line of lines) {
      if (line.startsWith("worktree ")) {
        wtPath = line.slice("worktree ".length).trim();
      } else if (line.startsWith("branch refs/heads/")) {
        branch = line.slice("branch refs/heads/".length).trim();
      }
    }
    if (!wtPath) continue;
    const entryReal = await safeRealpath(wtPath);
    if (primaryReal === null) primaryReal = entryReal;
    if (entryReal === targetReal) {
      matched = {
        worktreePath: entryReal,
        branch,
        isPrimary: entryReal === primaryReal,
      };
    }
  }

  if (primaryReal && repoReal !== primaryReal) {
    return {
      ok: false,
      error: "Repository path must be the primary checkout, not a secondary worktree.",
    };
  }

  if (matched) {
    return {
      ok: true,
      repoPath: primaryReal ?? repoReal,
      worktreePath: matched.worktreePath,
      branch: matched.branch,
      isPrimary: matched.isPrimary,
    };
  }

  return {
    ok: false,
    error: "Target path is not a registered git worktree of this repository.",
  };
}

export type WorktreeDirtyStatus =
  | { ok: true; dirtyCount: number }
  | { ok: false; error: string };

/** Inspect real uncommitted/untracked changes in a worktree (ignoring untracked `.worktrees/`). */
export async function getWorktreeDirtyStatus(worktreePath: string): Promise<WorktreeDirtyStatus> {
  try {
    const { stdout } = await execFileAsync("git", ["status", "--porcelain"], {
      cwd: path.resolve(worktreePath),
      encoding: "utf-8",
    });
    return { ok: true, dirtyCount: parseRealDirtyLines(stdout).length };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Count real uncommitted/untracked changes in a worktree; throws if git status fails. */
export async function getWorktreeDirtyCount(worktreePath: string): Promise<number> {
  const status = await getWorktreeDirtyStatus(worktreePath);
  if (!status.ok) {
    throw new Error(`Unable to inspect worktree git status: ${status.error}`);
  }
  return status.dirtyCount;
}

/** Convert a simple glob segment (supporting `*` and `?`) to a RegExp. */
function segmentToRegExp(segment: string): RegExp {
  const escaped = segment.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const pattern = escaped.replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
  return new RegExp(`^${pattern}$`);
}

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
  if (candidateReal === rootReal) return true;
  const prefix = rootReal.endsWith(path.sep) ? rootReal : `${rootReal}${path.sep}`;
  return candidateReal.startsWith(prefix);
}

/**
 * Expand a safe relative copy pattern (exact path or segment wildcards like `.env*`
 * or `apps/*\/.env.local`) against `rootReal` without leaving `rootReal` or
 * traversing `.git` / `node_modules` / `.worktrees`.
 */
export async function expandCopyPattern(rootReal: string, pattern: string): Promise<string[]> {
  const segments = pattern.split("/").filter(Boolean);
  let currentDirs = [""];

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const isLast = i === segments.length - 1;
    const hasWildcard = seg.includes("*") || seg.includes("?");
    const nextPaths: string[] = [];

    for (const relDir of currentDirs) {
      const absDir = relDir ? path.join(rootReal, relDir) : rootReal;
      if (!hasWildcard) {
        const candidateRel = relDir ? `${relDir}/${seg}` : seg;
        const candidateAbs = path.join(rootReal, candidateRel);
        try {
          const st = await fsp.lstat(candidateAbs);
          // One named outright is passed on, to be said rather than followed.
          if (st.isSymbolicLink() && !isLast) continue;
          if (isLast || st.isDirectory()) {
            nextPaths.push(candidateRel);
          }
        } catch {
          // does not exist
        }
      } else {
        const re = segmentToRegExp(seg);
        let entries: fs.Dirent[] = [];
        try {
          entries = await fsp.readdir(absDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (
            entry.name === ".git" ||
            entry.name === "node_modules" ||
            entry.name === ".worktrees"
          ) {
            continue;
          }
          if (entry.isSymbolicLink()) continue;
          if (!re.test(entry.name)) continue;
          const candidateRel = relDir ? `${relDir}/${entry.name}` : entry.name;
          if (isLast || entry.isDirectory()) {
            nextPaths.push(candidateRel);
          }
        }
      }
      if (nextPaths.length >= MAX_COPY_FILE_COUNT) break;
    }

    currentDirs = nextPaths;
    if (currentDirs.length === 0) break;
  }

  return currentDirs;
}

/**
 * Declaratively copy untracked/gitignored files (like `.env`, `.env.local`,
 * or `.worktreeinclude` entries) from the main repo into a newly created worktree.
 * Runs asynchronously so the Electron main event loop never blocks, never follows
 * symlinks outside the repo or worktree, never overwrites existing files, and caps
 * file count & size safely.
 */
export async function copyWorktreeFiles(
  repoPath: string,
  worktreePath: string,
  patterns: readonly string[],
): Promise<CopyWorktreeFilesResult> {
  const copied: string[] = [];
  const skipped: string[] = [];
  const warnings: string[] = [];

  if (patterns.length === 0) {
    return { copied, skipped, warnings };
  }

  let rootReal: string;
  let wtReal: string;
  try {
    rootReal = await fsp.realpath(path.resolve(repoPath));
    wtReal = await fsp.realpath(path.resolve(worktreePath));
  } catch (err) {
    warnings.push(err instanceof Error ? err.message : String(err));
    return { copied, skipped, warnings };
  }

  const seenRel = new Set<string>();
  let totalCopiedBytes = 0;
  let fileCapWarned = false;
  let bytesCapWarned = false;

  const copySingleFile = async (relPath: string): Promise<void> => {
    if (seenRel.has(relPath)) return;
    seenRel.add(relPath);
    if (copied.length >= MAX_COPY_FILE_COUNT) {
      if (!fileCapWarned) {
        fileCapWarned = true;
        warnings.push(`Stopped copying after ${MAX_COPY_FILE_COUNT} files.`);
      }
      return;
    }
    const srcAbs = path.join(rootReal, relPath);
    const dstAbs = path.join(wtReal, relPath);
    let srcStat: fs.Stats;
    try {
      srcStat = await fsp.lstat(srcAbs);
    } catch {
      return;
    }
    if (srcStat.isSymbolicLink()) {
      skipped.push(relPath);
      // Git may have brought it along already.
      if (!fs.existsSync(dstAbs)) warnings.push(`Skipped ${relPath}: it's a symlink.`);
      return;
    }
    let srcReal: string;
    try {
      srcReal = await fsp.realpath(srcAbs);
    } catch {
      return;
    }
    if (!isInsideRoot(rootReal, srcReal)) {
      warnings.push(`Skipped ${relPath}: outside repository root.`);
      return;
    }
    if (srcStat.isDirectory()) {
      let children: fs.Dirent[] = [];
      try {
        children = await fsp.readdir(srcAbs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const child of children) {
        if (
          child.name === ".git" ||
          child.name === "node_modules" ||
          child.name === ".worktrees"
        ) {
          continue;
        }
        await copySingleFile(`${relPath}/${child.name}`);
      }
      return;
    }
    if (!srcStat.isFile()) return;
    if (srcStat.size > MAX_SINGLE_COPY_BYTES) {
      warnings.push(`Skipped ${relPath}: exceeds 10 MB copy safety limit.`);
      return;
    }
    if (totalCopiedBytes + srcStat.size > MAX_TOTAL_COPY_BYTES) {
      if (!bytesCapWarned) {
        bytesCapWarned = true;
        warnings.push("Stopped copying after reaching the 100 MB total copy safety limit.");
      }
      return;
    }

    // Refuse to overwrite any existing file or symlink at destination.
    try {
      await fsp.lstat(dstAbs);
      skipped.push(relPath);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        warnings.push(`Skipped ${relPath}: cannot inspect destination.`);
        return;
      }
    }

    // Guard against tracked symlinked parent directories escaping the worktree.
    const dstDir = path.dirname(dstAbs);
    try {
      const relDirSegments = path.relative(wtReal, dstDir).split(path.sep).filter(Boolean);
      let walk = wtReal;
      for (const seg of relDirSegments) {
        walk = path.join(walk, seg);
        try {
          const st = await fsp.lstat(walk);
          if (st.isSymbolicLink()) {
            warnings.push(`Skipped ${relPath}: destination parent traverses a symlink.`);
            return;
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
            await fsp.mkdir(walk);
          } else {
            throw err;
          }
        }
      }
      const dstParentReal = await fsp.realpath(dstDir);
      if (!isInsideRoot(wtReal, dstParentReal)) {
        warnings.push(`Skipped ${relPath}: destination resolves outside worktree.`);
        return;
      }
      await fsp.copyFile(srcAbs, dstAbs, fs.constants.COPYFILE_EXCL);
      totalCopiedBytes += srcStat.size;
      copied.push(relPath);
    } catch (err) {
      warnings.push(
        `Failed to copy ${relPath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  for (const rawPattern of patterns) {
    const cleaned = rawPattern.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
    if (!isSafeCopyPattern(cleaned)) {
      warnings.push(`Ignored unsafe copy pattern: ${rawPattern}`);
      continue;
    }
    const matches = await expandCopyPattern(rootReal, cleaned);
    for (const rel of matches) {
      await copySingleFile(rel);
    }
  }

  return { copied, skipped, warnings };
}

function appendBounded(buf: string, chunk: string): string {
  const combined = buf + chunk;
  if (combined.length <= MAX_SCRIPT_OUTPUT_BYTES) return combined;
  return combined.slice(combined.length - MAX_SCRIPT_OUTPUT_BYTES);
}

/**
 * Execute a trusted setup or archive script inside a worktree with Feynest's
 * portable env variables (`FEYNEST_PORT`, `FEYNEST_ROOT_PATH`, `FEYNEST_WORKTREE_PATH`,
 * `FEYNEST_BRANCH`, `FEYNEST_WORKSPACE_NAME`) and a hard timeout.
 */
export async function runWorktreeScriptCommand(params: {
  repoPath: string;
  worktreePath: string;
  branch: string;
  isPrimary?: boolean;
  command: string;
  inheritedEnv: Record<string, string | undefined>;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<RunWorktreeScriptResult> {
  const startedAt = Date.now();
  const timeoutMs = params.timeoutMs ?? 5 * 60 * 1000;
  const [repoReal, wtReal] = await Promise.all([
    safeRealpath(params.repoPath),
    safeRealpath(params.worktreePath),
  ]);
  const feynestEnv = buildWorktreeEnvVars({
    repoPath: repoReal,
    worktreePath: wtReal,
    branch: params.branch,
    isPrimary: params.isPrimary,
  });

  if (params.signal?.aborted) {
    return {
      ok: false,
      exitCode: null,
      timedOut: false,
      cancelled: true,
      stdoutTail: "",
      stderrTail: "Cancelled by user.",
      durationMs: 0,
      env: feynestEnv,
    };
  }

  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(params.inheritedEnv)) {
    if (typeof v === "string") env[k] = v;
  }
  Object.assign(env, feynestEnv);
  // Also expose Conductor/Cursor compatible aliases so imported configs work out of the box.
  env.CONDUCTOR_PORT = feynestEnv.FEYNEST_PORT;
  env.CONDUCTOR_ROOT_PATH = feynestEnv.FEYNEST_ROOT_PATH;
  env.CONDUCTOR_WORKSPACE_PATH = feynestEnv.FEYNEST_WORKTREE_PATH;
  env.CONDUCTOR_WORKSPACE_NAME = feynestEnv.FEYNEST_WORKSPACE_NAME;
  env.ROOT_WORKTREE_PATH = feynestEnv.FEYNEST_ROOT_PATH;

  const rawUserShell = process.env.SHELL || "/bin/zsh";
  const isNonPosixShell = /(?:^|\/)(?:fish|nu|nushell|pwsh|csh|tcsh)$/i.test(rawUserShell);
  const shell = process.platform === "win32"
    ? process.env.ComSpec || "cmd.exe"
    : isNonPosixShell
      ? "/bin/sh"
      : rawUserShell;
  const shellArgs = process.platform === "win32"
    ? ["/c", params.command]
    : isNonPosixShell
      ? ["-c", params.command]
      : ["-lc", params.command];

  return await new Promise<RunWorktreeScriptResult>((resolve) => {
    let stdoutTail = "";
    let stderrTail = "";
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let sigkillTimer: ReturnType<typeof setTimeout> | null = null;
    let hardSettleTimer: ReturnType<typeof setTimeout> | null = null;
    let exitFlushTimer: ReturnType<typeof setTimeout> | null = null;

    const child = spawn(shell, shellArgs, {
      cwd: params.worktreePath,
      env,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    const destroyStreams = () => {
      try {
        child.stdout?.destroy();
      } catch {
        // ignore
      }
      try {
        child.stderr?.destroy();
      } catch {
        // ignore
      }
    };

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (sigkillTimer) clearTimeout(sigkillTimer);
      if (hardSettleTimer) clearTimeout(hardSettleTimer);
      if (exitFlushTimer) clearTimeout(exitFlushTimer);
      params.signal?.removeEventListener("abort", onAbort);
      resolve({
        ok: !timedOut && !cancelled && exitCode === 0,
        exitCode,
        timedOut,
        ...(cancelled ? { cancelled: true } : {}),
        stdoutTail: stdoutTail.trim(),
        stderrTail: stderrTail.trim(),
        durationMs: Date.now() - startedAt,
        env: feynestEnv,
      });
    };

    const killTree = () => {
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, "SIGTERM");
        } else {
          child.kill("SIGTERM");
        }
      } catch {
        // already exited
      }
      if (!sigkillTimer) {
        sigkillTimer = setTimeout(() => {
          try {
            if (process.platform !== "win32" && child.pid) {
              process.kill(-child.pid, "SIGKILL");
            } else {
              child.kill("SIGKILL");
            }
          } catch {
            // already exited
          }
        }, 1200);
        sigkillTimer.unref?.();
      }
      // If a setsid-detached grandchild still holds stdout/stderr open after SIGKILL,
      // destroy the pipes and settle so setup/archive can never hang forever.
      if (!hardSettleTimer) {
        hardSettleTimer = setTimeout(() => {
          destroyStreams();
          finish(null);
        }, 2500);
        hardSettleTimer.unref?.();
      }
    };

    const onAbort = () => {
      cancelled = true;
      killTree();
    };
    params.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);

    child.stdout?.setEncoding("utf-8");
    child.stdout?.on("data", (chunk: string) => {
      stdoutTail = appendBounded(stdoutTail, chunk);
    });
    child.stderr?.setEncoding("utf-8");
    child.stderr?.on("data", (chunk: string) => {
      stderrTail = appendBounded(stderrTail, chunk);
    });
    child.on("error", (err) => {
      stderrTail = appendBounded(stderrTail, `\n${err.message}`);
      finish(-1);
    });
    child.on("exit", (code) => {
      // Allow a brief flush window for buffered stdout/stderr, then resolve even if a
      // backgrounded child process kept the pipe FDs open.
      if (!settled && !exitFlushTimer) {
        exitFlushTimer = setTimeout(() => {
          destroyStreams();
          finish(code);
        }, 300);
        exitFlushTimer.unref?.();
      }
    });
    child.on("close", (code) => {
      finish(code);
    });
  });
}

/** Filter out untracked `.worktrees/` directory lines from `git status --porcelain`. */
function parseRealDirtyLines(porcelainOutput: string): string[] {
  return porcelainOutput
    .split(/\r?\n/)
    .filter((line) => {
      if (!line.trim()) return false;
      const code = line.slice(0, 2);
      const filePart = line.slice(3).trim();
      if (code === "??" && (filePart === ".worktrees" || filePart === ".worktrees/" || filePart.startsWith(".worktrees/"))) {
        return false;
      }
      return true;
    });
}

/**
 * Ensure `.worktrees/` is ignored in the repo's local `.git/info/exclude`
 * (never touches tracked `.gitignore`), keeping `git status` clean automatically.
 */
export async function ensureWorktreesGitExcluded(repoPath: string): Promise<void> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["rev-parse", "--git-path", "info/exclude"],
      { cwd: path.resolve(repoPath), encoding: "utf-8" },
    );
    const relOrAbs = stdout.trim();
    if (!relOrAbs) return;
    const excludePath = path.isAbsolute(relOrAbs)
      ? relOrAbs
      : path.resolve(repoPath, relOrAbs);
    const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf-8") : "";
    const hasEntry = existing
      .split(/\r?\n/)
      .some((l) => l.trim() === ".worktrees" || l.trim() === ".worktrees/");
    if (!hasEntry) {
      fs.mkdirSync(path.dirname(excludePath), { recursive: true });
      const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
      fs.appendFileSync(excludePath, `${prefix}.worktrees/\n`, "utf-8");
    }
  } catch (err) {
    console.warn("[worktree-lifecycle] ensureWorktreesGitExcluded failed:", err);
  }
}

/**
 * Inspect git status & ahead/behind counts for a worktree, plus its deterministic port.
 * Includes both `primaryBranch` (live HEAD of the primary checkout — the real merge target)
 * and `baseBranch` (configured or fallback comparison base).
 */
export async function getWorktreeSummary(
  repoPath: string,
  worktreePath: string,
  preferredBaseBranch?: string | null,
): Promise<WorktreeSummary> {
  const resolvedRepo = path.resolve(repoPath);
  const resolvedWt = path.resolve(worktreePath);
  const [repoReal, wtReal] = await Promise.all([
    safeRealpath(resolvedRepo),
    safeRealpath(resolvedWt),
  ]);
  const isPrimary = repoReal === wtReal;
  const port = allocateWorktreePort(repoReal, wtReal, isPrimary);

  let branch = "HEAD";
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: resolvedWt,
      encoding: "utf-8",
    });
    branch = stdout.trim() || "HEAD";
  } catch {
    // keep HEAD
  }

  let primaryBranch: string | null = null;
  try {
    const { stdout } = await execFileAsync("git", ["symbolic-ref", "--short", "-q", "HEAD"], {
      cwd: resolvedRepo,
      encoding: "utf-8",
    });
    primaryBranch = stdout.trim() || null;
  } catch {
    primaryBranch = null;
  }

  const dirtyStatus = await getWorktreeDirtyStatus(resolvedWt);
  const dirtyCount = dirtyStatus.ok ? dirtyStatus.dirtyCount : 0;

  // Sanitize preferredBaseBranch before passing to any git command (blocks option injection).
  const safePreferred = sanitizeBaseBranch(preferredBaseBranch);
  const baseBranch: string | null = safePreferred ?? (!isPrimary ? primaryBranch : null);

  let ahead = 0;
  let behind = 0;
  if (baseBranch && branch !== baseBranch) {
    try {
      // Verify the ref resolves cleanly as a commit before rev-list
      await execFileAsync(
        "git",
        ["rev-parse", "--verify", "--quiet", "--end-of-options", `${baseBranch}^{commit}`],
        { cwd: resolvedWt, encoding: "utf-8" },
      );
      const { stdout } = await execFileAsync(
        "git",
        ["rev-list", "--left-right", "--count", "--end-of-options", `${baseBranch}...HEAD`],
        { cwd: resolvedWt, encoding: "utf-8" },
      );
      const parts = stdout.trim().split(/\s+/);
      behind = Number.parseInt(parts[0] ?? "0", 10) || 0;
      ahead = Number.parseInt(parts[1] ?? "0", 10) || 0;
    } catch {
      // base ref might not exist locally
    }
  }

  return {
    branch,
    primaryBranch,
    dirtyCount,
    ahead,
    behind,
    baseBranch,
    port,
  };
}

/**
 * Safely merge a worktree's branch back into the primary checkout.
 * Never force-merges or swallows conflicts; validates worktree membership,
 * optional expected target branch, and clean working trees first.
 */
export async function mergeWorktreeIntoPrimary(
  repoPath: string,
  worktreePath: string,
  expectedTargetBranch?: string | null,
): Promise<MergeWorktreeResult> {
  const resolvedRepo = path.resolve(repoPath);
  const resolvedWt = path.resolve(worktreePath);

  const membership = await resolveRegisteredWorktree(resolvedRepo, resolvedWt);
  if (!membership.ok) {
    return {
      ok: false,
      branch: "",
      targetBranch: "",
      error: membership.error,
    };
  }
  if (membership.isPrimary) {
    return {
      ok: false,
      branch: "",
      targetBranch: "",
      error: "Cannot merge the primary checkout into itself.",
    };
  }

  let wtBranch = "";
  let targetBranch = "";
  try {
    const [wtRes, primaryRes] = await Promise.all([
      execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: membership.worktreePath, encoding: "utf-8" }),
      execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: resolvedRepo, encoding: "utf-8" }),
    ]);
    wtBranch = wtRes.stdout.trim();
    targetBranch = primaryRes.stdout.trim();
  } catch (err) {
    return {
      ok: false,
      branch: wtBranch,
      targetBranch,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (!wtBranch || wtBranch === "HEAD") {
    return {
      ok: false,
      branch: wtBranch,
      targetBranch,
      error: "Worktree is on a detached HEAD. Check out a branch before merging.",
    };
  }
  if (!targetBranch || targetBranch === "HEAD") {
    return {
      ok: false,
      branch: wtBranch,
      targetBranch,
      error: "Primary folder is on a detached HEAD. Check out a target branch first.",
    };
  }
  if (expectedTargetBranch && expectedTargetBranch.trim() && expectedTargetBranch.trim() !== targetBranch) {
    return {
      ok: false,
      branch: wtBranch,
      targetBranch,
      error: `Primary checkout is currently on "${targetBranch}", not "${expectedTargetBranch.trim()}". Switch branches or try again to confirm merging into "${targetBranch}".`,
    };
  }
  if (wtBranch === targetBranch) {
    return {
      ok: false,
      branch: wtBranch,
      targetBranch,
      error: `Worktree and primary folder are on the same branch (${wtBranch}).`,
    };
  }

  const [wtDirtyStatus, primaryDirtyStatus] = await Promise.all([
    getWorktreeDirtyStatus(membership.worktreePath),
    getWorktreeDirtyStatus(resolvedRepo),
  ]);
  if (!wtDirtyStatus.ok) {
    return {
      ok: false,
      branch: wtBranch,
      targetBranch,
      error: `Unable to inspect worktree "${wtBranch}" status before merge: ${wtDirtyStatus.error}`,
    };
  }
  if (!primaryDirtyStatus.ok) {
    return {
      ok: false,
      branch: wtBranch,
      targetBranch,
      error: `Unable to inspect primary checkout (${targetBranch}) status before merge: ${primaryDirtyStatus.error}`,
    };
  }

  if (wtDirtyStatus.dirtyCount > 0) {
    return {
      ok: false,
      branch: wtBranch,
      targetBranch,
      error: `Worktree "${wtBranch}" has uncommitted changes. Commit or stash them before merging.`,
    };
  }
  if (primaryDirtyStatus.dirtyCount > 0) {
    return {
      ok: false,
      branch: wtBranch,
      targetBranch,
      error: `Primary checkout (${targetBranch}) has uncommitted changes. Commit or stash them before merging.`,
    };
  }

  try {
    const { stdout } = await execFileAsync("git", ["merge", "--no-edit", "--end-of-options", wtBranch], {
      cwd: resolvedRepo,
      encoding: "utf-8",
      maxBuffer: 10 * 1024 * 1024,
    });
    return {
      ok: true,
      branch: wtBranch,
      targetBranch,
      summary: stdout.trim() || `Merged ${wtBranch} into ${targetBranch}.`,
    };
  } catch (err) {
    // Check if merge left conflict markers so we report exact conflicting files
    let conflicts: string[] = [];
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["diff", "--name-only", "--diff-filter=U"],
        { cwd: resolvedRepo, encoding: "utf-8" },
      );
      conflicts = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    } catch {
      // ignore
    }
    // If merge failed WITHOUT conflicts but still left MERGE_HEAD, abort cleanly so repo isn't wedged.
    if (conflicts.length === 0) {
      try {
        await execFileAsync("git", ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], {
          cwd: resolvedRepo,
          encoding: "utf-8",
        });
        await execFileAsync("git", ["merge", "--abort"], { cwd: resolvedRepo, encoding: "utf-8" });
      } catch {
        // no MERGE_HEAD or abort not needed
      }
    }
    return {
      ok: false,
      branch: wtBranch,
      targetBranch,
      ...(conflicts.length > 0 ? { conflicts } : {}),
      error:
        conflicts.length > 0
          ? `Merge conflicts in ${conflicts.length} file${conflicts.length === 1 ? "" : "s"} (${conflicts.slice(0, 3).join(", ")}). Open Changes to resolve or abort.`
          : err instanceof Error
            ? err.message
            : String(err),
    };
  }
}
