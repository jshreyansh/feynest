import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  createInitialCloudExecution,
  getAllVendorCloudProfiles,
  isCloudCreateProven,
  provenCloudCreateProviders,
  type CloudVendor,
  type ExecutionTargetV1,
} from "../shared/execution-target";
import { MOBILE_FEATURES, type MobileEvent, type MobileWire, type PairInvite } from "../shared/mobile-protocol";
import { MobileBridge, type BridgeChat, type ManagerRef, type MobileBridgeDeps } from "../electron/mobile-bridge/bridge";
import { keyFromX963, newMacKeyPair, open, seal, x963FromKey, hmac as macHmac } from "../electron/mobile-bridge/device-crypto";
import { DeviceStore, memoryPersistence } from "../electron/mobile-bridge/device-store";
import { newRelayKey } from "../electron/mobile-bridge/relay-identity";
import type { ChatTranscript, OpenAsk } from "../shared/chat-transcript";
import type { PhoneKeys } from "../mobile/app/src/link/keys";
import { MacLink } from "../mobile/app/src/link/macLink";
import type { Socket } from "../mobile/app/src/link/relay";

const b64url = (b: Buffer) => b.toString("base64url");

class FakeKeys implements PhoneKeys {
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

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};

async function setup(opts: { olderMac?: boolean; macOnline?: boolean } = {}) {
  const executions = new Map<string, ExecutionTargetV1>();
  const threads: ManagerRef[] = [
    { terminalId: "m1", workdeskId: "wd-1", workdeskName: "Main", name: "Main manager", agent: "claude", chat: true, isManager: true },
  ];
  const cloudSpawned: Array<{ workdeskId: string; folderId: string; provider: CloudVendor; name?: string; prompt?: string }> = [];
  const localSpawned: unknown[] = [];
  let macOnline = opts.macOnline ?? true;

  const transcript: ChatTranscript = { messages: [], running: false } as unknown as ChatTranscript;
  const chat: BridgeChat = {
    running: () => true,
    busy: () => false,
    transcript: () => transcript,
    send: () => true,
    interrupt: () => {},
    answer: () => ({ ok: true, outcome: "answered" }),
    answerQuestion: () => ({ ok: true, outcome: "answered" }),
    openAsks: (): OpenAsk[] => [],
    lastReply: () => null,
  };
  const devices = new DeviceStore(memoryPersistence(), () => ({ macId: "mac-spawn-1", macKey: newMacKeyPair(), relayKey: newRelayKey(), devices: [] }));
  const sockets: FakeSocket[] = [];
  const deliver = (wire: MobileWire) => {
    // Optionally strip cloud_sessions from hello to simulate an older Mac.
    if (opts.olderMac && wire.kind === "evt") {
      const dev = devices.get(wire.to);
      if (dev) {
        const key = keys.sessions.get(devices.macId);
        if (key) {
          const plain = open(key, wire.box);
          if (plain) {
            const ev = JSON.parse(plain) as MobileEvent;
            if (ev.type === "hello") {
              const stripped: MobileEvent = { ...ev, features: (ev.features ?? []).filter((f) => f !== "cloud_sessions") };
              wire = { ...wire, box: seal(key, JSON.stringify(stripped)) };
            }
          }
        }
      }
    }
    for (const s of sockets) if (s.welcomed) s.onmessage?.({ data: JSON.stringify({ t: "recv", wire }) });
  };
  const bridge = new MobileBridge({
    devices,
    macName: () => "Studio Mac",
    managers: async () => threads.filter((t) => t.isManager),
    workdesks: async () => [
      {
        workdeskId: "wd-1",
        name: "Main",
        active: true,
        managerId: "m1",
        folders: [{ folderId: "p1:w1", projectName: "feynest", isPrimary: true }],
        threads,
        noteCount: 0,
      },
    ],
    executionOf: (id) => executions.get(id) ?? null,
    spawnAgent: async (req) => {
      localSpawned.push(req);
      const t: ManagerRef = {
        terminalId: `local-${localSpawned.length}`,
        workdeskId: req.workdeskId,
        workdeskName: "Main",
        folderId: req.folderId,
        folderName: "feynest",
        name: req.name ?? "Local Worker",
        agent: req.agent,
        chat: true,
        isManager: false,
      };
      threads.push(t);
      return { ok: true, thread: t };
    },
    ...(opts.olderMac
      ? {}
      : {
          spawnCloudAgent: async (req) => {
            cloudSpawned.push(req);
            const id = `cloud-${cloudSpawned.length}`;
            executions.set(id, createInitialCloudExecution(id, { provider: req.provider, cwd: "/repo", prompt: req.prompt }, 1_700_000_000_000));
            const t: ManagerRef = {
              terminalId: id,
              workdeskId: req.workdeskId,
              workdeskName: "Main",
              folderId: req.folderId,
              folderName: "feynest",
              name: req.name ?? `${req.provider} Cloud`,
              agent: req.provider,
              chat: req.provider === "codex",
              canChat: req.provider === "codex",
              isManager: false,
            };
            threads.push(t);
            return { ok: true, thread: t };
          },
        }),
    chat,
    send: (w) => deliver(w),
  } satisfies MobileBridgeDeps);

  class FakeSocket implements Socket {
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: { code: number }) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    welcomed = false;
    constructor(readonly url: string) {
      sockets.push(this);
      queueMicrotask(() => this.onopen?.());
    }
    send(text: string) {
      if (text === "ping") return this.onmessage?.({ data: "pong" });
      const f = JSON.parse(text) as Record<string, unknown>;
      if (f.t === "hello") {
        this.welcomed = true;
        this.onmessage?.({ data: JSON.stringify({ t: "welcome", macOnline }) });
      } else if (f.t === "send" && macOnline) {
        const from = (f.wire as { deviceId?: string; from?: string }).deviceId ?? (f.wire as { from?: string }).from;
        queueMicrotask(() => void bridge.handleWire(f.wire, from));
      }
    }
    close() {
      this.welcomed = false;
    }
  }

  const keys = new FakeKeys();
  const link = new MacLink({ keys, deviceName: "iPhone", pushSandbox: true, connect: (u) => new FakeSocket(u), ...timers });
  const { macId, code } = bridge.startPairing();
  const invite: PairInvite = { macId, macName: "Studio Mac", code, roomId: "r".repeat(43), invite: "i".repeat(24), relayUrl: "https://relay.example.com" };
  await link.pair(invite);
  await settle();
  const setMacOnline = (on: boolean) => {
    macOnline = on;
    for (const s of sockets) if (s.welcomed) s.onmessage?.({ data: JSON.stringify({ t: "presence", id: "mac", online: on }) });
  };
  return { bridge, link, keys, cloudSpawned, localSpawned, setMacOnline };
}

test("only providers marked proven for create in shared capability table are offered", () => {
  const profiles = getAllVendorCloudProfiles();
  const proven = provenCloudCreateProviders();
  assert.ok(proven.length > 0);
  for (const p of proven) {
    assert.equal(profiles[p].ops.create.support, "proven");
    assert.equal(isCloudCreateProven(p), true);
  }
  assert.equal(isCloudCreateProven("opencode"), false);
  assert.equal(isCloudCreateProven("custom"), false);
  assert.equal(isCloudCreateProven("shell"), false);
  assert.ok(MOBILE_FEATURES.includes("cloud_sessions"));
});

test("phone starts a proven Cloud session while Mac is awake and receives its execution metadata", async () => {
  const { link, cloudSpawned, localSpawned } = await setup();
  assert.equal(link.can("cloud_sessions"), true);

  const thread = await link.spawnCloudAgent({
    workdeskId: "wd-1",
    folderId: "p1:w1",
    provider: "codex",
    name: "Cloud Fixer",
    prompt: "Check the failing tests",
  });

  assert.equal(cloudSpawned.length, 1);
  assert.equal(localSpawned.length, 0);
  assert.equal(cloudSpawned[0].provider, "codex");
  assert.equal(cloudSpawned[0].folderId, "p1:w1");
  assert.equal(thread.terminalId, "cloud-1");
  assert.equal(thread.execution?.kind, "vendor_cloud");
  assert.equal(thread.execution?.provider, "codex");
  assert.equal(thread.execution?.surface, "native_chat");
});

test("phone refuses Cloud launch when Mac is asleep or older, never falling back to local spawn", async () => {
  const { link, cloudSpawned, localSpawned, setMacOnline } = await setup();
  setMacOnline(false);
  await assert.rejects(
    () => link.spawnCloudAgent({ workdeskId: "wd-1", folderId: "p1:w1", provider: "codex" }),
    /Mac must be awake/,
  );
  assert.equal(cloudSpawned.length, 0);
  assert.equal(localSpawned.length, 0);

  // Older Mac without cloud_sessions feature: refused cleanly, never spawns locally.
  const older = await setup({ olderMac: true });
  assert.equal(older.link.can("cloud_sessions"), false);
  await assert.rejects(
    () => older.link.spawnCloudAgent({ workdeskId: "wd-1", folderId: "p1:w1", provider: "codex" }),
    /Update Feynest on your Mac/,
  );
  assert.equal(older.localSpawned.length, 0);
});

test("bridge refuses unproven providers and unknown folders on spawn_cloud_agent", async () => {
  const { link, cloudSpawned } = await setup();
  await assert.rejects(
    () => link.spawnCloudAgent({ workdeskId: "wd-1", folderId: "p1:w1", provider: "opencode" as CloudVendor }),
    /proven Cloud launch/,
  );
  await assert.rejects(
    () => link.spawnCloudAgent({ workdeskId: "wd-1", folderId: "p1:nonexistent", provider: "claude" }),
    /folder isn't registered/,
  );
  assert.equal(cloudSpawned.length, 0);
});
