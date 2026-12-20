import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { RoomCore, type Attachment, type RoomSocket, type RoomStorage } from "../relay/src/core";
import type { PushSender } from "../relay/src/apns";
import { b64urlEncode, idForKey, sha256b64url } from "../relay/src/crypto";
import { helloSigningString, type RelayRole, type RelayServerFrame } from "../shared/relay-protocol";

const subtle = webcrypto.subtle;

interface Key {
  spki: Uint8Array;
  id: string;
  sign(message: string): Promise<string>;
}

async function newKey(): Promise<Key> {
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const spki = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
  return {
    spki,
    id: await idForKey(spki),
    sign: async (message) =>
      b64urlEncode(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(message))),
  };
}

class FakeSocket implements RoomSocket {
  att: Attachment | null = null;
  got: RelayServerFrame[] = [];
  closedWith: number | null = null;
  constructor(private readonly room: Room) {}
  attachment() {
    return this.att;
  }
  attach(a: Attachment) {
    this.att = a;
  }
  send(text: string) {
    this.got.push(JSON.parse(text));
  }
  close(code: number) {
    if (this.closedWith !== null) return;
    this.closedWith = code;
    this.room.sockets = this.room.sockets.filter((s) => s !== this);
    void this.room.core.closed(this);
  }
  last<T extends RelayServerFrame["t"]>(t: T): Extract<RelayServerFrame, { t: T }> | undefined {
    return [...this.got].reverse().find((f) => f.t === t) as Extract<RelayServerFrame, { t: T }> | undefined;
  }
  all<T extends RelayServerFrame["t"]>(t: T): Extract<RelayServerFrame, { t: T }>[] {
    return this.got.filter((f) => f.t === t) as Extract<RelayServerFrame, { t: T }>[];
  }
}

class MapStorage implements RoomStorage {
  data = new Map<string, unknown>();
  async get<T>(key: string) {
    return structuredClone(this.data.get(key)) as T | undefined;
  }
  async put<T>(key: string, value: T) {
    this.data.set(key, structuredClone(value));
  }
  async delete(key: string) {
    return this.data.delete(key);
  }
  async list<T>({ prefix }: { prefix: string }) {
    const out = new Map<string, T>();
    for (const [k, v] of [...this.data].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (k.startsWith(prefix)) out.set(k, structuredClone(v) as T);
    return out;
  }
}

interface Room {
  core: RoomCore;
  sockets: FakeSocket[];
  storage: MapStorage;
  pushes: Array<{ token: string; alert: string }>;
  pushResult: "sent" | "gone";
  clock: { now: number };
}

function newRoom(roomId: string): Room {
  const room = { sockets: [] as FakeSocket[], storage: new MapStorage(), pushes: [], pushResult: "sent", clock: { now: 1_800_000_000_000 } } as unknown as Room;
  const push: PushSender = {
    send: async (target, alert) => {
      room.pushes.push({ token: target.token, alert });
      return room.pushResult;
    },
  };
  room.core = new RoomCore(roomId, room.storage, () => room.sockets, push, () => room.clock.now);
  return room;
}

async function connect(room: Room, key: Key, role: RelayRole, roomId: string, extra: Record<string, unknown> = {}, ts = room.clock.now) {
  const sock = new FakeSocket(room);
  room.sockets.push(sock);
  const sig = await key.sign(helloSigningString({ roomId, role, ts }));
  await room.core.message(sock, JSON.stringify({ t: "hello", v: 1, role, key: b64urlEncode(key.spki), ts, sig, ...extra }));
  return sock;
}

async function say(room: Room, sock: FakeSocket, frame: unknown) {
  await room.core.message(sock, JSON.stringify(frame));
}

async function invite(room: Room, mac: FakeSocket, token = "a-one-time-pairing-token-123456") {
  await say(room, mac, { t: "invite", tokenHash: await sha256b64url(token), expiresAt: room.clock.now + 5 * 60_000 });
  return token;
}

async function setup() {
  const macKey = await newKey();
  const room = newRoom(macKey.id);
  const mac = await connect(room, macKey, "mac", macKey.id);
  return { macKey, room, mac };
}

test("relay: the Mac whose key matches the room gets in", async () => {
  const { mac } = await setup();
  assert.equal(mac.closedWith, null);
  assert.deepEqual(mac.last("welcome"), { t: "welcome", v: 1, role: "mac", id: "mac", devices: [] });
});

test("relay: another key can't claim a Mac's room", async () => {
  const macKey = await newKey();
  const other = await newKey();
  const room = newRoom(macKey.id);
  const sock = await connect(room, other, "mac", macKey.id);
  assert.equal(sock.last("error")?.code, "wrong_room");
  assert.equal(sock.closedWith, 4002);
});

test("relay: a hello signed for another room, an old one, or a bad one is refused", async () => {
  const macKey = await newKey();
  const room = newRoom(macKey.id);
  const otherRoom = await connect(room, macKey, "mac", "x".repeat(43));
  assert.equal(otherRoom.last("error")?.code, "bad_signature");
  const old = await connect(room, macKey, "mac", macKey.id, {}, room.clock.now - 10 * 60_000);
  assert.equal(old.last("error")?.code, "stale_hello");
  const sock = new FakeSocket(room);
  room.sockets.push(sock);
  await say(room, sock, { t: "send", to: "mac", wire: {} });
  assert.equal(sock.last("error")?.code, "bad_hello");
  assert.equal(sock.closedWith, 4002);
});

test("relay: a new phone needs the invite, and the invite works once", async () => {
  const { macKey, room, mac } = await setup();
  const phoneKey = await newKey();
  const early = await connect(room, phoneKey, "device", macKey.id, { invite: "a-one-time-pairing-token-123456" });
  assert.equal(early.last("error")?.code, "not_paired");
  assert.equal(early.closedWith, 4003);

  const token = await invite(room, mac);
  const phone = await connect(room, phoneKey, "device", macKey.id, { invite: token, name: "Shreyansh's iPhone", kind: "phone" });
  assert.equal(phone.closedWith, null);
  assert.equal(phone.last("welcome")?.id, phoneKey.id);
  assert.equal(phone.last("welcome")?.macOnline, true);
  assert.equal(mac.last("device_added")?.device.name, "Shreyansh's iPhone");

  const thief = await newKey();
  const reuse = await connect(room, thief, "device", macKey.id, { invite: token });
  assert.equal(reuse.last("error")?.code, "not_paired");

  // Once paired, the phone comes back with no invite.
  phone.close(1000);
  const back = await connect(room, phoneKey, "device", macKey.id);
  assert.equal(back.closedWith, null);
});

test("relay: an expired invite doesn't work", async () => {
  const { macKey, room, mac } = await setup();
  const token = await invite(room, mac);
  room.clock.now += 11 * 60_000;
  const phone = await connect(room, await newKey(), "device", macKey.id, { invite: token });
  assert.equal(phone.last("error")?.code, "not_paired");
});

async function paired() {
  const base = await setup();
  const phoneKey = await newKey();
  const token = await invite(base.room, base.mac);
  const phone = await connect(base.room, phoneKey, "device", base.macKey.id, { invite: token });
  return { ...base, phoneKey, phone };
}

test("relay: messages pass both ways, marked with who sent them", async () => {
  const { room, mac, phone, phoneKey } = await paired();
  await say(room, phone, { t: "send", to: "mac", wire: { kind: "cmd", n: 1 } });
  assert.deepEqual(mac.last("recv")?.wire, { kind: "cmd", n: 1 });
  assert.equal(mac.last("recv")?.from, phoneKey.id);
  await say(room, mac, { t: "send", to: phoneKey.id, wire: { kind: "evt", n: 2 } });
  assert.deepEqual(phone.last("recv")?.wire, { kind: "evt", n: 2 });
  assert.equal(phone.last("recv")?.from, "mac");
  await say(room, mac, { t: "send", to: "*", wire: { kind: "evt", n: 3 } });
  assert.deepEqual(phone.last("recv")?.wire, { kind: "evt", n: 3 });
});

test("relay: a phone can't send to another phone or act as the Mac", async () => {
  const { room, phone, phoneKey } = await paired();
  await say(room, phone, { t: "send", to: phoneKey.id, wire: {} });
  assert.equal(phone.last("error")?.code, "not_allowed");
  await say(room, phone, { t: "invite", tokenHash: "y".repeat(43), expiresAt: room.clock.now + 1000 });
  assert.equal(phone.last("error")?.code, "not_allowed");
  await say(room, phone, { t: "push", to: "*", alert: "approval" });
  assert.equal(phone.last("error")?.code, "not_allowed");
  assert.equal(room.pushes.length, 0);
});

test("relay: what's sent while the Mac is away waits for it, and live text doesn't", async () => {
  const { macKey, room, mac, phone } = await paired();
  mac.close(1000);
  assert.equal(phone.last("presence")?.online, false);
  await say(room, phone, { t: "send", to: "mac", wire: { n: 1 } });
  await say(room, phone, { t: "send", to: "mac", wire: { typing: true }, queue: false });
  await say(room, phone, { t: "send", to: "mac", wire: { n: 2 } });
  room.clock.now += 60_000;
  const back = await connect(room, macKey, "mac", macKey.id);
  assert.deepEqual(
    back.all("recv").map((f) => f.wire),
    [{ n: 1 }, { n: 2 }],
  );
  assert.equal(phone.last("presence")?.online, true);
  // Delivered once only.
  back.close(1000);
  const again = await connect(room, macKey, "mac", macKey.id);
  assert.equal(again.all("recv").length, 0);
});

test("relay: a phone that was away gets the Mac's messages and when the Mac was last seen", async () => {
  const { macKey, room, mac, phone, phoneKey } = await paired();
  phone.close(1000);
  await say(room, mac, { t: "send", to: "*", wire: { ask: 1 } });
  const seenAt = room.clock.now + 5_000;
  room.clock.now = seenAt;
  mac.close(1000);
  room.clock.now += 5_000;
  const back = await connect(room, phoneKey, "device", macKey.id);
  assert.deepEqual(back.last("recv")?.wire, { ask: 1 });
  assert.equal(back.last("welcome")?.macOnline, false);
  assert.equal(back.last("welcome")?.macSeenAt, seenAt);
});

test("relay: a removed phone is disconnected and can't come back", async () => {
  const { macKey, room, mac, phone, phoneKey } = await paired();
  await say(room, mac, { t: "remove_device", deviceId: phoneKey.id });
  assert.ok(phone.got.some((f) => f.t === "removed"));
  assert.equal(phone.closedWith, 4004);
  const back = await connect(room, phoneKey, "device", macKey.id);
  assert.equal(back.last("error")?.code, "not_paired");
});

test("relay: the Mac can push to phones that gave a token, and a dead token is dropped", async () => {
  const { room, mac, phone } = await paired();
  await say(room, mac, { t: "push", to: "*", alert: "approval" });
  assert.equal(room.pushes.length, 0);
  await say(room, phone, { t: "apns", token: "ab".repeat(32), sandbox: true });
  assert.equal(mac.last("device_added")?.device.push, true);
  await say(room, mac, { t: "push", to: "*", alert: "approval" });
  assert.deepEqual(room.pushes, [{ token: "ab".repeat(32), alert: "approval" }]);
  await say(room, mac, { t: "push", to: "*", alert: "anything you like" });
  assert.equal(mac.last("error")?.code, "bad_frame");
  room.pushResult = "gone";
  await say(room, mac, { t: "push", to: "*", alert: "reply" });
  await say(room, mac, { t: "push", to: "*", alert: "reply" });
  assert.equal(room.pushes.length, 2);
});

test("relay: a second connection from the same Mac replaces the first", async () => {
  const { macKey, room, mac } = await setup();
  const second = await connect(room, macKey, "mac", macKey.id);
  assert.equal(mac.closedWith, 4001);
  assert.equal(second.closedWith, null);
});
