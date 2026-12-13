import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildWeekShareSlices,
  computeBuilderScore,
  computePeakParallel,
  computeQuartileLevels,
  computeWorkdeskStreaks,
  estimateSessionSpans,
  formatAgentDuration,
  sumSpanDurationMs,
} from "../shared/workdesk-activity.ts";
import {
  collectAccountAnalytics,
  collectWorkdeskActivity,
  type UsageRecord,
} from "../electron/usage-collector.ts";
import type { Task } from "../shared/task.ts";

test("estimateSessionSpans merges bursts and splits across idle gaps", () => {
  const t0 = Date.parse("2026-12-12T10:00:00Z");
  const spans = estimateSessionSpans([
    t0,
    t0 + 40_000, // +40s (same burst)
    t0 + 110_000, // +70s after prev (same burst)
    t0 + 10 * 60_000, // +10m (new burst)
  ]);
  assert.equal(spans.length, 2);
  assert.equal(spans[0].startMs, t0);
  assert.equal(spans[0].endMs, t0 + 110_000 + 15_000);
  assert.equal(spans[1].startMs, t0 + 10 * 60_000);
  assert.equal(spans[1].endMs, t0 + 10 * 60_000 + 15_000);
  assert.equal(sumSpanDurationMs(spans), 140_000);
});

test("computePeakParallel handles overlapping bursts and non-overlapping touch points", () => {
  assert.equal(computePeakParallel([]), 0);
  // Touching boundary (end === start) must NOT double-count
  assert.equal(
    computePeakParallel([
      { startMs: 1000, endMs: 2000 },
      { startMs: 2000, endMs: 3000 },
    ]),
    1,
  );
  // 3 overlapping spans at t=1500
  assert.equal(
    computePeakParallel([
      { startMs: 1000, endMs: 2500 },
      { startMs: 1200, endMs: 1800 },
      { startMs: 1500, endMs: 3000 },
      { startMs: 3200, endMs: 4000 },
    ]),
    3,
  );
});

test("computeBuilderScore credits non-coding workdesk activity (tasks & notes without tokens)", () => {
  assert.equal(
    computeBuilderScore({
      sessions: 0,
      tasksDone: 0,
      tasksTouched: 0,
      notesAndArtifacts: 0,
      agentMs: 0,
      tokens: 0,
    }),
    0,
  );
  const creatorOnly = computeBuilderScore({
    sessions: 0,
    tasksDone: 2,
    tasksTouched: 1,
    notesAndArtifacts: 3,
    agentMs: 0,
    tokens: 0,
  });
  assert.ok(creatorOnly > 10, `expected strong score for tasks+notes, got ${creatorOnly}`);
});

test("computeQuartileLevels resists extreme spike distortion", () => {
  // 7 normal days + 1 huge outlier day (10000)
  const levels = computeQuartileLevels([0, 10, 12, 15, 18, 22, 28, 35, 10000]);
  assert.equal(levels[0], 0);
  // Mid/upper normal days must still reach levels 2 and 3 (not crushed to 1)
  assert.ok(levels.includes(2));
  assert.ok(levels.includes(3));
  assert.equal(levels[levels.length - 1], 4);
});

test("computeWorkdeskStreaks applies human grace rule for yesterday", () => {
  // Active 3 days ending yesterday -> current streak is still 3!
  const grace = computeWorkdeskStreaks(
    ["2026-12-01", "2026-12-02", "2026-12-10", "2026-12-11", "2026-12-12"],
    "2026-12-13",
  );
  assert.equal(grace.activeDays, 5);
  assert.equal(grace.current, 3);
  assert.equal(grace.longest, 3);
  assert.equal(grace.lastActiveDate, "2026-12-12");

  // Active today extends streak to 4
  const todayActive = computeWorkdeskStreaks(
    ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"],
    "2026-12-13",
  );
  assert.equal(todayActive.current, 4);
  assert.equal(todayActive.longest, 4);

  // Missed yesterday -> current resets to 0, longest preserved
  const broken = computeWorkdeskStreaks(
    ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"],
    "2026-12-13",
  );
  assert.equal(broken.current, 0);
  assert.equal(broken.longest, 4);
});

test("buildWeekShareSlices groups families and sums to 100%", () => {
  const slices = buildWeekShareSlices([
    { model: "claude-opus-4-6", tokens: 600_000, cost: 12 },
    { model: "claude-sonnet-4-5", tokens: 250_000, cost: 3 },
    { model: "gpt-5.3-codex", tokens: 130_000, cost: 2 },
    { model: "antigravity:gemini-2.5-pro", tokens: 15_000, cost: 0.2 }, // <3% -> Other
    { model: "mystery-tiny-model", tokens: 5_000, cost: 0.1 },
  ]);
  const totalPct = slices.reduce((a, s) => a + s.percent, 0);
  assert.equal(totalPct, 100);
  assert.equal(slices[0].label, "Claude Opus");
  assert.ok(slices.some((s) => s.label === "Other"));
});

test("formatAgentDuration formats crisp human strings", () => {
  assert.equal(formatAgentDuration(0), "0m");
  assert.equal(formatAgentDuration(20_000), "<1m");
  assert.equal(formatAgentDuration(42 * 60_000), "42m");
  assert.equal(formatAgentDuration((4 * 60 + 18) * 60_000), "4h 18m");
});

test("collectAccountAnalytics computes activeAgentMs and peakParallelAgents", async () => {
  const mk = (sessionId: string, ts: string, model = "claude-opus-4-6"): UsageRecord => ({
    msgId: `${sessionId}:${ts}`,
    ts,
    model,
    harness: "claude",
    sessionId,
    projectPath: "/tmp/demo",
    input: 1000,
    output: 500,
    cacheRead: 0,
    cacheCreate5m: 0,
    cacheCreate1h: 0,
  });

  // Two sessions overlapping between 10:00 and 10:01:30
  const records: UsageRecord[] = [
    mk("sess-a", "2026-12-12T10:00:00"),
    mk("sess-a", "2026-12-12T10:01:00"),
    mk("sess-a", "2026-12-12T10:02:00"),
    mk("sess-b", "2026-12-12T10:00:40"),
    mk("sess-b", "2026-12-12T10:01:30"),
  ];

  const analytics = await collectAccountAnalytics({
    startDate: "2026-12-12",
    endDate: "2026-12-12",
    recordsOverride: records,
  });
  assert.equal(analytics.peakParallelAgents, 2);
  // sess-a: 120s+15s (135s), sess-b: 50s+15s (65s) -> 200s = 200_000ms
  assert.equal(analytics.activeAgentMs, 200_000);
});

test("collectWorkdeskActivity merges completed tasks and memory notes into active days", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-activity-test-"));
  try {
    const memDir = path.join(tmpDir, "memory", "workdesk-test");
    fs.mkdirSync(memDir, { recursive: true });
    fs.writeFileSync(path.join(memDir, "project_plan.md"), "# Note\n", "utf-8");
    fs.writeFileSync(path.join(memDir, "MEMORY.md"), "# Index (excluded)\n", "utf-8");

    const nowIso = new Date().toISOString();
    const fakeTask = {
      id: "task-1",
      n: 1,
      workdesk: "test",
      title: "Ship feature",
      body: "",
      kind: "build",
      priority: "medium",
      folder: null,
      doneWhen: [],
      leaveAlone: "",
      startFrom: [],
      allowed: "",
      check: "reason",
      parts: [],
      wait: "next",
      closed: { as: "done", at: nowIso, by: "user", how: "verified" },
      seen: true,
      tries: [],
      requests: [],
      decisions: [],
      report: null,
      messages: [],
      files: [],
      history: [],
      suggestion: null,
      landed: null,
      madeFrom: null,
      ledTo: [],
      created: nowIso,
      updated: nowIso,
      rev: 1,
      revs: {},
    } as unknown as Task;

    const summary = await collectWorkdeskActivity({
      tasks: [fakeTask],
      feynestDir: tmpDir,
      spanDays: 30,
      skipCache: true,
    });
    const todayDay = summary.days[summary.endDate];
    assert.ok(todayDay, "expected today to be present in workdesk activity");
    assert.ok(todayDay.tasksDone >= 1);
    assert.ok(todayDay.notesAndArtifacts >= 1);
    assert.ok(todayDay.score > 0);
    assert.ok(summary.streaks.current >= 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
