import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { MobileBridge, type BridgeChat, type ManagerRef, type MobileBridgeDeps } from "../electron/mobile-bridge/bridge.ts";
import { hmac, keyFromX963, newMacKeyPair, open, seal, sharedKey, x963FromKey, type MacKeyPair } from "../electron/mobile-bridge/device-crypto.ts";
import { DeviceStore, grantsOf, memoryPersistence, type MobileState } from "../electron/mobile-bridge/device-store.ts";
import { newRelayKey, relayIdFor } from "../electron/mobile-bridge/relay-identity.ts";
import {
  HOST_GRANTS,
  PEER_LOOK_GRANTS,
  PEER_STEER_GRANTS,
  REMOTE_COMMANDS,
  cleanGrants,
  cleanHostCard,
  commandGrant,
  eventFor,
  introductionChallenge,
  mayCommand,
  remoteKey,
  type HostCard,
  type HostGrant,
} from "../shared/host-protocol.ts";
import { pairingTranscript, type MobileCommand, type MobileEvent, type MobileWire } from "../shared/mobile-protocol.ts";
import type { OpenAsk } from "../shared/chat-transcript.ts";

const RELAY = "https://relay.feynest.test";
const MIN = 60_000;

class Phone {
  readonly deviceId = crypto.randomUUID();
  readonly agree = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly faceId = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  key!: Buffer;
  seq = 0;
  sign = (message: string) => crypto.sign("sha256", Buffer.from(message), this.faceId.privateKey).toString("base64");
}

function world(extra: Partial<MobileBridgeDeps> = {}, state?: Partial<MobileState>) {
  const out: MobileWire[] = [];
  const sent: string[] = [];
  const answered: string[] = [];
  const pushes: Array<{ to: string; alert: string }> = [];
  const asks: OpenAsk[] = [];
  let clock = Date.parse("2026-12-26T10:00:00.000Z");
  const managers: ManagerRef[] = [{ terminalId: "m1", workdeskId: "w1", workdeskName: "App", name: "App manager", agent: "claude", chat: true }];
  const chat: BridgeChat = {
    running: () => true,
    busy: () => false,
    transcript: () => null,
    send: (_id, text) => (sent.push(text), true),
    interrupt: () => {},
    answer: (_id, requestId) => {
      answered.push(requestId);
      asks.splice(0);
      return { ok: true, outcome: "answered" };
    },
    answerQuestion: () => ({ ok: true, outcome: "answered" }),
    openAsks: () => asks,
    lastReply: () => "Done",
  };
  const persistence = memoryPersistence();
  const devices = new DeviceStore(persistence, () => ({ macId: "mac-home-0001", macKey: newMacKeyPair(), relayKey: newRelayKey(), devices: [], ...state }));
  const bridge = new MobileBridge({
    devices,
    macName: () => "Home Mac",
    managers: async () => managers,
    chat,
    send: (w) => void out.push(w),
    push: (to, alert) => void pushes.push({ to, alert }),
    relayUrl: () => RELAY,
    newInvite: () => crypto.randomBytes(24).toString("base64url"),
    now: () => clock,
    ...extra,
  });
  const take = (id: string, key: Buffer): MobileEvent[] =>
    out.flatMap((w) => {
      if (w.kind !== "evt" || w.to !== id) return [];
      const plain = open(key, w.box);
      return plain ? [JSON.parse(plain) as MobileEvent] : [];
    });
  const say = async (who: { deviceId: string; key: Buffer; seq: number }, cmd: MobileCommand | Record<string, unknown>, seq?: number) => {
    out.length = 0;
    const n = seq ?? ++who.seq;
    await bridge.handleWire({ kind: "cmd", from: who.deviceId, box: seal(who.key, JSON.stringify({ v: 1, seq: n, at: new Date(clock).toISOString(), cmd })) }, who.deviceId);
    const events = take(who.deviceId, who.key);
    const result = events.find((e) => e.type === "result") as Extract<MobileEvent, { type: "result" }> | undefined;
    return { events, types: events.map((e) => e.type), result, refusal: result && !result.ok ? result.refusal : null };
  };
  const pair = async (): Promise<Phone> => {
    const phone = new Phone();
    const { code } = bridge.startPairing();
    const agreeKey = x963FromKey(phone.agree.publicKey);
    const faceIdKey = x963FromKey(phone.faceId.publicKey);
    await bridge.handleWire({ kind: "pair_request", deviceId: phone.deviceId, deviceName: "iPhone", agreeKey, faceIdKey, proof: hmac(code, pairingTranscript({ macId: devices.macId, deviceId: phone.deviceId, agreeKey, faceIdKey })) });
    const secret = crypto.diffieHellman({ privateKey: phone.agree.privateKey, publicKey: keyFromX963(devices.macKey.publicKey) });
    phone.key = Buffer.from(crypto.hkdfSync("sha256", secret, Buffer.from(`${devices.macId}\n${phone.deviceId}`), Buffer.from("feynest-mobile-v1"), 32));
    return phone;
  };
  return { bridge, devices, persistence, out, sent, answered, pushes, asks, take, say, pair, now: () => clock, tick: (ms: number) => (clock += ms) };
}

type World = ReturnType<typeof world>;

/** Another host, as its own Feynest would be. */
class Peer {
  readonly macKey: MacKeyPair = newMacKeyPair();
  readonly relayKey = newRelayKey();
  readonly deviceId = relayIdFor(this.relayKey.publicKey);
  seq = 0;
  key!: Buffer;
  constructor(readonly macId = "mac-work-0002") {}
  card(now: number, over: Partial<HostCard> = {}): HostCard {
    return { macId: this.macId, macName: "Work Mac", roomId: this.deviceId, agreeKey: this.macKey.publicKey, relayUrl: RELAY, invite: "i".repeat(32), inviteExpiresAt: now + 10 * MIN, ...over };
  }
  meet(w: World): void {
    this.key = sharedKey(this.macKey, w.devices.macKey.publicKey, w.devices.macId, this.deviceId);
  }
}

let introductions = 0;
function introduction(w: World, phone: Phone, peer: Peer, over: { grants?: readonly HostGrant[]; expiresAt?: number; card?: HostCard; signedCard?: HostCard; id?: string } = {}) {
  const card = over.card ?? peer.card(w.now());
  const grants = [...(over.grants ?? PEER_STEER_GRANTS)];
  const expiresAt = over.expiresAt ?? w.now() + 5 * MIN;
  const introductionId = over.id ?? `intro_0123456789_${introductions++}`;
  const home = { macId: w.devices.macId, roomId: w.devices.roomId, agreeKey: w.devices.macKey.publicKey, relayUrl: RELAY };
  const faceIdSignature = phone.sign(introductionChallenge({ deviceId: phone.deviceId, introductionId, hosts: [home, over.signedCard ?? card], grants, expiresAt }));
  return { type: "introduce_peer" as const, introductionId, peer: card, grants, expiresAt, faceIdSignature };
}

async function introduced(w: World, grants: readonly HostGrant[] = PEER_STEER_GRANTS) {
  const phone = await w.pair();
  const peer = new Peer();
  const r = await w.say(phone, introduction(w, phone, peer, { grants }));
  assert.equal(r.result?.ok, true);
  peer.meet(w);
  return { phone, peer };
}

const approval = (command: string): OpenAsk =>
  ({ key: "k", kind: "approval", terminalId: "m1", requestId: "r1", at: "2026-12-26T10:00:00.000Z", blocking: true, approval: { requestId: "r1", toolName: "Bash", input: { command } } }) as unknown as OpenAsk;

// ── Grants ──────────────────────────────────────────────────────────

test("grants: only known ones count, and an unknown command is never covered", () => {
  assert.deepEqual(cleanGrants(["drive", "view", "root", "view", 3]), ["view", "drive"]);
  assert.deepEqual(cleanGrants("view"), []);
  assert.equal(commandGrant("made_up"), undefined);
  assert.equal(commandGrant("toString"), undefined);
  assert.equal(mayCommand(HOST_GRANTS, "made_up"), false);
  assert.equal(mayCommand([], "unpair"), true);
  assert.equal(mayCommand(["view"], "send"), false);
  // What Desktop may send another host never needs more than an introduction gives.
  for (const type of REMOTE_COMMANDS) assert.equal(mayCommand(PEER_STEER_GRANTS, type), true, type);
});

test("grants: events are filtered, and a chat goes without its asks", () => {
  const ask = { kind: "question", terminalId: "m1", requestId: "q", at: "", questions: [], secret: false } as never;
  assert.equal(eventFor(["view"], { type: "ask", ask }), null);
  assert.equal(eventFor(["answer"], { type: "tasks", workdeskId: "w", tasks: [] }), null);
  assert.equal(eventFor(["view", "answer", "drive"], { type: "peers", peers: [] }), null);
  const chat = { type: "thread", terminalId: "m1", messages: [], running: false, asks: [ask], activity: null } as unknown as MobileEvent;
  assert.deepEqual((eventFor(["view"], chat) as { asks: unknown[] }).asks, []);
  assert.equal((eventFor(["view", "answer"], chat) as { asks: unknown[] }).asks.length, 1);
});

test("migration: a phone paired before grants keeps everything, written down once; a host without a list gets nothing", () => {
  const legacy = { deviceId: "old-phone", name: "iPhone", agreeKey: "a", faceIdKey: "f", pairedAt: "2026-01-01T00:00:00.000Z", lastSeq: 41 };
  const persistence = memoryPersistence();
  persistence.save({ macId: "m", macKey: newMacKeyPair(), relayKey: newRelayKey(), devices: [legacy, { ...legacy, deviceId: "odd-host", kind: "host" }] });
  const store = new DeviceStore(persistence, () => assert.fail("must load"));
  const [phone, host] = store.list();
  assert.deepEqual(grantsOf(phone), HOST_GRANTS);
  assert.equal(phone.kind, "phone");
  assert.equal(phone.lastSeq, 41);
  assert.deepEqual(grantsOf(host), []);
  assert.deepEqual(persistence.load()!.devices[0].grants, HOST_GRANTS);
  // Held to less, it stays so over a restart.
  store.setGrants("old-phone", ["view"]);
  const again = new DeviceStore(persistence, () => assert.fail("must load"));
  assert.deepEqual(grantsOf(again.get("old-phone")!), ["view"]);
});

test("dispatch: each command needs its grant, and a refused one does nothing", async () => {
  const w = world();
  const phone = await w.pair();
  assert.equal((await w.say(phone, { type: "send", terminalId: "m1", text: "one", via: "typed" })).refusal, null);
  w.bridge.setGrants(phone.deviceId, ["view", "answer"]);
  assert.equal((await w.say(phone, { type: "send", terminalId: "m1", text: "two", via: "typed" })).refusal, "not_granted");
  assert.equal((await w.say(phone, { type: "create_task", workdeskId: "w1", title: "x" })).refusal, "not_granted");
  assert.equal((await w.say(phone, { type: "assign_manager", workdeskId: "w1", agent: "claude" })).refusal, "not_granted");
  assert.deepEqual(w.sent, ["one"]);
  w.asks.push(approval("pnpm test"));
  w.bridge.setGrants(phone.deviceId, ["view"]);
  assert.equal((await w.say(phone, { type: "answer_approval", terminalId: "m1", requestId: "r1", decision: "allow_once", via: "tap" })).refusal, "not_granted");
  assert.deepEqual(w.answered, []);
  assert.equal((await w.say(phone, { type: "list_asks" })).refusal, "not_granted");
  assert.equal((await w.say(phone, { type: "nonsense" })).refusal, "malformed");
  const hello = (await w.say(phone, { type: "hello" })).events.find((e) => e.type === "hello") as Extract<MobileEvent, { type: "hello" }>;
  assert.deepEqual(hello.grants, ["view"]);
  // Leaving is always allowed.
  w.bridge.setGrants(phone.deviceId, []);
  await w.say(phone, { type: "unpair" });
  assert.equal(w.devices.get(phone.deviceId), null);
});

test("broadcasts and pushes reach only the clients granted them", async () => {
  const w = world({ workdesks: async () => [{ workdeskId: "w1", name: "App", active: true, managerId: "m1", folders: [], threads: [], noteCount: 0 }] });
  const full = await w.pair();
  const looks = await w.pair();
  const none = await w.pair();
  w.bridge.setGrants(looks.deviceId, ["view"]);
  w.bridge.setGrants(none.deviceId, []);
  await w.bridge.refreshManagers();
  w.out.length = 0;
  w.pushes.length = 0;
  w.asks.push(approval("pnpm test"));
  w.bridge.onChatEvent("m1", { kind: "approval_request", requestId: "r1", toolName: "Bash", input: { command: "pnpm test" } });
  const types = (p: Phone) => w.take(p.deviceId, p.key).map((e) => e.type);
  assert.ok(types(full).includes("ask"));
  assert.ok(!types(looks).includes("ask"));
  assert.deepEqual(types(none), []);
  assert.deepEqual(w.pushes, [{ to: full.deviceId, alert: "approval" }]);
  w.out.length = 0;
  await w.bridge.broadcastWorkdesks();
  assert.ok(types(looks).includes("workdesks"));
  assert.deepEqual(types(none), []);
});

// ── Introductions ───────────────────────────────────────────────────

test("introduction: a signed one lets the host in with exactly its grants, and tells the phone", async () => {
  const w = world();
  const { phone, peer } = await introduced(w, PEER_LOOK_GRANTS);
  const device = w.devices.get(peer.deviceId)!;
  assert.equal(device.kind, "host");
  assert.equal(device.faceIdKey, "");
  assert.deepEqual(device.grants, ["view"]);
  assert.equal(w.devices.peers()[0].macId, peer.macId);
  const list = (await w.say(phone, { type: "list_peers" })).events.find((e) => e.type === "peers") as Extract<MobileEvent, { type: "peers" }>;
  assert.deepEqual(list.peers.map((p) => [p.hostId, p.grants]), [[peer.macId, ["view"]]]);
  assert.ok((await w.say(peer, { type: "list_workdesks" })).types.includes("workdesks"));
  assert.equal((await w.say(peer, { type: "send", terminalId: "m1", text: "x", via: "typed" })).refusal, "not_granted");
});

test("introduction: anything not signed as sent is refused and leaves no trace", async () => {
  const w = world();
  const phone = await w.pair();
  const peer = new Peer();
  const good = introduction(w, phone, peer);
  const other = new Peer("mac-evil-0003");
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["another host's card", { ...good, peer: other.card(w.now()) }, "face_id_signature_bad"],
    ["a swapped key", { ...good, peer: { ...good.peer, agreeKey: other.macKey.publicKey } }, "face_id_signature_bad"],
    ["another relay", { ...good, peer: { ...good.peer, relayUrl: "https://relay.evil.test" } }, "face_id_signature_bad"],
    ["wider grants", { ...good, grants: [...HOST_GRANTS] }, "face_id_signature_bad"],
    ["a later expiry", { ...good, expiresAt: good.expiresAt + 1 }, "face_id_signature_bad"],
    ["another id", { ...good, introductionId: `${good.introductionId}x` }, "face_id_signature_bad"],
    ["no signature", { ...good, faceIdSignature: "" }, "face_id_signature_bad"],
    ["another phone's signature", introduction(w, Object.assign(new Phone(), { deviceId: phone.deviceId }) as Phone, peer), "face_id_signature_bad"],
    ["unknown grants", { ...good, grants: ["view", "root"] }, "malformed"],
    ["no grants", { ...good, grants: [] }, "malformed"],
    ["itself", introduction(w, phone, peer, { card: peer.card(w.now(), { macId: w.devices.macId }) }), "malformed"],
    ["a key off the curve", introduction(w, phone, peer, { card: peer.card(w.now(), { agreeKey: `${"A".repeat(87)}=` }) }), "malformed"],
    ["expired", introduction(w, phone, peer, { expiresAt: w.now() - 1 }), "introduction_expired"],
    ["good for too long", introduction(w, phone, peer, { expiresAt: w.now() + 60 * MIN }), "introduction_expired"],
  ];
  for (const [name, cmd, refusal] of cases) assert.equal((await w.say(phone, cmd)).refusal, refusal, name);
  assert.deepEqual(w.devices.peers(), []);
  assert.equal(w.devices.list().length, 1);
  // The same one, untouched, still works: a refusal used nothing up.
  assert.equal((await w.say(phone, good)).result?.ok, true);
});

test("introduction: used once, so it can't undo a revocation, also after a restart", async () => {
  const w = world();
  const phone = await w.pair();
  const peer = new Peer();
  const cmd = introduction(w, phone, peer);
  assert.equal((await w.say(phone, cmd)).result?.ok, true);
  assert.equal((await w.say(phone, { type: "revoke_peer", hostId: peer.macId })).result?.ok, true);
  assert.equal((await w.say(phone, cmd)).refusal, "introduction_used");
  const restarted = new DeviceStore(w.persistence, () => assert.fail("must load"));
  assert.equal(restarted.introductionUsed(cmd.introductionId), true);
  assert.deepEqual(restarted.peers(), []);
  w.tick(11 * MIN);
  assert.equal((await w.say(phone, cmd)).refusal, "introduction_expired");
});

test("introduction: the same wire twice does nothing the second time", async () => {
  const w = world();
  const phone = await w.pair();
  const peer = new Peer();
  const seq = ++phone.seq;
  const cmd = introduction(w, phone, peer);
  assert.equal((await w.say(phone, cmd, seq)).result?.ok, true);
  assert.deepEqual((await w.say(phone, cmd, seq)).types, []);
});

test("a host's old commands stay old after it is removed and introduced again", async () => {
  const w = world();
  const { phone, peer } = await introduced(w);
  peer.seq = 1_000;
  assert.equal((await w.say(peer, { type: "send", terminalId: "m1", text: "first", via: "typed" })).result?.ok, true);
  await w.say(phone, { type: "revoke_peer", hostId: peer.macId });
  assert.deepEqual((await w.say(peer, { type: "send", terminalId: "m1", text: "gone", via: "typed" })).types, []);
  assert.equal((await w.say(phone, introduction(w, phone, peer))).result?.ok, true);
  assert.deepEqual((await w.say(peer, { type: "send", terminalId: "m1", text: "replayed", via: "typed" }, 1_001)).types, []);
  assert.deepEqual(w.sent, ["first"]);
});

test("a host can't introduce, list or revoke hosts, even granted everything", async () => {
  const w = world();
  const { peer } = await introduced(w);
  w.bridge.setGrants(peer.deviceId, HOST_GRANTS);
  const third = new Peer("mac-third-0004");
  for (const cmd of [{ type: "get_host_card" }, { type: "list_peers" }, { type: "revoke_peer", hostId: "x" }, { type: "introduce_peer", introductionId: "intro_0123456789_h", peer: third.card(w.now()), grants: ["view"], expiresAt: w.now() + MIN, faceIdSignature: "x" }]) {
    const r = await w.say(peer, cmd);
    assert.equal(r.refusal, "not_granted", cmd.type);
    assert.ok(!r.types.includes("peers") && !r.types.includes("host_card"));
  }
});

test("a host may allow ordinary work, never a risky one, and may always deny", async () => {
  const w = world();
  const { peer } = await introduced(w);
  w.asks.push(approval("rm -rf build"));
  for (const via of ["tap", "face_id"]) {
    assert.equal((await w.say(peer, { type: "answer_approval", terminalId: "m1", requestId: "r1", decision: "allow_once", via, faceIdSignature: "x" })).refusal, "risky_needs_face_id", via);
  }
  assert.deepEqual(w.answered, []);
  assert.equal((await w.say(peer, { type: "answer_approval", terminalId: "m1", requestId: "r1", decision: "deny", via: "tap" })).result?.ok, true);
  w.asks.push(approval("pnpm test"));
  assert.equal((await w.say(peer, { type: "answer_approval", terminalId: "m1", requestId: "r1", decision: "allow_once", via: "tap" })).result?.ok, true);
});

test("introducing a host again replaces its access and its old key", async () => {
  const w = world();
  const { phone, peer } = await introduced(w);
  const renewed = new Peer(peer.macId);
  assert.equal((await w.say(phone, introduction(w, phone, renewed, { grants: PEER_LOOK_GRANTS }))).result?.ok, true);
  renewed.meet(w);
  assert.equal(w.devices.peers().length, 1);
  assert.deepEqual((await w.say(peer, { type: "list_workdesks" })).types, []);
  assert.ok((await w.say(renewed, { type: "list_workdesks" })).types.includes("workdesks"));
});

test("cards and remote keys hold no surprises", () => {
  const card = new Peer().card(0);
  assert.ok(cleanHostCard(card));
  assert.equal(cleanHostCard({ ...card, relayUrl: "http://relay.feynest.test" }), null);
  assert.equal(cleanHostCard({ ...card, relayUrl: "https://a@b.test" }), null);
  assert.equal(cleanHostCard({ ...card, roomId: "short" }), null);
  assert.equal(cleanHostCard({ ...card, macName: "a\nb\u0000c" })!.macName, "a b c");
  assert.notEqual(remoteKey({ hostId: "a/b", workdeskId: "c" }), remoteKey({ hostId: "a", workdeskId: "b", entityId: "c" }));
});
