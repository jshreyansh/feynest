import fs from "node:fs";
import path from "node:path";
import type { WorkerDaemonStatus } from "../../shared/worker-daemon";

/**
 * Environment override for the detached background worker service:
 *   - `FEYNEST_WORKER_DAEMON=0`: force off (never starts or contacts the daemon)
 *   - `FEYNEST_WORKER_DAEMON=1`: force on
 *   - unset: follows the persisted Settings preference (default on).
 */
export const WORKER_DAEMON_ENV = "FEYNEST_WORKER_DAEMON";

export type WorkerDaemonEnvOverride = "on" | "off" | null;

export function workerDaemonEnvOverride(
  env: Record<string, string | undefined> = process.env,
): WorkerDaemonEnvOverride {
  if (env[WORKER_DAEMON_ENV] === "0") return "off";
  if (env[WORKER_DAEMON_ENV] === "1") return "on";
  return null;
}

/** The Settings preference: on until the person turns it off. */
export function readWorkerDaemonPreference(prefPath?: string): boolean {
  if (!prefPath) return true;
  try {
    const raw = JSON.parse(fs.readFileSync(prefPath, "utf8")) as { enabled?: unknown };
    return raw?.enabled !== false;
  } catch {
    return true; // Missing or corrupt.
  }
}

/** Atomically writes the owner-only Settings preference file (`0600`). */
export function writeWorkerDaemonPreference(prefPath: string, enabled: boolean): void {
  fs.mkdirSync(path.dirname(prefPath), { recursive: true, mode: 0o700 });
  const tmp = `${prefPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ enabled }), { mode: 0o600 });
  fs.renameSync(tmp, prefPath);
}

/**
 * Resolves whether the detached worker service is enabled.
 *
 * On unless turned off in Settings or with `FEYNEST_WORKER_DAEMON=0`, and
 * always off when this build has nothing to launch it with.
 */
export function workerDaemonEnabled(
  env: Record<string, string | undefined> = process.env,
  options?: { prefPath?: string; available?: boolean },
): boolean {
  const override = workerDaemonEnvOverride(env);
  if (override === "off") return false;
  if (options?.available === false) return false;
  if (override === "on") return true;
  return readWorkerDaemonPreference(options?.prefPath);
}

export const WORKER_DAEMON_OFF: WorkerDaemonStatus = Object.freeze({
  enabled: false,
  available: false,
  envOverride: null,
  connected: false,
  liveCount: 0,
  sessions: [],
  incompatible: null,
}) as WorkerDaemonStatus;

interface StatusSource {
  isConnected(): boolean;
  listSessions(): Promise<
    Array<{
      terminalId: string;
      instanceId?: string;
      mode?: "pty" | "pipe";
      pid: number;
      cwd: string;
      startedAt: number;
      alive: boolean;
      closing?: boolean;
      provider?: string;
      lastSeq?: number;
    }>
  >;
  incompatibleDaemon(): Promise<{ pid: number; protocolVersion: number; liveCount: number } | null>;
  drainingLegacyDaemon?: () => Promise<{ pid: number; protocolVersion: number; liveCount: number } | null>;
}

export interface ReadWorkerDaemonStatusOptions {
  enabled?: boolean;
  available?: boolean;
  envOverride?: WorkerDaemonEnvOverride;
}

/**
 * Reads live background worker status. When `client` is null (service disabled
 * or unavailable), answers immediately without touching any socket or spawning
 * any process.
 */
export async function readWorkerDaemonStatus(
  client: StatusSource | null,
  options: ReadWorkerDaemonStatusOptions = {},
): Promise<WorkerDaemonStatus> {
  const available = options.available ?? client !== null;
  const envOverride = options.envOverride ?? null;
  if (!client) {
    return {
      ...WORKER_DAEMON_OFF,
      available,
      envOverride,
      sessions: [],
    };
  }
  const enabled = options.enabled ?? true;
  const listed = await client.listSessions().catch(() => []);
  const sessions = listed.map(({ terminalId, instanceId, mode, pid, cwd, startedAt, alive, closing, provider, lastSeq }) => ({
    terminalId,
    ...(instanceId ? { instanceId } : {}),
    ...(mode ? { mode } : {}),
    pid,
    cwd,
    startedAt,
    alive,
    ...(closing ? { closing } : {}),
    ...(provider ? { provider } : {}),
    ...(typeof lastSeq === "number" ? { lastSeq } : {}),
  }));
  const drainingLegacy = client.drainingLegacyDaemon
    ? await client.drainingLegacyDaemon().catch(() => null)
    : undefined;
  return {
    enabled,
    available,
    envOverride,
    connected: client.isConnected(),
    liveCount: sessions.filter((s) => s.alive && !s.closing).length,
    sessions,
    incompatible: await client.incompatibleDaemon().catch(() => null),
    ...(drainingLegacy !== undefined && drainingLegacy !== null ? { drainingLegacy } : {}),
  };
}
