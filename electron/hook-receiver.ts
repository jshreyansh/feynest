import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const isDev = !!process.env.VITE_DEV_SERVER_URL;

export interface HookEvent {
  terminal_id: string;
  session_id?: string;
  hook_event_name: string;
  cwd?: string;
  [key: string]: unknown;
}

export interface HookHealth {
  socketPath: string | null;
  lastEventAt: string | null;
  eventsReceived: number;
  parseErrors: number;
}

export function getHookSocketPath(
  platform: NodeJS.Platform = process.platform,
  pid: number = process.pid,
  tmpDir: string = os.tmpdir(),
): string {
  if (platform === "win32") {
    return `\\\\.\\pipe\\feynest-${pid}`;
  }
  return `${tmpDir}/feynest-${pid}.sock`;
}

/** Whether an app is listening on this socket now. */
function socketInUse(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createConnection(socketPath);
    const done = (inUse: boolean) => {
      clearTimeout(timer);
      probe.destroy();
      resolve(inUse);
    };
    const timer = setTimeout(() => done(true), 1_000);
    probe.once("connect", () => done(true));
    probe.once("error", () => done(false));
  });
}

export class HookReceiver {
  private server: net.Server | null = null;
  private socketPath: string | null = null;
  private socketInode: number | null = null;
  private readonly onEvent: (event: HookEvent) => void;
  private cleanupRegistered = false;
  private eventsReceived = 0;
  private parseErrors = 0;
  private lastEventAt: string | null = null;

  constructor(onEvent: (event: HookEvent) => void) {
    this.onEvent = onEvent;
  }

  getHealth(): HookHealth {
    return {
      socketPath: this.socketPath,
      lastEventAt: this.lastEventAt,
      eventsReceived: this.eventsReceived,
      parseErrors: this.parseErrors,
    };
  }

  /**
   * `stablePath`: a path that's the same at every launch, for workers that
   * outlive the app and keep reporting to it. If another running app already
   * listens there, this one uses a path of its own instead.
   */
  async start(stablePath?: string): Promise<string> {
    const useStable = stablePath !== undefined && process.platform !== "win32" && !(await socketInUse(stablePath));
    const socketPath = useStable ? stablePath : getHookSocketPath();
    if (useStable) fs.mkdirSync(path.dirname(stablePath), { recursive: true, mode: 0o700 });

    if (process.platform !== "win32") {
      try {
        fs.unlinkSync(socketPath);
      } catch {
        // No stale socket — fine
      }
    }

    this.server = net.createServer((connection) => {
      const chunks: Buffer[] = [];

      connection.on("data", (chunk) => {
        chunks.push(chunk);
      });

      connection.on("end", () => {
        // Another copy of the app looking whether this one listens (socketInUse).
        if (chunks.length === 0) return;
        try {
          const raw = Buffer.concat(chunks).toString("utf-8");
          const parsed = JSON.parse(raw);

          if (!parsed || typeof parsed !== "object") {
            console.warn("[HookReceiver] Received non-object JSON, skipping");
            this.parseErrors++;
            return;
          }

          if (!parsed.terminal_id) {
            console.warn("[HookReceiver] Event missing terminal_id, skipping");
            this.parseErrors++;
            return;
          }

          if (!parsed.hook_event_name) {
            console.warn("[HookReceiver] Event missing hook_event_name, skipping");
            this.parseErrors++;
            return;
          }

          this.eventsReceived++;
          this.lastEventAt = new Date().toISOString();

          if (isDev) console.log(
            `[HookReceiver] ${parsed.hook_event_name} terminal=${parsed.terminal_id}` +
            (parsed.tool_name ? ` tool=${parsed.tool_name}` : "") +
            (parsed.session_id ? ` session=${parsed.session_id}` : "") +
            (parsed.agent_id ? ` agent=${parsed.agent_id}` : "") +
            (parsed.error ? ` error=${parsed.error}` : ""),
          );
          this.onEvent(parsed as HookEvent);
        } catch (err) {
          this.parseErrors++;
          console.warn("[HookReceiver] Failed to parse hook event:", err);
        }
      });

      connection.on("error", () => {
        // Connection-level errors are non-fatal
      });
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        this.server?.off("error", onError);
        console.error("[HookReceiver] Server error:", err);
        reject(err);
      };

      this.server!.once("error", onError);
      // Owner-only from the moment it exists.
      const previousUmask = process.umask(0o077);
      try {
        this.server!.listen(socketPath, () => {
          this.server?.off("error", onError);
          resolve();
        });
      } finally {
        process.umask(previousUmask);
      }
    });
    this.socketPath = socketPath;
    if (process.platform !== "win32") {
      fs.chmodSync(socketPath, 0o600);
      this.socketInode = fs.statSync(socketPath).ino;
    }

    if (!this.cleanupRegistered) {
      this.cleanupRegistered = true;
      const cleanup = () => this.removeSocket();
      process.on("exit", cleanup);
      process.on("SIGINT", () => { cleanup(); process.exit(0); });
      process.on("SIGTERM", () => { cleanup(); process.exit(0); });
    }

    return socketPath;
  }

  stop(): void {
    this.server?.close();
    this.server = null;
    this.removeSocket();
  }

  getSocketPath(): string | null {
    return this.socketPath;
  }

  private removeSocket(): void {
    if (!this.socketPath) return;
    if (process.platform === "win32") return;
    try {
      // Only its own: with a path that's the same at every launch, an app
      // started meanwhile may be listening there now.
      if (fs.statSync(this.socketPath).ino === this.socketInode) fs.unlinkSync(this.socketPath);
    } catch {
      // Already removed or doesn't exist
    }
  }
}
