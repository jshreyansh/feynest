import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { AxiomError } from "./errors.ts";
import { resolveFeynestPortFile } from "../../shared/feynest-instance.ts";

export function getFeynestPortFile(
  env: Record<string, string | undefined> = process.env,
): string {
  return resolveFeynestPortFile(env);
}

export function isFeynestRunning(
  env: Record<string, string | undefined> = process.env,
): boolean {
  try {
    fs.readFileSync(getFeynestPortFile(env), "utf-8");
    return true;
  } catch {
    return false;
  }
}

export function parseJsonOrDie(stdout: string): any {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new AxiomError(
      `Failed to parse Feynest response: ${stdout.slice(0, 200)}`,
      {
        errorCode: "FEYNEST_INVALID_JSON",
        stage: "feynest.parse_json",
        ids: {},
      },
    );
  }
}

export function buildFeynestArgs(
  group: string,
  command: string,
  args: string[],
): string[] {
  return [group, command, ...args, "--json"];
}

export function buildTerminalCreateArgs(
  worktreePath: string,
  type: string,
  prompt?: string,
  autoApprove?: boolean,
  parentTerminalId?: string,
  workflowId?: string,
  assignmentId?: string,
  repoPath?: string,
  resumeSessionId?: string,
): string[] {
  const args = ["--worktree", worktreePath, "--type", type];
  if (prompt) args.push("--prompt", prompt);
  if (autoApprove) args.push("--auto-approve");
  if (parentTerminalId) args.push("--parent-terminal", parentTerminalId);
  if (workflowId) args.push("--workflow-id", workflowId);
  if (assignmentId) args.push("--assignment-id", assignmentId);
  if (repoPath) args.push("--repo", repoPath);
  if (resumeSessionId) args.push("--resume-session-id", resumeSessionId);
  return buildFeynestArgs("terminal", "create", args);
}

export function buildTelemetryTerminalArgs(terminalId: string): string[] {
  return buildFeynestArgs("telemetry", "get", ["--terminal", terminalId]);
}

export function buildTelemetryWorkflowArgs(workflowId: string, repoPath: string): string[] {
  return buildFeynestArgs("telemetry", "get", ["--workflow", workflowId, "--repo", repoPath]);
}

export function buildTelemetryEventsArgs(
  terminalId: string,
  limit = 50,
  cursor?: string,
): string[] {
  const args = ["--terminal", terminalId, "--limit", String(limit)];
  if (cursor) args.push("--cursor", cursor);
  return buildFeynestArgs("telemetry", "events", args);
}

function runFeynestJson(args: string[], timeout: number): any {
  let stdout: string;
  try {
    stdout = execFileSync("feyn", args, {
      encoding: "utf-8",
      timeout,
    });
  } catch (err: any) {
    // Prefer stderr over Node's wrapper so Axiom surfaces the real CLI failure.
    const detail = (err.stderr as string)?.trim() || err.message;
    throw new AxiomError(`feynest ${args.slice(0, 2).join(" ")} failed: ${detail}`, {
      errorCode: "FEYNEST_COMMAND_FAILED",
      stage: "feynest.exec",
      ids: {
        command: args.slice(0, 2).join("."),
      },
    });
  }
  return parseJsonOrDie(stdout);
}

function tc(group: string, command: string, args: string[] = []): any {
  return runFeynestJson(buildFeynestArgs(group, command, args), 10_000);
}

export function projectList(): any[] {
  return tc("project", "list");
}

export function projectAdd(repoPath: string): any {
  return tc("project", "add", [repoPath]);
}

export function projectRescan(projectId: string): void {
  tc("project", "rescan", [projectId]);
}

export function terminalCreate(
  worktreePath: string,
  type: string,
  prompt?: string,
  autoApprove?: boolean,
  parentTerminalId?: string,
  workflowId?: string,
  assignmentId?: string,
  repoPath?: string,
  resumeSessionId?: string,
): { id: string; type: string; title: string } {
  return runFeynestJson(
    buildTerminalCreateArgs(
      worktreePath,
      type,
      prompt,
      autoApprove,
      parentTerminalId,
      workflowId,
      assignmentId,
      repoPath,
      resumeSessionId,
    ),
    10_000,
  );
}

export function terminalStatus(terminalId: string): { id: string; status: string; ptyId: number | null } {
  return tc("terminal", "status", [terminalId]);
}

export function terminalDestroy(terminalId: string): void {
  tc("terminal", "destroy", [terminalId]);
}

export function telemetryTerminal(terminalId: string): any {
  return runFeynestJson(buildTelemetryTerminalArgs(terminalId), 10_000);
}

export function telemetryWorkflow(workflowId: string, repoPath: string): any {
  return runFeynestJson(buildTelemetryWorkflowArgs(workflowId, repoPath), 10_000);
}

export function telemetryEvents(terminalId: string, limit = 50, cursor?: string): any {
  return runFeynestJson(buildTelemetryEventsArgs(terminalId, limit, cursor), 10_000);
}

export function findProjectByPath(repoPath: string): { id: string; path: string } | null {
  const abs = path.resolve(repoPath);
  const projects = projectList();
  for (const p of projects) {
    if (p.path === abs) return { id: p.id, path: p.path };
    for (const w of p.worktrees ?? []) {
      if (w.path === abs) return { id: p.id, path: p.path };
    }
  }
  return null;
}

export function ensureProjectTracked(repoPath: string): { id: string; path: string } {
  const abs = path.resolve(repoPath);
  const existing = findProjectByPath(abs);
  if (existing) {
    projectRescan(existing.id);
    return existing;
  }

  const created = projectAdd(abs);
  const createdId =
    created && typeof created.id === "string" && created.id
      ? created.id
      : undefined;
  if (createdId) {
    return { id: createdId, path: abs };
  }

  const tracked = findProjectByPath(abs);
  if (!tracked) {
    throw new AxiomError(`Repo not found on Feynest canvas after add: ${abs}`, {
      errorCode: "FEYNEST_PROJECT_TRACK_FAILED",
      stage: "feynest.ensure_project",
      ids: {},
    });
  }
  return tracked;
}
