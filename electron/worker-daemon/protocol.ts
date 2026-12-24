/**
 * Feynest Local Worker Daemon Wire Protocol (Phase 3).
 *
 * Newline-delimited JSON RPC over an owner-only Unix domain socket (chmod 0600)
 * authenticated with a 256-bit random per-daemon token stored in a 0600 meta
 * file. Keeps agent worker PTYs alive across Feynest app quits, crashes, and
 * auto-updates.
 */

export const WORKER_DAEMON_PROTOCOL_VERSION = 1;

export interface DaemonMetaFile {
  pid: number;
  socketPath: string;
  token: string;
  startedAt: number;
  protocolVersion: number;
}

export interface DaemonSessionInfo {
  terminalId: string;
  pid: number;
  cols: number;
  rows: number;
  cwd: string;
  startedAt: number;
  alive: boolean;
  exitCode: number | null;
  exitedAt: number | null;
}

export type DaemonRequest =
  | { id: number; op: "auth"; token: string }
  | { id: number; op: "ping" }
  | {
      id: number;
      op: "spawn";
      terminalId: string;
      file: string;
      args: string[];
      cwd: string;
      env: Record<string, string>;
      cols: number;
      rows: number;
    }
  | { id: number; op: "attach"; terminalId: string }
  | { id: number; op: "write"; terminalId: string; data: string }
  | { id: number; op: "resize"; terminalId: string; cols: number; rows: number }
  | { id: number; op: "kill"; terminalId: string }
  | { id: number; op: "list" }
  | { id: number; op: "clear_exited"; terminalId: string }
  | { id: number; op: "shutdown" };

type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;
export type DaemonRequestPayload = DistributiveOmit<DaemonRequest, "id">;

export type DaemonResponse =
  | { id: number; ok: true; result?: unknown }
  | { id: number; ok: false; error: string };

export type DaemonEvent =
  | { event: "data"; terminalId: string; data: string }
  | { event: "exit"; terminalId: string; exitCode: number; exitedAt: number };

export type DaemonServerFrame = DaemonResponse | DaemonEvent;

export function isDaemonEvent(frame: DaemonServerFrame): frame is DaemonEvent {
  return "event" in frame;
}
