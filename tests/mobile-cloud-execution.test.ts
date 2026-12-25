import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createInitialCloudExecution, type ExecutionTargetV1 } from "../shared/execution-target";
import { MOBILE_PROTOCOL_VERSION, type MobileWire, type PairInvite } from "../shared/mobile-protocol";
import { MobileBridge, toMobileExecution, type BridgeChat, type ManagerRef, type MobileBridgeDeps } from "../electron/mobile-bridge/bridge";
import { keyFromX963, newMacKeyPair, open, seal, x963FromKey, hmac as macHmac } from "../electron/mobile-bridge/device-crypto";
import { DeviceStore, memoryPersistence } from "../electron/mobile-bridge/device-store";
import { newRelayKey } from "../electron/mobile-bridge/relay-identity";
import type { ChatTranscript, OpenAsk } from "../shared/chat-transcript";
import type { PhoneKeys } from "../mobile/app/src/link/keys";
import { MacLink } from "../mobile/app/src/link/macLink";
import type { Socket } from "../mobile/app/src/link/relay";
import { describeMobileCloudExecution, formatLastConfirmed } from "../mobile/app/src/chat/cloudExecutionModel";
import { emptyInbox, isWorking, threadStatus } from "../mobile/app/src/chat/threadInboxModel";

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

async function pairWith(extra: Partial<MobileBridgeDeps> & { executions?: Record<string, ExecutionTargetV1>; threads?: ManagerRef[] }) {
  const threads: ManagerRef[] = extra.threads ?? [
    { terminalId: "t-local", workdeskId: "wd-1", workdeskName: "Main", name: "Local Manager", agent: "claude", chat: true, isManager: true },
    { terminalId: "t-cloud", workdeskId: "wd-1", workdeskName: "Main", name: "Codex Cloud Worker", agent: "codex", chat: true, isManager: false },
  ];
  const transcript: ChatTranscript = { messages: [], running: false } as unknown as ChatTranscript;
  const chat: BridgeChat = {
    running: () => true,
    busy: (id) => id === "t-cloud",
    transcript: () => transcript,
    send: () => true,
    interrupt: () => {},
    answer: () => ({ ok: true, outcome: "answered" }),
    answerQuestion: () => ({ ok: true, outcome: "answered" }),
    openAsks: (): OpenAsk[] => [],
    lastReply: () => null,
  };
  const devices = new DeviceStore(memoryPersistence(), () => ({ macId: "mac-cloud-1", macKey: newMacKeyPair(), relayKey: newRelayKey(), devices: [] }));
  const sockets: FakeSocket[] = [];
  const deliver = (wire: MobileWire) => {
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
        managerId: "t-local",
        folders: [{ folderId: "p1:w1", projectName: "feynest", isPrimary: true }],
        threads,
        noteCount: 0,
      },
    ],
    executionOf: (id) => extra.executions?.[id] ?? null,
    chat,
    send: (w) => deliver(w),
    ...extra,
  });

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
        this.onmessage?.({ data: JSON.stringify({ t: "welcome", macOnline: true }) });
      } else if (f.t === "send") {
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
  return { bridge, link, keys };
}

test("toMobileExecution omits local executions and strips unsafe cloud URLs", () => {
  const local: ExecutionTargetV1 = {
    schema: "feynest/execution/v1",
    logicalSessionId: "t1",
    executionId: "t1:local",
    location: { kind: "local", hostId: "mac", workdeskId: "wd", folderId: "f", isolation: "folder" },
    observation: { attachment: "attached", observerHostId: "mac", lastConfirmedAt: 1000, certainty: "authoritative", remoteState: "working" },
    lifeV1: "live",
    ownership: { authorityHostId: "mac", epoch: 1, owner: "source" },
  };
  assert.equal(toMobileExecution(local), undefined);
  assert.equal(toMobileExecution(null), undefined);

  const cloud = createInitialCloudExecution("t2", { provider: "claude", cwd: "/repo" }, 5000);
  if (cloud.location.kind === "vendor_cloud") {
    cloud.location.cloudUrl = "javascript:alert(1)";
  }
  const projected = toMobileExecution(cloud);
  assert.ok(projected);
  assert.equal(projected.kind, "vendor_cloud");
  assert.equal(projected.provider, "claude");
  assert.equal(projected.cloudUrl, undefined);
  assert.equal(projected.surface, "launch_and_link");

  if (cloud.location.kind === "vendor_cloud") {
    cloud.location.cloudUrl = "https://claude.ai/code/session_123";
  }
  assert.equal(toMobileExecution(cloud)?.cloudUrl, "https://claude.ai/code/session_123");
});

test("bridge sends optional Cloud execution details on workdesks and thread activity without breaking local threads", async () => {
  const now = 1_700_000_600_000;
  const cloudExec = createInitialCloudExecution("t-cloud", { provider: "codex", cwd: "/repo", prompt: "Fix tests" }, now - 5 * 60_000);
  cloudExec.observation = {
    attachment: "detached",
    observerHostId: "local-mac",
    lastConfirmedAt: now - 5 * 60_000,
    certainty: "last_known",
    remoteState: "working",
  };
  const { link } = await pairWith({ executions: { "t-cloud": cloudExec } });

  const wd = link.getState().workdesks[0];
  const localThread = wd.threads.find((t) => t.terminalId === "t-local")!;
  const cloudThread = wd.threads.find((t) => t.terminalId === "t-cloud")!;

  assert.equal(MOBILE_PROTOCOL_VERSION, 1);
  assert.equal(localThread.execution, undefined);
  assert.ok(cloudThread.execution);
  assert.equal(cloudThread.execution.kind, "vendor_cloud");
  assert.equal(cloudThread.execution.provider, "codex");
  assert.equal(cloudThread.execution.lastConfirmedAt, now - 5 * 60_000);
  // Detached Cloud thread MUST NOT claim busy=true even though chat.busy() returned true.
  assert.equal(cloudThread.busy, false);
  assert.equal(isWorking(cloudThread), false);
  assert.notEqual(threadStatus(cloudThread, emptyInbox(now)), "run");

  link.openChat("t-cloud");
  await settle();
  const chatActivity = link.chat("t-cloud").activity;
  assert.equal(chatActivity?.execution?.provider, "codex");
  assert.equal(chatActivity?.execution?.lastConfirmedAt, now - 5 * 60_000);
});

test("describeMobileCloudExecution says Unknown or Last confirmed N min ago instead of falsely claiming Working", () => {
  const now = 1_700_000_600_000;

  assert.equal(formatLastConfirmed(null, now), "Unknown");
  assert.equal(formatLastConfirmed(now + 60_000, now), "Unknown");
  assert.equal(formatLastConfirmed(now - 5 * 60_000, now), "Last confirmed 5 min ago");
  assert.equal(formatLastConfirmed(now - 10_000, now), "Last confirmed just now");

  // 1. Detached working session 5 minutes ago -> Unknown + Last confirmed 5 min ago (never Working!)
  const detached = describeMobileCloudExecution(
    {
      kind: "vendor_cloud",
      provider: "codex",
      remoteState: "working",
      attachment: "detached",
      certainty: "last_known",
      lastConfirmedAt: now - 5 * 60_000,
    },
    { macOnline: true, now },
  )!;
  assert.equal(detached.providerLabel, "Codex Cloud");
  assert.equal(detached.stateLabel, "Unknown");
  assert.equal(detached.confirmedLabel, "Last confirmed 5 min ago");
  assert.equal(detached.isConfirmedLiveWorking, false);
  assert.equal(detached.detailLine, "Last confirmed 5 min ago");

  // 2. Attached + authoritative + working, but stale (>5 min without confirmation) -> never Working!
  const stale = describeMobileCloudExecution(
    {
      kind: "vendor_cloud",
      provider: "codex",
      remoteState: "working",
      attachment: "attached",
      certainty: "authoritative",
      lastConfirmedAt: now - 7 * 60_000,
    },
    { macOnline: true, now },
  )!;
  assert.equal(stale.stateLabel, "Unknown");
  assert.equal(stale.confirmedLabel, "Last confirmed 7 min ago");
  assert.equal(stale.isConfirmedLiveWorking, false);

  // 3. Mac away -> never Working even if last snapshot said attached + authoritative!
  const away = describeMobileCloudExecution(
    {
      kind: "vendor_cloud",
      provider: "codex",
      remoteState: "working",
      attachment: "attached",
      certainty: "authoritative",
      lastConfirmedAt: now - 60_000,
    },
    { macOnline: false, now },
  )!;
  assert.equal(away.stateLabel, "Unknown");
  assert.equal(away.confirmedLabel, "Last confirmed 1 min ago");
  assert.equal(away.isConfirmedLiveWorking, false);

  // 4. Never confirmed -> Unknown
  const never = describeMobileCloudExecution(
    {
      kind: "vendor_cloud",
      provider: "claude",
      remoteState: "working",
      attachment: "unknown",
      certainty: "unknown",
      lastConfirmedAt: null,
    },
    { macOnline: true, now },
  )!;
  assert.equal(never.stateLabel, "Unknown");
  assert.equal(never.confirmedLabel, "Unknown");
  assert.equal(never.isConfirmedLiveWorking, false);

  // 5. Claude finished is downgraded to Unknown because PTY exit != cloud finished
  const claudeFinished = describeMobileCloudExecution(
    {
      kind: "vendor_cloud",
      provider: "claude",
      remoteState: "finished",
      attachment: "detached",
      certainty: "last_known",
      lastConfirmedAt: now - 2 * 60_000,
    },
    { macOnline: true, now },
  )!;
  assert.equal(claudeFinished.providerLabel, "Claude Cloud");
  assert.equal(claudeFinished.stateLabel, "Unknown");
  assert.equal(claudeFinished.confirmedLabel, "Last confirmed 2 min ago");

  // 6. Fresh attached authoritative working while Mac online -> honestly Working
  const live = describeMobileCloudExecution(
    {
      kind: "vendor_cloud",
      provider: "codex",
      remoteState: "working",
      attachment: "attached",
      certainty: "authoritative",
      lastConfirmedAt: now - 30_000,
    },
    { macOnline: true, now },
  )!;
  assert.equal(live.stateLabel, "Working");
  assert.equal(live.confirmedLabel, "Last confirmed just now");
  assert.equal(live.isConfirmedLiveWorking, true);
});
