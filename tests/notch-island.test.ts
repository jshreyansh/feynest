import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeNotchCanvasBounds,
  computeNotchShapeMetrics,
  computeNotchVisibility,
  computeNotchWindowBounds,
  DEFAULT_NOTCH_PREFS,
  NOTCH_CAMERA_CLEARANCE,
  NOTCH_SHADOW_PAD_BOTTOM,
  NOTCH_SHADOW_PAD_X,
  NOTCH_WING_MIN_WIDTH,
  sanitizeNotchPrefs,
  stripAnsiLines,
  summarizeApprovalHeadline,
  type NotchDisplayGeometry,
} from "../shared/notch-island";
import { NotchFocusController } from "../electron/notch-island/focus-controller";
import { NotchAggregator } from "../electron/notch-island/notch-aggregator";
import {
  buildDisplayTopologyKey,
  parseNativeScreenProbeOutput,
} from "../electron/notch-island/native-screen-probe";
import {
  detectDisplayNotchGeometry,
  parseFakeNotchGeometry,
  selectTargetDisplay,
  type DisplayLike,
} from "../electron/notch-island/notch-geometry-pure";

const NOTCHED_DISPLAY: NotchDisplayGeometry = {
  displayId: 1,
  hasNotch: true,
  notchWidth: 186,
  notchHeight: 32,
  notchCenterOffset: 0,
  menuBarHeight: 37,
  barHeight: 32,
  source: "native",
  displayBounds: { x: 0, y: 0, width: 1512, height: 982 },
  scaleFactor: 2,
};

const MBA_1280_DISPLAY: NotchDisplayGeometry = {
  displayId: 1,
  hasNotch: true,
  notchWidth: 156,
  notchHeight: 28,
  notchCenterOffset: 0,
  menuBarHeight: 29,
  barHeight: 28,
  source: "native",
  displayBounds: { x: 0, y: 0, width: 1280, height: 832 },
  scaleFactor: 2,
};

const EXTERNAL_DISPLAY: NotchDisplayGeometry = {
  displayId: 2,
  hasNotch: false,
  notchWidth: 0,
  notchHeight: 0,
  notchCenterOffset: 0,
  menuBarHeight: 25,
  barHeight: 25,
  source: "native",
  displayBounds: { x: 1512, y: 0, width: 2560, height: 1440 },
  scaleFactor: 2,
};

describe("shared/notch-island pure helpers", () => {
  it("sanitizes preferences safely with sensible defaults", () => {
    assert.deepEqual(sanitizeNotchPrefs(null), DEFAULT_NOTCH_PREFS);
    assert.deepEqual(
      sanitizeNotchPrefs({
        enabled: false,
        presenceMode: "bogus",
        idleBehavior: "always-bar",
        displayMode: "cursor",
        urgentPeek: false,
      }),
      {
        enabled: false,
        presenceMode: "auto-silent",
        idleBehavior: "always-bar",
        displayMode: "cursor",
        urgentPeek: false,
      },
    );
    assert.equal(sanitizeNotchPrefs({ displayMode: "invalid" }).displayMode, "auto");
  });

  it("stays strictly silent when Feynest is focused unless always or forceVisible", () => {
    const base = {
      prefs: DEFAULT_NOTCH_PREFS,
      mainWindowFocused: true,
      hasRunningAgents: true,
      urgentCount: 2,
      expanded: false,
      peeking: true,
      forceVisible: false,
    };

    assert.equal(computeNotchVisibility(base), "hidden");
    assert.equal(
      computeNotchVisibility({ ...base, prefs: { ...DEFAULT_NOTCH_PREFS, presenceMode: "urgent-only" } }),
      "hidden",
    );
    assert.equal(
      computeNotchVisibility({ ...base, prefs: { ...DEFAULT_NOTCH_PREFS, presenceMode: "always" } }),
      "peek",
    );
    assert.equal(
      computeNotchVisibility({ ...base, expanded: true, forceVisible: true }),
      "drawer",
    );
    assert.equal(
      computeNotchVisibility({ ...base, prefs: { ...DEFAULT_NOTCH_PREFS, enabled: false }, forceVisible: true }),
      "hidden",
    );
  });

  it("handles running-only vs always-bar and urgent-only when away from Feynest", () => {
    // Default (`always-bar`): rests quietly in the notch whenever away from Feynest
    assert.equal(
      computeNotchVisibility({
        prefs: DEFAULT_NOTCH_PREFS,
        mainWindowFocused: false,
        hasRunningAgents: false,
        urgentCount: 0,
        expanded: false,
        peeking: false,
        forceVisible: false,
      }),
      "pill",
    );

    // Explicit `running-only`: hides when every agent is idle
    assert.equal(
      computeNotchVisibility({
        prefs: { ...DEFAULT_NOTCH_PREFS, idleBehavior: "running-only" },
        mainWindowFocused: false,
        hasRunningAgents: false,
        urgentCount: 0,
        expanded: false,
        peeking: false,
        forceVisible: false,
      }),
      "hidden",
    );

    assert.equal(
      computeNotchVisibility({
        prefs: { ...DEFAULT_NOTCH_PREFS, idleBehavior: "running-only" },
        mainWindowFocused: false,
        hasRunningAgents: true,
        urgentCount: 0,
        expanded: false,
        peeking: false,
        forceVisible: false,
      }),
      "pill",
    );

    assert.equal(
      computeNotchVisibility({
        prefs: { ...DEFAULT_NOTCH_PREFS, presenceMode: "urgent-only" },
        mainWindowFocused: false,
        hasRunningAgents: true,
        urgentCount: 0,
        expanded: false,
        peeking: false,
        forceVisible: false,
      }),
      "hidden",
    );

    assert.equal(
      computeNotchVisibility({
        prefs: { ...DEFAULT_NOTCH_PREFS, presenceMode: "urgent-only" },
        mainWindowFocused: false,
        hasRunningAgents: false,
        urgentCount: 1,
        expanded: false,
        peeking: true,
        forceVisible: false,
      }),
      "peek",
    );
  });

  it("computes centered top-edge flush bounds for notched and external displays", () => {
    const canvas = computeNotchCanvasBounds(NOTCHED_DISPLAY);
    const drawerMetrics = computeNotchShapeMetrics(NOTCHED_DISPLAY, "drawer", true);
    assert.equal(canvas.y, 0);
    assert.ok(canvas.width >= drawerMetrics.bodyWidth + drawerMetrics.earSize * 2 + NOTCH_SHADOW_PAD_X * 2);
    assert.ok(canvas.height >= drawerMetrics.height + NOTCH_SHADOW_PAD_BOTTOM);
    assert.equal(Math.round(canvas.x + canvas.width / 2), 756);

    const notchedPill = computeNotchShapeMetrics(NOTCHED_DISPLAY, "pill", true);
    assert.equal(notchedPill.screenRect.y, 0);
    assert.equal(notchedPill.height, 32);
    assert.equal(notchedPill.bandHeight, 32);
    assert.equal(notchedPill.cutoutWidth, 186 + NOTCH_CAMERA_CLEARANCE);
    assert.equal(Math.round(notchedPill.screenRect.x + notchedPill.screenRect.width / 2), 756);

    // M3 MacBook Air 1280×832 ("Larger Text"): exact 28pt height with zero chin overhang
    const mbaPill = computeNotchShapeMetrics(MBA_1280_DISPLAY, "pill", false);
    assert.equal(mbaPill.height, 28);
    assert.equal(mbaPill.bandHeight, 28);
    assert.equal(mbaPill.topOffset, 0);
    assert.ok(mbaPill.earSize <= mbaPill.height);
    assert.equal(mbaPill.cutoutWidth, 156 + NOTCH_CAMERA_CLEARANCE);
    assert.equal(mbaPill.bodyWidth, 156 + NOTCH_CAMERA_CLEARANCE + 76);

    const quietPill = computeNotchShapeMetrics(NOTCHED_DISPLAY, "pill", false);
    const activePill = computeNotchShapeMetrics(NOTCHED_DISPLAY, "pill", true);
    assert.ok(quietPill.bodyWidth < activePill.bodyWidth);
    assert.equal(quietPill.topOffset, 0);

    // External monitor is ALSO top-flush at y = displayBounds.y (never floating at y = 8)
    const extPill = computeNotchWindowBounds(EXTERNAL_DISPLAY, "pill");
    const extMetrics = computeNotchShapeMetrics(EXTERNAL_DISPLAY, "pill", true);
    assert.equal(extPill.y, 0);
    assert.equal(extMetrics.topOffset, 0);
    assert.equal(extMetrics.height, 25);
    assert.equal(extMetrics.bodyWidth, 208);
    assert.equal(Math.round(extPill.x + extPill.width / 2), 1512 + 1280);

    const drawer = computeNotchWindowBounds(NOTCHED_DISPLAY, "drawer");
    assert.equal(drawer.y, 0);
    assert.ok(drawer.width >= 600 && drawer.height >= 420);
  });

  it("guarantees drawer wings >= 236pt and unclipped shadow canvas across all MacBook resolutions", () => {
    const matrix: Array<{ label: string; width: number; height: number; notchWidth: number; notchHeight: number }> = [
      { label: "MBA 1280 Larger Text", width: 1280, height: 832, notchWidth: 156, notchHeight: 28 },
      { label: "MBA 1470 default", width: 1470, height: 956, notchWidth: 179, notchHeight: 32 },
      { label: "14 MBP 1512 default", width: 1512, height: 982, notchWidth: 186, notchHeight: 32 },
      { label: "16 MBP 1728 default", width: 1728, height: 1117, notchWidth: 200, notchHeight: 34 },
      { label: "14 MBP 1800 More Space", width: 1800, height: 1169, notchWidth: 221, notchHeight: 38 },
      { label: "16 MBP 2056 More Space", width: 2056, height: 1329, notchWidth: 238, notchHeight: 40 },
    ];

    for (const row of matrix) {
      const geom: NotchDisplayGeometry = {
        displayId: 1,
        hasNotch: true,
        notchWidth: row.notchWidth,
        notchHeight: row.notchHeight,
        notchCenterOffset: 0,
        menuBarHeight: row.notchHeight + 1,
        barHeight: row.notchHeight,
        source: "native",
        displayBounds: { x: 0, y: 0, width: row.width, height: row.height },
        scaleFactor: 2,
      };
      const drawer = computeNotchShapeMetrics(geom, "drawer", true);
      const canvas = computeNotchCanvasBounds(geom);
      assert.ok(
        drawer.wingWidth >= NOTCH_WING_MIN_WIDTH,
        `${row.label}: expected wingWidth >= ${NOTCH_WING_MIN_WIDTH}, got ${drawer.wingWidth}`,
      );
      assert.ok(
        canvas.width >= drawer.bodyWidth + drawer.earSize * 2 + NOTCH_SHADOW_PAD_X * 2,
        `${row.label}: canvas width clips horizontal shadow`,
      );
      assert.ok(
        canvas.height >= drawer.height + NOTCH_SHADOW_PAD_BOTTOM,
        `${row.label}: canvas height clips bottom shadow`,
      );
    }

    // Negative monitor coordinates and very short displays never clamp to >= 0 or exceed screen height
    const negShort: NotchDisplayGeometry = {
      displayId: 9,
      hasNotch: false,
      notchWidth: 0,
      notchHeight: 0,
      notchCenterOffset: 0,
      menuBarHeight: 24,
      barHeight: 24,
      source: "native",
      displayBounds: { x: -1920, y: -420, width: 1920, height: 420 },
      scaleFactor: 1,
    };
    const negCanvas = computeNotchCanvasBounds(negShort);
    assert.equal(negCanvas.y, -420);
    assert.ok(negCanvas.x < 0);
    assert.ok(negCanvas.height <= 420);

    // Narrow display with an off-center notch: canvas clamps to edge and canvasOffsetX keeps renderer aligned with screenRect.
    const narrowOffset: NotchDisplayGeometry = {
      displayId: 11,
      hasNotch: true,
      notchWidth: 160,
      notchHeight: 28,
      notchCenterOffset: 120,
      menuBarHeight: 29,
      barHeight: 28,
      source: "native",
      displayBounds: { x: 0, y: 0, width: 700, height: 600 },
      scaleFactor: 2,
    };
    const narrowCanvas = computeNotchCanvasBounds(narrowOffset);
    const narrowPill = computeNotchShapeMetrics(narrowOffset, "pill", true);
    const drawnCenterX = narrowCanvas.x + narrowCanvas.width / 2 + narrowPill.canvasOffsetX;
    const hitCenterX = narrowPill.screenRect.x + narrowPill.screenRect.width / 2;
    assert.ok(Math.abs(drawnCenterX - hitCenterX) <= 1);
  });

  it("summarizes tool approvals cleanly and strips ANSI + masks secrets", () => {
    const bash = summarizeApprovalHeadline("Bash", {
      command: "export OPENAI_API_KEY=sk-1234567890abcdef1234567890abcdef && pnpm test",
      description: "Run test suite",
    });
    assert.ok(!bash.headline.includes("sk-1234567890abcdef1234567890abcdef"));
    assert.equal(bash.preview, "Run test suite");

    const cleaned = stripAnsiLines([
      "\u001b[32m✓ Ready\u001b[0m",
      "   ",
      "\u001b[1;33mApprove action? [y/N]\u001b[0m",
    ]);
    assert.deepEqual(cleaned, ["✓ Ready", "Approve action? [y/N]"]);
  });
});

describe("NotchFocusController", () => {
  it("debounces blur and hides immediately on focus", async () => {
    const transitions: string[] = [];
    const ctrl = new NotchFocusController({
      blurDebounceMs: 25,
      peekDurationMs: 60,
      onSurfaceChange: (next) => transitions.push(next),
    });

    ctrl.setActivity(true, 0, false);
    assert.equal(ctrl.getSurface(), "hidden");

    ctrl.setMainWindowFocused(false);
    // Still hidden before blur debounce fires
    assert.equal(ctrl.getSurface(), "hidden");

    await new Promise((r) => setTimeout(r, 45));
    assert.equal(ctrl.getSurface(), "pill");

    // Urgent ask triggers peek while away
    ctrl.setActivity(true, 1, true);
    assert.equal(ctrl.getSurface(), "peek");

    // Returning to Feynest hides IMMEDIATELY (0ms)
    ctrl.setMainWindowFocused(true);
    assert.equal(ctrl.getSurface(), "hidden");
    assert.deepEqual(transitions, ["pill", "peek", "hidden"]);

    ctrl.dispose();
  });
});

describe("NotchAggregator universal bridge", () => {
  it("normalizes built-in chat, Generic ACP, Custom CLI, BrowserAsk, and TaskAsk uniformly", () => {
    const answeredApprovals: Array<unknown> = [];
    const ptyWrites: Array<{ id: number; data: string }> = [];
    const browserAnswers: Array<{ id: string; answer: string }> = [];

    const mockChatEngine = {
      listSessions: () => [
        {
          terminalId: "term-claude",
          agent: "claude",
          cwd: "/repo/tacit",
          running: true,
          turnRunning: true,
          approvals: [{ requestId: "req-1", toolName: "Bash", input: { command: "pnpm test" } }],
          questions: [],
          limit: {
            status: "ok",
            windows: [{ kind: "session", label: "5h", usedPercent: 42 }],
          },
          failure: null,
        },
        {
          terminalId: "term-acp",
          agent: "custom",
          customAgentId: "goose-acp",
          cwd: "/repo/tacit",
          running: true,
          turnRunning: false,
          approvals: [],
          questions: [
            {
              requestId: "q-1",
              questions: [
                {
                  id: "framework",
                  header: "Framework",
                  question: "Which test runner?",
                  options: [{ label: "Vitest" }, { label: "Node test" }],
                  multiSelect: false,
                  allowOther: true,
                  secret: false,
                },
              ],
            },
          ],
          limit: null,
          failure: null,
        },
      ],
      transcriptOf: (id: string) =>
        id === "term-claude"
          ? {
              running: true,
              messages: [
                { role: "user", id: "u1", text: "Run tests", at: "2026-12-12T00:00:00Z" },
                {
                  role: "assistant",
                  id: "a1",
                  done: false,
                  parts: [{ type: "text", key: "t1", text: "Running pnpm test now.", done: true }],
                },
              ],
            }
          : null,
      agentOf: (id: string) => (id === "term-claude" ? "claude" : "custom"),
      isRunning: (id: string) => id === "term-claude" || id === "term-acp",
      answer: (tid: string, reqId: string, decision: string) => {
        answeredApprovals.push({ tid, reqId, decision });
        return { ok: true as const, outcome: "answered" as const };
      },
      answerQuestion: () => ({ ok: true as const, outcome: "answered" as const }),
      send: () => true,
    };

    const mockTelemetry = {
      listTerminalSnapshots: () => [
        {
          terminal_id: "term-aider",
          pty_alive: true,
          provider: "custom",
          worktree_path: "/repo/tacit",
          turn_state: "awaiting_input",
          derived_status: "idle",
          active_tool_calls: 0,
          updated_at: "2026-12-12T00:00:00Z",
        },
      ],
      getTerminalSnapshot: (id: string) =>
        id === "term-aider"
          ? {
              terminal_id: "term-aider",
              pty_alive: true,
              provider: "custom",
              worktree_path: "/repo/tacit",
              turn_state: "awaiting_input",
              derived_status: "idle",
              active_tool_calls: 0,
              updated_at: "2026-12-12T00:00:00Z",
            }
          : null,
    };

    const mockPty = {
      findByTerminal: (id: string) => (id === "term-aider" ? 77 : undefined),
      getOutput: () => ["Add file src/foo.ts to chat? (Y/n)"],
      write: (id: number, data: string) => ptyWrites.push({ id, data }),
    };

    const mockTaskStore = {
      all: () => [
        {
          id: "task-1",
          n: 103,
          workdesk: "canvas-1",
          title: "Notch Island",
          requests: [
            {
              id: "treq-1",
              kind: "decide",
              text: "Keep bar visible when idle?",
              options: [{ label: "Yes" }, { label: "No" }],
            },
          ],
        },
      ],
    };

    const mockCustomAgents = {
      get: (id: string) =>
        id === "goose-acp"
          ? { id: "goose-acp", name: "Goose ACP" }
          : id === "aider-cli"
            ? { id: "aider-cli", name: "Aider CLI" }
            : null,
    };

    const aggregator = new NotchAggregator({
      activityOf: (id) =>
        id === "term-aider"
          ? { terminalId: id, workdeskId: "canvas-1", life: "live", turn: { state: "waiting_human", seq: 1, startedAt: Date.now(), endedAt: null }, work: { state: "none" }, confidence: "full" }
          : id === "term-claude"
            ? { terminalId: id, workdeskId: "canvas-1", life: "live", turn: { state: "active", seq: 1, startedAt: Date.now(), endedAt: null }, work: { state: "none" }, confidence: "full" }
            : id === "term-acp"
              ? { terminalId: id, workdeskId: "canvas-1", life: "live", turn: { state: "waiting_human", seq: 1, startedAt: Date.now(), endedAt: null }, work: { state: "none" }, confidence: "full" }
              : null,
      chatEngine: mockChatEngine as never,
      telemetryService: mockTelemetry as never,
      ptyManager: mockPty as never,
      taskStore: mockTaskStore as never,
      taskRunner: { answer: () => {} } as never,
      customAgentStore: mockCustomAgents as never,
      harnessProfileStore: { getProfile: () => null } as never,
      getBrowserAsks: () => [
        {
          id: "ask-1",
          cardId: "browser-1",
          actor: "terminal:term-claude",
          level: "big",
          kind: "submit",
          what: 'Click "Submit"',
          url: "https://example.com/checkout",
          at: Date.now(),
          answers: ["once", "site", "deny"],
        } as never,
      ],
      answerBrowserAsk: (id, answer) => {
        browserAnswers.push({ id, answer });
        return true;
      },
      listSavedTerminals: () => [
        { id: "term-claude", customTitle: "Claude Lead", type: "claude" },
        { id: "term-acp", customAgentId: "goose-acp", type: "custom" },
        { id: "term-aider", customAgentId: "aider-cli", type: "custom" },
      ],
      getActiveWorkdesk: () => ({ id: "canvas-1", name: "Feynest Dev" }),
      getManagerTerminalId: () => "term-claude",
      jumpToTarget: () => {},
    });

    const { snapshot, hasNewUrgent } = aggregator.buildSnapshot({
      surface: "drawer",
      geometry: NOTCHED_DISPLAY,
      prefs: DEFAULT_NOTCH_PREFS,
      activeTab: "inbox",
      miniChatTerminalId: null,
    });

    assert.equal(hasNewUrgent, true);
    assert.equal(snapshot.agents.length, 3);
    assert.equal(snapshot.agents.find((a) => a.terminalId === "term-acp")?.harnessLabel, "Goose ACP");
    assert.equal(snapshot.agents.find((a) => a.terminalId === "term-aider")?.harnessLabel, "Aider CLI");
    assert.equal(snapshot.pending.length, 5);
    assert.deepEqual(
      snapshot.pending.map((p) => p.kind).sort(),
      ["browser_ask", "chat_approval", "chat_question", "task_ask", "terminal_prompt"],
    );
    assert.equal(snapshot.usage.length, 1);
    assert.equal(snapshot.usage[0].windows[0].usedPercent, 42);

    // Second build with same pending items does not re-trigger auto-peek
    const second = aggregator.buildSnapshot({
      surface: "pill",
      geometry: NOTCHED_DISPLAY,
      prefs: DEFAULT_NOTCH_PREFS,
      activeTab: "agents",
      miniChatTerminalId: null,
    });
    assert.equal(second.hasNewUrgent, false);

    // Actions route uniformly
    assert.deepEqual(aggregator.resolveChatApproval("term-claude", "req-1", "allow_once"), { ok: true, outcome: "answered" });
    assert.equal(answeredApprovals.length, 1);

    assert.equal(aggregator.sendReply("term-aider", "y"), true);
    assert.deepEqual(ptyWrites, [{ id: 77, data: "y\r" }]);

    assert.equal(aggregator.answerBrowserAsk("ask-1", "once"), true);
    assert.deepEqual(browserAnswers, [{ id: "ask-1", answer: "once" }]);

    // Mini-chat works for both chat-mode and Custom CLI terminal-mode
    const chatThread = aggregator.getMiniChat("term-claude");
    assert.equal(chatThread?.mode, "chat");
    assert.equal(chatThread?.messages.length, 2);

    const cliThread = aggregator.getMiniChat("term-aider");
    assert.equal(cliThread?.mode, "terminal");
    assert.deepEqual(cliThread?.tailLines, ["Add file src/foo.ts to chat? (Y/n)"]);
  });

  it("does not mark restored/starting idle terminals as running", () => {
    const aggregator = new NotchAggregator({
      activityOf: (id) =>
        id === "term-idle-starting"
          ? { terminalId: id, workdeskId: "wd-1", life: "live", turn: { state: "unknown", seq: 0, startedAt: null, endedAt: null }, work: { state: "none" }, confidence: "full" }
          : id === "term-active-turn"
            ? { terminalId: id, workdeskId: "wd-1", life: "live", turn: { state: "active", seq: 1, startedAt: Date.now(), endedAt: null }, work: { state: "none" }, confidence: "full" }
            : null,
      chatEngine: { listSessions: () => [], transcriptOf: () => null, agentOf: () => null, isRunning: () => false } as any,
      telemetryService: {
        listTerminalSnapshots: () => [
          {
            terminal_id: "term-idle-starting",
            pty_alive: true,
            provider: "claude",
            worktree_path: "/repo/tacit",
            turn_state: "unknown",
            task_status: "unknown",
            derived_status: "starting",
            active_tool_calls: 0,
          },
          {
            terminal_id: "term-active-turn",
            pty_alive: true,
            provider: "codex",
            worktree_path: "/repo/tacit",
            turn_state: "in_turn",
            task_status: "running",
            derived_status: "progressing",
            active_tool_calls: 1,
          },
        ],
        getTerminalSnapshot: () => null,
      } as any,
      ptyManager: { findByTerminal: () => undefined, getOutput: () => [] } as any,
      taskStore: { all: () => [] } as any,
      customAgentStore: { get: () => undefined } as any,
      harnessProfileStore: { getProfile: () => undefined } as any,
      listSavedTerminals: () => [],
      getManagerTerminalId: () => null,
      getActiveWorkdesk: () => ({ id: "wd-1", name: "Tacit" }),
      getBrowserAsks: () => [],
      answerBrowserAsk: () => false,
      jumpToTarget: () => {},
    });

    const { snapshot } = aggregator.buildSnapshot({
      surface: "drawer",
      geometry: NOTCHED_DISPLAY,
      prefs: DEFAULT_NOTCH_PREFS,
      activeTab: "agents",
      miniChatTerminalId: null,
    });

    const idleTerm = snapshot.agents.find((a) => a.terminalId === "term-idle-starting");
    const activeTerm = snapshot.agents.find((a) => a.terminalId === "term-active-turn");
    assert.equal(idleTerm?.status, "idle");
    assert.equal(idleTerm?.statusLine, "Ready");
    assert.equal(activeTerm?.status, "running");
  });

  it("filters Notch Inbox task asks to active-workdesk unanswered decide/approve and awaits async answers", async () => {
    let answeredCalls = 0;
    let shouldReject = false;
    const tasks = [
      {
        id: "t-other-desk",
        n: 14,
        workdesk: "other-workdesk",
        title: "say hi to opencode",
        requests: [{ id: "r-other", kind: "decide", text: "Other workdesk question" }],
      },
      {
        id: "t-stuck",
        n: 5,
        workdesk: "wd-1",
        title: "Fresh Claude task count check",
        requests: [
          { id: "r-stuck", kind: "stuck", text: "Out of usage" },
          { id: "r-check", kind: "check", text: "Ready to review" },
          { id: "r-allow", kind: "allow", text: "Permission mirror" },
          { id: "r-answered", kind: "decide", text: "Already answered", answer: { text: "Yes", at: "2026-12-13T00:00:00Z" } },
        ],
      },
      {
        id: "t-closed",
        n: 6,
        workdesk: "wd-1",
        title: "Closed task",
        closed: { state: "done", at: "2026-12-13T00:00:00Z", by: "user" },
        requests: [{ id: "r-closed", kind: "decide", text: "Should not appear" }],
      },
      {
        id: "t-open",
        n: 105,
        workdesk: "wd-1",
        title: "Multi-account switcher",
        requests: [
          { id: "r-live", kind: "decide", text: "Ship Phase 2?", why: "Blocks local commit" },
          { id: "r-approve", kind: "approve", text: "Delete isolated folder?" },
        ],
      },
    ];

    const aggregator = new NotchAggregator({
      chatEngine: { listSessions: () => [], transcriptOf: () => null, agentOf: () => null, isRunning: () => false } as any,
      telemetryService: { listTerminalSnapshots: () => [], getTerminalSnapshot: () => null } as any,
      ptyManager: { findByTerminal: () => undefined, getOutput: () => [] } as any,
      taskStore: {
        all: () => tasks,
        list: (wd: string) => tasks.filter((t) => t.workdesk === wd),
      } as any,
      taskRunner: {
        answer: async () => {
          answeredCalls += 1;
          if (shouldReject) throw new Error("That isn't a question");
        },
      } as any,
      customAgentStore: { get: () => undefined } as any,
      harnessProfileStore: { getProfile: () => undefined } as any,
      listSavedTerminals: () => [],
      getManagerTerminalId: () => null,
      getActiveWorkdesk: () => ({ id: "wd-1", name: "Tacit" }),
      getBrowserAsks: () => [],
      answerBrowserAsk: () => false,
      jumpToTarget: () => {},
    });

    const { snapshot } = aggregator.buildSnapshot({
      surface: "drawer",
      geometry: NOTCHED_DISPLAY,
      prefs: DEFAULT_NOTCH_PREFS,
      activeTab: "inbox",
      miniChatTerminalId: null,
    });

    assert.equal(snapshot.pending.length, 2);
    const ids = snapshot.pending.map((p) => (p.kind === "task_ask" ? p.requestId : ""));
    assert.deepEqual(ids, ["r-live", "r-approve"]);
    assert.equal(snapshot.pending[0].kind === "task_ask" ? snapshot.pending[0].why : undefined, "Blocks local commit");

    assert.deepEqual(await aggregator.answerTaskAsk("wd-1", "t-open", "r-live", "Yes"), { ok: true });
    assert.equal(answeredCalls, 1);

    shouldReject = true;
    assert.deepEqual(await aggregator.answerTaskAsk("wd-1", "t-stuck", "r-stuck", "Retry"), {
      ok: false,
      error: "That isn't a question",
    });
    assert.equal(answeredCalls, 2);
  });
});

describe("Native NSScreen probe & multi-display geometry", () => {
  it("parses valid NSScreen probe output and rejects malformed/out-of-range fields", () => {
    const stdout = JSON.stringify([
      {
        id: 1,
        fx: 0,
        fw: 1280,
        fh: 832,
        scale: 2,
        safeTop: 28,
        auxL: { x: 0, w: 562, h: 28 },
        auxR: { x: 718, w: 562, h: 28 },
        barThickness: 24,
      },
      {
        id: 2,
        fx: -2560,
        fw: 2560,
        fh: 1440,
        scale: 1,
        safeTop: 0,
        auxL: null,
        auxR: null,
        barThickness: 24,
      },
      // Malformed / out-of-range records must be ignored safely
      { id: -5, fx: 0, fw: 1280, fh: 832, scale: 2, safeTop: 28 },
      { id: 3, fx: 0, fw: 1280, fh: 832, scale: 2, safeTop: 999 },
      {
        id: 4,
        fx: 0,
        fw: 1280,
        fh: 832,
        scale: 2,
        safeTop: 28,
        auxL: { x: 0, w: 100, h: 28 },
        auxR: { x: 900, w: 100, h: 28 }, // 800pt gap > 400pt max -> treated as no notch
        barThickness: 24,
      },
    ]);

    const parsed = parseNativeScreenProbeOutput(stdout);
    assert.equal(parsed.size, 3);

    const mba = parsed.get(1);
    assert.ok(mba);
    assert.equal(mba.hasNotch, true);
    assert.equal(mba.notchWidth, 156);
    assert.equal(mba.notchHeight, 28);
    assert.equal(mba.notchCenterOffset, 0);

    const ext = parsed.get(2);
    assert.ok(ext);
    assert.equal(ext.hasNotch, false);
    assert.equal(ext.notchWidth, 0);

    const bogusGap = parsed.get(4);
    assert.ok(bogusGap);
    assert.equal(bogusGap.hasNotch, false);

    assert.equal(parseNativeScreenProbeOutput("not-json").size, 0);
    assert.equal(parseNativeScreenProbeOutput("").size, 0);
  });

  it("detects MBA 1280x832 (topInset=29) via heuristic and auto-hide (topInset=0) via native probe", () => {
    const mbaDisplay: DisplayLike = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1280, height: 832 },
      workArea: { x: 0, y: 29, width: 1280, height: 803 },
      scaleFactor: 2,
      internal: true,
    };

    const heuristic = detectDisplayNotchGeometry(mbaDisplay, { platform: "darwin" });
    assert.equal(heuristic.source, "heuristic");
    assert.equal(heuristic.hasNotch, true);
    assert.equal(heuristic.notchWidth, 156);
    assert.equal(heuristic.notchHeight, 28);
    assert.equal(heuristic.barHeight, 28);

    // Auto-hidden menu bar (workArea.y === bounds.y -> topInset = 0) still finds the notch natively
    const autoHideMba: DisplayLike = {
      ...mbaDisplay,
      workArea: { x: 0, y: 0, width: 1280, height: 832 },
    };
    const nativeParsed = parseNativeScreenProbeOutput(
      JSON.stringify([
        {
          id: 1,
          fx: 0,
          fw: 1280,
          fh: 832,
          scale: 2,
          safeTop: 28,
          auxL: { x: 0, w: 562, h: 28 },
          auxR: { x: 718, w: 562, h: 28 },
          barThickness: 24,
        },
      ]),
    );
    const nativeGeom = detectDisplayNotchGeometry(autoHideMba, {
      platform: "darwin",
      nativeMetrics: nativeParsed.get(1),
    });
    assert.equal(nativeGeom.source, "native");
    assert.equal(nativeGeom.hasNotch, true);
    assert.equal(nativeGeom.notchWidth, 156);
    assert.equal(nativeGeom.notchHeight, 28);
    assert.equal(nativeGeom.menuBarHeight, 0);
    assert.equal(nativeGeom.barHeight, 28);

    // External display has no notch and uses menuBarHeight as barHeight
    const extDisplay: DisplayLike = {
      id: 2,
      bounds: { x: -2560, y: 0, width: 2560, height: 1440 },
      workArea: { x: -2560, y: 25, width: 2560, height: 1415 },
      scaleFactor: 1,
      internal: false,
    };
    const extGeom = detectDisplayNotchGeometry(extDisplay, { platform: "darwin" });
    assert.equal(extGeom.hasNotch, false);
    assert.equal(extGeom.barHeight, 25);
  });

  it("selects target display across auto, builtin, primary, cursor, clamshell, and negative-x layouts", () => {
    const builtinNotched: DisplayLike = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1280, height: 832 },
      workArea: { x: 0, y: 29, width: 1280, height: 803 },
      scaleFactor: 2,
      internal: true,
    };
    const externalPrimary: DisplayLike = {
      id: 2,
      bounds: { x: -2560, y: 0, width: 2560, height: 1440 },
      workArea: { x: -2560, y: 25, width: 2560, height: 1415 },
      scaleFactor: 1,
      internal: false,
    };

    // Lid open + external monitor set as macOS primary display
    const dual = [builtinNotched, externalPrimary];
    assert.equal(selectTargetDisplay(dual, externalPrimary, "auto", { platform: "darwin" }).id, 1);
    assert.equal(selectTargetDisplay(dual, externalPrimary, "builtin", { platform: "darwin" }).id, 1);
    assert.equal(selectTargetDisplay(dual, externalPrimary, "primary", { platform: "darwin" }).id, 2);
    assert.equal(
      selectTargetDisplay(dual, externalPrimary, "cursor", { platform: "darwin", cursorDisplayId: 2 }).id,
      2,
    );
    assert.equal(
      selectTargetDisplay(dual, externalPrimary, "cursor", { platform: "darwin", cursorDisplayId: 1 }).id,
      1,
    );

    // Clamshell mode (only external monitor present)
    assert.equal(selectTargetDisplay([externalPrimary], externalPrimary, "auto", { platform: "darwin" }).id, 2);
    assert.equal(selectTargetDisplay([externalPrimary], externalPrimary, "builtin", { platform: "darwin" }).id, 2);

    // Stable topology key regardless of display order
    assert.equal(
      buildDisplayTopologyKey([externalPrimary, builtinNotched]),
      buildDisplayTopologyKey([builtinNotched, externalPrimary]),
    );

    // Dev fake geometry parser
    const fake = parseFakeNotchGeometry(
      JSON.stringify({
        hasNotch: true,
        notchWidth: 238,
        notchHeight: 40,
        displayBounds: { x: 0, y: 0, width: 2056, height: 1329 },
      }),
    );
    assert.ok(fake);
    assert.equal(fake.notchWidth, 238);
    assert.equal(fake.barHeight, 40);
    assert.equal(parseFakeNotchGeometry("{"), null);
  });
});
