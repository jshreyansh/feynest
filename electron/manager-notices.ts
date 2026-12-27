/**
 * Tells whoever handed a task out when it comes back to them: it finished, it
 * waits for the user (a check, a question, an approval, a permission), or its
 * agent is stuck or gone (docs/architecture/manager-notifications.md).
 *
 * Shaped like a supervisor's mailbox fed by an outbox:
 * - What happened is worked out from each saved change to a task, and kept
 *   under a key (task, what, and the request or the close it was), so the same
 *   thing is never told twice, even across a restart.
 * - It waits a few seconds so a burst comes as one message, and what's no
 *   longer true by then (a permission already given) is dropped.
 * - It goes the way briefs go: into a chat, which queues it behind a turn that
 *   runs and starts a turn when idle, or into a terminal's mailbox, which types
 *   it in when its turn is over. One that can't be reached now is tried again.
 */
import fs from "node:fs";
import path from "node:path";
import type { Task, TaskRequest } from "../shared/task.js";
import * as T from "../shared/task.js";
import type { TaskChange } from "./task-store";
import type { TaskTerminal } from "./task-runner";
import type { WakeItem, WakeOutbox, WakeRecipient } from "./wake-outbox";

export type NoticeKind = "done" | TaskRequest["kind"];

export interface Notice {
  /** What it is, once: the same key is never told twice. */
  key: string;
  workdesk: string;
  task: string;
  kind: NoticeKind;
  /** The request it's about, or the close. */
  ref: string;
  /** The terminal that handed the try out. */
  to: string;
  /** The worker terminal that produced this task change, when known (used for episode dedupe with watches). */
  worker?: string;
  at: number;
  /** When to try again, after it couldn't be delivered. */
  retryAt?: number;
  tries?: number;
}

export interface NoticeDeps {
  get: (workdesk: string, id: string) => Task | null;
  terminal: (id: string) => Promise<TaskTerminal | null>;
  /** The workdesk's manager now, if any. */
  manager: (workdesk: string) => Promise<string | null>;
  /** Into its chat or its terminal's mailbox, said as about no task of its own. */
  send: (to: TaskTerminal, text: string) => Promise<{ status: "delivered" | "queued" | "failed"; detail?: string }>;
  /**
   * Optional shared host-owned wake outbox (T-108 Phase 2). When provided,
   * task notices flow through the unified outbox so they share coalescing,
   * busy/draft/Stop holding, hourly caps, and `ask > task > watch` episode
   * dedupe with node watches.
   */
  outbox?: WakeOutbox;
  /** Returns the worker's current episode key (`<workerId>:<episode>`) for cross-source dedupe. */
  episodeKeyOf?: (workerId: string) => string | undefined;
  /** Where what's waiting and what's been told are kept. Absent: kept in memory only. */
  file?: string;
  now: () => number;
  log?: (line: string) => void;
}

/** A burst of changes comes as one message. */
export const COALESCE_MS = 4_000;
/** One that couldn't be delivered is tried again after this. */
export const RETRY_MS = 30_000;
/** And given up on after this long. */
export const GIVE_UP_MS = 24 * 60 * 60_000;
const SENT_KEPT = 2_000;

const one = (s: string, max = 160) => {
  const all = s.replace(/\s+/g, " ").trim();
  return all.length <= max ? all : `${all.slice(0, max).replace(/\s+\S*$/, "")}…`;
};

/** The user signed it off ("Looks good"): nothing left for whoever handed it out to do. */
const acceptedByUser = (task: Task | null) => task?.closed?.as === "done" && task.closed.by === "user";

/** What a saved change means for whoever handed the task out. Pure. */
export function noticesOf({ before, task }: Pick<TaskChange, "before" | "task">, now: number): Notice[] {
  const out: Notice[] = [];
  const handerOf = (tryId: string | undefined): { to: string; worker: string } | null => {
    const t = T.tryOf(task, tryId);
    if (!t) return null;
    const by = T.handedBy(task, t);
    if (!by?.startsWith("terminal:")) return null;
    const to = by.slice("terminal:".length);
    // It took it itself: nobody else is waiting on it.
    return to === t.terminal ? null : { to, worker: t.terminal };
  };
  const base = { workdesk: task.workdesk, task: task.id, at: now };
  if (task.closed?.as === "done" && before && !before.closed) {
    const tryId = task.report?.try ?? task.tries.at(-1)?.id;
    const h = handerOf(tryId);
    // Closed by the one who handed it out: it knows. Accepted by the user
    // ("Looks good"): a sign-off, and it heard the check already.
    if (h && !acceptedByUser(task) && task.closed.by !== `terminal:${h.to}`) out.push({ ...base, key: `${task.workdesk}/${task.id}|done|${task.closed.at}`, kind: "done", ref: task.closed.at, to: h.to, worker: h.worker });
  }
  const had = new Set((before?.requests ?? []).map((r) => r.id));
  for (const r of task.requests) {
    if (had.has(r.id) || !r.try || r.kind === "allow") continue;
    const h = handerOf(r.try);
    if (!h || r.by === `terminal:${h.to}`) continue;
    out.push({ ...base, key: `${task.workdesk}/${task.id}|${r.kind}|${r.id}`, kind: r.kind, ref: r.id, to: h.to, worker: h.worker });
  }
  return out;
}

/** Still worth telling now: a request still open, a task still done and not by the user's own sign-off. */
function stillTrue(n: Notice, task: Task | null): boolean {
  if (!task) return false;
  if (n.kind === "done") return task.closed?.as === "done" && task.closed.at === n.ref && !acceptedByUser(task);
  return task.requests.some((r) => r.id === n.ref);
}

/** Checks if a `WakeItem` created from a task `Notice` is still live. */
export function isTaskWakeStillValid(
  item: WakeItem,
  getTask: (workdesk: string, id: string) => Task | null,
): boolean {
  const n = item.meta?.taskNotice as Notice | undefined;
  if (!n) return true;
  if (n.kind === "allow") return false;
  return stillTrue(n, getTask(n.workdesk, n.task));
}

/** Renders a `WakeItem` created from a task `Notice`, returning null if the recipient owns the task itself. */
export function renderTaskWakeLine(
  item: WakeItem,
  recipient: WakeRecipient,
  getTask: (workdesk: string, id: string) => Task | null,
): string | null {
  const n = item.meta?.taskNotice as Notice | undefined;
  if (!n) return item.text;
  const task = getTask(n.workdesk, n.task);
  if (!task || !stillTrue(n, task)) return null;
  // The manager now is the agent on it: it knows.
  if (recipient.id !== n.to && task.tries.some((x) => x.terminal === recipient.id)) {
    return null;
  }
  return noticeLine(n, task);
}

/** One line for one notice. */
export function noticeLine(n: Notice, task: Task): string {
  const name = `T-${task.n} “${one(task.title, 80)}”`;
  const r = n.kind === "done" ? null : task.requests.find((x) => x.id === n.ref);
  const who = r?.byName ?? (task.report?.byName || "Its agent");
  const report = `get_task T-${task.n} for the report.`;
  switch (n.kind) {
    case "done":
      return `${name} is Done: ${who} finished it. ${report}`;
    case "check":
      return `${name} finished and is in Needs you: the user checks it${r?.why ? ` (${one(r.why, 120)})` : ""}. ${report}`;
    case "decide":
    case "approve":
      return `${name}: ${who} asked the user to ${n.kind}: “${one(r?.text ?? "", 160)}”. It's in Needs you.`;
    case "allow":
      return `${name}: ${who} waits for the user's permission in its terminal${r?.text ? ` (${one(r.text, 100)})` : ""}.`;
    case "stuck":
      return `${name}: ${who} is stuck: ${one(r?.text ?? "", 120)}${r?.why && r.why !== r.text ? ` (${one(r.why, 120)})` : ""}. It's in Needs you; get_task T-${task.n} for what it did.`;
  }
}

/** The message for one terminal: one line, or a short list. */
export function noticeText(lines: readonly string[]): string {
  if (lines.length === 1) return `[Feynest] A task you handed out: ${lines[0]}`;
  return `[Feynest] Tasks you handed out:\n${lines.map((l) => `- ${l}`).join("\n")}`;
}

interface Saved {
  pending: Notice[];
  sent: string[];
}

export class ManagerNotices {
  private pending: Notice[] = [];
  private readonly sent = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sweeper: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> | null = null;

  constructor(private readonly deps: NoticeDeps) {
    this.load();
    if (this.deps.outbox && this.pending.length > 0) {
      // Migrate any legacy pending notices into the unified wake outbox.
      for (const n of this.pending) {
        if (n.kind === "allow" || (n.kind === "done" && acceptedByUser(this.deps.get(n.workdesk, n.task)))) {
          this.sent.add(n.key);
          continue;
        }
        this.enqueueInOutbox(n);
      }
      this.pending = [];
      this.save();
    }
  }

  private enqueueInOutbox(n: Notice): void {
    const outbox = this.deps.outbox;
    if (!outbox) return;
    const task = this.deps.get(n.workdesk, n.task);
    const episodeKey = n.kind === "done" && n.worker ? this.deps.episodeKeyOf?.(n.worker) : undefined;
    outbox.enqueue({
      key: n.key,
      subscriberId: n.to,
      workdesk: n.workdesk,
      source: "task",
      group: "task",
      fallbackToManager: true,
      ...(episodeKey ? { episodeKey } : {}),
      ...(n.worker ? { targetId: n.worker } : {}),
      text: task ? noticeLine(n, task) : n.key,
      meta: { taskNotice: n, targetTitle: task?.tries.filter((x) => x.terminal === n.worker).at(-1)?.name },
      at: n.at,
    });
  }

  /** What was waiting when the app last closed goes as soon as it can. */
  start(): void {
    if (this.deps.outbox) {
      this.deps.outbox.start();
      return;
    }
    this.sweeper ??= setInterval(() => void this.flush(), RETRY_MS);
    this.sweeper.unref?.();
    if (this.pending.length) this.schedule();
  }
  stop(): void {
    if (this.deps.outbox) {
      this.deps.outbox.stop();
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    if (this.sweeper) clearInterval(this.sweeper);
    this.timer = null;
    this.sweeper = null;
  }

  /** A task was saved. */
  observe(change: Pick<TaskChange, "before" | "task">): void {
    const fresh = noticesOf(change, this.deps.now()).filter((n) => !this.sent.has(n.key) && !this.pending.some((p) => p.key === n.key));
    if (!fresh.length) return;
    if (this.deps.outbox) {
      for (const n of fresh) this.enqueueInOutbox(n);
      return;
    }
    this.pending.push(...fresh);
    this.save();
    this.schedule();
  }

  /** What's waiting, for tests and the doc. */
  waiting(): readonly Notice[] {
    if (this.deps.outbox) {
      return this.deps.outbox
        .waiting()
        .filter((i) => i.source === "task" && i.meta?.taskNotice)
        .map((i) => i.meta!.taskNotice as Notice);
    }
    return this.pending;
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, COALESCE_MS);
    this.timer.unref?.();
  }

  /** Sends what's due, one message per terminal. */
  flush(): Promise<void> {
    if (this.deps.outbox) return this.deps.outbox.flush();
    if (this.flushing) return this.flushing;
    this.flushing = this.doFlush().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async doFlush(): Promise<void> {
    const now = this.deps.now();
    // Stale ones go: what's no longer true, or waited too long.
    const keep: Notice[] = [];
    for (const n of this.pending) {
      const task = this.deps.get(n.workdesk, n.task);
      if (n.kind === "allow" || !stillTrue(n, task) || now - n.at > GIVE_UP_MS) this.sent.add(n.key);
      else keep.push(n);
    }
    this.pending = keep;
    const due = keep.filter((n) => now - n.at >= COALESCE_MS - 50 && (n.retryAt ?? 0) <= now);
    const byTo = new Map<string, Notice[]>();
    for (const n of due) byTo.set(n.to, [...(byTo.get(n.to) ?? []), n]);
    for (let [handedBy, notices] of byTo) {
      const to = await this.recipient(handedBy, notices[0].workdesk);
      // Nobody to tell (gone, and no manager now): kept, tried again.
      if (!to) {
        this.later(notices, now, "nobody to tell");
        continue;
      }
      // The manager now is the agent on it: it knows.
      if (to.id !== handedBy) {
        const own = notices.filter((n) => this.deps.get(n.workdesk, n.task)?.tries.some((x) => x.terminal === to.id));
        for (const n of own) this.sent.add(n.key);
        this.pending = this.pending.filter((p) => !own.includes(p));
        notices = notices.filter((n) => !own.includes(n));
        if (!notices.length) continue;
      }
      const lines = notices.map((n) => noticeLine(n, this.deps.get(n.workdesk, n.task)!));
      const text = noticeText([...new Set(lines)]);
      const sent = await this.deps.send(to, text).catch((e: unknown) => ({ status: "failed" as const, detail: e instanceof Error ? e.message : String(e) }));
      if (sent.status === "failed") {
        this.later(notices, now, sent.detail);
        continue;
      }
      this.deps.log?.(`[manager-notices] told ${to.name} (${to.id}): ${notices.map((n) => n.key).join(", ")}`);
      for (const n of notices) this.sent.add(n.key);
      this.pending = this.pending.filter((p) => !notices.includes(p));
    }
    this.save();
    // What came in during this burst goes at the end of its own.
    if (this.pending.some((n) => n.retryAt === undefined)) this.schedule();
  }

  private later(notices: Notice[], now: number, why?: string): void {
    for (const n of notices) {
      n.tries = (n.tries ?? 0) + 1;
      n.retryAt = now + RETRY_MS;
    }
    this.deps.log?.(`[manager-notices] not delivered yet${why ? ` (${why})` : ""}: ${notices.map((n) => n.key).join(", ")}`);
  }

  /** Whoever handed it out, while it's there; else the workdesk's manager now. */
  private async recipient(handedBy: string, workdesk: string): Promise<TaskTerminal | null> {
    const hander = await this.deps.terminal(handedBy).catch(() => null);
    if (hander?.running) return hander;
    const manager = await this.deps.manager(workdesk).catch(() => null);
    if (!manager || manager === handedBy) return null;
    const now = await this.deps.terminal(manager).catch(() => null);
    return now?.running ? now : null;
  }

  private load(): void {
    if (!this.deps.file) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.deps.file, "utf8")) as Partial<Saved>;
      this.pending = Array.isArray(saved.pending) ? saved.pending.filter((n) => n && typeof n.key === "string") : [];
      for (const k of Array.isArray(saved.sent) ? saved.sent : []) if (typeof k === "string") this.sent.add(k);
    } catch {
      // None yet, or unreadable: start empty.
    }
  }
  private save(): void {
    if (!this.deps.file) return;
    const sent = [...this.sent].slice(-SENT_KEPT);
    if (sent.length < this.sent.size) {
      this.sent.clear();
      for (const k of sent) this.sent.add(k);
    }
    try {
      fs.mkdirSync(path.dirname(this.deps.file), { recursive: true });
      const tmp = `${this.deps.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ pending: this.pending, sent } satisfies Saved));
      fs.renameSync(tmp, this.deps.file);
    } catch (e) {
      this.deps.log?.(`[manager-notices] couldn't save: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
