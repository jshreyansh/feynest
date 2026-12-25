/** One worker session managed by the detached background service. */
export interface WorkerDaemonSession {
  terminalId: string;
  instanceId?: string;
  pid: number;
  cwd: string;
  startedAt: number;
  alive: boolean;
  closing?: boolean;
  provider?: string;
}

/** What Settings shows, and what `daemon:status` answers. */
export interface WorkerDaemonStatus {
  /** Whether new agent workers run in the detached background service. */
  enabled: boolean;
  /** Whether the detached service binary is available in this build. */
  available?: boolean;
  /** Present when FEYNEST_WORKER_DAEMON=0 or =1 overrides the Settings toggle. */
  envOverride?: "on" | "off" | null;
  connected: boolean;
  liveCount: number;
  sessions: WorkerDaemonSession[];
  /** A service from another version still runs, and its workers can't be reached from this one. */
  incompatible?: { pid: number; protocolVersion: number; liveCount: number } | null;
}
