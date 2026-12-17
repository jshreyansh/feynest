import { isRunning, type ChatJob } from "../../../shared/chat-jobs";
import { columnOf, type Column, type Task } from "../../../shared/task";
import { agentNames, agentsIn } from "../../tasks/agentNames";

/**
 * What the job bar on a chat's message box shows (T-3): the agent's own
 * background jobs (from the transcript, whatever agent it is) and what Feynest
 * itself knows this chat started: the workers it opened and the board tasks
 * it's on. All of it becomes one list of items in four groups, so the bar
 * component has nothing agent-specific in it. Pure, so it's tested without
 * React.
 */

export type BarKind = "shell" | "monitor" | "agent" | "worker" | "task" | "other";
export type BarState = "running" | "done" | "failed" | "stopped";
export type BarGroup = "waiting" | "running" | "delegated" | "finished";
export const GROUPS: readonly BarGroup[] = ["waiting", "running", "delegated", "finished"];

/** A terminal this chat opened as a worker, as the renderer knows it. */
export interface WorkerInput {
  id: string;
  name: string;
  /** Its agent, e.g. "codex"; "shell" for a plain terminal. */
  type: string;
  /** From its telemetry: working, needs you, finished, idle. */
  state: "active" | "attention" | "done" | "idle";
}

/** A board task this chat's terminal is on. */
export interface TaskInput {
  id: string;
  n: number;
  title: string;
  column: Column;
  partsDone: number;
  partsTotal: number;
}

export interface BarItem {
  /** Unique across sources: "job:<id>", "worker:<id>", "task:<id>". */
  key: string;
  source: "job" | "worker" | "task";
  kind: BarKind;
  name: string;
  state: BarState;
  group: BarGroup;
  /** The agent comes back when it ends. */
  awaited: boolean;
  /** Ended badly: failed, or cut off by a restart. Stays until dismissed. */
  failed: boolean;
  startedAt?: string;
  endedAt?: string;
  /** For a job: the agent's own record. */
  job?: ChatJob;
  worker?: WorkerInput;
  task?: TaskInput;
}

export interface BarCounts {
  /** Running jobs the agent waits on. */
  waiting: number;
  shells: number;
  monitors: number;
  /** Subagents and workflows inside the agent. */
  agents: number;
  other: number;
  /** Workers at work or asking. */
  workers: number;
  /** Distinct agent types of active workers (for showing real provider logos when collapsed). */
  workerTypes: string[];
  /** Open tasks. */
  tasks: number;
  done: number;
  failed: number;
  /** Everything still going: jobs, working workers, open tasks. */
  running: number;
}

export interface BarView {
  counts: BarCounts;
  groups: Array<{ group: BarGroup; items: BarItem[] }>;
  /** Finished items folded behind "+N more". */
  folded: number;
  /** Nothing running and nothing recent: the bar isn't drawn. */
  hidden: boolean;
  /** Every finished item's key, folded ones too: what Clear dismisses. */
  finishedKeys: string[];
}

/** Finished items shown before "+N more"; failed ones are never folded. */
export const FINISHED_SHOWN = 3;
/** How long a finished job keeps the bar up by itself. */
export const RECENT_MS = 10 * 60 * 1000;

const ms = (iso: string | undefined): number => (iso ? Date.parse(iso) || 0 : 0);

function jobKind(job: ChatJob): BarKind {
  if (job.kind === "workflow") return "agent";
  return job.kind;
}

function jobState(job: ChatJob): BarState {
  return job.state;
}

/** A job that ended badly: it failed, or something cut it off rather than the person stopping it. */
export function endedBadly(job: ChatJob): boolean {
  return job.state === "failed" || (job.state === "stopped" && !!job.cutOff);
}

export function jobItem(job: ChatJob): BarItem {
  const running = isRunning(job);
  const kind = jobKind(job);
  const group: BarGroup = !running ? "finished" : job.awaited ? "waiting" : kind === "agent" ? "delegated" : "running";
  return {
    key: `job:${job.id}`,
    source: "job",
    kind,
    name: job.name,
    state: jobState(job),
    group,
    awaited: running && !!job.awaited,
    failed: endedBadly(job),
    ...(job.startedAt ? { startedAt: job.startedAt } : {}),
    ...(job.endedAt ? { endedAt: job.endedAt } : {}),
    job,
  };
}

export function workerItem(worker: WorkerInput): BarItem {
  const working = worker.state === "active" || worker.state === "attention";
  return {
    key: `worker:${worker.id}`,
    source: "worker",
    kind: "worker",
    name: worker.name,
    state: working ? "running" : "done",
    group: "delegated",
    awaited: false,
    failed: false,
    worker,
  };
}

export function taskItem(task: TaskInput): BarItem {
  const open = task.column !== "done" && task.column !== "dropped";
  return {
    key: `task:${task.id}`,
    source: "task",
    kind: "task",
    name: task.title,
    state: open ? "running" : task.column === "dropped" ? "stopped" : "done",
    group: "delegated",
    awaited: false,
    failed: false,
    task,
  };
}

const runningOrder = (a: BarItem, b: BarItem) => ms(a.startedAt) - ms(b.startedAt);
/** Delegated: what's at work first (a task needing you before all), then idle workers. */
const delegatedRank = (i: BarItem) =>
  i.source === "task" && i.task?.column === "needs" ? 0 : i.worker?.state === "attention" ? 0 : i.state === "running" ? 1 : 2;
const SOURCE_RANK = { job: 0, worker: 1, task: 2 } as const;
/** Finished: failed first, then the newest. */
const finishedOrder = (a: BarItem, b: BarItem) => Number(b.failed) - Number(a.failed) || ms(b.endedAt) - ms(a.endedAt);

export interface BarInput {
  jobs: readonly ChatJob[];
  workers?: readonly WorkerInput[];
  tasks?: readonly TaskInput[];
  /** Item keys the person dismissed. */
  dismissed?: ReadonlySet<string>;
  /** Show every finished item instead of folding. */
  showAll?: boolean;
  now: number;
}

export function buildJobBar(input: BarInput): BarView {
  const dismissed = input.dismissed ?? new Set<string>();
  const items: BarItem[] = [
    ...input.jobs.map(jobItem),
    ...(input.workers ?? []).map(workerItem),
    // A closed task isn't this chat's work any more.
    ...(input.tasks ?? []).map(taskItem).filter((i) => i.state === "running"),
  ].filter((i) => i.state === "running" || i.source !== "job" || !dismissed.has(i.key));

  const counts: BarCounts = { waiting: 0, shells: 0, monitors: 0, agents: 0, other: 0, workers: 0, workerTypes: [], tasks: 0, done: 0, failed: 0, running: 0 };
  const workerTypeSet = new Set<string>();
  for (const i of items) {
    if (i.source === "worker") {
      if (i.state === "running") {
        counts.workers++;
        counts.running++;
        if (i.worker?.type) workerTypeSet.add(i.worker.type);
      }
      continue;
    }
    if (i.source === "task") {
      counts.tasks++;
      counts.running++;
      continue;
    }
    if (i.state === "running") {
      counts.running++;
      if (i.awaited) counts.waiting++;
      if (i.kind === "shell") counts.shells++;
      else if (i.kind === "monitor") counts.monitors++;
      else if (i.kind === "agent") counts.agents++;
      else counts.other++;
    } else if (i.failed) counts.failed++;
    else counts.done++;
  }

  counts.workerTypes = [...workerTypeSet];
  const of = (g: BarGroup) => items.filter((i) => i.group === g);
  const finishedJobs = of("finished").sort(finishedOrder);
  const failed = finishedJobs.filter((i) => i.failed);
  const rest = finishedJobs.filter((i) => !i.failed);
  const room = input.showAll ? rest.length : Math.max(0, FINISHED_SHOWN - failed.length);
  const shownFinished = [...failed, ...rest.slice(0, room)];
  const folded = rest.length - Math.min(rest.length, room);

  const delegated = of("delegated").sort(
    (a, b) => delegatedRank(a) - delegatedRank(b) || SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || runningOrder(a, b),
  );
  const groups = [
    { group: "waiting" as const, items: of("waiting").sort(runningOrder) },
    { group: "running" as const, items: of("running").sort(runningOrder) },
    { group: "delegated" as const, items: delegated },
    { group: "finished" as const, items: shownFinished },
  ].filter((g) => g.items.length > 0);

  const recent = finishedJobs.some((i) => i.failed || input.now - ms(i.endedAt) < RECENT_MS);
  const hidden = counts.running === 0 && !recent;
  return { counts, groups, folded, hidden, finishedKeys: finishedJobs.map((i) => i.key) };
}

/** "40s", "3m 12s", "2h 5m": how long it ran, or has been running. */
export function formatDuration(fromIso: string | undefined, toMs: number): string | null {
  const from = ms(fromIso);
  if (!from) return null;
  const s = Math.max(0, Math.round((toMs - from) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** How long an item has run: to now while running, else to its end. */
export function itemDuration(item: BarItem, now: number): string | null {
  return formatDuration(item.startedAt, item.state === "running" ? now : ms(item.endedAt) || now);
}

/** Every job can open the same read-only output view, including driver-held Codex output. */
export function canTile(item: BarItem): boolean {
  return item.source === "job";
}

/** The last lines of output, for a card opened in place. */
export function lastLines(text: string | null, max = 12): string[] {
  if (!text) return [];
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r(?!\n)/g, "\n");
  const lines = plain.split(/\r?\n/);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.slice(-max);
}

/** The terminals on the canvas, as much of them as the bar reads. */
interface SceneTerminal {
  id: string;
  type: string;
  title: string;
  customTitle?: string;
  origin?: "user" | "agent";
  parentTerminalId?: string;
  stashed?: boolean;
}
type Scene = ReadonlyArray<{ worktrees: ReadonlyArray<{ terminals: readonly SceneTerminal[] }> }>;

/**
 * The workers a chat opened: terminals an agent started with this chat as
 * parent. A tile the person opened from a card (Tile) has the chat as parent
 * too, but it's theirs, so it isn't one.
 */
import { chatTree } from "./dockModel";

export function workersOf(projects: Scene, chatTerminalId: string, stateOf: (terminalId: string) => WorkerInput["state"]): WorkerInput[] {
  const names = agentNames(agentsIn(projects));
  const tree = chatTree(
    chatTerminalId,
    projects.flatMap((p) => p.worktrees.flatMap((w) => w.terminals)),
  );
  const out: WorkerInput[] = [];
  for (const project of projects)
    for (const worktree of project.worktrees)
      for (const terminal of worktree.terminals) {
        if (!tree.has(terminal.id) || terminal.stashed) continue;
        out.push({ id: terminal.id, name: terminal.customTitle?.trim() || names.get(terminal.id) || terminal.title, type: terminal.type, state: stateOf(terminal.id) });
      }
  return out;
}

/** A try that's on: the same states the board counts as a terminal being on a task. */
const ON = new Set(["sending", "has", "working", "paused", "quiet", "nudged"]);

/** The open board tasks a chat's own terminal is on. */
export function tasksOf(tasks: Readonly<Record<string, Task>>, chatTerminalId: string): TaskInput[] {
  const out: TaskInput[] = [];
  for (const task of Object.values(tasks)) {
    if (task.closed || !task.tries.some((x) => x.terminal === chatTerminalId && ON.has(x.state))) continue;
    out.push({
      id: task.id,
      n: task.n,
      title: task.title,
      column: columnOf(task),
      partsDone: task.parts.filter((p) => p.state === "done").length,
      partsTotal: task.parts.length,
    });
  }
  return out.sort((a, b) => a.n - b.n);
}
