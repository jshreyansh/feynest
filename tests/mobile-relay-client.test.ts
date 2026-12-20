import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { RelayClient, type SocketLike } from "../electron/mobile-bridge/relay-client.ts";
import { inviteHash, newRelayKey, relayIdFor } from "../electron/mobile-bridge/relay-identity.ts";
import { helloSigningString, type RelayClientFrame } from "../shared/relay-protocol.ts";
import type { MobileWire } from "../shared/mobile-protocol.ts";

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  handlers: Record<string, Array<(arg?: unknown) => void>> = {};
  constructor(readonly url: string) {}
  on(event: string, fn: (arg?: never) => void) {
    (this.handlers[event] ??= []).push(fn as (arg?: unknown) => void);
    return this;
  }
  emit(event: string, arg?: unknown) {
    for (const fn of this.handlers[event] ?? []) fn(arg);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  frames(): RelayClientFrame[] {
    return this.sent.filter((s) => s !== "ping").map((s) => JSON.parse(s) as RelayClientFrame);
  }
  openNow() {
    this.readyState = 1;
    this.emit("open");
  }
  welcome() {
    this.emit("message", JSON.stringify({ t: "welcome", v: 1, role: "mac", id: "mac", devices: [{ id: "phone-1", name: "iPhone", kind: "phone", addedAt: 1, online: true, push: true }] }));
  }
}

function setup() {
  const key = newRelayKey();
  const sockets: FakeSocket[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const got: Array<{ wire: unknown; from: string }> = [];
  const client = new RelayClient({
    config: () => ({ url: "https://relay.example" }),
    key: () => key,
    onWire: (wire, from) => got.push({ wire, from }),
    connect: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    setTimeout: (fn, ms) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    clearTimeout: (h) => {
      const i = timers.indexOf(h as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  return { key, client, sockets, timers, got };
}

const evt = (to: string): MobileWire => ({ kind: "evt", to, box: { iv: "aXY=", ct: "Y3Q=" } });

test("relay client: opens the Mac's own room with a signed hello", async () => {
  const { key, client, sockets } = setup();
  await client.start();
  const roomId = relayIdFor(key.publicKey);
  assert.equal(sockets[0]!.url, `wss://relay.example/v1/rooms/${roomId}/connect`);
  sockets[0]!.openNow();
  const hello = sockets[0]!.frames()[0]!;
  assert.equal(hello.t, "hello");
  if (hello.t !== "hello") return;
  assert.equal(hello.role, "mac");
  assert.equal(hello.key, key.publicKey);
  const publicKey = crypto.createPublicKey({ key: Buffer.from(key.publicKey, "base64url"), format: "der", type: "spki" });
  const ok = crypto.verify(
    "sha256",
    Buffer.from(helloSigningString({ roomId, role: "mac", ts: hello.ts })),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(hello.sig, "base64url"),
  );
  assert.ok(ok);
  assert.equal(client.current, "connecting");
});

test("relay client: holds messages until the room welcomes it, but drops live text", async () => {
  const { client, sockets } = setup();
  await client.start();
  const s = sockets[0]!;
  s.openNow();
  client.invite("token-from-the-qr-code-1234", 123);
  client.send(evt("phone-1"));
  client.send(evt("phone-1"), { live: true });
  client.push("*", "approval");
  assert.equal(s.frames().length, 1);
  s.welcome();
  assert.equal(client.current, "live");
  assert.ok(client.online("phone-1"));
  const [, invite, send] = s.frames();
  assert.deepEqual(invite, { t: "invite", tokenHash: inviteHash("token-from-the-qr-code-1234"), expiresAt: 123 });
  assert.deepEqual(send, { t: "send", to: "phone-1", wire: evt("phone-1") });
  assert.equal(s.frames().length, 3);
});

test("relay client: addresses each message, and passes on who sent what", async () => {
  const { client, sockets, got } = setup();
  await client.start();
  const s = sockets[0]!;
  s.openNow();
  s.welcome();
  client.send(evt("phone-1"), { live: true });
  client.send({ kind: "pair_result", deviceId: "phone-2", ok: false, reason: "bad_code" });
  client.removeDevice("phone-2");
  const frames = s.frames().slice(1);
  assert.deepEqual(frames[0], { t: "send", to: "phone-1", wire: evt("phone-1"), queue: false });
  assert.equal(frames[1]?.t === "send" && frames[1].to, "phone-2");
  assert.deepEqual(frames[2], { t: "remove_device", deviceId: "phone-2" });
  s.emit("message", JSON.stringify({ t: "recv", from: "phone-1", wire: { kind: "cmd" }, at: 1 }));
  assert.deepEqual(got, [{ wire: { kind: "cmd" }, from: "phone-1" }]);
  s.emit("message", JSON.stringify({ t: "presence", id: "phone-1", online: false, at: 2 }));
  assert.equal(client.online("phone-1"), false);
});

test("relay client: reconnects after a drop, and stops for good when stopped", async () => {
  const { client, sockets, timers } = setup();
  await client.start();
  sockets[0]!.openNow();
  sockets[0]!.welcome();
  sockets[0]!.emit("close", 1006);
  assert.equal(client.current, "connecting");
  const retry = timers.find((t) => t.ms === 1000);
  assert.ok(retry);
  retry!.fn();
  assert.equal(sockets.length, 2);
  await client.stop();
  assert.equal(client.current, "off");
  sockets[1]!.emit("close", 1000);
  assert.equal(sockets.length, 2);
});

test("relay client: with no relay set it says so and doesn't connect", async () => {
  const client = new RelayClient({ config: () => null, key: newRelayKey, onWire: () => {}, connect: () => assert.fail("no connect") });
  await client.start();
  assert.equal(client.current, "not_configured");
});
