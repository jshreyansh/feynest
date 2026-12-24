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
  outputTail: string;
  durationMs: number;
  error?: string;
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
      env: { ...process.env, CI: "1" },
    });

    let outputTail = "";
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGTERM"); } catch {}
      setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
      }, 3000).unref?.();
    }, timeoutMs);
    timer.unref?.();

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
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: !timedOut && code === 0, exitCode: code, timedOut, outputTail: outputTail.trim() });
    });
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
    await execFileAsync("git", ["worktree", "add", "--detach", tempDir, targetBranch], {
      cwd: reg.repoPath,
      encoding: "utf8",
    });
    worktreeAdded = true;

    let cleanMerge = true;
    let conflicts: string[] = [];
    let mergeOutput = "";
    try {
      const res = await execFileAsync("git", ["merge", "--no-commit", "--no-ff", reg.branch], {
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
        await execFileAsync("git", ["merge", "--abort"], { cwd: tempDir, encoding: "utf8" });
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
        await execFileAsync("git", ["worktree", "remove", "--force", tempDir], {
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
