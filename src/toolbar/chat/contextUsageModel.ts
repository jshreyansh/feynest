import type { Compaction, ContextPolicy } from "../../../shared/chat-context";
import type { ChatMessage } from "../../../shared/chat-transcript";
import { readHostWake } from "../../../shared/wake-message-format";
import { formatTokens } from "./longRunningModel";

/**
 * Pure models for the Apple Battery Health Context Popover (`ContextUsage.tsx`)
 * and the expandable `CompactedDivider` (`LongRunning.tsx`).
 */

export const STANDARD_CONTEXT_THRESHOLDS = [
  100_000,
  150_000,
  200_000,
  250_000,
  300_000,
  500_000,
] as const;

export type ContextHealthTone = "neutral" | "warn" | "err";

export interface ContextHealthInput {
  percent: number | null;
  used: number | null;
  policy: ContextPolicy;
  compaction: Compaction | null;
}

/**
 * A2 Context Health Color Rule:
 * - Neutral while auto-summarise (`policy.mode === "auto"`) is enabled and healthy.
 * - Warning/error ONLY if compaction failed/interrupted, OR if auto-summarise is
 *   off (`policy.mode === "suggest"`) and context is high.
 */
export function contextHealthTone({
  percent,
  used,
  policy,
  compaction,
}: ContextHealthInput): ContextHealthTone {
  if (compaction?.status === "failed") return "err";
  if (compaction?.status === "interrupted") return "warn";
  if (policy.mode === "auto") return "neutral";
  // Auto-summarise is off (`suggest`): warn as context climbs high.
  if (percent !== null) {
    if (percent >= 85) return "err";
    if (percent >= 65) return "warn";
    return "neutral";
  }
  if (used !== null) {
    if (used >= 250_000) return "err";
    if (used >= 150_000) return "warn";
  }
  return "neutral";
}

/**
 * Whether `Summarise now` should step up from quiet to primary emphasis.
 * Stays quiet until context is genuinely near full.
 */
export function isContextNearFull(percent: number | null, used: number | null): boolean {
  if (percent !== null) return percent >= 80;
  return used !== null && used >= 200_000;
}

/**
 * Position of the auto-summarise threshold tick mark along the capacity bar (0..100%),
 * or null when auto-summarise is off, window is unknown, or threshold exceeds the window.
 */
export function thresholdTickPercent(policy: ContextPolicy, window: number | null): number | null {
  if (policy.mode !== "auto" || !window || window <= 0) return null;
  if (policy.threshold > window) return null;
  return Math.max(4, Math.min(98, (policy.threshold / window) * 100));
}

export interface ContextThresholdOption {
  value: string;
  label: string;
  detail?: string;
  disabled?: boolean;
}

export interface ContextThresholdList {
  options: ContextThresholdOption[];
  hasDisabledThresholds: boolean;
  savedExceedsWindow: boolean;
}

/**
 * Builds the `Auto-summarise at` selector options, disabling any threshold
 * strictly larger than the active model's context window (e.g. disabling 250k+
 * on a 200k model) while preserving and flagging a saved out-of-range setting.
 */
export function buildContextThresholdOptions(
  policy: ContextPolicy,
  window: number | null,
  labels: {
    suggestOnly: string;
    autoPrefix: string;
  },
): ContextThresholdList {
  const candidates = [...new Set([...STANDARD_CONTEXT_THRESHOLDS, policy.threshold])].sort(
    (a, b) => a - b,
  );
  const hasWindow = typeof window === "number" && window > 0;
  const savedExceedsWindow =
    policy.mode === "auto" && hasWindow && policy.threshold > window;

  let hasDisabledThresholds = false;
  const thresholdOptions: ContextThresholdOption[] = candidates.map((tokens) => {
    const exceeds = hasWindow && tokens > window;
    if (exceeds) hasDisabledThresholds = true;
    return {
      value: String(tokens),
      label: `${labels.autoPrefix} · ${formatTokens(tokens)}`,
      ...(exceeds ? { disabled: true, detail: `Above ${formatTokens(window)} window` } : {}),
    };
  });

  return {
    options: [{ value: "suggest", label: labels.suggestOnly }, ...thresholdOptions],
    hasDisabledThresholds,
    savedExceedsWindow,
  };
}

export interface CompactionCarriedForward {
  at: string | null;
  items: string[];
}

/**
 * Extracts honest, host-verified compaction carry-forward metadata from the
 * transcript messages around a `compacted` divider.
 *
 * When Feynest rehydrates active delegations/tasks after compaction, it sends a
 * host compaction wake on the following user turn (`readHostWake` with
 * `kind === "compaction"`). Returns those items and timestamp without ever
 * inventing state or claiming the agent "remembers" them.
 */
export function extractCompactionCarriedForward(
  messages: readonly ChatMessage[],
  preTokens?: number,
  noteId?: string,
): CompactionCarriedForward {
  if (messages.length === 0) return { at: null, items: [] };

  let noteIndex = -1;
  if (noteId) {
    noteIndex = messages.findIndex((m) => m.role === "note" && m.kind === "compacted" && m.id === noteId);
  }
  if (noteIndex < 0) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === "note" && m.kind === "compacted" && (preTokens === undefined || m.preTokens === preTokens)) {
        noteIndex = i;
        break;
      }
    }
  }
  if (noteIndex < 0) return { at: null, items: [] };

  let at: string | null = null;
  const items: string[] = [];

  for (let i = noteIndex + 1; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === "note" && msg.kind === "compacted") break;
    if (msg.role === "user") {
      if (!at && msg.at) at = msg.at;
      const host = readHostWake(msg.text, !!msg.attachments?.length);
      if (host) {
        for (const wake of host.wakes) {
          if (wake.kind === "compaction") {
            for (const item of wake.items) {
              if (item.text.trim()) items.push(item.text.trim());
            }
          }
        }
      }
      break;
    }
  }

  if (!at) {
    for (let i = noteIndex - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg.role === "user" && msg.at) {
        at = msg.at;
        break;
      }
    }
  }

  return { at, items };
}

/** Formats a compaction timestamp cleanly as local `HH:MM` (or `Mon 14:18` if another day). */
export function formatCompactionTime(at: string | Date | null | undefined, now = new Date()): string | null {
  if (!at) return null;
  const date = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return date.toDateString() === now.toDateString()
    ? time
    : `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}
