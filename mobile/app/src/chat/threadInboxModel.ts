import type { MobileThreadExecution } from "../../../../shared/mobile-protocol";

/**
 * What this phone remembers about threads: when each was last opened, and
 * which are settled. The phone's version of the desktop's chatSettleModel.ts
 * and liveStatus: settling tidies a list, it never closes or deletes a chat,
 * and new activity always brings a thread back.
 */
export interface ThreadInbox {
  /** Threads quiet since before this moment count as read: a new install isn't all blue dots. */
  since: number;
  /** When each thread was last on screen. */
  opened: Readonly<Record<string, number>>;
  /** When each thread was settled by hand. */
  settled: Readonly<Record<string, number>>;
  /** When a thread was moved back to the list by hand: it doesn't settle itself again right away. */
  kept: Readonly<Record<string, number>>;
}

export interface InboxThread {
  terminalId: string;
  busy: boolean;
  openAsks: number;
  lastReply?: string;
  lastAt?: string;
  /** False for an agent running as a plain terminal on the Mac. Missing counts as chat. */
  chat?: boolean;
  running?: boolean;
  /** Honest turn state for terminal-mode threads (from newer Macs). */
  terminalActivity?: TerminalActivity;
  /** Foreground tool name when a terminal-mode thread is working. */
  terminalTool?: string;
  /** Parent terminal that spawned this worker, when applicable. */
  parentTerminalId?: string;
  /** Who started this terminal on the Mac ("agent" for spawned workers, "user" otherwise). */
  origin?: "agent" | "user";
  /** Optional Cloud / remote execution details from newer Macs. */
  execution?: MobileThreadExecution;
}

/**
 * "terminal": an agent in terminal mode whose working state the Mac can't tell
 * honestly yet. It never spins and never blocks settling.
 */
export type ThreadStatus = "need" | "run" | "unread" | "terminal" | "done" | "idle";

/** What a newer Mac may say about a terminal agent's turn. Older Macs don't send it. */
export type TerminalActivity = "working" | "waiting" | "done" | "idle" | "unknown";

/** A field from a newer Mac, read without trusting its shape. */
export function terminalActivityOf(thread: object): TerminalActivity | null {
  const raw = (thread as { terminalActivity?: unknown }).terminalActivity;
  return raw === "working" || raw === "waiting" || raw === "done" || raw === "idle" || raw === "unknown" ? raw : null;
}

/** A terminal-mode thread: the phone shows the screen as read-only, never as a chat. */
export const isTerminalThread = (thread: Pick<InboxThread, "chat">): boolean => thread.chat === false;

/**
 * Whether the thread is working, as far as the phone can honestly say. Today's Macs
 * report `busy` for every open terminal, so a terminal thread counts as working only
 * when the Mac also sends `terminalActivity` (its turn tracker) and that says so.
 */
export function isWorking(thread: InboxThread): boolean {
  if (thread.execution?.kind === "vendor_cloud") {
    return (
      thread.execution.attachment === "attached" &&
      thread.execution.certainty === "authoritative" &&
      (thread.execution.remoteState === "working" || thread.execution.remoteState === "starting")
    );
  }
  if (!isTerminalThread(thread)) return thread.busy;
  const activity = terminalActivityOf(thread);
  return activity === null ? false : activity === "working";
}

/** Whether a terminal-mode or Cloud thread is actively waiting for human input. */
export function isWaiting(thread: InboxThread): boolean {
  if (thread.execution?.kind === "vendor_cloud" && thread.execution.remoteState === "waiting_human") {
    return true;
  }
  return isTerminalThread(thread) && terminalActivityOf(thread) === "waiting";
}

/** Whether a worker thread has finished its last turn (matches Desktop's "finished" worker state). */
export function isFinished(thread: InboxThread): boolean {
  if (isWorking(thread) || isWaiting(thread) || thread.openAsks > 0) return false;
  if (isTerminalThread(thread)) {
    return terminalActivityOf(thread) === "done" || thread.running === false;
  }
  return !!thread.lastReply;
}

/**
 * Workers spawned by `chatTerminalId` (direct or nested via `parentTerminalId`),
 * mirroring desktop's `chatTree`. Excludes user-started terminals when `origin`
 * is present. Ordered needs-you first, then working, then open, then closed.
 */
export function chatWorkers<T extends InboxThread>(chatTerminalId: string, threads: readonly T[]): T[] {
  const byParent = new Map<string, T[]>();
  for (const t of threads) {
    if (!t.parentTerminalId || t.origin === "user") continue;
    const list = byParent.get(t.parentTerminalId);
    if (list) list.push(t);
    else byParent.set(t.parentTerminalId, [t]);
  }
  const seen = new Set<string>([chatTerminalId]);
  const out: T[] = [];
  const queue = [chatTerminalId];
  while (queue.length > 0) {
    const parent = queue.shift()!;
    for (const child of byParent.get(parent) ?? []) {
      if (seen.has(child.terminalId)) continue;
      seen.add(child.terminalId);
      out.push(child);
      queue.push(child.terminalId);
    }
  }
  const rank = (t: T) => {
    if (t.openAsks > 0 || isWaiting(t)) return 0;
    if (isWorking(t)) return 1;
    if (t.running !== false) return 2;
    return 3;
  };
  return out.sort((a, b) => rank(a) - rank(b));
}

/** A thread nobody has touched for this long settles itself, as on the desktop. */
export const AUTO_SETTLE_DAYS = 3;
const DAY = 86_400_000;
/** Newest entries kept per map, so years of threads don't pile up in the phone's settings. */
const MAX_ENTRIES = 400;

export const emptyInbox = (now: number): ThreadInbox => ({ since: now, opened: {}, settled: {}, kept: {} });

function stamps(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const valid = Object.entries(raw).filter(
    (e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]) && e[1] >= 0,
  );
  if (valid.length > MAX_ENTRIES) valid.sort((a, b) => b[1] - a[1]).length = MAX_ENTRIES;
  return Object.fromEntries(valid);
}

export function parseInbox(raw: unknown, now: number): ThreadInbox {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  if (!value || typeof value !== "object") return emptyInbox(now);
  const v = value as Record<string, unknown>;
  return {
    since: typeof v.since === "number" && Number.isFinite(v.since) ? v.since : now,
    opened: stamps(v.opened),
    settled: stamps(v.settled),
    kept: stamps(v.kept),
  };
}

function activityOf(thread: Pick<InboxThread, "lastAt">): number | null {
  const at = Date.parse(thread.lastAt ?? "");
  return Number.isFinite(at) ? at : null;
}

/** A moment at or after the thread's last activity, even if the Mac's clock runs ahead of the phone's. */
const stampFor = (thread: Pick<InboxThread, "lastAt">, now: number) => Math.max(now, activityOf(thread) ?? 0);

export function threadStatus(thread: InboxThread, inbox: ThreadInbox): ThreadStatus {
  if (thread.openAsks > 0 || isWaiting(thread)) return "need";
  if (isWorking(thread)) return "run";
  const at = activityOf(thread);
  if (!isTerminalThread(thread) && at !== null && at > (inbox.opened[thread.terminalId] ?? inbox.since)) return "unread";
  if (isTerminalThread(thread)) return "terminal";
  return thread.lastReply ? "done" : "idle";
}

export const canSettle = (thread: InboxThread): boolean => !isWorking(thread) && !isWaiting(thread) && thread.openAsks === 0;

/** The open thread doesn't settle itself while it's on screen; settling it by hand still counts. */
export function isSettled(thread: InboxThread, inbox: ThreadInbox, now: number, isOpen = false): boolean {
  if (!canSettle(thread)) return false;
  const at = activityOf(thread);
  const settledAt = inbox.settled[thread.terminalId];
  if (settledAt !== undefined && (at === null || at <= settledAt)) return true;
  if (isOpen || at === null) return false;
  return now - Math.max(at, inbox.kept[thread.terminalId] ?? 0) >= AUTO_SETTLE_DAYS * DAY;
}

const without = (map: Readonly<Record<string, number>>, id: string): Record<string, number> => {
  const { [id]: _gone, ...rest } = map;
  return rest;
};

export function openThread(inbox: ThreadInbox, thread: Pick<InboxThread, "terminalId" | "lastAt">, now: number): ThreadInbox {
  return { ...inbox, opened: stamps({ ...inbox.opened, [thread.terminalId]: stampFor(thread, now) }) };
}

export function settleThread(inbox: ThreadInbox, thread: InboxThread, now: number): ThreadInbox {
  if (!canSettle(thread)) return inbox;
  return {
    ...inbox,
    settled: stamps({ ...inbox.settled, [thread.terminalId]: stampFor(thread, now) }),
    kept: without(inbox.kept, thread.terminalId),
  };
}

export function unsettleThread(inbox: ThreadInbox, thread: Pick<InboxThread, "terminalId">, now: number): ThreadInbox {
  return {
    ...inbox,
    settled: without(inbox.settled, thread.terminalId),
    kept: stamps({ ...inbox.kept, [thread.terminalId]: now }),
  };
}

/**
 * Forgets the settling of every thread that has woken up (working, waiting on
 * you, or a newer reply), so it stays in the list once it's quiet again.
 * Returns the same object when nothing changed.
 */
export function reconcileInbox(inbox: ThreadInbox, threads: readonly InboxThread[]): ThreadInbox {
  let settled: Record<string, number> | null = null;
  for (const t of threads) {
    const at = inbox.settled[t.terminalId];
    if (at === undefined) continue;
    const activity = activityOf(t);
    if (canSettle(t) && (activity === null || activity <= at)) continue;
    settled = without(settled ?? inbox.settled, t.terminalId);
  }
  return settled ? { ...inbox, settled } : inbox;
}

const RANK: Record<ThreadStatus, number> = { need: 0, run: 1, unread: 2, terminal: 2, done: 2, idle: 2 };

/** What needs you, then what's working, then the newest activity. */
export function sortThreads<T extends InboxThread>(threads: readonly T[], inbox: ThreadInbox): T[] {
  return [...threads].sort(
    (a, b) =>
      RANK[threadStatus(a, inbox)] - RANK[threadStatus(b, inbox)] || (activityOf(b) ?? 0) - (activityOf(a) ?? 0),
  );
}

/** "now", "28m", "13h", "2d", then the date. */
export function threadAge(iso: string | undefined, now: number): string {
  const at = Date.parse(iso ?? "");
  if (!Number.isFinite(at)) return "";
  const mins = Math.floor(Math.max(0, now - at) / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(at).toLocaleDateString([], { month: "short", day: "numeric" });
}
