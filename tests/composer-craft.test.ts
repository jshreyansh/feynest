import { readFileSync } from "node:fs";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import { FALLBACK_DISABLED } from "../shared/chat-failure";
import { EMPTY_TRANSCRIPT, replayChat, type ChatTranscript } from "../shared/chat-transcript";
import { en } from "../src/i18n/en";
import {
  effortLabel,
  effortShortLabel,
  fallbackSummary,
  formatMergedModelChip,
  hasThinkingLevels,
  modeIsFullAccess,
  settingsView,
  thinkingTrackLayout,
} from "../src/toolbar/chat/composerSettingsModel";
import {
  buildContextThresholdOptions,
  contextHealthTone,
  extractCompactionCarriedForward,
  isContextNearFull,
  thresholdTickPercent,
} from "../src/toolbar/chat/contextUsageModel";

registerHooks({
  resolve: (specifier, context, next) =>
    /\.(png|svg|css|webp|jpg)(\?.*)?$/.test(specifier)
      ? { url: `data:text/javascript,export default ""`, shortCircuit: true }
      : next(specifier, context),
});

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost",
  pretendToBeVisual: true,
});
const w = dom.window as unknown as Window & typeof globalThis;
class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(w, {
  ResizeObserver: Observer,
  IntersectionObserver: Observer,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "MutationObserver",
  "ResizeObserver",
  "IntersectionObserver",
  "localStorage",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "matchMedia",
  "CSS",
  "DOMParser",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
] as const) {
  const value = key === "window" ? w : (w as unknown as Record<string, unknown>)[key];
  if (value !== undefined) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ComposerBox, composerActionSlots } = await import("../src/toolbar/chat/Composer.tsx");
const { ComposerSettings, modeWarns } = await import("../src/toolbar/chat/ComposerSettings.tsx");
const { ContextUsage } = await import("../src/toolbar/chat/ContextUsage.tsx");
const { CompactedDivider } = await import("../src/toolbar/chat/LongRunning.tsx");

const roots: Array<{ unmount: () => void }> = [];
async function render(element: Parameters<ReturnType<typeof createRoot>["render"]>[0]) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(element));
  return {
    host,
    rerender: (next: typeof element) => act(async () => root.render(next)),
  };
}

after(async () => {
  await act(async () => roots.forEach((r) => r.unmount()));
  dom.window.close();
});

const EMPTY_ATTACHMENTS = {
  items: [],
  busy: false,
  pick() {},
  addFiles() {},
  addPaths() {},
  addScreenshot() {},
  remove() {},
  clear() {},
};

describe("Track A1: Merged Model + Thinking chip model", () => {
  it("formats Model · Effort when efforts exist and cleanly hides effort for Haiku (0 efforts)", () => {
    const capabilities = {
      models: [
        { id: "opus", label: "Claude Opus", short: "Opus", efforts: ["low", "medium", "high", "max"], defaultEffort: "high", isDefault: true },
        { id: "haiku", label: "Claude Haiku", short: "Haiku", efforts: [] },
      ],
      modes: [
        { id: "default", label: "Default" },
        { id: "bypassPermissions", label: "Full access" },
      ],
    };

    const opusView = settingsView({ capabilities, settings: { model: "opus", effort: "medium", mode: "default" } })!;
    const opusChip = formatMergedModelChip(opusView, en.chat_settings_model, en);
    assert.equal(opusChip.modelLabel, "Opus");
    assert.equal(opusChip.effortShort, "Med");
    assert.equal(opusChip.effortFull, "Medium");
    assert.equal(opusChip.ariaLabel, "Model: Opus, Medium");
    assert.equal(hasThinkingLevels(opusView.efforts), true);

    const haikuView = settingsView({ capabilities, settings: { model: "haiku", effort: "high", mode: "default" } })!;
    const haikuChip = formatMergedModelChip(haikuView, en.chat_settings_model, en);
    assert.equal(haikuChip.modelLabel, "Haiku");
    assert.equal(haikuChip.effortShort, null);
    assert.equal(haikuChip.effortFull, null);
    assert.equal(haikuChip.ariaLabel, "Model: Haiku");
    assert.equal(hasThinkingLevels(haikuView.efforts), false);
  });

  it("scales Thinking track layout dynamically across 0, 3–4, and 5–7 effort levels", () => {
    assert.equal(thinkingTrackLayout([]), "hidden");
    assert.equal(thinkingTrackLayout(["low", "medium", "high"]), "pills");
    assert.equal(thinkingTrackLayout(["low", "medium", "high", "max"]), "pills");
    assert.equal(thinkingTrackLayout(["minimal", "low", "medium", "high", "xhigh"]), "steps");
    assert.equal(
      thinkingTrackLayout(["none", "minimal", "low", "medium", "high", "xhigh", "max"]),
      "steps",
    );
    assert.equal(effortShortLabel("xhigh", en), "XHigh");
    assert.equal(effortShortLabel("none", en), "Off");
    assert.equal(effortShortLabel("minimal", en), "Min");
  });

  it("summarises fallback model preferences and detects Full access / bypassPermissions warnings", () => {
    const models = [
      { id: "opus", label: "Claude Opus", short: "Opus", efforts: [] },
      { id: "sonnet", label: "Claude Sonnet", short: "Sonnet", efforts: [] },
    ];
    assert.equal(fallbackSummary(null, models, { auto: "Auto", never: "Off" }), "Auto");
    assert.equal(fallbackSummary(FALLBACK_DISABLED, models, { auto: "Auto", never: "Off" }), "Off");
    assert.equal(fallbackSummary("sonnet", models, { auto: "Auto", never: "Off" }), "Sonnet");
    assert.equal(fallbackSummary("custom-id", models, { auto: "Auto", never: "Off" }), "custom-id");

    assert.equal(modeIsFullAccess("full-access"), true);
    assert.equal(modeIsFullAccess("bypassPermissions"), true);
    assert.equal(modeWarns("bypassPermissions"), true);
    assert.equal(modeIsFullAccess("acceptEdits"), false);
    assert.equal(modeIsFullAccess("plan"), false);
    assert.equal(modeIsFullAccess(null), false);
  });

  it("hides Thinking track for Haiku and opens If unavailable drill-in inside ComposerSettings", async () => {
    const transcript: ChatTranscript = {
      ...EMPTY_TRANSCRIPT,
      capabilities: {
        models: [
          { id: "opus", label: "Claude Opus", short: "Opus", efforts: ["low", "medium", "high", "max"], defaultEffort: "high", isDefault: true },
          { id: "haiku", label: "Claude Haiku", short: "Haiku", efforts: [] },
        ],
        modes: [{ id: "bypassPermissions", label: "Full access", short: "Full access" }],
      },
      settings: { model: "haiku", effort: null, mode: "bypassPermissions" },
    };

    const { host, rerender } = await render(
      createElement(ComposerSettings, { terminalId: "t1", transcript, agent: "claude" }),
    );
    // Full access chip carries the warn class (A2 open-lock red-ink guardrail).
    assert.ok(host.querySelector(".tc-cbar-chip--warn"), "bypassPermissions chip should use warn styling");

    // Open Haiku model menu -> Thinking track must be hidden.
    const modelBtn = host.querySelector<HTMLButtonElement>(".tc-cbar-chip--model")!;
    assert.equal(modelBtn.textContent?.includes("·"), false, "Haiku chip must not show effort separator");
    await act(async () => modelBtn.click());
    assert.equal(host.querySelector("[data-thinking-track]"), null, "Haiku must hide Thinking track");

    // Drill into "If unavailable ›" sub-view inside the same popover.
    const drillBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("If unavailable"),
    )!;
    assert.ok(drillBtn, "If unavailable drill-in row should exist");
    await act(async () => drillBtn.click());
    assert.match(host.textContent!, /If this model is unavailable or out of quota/);

    // Switch transcript to Opus -> Thinking track appears with 4 stops.
    await rerender(
      createElement(ComposerSettings, {
        terminalId: "t1",
        transcript: { ...transcript, settings: { model: "opus", effort: "max", mode: "bypassPermissions" } },
        agent: "claude",
      }),
    );
    const backBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Back"))!;
    await act(async () => backBtn.click());
    assert.ok(host.querySelector('[data-thinking-track="pills"]'), "Opus should render 4-stop Thinking track");
    assert.equal(host.querySelectorAll('[data-effort-stop]').length, 4);
  });
});

describe("Track A1: Context Health thresholds & A2 color logic", () => {
  it("disables thresholds larger than context.window (250k+ on 200k model) and flags out-of-range saved setting", () => {
    const on200k = buildContextThresholdOptions(
      { mode: "auto", threshold: 300_000 },
      200_000,
      { suggestOnly: "Suggest only", autoPrefix: "Auto" },
    );
    assert.equal(on200k.savedExceedsWindow, true);
    assert.equal(on200k.hasDisabledThresholds, true);
    const byVal = Object.fromEntries(on200k.options.map((o) => [o.value, o]));
    assert.equal(byVal["suggest"]?.disabled, undefined);
    assert.equal(byVal["100000"]?.disabled, undefined);
    assert.equal(byVal["150000"]?.disabled, undefined);
    assert.equal(byVal["200000"]?.disabled, undefined);
    assert.equal(byVal["250000"]?.disabled, true);
    assert.equal(byVal["300000"]?.disabled, true);
    assert.equal(byVal["500000"]?.disabled, true);

    const on1M = buildContextThresholdOptions(
      { mode: "auto", threshold: 300_000 },
      1_000_000,
      { suggestOnly: "Suggest only", autoPrefix: "Auto" },
    );
    assert.equal(on1M.savedExceedsWindow, false);
    assert.equal(on1M.hasDisabledThresholds, false);
    assert.ok(on1M.options.every((o) => !o.disabled));

    assert.equal(thresholdTickPercent({ mode: "auto", threshold: 150_000 }, 200_000), 75);
    assert.equal(thresholdTickPercent({ mode: "auto", threshold: 300_000 }, 200_000), null);
    assert.equal(thresholdTickPercent({ mode: "suggest", threshold: 150_000 }, 200_000), null);
  });

  it("keeps tone neutral when auto-summarise is enabled and healthy; warns/errors ONLY when suggest-high or compaction failed/interrupted", () => {
    const autoPolicy = { mode: "auto" as const, threshold: 150_000 };
    const suggestPolicy = { mode: "suggest" as const, threshold: 150_000 };

    // Auto enabled and healthy -> ALWAYS neutral, even at high occupancy.
    assert.equal(contextHealthTone({ percent: 68, used: 136_000, policy: autoPolicy, compaction: null }), "neutral");
    assert.equal(contextHealthTone({ percent: 92, used: 184_000, policy: autoPolicy, compaction: { status: "completed" } }), "neutral");

    // Compaction failed or interrupted -> err / warn even when auto is on.
    assert.equal(contextHealthTone({ percent: 40, used: 80_000, policy: autoPolicy, compaction: { status: "failed", error: "boom" } }), "err");
    assert.equal(contextHealthTone({ percent: 40, used: 80_000, policy: autoPolicy, compaction: { status: "interrupted" } }), "warn");

    // Suggest mode (auto off) -> neutral when low, warn at 65%+, err at 85%+.
    assert.equal(contextHealthTone({ percent: 45, used: 90_000, policy: suggestPolicy, compaction: null }), "neutral");
    assert.equal(contextHealthTone({ percent: 70, used: 140_000, policy: suggestPolicy, compaction: null }), "warn");
    assert.equal(contextHealthTone({ percent: 88, used: 176_000, policy: suggestPolicy, compaction: null }), "err");

    // Summarise now button stays quiet until near full (80%+ or 200k+ unknown window).
    assert.equal(isContextNearFull(68, 136_000), false);
    assert.equal(isContextNearFull(82, 164_000), true);
    assert.equal(isContextNearFull(null, 210_000), true);
  });

  it("renders ContextUsage popover with capacity bar, tick mark, Plan and More drill-ins", async () => {
    const transcript: ChatTranscript = {
      ...EMPTY_TRANSCRIPT,
      context: { used: 136_000, window: 200_000 },
      contextPolicy: { mode: "auto", threshold: 150_000 },
      contextControls: { compact: true },
      limit: {
        status: "ok",
        windows: [{ kind: "session", window: "five_hour", usedPercent: 52, resetsAt: "2026-12-30T18:00:00Z" }],
      },
      usage: {
        m1: { id: "m1", input: 100_000, output: 12_000, cacheRead: 24_000, cacheWrite: 0, cacheKnown: true },
      },
    };
    const { host } = await render(
      createElement(ContextUsage, { transcript, agent: "claude", terminalId: "t-ctx" }),
    );
    const trigger = host.querySelector<HTMLButtonElement>(".tc-ctx-trigger")!;
    assert.equal(trigger.getAttribute("data-context-tone"), "neutral");
    assert.match(trigger.textContent!, /68%/);

    await act(async () => trigger.click());
    assert.match(host.textContent!, /136k \/ 200k/);
    assert.ok(host.querySelector(".tc-ctx-tick"), "auto-summarise tick mark should render");
    assert.match(host.textContent!, /Thresholds above 200k are disabled/);

    // Open Plan sub-view.
    const planBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("52%"))!;
    await act(async () => planBtn.click());
    assert.match(host.textContent!, /5-hour limit/);

    // Back -> Open More sub-view.
    const backBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Back"))!;
    await act(async () => backBtn.click());
    const moreBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Breakdown"))!;
    await act(async () => moreBtn.click());
    assert.match(host.textContent!, /Context breakdown/);
    assert.match(host.textContent!, /Start fresh/);
    assert.match(host.textContent!, /Continue elsewhere/);
  });
});

describe("Track A1: Fixed Stop Slot & Honest Mid-Turn Send", () => {
  it("keeps Stop in a fixed slot left of Send while running and never swaps Send into Stop", () => {
    // Idle, empty draft
    assert.deepEqual(
      composerActionSlots({ running: false, canSend: false, showSend: true, hasStop: true, hasSendNow: true, hasSendAfter: false }),
      { showStopSlot: false, showSendSlot: true, sendEnabled: false, showSplitChevron: false, midTurnMode: "none" },
    );

    // Running, empty draft: Stop is visible AND Send stays in its rightmost slot (disabled).
    assert.deepEqual(
      composerActionSlots({ running: true, canSend: false, showSend: true, hasStop: true, hasSendNow: true, hasSendAfter: false }),
      { showStopSlot: true, showSendSlot: true, sendEnabled: false, showSplitChevron: false, midTurnMode: "none" },
    );

    // Running, draft typed, ACP (supports interrupt & send now via onSendNow).
    assert.deepEqual(
      composerActionSlots({ running: true, canSend: true, showSend: true, hasStop: true, hasSendNow: true, hasSendAfter: false }),
      { showStopSlot: true, showSendSlot: true, sendEnabled: true, showSplitChevron: true, midTurnMode: "queue_or_interrupt" },
    );

    // Running, draft typed, Claude/Codex (steers on primary, queues via onSendAfter — never offers fake Interrupt & send now).
    assert.deepEqual(
      composerActionSlots({ running: true, canSend: true, showSend: true, hasStop: true, hasSendNow: false, hasSendAfter: true }),
      { showStopSlot: true, showSendSlot: true, sendEnabled: true, showSplitChevron: true, midTurnMode: "steer_or_queue" },
    );

    // Running, draft typed, no mid-turn option -> single Send button (no split chevron).
    assert.deepEqual(
      composerActionSlots({ running: true, canSend: true, showSend: true, hasStop: true, hasSendNow: false, hasSendAfter: false }),
      { showStopSlot: true, showSendSlot: true, sendEnabled: true, showSplitChevron: false, midTurnMode: "none" },
    );
  });

  it("renders fixed Stop left of Send, honest split menu, and Alt+Enter mid-turn shortcut", async () => {
    const calls: string[] = [];
    const baseProps = {
      value: "",
      onChange() {},
      onSubmit: () => void calls.push("submit"),
      onStop: () => void calls.push("stop"),
      onSendNow: () => void calls.push("send-now"),
      placeholder: "Message…",
      attachments: EMPTY_ATTACHMENTS,
      canSend: false,
      running: true,
    };

    const { host, rerender } = await render(createElement(ComposerBox, baseProps));
    // Running with empty draft: BOTH Stop (left) and disabled Send (right) are rendered.
    const stopBtn = host.querySelector<HTMLButtonElement>('[data-testid="chat-stop"]');
    const sendBtn = host.querySelector<HTMLButtonElement>('[data-testid="chat-send"]');
    assert.ok(stopBtn, "Stop must occupy fixed left slot when running with empty draft");
    assert.ok(sendBtn && sendBtn.disabled, "Send must stay in rightmost slot (disabled) when draft is empty");

    // Running with draft text (ACP mode: onSendNow provided): Stop stays fixed + Send becomes split button.
    await rerender(createElement(ComposerBox, { ...baseProps, value: "Check logs", canSend: true }));
    assert.ok(host.querySelector('[data-testid="chat-stop"]'), "Stop remains in fixed slot");
    const chev = host.querySelector<HTMLButtonElement>('[data-testid="chat-send-split-toggle"]')!;
    assert.ok(chev, "Split chevron appears when mid-turn send option is supported");
    await act(async () => chev.click());
    assert.match(host.textContent!, /Send after this turn/);
    assert.match(host.textContent!, /Interrupt & send now/);

    // Click Interrupt & send now
    const interruptBtn = host.querySelector<HTMLButtonElement>('[data-testid="chat-send-now"]')!;
    await act(async () => interruptBtn.click());
    assert.deepEqual(calls, ["send-now"]);

    // Alt+Enter triggers onSendNow while running with text
    const textarea = host.querySelector("textarea")!;
    await act(async () => {
      textarea.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true, cancelable: true }));
    });
    assert.deepEqual(calls, ["send-now", "send-now"]);

    // Without onSendNow (Claude/Codex using onSendAfter): menu must NEVER show "Interrupt & send now".
    await rerender(
      createElement(ComposerBox, {
        ...baseProps,
        value: "Queue this",
        canSend: true,
        onSendNow: undefined,
        onSendAfter: () => void calls.push("send-after"),
      }),
    );
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="chat-send-split-toggle"]')!.click());
    assert.doesNotMatch(host.textContent!, /Interrupt & send now/);
    assert.match(host.textContent!, /Send after this turn/);
  });

  it("places a direct 1-click Screenshot button immediately right of the + button on the composer rail", async () => {
    const { host } = await render(
      createElement(ComposerBox, {
        value: "",
        onChange() {},
        onSubmit() {},
        placeholder: "Message…",
        attachments: EMPTY_ATTACHMENTS,
        canSend: false,
        running: false,
      }),
    );

    const addBtn = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    const shotBtn = host.querySelector<HTMLButtonElement>('[data-testid="chat-screenshot"]');
    assert.ok(addBtn, "+ button must exist on the composer rail");
    assert.ok(shotBtn, "Screenshot button must be directly on the composer rail");
    assert.equal(addBtn.nextElementSibling, shotBtn, "Screenshot button must sit immediately right of +");

    await act(async () => shotBtn.click());
    assert.match(document.body.textContent!, new RegExp(en.chat_screenshot_pick));
    await act(async () => {
      window.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
  });
});

describe("Track A1: Expandable Compaction Divider", () => {
  it("extracts Feynest compaction carry-forward items from transcript and renders honestly labelled divider", async () => {
    const transcript = replayChat([
      { kind: "user_message", id: "u1", text: "Start work", at: "2026-12-30T14:00:00Z" },
      { kind: "compacted", preTokens: 150_000 },
      {
        kind: "user_message",
        id: "u2",
        at: "2026-12-30T14:18:00Z",
        text: "[Feynest] Active delegations after compaction (host-verified state):\n- [worker:running] Codex (terminal 1700000000000-abc) | worktree: /tmp/a\n- [handoff:pending] Waiting on review\n\nContinue checking tests",
      },
    ]);

    const extracted = extractCompactionCarriedForward(transcript.messages, 150_000);
    assert.equal(extracted.at, "2026-12-30T14:18:00Z");
    assert.equal(extracted.items.length, 2);
    assert.match(extracted.items[0], /Codex is working/);

    const { host } = await render(
      createElement(CompactedDivider, {
        preTokens: 150_000,
        t: en,
        at: extracted.at ?? undefined,
        carriedForward: extracted.items,
      }),
    );

    const toggle = host.querySelector<HTMLButtonElement>(".tc-compact-divider-btn")!;
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.doesNotMatch(host.textContent!, /Feynest added these back/);

    await act(async () => toggle.click());
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.match(host.textContent!, /Feynest added these back/);
    assert.match(host.textContent!, /Codex is working/);
    assert.doesNotMatch(host.textContent!, /agent remembers/i);
  });
});

describe("Popovers and trays: non-crushing flex rows and effort labels", () => {
  it("capitalizes provider-specific effort levels like ultra and persistent cleanly", () => {
    assert.equal(effortLabel("ultra", en), "Ultra");
    assert.equal(effortShortLabel("ultra", en), "Ultra");
    assert.equal(effortLabel("persistent", en), "Persistent");
    assert.equal(effortShortLabel("persistent", en), "Persistent");
  });

  it("keeps flex-shrink: 0 on menu options and scrollable flex-column tray containers so rows never collide", () => {
    const indexCss = readFileSync("src/index.css", "utf8");
    const cbarCss = readFileSync("src/toolbar/chat/composerBar.css", "utf8");
    const dockCss = readFileSync("src/toolbar/chat/composerDock.css", "utf8");
    const jobCss = readFileSync("src/toolbar/chat/jobBar.css", "utf8");
    const settingsCss = readFileSync("src/components/settings/settings.css", "utf8");
    const pickerCss = readFileSync("src/agents/agent-picker.css", "utf8");

    assert.match(indexCss, /\.tc-menu-option\s*\{[^}]*flex-shrink:\s*0/s);
    assert.match(cbarCss, /\.tc-cbar-pop\s*\{[^}]*overflow:\s*hidden/s);
    assert.match(cbarCss, /\.tc-cbar-pop-list\s*\{[^}]*overflow-y:\s*auto/s);
    assert.match(dockCss, /\.tc-dock-act-body\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0/s);
    assert.match(dockCss, /\.tc-dock-jump\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0/s);
    assert.match(jobCss, /\.tc-jobs-list\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0/s);
    assert.match(settingsCss, /\.st-picklist\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0/s);
    assert.match(pickerCss, /\.tc-ap-list\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0/s);
  });
});
