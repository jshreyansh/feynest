/**
 * Feynest Local Worker Daemon Wire Protocol (v3 — PTY + Pipe Sessions).
 *
 * Newline-delimited JSON RPC over an owner-only Unix domain socket (chmod 0600,
 * kernel getpeereid() UID check) authenticated with a 256-bit random per-daemon
 * token stored in a 0600 meta file. Keeps agent worker PTYs AND pipe-hosted
 * manager chat processes alive across Feynest app quits, crashes, and updates.
 *
 * Version 3: backward-compatible superset of v2.
 * - Preserves v2 `auth`, `ping`, `spawn`, `attach`, `write`, `resize`, `kill`,
 *   `list`, `clear_exited`, `shutdown` framing and semantics.
 * - Adds `mode: "pipe"` sessions (separate stdin/stdout/stderr pipes, setsid()
 *   process group isolation, bounded seq-numbered stdout/stderr rings,
 *   `close_stdin`, `signal`, atomic cursor `attach(afterSeq)`, single-writer
 *   `controllerEpoch` lock) plus Contract 1 `pipe_*` RPCs (`shared/daemon-pipe-protocol.ts`).
 * - Advertises capabilities (`["pty", "pipe", "seq-replay", "exit_records"]`) in
 *   `auth` / `ping` / `pipe_hello`.
 */

import type {
  PipeChunk,
  PipeDataEncoding,
  PipeReplayCursor,
  PipeSessionMeta,
  PipeSignal,
  PipeStreamKind,
} from "../../shared/daemon-pipe-protocol";

export const WORKER_DAEMON_PROTOCOL_VERSION = 3;
export const WORKER_DAEMON_LEGACY_V2_PROTOCOL_VERSION = 2;

/** Exit code of a standalone daemon that found another already running. */
export const ALREADY_RUNNING_EXIT_CODE = 3;

export const WORKER_DAEMON_CAPABILITIES = [
  "pty",
  "pipe",
  "seq-replay",
  "exit_records",
] as const;

export type WorkerDaemonSessionMode = "pty" | "pipe";

export interface DaemonMetaFile {
  pid: number;
  socketPath: string;
  token: string;
  startedAt: number;
  protocolVersion: number;
}

/** What the app needs to know about a worker again after it restarts. */
export interface DaemonSessionMeta extends PipeSessionMeta {
  /** Agent type (adapter id), so telemetry never falls back to "unknown". */
  provider?: string;
  /** MCP tool pack id, so a restricted worker never falls back to "full". */
  toolPack?: string;
}

export interface DaemonSessionInfo extends DaemonSessionMeta {
  terminalId: string;
  /** One process: a new one for the same tile gets a new id. */
  instanceId: string;
  mode?: WorkerDaemonSessionMode;
  pid: number;
  cols: number;
  rows: number;
  cwd: string;
  startedAt: number;
  alive: boolean;
  exitCode: number | null;
  signal?: string | null;
  exitedAt: number | null;
  /** It was told to stop and is still on its way out. */
  closing?: boolean;
  /** Pipe-session sequence cursor metadata. */
  lastSeq?: number;
  oldestBufferedSeq?: number;
  bufferedBytes?: number;
  controllerEpoch?: number;
  stdinClosed?: boolean;
}

export interface DaemonSpawnResult extends DaemonSessionMeta {
  terminalId: string;
  instanceId: string;
  mode?: WorkerDaemonSessionMode;
  pid: number;
  cols: number;
  rows: number;
  /** The tile already had a live worker: this is that one, and nothing was started. */
  existing?: boolean;
  /** With `existing` (PTY): what it has printed so far. */
  replay?: string;
  /** Pipe session fields. */
  controllerEpoch?: number;
  nextSeq?: number;
  lastSeq?: number;
  firstAvailableSeq?: number;
  oldestBufferedSeq?: number;
  truncated?: boolean;
  cursor?: PipeReplayCursor;
  replayChunks?: PipeChunk[];
}

export interface DaemonAuthResult {
  protocolVersion: number;
  minSupportedProtocolVersion?: number;
  pid: number;
  startedAt?: number;
  capabilities?: string[];
}

export interface DaemonPingResult {
  pid: number;
  liveSessions: number;
  protocolVersion?: number;
  capabilities?: string[];
}

export type DaemonRequest =
  | { id: number; op: "auth"; token: string }
  | { id: number; op: "ping" }
  | { id: number; op: "pipe_hello"; clientProtocolVersion?: number }
  | {
      id: number;
      op: "spawn";
      terminalId: string;
      mode?: WorkerDaemonSessionMode;
      file: string;
      args: string[];
      cwd: string;
      env: Record<string, string>;
      cols?: number;
      rows?: number;
      meta?: DaemonSessionMeta;
      ringBufferBytes?: number;
      stderrRingBufferBytes?: number;
      takeControl?: boolean;
      /** Stop the tile's live worker and start this one. Off: the live one is returned. */
      replace?: boolean;
    }
  | {
      id: number;
      op: "pipe_spawn";
      sessionId: string;
      file: string;
      args: string[];
      cwd: string;
      env: Record<string, string>;
      meta?: DaemonSessionMeta;
      ringBufferBytes?: number;
      stderrRingBufferBytes?: number;
      takeControl?: boolean;
      replace?: boolean;
    }
  | {
      id: number;
      op: "attach";
      terminalId: string;
      instanceId?: string;
      afterSeq?: number;
      takeControl?: boolean;
    }
  | {
      id: number;
      op: "pipe_attach";
      sessionId: string;
      instanceId?: string;
      afterSeq?: number;
      takeControl?: boolean;
    }
  | {
      id: number;
      op: "detach" | "pipe_detach";
      terminalId?: string;
      sessionId?: string;
      instanceId?: string;
    }
  | {
      id: number;
      op: "write";
      terminalId: string;
      instanceId?: string;
      data: string;
      encoding?: PipeDataEncoding;
      closeStdin?: boolean;
      controllerEpoch?: number;
    }
  | {
      id: number;
      op: "pipe_write";
      sessionId: string;
      instanceId?: string;
      data: string;
      encoding?: PipeDataEncoding;
      closeStdin?: boolean;
      controllerEpoch?: number;
    }
  | {
      id: number;
      op: "close_stdin";
      terminalId?: string;
      sessionId?: string;
      instanceId?: string;
      controllerEpoch?: number;
    }
  | { id: number; op: "resize"; terminalId: string; instanceId?: string; cols: number; rows: number }
  | {
      id: number;
      op: "signal" | "pipe_signal";
      terminalId?: string;
      sessionId?: string;
      instanceId?: string;
      signal: PipeSignal | "SIGHUP";
    }
  | {
      id: number;
      op: "kill";
      terminalId: string;
      instanceId?: string;
      graceMs?: number;
    }
  | {
      id: number;
      op: "pipe_kill";
      sessionId: string;
      instanceId?: string;
      graceMs?: number;
    }
  | { id: number; op: "list" }
  | { id: number; op: "pipe_list"; includeExited?: boolean }
  | { id: number; op: "clear_exited"; terminalId: string; instanceId?: string }
  | { id: number; op: "pipe_clear_exited"; sessionId: string; instanceId?: string }
  | { id: number; op: "shutdown" };

type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;
export type DaemonRequestPayload = DistributiveOmit<DaemonRequest, "id">;

export type DaemonResponse =
  | { id: number; ok: true; result?: unknown }
  | { id: number; ok: false; error: string; code?: string };

export type DaemonEvent =
  | { event: "data"; terminalId: string; instanceId: string; data: string }
  | { event: "exit"; terminalId: string; instanceId: string; exitCode: number; exitedAt: number }
  | {
      event: "pipe_data";
      terminalId: string;
      sessionId: string;
      instanceId: string;
      seq: number;
      stream: PipeStreamKind;
      encoding: PipeDataEncoding;
      data: string;
      at: number;
    }
  | {
      event: "pipe_exit";
      terminalId: string;
      sessionId: string;
      instanceId: string;
      exitCode: number | null;
      signal: string | null;
      exitedAt: number;
      lastSeq: number;
    };

export type DaemonServerFrame = DaemonResponse | DaemonEvent;

export function isDaemonEvent(frame: DaemonServerFrame): frame is DaemonEvent {
  return "event" in frame;
}
