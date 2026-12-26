/**
 * The Mac's connection to its room on the Feynest relay (relay/ in this
 * repo). One WebSocket out, a signed hello, then MobileWire messages in both
 * directions. It reconnects on its own and keeps a small outbox for the
 * moments it's offline. The relay only ever sees sealed boxes.
 */

import type { MobileWire, RelayConfig, RelayState } from "../../shared/mobile-protocol";
import {
  RELAY_CLOSE,
  RELAY_PROTOCOL_VERSION,
  relayConnectUrl,
  type PushAlert,
  type PushMeta,
  type RelayClientFrame,
  type RelayDevice,
  type RelayServerFrame,
} from "../../shared/relay-protocol";
import { inviteHash, relayIdFor, signHello, type RelayKeyPair } from "./relay-identity";

export type { RelayState };

/** Adapts Node 22+ / WHATWG global WebSocket to SocketLike without bundling CJS `ws` into ESM CLI builds. */
export function defaultConnect(url: string): SocketLike {
  const WS = globalThis.WebSocket;
  if (typeof WS !== "function") {
    throw new Error("WebSocket is not available in this Node.js runtime");
  }
  const ws = new WS(url);
  const handshakeTimer = setTimeout(() => {
    if (ws.readyState === 0) {
      try {
        ws.close();
      } catch {
        // Ignore close errors while still connecting.
      }
    }
  }, 15_000);
  handshakeTimer.unref?.();
  ws.addEventListener("open", () => clearTimeout(handshakeTimer), { once: true });
  ws.addEventListener("close", () => clearTimeout(handshakeTimer), { once: true });
  ws.addEventListener("error", () => clearTimeout(handshakeTimer), { once: true });
  const adapter: SocketLike = {
    get readyState() {
      return ws.readyState;
    },
    send(data: string) {
      ws.send(data);
    },
    close(code?: number, reason?: string) {
      clearTimeout(handshakeTimer);
      ws.close(code, reason);
    },
    on(event: string, fn: (...args: any[]) => void) {
      if (event === "open") {
        ws.addEventListener("open", () => fn());
      } else if (event === "message") {
        ws.addEventListener("message", (ev) => fn(ev.data));
      } else if (event === "close") {
        ws.addEventListener("close", (ev) => fn(ev.code));
      } else if (event === "error") {
        ws.addEventListener("error", (ev) => {
          const err = (ev as { error?: unknown }).error;
          fn(err instanceof Error ? err : new Error(typeof err === "string" ? err : "WebSocket error"));
        });
      }
      return adapter;
    },
  };
  return adapter;
}

/** The bits of a WebSocket the client uses, so tests can pass a fake. */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "open", fn: () => void): unknown;
  on(event: "message", fn: (data: unknown) => void): unknown;
  on(event: "close", fn: (code: number) => void): unknown;
  on(event: "error", fn: (err: Error) => void): unknown;
}

export interface RelayClientDeps {
  config: () => RelayConfig | null;
  key: () => RelayKeyPair;
  /** A message from a device, with the device id the relay vouches for. */
  onWire: (wire: unknown, from: string) => void;
  /** Which devices the relay knows and which are online, for Settings. */
  onDevices?: (devices: Map<string, { online: boolean; push: boolean }>) => void;
  /** Called when a phone cleanly disconnects itself (two-sided disconnect). */
  onDeviceRemoved?: (deviceId: string) => void;
  onState?: (state: RelayState) => void;
  log?: (line: string) => void;
  connect?: (url: string) => SocketLike;
  /** Timers, for tests. */
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

const OPEN = 1;
const PING_MS = 25_000;
const MAX_OUTBOX = 200;

export class RelayClient {
  private socket: SocketLike | null = null;
  private state: RelayState = "off";
  private running = false;
  private retryMs = 1_000;
  private retryTimer: unknown = null;
  private pingTimer: unknown = null;
  private outbox: RelayClientFrame[] = [];
  private devices = new Map<string, { online: boolean; push: boolean }>();

  constructor(private readonly deps: RelayClientDeps) {}

  get current(): RelayState {
    return this.state;
  }

  get roomId(): string {
    return relayIdFor(this.deps.key().publicKey);
  }

  /** Is this device connected to the room right now? */
  online(deviceId: string): boolean {
    return this.devices.get(deviceId)?.online === true;
  }

  async start(): Promise<void> {
    await this.stop();
    if (!this.deps.config()) return this.set("not_configured");
    this.running = true;
    this.open();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.clearTimers();
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState <= OPEN) socket.close(1000, "stopped");
    this.devices.clear();
    this.set("off");
  }

  /** Pass a message to the phone it's addressed to. live: drop it if the phone is away. */
  send(wire: MobileWire, opts: { live?: boolean } = {}): void {
    const to = wire.kind === "evt" ? wire.to : wire.kind === "pair_result" ? wire.deviceId : null;
    if (!to) return;
    this.frame({ t: "send", to, wire, ...(opts.live ? { queue: false } : {}) }, opts.live === true);
  }

  /** Let one new phone join with this token from the QR code. */
  invite(token: string, expiresAt: number): void {
    this.frame({ t: "invite", tokenHash: inviteHash(token), expiresAt });
  }

  removeDevice(deviceId: string): void {
    this.frame({ t: "remove_device", deviceId });
  }

  push(to: string, alert: PushAlert, meta?: PushMeta): void {
    this.frame({ t: "push", to, alert, ...(meta ?? {}) }, true);
  }

  // ── Inside ────────────────────────────────────────────────────────

  private frame(frame: RelayClientFrame, dropIfOffline = false): void {
    if (this.state === "live" && this.socket?.readyState === OPEN) {
      this.socket.send(JSON.stringify(frame));
      return;
    }
    if (dropIfOffline || !this.running) return;
    this.outbox.push(frame);
    if (this.outbox.length > MAX_OUTBOX) this.outbox.shift();
  }

  private set(state: RelayState): void {
    if (this.state === state) return;
    this.state = state;
    this.deps.onState?.(state);
  }

  private open(): void {
    const config = this.deps.config();
    if (!config) return this.set("not_configured");
    this.set("connecting");
    const roomId = this.roomId;
    let socket: SocketLike;
    try {
      socket = (this.deps.connect ?? defaultConnect)(relayConnectUrl(config.url, roomId));
    } catch (err) {
      this.deps.log?.(`[mobile] relay connect failed: ${err instanceof Error ? err.message : String(err)}`);
      return this.retry();
    }
    this.socket = socket;
    socket.on("open", () => {
      if (this.socket !== socket) return;
      const ts = Date.now();
      const key = this.deps.key();
      const hello: RelayClientFrame = { t: "hello", v: RELAY_PROTOCOL_VERSION, role: "mac", key: key.publicKey, ts, sig: signHello(key, roomId, "mac", ts) };
      socket.send(JSON.stringify(hello));
    });
    socket.on("message", (data) => {
      if (this.socket === socket) this.received(String(data));
    });
    socket.on("error", (err) => this.deps.log?.(`[mobile] relay: ${err.message}`));
    socket.on("close", (code) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.clearPing();
      for (const d of this.devices.values()) d.online = false;
      this.deps.onDevices?.(this.devices);
      if (!this.running) return this.set("off");
      if (code === RELAY_CLOSE.replaced) {
        this.deps.log?.("[mobile] relay: another Feynest on this Mac took over the connection");
        this.set("error");
        return this.retry(30_000);
      }
      if (code === RELAY_CLOSE.badHello) {
        this.deps.log?.("[mobile] relay refused this Mac's hello; is the clock right?");
        this.set("error");
        return this.retry(60_000);
      }
      this.set("connecting");
      this.retry();
    });
  }

  private received(text: string): void {
    if (text === "pong") return;
    let frame: RelayServerFrame;
    try {
      frame = JSON.parse(text) as RelayServerFrame;
    } catch {
      return;
    }
    switch (frame.t) {
      case "welcome":
        this.retryMs = 1_000;
        this.devices = new Map((frame.devices ?? []).map((d: RelayDevice) => [d.id, { online: d.online, push: d.push }]));
        this.deps.onDevices?.(this.devices);
        this.set("live");
        this.startPing();
        for (const queued of this.outbox.splice(0)) this.socket?.send(JSON.stringify(queued));
        return;
      case "recv":
        if (typeof frame.from === "string") this.deps.onWire(frame.wire, frame.from);
        return;
      case "presence":
        if (frame.id !== "mac") {
          const d = this.devices.get(frame.id) ?? { online: false, push: false };
          d.online = frame.online;
          this.devices.set(frame.id, d);
          this.deps.onDevices?.(this.devices);
        }
        return;
      case "device_added":
        this.devices.set(frame.device.id, { online: frame.device.online || this.online(frame.device.id), push: frame.device.push });
        this.deps.onDevices?.(this.devices);
        return;
      case "device_removed":
        this.devices.delete(frame.id);
        this.deps.onDevices?.(this.devices);
        this.deps.onDeviceRemoved?.(frame.id);
        return;
      case "error":
        this.deps.log?.(`[mobile] relay error: ${frame.code}${frame.detail ? ` (${frame.detail})` : ""}`);
        return;
      default:
        return;
    }
  }

  private retry(ms?: number): void {
    if (!this.running) return;
    const wait = ms ?? this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 30_000);
    this.retryTimer = (this.deps.setTimeout ?? setTimeout)(() => {
      this.retryTimer = null;
      if (this.running && !this.socket) this.open();
    }, wait);
  }

  private startPing(): void {
    this.clearPing();
    const tick = () => {
      if (this.socket?.readyState === OPEN) this.socket.send("ping");
      this.pingTimer = (this.deps.setTimeout ?? setTimeout)(tick, PING_MS);
    };
    this.pingTimer = (this.deps.setTimeout ?? setTimeout)(tick, PING_MS);
  }

  private clearPing(): void {
    if (this.pingTimer) (this.deps.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.pingTimer);
    this.pingTimer = null;
  }

  private clearTimers(): void {
    this.clearPing();
    if (this.retryTimer) (this.deps.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.retryTimer);
    this.retryTimer = null;
  }
}
