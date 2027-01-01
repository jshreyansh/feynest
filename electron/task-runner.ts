import { APPROVED_WORKERS, CODING_WORKERS } from "./delegation-policy";
/**
 * Tasks and the agents on them (docs/architecture/task-board.md, "How it
 * moves"): hands a brief to a terminal, says what it sees the agent do, takes
 * your answers and messages to it, and asks once when it stops without a
 * report. What each of these does to a task is in shared/task.ts; this only
 * says when.
 *
 * A terminal has one task at a time. Another handed to it waits here, and goes
 * when its turn and its task are over.
 */
import type { Task, TaskRequest, Try } from "../shared/task.js";
import * as T from "../shared/task.js";
import { readonlyQueue } from "./readonly-agent-run";
import { findAgentAdapter } from "../shared/agent-adapters.js";
import { parseNewTask, type NewTask } from "../shared/task-ops.js";
import type { Observed } from "../shared/task.js";
import type { ChatEvent } from "../shared/chat-events.js";
import type { TaskChange, TaskStore } from "./task-store";
import type { TaskWords } from "../shared/browser-permission";
import { fitsTaskFolder } from "../shared/workdesk-folders";

export interface TaskTerminal {
  id: string;
  name: string;
  type: string;
  workdesk: string;
  worktree: string | null;
  /** Running, with a process or a chat to type into. */
  running: boolean;
  agent: boolean;
  manager: boolean;
  /** Its workdesk is the one open. The others' agents are stopped until theirs is. */
  here: boolean;
  ptyId?: number | null;
  /** The agent that opened it, when one did (a manager opening a worker). */
  openedBy?: string | null;
  origin?: "user" | "agent";
  delegationRootId?: string;
  delegationDepth?: number;
  autoApprove?: boolean;
}

export interface SnapshotView {
  turn_state?: string;
  derived_status?: string;
  pty_alive?: boolean;
  foreground_tool?: string;
  foreground_tool_detail?: string;
  active_tool_calls?: number;
  last_hook_error?: string;
  last_reply?: string;
  last_output_at?: string;
  last_input_at?: string;
  last_meaningful_progress_at?: string;
  last_session_event_at?: string;
}

export interface RunnerDeps {
  store: TaskStore;
  curateFinish?: (task: Task, tryId: string, terminal: string, lessons: unknown) => Promise<unknown>;
  verifyFinish?: (task: Task, authorCli: string | null, cwd: string | null, signal?: AbortSignal) => Promise<T.ReportVerifier | null>;
  /** What a folder holds right now, as git's hash of it; null where that can't be told. */
  treeOf?: (dir: string) => Promise<{ tree: string; head: string | null } | null>;
  /** Keeps a picture or recording an agent shows for a line, as one of the task's files. Throws with words for the agent when it can't. */
  keepProof?: (task: Task, dir: string, file: string, by: T.Actor) => Promise<string>;
  terminal: (id: string) => Promise<TaskTerminal | null>;
  /** Types it in when the agent's turn is over. `tag` comes back through `mailDelivered` or `mailFailed` if it has to wait. */
  send: (to: TaskTerminal, text: string, tag: string, /** Pictures to go with it as pictures, where its CLI takes them (whole paths). */ images?: readonly string[]) => Promise<{ status: "delivered" | "queued" | "failed"; detail?: string }>;
  /** Messages with this tag that are still waiting are thrown away. */
  unsend: (terminal: string, tag: string) => void;
  /** What waits for its turn to end goes in now. */
  flush: (terminal: string) => Promise<void>;
  hasMail: (terminal: string) => boolean;
  busy: (terminal: string) => boolean;
  /** Stops the turn it's in. False when that can't be done. */
  interrupt: (to: TaskTerminal) => boolean;
  snapshot: (terminal: string) => SnapshotView | null;
  /** Tokens its session has used so far, where its CLI says. */
  tokens: (terminal: string) => number | null;
  observe: (terminal: string, dir: string | null, since: number) => Promise<Observed>;
  landed: (dir: string, files: string[], since: number) => Promise<T.Landed["state"] | null>;
  /** In chat mode: it has no terminal process, so one having ended says nothing. */
  inChat: (terminal: string) => boolean;
  /** Whether it waits for another agent's answer, over a wire. */
  awaits: (terminal: string) => boolean;
  /** Why an agent can't be opened on this workdesk (not installed), or null. */
  cantOpen: (type: string) => Promise<string | null>;
  /** It has opened every worker in the plan the person approved, so another is theirs to allow. */
  planFull?: (terminal: string) => boolean;
  /** Whether one can already message the other over a wire. */
  reaches: (from: string, to: string) => Promise<boolean>;
  /** Opens or wires it, passes the words on, and says what it did. Throws with words to show when it can't. */
  reach: (from: string, what: T.Reach) => Promise<string>;
  now: () => number;
}

export const QUIET_MS = 10 * 60_000;
export const START_MS = 2 * 60_000;
/** How long a chat and its terminal take to change places. */
export const MOVE_MS = 5_000;
/** A message starts its turn within this, or it isn't what started it. */
export const ABOUT_MS = 20_000;
/** A turn's end is believed once it has stayed ended this long. */
export const SETTLE_MS = 3_000;
/** Edits to a brief are told together. */
export const TELL_MS = 5_000;

const ENDED = new Set(["turn_complete", "turn_aborted"]);
const BUSY = new Set(["thinking", "in_turn", "tool_running", "tool_pending"]);
/** What a chat's stream says about its settings or its account, not about work going on. */
const CHAT_HOUSEKEEPING: ReadonlySet<ChatEvent["kind"]> = new Set(["settings", "capabilities", "context_policy", "context_controls", "history", "rate_limit", "session"]);

/** What a chat's stream last showed: it has no screen to watch, so this is all there is (T-81). */
interface ChatSeen {
  at: number;
  /** A turn is under way. */
  turn: boolean;
  /** Tool calls started and not yet answered. */
  tools: Set<string>;
}

/**
 * A tool call is running: a long build, a render, a wait on workers. Its
 * screen may stay still for as long as it runs, and that's work, not being
 * stuck (T-81). Telemetry stops believing a tool once its screen has been
 * still past its safety net, so one that's really hung still ends up quiet.
 */
export function midTool(snap: SnapshotView | null | undefined, chat?: Pick<ChatSeen, "tools"> | null): boolean {
  if (chat && chat.tools.size > 0) return true;
  if (!snap) return false;
  return snap.turn_state === "tool_running" || snap.turn_state === "tool_pending" || (snap.active_tool_calls ?? 0) > 0;
}

/** What was seen of an agent that's been quiet too long, in words for the stuck card. */
export function quietText(minutes: number, how: { ended: boolean; midTurn: boolean }): string {
  const m = `${minutes} minute${minutes === 1 ? "" : "s"}`;
  if (how.ended) return `Its turn ended, and it hasn't done anything for ${m}`;
  if (how.midTurn) return `Mid-turn, but no output, tool or message for ${m}`;
  return `No output, tool or message for ${m}`;
}
const LIMIT = /limit|quota|usage|credit|billing|429|overloaded|exhausted/i;
/** What a terminal's permission card says: the command it wants, so each new request reads as new (T-35). */
export function permissionText(snap: Pick<SnapshotView, "foreground_tool" | "foreground_tool_detail">): string | undefined {
  if (snap.foreground_tool === "AskUserQuestion") return "Asked you a question in its terminal";
  if (!snap.foreground_tool) return undefined;
  const tool = one(snap.foreground_tool, 60);
  const detail = snap.foreground_tool_detail ? one(snap.foreground_tool_detail, 140) : null;
  if (!detail) return `Wants your permission to use ${tool}`;
  return /^(bash|shell|exec|exec_command|local_shell)$/i.test(snap.foreground_tool) ? `Wants to run: ${detail}` : `Wants to use ${tool}: ${detail}`;
}

const one = (s: string, max = 200) => s.replace(/\s+/g, " ").trim().slice(0, max);
/** What an agent said, as plain words: whole ones, and marked when there was more. */
const words = (s: string, max = 400) => {
  const all = one(s.replace(/\*\*|`/g, ""), 4000);
  return all.length <= max ? all : `${all.slice(0, max).replace(/\s+\S*$/, "")}…`;
};

export interface HandOver {
  workdesk: string;
  id: string;
  part?: string | null;
  terminal: string;
  /** When it's busy: wait for it, or stop what it's doing. Absent, a busy one is refused so you can choose. `launch` is a terminal starting with the brief as its prompt. */
  how?: "queue" | "interrupt" | "launch";
  /** For `launch`: what's about to be made, before it's there to look up. */
  as?: { name: string; worktree: string };
  allowed?: string;
  note?: string;
  /**
   * To an agent outside the task's folder anyway. Without it that's refused:
   * its try would say it worked in one folder while the work is in another.
   * What you hand over yourself, having picked the agent, is never refused.
   */
  elsewhere?: boolean;
  by: T.Actor;
  /** Additional current-task validation for a scoped coordinator; never supplied by tools. */
  scopedOwner?: string;
}

/** What's said when a task with a folder goes to an agent in another one. */
export function wrongFolderText(task: Pick<Task, "n" | "folder">, name: string, dir: string | null): string {
  return `T-${task.n}'s folder is ${task.folder}, but ${name} is in ${dir ?? "no folder"}, so its try would record the wrong folder and its report would read changes from the wrong place. Open a worker there with spawn_terminal (folder: "${task.folder}") and hand it to that one. If the user wants it done where ${name} is, pass elsewhere: true.`;
}

export class TaskRunner {
  private readonly last = new Map<string, { turn?: string; error?: string }>();
  private readonly settling = new Map<string, ReturnType<typeof setTimeout>>();
  /** Edits waiting to be told, with the task as its agents know it. */
  /** What each chat waits on you for. */
  private readonly chatWaits = new Map<string, Set<string>>();
  /** What each chat's stream last showed. */
  private readonly chatSeen = new Map<string, ChatSeen>();
  /** Requests Feynest is acting on now. */
  private readonly reaching = new Set<string>();
  private readonly telling = new Map<string, { from: Task; timer: ReturnType<typeof setTimeout> }>();
  /** Started again with the app: nothing is typed into one until it has had a turn. */
  private readonly held = new Map<string, { started: boolean }>();
  /** The task a terminal's next turn is about, when a message here starts it. */
  private readonly about = new Map<string, { task: string; at: number }>();
  private readonly tokensAt = new Map<string, number>();
  /** Terminals whose turn now is about something other than what they were on: it doesn't pick that up again. */
  private readonly elsewhere = new Set<string>();
  private readonly pumping = new Set<string>();
  /** Agents are being stopped or started: what they do now isn't theirs. */
  private paused = false;
  private sweeper: ReturnType<typeof setInterval> | null = null;

  /** Reports a second agent is looking at now, each on its own: work sent back and finished again is another one. */
  private readonly checking = new Set<string>();
  private readonly verifyControllers = new Map<string, AbortController>();
  private stopped = false;

  constructor(private readonly deps: RunnerDeps) {
    deps.store.on("changed", (change) => this.told(change));
  }

  start(): void {
    this.stopped = false;
    // A check under way when Feynest closed never answered: it must not look like it still might.
    for (const task of this.deps.store.all()) {
      const v = task.report?.verifier;
      if (v?.state === "checking" && !this.checking.has(reportKey(task))) this.settleCheck(task, v.at, () => ({ ...v, state: "couldnt", passed: false, summary: "Feynest closed while it was being checked" }));
    }
    this.sweeper ??= setInterval(() => void this.sweep(), 30_000);
    this.sweeper.unref?.();
  }
  stop(): void {
    this.stopped = true;
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    for (const t of this.settling.values()) clearTimeout(t);
    for (const t of this.telling.values()) clearTimeout(t.timer);
    this.settling.clear();
    this.telling.clear();
    for (const controller of this.verifyControllers.values()) controller.abort();
    this.verifyControllers.clear();
    this.checking.clear();
  }

  /* ---------- finding ---------- */

  private open(): Task[] {
    return this.deps.store.all().filter((t) => !t.closed);
  }
  private triesAt(terminal: string, test: (t: Try) => boolean): Array<{ task: Task; try: Try }> {
    return this.open().flatMap((task) => T.currentTries(task).filter((t) => t.terminal === terminal && test(t)).map((t) => ({ task, try: t })));
  }
  /** It has a task try under way (queued, sent, working, or waiting on someone): it stays awake (electron/agent-sleep.ts). */
  hasActiveTry(terminal: string): boolean {
    return this.triesAt(terminal, (t) => T.isActive(t.state)).length > 0;
  }
  /** What a terminal is on now: what it's doing, else what it last was and may pick up again. */
  private at(terminal: string): { task: Task; try: Try } | null {
    const newest = (xs: Array<{ task: Task; try: Try }>) => xs.sort((a, b) => b.try.at.localeCompare(a.try.at))[0] ?? null;
    return newest(this.triesAt(terminal, (t) => T.isLive(t.state) || t.state === "sending")) ?? newest(this.triesAt(terminal, (t) => T.canResume(t.state)));
  }
  /**
   * The person's words for the task a terminal is working on now, and the part it's on:
   * what main checks a risky browser step against (shared/browser-permission.ts taskConflict).
   */
  wordsOf(terminal: string): TaskWords | null {
    const on = this.at(terminal);
    if (!on || !T.isLive(on.try.state)) return null;
    const { task, try: t } = on;
    const part = t.part ? task.parts.find((p) => p.id === t.part)?.text : undefined;
    // The words it was sent back with are part of what it was asked.
    return { title: task.title, body: t.note ? `${task.body}\n${t.note}` : task.body, doneWhen: task.doneWhen.map((l) => l.text), leaveAlone: task.leaveAlone, ...(part ? { part } : {}) };
  }
  /** The task a terminal is working on now, if any: what a drawing request it makes belongs to. */
  workingOn(terminal: string): { id: string; try: string } | null {
    const on = this.at(terminal);
    return on && T.isLive(on.try.state) ? { id: on.task.id, try: on.try.id } : null;
  }
  private occupied(terminal: string): boolean {
    return this.triesAt(terminal, (t) => T.isLive(t.state) || t.state === "sending").length > 0;
  }
  private tryIn(task: Task, terminal: string): Try | null {
    const mine = T.currentTries(task).filter((t) => t.terminal === terminal);
    return mine.find((t) => T.isLive(t.state)) ?? mine.find((t) => T.isActive(t.state) || T.canResume(t.state) || t.state === "reported") ?? null;
  }
  private change(task: Pick<Task, "workdesk" | "id">, by: T.Actor, fn: (task: Task, ctx: T.Ctx) => Task): Task {
    return this.deps.store.change(task.workdesk, task.id, by, fn);
  }
  private signal(task: Task, tryId: string, s: T.Signal): Task {
    const before = this.deps.store.get(task.workdesk, task.id);
    if (!before) return task;
    const after = this.change(before, "feynest", (t, ctx) => T.signal(t, ctx, tryId, s));
    const ended = (t: Task) => !T.isActive(T.tryOf(t, tryId)?.state ?? "stopped");
    if (ended(after) && !ended(before)) this.over(after, tryId);
    return after;
  }
  /** A try is over: count what it used, and let what waits for its terminal go. */
  private over(task: Task, tryId: string): void {
    const t = T.tryOf(task, tryId);
    if (!t) return;
    const began = this.tokensAt.get(tryId);
    const now = this.deps.tokens(t.terminal);
    this.tokensAt.delete(tryId);
    if (began !== undefined && now !== null && now > began) this.change(task, "feynest", (x) => ({ ...x, tries: x.tries.map((y) => (y.id === tryId ? { ...y, tokens: (y.tokens ?? 0) + now - began } : y)) }));
    setTimeout(() => void this.pump(t.terminal), 0).unref?.();
  }

  /* ---------- handing over ---------- */

  async handOver(req: HandOver): Promise<{ task: Task; try: string; brief: string; queued: boolean }> {
    const to: TaskTerminal | null =
      req.how === "launch" && req.as
        ? { id: req.terminal, name: req.as.name, type: "", workdesk: req.workdesk, worktree: req.as.worktree, running: false, agent: true, manager: false, here: true }
        : await this.deps.terminal(req.terminal);
    if (!to) throw new T.TaskError("That terminal has closed", 409);
    if (to.workdesk !== req.workdesk) throw new T.TaskError("That terminal is on another workdesk", 409);
    if (!to.agent) throw new T.TaskError("That's a plain shell. Hand it to an agent.", 409);
    if (!to.running && req.how !== "launch") throw new T.TaskError("That agent isn't running", 409);
    const task = this.deps.store.get(req.workdesk, req.id);
    if (!task) throw new T.TaskError("That task isn't there", 404);
    // A try records the folder its agent is in; a task's work belongs in the task's.
    const outside = !fitsTaskFolder(task.folder, to.worktree);
    if (outside && !req.elsewhere && req.by !== "user") throw Object.assign(new T.TaskError(wrongFolderText(task, to.name, to.worktree), 409), { code: "wrong_folder" });
    const part = req.part ?? null;
    const same = T.currentTries(task).find((t) => t.part === part && t.terminal === to.id);
    // Given back to whoever has it, with words: its own work doesn't make it busy.
    const others = this.triesAt(to.id, (t) => (T.isLive(t.state) || t.state === "sending") && t.id !== same?.id);
    const isBusy = req.how !== "launch" && (others.length > 0 || this.deps.busy(to.id) || this.triesAt(to.id, (t) => t.state === "queued" && t.id !== same?.id).length > 0);
    if (isBusy && !req.how) throw Object.assign(new T.TaskError(`${to.name} is busy`, 409), { code: "busy" });
    if (isBusy && req.how === "interrupt") {
      for (const o of others) this.stopTry(o.task, o.try.id, `stopped for T-${task.n}`, req.by, false);
      this.deps.interrupt(to);
    }
    const queued = isBusy && req.how === "queue";
    const shared = await this.sharesFolder(to);
    // Whoever had this part is stopped, so they don't go on with it.
    const had = T.currentTries(task).find((t) => t.part === part && T.isLive(t.state) && t.terminal !== to.id);
    const saved = this.change(task, req.by, (t, ctx) => {
      if (req.scopedOwner) {
        const owner = T.currentTries(t).find((x) => x.terminal === req.scopedOwner && x.part === null && T.isLive(x.state));
        const held = T.currentTries(t).find((x) => x.part === part && T.isActive(x.state));
        if (!owner || !part || to.openedBy !== req.scopedOwner || (held && held.terminal !== to.id)) throw new T.TaskError("Task ownership changed while delegation waited.", 403);
      }
      const next = T.handOver(t, ctx, { part, terminal: to.id, name: to.name, queued, ...(to.worktree ? { worktree: to.worktree } : {}), ...(shared ? { shared } : {}), ...(req.note?.trim() ? { note: req.note.trim().slice(0, 2000) } : {}), ...(req.allowed !== undefined ? { allowed: req.allowed } : {}) });
      // Said on the task, so nobody reads the work as done in the task's folder.
      return outside ? { ...next, history: [...next.history, { at: ctx.at, by: "feynest" as const, text: `${to.name} works in ${to.worktree ?? "no folder"}, not the task's folder ${t.folder}` }] } : next;
    });
    const tryId = saved.tries.at(-1)!.id;
    if (had) void this.halt(had.terminal);
    const brief = this.deps.store.withWholePaths(saved, T.briefText(saved, tryId));
    if (req.how === "launch") return { task: saved, try: tryId, brief, queued: false };
    if (!queued) await this.deliver(saved, tryId, to);
    return { task: this.deps.store.get(task.workdesk, task.id) ?? saved, try: tryId, brief, queued };
  }

  private async sharesFolder(to: TaskTerminal): Promise<boolean> {
    if (!to.worktree) return false;
    return this.open().some((t) => T.activeTries(t).some((x) => x.terminal !== to.id && x.worktree === to.worktree && T.isLive(x.state)));
  }

  private async deliver(task: Task, tryId: string, to: TaskTerminal): Promise<void> {
    this.signal(task, tryId, { saw: "sent" });
    const now = this.deps.store.get(task.workdesk, task.id) ?? task;
    const sent = await this.deps.send(to, this.deps.store.withWholePaths(now, T.briefText(now, tryId)), `brief|${task.workdesk}|${task.id}|${tryId}`, imagesOf(now.files));
    if (sent.status === "delivered") {
      this.isAbout(to.id, task);
      this.delivered(task, tryId);
    } else if (sent.status === "failed") this.signal(task, tryId, { saw: "undelivered", why: sent.detail ?? "It couldn't be typed in" });
  }
  private isAbout(terminal: string, task: Pick<Task, "workdesk" | "id">): void {
    this.about.set(terminal, { task: `${task.workdesk}/${task.id}`, at: this.deps.now() });
  }
  /** Feynest is typing something in that's about no task: another agent's question, say. */
  spokenTo(terminal: string): void {
    this.about.set(terminal, { task: "", at: this.deps.now() });
  }
  private delivered(task: Pick<Task, "workdesk" | "id">, tryId: string): void {
    const t = this.deps.store.get(task.workdesk, task.id);
    if (!t) return;
    this.signal(t, tryId, { saw: "delivered" });
    const x = T.tryOf(t, tryId);
    const tokens = x && this.deps.tokens(x.terminal);
    if (tokens !== null && tokens !== undefined && x) this.tokensAt.set(tryId, tokens);
  }

  /** The oldest task waiting for this terminal goes, if it can. */
  async pump(terminal: string): Promise<void> {
    if (this.paused || this.pumping.has(terminal) || this.held.has(terminal)) return;
    const next = this.triesAt(terminal, (t) => t.state === "queued").sort((a, b) => a.try.at.localeCompare(b.try.at))[0];
    if (!next || this.occupied(terminal) || this.deps.busy(terminal) || this.deps.hasMail(terminal)) return;
    this.pumping.add(terminal);
    try {
      const to = await this.deps.terminal(terminal);
      if (!to) this.signal(next.task, next.try.id, { saw: "closed" });
      else if (to.running) await this.deliver(next.task, next.try.id, to);
    } finally {
      this.pumping.delete(terminal);
    }
  }

  /** A queued task is sent now, whatever its terminal is doing. */
  async sendNow(workdesk: string, id: string, tryId: string): Promise<Task> {
    const task = this.deps.store.get(workdesk, id);
    const t = task && T.tryOf(task, tryId);
    if (!task || !t || t.state !== "queued") throw new T.TaskError("That isn't waiting any more", 409);
    const to = await this.deps.terminal(t.terminal);
    if (!to?.running) throw new T.TaskError("That agent isn't running", 409);
    this.held.delete(t.terminal);
    await this.deliver(task, tryId, to);
    if (T.tryOf(this.deps.store.get(workdesk, id)!, tryId)?.state === "sending") await this.deps.flush(t.terminal);
    return this.deps.store.get(workdesk, id)!;
  }

  /** Stop, pressed. The agent's turn stops too, so the board isn't saying it stopped while it goes on. */
  async stopFor(workdesk: string, id: string, tryId: string, by: T.Actor): Promise<Task> {
    const task = this.deps.store.get(workdesk, id);
    const t = task && T.tryOf(task, tryId);
    if (!task || !t) throw new T.TaskError("That try isn't there", 404);
    const was = t.state;
    const saved = this.stopTry(task, tryId, undefined, by, true);
    if (T.isLive(was)) await this.halt(t.terminal);
    return saved;
  }
  /** Stops the turn it's in, if it's in one. */
  private async halt(terminal: string): Promise<void> {
    const to = this.deps.busy(terminal) ? await this.deps.terminal(terminal) : null;
    if (to) this.deps.interrupt(to);
  }
  private stopTry(task: Task, tryId: string, why: string | undefined, by: T.Actor, pump: boolean): Task {
    const t = T.tryOf(task, tryId);
    const saved = this.change(task, by, (x, ctx) => {
      const next = T.stopTry(x, ctx, tryId);
      return why ? { ...next, tries: next.tries.map((y) => (y.id === tryId ? { ...y, why } : y)) } : next;
    });
    if (t) this.deps.unsend(t.terminal, `brief|${task.workdesk}|${task.id}|${tryId}`);
    if (pump) this.over(saved, tryId);
    return saved;
  }

  /** Accepted or dropped with an agent still on it: it's stopped. */
  async close(workdesk: string, id: string, as: "done" | "dropped", by: T.Actor): Promise<Task> {
    const task = this.deps.store.get(workdesk, id);
    if (!task) throw new T.TaskError("That task isn't there", 404);
    const on = T.activeTries(task);
    const saved = this.change(task, by, (t, ctx) => (as === "done" ? T.accept(t, ctx) : T.dropTask(t, ctx)));
    for (const t of on) {
      this.deps.unsend(t.terminal, `brief|${workdesk}|${id}|${t.id}`);
      if (T.isLive(t.state)) void this.halt(t.terminal);
      this.over(saved, t.id);
    }
    void this.checkLanded(saved);
    return saved;
  }

  /* ---------- talking ---------- */

  private async tell(terminal: string, text: string, task: Pick<Task, "workdesk" | "id">, about = "note|-", images: readonly string[] = []): Promise<{ ok: boolean; waiting: boolean; detail?: string }> {
    const to = await this.deps.terminal(terminal);
    if (!to?.running) return { ok: false, waiting: false, detail: to ? `${to.name} isn't running` : "Its terminal has closed" };
    const [kind, what] = about.split("|");
    const sent = await this.deps.send(to, text, `${kind}|${task.workdesk}|${task.id}|${what}`, images);
    if (sent.status === "delivered") this.isAbout(terminal, task);
    return { ok: sent.status !== "failed", waiting: sent.status === "queued", ...(sent.detail ? { detail: sent.detail } : {}) };
  }

  async answer(workdesk: string, id: string, requestId: string, text: string, by: T.Actor): Promise<Task> {
    const asked = this.deps.store.get(workdesk, id)?.requests.find((r) => r.id === requestId);
    const did = asked?.does && T.approves(text) ? (asked.answer?.did ?? (await this.doReach(workdesk, id, asked))) : undefined;
    const saved = this.deps.store.change(workdesk, id, by, (t, ctx) => T.answer(t, ctx, requestId, text, did));
    const r = saved.requests.find((x) => x.id === requestId);
    if (r) await this.deliverAnswer(saved, r);
    else if (asked) {
      // Whoever asked has gone. Anyone on it now is told; nobody, and it waits for the next brief.
      const live = T.activeTries(saved).filter((t) => T.isLive(t.state) && (!asked.part || t.part === null || t.part === asked.part));
      for (const t of live) void this.tell(t.terminal, `Task T-${saved.n}. Decided: ${one(asked.text, 500)} ${text.trim()}`, saved);
      if (live.length) this.change(saved, "feynest", (t) => ({ ...t, decisions: t.decisions.map((d) => (d.id === requestId ? { ...d, pending: false } : d)) }));
    }
    return this.deps.store.get(workdesk, id) ?? saved;
  }
  /** You said Go ahead: Feynest does it, once. Refused, the request stays as it was. */
  private async doReach(workdesk: string, id: string, r: TaskRequest): Promise<string> {
    if (this.reaching.has(r.id)) throw new T.TaskError("Feynest is doing it", 409);
    const task = this.deps.store.get(workdesk, id);
    const t = task && T.tryOf(task, r.try);
    const asker = t && (await this.deps.terminal(t.terminal));
    if (!task || !t || !asker?.running || !T.currentTries(task).includes(t) || !(T.isLive(t.state) || T.canResume(t.state))) throw new T.TaskError(`${r.byName} isn't on it any more. Choose Don't, or hand the task over again.`, 409);
    if (!asker.here) throw new T.TaskError("Open the workdesk it's on first", 409);
    this.reaching.add(r.id);
    try {
      return await this.deps.reach(asker.id, r.does!);
    } catch (err) {
      throw err instanceof T.TaskError ? err : new T.TaskError(err instanceof Error ? err.message : String(err), 409);
    } finally {
      this.reaching.delete(r.id);
    }
  }
  private async deliverAnswer(task: Task, r: TaskRequest): Promise<void> {
    const t = T.tryOf(task, r.try);
    if (!t || !r.answer) return;
    const text = r.kind === "approve" ? `You asked before: “${one(r.text, 500)}”. The user says: ${r.answer.text}${r.answer.did ? `. ${r.answer.did}` : ""}` : `You asked: “${one(r.text, 500)}”. The user's answer: ${r.answer.text}`;
    const sent = await this.tell(t.terminal, `Task T-${task.n}. ${text}`, task, `answer|${r.id}`);
    if (sent.waiting) return;
    // It isn't there to be told, and nothing says it will be.
    if (!sent.ok && !T.isLive(t.state)) this.change(task, "feynest", (x) => T.keepForBrief(x, r.id));
    else this.change(task, "feynest", (x, ctx) => T.answered(x, ctx, r.id, sent.ok ? undefined : (sent.detail ?? "It couldn't be typed in")));
  }

  async say(workdesk: string, id: string, text: string, by: T.Actor, byName: string, tryId?: string, fileIds: readonly string[] = []): Promise<Task> {
    const saved = this.deps.store.change(workdesk, id, by, (t, ctx) => T.post(t, ctx, byName, text, tryId, fileIds));
    const t = tryId ? T.tryOf(saved, tryId) : null;
    const m = saved.messages.at(-1);
    if (!t || !m) return saved;
    // Files with it go as their paths, and pictures as pictures where the agent takes them.
    const files = saved.files.filter((f) => m.files?.includes(f.id));
    const words = [text.trim() ? `The user says: ${text.trim()}` : "The user sent files.", files.length ? `Attached (also on the task):\n${T.filesText(files)}` : ""].filter(Boolean).join("\n\n");
    // It starts again with what you say, so a stop you've answered isn't one any more.
    const sent = await this.tell(t.terminal, `Task T-${saved.n}. ${words}`, saved, `say|${m.id}`, imagesOf(files));
    if (!sent.waiting) return this.deps.store.change(workdesk, id, "feynest", (x) => T.posted(x, m.id, sent.ok));
    return saved;
  }

  /** A message that had to wait went (or can't). */
  mailDelivered(tag: string, terminal?: string): void {
    const [kind, workdesk, id, what] = tag.split("|");
    if (!what || !this.deps.store.get(workdesk, id)) return;
    if (terminal) this.isAbout(terminal, { workdesk, id });
    if (kind === "brief") this.delivered({ workdesk, id }, what);
    else if (kind === "answer") this.deps.store.change(workdesk, id, "feynest", (t, ctx) => T.answered(t, ctx, what));
    else if (kind === "say") this.deps.store.change(workdesk, id, "feynest", (t) => T.posted(t, what, true));
  }
  mailFailed(tag: string, why: string): void {
    const [kind, workdesk, id, what] = tag.split("|");
    const task = what ? this.deps.store.get(workdesk, id) : null;
    if (!task) return;
    if (kind === "brief") this.signal(task, what, { saw: "undelivered", why });
    else if (kind === "answer") this.change(task, "feynest", (t, ctx) => T.answered(t, ctx, what, why));
    else if (kind === "say") this.change(task, "feynest", (t) => T.posted(t, what, false));
  }

  /** You changed the brief: whoever's on it hears what changed, once you've stopped typing. */
  private told({ before, task, by }: TaskChange): void {
    if (by !== "user" || !before) return;
    this.tellBrief(before, task, "The user changed");
  }
  /** Agents on a task hear its brief changed, together, a little after the last edit. */
  private tellBrief(before: Task, task: Task, who: string, except?: string): void {
    if (task.closed) return;
    const key = `${task.workdesk}/${task.id}`;
    const changed = briefChanges(before, task);
    const had = this.telling.get(key);
    if (!changed.length && !had) return;
    if (T.activeTries(task).every((t) => t.state === "queued")) return;
    if (!changed.length) return;
    if (had) clearTimeout(had.timer);
    const from = had?.from ?? before;
    const timer = setTimeout(() => {
      this.telling.delete(key);
      const now = this.deps.store.get(task.workdesk, task.id);
      if (!now || now.closed) return;
      const lines = briefChanges(from, now);
      if (!lines.length) return;
      for (const t of T.activeTries(now)) {
        // One still waiting gets the brief as it is when it goes; one handed over since the change has it.
        if (t.state === "queued" || from.tries.every((x) => x.id !== t.id) || t.terminal === except) continue;
        void this.tell(t.terminal, `${who} task T-${now.n} (“${one(now.title)}”):\n${lines.map((l) => `- ${l}`).join("\n")}`, now);
      }
    }, TELL_MS);
    timer.unref?.();
    this.telling.set(key, { from, timer });
  }

  /* ---------- what's seen of an agent ---------- */

  onSnapshot(terminal: string, snap: SnapshotView): void {
    if (this.paused) return;
    const was = this.last.get(terminal);
    if (snap.derived_status === "exited" && !this.deps.inChat(terminal)) {
      this.last.delete(terminal);
      this.elsewhere.delete(terminal);
      this.unsettle(terminal);
      void this.exited(terminal);
      return;
    }
    const turn = snap.turn_state;
    this.last.set(terminal, { turn, error: snap.last_hook_error });
    const held = this.held.get(terminal);
    if (held) {
      if (turn && BUSY.has(turn)) held.started = true;
      else if (held.started && turn && ENDED.has(turn)) this.held.delete(terminal);
    }
    if (!turn || (turn === was?.turn && snap.last_hook_error === was?.error)) {
      if (!turn || !BUSY.has(turn)) void this.pump(terminal);
      return;
    }
    if (BUSY.has(turn)) {
      this.unsettle(terminal);
      // Seen going from one busy state to another is the same turn.
      if (!was?.turn || !BUSY.has(was.turn)) this.working(terminal);
    } else if (turn === "awaiting_input") {
      this.unsettle(terminal);
      const x = this.at(terminal);
      // A chat's own stream says what it asks, in its words (chatAsks).
      if (x && T.isLive(x.try.state) && !this.deps.inChat(terminal)) this.signal(x.task, x.try.id, { saw: "permission", text: permissionText(snap) });
    } else if (ENDED.has(turn)) {
      this.unsettle(terminal);
      this.elsewhere.delete(terminal);
      const timer = setTimeout(() => {
        this.settling.delete(terminal);
        this.turnOver(terminal);
      }, SETTLE_MS);
      timer.unref?.();
      this.settling.set(terminal, timer);
    }
  }
  /** Its process ended: closed, stopped with its workdesk, or its agent quit. */
  /** A chat ended: closed, or its agent quit, unless it's only moving to its terminal. */
  chatExited(terminal: string): void {
    const timer = setTimeout(() => {
      if (!this.deps.inChat(terminal)) void this.deps.terminal(terminal).then((to) => (to?.running ? undefined : this.exited(terminal)));
    }, MOVE_MS);
    timer.unref?.();
  }
  private async exited(terminal: string): Promise<void> {
    const to = await this.deps.terminal(terminal).catch(() => null);
    if (this.paused) return;
    for (const x of this.triesAt(terminal, (t) => T.isActive(t.state))) {
      if (x.try.state === "queued") {
        // What waits for it waits on, unless it's gone for good.
        if (!to) this.signal(x.task, x.try.id, { saw: "closed" });
        else this.held.set(terminal, { started: false });
      } else if (!to) this.signal(x.task, x.try.id, { saw: "closed" });
      else if (!to.here) this.signal(x.task, x.try.id, { saw: "restarted", why: "Interrupted when you opened another workdesk" });
      else this.signal(x.task, x.try.id, { saw: "failed", why: "Its agent isn't running any more" });
    }
    if (!to) this.held.delete(terminal);
  }
  private unsettle(terminal: string): void {
    const t = this.settling.get(terminal);
    if (t) clearTimeout(t);
    this.settling.delete(terminal);
  }
  /**
   * Something came through a chat's stream. A chat has no screen whose output
   * says it's alive, so without this a manager working in its chat (a long
   * render, coordinating workers) looked quiet from the moment it took its
   * part (T-81).
   */
  chatActivity(terminal: string, event: Pick<ChatEvent, "kind"> & { block?: string; toolCallId?: string }): void {
    if (event.kind === "exited") return void this.chatSeen.delete(terminal);
    if (CHAT_HOUSEKEEPING.has(event.kind)) return;
    const seen = this.chatSeen.get(terminal) ?? { at: 0, turn: false, tools: new Set<string>() };
    seen.at = this.deps.now();
    if (event.kind === "user_message") seen.turn = true;
    else if (event.kind === "block_start") {
      seen.turn = true;
      if (event.block === "tool" && event.toolCallId) seen.tools.add(event.toolCallId);
    } else if (event.kind === "tool_result" && event.toolCallId) seen.tools.delete(event.toolCallId);
    else if (event.kind === "turn_ended") {
      seen.turn = false;
      seen.tools.clear();
    }
    this.chatSeen.set(terminal, seen);
  }
  /** A chat waits on you: for a permission, or its own question. */
  chatAsks(terminal: string, request: string, text: string): void {
    if (this.paused) return;
    const waiting = this.chatWaits.get(terminal) ?? new Set<string>();
    this.chatWaits.set(terminal, waiting.add(request));
    const x = this.at(terminal);
    if (x && T.isLive(x.try.state)) this.signal(x.task, x.try.id, { saw: "permission", text: one(text, 200) });
  }
  /** Answered (null: all of it, the turn is over). When nothing waits any more, it's working again. */
  chatSettled(terminal: string, request: string | null): void {
    const waiting = this.chatWaits.get(terminal);
    if (!waiting) return;
    if (request === null) waiting.clear();
    else waiting.delete(request);
    if (waiting.size > 0) return;
    this.chatWaits.delete(terminal);
    const x = this.at(terminal);
    if (x && x.try.state === "paused") this.signal(x.task, x.try.id, { saw: "working" });
  }
  private working(terminal: string): void {
    const about = this.about.get(terminal);
    this.about.delete(terminal);
    const x = this.at(terminal);
    if (!x) return;
    // One that's over is picked up again by what you say on it, or by what you
    // type while it's stuck; not by a message about something else, and not once
    // you've left it for later.
    if (!T.isLive(x.try.state) && x.try.state !== "sending") {
      const told = about && this.deps.now() - about.at < ABOUT_MS;
      if (told && about.task !== `${x.task.workdesk}/${x.task.id}`) return void this.elsewhere.add(terminal);
      if (!told && !x.task.requests.some((r) => r.kind === "stuck" && r.try === x.try.id)) return;
    }
    // A terminal that began with the brief as its prompt: its first turn is the delivery.
    if (x.try.state === "sending") this.delivered(x.task, x.try.id);
    const now = this.deps.store.get(x.task.workdesk, x.task.id);
    if (now) this.signal(now, x.try.id, { saw: "working" });
  }
  private turnOver(terminal: string): void {
    const snap = this.deps.snapshot(terminal);
    if (this.paused || !snap || !snap.turn_state || !ENDED.has(snap.turn_state)) return;
    const x = this.at(terminal);
    // Something else is about to be typed in: its turn isn't the last of it.
    if (!x || !T.isLive(x.try.state) || this.deps.hasMail(terminal)) return void this.pump(terminal);
    if (snap.last_hook_error) {
      const why = one(snap.last_hook_error, 300);
      this.signal(x.task, x.try.id, LIMIT.test(why) ? { saw: "limit", why } : { saw: "failed", why });
    } else if (snap.turn_state === "turn_aborted" || this.deps.awaits(terminal)) {
      // Stopped by hand, most likely to say something; or it ended its turn to wait for
      // another agent's answer, which wakes it. It isn't asked anything.
      this.signal(x.task, x.try.id, { saw: "quiet" });
    } else {
      const before = this.deps.store.get(x.task.workdesk, x.task.id)!;
      const after = this.signal(before, x.try.id, { saw: "turn-ended", ...(snap.last_reply ? { said: words(snap.last_reply) } : {}) });
      if (T.wantsNudge(before, after, x.try.id)) void this.tell(terminal, nudgeText(after), after);
    }
    void this.pump(terminal);
  }

  async sweep(): Promise<void> {
    if (this.paused) return;
    const now = this.deps.now();
    for (const task of this.open()) {
      // Interrupted by a restart, its agent is busy, but no turn was seen starting: snapshots come
      // only when something changes, and one long turn changes nothing. Its turn says it's back.
      for (const t of T.currentTries(task)) {
        if (t.state !== "interrupted" || this.elsewhere.has(t.terminal) || !BUSY.has(this.deps.snapshot(t.terminal)?.turn_state ?? "")) continue;
        const x = this.at(t.terminal);
        // Only what its terminal is on, and not once you've left it for later.
        if (x?.try.id === t.id && task.requests.some((r) => r.kind === "stuck" && r.try === t.id)) this.signal(task, t.id, { saw: "working" });
      }
    }
    for (const task of this.open()) {
      for (const t of T.activeTries(task)) {
        if (t.state === "queued") {
          void this.pump(t.terminal);
          continue;
        }
        if (t.state === "paused") continue;
        const since = Math.max(Date.parse(t.at) || 0, Date.parse(t.moreAt ?? "") || 0);
        if (t.state === "sending") {
          if (now - since > START_MS && !this.deps.hasMail(t.terminal)) this.signal(task, t.id, { saw: "undelivered", why: "It didn't start" });
          continue;
        }
        const snap = this.deps.snapshot(t.terminal);
        const chat = this.deps.inChat(t.terminal) ? (this.chatSeen.get(t.terminal) ?? null) : null;
        const active = Math.max(since, chat?.at ?? 0, ...[snap?.last_output_at, snap?.last_input_at, snap?.last_meaningful_progress_at, snap?.last_session_event_at].map((x) => Date.parse(x ?? "") || 0));
        // Waiting for your answer is what it should be doing.
        if (task.requests.some((r) => r.try === t.id)) continue;
        if (now - active <= QUIET_MS) continue;
        // A long tool call (a render, a build) is work, however still its screen (T-81).
        if (midTool(snap, chat)) continue;
        // The manager waiting on its workers is coordinating, not stuck (T-35): it isn't flagged
        // while another agent is still on the task. Once they've all ended, its quiet counts again.
        const othersOn = T.activeTries(task).some((o) => o.terminal !== t.terminal);
        if (othersOn && (await this.deps.terminal(t.terminal))?.manager) continue;
        const minutes = Math.floor((now - active) / 60_000);
        const ended = chat ? !chat.turn : ENDED.has(snap?.turn_state ?? "") || t.state === "quiet" || t.state === "nudged";
        const midTurn = chat ? chat.turn : BUSY.has(snap?.turn_state ?? "");
        this.signal(task, t.id, { saw: "still-quiet", minutes, seen: quietText(minutes, { ended, midTurn }) });
      }
    }
  }

  /** Agents are about to be stopped: their exits aren't closings. */
  agentsStopping(): void {
    this.paused = true;
    for (const t of this.settling.values()) clearTimeout(t);
    this.settling.clear();
  }
  /** Every agent was started again: nothing is shown as working until its agent is back. */
  agentsRestarted(): void {
    this.last.clear();
    this.elsewhere.clear();
    for (const task of this.open()) {
      for (const t of T.activeTries(task)) {
        this.held.set(t.terminal, { started: false });
        if (t.state !== "queued") this.signal(task, t.id, { saw: "restarted" });
      }
    }
    this.paused = false;
  }

  /* ---------- what an agent does ---------- */

  private async agent(terminal: string): Promise<TaskTerminal> {
    const t = await this.deps.terminal(terminal);
    if (!t) throw new T.TaskError("That terminal isn't on a workdesk", 404);
    return t;
  }
  private async mine(terminal: string, ref: string): Promise<{ me: TaskTerminal; task: Task }> {
    const me = await this.agent(terminal);
    const task = typeof ref === "string" ? this.deps.store.find(me.workdesk, ref) : null;
    // A task on another workdesk isn't theirs to know of.
    if (!task) throw new T.TaskError("There's no such task on this workdesk", 404);
    return { me, task };
  }
  /**
   * An agent using its task tools is at work: a try of its that was over but
   * can carry on (interrupted by a restart, say) is working again. Its own
   * call is surer than a turn seen starting, which can be missed (T-20: after
   * the 04:35:12 restart a second process held its terminal, no busy turn
   * came through, and the try stayed Interrupted while the agent reported on it).
   */
  private back(task: Task, me: TaskTerminal): Task {
    const t = this.tryIn(task, me.id);
    if (!t || T.isActive(t.state) || !T.canResume(t.state)) return task;
    return this.signal(task, t.id, { saw: "working" });
  }
  /** The try an agent speaks for. Someone whose try has ended, or who never had it, doesn't. */
  private speaking(task: Task, me: TaskTerminal): Try {
    const t = this.tryIn(task, me.id);
    if (t) return t;
    const had = task.tries.some((x) => x.terminal === me.id);
    throw new T.TaskError(had ? "Someone else has it now, so this is refused." : "You aren't on this task. Call take_part first.", 409);
  }

  async agentList(terminal: string): Promise<unknown> {
    const me = await this.agent(terminal);
    const tasks = T.sortTasks(this.deps.store.list(me.workdesk)).filter((t) => T.columnOf(t) !== "dropped");
    const open = tasks.filter((t) => !t.closed);
    return { tasks: [...open, ...tasks.filter((t) => t.closed).slice(0, 20)].map((t) => summary(t, me.id)) };
  }
  async agentGet(terminal: string, ref: string): Promise<unknown> {
    const { me, task } = await this.mine(terminal, ref);
    const { history: _h, revs: _r, ...rest } = task;
    return { task: { ...rest, name: `T-${task.n}`, column: T.columnOf(task), you_are_on: this.tryIn(task, me.id)?.id ?? null } };
  }

  async agentCreate(terminal: string, raw: unknown): Promise<unknown> {
    const me = await this.agent(terminal);
    const body = (raw ?? {}) as Record<string, unknown>;
    const parent = typeof body.follow_up_of === "string" ? this.deps.store.find(me.workdesk, body.follow_up_of) : null;
    const input: NewTask = {
      ...parseNewTask({ title: body.title, body: body.body, kind: body.kind, priority: body.priority, doneWhen: body.done_when, leaveAlone: body.leave_alone, parts: body.parts, ...(body.folder === undefined ? {} : { folder: body.folder }) }),
      // Found on the way: yours to decide on.
      ...(parent ? { wait: "later" as const } : {}),
      madeFrom: parent ? { kind: "task", label: parent.title, target: parent.id } : { kind: me.manager ? "manager" : "chat", label: me.name, target: me.id },
    };
    // The agent says neither what it's allowed nor that it needn't be checked.
    const task = this.deps.store.create(me.workdesk, input, `terminal:${me.id}`);
    if (parent) this.change(parent, `terminal:${me.id}`, (t, ctx) => ({ ...t, ledTo: [...t.ledTo, task.id], updated: ctx.at }));
    if (body.take === true) return { task: summary(this.take(task, me, null), me.id) };
    return { task: summary(task, me.id) };
  }

  private take(task: Task, me: TaskTerminal, part: string | null): Task {
    const had = T.currentTries(task).find((t) => t.part === part && T.isActive(t.state) && t.terminal !== me.id);
    if (had) throw new T.TaskError(`${had.name} has it. The user or the manager can give it to you.`, 409);
    const mine = this.tryIn(task, me.id);
    if (mine && mine.part === part && T.isLive(mine.state)) return task;
    // Taking up again what it was on: the same try carries on.
    if (mine && mine.part === part && !T.isActive(mine.state) && T.canResume(mine.state)) return this.back(task, me);
    const waiting = T.currentTries(task).find((t) => t.part === part && t.terminal === me.id && (t.state === "queued" || t.state === "sending"));
    if (waiting) {
      this.deps.unsend(me.id, `brief|${task.workdesk}|${task.id}|${waiting.id}`);
      this.delivered(task, waiting.id);
      return this.signal(this.deps.store.get(task.workdesk, task.id)!, waiting.id, { saw: "working" });
    }
    const elsewhere = this.triesAt(me.id, (t) => T.isLive(t.state)).find((x) => x.task.id !== task.id);
    if (elsewhere) throw new T.TaskError(`You're on T-${elsewhere.task.n}. Finish it, or say what's left, first.`, 409);
    const saved = this.change(task, `terminal:${me.id}`, (t, ctx) => T.handOver(t, ctx, { part, terminal: me.id, name: me.name, took: true, ...(me.worktree ? { worktree: me.worktree } : {}), ...(me.openedBy && me.openedBy !== me.id ? { handedBy: `terminal:${me.openedBy}` } : {}) }));
    const tokens = this.deps.tokens(me.id);
    if (tokens !== null) this.tokensAt.set(saved.tries.at(-1)!.id, tokens);
    return saved;
  }
  async agentTake(terminal: string, ref: string, part: unknown): Promise<unknown> {
    const { me, task } = await this.mine(terminal, ref);
    if (!me.agent) throw new T.TaskError("Only an agent can take a task", 403);
    const saved = this.take(task, me, partOf(task, part));
    const t = this.tryIn(saved, me.id);
    const where = fitsTaskFolder(saved.folder, t?.worktree ?? me.worktree) ? {} : { folder: `This task's folder is ${saved.folder}, but you're in ${t?.worktree ?? me.worktree ?? "no folder"}: changes are read from where you are, so the report won't see work done in the task's folder.` };
    return { task: summary(saved, me.id), brief: t ? this.deps.store.withWholePaths(saved, T.briefText(saved, t.id)) : "", ...where };
  }

  async agentReport(terminal: string, ref: string, raw: unknown): Promise<unknown> {
    const { me, task } = await this.mine(terminal, ref);
    const body = (raw ?? {}) as Record<string, unknown>;
    const by = `terminal:${me.id}`;
    const t = this.tryIn(task, me.id);
    // Saying its own part is done ends its try (shared/task.ts setPart); anything else it reports, it's at work.
    const finishing = !!t?.part && body.state === "done" && (body.part === t.part || (typeof body.part === "string" && task.parts.find((p) => p.id === t.part)?.text.toLowerCase() === body.part.trim().toLowerCase()));
    let now = finishing ? task : this.back(task, me);
    const mayPlan = () => {
      if (!t && !me.manager && task.history[0]?.by !== by) throw new T.TaskError("You aren't on this task. Call take_part first.", 409);
    };
    if (Array.isArray(body.add_parts)) {
      mayPlan();
      for (const text of body.add_parts.slice(0, 50)) if (typeof text === "string" && text.trim()) now = this.change(now, by, (x, ctx) => T.changePart(x, ctx, { op: "add", text }));
    }
    if (typeof body.part === "string" && (body.state === "doing" || body.state === "done" || body.state === "todo")) {
      mayPlan();
      const part = partOf(now, body.part)!;
      const held = T.currentTries(now).find((x) => x.part === part && T.isActive(x.state) && x.terminal !== me.id);
      if (held) throw new T.TaskError(`${held.name} has that part`, 409);
      const before = now;
      now = this.change(now, by, (x, ctx) => T.setPart(x, ctx, part, body.state as T.PartState));
      const was = t && T.tryOf(before, t.id);
      if (t && was && T.tryOf(now, t.id)?.state === "reported" && was.state !== "reported") this.over(now, t.id);
    }
    if (typeof body.say === "string" && body.say.trim()) now = this.change(now, by, (x, ctx) => T.post(x, ctx, me.name, body.say as string));
    if (body.still_going === true) {
      this.speaking(now, me);
      now = this.change(now, by, (x, ctx) => T.stillGoing(x, ctx, this.speaking(x, me).id));
    }
    return { task: summary(now, me.id) };
  }

  async agentFinish(terminal: string, ref: string, raw: unknown): Promise<unknown> {
    const { me, task } = await this.mine(terminal, ref);
    const { input, show } = finishInput(raw);
    const notKept: string[] = [];
    const takeover = (raw as { take_over?: unknown } | null)?.take_over === true;
    const by = `terminal:${me.id}`;
    let saved: Task;
    let finishedTry: string;
    if (takeover) {
      if (!me.manager) throw new T.TaskError("Only the workdesk manager can report a takeover", 403);
      saved = this.change(task, by, (current, ctx) => {
        if (T.activeTries(current).length) throw new T.TaskError("An agent is still on this task", 409);
        if (current.requests.some((request) => request.kind === "decide" || request.kind === "approve")) {
          throw new T.TaskError("The task is still waiting for a decision or approval", 409);
        }
        const previous = current.tries.at(-1);
        if (!previous) throw new T.TaskError("There is no earlier attempt to take over", 409);
        const worktree = current.folder ?? previous.worktree ?? me.worktree;
        const taken = T.handOver(current, ctx, { terminal: me.id, name: me.name, took: true, ...(worktree ? { worktree } : {}) });
        // With every previous attempt inactive, retire their recovery cards.
        // A previous review still calls for review of the replacement report.
        const ready = { ...taken, requests: taken.requests.filter((request) => !["stuck", "allow", "check"].includes(request.kind)) };
        const wantsCheck = input.wantsCheck || current.requests.some((request) => request.kind === "check");
        // This report covers work already done. There was no observation window
        // for this new try, so prior work is reported in the manager's own words.
        return T.finish(ready, ctx, taken.tries.at(-1)!.id, { ...input, wantsCheck }, { files: [], known: false, shared: false });
      });
      finishedTry = saved.tries.at(-1)!.id;
    } else {
      if (me.manager && !this.tryIn(task, me.id) && !T.activeTries(task).length && task.requests.some((request) => request.kind === "stuck")) {
        throw new T.TaskError("If you completed the stopped worker's task, call finish_task with take_over: true.", 409);
      }
      const t = this.speaking(task, me);
      await this.keepShown(task, t.worktree ?? me.worktree, by, input, show, notKept);
      const seen = await this.deps.observe(me.id, t.worktree ?? me.worktree, Date.parse(t.at));
      saved = this.change(task, by, (x, ctx) => T.finish(x, ctx, this.speaking(x, me).id, input, seen));
      this.over(saved, t.id);
      finishedTry = t.id;
    }
    void this.checkLanded(saved);
    if (
      this.deps.verifyFinish &&
      saved.check !== "never" &&
      saved.report?.try === finishedTry &&
      ((saved.report.files?.length ?? 0) > 0 || saved.doneWhen.length > 0)
    ) {
      void this.runSecondVendorVerify(saved, me.type, this.workedIn(saved, finishedTry) ?? me.worktree ?? saved.folder ?? null);
    }
    const lessons = (raw as { lessons?: unknown } | null)?.lessons;
    let curation: unknown;
    if (lessons !== undefined) {
      try {
        if (saved.report?.try !== finishedTry) curation = { state: "deferred", reason: "Lessons require a completed task report" };
        else curation = this.deps.curateFinish ? await this.deps.curateFinish(saved, finishedTry, me.id, lessons) : { state: "unconfigured", reason: "Lesson admission unavailable" };
      }
      catch { curation = { state: "failed", reason: "Lesson admission failed; task report saved" }; }
    }
    const column = T.columnOf(saved);
    return {
      task: summary(saved, me.id),
      ...(curation === undefined ? {} : { curation }),
      ...(notKept.length ? { not_shown: notKept } : {}),
      outcome: column === "done" ? "Done." : column === "needs" ? `The user will check it: ${saved.report?.reasons.join(", ")}. Nothing more to do unless they send it back.` : "Your part is done.",
    };
  }

  /** Keeps what the agent shows for each line. One that can't be kept is said back to it; the finish still goes through. */
  private async keepShown(task: Task, dir: string | null, by: T.Actor, input: T.FinishInput, show: ReadonlyMap<number, string[]>, notKept: string[]): Promise<void> {
    for (const [i, paths] of show) {
      const kept: string[] = [];
      if (paths.length > T.MAX_PROOF_FILES) notKept.push(`A line shows ${T.MAX_PROOF_FILES} files at most; the rest were left out`);
      for (const file of paths.slice(0, T.MAX_PROOF_FILES)) {
        try {
          if (!this.deps.keepProof || !dir) throw new T.TaskError("Files can't be kept for this task");
          kept.push(await this.deps.keepProof(task, dir, file, by));
        } catch (err) {
          notKept.push(`${file.slice(0, 200)}: ${err instanceof T.TaskError ? err.message : "it couldn't be read"}`);
        }
      }
      if (kept.length) input.lines[i] = { ...input.lines[i], files: kept };
    }
  }

  /** The checkout a try worked in: what's checked has to be what it changed, not the folder the task is filed under. */
  private workedIn(task: Task, tryId: string): string | null {
    return task.tries.find((x) => x.id === tryId)?.worktree ?? null;
  }

  private async snapshotOf(dir: string | null): Promise<{ tree: string; head: string | null } | null> {
    return dir && this.deps.treeOf ? this.deps.treeOf(dir).catch(() => null) : null;
  }

  /** Writes a check's outcome, if the report and the check it answers are still the ones there. */
  private settleCheck(task: Task, started: string, outcome: (report: T.Report, now: Task) => T.ReportVerifier | null): void {
    if (!this.deps.store.get(task.workdesk, task.id)) return;
    this.change(task, "feynest", (x) => {
      const v = x.report?.verifier;
      if (!x.report || reportKey(x) !== reportKey(task) || v?.state !== "checking" || v.at !== started) return x;
      const { verifier: _, ...report } = x.report;
      const next = outcome(x.report, x);
      if (!next) return { ...x, report };
      // Checked again against the task as it now reads, and it holds: what was said to be stale isn't.
      const { stale, ...fresh } = report;
      return { ...x, report: { ...(next.passed ? fresh : report), ...(stale && !next.passed ? { stale } : {}), verifier: next } };
    });
  }

  private async runSecondVendorVerify(saved: Task, authorCli: string | null, cwd: string | null): Promise<void> {
    const key = reportKey(saved);
    if (this.stopped || !this.deps.verifyFinish || this.checking.has(key)) return;
    this.checking.add(key);
    const controller = new AbortController();
    this.verifyControllers.set(key, controller);
    const started = new Date(this.deps.now()).toISOString();
    let settled = false;
    const settleOnce = (outcome: (report: T.Report, now: Task) => T.ReportVerifier | null) => {
      if (settled) return;
      settled = true;
      this.settleCheck(saved, started, outcome);
    };
    try {
      this.change(saved, "feynest", (x) =>
        x.report && reportKey(x) === key ? { ...x, report: { ...x.report, ...(authorCli ? { authorCli } : {}), verifier: { cli: "verifier", label: "", crossVendor: false, passed: false, state: "checking", summary: "", at: started } } } : x,
      );
      const asked = T.briefKey(saved);
      await readonlyQueue.run(async (signal) => {
        if (this.stopped || signal?.aborted) return;
        const before = this.deps.treeOf ? await this.snapshotOf(cwd) : null;
        if (this.stopped || signal?.aborted) return;
        const verifier = await this.deps.verifyFinish!(saved, authorCli, cwd, signal);
        if (this.stopped || signal?.aborted) return;
        const after = before ? await this.snapshotOf(cwd) : null;
        if (this.stopped || signal?.aborted) return;
        settleOnce((_report, now) => {
          if (!verifier) return null;
          // What it read isn't what's there: its answer is about neither.
          const moved = T.briefKey(now) !== asked ? "The task changed while it was being checked" : before && before.tree !== after?.tree ? "Files changed while it was being checked" : null;
          if (moved) return { ...verifier, passed: false, state: "couldnt", summary: moved, findings: undefined };
          return { ...verifier, binding: { tree: before?.tree ?? null, ...(before?.head ? { head: before.head } : {}), doneWhen: T.doneWhenHash(now), dir: cwd ?? "" } };
        });
      }, controller.signal);
    } catch (error) {
      if (this.stopped || controller.signal.aborted) {
        settleOnce(() => ({ cli: "verifier", label: "Verifier", crossVendor: false, passed: false, state: "couldnt", summary: "Feynest stopped while it was being checked", at: started }));
        return;
      }
      console.error("Task verifier execution failed:", error);
      settleOnce(() => ({ cli: "verifier", label: "Verifier", crossVendor: false, passed: false, state: "couldnt", summary: "The check couldn't be run", at: started }));
    } finally {
      // Early-return cancellation (e.g. active verifier returning null on abort) must also
      // settle the persisted report so no task stays stuck in `checking`.
      if (!settled && (this.stopped || controller.signal.aborted)) {
        settleOnce(() => ({ cli: "verifier", label: "Verifier", crossVendor: false, passed: false, state: "couldnt", summary: "Feynest stopped while it was being checked", at: started }));
      }
      if (this.verifyControllers.get(key) === controller) this.verifyControllers.delete(key);
      this.checking.delete(key);
    }
  }

  /** The person asks for another look, at the files and lines as they are now. */
  async verifyAgain(workdesk: string, id: string): Promise<Task> {
    const task = this.deps.store.get(workdesk, id);
    if (!task) throw new T.TaskError("That task isn't there", 404);
    if (!task.report || !this.deps.verifyFinish) throw new T.TaskError("There's no finished work to check", 409);
    if (T.activeTries(task).length > 0) throw new T.TaskError("An agent is still on it. Check again once it finishes.", 409);
    const tryId = task.report.try;
    const author = await this.deps.terminal(task.tries.find((x) => x.id === tryId)?.terminal ?? "");
    void this.runSecondVendorVerify(task, author?.type ?? task.report.authorCli ?? null, this.workedIn(task, tryId) ?? author?.worktree ?? task.folder ?? null);
    return this.deps.store.get(workdesk, id) ?? task;
  }

  /** Whether its proofs still stand for the files there now, each on its own; marked when one doesn't. */
  async checkProofFresh(workdesk: string, id: string): Promise<Task | null> {
    const task = this.deps.store.get(workdesk, id);
    const bound = task ? T.boundTrees(task) : [];
    if (!task || bound.length === 0) return task;
    const now = new Map(await Promise.all([...new Set(bound.map((b) => b.dir))].map(async (dir) => [dir, (await this.snapshotOf(dir))?.tree] as const)));
    const mark = (x: Task) =>
      bound.reduce((y, b) => {
        if (!T.boundTrees(y).some((c) => c.of === b.of && c.dir === b.dir && c.tree === b.tree)) return y;
        const tree = now.get(b.dir);
        // Unreadable isn't changed: it can't be shown to hold, until it can be read again.
        return T.outdateProof(y, tree === undefined ? "gone" : tree === b.tree ? null : "files", [b.of]);
      }, x);
    const latest = this.deps.store.get(workdesk, id);
    return !latest || mark(latest) === latest ? latest : this.change(latest, "feynest", mark);
  }

  async agentAsk(terminal: string, ref: string, raw: unknown, kind: "decide" | "approve"): Promise<unknown> {
    const { me, task: found } = await this.mine(terminal, ref);
    const task = this.back(found, me);
    const t = this.speaking(task, me);
    const body = (raw ?? {}) as Record<string, unknown>;
    const options = (Array.isArray(body.options) ? body.options : Array.isArray(body.choices) ? body.choices : []).flatMap((o): T.Option[] => {
      if (typeof o === "string" && o.trim()) return [{ label: o.trim().slice(0, 120) }];
      const x = (o ?? {}) as Record<string, unknown>;
      return typeof x.label === "string" && x.label.trim() ? [{ label: x.label.trim().slice(0, 120), ...(typeof x.detail === "string" ? { detail: x.detail.slice(0, 300) } : {}), ...(x.recommended === true ? { recommended: true } : {}) }] : [];
    });
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const saved = this.change(task, `terminal:${me.id}`, (x, ctx) =>
      T.askPerson(x, ctx, { kind, try: t.id, byName: me.name, text: str(body.question) || str(body.what), ...(str(body.why) ? { why: str(body.why) } : {}), options, ...(body.multi === true ? { multi: true } : {}), ...(str(body.meanwhile) ? { meanwhile: str(body.meanwhile) } : {}) }),
    );
    return { asked: saved.requests.at(-1)!.id, note: kind === "approve" ? "Don't do it until the user's answer arrives here as a message." : "Their answer arrives here as a message. Carry on with what doesn't depend on it, or end your turn." };
  }
  /**
   * An agent that isn't the manager asking for another: opened, or reached
   * where it is. You see the very words it would be sent; nothing is done
   * until you say Go ahead.
   */
  async agentRequest(terminal: string, ref: string, raw: unknown): Promise<unknown> {
    const { me, task: found } = await this.mine(terminal, ref);
    const task = this.back(found, me);
    const t = this.speaking(task, me);
    if (!me.here) throw new T.TaskError("Your workdesk isn't the one open in Feynest, so nothing can be opened on it now.", 409);
    const body = (raw ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    const message = str(body.message);
    if (!message) throw new T.TaskError("Say what to send it, in message");
    if (message.length > 2000) throw new T.TaskError("That message is too long to check on a card (2000 characters). Put the rest in a file and send its path.");
    const open = str(body.open), to = str(body.to);
    if (me.manager && (!open || CODING_WORKERS.has(open)) && (me.delegationDepth ?? 0) === 0 && !me.openedBy && !(open && this.deps.planFull?.(me.id))) throw new T.TaskError("You're the workdesk manager: use spawn_terminal, or send_prompt_to_node.", 409);
    if (!!open === !!to) throw new T.TaskError("Say which agent to open, or the terminal to reach: one of them");
    const answer = body.answer !== false;
    let does: T.Reach;
    if (open) {
      const adapter = findAgentAdapter(open);
      if (!APPROVED_WORKERS.has(open) || adapter?.retired) throw new T.TaskError("Choose claude, codex, opencode, antigravity, shell or lazygit");
      if (!CODING_WORKERS.has(open) && body.answer !== false) throw new T.TaskError("Shell/lazygit launches need answer: false; message describes their purpose, not a command to run.");
      const missing = adapter ? await this.deps.cantOpen(open) : null;
      if (missing !== null) throw new T.TaskError(missing || `${adapter?.displayName ?? open} isn't installed`, 409);
      does = { open, name: adapter?.displayName ?? open, message, answer };
    } else {
      const target = await this.deps.terminal(to);
      if (!target || target.workdesk !== me.workdesk || !target.here) throw new T.TaskError("There's no such terminal on this workdesk. list_nodes with all: true shows what is.", 404);
      if (target.id === me.id) throw new T.TaskError("That's you");
      if (!target.agent) throw new T.TaskError(`${target.name} isn't an agent. The user can draw a wire to it.`);
      if (await this.deps.reaches(me.id, to)) throw new T.TaskError(`You're wired to ${target.name} already: use ask or send_to_connected.`, 409);
      does = { to, name: target.name, message, answer };
    }
    const words = `“${one(message, 140)}${one(message, 2000).length > 140 ? "…" : ""}”`;
    const text = does.open && !CODING_WORKERS.has(does.open)
      ? `Open ${does.name} for: ${words}. No command will be run.`
      : `${does.open ? `Open ${does.name} and` : `Reach ${does.name} and`} ${answer ? "ask" : "tell"} it: ${words}`;
    const saved = this.change(task, `terminal:${me.id}`, (x, ctx) => T.askPerson(x, ctx, { kind: "approve", try: t.id, byName: me.name, text, does, ...(str(body.why) ? { why: str(body.why) } : {}), ...(str(body.meanwhile) ? { meanwhile: str(body.meanwhile) } : {}) }));
    return { asked: saved.requests.at(-1)!.id, note: "The user decides. Their answer arrives here as a message, saying what was done; don't do it another way meanwhile." };
  }
  async agentWithdraw(terminal: string, ref: string, request: unknown): Promise<unknown> {
    const { me, task } = await this.mine(terminal, ref);
    if (typeof request !== "string") throw new T.TaskError("Which question?");
    if (this.reaching.has(request)) throw new T.TaskError("That approved request is being executed; wait for its result.", 409);
    return { task: summary(this.change(task, `terminal:${me.id}`, (x, ctx) => T.withdraw(x, ctx, request)), me.id) };
  }
  async agentSuggest(terminal: string, ref: string, raw: unknown): Promise<unknown> {
    const { me, task } = await this.mine(terminal, ref);
    const body = (raw ?? {}) as Record<string, unknown>;
    const { title, body: text, leaveAlone, doneWhen } = parseNewTask({ title: body.title ?? task.title, body: body.body, leaveAlone: body.leave_alone, doneWhen: body.done_when });
    const s = { ...(body.title !== undefined && title !== task.title ? { title } : {}), ...(text !== undefined ? { body: text } : {}), ...(leaveAlone !== undefined ? { leaveAlone } : {}), ...(doneWhen?.length ? { doneWhen } : {}) };
    if (Object.keys(s).length === 0) throw new T.TaskError("There's nothing there to suggest");
    const saved = this.change(task, `terminal:${me.id}`, (x, ctx) => T.suggest(x, ctx, me.name, s));
    return { task: summary(saved, me.id), note: "The user sees this as a suggestion. Nothing changes until they accept it." };
  }
  /**
   * The manager applying a suggested brief the user approved in chat. Only the
   * manager, and only with the user's words; anyone else suggests.
   */
  async agentApplySuggestion(terminal: string, ref: string, raw: unknown): Promise<unknown> {
    const { me, task } = await this.mine(terminal, ref);
    if (!me.manager) throw new T.TaskError("Only the workdesk manager applies a suggested brief, on the user's word. Use suggest_task_text: the user accepts it or not.", 403);
    const body = (raw ?? {}) as Record<string, unknown>;
    const said = typeof body.user_said === "string" ? body.user_said : "";
    const saved = this.change(task, `terminal:${me.id}`, (x, ctx) => T.applySuggestionOnWord(x, ctx, me.name, said));
    this.tellBrief(task, saved, "On the user's word, the manager changed", me.id);
    return { task: summary(saved, me.id), note: "Applied. Agents on the task hear what changed; the task keeps the user's words." };
  }

  /** The manager giving a task, or a part of one, to a worker. */
  async agentHandOver(terminal: string, ref: string, raw: unknown): Promise<unknown> {
    const { me, task } = await this.mine(terminal, ref);
    const body = (raw ?? {}) as Record<string, unknown>;
    if (!me.manager) {
      const own = T.currentTries(task).find((t) => t.terminal === me.id && t.part === null && T.isLive(t.state));
      const recipient = typeof body.terminal === "string" ? await this.deps.terminal(body.terminal) : null;
      const part = typeof body.part === "string" ? partOf(task, body.part) : null;
      if (!me.here || !own || !part || !recipient?.here || recipient.openedBy !== me.id || body.elsewhere === true) throw new T.TaskError("Only the workdesk manager can reassign tasks; a task owner may hand a named part to its own worker in the task folder.", 403);
      const held = T.currentTries(task).find((t) => t.part === part && T.isActive(t.state));
      if (held && held.terminal !== recipient.id) throw new T.TaskError("That part is already held by another agent.", 403);
    }
    if (typeof body.terminal !== "string") throw new T.TaskError("Which terminal?");
    if (body.terminal === me.id) throw new T.TaskError("That's you. Use take_part.");
    const done = await this.handOver({
      workdesk: me.workdesk, id: task.id, part: partOf(task, body.part), terminal: body.terminal, how: "queue", by: `terminal:${me.id}`,
      ...(typeof body.note === "string" ? { note: body.note } : {}),
      ...(body.elsewhere === true ? { elsewhere: true } : {}),
      // What you allowed goes on; a manager can't allow more.
      allowed: task.allowed,
      ...(!me.manager ? { scopedOwner: me.id } : {}),
    });
    return { task: summary(done.task, me.id), queued: done.queued };
  }

  /* ---------- where it landed ---------- */

  async checkLanded(task: Task): Promise<void> {
    const t = task.report && T.tryOf(task, task.report.try);
    if (!task.report || !t?.worktree || task.report.files.length === 0 || task.landed?.state === "pushed") return;
    const state = await this.deps.landed(t.worktree, task.report.files.map((f) => f.path), Date.parse(t.at)).catch(() => null);
    if (!state || state === this.deps.store.get(task.workdesk, task.id)?.landed?.state) return;
    this.change(task, "feynest", (x, ctx) => ({ ...x, landed: { state, at: ctx.at } }));
  }
  /** The board opened: finished work that hasn't been pushed is looked at again. */
  async refreshLanded(workdesk: string): Promise<void> {
    const recent = this.deps.store.list(workdesk).filter((t) => t.report && t.landed?.state !== "pushed").sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 20);
    for (const t of recent) await this.checkLanded(t);
  }
}

/* ---------- words ---------- */

export function nudgeText(task: Task): string {
  return `Task T-${task.n} (“${one(task.title)}”): your turn ended. If it's finished, call finish_task with what you did and how you checked it. If you need a decision, call ask_user. If something you started is still running, call report_part with still_going: true. Otherwise say what's stopping you.`;
}

/** What's different in a brief, in words for an agent on it. */
export function briefChanges(from: Task, to: Task): string[] {
  const out: string[] = [];
  if (from.title !== to.title) out.push(`It's now called: ${one(to.title)}`);
  if (from.body !== to.body) out.push(`Description now: ${to.body.trim() || "(empty)"}`);
  const texts = (t: Task) => t.doneWhen.map((l) => l.text);
  const was = texts(from), now = texts(to);
  if (was.join("\n") !== now.join("\n")) out.push(`Done when, now: ${to.doneWhen.map((l) => `${l.text} [${l.id}]`).join("; ") || "(nothing)"}`);
  if (from.leaveAlone !== to.leaveAlone) out.push(to.leaveAlone.trim() ? `Leave alone, now: ${to.leaveAlone.trim()}` : "There's nothing to leave alone any more");
  if (from.allowed !== to.allowed) out.push(to.allowed.trim() ? `You may, without asking: ${to.allowed.trim()}. Nothing else you were allowed before.` : "You may no longer do anything without asking that can't be undone. Ask first with ask_approval.");
  const refs = (t: Task) => new Set(t.startFrom.map((r) => r.id));
  for (const r of to.startFrom) if (!refs(from).has(r.id)) out.push(`Also start from ${r.kind}: ${r.label}${r.target && r.target !== r.label ? ` (${r.target})` : ""}`);
  const parts = (t: Task) => t.parts.map((p) => p.text).join("\n");
  if (parts(from) !== parts(to)) out.push(`Parts, now: ${to.parts.map((p) => `${p.text} [${p.id}]`).join("; ") || "(none)"}`);
  return out;
}

const partOf = (task: Task, v: unknown): string | null => {
  if (v === undefined || v === null || v === "") return null;
  const p = task.parts.find((x) => x.id === v) ?? task.parts.find((x) => typeof v === "string" && x.text.toLowerCase() === v.trim().toLowerCase());
  if (!p) throw new T.TaskError("There's no such part", 404);
  return p.id;
};

/** What an agent said of its finish, and the files it shows for its lines, by where the line is in `lines`. */
function finishInput(raw: unknown): { input: T.FinishInput; show: Map<number, string[]> } {
  const b = (raw ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
  const summaryText = str(b.summary);
  if (!summaryText) throw new T.TaskError("Say what you did, in summary");
  const show = new Map<number, string[]>();
  const lines: T.FinishInput["lines"] = [];
  for (const l of Array.isArray(b.lines) ? b.lines.slice(0, 100) : []) {
    const x = (l ?? {}) as Record<string, unknown>;
    if (typeof x.line !== "string") continue;
    const paths = (Array.isArray(x.show) ? x.show : [x.show]).filter((p): p is string => typeof p === "string" && !!p.trim() && p.length <= 4096);
    if (paths.length) show.set(lines.length, paths);
    lines.push({ line: x.line, checked: x.checked === true, ...(str(x.how) ? { how: str(x.how) } : {}), ...(str(x.test) ? { test: str(x.test)!.slice(0, 300) } : {}) });
  }
  const input: T.FinishInput = {
    summary: summaryText,
    lines,
    ...(str(b.checked) ? { checked: str(b.checked) } : {}),
    ...(str(b.left) ? { left: str(b.left) } : {}),
    ...(str(b.unsure) ? { unsure: str(b.unsure) } : {}),
    ...(b.taste === true ? { taste: true } : {}),
    ...(str(b.sensitive) ? { sensitive: str(b.sensitive) } : {}),
    ...(b.wants_check === true ? { wantsCheck: true } : {}),
  };
  return { input, show };
}

const keyOf = (task: Pick<Task, "workdesk" | "id">) => `${task.workdesk}/${task.id}`;
/** One finish of a task: the same try can finish more than once. */
const reportKey = (task: Task) => `${keyOf(task)}/${task.report?.try}/${task.report?.at}`;

/** A task's pictures, by whole path, to go as pictures where the agent's CLI takes them. */
const imagesOf = (files: readonly T.TaskFile[]): string[] => files.filter((f) => f.kind === "image").map((f) => f.path);

function summary(t: Task, terminal: string) {
  return {
    id: t.id,
    name: `T-${t.n}`,
    title: t.title,
    column: T.columnOf(t),
    priority: t.priority,
    folder: t.folder,
    done_when: t.doneWhen.map((l) => ({ id: l.id, text: l.text })),
    parts: t.parts.map((p) => ({ id: p.id, text: p.text, state: p.state })),
    on_it: T.activeTries(t).map((x) => ({ terminal: x.terminal, name: x.name, state: x.state, part: x.part, ...(x.terminal === terminal ? { you: true } : {}) })),
    waiting_on_user: t.requests.map((r) => ({ id: r.id, kind: r.kind, text: r.text, by: r.byName, ...(r.by === `terminal:${terminal}` ? { yours: true } : {}) })),
  };
}
