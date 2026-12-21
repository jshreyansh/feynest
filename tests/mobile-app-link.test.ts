import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { MobileBridge, type BridgeChat, type ManagerRef, type MobileBridgeDeps } from "../electron/mobile-bridge/bridge.ts";
import { keyFromX963, newMacKeyPair, open, seal, x963FromKey, hmac as macHmac } from "../electron/mobile-bridge/device-crypto.ts";
import { DeviceStore, memoryPersistence } from "../electron/mobile-bridge/device-store.ts";
import { newRelayKey } from "../electron/mobile-bridge/relay-identity.ts";
import type { MobileApprovalAsk, MobileQuestionAsk, MobileWire, PairInvite } from "../shared/mobile-protocol.ts";
import type { ChatAttachment } from "../shared/chat-events.ts";
import type { ChatMessage, ChatTranscript, OpenAsk } from "../shared/chat-transcript.ts";
import type { PhoneKeys } from "../mobile/app/src/link/keys.ts";
import { MacLink } from "../mobile/app/src/link/macLink.ts";
import { readPairLink } from "../mobile/app/src/link/pairLink.ts";
import { connectUrl, helloSigningString, Relay, type Socket } from "../mobile/app/src/link/relay.ts";
import { liveStatus, phoneMessages } from "../mobile/app/src/chat/phoneThread.ts";
import { pairInviteLink } from "../shared/mobile-protocol.ts";

// The Expo app's link to the Mac, run against the Mac's real bridge. The
// keys here are node:crypto ones doing what the Swift module does in the
// Secure Enclave and keychain.

const b64url = (b: Buffer) => b.toString("base64url");

class NodeKeys implements PhoneKeys {
  readonly relay = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly agree = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly faceId = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly sessions = new Map<string, Buffer>();
  stored: string | null = null;
  seqs = new Map<string, number>();
  faceIdOk = true;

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
    if (!this.faceIdOk) throw new Error("cancelled");
    return crypto.sign("sha256", Buffer.from(message), this.faceId.privateKey).toString("base64");
  }
  openSession(macId: string, macAgreeKey: string) {
    try {
      const secret = crypto.diffieHellman({ privateKey: this.agree.privateKey, publicKey: keyFromX963(macAgreeKey) });
      this.sessions.set(macId, Buffer.from(crypto.hkdfSync("sha256", secret, Buffer.from(`${macId}\n${this.deviceId()}`), Buffer.from("feynest-mobile-v1"), 32)));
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

/** Timers that don't keep the test run alive. */
const timers = {
  setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms).unref(),
  clearTimer: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() {
  for (let i = 0; i < 8; i++) await tick();
}

/** A Mac with one chat manager, and a relay that carries frames between it and the phone. */
function world(extra: Partial<MobileBridgeDeps> = {}) {
  let transcript: ChatTranscript | null = null;
  let running = true;
  const sent: Array<{ text: string; attachments?: readonly ChatAttachment[] }> = [];
  const asks: OpenAsk[] = [];
  const answered: string[] = [];
  const managers: ManagerRef[] = [{ terminalId: "m1", workdeskId: "w1", workdeskName: "App Factory", name: "App Factory manager", agent: "claude", chat: true }];
  const chat: BridgeChat = {
    running: () => running,
    busy: () => false,
    transcript: () => transcript,
    send: (_id, text, attachments) => (sent.push({ text, ...(attachments?.length ? { attachments } : {}) }), true),
    interrupt: () => {},
    answer: (_id, requestId, decision) => {
      answered.push(`${requestId}:${decision}`);
      const i = asks.findIndex((a) => a.requestId === requestId);
      if (i < 0) return { ok: false, reason: "gone" };
      asks.splice(i, 1);
      return { ok: true, outcome: "answered" };
    },
    answerQuestion: (_id, requestId) => {
      const i = asks.findIndex((a) => a.requestId === requestId);
      if (i < 0) return { ok: false, reason: "gone" };
      asks.splice(i, 1);
      return { ok: true, outcome: "answered" };
    },
    openAsks: () => asks,
    lastReply: () => "",
  };
  const devices = new DeviceStore(memoryPersistence(), () => ({ macId: "mac-0000-test", macKey: newMacKeyPair(), relayKey: newRelayKey(), devices: [] }));
  const sockets: FakeSocket[] = [];
  let macOnline = true;
  const deliver = (wire: MobileWire) => {
    for (const s of sockets) if (s.welcomed) s.onmessage?.({ data: JSON.stringify({ t: "recv", wire }) });
  };
  const bridge = new MobileBridge({
    devices,
    macName: () => "Studio Mac",
    managers: async () => managers,
    chat,
    send: (w) => deliver(w),
    push: () => {},
    forget: () => {},
    ...extra,
  });
  class FakeSocket implements Socket {
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: { code: number }) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    welcomed = false;
    hellos: Record<string, unknown>[] = [];
    frames: string[] = [];
    constructor(readonly url: string) {
      sockets.push(this);
      queueMicrotask(() => this.onopen?.());
    }
    send(text: string) {
      this.frames.push(text);
      if (text === "ping") return this.onmessage?.({ data: "pong" });
      const f = JSON.parse(text) as Record<string, unknown>;
      if (f.t === "hello") {
        this.hellos.push(f);
        this.welcomed = true;
        this.onmessage?.({ data: JSON.stringify({ t: "welcome", macOnline }) });
      } else if (f.t === "send" && macOnline) {
        const from = (f.wire as { deviceId?: string; from?: string }).deviceId ?? (f.wire as { from?: string }).from;
        void bridge.handleWire(f.wire, from);
      }
    }
    close() {
      this.welcomed = false;
    }
  }
  return {
    bridge,
    sockets,
    sent,
    asks,
    answered,
    connect: (url: string) => new FakeSocket(url),
    setTranscript: (t: ChatTranscript) => (transcript = t),
    setRunning: (r: boolean) => (running = r),
    setMacOnline: (on: boolean) => {
      macOnline = on;
      for (const s of sockets) if (s.welcomed) s.onmessage?.({ data: JSON.stringify({ t: "presence", id: "mac", online: on }) });
    },
  };
}

function transcriptOf(messages: ChatMessage[], running = false): ChatTranscript {
  return { messages, running } as unknown as ChatTranscript;
}

const relayUrl = "https://feynest-relay.example.workers.dev";
const roomId = "r".repeat(43);

async function pairedPhone(extra: Partial<MobileBridgeDeps> = {}) {
  const w = world(extra);
  const keys = new NodeKeys();
  const link = new MacLink({ keys, deviceName: "Shreyansh's iPhone", pushSandbox: true, connect: w.connect, ...timers });
  const { macId, code } = w.bridge.startPairing();
  const invite: PairInvite = { macId, macName: "Studio Mac", code, roomId, invite: "i".repeat(24), relayUrl };
  await link.pair(invite);
  await settle();
  return { ...w, keys, link, macId };
}

test("the pair link reads back what the Mac writes", () => {
  const invite: PairInvite = { macId: "mac-1", macName: "Studio Mac & co", code: "ABCD-2345", roomId, invite: "x".repeat(20), relayUrl };
  assert.deepEqual(readPairLink(pairInviteLink(invite)), invite);
  assert.equal(readPairLink("https://example.com/pair?m=x"), null);
  assert.equal(readPairLink(pairInviteLink({ ...invite, relayUrl: "http://insecure" })), null);
  assert.equal(connectUrl(`${relayUrl}/`, roomId), `wss://feynest-relay.example.workers.dev/v1/rooms/${roomId}/connect`);
});

test("the phone's hello is signed the way the relay checks it", async () => {
  const w = world();
  const keys = new NodeKeys();
  const relay = new Relay({ relayUrl, roomId, invite: "i".repeat(24), keys, deviceName: "Phone", onWire: () => {}, onState: () => {}, onMacOnline: () => {}, connect: w.connect, now: () => 1_700_000_000_000, ...timers });
  relay.start();
  await settle();
  const hello = w.sockets[0].hellos[0];
  assert.equal(hello.invite, "i".repeat(24));
  const key = crypto.createPublicKey({ key: Buffer.from(hello.key as string, "base64url"), format: "der", type: "spki" });
  const ok = crypto.verify("sha256", Buffer.from(helloSigningString(roomId, "device", 1_700_000_000_000)), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(hello.sig as string, "base64url"));
  assert.equal(ok, true);
  relay.stop();
});

test("pairing with the real bridge, then the manager list arrives", async () => {
  const { link, keys } = await pairedPhone();
  const s = link.getState();
  assert.equal(s.connection.kind, "live");
  assert.equal(s.paired?.macName, "Studio Mac");
  assert.ok(keys.stored);
  assert.deepEqual(s.managers.map((m) => m.name), ["App Factory manager"]);
});

test("a wrong code doesn't pair", async () => {
  const w = world();
  const keys = new NodeKeys();
  const link = new MacLink({ keys, deviceName: "Phone", pushSandbox: true, connect: w.connect, ...timers });
  const { macId } = w.bridge.startPairing();
  await assert.rejects(link.pair({ macId, macName: "Mac", code: "WRNG-CODE", roomId, invite: "i".repeat(24), relayUrl }), /doesn't match/);
  assert.equal(link.getState().paired, null);
});

test("a message shows at once, then the thread takes it over with the reply and its steps", async () => {
  const p = await pairedPhone();
  p.link.openChat("m1");
  assert.equal(p.link.say("m1", "Ship the paywall", "typed"), true);
  // Shown before the Mac has answered.
  let view = phoneMessages(p.link.chat("m1"));
  assert.equal(view.at(-1)?.metadata?.custom.pending, "sending");
  await settle();
  assert.deepEqual(p.sent.map((x) => x.text), ["Ship the paywall"]);

  const at = new Date().toISOString();
  p.setTranscript(
    transcriptOf([
      { role: "user", id: "u1", text: "Ship the paywall", at },
      {
        role: "assistant",
        id: "a1",
        done: true,
        outcome: "success",
        parts: [
          { type: "thinking", key: "k0", text: "Check the tests first", done: true },
          { type: "text", key: "k1", text: "Let me run the tests.", done: true },
          { type: "tool", key: "k2", callId: "c1", name: "Bash", inputJson: "", input: { command: "pnpm test" }, status: "done", output: "42 passed", subagentSteps: 0 },
          { type: "text", key: "k3", text: "**Done.** The paywall is live.", done: true },
        ],
      },
    ]),
  );
  p.link.openChat("m1");
  await settle();
  const chat = p.link.chat("m1");
  assert.equal(chat.pending.length, 0, "the thread's copy replaced the pending one");
  view = phoneMessages(chat);
  assert.deepEqual(view.map((m) => m.role), ["user", "assistant"]);
  const [work, reply] = view[1].content;
  assert.equal(work.type, "data-work");
  if (work.type !== "data-work") return;
  assert.equal(work.data.label, "Ran 1 step");
  assert.deepEqual(work.data.steps.map((s) => s.kind), ["thought", "said", "tool"]);
  const step = work.data.steps[2];
  assert.ok(step.kind === "tool" && step.title === "Ran tests" && step.detail === "pnpm test" && step.output === "42 passed");
  assert.deepEqual(reply, { type: "text", text: "**Done.** The paywall is live." });
});

test("while it works, the top line says what it's doing", () => {
  const messages: ChatMessage[] = [
    { role: "user", id: "u1", text: "go", at: new Date().toISOString() },
    { role: "assistant", id: "a1", done: false, parts: [{ type: "tool", key: "k", callId: "c", name: "Bash", inputJson: "", input: { command: "ls" }, status: "running", subagentSteps: 0 }] },
  ];
  const status = liveStatus({ messages, running: true, asks: [], activity: null, pending: [] });
  assert.equal(status?.label, "Running a command");
  const view = phoneMessages({ messages, running: true, pending: [] });
  const work = view[1].content[0];
  assert.ok(work.type === "data-work" && work.data.running && work.data.label === "Working · 1 step so far");
  assert.equal(liveStatus({ messages, running: false, asks: [], activity: null, pending: [] }), null);
});

test("a refusal marks the message, not a silent drop", async () => {
  const p = await pairedPhone();
  p.setRunning(false);
  p.link.say("m1", "hello?", "typed");
  await settle();
  const pending = p.link.chat("m1").pending[0];
  assert.equal(pending.state, "failed");
  assert.equal(pending.error, "That manager isn't running on your Mac.");
});

test("a photo waits on the phone while the Mac is away, then goes", async () => {
  const p = await pairedPhone({ saveAttachment: async (name) => ({ id: "h1", name, path: `/held/${name}`, kind: "image" }) });
  p.setMacOnline(false);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(70_000)]).toString("base64");
  p.link.say("m1", "", "typed", [{ uri: "file:///photo.jpg", width: 1200, height: 900, attachment: { name: "IMG_1", mime: "image/jpeg", data: jpeg } }]);
  assert.equal(p.link.chat("m1").pending[0].state, "waiting");
  await settle();
  assert.equal(p.sent.length, 0);
  p.setMacOnline(true);
  await settle();
  assert.equal(p.sent.length, 1);
  assert.equal(p.sent[0].attachments?.[0].path, "/held/IMG_1.jpg");
});

test("pictures in the thread are fetched by ref", async () => {
  const p = await pairedPhone({
    readImage: async () => ({ mime: "image/jpeg", data: "AAAA", width: 10, height: 10 }),
  });
  p.setTranscript(
    transcriptOf([{ role: "user", id: "u1", text: "look", at: new Date().toISOString(), attachments: [{ id: "x", name: "a.png", path: "/pics/a.png", kind: "image" }] }]),
  );
  p.link.openChat("m1");
  await settle();
  const view = phoneMessages(p.link.chat("m1"));
  const pic = view[0].content[0];
  assert.ok(pic.type === "data-picture");
  if (pic.type !== "data-picture") return;
  p.link.requestImage("m1", pic.data.ref);
  await settle();
  const img = p.link.getState().images[`m1|${pic.data.ref}`];
  assert.ok(img?.state === "ready" && img.uri === "data:image/jpeg;base64,AAAA");
});

test("a risky allow goes with a Face ID signature the Mac accepts", async () => {
  const p = await pairedPhone();
  p.asks.push({ key: "r1", terminalId: "m1", requestId: "r1", at: new Date().toISOString(), blocking: true, kind: "approval", approval: { requestId: "r1", toolName: "Bash", input: { command: "rm -rf build" } } });
  p.link.refresh();
  await settle();
  const ask = p.link.getState().asks[0] as MobileApprovalAsk;
  assert.equal(ask.risk, "delete");
  await p.link.allowByTap(ask);
  await settle();
  assert.deepEqual(p.answered, ["r1:allow_once"]);
  // Without Face ID nothing is allowed, and the phone says so.
  p.keys.faceIdOk = false;
  p.asks.push({ key: "r2", terminalId: "m1", requestId: "r2", at: new Date().toISOString(), blocking: true, kind: "approval", approval: { requestId: "r2", toolName: "Bash", input: { command: "rm -rf dist" } } });
  p.link.refresh();
  await settle();
  await p.link.allowByTap(p.link.getState().asks.find((a) => a.requestId === "r2") as MobileApprovalAsk);
  await settle();
  assert.deepEqual(p.answered, ["r1:allow_once"]);
  assert.match(p.link.getState().notice ?? "", /Face ID/);
});

test("answering a question dismisses the card immediately, never leaves a stray user bubble, and renders inline in the assistant turn", async () => {
  const p = await pairedPhone();
  p.setTranscript(
    transcriptOf([
      {
        role: "assistant",
        id: "a0",
        done: false,
        parts: [
          { type: "text", key: "t0", text: "Pick one.", done: true },
          {
            type: "tool",
            key: "tc1",
            name: "ask_question",
            status: "running",
            inputJson: "",
            input: { questions: [{ question: "How does it feel?", options: ["Smooth", "Laggy"] }] },
            subagentSteps: 0,
          },
        ],
      },
    ]),
  );
  p.asks.push({
    key: "q1",
    terminalId: "m1",
    requestId: "q1",
    at: new Date().toISOString(),
    blocking: true,
    kind: "question",
    question: {
      requestId: "q1",
      questions: [{ id: "q1", question: "How does it feel?", options: [{ label: "Smooth" }], multiSelect: false, allowOther: false }],
    },
  });
  p.link.setActiveChat("m1");
  await settle();
  const ask = p.link.chat("m1").asks[0] as MobileQuestionAsk;
  assert.ok(ask);
  p.link.answer(ask, { q1: ["Smooth"] }, "tap");
  // Card is gone immediately and no fake user pending bubble is added (Antigravity/Claude resolve via tool_result, not user_message).
  assert.equal(p.link.chat("m1").asks.length, 0);
  assert.equal(p.link.chat("m1").pending.length, 0);
  await settle();
  // Even after the turn completes and the user sends a later message, no stale Answered bubble sits at the bottom,
  // any answersAsk echo is stripped like Desktop, and the answered question renders inline inside a0.
  p.setTranscript(
    transcriptOf([
      {
        role: "assistant",
        id: "a0",
        done: true,
        outcome: "success",
        parts: [
          { type: "text", key: "t0", text: "Pick one.", done: true },
          {
            type: "tool",
            key: "tc1",
            name: "ask_question",
            status: "done",
            inputJson: "",
            input: { questions: [{ question: "How does it feel?", options: ["Smooth", "Laggy"] }] },
            output: JSON.stringify({ answers: { q1: { answers: ["Smooth"] } } }),
            subagentSteps: 0,
          },
          { type: "text", key: "t1", text: "Great, moving on.", done: true },
        ],
      },
      { role: "user", id: "u-ans", text: "Smooth", at: new Date().toISOString(), answersAsk: "q1" },
      { role: "user", id: "u-next", text: "Next message", at: new Date().toISOString() },
    ]),
  );
  p.link.openChat("m1");
  await settle();
  const view = phoneMessages(p.link.chat("m1"));
  assert.deepEqual(view.map((m) => m.role), ["assistant", "user"]);
  assert.deepEqual(view.at(-1)?.content, [{ type: "text", text: "Next message" }]);
  const askedPart = view[0]?.content.find((part) => part.type === "data-asked");
  assert.ok(askedPart && askedPart.type === "data-asked");
  assert.equal(askedPart.data.view.settled, true);
  assert.deepEqual(askedPart.data.view.questions[0]?.answer, ["Smooth"]);
});

test("a sent message stays above a fast incoming reply even if user_message was not echoed via thread_live", async () => {
  const p = await pairedPhone();
  p.setTranscript(transcriptOf([{ role: "assistant", id: "a0", done: true, outcome: "success", parts: [{ type: "text", key: "t0", text: "Hi", done: true }] }]));
  p.link.setActiveChat("m1");
  await settle();
  p.link.say("m1", "Fix the icons", "typed");
  await settle();
  assert.equal(p.link.chat("m1").pending[0]?.state, "sent");
  // Simulate an older Mac flushing only the new assistant message without echoing user_message first.
  p.setTranscript(
    transcriptOf([
      { role: "assistant", id: "a0", done: true, outcome: "success", parts: [{ type: "text", key: "t0", text: "Hi", done: true }] },
      { role: "user", id: "u1", text: "Fix the icons", at: new Date().toISOString() },
      { role: "assistant", id: "a1", done: false, parts: [{ type: "text", key: "t1", text: "On it!", done: false }] },
    ]),
  );
  p.bridge.onChatEvent("m1", { kind: "text_delta", text: "On it!" } as never);
  p.bridge.flush();
  await settle();
  const view = phoneMessages(p.link.chat("m1"));
  assert.deepEqual(view.map((m) => m.role), ["assistant", "user", "assistant"]);
});
