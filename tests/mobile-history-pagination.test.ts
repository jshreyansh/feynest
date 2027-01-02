import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { MobileBridge, type BridgeChat, type ManagerRef, type MobileBridgeDeps } from "../electron/mobile-bridge/bridge.ts";
import { hmac as macHmac, keyFromX963, newMacKeyPair, open, seal, x963FromKey } from "../electron/mobile-bridge/device-crypto.ts";
import { DeviceStore, memoryPersistence } from "../electron/mobile-bridge/device-store.ts";
import { newRelayKey } from "../electron/mobile-bridge/relay-identity.ts";
import { MacLink, mergeThreadSnapshot, prependOlderMessages, type ChatView } from "../mobile/app/src/link/macLink.ts";
import type { PhoneKeys } from "../mobile/app/src/link/keys.ts";
import type { Socket } from "../mobile/app/src/link/relay.ts";
import type { ChatMessage, ChatTranscript } from "../shared/chat-transcript.ts";
import type { MobilePastSession, MobileThread, MobileWire, PairInvite } from "../shared/mobile-protocol.ts";

const b64url = (b: Buffer) => b.toString("base64url");

class NodeKeys implements PhoneKeys {
  readonly relay = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly agree = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly faceId = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly sessions = new Map<string, Buffer>();
  stored: string | null = null;
  seqs = new Map<string, number>();

  deviceId() {
    return b64url(crypto.createHash("sha256").update(this.relay.publicKey.export({ type: "spki", format: "der" })).digest());
  }
  relayPublicKey() {
    return b64url(this.relay.publicKey.export({ type: "spki", format: "der" }));
  }
  relaySign(message: string) {
    return b64url(crypto.sign("sha256", Buffer.from(message), { key: this.relay.privateKey, dsaEncoding: "ieee-p1363" }));
  }
  agreePublicKey() {
    return x963FromKey(this.agree.publicKey);
  }
  faceIdPublicKey() {
    return x963FromKey(this.faceId.publicKey);
  }
  async signWithFaceId(message: string) {
    return crypto.sign("sha256", Buffer.from(message), this.faceId.privateKey).toString("base64");
  }
  openSession(macId: string, macAgreeKey: string) {
    try {
      const secret = crypto.diffieHellman({ privateKey: this.agree.privateKey, publicKey: keyFromX963(macAgreeKey) });
      this.sessions.set(
        macId,
        Buffer.from(crypto.hkdfSync("sha256", secret, Buffer.from(`${macId}\n${this.deviceId()}`), Buffer.from("feynest-mobile-v1"), 32)),
      );
      return true;
    } catch {
      return false;
    }
  }
  closeSession(macId: string) {
    this.sessions.delete(macId);
  }
  seal(macId: string, plaintext: string) {
    return seal(this.sessions.get(macId)!, plaintext);
  }
  open(macId: string, box: { iv: string; ct: string }) {
    const key = this.sessions.get(macId);
    return key ? open(key, box) : null;
  }
  hmac(code: string, message: string) {
    return macHmac(code, message);
  }
  pairedMac() {
    return this.stored;
  }
  setPairedMac(json: string) {
    this.stored = json;
  }
  clearPairedMac() {
    this.stored = null;
  }
  nextSeq(macId: string) {
    const n = (this.seqs.get(macId) ?? 0) + 1;
    this.seqs.set(macId, n);
    return n;
  }
  resetSeq(macId: string) {
    this.seqs.set(macId, 0);
  }
}

const timers = {
  setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms).unref(),
  clearTimer: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() {
  for (let i = 0; i < 10; i++) await tick();
}

function makeMessages(count: number, prefix = "m"): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < count; i++) {
    const at = new Date(Date.parse("2027-01-01T10:00:00Z") + i * 1000).toISOString();
    if (i % 2 === 0) {
      out.push({ role: "user", id: `${prefix}-${i}`, text: `Prompt ${i}`, at });
    } else {
      out.push({
        role: "assistant",
        id: `${prefix}-${i}`,
        done: true,
        parts: [{ type: "text", key: `${prefix}-t-${i}`, text: `Reply ${i}`, done: true }],
      });
    }
  }
  return out;
}

function makeWorld(opts: { liveMessages: ChatMessage[]; pastList: MobilePastSession[]; pastTranscripts: Record<string, ChatMessage[]> }) {
  const transcript: ChatTranscript = {
    terminalId: "m1",
    agent: "claude",
    running: false,
    messages: opts.liveMessages,
  };
  const managers: ManagerRef[] = [
    { terminalId: "m1", workdeskId: "w1", workdeskName: "Tacit dev", name: "Manager", agent: "claude", chat: true },
  ];
  const chat: BridgeChat = {
    running: () => false,
    busy: () => false,
    transcript: () => transcript,
    historyTranscript: async () => transcript,
    send: () => true,
    interrupt: () => {},
    openAsks: () => [],
    answer: () => ({ ok: false, reason: "gone" }),
    answerQuestion: () => ({ ok: false, reason: "gone" }),
    lastReply: () => "",
    activity: () => ({ jobs: [], plan: [], tasks: [] }),
  };

  let continuedCount = 0;
  const history: NonNullable<MobileBridgeDeps["history"]> = {
    list: async (workdeskId, offset, limit) => {
      if (workdeskId !== "w1") return { entries: [], total: 0, hasMore: false };
      const slice = opts.pastList.slice(offset, offset + limit);
      return {
        entries: slice,
        total: opts.pastList.length,
        hasMore: offset + slice.length < opts.pastList.length,
      };
    },
    open: async (workdeskId, sessionKey) => {
      if (workdeskId !== "w1") return null;
      const msgs = opts.pastTranscripts[sessionKey];
      if (!msgs) return null;
      return { messages: msgs, running: false } as unknown as ChatTranscript;
    },
    continue: async (workdeskId, sessionKey) => {
      if (workdeskId !== "w1") return { ok: false, refusal: "unknown_workdesk" };
      const entry = opts.pastList.find((p) => p.sessionKey === sessionKey);
      if (!entry) return { ok: false, refusal: "unknown_thread" };
      if (!entry.canContinue) return { ok: false, refusal: "unsupported", detail: "Folder removed" };
      continuedCount += 1;
      const thread: ManagerRef = {
        terminalId: `resumed-${continuedCount}`,
        workdeskId,
        workdeskName: "Tacit dev",
        folderId: entry.folderId,
        folderName: entry.folderName,
        name: entry.title,
        agent: entry.agent === "kimi" ? "terminal" : entry.agent,
        isManager: false,
        chat: true,
        ptyRunning: true,
        ptyBusy: false,
      };
      return { ok: true, thread };
    },
  };

  const devices = new DeviceStore(memoryPersistence(), () => ({
    macId: "mac-history-test",
    macKey: newMacKeyPair(),
    relayKey: newRelayKey(),
    devices: [],
  }));
  const sockets: FakeSocket[] = [];
  const deliver = (wire: MobileWire) => {
    for (const s of sockets) if (s.welcomed) s.onmessage?.({ data: JSON.stringify({ t: "recv", wire }) });
  };

  const bridge = new MobileBridge({
    devices,
    macName: () => "Studio Mac",
    chat,
    history,
    managers: async () => managers,
    workdesks: async () => [
      {
        workdeskId: "w1",
        name: "Tacit dev",
        active: true,
        managerId: "m1",
        folders: [{ folderId: "f1", projectName: "tacit", isPrimary: true }],
        threads: [
          {
            terminalId: "m1",
            workdeskId: "w1",
            workdeskName: "Tacit dev",
            folderId: "f1",
            folderName: "tacit",
            name: "Manager",
            agent: "claude",
            isManager: true,
            chat: true,
            running: true,
            busy: false,
            openAsks: 0,
          },
        ],
        taskCounts: { needs: 0, working: 0, next: 0, done: 0, total: 0 },
        openAsks: 0,
        artifactCount: 0,
        noteCount: 0,
      },
    ],
    send: (wire: MobileWire) => deliver(wire),
    push: () => {},
    forget: () => {},
  });

  class FakeSocket implements Socket {
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    welcomed = false;

    constructor() {
      sockets.push(this);
      queueMicrotask(() => this.onopen?.());
    }
    send(text: string) {
      if (text === "ping") return this.onmessage?.({ data: "pong" });
      const f = JSON.parse(text) as { t: string; wire?: MobileWire };
      if (f.t === "hello") {
        this.welcomed = true;
        this.onmessage?.({ data: JSON.stringify({ t: "welcome", macOnline: true }) });
      } else if (f.t === "send" && f.wire) {
        const from = (f.wire as { deviceId?: string; from?: string }).deviceId ?? (f.wire as { from?: string }).from;
        queueMicrotask(() => void bridge.handleWire(f.wire!, from));
      }
    }
    close() {
      this.welcomed = false;
      this.onclose?.();
    }
  }

  const keys = new NodeKeys();
  const link = new MacLink({
    keys,
    deviceName: "Test iPhone",
    pushSandbox: true,
    connect: () => new FakeSocket(),
    ...timers,
  });

  async function pair(): Promise<void> {
    const { macId, code } = bridge.startPairing();
    const invite: PairInvite = {
      macId,
      macName: "Studio Mac",
      roomId: "r".repeat(43),
      relayUrl: "https://feynest-relay.example.workers.dev",
      invite: "i".repeat(24),
      code,
    };
    await link.pair(invite);
    await settle();
  }

  return { link, bridge, pair, transcript };
}

test("prependOlderMessages deduplicates by id and keeps chronological order", () => {
  const existing = makeMessages(3, "m").slice(1); // m-1, m-2
  const older = [makeMessages(3, "m")[0], existing[0]]; // m-0, m-1 (overlap)
  const merged = prependOlderMessages(existing, older);
  assert.deepEqual(
    merged.map((m) => m.id),
    ["m-0", "m-1", "m-2"],
  );
});

test("mergeThreadSnapshot preserves already-loaded older prefix across live refreshes", () => {
  const all = makeMessages(6, "m");
  const prev: ChatView = {
    messages: all.slice(1, 5), // m-1..m-4 (user already loaded older batch)
    running: false,
    asks: [],
    activity: null,
    pending: [],
    loaded: true,
    nextBefore: 1,
    hasOlder: true,
  };
  const refreshed = mergeThreadSnapshot(prev, {
    messages: all.slice(3, 6), // tail m-3..m-5
    nextBefore: 3,
    hasMore: true,
  });
  assert.deepEqual(
    refreshed.messages.map((m) => m.id),
    ["m-1", "m-2", "m-3", "m-4", "m-5"],
  );
  assert.equal(refreshed.nextBefore, 1);
  assert.equal(refreshed.hasOlder, true);
});

test("MacLink paginates live older messages cleanly to the beginning without duplicates", async () => {
  const liveMessages = makeMessages(95, "live");
  const { link, pair } = makeWorld({ liveMessages, pastList: [], pastTranscripts: {} });
  await pair();

  link.openChat("m1");
  await settle();

  let chat = link.chat("m1");
  assert.equal(chat.loaded, true);
  assert.equal(chat.messages.length, 40);
  assert.equal(chat.nextBefore, 55);
  assert.equal(chat.hasOlder, true);

  // Duplicate call while first is in flight is ignored.
  assert.equal(link.loadOlderMessages("m1", 40), true);
  assert.equal(link.loadOlderMessages("m1", 40), false);
  await settle();

  chat = link.chat("m1");
  assert.equal(chat.messages.length, 80);
  assert.equal(chat.nextBefore, 15);
  assert.equal(chat.hasOlder, true);

  // A live reconnect/refresh preserves the already-loaded older prefix.
  link.openChat("m1");
  await settle();
  chat = link.chat("m1");
  assert.equal(chat.messages.length, 80);
  assert.equal(chat.nextBefore, 15);

  // Final batch reaches index 0 and stops.
  assert.equal(link.loadOlderMessages("m1", 40), true);
  await settle();

  chat = link.chat("m1");
  assert.equal(chat.messages.length, 95);
  assert.equal(chat.nextBefore, 0);
  assert.equal(chat.hasOlder, false);
  assert.deepEqual(
    chat.messages.map((m) => m.id),
    liveMessages.map((m) => m.id),
  );
  assert.equal(link.loadOlderMessages("m1", 40), false);
});

test("MacLink paginates past sessions, reads older past batches, and continues into a live chat", async () => {
  const pastList: MobilePastSession[] = [1, 2, 3, 4, 5].map((n) => ({
    sessionKey: `ps-${n}`,
    sessionId: `sid-${n}`,
    agent: "claude",
    title: `Earlier chat ${n}`,
    folderId: "f1",
    folderName: "tacit",
    startedAt: "2026-12-30T10:00:00Z",
    lastActivityAt: `2026-12-30T1${n}:00:00Z`,
    canContinue: n !== 5,
  }));
  const pastMsgs = makeMessages(65, "old");
  const { link, pair } = makeWorld({
    liveMessages: makeMessages(4, "live"),
    pastList,
    pastTranscripts: { "ps-1": pastMsgs },
  });
  await pair();

  // Page 1 of past sessions
  assert.equal(link.loadPastSessions("w1", { reset: true, limit: 2 }), true);
  assert.equal(link.loadPastSessions("w1", { reset: true, limit: 2 }), false); // in-flight guard
  await settle();

  let bucket = link.getState().pastSessionsByWorkdesk["w1"];
  assert.equal(bucket.loaded, true);
  assert.equal(bucket.total, 5);
  assert.equal(bucket.hasMore, true);
  assert.deepEqual(
    bucket.entries.map((e) => e.sessionKey),
    ["ps-1", "ps-2"],
  );

  // Page 2 & 3
  assert.equal(link.loadPastSessions("w1", { limit: 2 }), true);
  await settle();
  assert.equal(link.loadPastSessions("w1", { limit: 2 }), true);
  await settle();

  bucket = link.getState().pastSessionsByWorkdesk["w1"];
  assert.equal(bucket.hasMore, false);
  assert.deepEqual(
    bucket.entries.map((e) => e.sessionKey),
    ["ps-1", "ps-2", "ps-3", "ps-4", "ps-5"],
  );
  assert.equal(link.loadPastSessions("w1", { limit: 2 }), false);

  // Open read-only past session & paginate older messages
  assert.equal(link.openPastSession("w1", "ps-1", { limit: 30 }), true);
  await settle();

  let view = link.getState().pastSessions["w1|ps-1"];
  assert.equal(view.loaded, true);
  assert.equal(view.messages.length, 30);
  assert.equal(view.hasMore, true);
  assert.equal(view.nextBefore, 35);

  assert.equal(link.openPastSession("w1", "ps-1", { loadOlder: true, limit: 30 }), true);
  await settle();
  assert.equal(link.openPastSession("w1", "ps-1", { loadOlder: true, limit: 30 }), true);
  await settle();

  view = link.getState().pastSessions["w1|ps-1"];
  assert.equal(view.messages.length, 65);
  assert.equal(view.hasMore, false);
  assert.deepEqual(
    view.messages.map((m) => m.id),
    pastMsgs.map((m) => m.id),
  );

  // Continue chat resolves with spawned live thread and removes ps-1 from settled past list
  const resumed = await link.continuePastSession("w1", "ps-1");
  assert.equal(resumed.terminalId, "resumed-1");
  bucket = link.getState().pastSessionsByWorkdesk["w1"];
  assert.equal(bucket.entries.some((e) => e.sessionKey === "ps-1"), false);
  assert.equal(bucket.total, 4);
});

test("MacLink refuses history pagination cleanly on older Macs without history_pagination feature", async () => {
  const { link, pair } = makeWorld({ liveMessages: makeMessages(5, "live"), pastList: [], pastTranscripts: {} });
  await pair();
  link.loadDevState({ macFeatures: ["chat_queue"] });

  assert.equal(link.loadPastSessions("w1", { reset: true }), false);
  assert.equal(link.loadOlderMessages("m1"), false);
  assert.equal(link.openPastSession("w1", "ps-1"), false);
  await assert.rejects(() => link.continuePastSession("w1", "ps-1"), /Update Feynest/i);
});

test("MacLink records terminal error state on refused open_past_session and drops stale older_messages after tail jump", async () => {
  const liveMessages = makeMessages(95, "live");
  const { link, pair, transcript } = makeWorld({
    liveMessages,
    pastList: [],
    pastTranscripts: {},
  });
  await pair();

  // Refused past session sets terminal error and clears loading (prevents retry loop / stuck skeleton).
  assert.equal(link.openPastSession("w1", "missing-session"), true);
  await settle();
  const failed = link.getState().pastSessions["w1|missing-session"];
  assert.equal(failed.loading, false);
  assert.equal(failed.loaded, false);
  assert.ok(failed.error && failed.error.length > 0);

  // Stale older_messages after a thread tail jump is dropped instead of creating a silent gap.
  link.openChat("m1");
  await settle();
  assert.equal(link.chat("m1").nextBefore, 55);

  // Start loading older messages from cursor 55, then immediately simulate a >60 message jump and refresh.
  assert.equal(link.loadOlderMessages("m1", 40), true);
  transcript.messages = [...liveMessages, ...makeMessages(65, "burst")];
  link.openChat("m1");
  await settle();

  const afterJump = link.chat("m1");
  // Tail window is the latest 40 of 160 (nextBefore = 120), NOT corrupted to nextBefore = 15 with a 65-message gap.
  assert.equal(afterJump.nextBefore, 120);
  assert.equal(afterJump.hasOlder, true);
  assert.equal(afterJump.messages.length, 40);
  assert.equal(afterJump.messages[0].id, "burst-25");
});
