/**
 * Non-Destructive Post-Merge Verification Gate (Phase 2).
 *
 * Tests whether a parallel worker's git worktree branch merges cleanly onto
 * the target branch AND passes an optional verification command (such as
 * `pnpm typecheck` or a test script) inside a throwaway temporary worktree,
 * WITHOUT mutating the user's primary checkout.
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { resolveRegisteredWorktree } from "./worktree-lifecycle";

const execFileAsync = promisify(execFile);
const DEFAULT_VERIFY_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 16 * 1024;

export interface VerifyWorktreeMergeInput {
  repoPath: string;
  worktreePath: string;
  targetBranch?: string;
  /** Optional shell command to run inside the merged temporary worktree (e.g. `pnpm typecheck`). */
  verifyCommand?: string;
  timeoutMs?: number;
}

export interface VerifyWorktreeMergeResult {
  ok: boolean;
  branch: string;
  targetBranch: string;
  cleanMerge: boolean;
  conflicts: string[];
  verifyRan: boolean;
  verifyPassed: boolean | null;
  verifyExitCode: number | null;
  timedOut?: boolean;
  /** The worktree has changes that aren't committed, so a merge would leave them out. */
  dirtyWorktree?: boolean;
  uncommittedFiles?: string[];
  outputTail: string;
  durationMs: number;
  error?: string;
}

const KILL_GRACE_MS = 500;
const MAX_LISTED_FILES = 50;
/** Checking a merge never runs the repository's own hooks. */
const NO_HOOKS = ["-c", `core.hooksPath=${os.devNull}`];

/** The app's environment without what lets a process act as Feynest or as one of its terminals. */
export function verificationEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (/^(?:FEYNEST|TACIT|TERMCANVAS|AXIOM|HYDRA|ELECTRON)_/i.test(key)) continue;
    clean[key] = value;
  }
  return { ...clean, CI: "1" };
}

/** Files `git status` reports, renames by their new name. */
export async function listUncommittedFiles(worktreePath: string): Promise<string[]> {
  const { stdout } = await execFileAsync("git", [...NO_HOOKS, "status", "--porcelain", "-z", "--untracked-files=all"], {
    cwd: worktreePath,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const files: string[] = [];
  const fields = stdout.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (!field) continue;
    files.push(field.slice(3));
    // A rename or copy is followed by the name it had.
    if (/[RC]/.test(field.slice(0, 2))) i++;
  }
  return files;
}

function appendTail(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length > MAX_OUTPUT_BYTES ? next.slice(next.length - MAX_OUTPUT_BYTES) : next;
}

async function runVerificationCommand(
  cwd: string,
  command: string,
  timeoutMs: number,
): Promise<{ ok: boolean; exitCode: number | null; timedOut: boolean; outputTail: string }> {
  return new Promise((resolve) => {
    const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
    const args = process.platform === "win32" ? ["/c", command] : ["-lc", command];
    const child = spawn(shell, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: verificationEnv(process.env),
      // Its own process group, so a timeout stops what the shell started too.
      detached: process.platform !== "win32",
    });
    const signalAll = (signal: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      if (process.platform === "win32") {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" }).on("error", () => child.kill(signal));
        return;
      }
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        // ESRCH: the whole group has already gone. macOS says EPERM when all that's left of it has exited.
        const { code } = error as NodeJS.ErrnoException;
        if (code !== "ESRCH" && code !== "EPERM") throw error;
      }
    };

    let outputTail = "";
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      signalAll("SIGTERM");
      setTimeout(() => {
        signalAll("SIGKILL");
        // Something that left the group can hold the output open for good.
        finish(null);
      }, KILL_GRACE_MS);
    }, timeoutMs);

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ ok: !timedOut && code === 0, exitCode: code, timedOut, outputTail: outputTail.trim() });
    };

    child.stdout?.on("data", (buf: Buffer) => {
      outputTail = appendTail(outputTail, buf.toString("utf8"));
    });
    child.stderr?.on("data", (buf: Buffer) => {
      outputTail = appendTail(outputTail, buf.toString("utf8"));
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, exitCode: null, timedOut, outputTail: appendTail(outputTail, `\n${err.message}`) });
    });
    child.on("close", finish);
  });
}

export async function verifyWorktreeMerge(input: VerifyWorktreeMergeInput): Promise<VerifyWorktreeMergeResult> {
  const startedAt = Date.now();
  const reg = await resolveRegisteredWorktree(input.repoPath, input.worktreePath);
  if (!reg.ok) {
    return {
      ok: false,
      branch: "",
      targetBranch: input.targetBranch ?? "",
      cleanMerge: false,
      conflicts: [],
      verifyRan: false,
      verifyPassed: null,
      verifyExitCode: null,
      outputTail: "",
      durationMs: Date.now() - startedAt,
      error: reg.error,
    };
  }
  if (reg.isPrimary) {
    return {
      ok: false,
      branch: reg.branch ?? "",
      targetBranch: input.targetBranch ?? "",
      cleanMerge: false,
      conflicts: [],
      verifyRan: false,
      verifyPassed: null,
      verifyExitCode: null,
      outputTail: "",
      durationMs: Date.now() - startedAt,
      error: "Target path is the primary checkout; specify a secondary worktree to verify merging.",
    };
  }
  if (!reg.branch) {
    return {
      ok: false,
      branch: "",
      targetBranch: input.targetBranch ?? "",
      cleanMerge: false,
      conflicts: [],
      verifyRan: false,
      verifyPassed: null,
      verifyExitCode: null,
      outputTail: "",
      durationMs: Date.now() - startedAt,
      error: "Worktree has a detached HEAD and no branch to merge.",
    };
  }

  let targetBranch = input.targetBranch?.trim() || "";
  const refused = (error: string, extra: Partial<VerifyWorktreeMergeResult> = {}): VerifyWorktreeMergeResult => ({
    ok: false,
    branch: reg.branch ?? "",
    targetBranch,
    cleanMerge: false,
    conflicts: [],
    verifyRan: false,
    verifyPassed: null,
    verifyExitCode: null,
    outputTail: "",
    durationMs: Date.now() - startedAt,
    error,
    ...extra,
  });
  if (targetBranch.startsWith("-")) return refused("targetBranch can't start with \"-\".");
  let uncommittedFiles: string[];
  try {
    uncommittedFiles = await listUncommittedFiles(input.worktreePath);
  } catch (error) {
    return refused(`Could not check the worktree for uncommitted changes: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (uncommittedFiles.length > 0) {
    const shown = uncommittedFiles.slice(0, 10).join(", ");
    const more = uncommittedFiles.length > 10 ? ` and ${uncommittedFiles.length - 10} more` : "";
    return refused(
      `The worktree has ${uncommittedFiles.length} uncommitted file(s), which a merge would leave out: ${shown}${more}. Commit them in the worktree, then verify again.`,
      { dirtyWorktree: true, uncommittedFiles: uncommittedFiles.slice(0, MAX_LISTED_FILES) },
    );
  }
  if (!targetBranch) {
    try {
      const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd: reg.repoPath,
        encoding: "utf8",
      });
      targetBranch = stdout.trim();
    } catch (error) {
      return {
        ok: false,
        branch: reg.branch,
        targetBranch: "",
        cleanMerge: false,
        conflicts: [],
        verifyRan: false,
        verifyPassed: null,
        verifyExitCode: null,
        outputTail: "",
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const tempDir = path.join(os.tmpdir(), `feynest-merge-verify-${randomUUID().slice(0, 10)}`);
  let worktreeAdded = false;
  try {
    await execFileAsync("git", [...NO_HOOKS, "worktree", "add", "--detach", tempDir, targetBranch], {
      cwd: reg.repoPath,
      encoding: "utf8",
    });
    worktreeAdded = true;

    let cleanMerge = true;
    let conflicts: string[] = [];
    let mergeOutput = "";
    try {
      const res = await execFileAsync("git", [...NO_HOOKS, "merge", "--no-commit", "--no-ff", reg.branch], {
        cwd: tempDir,
        encoding: "utf8",
      });
      mergeOutput = `${res.stdout}${res.stderr}`.trim();
    } catch (mergeErr: any) {
      cleanMerge = false;
      mergeOutput = `${mergeErr?.stdout ?? ""}\n${mergeErr?.stderr ?? ""}`.trim();
      try {
        const diffRes = await execFileAsync("git", ["diff", "--name-only", "--diff-filter=U"], {
          cwd: tempDir,
          encoding: "utf8",
        });
        conflicts = diffRes.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
      } catch {
        conflicts = [];
      }
      try {
        await execFileAsync("git", [...NO_HOOKS, "merge", "--abort"], { cwd: tempDir, encoding: "utf8" });
      } catch {
        // Ignore if merge did not leave MERGE_HEAD.
      }
    }

    if (!cleanMerge) {
      return {
        ok: false,
        branch: reg.branch,
        targetBranch,
        cleanMerge: false,
        conflicts,
        verifyRan: false,
        verifyPassed: null,
        verifyExitCode: null,
        outputTail: mergeOutput.slice(-MAX_OUTPUT_BYTES),
        durationMs: Date.now() - startedAt,
        error: conflicts.length
          ? `Merge conflict in ${conflicts.length} file(s): ${conflicts.join(", ")}`
          : "Merge failed with conflicts.",
      };
    }

    const verifyCommand = input.verifyCommand?.trim();
    if (!verifyCommand) {
      return {
        ok: true,
        branch: reg.branch,
        targetBranch,
        cleanMerge: true,
        conflicts: [],
        verifyRan: false,
        verifyPassed: null,
        verifyExitCode: null,
        outputTail: mergeOutput.slice(-MAX_OUTPUT_BYTES),
        durationMs: Date.now() - startedAt,
      };
    }

    const timeoutMs =
      typeof input.timeoutMs === "number" && input.timeoutMs > 0
        ? Math.min(input.timeoutMs, 10 * 60_000)
        : DEFAULT_VERIFY_TIMEOUT_MS;
    const run = await runVerificationCommand(tempDir, verifyCommand, timeoutMs);
    return {
      ok: run.ok,
      branch: reg.branch,
      targetBranch,
      cleanMerge: true,
      conflicts: [],
      verifyRan: true,
      verifyPassed: run.ok,
      verifyExitCode: run.exitCode,
      ...(run.timedOut ? { timedOut: true } : {}),
      outputTail: run.outputTail,
      durationMs: Date.now() - startedAt,
      ...(!run.ok
        ? {
            error: run.timedOut
              ? `Verification command timed out after ${Math.round(timeoutMs / 1000)}s.`
              : `Verification command failed with exit code ${run.exitCode ?? "unknown"}.`,
          }
        : {}),
    };
  } catch (error) {
    return {
      ok: false,
      branch: reg.branch,
      targetBranch,
      cleanMerge: false,
      conflicts: [],
      verifyRan: false,
      verifyPassed: null,
      verifyExitCode: null,
      outputTail: "",
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (worktreeAdded) {
      try {
        await execFileAsync("git", [...NO_HOOKS, "worktree", "remove", "--force", tempDir], {
          cwd: reg.repoPath,
          encoding: "utf8",
        });
      } catch {
        // Fallback cleanup below.
      }
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup.
    }
  }
}
