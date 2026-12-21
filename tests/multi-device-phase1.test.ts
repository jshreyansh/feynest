import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MobileBridge, type BridgeChat, type ManagerRef, type WorkdeskRef } from "../electron/mobile-bridge/bridge.ts";
import { hmac as macHmac, keyFromX963, newMacKeyPair, open, seal, x963FromKey } from "../electron/mobile-bridge/device-crypto.ts";
import { DeviceStore, memoryPersistence } from "../electron/mobile-bridge/device-store.ts";
import { newRelayKey } from "../electron/mobile-bridge/relay-identity.ts";
import { MobileService } from "../electron/mobile-bridge/service.ts";
import { apnsSender, type PushSender } from "../relay/src/apns.ts";
import { RoomCore, type Attachment, type RoomSocket, type RoomStorage } from "../relay/src/core.ts";
import {
  pairInviteLink,
  parsePairInvite,
  type MobileTaskSummary,
  type MobileWire,
  type PairInvite,
} from "../shared/mobile-protocol.ts";
import type { PushMeta } from "../shared/relay-protocol.ts";
import { readDeviceRegistry, writeDeviceRegistry } from "../mobile/app/src/link/hostRegistry.ts";
import type { PhoneKeys } from "../mobile/app/src/link/keys.ts";
import { MultiHostManager, scopeKey } from "../mobile/app/src/link/multiHostManager.ts";
import { readPairLink } from "../mobile/app/src/link/pairLink.ts";
import type { Socket } from "../mobile/app/src/link/relay.ts";

const b64url = (b: Buffer) => b.toString("base64url");

class NodePhoneKeys implements PhoneKeys {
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

const timers = {
  setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms).unref(),
  clearTimer: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle() {
  for (let i = 0; i < 10; i++) await tick();
}

interface FakeMacWorld {
  macId: string;
  roomId: string;
  bridge: MobileBridge;
  devices: DeviceStore;
  sent: Array<{ terminalId: string; text: string }>;
  pushes: Array<{ to: string; alert: string; meta?: PushMeta }>;
  apnsFrames: Array<{ token: string | null; sandbox: boolean }>;
  leftCount: number;
  online: boolean;
  setOnline(on: boolean): void;
  invite(): PairInvite;
  socketFactory(): Socket;
}

function createFakeMac(opts: {
  name: string;
  channel?: "dev";
  workdesks: WorkdeskRef[];
  tasksByWorkdesk?: Record<string, MobileTaskSummary[]>;
  now?: () => number;
}): FakeMacWorld {
  const sent: Array<{ terminalId: string; text: string }> = [];
  const pushes: Array<{ to: string; alert: string; meta?: PushMeta }> = [];
  const apnsFrames: Array<{ token: string | null; sandbox: boolean }> = [];
  let leftCount = 0;
  let online = true;
  let activeSock: Socket | null = null;
  const macId = crypto.randomUUID();
  const relayKey = newRelayKey();
  const devices = new DeviceStore(memoryPersistence(), () => ({
    macId,
    macKey: newMacKeyPair(),
    relayKey,
    devices: [],
  }));
  const roomId = devices.roomId;

  const managers: ManagerRef[] = opts.workdesks.flatMap((w) => w.threads.filter((t) => t.isManager));
  const chat: BridgeChat = {
    running: () => true,
    busy: () => false,
    transcript: () => null,
    send: (terminalId, text) => {
      sent.push({ terminalId, text });
      return true;
    },
    interrupt: () => {},
    answer: () => ({ ok: true }),
    answerQuestion: () => ({ ok: true }),
    openAsks: () => [],
    lastReply: () => "Done",
  };

  const bridge = new MobileBridge({
    devices,
    macName: () => opts.name,
    channel: () => opts.channel,
    managers: async () => managers,
    workdesks: async () => opts.workdesks,
    workdeskTasks: (wdId) => opts.tasksByWorkdesk?.[wdId] ?? [],
    workdeskArtifacts: async () => [],
    chat,
    now: opts.now,
    send: (wire: MobileWire) => {
      activeSock?.onmessage?.({ data: JSON.stringify({ t: "recv", from: "mac", wire, at: Date.now() }) });
    },
    push: (to, alert, meta) => {
      pushes.push({ to, alert, meta });
    },
  });

  const world: FakeMacWorld = {
    macId,
    roomId,
    bridge,
    devices,
    sent,
    pushes,
    apnsFrames,
    get leftCount() {
      return leftCount;
    },
    get online() {
      return online;
    },
    setOnline(on: boolean) {
      online = on;
      activeSock?.onmessage?.({ data: JSON.stringify({ t: "presence", id: "mac", online: on, at: (opts.now ?? Date.now)() }) });
    },
    invite() {
      const p = bridge.startPairing();
      const link = pairInviteLink({
        macId,
        macName: opts.name,
        code: p.code,
        roomId,
        invite: "i".repeat(32),
        relayUrl: "https://relay.feynest.test",
        ...(opts.channel === "dev" ? { channel: "dev" } : {}),
      });
      return readPairLink(link)!;
    },
    socketFactory() {
      let devId = "";
      const sock: Socket = {
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        send(text) {
          if (text === "ping") return;
          const frame = JSON.parse(text) as Record<string, unknown>;
          if (frame.t === "hello") {
            const spki = Buffer.from(String(frame.key), "base64url");
            devId = crypto.createHash("sha256").update(spki).digest("base64url");
            queueMicrotask(() => {
              sock.onmessage?.({ data: JSON.stringify({ t: "welcome", v: 1, role: "device", id: devId, macOnline: online }) });
            });
          } else if (frame.t === "apns") {
            apnsFrames.push({ token: frame.token as string | null, sandbox: frame.sandbox === true });
          } else if (frame.t === "leave") {
            leftCount += 1;
          } else if (frame.t === "send" && online) {
            void bridge.handleWire(frame.wire, devId);
          }
        },
        close() {
          if (activeSock === sock) activeSock = null;
        },
      };
      activeSock = sock;
      queueMicrotask(() => sock.onopen?.());
      return sock;
    },
  };
  return world;
}

test("Keychain v1 -> v2 migration preserves legacy PairedMac credentials losslessly", () => {
  const legacy = {
    macId: "mac-legacy-1",
    macName: "Shreyansh MacBook",
    macAgreeKey: "AGREE_KEY_BASE64",
    roomId: "r".repeat(43),
    relayUrl: "https://relay.feynest.si",
  };
  const migrated = readDeviceRegistry(JSON.stringify(legacy), () => "2026-12-21T10:00:00.000Z");
  assert.equal(migrated.schemaVersion, 1);
  assert.equal(migrated.activeDeviceId, "mac-legacy-1");
  assert.equal(migrated.devices.length, 1);
  assert.equal(migrated.devices[0].macId, legacy.macId);
  assert.equal(migrated.devices[0].roomId, legacy.roomId);
  assert.equal(migrated.devices[0].macAgreeKey, legacy.macAgreeKey);
  assert.equal(migrated.devices[0].alertsEnabled, true);
  assert.equal(migrated.devices[0].channel, undefined);

  const roundtrip = readDeviceRegistry(writeDeviceRegistry(migrated));
  assert.deepEqual(roundtrip, migrated);
});

test("pairInviteLink encodes ch=dev only for dev builds and omits it for production builds", () => {
  const prod = pairInviteLink({
    macId: "m1",
    macName: "Personal MacBook",
    code: "ABCD-1234",
    roomId: "a".repeat(43),
    invite: "t".repeat(24),
    relayUrl: "https://relay.feynest.si",
  });
  assert.ok(!prod.includes("ch="));
  assert.equal(parsePairInvite(prod)?.channel, undefined);
  assert.equal(readPairLink(prod)?.channel, undefined);

  const dev = pairInviteLink({
    macId: "m2",
    macName: "Personal MacBook",
    code: "EFGH-5678",
    roomId: "b".repeat(43),
    invite: "u".repeat(24),
    relayUrl: "https://relay.feynest.si",
    channel: "dev",
  });
  assert.ok(dev.includes("ch=dev"));
  assert.equal(parsePairInvite(dev)?.channel, "dev");
  assert.equal(readPairLink(dev)?.channel, "dev");
});

test("MultiHostManager pairs multiple Macs non-destructively, isolates sessions, and supports hierarchical Device -> Workdesk scope", async () => {
  const macPersonal = createFakeMac({
    name: "Personal MacBook",
    workdesks: [
      {
        workdeskId: "wd-feynest",
        name: "Feynest App",
        active: true,
        managerId: "m-feynest",
        folders: [{ folderId: "f1", projectName: "tacit", isPrimary: true }],
        threads: [{ terminalId: "m-feynest", workdeskId: "wd-feynest", workdeskName: "Feynest App", name: "Feynest manager", agent: "antigravity", chat: true, isManager: true }],
        noteCount: 0,
      },
      {
        workdeskId: "wd-site",
        name: "feynest.si Website",
        active: false,
        managerId: "m-site",
        folders: [],
        threads: [{ terminalId: "m-site", workdeskId: "wd-site", workdeskName: "feynest.si Website", name: "Site manager", agent: "claude", chat: true, isManager: true }],
        noteCount: 0,
      },
    ],
    tasksByWorkdesk: {
      "wd-feynest": [{ id: "t-128", n: 128, workdeskId: "wd-feynest", title: "Ship Phase 1", column: "needs", priority: "high", kind: "task", partsDone: 0, partsTotal: 1, doneWhenTotal: 1, doneWhenChecked: 0, openRequests: 1, activeAgents: [], updatedAt: new Date().toISOString() }],
      "wd-site": [{ id: "t-12", n: 12, workdeskId: "wd-site", title: "Sync website", column: "next", priority: "normal", kind: "task", partsDone: 0, partsTotal: 0, doneWhenTotal: 0, doneWhenChecked: 0, openRequests: 0, activeAgents: [], updatedAt: new Date().toISOString() }],
    },
  });

  const macWork = createFakeMac({
    name: "Work MacBook",
    workdesks: [
      {
        workdeskId: "wd-payments",
        name: "Payments API",
        active: true,
        managerId: "m-pay",
        folders: [],
        threads: [{ terminalId: "m-pay", workdeskId: "wd-payments", workdeskName: "Payments API", name: "Payments manager", agent: "codex", chat: true, isManager: true }],
        noteCount: 0,
      },
    ],
    tasksByWorkdesk: {
      "wd-payments": [{ id: "t-42", n: 42, workdeskId: "wd-payments", title: "Approve webhook PR", column: "needs", priority: "high", kind: "task", partsDone: 0, partsTotal: 0, doneWhenTotal: 0, doneWhenChecked: 0, openRequests: 1, activeAgents: [], updatedAt: new Date().toISOString() }],
    },
  });

  const macDev = createFakeMac({
    name: "Personal MacBook",
    channel: "dev",
    workdesks: [
      {
        workdeskId: "wd-dev",
        name: "Tacit Dev",
        active: true,
        managerId: "m-dev",
        folders: [],
        threads: [{ terminalId: "m-dev", workdeskId: "wd-dev", workdeskName: "Tacit Dev", name: "Dev manager", agent: "claude", chat: true, isManager: true }],
        noteCount: 0,
      },
    ],
  });

  const byRoom = new Map<string, FakeMacWorld>([
    [macPersonal.roomId, macPersonal],
    [macWork.roomId, macWork],
    [macDev.roomId, macDev],
  ]);

  const keys = new NodePhoneKeys();
  const mgr = new MultiHostManager({
    keys,
    deviceName: "Shreyansh iPhone",
    pushSandbox: false,
    ...timers,
    connect: (url) => {
      const m = /\/v1\/rooms\/([^/]+)\/connect/.exec(url);
      return byRoom.get(m![1])!.socketFactory();
    },
  });

  mgr.setPushToken("aa".repeat(32), false);

  await mgr.pair(macPersonal.invite());
  await mgr.pair(macWork.invite());
  await mgr.pair(macDev.invite());
  await settle();

  assert.equal(mgr.getState().devices.length, 3);
  assert.equal(mgr.getState().activeDeviceId, macDev.macId);

  // Dev build defaults alertsEnabled to false (never spams pushes), prod Macs default to true.
  const devEntry = mgr.getState().devices.find((d) => d.macId === macDev.macId)!;
  const personalEntry = mgr.getState().devices.find((d) => d.macId === macPersonal.macId)!;
  const workEntry = mgr.getState().devices.find((d) => d.macId === macWork.macId)!;
  assert.equal(devEntry.channel, "dev");
  assert.equal(devEntry.alertsEnabled, false);
  assert.equal(personalEntry.channel, undefined);
  assert.equal(personalEntry.alertsEnabled, true);
  assert.equal(workEntry.alertsEnabled, true);

  // Push tap routing resolves exact device by roomId
  assert.equal(mgr.deviceForRoom(macWork.roomId)?.macId, macWork.macId);

  // Rename alias locally without affecting other devices
  mgr.renameDevice(macWork.macId, "Office M3 Pro");
  assert.equal(mgr.getState().devices.find((d) => d.macId === macWork.macId)?.displayName, "Office M3 Pro");

  // Hierarchical Device -> Workdesk multi-select across Personal (1/2) + Work (1/1)
  mgr.setScopeCurrent();
  mgr.toggleScopeWorkdesk(macDev.macId, "wd-dev"); // uncheck dev
  mgr.toggleScopeWorkdesk(macPersonal.macId, "wd-feynest");
  mgr.toggleScopeDevice(macWork.macId);
  mgr.loadScopeTasks();
  await settle();

  const scoped = mgr.scopedTasks();
  assert.equal(scoped.loaded, true);
  assert.deepEqual(
    scoped.items.map((t) => `${t.deviceName}:${t.id}`).sort(),
    ["Office M3 Pro:t-42", "Personal MacBook:t-128"],
  );
  assert.equal(mgr.getState().hubScope[scopeKey(macPersonal.macId, "wd-site")], undefined);

  // Two-sided disconnect on Dev Mac leaves Personal & Work Macs untouched
  await mgr.disconnectDevice(macDev.macId);
  await settle();
  assert.equal(macDev.leftCount, 1);
  assert.equal(macDev.devices.list().length, 0);
  assert.equal(mgr.getState().devices.length, 2);
  assert.equal(mgr.getState().activeDeviceId, macPersonal.macId);

  mgr.disconnect();
});

test("Sleeping-Mac >2 min fix holds offline sends locally and stamps fresh timestamp on wake", async () => {
  let clock = Date.parse("2026-12-21T12:00:00.000Z");
  const now = () => clock;
  const mac = createFakeMac({
    name: "Personal MacBook",
    now,
    workdesks: [
      {
        workdeskId: "w1",
        name: "Feynest App",
        active: true,
        managerId: "m1",
        folders: [],
        threads: [{ terminalId: "m1", workdeskId: "w1", workdeskName: "Feynest App", name: "Feynest manager", agent: "claude", chat: true, isManager: true }],
        noteCount: 0,
      },
    ],
  });

  const keys = new NodePhoneKeys();
  const mgr = new MultiHostManager({
    keys,
    deviceName: "iPhone",
    pushSandbox: false,
    now,
    ...timers,
    connect: () => mac.socketFactory(),
  });
  await mgr.pair(mac.invite());
  await settle();

  // Mac goes to sleep
  mac.setOnline(false);
  assert.equal(mgr.getState().macOnline, false);

  // User types a message while Mac sleeps
  assert.equal(mgr.say("m1", "Deploy after tests pass", "typed"), true);
  const pending1 = mgr.chat("m1").pending;
  assert.equal(pending1.length, 1);
  assert.equal(pending1[0].state, "waiting");
  assert.equal(mac.sent.length, 0);

  // User can edit the waiting offline message before wake
  assert.equal(mgr.editPending("m1", pending1[0].localId, "Run tests and deploy"), true);

  // 15 minutes pass (well past the 2-min clockSkewMs window!)
  clock += 15 * 60_000;
  mac.setOnline(true);
  await settle();

  // Message arrives with a fresh timestamp and succeeds cleanly
  assert.equal(mac.sent.length, 1);
  assert.equal(mac.sent[0].text, "Run tests and deploy");

  mgr.disconnect();
});

test("Rich contextual & collapsed push notifications carry Device · Workdesk, apns-collapse-id, and roomId + terminalId", async () => {
  const requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const sender = apnsSender(
    { APNS_KEY_P8: pem, APNS_KEY_ID: "KID123", APNS_TEAM_ID: "TEAM123", APNS_TOPIC: "com.feynest.mobile" },
    (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return new Response("", { status: 200 });
    }) as typeof fetch,
  );

  const roomId = "x".repeat(43);
  const result = await sender.send(
    { token: "ab".repeat(32), sandbox: false },
    "approval",
    roomId,
    {
      title: "Work MacBook · Payments API",
      body: "Claude needs approval · Bash",
      collapseId: "ask:term-42",
      threadId: "term-42",
      terminalId: "term-42",
    },
  );
  assert.equal(result, "sent");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers["apns-collapse-id"], "ask:term-42");
  const aps = requests[0].body.aps as { alert: { title: string; body: string }; "thread-id": string };
  assert.equal(aps.alert.title, "Work MacBook · Payments API");
  assert.equal(aps.alert.body, "Claude needs approval · Bash");
  assert.equal(aps["thread-id"], "term-42");
  assert.deepEqual(requests[0].body.feynest, { kind: "approval", roomId, terminalId: "term-42" });
});

test("RoomCore handles device leave (two-sided disconnect) and clearing APNs token with null", async () => {
  const store = new Map<string, unknown>();
  const storage: RoomStorage = {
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
  const sockets: RoomSocket[] = [];
  const sentPushes: number[] = [];
  const push: PushSender = {
    async send() {
      sentPushes.push(1);
      return "sent";
    },
  };
  const macKey = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const macSpki = macKey.publicKey.export({ type: "spki", format: "der" });
  const roomId = crypto.createHash("sha256").update(macSpki).digest("base64url");
  const core = new RoomCore(roomId, storage, () => sockets, push);

  const makeSock = () => {
    let att: Attachment | null = null;
    const frames: Array<Record<string, unknown>> = [];
    let closed = false;
    const sock: RoomSocket = {
      attachment: () => att,
      attach: (a) => {
        att = a;
      },
      send: (t) => frames.push(JSON.parse(t)),
      close: () => {
        closed = true;
      },
    };
    sockets.push(sock);
    return { sock, frames, isClosed: () => closed };
  };

  const sign = (key: crypto.KeyObject, role: string, ts: number) =>
    crypto.sign("sha256", Buffer.from(["feynest-relay-hello-v1", roomId, role, String(ts)].join("\n")), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");

  const mac = makeSock();
  const ts = Date.now();
  await core.message(mac.sock, JSON.stringify({ t: "hello", v: 1, role: "mac", key: macSpki.toString("base64url"), ts, sig: sign(macKey.privateKey, "mac", ts) }));
  const invite = "z".repeat(24);
  const hash = crypto.createHash("sha256").update(invite).digest("base64url");
  await core.message(mac.sock, JSON.stringify({ t: "invite", tokenHash: hash, expiresAt: ts + 60_000 }));

  const phoneKey = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const phoneSpki = phoneKey.publicKey.export({ type: "spki", format: "der" });
  const phoneId = crypto.createHash("sha256").update(phoneSpki).digest("base64url");
  const phone = makeSock();
  await core.message(phone.sock, JSON.stringify({ t: "hello", v: 1, role: "device", key: phoneSpki.toString("base64url"), ts, sig: sign(phoneKey.privateKey, "device", ts), invite, name: "iPhone" }));

  // Save token then clear it with null -> no push sent
  await core.message(phone.sock, JSON.stringify({ t: "apns", token: "ab".repeat(32), sandbox: false }));
  await core.message(phone.sock, JSON.stringify({ t: "apns", token: null, sandbox: false }));
  await core.message(mac.sock, JSON.stringify({ t: "push", to: "*", alert: "reply" }));
  assert.equal(sentPushes.length, 0);

  // Phone sends leave -> Mac gets device_removed and phone socket closes
  await core.message(phone.sock, JSON.stringify({ t: "leave" }));
  assert.equal(phone.isClosed(), true);
  assert.equal(mac.frames.some((f) => f.t === "device_removed" && f.id === phoneId), true);
  assert.equal(await storage.get(`dev:${phoneId}`), undefined);
});

test("MobileService persists editable 'This Mac's name' across restarts and updates pairing QR", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-mac-name-"));
  try {
    const makeSvc = () =>
      new MobileService({
        dir,
        secrets: null,
        relay: () => ({ url: "https://relay.feynest.si" }),
        managers: async () => [],
        chat: {
          running: () => false,
          busy: () => false,
          transcript: () => null,
          send: () => false,
          interrupt: () => {},
          answer: () => ({ ok: false, reason: "gone" }),
          answerQuestion: () => ({ ok: false, reason: "gone" }),
          openAsks: () => [],
          lastReply: () => null,
        },
        changed: () => {},
      });

    const svc1 = makeSvc();
    svc1.setMacName("Work MacBook");
    assert.equal(svc1.status().macName, "Work MacBook");
    const pairing = svc1.startPairing().pairing!;
    assert.equal(parsePairInvite(pairing.link)?.macName, "Work MacBook");

    // Re-instantiate from disk: custom Mac name persists
    const svc2 = makeSvc();
    assert.equal(svc2.status().macName, "Work MacBook");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
