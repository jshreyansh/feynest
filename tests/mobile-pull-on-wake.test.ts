import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { CloudRegistry } from "../electron/cloud-sessions/cloud-registry";
import { HandoffService } from "../electron/cloud-sessions/handoff-service";
import { PullOnWakeService } from "../electron/cloud-sessions/pull-on-wake-service";
import { MobileBridge, type BridgeChat, type ManagerRef } from "../electron/mobile-bridge/bridge";
import { keyFromX963, newMacKeyPair, open, seal, x963FromKey, hmac as macHmac } from "../electron/mobile-bridge/device-crypto";
import { DeviceStore, memoryPersistence } from "../electron/mobile-bridge/device-store";
import { newRelayKey } from "../electron/mobile-bridge/relay-identity";
import { MOBILE_FEATURES, pullOnWakeChallenge, type MobileWire, type PairInvite } from "../shared/mobile-protocol";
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
  faceIdOk = true;
  corruptSig = false;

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
    if (!this.faceIdOk) throw new Error("Face ID cancelled");
    const sig = crypto.sign("sha256", Buffer.from(message), this.faceId.privateKey);
    if (this.corruptSig) sig[sig.length - 1] ^= 0xff;
    return sig.toString("base64");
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

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/** Creates a local git repo + bare origin remote with a pushed Cloud branch ready to bring back. */
function makeGitFixture(root: string) {
  const originDir = path.join(root, "origin.git");
  const repoDir = path.join(root, "repo");
  const cloudDir = path.join(root, "cloud-clone");
  fs.mkdirSync(originDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });

  git(originDir, ["init", "--bare", "-b", "main"]);
  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  git(repoDir, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(repoDir, "app.txt"), "initial\n");
  git(repoDir, ["add", "app.txt"]);
  git(repoDir, ["commit", "-m", "initial"]);
  git(repoDir, ["remote", "add", "origin", originDir]);
  git(repoDir, ["push", "-u", "origin", "main"]);
  const mainHead = git(repoDir, ["rev-parse", "HEAD"]);

  // Simulate Cloud worker cloning origin and pushing a separate feature branch.
  git(root, ["clone", originDir, cloudDir]);
  git(cloudDir, ["config", "user.email", "cloud@example.com"]);
  git(cloudDir, ["config", "user.name", "Cloud Worker"]);
  git(cloudDir, ["checkout", "-b", "codex/fix-stage3"]);
  fs.writeFileSync(path.join(cloudDir, "app.txt"), "initial\ncloud change\n");
  git(cloudDir, ["add", "app.txt"]);
  git(cloudDir, ["commit", "-m", "Cloud fix"]);
  git(cloudDir, ["push", "-u", "origin", "codex/fix-stage3"]);
  const cloudHead = git(cloudDir, ["rev-parse", "HEAD"]);

  return { originDir, repoDir, mainHead, cloudBranch: "codex/fix-stage3", cloudHead };
}

async function setupHarness(t: test.TestContext, opts: { resumedLocally?: () => boolean; now?: () => number } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-pull-wake-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const fixture = makeGitFixture(tmp);
  const queueDir = path.join(tmp, "pull-on-wake");
  const worktreeRoot = path.join(tmp, "worktrees");
  const journalFile = path.join(tmp, "handoffs.sqlite");
  const registryFile = path.join(tmp, "cloud-executions.json");

  const nowFn = opts.now ?? (() => Date.now());
  const registry = new CloudRegistry(registryFile);
  registry.register("t-cloud", { provider: "codex", cwd: fixture.repoDir, workdeskId: "wd-1" });
  registry.update("t-cloud", { handoffBranch: fixture.cloudBranch });

  const handoffs = new HandoffService({
    journalFile,
    worktreeRoot,
    getExecution: (id) => registry.get(id),
    quiesce: async () => {},
  });
  t.after(() => handoffs.close());

  let service = new PullOnWakeService({
    queueDir,
    handoffs,
    getExecution: (id) => registry.get(id),
    getLaunchRequest: (id) => registry.getLaunchRequest(id),
    isChatResumedOnMac: () => opts.resumedLocally?.() ?? false,
    resolveThreadMeta: () => ({ workdeskId: "wd-1", threadName: "Codex Cloud" }),
    now: nowFn,
  });
  t.after(() => service.close());

  const threads: ManagerRef[] = [
    { terminalId: "t-cloud", workdeskId: "wd-1", workdeskName: "Main", name: "Codex Cloud", agent: "codex", chat: true, isManager: true },
  ];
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
  const devices = new DeviceStore(memoryPersistence(), () => ({ macId: "mac-pull-1", macKey: newMacKeyPair(), relayKey: newRelayKey(), devices: [] }));
  const sockets: FakeSocket[] = [];
  let macOnline = true;
  const deliver = (wire: MobileWire) => {
    for (const s of sockets) if (s.welcomed) s.onmessage?.({ data: JSON.stringify({ t: "recv", wire }) });
  };
  const bridge = new MobileBridge({
    devices,
    macName: () => "Studio Mac",
    managers: async () => threads,
    workdesks: async () => [
      { workdeskId: "wd-1", name: "Main", active: true, managerId: "t-cloud", folders: [{ folderId: "p1:w1", projectName: "repo", isPrimary: true }], threads, noteCount: 0 },
    ],
    executionOf: (id) => registry.get(id),
    listPullIntents: () => service.list(),
    requestPullOnWake: async (req) => service.submit(req),
    cancelPullOnWake: async (id) => service.cancel(id),
    confirmPullOnWake: async (req) => service.confirmAfterResumeConflict(req),
    chat,
    send: (w) => deliver(w),
    now: nowFn,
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
  const link = new MacLink({ keys, deviceName: "iPhone", pushSandbox: true, connect: (u) => new FakeSocket(u), now: nowFn, ...timers });
  const { macId, code } = bridge.startPairing();
  const invite: PairInvite = { macId, macName: "Studio Mac", code, roomId: "r".repeat(43), invite: "i".repeat(24), relayUrl: "https://relay.example.com" };
  await link.pair(invite);
  await settle();

  const restartService = () => {
    service.close();
    service = new PullOnWakeService({
      queueDir,
      handoffs,
      getExecution: (id) => registry.get(id),
      getLaunchRequest: (id) => registry.getLaunchRequest(id),
      isChatResumedOnMac: () => opts.resumedLocally?.() ?? false,
      resolveThreadMeta: () => ({ workdeskId: "wd-1", threadName: "Codex Cloud" }),
      onChanged: () => bridge.onPullIntentsChanged(),
      now: nowFn,
    });
    return service;
  };

  const setMacOnline = (on: boolean) => {
    macOnline = on;
    for (const s of sockets) if (s.welcomed) s.onmessage?.({ data: JSON.stringify({ t: "presence", id: "mac", online: on }) });
  };

  return { fixture, registry, handoffs, getService: () => service, restartService, bridge, link, keys, devices, macId, worktreeRoot, setMacOnline };
}

test("signed pull-on-wake survives a Mac restart and pulls into a separate worktree without merging", async (t) => {
  assert.ok(MOBILE_FEATURES.includes("pull_on_wake"));
  const h = await setupHarness(t);

  // 1. Phone submits a Face ID signed pull-on-wake request.
  const intent = await h.link.requestPullOnWake({ terminalId: "t-cloud", remoteBranch: h.fixture.cloudBranch });
  assert.equal(intent.status, "pending");
  assert.equal(h.getService().list().length, 1);

  // 2. Simulate Mac restart before wake/drain runs!
  const restarted = h.restartService();
  assert.equal(restarted.list().length, 1);
  assert.equal(restarted.list()[0].intentId, intent.intentId);

  // 3. Replaying the exact same single-use requestId after restart is rejected.
  const replay = restarted.submit({
    requestId: intent.requestId,
    deviceId: h.keys.deviceId(),
    terminalId: "t-cloud",
    remoteBranch: h.fixture.cloudBranch,
    expectedOwnershipEpoch: 1,
    expiresAt: Date.now() + 60_000,
  });
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.refusal, "pull_request_used");

  // 4. Mac wakes and drains the queue -> isolated worktree created, main NEVER merged.
  await restarted.drain();
  await settle();

  const final = restarted.get(intent.intentId)!;
  assert.equal(final.status, "completed");
  assert.ok(final.resultBranch?.startsWith("feynest/return/"));
  assert.ok(final.worktreeLabel && !final.worktreeLabel.includes(path.sep));

  // Verify original repo's main branch was NOT merged or modified.
  assert.equal(git(h.fixture.repoDir, ["rev-parse", "HEAD"]), h.fixture.mainHead);
  assert.equal(git(h.fixture.repoDir, ["branch", "--show-current"]), "main");
  assert.equal(fs.readFileSync(path.join(h.fixture.repoDir, "app.txt"), "utf8"), "initial\n");

  // Verify separate worktree contains Cloud's pushed commit.
  const rawIntent = restarted.queue.get(intent.intentId)!;
  assert.ok(rawIntent.resultWorktreePath);
  assert.equal(git(rawIntent.resultWorktreePath, ["rev-parse", "HEAD"]), h.fixture.cloudHead);
  assert.equal(fs.readFileSync(path.join(rawIntent.resultWorktreePath, "app.txt"), "utf8"), "initial\ncloud change\n");

  // Phone received the updated completed intent without raw filesystem path.
  const phoneIntent = h.link.getState().pullIntents.find((i) => i.intentId === intent.intentId);
  assert.equal(phoneIntent?.status, "completed");
  assert.equal(phoneIntent?.resultBranch, final.resultBranch);
});

test("bad Face ID signature is refused and expired requests never execute", async (t) => {
  let clock = 1_700_000_000_000;
  const h = await setupHarness(t, { now: () => clock });

  // Bad signature -> refused.
  h.keys.corruptSig = true;
  await assert.rejects(
    () => h.link.requestPullOnWake({ terminalId: "t-cloud", remoteBranch: h.fixture.cloudBranch }),
    /Face ID didn't check out/,
  );
  assert.equal(h.getService().list().length, 0);
  h.keys.corruptSig = false;

  // Enqueue with 2 min expiry, then advance clock past expiry before wake.
  const intent = await h.link.requestPullOnWake({
    terminalId: "t-cloud",
    remoteBranch: h.fixture.cloudBranch,
    expiresInMs: 120_000,
  });
  clock += 180_000;
  await h.getService().drain();
  assert.equal(h.getService().get(intent.intentId)?.status, "expired");
  assert.equal(fs.existsSync(h.worktreeRoot), false);
});

test("pull-on-wake can be cancelled while Mac is asleep or while pending on Mac", async (t) => {
  const h = await setupHarness(t);

  // 1. Cancel while Mac is asleep (held on phone, never delivered on wake).
  h.setMacOnline(false);
  const held = await h.link.requestPullOnWake({ terminalId: "t-cloud", remoteBranch: h.fixture.cloudBranch });
  assert.equal(held.status, "waiting_host");
  assert.equal(h.link.getState().pullIntents.length, 1);

  await h.link.cancelPullOnWake(held.intentId);
  assert.equal(h.link.getState().pullIntents.length, 0);

  h.setMacOnline(true);
  await settle();
  assert.equal(h.getService().list().length, 0);

  // 2. Cancel while persisted pending on Mac -> never pulls on drain.
  const queued = await h.link.requestPullOnWake({ terminalId: "t-cloud", remoteBranch: h.fixture.cloudBranch });
  await h.link.cancelPullOnWake(queued.intentId);
  await h.getService().drain();
  assert.equal(h.getService().get(queued.intentId)?.status, "cancelled");
  assert.equal(fs.existsSync(h.worktreeRoot), false);
});

test("when the chat was already resumed on the Mac, drain stops and asks before pulling", async (t) => {
  let resumed = true;
  const h = await setupHarness(t, { resumedLocally: () => resumed });

  const intent = await h.link.requestPullOnWake({ terminalId: "t-cloud", remoteBranch: h.fixture.cloudBranch });
  await h.getService().drain();
  await settle();

  // Stopped and held for review — NO worktree created!
  const held = h.getService().get(intent.intentId)!;
  assert.equal(held.status, "needs_review");
  assert.equal(held.needsConfirmation, "already_resumed");
  assert.match(held.reason ?? "", /already resumed on your Mac/i);
  assert.equal(fs.existsSync(h.worktreeRoot), false);

  // User explicitly confirms from the phone (signed with Face ID) -> pulls into a separate worktree.
  await h.link.confirmPullOnWake(held);
  await h.getService().drain();
  await settle();

  const intents = h.getService().list();
  const completed = intents.find((i) => i.status === "completed");
  assert.ok(completed);
  assert.ok(completed.resultBranch?.startsWith("feynest/return/"));
  assert.equal(git(h.fixture.repoDir, ["rev-parse", "HEAD"]), h.fixture.mainHead);
});

test("challenge string binds macId, deviceId, requestId, terminalId, branch, epoch and expiry", () => {
  const a = pullOnWakeChallenge({
    macId: "mac-1",
    deviceId: "dev-1",
    requestId: "req-1",
    terminalId: "t-1",
    remoteBranch: "codex/a",
    expectedOwnershipEpoch: 1,
    expiresAt: 1000,
  });
  const b = pullOnWakeChallenge({
    macId: "mac-1",
    deviceId: "dev-1",
    requestId: "req-2",
    terminalId: "t-1",
    remoteBranch: "codex/a",
    expectedOwnershipEpoch: 1,
    expiresAt: 1000,
  });
  assert.notEqual(a, b);
});
