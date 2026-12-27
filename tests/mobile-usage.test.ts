import test from "node:test";
import assert from "node:assert/strict";
import { buildDevPreviewState } from "../mobile/app/src/link/devPreview.ts";
import type { DeviceSummary } from "../mobile/app/src/link/multiHostManager.ts";
import { ACCOUNTS_KEY, readSavedUsage, saveUsage, usageSettled, withUsageSnapshot, type UsageByRange, type UsageCacheStore } from "../mobile/app/src/link/usageCache.ts";
import {
  agentForModel,
  buildAccountRows,
  buildHeatmapGrid,
  buildTrend,
  formatCountdown,
  formatDayLabel,
  formatMobileModelName,
  formatShare,
  hasUsageNumbers,
  isUsageOnItsWay,
  trendPaths,
} from "../mobile/app/src/ui/workdesk/usageViewModel.ts";
import { mergeDeviceUsageSnapshots, validateUsageRelaySnapshot, type MergedDeviceAccountEntry, type UsageRelaySnapshotV1 } from "../shared/usage-relay.ts";

/** What the phone's Usage screen shows, and what it keeps between launches. */

// A Saturday.
const NOW = new Date(2026, 11, 26, 14, 30);
const inHours = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString();

const snap = (over: Partial<UsageRelaySnapshotV1> = {}): UsageRelaySnapshotV1 => ({
  v: 1, hostId: "work", hostName: "Work", capturedAt: NOW.toISOString(),
  range: { period: "today", startDate: "2026-12-26", endDate: "2026-12-26" },
  totals: { sessions: 1, input: 1, output: 1, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, totalTokens: 2, cost: 1 },
  buckets: [], models: [], projects: [], ...over,
});

const account = (over: Partial<MergedDeviceAccountEntry> = {}): MergedDeviceAccountEntry => ({
  id: "a", harness: "claude", label: "Work", email: "me@example.com", status: "connected",
  hostId: "work", hostName: "Work", fetchedAt: NOW.getTime(),
  fiveHour: { usedPct: 34, resetsAt: inHours(2.25) }, sevenDay: { usedPct: 97, resetsAt: inHours(76) }, ...over,
});

test("models are named the way their makers write them", () => {
  const names: Record<string, string> = {
    "claude-opus-5-6": "Opus 5.6",
    "claude-opus-4-6-20260115": "Opus 4.6",
    "claude-sonnet-4-6[1m]": "Sonnet 4.6 (1M)",
    "claude-3-5-sonnet-20241022": "Sonnet 3.5",
    "claude-haiku-5": "Haiku 5",
    "antigravity:Gemini 4 Neon (High)": "Gemini 4 Neon High",
    "antigravity:gemini-4-neon-high": "Gemini 4 Neon High",
    "antigravity:Claude Opus 4.6 (Thinking)": "Opus 4.6 Thinking",
    "gemini-3.1-pro": "Gemini 3.1 Pro",
    "gpt-5.4-codex": "GPT-5.4 Codex",
    "gpt-5": "GPT-5",
    "o3-mini": "o3 Mini",
    "opencode:openrouter/qwen3-coder": "Qwen3 Coder",
  };
  for (const [id, name] of Object.entries(names)) assert.equal(formatMobileModelName(id), name, id);
  assert.deepEqual(
    ["claude-opus-5-6", "gpt-5.4", "o3-mini", "antigravity:Claude Opus 4.6", "gemini-4", "opencode:x/claude-haiku-5", "mystery"].map(agentForModel),
    ["claude", "codex", "codex", "antigravity", "antigravity", "opencode", "terminal"],
  );
});

test("an account says what's left and when it starts over", () => {
  const [row] = buildAccountRows({ accounts: [account({ planTier: "Max 20x", orgName: "Example" })], quotas: [] }, NOW);
  assert.equal(row.plan, "Max 20x");
  assert.equal(row.who, "me@example.com · Example");
  assert.deepEqual(row.limits, [
    { label: "5h", leftPct: 66, resets: "2h 15m", tone: "ok" },
    { label: "7d", leftPct: 3, resets: "3d 4h", tone: "bad" },
  ]);
  // Once the window has started over, the old figure isn't true any more.
  const later = buildAccountRows({ accounts: [account()], quotas: [] }, new Date(NOW.getTime() + 3 * 3_600_000))[0];
  assert.deepEqual(later.limits[0], { label: "5h", leftPct: null, resets: null, tone: "muted" });
  assert.deepEqual([30_000, 42 * 60_000, 3_600_000, 24 * 3_600_000].map(formatCountdown), ["1m", "42m", "1h", "1d"]);
});

test("one account on two Macs is one row, and one signed out on a Mac says so there", () => {
  const rows = buildAccountRows({
    accounts: [
      account({ fetchedAt: 1 }),
      account({ id: "b", hostId: "home", hostName: "Home", fetchedAt: 2, fiveHour: { usedPct: 50, resetsAt: inHours(1) } }),
      account({ id: "c", hostId: "old", hostName: "Old", status: "signed_out", fiveHour: undefined, sevenDay: undefined }),
      account({ id: "d", label: "Personal", email: "other@example.com" }),
    ],
    quotas: [],
  }, NOW);
  assert.deepEqual(rows.map((r) => [r.name, r.hosts, r.status.label]), [
    ["Work", ["Work", "Home"], "Connected"],
    ["Work", ["Old"], "Signed out"],
    ["Personal", ["Work"], "Connected"],
  ]);
  assert.equal(rows[0].limits[0].leftPct, 50, "the newest reading");
});

test("model groups keep their own limits, and an older Mac's limits still show", () => {
  const rows = buildAccountRows({
    accounts: [account({ harness: "antigravity", groups: [{ name: "Gemini", fiveHour: { usedPct: 10 } }, { name: "Empty" }] })],
    quotas: [
      { hostId: "work", hostName: "Work", provider: "claude", fiveHourPct: 1, fetchedAt: 1 },
      { hostId: "old", hostName: "Old Mac", provider: "codex", fiveHourPct: 88, fetchedAt: NOW.getTime() },
    ],
  }, NOW);
  assert.deepEqual(rows[0].groups, [{ name: "Gemini", limits: [{ label: "5h", leftPct: 90, resets: null, tone: "ok" }] }]);
  assert.deepEqual(rows.slice(1).map((r) => [r.name, r.agent, r.hosts[0], r.limits[0].leftPct, r.limits[0].tone]), [["Codex", "codex", "Old Mac", 12, "warn"]]);
});

test("the heatmap is 13 weeks ending today, shaded by rank", () => {
  const { weeks, months } = buildHeatmapGrid({
    "2026-12-26": { tokens: 1_000_000_000, cost: 9 }, "2026-12-25": { tokens: 30, cost: 1 },
    "2026-12-24": { tokens: 20, cost: 1 }, "2026-12-23": { tokens: 10, cost: 1 }, "2026-01-01": { tokens: 5, cost: 1 },
  }, NOW);
  assert.equal(weeks.length, 13);
  assert.ok(weeks.every((w) => w.length === 7));
  const cells = weeks.flat();
  assert.equal(cells.at(-1)?.date, "2026-12-26");
  assert.deepEqual(cells.slice(-5).map((d) => d.level), [0, 1, 2, 3, 4]);
  assert.equal(cells.filter((d) => d.outside).length, 1, "91 days on screen, 90 sent");
  assert.deepEqual(months.map((m) => m.label), ["Oct", "Nov", "Dec"]);
  // Midweek, the days still to come are blank rather than quiet.
  const midweek = buildHeatmapGrid({}, new Date(2026, 11, 23, 9)).weeks.flat();
  assert.deepEqual(midweek.slice(-3).map((d) => d.outside), [true, true, true]);
  assert.deepEqual(["2026-12-26", "2026-12-25", "2026-12-21"].map((d) => formatDayLabel(d, NOW)), ["Today", "Yesterday", "Mon, Dec 21"]);
});

test("the trend includes quiet hours and days, and stays in its box", () => {
  const bucket = (key: string, cost: number, hourStart?: number) => ({ key, label: key, hourStart, input: 1, output: 0, cacheRead: 0, cacheCreate5m: 0, cacheCreate1h: 0, cost, calls: 1 });
  const today = buildTrend([bucket("h:09", 2, 9)], "today", NOW);
  assert.equal(today.length, 15);
  assert.deepEqual(today.filter((p) => p.cost > 0), [{ label: "09:00", cost: 2, tokens: 1 }]);
  const week = buildTrend([bucket("2026-12-20", 1), bucket("2026-12-26", 3)], "7d", NOW);
  assert.deepEqual(week.map((p) => p.cost), [1, 0, 0, 0, 0, 0, 3]);
  assert.equal(buildTrend([], "30d", NOW).length, 30);
  const paths = trendPaths(week, 100, 50)!;
  assert.deepEqual(paths.end, { x: 97, y: 3 });
  assert.equal(/NaN|Infinity/.test(paths.line + paths.area), false);
  assert.equal(/NaN|Infinity/.test(trendPaths(buildTrend([], "7d", NOW), 100, 50)!.line), false);
  assert.equal(trendPaths(week, 0, 50), null);
  assert.deepEqual([formatShare(1, 3), formatShare(1, 1000), formatShare(0, 0)], ["33%", "<1%", "0%"]);
});

test("zeros are shown only when a device really said zero", () => {
  const device = (over: Partial<DeviceSummary>): DeviceSummary => ({ macId: "work", online: true, connection: { kind: "live" }, usageByRange: {}, ...over }) as DeviceSummary;
  const key = "today:2026-12-26:2026-12-26";
  const ask = (u: UsageByRange[string]) => device({ usageByRange: { [key]: u } });
  assert.equal(isUsageOnItsWay([device({})], "today"), true, "awake, about to be asked");
  assert.equal(isUsageOnItsWay([device({ online: false, connection: { kind: "connecting" } })], "today"), true);
  assert.equal(isUsageOnItsWay([ask({ loading: true, activityLoading: true, snapshot: null })], "today"), true);
  assert.equal(isUsageOnItsWay([ask({ loading: false, activityLoading: true, snapshot: snap() })], "today"), false);
  assert.equal(isUsageOnItsWay([ask({ loading: false, activityLoading: true, snapshot: snap() })], "today", "activity"), true);
  assert.equal(isUsageOnItsWay([ask({ loading: false, activityLoading: false, snapshot: null })], "today"), false, "it was asked and couldn't say");
  assert.equal(isUsageOnItsWay([device({ online: false })], "today"), false);

  const merged = (snapshot: UsageRelaySnapshotV1 | null) => mergeDeviceUsageSnapshots([{ hostId: "work", hostName: "Work", online: true, snapshot }], { now: NOW });
  assert.equal(hasUsageNumbers(merged(null)), false);
  assert.equal(hasUsageNumbers(merged(snap({ partial: "accounts" }))), false);
  assert.equal(hasUsageNumbers(merged(snap({ totals: { ...snap().totals, totalTokens: 0, cost: 0 } }))), true);
});

test("an answer without the heatmap keeps the one already here, and only a few ranges are kept", () => {
  const heatmap = [{ date: "2026-12-25", tokens: 1, cost: 1 }];
  let state: UsageByRange = withUsageSnapshot({}, snap({ heatmap, streaks: { activeDays: 1, current: 1, longest: 1 } }), { loading: false, fetchedAt: 1 });
  state = withUsageSnapshot(state, snap(), { loading: false, fetchedAt: 2 });
  state = withUsageSnapshot(state, snap({ partial: "accounts" }), { loading: false, fetchedAt: 3 });
  const today = state["today:2026-12-26:2026-12-26"];
  assert.deepEqual(today.snapshot?.heatmap, heatmap);
  assert.equal(today.snapshot?.streaks?.current, 1);
  assert.equal(state[ACCOUNTS_KEY].snapshot?.heatmap, undefined);
  for (let d = 1; d <= 20; d++) {
    const date = `2026-11-${String(d).padStart(2, "0")}`;
    state = withUsageSnapshot(state, snap({ range: { period: "today", startDate: date, endDate: date } }), { loading: false, fetchedAt: 10 + d });
  }
  assert.equal(Object.keys(state).length, 8);
  assert.ok(state["today:2026-11-20:2026-11-20"]);
  assert.equal(usageSettled({ a: { loading: true, snapshot: null }, b: { loading: true, snapshot: null } }, "a").b.loading, true);
});

test("saved usage comes back sealed, and a damaged or foreign one is ignored", () => {
  const kept = new Map<string, string>();
  const store: UsageCacheStore = { read: (id) => kept.get(id) ?? null, write: (id, s) => void kept.set(id, s), clear: (id) => void kept.delete(id) };
  const keys = {
    seal: (macId: string, text: string) => ({ iv: macId, ct: Buffer.from(text).toString("base64") }),
    open: (macId: string, box: { iv: string; ct: string }) => (box.iv === macId ? Buffer.from(box.ct, "base64").toString() : null),
  };
  const state = withUsageSnapshot({}, snap({ accounts: [{ id: "a", harness: "claude", label: "Work", email: "me@example.com", status: "connected" }] }), { loading: false, fetchedAt: 5 });
  saveUsage(store, keys, "work", state);
  assert.equal(kept.get("work")!.includes("me@example.com"), false);
  const back = readSavedUsage(store, keys, "work")["today:2026-12-26:2026-12-26"];
  assert.equal(back.saved, true);
  assert.equal(back.fetchedAt, 5);
  assert.equal(back.snapshot?.accounts?.[0].email, "me@example.com");
  kept.set("home", kept.get("work")!);
  for (const [id, text] of [["home", null], ["bad", "{"], ["empty", ""], ["odd", JSON.stringify(keys.seal("odd", '{"v":1,"kept":[null,{"snapshot":{}}]}'))]] as const) {
    if (text !== null) kept.set(id, text);
    assert.deepEqual(readSavedUsage(store, keys, id), {}, id);
  }
  assert.doesNotThrow(() => saveUsage(store, { ...keys, seal: () => { throw new Error("no key"); } }, "work", state));
});

test("the sample workdesk's usage is valid and fills every card", () => {
  const entry = Object.values(buildDevPreviewState().usageByRange!)[0];
  const valid = validateUsageRelaySnapshot(entry.snapshot)!;
  assert.equal(valid.accounts?.length, 4);
  assert.equal(valid.streaks?.activeDays, valid.heatmap?.length);
  assert.equal(valid.heatmap?.find((d) => d.date === valid.range.startDate)?.tokens, valid.totals.totalTokens);
});
