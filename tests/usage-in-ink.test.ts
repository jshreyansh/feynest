import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  GROWING_DOT_BASE_CELL,
  GROWING_DOT_BASE_RADII,
  WEEK_CARD_PALETTES,
  buildTimelineSheets,
  buildWeekCardDotMatrix,
  collectWeekCardHarnesses,
  computeQuotaElapsedPct,
  dotRadiusForLevel,
  formatSheetStepUsd,
  inferModelHarness,
  inferWeekSliceHarness,
  inkVarForLevel,
  isQuotaNearlyUsed,
  pickSheetStep,
} from "../src/components/usage/usage-ink-model.ts";
import type { UsageBucket } from "../src/types/index.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function makeBucket(hourStart: number, cost: number, calls = cost > 0 ? 1 : 0): UsageBucket {
  return {
    label: `${String(hourStart).padStart(2, "0")}:00`,
    hourStart,
    input: calls * 1000,
    output: calls * 200,
    cacheRead: 0,
    cacheCreate5m: 0,
    cacheCreate1h: 0,
    cost,
    calls,
  };
}

describe("Usage in Ink monochrome redesign (art_qtfza4tl32 artboards 1–5)", () => {
  it("syncs the 5-step Dark & Light monochrome ink scale in tokens.json", () => {
    const tokens = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "docs/design-system/tokens.json"), "utf8"),
    );
    const expectedDark = ["#3a3835", "#625f5b", "#918e89", "#c2bfb9", "#f4f2ee"];
    const expectedLight = ["#d8d5cf", "#a8a39b", "#7d7871", "#4f4a45", "#1c1917"];

    for (let i = 0; i <= 4; i++) {
      assert.equal(tokens.primitive.color.ink[`dark${i}`].$value, expectedDark[i]);
      assert.equal(tokens.primitive.color.ink[`light${i}`].$value, expectedLight[i]);
      assert.equal(tokens.semantic.dark[`ink${i}`].$value, `{primitive.color.ink.dark${i}}`);
      assert.equal(tokens.semantic.light[`ink${i}`].$value, `{primitive.color.ink.light${i}}`);
    }
  });

  it("computes Option A growing dot radii and ink CSS variables monotonically", () => {
    const radii17 = ([0, 1, 2, 3, 4] as const).map((l) => dotRadiusForLevel(l, GROWING_DOT_BASE_CELL));
    assert.deepEqual(radii17, [...GROWING_DOT_BASE_RADII]);

    const radii12 = ([0, 1, 2, 3, 4] as const).map((l) => dotRadiusForLevel(l, 12));
    for (let i = 1; i < radii12.length; i++) {
      assert.ok(radii12[i] > radii12[i - 1], `level ${i} radius must exceed level ${i - 1}`);
    }
    assert.deepEqual(
      ([0, 1, 2, 3, 4] as const).map(inkVarForLevel),
      ["var(--ink-0)", "var(--ink-1)", "var(--ink-2)", "var(--ink-3)", "var(--ink-4)"],
    );
  });

  it("computes time-elapsed quota pacing mark accurately and guards unknown windows", () => {
    const nowMs = Date.parse("2026-12-31T12:00:00.000Z");

    // 5-hour limit resetting in 2h -> 3h elapsed = 60%
    assert.equal(computeQuotaElapsedPct("2026-12-31T14:00:00.000Z", 5, nowMs), 60);

    // 7-day limit resetting in 4d 2h (98h remaining out of 168h) -> 70/168 = 42%
    const reset7d = new Date(nowMs + 98 * 3_600_000).toISOString();
    assert.equal(computeQuotaElapsedPct(reset7d, 168, nowMs), 42);

    // Unknown, invalid, past, or beyond-window reset returns null
    assert.equal(computeQuotaElapsedPct(undefined, 5, nowMs), null);
    assert.equal(computeQuotaElapsedPct("not-a-date", 5, nowMs), null);
    assert.equal(computeQuotaElapsedPct("2026-12-31T11:00:00.000Z", 5, nowMs), null);
    assert.equal(computeQuotaElapsedPct("2026-12-31T19:00:00.000Z", 5, nowMs), null);

    // Amber warning triggers ONLY at >= 80%
    assert.equal(isQuotaNearlyUsed(79), false);
    assert.equal(isQuotaNearlyUsed(80), true);
    assert.equal(isQuotaNearlyUsed(95), true);
  });

  it("builds stacked horizontal Timeline sheets with clean dollar steps and current-slot ink", () => {
    assert.equal(pickSheetStep(0), 0);
    assert.equal(pickSheetStep(75, 15), 5);
    assert.equal(formatSheetStepUsd(5), "$5");
    assert.equal(formatSheetStepUsd(0.25), "$0.25");

    // 24 hourly buckets collapse cleanly into 12 two-hour slots
    const buckets: UsageBucket[] = [
      makeBucket(10, 40, 4),
      makeBucket(11, 35, 3), // slot 5 (10:00-12:00) = $75 -> 15 sheets @ $5
      makeBucket(16, 20, 2),
      makeBucket(17, 10, 1), // slot 8 (16:00-18:00) = $30 -> 6 sheets @ $5 (current hour 16)
    ];

    const model = buildTimelineSheets(buckets, {
      isToday: true,
      currentHour: 16,
      maxSheets: 15,
    });

    assert.equal(model.slots.length, 12);
    assert.equal(model.step, 5);
    assert.equal(model.stepLabel, "One line is $5");
    assert.equal(model.peakIndex, 5);
    assert.equal(model.maxCost, 75);
    assert.equal(model.slots[5].sheets, 15);
    assert.equal(model.slots[8].sheets, 6);
    assert.equal(model.slots[8].isCurrent, true);
    assert.equal(model.slots[5].isCurrent, false);
    assert.equal(model.slots[10].isFuture, true);
    assert.equal(model.slots[0].sheets, 0);
  });

  it("maps model names to real agent harnesses instead of decorative colors", () => {
    assert.equal(inferModelHarness("claude-opus-4-6"), "claude");
    assert.equal(inferModelHarness("claude-haiku-4-5"), "claude");
    assert.equal(inferModelHarness("antigravity:gemini-3-pro"), "antigravity");
    assert.equal(inferModelHarness("gemini-2.5-pro"), "antigravity");
    assert.equal(inferModelHarness("gpt-5.4"), "codex");
    assert.equal(inferModelHarness("codex"), "codex");
    assert.equal(inferModelHarness("opencode:big-pickle"), "opencode");
    assert.equal(inferModelHarness("unknown-model"), null);
  });

  it("builds an 18-week growing-dot matrix and Dark/Light palettes for Share week card", () => {
    const matrix = buildWeekCardDotMatrix({
      endDate: "2026-12-31", // Thursday
      activityDays: {
        "2026-12-31": { levels: { all: 4 } },
        "2026-12-30": { levels: { all: 3 } },
      },
      dailyDots: [{ date: "2026-12-29", level: 2 }],
      weeks: 18,
    });

    assert.equal(matrix.weeks, 18);
    // 17 full weeks (119 days) + Sun..Thu of week 18 (5 days) = 124 cells
    assert.equal(matrix.cells.length, 124);
    assert.equal(matrix.cells.find((c) => c.dateStr === "2026-12-31")?.level, 4);
    assert.equal(matrix.cells.find((c) => c.dateStr === "2026-12-30")?.level, 3);
    assert.equal(matrix.cells.find((c) => c.dateStr === "2026-12-29")?.level, 2);

    assert.equal(WEEK_CARD_PALETTES.dark.bg, "#0c0c0b");
    assert.equal(WEEK_CARD_PALETTES.light.bg, "#f7f6f2");
    assert.equal(WEEK_CARD_PALETTES.dark.inks.length, 5);
    assert.equal(WEEK_CARD_PALETTES.light.inks.length, 5);
    assert.ok(WEEK_CARD_PALETTES.dark.badgeBg.startsWith("rgba("));
    assert.ok(WEEK_CARD_PALETTES.light.badgeBg.startsWith("rgba("));

    // Agent harness resolution for frosted header pill & breakdown labels
    assert.equal(inferWeekSliceHarness({ family: "gemini", label: "Gemini" }), "antigravity");
    assert.equal(inferWeekSliceHarness({ family: "claude-opus", label: "Claude Opus" }), "claude");
    assert.equal(inferWeekSliceHarness({ family: "codex", label: "OpenAI / Codex" }), "codex");
    assert.equal(inferWeekSliceHarness({ family: "kimi", label: "Kimi" }), "kimi");
    assert.equal(inferWeekSliceHarness({ family: "other", label: "Other" }), null);

    assert.deepEqual(
      collectWeekCardHarnesses([
        { family: "gemini", label: "Gemini" },
        { family: "claude-opus", label: "Claude Opus" },
        { family: "claude-sonnet", label: "Claude Sonnet" },
        { family: "codex", label: "OpenAI / Codex" },
        { family: "other", label: "Other" },
      ]),
      ["antigravity", "claude", "codex"],
    );

    // Option A Fluted Glass & Light backdrops exist on disk and are wired into WeekShareCard.tsx
    assert.ok(fs.existsSync(path.join(REPO_ROOT, "src/assets/usage/week-fluted-dark.webp")));
    assert.ok(fs.existsSync(path.join(REPO_ROOT, "src/assets/usage/week-fluted-light.webp")));
    const weekCardSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/usage/WeekShareCard.tsx"),
      "utf8",
    );
    assert.match(weekCardSrc, /week-fluted-dark\.webp/);
    assert.match(weekCardSrc, /week-fluted-light\.webp/);
    assert.match(weekCardSrc, /collectWeekCardHarnesses/);
  });

  it("preserves all desktop Usage workflows while removing rainbow model colors and flame pills", () => {
    const usagePanel = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/UsagePanel.tsx"),
      "utf8",
    );
    assert.doesNotMatch(usagePanel, /#f97316|#8b5cf6|#ef4444|#22c55e/, "ModelsContent must use logos + monochrome ink, never rainbow hexes");
    assert.match(usagePanel, /tc-usage-ink-lines/, "Cache rate & Sessions must use diagonal cache texture");

    const activityCard = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/usage/WorkdeskActivityCard.tsx"),
      "utf8",
    );
    assert.doesNotMatch(activityCard, /\bFlame\b/, "Activity header stays monochrome without amber flame badge");
    for (const label of ["All work", "Sessions", "Tasks", "Tokens", "API value"]) {
      assert.ok(activityCard.includes(label), `Activity filter "${label}" must be preserved`);
    }

    const overlay = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/UsageOverlayImpl.tsx"),
      "utf8",
    );
    for (const tab of ["overview", "analytics", "history"]) {
      assert.ok(overlay.includes(`"${tab}"`), `Usage tab "${tab}" must be preserved`);
    }
    for (const period of ["day", "thisMonth", "lastMonth"]) {
      assert.ok(overlay.includes(`"${period}"`), `Usage period "${period}" must be preserved`);
    }

    const accountsPanels = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/usage/AccountsUsagePanels.tsx"),
      "utf8",
    );
    assert.match(accountsPanels, /data-usage-readonly-rows/, "OpenCode must render as a compact line underneath, not a card");
    assert.match(accountsPanels, /tc-usage-meter-pace/, "Limit bars must include upright time-elapsed pacing mark");
  });
});
