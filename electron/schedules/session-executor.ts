import { execFile, spawn } from "node:child_process";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { findAgentAdapter } from "../../shared/agent-adapters.js";
import type { ScheduleDefinition, ScheduleRunReport } from "../../shared/schedules.js";
import { locateCommand } from "../agent-detect.js";

const execFileAsync = promisify(execFile);
const FALLBACK_CLIS = ["claude", "codex", "antigravity", "opencode"] as const;
const MAX_OUTPUT_CHARS = 64 * 1024;

export interface ScheduleSessionInput {
  schedule: ScheduleDefinition;
  runId: string;
  cwd: string | null;
  log: (line: string) => void;
  signal: AbortSignal;
  locateCli?: typeof locateCommand;
  resolveManagerCli?: (workdeskId: string) => string | null;
}

export interface ScheduleSessionOutput {
  status: "clean" | "needs_review" | "failed";
  report: ScheduleRunReport;
}

async function resolveCliSpec(
  cli: string,
  workdeskId?: string,
  resolveManagerCli?: (workdeskId: string) => string | null,
  locate: typeof locateCommand = locateCommand,
): Promise<{ id: string; command: string; located: NonNullable<Awaited<ReturnType<typeof locateCommand>>> } | null> {
  const candidates: string[] = [];
  if (cli === "manager") {
    const preferred = workdeskId ? resolveManagerCli?.(workdeskId) : null;
    if (preferred && preferred !== "manager") candidates.push(preferred);
    candidates.push(...FALLBACK_CLIS);
  } else {
    candidates.push(cli);
  }
  for (const id of candidates) {
    const adapter = findAgentAdapter(id);
    const command = adapter?.command ?? id;
    const located = await locate(command);
    if (located) return { id, command, located };
  }
  return null;
}

export async function checkScheduleCli(
  cli: string,
  resolveManagerCli?: (workdeskId: string) => string | null,
): Promise<boolean> {
  return (await resolveCliSpec(cli, undefined, resolveManagerCli)) !== null;
}

export function buildCliArgs(id: string, schedule: ScheduleDefinition): string[] {
  const prompt = schedule.prompt;
  const model = schedule.agent.model?.trim();
  if (id === "claude") {
    const mode =
      schedule.permissionProfile === "full_access"
        ? "bypassPermissions"
        : schedule.permissionProfile === "edit_in_worktree"
          ? "acceptEdits"
          : "plan";
    return [
      "-p",
      prompt,
      "--output-format",
      "text",
      "--permission-mode",
      mode,
      ...(model ? ["--model", model] : []),
    ];
  }
  if (id === "codex") {
    const sandbox =
      schedule.permissionProfile === "full_access"
        ? ["--dangerously-bypass-approvals-and-sandbox"]
        : schedule.permissionProfile === "edit_in_worktree"
          ? ["--sandbox", "workspace-write"]
          : ["--sandbox", "read-only"];
    return [
      "exec",
      ...sandbox,
      ...(model ? ["-m", model] : []),
      prompt,
    ];
  }
  if (id === "antigravity" || id === "agy") {
    const readOnly = schedule.permissionProfile === "read_only_report";
    const agyPrompt = readOnly
      ? `Read-only scheduled report: inspect and answer concisely without modifying any files or creating plan documents.\n\n${prompt}`
      : prompt;
    return ["-p", agyPrompt, "--output-format", "text", ...(readOnly ? ["--sandbox"] : []), ...(model ? ["--model", model] : [])];
  }
  if (id === "opencode") {
    if(schedule.permissionProfile === "read_only_report") throw new Error("OpenCode read-only enforcement is unavailable. Choose Claude, Codex or Antigravity.");
    return ["run", ...(model ? ["-m", model] : []), prompt];
  }
  return [prompt];
}

function extractReport(stdout: string, stderr: string, exitCode: number | null, diffRef?: string): ScheduleSessionOutput {
  const combined = stdout.trim();
  const lines = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const findings = lines
    .filter((line) => /^(FINDING|WARNING|ALERT|ISSUE|REVIEW):/i.test(line))
    .map((line) => line.replace(/^(FINDING|WARNING|ALERT|ISSUE|REVIEW):\s*/i, "").trim())
    .filter(Boolean)
    .slice(0, 20);
  if (exitCode !== 0) {
    const errTail = (stderr.trim() || combined || `Agent process exited with code ${exitCode ?? "unknown"}.`).slice(-500);
    return {
      status: "failed",
      report: {
        summary: errTail,
        ...(findings.length ? { findings } : {}),
        ...(diffRef ? { diffRef } : {}),
      },
    };
  }
  const summary =
    lines.slice(-4).join(" ").slice(0, 480) ||
    "Scheduled run completed with no output.";
  const status: "clean" | "needs_review" =
    findings.length > 0 || diffRef ? "needs_review" : "clean";
  return {
    status,
    report: {
      summary,
      ...(findings.length ? { findings } : {}),
      ...(diffRef ? { diffRef } : {}),
    },
  };
}

async function detectWorktreeDiff(cwd: string | null): Promise<string | undefined> {
  if (!cwd) return undefined;
  try {
    const { stdout } = await execFileAsync("git", ["status", "--short"], { cwd, timeout: 5_000 });
    const changed = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (changed.length === 0) return undefined;
    return `${changed.length} file${changed.length === 1 ? "" : "s"} changed in worktree`;
  } catch {
    return undefined;
  }
}

export async function executeScheduleSession(input: ScheduleSessionInput): Promise<ScheduleSessionOutput> {
  const { schedule, cwd, log, signal, resolveManagerCli } = input;
  const spec = await resolveCliSpec(schedule.agent.cli, schedule.workdeskId, resolveManagerCli, input.locateCli);
  if (!spec) {
    throw new Error(`Scheduled agent CLI "${schedule.agent.cli}" is not installed.`);
  }
  const args = [...spec.located.prefixArgs, ...buildCliArgs(spec.id, schedule)];
  const temp = !schedule.folder ? fs.mkdtempSync(path.join(os.tmpdir(),"feynest-schedule-")) : null;
  if(temp) fs.chmodSync(temp,0o700);
  const sessionCwd=temp ?? cwd;
  log(`Starting fresh ${spec.id} session in ${sessionCwd ?? os.tmpdir()}.`);

  try { return await new Promise<ScheduleSessionOutput>((resolve, reject) => {
    const child = spawn(spec.located.path, args, {
      cwd: sessionCwd ?? os.tmpdir(),
      env: { ...spec.located.env, CI: "1" },
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const appendTail = (prev: string, chunk: string) => {
      const next = prev + chunk;
      return next.length > MAX_OUTPUT_CHARS ? next.slice(-MAX_OUTPUT_CHARS) : next;
    };

    const onAbort = () => {
      if (settled) return;
      log("Aborting scheduled session.");
      try { process.platform !== "win32" && child.pid ? process.kill(-child.pid,"SIGTERM") : child.kill("SIGTERM"); } catch { /* already exited */ }
      killTimer = setTimeout(() => {
        try { process.platform !== "win32" && child.pid ? process.kill(-child.pid,"SIGKILL") : child.kill("SIGKILL"); } catch { /* already exited */ }
      }, 2_000);
      killTimer.unref?.();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });

    const pump = (stream: NodeJS.ReadableStream | null, target: "out" | "err") => {
      if (!stream) return;
      let remainder = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        if (target === "out") stdout = appendTail(stdout, chunk);
        else stderr = appendTail(stderr, chunk);
        const lines = (remainder + chunk).split(/\r?\n/);
        remainder = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) log(target === "err" ? `[stderr] ${line}` : line);
        }
      });
      stream.on("end", () => {
        if (remainder.trim()) log(target === "err" ? `[stderr] ${remainder}` : remainder);
      });
    };

    pump(child.stdout, "out");
    pump(child.stderr, "err");

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      signal.removeEventListener("abort", onAbort);
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) {
        try { if(process.platform !== "win32" && child.pid) process.kill(-child.pid,"SIGKILL"); } catch { /* Process group already exited. */ }
        reject(new Error("Schedule session aborted."));
        return;
      }
      void (async () => {
        const diffRef = schedule.workspaceMode === "worktree" ? await detectWorktreeDiff(cwd) : undefined;
        resolve(extractReport(stdout, stderr, code, diffRef));
      })();
    });
  }); } finally { if(temp) fs.rmSync(temp,{recursive:true,force:true}); }
}
