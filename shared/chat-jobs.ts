/**
 * What an agent in chat mode has running in the background (T-3): its own
 * shells, monitors and subagents, which it starts without Feynest and which
 * never become tiles by themselves.
 *
 * One shape for every agent. Each driver turns its CLI's own reports into
 * `job` and `jobs_running` chat events (shared/chat-events.ts): Claude's
 * task_* system messages, Codex's background terminals, the commands an ACP
 * agent asks Feynest to run. The chat folds them into a list with foldJobs,
 * and the bar on the message box reads only that list, so it never knows
 * which agent it shows.
 */

export type ChatJobKind =
  /** A command the agent started and didn't wait for. */
  | "shell"
  /** A command whose output the agent watches, each new line an event for it. */
  | "monitor"
  /** A helper agent it started inside itself. */
  | "agent"
  /** A workflow of several helpers. */
  | "workflow"
  | "other";

export type ChatJobState = "running" | "done" | "failed" | "stopped";

export interface ChatJob {
  /** The agent's own id for it (Claude's task_id, Codex's process id, the ACP terminal id). */
  id: string;
  native?: { taskId?: string; runId?: string };
  kind: ChatJobKind;
  /** The command, or what the agent said the job is. */
  name: string;
  state: ChatJobState;
  /** The agent comes back to it when it ends: the chat waits on it rather than being done. */
  awaited?: boolean;
  /** ISO times. */
  startedAt?: string;
  endedAt?: string;
  exitCode?: number | null;
  /** A file the job's output is written to, as the agent reported it. */
  outputFile?: string;
  /** A few words on what it has done, e.g. "4 events", "12 tool calls". */
  detail?: string;
  /** What it ended with, as the agent summarized it. */
  summary?: string;
  /** The tool call that started it, so the chat line and the job are the same thing. */
  toolCallId?: string;
  /** Stop works for it: the agent offers a way, or Feynest runs it. */
  canStop: boolean;
  /** Feynest runs it in a terminal it owns (an ACP agent's command): its tile is a live terminal. */
  live?: boolean;
  /** Stop was asked and the agent hasn't said it ended yet. */
  stopping?: boolean;
  /** It ended because the agent or Feynest stopped, not by itself. */
  cutOff?: boolean;
  /** Observation ended without a confirmed final job state. */
  connectionLost?: "restart" | "agent";
}

/** A change to one job: its id, and what's new. A job seen for the first time needs kind and name. */
export type ChatJobPatch = Partial<ChatJob> & { id: string };

/** Jobs kept per chat; the oldest finished ones go first. */
export const MAX_JOBS = 60;

const ENDED: ReadonlySet<ChatJobState> = new Set(["done", "failed", "stopped"]);

export function isRunning(job: ChatJob): boolean {
  return job.state === "running";
}

/** Applies one job's change; a job is created when first seen. */
export function patchJob(jobs: readonly ChatJob[], patch: ChatJobPatch, at?: string): ChatJob[] {
  const i = jobs.findIndex((j) => j.id === patch.id);
  if (i < 0) {
    const fresh: ChatJob = {
      kind: "other",
      name: patch.id,
      state: "running",
      canStop: false,
      ...(at ? { startedAt: at } : {}),
      ...stripUndefined(patch),
      id: patch.id,
    };
    return trim([...jobs, settleEnd(fresh, at)]);
  }
  const next = jobs.slice();
  // An ended job stays ended: a late "running" from a replayed list doesn't bring it back.
  const was = jobs[i];
  const merged: ChatJob = { ...was, ...stripUndefined(patch), id: was.id };
  if (ENDED.has(was.state) && merged.state === "running") merged.state = was.state;
  next[i] = settleEnd(merged, at);
  return next;
}

/**
 * The agent's full list of what's still running: any job the chat holds as
 * running that isn't in it has ended. Claude's background_tasks_changed and
 * Codex's list both give the whole list each time.
 */
export function settleRunning(jobs: readonly ChatJob[], runningIds: readonly string[], at?: string): ChatJob[] {
  const still = new Set(runningIds);
  let changed = false;
  const next = jobs.map((j) => {
    if (j.state !== "running" || still.has(j.id) || j.kind === "agent" || j.kind === "workflow") return j;
    changed = true;
    return settleEnd({ ...j, state: j.stopping ? "stopped" : "done" }, at);
  });
  return changed ? next : (jobs as ChatJob[]);
}

/** The agent process ended: whatever it ran went with it. */
export function cutOffAll(jobs: readonly ChatJob[], at?: string, reason: "agent" | "restart" = "agent"): ChatJob[] {
  if (!jobs.some(isRunning)) return jobs as ChatJob[];
  return jobs.map((j) => (isRunning(j) ? settleEnd({ ...j, state: "stopped", cutOff: true, canStop: false, connectionLost: reason }, at) : j));
}

function settleEnd(job: ChatJob, at?: string): ChatJob {
  if (!ENDED.has(job.state)) return job;
  const { stopping: _stopping, ...rest } = job;
  return at && !rest.endedAt ? { ...rest, endedAt: at } : rest;
}

/** Keeps the newest; running jobs are never dropped. */
function trim(jobs: ChatJob[]): ChatJob[] {
  if (jobs.length <= MAX_JOBS) return jobs;
  const drop = jobs.length - MAX_JOBS;
  let dropped = 0;
  return jobs.filter((j) => {
    if (dropped >= drop || isRunning(j)) return true;
    dropped++;
    return false;
  });
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

/** How many of each, for the closed bar. */
export interface JobCounts {
  awaited: number;
  shells: number;
  monitors: number;
  agents: number;
  other: number;
  done: number;
  failed: number;
}

export function countJobs(jobs: readonly ChatJob[]): JobCounts {
  const c: JobCounts = { awaited: 0, shells: 0, monitors: 0, agents: 0, other: 0, done: 0, failed: 0 };
  for (const j of jobs) {
    if (isRunning(j)) {
      if (j.awaited) c.awaited++;
      if (j.kind === "shell") c.shells++;
      else if (j.kind === "monitor") c.monitors++;
      else if (j.kind === "agent" || j.kind === "workflow") c.agents++;
      else c.other++;
    } else if (j.state === "failed" || (j.state === "stopped" && j.cutOff)) c.failed++;
    else c.done++;
  }
  return c;
}

/** A job id from the renderer: the agents' ids are short tokens. */
export const JOB_ID = /^[A-Za-z0-9._:-]{1,128}$/;

const TOOL_INPUT_KEYS = ["command", "description", "pattern", "file_path", "path", "query", "url", "prompt"];

/**
 * A subagent's log (Claude writes one JSON record a line) as lines a person
 * reads: what it wrote, each tool it ran with its main input, and what it
 * handed back. Null when the text isn't such a log, so it's shown as it is.
 * Only its end is read, so a first line cut in half is skipped.
 */
export function readableAgentLog(text: string): string | null {
  const out: string[] = [];
  let records = 0;
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    records++;
    const message = (record as { type?: unknown; message?: { role?: unknown; content?: unknown } }).message;
    if ((record as { type?: unknown }).type !== "assistant" && message?.role !== "assistant") continue;
    if (!Array.isArray(message?.content)) continue;
    for (const block of message.content as { type?: unknown; text?: unknown; name?: unknown; input?: unknown }[]) {
      if (block.type === "text" && typeof block.text === "string" && block.text.trim()) out.push(block.text.trim());
      if (block.type !== "tool_use" || typeof block.name !== "string") continue;
      const input = (block.input ?? {}) as Record<string, unknown>;
      if (block.name === "SubagentHandback" && typeof input.message === "string") {
        out.push(`→ ${input.message}`);
        continue;
      }
      const key = TOOL_INPUT_KEYS.find((k) => typeof input[k] === "string");
      const arg = key ? String(input[key]).replace(/\s+/g, " ").slice(0, 160) : "";
      out.push(`› ${block.name}${arg ? ` ${arg}` : ""}`);
    }
  }
  return records > 0 ? out.join("\n") : null;
}
