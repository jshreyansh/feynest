import type { ChatTranscript } from "../../../shared/chat-transcript";
import type { UsageWindow, UsageWindowKind, UsageWindowSpend } from "../../../shared/chat-events";

/**
 * The parts of a long chat that aren't messages: what's queued to send,
 * how full the context is, and when a usage limit lifts. Pure, so the
 * rules are tested without React.
 */

/** How the last turn ended, or null before any. */
export function lastOutcome(t: ChatTranscript): "success" | "error" | "interrupted" | null {
  for (let i = t.messages.length - 1; i >= 0; i--) {
    const m = t.messages[i];
    if (m.role === "assistant") return m.done ? (m.outcome ?? "success") : null;
    if (m.role === "user") return null;
  }
  return null;
}

/**
 * Whether the first queued message goes now: the agent is free, the last
 * turn finished well (a stopped or failed one leaves the queue to you),
 * and no usage limit holds it, unless the wait for the limit is over. With
 * a question open it waits: sent now, it would be taken as the answer.
 */
export function shouldSendQueued(input: {
  running: boolean;
  /** A question or approval in this chat waits on the person. */
  asking: boolean;
  queued: number;
  failure: boolean;
  outcome: "success" | "error" | "interrupted" | null;
  limited: boolean;
  waitUntil: string | null;
  now: number;
}): boolean {
  if (input.running || input.asking || input.queued === 0 || input.failure) return false;
  if (input.waitUntil) return input.now >= Date.parse(input.waitUntil);
  if (input.limited) return false;
  return input.outcome === "success" || input.outcome === null;
}

/**
 * Which queued message goes next: the first that isn't held back. One whose
 * send failed is held until a turn has run, so it doesn't fail over and over
 * and the ones behind it still go.
 */
export function nextQueued<Q extends { id: string }>(queue: readonly Q[], heldBack: ReadonlySet<string>): Q | null {
  return queue.find((q) => !heldBack.has(q.id)) ?? null;
}

/** How full the context is, in whole percent, when the window is known. */
export function contextPercent(context: ChatTranscript["context"]): number | null {
  if (!context?.window) return null;
  return Math.min(100, Math.round((context.used / context.window) * 100));
}

/** "850", "38k", "1.2M". */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  const m = n / 1_000_000;
  return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
}

/** When a limit lifts: the time today, else the day and time. */
export function resetLabel(iso: string | undefined, now = new Date()): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return at.toDateString() === now.toDateString() ? time : `${at.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

/**
 * How long a usage limit's window runs, in minutes: Claude names it
 * (`five_hour`, `seven_day`, `seven_day_opus`), Codex gives its length,
 * and monthly/daily budget windows map to standard durations (T-97).
 */
export function limitWindowMinutes(window: string | undefined): number | null {
  if (!window) return null;
  if (window.startsWith("five_hour")) return 300;
  if (window.startsWith("seven_day")) return 7 * 1440;
  if (window.startsWith("monthly") || window === "month" || window === "30d") return 30 * 1440;
  if (window.startsWith("daily") || window === "day" || window === "24h") return 1440;
  const minutes = /^(\d+)m$/.exec(window);
  return minutes ? Number(minutes[1]) : null;
}

function inferWindowKind(window: string | undefined): UsageWindowKind {
  if (!window) return "other";
  if (window.startsWith("five_hour") || /^\d+m$/.test(window)) return "session";
  if (window.startsWith("seven_day") || window.includes("week")) return "weekly";
  if (window.startsWith("monthly") || window === "month" || window === "30d") return "monthly";
  return "other";
}

/**
 * Normalizes a transcript's `limit` into a uniform list of `UsageWindow`
 * entries, whether emitted via the new `windows[]` field or legacy
 * `usedPercent`/`secondary` fields (T-97).
 */
export function normalizeUsageWindows(limit: ChatTranscript["limit"]): UsageWindow[] {
  if (!limit) return [];
  if (limit.windows && limit.windows.length > 0) {
    return limit.windows.map((w) => {
      if (w.usedPercent !== undefined) return w;
      if (w.spend && w.spend.limitUsd > 0) {
        return { ...w, usedPercent: Math.min(100, Math.round((w.spend.usedUsd / w.spend.limitUsd) * 100)) };
      }
      return w;
    });
  }
  const out: UsageWindow[] = [];
  if (limit.usedPercent !== undefined || limit.window || limit.resetsAt) {
    out.push({
      kind: inferWindowKind(limit.window),
      ...(limit.window ? { window: limit.window } : {}),
      ...(limit.usedPercent !== undefined ? { usedPercent: limit.usedPercent } : {}),
      ...(limit.resetsAt ? { resetsAt: limit.resetsAt } : {}),
      ...(limit.group ? { modelGroup: limit.group } : {}),
    });
  }
  if (limit.secondary && (limit.secondary.usedPercent !== undefined || limit.secondary.window || limit.secondary.resetsAt)) {
    out.push({
      kind: inferWindowKind(limit.secondary.window),
      ...(limit.secondary.window ? { window: limit.secondary.window } : {}),
      ...(limit.secondary.usedPercent !== undefined ? { usedPercent: limit.secondary.usedPercent } : {}),
      ...(limit.secondary.resetsAt ? { resetsAt: limit.secondary.resetsAt } : {}),
      ...(limit.group ? { modelGroup: limit.group } : {}),
    });
  }
  return out;
}

/** Picks the tightest active window with a percentage for the composer ring. */
export function primaryUsageWindow(limit: ChatTranscript["limit"]): UsageWindow | null {
  const windows = normalizeUsageWindows(limit).filter((w) => w.usedPercent !== undefined);
  if (windows.length === 0) return null;
  // If any window is already exhausted (>=100%), highlight it first; otherwise
  // keep the primary (first) window unless another is closer to exhaustion.
  const exhausted = windows.find((w) => (w.usedPercent ?? 0) >= 100);
  if (exhausted) return exhausted;
  return windows[0];
}

/** Formats a monetary budget window (`$14.20 / $50.00`). */
export function formatSpend(spend: UsageWindowSpend): string {
  const fmt = (n: number) => `$${n.toFixed(n >= 100 ? 0 : 2)}`;
  return `${fmt(spend.usedUsd)} / ${fmt(spend.limitUsd)}`;
}

/** The usage limit's tone: calm, getting close, nearly out. */
export function limitTone(usedPercent: number): "muted" | "amber" | "red" {
  return usedPercent >= 90 ? "red" : usedPercent >= 75 ? "amber" : "muted";
}
