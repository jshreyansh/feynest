import { carriesOn, columnOf, currentTries, isLive, tryOf, type PartState, type RequestKind, type RunState, type Task, type TaskRequest, type Try } from "../../../shared/task";

/**
 * What the task tray above a chat's message box shows (T-22): the tasks that
 * chat is running, one row each, and when one is open its parts with the
 * agent on each, once. The chat's own hold on a task (the manager's
 * whole-task try) isn't a worker, so it isn't listed as one. Pure, so it's
 * tested without React.
 */

/** How an agent on a part reads: its ring turns only while it's at work. */
export type AgentTone = "working" | "waiting" | "quiet" | "queued" | "done" | "stopped";

export interface TrayAgent {
  terminal: string;
  tryId: string;
  name: string;
  /** Its CLI ("claude", "codex", "shell"…), for the logo. */
  type: string;
  state: RunState;
  tone: AgentTone;
  /** Busy right now: the ring revolves. */
  spinning: boolean;
  /** When it started on this. */
  since: string;
  /** Its terminal is still there to go to. */
  here: boolean;
  /** Queued: what that agent is busy with now, which this runs after (a part's words, or "T-n"). */
  after: string | null;
}

export interface TrayPart {
  id: string;
  text: string;
  state: PartState;
  agent: TrayAgent | null;
  /** Who it's meant for, before anyone has it. */
  meantFor: string | null;
  /** What it waits on you for. */
  asks: TaskRequest[];
}

/** How a task's row reads, collapsed. */
export type RowTone = "needs" | "check" | "working" | "queued";

export interface TrayRow {
  task: Task;
  tone: RowTone;
  partsDone: number;
  partsTotal: number;
  /** Agents at work on it, the chat itself not counted. */
  working: number;
  /** The first thing it waits on you for. */
  first: TaskRequest | null;
  /** Who it's waiting its turn at, when that's all that's happening. */
  queuedFor: string | null;
  parts: TrayPart[];
  /** Agents on the whole task rather than a part, the chat itself not counted. */
  agents: TrayAgent[];
  /** What it waits on you for that isn't about one part. */
  asks: TaskRequest[];
  /** The chat holds the whole task: it's the one coordinating. */
  coordinating: boolean;
  /** Agents that carry on while it waits on you. */
  carries: number;
}

export interface TrayView {
  rows: TrayRow[];
  /** Terminals the rows list, so the jobs line doesn't count them again. */
  shown: Set<string>;
}

export interface TrayInput {
  tasks: readonly Task[];
  /** The chat whose tray this is. */
  chat: string;
  /** The terminals this chat opened as workers. */
  workers: ReadonlySet<string>;
  /** Each terminal's name, as everywhere else (agentNames). */
  names: ReadonlyMap<string, string>;
  /** Each terminal's type; missing when it's gone. */
  types: ReadonlyMap<string, string>;
  /** Whether a terminal is busy now; undefined when Feynest can't tell. */
  busy: (terminal: string) => boolean | undefined;
}

/** Rows shown before "+N more". */
export const ROWS_SHOWN = 3;

/** The requests in the order they need you: an answer holds someone up, a check doesn't. */
const KIND_ORDER: RequestKind[] = ["approve", "decide", "allow", "stuck", "check"];
const byNeed = (a: TaskRequest, b: TaskRequest) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.at.localeCompare(b.at);

/**
 * A task this chat is running: it, or a worker it opened, is on it, it made
 * it, or it handed it to someone, an agent you opened yourself included
 * (T-81: Claude 12, opened by the user, worked on T-78 for the manager and
 * never showed above its message box).
 */
export function belongsTo(task: Task, input: Pick<TrayInput, "chat" | "workers">): boolean {
  if (task.closed) return false;
  // Making a task holds it only until someone takes it: then it's in the tray
  // of the chat that works on it or handed it out, not also its maker's.
  if (task.madeFrom?.target === input.chat && task.tries.length === 0) return true;
  const mine = `terminal:${input.chat}`;
  return task.tries.some((t) => t.terminal === input.chat || input.workers.has(t.terminal) || t.by === mine);
}

/** The part a request is about, if it's about one. */
function partOf(task: Task, request: TaskRequest): string | null {
  if (request.part) return request.part;
  return tryOf(task, request.try)?.part ?? null;
}

/** What a queued try waits for: the live work its agent is on now, here or on another task. */
function aheadOf(t: Try, task: Task, input: TrayInput): string | null {
  if (t.state !== "queued") return null;
  for (const other of [task, ...input.tasks.filter((x) => x.id !== task.id)]) {
    const busy = currentTries(other).find((x) => x.id !== t.id && x.terminal === t.terminal && isLive(x.state));
    if (!busy) continue;
    const part = busy.part ? other.parts.find((p) => p.id === busy.part) : null;
    return part ? part.text : `T-${other.n}`;
  }
  return null;
}

/** Whether its terminal is on another task now: what it's busy with is that one's. */
const onOther = (t: Try, task: Task, input: TrayInput) =>
  input.tasks.some((other) => other.id !== task.id && !other.closed && currentTries(other).some((x) => x.terminal === t.terminal && isLive(x.state)));

function agentOf(t: Try, partState: PartState | null, task: Task, input: TrayInput): TrayAgent {
  const busy = input.busy(t.terminal);
  const asks = task.requests.some((r) => r.try === t.id && !r.answer && r.kind !== "check" && r.kind !== "stuck");
  let tone: AgentTone;
  // A part that's done is done, whatever became of the agent after.
  if (partState === "done") tone = "done";
  // It reported on the whole task, and is at work again: on a follow-up about it, most
  // likely (the manager's message after a check). Not when it's on another task now (T-81).
  else if (t.state === "reported" && t.part === null && busy === true && !task.closed && !onOther(t, task, input)) tone = "working";
  else if (t.state === "reported") tone = "done";
  else if (t.state === "queued" || t.state === "sending") tone = "queued";
  else if (t.state === "paused" || asks) tone = "waiting";
  else if (t.state === "working" || t.state === "has") tone = "working";
  else if (t.state === "quiet" || t.state === "nudged") tone = "quiet";
  else tone = "stopped";
  return {
    terminal: t.terminal,
    tryId: t.id,
    name: input.names.get(t.terminal) ?? t.name,
    type: input.types.get(t.terminal) ?? "",
    state: t.state,
    tone,
    // Working by the task, and not idle by its terminal.
    spinning: tone === "working" && busy !== false,
    since: t.at,
    here: input.types.has(t.terminal),
    after: tone === "queued" ? aheadOf(t, task, input) : null,
  };
}

export function trayRow(task: Task, input: TrayInput): TrayRow {
  const current = currentTries(task);
  // Answered ones are on their way; one that didn't arrive still needs you.
  const requests = task.requests.filter((r) => !r.answer || r.answer.failed).sort(byNeed);
  // The chat already presents its own CLI approvals/questions above the composer.
  // Keep the row's waiting state, but don't render those controls a second time.
  const visibleRequests = requests.filter((r) => r.kind !== "allow" || tryOf(task, r.try)?.terminal !== input.chat);
  const parts: TrayPart[] = task.parts.map((p) => {
    const on = current.find((t) => t.part === p.id) ?? null;
    return {
      id: p.id,
      text: p.text,
      state: p.state,
      agent: on ? agentOf(on, p.state, task, input) : null,
      meantFor: !on && p.terminal ? (input.names.get(p.terminal) ?? null) : null,
      asks: visibleRequests.filter((r) => partOf(task, r) === p.id),
    };
  });
  const onParts = new Set(parts.map((p) => p.agent?.terminal).filter(Boolean));
  // The whole task: not the chat's own hold, and not an agent already shown on a part.
  const whole = current.filter((t) => t.part === null && t.terminal !== input.chat && !onParts.has(t.terminal));
  const agents = whole.filter((t) => isLive(t.state) || t.state === "queued" || t.state === "sending" || task.parts.length === 0).map((t) => agentOf(t, null, task, input));
  const all = [...parts.flatMap((p) => (p.agent ? [p.agent] : [])), ...agents];
  const working = new Set(all.filter((a) => a.tone === "working" || a.tone === "waiting" || a.tone === "quiet").map((a) => a.terminal)).size;
  const queued = all.filter((a) => a.tone === "queued");
  const first = requests[0] ?? null;
  const column = columnOf(task);
  const tone: RowTone = first ? (first.kind === "check" ? "check" : "needs") : column === "working" && working === 0 && queued.length > 0 ? "queued" : "working";
  const own = current.find((t) => t.part === null && t.terminal === input.chat);
  return {
    task,
    tone,
    partsDone: task.parts.filter((p) => p.state === "done").length,
    partsTotal: task.parts.length,
    working,
    first,
    queuedFor: tone === "queued" ? queued[0].name : null,
    parts,
    agents,
    asks: visibleRequests.filter((r) => {
      const p = partOf(task, r);
      return !p || !task.parts.some((x) => x.id === p);
    }),
    coordinating: !!own && isLive(own.state),
    carries: carriesOn(task),
  };
}

const TONE_RANK: Record<RowTone, number> = { needs: 0, check: 1, working: 2, queued: 3 };

/** The rows: what needs you first, then what's going, then what waits its turn; oldest first in each. */
export function buildTray(input: TrayInput): TrayView {
  const rows = input.tasks
    .filter((t) => belongsTo(t, input))
    .map((t) => trayRow(t, input))
    // Nothing going and nothing asked: it's on the board, not in the tray.
    .filter((r) => r.first || columnOf(r.task) === "working")
    .sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone] || a.task.n - b.task.n);
  const shown = new Set<string>();
  for (const r of rows) for (const a of [...r.parts.flatMap((p) => (p.agent ? [p.agent] : [])), ...r.agents]) shown.add(a.terminal);
  return { rows, shown };
}

/** "4m", "2h 5m": how long an agent has been on it; nothing in its first minute (the clock ticks by the half minute). */
export function since(iso: string, now: number): string | null {
  const s = Math.max(0, Math.round((now - (Date.parse(iso) || now)) / 1000));
  if (s < 60) return null;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}
