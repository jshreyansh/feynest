import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { apnsSender, type PushResult, type PushSender, type PushTarget } from "../relay/src/apns.ts";
import { RoomCore, type Attachment, type RoomSocket, type RoomStorage } from "../relay/src/core.ts";
import type { PushAlert, PushMeta } from "../shared/relay-protocol.ts";

const TOKEN = "ab".repeat(32);
const VOIP = "cd".repeat(32);

function memoryStorage(): RoomStorage & { store: Map<string, unknown> } {
  const store = new Map<string, unknown>();
  return {
    store,
    async get<T>(k: string) {
      return store.get(k) as T | undefined;
    },
    async put(k: string, v: unknown) {
      store.set(k, v);
    },
    async delete(k: string) {
      return store.delete(k);
    },
    async list<T>(opts: { prefix: string }) {
      const m = new Map<string, T>();
      for (const [k, v] of store) if (k.startsWith(opts.prefix)) m.set(k, v as T);
      return m;
    },
  };
}

type Call = { kind: "alert" | "voip"; token: string; alert: PushAlert; meta?: PushMeta };

/** A paired room with one phone, and a push sender that records what it was asked to send. */
async function room(opts: { voipResult?: PushResult; alertResult?: PushResult; noVoip?: boolean } = {}) {
  const storage = memoryStorage();
  const sockets: RoomSocket[] = [];
  const calls: Call[] = [];
  const push: PushSender = {
    async send(target: PushTarget, alert: PushAlert, _roomId: string, meta?: PushMeta) {
      calls.push({ kind: "alert", token: target.token, alert, meta });
      return opts.alertResult ?? "sent";
    },
    ...(opts.noVoip
      ? {}
      : {
          async sendVoip(target: PushTarget, alert: PushAlert, _roomId: string, meta?: PushMeta) {
            calls.push({ kind: "voip", token: target.token, alert, meta });
            return opts.voipResult ?? "sent";
          },
        }),
  };
  const macKey = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const macSpki = macKey.publicKey.export({ type: "spki", format: "der" });
  const roomId = crypto.createHash("sha256").update(macSpki).digest("base64url");
  const core = new RoomCore(roomId, storage, () => sockets, push);

  const makeSock = () => {
    let att: Attachment | null = null;
    const frames: Array<Record<string, unknown>> = [];
    const sock: RoomSocket = {
      attachment: () => att,
      attach: (a) => {
        att = a;
      },
      send: (t) => frames.push(JSON.parse(t)),
      close: () => {},
    };
    sockets.push(sock);
    return { sock, frames };
  };
  const sign = (key: crypto.KeyObject, role: string, ts: number) =>
    crypto.sign("sha256", Buffer.from(["feynest-relay-hello-v1", roomId, role, String(ts)].join("\n")), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");

  const mac = makeSock();
  const ts = Date.now();
  await core.message(mac.sock, JSON.stringify({ t: "hello", v: 1, role: "mac", key: macSpki.toString("base64url"), ts, sig: sign(macKey.privateKey, "mac", ts) }));
  const invite = "z".repeat(24);
  await core.message(mac.sock, JSON.stringify({ t: "invite", tokenHash: crypto.createHash("sha256").update(invite).digest("base64url"), expiresAt: ts + 60_000 }));

  const phoneKey = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const phoneSpki = phoneKey.publicKey.export({ type: "spki", format: "der" });
  const phoneId = crypto.createHash("sha256").update(phoneSpki).digest("base64url");
  const phone = makeSock();
  await core.message(phone.sock, JSON.stringify({ t: "hello", v: 1, role: "device", key: phoneSpki.toString("base64url"), ts, sig: sign(phoneKey.privateKey, "device", ts), invite, name: "iPhone" }));

  const fromPhone = (frame: unknown) => core.message(phone.sock, JSON.stringify(frame));
  const fromMac = (frame: unknown) => core.message(mac.sock, JSON.stringify(frame));
  const device = () => storage.store.get(`dev:${phoneId}`) as { apns?: PushTarget; voip?: PushTarget } | undefined;
  return { core, calls, phone, mac, fromPhone, fromMac, device, phoneId };
}

test("voip: the phone saves a VoIP token, a bad one is refused, null clears it", async () => {
  const r = await room();
  await r.fromPhone({ t: "apns_voip", token: VOIP.toUpperCase(), sandbox: true });
  assert.deepEqual(r.device()?.voip, { token: VOIP, sandbox: true });

  await r.fromPhone({ t: "apns_voip", token: "not-hex!", sandbox: false });
  assert.equal(r.phone.frames.some((f) => f.t === "error" && f.code === "bad_frame"), true);
  assert.deepEqual(r.device()?.voip, { token: VOIP, sandbox: true }, "a bad token leaves the saved one alone");

  await r.fromPhone({ t: "apns_voip", token: "ab", sandbox: false });
  assert.deepEqual(r.device()?.voip, { token: VOIP, sandbox: true }, "too short is refused");

  await r.fromPhone({ t: "apns_voip", token: null, sandbox: false });
  assert.equal(r.device()?.voip, undefined);
});

test("voip: only a device registers one; the Mac can't", async () => {
  const r = await room();
  await r.fromMac({ t: "apns_voip", token: VOIP, sandbox: false });
  assert.equal(r.mac.frames.some((f) => f.t === "error" && f.code === "not_allowed"), true);
  assert.equal(r.device()?.voip, undefined);
});

test("voip: leaving or being removed forgets the VoIP token with the device", async () => {
  const a = await room();
  await a.fromPhone({ t: "apns_voip", token: VOIP, sandbox: false });
  await a.fromPhone({ t: "leave" });
  assert.equal(a.device(), undefined);
  await a.fromMac({ t: "push", to: "*", alert: "question" });
  assert.equal(a.calls.length, 0);

  const b = await room();
  await b.fromPhone({ t: "apns_voip", token: VOIP, sandbox: false });
  await b.fromMac({ t: "remove_device", deviceId: b.phoneId });
  assert.equal(b.device(), undefined);
  await b.fromMac({ t: "push", to: "*", alert: "approval" });
  assert.equal(b.calls.length, 0);
});

test("voip: questions and approvals ring, with no second banner when the ring went", async () => {
  for (const alert of ["question", "approval"] as const) {
    const r = await room();
    await r.fromPhone({ t: "apns", token: TOKEN, sandbox: false });
    await r.fromPhone({ t: "apns_voip", token: VOIP, sandbox: false });
    await r.fromMac({ t: "push", to: "*", alert, title: "Work Mac · Tacit", callerName: "Claude · Tacit", terminalId: "term-1" });
    assert.equal(r.calls.length, 1, alert);
    assert.equal(r.calls[0].kind, "voip");
    assert.equal(r.calls[0].token, VOIP);
    assert.equal(r.calls[0].meta?.callerName, "Claude · Tacit");
  }
});

test("voip: a finished reply never rings, it is always an ordinary alert", async () => {
  const r = await room();
  await r.fromPhone({ t: "apns", token: TOKEN, sandbox: false });
  await r.fromPhone({ t: "apns_voip", token: VOIP, sandbox: false });
  await r.fromMac({ t: "push", to: "*", alert: "reply", callerName: "Claude · Tacit" });
  assert.deepEqual(r.calls.map((c) => c.kind), ["alert"]);
  assert.equal(r.calls[0].token, TOKEN);

  // Even a phone with only a VoIP token gets nothing for a reply, not a ring.
  const v = await room();
  await v.fromPhone({ t: "apns_voip", token: VOIP, sandbox: false });
  await v.fromMac({ t: "push", to: "*", alert: "reply" });
  assert.equal(v.calls.length, 0);
});

test("voip: no VoIP token, or a sender without VoIP, sends the ordinary alert as before", async () => {
  const r = await room();
  await r.fromPhone({ t: "apns", token: TOKEN, sandbox: false });
  await r.fromMac({ t: "push", to: "*", alert: "question" });
  assert.deepEqual(r.calls.map((c) => c.kind), ["alert"]);

  const old = await room({ noVoip: true });
  await old.fromPhone({ t: "apns", token: TOKEN, sandbox: false });
  await old.fromPhone({ t: "apns_voip", token: VOIP, sandbox: false });
  await old.fromMac({ t: "push", to: "*", alert: "approval" });
  assert.deepEqual(old.calls.map((c) => c.kind), ["alert"]);
});

test("voip: a dead VoIP token is forgotten and the alert still goes", async () => {
  const r = await room({ voipResult: "gone" });
  await r.fromPhone({ t: "apns", token: TOKEN, sandbox: false });
  await r.fromPhone({ t: "apns_voip", token: VOIP, sandbox: false });
  await r.fromMac({ t: "push", to: "*", alert: "approval" });
  assert.deepEqual(r.calls.map((c) => c.kind), ["voip", "alert"]);
  assert.equal(r.device()?.voip, undefined);
  assert.deepEqual(r.device()?.apns, { token: TOKEN, sandbox: false }, "the alert token stays");
});

test("voip: a failed or switched-off ring falls back to the alert and keeps the token", async () => {
  for (const voipResult of ["failed", "off"] as const) {
    const r = await room({ voipResult });
    await r.fromPhone({ t: "apns", token: TOKEN, sandbox: false });
    await r.fromPhone({ t: "apns_voip", token: VOIP, sandbox: false });
    await r.fromMac({ t: "push", to: "*", alert: "question" });
    assert.deepEqual(r.calls.map((c) => c.kind), ["voip", "alert"], voipResult);
    assert.deepEqual(r.device()?.voip, { token: VOIP, sandbox: false });
  }
});

test("voip: a dead alert token after a failed ring is cleared without losing the VoIP one", async () => {
  const r = await room({ voipResult: "failed", alertResult: "gone" });
  await r.fromPhone({ t: "apns", token: TOKEN, sandbox: false });
  await r.fromPhone({ t: "apns_voip", token: VOIP, sandbox: false });
  await r.fromMac({ t: "push", to: "*", alert: "question" });
  assert.equal(r.device()?.apns, undefined);
  assert.deepEqual(r.device()?.voip, { token: VOIP, sandbox: false });
});

// ── The sender ───────────────────────────────────────────────────────

function recordingSender(status = 200, reason = "") {
  const requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const sender = apnsSender(
    { APNS_KEY_P8: pem, APNS_KEY_ID: "KID123", APNS_TEAM_ID: "TEAM123", APNS_TOPIC: "com.feynest.mobile" },
    (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string>, body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response(reason, { status });
    }) as typeof fetch,
  );
  return { sender, requests };
}

test("voip sender: PushKit headers, the same key, and a payload with no message text", async () => {
  const { sender, requests } = recordingSender();
  const roomId = "r".repeat(43);
  const result = await sender.sendVoip!({ token: VOIP, sandbox: true }, "approval", roomId, {
    title: "Work Mac · Tacit",
    body: "Claude needs approval · Bash rm -rf build",
    callerName: "Claude · Tacit",
    terminalId: "term-7",
    collapseId: "ask:term-7",
  });
  assert.equal(result, "sent");
  assert.equal(requests.length, 1);
  const req = requests[0];
  assert.equal(req.url, `https://api.sandbox.push.apple.com/3/device/${VOIP}`);
  assert.equal(req.headers["apns-topic"], "com.feynest.mobile.voip");
  assert.equal(req.headers["apns-push-type"], "voip");
  assert.equal(req.headers["apns-priority"], "10");
  assert.equal(req.headers["apns-expiration"], "0");
  assert.match(req.headers.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  assert.equal(req.headers["apns-collapse-id"], undefined);
  assert.deepEqual(req.body, { feynest: { kind: "approval", roomId, callerName: "Claude · Tacit", terminalId: "term-7" } });
  assert.equal(JSON.stringify(req.body).includes("Bash"), false, "the action summary never rides a ring");
});

test("voip sender: the caller falls back to the title, then a fixed name, and is kept short", async () => {
  const { sender, requests } = recordingSender();
  await sender.sendVoip!({ token: VOIP, sandbox: false }, "question", "room", { title: "Work Mac · Tacit" });
  await sender.sendVoip!({ token: VOIP, sandbox: false }, "question", "room");
  await sender.sendVoip!({ token: VOIP, sandbox: false }, "question", "room", { callerName: `Claude\n${"x".repeat(100)}` });
  const names = requests.map((r) => (r.body.feynest as { callerName: string }).callerName);
  assert.equal(names[0], "Work Mac · Tacit");
  assert.equal(names[1], "Feynest Agent");
  assert.equal(names[2].length, 60);
  assert.equal(names[2].includes("\n"), false);
  assert.equal(requests[0].url.startsWith("https://api.push.apple.com/"), true);
});

test("voip sender: never rings for a reply", async () => {
  const { sender, requests } = recordingSender();
  assert.equal(await sender.sendVoip!({ token: VOIP, sandbox: false }, "reply", "room"), "failed");
  assert.equal(requests.length, 0);
});

test("voip sender: Apple's answers map to sent, gone and failed; no key means off", async () => {
  assert.equal(await recordingSender(410).sender.sendVoip!({ token: VOIP, sandbox: false }, "question", "room"), "gone");
  assert.equal(await recordingSender(400, '{"reason":"BadDeviceToken"}').sender.sendVoip!({ token: VOIP, sandbox: false }, "question", "room"), "gone");
  assert.equal(await recordingSender(400, '{"reason":"DeviceTokenNotForTopic"}').sender.sendVoip!({ token: VOIP, sandbox: false }, "question", "room"), "gone");
  assert.equal(await recordingSender(500).sender.sendVoip!({ token: VOIP, sandbox: false }, "question", "room"), "failed");
  const off = apnsSender({}, (async () => {
    throw new Error("must not be called");
  }) as typeof fetch);
  assert.equal(await off.sendVoip!({ token: VOIP, sandbox: false }, "approval", "room"), "off");
});

test("alert sender: unchanged headers and payload after the shared post", async () => {
  const { sender, requests } = recordingSender();
  await sender.send({ token: TOKEN, sandbox: false }, "reply", "room", { collapseId: "reply:t" });
  const req = requests[0];
  assert.equal(req.headers["apns-topic"], "com.feynest.mobile");
  assert.equal(req.headers["apns-push-type"], "alert");
  assert.equal(req.headers["apns-collapse-id"], "reply:t");
  assert.equal(req.headers["apns-expiration"], undefined);
  assert.equal(req.headers["content-type"], "application/json");
  assert.equal((req.body.aps as { "interruption-level": string })["interruption-level"], "active");
});
