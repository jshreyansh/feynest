import {
  approvalChallenge,
  MOBILE_LIMITS,
  MOBILE_PROTOCOL_VERSION,
  pairingReplyTranscript,
  pairingTranscript,
  type MobileActivity,
  type MobileApprovalAsk,
  type MobileAsk,
  type MobileAttachmentIn,
  type MobileChatMessage,
  type MobileCommand,
  type MobileEvent,
  type MobileManager,
  type MobileQuestionAsk,
  type MobileWire,
  type PairInvite,
  type Via,
} from "../../../../shared/mobile-protocol";
import type { ChatMessage } from "../../../../shared/chat-transcript";
import type { PhoneKeys } from "./keys";
import { normaliseCode } from "./pairLink";
import { Relay, type RelayState, type Socket } from "./relay";
import { pairingWords, refusalWords } from "./words";

/**
 * Everything the phone knows about its Mac, and the only way to talk to it.
 * The TypeScript side of what MacLink.swift did, plus the whole thread
 * (tool steps, plans, pictures) the Mac now sends. A plain store: React
 * reads it with useSyncExternalStore, tests drive it against the real
 * MobileBridge.
 */

export interface PairedMac {
  macId: string;
  macName: string;
  macAgreeKey: string;
  roomId: string;
  relayUrl: string;
}

export type Connection = { kind: "idle" } | { kind: "connecting" } | { kind: "live" } | { kind: "failed"; why: string };

/** A picture going out with a message, already shrunk and encoded. */
export interface OutPicture {
  /** Where the phone can show it from (a file:// uri). */
  uri: string;
  width: number;
  height: number;
  attachment: MobileAttachmentIn;
}

/** A message the person sent that the Mac hasn't put in the thread yet. */
export interface PendingSend {
  localId: string;
  text: string;
  at: string;
  pictures: Array<{ uri: string; width: number; height: number }>;
  /** sending: on its way. waiting: holding until the Mac is online (pictures don't queue on the relay). failed: the Mac said no. */
  state: "sending" | "waiting" | "failed";
  error?: string;
}

export interface ChatView {
  messages: readonly ChatMessage[];
  running: boolean;
  asks: readonly MobileAsk[];
  activity: MobileActivity | null;
  pending: readonly PendingSend[];
  /** A thread has come from the Mac at least once. */
  loaded: boolean;
}

export type ImageState = { state: "loading" } | { state: "ready"; uri: string; width?: number; height?: number } | { state: "missing" };

export interface LinkState {
  paired: PairedMac | null;
  connection: Connection;
  /** Whether the Mac is on the relay now. Messages sent while it's away wait for it. */
  macOnline: boolean;
  managers: readonly MobileManager[];
  /** Every open question and permission, across managers. */
  asks: readonly MobileAsk[];
  chats: Readonly<Record<string, ChatView>>;
  /** Pictures by `${terminalId}|${ref}`. */
  images: Readonly<Record<string, ImageState>>;
  /** A short line for the person when something went wrong, cleared once seen. */
  notice: string | null;
}

export interface MacLinkDeps {
  keys: PhoneKeys;
  deviceName: string;
  /** Apple's test push service (development builds) or the real one. */
  pushSandbox: boolean;
  connect?: (url: string) => Socket;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  newId?: () => string;
}

const EMPTY_CHAT: ChatView = { messages: [], running: false, asks: [], activity: null, pending: [], loaded: false };

/** Frames bigger than this aren't queued by the relay while the Mac is away, so they wait on the phone. */
const RELAY_QUEUE_LIMIT = 60_000;
const PAIR_TIMEOUT_MS = 20_000;
const VOICE_TIMEOUT_MS = 15_000;
const IMAGE_CACHE = 40;

export class MacLink {
  private state: LinkState;
  private readonly listeners = new Set<() => void>();
  private relay: Relay | null = null;
  private pushToken: { token: string; sandbox: boolean } | null = null;
  private pairing: { resolve(w: Extract<MobileWire, { kind: "pair_result" }>): void; reject(e: Error): void } | null = null;
  private readonly voiceWaiters = new Map<string, { resolve(v: { readBack: string; token: string }): void; reject(e: Error): void }>();
  /** Sends awaiting the Mac's `result`, by seq. */
  private readonly sendsBySeq = new Map<number, { terminalId: string; localId: string }>();
  /** Sends held until the Mac is online, in order. */
  private held: Array<{ terminalId: string; localId: string; cmd: MobileCommand }> = [];
  /** Which chats have had a `thread` event: their old `chat`/`delta` events are ignored. */
  private readonly threaded = new Set<string>();
  /** Legacy streaming text for a Mac that doesn't send threads. */
  private readonly legacyStream = new Map<string, string>();
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;
  private readonly newId: () => string;
  private sessionOpen = false;

  constructor(private readonly deps: MacLinkDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    let n = 0;
    this.newId = deps.newId ?? (() => `local-${this.now().toString(36)}-${(n++).toString(36)}`);
    let paired: PairedMac | null = null;
    try {
      const json = deps.keys.pairedMac();
      if (json) paired = JSON.parse(json) as PairedMac;
    } catch {
      paired = null;
    }
    this.state = { paired, connection: { kind: "idle" }, macOnline: false, managers: [], asks: [], chats: {}, images: {}, notice: null };
  }

  // ── Store ────────────────────────────────────────────────────

  getState = (): LinkState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(patch: Partial<LinkState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  private patchChat(terminalId: string, fn: (c: ChatView) => ChatView): void {
    const chat = fn(this.state.chats[terminalId] ?? EMPTY_CHAT);
    this.set({ chats: { ...this.state.chats, [terminalId]: chat } });
  }

  chat(terminalId: string): ChatView {
    return this.state.chats[terminalId] ?? EMPTY_CHAT;
  }

  /** A short line for the person, from the screens (a photo too big, a permission off). */
  showNotice(words: string): void {
    this.notify(words);
  }

  clearNotice(): void {
    if (this.state.notice) this.set({ notice: null });
  }

  private notify(words: string): void {
    this.set({ notice: words });
  }

  // ── Relay ────────────────────────────────────────────────────

  private openRelay(relayUrl: string, roomId: string, invite: string | null): Relay {
    const relay = new Relay({
      relayUrl,
      roomId,
      invite,
      keys: this.deps.keys,
      deviceName: this.deps.deviceName,
      onWire: (w) => this.receive(w),
      onState: (s) => this.relayChanged(relay, s),
      onMacOnline: (online) => this.macOnlineChanged(online),
      connect: this.deps.connect,
      now: this.deps.now,
      setTimer: this.deps.setTimer,
      clearTimer: this.deps.clearTimer,
    });
    if (this.pushToken) relay.setPushToken(this.pushToken.token, this.pushToken.sandbox);
    relay.start();
    return relay;
  }

  private relayChanged(relay: Relay, s: RelayState): void {
    if (relay !== this.relay) return;
    const paired = this.state.paired;
    switch (s.kind) {
      case "connecting":
        // Until the room lets the phone back in, nobody knows if the Mac is there.
        if (paired) this.set({ connection: { kind: "connecting" }, macOnline: false });
        return;
      case "live":
        if (paired) this.set({ connection: { kind: "live" } });
        return;
      case "stopped":
        if (paired) this.set({ connection: { kind: "idle" }, macOnline: false });
        return;
      case "refused":
        if (this.pairing) this.failPairing(new Error(s.why));
        else this.set({ connection: { kind: "failed", why: s.why }, macOnline: false });
        return;
    }
  }

  private macOnlineChanged(online: boolean): void {
    this.set({ macOnline: online });
    if (online) this.flushHeld();
  }

  /** Where Apple push reaches this phone; the relay keeps it so the Mac can wake the phone. */
  setPushToken(token: string, sandbox = this.deps.pushSandbox): void {
    this.pushToken = { token, sandbox };
    this.relay?.setPushToken(token, sandbox);
  }

  // ── Pairing ──────────────────────────────────────────────────

  /** Pairs with the Mac whose QR code was scanned in Feynest's Settings > Phone. */
  async pair(mac: PairInvite): Promise<void> {
    const code = normaliseCode(mac.code);
    if (code.length !== 9) throw new Error("That QR code isn't a Feynest pairing code. Make a new one on your Mac.");
    // A new pairing replaces the old one.
    this.stopRelay();
    if (this.state.paired) this.deps.keys.closeSession(this.state.paired.macId);
    this.sessionOpen = false;

    const relay = this.openRelay(mac.relayUrl, mac.roomId, mac.invite);
    this.relay = relay;
    const { keys } = this.deps;
    const deviceId = keys.deviceId();
    const agreeKey = keys.agreePublicKey();
    const faceIdKey = keys.faceIdPublicKey();
    const proof = keys.hmac(code, pairingTranscript({ macId: mac.macId, deviceId, agreeKey, faceIdKey }));

    let reply: Extract<MobileWire, { kind: "pair_result" }>;
    try {
      reply = await new Promise((resolve, reject) => {
        const timer = this.setTimer(
          () => this.failPairing(new Error("Your Mac didn't answer. Check that Feynest is open, Phone access is on, and the code is still showing.")),
          PAIR_TIMEOUT_MS,
        );
        const done = <T,>(f: (v: T) => void) => (v: T) => {
          this.clearTimer(timer);
          f(v);
        };
        this.pairing = { resolve: done(resolve), reject: done(reject) };
        relay.send({ kind: "pair_request", deviceId, deviceName: this.deps.deviceName.slice(0, 64), agreeKey, faceIdKey, proof });
      });
    } catch (e) {
      this.stopRelay();
      throw e;
    }
    if (!reply.ok) {
      this.stopRelay();
      throw new Error(pairingWords(reply.reason));
    }
    const expected = keys.hmac(code, pairingReplyTranscript({ macId: mac.macId, deviceId, macAgreeKey: reply.macAgreeKey }));
    if (expected !== reply.proof) {
      this.stopRelay();
      throw new Error("That reply didn't come from the Mac showing this code, so I didn't pair.");
    }
    const paired: PairedMac = { macId: mac.macId, macName: mac.macName, macAgreeKey: reply.macAgreeKey, roomId: mac.roomId, relayUrl: mac.relayUrl };
    if (!keys.openSession(paired.macId, paired.macAgreeKey)) {
      this.stopRelay();
      throw new Error("Your Mac's key didn't check out, so I didn't pair.");
    }
    this.sessionOpen = true;
    keys.setPairedMac(JSON.stringify(paired));
    keys.resetSeq(paired.macId);
    this.threaded.clear();
    this.set({ paired, connection: { kind: "live" }, managers: [], asks: [], chats: {}, images: {} });
    this.greet();
  }

  private failPairing(e: Error): void {
    const p = this.pairing;
    this.pairing = null;
    p?.reject(e);
  }

  async unpair(): Promise<void> {
    this.stopRelay();
    if (this.state.paired) this.deps.keys.closeSession(this.state.paired.macId);
    this.sessionOpen = false;
    this.deps.keys.clearPairedMac();
    this.held = [];
    this.sendsBySeq.clear();
    this.threaded.clear();
    this.set({ paired: null, connection: { kind: "idle" }, macOnline: false, managers: [], asks: [], chats: {}, images: {} });
  }

  // ── Connecting ───────────────────────────────────────────────

  connect(): void {
    const paired = this.state.paired;
    if (!paired) return;
    if (this.relay) {
      // Already trying: try again now rather than after the wait.
      this.relay.nudge();
      return;
    }
    if (!this.sessionOpen) {
      if (!this.deps.keys.openSession(paired.macId, paired.macAgreeKey)) {
        this.set({ connection: { kind: "failed", why: "This phone's key for your Mac is gone. Pair again from Feynest's Settings > Phone." } });
        return;
      }
      this.sessionOpen = true;
    }
    try {
      this.relay = this.openRelay(paired.relayUrl, paired.roomId, null);
    } catch {
      this.set({ connection: { kind: "failed", why: "Can't reach your Mac right now." } });
      return;
    }
    // Held until the room lets the phone in, then sent.
    this.greet();
  }

  disconnect(): void {
    this.stopRelay();
    if (this.state.paired) this.set({ connection: { kind: "idle" }, macOnline: false });
  }

  private stopRelay(): void {
    const relay = this.relay;
    this.relay = null;
    relay?.stop();
  }

  private greet(): void {
    this.send({ type: "hello" });
    this.send({ type: "list_managers" });
    this.send({ type: "list_asks" });
  }

  // ── Commands ─────────────────────────────────────────────────

  refresh(): void {
    if (!this.relay) this.connect();
    this.send({ type: "list_managers" });
    this.send({ type: "list_asks" });
  }

  openChat(terminalId: string): void {
    this.send({ type: "open_chat", terminalId });
  }

  /**
   * Sends a message, with any pictures. It shows in the chat at once and
   * stays there, marked, until the Mac puts it in the thread or says no.
   */
  say(terminalId: string, text: string, via: Via, pictures: readonly OutPicture[] = []): boolean {
    const words = text.trim();
    if (!words && pictures.length === 0) return false;
    if (words.length > MOBILE_LIMITS.maxTextChars) {
      this.notify(refusalWords("too_long"));
      return false;
    }
    const localId = this.newId();
    const attachments = pictures.slice(0, MOBILE_LIMITS.attachmentsPerMessage).map((p) => p.attachment);
    const cmd: MobileCommand = { type: "send", terminalId, text: words, via, ...(attachments.length ? { attachments } : {}) };
    const size = attachments.reduce((n, a) => n + a.data.length, 0);
    const holds = size > RELAY_QUEUE_LIMIT && !this.state.macOnline;
    const pending: PendingSend = {
      localId,
      text: words,
      at: new Date(this.now()).toISOString(),
      pictures: pictures.map((p) => ({ uri: p.uri, width: p.width, height: p.height })),
      state: holds ? "waiting" : "sending",
    };
    this.patchChat(terminalId, (c) => ({ ...c, running: true, pending: [...c.pending, pending] }));
    if (holds) this.held.push({ terminalId, localId, cmd });
    else this.sendTracked(terminalId, localId, cmd);
    return true;
  }

  /** Sends again a message the Mac said no to. */
  retry(terminalId: string, localId: string): void {
    const p = this.chat(terminalId).pending.find((x) => x.localId === localId);
    if (!p || p.state !== "failed") return;
    this.patchChat(terminalId, (c) => ({ ...c, pending: c.pending.filter((x) => x.localId !== localId) }));
    // Pictures aren't kept after a failure; the words go again.
    if (p.text) this.say(terminalId, p.text, "typed");
  }

  discard(terminalId: string, localId: string): void {
    this.patchChat(terminalId, (c) => ({ ...c, pending: c.pending.filter((x) => x.localId !== localId) }));
  }

  private sendTracked(terminalId: string, localId: string, cmd: MobileCommand): void {
    const seq = this.send(cmd);
    if (seq === null) {
      this.markFailed(terminalId, localId, "Your Mac isn't connected.");
      return;
    }
    this.sendsBySeq.set(seq, { terminalId, localId });
  }

  private flushHeld(): void {
    const held = this.held;
    this.held = [];
    for (const h of held) {
      this.patchChat(h.terminalId, (c) => ({ ...c, pending: c.pending.map((p) => (p.localId === h.localId ? { ...p, state: "sending" } : p)) }));
      this.sendTracked(h.terminalId, h.localId, h.cmd);
    }
  }

  private markFailed(terminalId: string, localId: string, error: string): void {
    this.patchChat(terminalId, (c) => ({
      ...c,
      pending: c.pending.map((p) => (p.localId === localId ? { ...p, state: "failed", error } : p)),
      running: c.loaded ? c.running : false,
    }));
  }

  stop(terminalId: string): void {
    this.send({ type: "interrupt", terminalId });
  }

  deny(ask: MobileApprovalAsk, via: Via): void {
    this.send({ type: "answer_approval", terminalId: ask.terminalId, requestId: ask.requestId, decision: "deny", via });
  }

  /** Allow once with a tap. A risky one also needs Face ID, and the Mac checks the signature. */
  async allowByTap(ask: MobileApprovalAsk): Promise<void> {
    const paired = this.state.paired;
    if (!paired) return;
    if (ask.risk !== null || !ask.allowVia.includes("tap")) {
      const seq = this.deps.keys.nextSeq(paired.macId);
      const challenge = approvalChallenge({ macId: paired.macId, deviceId: this.deps.keys.deviceId(), terminalId: ask.terminalId, requestId: ask.requestId, seq });
      let faceIdSignature: string;
      try {
        faceIdSignature = await this.deps.keys.signWithFaceId(challenge, `Allow once: ${ask.readBack}`);
      } catch {
        this.notify("Face ID didn't go through, so nothing was allowed.");
        return;
      }
      this.send({ type: "answer_approval", terminalId: ask.terminalId, requestId: ask.requestId, decision: "allow_once", via: "tap", faceIdSignature }, seq);
      return;
    }
    this.send({ type: "answer_approval", terminalId: ask.terminalId, requestId: ask.requestId, decision: "allow_once", via: "tap" });
  }

  /** Step one of a voice allow: the Mac hands back the exact words to read out and a one-time token. */
  prepareVoiceAllow(ask: MobileApprovalAsk): Promise<{ readBack: string; token: string }> {
    const key = `${ask.terminalId}:${ask.requestId}`;
    this.voiceWaiters.get(key)?.reject(new Error("replaced"));
    return new Promise((resolve, reject) => {
      const timer = this.setTimer(() => {
        if (this.voiceWaiters.get(key)) {
          this.voiceWaiters.delete(key);
          reject(new Error("Your Mac didn't answer in time."));
        }
      }, VOICE_TIMEOUT_MS);
      this.voiceWaiters.set(key, {
        resolve: (v) => (this.clearTimer(timer), resolve(v)),
        reject: (e) => (this.clearTimer(timer), reject(e)),
      });
      this.send({ type: "prepare_voice_approval", terminalId: ask.terminalId, requestId: ask.requestId });
    });
  }

  /** Step two: what the speech recogniser heard goes to the Mac, which checks for "confirm" itself. */
  allowByVoice(ask: MobileApprovalAsk, token: string, transcript: string): void {
    this.send({
      type: "answer_approval",
      terminalId: ask.terminalId,
      requestId: ask.requestId,
      decision: "allow_once",
      via: "voice",
      voiceToken: token,
      transcript: transcript.slice(0, MOBILE_LIMITS.maxTranscriptChars),
    });
  }

  answer(ask: MobileQuestionAsk, answers: Record<string, string[]> | null, via: Via): void {
    this.send({ type: "answer_question", terminalId: ask.terminalId, requestId: ask.requestId, answers, via });
  }

  /** A picture the Mac named in the thread. Fetched once; the screen shows it when it comes. */
  requestImage(terminalId: string, ref: string): void {
    const key = `${terminalId}|${ref}`;
    const have = this.state.images[key];
    if (have && have.state !== "missing") return;
    if (this.send({ type: "get_image", terminalId, ref }) === null) return;
    this.setImage(key, { state: "loading" });
  }

  private setImage(key: string, value: ImageState): void {
    const images = { ...this.state.images };
    delete images[key];
    images[key] = value;
    // Keep the newest few; the rest are fetched again if scrolled back to.
    const keys = Object.keys(images);
    for (const k of keys.slice(0, Math.max(0, keys.length - IMAGE_CACHE))) delete images[k];
    this.set({ images });
  }

  /** Seals and sends a command. The seq it went with, or null if there's no Mac to send to. */
  private send(cmd: MobileCommand, seq?: number): number | null {
    const paired = this.state.paired;
    if (!this.relay || !paired || !this.sessionOpen) {
      if (cmd.type !== "hello" && cmd.type !== "list_managers" && cmd.type !== "list_asks") this.notify("Your Mac isn't connected.");
      return null;
    }
    const n = seq ?? this.deps.keys.nextSeq(paired.macId);
    const envelope = { v: MOBILE_PROTOCOL_VERSION, seq: n, at: new Date(this.now()).toISOString(), cmd };
    try {
      const box = this.deps.keys.seal(paired.macId, JSON.stringify(envelope));
      this.relay.send({ kind: "cmd", from: this.deps.keys.deviceId(), box });
    } catch {
      this.notify("Something went wrong sending that.");
      return null;
    }
    return n;
  }

  // ── Events ───────────────────────────────────────────────────

  private receive(wire: MobileWire): void {
    const me = this.deps.keys.deviceId();
    if (wire.kind === "pair_result") {
      if (wire.deviceId === me && this.pairing) {
        const p = this.pairing;
        this.pairing = null;
        p.resolve(wire);
      }
      return;
    }
    if (wire.kind !== "evt" || wire.to !== me) return;
    const paired = this.state.paired;
    if (!paired || !this.sessionOpen) return;
    const plain = this.deps.keys.open(paired.macId, wire.box);
    if (!plain) return;
    let event: MobileEvent;
    try {
      event = JSON.parse(plain) as MobileEvent;
    } catch {
      return;
    }
    this.handle(event);
  }

  private handle(event: MobileEvent): void {
    switch (event.type) {
      case "hello": {
        const paired = this.state.paired;
        if (paired && event.macName && paired.macName !== event.macName) {
          const next = { ...paired, macName: event.macName };
          this.deps.keys.setPairedMac(JSON.stringify(next));
          this.set({ paired: next });
        }
        break;
      }
      case "managers":
        this.set({ managers: event.managers });
        break;
      case "thread":
        this.threaded.add(event.terminalId);
        this.patchChat(event.terminalId, (c) => settle({ ...c, messages: event.messages, running: event.running, asks: event.asks, activity: event.activity, loaded: true }));
        break;
      case "thread_live":
        this.patchChat(event.terminalId, (c) => {
          const i = c.messages.findIndex((m) => m.id === event.message.id);
          const messages = i < 0 ? [...c.messages, event.message] : c.messages.map((m, j) => (j === i ? event.message : m));
          return settle({ ...c, messages, running: event.running });
        });
        break;
      case "activity":
        this.patchChat(event.terminalId, (c) => ({ ...c, activity: event.activity }));
        break;
      case "image":
        this.setImage(`${event.terminalId}|${event.ref}`, { state: "ready", uri: `data:${event.mime};base64,${event.data}`, width: event.width, height: event.height });
        break;
      case "image_missing":
        this.setImage(`${event.terminalId}|${event.ref}`, { state: "missing" });
        break;
      // An older Mac sends only these. A newer one sends them too, alongside the thread.
      case "chat":
        if (this.threaded.has(event.terminalId)) break;
        this.patchChat(event.terminalId, (c) => settle({ ...c, messages: event.messages.map(legacyMessage), running: event.running, asks: event.asks, loaded: true }));
        if (!event.running) this.legacyStream.delete(event.terminalId);
        break;
      case "delta": {
        if (this.threaded.has(event.terminalId)) break;
        const text = (this.legacyStream.get(event.terminalId) ?? "") + event.text;
        this.legacyStream.set(event.terminalId, text);
        this.patchChat(event.terminalId, (c) => ({ ...c, running: true, messages: withLegacyLive(c.messages, text, false) }));
        break;
      }
      case "reply_done":
        if (this.threaded.has(event.terminalId)) break;
        this.legacyStream.delete(event.terminalId);
        this.patchChat(event.terminalId, (c) => ({ ...c, messages: withLegacyLive(c.messages, event.text, true) }));
        break;
      case "turn_ended":
        this.patchChat(event.terminalId, (c) => ({ ...c, running: false }));
        if (event.outcome === "error") this.notify(event.error ? `The manager stopped: ${event.error}` : "The manager stopped with an error.");
        break;
      case "ask": {
        const ask = event.ask;
        this.set({ asks: [...this.state.asks.filter((a) => !sameAsk(a, ask)), ask] });
        this.patchChat(ask.terminalId, (c) => ({ ...c, asks: [...c.asks.filter((a) => !sameAsk(a, ask)), ask] }));
        this.askArrived?.(ask);
        break;
      }
      case "ask_settled": {
        const gone = (a: MobileAsk) => a.terminalId === event.terminalId && a.requestId === event.requestId;
        this.set({ asks: this.state.asks.filter((a) => !gone(a)) });
        this.patchChat(event.terminalId, (c) => ({ ...c, asks: c.asks.filter((a) => !gone(a)) }));
        break;
      }
      case "asks": {
        const chats: Record<string, ChatView> = {};
        for (const [id, c] of Object.entries(this.state.chats)) chats[id] = { ...c, asks: event.asks.filter((a) => a.terminalId === id) };
        this.set({ asks: event.asks, chats });
        break;
      }
      case "voice_approval": {
        const key = `${event.terminalId}:${event.requestId}`;
        const w = this.voiceWaiters.get(key);
        this.voiceWaiters.delete(key);
        w?.resolve({ readBack: event.readBack, token: event.voiceToken });
        break;
      }
      case "result": {
        const sent = this.sendsBySeq.get(event.seq);
        this.sendsBySeq.delete(event.seq);
        if (event.ok) break;
        const words = refusalWords(event.refusal, event.detail);
        if (sent) this.markFailed(sent.terminalId, sent.localId, words);
        else this.notify(words);
        // A refused prepare_voice_approval leaves its waiter hanging; let it go.
        for (const [k, w] of this.voiceWaiters) {
          this.voiceWaiters.delete(k);
          w.reject(new Error(words));
        }
        break;
      }
    }
    // Keep the list's badges in step without waiting for the next refresh.
    if (event.type === "ask" || event.type === "ask_settled" || event.type === "asks" || event.type === "managers") {
      const asks = this.state.asks;
      this.set({ managers: this.state.managers.map((m) => ({ ...m, openAsks: asks.filter((a) => a.terminalId === m.terminalId).length })) });
    }
  }

  /** Voice mode hooks in here to speak a new ask. */
  askArrived: ((ask: MobileAsk) => void) | null = null;
}

function sameAsk(a: MobileAsk, b: MobileAsk): boolean {
  return a.terminalId === b.terminalId && a.requestId === b.requestId;
}

/**
 * Drops a pending message once the thread has it: a user message with the
 * same words, sent no earlier than a minute before it.
 */
function settle(c: ChatView): ChatView {
  if (c.pending.length === 0) return c;
  const users = c.messages.filter((m): m is Extract<ChatMessage, { role: "user" }> => m.role === "user");
  const used = new Set<string>();
  const pending = c.pending.filter((p) => {
    if (p.state === "failed") return true;
    const since = Date.parse(p.at) - 60_000;
    const match = users.find((u) => !used.has(u.id) && u.text.trim() === p.text && (Date.parse(u.at) || 0) >= since);
    if (!match) return true;
    used.add(match.id);
    return false;
  });
  return pending.length === c.pending.length ? c : { ...c, pending };
}

function legacyMessage(m: MobileChatMessage): ChatMessage {
  if (m.role === "user") return { role: "user", id: m.id, text: m.text, at: m.at ?? "" };
  return { role: "assistant", id: m.id, parts: [{ type: "text", key: "t", text: m.text, done: true }], done: true };
}

const LEGACY_LIVE = "legacy-live";

function withLegacyLive(messages: readonly ChatMessage[], text: string, done: boolean): ChatMessage[] {
  const rest = messages.filter((m) => m.id !== LEGACY_LIVE);
  const live: ChatMessage = { role: "assistant", id: done ? `legacy-${rest.length}` : LEGACY_LIVE, parts: [{ type: "text", key: "t", text, done }], done };
  return [...rest, live];
}
