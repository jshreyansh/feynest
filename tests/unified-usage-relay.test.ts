import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  USAGE_RELAY_LIMITS,
  clampUsageRelaySnapshot,
  formatAsOfLabel,
  formatUsageDeviceScopeLabel,
  mergeDeviceUsageSnapshots,
  normalizeUsageRelayRange,
  usageRangeCacheKey,
  validateUsageRelaySnapshot,
  type NormalizedUsageRelayRangeV1,
  type UsageRelaySnapshotV1,
} from "../shared/usage-relay.ts";
import {
  MOBILE_FEATURES,
  pairingTranscript,
  type MobileCommand,
  type MobileEvent,
  type MobileWire,
  type PairInvite,
} from "../shared/mobile-protocol.ts";
import {
  MultiDeviceUsageAggregator,
  buildLocalUsageRelaySnapshot,
  toRelayQuotaProvider,
  type RemoteUsageHostAdapter,
} from "../electron/usage-relay.ts";
import { MobileBridge, type BridgeChat } from "../electron/mobile-bridge/bridge.ts";
import {
  hmac as macHmac,
  keyFromX963,
  newMacKeyPair,
  open,
  seal,
  x963FromKey,
} from "../electron/mobile-bridge/device-crypto.ts";
import { DeviceStore, memoryPersistence } from "../electron/mobile-bridge/device-store.ts";
import { newRelayKey, relayIdFor } from "../electron/mobile-bridge/relay-identity.ts";
import {
  extractRelayHeatmap,
  mergedUsageToDaySummary,
  mergedUsageToRangeSummary,
  shouldUseRelayMultiDevice,
  toggleSelectedHostId,
} from "../src/components/usage/multi-device-utils.ts";
import { MultiHostManager } from "../mobile/app/src/link/multiHostManager.ts";
import type { PhoneKeys } from "../mobile/app/src/link/keys.ts";
import type { Socket } from "../mobile/app/src/link/relay.ts";
import {
  describeDeviceUsageStatus,
  formatMobileCost,
  formatMobileModelName,
  formatMobileTokens,
  formatMobileUsageScopePill,
  groupQuotasByDevice,
  hasUsageNumbers,
  isUsageOnItsWay,
  summarizeUsageHeadline,
} from "../mobile/app/src/ui/workdesk/usageViewModel.ts";

// ── Fixtures ────────────────────────────────────────────────────────────────

function makeSnapshot(overrides: Partial<UsageRelaySnapshotV1> & { hostId: string; hostName: string }): UsageRelaySnapshotV1 {
  return {
    v: 1,
    capturedAt: "2026-12-26T10:15:00.000Z",
    range: { period: "today", startDate: "2026-12-26", endDate: "2026-12-26" },
    totals: {
      sessions: 3,
      input: 100_000,
      output: 20_000,
      cacheRead: 300_000,
      cacheCreate5m: 50_000,
      cacheCreate1h: 0,
      totalTokens: 470_000,
      cost: 2.5,
    },
    buckets: [
      {
        key: "h:09",
        label: "09:00",
        hourStart: 9,
        input: 100_000,
        output: 20_000,
        cacheRead: 300_000,
        cacheCreate5m: 50_000,
        cacheCreate1h: 0,
        cost: 2.5,
        calls: 12,
      },
    ],
    models: [
      {
        model: "claude-opus-4-6",
        input: 100_000,
        output: 20_000,
        cacheRead: 300_000,
        cacheCreate5m: 50_000,
        cacheCreate1h: 0,
        cost: 2.5,
        calls: 12,
      },
    ],
    projects: [
      {
        name: "feynest",
        key: "feynest",
        input: 100_000,
        output: 20_000,
        cacheRead: 300_000,
        cacheCreate5m: 50_000,
        cacheCreate1h: 0,
        cost: 2.5,
        calls: 12,
      },
    ],
    heatmap: [{ date: "2026-12-26", tokens: 470_000, cost: 2.5 }],
    quotas: [{ provider: "claude", fiveHourPct: 42, sevenDayPct: 19, fetchedAt: Date.parse("2026-12-26T10:15:00.000Z") }],
    ...overrides,
  };
}

// ── 1. Shared Protocol & Pure Multi-Device Aggregator ───────────────────────

test("normalizeUsageRelayRange validates periods, dates, and safety bounds", () => {
  const anchor = new Date(2026, 11, 26, 12, 0, 0);

  const def = normalizeUsageRelayRange(undefined, anchor);
  assert.deepEqual(def, {
    period: "today",
    startDate: "2026-12-26",
    endDate: "2026-12-26",
    includeHeatmap: true,
    includeQuotas: true,
  });

  const d7 = normalizeUsageRelayRange({ period: "7d" }, anchor);
  assert.equal(d7?.startDate, "2026-12-20");
  assert.equal(d7?.endDate, "2026-12-26");

  const d30 = normalizeUsageRelayRange({ period: "30d", includeHeatmap: false }, anchor);
  assert.equal(d30?.startDate, "2026-11-27");
  assert.equal(d30?.endDate, "2026-12-26");
  assert.equal(d30?.includeHeatmap, false);

  const custom = normalizeUsageRelayRange({ period: "custom", startDate: "2026-12-01", endDate: "2026-12-10" }, anchor);
  assert.equal(custom?.startDate, "2026-12-01");
  assert.equal(custom?.endDate, "2026-12-10");

  // Invalid inputs must return null
  assert.equal(normalizeUsageRelayRange({ period: "year" as never }, anchor), null);
  assert.equal(normalizeUsageRelayRange({ period: "custom", startDate: "2026-02-30", endDate: "2026-03-01" }, anchor), null);
  assert.equal(normalizeUsageRelayRange({ period: "custom", startDate: "2026-12-20", endDate: "2026-12-10" }, anchor), null);
  assert.equal(normalizeUsageRelayRange({ period: "custom", startDate: "2026-01-01", endDate: "2026-12-26" }, anchor), null);
});

test("validateUsageRelaySnapshot enforces schema, bounds, and zero PROD channel invariant", () => {
  const snap = makeSnapshot({ hostId: "mac-a", hostName: "MacBook Pro" });
  assert.ok(validateUsageRelaySnapshot(snap));

  // Reject wrong version or forbidden "prod" channel
  assert.equal(validateUsageRelaySnapshot({ ...snap, v: 2 }), null);
  assert.equal(validateUsageRelaySnapshot({ ...snap, channel: "prod" }), null);
  assert.equal(validateUsageRelaySnapshot({ ...snap, hostId: "" }), null);

  // Allow "dev" channel only
  const devSnap = validateUsageRelaySnapshot({ ...snap, channel: "dev" });
  assert.equal(devSnap?.channel, "dev");

  // Clamps excessive arrays safely
  const hugeModels = Array.from({ length: 40 }, (_, i) => ({
    model: `m-${i}`,
    input: 100,
    output: 10,
    cacheRead: 0,
    cacheCreate5m: 0,
    cacheCreate1h: 0,
    cost: i * 0.1,
    calls: 1,
  }));
  const clamped = clampUsageRelaySnapshot({ ...snap, models: hugeModels });
  assert.equal(clamped.models.length, USAGE_RELAY_LIMITS.maxModels);
  assert.equal(clamped.models[0].model, "m-39");
});

test("mergeDeviceUsageSnapshots aggregates, deduplicates, filters, and tracks offline As of labels", () => {
  const now = new Date("2026-12-26T15:00:00.000Z");
  const snapA = makeSnapshot({
    hostId: "mac-a",
    hostName: "Work MacBook",
    capturedAt: "2026-12-26T14:55:00.000Z",
    totals: { sessions: 4, input: 100_000, output: 20_000, cacheRead: 200_000, cacheCreate5m: 10_000, cacheCreate1h: 0, totalTokens: 330_000, cost: 3.0 },
  });
  const snapAOlder = makeSnapshot({
    hostId: "mac-a",
    hostName: "Work MacBook",
    capturedAt: "2026-12-26T12:00:00.000Z",
    totals: { sessions: 1, input: 10_000, output: 1_000, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, totalTokens: 11_000, cost: 0.2 },
  });
  const snapB = makeSnapshot({
    hostId: "mac-b",
    hostName: "Studio Server",
    kind: "server",
    capturedAt: "2026-12-26T14:02:00.000Z",
    totals: { sessions: 2, input: 50_000, output: 10_000, cacheRead: 100_000, cacheCreate5m: 0, cacheCreate1h: 0, totalTokens: 160_000, cost: 1.0 },
    buckets: [
      { key: "h:09", label: "09:00", hourStart: 9, input: 20_000, output: 5_000, cacheRead: 40_000, cacheCreate5m: 0, cacheCreate1h: 0, cost: 0.4, calls: 4 },
      { key: "h:10", label: "10:00", hourStart: 10, input: 30_000, output: 5_000, cacheRead: 60_000, cacheCreate5m: 0, cacheCreate1h: 0, cost: 0.6, calls: 6 },
    ],
    models: [
      { model: "claude-opus-4-6", input: 30_000, output: 5_000, cacheRead: 60_000, cacheCreate5m: 0, cacheCreate1h: 0, cost: 0.6, calls: 6 },
      { model: "gpt-5.4", input: 20_000, output: 5_000, cacheRead: 40_000, cacheCreate5m: 0, cacheCreate1h: 0, cost: 0.4, calls: 4 },
    ],
    projects: [
      { name: "feynest", key: "feynest", input: 50_000, output: 10_000, cacheRead: 100_000, cacheCreate5m: 0, cacheCreate1h: 0, cost: 1.0, calls: 10 },
    ],
    heatmap: [{ date: "2026-12-26", tokens: 160_000, cost: 1.0 }],
    quotas: [{ provider: "codex", fiveHourPct: 55, sevenDayPct: 30, fetchedAt: Date.parse("2026-12-26T14:02:00.000Z") }],
  });

  const merged = mergeDeviceUsageSnapshots(
    [
      { hostId: "mac-a", hostName: "Work MacBook", isLocal: true, online: true, snapshot: snapAOlder },
      { hostId: "mac-a", hostName: "Work MacBook", isLocal: true, online: true, snapshot: snapA },
      { hostId: "mac-b", hostName: "Studio Server", kind: "server", online: false, lastSeenAt: snapB.capturedAt, snapshot: snapB },
    ],
    { now, timeZone: "UTC" },
  );

  // Deduped to 2 hosts, newest snapA won
  assert.equal(merged.allHostIds.length, 2);
  assert.equal(merged.isAllDevices, true);
  assert.equal(merged.onlineCount, 1);
  assert.equal(merged.cachedCount, 1);
  assert.equal(merged.offlineCount, 0);
  assert.equal(merged.totals.sessions, 6);
  assert.equal(merged.totals.cost, 4.0);
  assert.equal(merged.totals.totalTokens, 490_000);
  assert.equal(merged.buckets.length, 2);
  assert.equal(merged.buckets[0].key, "h:09");
  assert.equal(merged.buckets[0].cost, 2.9);
  assert.equal(merged.models.length, 2);
  assert.equal(merged.models[0].model, "claude-opus-4-6");
  assert.equal(merged.models[0].cost, 3.1);
  assert.equal(merged.projects.length, 1);
  assert.equal(merged.projects[0].cost, 3.5);
  assert.equal(merged.heatmap["2026-12-26"].cost, 3.5);

  const studio = merged.devices.find((d) => d.hostId === "mac-b")!;
  assert.equal(studio.status, "cached");
  assert.equal(studio.asOfLabel, "As of 14:02");
  assert.equal(studio.sharePct, 25);

  // Offline cached quota is marked stale
  const studioQuota = merged.quotas.find((q) => q.hostId === "mac-b")!;
  assert.equal(studioQuota.stale, true);

  // Filtering to a single host
  const filtered = mergeDeviceUsageSnapshots(
    [
      { hostId: "mac-a", hostName: "Work MacBook", isLocal: true, online: true, snapshot: snapA },
      { hostId: "mac-b", hostName: "Studio Server", online: false, snapshot: snapB },
    ],
    { selectedHostIds: ["mac-b"], now, timeZone: "UTC" },
  );
  assert.equal(filtered.isAllDevices, false);
  assert.deepEqual(filtered.selectedHostIds, ["mac-b"]);
  assert.equal(filtered.totals.cost, 1.0);
  assert.equal(filtered.devices.length, 1);

  assert.equal(formatAsOfLabel("2026-12-26T14:02:00.000Z", { now, timeZone: "UTC" }), "As of 14:02");
  assert.equal(
    formatUsageDeviceScopeLabel(
      [
        { hostId: "mac-a", hostName: "Work MacBook" },
        { hostId: "mac-b", hostName: "Studio Server" },
      ],
      [],
    ),
    "All devices (2)",
  );
  assert.equal(
    formatUsageDeviceScopeLabel(
      [
        { hostId: "mac-a", hostName: "Work MacBook" },
        { hostId: "mac-b", hostName: "Studio Server" },
      ],
      ["mac-b"],
    ),
    "Studio Server",
  );
});

// ── 2. Host-Side Builder & E2EE MobileBridge `get_usage` ────────────────────

class FakePhone {
  readonly deviceId = crypto.randomUUID();
  readonly agree = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly faceId = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  key: Buffer | null = null;
  seq = 0;

  pairRequest(macId: string, code: string): MobileWire {
    const agreeKey = x963FromKey(this.agree.publicKey);
    const faceIdKey = x963FromKey(this.faceId.publicKey);
    return {
      kind: "pair_request",
      deviceId: this.deviceId,
      deviceName: "Test iPhone",
      agreeKey,
      faceIdKey,
      proof: macHmac(code, pairingTranscript({ macId, deviceId: this.deviceId, agreeKey, faceIdKey })),
    };
  }

  derive(macId: string, macAgreeKey: string): void {
    const secret = crypto.diffieHellman({ privateKey: this.agree.privateKey, publicKey: keyFromX963(macAgreeKey) });
    this.key = Buffer.from(crypto.hkdfSync("sha256", secret, Buffer.from(`${macId}\n${this.deviceId}`), Buffer.from("feynest-mobile-v1"), 32));
  }

  command(cmd: MobileCommand, opts?: { at?: string; seq?: number }): MobileWire {
    const seq = opts?.seq ?? ++this.seq;
    return {
      kind: "cmd",
      from: this.deviceId,
      box: seal(this.key!, JSON.stringify({ v: 1, seq, at: opts?.at ?? new Date().toISOString(), cmd })),
    };
  }

  read(wire: MobileWire): MobileEvent | null {
    if (wire.kind !== "evt" || wire.to !== this.deviceId) return null;
    const plain = open(this.key!, wire.box);
    return plain ? (JSON.parse(plain) as MobileEvent) : null;
  }
}

function minimalChat(): BridgeChat {
  return {
    running: () => false,
    busy: () => false,
    transcript: () => null,
    send: () => true,
    interrupt: () => {},
    answer: () => ({ ok: true }),
    answerQuestion: () => ({ ok: true }),
    openAsks: () => [],
    lastReply: () => null,
  };
}

test("buildLocalUsageRelaySnapshot sanitizes paths and converts QuotaHub snapshots", async () => {
  const quota = toRelayQuotaProvider("claude", {
    fiveHour: { utilization: 0.42, resetsAt: "2026-12-26T15:00:00.000Z" },
    sevenDay: { utilization: 0.18, resetsAt: "2026-12-31T00:00:00.000Z" },
    fetchedAt: 1700000000000,
    source: "oauth-api",
  });
  assert.equal(quota?.fiveHourPct, 42);
  assert.equal(quota?.sevenDayPct, 18);

  const snap = await buildLocalUsageRelaySnapshot(
    {
      identity: { hostId: () => "local-mac-1", hostName: () => "My Mac", kind: "laptop" },
      collectDay: async (date) => ({
        date,
        sessions: 2,
        sessionUsage: [],
        totalInput: 50_000,
        totalOutput: 10_000,
        totalCacheRead: 100_000,
        totalCacheCreate5m: 5_000,
        totalCacheCreate1h: 0,
        totalCost: 1.25,
        buckets: [
          { label: "09:00", hourStart: 9, input: 50_000, output: 10_000, cacheRead: 100_000, cacheCreate5m: 5_000, cacheCreate1h: 0, cost: 1.25, calls: 5 },
        ],
        projects: [
          { path: "/Users/secretuser/private-repo", name: "", input: 50_000, output: 10_000, cacheRead: 100_000, cacheCreate5m: 5_000, cacheCreate1h: 0, cost: 1.25, calls: 5 },
        ],
        models: [
          { model: "claude-sonnet-4-6", input: 50_000, output: 10_000, cacheRead: 100_000, cacheCreate5m: 5_000, cacheCreate1h: 0, cost: 1.25, calls: 5 },
        ],
      }),
      collectHeatmap: async () => ({ "2026-12-26": { tokens: 165_000, cost: 1.25 } }),
      readQuotas: () => (quota ? [quota] : []),
      now: () => new Date("2026-12-26T10:00:00.000Z"),
    },
    { period: "today", date: "2026-12-26" },
  );

  assert.equal(snap.v, 1);
  assert.equal(snap.channel, undefined); // zero PROD badge
  assert.equal(snap.projects[0].name, "private-repo");
  assert.ok(!JSON.stringify(snap).includes("/Users/secretuser"), "must never leak absolute local filesystem paths over relay");
  assert.equal(snap.quotas?.[0].fiveHourPct, 42);
});

test("MobileBridge serves E2EE get_usage with auth, validation, replay protection, and clock skew checks", async () => {
  assert.ok(MOBILE_FEATURES.includes("usage_relay"));

  const out: MobileWire[] = [];
  const nowMs = Date.parse("2026-12-26T12:00:00.000Z");
  const devices = new DeviceStore(memoryPersistence(), () => ({
    macId: "mac-bridge-1",
    macKey: newMacKeyPair(),
    relayKey: newRelayKey(),
    devices: [],
  }));
  const sampleSnap = makeSnapshot({ hostId: "mac-bridge-1", hostName: "Studio Mac" });

  const bridge = new MobileBridge({
    devices,
    macName: () => "Studio Mac",
    managers: async () => [],
    chat: minimalChat(),
    getUsage: async (range) => ({
      ...sampleSnap,
      range: { period: range.period, startDate: range.startDate, endDate: range.endDate },
    }),
    send: (w) => out.push(w),
    now: () => nowMs,
  });

  const phone = new FakePhone();
  const { macId, code } = bridge.startPairing();
  await bridge.handleWire(phone.pairRequest(macId, code), phone.deviceId);
  const pairRes = out.find((w): w is Extract<MobileWire, { kind: "pair_result" }> => w.kind === "pair_result");
  assert.ok(pairRes && pairRes.ok);
  phone.derive(macId, pairRes.macAgreeKey);
  out.length = 0;

  // 1. Valid get_usage returns encrypted usage_snapshot + ok result
  await bridge.handleWire(
    phone.command(
      { type: "get_usage", requestId: "req-1", range: { period: "7d", endDate: "2026-12-26" } },
      { at: new Date(nowMs).toISOString() },
    ),
    phone.deviceId,
  );
  const events = out.map((w) => phone.read(w)).filter((e): e is MobileEvent => e !== null);
  const snapEvt = events.find((e) => e.type === "usage_snapshot");
  assert.ok(snapEvt && snapEvt.type === "usage_snapshot");
  assert.equal(snapEvt.requestId, "req-1");
  assert.equal(snapEvt.snapshot.range.period, "7d");
  assert.equal(snapEvt.snapshot.range.startDate, "2026-12-20");
  assert.ok(events.some((e) => e.type === "result" && e.ok));

  // 2. Replay of the exact same seq is dropped
  const prevLen = out.length;
  await bridge.handleWire(
    phone.command({ type: "get_usage", requestId: "replay" }, { at: new Date(nowMs).toISOString(), seq: phone.seq }),
    phone.deviceId,
  );
  assert.equal(out.length, prevLen);

  // 3. Spoofed sender `from` mismatch is dropped
  await bridge.handleWire(
    phone.command({ type: "get_usage", requestId: "spoof" }, { at: new Date(nowMs).toISOString() }),
    "wrong-device-id",
  );
  assert.equal(out.length, prevLen);

  // 4. Malformed range returns explicit refusal
  out.length = 0;
  await bridge.handleWire(
    phone.command(
      { type: "get_usage", range: { period: "custom", startDate: "not-a-date", endDate: "2026-12-26" } },
      { at: new Date(nowMs).toISOString() },
    ),
    phone.deviceId,
  );
  const malformedEvt = out.map((w) => phone.read(w)).find((e) => e?.type === "result");
  assert.ok(malformedEvt && malformedEvt.type === "result" && !malformedEvt.ok);
  assert.equal(malformedEvt.refusal, "malformed");

  // 5. Stale command (> 2 min clock skew) returns explicit too_old refusal
  out.length = 0;
  await bridge.handleWire(
    phone.command(
      { type: "get_usage" },
      { at: new Date(nowMs - 5 * 60_000).toISOString() },
    ),
    phone.deviceId,
  );
  const staleEvt = out.map((w) => phone.read(w)).find((e) => e?.type === "result");
  assert.ok(staleEvt && staleEvt.type === "result" && !staleEvt.ok);
  assert.equal(staleEvt.refusal, "too_old");
});

// ── 3. Desktop Main-Process MultiDeviceUsageAggregator & Encrypted Cache ────

test("MultiDeviceUsageAggregator merges live peers, encrypts cache, and serves offline fallback", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-usage-relay-"));
  try {
    // Simple reversible test SecretBox (XOR + prefix) to verify sealing/unsealing path
    const testSecretBox = {
      available: () => true,
      encrypt: (text: string) => Buffer.from(`SEALED:${Buffer.from(text, "utf8").toString("base64")}`, "utf8"),
      decrypt: (buf: Buffer) => {
        const s = buf.toString("utf8");
        assert.ok(s.startsWith("SEALED:"));
        return Buffer.from(s.slice(7), "base64").toString("utf8");
      },
    };

    let remoteOnline = true;
    const remoteSnap = makeSnapshot({
      hostId: "remote-studio",
      hostName: "Mac Studio",
      kind: "desktop",
      capturedAt: "2026-12-26T14:02:00.000Z",
      totals: { sessions: 5, input: 80_000, output: 15_000, cacheRead: 200_000, cacheCreate5m: 0, cacheCreate1h: 0, totalTokens: 295_000, cost: 3.2 },
    });

    const adapter: RemoteUsageHostAdapter = {
      id: "test-e2ee-relay",
      listPeers: () => [
        {
          hostId: "remote-studio",
          hostName: "Mac Studio",
          kind: "desktop",
          online: remoteOnline,
          lastSeenAt: remoteSnap.capturedAt,
        },
      ],
      fetchUsage: async (hostId) => (remoteOnline && hostId === "remote-studio" ? remoteSnap : null),
    };

    const localDeps = {
      identity: { hostId: () => "local-mbp", hostName: () => "MacBook Pro", kind: "laptop" as const },
      collectDay: async (date: string) => ({
        date,
        sessions: 2,
        sessionUsage: [],
        totalInput: 40_000,
        totalOutput: 10_000,
        totalCacheRead: 100_000,
        totalCacheCreate5m: 0,
        totalCacheCreate1h: 0,
        totalCost: 1.8,
        buckets: [
          { label: "09:00", hourStart: 9, input: 40_000, output: 10_000, cacheRead: 100_000, cacheCreate5m: 0, cacheCreate1h: 0, cost: 1.8, calls: 6 },
        ],
        projects: [
          { path: "/repo/feynest", name: "feynest", input: 40_000, output: 10_000, cacheRead: 100_000, cacheCreate5m: 0, cacheCreate1h: 0, cost: 1.8, calls: 6 },
        ],
        models: [
          { model: "claude-opus-4-6", input: 40_000, output: 10_000, cacheRead: 100_000, cacheCreate5m: 0, cacheCreate1h: 0, cost: 1.8, calls: 6 },
        ],
      }),
      collectHeatmap: async () => ({ "2026-12-26": { tokens: 150_000, cost: 1.8 } }),
      now: () => new Date("2026-12-26T14:30:00.000Z"),
    };

    const agg1 = new MultiDeviceUsageAggregator({
      dataDir: tmpDir,
      secrets: testSecretBox,
      local: localDeps,
      adapters: [adapter],
      now: () => new Date("2026-12-26T14:30:00.000Z"),
    });

    // Live query fetches both local and remote and writes sealed cache
    const live = await agg1.queryUnified({ range: { period: "today", date: "2026-12-26" } });
    assert.equal(live.totals.cost, 5.0);
    assert.equal(live.onlineCount, 2);
    assert.equal(live.cachedCount, 0);

    const cachePath = path.join(tmpDir, "usage-relay-cache.json");
    assert.ok(fs.existsSync(cachePath));
    const diskRaw = fs.readFileSync(cachePath, "utf8");
    assert.ok(diskRaw.includes('"sealed":true'));
    assert.ok(!diskRaw.includes("Mac Studio"), "sealed cache must not contain plaintext host names");

    // Restart aggregator with remote peer offline -> serves cached read-only snapshot with As of label
    remoteOnline = false;
    const agg2 = new MultiDeviceUsageAggregator({
      dataDir: tmpDir,
      secrets: testSecretBox,
      local: localDeps,
      adapters: [adapter],
      now: () => new Date("2026-12-26T14:45:00.000Z"),
    });

    const offline = await agg2.queryUnified({ range: { period: "today", date: "2026-12-26" } });
    assert.equal(offline.totals.cost, 5.0);
    assert.equal(offline.onlineCount, 1);
    assert.equal(offline.cachedCount, 1);
    const cachedStudio = offline.devices.find((d) => d.hostId === "remote-studio")!;
    assert.equal(cachedStudio.status, "cached");
    assert.ok(cachedStudio.asOfLabel?.startsWith("As of "));

    // Device listing & cache cleanup
    const listed = await agg2.listDevices();
    assert.equal(listed.length, 2);
    assert.equal(listed.find((d) => d.hostId === "remote-studio")?.hasCachedSnapshot, true);
    agg2.clearCachedHost("remote-studio");
    const afterClear = await agg2.queryUnified({ range: { period: "today", date: "2026-12-26" } });
    assert.equal(afterClear.totals.cost, 1.8);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── 4. Desktop UI Helpers & Quiet Surface v1.0 Guardrails ───────────────────

test("Desktop multi-device UI helpers convert summaries & toggle host selection cleanly", () => {
  const merged = mergeDeviceUsageSnapshots(
    [
      { hostId: "mac-1", hostName: "MacBook", isLocal: true, online: true, snapshot: makeSnapshot({ hostId: "mac-1", hostName: "MacBook" }) },
      { hostId: "mac-2", hostName: "Studio", online: false, snapshot: makeSnapshot({ hostId: "mac-2", hostName: "Studio" }) },
    ],
    { now: new Date("2026-12-26T12:00:00.000Z"), timeZone: "UTC" },
  );

  assert.equal(shouldUseRelayMultiDevice(merged, []), true);
  const daySummary = mergedUsageToDaySummary(merged, "2026-12-26");
  assert.equal(daySummary.totalCost, 5.0);
  assert.equal(daySummary.sessions, 6);
  assert.equal(daySummary.buckets[0].hourStart, 9);

  const rangeSummary = mergedUsageToRangeSummary(merged, "2026-12-20", "2026-12-26");
  assert.equal(rangeSummary.totalCost, 5.0);

  assert.ok(extractRelayHeatmap(merged)?.["2026-12-26"]);

  // Toggle selection behavior
  const all = ["mac-1", "mac-2", "mac-3"];
  assert.deepEqual(toggleSelectedHostId(all, [], "mac-2"), ["mac-1", "mac-3"]);
  assert.deepEqual(toggleSelectedHostId(all, ["mac-1", "mac-3"], "mac-2"), []); // full set collapses to All
  assert.deepEqual(toggleSelectedHostId(all, ["mac-1"], "mac-1"), []); // empty selection collapses to All

  // Quiet Surface v1.0 static checks on new Desktop components
  for (const relPath of [
    "src/components/usage/DeviceScopeFilter.tsx",
    "src/components/usage/RelayDeviceBreakdown.tsx",
  ]) {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, "..", relPath), "utf8");
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(src), false, `${relPath} must contain 0 hardcoded #hex colors`);
    assert.equal(/\bSparkles\b/.test(src), false, `${relPath} must contain 0 sparkle icons`);
    assert.equal(/>PROD</.test(src), false, `${relPath} must contain 0 PROD badges`);
    assert.equal(/<select\b/.test(src), false, `${relPath} must not use raw <select>`);
    assert.equal(/type=["']checkbox["']/.test(src), false, `${relPath} must use canonical Checkbox primitive`);
  }
});

// ── 5. Mobile MultiHostManager End-to-End Usage over Real E2EE MobileBridge ─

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
    const secret = crypto.diffieHellman({ privateKey: this.agree.privateKey, publicKey: keyFromX963(macAgreeKey) });
    this.sessions.set(macId, Buffer.from(crypto.hkdfSync("sha256", secret, Buffer.from(`${macId}\n${this.deviceId()}`), Buffer.from("feynest-mobile-v1"), 32)));
    return true;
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

function createDirectRelayWorld(opts: { macId: string; macName: string; snapshot: UsageRelaySnapshotV1; nowMs: number; getUsage?: (range: NormalizedUsageRelayRangeV1) => Promise<UsageRelaySnapshotV1> }) {
  const relayKey = newRelayKey();
  const roomId = relayIdFor(relayKey.publicKey);
  const devices = new DeviceStore(memoryPersistence(), () => ({
    macId: opts.macId,
    macKey: newMacKeyPair(),
    relayKey,
    devices: [],
  }));

  let activeSock: Socket | null = null;
  let macOnline = true;
  let answering = true;

  const bridge = new MobileBridge({
    devices,
    macName: () => opts.macName,
    managers: async () => [],
    workdesks: async () => [],
    chat: minimalChat(),
    getUsage: opts.getUsage ?? (async (range) => ({
      ...opts.snapshot,
      range: { period: range.period, startDate: range.startDate, endDate: range.endDate },
    })),
    send: (wire) => {
      activeSock?.onmessage?.({ data: JSON.stringify({ t: "recv", from: "mac", wire, at: opts.nowMs }) });
    },
    now: () => opts.nowMs,
  });

  const makeSocket = (): Socket => {
    let devId = "";
    const sock: Socket = {
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send(raw: string) {
        if (raw === "ping") return;
        const frame = JSON.parse(raw) as Record<string, unknown>;
        if (frame.t === "hello") {
          const spki = Buffer.from(String(frame.key), "base64url");
          devId = crypto.createHash("sha256").update(spki).digest("base64url");
          queueMicrotask(() => {
            sock.onmessage?.({ data: JSON.stringify({ t: "welcome", v: 1, role: "device", id: devId, macOnline }) });
          });
        } else if (frame.t === "send" && macOnline && answering) {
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
  };

  return {
    macId: opts.macId,
    roomId,
    setAnswering(on: boolean) {
      answering = on;
    },
    setOnline(on: boolean) {
      macOnline = on;
      activeSock?.onmessage?.({ data: JSON.stringify({ t: "presence", id: "mac", online: on, at: opts.nowMs }) });
    },
    invite(): PairInvite {
      const { macId, code } = bridge.startPairing();
      return {
        macId,
        macName: opts.macName,
        code,
        roomId,
        invite: "i".repeat(32),
        relayUrl: `https://relay.example.test/${roomId}`,
      };
    },
    makeSocket,
  };
}

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
};

test("Mobile MultiHostManager fetches E2EE usage across 2 Macs, filters devices, and keeps offline cache", async () => {
  const nowMs = Date.parse("2026-12-26T14:30:00.000Z");
  const snapA = makeSnapshot({
    hostId: "mac-personal",
    hostName: "Personal MacBook",
    capturedAt: "2026-12-26T14:29:00.000Z",
    totals: { sessions: 3, input: 100_000, output: 20_000, cacheRead: 200_000, cacheCreate5m: 0, cacheCreate1h: 0, totalTokens: 320_000, cost: 2.25 },
  });
  const snapB = makeSnapshot({
    hostId: "mac-work",
    hostName: "Work Mac Studio",
    capturedAt: "2026-12-26T14:28:00.000Z",
    totals: { sessions: 4, input: 150_000, output: 30_000, cacheRead: 300_000, cacheCreate5m: 0, cacheCreate1h: 0, totalTokens: 480_000, cost: 3.75 },
    quotas: [{ provider: "codex", fiveHourPct: 60, sevenDayPct: 25, fetchedAt: nowMs }],
  });

  const macA = createDirectRelayWorld({ macId: "mac-personal", macName: "Personal MacBook", snapshot: snapA, nowMs });
  const macB = createDirectRelayWorld({ macId: "mac-work", macName: "Work Mac Studio", snapshot: snapB, nowMs });
  const keys = new NodePhoneKeys();

  const manager = new MultiHostManager({
    keys,
    deviceName: "Shreyansh's iPhone",
    pushSandbox: true,
    now: () => nowMs,
    setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    connect: (url) => (url.includes(macA.roomId) ? macA.makeSocket() : macB.makeSocket()),
  });

  await manager.pair(macA.invite());
  await manager.pair(macB.invite());
  await settle();

  // Fetch usage across both Macs over E2EE
  manager.loadAllUsage({ period: "today", date: "2026-12-26" });
  await settle();

  const combined = manager.mergedUsage({ period: "today", date: "2026-12-26" });
  assert.equal(combined.devices.length, 2);
  assert.equal(combined.onlineCount, 2);
  assert.equal(combined.totals.cost, 6.0);
  assert.equal(combined.totals.sessions, 7);
  assert.equal(combined.quotas.length, 2);
  assert.equal(groupQuotasByDevice(combined.quotas).length, 2);

  // Filter to one device
  manager.setUsageScopeDevice("mac-personal");
  const single = manager.mergedUsage({ period: "today", date: "2026-12-26" });
  assert.equal(single.totals.cost, 2.25);
  assert.equal(single.devices.length, 1);
  assert.equal(formatMobileUsageScopePill(manager.getState().devices, manager.getState().usageScopeHostIds), "Personal MacBook");

  // Reset to All devices, take Mac B offline -> cached snapshot persists with "As of ..."
  manager.setUsageScopeAll();
  macB.setOnline(false);
  await settle();

  const withOfflineCache = manager.mergedUsage({ period: "today", date: "2026-12-26" });
  assert.equal(withOfflineCache.totals.cost, 6.0);
  assert.equal(withOfflineCache.onlineCount, 1);
  assert.equal(withOfflineCache.cachedCount, 1);
  const offlineMac = withOfflineCache.devices.find((d) => d.hostId === "mac-work")!;
  assert.equal(offlineMac.status, "cached");
  assert.equal(describeDeviceUsageStatus(offlineMac).tone, "warn");
  assert.ok(describeDeviceUsageStatus(offlineMac).label.startsWith("As of "));

  // Mobile view-model formatters
  assert.equal(formatMobileCost(6.0), "$6.00");
  assert.equal(formatMobileCost(0.456), "$0.456");
  assert.equal(formatMobileTokens(800_000), "800.0K");
  assert.equal(formatMobileModelName("claude-opus-4-6"), "Opus 4.6");
  assert.ok(summarizeUsageHeadline(withOfflineCache).includes("$6.00"));
  assert.ok(usageRangeCacheKey({ period: "today", startDate: "2026-12-26", endDate: "2026-12-26" }) === "today:2026-12-26:2026-12-26");

  manager.disconnect();
});

test("Mobile usage never counts another day, calls a silent Mac live, or keeps loading a Mac that slept", async () => {
  let nowMs = new Date(2026, 11, 25, 23, 50).getTime();
  const world = createDirectRelayWorld({ macId: "mac-work", macName: "Work", snapshot: makeSnapshot({ hostId: "mac-work", hostName: "Work", capturedAt: new Date(nowMs).toISOString() }), nowMs });
  const manager = new MultiHostManager({
    keys: new NodePhoneKeys(),
    deviceName: "iPhone",
    pushSandbox: true,
    now: () => nowMs,
    setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    connect: () => world.makeSocket(),
  });
  await manager.pair(world.invite());
  await settle();

  // Paired and awake, nothing asked yet.
  const before = manager.mergedUsage({ period: "today" });
  assert.equal(before.devices[0].status, "unavailable");
  assert.equal(before.onlineCount, 0);
  assert.deepEqual(describeDeviceUsageStatus(before.devices[0]), { label: "No data yet", tone: "muted" });

  manager.loadAllUsage({ period: "today" });
  manager.loadAllUsage({ period: "7d" });
  await settle();
  const cost = manager.mergedUsage({ period: "today" }).totals.cost;
  assert.ok(cost > 0);

  // Past midnight: yesterday isn't today, but the last 7 days are still worth showing, as of then.
  nowMs = new Date(2026, 11, 26, 0, 10).getTime();
  assert.equal(manager.mergedUsage({ period: "today" }).totals.cost, 0);
  const week = manager.mergedUsage({ period: "7d" });
  assert.equal(week.totals.cost, cost);
  assert.equal(week.devices[0].status, "cached");

  world.setAnswering(false);
  manager.loadAllUsage({ period: "today" });
  await settle();
  const loading = () => Object.values(manager.getState().devices[0].usageByRange).some((u) => u.loading);
  assert.equal(loading(), true);
  world.setOnline(false);
  await settle();
  assert.equal(loading(), false);
  manager.disconnect();
});

test("Mobile usage comes in steps, survives a relaunch sealed, and is gone after unpairing", async () => {
  let nowMs = new Date(2026, 11, 26, 14, 30).getTime();
  const heatmap = [{ date: "2026-12-25", tokens: 10, cost: 1 }, { date: "2026-12-26", tokens: 20, cost: 2 }];
  const accounts = [{ id: "acct_1", harness: "claude" as const, label: "Work", email: "me@example.com", status: "connected" as const, fiveHour: { usedPct: 34 }, fetchedAt: nowMs }];
  const full = makeSnapshot({ hostId: "mac-work", hostName: "Work", capturedAt: new Date(nowMs).toISOString() });
  const asked: string[] = [];
  const release: Record<string, () => void> = {};
  const world = createDirectRelayWorld({
    macId: "mac-work", macName: "Work", snapshot: full, nowMs,
    getUsage: async (range) => {
      const wave = range.detail ?? "numbers";
      asked.push(`${wave}:${range.includeHeatmap}`);
      await new Promise<void>((resolve) => { release[wave] = resolve; });
      const at = { ...full, capturedAt: new Date(nowMs).toISOString(), heatmap: undefined, quotas: undefined, accounts, range: { period: range.period, startDate: range.startDate, endDate: range.endDate } };
      if (wave === "accounts") return { ...at, partial: "accounts", totals: { ...full.totals, cost: 0, totalTokens: 0 }, buckets: [], models: [], projects: [] };
      return wave === "activity" ? { ...at, heatmap, streaks: { activeDays: 2, current: 2, longest: 2, lastActiveDate: "2026-12-26" } } : at;
    },
  });
  const kept = new Map<string, string>();
  const keys = new NodePhoneKeys();
  const phone = () => new MultiHostManager({
    keys,
    deviceName: "iPhone",
    pushSandbox: true,
    now: () => nowMs,
    setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    connect: () => world.makeSocket(),
    usageCache: { read: (id) => kept.get(id) ?? null, write: (id, s) => void kept.set(id, s), clear: (id) => void kept.delete(id) },
  });
  const first = phone();
  await first.pair(world.invite());
  await settle();
  const today = (m: MultiHostManager) => m.mergedUsage({ period: "today" });
  const waiting = (m: MultiHostManager, what?: "activity") => isUsageOnItsWay(m.getState().devices, "today", what);

  first.loadAllUsage();
  await settle();
  assert.deepEqual(asked, ["accounts:false"]);
  release.accounts();
  await settle();
  // Accounts are up while the numbers are still coming, and nothing says $0.00.
  assert.equal(today(first).accounts[0].label, "Work");
  assert.equal(hasUsageNumbers(today(first)), false);
  assert.equal(waiting(first), true);
  assert.deepEqual(asked.slice(1), ["numbers:false", "activity:true"]);

  release.numbers();
  await settle();
  // The numbers don't wait for the heatmap.
  assert.equal(today(first).totals.cost, full.totals.cost);
  assert.equal(today(first).streaks, null);
  assert.deepEqual([waiting(first), waiting(first, "activity")], [false, true]);

  release.activity();
  await settle();
  assert.equal(today(first).streaks?.current, 2);
  assert.equal(waiting(first, "activity"), false);
  first.disconnect();

  // The next launch, with the Mac asleep: all of it is there at once, as of then.
  assert.equal([...kept.values()].join().includes("me@example.com"), false);
  world.setOnline(false);
  nowMs += 60_000;
  const second = phone();
  second.connect();
  const back = today(second);
  assert.equal(back.totals.cost, full.totals.cost);
  assert.equal(back.accounts[0].stale, true);
  assert.equal(back.streaks?.longest, 2);
  assert.equal(back.devices[0].status, "cached");

  // Awake again, it isn't called live until it has answered.
  world.setOnline(true);
  await settle();
  assert.equal(today(second).devices[0].status, "cached");
  second.loadAllUsage();
  for (const wave of ["accounts", "numbers", "activity"]) {
    await settle();
    release[wave]();
  }
  await settle();
  assert.equal(today(second).devices[0].status, "live");

  await second.disconnectDevice("mac-work");
  assert.equal(kept.size, 0);
});

test("Mobile usage from a Mac that doesn't know the steps asks for the numbers only once", async () => {
  const nowMs = Date.parse("2026-12-26T14:30:00.000Z");
  const asked: boolean[] = [];
  const full = makeSnapshot({ hostId: "mac-old", hostName: "Old", capturedAt: new Date(nowMs).toISOString() });
  const world = createDirectRelayWorld({
    macId: "mac-old", macName: "Old", snapshot: full, nowMs,
    getUsage: async (range) => {
      asked.push(range.includeHeatmap);
      return { ...full, range: { period: range.period, startDate: range.startDate, endDate: range.endDate }, heatmap: range.includeHeatmap ? [{ date: range.endDate, tokens: 5, cost: 1 }] : undefined };
    },
  });
  const manager = new MultiHostManager({
    keys: new NodePhoneKeys(), deviceName: "iPhone", pushSandbox: true, now: () => nowMs,
    setTimer: (fn, ms) => setTimeout(fn, ms).unref(), clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    connect: () => world.makeSocket(),
  });
  await manager.pair(world.invite());
  await settle();
  manager.loadAllUsage();
  await settle();
  assert.deepEqual(asked, [false, true]);
  const merged = manager.mergedUsage();
  assert.equal(merged.totals.cost, full.totals.cost);
  assert.equal(merged.streaks?.current, 1, "worked out from its heatmap");
  assert.equal(isUsageOnItsWay(manager.getState().devices, "today", "activity"), false);
  manager.disconnect();
});
