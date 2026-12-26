/**
 * This Desktop as a client of other Feynest hosts.
 *
 * Each host a phone introduced gets one connection to that host's own room on
 * the relay, as a device there: the same sealed channel, command numbers and
 * grants a phone has. The other host stays the only owner of its workdesks;
 * what it says is held in memory to show, and never written down.
 *
 * Main process only. The window sees RemoteHost snapshots and RemoteEvents
 * through the preload API, and never a key, an invite or a relay address.
 */

import {
  REMOTE_COMMANDS,
  REMOTE_EVENTS,
  cleanGrants,
  cleanHostName,
  HOST_GRANTS,
  type HostGrant,
  type RemoteCommand,
  type RemoteEvent,
  type RemoteHost,
  type RemoteHostState,
  type RemoteResult,
} from "../../shared/host-protocol";
import { MOBILE_LIMITS, MOBILE_PROTOCOL_VERSION, type MobileAsk, type MobileCommand, type MobileEvent, type MobileWire, type MobileWorkdesk } from "../../shared/mobile-protocol";
import { RELAY_CLOSE, RELAY_PROTOCOL_VERSION, relayConnectUrl, type RelayClientFrame, type RelayServerFrame } from "../../shared/relay-protocol";
import { open as openBox, seal, sharedKey } from "./device-crypto";
import type { DeviceStore, PeerHost } from "./device-store";
import { defaultConnect, type SocketLike } from "./relay-client";
import { signHello } from "./relay-identity";

const OPEN = 1;
const PING_MS = 25_000;
const RESULT_MS = 20_000;
const GREET_RETRY_MS = 1_500;
/** That host says hello again on its own rarely; this keeps a missed broadcast from lasting. */
const REFRESH_MS = 60_000;

const COMMANDS: ReadonlySet<string> = new Set(REMOTE_COMMANDS);
const EVENTS: ReadonlySet<string> = new Set(REMOTE_EVENTS);

export interface FeynestHostClientDeps {
  devices: DeviceStore;
  /** This host's name, as the other's relay room lists it. */
  name: () => string;
  /** The hosts, or what they last said, changed. */
  changed: (hosts: RemoteHost[]) => void;
  /** Something a host said about an open chat, task or artifact. */
  event: (hostId: string, event: RemoteEvent) => void;
  /** That host took this one off its list, or never let it in: forget it here too. */
  revoked: (hostId: string) => void;
  connect?: (url: string) => SocketLike;
  now?: () => number;
  log?: (line: string) => void;
}

export class FeynestHostClient {
  private links = new Map<string, HostLink>();
  private running = false;

  constructor(private readonly deps: FeynestHostClientDeps) {}

  start(): void {
    this.running = true;
    this.sync();
  }

  stop(): void {
    this.running = false;
    for (const link of this.links.values()) link.stop();
    this.links.clear();
    this.changed();
  }

  /** Connect to hosts newly introduced, and leave those taken away. */
  sync(): void {
    if (!this.running) return;
    const peers = new Map(this.deps.devices.peers().map((p) => [p.macId, p]));
    for (const [hostId, link] of this.links) {
      const peer = peers.get(hostId);
      if (peer && link.sameAs(peer)) continue;
      this.links.delete(hostId);
      // Gone for good: tell it. Introduced again: only this connection ends.
      if (peer) link.stop();
      else link.leave();
    }
    for (const peer of peers.values()) {
      if (this.links.has(peer.macId)) continue;
      const link = new HostLink(peer, this.deps, () => this.changed(), () => {
        // Only the link in use may say so: one already replaced has no say.
        if (this.links.get(peer.macId) !== link) return;
        this.links.delete(peer.macId);
        this.deps.revoked(peer.macId);
        this.changed();
      });
      this.links.set(peer.macId, link);
      link.open();
    }
    this.changed();
  }

  hosts(): RemoteHost[] {
    return [...this.links.values()].map((l) => l.snapshot()).sort((a, b) => a.name.localeCompare(b.name) || (a.hostId < b.hostId ? -1 : 1));
  }

  /** Send one command to one host, and wait for its own answer. */
  command(hostId: string, cmd: RemoteCommand): Promise<RemoteResult> {
    const link = this.links.get(hostId);
    if (!link) return Promise.resolve({ ok: false, refusal: "unknown_host" });
    if (!cmd || typeof cmd !== "object" || !COMMANDS.has(cmd.type)) return Promise.resolve({ ok: false, refusal: "malformed" });
    return link.command(cmd);
  }

  private changed(): void {
    this.deps.changed(this.hosts());
  }
}

/** One host's room, joined as a device. */
class HostLink {
  private socket: SocketLike | null = null;
  private welcomed = false;
  private stopped = false;
  private hostOnline = false;
  /** That host has answered on this connection, so it knows this one. */
  private greeted = false;
  private reached = false;
  private retryMs = 1_000;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private greetTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private waiting = new Map<number, { resolve: (r: RemoteResult) => void; timer: ReturnType<typeof setTimeout> }>();
  private lastSeq = 0;
  private readonly key: Buffer;
  private readonly me: string;
  private name: string;
  private channel: "dev" | undefined;
  private lastSeenAt: string | undefined;
  private grants: HostGrant[] = [];
  private workdesks: MobileWorkdesk[] = [];
  private asks: MobileAsk[] = [];

  constructor(
    private readonly peer: PeerHost,
    private readonly deps: FeynestHostClientDeps,
    private readonly changed: () => void,
    private readonly refused: () => void,
  ) {
    this.me = deps.devices.roomId;
    this.key = sharedKey(deps.devices.macKey, peer.agreeKey, peer.macId, this.me);
    this.name = peer.name;
    this.channel = peer.channel;
    this.lastSeenAt = peer.lastSeenAt;
  }

  /** Introduced again means a new invite or key, so a new connection. */
  sameAs(peer: PeerHost): boolean {
    return peer.roomId === this.peer.roomId && peer.agreeKey === this.peer.agreeKey && peer.relayUrl === this.peer.relayUrl && peer.introducedAt === this.peer.introducedAt;
  }

  snapshot(): RemoteHost {
    const state: RemoteHostState = !this.welcomed ? (this.reached || this.retryMs > 2_000 ? "offline" : "connecting") : !this.hostOnline ? "asleep" : this.greeted ? "online" : "connecting";
    return {
      hostId: this.peer.macId,
      name: this.name,
      ...(this.channel ? { channel: this.channel } : {}),
      state,
      ...(this.lastSeenAt ? { lastSeenAt: this.lastSeenAt } : {}),
      grants: [...this.grants],
      workdesks: this.workdesks,
      asks: this.asks,
    };
  }

  open(): void {
    if (this.stopped) return;
    let socket: SocketLike;
    try {
      socket = (this.deps.connect ?? defaultConnect)(relayConnectUrl(this.peer.relayUrl, this.peer.roomId));
    } catch (err) {
      this.deps.log?.(`[hosts] connect failed: ${err instanceof Error ? err.message : String(err)}`);
      return this.retry();
    }
    this.socket = socket;
    socket.on("open", () => {
      if (this.socket !== socket) return;
      const ts = this.now();
      const relayKey = this.deps.devices.relayKey;
      const invite = this.deps.devices.peers().find((p) => p.macId === this.peer.macId)?.invite;
      const hello: RelayClientFrame = {
        t: "hello",
        v: RELAY_PROTOCOL_VERSION,
        role: "device",
        kind: "other",
        name: this.deps.name().slice(0, 64),
        key: relayKey.publicKey,
        ts,
        sig: signHello(relayKey, this.peer.roomId, "device", ts),
        ...(invite ? { invite } : {}),
      };
      socket.send(JSON.stringify(hello));
    });
    socket.on("message", (data) => {
      if (this.socket === socket) this.received(String(data));
    });
    socket.on("error", (err) => this.deps.log?.(`[hosts] relay: ${err.message}`));
    socket.on("close", (code) => {
      if (this.socket !== socket) return;
      this.dropped();
      if (code === RELAY_CLOSE.notPaired || code === RELAY_CLOSE.removed) return this.refuse();
      this.retry(code === RELAY_CLOSE.badHello || code === RELAY_CLOSE.replaced ? 60_000 : undefined);
      this.changed();
    });
  }

  /** End the connection; that host still knows this one. */
  stop(): void {
    this.stopped = true;
    const socket = this.socket;
    this.dropped();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (socket && socket.readyState <= OPEN) socket.close(1000, "stopped");
  }

  /** Tell that host this one is gone, and leave its room. */
  leave(): void {
    if (this.welcomed && this.socket?.readyState === OPEN) {
      this.seal({ type: "unpair" });
      this.frame({ t: "leave" });
    }
    this.stop();
  }

  command(cmd: MobileCommand): Promise<RemoteResult> {
    // Never kept for later: work sent to a host that's away would arrive when nobody expects it.
    if (!this.welcomed || !this.hostOnline || !this.greeted) return Promise.resolve({ ok: false, refusal: "unreachable" });
    return new Promise((resolve) => {
      const seq = this.seal(cmd);
      if (seq === null) return resolve({ ok: false, refusal: "unreachable" });
      const timer = setTimeout(() => this.settle(seq, { ok: false, refusal: "unreachable" }), RESULT_MS);
      timer.unref?.();
      this.waiting.set(seq, { resolve, timer });
    });
  }

  // ── Inside ────────────────────────────────────────────────────────

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private settle(seq: number, result: RemoteResult): void {
    const w = this.waiting.get(seq);
    if (!w) return;
    this.waiting.delete(seq);
    clearTimeout(w.timer);
    w.resolve(result);
  }

  private frame(frame: RelayClientFrame): boolean {
    if (this.socket?.readyState !== OPEN) return false;
    this.socket.send(JSON.stringify(frame));
    return true;
  }

  private seal(cmd: MobileCommand): number | null {
    // Once removed from the store it still says goodbye, with a number above its last.
    const seq = this.deps.devices.nextOutSeq(this.peer.macId, this.now()) ?? Math.max(this.lastSeq + 1, this.now());
    this.lastSeq = seq;
    const envelope = { v: MOBILE_PROTOCOL_VERSION, seq, at: new Date(this.now()).toISOString(), cmd };
    const wire: MobileWire = { kind: "cmd", from: this.me, box: seal(this.key, JSON.stringify(envelope)) };
    // queue false: a command is for now, or not at all.
    return this.frame({ t: "send", to: "mac", wire, queue: false }) ? seq : null;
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
        this.welcomed = true;
        this.reached = true;
        this.retryMs = 1_000;
        this.deps.devices.notePeer(this.peer.macId, { joined: true });
        this.setOnline(frame.macOnline === true, frame.macSeenAt);
        this.pingTimer = setInterval(() => this.socket?.readyState === OPEN && this.socket.send("ping"), PING_MS);
        this.pingTimer.unref?.();
        this.refreshTimer = setInterval(() => this.greeted && this.hostOnline && this.seal({ type: "hello" }), REFRESH_MS);
        this.refreshTimer.unref?.();
        return;
      case "presence":
        if (frame.id === "mac") this.setOnline(frame.online, frame.at);
        return;
      case "recv":
        if (frame.from === "mac") this.wire(frame.wire as MobileWire);
        return;
      case "removed":
        return this.refuse();
      case "error":
        if (frame.code === "not_paired") return this.refuse();
        this.deps.log?.(`[hosts] relay error: ${frame.code}`);
        return;
      default:
        return;
    }
  }

  private setOnline(online: boolean, at?: number): void {
    this.hostOnline = online;
    if (!online) {
      this.greeted = false;
      if (typeof at === "number" && Number.isFinite(at)) this.lastSeenAt = new Date(at).toISOString();
      this.failWaiting();
      if (this.greetTimer) clearTimeout(this.greetTimer);
      this.greetTimer = null;
    } else this.greet();
    this.changed();
  }

  /** Until it answers: during an introduction the other host may not know this one for a moment. */
  private greet(): void {
    if (this.greetTimer) clearTimeout(this.greetTimer);
    this.greetTimer = null;
    if (this.stopped || !this.welcomed || !this.hostOnline || this.greeted) return;
    this.seal({ type: "hello" });
    this.greetTimer = setTimeout(() => this.greet(), GREET_RETRY_MS);
    this.greetTimer.unref?.();
  }

  private wire(wire: MobileWire): void {
    if (!wire || wire.kind !== "evt" || wire.to !== this.me || !wire.box) return;
    const plain = openBox(this.key, wire.box);
    if (plain === null) return;
    let event: MobileEvent;
    try {
      event = JSON.parse(plain) as MobileEvent;
    } catch {
      return;
    }
    if (event && typeof event === "object") this.handle(event);
  }

  private handle(event: MobileEvent): void {
    switch (event.type) {
      case "hello": {
        const first = !this.greeted;
        this.greeted = true;
        this.name = cleanHostName(event.macName);
        this.channel = event.channel === "dev" ? "dev" : undefined;
        this.grants = event.grants === undefined ? [...HOST_GRANTS] : cleanGrants(event.grants);
        this.lastSeenAt = new Date(this.now()).toISOString();
        // What it no longer shares isn't kept on screen.
        if (!this.grants.includes("view")) this.workdesks = [];
        if (!this.grants.includes("answer")) this.asks = [];
        else if (first) this.seal({ type: "list_asks" });
        this.deps.devices.notePeer(this.peer.macId, { name: this.name, lastSeenAt: this.lastSeenAt });
        return this.changed();
      }
      case "workdesks":
        if (!Array.isArray(event.workdesks)) return;
        this.workdesks = event.workdesks;
        return this.changed();
      case "asks":
        if (!Array.isArray(event.asks)) return;
        this.asks = event.asks;
        return this.changed();
      case "ask":
        this.asks = [...this.asks.filter((a) => a.requestId !== event.ask.requestId || a.terminalId !== event.ask.terminalId), event.ask];
        return this.changed();
      case "ask_settled":
        this.asks = this.asks.filter((a) => a.requestId !== event.requestId || a.terminalId !== event.terminalId);
        return this.changed();
      case "result":
        return this.settle(event.seq, event.ok ? { ok: true } : { ok: false, refusal: event.refusal, ...(event.detail ? { detail: String(event.detail).slice(0, MOBILE_LIMITS.detailChars) } : {}) });
      default:
        if (EVENTS.has(event.type)) this.deps.event(this.peer.macId, event as RemoteEvent);
    }
  }

  private failWaiting(): void {
    for (const seq of [...this.waiting.keys()]) this.settle(seq, { ok: false, refusal: "unreachable" });
  }

  private dropped(): void {
    this.socket = null;
    this.welcomed = false;
    this.hostOnline = false;
    this.greeted = false;
    for (const t of [this.pingTimer, this.refreshTimer]) if (t) clearInterval(t);
    this.pingTimer = this.refreshTimer = null;
    if (this.greetTimer) clearTimeout(this.greetTimer);
    this.greetTimer = null;
    this.failWaiting();
  }

  private refuse(): void {
    if (this.stopped) return;
    this.stop();
    this.refused();
  }

  private retry(ms?: number): void {
    if (this.stopped) return;
    const wait = ms ?? this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 30_000);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped && !this.socket) this.open();
    }, wait);
    this.retryTimer.unref?.();
  }
}
