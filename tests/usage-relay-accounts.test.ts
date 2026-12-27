import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MultiDeviceUsageAggregator,
  toRelayAccount,
  toRelayApiConnection,
  toRelayReadOnlyHarness,
  type LocalUsageSnapshotCollectorDeps,
} from "../electron/usage-relay.ts";
import type { AccountView } from "../shared/accounts.ts";
import type { ModelConnectionView } from "../shared/harness-profiles.ts";
import {
  clampUsageRelaySnapshot,
  mergeDeviceUsageSnapshots,
  normalizeUsageRelayRange,
  snapshotForRange,
  standingUsage,
  validateUsageRelaySnapshot,
  type UsageRelaySnapshotV1,
} from "../shared/usage-relay.ts";

/** Usage carries every account to the person's other devices, quickly, and nothing private with it. */

const NOW = new Date(2026, 11, 26, 14, 30);
const RESET = new Date(NOW.getTime() + 3_600_000).toISOString();
const w = (utilization: number) => ({ utilization, resetsAt: RESET });

const account = (over: Partial<AccountView> & Record<string, unknown> = {}): AccountView => ({
  id: "acct_work01",
  harness: "claude",
  label: "Work",
  isDefault: true,
  isSystemDefault: false,
  configDir: "/Users/someone/.feynest/accounts/secret-folder",
  orgId: "org-private-id",
  email: "me@example.com",
  orgName: "Example",
  planTier: "Max 20x",
  status: "connected",
  quota: { fiveHour: w(0.34), sevenDay: w(0.8), fetchedAt: NOW.getTime(), source: "oauth-api" },
  activeSessions: 0,
  ...over,
}) as unknown as AccountView;

const connection = {
  id: "conn-1", name: "OpenRouter", presetId: "openrouter", kind: "multi", authMode: "api-key",
  baseURL: "https://internal.example.test/v1", openaiBaseURL: "https://internal.example.test/openai",
  defaultModel: "some/model", hasSecret: true, secretHint: "sk-…9f2c",
} as unknown as ModelConnectionView;

const zero = { sessions: 0, totalInput: 0, totalOutput: 0, totalCacheRead: 0, totalCacheCreate5m: 0, totalCacheCreate1h: 0, projects: [], models: [] };

function host(t: TestContext, over: Partial<LocalUsageSnapshotCollectorDeps> = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-usage-accounts-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const asked: string[] = [];
  const agg = new MultiDeviceUsageAggregator({
    dataDir,
    secrets: null,
    now: () => NOW,
    local: {
      identity: { hostId: () => "here", hostName: () => "Here" },
      collectDay: async (date) => { asked.push("day"); return { ...zero, date, sessionUsage: [], totalCost: 4, buckets: [] }; },
      collectRange: async (startDate, endDate) => { asked.push("range"); return { ...zero, startDate, endDate, days: [], totalCost: 9 }; },
      collectHeatmap: async () => { asked.push("heatmap"); return { "2026-12-26": { tokens: 5, cost: 1 } }; },
      readStreaks: async () => { asked.push("streaks"); return { activeDays: 40, current: 6, longest: 12, lastActiveDate: "2026-12-26" }; },
      readAccounts: () => ({
        accounts: [
          toRelayAccount(account()),
          toRelayAccount(account({ id: "acct_home01", label: "Home", isDefault: false, status: "signed_out", quota: null })),
          toRelayAccount(account({
            id: "system:antigravity", harness: "antigravity", label: "Antigravity",
            quota: {
              fiveHour: w(0.5), sevenDay: w(0.2), fetchedAt: NOW.getTime(), source: "agy-cli",
              groups: [{ name: "Gemini Models", fiveHour: w(0.5), sevenDay: w(0.2) }, { name: "Claude & GPT models", fiveHour: w(0), sevenDay: w(0.1) }],
            },
          })),
        ],
        readOnlyHarnesses: [toRelayReadOnlyHarness({ harness: "opencode", title: "OpenCode", badge: "Read-only summary", detail: "2 active providers in opencode.db", note: "", connected: true })],
        apiConnections: [toRelayApiConnection(connection)],
      }),
      ...over,
    },
  });
  return { agg, asked };
}

test("accounts are answered at once, without reading any logs", async (t) => {
  const { agg, asked } = host(t);
  const snap = await agg.getLocalSnapshot({ period: "7d", detail: "accounts" });
  assert.deepEqual(asked, []);
  assert.equal(snap.partial, "accounts");
  assert.deepEqual(snap.accounts?.map((a) => [a.label, a.status, a.fiveHour?.usedPct, a.sevenDay?.usedPct]), [
    ["Work", "connected", 34, 80],
    ["Home", "signed_out", undefined, undefined],
    ["Antigravity", "connected", 50, 20],
  ]);
  assert.equal(snap.accounts?.[0].fiveHour?.resetsAt, RESET);
  assert.equal(snap.accounts?.[0].planTier, "Max 20x");
  assert.deepEqual(snap.accounts?.[2].groups?.map((g) => [g.name, g.fiveHour?.usedPct]), [["Gemini Models", 50], ["Claude & GPT models", 0]]);
  assert.equal(snap.readOnlyHarnesses?.[0].title, "OpenCode");
  assert.equal(snap.apiConnections?.[0].defaultModel, "some/model");
});

test("numbers come without the heatmap, and activity comes with it and streaks", async (t) => {
  const { agg, asked } = host(t);
  const numbers = await agg.getLocalSnapshot({ period: "today", includeHeatmap: false });
  assert.deepEqual(asked, ["day"]);
  assert.equal(numbers.totals.cost, 4);
  assert.equal(numbers.streaks, undefined);
  const activity = await agg.getLocalSnapshot({ period: "today", detail: "activity" });
  assert.equal(activity.heatmap?.length, 1);
  assert.deepEqual(activity.streaks, { activeDays: 40, current: 6, longest: 12, lastActiveDate: "2026-12-26" });
});

test("only the last answer waits for limits being refreshed, and a failed refresh loses nothing", async (t) => {
  const { agg } = host(t);
  let refreshed = false;
  const refreshAccounts = async () => { await new Promise((r) => setTimeout(r, 20)); refreshed = true; };
  await agg.getLocalSnapshot({ period: "today", detail: "accounts" }, { refreshAccounts });
  assert.equal(refreshed, false);
  await agg.getLocalSnapshot({ period: "today", detail: "activity" }, { refreshAccounts });
  assert.equal(refreshed, true);
  const failing = await agg.getLocalSnapshot({ period: "today", detail: "activity" }, { refreshAccounts: async () => { throw new Error("offline"); } });
  assert.equal(failing.accounts?.length, 3);
});

test("folders, org ids, keys and addresses never leave the Mac", async (t) => {
  const wire = JSON.stringify(await host(t).agg.getLocalSnapshot({ period: "today" }));
  for (const secret of ["secret-folder", "configDir", "org-private-id", "9f2c", "internal.example.test"]) {
    assert.equal(wire.includes(secret), false, secret);
  }
});

test("a host or phone from before this still works, both ways", () => {
  // What 0.63.0 sends: none of the new fields.
  const old: UsageRelaySnapshotV1 = {
    v: 1, hostId: "old", hostName: "Old Mac", capturedAt: NOW.toISOString(),
    range: { period: "today", startDate: "2026-12-26", endDate: "2026-12-26" },
    totals: { sessions: 1, input: 1, output: 1, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, totalTokens: 2, cost: 1 },
    buckets: [], models: [], projects: [], quotas: [{ provider: "claude", fiveHourPct: 10, fetchedAt: 1 }],
  };
  const valid = validateUsageRelaySnapshot(old)!;
  for (const field of ["accounts", "readOnlyHarnesses", "apiConnections", "streaks", "partial"]) assert.equal(field in valid, false, field);
  const merged = mergeDeviceUsageSnapshots([{ hostId: "old", hostName: "Old Mac", online: true, snapshot: valid }], { now: NOW });
  assert.deepEqual(merged.accounts, []);
  assert.equal(merged.quotas.length, 1);
  assert.equal(merged.streaks, null);

  // What 0.63.0 asks: no detail, so the normalized range is exactly what it was.
  assert.deepEqual(normalizeUsageRelayRange({ period: "today" }, NOW), { period: "today", startDate: "2026-12-26", endDate: "2026-12-26", includeHeatmap: true, includeQuotas: true });
  assert.equal(normalizeUsageRelayRange({ period: "today", detail: "from-the-future" }, NOW)?.detail, undefined);
});

test("a hostile account list is cut down to what can be shown", () => {
  const snap = {
    v: 1, hostId: "h", hostName: "H", capturedAt: NOW.toISOString(),
    range: { period: "today", startDate: "2026-12-26", endDate: "2026-12-26" },
    totals: {}, buckets: [], models: [], projects: [],
    accounts: [null, { harness: "evil" }, { harness: "claude", id: {}, label: 9, status: "root", email: "a\u0000b".repeat(200), token: "leak", fiveHour: { usedPct: 900, resetsAt: "soon" }, groups: [null, { name: 1 }] }, ...Array.from({ length: 60 }, () => ({ harness: "codex", id: "x", label: "x", status: "connected" }))],
    readOnlyHarnesses: "no", apiConnections: [{ id: "c", name: "C", secretHint: "leak" }], streaks: { current: -4, longest: "9", lastActiveDate: "never" },
  };
  const valid = validateUsageRelaySnapshot(snap)!;
  assert.equal(valid.accounts?.length, 32);
  const first = valid.accounts![0];
  assert.equal(first.status, "unknown");
  assert.deepEqual(first.fiveHour, { usedPct: 100 });
  assert.ok(first.email!.length <= 120);
  assert.equal(JSON.stringify(valid).includes("leak"), false);
  assert.equal(valid.readOnlyHarnesses, undefined);
  assert.deepEqual(valid.streaks, { activeDays: 0, current: 0, longest: 0 });
  assert.deepEqual(clampUsageRelaySnapshot(valid), valid);
});

const day = (date: string, over: Partial<UsageRelaySnapshotV1>): UsageRelaySnapshotV1 => ({
  v: 1, hostId: "work", hostName: "Work", capturedAt: `${date}T12:00:00.000Z`,
  range: { period: "today", startDate: date, endDate: date },
  totals: { sessions: 1, input: 1, output: 0, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, totalTokens: 1, cost: 1 },
  buckets: [], models: [], projects: [], ...over,
});

test("an accounts-only answer is never shown as a day with nothing in it", () => {
  const partial = day("2026-12-26", { partial: "accounts", accounts: [toRelayAccount(account())] });
  assert.equal(snapshotForRange([partial], partial.range), null);
  const merged = mergeDeviceUsageSnapshots([{ hostId: "work", hostName: "Work", online: true, snapshot: null, standing: standingUsage([partial]) }], { now: NOW });
  assert.equal(merged.accounts.length, 1);
  assert.equal(merged.devices[0].status, "unavailable");
  assert.equal(merged.latestCapturedAt, null);
});

test("accounts and activity stay from an earlier answer, and a sign-out isn't undone by one", () => {
  const older = day("2026-12-25", { accounts: [toRelayAccount(account()), toRelayAccount(account({ id: "gone" }))], heatmap: [{ date: "2026-12-25", tokens: 1, cost: 1 }] });
  const newer = day("2026-12-26", { accounts: [toRelayAccount(account())] });
  const standing = standingUsage([older, newer]);
  assert.equal(standing.accounts?.length, 1);
  assert.equal(standing.heatmap?.length, 1);
  assert.equal(standing.accountsAt, newer.capturedAt);
});

test("devices that took turns make one streak, and a sleeping device's old streak has ended", () => {
  const at = NOW.toISOString();
  const cell = (date: string) => ({ date, tokens: 1, cost: 1 });
  const a = day("2026-12-26", { capturedAt: at, heatmap: [cell("2026-12-24"), cell("2026-12-26")], streaks: { activeDays: 2, current: 1, longest: 1, lastActiveDate: "2026-12-26" } });
  const b = day("2026-12-26", { hostId: "b", capturedAt: at, heatmap: [cell("2026-12-25")], streaks: { activeDays: 1, current: 1, longest: 1, lastActiveDate: "2026-12-25" } });
  const src = (s: UsageRelaySnapshotV1) => ({ hostId: s.hostId, hostName: s.hostId, online: true, snapshot: s });
  assert.deepEqual(mergeDeviceUsageSnapshots([src(a), src(b)], { now: NOW }).streaks, { activeDays: 3, current: 3, longest: 3, lastActiveDate: "2026-12-26" });
  const asleep = day("2026-12-10", { streaks: { activeDays: 30, current: 9, longest: 9, lastActiveDate: "2026-12-10" } });
  assert.deepEqual(mergeDeviceUsageSnapshots([{ ...src(asleep), online: false }], { now: NOW }).streaks, { activeDays: 30, current: 0, longest: 9, lastActiveDate: "2026-12-10" });
});

test("limits from a while ago, or from a sleeping device, are marked so", () => {
  const snap = day("2026-12-26", { capturedAt: NOW.toISOString(), accounts: [toRelayAccount(account())] });
  const stale = (now: Date, awake: boolean) => mergeDeviceUsageSnapshots([{ hostId: "work", hostName: "Work", online: awake, snapshot: snap }], { now }).accounts[0].stale;
  assert.equal(stale(NOW, true), undefined);
  assert.equal(stale(NOW, false), true);
  assert.equal(stale(new Date(NOW.getTime() + 11 * 60_000), true), true);
});
