import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { mergeDeviceUsageSnapshots, type UsageRelayAccountV1, type UsageRelaySnapshotV1 } from "../shared/usage-relay.ts";
import { arrangeRemoteSignIns, remoteSignInsFrom } from "../src/components/usage/multi-device-utils.ts";

const NOW = new Date(2026, 11, 26, 14, 30);

function snapshot(hostId: string, extra: Partial<UsageRelaySnapshotV1>): UsageRelaySnapshotV1 {
  return {
    v: 1, hostId, hostName: hostId === "here" ? "This Mac" : `Mac ${hostId}`, capturedAt: NOW.toISOString(),
    range: { period: "today", startDate: "2026-12-26", endDate: "2026-12-26" },
    totals: { input: 0, output: 0, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, totalTokens: 0, cost: 0, sessions: 0, calls: 0 },
    buckets: [], models: [], projects: [], ...extra,
  } as UsageRelaySnapshotV1;
}
const account = (id: string, extra: Partial<UsageRelayAccountV1> = {}): UsageRelayAccountV1 => ({
  id, harness: "claude", label: "Work", email: "me@example.com", status: "connected", fetchedAt: NOW.getTime(), ...extra,
});
function merge(...snaps: UsageRelaySnapshotV1[]) {
  return mergeDeviceUsageSnapshots(
    snaps.map((s) => ({ hostId: s.hostId, hostName: s.hostName, isLocal: s.hostId === "here", online: true, snapshot: s })),
    { now: NOW },
  );
}

test("the desktop strip shows other devices' sign-ins, and marks the ones shared with this Mac", () => {
  const remote = remoteSignInsFrom(merge(
    snapshot("here", { accounts: [account("mine")] }),
    snapshot("b", {
      accounts: [account("x", { email: "ME@example.com" }), account("y", { harness: "codex", email: "codex@example.com", fiveHour: { usedPct: 10 } })],
      readOnlyHarnesses: [{ harness: "opencode", title: "OpenCode", connected: true }],
      apiConnections: [{ id: "c1", name: "OpenRouter" }],
    }),
    snapshot("c", { accounts: [account("z", { harness: "codex", email: "codex@example.com", fiveHour: { usedPct: 40 }, fetchedAt: NOW.getTime() + 1 })] }),
  ));
  assert.deepEqual(remote.accounts.map((a) => a.id), ["x", "y", "z"], "never this Mac's own");
  assert.equal(remote.readOnlyHarnesses[0].hostName, "Mac b");
  assert.equal(remote.apiConnections[0].hostName, "Mac b");

  const { rows, alsoOn } = arrangeRemoteSignIns([{ id: "mine", harness: "claude", email: "me@example.com", status: "connected" }], remote.accounts, NOW);
  assert.deepEqual(alsoOn, { mine: ["Mac b"] });
  assert.equal(rows.length, 1, "one Codex account on two Macs is one card");
  assert.deepEqual(rows[0].hostNames, ["Mac b", "Mac c"]);
  assert.equal(rows[0].account.fiveHour?.usedPct, 40, "the limits read last");
  assert.equal(rows[0].asOf, null);
});

test("a signed-out copy keeps its own card, and an older Mac still shows its limits", () => {
  const remote = remoteSignInsFrom(merge(
    snapshot("here", {}),
    snapshot("b", { accounts: [account("out", { status: "signed_out" })] }),
    snapshot("old", { quotas: [{ provider: "claude", fiveHourPct: 55, sevenDayPct: 20, fetchedAt: NOW.getTime() - 3 * 3600_000, stale: true }] }),
  ));
  const { rows, alsoOn } = arrangeRemoteSignIns([{ id: "mine", harness: "claude", email: "me@example.com", status: "connected" }], remote.accounts, NOW);
  assert.deepEqual(alsoOn, {});
  assert.deepEqual(rows.map((r) => r.account.status), ["signed_out", "connected"]);
  assert.equal(rows[1].account.fiveHour?.usedPct, 55);
  assert.match(rows[1].asOf ?? "", /^As of /);
});

test("the usage store never shows one day's numbers under another, and shows a saved range while it's read again", async (t) => {
  const g = globalThis as { window?: unknown };
  const had = g.window;
  t.after(() => { g.window = had; });
  const answers: Array<(v: unknown) => void> = [];
  const wait = () => new Promise((resolve) => { answers.push(resolve); });
  g.window = { feynest: { usage: { query: wait, queryRange: wait, queryMultiDevice: wait, listDevices: async () => [] } } };
  const { useUsageStore } = await import("../src/stores/usageStore.ts");
  const day = (date: string, totalCost: number) => ({ date, totalCost, sessions: 1 });
  const store = useUsageStore.getState;

  const first = store().fetch("2026-12-20");
  answers.shift()!(day("2026-12-20", 5));
  await first;
  const second = store().fetch("2026-12-21");
  assert.equal(store().date, "2026-12-21");
  assert.equal(store().summary, null, "the 20th isn't shown as the 21st");
  answers.shift()!(day("2026-12-21", 7));
  await second;
  await store().fetch("2026-12-20");
  assert.equal(store().summary?.totalCost, 5, "at once, from what was read before");

  const saved = { startDate: "2026-12-01", endDate: "2026-12-26", totalCost: 9 };
  useUsageStore.setState({ rangeCache: { "2026-12-01:2026-12-26": saved as never }, rangeFetchedAt: {} });
  const range = store().fetchRange("2026-12-01", "2026-12-26");
  assert.equal(store().rangeSummary?.totalCost, 9);
  assert.equal(store().rangeLoading, true);
  answers.shift()!({ ...saved, totalCost: 11 });
  await range;
  assert.equal(store().rangeSummary?.totalCost, 11);

  const asked = store().fetchMultiDeviceDay("2026-12-20");
  answers.shift()!(merge(snapshot("here", {}), snapshot("b", { accounts: [account("x")] })));
  await asked;
  void store().fetchMultiDeviceDay("2026-12-21");
  assert.equal(store().multiDeviceDay, null);
  assert.equal(store().remoteSignIns.accounts.length, 1, "sign-ins stay while another day loads");
});

test("Usage has no sparkle icons on the desktop or the phone", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const dir = (d: string) => fs.readdirSync(path.join(root, d)).map((f) => path.join(d, f)).filter((f) => /\.tsx?$/.test(f));
  const files = ["src/components/UsageOverlay.tsx", "mobile/app/src/app/usage.tsx", ...dir("src/components/usage"), ...dir("mobile/app/src/ui/workdesk").filter((f) => /usage/i.test(f))];
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(root, f), "utf8"), /\bSparkles?\b|✦|✨/, f);
});
