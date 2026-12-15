/**
 * Failures an agent prints in its terminal (T-107 step 3): terminal-mode
 * Antigravity, OpenCode, and custom CLIs have no hook or session record that
 * says a turn failed, only what they print. Pure: telemetry feeds it the
 * terminal's output and shows what it finds on the tile and the notch.
 *
 * Deliberately narrow. Only a line framed the way agents report their own
 * provider's failure counts ("API Error: 401 …", "Error: 429 …", "■ stream
 * error …", "Please run /login"), and only when it reads as one of the kinds
 * a person can act on: signed out, model unavailable, out of quota, server
 * or network. A tool's output an agent shows, a line saying it will retry,
 * and anything a plain shell prints are not failures. The caller scans agent
 * terminals only.
 */

import { failureKindOf, type ChatFailureKind } from "./chat-failure";

export interface TerminalFailure {
  kind: Exclude<ChatFailureKind, "crashed" | "silent_stop">;
  /** The line as printed, without its colours; at most LINE_LIMIT characters. */
  line: string;
}

const LINE_LIMIT = 400;

// Cursor moves end a line on screen even with no newline: full-screen TUIs
// (Codex's, OpenCode's) draw rows by moving the cursor.
const CURSOR_MOVE = /\x1b\[[0-9;]*[HfABEFGd]/g;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

export function stripAnsi(text: string): string {
  return text.replace(CURSOR_MOVE, "\n").replace(ANSI, "");
}

/** How agents frame a failure of their own: the line starts so, after any status mark. */
const OWN_ERROR = /^(?:[✕✗×■●⏺⚠!]\s*)?(?:\[?API Error\b|(?:Error|ERROR|error)(?:\s*\[[^\]]{1,40}\])?:\s|stream error\b|unexpected status \d{3}\b|\w*(?:Auth|ModelNotFound|Quota|RateLimit)\w*Error\b)/;
/** Lines that name the failure outright, wherever they sit. */
const OUTRIGHT = /\bAPI Error\b|\bPlease run \/login\b|\bInvalid API key\b|\bYou've hit your usage limit\b|\b(?:usage|rate) limit reached\b|\bThere's an issue with the selected model\b|\bunknown model key\b|\bRESOURCE_EXHAUSTED\b|\bCredit balance is too low\b/;
/** A tool's output, an input box, a quote: the agent shows it, it didn't fail. */
const SHOWN = /^[⎿│└├┃╰╭|>]\s*/;
/** The agent is already trying again: not a failure yet. */
const RETRYING = /\bretry(?:ing)?\b|\battempt \d+\s*(?:\/|of)\s*\d+|\bwill try again\b|\breconnecting\b/i;

/** The failure one printed line reports, or null. */
export function terminalLineFailure(raw: string): TerminalFailure | null {
  let line = raw.trim();
  if (!line || line.length > LINE_LIMIT || RETRYING.test(line)) return null;
  const shown = SHOWN.test(line);
  if (shown) line = line.replace(SHOWN, "").trim();
  // Shown inside a tool's output only an agent's own API error counts (Claude prints it so).
  if (shown ? !/^API Error\b/.test(line) : !(OWN_ERROR.test(line) || OUTRIGHT.test(line))) return null;
  const kind = failureKindOf(line);
  if (kind !== "signed_out" && kind !== "model_unavailable" && kind !== "out_of_quota" && kind !== "server_or_network") return null;
  return { kind, line };
}

/** A few words for a tile badge or the notch: what the person would want to know first. */
export function terminalFailureLabel(kind: TerminalFailure["kind"]): string {
  switch (kind) {
    case "signed_out":
      return "Not signed in";
    case "model_unavailable":
      return "Model unavailable";
    case "out_of_quota":
      return "Out of quota";
    case "server_or_network":
      return "Can't reach its service";
  }
}

/**
 * Reads a terminal's output as it comes, a chunk at a time: a line split
 * across chunks is read whole. Holds at most one unfinished line.
 */
export class TerminalFailureScanner {
  private partial = "";

  /** The last failure the chunk's finished lines report, or null. */
  feed(chunk: string): TerminalFailure | null {
    const lines = (this.partial + stripAnsi(chunk)).split(/\r\n|\r|\n/);
    this.partial = (lines.pop() ?? "").slice(-LINE_LIMIT * 2);
    let found: TerminalFailure | null = null;
    for (const line of lines) found = terminalLineFailure(line) ?? found;
    return found;
  }

  reset(): void {
    this.partial = "";
  }
}
