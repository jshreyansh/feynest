/**
 * How big an agent's context is, and when to warn about it (T-16).
 *
 * Every model call re-reads the whole context, so a large session spends
 * usage on every step. The size is read from the provider's own accounting of
 * its last call; when there is none it is unknown, never estimated.
 */
import { tokenCount } from "./chat-usage";

/** A quiet note from here. */
export const CONTEXT_LARGE = 200_000;
/** A stronger warning from here. */
export const CONTEXT_VERY_LARGE = 400_000;

export type ContextSizeLevel = "normal" | "large" | "very_large";

export function contextSizeLevel(used: number | null | undefined): ContextSizeLevel | null {
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0) return null;
  return used >= CONTEXT_VERY_LARGE ? "very_large" : used >= CONTEXT_LARGE ? "large" : "normal";
}

const object = (v: unknown): Record<string, unknown> | null => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;

/**
 * Claude: what one assistant message's call read, uncached input plus cache
 * reads and writes. Null when the usage is missing or incomplete.
 */
export function claudeContextTokens(usage: unknown): number | null {
  const u = object(usage);
  if (!u) return null;
  const input = tokenCount(u.input_tokens), read = tokenCount(u.cache_read_input_tokens), write = tokenCount(u.cache_creation_input_tokens);
  if (input === undefined || read === undefined || write === undefined) return null;
  return input + read + write || null;
}

/** Codex: the last call's input from a token_count's info (it already includes cached input). */
export function codexContextTokens(info: unknown): number | null {
  const last = object(object(info)?.last_token_usage);
  // Right after compaction Codex reports zeros: that's not a size, it's not knowing one yet.
  return last ? tokenCount(last.input_tokens) || null : null;
}

/** "312k", "1.2M": for a chip, not an invoice. */
export function formatContextTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

/**
 * Whether Feynest may type the agent's own /compact into its terminal now, and
 * if not, why. Only between turns (never mid-turn, never at a permission
 * prompt, which typing would answer) and never over something the person
 * has typed and not sent.
 */
export type TerminalCompactBlocker = "unsupported" | "not_attached" | "not_running" | "busy" | "draft";
export function terminalCompactBlocker(
  snapshot: { provider: string; session_attached: boolean; turn_state: string; active_tool_calls: number },
  draftPending: boolean,
  /** The agent's process is running in that terminal (checked live); unknown counts as running only in the renderer's preview. */
  agentRunning: boolean,
): TerminalCompactBlocker | null {
  if (snapshot.provider !== "claude" && snapshot.provider !== "codex") return "unsupported";
  if (!snapshot.session_attached) return "not_attached";
  // The agent must still be the one running there: after it exits, the
  // terminal may be a shell, and /compact would be a shell command.
  if (!agentRunning) return "not_running";
  if ((snapshot.turn_state !== "turn_complete" && snapshot.turn_state !== "turn_aborted") || snapshot.active_tool_calls > 0) return "busy";
  return draftPending ? "draft" : null;
}

const ESCAPES = /\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b[\]P_^][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1bO.|\x1b./g;
/**
 * Whether a terminal holds unsent typing after this input: printable text
 * starts a draft; Enter, Ctrl+C and Ctrl+U end one. Escape sequences (focus
 * reports, arrow keys, terminal replies) change nothing.
 */
export function draftAfterInput(pending: boolean, data: string): boolean {
  const plain = data.replace(/\x1b\[200~|\x1b\[201~/g, "").replace(ESCAPES, "");
  let draft = pending;
  for (const ch of plain) {
    if (ch === "\r" || ch === "\n" || ch === "\x03" || ch === "\x15") draft = false;
    else if (ch >= " " && ch !== "\x7f") draft = true;
  }
  return draft;
}
