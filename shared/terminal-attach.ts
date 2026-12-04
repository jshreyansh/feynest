/**
 * A running terminal a new page found again (T-22): closing the window, a
 * reload or a crashed page keep the process running, and its tile reattaches
 * instead of starting another (electron/main.ts, `terminal:attach`).
 */
export interface TerminalAttachment {
  ptyId: number;
  pid: number | null;
  /** Its recent output, with the modes it switched on, to write in first. */
  replay: string;
  /** The size the process is at, so the tile only resizes it if it differs. */
  size: { cols: number; rows: number } | null;
  /** The agent session main saw it start, if the tile hasn't kept one. */
  sessionId: string | null;
  /** Asleep: no process until something is sent to it (electron/pty-manager.ts). */
  asleep?: boolean;
}
