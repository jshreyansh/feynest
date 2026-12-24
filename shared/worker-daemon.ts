/** What Settings shows, and what `daemon:status` answers. */
export interface WorkerDaemonStatus {
  /** False: the service is off and was not contacted to answer this. */
  enabled: boolean;
  connected: boolean;
  liveCount: number;
  sessions: Array<{ terminalId: string; pid: number; cwd: string; startedAt: number; alive: boolean; provider?: string }>;
  /** A service from another version still runs, and its workers can't be reached from this one. */
  incompatible?: { pid: number; protocolVersion: number; liveCount: number } | null;
}
