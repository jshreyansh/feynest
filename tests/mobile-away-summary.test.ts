import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { buildAwaySummary, formatAwaySummaryHeadline } from "../shared/away-summary";
import { createInitialCloudExecution, isAllowedVendorCloudUrl, vendorCloudPageInfo, type ExecutionTargetV1 } from "../shared/execution-target";
import { MOBILE_FEATURES, type MobilePullIntent, type MobileThread, type MobileWire, type PairInvite } from "../shared/mobile-protocol";
import { MobileBridge, type BridgeChat, type ManagerRef } from "../electron/mobile-bridge/bridge";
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

test("vendorCloudPageInfo validates URLs and recommends system browser when in-app streaming is unsupported", () => {
  const claude = vendorCloudPageInfo("claude", "https://claude.ai/code/session_42");
  assert.equal(claude.url, "https://claude.ai/code/session_42");
  assert.equal(claude.label, "Open on claude.ai");
  assert.equal(claude.externalOnly, true);

  const claudeUnsafe = vendorCloudPageInfo("claude", "https://evil.example/phish");
  assert.equal(claudeUnsafe.url, "https://claude.ai/code");
  assert.equal(isAllowedVendorCloudUrl(claudeUnsafe.url), true);

  const codex = vendorCloudPageInfo("codex", null);
  assert.equal(codex.url, "https://chatgpt.com/codex");
  assert.equal(codex.externalOnly, false);

  const agy = vendorCloudPageInfo("antigravity", "javascript:alert(1)");
  assert.equal(agy.url, "https://antigravity.google");
  assert.equal(agy.externalOnly, true);
});

test("buildAwaySummary groups finished, needsReview, and failed cleanly without duplicating or mislabeling Claude", () => {
  const now = 1_700_000_000_000;
  const threads: MobileThread[] = [
    {
      terminalId: "t-codex-done",
      workdeskId: "wd-1",
      workdeskName: "Main",
      name: "Codex Fixer",
      agent: "codex",
      isManager: false,
      chat: true,
      running: true,
      busy: false,
      openAsks: 0,
      execution: {
        kind: "vendor_cloud",
        provider: "codex",
        remoteState: "finished",
        attachment: "attached",
        certainty: "authoritative",
        lastConfirmedAt: now - 60_000,
      },
    },
    {
      terminalId: "t-claude-wait",
      workdeskId: "wd-1",
      workdeskName: "Main",
      name: "Claude Planner",
      agent: "claude",
      isManager: false,
      chat: false,
      running: false,
      busy: false,
      openAsks: 0,
      execution: {
        kind: "vendor_cloud",
        provider: "claude",
        remoteState: "waiting_human",
        attachment: "detached",
        certainty: "last_known",
        lastConfirmedAt: now - 120_000,
        cloudUrl: "https://claude.ai/code/sess_1",
        reason: "Approve upload prompt or check on claude.ai.",
      },
    },
    {
      terminalId: "t-claude-exited",
      workdeskId: "wd-1",
      workdeskName: "Main",
      name: "Claude PTY Exit",
      agent: "claude",
      isManager: false,
      chat: false,
      running: false,
      busy: false,
      openAsks: 0,
      execution: {
        kind: "vendor_cloud",
        provider: "claude",
        // PTY exit does NOT mean Claude Cloud finished!
        remoteState: "finished",
        attachment: "detached",
        certainty: "last_known",
        lastConfirmedAt: now - 180_000,
      },
    },
    {
      terminalId: "t-agy-fail",
      workdeskId: "wd-1",
      workdeskName: "Main",
      name: "Antigravity QA",
      agent: "antigravity",
      isManager: false,
      chat: false,
      running: false,
      busy: false,
      openAsks: 0,
      execution: {
        kind: "vendor_cloud",
        provider: "antigravity",
        remoteState: "failed",
        attachment: "detached",
        certainty: "authoritative",
        lastConfirmedAt: now - 30_000,
        reason: "Remote build exited with code 1.",
      },
    },
  ];

  const pullIntents: MobilePullIntent[] = [
    {
      intentId: "pull-1",
      requestId: "req-1",
      terminalId: "t-codex-done",
      workdeskId: "wd-1",
      threadName: "Codex Fixer",
      provider: "codex",
      status: "completed",
      createdAt: now - 90_000,
      expiresAt: now + 60_000,
      updatedAt: now - 20_000,
      resultBranch: "feynest/return/pull-1",
      worktreeLabel: "pull-1",
    },
    {
      intentId: "pull-2",
      requestId: "req-2",
      terminalId: "t-resumed",
      workdeskId: "wd-1",
      threadName: "Resumed Worker",
      provider: "codex",
      status: "needs_review",
      createdAt: now - 80_000,
      expiresAt: now + 60_000,
      updatedAt: now - 10_000,
      reason: "This chat was already resumed on your Mac.",
      needsConfirmation: "already_resumed",
    },
  ];

  const summary = buildAwaySummary({ threads, pullIntents, now });

  // t-codex-done is covered by pull-1 in finished (not duplicated!), and t-claude-exited is NOT falsely finished.
  assert.equal(summary.finished.length, 1);
  assert.equal(summary.finished[0].id, "pull:pull-1");
  assert.match(summary.finished[0].detail, /feynest\/return\/pull-1/);

  // 2 items need review: t-resumed pull conflict + t-claude-wait.
  assert.equal(summary.needsReview.length, 2);
  const claudeItem = summary.needsReview.find((i) => i.terminalId === "t-claude-wait")!;
  assert.equal(claudeItem.browserUrl, "https://claude.ai/code/sess_1");
  assert.equal(claudeItem.browserLabel, "Open on claude.ai");
  assert.equal(claudeItem.openInBrowserRecommended, true);

  // 1 failed item: t-agy-fail with system browser fallback.
  assert.equal(summary.failed.length, 1);
  assert.equal(summary.failed[0].terminalId, "t-agy-fail");
  assert.equal(summary.failed[0].browserUrl, "https://antigravity.google");
  assert.equal(summary.failed[0].openInBrowserRecommended, true);

  assert.equal(formatAwaySummaryHeadline(summary), "1 finished · 2 need review · 1 failed");
  assert.equal(formatAwaySummaryHeadline({ generatedAt: now, finished: [], needsReview: [], failed: [] }), null);
});

test("bridge pushes away_summary on return (hello) and get_away_summary", async () => {
  assert.ok(MOBILE_FEATURES.includes("away_summary"));
  const now = 1_700_000_000_000;
  const execDone = createInitialCloudExecution("t-done", { provider: "codex", cwd: "/repo" }, now - 30_000);
  execDone.observation = { ...execDone.observation, remoteState: "finished", lastConfirmedAt: now - 30_000 };
  const execFail = createInitialCloudExecution("t-fail", { provider: "claude", cwd: "/repo" }, now - 20_000);
  execFail.observation = { ...execFail.observation, remoteState: "failed", reason: "Auth expired", lastConfirmedAt: now - 20_000 };
  if (execFail.location.kind === "vendor_cloud") execFail.location.cloudUrl = "https://claude.ai/code/session_99";

  const executions: Record<string, ExecutionTargetV1> = { "t-done": execDone, "t-fail": execFail };
  const threads: ManagerRef[] = [
    { terminalId: "t-done", workdeskId: "wd-1", workdeskName: "Main", name: "Codex Worker", agent: "codex", chat: true, isManager: true },
    { terminalId: "t-fail", workdeskId: "wd-1", workdeskName: "Main", name: "Claude Worker", agent: "claude", chat: false, isManager: false },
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
  const devices = new DeviceStore(memoryPersistence(), () => ({ macId: "mac-away-1", macKey: newMacKeyPair(), relayKey: newRelayKey(), devices: [] }));
  const sockets: FakeSocket[] = [];
  const deliver = (wire: MobileWire) => {
    for (const s of sockets) if (s.welcomed) s.onmessage?.({ data: JSON.stringify({ t: "recv", wire }) });
  };
  const bridge = new MobileBridge({
    devices,
    macName: () => "Studio Mac",
    managers: async () => threads.filter((t) => t.isManager),
    workdesks: async () => [
      { workdeskId: "wd-1", name: "Main", active: true, managerId: "t-done", folders: [{ folderId: "p1:w1", projectName: "repo", isPrimary: true }], threads, noteCount: 0 },
    ],
    executionOf: (id) => executions[id] ?? null,
    listPullIntents: () => [
      {
        intentId: "p-review",
        requestId: "r-review",
        terminalId: "t-done",
        workdeskId: "wd-1",
        threadName: "Codex Worker",
        provider: "codex",
        status: "needs_review",
        createdAt: now - 50_000,
        expiresAt: now + 50_000,
        updatedAt: now - 10_000,
        reason: "Already resumed on Mac.",
        needsConfirmation: "already_resumed",
      },
    ],
    chat,
    send: (w) => deliver(w),
    now: () => now,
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
  const link = new MacLink({ keys, deviceName: "iPhone", pushSandbox: true, connect: (u) => new FakeSocket(u), now: () => now, ...timers });
  const { macId, code } = bridge.startPairing();
  const invite: PairInvite = { macId, macName: "Studio Mac", code, roomId: "r".repeat(43), invite: "i".repeat(24), relayUrl: "https://relay.example.com" };
  await link.pair(invite);
  await settle();

  const summary = link.getState().awaySummary;
  assert.ok(summary);
  assert.equal(summary.finished.length, 1);
  assert.equal(summary.needsReview.length, 1);
  assert.equal(summary.failed.length, 1);
  assert.equal(summary.failed[0].browserUrl, "https://claude.ai/code/session_99");
  assert.equal(summary.failed[0].browserLabel, "Open on claude.ai");
  assert.equal(summary.failed[0].openInBrowserRecommended, true);

  // Explicit get_away_summary refresh works too.
  link.loadAwaySummary();
  await settle();
  assert.equal(link.getState().awaySummary?.failed.length, 1);
});
