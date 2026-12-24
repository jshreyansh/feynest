import type { WorkerDaemonStatus } from "../../shared/worker-daemon";

/**
 * Whether workers run in the detached background service. Off unless asked for.
 *
 * Release builds turn Electron's `runAsNode` fuse off, so the service can't be
 * started with the app's own binary there: each try would open a second copy of
 * the app and wait for a service that never comes. Until a signed helper ships,
 * nothing may try to start it, or connect to it, without this opt-in.
 */
export const WORKER_DAEMON_ENV = "FEYNEST_WORKER_DAEMON";

export function workerDaemonEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[WORKER_DAEMON_ENV] === "1";
}

export const WORKER_DAEMON_OFF: WorkerDaemonStatus = Object.freeze({
  enabled: false,
  connected: false,
  liveCount: 0,
  sessions: [],
  incompatible: null,
}) as WorkerDaemonStatus;

interface StatusSource {
  isConnected(): boolean;
  listSessions(): Promise<Array<{ terminalId: string; pid: number; cwd: string; startedAt: number; alive: boolean; provider?: string }>>;
  incompatibleDaemon(): Promise<{ pid: number; protocolVersion: number; liveCount: number } | null>;
}

/** With no client (the service is off) this answers at once and touches nothing. */
export async function readWorkerDaemonStatus(client: StatusSource | null): Promise<WorkerDaemonStatus> {
  if (!client) return { ...WORKER_DAEMON_OFF, sessions: [] };
  const listed = await client.listSessions().catch(() => []);
  const sessions = listed.map(({ terminalId, pid, cwd, startedAt, alive, provider }) => ({
    terminalId, pid, cwd, startedAt, alive, ...(provider ? { provider } : {}),
  }));
  return {
    enabled: true,
    connected: client.isConnected(),
    liveCount: sessions.filter((s) => s.alive).length,
    sessions,
    incompatible: await client.incompatibleDaemon().catch(() => null),
  };
}
