import type { SecretAsk } from "../../../shared/secret-ask";
import type { BrowserAsk } from "../../../shared/browser-permission";
import type { BugReport } from "../../../shared/bug-report";
import type { CanvasRequest } from "../../../shared/canvas-ops";
import type { ChatTranscript, OpenAsk } from "../../../shared/chat-transcript";
import { currentTries, isLive, tryOf, type Task, type TaskRequest } from "../../../shared/task";
import type { BarCounts } from "./jobBarModel";
import type { TrayRow } from "./taskTrayModel";

/**
 * What waits on you above a chat's message box (T-114), as one list: the
 * chat's own questions and approvals, those of the agents it started, what
 * its tasks ask, and the drawings its agents want to change. Pure, so the
 * order and the copies left out are tested without React.
 */

/** A terminal, as far as who started it goes. */
export interface TreeTerminal {
  id: string;
  parentTerminalId?: string;
  origin?: string;
  stashed?: boolean;
}

/** The agents a chat started, and the ones those started, all the way down. The chat itself isn't in it. */
export function chatTree(chat: string, terminals: readonly TreeTerminal[]): Set<string> {
  const children = new Map<string, string[]>();
  for (const t of terminals) {
    if (t.stashed || t.origin !== "agent" || !t.parentTerminalId) continue;
    children.set(t.parentTerminalId, [...(children.get(t.parentTerminalId) ?? []), t.id]);
  }
  const tree = new Set<string>();
  const queue = [chat];
  while (queue.length > 0) {
    for (const id of children.get(queue.shift()!) ?? []) {
      if (id === chat || tree.has(id)) continue;
      tree.add(id);
      queue.push(id);
    }
  }
  return tree;
}

export type WaitingAsks = Pick<ChatTranscript, "questions" | "approvals">;

/** The asks open in one chat. `early` is what the engine said was open before this window had the chat's record. */
export function openAsksOf(terminalId: string, transcript: WaitingAsks | undefined, early?: WaitingAsks): OpenAsk[] {
  const out: OpenAsk[] = [];
  const seen = new Set<string>();
  for (const from of [transcript, early]) {
    if (!from) continue;
    for (const approval of from.approvals) {
      if (seen.has(approval.requestId)) continue;
      seen.add(approval.requestId);
      out.push({ ...stampOf(terminalId, approval), blocking: true, kind: "approval", approval });
    }
    for (const question of from.questions) {
      if (seen.has(question.requestId)) continue;
      seen.add(question.requestId);
      out.push({ ...stampOf(terminalId, question), blocking: !question.afterTurn, kind: "question", question });
    }
  }
  return out;
}

function stampOf(terminalId: string, pending: { requestId: string; ask?: { key: string; at: string } }) {
  const { requestId, ask } = pending;
  return { key: ask?.key ?? `${terminalId}:0:${requestId}`, at: ask?.at ?? "", terminalId, requestId };
}

/** Where an ask is listed: this chat's own, one of its tasks, or an agent it started that is on no task. */
export type DockSource = { kind: "chat" } | { kind: "task"; task: Task } | { kind: "agent"; terminal: string };

export type DockAsk = {
  key: string;
  at: string;
  /** Its agent is stopped until you answer. */
  blocking: boolean;
  source: DockSource;
  /** Who asks: their terminal, when it has one, and the name to fall back on. */
  terminal: string | null;
  byName: string;
} & (
  | { kind: "chat"; ask: OpenAsk }
  /** One agent's questions on a task go together; anything else is on its own. */
  | { kind: "task"; task: Task; requests: TaskRequest[] }
  | { kind: "canvas"; request: CanvasRequest }
  | { kind: "browser"; ask: BrowserAsk }
  | { kind: "secret"; ask: SecretAsk }
  | { kind: "report"; report: BugReport }
);

export interface DockInput {
  chat: string;
  /** The agents it started (chatTree). */
  tree: ReadonlySet<string>;
  /** The tasks in its tray (belongsTo). */
  tasks: readonly Task[];
  asksOf: (terminal: string) => readonly OpenAsk[];
  canvas: readonly CanvasRequest[];
  /** Pending browser permission asks (from BrowserService). */
  browser?: readonly BrowserAsk[];
  /** Commits and pushes stopped for a secret. */
  secrets?: readonly SecretAsk[];
  /** Agent-drafted bug reports waiting for human review (never auto-posted). */
  reports?: readonly BugReport[];
  /** The workdesk this chat manages, if it's a manager: it also shows the browser asks of that workdesk's other agents. */
  managesWorkdesk?: string | null;
}

/** Still needs you: not answered, or the answer didn't arrive. A finish to check isn't an ask. */
const isOpen = (r: TaskRequest) => r.kind !== "check" && (!r.answer || !!r.answer.failed);

const compareDockAsks = (a: DockAsk, b: DockAsk) =>
  Number(b.blocking) - Number(a.blocking) || a.at.localeCompare(b.at) || a.key.localeCompare(b.key);

/** Converts agent-drafted open bug reports in scope into non-blocking `report:{id}` dock asks. */
export function reportDockAsks(
  reports: readonly BugReport[],
  scope: {
    chat: string;
    tree: ReadonlySet<string>;
    tasks: readonly Task[];
    managesWorkdesk?: string | null;
  },
): DockAsk[] {
  const { chat, tree, tasks, managesWorkdesk = null } = scope;
  const sourceOf = (terminal: string): DockSource => {
    if (terminal === chat) return { kind: "chat" };
    const task = tasks.find((t) => currentTries(t).some((tr) => tr.terminal === terminal && isLive(tr.state)));
    return task ? { kind: "task", task } : { kind: "agent", terminal };
  };

  const out: DockAsk[] = [];
  const seen = new Set<string>();
  for (const report of reports) {
    if (seen.has(report.id)) continue;
    if (report.origin.by !== "agent") continue;
    if (report.state !== "draft" && report.state !== "reviewed") continue;
    const terminal = report.origin.terminalId;
    if (terminal !== chat && !tree.has(terminal) && !managesWorkdesk) continue;
    seen.add(report.id);
    out.push({
      key: `report:${report.id}`,
      at: new Date(report.updatedAt || report.createdAt).toISOString(),
      blocking: false,
      source: sourceOf(terminal),
      terminal,
      byName: report.origin.agentName ?? "",
      kind: "report",
      report,
    });
  }
  return out;
}

/** Merges agent-drafted bug reports into an existing dock ask list while preserving canonical ordering. */
export function mergeReportAsks(
  asks: readonly DockAsk[],
  reports: readonly BugReport[],
  scope: {
    chat: string;
    tree: ReadonlySet<string>;
    tasks: readonly Task[];
    managesWorkdesk?: string | null;
  },
): DockAsk[] {
  const reportAsks = reportDockAsks(reports, scope);
  if (reportAsks.length === 0) return [...asks];
  const existingKeys = new Set(asks.map((a) => a.key));
  const added = reportAsks.filter((a) => !existingKeys.has(a.key));
  if (added.length === 0) return [...asks];
  return [...asks, ...added].sort(compareDockAsks);
}

/**
 * Every ask once, the ones holding an agent up first, then the oldest. An
 * agent waiting in its chat also puts an `allow` on its task: that's the
 * same ask, so only the chat's is listed, under the task.
 */
export function dockAsks({ chat, tree, tasks, asksOf, canvas, browser = [], secrets = [], reports = [], managesWorkdesk = null }: DockInput): DockAsk[] {
  const out: DockAsk[] = [];
  const open = tasks.map((task) => ({ task, requests: task.requests.filter(isOpen) }));
  const allowed = new Map<string, Task>();
  for (const { task, requests } of open) {
    for (const r of requests) {
      const terminal = r.kind === "allow" ? tryOf(task, r.try)?.terminal : undefined;
      if (terminal && !allowed.has(terminal)) allowed.set(terminal, task);
    }
  }
  const workingOn = (terminal: string) => allowed.get(terminal) ?? tasks.find((task) => currentTries(task).some((t) => t.terminal === terminal && isLive(t.state)));
  const sourceOf = (terminal: string): DockSource => {
    if (terminal === chat) return { kind: "chat" };
    const task = workingOn(terminal);
    return task ? { kind: "task", task } : { kind: "agent", terminal };
  };

  const inChats = new Set<string>();
  for (const terminal of new Set([chat, ...tree, ...allowed.keys()])) {
    for (const ask of asksOf(terminal)) {
      inChats.add(terminal);
      out.push({ key: ask.key, at: ask.at, blocking: ask.blocking, source: sourceOf(terminal), terminal, byName: "", kind: "chat", ask });
    }
  }

  for (const { task, requests } of open) {
    const source: DockSource = { kind: "task", task };
    const asked = new Map<string, TaskRequest[]>();
    for (const r of requests) {
      const terminal = tryOf(task, r.try)?.terminal ?? (r.by.startsWith("terminal:") ? r.by.slice("terminal:".length) : null);
      // Its own question or permission is in its chat: this chat's is above, a worker's is listed already.
      if (r.kind === "allow" && terminal && (terminal === chat || inChats.has(terminal))) continue;
      if (r.kind === "decide" && !r.answer) {
        asked.set(r.by, [...(asked.get(r.by) ?? []), r]);
        continue;
      }
      out.push({ key: `task:${task.id}:${r.id}`, at: r.at, blocking: r.kind !== "stuck" && !r.meanwhile, source, terminal, byName: r.byName, kind: "task", task, requests: [r] });
    }
    for (const [by, list] of asked) {
      const first = list.reduce((a, b) => (a.at <= b.at ? a : b));
      const terminal = tryOf(task, first.try)?.terminal ?? (by.startsWith("terminal:") ? by.slice("terminal:".length) : null);
      out.push({ key: `task:${task.id}:decide:${by}`, at: first.at, blocking: list.some((r) => !r.meanwhile), source, terminal, byName: first.byName, kind: "task", task, requests: list });
    }
  }

  for (const request of canvas) {
    const task = request.task ? tasks.find((t) => t.id === request.task!.id) : undefined;
    if (request.terminalId !== chat && !tree.has(request.terminalId) && !task) continue;
    const source: DockSource = request.terminalId === chat ? { kind: "chat" } : task ? { kind: "task", task } : { kind: "agent", terminal: request.terminalId };
    out.push({ key: `canvas:${request.id}`, at: new Date(request.at).toISOString(), blocking: false, source, terminal: request.terminalId, byName: request.name, kind: "canvas", request });
  }

  for (const ask of secrets) {
    if (ask.terminalId !== chat && !tree.has(ask.terminalId) && !tasks.some((task) => currentTries(task).some((x) => x.terminal === ask.terminalId && isLive(x.state)))) continue;
    out.push({ key: `secret:${ask.id}`, at: new Date(ask.at).toISOString(), blocking: true, source: sourceOf(ask.terminalId), terminal: ask.terminalId, byName: "", kind: "secret", ask });
  }

  for (const ask of browser) {
    const terminal = ask.actor.startsWith("terminal:") ? ask.actor.slice("terminal:".length) : null;
    if (terminal !== chat && !(terminal && tree.has(terminal)) && !(managesWorkdesk && ask.workdeskId === managesWorkdesk)) continue;
    const source: DockSource = terminal === chat || !terminal ? { kind: "chat" } : sourceOf(terminal);
    out.push({
      key: `browser:${ask.id}`,
      at: new Date(ask.at).toISOString(),
      blocking: true,
      source,
      terminal,
      byName: "",
      kind: "browser",
      ask,
    });
  }

  for (const reportAsk of reportDockAsks(reports, { chat, tree, tasks, managesWorkdesk })) {
    out.push(reportAsk);
  }

  return out.sort(compareDockAsks);
}

/** A task this chat's own agent is stuck on, for the card that says why. */
export interface StuckAsk {
  key: string;
  task: Task;
  part: string | null;
}

const isOwnStuck = (ask: DockAsk, chat: string) =>
  ask.kind === "task" && ask.terminal === chat && ask.requests.every((r) => r.kind === "stuck" && !r.answer);

/** What this chat's own agent is stuck on. */
export function ownStuck(asks: readonly DockAsk[], chat: string): StuckAsk[] {
  return asks.flatMap((a) => (a.kind === "task" && isOwnStuck(a, chat) ? [{ key: a.key, task: a.task, part: tryOf(a.task, a.requests[0].try)?.part ?? null }] : []));
}

/** The asks without those: its failure or limit card, right above, says it already (T-132). */
export function withoutOwnStuck(asks: readonly DockAsk[], chat: string): DockAsk[] {
  return asks.filter((a) => !isOwnStuck(a, chat));
}

/** The ask to show: the one being read while it's still open, else the first. */
export function frontAsk(asks: readonly DockAsk[], reading: string | undefined): DockAsk | null {
  return asks.find((a) => a.key === reading) ?? asks[0] ?? null;
}

export interface AskGroup {
  id: string;
  source: DockSource;
  asks: DockAsk[];
}

/** The jump list: this chat's first, then each task and agent, in the order they first need you. */
export function askGroups(asks: readonly DockAsk[]): AskGroup[] {
  const groups = new Map<string, AskGroup>();
  for (const ask of asks) {
    const id = ask.source.kind === "chat" ? "chat" : ask.source.kind === "task" ? `task:${ask.source.task.id}` : `agent:${ask.source.terminal}`;
    const group = groups.get(id);
    if (group) group.asks.push(ask);
    else groups.set(id, { id, source: ask.source, asks: [ask] });
  }
  return [...groups.values()].sort((a, b) => Number(b.id === "chat") - Number(a.id === "chat"));
}

/** The asks listed under one task, for its row's "2 asks". */
export const asksOnTask = (asks: readonly DockAsk[], taskId: string) => asks.filter((a) => a.source.kind === "task" && a.source.task.id === taskId);

export type NeedsYouView = "open" | "folded";

/**
 * Whether the full card shows. What you chose holds until nothing's left.
 * Otherwise it opens by itself only when that can't get in your way: the
 * message box is empty and you're at the end of the conversation. Once
 * open it stays open, so typing doesn't move it.
 */
export function needsYouView(chosen: NeedsYouView | undefined, at: { typing: boolean; scrolledUp: boolean }): NeedsYouView {
  if (chosen) return chosen;
  return at.typing || at.scrolledUp ? "folded" : "open";
}

export interface ActivitySummary {
  /** The one task there is, named in the line; with several, just how many. */
  task: TrayRow | null;
  tasks: number;
  /** Finished, for you to look at. */
  toCheck: number;
  /** The jobs, with the agents at work on the tasks counted as workers, each once. */
  counts: BarCounts;
}

/** Minimum delay after a front ask transitions before its action buttons accept clicks. */
export const ASK_CLICK_GUARD_MS = 400;

export interface AskClickGuardState {
  key: string | null;
  shownAt: number;
}

/** Updates the click-guard clock whenever the front ask's key changes. */
export function nextClickGuard(prev: AskClickGuardState, frontKey: string | null, now: number): AskClickGuardState {
  if (prev.key === frontKey) return prev;
  return { key: frontKey, shownAt: now };
}

/** Remaining milliseconds until actions on `frontKey` may accept clicks (0 when ready). */
export function clickGuardRemainingMs(
  guard: AskClickGuardState,
  frontKey: string | null,
  now: number,
  guardMs = ASK_CLICK_GUARD_MS,
): number {
  if (!frontKey) return 0;
  if (guard.key !== frontKey) return guardMs;
  return Math.max(0, guardMs - Math.max(0, now - guard.shownAt));
}

/** True while clicks on a newly promoted front ask must be blocked to prevent double-click accidents. */
export function isAskClickGuarded(
  guard: AskClickGuardState,
  frontKey: string | null,
  now: number,
  guardMs = ASK_CLICK_GUARD_MS,
): boolean {
  return clickGuardRemainingMs(guard, frontKey, now, guardMs) > 0;
}

/** What's going on, for one quiet line. */
export function activitySummary(rows: readonly TrayRow[], counts: BarCounts): ActivitySummary {
  const onTasks = new Map<string, string>();
  for (const row of rows) {
    for (const agent of [...row.parts.flatMap((p) => (p.agent ? [p.agent] : [])), ...row.agents])
      if (agent.tone === "working" || agent.tone === "waiting" || agent.tone === "quiet") onTasks.set(agent.terminal, agent.type);
  }
  return {
    task: rows.length === 1 ? rows[0] : null,
    tasks: rows.length,
    toCheck: rows.filter((r) => r.tone === "check").length,
    counts: { ...counts, workers: counts.workers + onTasks.size, workerTypes: [...new Set([...counts.workerTypes, ...[...onTasks.values()].filter(Boolean)])] },
  };
}
