import type { MobileWire } from "../../../../shared/mobile-protocol";
import type { PhoneKeys } from "./keys";

// The phone's side of shared/relay-protocol.ts, as the Swift app's Relay.swift
// did it. The phone holds one WebSocket to its Mac's room. The first frame is
// a hello signed with the phone's relay key; the first time it also carries
// the one-time invite from the QR code. After that the relay only carries
// sealed boxes, holds a short queue while the Mac is away, and wakes the
// phone with an Apple push.

export const RELAY_VERSION = 1;
export const CLOSE = { replaced: 4001, badHello: 4002, notPaired: 4003, removed: 4004 } as const;

/** The part of a WebSocket the relay client uses, so tests can bring their own. */
export interface Socket {
  send(text: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type RelayState =
  | { kind: "connecting" }
  | { kind: "live" }
  /** The room turned this phone away for good. Reconnecting won't help. */
  | { kind: "refused"; why: string }
  | { kind: "stopped" };

export interface RelayOptions {
  relayUrl: string;
  roomId: string;
  invite?: string | null;
  keys: PhoneKeys;
  deviceName: string;
  onWire(wire: MobileWire): void;
  onState(state: RelayState): void;
  onMacOnline(online: boolean, lastSeenAt?: number): void;
  /** Defaults to the platform WebSocket. */
  connect?: (url: string) => Socket;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export function helloSigningString(roomId: string, role: string, ts: number): string {
  return ["feynest-relay-hello-v1", roomId, role, String(ts)].join("\n");
}

export function connectUrl(relayUrl: string, roomId: string): string | null {
  const base = relayUrl.replace(/\/+$/, "");
  if (!base.startsWith("https://") || !/^[A-Za-z0-9_-]{43}$/.test(roomId)) return null;
  return `wss://${base.slice("https://".length)}/v1/rooms/${roomId}/connect`;
}

export class Relay {
  private readonly url: string;
  private invite: string | null;
  private socket: Socket | null = null;
  private generation = 0;
  private welcomed = false;
  private running = false;
  private outbox: string[] = [];
  private backoff = 1;
  private pinger: unknown = null;
  private retry: unknown = null;
  private pushToken: { token: string; sandbox: boolean } | null = null;
  private readonly connectSocket: (url: string) => Socket;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;
  private readonly now: () => number;

  constructor(private readonly o: RelayOptions) {
    const url = connectUrl(o.relayUrl, o.roomId);
    if (!url) throw new Error("bad_relay");
    this.url = url;
    this.invite = o.invite ?? null;
    this.connectSocket = o.connect ?? ((u) => new WebSocket(u) as unknown as Socket);
    this.setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    this.now = o.now ?? Date.now;
  }

  get isLive(): boolean {
    return this.welcomed;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.open();
  }

  stop(): void {
    this.halt();
    this.o.onState({ kind: "stopped" });
  }

  /** Try now instead of waiting out the backoff: the app came back to the front. */
  nudge(): void {
    if (!this.running || this.socket) return;
    if (this.retry) this.clearTimer(this.retry);
    this.retry = null;
    this.backoff = 1;
    this.open();
  }

  /** A message for the Mac. Held until the room lets the phone in. */
  send(wire: MobileWire): void {
    const frame = JSON.stringify({ t: "send", to: "mac", wire });
    if (this.welcomed) this.transmit(frame);
    else if (this.outbox.length < 200) this.outbox.push(frame);
  }

  /** Where Apple push reaches this phone. Sent now if connected, and on every reconnect. */
  setPushToken(token: string | null, sandbox: boolean): void {
    this.pushToken = token === null ? null : { token, sandbox };
    if (this.welcomed) {
      this.transmit(JSON.stringify({ t: "apns", token, sandbox }));
    }
  }

  /** Clean two-sided disconnect: tell the relay to remove this phone from the room, then close. */
  leave(): void {
    if (this.welcomed) {
      this.transmit(JSON.stringify({ t: "apns", token: null, sandbox: this.pushToken?.sandbox ?? false }));
      this.transmit(JSON.stringify({ t: "leave" }));
    }
    this.stop();
  }

  private open(): void {
    if (!this.running) return;
    const gen = ++this.generation;
    this.welcomed = false;
    let socket: Socket;
    try {
      socket = this.connectSocket(this.url);
    } catch {
      this.dropped(0, gen);
      return;
    }
    this.socket = socket;
    this.o.onState({ kind: "connecting" });
    socket.onopen = () => {
      if (gen !== this.generation) return;
      let hello: string;
      try {
        hello = this.hello();
      } catch {
        this.refuse("This phone's relay key couldn't sign in.");
        return;
      }
      socket.send(hello);
    };
    socket.onmessage = (ev) => {
      if (gen !== this.generation) return;
      if (typeof ev.data === "string") this.handle(ev.data);
    };
    socket.onclose = (ev) => {
      if (gen !== this.generation) return;
      this.dropped(ev.code, gen);
    };
    socket.onerror = () => {
      // onclose follows and does the retry.
    };
  }

  private hello(): string {
    const ts = this.now();
    const sig = this.o.keys.relaySign(helloSigningString(this.o.roomId, "device", ts));
    return JSON.stringify({
      t: "hello",
      v: RELAY_VERSION,
      role: "device",
      key: this.o.keys.relayPublicKey(),
      ts,
      sig,
      name: this.o.deviceName.slice(0, 64),
      kind: "phone",
      ...(this.invite ? { invite: this.invite } : {}),
    });
  }

  private handle(text: string): void {
    if (text === "pong") return;
    let frame: Record<string, unknown>;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== "object") return;
      frame = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    switch (frame.t) {
      case "welcome": {
        this.welcomed = true;
        this.backoff = 1;
        this.invite = null; // used up: from now on the room knows this phone
        // First: they were numbered first, and the Mac drops a number lower than one it has seen.
        const waiting = this.outbox;
        this.outbox = [];
        for (const f of waiting) this.transmit(f);
        this.o.onState({ kind: "live" });
        const macOnline = frame.macOnline === true;
        const macSeenAt = typeof frame.macSeenAt === "number" ? frame.macSeenAt : undefined;
        this.o.onMacOnline(macOnline, macSeenAt);
        this.sendPushToken();
        this.startPinging();
        return;
      }
      case "recv":
        if (frame.wire && typeof frame.wire === "object") this.o.onWire(frame.wire as MobileWire);
        return;
      case "presence":
        if (frame.id === "mac") {
          const at = typeof frame.at === "number" ? frame.at : undefined;
          this.o.onMacOnline(frame.online === true, at);
        }
        return;
      case "removed":
        this.refuse("Your Mac removed this phone. Pair again from Feynest's Settings > Phone.");
        return;
      case "error":
        if (frame.code === "not_paired" || frame.code === "unknown_device") this.refuse(this.notPairedWords());
        return;
    }
  }

  private notPairedWords(): string {
    return this.invite === null
      ? "Your Mac doesn't know this phone any more. Pair again from Feynest's Settings > Phone."
      : "That pairing code was already used or has expired. Make a new one on your Mac.";
  }

  private halt(): void {
    this.running = false;
    this.generation += 1;
    if (this.retry) this.clearTimer(this.retry);
    if (this.pinger) this.clearTimer(this.pinger);
    this.retry = this.pinger = null;
    const socket = this.socket;
    this.socket = null;
    this.welcomed = false;
    try {
      socket?.close();
    } catch {
      // already closed
    }
  }

  private refuse(why: string): void {
    this.halt();
    this.o.onState({ kind: "refused", why });
  }

  private dropped(code: number, gen: number): void {
    if (gen !== this.generation) return;
    if (this.pinger) this.clearTimer(this.pinger);
    this.pinger = null;
    this.welcomed = false;
    this.socket = null;
    if (!this.running) return;
    if (code === CLOSE.notPaired || code === CLOSE.removed) {
      this.refuse(this.notPairedWords());
      return;
    }
    this.o.onState({ kind: "connecting" });
    // A clock far off makes the hello stale; give it longer before trying again.
    const wait = code === CLOSE.badHello ? 60 : this.backoff;
    this.backoff = Math.min(this.backoff * 2, 30);
    if (this.retry) this.clearTimer(this.retry);
    this.retry = this.setTimer(() => {
      this.retry = null;
      this.open();
    }, wait * 1000);
  }

  private startPinging(): void {
    if (this.pinger) this.clearTimer(this.pinger);
    const gen = this.generation;
    const tick = () => {
      if (gen !== this.generation || !this.welcomed) return;
      this.transmit("ping");
      this.pinger = this.setTimer(tick, 25_000);
    };
    this.pinger = this.setTimer(tick, 25_000);
  }

  private sendPushToken(): void {
    if (!this.pushToken) return;
    this.transmit(JSON.stringify({ t: "apns", token: this.pushToken.token, sandbox: this.pushToken.sandbox }));
  }

  private transmit(text: string): void {
    try {
      this.socket?.send(text);
    } catch {
      // the close handler retries
    }
  }
}
