/**
 * Ref-counted CDP `GuestDebuggerHub` (Featherweight Feynest Wave 1 — Track T6).
 *
 * Electron allows only ONE `webContents.debugger` attachment per guest
 * `WebContents`. Multiple main-process consumers (agent `PageDriver`, Living
 * Paper freeze/resume, and capture helpers) share a single attachment through
 * `GuestDebuggerHub` so:
 * - Concurrent consumers never crash with `Debugger is already attached`.
 * - Releasing one consumer NEVER detaches the debugger while another consumer
 *   (or a pre-existing external attachment) still needs it.
 * - Releasing the final consumer detaches cleanly if the hub attached it.
 * - `WebContents` `"destroyed"` or external `"detach"` events invalidate all
 *   outstanding leases cleanly with zero leaked listeners or calls on destroyed
 *   objects.
 */

export interface GuestDebuggerLike {
  isAttached(): boolean;
  attach(protocolVersion?: string): void;
  detach(): void;
  sendCommand<T = unknown>(
    method: string,
    commandParams?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T>;
  on(event: "detach" | "message", listener: (...args: any[]) => void): unknown;
  removeListener?(event: "detach" | "message", listener: (...args: any[]) => void): unknown;
  off?(event: "detach" | "message", listener: (...args: any[]) => void): unknown;
}

export interface DebuggableWebContents {
  readonly id: number;
  isDestroyed(): boolean;
  isDevToolsOpened?(): boolean;
  readonly debugger: GuestDebuggerLike;
  on?(event: "destroyed", listener: () => void): unknown;
  once?(event: "destroyed", listener: () => void): unknown;
  removeListener?(event: "destroyed", listener: () => void): unknown;
  off?(event: "destroyed", listener: () => void): unknown;
}

export class DebuggerHubError extends Error {
  constructor(
    message: string,
    readonly code: "destroyed" | "devtools_open" | "lease_released" | "attach_failed",
  ) {
    super(message);
    this.name = "DebuggerHubError";
  }
}

export interface AcquireDebuggerOptions {
  /** CDP protocol version passed to `debugger.attach()`. Defaults to `"1.3"`. */
  protocolVersion?: string;
  /** Refuse acquisition if DevTools is open on this `WebContents`. */
  refuseIfDevToolsOpen?: boolean;
}

export interface GuestDebuggerLease {
  readonly id: number;
  readonly webContentsId: number;
  readonly consumer: string;
  readonly active: boolean;
  sendCommand<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T>;
  release(): void;
}

interface ActiveLeaseRecord {
  id: number;
  consumer: string;
  active: boolean;
}

interface HubEntry {
  wc: DebuggableWebContents;
  /** True iff the hub itself called `debugger.attach()`; false when adopting a pre-existing attachment. */
  attachedByHub: boolean;
  leases: Map<number, ActiveLeaseRecord>;
  onDetach: () => void;
  onDestroyed: () => void;
}

function removeEventListenerSafe(
  target: { removeListener?: (ev: any, fn: any) => unknown; off?: (ev: any, fn: any) => unknown },
  event: string,
  listener: (...args: any[]) => void,
): void {
  try {
    if (typeof target.removeListener === "function") target.removeListener(event, listener);
    else if (typeof target.off === "function") target.off(event, listener);
  } catch {
    // Target already torn down.
  }
}

export class GuestDebuggerHub {
  private readonly entries = new Map<number, HubEntry>();
  private nextLeaseId = 1;

  /**
   * Acquires a ref-counted lease on `wc.debugger` for `consumer`.
   * Reuses an existing attachment when already attached.
   */
  acquire(
    wc: DebuggableWebContents,
    consumer: string,
    opts: AcquireDebuggerOptions = {},
  ): GuestDebuggerLease {
    if (!wc || wc.isDestroyed()) {
      throw new DebuggerHubError("Cannot attach debugger to a destroyed WebContents", "destroyed");
    }
    if (opts.refuseIfDevToolsOpen && wc.isDevToolsOpened?.()) {
      throw new DebuggerHubError(
        `Refusing debugger lease for "${consumer}" while DevTools is open`,
        "devtools_open",
      );
    }

    let entry = this.entries.get(wc.id);
    if (!entry) {
      const alreadyAttached = wc.debugger.isAttached();
      let attachedByHub = false;
      if (!alreadyAttached) {
        try {
          wc.debugger.attach(opts.protocolVersion ?? "1.3");
          attachedByHub = true;
        } catch (err) {
          // Handle benign race where another component attached concurrently.
          if (!wc.debugger.isAttached()) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new DebuggerHubError(
              `Failed to attach debugger for "${consumer}": ${msg}`,
              "attach_failed",
            );
          }
          attachedByHub = false;
        }
      }

      const wcId = wc.id;
      const cleanup = () => {
        const cur = this.entries.get(wcId);
        if (!cur) return;
        this.entries.delete(wcId);
        for (const rec of cur.leases.values()) rec.active = false;
        cur.leases.clear();
        removeEventListenerSafe(cur.wc.debugger, "detach", cur.onDetach);
        removeEventListenerSafe(cur.wc, "destroyed", cur.onDestroyed);
      };

      entry = {
        wc,
        attachedByHub,
        leases: new Map(),
        onDetach: cleanup,
        onDestroyed: cleanup,
      };
      this.entries.set(wcId, entry);
      wc.debugger.on("detach", entry.onDetach);
      if (typeof wc.once === "function") wc.once("destroyed", entry.onDestroyed);
      else if (typeof wc.on === "function") wc.on("destroyed", entry.onDestroyed);
    }

    const leaseId = this.nextLeaseId++;
    const record: ActiveLeaseRecord = { id: leaseId, consumer, active: true };
    entry.leases.set(leaseId, record);

    const wcId = wc.id;
    const hub = this;
    return {
      id: leaseId,
      webContentsId: wcId,
      consumer,
      get active() {
        return record.active;
      },
      sendCommand<T = unknown>(
        method: string,
        params: Record<string, unknown> = {},
        sessionId?: string,
      ): Promise<T> {
        if (!record.active) {
          return Promise.reject(
            new DebuggerHubError(`Debugger lease for "${consumer}" has been released`, "lease_released"),
          );
        }
        const cur = hub.entries.get(wcId);
        if (!cur || cur.wc.isDestroyed()) {
          record.active = false;
          return Promise.reject(
            new DebuggerHubError("WebContents was destroyed during CDP command", "destroyed"),
          );
        }
        return cur.wc.debugger.sendCommand<T>(method, params, sessionId);
      },
      release(): void {
        if (!record.active) return;
        record.active = false;
        hub.releaseLease(wcId, leaseId);
      },
    };
  }

  /** Acquires a lease, executes `fn`, and guarantees release on completion or error. */
  async withLease<T>(
    wc: DebuggableWebContents,
    consumer: string,
    fn: (lease: GuestDebuggerLease) => Promise<T>,
    opts: AcquireDebuggerOptions = {},
  ): Promise<T> {
    const lease = this.acquire(wc, consumer, opts);
    try {
      return await fn(lease);
    } finally {
      lease.release();
    }
  }

  private releaseLease(wcId: number, leaseId: number): void {
    const entry = this.entries.get(wcId);
    if (!entry) return;
    entry.leases.delete(leaseId);
    if (entry.leases.size > 0) return;

    this.entries.delete(wcId);
    removeEventListenerSafe(entry.wc.debugger, "detach", entry.onDetach);
    removeEventListenerSafe(entry.wc, "destroyed", entry.onDestroyed);

    if (entry.attachedByHub && !entry.wc.isDestroyed()) {
      try {
        if (entry.wc.debugger.isAttached()) {
          entry.wc.debugger.detach();
        }
      } catch {
        // Already detached by Chromium/Electron.
      }
    }
  }

  getRefCount(webContentsId: number): number {
    return this.entries.get(webContentsId)?.leases.size ?? 0;
  }

  getConsumers(webContentsId: number): string[] {
    const entry = this.entries.get(webContentsId);
    if (!entry) return [];
    return [...entry.leases.values()].map((r) => r.consumer);
  }

  hasLease(webContentsId: number, consumer?: string): boolean {
    const entry = this.entries.get(webContentsId);
    if (!entry) return false;
    if (consumer === undefined) return entry.leases.size > 0;
    for (const rec of entry.leases.values()) {
      if (rec.consumer === consumer) return true;
    }
    return false;
  }

  /** Force-releases all leases for one `webContentsId` or all tracked targets. */
  releaseAll(webContentsId?: number): void {
    const ids = webContentsId !== undefined ? [webContentsId] : [...this.entries.keys()];
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      for (const rec of [...entry.leases.values()]) {
        rec.active = false;
        this.releaseLease(id, rec.id);
      }
    }
  }
}

/** Default singleton hub shared by main-process consumers. */
export const guestDebuggerHub = new GuestDebuggerHub();
