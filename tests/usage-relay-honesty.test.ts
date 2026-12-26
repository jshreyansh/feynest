import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MultiDeviceUsageAggregator,
  createRemoteHostsUsageAdapter,
  type RemoteUsageHostAdapter,
} from "../electron/usage-relay.ts";
import type { RemoteHost } from "../shared/host-protocol.ts";
import {
  mergeDeviceUsageSnapshots,
  snapshotForRange,
  validateUsageRelaySnapshot,
  type NormalizedUsageRelayRangeV1,
  type UsageRelayRangeV1,
  type UsageRelaySnapshotV1,
} from "../shared/usage-relay.ts";

import { awaitingRelayUsage, extractRelayHeatmap } from "../src/components/usage/multi-device-utils.ts";
import { useUsageStore } from "../src/stores/usageStore.ts";
import { hostStatesKey } from "../src/remote/remoteStore.ts";

/** Usage across devices never says more than it knows: which day, which device, and whether it's live. */

const NOW = new Date("2026-12-26T14:30:00.000Z");
const none = { sessions: 0, input: 0, output: 0, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, totalTokens: 0, cost: 0 };

function snap(hostId: string, range: UsageRelaySnapshotV1["range"], cost: number, capturedAt = NOW.toISOString()): UsageRelaySnapshotV1 {
  return { v: 1, hostId, hostName: hostId, capturedAt, range, totals: { ...none, sessions: 1, input: 1_000, totalTokens: 1_000, cost }, buckets: [], models: [], projects: [] };
}
const day = (date: string): UsageRelaySnapshotV1["range"] => ({ period: "today", startDate: date, endDate: date });
const asked = (r: UsageRelaySnapshotV1["range"]): NormalizedUsageRelayRangeV1 => ({ ...r, includeHeatmap: true, includeQuotas: true });

function rig(t: TestContext, adapter?: RemoteUsageHostAdapter) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-usage-honest-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const agg = new MultiDeviceUsageAggregator({
    dataDir,
    secrets: null,
    now: () => NOW,
    remoteTimeoutMs: 40,
    adapters: adapter ? [adapter] : [],
    local: {
      identity: { hostId: () => "here", hostName: () => "Here" },
      collectDay: async (date) => ({ date, sessions: 0, sessionUsage: [], totalInput: 0, totalOutput: 0, totalCacheRead: 0, totalCacheCreate5m: 0, totalCacheCreate1h: 0, totalCost: 0, buckets: [], projects: [], models: [] }),
      collectRange: async (startDate, endDate) => ({ startDate, endDate, days: [], sessions: 0, totalInput: 0, totalOutput: 0, totalCacheRead: 0, totalCacheCreate5m: 0, totalCacheCreate1h: 0, totalCost: 0, projects: [], models: [] }),
      collectHeatmap: async () => ({}),
    },
  });
  return agg;
}
const peer = (online: boolean, fetchUsage: RemoteUsageHostAdapter["fetchUsage"]): RemoteUsageHostAdapter => ({
  id: "t",
  listPeers: () => [{ hostId: "work", hostName: "Work", online }],
  fetchUsage,
});

test("a device that's awake but didn't answer isn't shown as live with zeros", async (t) => {
  for (const fetchUsage of [async () => null, () => new Promise<null>(() => {})]) {
    const merged = await rig(t, peer(true, fetchUsage)).queryUnified({ range: day("2026-12-26") });
    const work = merged.devices.find((d) => d.hostId === "work")!;
    assert.equal(work.status, "unavailable");
    assert.equal(work.asOfLabel, "No data yet");
    assert.equal(merged.onlineCount, 1);
  }
});

test("another day's numbers are never added to the day that was asked for", async (t) => {
  const agg = rig(t, peer(false, async () => null));
  agg.ingestRemoteSnapshot(snap("work", day("2026-12-25"), 9, "2026-12-25T20:00:00.000Z"));
  assert.equal((await agg.queryUnified({ range: day("2026-12-26") })).totals.cost, 0);
  // The same day counts however it was asked for.
  const custom: UsageRelayRangeV1 = { period: "custom", startDate: "2026-12-25", endDate: "2026-12-25" };
  assert.equal((await agg.queryUnified({ range: custom })).totals.cost, 9);
  // And nothing from another custom range.
  agg.ingestRemoteSnapshot(snap("work", { period: "custom", startDate: "2026-11-01", endDate: "2026-11-30" }, 50));
  assert.equal((await agg.queryUnified({ range: { period: "custom", startDate: "2026-10-01", endDate: "2026-10-31" } })).totals.cost, 0);
});

test("a window that was still running when the device went away still counts, as of then", () => {
  const month = snap("work", { period: "custom", startDate: "2026-12-01", endDate: "2026-12-25" }, 30, "2026-12-25T12:00:00.000Z");
  const week = snap("work", { period: "7d", startDate: "2026-12-19", endDate: "2026-12-25" }, 20, "2026-12-25T12:00:00.000Z");
  const oldWeek = snap("work", { period: "7d", startDate: "2026-12-01", endDate: "2026-12-07" }, 5, "2026-12-07T12:00:00.000Z");
  // One day looked up much later isn't "this month so far".
  const firstDay = snap("work", { period: "custom", startDate: "2026-12-01", endDate: "2026-12-01" }, 1, "2026-12-26T12:00:00.000Z");
  const all = [firstDay, oldWeek, week, month];
  assert.equal(snapshotForRange(all, { period: "custom", startDate: "2026-12-01", endDate: "2026-12-26" })?.totals.cost, 30);
  assert.equal(snapshotForRange(all, { period: "7d", startDate: "2026-12-20", endDate: "2026-12-26" })?.totals.cost, 20);
  assert.equal(snapshotForRange([firstDay], { period: "custom", startDate: "2026-12-01", endDate: "2026-12-26" }), null);
  assert.equal(snapshotForRange([oldWeek], { period: "7d", startDate: "2026-12-20", endDate: "2026-12-26" }), null);
});

test("an answer for another range, or to another question, isn't used for this one", async (t) => {
  const wrongDay = await rig(t, peer(true, async () => snap("work", day("2026-12-20"), 7))).queryUnified({ range: day("2026-12-26") });
  assert.equal(wrongDay.totals.cost, 0);

  const adapter = createRemoteHostsUsageAdapter({
    remoteHosts: () => [{ hostId: "work", name: "Work", state: "online", grants: ["view"], workdesks: [] } as unknown as RemoteHost],
    remoteCommand: async () => ({ ok: true }),
    timeoutMs: 40,
  });
  const waiting = adapter.fetchUsage("work", asked(day("2026-12-26")));
  adapter.handleRemoteEvent("work", { type: "usage_snapshot", requestId: "another", snapshot: snap("work", day("2026-12-20"), 7) });
  assert.equal(await waiting, null);
});

test("a range that can't be shown is refused, not answered with today", async (t) => {
  await assert.rejects(rig(t).queryUnified({ range: { period: "custom", startDate: "2025-01-01", endDate: "2026-12-26" } }), /range/i);
});

test("a malformed list from another host never throws, and its good rows still count", () => {
  const row = { input: 1, output: 0, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, calls: 1 };
  const raw = {
    ...snap("work", day("2026-12-26"), 1),
    buckets: [null, "x", { ...row, key: {}, label: {}, cost: 1 }],
    models: [null, { ...row, model: 7, cost: 1 }, { ...row, model: "a", cost: "9" }, { ...row, model: "b", cost: 1 }],
    projects: [undefined, { ...row, name: null, cost: 1 }, { ...row, name: "p", key: "p", cost: 1 }],
    heatmap: [null, { date: "2026-12-26", tokens: 1, cost: 1 }],
    quotas: [null, { provider: "claude", fetchedAt: 1 }],
  };
  const valid = validateUsageRelaySnapshot(raw)!;
  assert.equal(typeof valid.buckets[0].key, "string");
  assert.ok(valid.models.every((m) => typeof m.model === "string"));
  assert.equal(valid.models.find((m) => m.model === "b")?.cost, 1);
  assert.ok(valid.projects.some((p) => p.name === "p"));
  assert.equal(valid.heatmap?.length, 1);
  assert.equal(valid.quotas?.length, 1);
});

test("a sleeping device with nothing saved is offline; one with numbers is as of then", () => {
  const merged = mergeDeviceUsageSnapshots(
    [
      { hostId: "a", hostName: "A", online: false, snapshot: null },
      { hostId: "b", hostName: "B", online: false, snapshot: snap("b", day("2026-12-26"), 1) },
      { hostId: "c", hostName: "C", online: true, snapshot: snap("c", day("2026-12-26"), 1) },
    ],
    { now: NOW },
  );
  assert.deepEqual(Object.fromEntries(merged.devices.map((d) => [d.hostId, d.status])), { a: "offline", b: "cached", c: "live" });
});

test("Usage shows only the answer to the last question, and drops one about other dates or devices", async (t) => {
  const calls: Array<{ input: { range: UsageRelayRangeV1; selectedHostIds?: string[] }; answer: (v: unknown) => void; fail: (e: Error) => void }> = [];
  const g = globalThis as { window?: unknown };
  const had = g.window;
  g.window = {
    feynest: { usage: { listDevices: async () => [], queryMultiDevice: (input: never) => new Promise((answer, fail) => calls.push({ input, answer, fail })) } },
  };
  t.after(() => void (g.window = had));
  const store = useUsageStore;
  const merged = (cost: number) => mergeDeviceUsageSnapshots([{ hostId: "a", hostName: "A", online: true, snapshot: snap("a", day("2026-12-20"), cost) }], { now: NOW });

  const first = store.getState().fetchMultiDeviceDay("2026-12-20");
  const second = store.getState().fetchMultiDeviceDay("2026-12-21");
  calls[1].answer(merged(2));
  await second;
  calls[0].answer(merged(1));
  await first;
  assert.equal(store.getState().multiDeviceDay?.totals.cost, 2);

  // Asking again for the same day keeps what's there; a failure does too, and stops loading.
  const again = store.getState().fetchMultiDeviceDay("2026-12-21");
  assert.equal(store.getState().multiDeviceDay?.totals.cost, 2);
  // A range loading beside it is its own.
  const range = store.getState().fetchMultiDeviceRange("2026-12-01", "2026-12-21");
  calls[2].fail(new Error("no"));
  await again;
  assert.equal(store.getState().multiDeviceDay?.totals.cost, 2);
  assert.equal(store.getState().multiDeviceDayLoading, false);
  assert.equal(store.getState().multiDeviceRangeLoading, true);
  calls[3].answer(merged(3));
  await range;

  store.getState().setSelectedHostIds(["a"]);
  const filtered = store.getState().fetchMultiDeviceDay("2026-12-21");
  assert.equal(store.getState().multiDeviceDay, null);
  assert.deepEqual(calls[4].input.selectedHostIds, ["a"]);
  calls[4].answer(merged(4));
  await filtered;
});

test("this Mac's numbers never stand in for devices the person chose", () => {
  assert.equal(awaitingRelayUsage(null, false, 2, ["work"]), true);
  assert.equal(awaitingRelayUsage(null, true, 2, []), true);
  assert.equal(awaitingRelayUsage(null, false, 2, []), false);
  assert.equal(awaitingRelayUsage(null, true, 1, []), false);
});

test("the heatmap keeps this Mac's days from before the relay's, for all devices only", () => {
  const s = { ...snap("here", day("2026-12-26"), 1), heatmap: [{ date: "2026-10-01", tokens: 1, cost: 1 }] };
  const both = [
    { hostId: "here", hostName: "Here", online: true, snapshot: s },
    { hostId: "work", hostName: "Work", online: true, snapshot: { ...s, hostId: "work" } },
  ];
  const base = { "2026-08-01": { tokens: 5, cost: 5 }, "2026-10-01": { tokens: 1, cost: 1 } };
  const all = extractRelayHeatmap(mergeDeviceUsageSnapshots(both, { now: NOW }), base)!;
  assert.equal(all["2026-08-01"].cost, 5);
  assert.equal(all["2026-10-01"].cost, 2);
  const one = extractRelayHeatmap(mergeDeviceUsageSnapshots(both, { now: NOW, selectedHostIds: ["work"] }), base)!;
  assert.equal(one["2026-08-01"], undefined);
});

test("a disconnected Mac doesn't stay chosen in Usage", async (t) => {
  const g = globalThis as { window?: unknown };
  const before = g.window;
  const store = useUsageStore;
  const initial = store.getState();
  t.after(() => {
    g.window = before;
    store.setState(initial, true);
  });
  const mac = (hostId: string, isLocal: boolean) => ({ hostId, hostName: hostId, isLocal, online: true, hasCachedSnapshot: false });
  let listed = [mac("home", true), mac("work", false)];
  g.window = { feynest: { usage: { listDevices: async () => listed } } };
  store.setState({ selectedHostIds: ["work"] });
  await store.getState().fetchRelayDevices();
  assert.deepEqual(store.getState().selectedHostIds, ["work"]);
  listed = [mac("home", true)];
  await store.getState().fetchRelayDevices();
  assert.deepEqual(store.getState().selectedHostIds, []);
});

test("Usage asks again when a Mac sleeps, wakes or is disconnected, not on every board change", () => {
  const host = (state: RemoteHost["state"], taskTotal = 0) =>
    ({ hostId: "work", name: "Work", state, grants: ["view"], workdesks: [{ taskCounts: { total: taskTotal } }], asks: [] }) as unknown as RemoteHost;
  const awake = hostStatesKey({ hosts: [host("online")] });
  assert.equal(hostStatesKey({ hosts: [host("online", 3)] }), awake);
  assert.notEqual(hostStatesKey({ hosts: [host("asleep")] }), awake);
  assert.notEqual(hostStatesKey({ hosts: [] }), awake);
});
