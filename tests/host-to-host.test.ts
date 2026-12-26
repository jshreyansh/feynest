import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hmac as macHmac, keyFromX963, open, seal, x963FromKey } from "../electron/mobile-bridge/device-crypto.ts";
import type { SocketLike } from "../electron/mobile-bridge/relay-client.ts";
import { MobileService } from "../electron/mobile-bridge/service.ts";
import type { PhoneKeys } from "../mobile/app/src/link/keys.ts";
import { MultiHostManager } from "../mobile/app/src/link/multiHostManager.ts";
import { readPairLink } from "../mobile/app/src/link/pairLink.ts";
import type { Socket } from "../mobile/app/src/link/relay.ts";
import { RoomCore, type Attachment, type RoomSocket, type RoomStorage } from "../relay/src/core.ts";
import { MultiDeviceUsageAggregator, createRemoteHostsUsageAdapter } from "../electron/usage-relay.ts";
import { PEER_LOOK_GRANTS, type RemoteEvent, type RemoteHost } from "../shared/host-protocol.ts";
import { USAGE_RELAY_VERSION, type UsageRelaySnapshotV1 } from "../shared/usage-relay.ts";

/** Two real Feynest hosts and a real phone link, on the real relay room code. Only the sockets are in memory. */

const RELAY = "https://relay.feynest.test";
const b64url = (b: Buffer) => b.toString("base64url");

class MapStorage implements RoomStorage {
  data = new Map<string, unknown>();
  async get<T>(k: string) {
    return structuredClone(this.data.get(k)) as T | undefined;
  }
  async put<T>(k: string, v: T) {
    this.data.set(k, structuredClone(v));
  }
  async delete(k: string) {
    return this.data.delete(k);
  }
  async list<T>({ prefix }: { prefix: string }) {
    return new Map([...this.data].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T]));
  }
}

interface End {
  open(): void;
  message(text: string): void;
  closed(code: number): void;
}

class Relay {
  private rooms = new Map<string, { core: RoomCore; sockets: RoomSocket[] }>();
  /** Every frame a client sent, with its room: what someone running the relay would see. */
  readonly seen: Array<{ room: string; text: string; say: (text: string) => void }> = [];

  private room(id: string) {
    let room = this.rooms.get(id);
    if (!room) {
      const sockets: RoomSocket[] = [];
      room = { sockets, core: new RoomCore(id, new MapStorage(), () => sockets, { send: async () => "sent" }) };
      this.rooms.set(id, room);
    }
    return room;
  }

  join(url: string, end: End) {
    const id = /\/v1\/rooms\/([^/]+)\/connect/.exec(url)![1];
    const room = this.room(id);
    let att: Attachment | null = null;
    let open = true;
    let queue = Promise.resolve();
    const shut = (code: number) => {
      if (!open) return;
      open = false;
      room.sockets.splice(room.sockets.indexOf(sock), 1);
      void room.core.closed(sock);
      setImmediate(() => end.closed(code));
    };
    const sock: RoomSocket = {
      attachment: () => att,
      attach: (a) => void (att = a),
      send: (text) => void setImmediate(() => end.message(text)),
      close: (code) => shut(code),
    };
    room.sockets.push(sock);
    setImmediate(() => end.open());
    const say = (text: string) => {
      if (text === "ping") return;
      queue = queue.then(async () => {
        if (open) await room.core.message(sock, text);
      });
    };
    return {
      isOpen: () => open,
      send: (text: string) => {
        this.seen.push({ room: id, text, say });
        say(text);
      },
      // What was already sent still goes.
      close: (code: number) => void (queue = queue.then(() => shut(code))),
    };
  }

  forHost = (url: string): SocketLike => {
    const on: Record<string, (arg?: unknown) => void> = {};
    const conn = this.join(url, { open: () => on.open?.(), message: (t) => on.message?.(t), closed: (c) => on.close?.(c) });
    return {
      get readyState() {
        return conn.isOpen() ? 1 : 3;
      },
      send: conn.send,
      close: (code = 1000) => conn.close(code),
      on(event: string, fn: (...args: never[]) => void) {
        on[event] = fn as (arg?: unknown) => void;
        return this;
      },
    };
  };

  forPhone = (url: string): Socket => {
    const sock: Socket = { onopen: null, onmessage: null, onclose: null, onerror: null, send: (t) => conn.send(t), close: () => conn.close(1000) };
    const conn = this.join(url, { open: () => sock.onopen?.(), message: (data) => sock.onmessage?.({ data }), closed: (code) => sock.onclose?.({ code }) });
    return sock;
  };
}

class Keys implements PhoneKeys {
  readonly relay = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly agree = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly faceId = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly sessions = new Map<string, Buffer>();
  readonly prompts: string[] = [];
  faceIdWorks = true;
  stored: string | null = null;
  seqs = new Map<string, number>();
  deviceId = () => b64url(crypto.createHash("sha256").update(this.relay.publicKey.export({ type: "spki", format: "der" })).digest());
  relayPublicKey = () => b64url(this.relay.publicKey.export({ type: "spki", format: "der" }));
  relaySign = (m: string) => b64url(crypto.sign("sha256", Buffer.from(m), { key: this.relay.privateKey, dsaEncoding: "ieee-p1363" }));
  agreePublicKey = () => x963FromKey(this.agree.publicKey);
  faceIdPublicKey = () => x963FromKey(this.faceId.publicKey);
  async signWithFaceId(message: string, reason: string) {
    this.prompts.push(reason);
    if (!this.faceIdWorks) throw new Error("cancelled");
    return crypto.sign("sha256", Buffer.from(message), this.faceId.privateKey).toString("base64");
  }
  openSession(macId: string, macAgreeKey: string) {
    const secret = crypto.diffieHellman({ privateKey: this.agree.privateKey, publicKey: keyFromX963(macAgreeKey) });
    this.sessions.set(macId, Buffer.from(crypto.hkdfSync("sha256", secret, Buffer.from(`${macId}\n${this.deviceId()}`), Buffer.from("feynest-mobile-v1"), 32)));
    return true;
  }
  closeSession = (macId: string) => void this.sessions.delete(macId);
  seal = (macId: string, plaintext: string) => seal(this.sessions.get(macId)!, plaintext);
  open = (macId: string, box: { iv: string; ct: string }) => (this.sessions.has(macId) ? open(this.sessions.get(macId)!, box) : null);
  hmac = (code: string, message: string) => macHmac(code, message);
  pairedMac = () => this.stored;
  setPairedMac = (json: string) => void (this.stored = json);
  clearPairedMac = () => void (this.stored = null);
  nextSeq(macId: string) {
    const n = (this.seqs.get(macId) ?? 0) + 1;
    this.seqs.set(macId, n);
    return n;
  }
  resetSeq = (macId: string) => void this.seqs.set(macId, 0);
}

async function until(what: string, ok: () => boolean, ms = 8_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`never: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

function host(relay: Relay, dir: string, name: string) {
  const sent: string[] = [];
  const events: Array<{ hostId: string; event: RemoteEvent }> = [];
  const eventListeners = new Set<(hostId: string, event: RemoteEvent) => void>();
  const workdeskId = "wd-1"; // The same id on both: only the host tells them apart.
  let service!: MobileService;
  const usageCost = name === "Work" ? 25.0 : 12.5;
  const usageInput = name === "Work" ? 200_000 : 100_000;
  const buildSnapshot = (range: { period: "today" | "7d" | "30d" | "custom"; startDate: string; endDate: string }): UsageRelaySnapshotV1 => ({
    v: USAGE_RELAY_VERSION,
    hostId: service.macId,
    hostName: name,
    capturedAt: "2026-12-26T12:00:00.000Z",
    range,
    totals: {
      sessions: name === "Work" ? 4 : 2,
      input: usageInput,
      output: 10_000,
      cacheRead: 0,
      cacheCreate5m: 0,
      cacheCreate1h: 0,
      totalTokens: usageInput + 10_000,
      cost: usageCost,
    },
    buckets: [{ key: "h:12", label: "12:00", hourStart: 12, input: usageInput, output: 10_000, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, cost: usageCost, calls: 3 }],
    models: [{ model: "claude-sonnet-4-6", input: usageInput, output: 10_000, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, cost: usageCost, calls: 3 }],
    projects: [{ name: `${name}App`, key: `${name.toLowerCase()}app`, input: usageInput, output: 10_000, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, cost: usageCost, calls: 3 }],
  });
  const removed: string[] = [];
  service = new MobileService({
    dir,
    secrets: null,
    relay: () => ({ url: RELAY }),
    connect: relay.forHost,
    managers: async () => [],
    workdesks: async () => [{ workdeskId, name: `${name} work`, active: true, managerId: "m1", folders: [], threads: [{ terminalId: "m1", name: "Manager", type: "claude", chat: true, isManager: true }] }],
    workdeskTasks: () => [{ id: "t1", n: 1, workdeskId, title: `${name} task` } as never],
    getUsage: async (range) => buildSnapshot({ period: range.period, startDate: range.startDate, endDate: range.endDate }),
    chat: {
      running: () => true,
      busy: () => false,
      transcript: () => null,
      send: (_id, text) => (sent.push(text), true),
      interrupt: () => {},
      answer: () => ({ ok: false, reason: "gone" }),
      answerQuestion: () => ({ ok: false, reason: "gone" }),
      openAsks: () => [],
      lastReply: () => null,
    },
    changed: () => {},
    remoteHostRemoved: (hostId) => void removed.push(hostId),
    remoteEvent: (hostId, event) => {
      events.push({ hostId, event });
      for (const fn of eventListeners) fn(hostId, event);
    },
  });
  service.setMacName(name);
  return {
    service,
    sent,
    events,
    /** Hosts removed, whose saved usage goes too. */
    removed,
    onRemoteEvent: (fn: (hostId: string, event: RemoteEvent) => void) => {
      eventListeners.add(fn);
      return () => eventListeners.delete(fn);
    },
    name,
    workdeskId,
    remote: (): RemoteHost | undefined => service.remoteHosts()[0],
  };
}
type Host = ReturnType<typeof host>;

async function world(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-hosts-"));
  const relay = new Relay();
  const hosts: Host[] = [];
  const start = async (name: string) => {
    const h = host(relay, path.join(root, name), name);
    hosts.push(h);
    await h.service.setEnabled(true);
    await until(`${name} on the relay`, () => h.service.status().relay === "live");
    return h;
  };
  const keys = new Keys();
  const phone = new MultiHostManager({
    keys,
    deviceName: "iPhone",
    pushSandbox: false,
    setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimer: (x) => clearTimeout(x as NodeJS.Timeout),
    connect: relay.forPhone,
  });
  t.after(async () => {
    phone.disconnect();
    for (const h of hosts) await h.service.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const home = await start("Home");
  const work = await start("Work");
  const ids: string[] = [];
  for (const h of [home, work]) {
    await phone.pair(readPairLink(h.service.startPairing().pairing!.link)!);
    ids.push(phone.getState().activeDeviceId!);
  }
  const [homeId, workId] = ids;
  const device = (id: string) => phone.getState().devices.find((d) => d.macId === id)!;
  await until("both awake and able", () => ids.every((id) => device(id).online && device(id).canIntroduce === true));
  const connected = () => until("both see each other", () => home.remote()?.state === "online" && work.remote()?.state === "online" && home.remote()!.workdesks.length > 0 && work.remote()!.workdesks.length > 0);
  const apart = () => until("both let go", () => !home.remote() && !work.remote() && [home, work].every((h) => h.service.status().devices.every((d) => d.kind === "phone")));
  return { relay, root, start, keys, phone, home, work, homeId, workId, device, connected, apart };
}

test("one Face ID signature connects two hosts, and each sees and steers the other's workdesks", async (t) => {
  const { phone, keys, home, work, homeId, workId, device, connected, relay } = await world(t);
  await phone.introducePeers(homeId, workId);
  assert.deepEqual(keys.prompts, ["Connect Home and Work"]);
  await connected();
  assert.equal(home.remote()!.hostId, workId);
  assert.equal(home.remote()!.workdesks[0].name, "Work work");
  assert.equal(work.remote()!.workdesks[0].name, "Home work");
  assert.deepEqual(home.remote()!.grants, ["view", "answer", "drive"]);

  // Steer: the work arrives there, and only there.
  assert.deepEqual(await home.service.remoteCommand(workId, { type: "send", terminalId: "m1", text: "ship it", via: "typed" }), { ok: true });
  assert.deepEqual([work.sent, home.sent], [["ship it"], []]);
  assert.deepEqual(await home.service.remoteCommand(workId, { type: "list_tasks", workdeskId: "wd-1" }), { ok: true });
  const tasks = home.events.find((e) => e.event.type === "tasks")!;
  assert.equal(tasks.hostId, workId);
  assert.equal((tasks.event as { tasks: Array<{ title: string }> }).tasks[0].title, "Work task");

  // Only commands meant for another host go out, whatever the window asks.
  assert.deepEqual(await home.service.remoteCommand(workId, { type: "get_host_card" } as never), { ok: false, refusal: "malformed" });
  assert.deepEqual(await home.service.remoteCommand("nobody", { type: "list_tasks", workdeskId: "wd-1" }), { ok: false, refusal: "unknown_host" });

  await until("the phone lists both ways", () => device(homeId).peers[0]?.hostId === workId && device(workId).peers[0]?.hostId === homeId);
  // The relay carries it all sealed.
  assert.ok(!relay.seen.some((f) => /ship it|introduce_peer|Work task/.test(f.text)));
});

test("a wire the relay plays again does nothing", async (t) => {
  const { phone, relay, home, work, homeId, workId, connected } = await world(t);
  await phone.introducePeers(homeId, workId);
  await connected();
  await home.service.remoteCommand(workId, { type: "send", terminalId: "m1", text: "once", via: "typed" });
  const last = relay.seen.filter((f) => f.room === work.service.roomId && f.text.includes(`"from":"${home.service.roomId}"`)).at(-1)!;
  last.say(last.text);
  last.say(last.text);
  await home.service.remoteCommand(workId, { type: "list_tasks", workdeskId: "wd-1" });
  assert.deepEqual(work.sent, ["once"]);
});

test("look only: the other host refuses work, and Settings there can change it", async (t) => {
  const { phone, home, work, homeId, workId, connected } = await world(t);
  await phone.introducePeers(homeId, workId, PEER_LOOK_GRANTS);
  await connected();
  const send = () => home.service.remoteCommand(workId, { type: "send", terminalId: "m1", text: "x", via: "typed" });
  assert.deepEqual(await send(), { ok: false, refusal: "not_granted" });
  const there = work.service.status().devices.find((d) => d.kind === "host")!;
  work.service.setGrants(there.deviceId, ["view", "drive"]);
  await until("told at once", () => home.remote()!.grants.includes("drive"));
  assert.deepEqual(await send(), { ok: true });
  // Only that way: Home still lets Work look and no more.
  assert.deepEqual(await work.service.remoteCommand(homeId, { type: "send", terminalId: "m1", text: "x", via: "typed" }), { ok: false, refusal: "not_granted" });
  work.service.setGrants(there.deviceId, []);
  await until("nothing left on screen", () => home.remote()!.workdesks.length === 0);
});

test("revoked from the phone, both let go, and the phone keeps both", async (t) => {
  const { phone, home, work, homeId, workId, connected, apart, device } = await world(t);
  await phone.introducePeers(homeId, workId);
  await connected();
  await phone.revokePeers(homeId, workId);
  await apart();
  assert.deepEqual([home.removed, work.removed], [[workId], [homeId]]);
  await until("the phone knows", () => device(homeId).peers.length === 0 && device(workId).peers.length === 0);
  assert.equal(phone.getState().devices.length, 2);
  // It can be done again.
  await phone.introducePeers(workId, homeId);
  await connected();
});

test("revoked on either host, both let go", async (t) => {
  const { phone, home, work, homeId, workId, connected, apart } = await world(t);
  await phone.introducePeers(homeId, workId);
  await connected();
  home.service.removePeer(workId);
  await apart();
  assert.deepEqual([home.removed, work.removed], [[workId], [homeId]]);
  await phone.introducePeers(homeId, workId);
  await connected();
  // As Settings does it, by its device.
  work.service.removeDevice(work.service.status().devices.find((d) => d.kind === "host")!.deviceId);
  await apart();
});

test("revoked while the other is off, it lets go when it's back", async (t) => {
  const { phone, start, home, work, homeId, workId, connected } = await world(t);
  await phone.introducePeers(homeId, workId);
  await connected();
  await work.service.shutdown();
  await until("asleep", () => home.remote()?.state === "asleep");
  // What it last said stays to read; nothing can be sent.
  assert.equal(home.remote()!.workdesks[0].name, "Work work");
  assert.deepEqual(await home.service.remoteCommand(workId, { type: "send", terminalId: "m1", text: "x", via: "typed" }), { ok: false, refusal: "unreachable" });
  home.service.removePeer(workId);
  const back = await start("Work");
  assert.deepEqual(home.removed, [workId]);
  await until("let go", () => !back.remote() && back.service.status().devices.every((d) => d.kind === "phone"));
});

test("a restart keeps the connection, with no new Face ID", async (t) => {
  const { phone, start, keys, home, work, homeId, workId, connected } = await world(t);
  await phone.introducePeers(homeId, workId);
  await connected();
  await work.service.shutdown();
  const back = await start("Work");
  await until("both back", () => back.remote()?.state === "online" && home.remote()?.state === "online");
  assert.deepEqual(await back.service.remoteCommand(homeId, { type: "send", terminalId: "m1", text: "hello again", via: "typed" }), { ok: true });
  assert.deepEqual(home.sent, ["hello again"]);
  assert.equal(keys.prompts.length, 1);
});

test("nothing is connected without Face ID, with one asleep, or if one host refuses", async (t) => {
  const { phone, keys, home, work, homeId, workId, apart, device } = await world(t);
  keys.faceIdWorks = false;
  await assert.rejects(phone.introducePeers(homeId, workId), /Face ID/);
  await apart();
  // The second host says no: the first lets go again.
  keys.faceIdWorks = true;
  const link = phone.linkFor(workId)!;
  const real = link.introducePeer.bind(link);
  link.introducePeer = (cmd) => real({ ...cmd, faceIdSignature: "AAAA" });
  await assert.rejects(phone.introducePeers(homeId, workId));
  await apart();
  link.introducePeer = real;
  await work.service.shutdown();
  await until("asleep", () => !device(workId).online);
  await assert.rejects(phone.introducePeers(homeId, workId), /Work isn't awake/);
  assert.equal(home.remote(), undefined);
});

test("the phone signs only for the hosts it paired with", async (t) => {
  const { phone, keys, homeId, workId, apart } = await world(t);
  const link = phone.linkFor(workId)!;
  const real = link.hostCard.bind(link);
  link.hostCard = async () => ({ ...(await real()), agreeKey: keys.agreePublicKey() });
  await assert.rejects(phone.introducePeers(homeId, workId), /isn't the Mac this iPhone paired with/);
  assert.deepEqual(keys.prompts, []);
  await apart();
});

test("introduced hosts aggregate live E2EE usage and fall back to cached offline snapshots", async (t) => {
  const { phone, home, work, homeId, workId, connected } = await world(t);
  await phone.introducePeers(homeId, workId);
  await connected();

  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-usage-host-e2e-"));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));

  const aggregator = new MultiDeviceUsageAggregator({
    dataDir: cacheDir,
    secrets: null,
    now: () => new Date("2026-12-26T12:05:00.000Z"),
    local: {
      identity: { hostId: () => homeId, hostName: () => "Home", kind: "laptop" },
      collectDay: async () => ({
        date: "2026-12-26",
        sessions: 2,
        totalInput: 100_000,
        totalOutput: 10_000,
        totalCacheRead: 0,
        totalCacheCreate5m: 0,
        totalCacheCreate1h: 0,
        totalCost: 12.5,
        buckets: [{ label: "12:00", hourStart: 12, input: 100_000, output: 10_000, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, cost: 12.5, calls: 3 }],
        models: [{ model: "claude-sonnet-4-6", input: 100_000, output: 10_000, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, cost: 12.5, calls: 3 }],
        projects: [{ name: "HomeApp", path: "/tmp/HomeApp", input: 100_000, output: 10_000, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, cost: 12.5, calls: 3 }],
      }),
      collectHeatmap: async () => ({}),
      readQuotas: () => [],
    },
  });

  const adapter = createRemoteHostsUsageAdapter({
    remoteHosts: () => home.service.remoteHosts(),
    remoteCommand: (hostId, cmd) => home.service.remoteCommand(hostId, cmd),
    onSnapshot: (_hostId, snap) => {
      aggregator.ingestRemoteSnapshot(snap);
    },
  });
  aggregator.registerAdapter(adapter);
  home.onRemoteEvent((hostId, ev) => adapter.handleRemoteEvent(hostId, ev));

  // 1. Live combined usage across Home + Work over E2EE relay
  const combined = await aggregator.queryUnified({
    range: { period: "today", startDate: "2026-12-26", endDate: "2026-12-26", includeHeatmap: false, includeQuotas: false },
  });
  assert.equal(combined.totals.cost, 37.5);
  assert.equal(combined.totals.sessions, 6);
  assert.equal(combined.devices.length, 2);
  const workDevice = combined.devices.find((d) => d.hostId === workId);
  assert.ok(workDevice);
  assert.equal(workDevice.online, true);
  assert.equal(workDevice.cost, 25);

  // 2. Single-device scope filter selects only Work
  const workOnly = await aggregator.queryUnified({
    range: { period: "today", startDate: "2026-12-26", endDate: "2026-12-26", includeHeatmap: false, includeQuotas: false },
    selectedHostIds: [workId],
  });
  assert.equal(workOnly.totals.cost, 25);
  assert.equal(workOnly.totals.sessions, 4);

  // 3. Work goes offline: cached read-only snapshot serves honest "As of ..." fallback
  await work.service.shutdown();
  await until("work asleep", () => home.remote()?.state === "asleep");
  const offlineFallback = await aggregator.queryUnified({
    range: { period: "today", startDate: "2026-12-26", endDate: "2026-12-26", includeHeatmap: false, includeQuotas: false },
  });
  assert.equal(offlineFallback.totals.cost, 37.5);
  const cachedWork = offlineFallback.devices.find((d) => d.hostId === workId);
  assert.ok(cachedWork);
  assert.equal(cachedWork.online, false);
  assert.equal(cachedWork.status, "cached");
  assert.match(cachedWork.asOfLabel ?? "", /As of/i);
});
