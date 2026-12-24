import type { TimelineEvent } from "../../shared/sessions";
import { isWorkspaceManagerBriefing } from "../../shared/manager-role";
import { chatTitle, type ChatTitle } from "./chatHistoryModel";

/**
 * What the past-session reader shows, apart from the conversation itself:
 * its name, the turns to jump through, how to resume it, and terminals
 * named in its text as chips. Pure, so it is tested without a DOM.
 */

export type ResumableAgent = "claude" | "codex" | "opencode";

/** Which agent wrote a session file, from where the agent keeps them (system default or isolated account). */
export function agentOfSessionFile(filePath: string): ResumableAgent | null {
  const p = filePath.replace(/\\/g, "/");
  if (/opencode\.db#[^/]+$/i.test(p)) {
    return "opencode";
  }
  if (
    p.includes("/.claude/projects/") ||
    /\/accounts\/claude\/[^/]+\/projects\//.test(p) ||
    (p.includes("/projects/") && p.endsWith(".jsonl") && !p.includes("/sessions/"))
  ) {
    return "claude";
  }
  if (
    p.includes("/.codex/sessions/") ||
    p.includes("/.codex/archived_sessions/") ||
    /\/accounts\/codex\/[^/]+\/(?:archived_)?sessions\//.test(p) ||
    (/\/(?:archived_)?sessions\//.test(p) && p.endsWith(".jsonl"))
  ) {
    return "codex";
  }
  return null;
}

/** Whether a past session can be forked at a turn (JSONL-backed agents only). */
export function canForkAgent(agent: ResumableAgent | null): boolean {
  return agent === "claude" || agent === "codex";
}

/**
 * Infers which bound Subscription Sign-in (`accountId`) a past session file belongs to,
 * so resuming from History targets the right isolated account folder instead of the current default.
 */
export function accountIdOfSessionFile(filePath: string): string | undefined {
  const p = filePath.replace(/\\/g, "/");
  const isolatedMatch = /\/accounts\/(claude|codex)\/(acct_[a-f0-9]+)\/(?:projects|sessions|archived_sessions)\//i.exec(p);
  if (isolatedMatch) return isolatedMatch[2];
  if (p.includes("/.claude/projects/")) return "system:claude";
  if (p.includes("/.codex/sessions/") || p.includes("/.codex/archived_sessions/")) return "system:codex";
  return undefined;
}

/** The command that resumes a session in the agent's own terminal. */
export function resumeCommand(agent: ResumableAgent, sessionId: string): string {
  if (agent === "claude") return `claude --resume ${sessionId}`;
  if (agent === "opencode") return `opencode -s ${sessionId}`;
  return `codex resume ${sessionId}`;
}

/** Filesystem path to reveal in Finder/Explorer (strips virtual `#<sessionId>` suffixes). */
export function revealPathOfSessionFile(filePath: string): string {
  return filePath.replace(/#[^/\\]+$/, "");
}

export interface ReaderTurn {
  /** The thread message this turn starts with (its user message). */
  messageId: string;
  at: string;
  /** The prompt's first line; empty for the manager's briefing. */
  text: string;
  briefing: boolean;
  /** Zero-based count of user prompts, which forking counts by. */
  promptIndex: number;
}

/**
 * Every prompt in the session, in order, keyed to the chat message it
 * opens (the same ids timelineToChatEvents gives them).
 */
export function turnsOf(events: readonly TimelineEvent[], idPrefix: string): ReaderTurn[] {
  const turns: ReaderTurn[] = [];
  for (const ev of events) {
    if (ev.type !== "user_prompt") continue;
    const briefing = isWorkspaceManagerBriefing(ev.textPreview);
    const title = chatTitle(ev.textPreview);
    turns.push({
      messageId: `${idPrefix}u${ev.index}`,
      at: ev.timestamp,
      text: briefing ? "" : title.kind === "text" ? title.text : ev.textPreview.replace(/\s+/g, " ").trim(),
      briefing,
      promptIndex: turns.length,
    });
  }
  return turns;
}

/** Turns whose prompt contains every word of the query, any case. */
export function filterTurns(turns: readonly ReaderTurn[], query: string): ReaderTurn[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...turns];
  return turns.filter((turn) => words.every((word) => turn.text.toLowerCase().includes(word)));
}

/** How many messages the session holds: prompts and replies. */
export function messageCount(events: readonly TimelineEvent[]): number {
  return events.filter((ev) => ev.type === "user_prompt" || ev.type === "assistant_text").length;
}

/** The session's name, as its row in Sessions gives it. */
export function readerTitle(events: readonly TimelineEvent[]): ChatTitle {
  const first = events.find((ev) => ev.type === "user_prompt");
  return chatTitle(first?.textPreview);
}

/** A Feynest terminal id as agents write it: creation time in ms, then a count.
 * Negative lookbehind prevents mangling prefixed ids like `browser-1798092529364-1` or URLs. */
export const TERMINAL_ID_PATTERN = /`?(?<![a-zA-Z0-9_/:.-])(1\d{12}-\d{1,4})\b`?/g;

export interface NodeDescription {
  label: string;
  /** Still on the canvas. */
  open: boolean;
}

/** Where a node chip points; the chat turns clicks on it into Show on canvas. */
export const NODE_CHIP_HREF = "#feynest-node=";

function escapeLabel(text: string): string {
  return text.replace(/[[\]\\]/g, "\\$&");
}

/**
 * Terminal ids in an agent's text become links that read as the terminal's
 * name, which the chat draws as chips. Fenced code is left alone.
 */
/**
 * A reply as one plain line for a preview (the line above the pill, a
 * card): terminal ids read as the terminals' names, as the chat draws them,
 * and Markdown's marks dropped.
 */
export function previewLine(text: string, nameOf: (id: string) => string | null, max = 120): string {
  const named = text.replace(TERMINAL_ID_PATTERN, (match, id: string) => nameOf(id) ?? match);
  const plain = named
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+|>\s?)/gm, "")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

export function linkNodeIds(text: string, describe: (id: string) => NodeDescription | null): string {
  return text
    .split(/(```[\s\S]*?```)/g)
    .map((segment, i) => {
      if (i % 2 === 1) return segment;
      return segment.replace(TERMINAL_ID_PATTERN, (match, id: string) => {
        const node = describe(id);
        if (!node) return match;
        return `[${escapeLabel(node.label)}](${NODE_CHIP_HREF}${id} "${node.open ? id : `${id} (closed)`}")`;
      });
    })
    .join("");
}

/**
 * How the reader lays itself out at its own width. It reads down to the
 * docked chat's minimum: the turns column needs room beside the
 * conversation, so below `READER_TWO_COLUMN_MIN` it folds into a button
 * that opens it over the conversation, and below `READER_COMPACT_MIN` the
 * header's actions become icons so the session's name stays readable.
 */
export const READER_MIN_WIDTH = 360;
/** 220 for the turns, 380 for the conversation. */
export const READER_TWO_COLUMN_MIN = 600;
/** Below this, two text buttons leave the session's name ~120px; icons give it back. */
export const READER_COMPACT_MIN = 680;

export interface ReaderLayout {
  /** The turns column sits beside the conversation. */
  turnsBeside: boolean;
  /** Header actions as icons, without the agent's tile. */
  compact: boolean;
}

/** `turnsHidden`: the person folded the column away while there was room. */
export function readerLayout(width: number, turnsHidden: boolean): ReaderLayout {
  return {
    turnsBeside: width >= READER_TWO_COLUMN_MIN && !turnsHidden,
    compact: width > 0 && width < READER_COMPACT_MIN,
  };
}

/**
 * Where the reader sits beside the left chrome, given the room. It starts
 * after the open panels (`afterPanels`); when that leaves it less than its
 * minimum, it opens over the side panel instead (`afterChat`), and when even
 * that isn't enough, over the chat's edge, so it always opens at least
 * `READER_MIN_WIDTH` wide (or the whole window, if that's narrower).
 */
export function readerLeft(room: { viewport: number; afterPanels: number; afterChat: number; right: number }): number {
  const fits = (left: number) => room.viewport - left - room.right >= READER_MIN_WIDTH;
  if (fits(room.afterPanels)) return room.afterPanels;
  if (fits(room.afterChat)) return room.afterChat;
  return Math.max(0, room.viewport - room.right - READER_MIN_WIDTH);
}


/** Minutes since a session last changed under which it may still be running elsewhere. */
export const RECENT_ELSEWHERE_MIN = 5;

/** Whole minutes since the session's last event (0 for the future or bad dates). */
export function minutesSinceChange(endedAt: string, now = Date.now()): number {
  const ms = now - Date.parse(endedAt);
  return Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 60_000)) : Number.POSITIVE_INFINITY;
}

/**
 * A past session written to in the last few minutes that no terminal in
 * Feynest holds may still be running in another terminal; continuing it here
 * too would have two agents writing to one session.
 */
export function mayBeRunningElsewhere(endedAt: string, holdingTerminalId: string | null, now = Date.now()): boolean {
  if (holdingTerminalId) return false;
  return minutesSinceChange(endedAt, now) < RECENT_ELSEWHERE_MIN;
}
