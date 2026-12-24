/**
 * Feynest Local Worker Daemon Wire Protocol (Phase 3).
 *
 * Newline-delimited JSON RPC over an owner-only Unix domain socket (chmod 0600)
 * authenticated with a 256-bit random per-daemon token stored in a 0600 meta
 * file. Keeps agent worker PTYs alive across Feynest app quits, crashes, and
 * auto-updates.
 *
 * Version 2: every session carries an `instanceId`, so an event always names
 * the process it came from and not just the tile that process belongs to; a
 * session remembers its provider and MCP tool pack; `spawn` returns a live
 * session instead of replacing it. The envelope and the `auth`, `list` and
 * `shutdown` operations stay the same across versions, so a newer client can
 * always count and stop what an older daemon still runs.
 */

export const WORKER_DAEMON_PROTOCOL_VERSION = 2;

/** Exit code of a standalone daemon that found another already running. */
export const ALREADY_RUNNING_EXIT_CODE = 3;

export interface DaemonMetaFile {
  pid: number;
  socketPath: string;
  token: string;
  startedAt: number;
  protocolVersion: number;
}

/** What the app needs to know about a worker again after it restarts. */
export interface DaemonSessionMeta {
  /** Agent type (adapter id), so telemetry never falls back to "unknown". */
  provider?: string;
  /** MCP tool pack id, so a restricted worker never falls back to "full". */
  toolPack?: string;
}

export interface DaemonSessionInfo extends DaemonSessionMeta {
  terminalId: string;
  /** One process: a new one for the same tile gets a new id. */
  instanceId: string;
  pid: number;
  cols: number;
  rows: number;
  cwd: string;
  startedAt: number;
  alive: boolean;
  exitCode: number | null;
  exitedAt: number | null;
  /** It was told to stop and is still on its way out. */
  closing?: boolean;
}

export interface DaemonSpawnResult extends DaemonSessionMeta {
  terminalId: string;
  instanceId: string;
  pid: number;
  cols: number;
  rows: number;
  /** The tile already had a live worker: this is that one, and nothing was started. */
  existing?: boolean;
  /** With `existing`: what it has printed so far. */
  replay?: string;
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
      meta?: DaemonSessionMeta;
      /** Stop the tile's live worker and start this one. Off: the live one is returned. */
      replace?: boolean;
    }
  | { id: number; op: "attach"; terminalId: string }
  | { id: number; op: "write"; terminalId: string; instanceId?: string; data: string }
  | { id: number; op: "resize"; terminalId: string; instanceId?: string; cols: number; rows: number }
  | { id: number; op: "kill"; terminalId: string; instanceId?: string }
  | { id: number; op: "list" }
  | { id: number; op: "clear_exited"; terminalId: string; instanceId?: string }
  | { id: number; op: "shutdown" };

type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;
export type DaemonRequestPayload = DistributiveOmit<DaemonRequest, "id">;

export type DaemonResponse =
  | { id: number; ok: true; result?: unknown }
  | { id: number; ok: false; error: string };

export type DaemonEvent =
  | { event: "data"; terminalId: string; instanceId: string; data: string }
  | { event: "exit"; terminalId: string; instanceId: string; exitCode: number; exitedAt: number };

export type DaemonServerFrame = DaemonResponse | DaemonEvent;

export function isDaemonEvent(frame: DaemonServerFrame): frame is DaemonEvent {
  return "event" in frame;
}
