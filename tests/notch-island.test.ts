import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeNotchCanvasBounds,
  computeNotchShapeMetrics,
  computeNotchVisibility,
  computeNotchWindowBounds,
  DEFAULT_NOTCH_PREFS,
  sanitizeNotchPrefs,
  stripAnsiLines,
  summarizeApprovalHeadline,
  type NotchDisplayGeometry,
} from "../shared/notch-island";
import { NotchFocusController } from "../electron/notch-island/focus-controller";
import { NotchAggregator } from "../electron/notch-island/notch-aggregator";

const NOTCHED_DISPLAY: NotchDisplayGeometry = {
  hasNotch: true,
  notchWidth: 186,
  notchHeight: 37,
  displayBounds: { x: 0, y: 0, width: 1512, height: 982 },
  scaleFactor: 2,
};

const EXTERNAL_DISPLAY: NotchDisplayGeometry = {
  hasNotch: false,
  notchWidth: 0,
  notchHeight: 34,
  displayBounds: { x: 1512, y: 0, width: 2560, height: 1440 },
  scaleFactor: 2,
};

describe("shared/notch-island pure helpers", () => {
  it("sanitizes preferences safely with sensible defaults", () => {
    assert.deepEqual(sanitizeNotchPrefs(null), DEFAULT_NOTCH_PREFS);
    assert.deepEqual(
      sanitizeNotchPrefs({ enabled: false, presenceMode: "bogus", idleBehavior: "always-bar", urgentPeek: false }),
      {
        enabled: false,
        presenceMode: "auto-silent",
        idleBehavior: "always-bar",
        urgentPeek: false,
      },
    );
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

  it("computes centered top-edge bounds for notched and external displays", () => {
    const canvas = computeNotchCanvasBounds(NOTCHED_DISPLAY);
    assert.equal(canvas.y, 0);
    assert.equal(canvas.width, 748);
    assert.equal(Math.round(canvas.x + canvas.width / 2), 756);

    const notchedPill = computeNotchWindowBounds(NOTCHED_DISPLAY, "pill");
    assert.equal(notchedPill.y, 0);
    assert.equal(notchedPill.height, 37);
    assert.equal(Math.round(notchedPill.x + notchedPill.width / 2), 756);

    const quietPill = computeNotchShapeMetrics(NOTCHED_DISPLAY, "pill", false);
    const activePill = computeNotchShapeMetrics(NOTCHED_DISPLAY, "pill", true);
    assert.ok(quietPill.bodyWidth < activePill.bodyWidth);
    assert.equal(quietPill.topOffset, 0);

    const extPill = computeNotchWindowBounds(EXTERNAL_DISPLAY, "pill");
    assert.equal(extPill.y, 8);
    assert.equal(extPill.width, 220);
    assert.equal(Math.round(extPill.x + extPill.width / 2), 1512 + 1280);

    const drawer = computeNotchWindowBounds(NOTCHED_DISPLAY, "drawer");
    assert.equal(drawer.y, 0);
    assert.ok(drawer.width >= 600 && drawer.height >= 420);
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
      },
      answerQuestion: () => {},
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
    assert.equal(aggregator.resolveChatApproval("term-claude", "req-1", "allow_once"), true);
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
});
