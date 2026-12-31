import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import type { SubagentRun, SubagentTracePage } from "../shared/chat-subagents";
import type { ChatJob } from "../shared/chat-jobs";
import { subagentWords as enWords } from "../src/i18n/subagents.en";
import { subagentWords as zhWords } from "../src/i18n/subagents.zh";
import { buildChatWork, type ChatWork } from "../src/toolbar/chat/chatWorkModel";
import type { TrayView } from "../src/toolbar/chat/taskTrayModel";
import {
  activityOf,
  clock,
  elapsedOf,
  elapsedOfGroup,
  indexSubagents,
  jobsWithoutSubagents,
  phaseOf,
  placeSubagents,
  SETTLED_MS,
  subagentAsking,
  tallyOf,
  traySubagents,
  type PartLike,
} from "../src/toolbar/chat/subagentModel";
import { buildJobBar } from "../src/toolbar/chat/jobBarModel";
import { computeTraySignals } from "../src/toolbar/chat/traySignals";

registerHooks({
  resolve: (specifier, context, next) =>
    /\.(png|svg|css|webp|jpg)(\?.*)?$/.test(specifier)
      ? { url: `data:text/javascript,export default ""`, shortCircuit: true }
      : next(specifier, context),
});

const { Dropdown } = await import("../src/components/ui/parts");
const { distinctFiles, mergeEntries, SubagentInspector } = await import("../src/toolbar/chat/SubagentInspector");
const { useSubagentInspector } = await import("../src/toolbar/chat/subagentInspectorStore");

const T0 = Date.parse("2026-12-31T06:00:00.000Z");
const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

function makeRun(overrides: Partial<SubagentRun> = {}): SubagentRun {
  return {
    id: overrides.id ?? "run-1",
    subagentId: overrides.subagentId ?? "sub-1",
    chatId: overrides.chatId ?? "chat-1",
    provider: overrides.provider ?? "claude",
    parent: overrides.parent ?? { turnId: "turn-1", toolCallId: "call-1" },
    title: overrides.title ?? "Check accessibility",
    background: overrides.background ?? false,
    state: overrides.state ?? "running",
    startedAt: overrides.startedAt ?? iso(0),
    observedAt: overrides.observedAt ?? iso(10_000),
    observation: overrides.observation ?? { source: "stream", live: true, trace: "partial" },
    capabilities: overrides.capabilities ?? { stop: true, message: false, fullTrace: true },
    ...overrides,
  };
}

const emptyWork: ChatWork = buildChatWork({
  chat: "chat-1",
  terminals: [],
  activity: {},
  openAsk: new Set(),
  records: [],
  wakes: { held: [], recent: [] },
  hidden: new Set(),
  onTasks: new Set(),
  taskOf: () => null,
  dismissed: new Set(),
  now: T0,
});

const emptyTray: TrayView = {
  rows: [],
  shown: new Set(),
  open: 0,
  toCheck: 0,
  working: 0,
  queued: 0,
  asking: 0,
};

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    CustomEvent: globalThis.CustomEvent,
    Event: globalThis.Event,
    MouseEvent: globalThis.MouseEvent,
    KeyboardEvent: globalThis.KeyboardEvent,
    localStorage: globalThis.localStorage,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    CustomEvent: dom.window.CustomEvent,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    KeyboardEvent: dom.window.KeyboardEvent,
    localStorage: dom.window.localStorage,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number,
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  });
  return {
    dom,
    restore: () => {
      Object.assign(globalThis, prev);
      dom.window.close();
    },
  };
}

describe("Chat Subagents UI Model & Tray Integration", () => {
  it("maps phases, tallies, elapsed clocks, and honest activity strings", () => {
    const working = makeRun({ id: "r1", state: "running", headline: "Reading auth.ts", startedAt: iso(0) });
    const quiet = makeRun({ id: "r2", state: "running", headline: undefined, startedAt: iso(5_000) });
    const asking = makeRun({
      id: "r3",
      state: "waiting",
      attention: { kind: "question", askKey: "chat-1:1:q1" },
    });
    const done = makeRun({
      id: "r4",
      state: "completed",
      startedAt: iso(0),
      endedAt: iso(18_000),
      result: { text: "# Summary\nAll checks passed", complete: true },
    });
    const failed = makeRun({ id: "r5", state: "failed", error: "Permission denied" });
    const lost = makeRun({ id: "r6", state: "unknown", observedAt: iso(30_000) });

    assert.equal(phaseOf(working), "working");
    assert.equal(phaseOf(asking), "needs_you");
    assert.equal(phaseOf(done), "done");
    assert.equal(phaseOf(failed), "failed");
    assert.equal(phaseOf(lost), "lost");

    assert.equal(activityOf(working, enWords.activity), "Reading auth.ts");
    assert.equal(activityOf(quiet, enWords.activity), "Thinking");
    assert.equal(activityOf(asking, enWords.activity), "Has a question for you");
    assert.equal(activityOf(done, enWords.activity), "Summary");
    assert.equal(activityOf(failed, enWords.activity), "Permission denied");
    assert.equal(activityOf(lost, enWords.activity), "Status unavailable");

    assert.equal(elapsedOf(done, T0 + 99_000), 18_000);
    assert.equal(elapsedOf(working, T0 + 72_000), 72_000);
    assert.equal(clock(18_000), "0:18");
    assert.equal(clock(3_729_000), "1:02:09");
    assert.equal(elapsedOfGroup([working, done], T0 + 40_000), 40_000);

    const tally = tallyOf([working, quiet, asking, done, failed, lost]);
    assert.deepEqual(tally, { total: 6, running: 2, needsYou: 1, finished: 1, failed: 1, stopped: 0, lost: 1 });
    assert.equal(subagentAsking({ r3: asking }, "chat-1:1:q1")?.id, "r3");
  });

  it("groups provider batches and adjacent sibling spawns without merging unrelated parts", () => {
    const r1 = makeRun({ id: "r1", groupId: "g1", parent: { toolCallId: "c1" } });
    const r2 = makeRun({ id: "r2", groupId: "g1", parent: { toolCallId: "c3" } });
    const r3 = makeRun({ id: "r3", parent: { toolCallId: "c4" } });
    const r4 = makeRun({ id: "r4", parent: { toolCallId: "c5" } });
    const index = indexSubagents({ r1, r2, r3, r4 });

    const parts: PartLike[] = [
      { type: "tool-call", toolCallId: "c1", toolName: "Agent" },
      { type: "text" },
      { type: "tool-call", toolCallId: "c3", toolName: "Agent" },
      { type: "text" },
      { type: "tool-call", toolCallId: "c4", toolName: "Agent" },
      { type: "tool-call", toolCallId: "c5", toolName: "Agent" },
    ];
    const placed = placeSubagents(parts, index);
    assert.deepEqual(placed.get(0), { leads: true, parts: [0, 2] });
    assert.deepEqual(placed.get(2), { leads: false, parts: [] });
    assert.deepEqual(placed.get(4), { leads: true, parts: [4, 5] });
    assert.deepEqual(placed.get(5), { leads: false, parts: [] });
  });

  it("calms down healthy finished subagents after 5 seconds while keeping failures pinned", () => {
    const done = makeRun({
      id: "r-done",
      state: "completed",
      endedAt: iso(10_000),
      observedAt: iso(10_000),
    });
    const failed = makeRun({
      id: "r-fail",
      state: "failed",
      endedAt: iso(10_000),
      observedAt: iso(10_000),
      error: "Build failed",
    });

    const within = traySubagents({ "r-done": done }, T0 + 13_000);
    assert.equal(within.rows.length, 1);
    assert.equal(within.settled, true);
    assert.equal(within.nextAt, T0 + 10_000 + SETTLED_MS);

    const after = traySubagents({ "r-done": done }, T0 + 15_000);
    assert.equal(after.rows.length, 0);
    assert.equal(after.settled, false);

    const withFail = traySubagents({ "r-done": done, "r-fail": failed }, T0 + 60_000);
    assert.deepEqual(withFail.rows.map((r) => r.id), ["r-fail"]);
    const dismissed = traySubagents({ "r-done": done, "r-fail": failed }, T0 + 60_000, new Set(["r-fail"]));
    assert.equal(dismissed.rows.length, 0);
  });

  it("deduplicates subagents from background jobs without hiding shells or monitors", () => {
    const run = makeRun({
      id: "run-99",
      native: { taskId: "task-99", spawnCallId: "call-99" },
      parent: { toolCallId: "call-99" },
    });
    const jobs: ChatJob[] = [
      { id: "task-99", kind: "agent", label: "Subagent", state: "running", startedAt: iso(0) },
      { id: "shell-1", kind: "shell", label: "pnpm dev", state: "running", startedAt: iso(0) },
      { id: "mon-1", kind: "monitor", label: "CI watcher", state: "running", startedAt: iso(0) },
    ];
    const filtered = jobsWithoutSubagents(jobs, { "run-99": run });
    assert.deepEqual(filtered.map((j) => j.id), ["shell-1", "mon-1"]);
  });

  it("surfaces working and failed subagents accurately in traySignals", () => {
    const runningSub = makeRun({ id: "sub-run", state: "running", startedAt: iso(0) });
    const trayWithWorking = traySubagents({ "sub-run": runningSub }, T0 + 10_000);
    const workingSignal = computeTraySignals({
      asks: [],
      work: emptyWork,
      jobs: buildJobBar({ jobs: [], now: T0 + 10_000 }),
      tray: emptyTray,
      subagents: trayWithWorking,
      queuedCount: 0,
      now: T0 + 10_000,
    });
    assert.equal(workingSignal.hidden, false);
    assert.equal(workingSignal.dotTone, "neutral");
    assert.equal(workingSignal.counts.subagents, 1);

    const failedSub = makeRun({ id: "sub-fail", state: "failed", endedAt: iso(12_000), observedAt: iso(12_000) });
    const trayWithFailure = traySubagents({ "sub-fail": failedSub }, T0 + 15_000);
    const failSignal = computeTraySignals({
      asks: [],
      work: emptyWork,
      jobs: buildJobBar({
        jobs: [{ id: "sh-1", kind: "shell", label: "dev", state: "running", startedAt: iso(0) }],
        now: T0 + 15_000,
      }),
      tray: emptyTray,
      subagents: trayWithFailure,
      queuedCount: 0,
      now: T0 + 15_000,
    });
    assert.equal(failSignal.dotTone, "err");
    assert.equal(failSignal.counts.failed, 1);
  });

  it("merges trace entries and deduplicates observed files cleanly", () => {
    const merged = mergeEntries(
      [{ id: "e1", kind: "tool", at: iso(1_000), toolName: "Read", status: "running" }],
      [
        { id: "e1", kind: "tool", at: iso(2_000), toolName: "Read", status: "done" },
        { id: "e2", kind: "message", at: iso(3_000), text: "Checked 4 files" },
      ],
    );
    assert.equal(merged.length, 2);
    assert.equal(merged[0].status, "done");
    assert.equal(merged[1].id, "e2");

    const files = distinctFiles([
      { path: "src/a.ts", action: "read" },
      { path: "src/a.ts", action: "read" },
      { path: "src/a.ts", action: "edited" },
    ]);
    assert.equal(files.length, 2);
  });

  it("keeps EN and ZH subagent dictionaries in strict key parity with zero sparkle symbols", () => {
    const flatten = (obj: Record<string, unknown>, prefix = ""): string[] =>
      Object.entries(obj).flatMap(([k, v]) => {
        const key = prefix ? `${prefix}.${k}` : k;
        if (typeof v === "object" && v !== null) return flatten(v as Record<string, unknown>, key);
        if (typeof v === "string") assert.doesNotMatch(v, /[✦✨]/, `No sparkle symbols in ${key}`);
        return [key];
      });
    assert.deepEqual(flatten(enWords).sort(), flatten(zhWords).sort());
  });

  it("does not enter an infinite render loop in SubagentInspector when window.feynest.chat.subagentTrace returns a new function each read", async () => {
    const { dom, restore } = installDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    let traceCalls = 0;

    (globalThis.window as unknown as { feynest: unknown }).feynest = {
      chat: {
        get subagentTrace() {
          return async (): Promise<SubagentTracePage> => {
            traceCalls += 1;
            return {
              ok: true,
              runId: "run-loop-test",
              completeness: "complete",
              entries: [{ id: "step-1", kind: "tool", at: iso(1_000), toolName: "Read", subject: "src/a.ts", status: "done" }],
            };
          };
        },
      },
    };

    const run = makeRun({ id: "run-loop-test", state: "completed", endedAt: iso(5_000), observedAt: iso(5_000) });
    useSubagentInspector.getState().open("chat-loop", run, null);

    try {
      await act(async () => {
        root.render(
          React.createElement(SubagentInspector, {
            chatKey: "chat-loop",
            chatId: "chat-loop",
            runs: { "run-loop-test": run },
            sheet: false,
          }),
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });
      assert.equal(traceCalls, 1, "subagentTrace must be fetched once, never looping on unstable getter identity");
      assert.ok(container.textContent?.includes("src/a.ts"));
    } finally {
      useSubagentInspector.getState().close("chat-loop");
      await act(async () => {
        root.unmount();
      });
      restore();
    }
  });

  it("keeps Dropdown open when an unrelated sibling chat viewport scrolls and applies selection cleanly", async () => {
    const { dom, restore } = installDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    let picked = "150000";

    const Harness = () =>
      React.createElement(
        "div",
        null,
        React.createElement("div", { id: "sibling-thread" }),
        React.createElement(Dropdown, {
          label: "Auto-summarise at",
          value: picked,
          options: [
            { value: "suggest", label: "Suggest only" },
            { value: "150000", label: "Auto · 150k" },
            { value: "200000", label: "Auto · 200k" },
          ],
          onChange: (next) => {
            picked = next;
          },
        }),
      );

    try {
      await act(async () => {
        root.render(React.createElement(Harness));
      });
      const trigger = container.querySelector<HTMLButtonElement>("button.tc-dropdown");
      assert.ok(trigger, "Dropdown trigger rendered");
      trigger.getBoundingClientRect = () =>
        ({ left: 100, top: 200, bottom: 228, right: 220, width: 120, height: 28, x: 100, y: 200, toJSON: () => ({}) }) as DOMRect;

      await act(async () => {
        trigger.click();
      });
      assert.ok(dom.window.document.body.querySelector("[role='menu']"), "Dropdown menu opened");

      const sibling = container.querySelector("#sibling-thread")!;
      await act(async () => {
        sibling.dispatchEvent(new dom.window.Event("scroll", { bubbles: false }));
      });
      const menu = dom.window.document.body.querySelector("[role='menu']");
      assert.ok(menu, "Dropdown menu stays open during unrelated sibling scroll");

      const option200k = Array.from(menu.querySelectorAll<HTMLButtonElement>("[role='menuitemradio']")).find((el) =>
        el.textContent?.includes("200k"),
      );
      assert.ok(option200k, "200k option present");
      await act(async () => {
        option200k.click();
      });
      assert.equal(picked, "200000");
    } finally {
      await act(async () => {
        root.unmount();
      });
      restore();
    }
  });
});
