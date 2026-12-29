/**
 * What a window needs to show a terminal it didn't start: the terminal's
 * recent output, and the modes its program switched on (T-22).
 *
 * A terminal outlives its window: closing the window keeps the agent running,
 * and a reopened or reloaded window reattaches to it (electron/main.ts,
 * `terminal:attach`). The new xterm has seen none of the output, so main keeps
 * the latest of it here and the window writes it in before going live.
 *
 * Only the latest {@link DEFAULT_REPLAY_CHARS} are kept. When older output is
 * dropped, the switches it contained go with it: an agent that turned on
 * bracketed paste at start would then get every line of a multi-line paste
 * as its own Enter. So the private modes that change how input is sent or
 * where output is drawn are tracked separately, and set again before a
 * replay that no longer contains them.
 */

/**
 * Under the window's own scrollback limit (MAX_PREVIEW_ANSI_CHARS, 200k in
 * src/terminal/terminalRuntimePolicy.ts), so the mode prefix isn't the part
 * that gets cut off when the replay becomes the tile's scrollback.
 */
export const DEFAULT_REPLAY_CHARS = 190_000;

/**
 * DEC private modes whose state the new xterm must share with the program.
 * 1049/1047/47: alternate screen. 2004: bracketed paste. 1: application
 * cursor keys. 25: cursor shown. 1000/1002/1003/1005/1006/1015: mouse
 * reporting and its encodings. 1004: focus events.
 */
const TRACKED_MODES = [1049, 1047, 47, 1, 25, 1000, 1002, 1003, 1005, 1006, 1015, 1004, 2004];
const TRACKED = new Set(TRACKED_MODES);
/** Screen switches first, so the rest apply to the screen the program is on. */
const SCREEN_MODES = new Set([1049, 1047, 47]);

const MODE_SEQUENCE = /\x1b\[\?([\d;]+)([hl])/g;
/** Long enough to hold any mode sequence split across two chunks. */
const CARRY_CHARS = 64;

export class PtyReplay {
  private chunks: string[] = [];
  private size = 0;
  private truncated = false;
  private readonly modes = new Map<number, boolean>();
  private carry = "";

  constructor(private readonly maxChars = DEFAULT_REPLAY_CHARS) {}

  push(data: string): void {
    if (!data) return;
    this.trackModes(data);
    this.chunks.push(data);
    this.size += data.length;
    if (this.size <= this.maxChars) return;
    this.trimTo(this.maxChars);
  }

  /**
   * Trims retained replay text down to at most `maxChars` from the head on a
   * clean line boundary while keeping tracked terminal modes intact. Used when
   * a PTY enters sleep so idle terminals release excess replay memory.
   */
  shrinkTo(maxChars: number): void {
    if (!Number.isFinite(maxChars)) return;
    const target = Math.max(0, Math.floor(maxChars));
    if (this.size <= target) return;
    this.trimTo(target);
  }

  /** Current retained character count (excluding any mode prefix added on read). */
  charLength(): number {
    return this.size;
  }

  private trimTo(limit: number): void {
    // Drop whole chunks in one splice while the rest still covers the limit;
    // cut the oldest one left at a line start, so the replay doesn't begin
    // inside an escape sequence.
    let dropCount = 0;
    while (
      this.chunks.length - dropCount > 1 &&
      this.size - this.chunks[dropCount].length >= limit
    ) {
      this.size -= this.chunks[dropCount].length;
      dropCount += 1;
    }
    if (dropCount > 0) {
      this.chunks.splice(0, dropCount);
    }
    if (this.size > limit) {
      if (limit === 0) {
        this.chunks = [];
        this.size = 0;
      } else {
        const first = this.chunks[0];
        let cut = this.size - limit;
        const newline = first.indexOf("\n", cut);
        cut = newline >= 0 ? newline + 1 : first.length;
        this.chunks[0] = first.slice(cut);
        this.size -= cut;
        if (!this.chunks[0]) this.chunks.shift();
      }
    }
    this.truncated = true;
  }

  /** True when the program is on an alternate screen (1049/1047/47). */
  inAltScreen(): boolean {
    for (const mode of SCREEN_MODES) {
      if (this.modes.get(mode)) return true;
    }
    return false;
  }

  /**
   * True when a reattaching terminal may need a SIGWINCH redraw to restore
   * full screen state (either output was truncated or an alternate-screen TUI
   * is active). Plain non-truncated scrollback replays verbatim without one.
   */
  needsRedraw(): boolean {
    return this.truncated || this.inAltScreen();
  }

  /** The output to write into a new xterm, modes first when the switches were cut. */
  text(): string {
    const body = this.chunks.join("");
    // One string from now on: reading it again doesn't join again.
    this.chunks = body ? [body] : [];
    if (!this.truncated) return body;
    return this.modePrefix() + body;
  }

  private modePrefix(): string {
    const on: number[] = [];
    const screen: number[] = [];
    for (const [mode, set] of this.modes) {
      if (!set) continue;
      (SCREEN_MODES.has(mode) ? screen : on).push(mode);
    }
    // Turning the alternate screen on clears it, which is what the program
    // did; what it drew there since is in the replay that follows.
    return [...screen, ...on].map((mode) => `\x1b[?${mode}h`).join("");
  }

  private trackModes(data: string): void {
    const text = this.carry + data;
    MODE_SEQUENCE.lastIndex = 0;
    let match: RegExpExecArray | null;
    let consumed = 0;
    while ((match = MODE_SEQUENCE.exec(text))) {
      const set = match[2] === "h";
      for (const part of match[1].split(";")) {
        const mode = Number(part);
        if (TRACKED.has(mode)) this.modes.set(mode, set);
      }
      consumed = match.index + match[0].length;
    }
    // Keep a tail that might be the start of a sequence the next chunk ends.
    const rest = text.slice(consumed);
    const escape = rest.lastIndexOf("\x1b");
    this.carry = escape >= 0 && rest.length - escape <= CARRY_CHARS ? rest.slice(escape) : "";
  }
}
