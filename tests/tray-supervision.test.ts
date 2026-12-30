import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import type { PublishedActivity } from "../shared/agent-activity";
import type { BugReport } from "../shared/bug-report";
import type { ChatJob } from "../shared/chat-jobs";
import type { OpenAsk } from "../shared/chat-transcript";
import type { Task } from "../shared/task";
import type { HeldWakeEntry, RecentWakeOutcome, SubscriberWakeVisibility } from "../shared/wake-visibility";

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
(w.HTMLElement.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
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
  "sessionStorage",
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
] as const) {
  const value = key === "window" ? w : (w as unknown as Record<string, unknown>)[key];
  if (value !== undefined) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const chatCalls: unknown[][] = [];
const wakesApi = {
  snapshot: async () => ({ updatedAt: 1, bySubscriber: {} }),
  onChanged: () => () => {},
  deliverNow: async () => ({ ok: true, delivered: 1, remaining: 0 }),
  dismiss: async () => {},
  promoteToTask: async () => ({ ok: true, taskId: "t-new" }),
  stats: async () => ({}),
};
const chatApi = {
  queue: async (...args: unknown[]) => {
    chatCalls.push(["queue", ...args]);
    return true;
  },
  sendQueued: async (...args: unknown[]) => {
    chatCalls.push(["sendQueued", ...args]);
    return true;
  },
  editQueued: async (...args: unknown[]) => {
    chatCalls.push(["editQueued", ...args]);
    return true;
  },
  removeQueued: async (...args: unknown[]) => {
    chatCalls.push(["removeQueued", ...args]);
    return true;
  },
  openAsks: async () => [],
  onEvent: () => () => {},
};
(w as unknown as { feynest: unknown }).feynest = {
  app: { setQuitOnLastWindowClosed() {} },
  wakes: wakesApi,
  chat: chatApi,
};

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const {
  ASK_CLICK_GUARD_MS,
  clickGuardRemainingMs,
  dockAsks,
  isAskClickGuarded,
  mergeReportAsks,
  nextClickGuard,
} = await import("../src/toolbar/chat/dockModel.ts");
const { buildChatWork } = await import("../src/toolbar/chat/chatWorkModel.ts");
const { buildJobBar } = await import("../src/toolbar/chat/jobBarModel.ts");
const { buildTray } = await import("../src/toolbar/chat/taskTrayModel.ts");
const {
  cleanWorkerOutcome,
  computeTraySignals,
  formatSignalAge,
  groupFinishedResults,
} = await import("../src/toolbar/chat/traySignals.ts");
const { NeedsYou, OPEN_BUG_REPORT_EVENT } = await import("../src/toolbar/chat/NeedsYou.tsx");
const { Activity } = await import("../src/toolbar/chat/Activity.tsx");
const { QueuedStrip, useQueuedUndoStore } = await import("../src/toolbar/chat/QueuedStrip.tsx");
const { WorkerResultsInline } = await import("../src/toolbar/chat/WorkerResultsInline.tsx");
const { useManagerChatStore } = await import("../src/stores/managerChatStore.ts");
const { useWakeVisibilityStore } = await import("../src/stores/wakeVisibilityStore.ts");
const { en } = await import("../src/i18n/en.ts");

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

const NOW = 1_800_000_000_000;
const SEC = 1_000;
const MIN = 60_000;

const emptyWakes: SubscriberWakeVisibility = {
  subscriberId: "mgr",
  pausedAfterStop: false,
  held: [],
  recent: [],
};

const emptyWork = () =>
  buildChatWork({
    chat: "mgr",
    terminals: [],
    activity: () => undefined,
    openAsk: () => false,
    records: [],
    wakes: emptyWakes,
    hidden: {},
    onTasks: new Set(),
    dismissed: new Set(),
    now: NOW,
  });

const emptyJobs = () => buildJobBar({ jobs: [], now: NOW });
const emptyTray = () => ({ rows: [], shown: new Set<string>() });

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: overrides.id ?? "t-42",
    n: overrides.n ?? 42,
    workdesk: "desk-1",
    title: overrides.title ?? "Ship Pro checkout",
    body: "",
    kind: "build",
    priority: "normal",
    folder: "/repo",
    doneWhen: [],
    leaveAlone: "",
    startFrom: [],
    allowed: "",
    check: "reason",
    parts: overrides.parts ?? [],
    wait: "next",
    closed: null,
    seen: true,
    tries: overrides.tries ?? [],
    requests: overrides.requests ?? [],
    decisions: [],
    report: null,
    messages: [],
    files: [],
    suggestion: null,
    landed: null,
    madeFrom: overrides.madeFrom,
    ledTo: [],
    created: new Date(NOW - 10 * MIN).toISOString(),
    updated: new Date(NOW - 2 * MIN).toISOString(),
    rev: 1,
  };
}

function makeApprovalAsk(terminalId: string, requestId: string, atMs: number): OpenAsk {
  return {
    key: `${terminalId}:1:${requestId}`,
    at: new Date(atMs).toISOString(),
    terminalId,
    requestId,
    blocking: true,
    kind: "approval",
    approval: {
      requestId,
      toolName: "Bash",
      input: { command: "wrangler d1 migrations apply --remote" },
    },
  };
}

function makeBugReport(overrides: Partial<BugReport> = {}): BugReport {
  return {
    id: overrides.id ?? "br_42",
    rev: overrides.rev ?? 1,
    state: overrides.state ?? "draft",
    origin: overrides.origin ?? { by: "agent", terminalId: "w1", agentName: "Claude" },
    title: overrides.title ?? "Copy link clips on narrow chat pane",
    body: overrides.body ?? "When the chat pane is 320px wide, Copy link clips at the right edge.",
    area: overrides.area ?? "chat",
    diagnostics: overrides.diagnostics ?? { include: true, facts: [] },
    credit: overrides.credit ?? { mode: "none" },
    asset: overrides.asset,
    createdAt: overrides.createdAt ?? NOW - 30 * SEC,
    updatedAt: overrides.updatedAt ?? NOW - 20 * SEC,
  };
}

// ── 1. All 6 Supervision Cases ──────────────────────────────────────────────

describe("Track A2 · All 6 Supervision Cases (traySignals)", () => {
  it("Case 1: Idle returns hidden=true, dotTone='none', and why=null", () => {
    const summary = computeTraySignals({
      asks: [],
      work: emptyWork(),
      jobs: emptyJobs(),
      tray: emptyTray(),
      queuedCount: 0,
      now: NOW,
    });
    assert.equal(summary.supervisionCase, "idle");
    assert.equal(summary.hidden, true);
    assert.equal(summary.dotTone, "none");
    assert.equal(summary.askPresentation, "none");
    assert.deepEqual(summary.activeWorkerTypes, []);
    assert.equal(summary.why, null);
  });

  it("Case 2: Multiple agents working uses neutral dot (NOT green) and deduplicated real provider icons", () => {
    const terminals = [
      { id: "w1", name: "Claude · Settings", type: "claude", parentTerminalId: "mgr", origin: "agent" },
      { id: "w2", name: "Codex · Migration", type: "codex", parentTerminalId: "mgr", origin: "agent" },
      { id: "w3", name: "Antigravity · Bug UI", type: "antigravity", parentTerminalId: "mgr", origin: "agent" },
      { id: "w4", name: "Claude · Docs", type: "claude", parentTerminalId: "mgr", origin: "agent" },
    ];
    const active = (id: string, startedAgoMs: number): PublishedActivity =>
      ({
        terminalId: id,
        workdeskId: "desk-1",
        life: "live",
        work: { state: "none" },
        confidence: "full",
        turn: { state: "active", outcome: null, seq: 1, startedAt: NOW - startedAgoMs, endedAt: null },
      }) as PublishedActivity;
    const byId = new Map([
      ["w1", active("w1", 2 * MIN)],
      ["w2", active("w2", MIN)],
      ["w3", active("w3", 48 * SEC)],
      ["w4", active("w4", 20 * SEC)],
    ]);
    const work = buildChatWork({
      chat: "mgr",
      terminals,
      activity: (id) => byId.get(id),
      openAsk: () => false,
      records: [],
      wakes: emptyWakes,
      hidden: {},
      onTasks: new Set(),
      dismissed: new Set(),
      now: NOW,
    });

    const summary = computeTraySignals({
      asks: [],
      work,
      jobs: emptyJobs(),
      tray: emptyTray(),
      queuedCount: 0,
      now: NOW,
    });

    assert.equal(summary.supervisionCase, "agents");
    assert.equal(summary.hidden, false);
    assert.equal(summary.dotTone, "neutral");
    assert.equal(summary.counts.workingAgents, 4);
    assert.deepEqual(summary.activeWorkerTypes, ["claude", "codex", "antigravity"]);
    assert.equal(summary.why?.winner.kind, "working_agent");
    assert.equal(summary.why?.winner.age, "2m");
  });

  it("Case 3: Background monitors & long-running shells classify cleanly with waiting/shell/monitor counts", () => {
    const jobList: ChatJob[] = [
      {
        id: "mon-1",
        kind: "monitor",
        name: "CI deploy watcher",
        state: "running",
        awaited: true,
        canStop: true,
        startedAt: new Date(NOW - 3 * MIN).toISOString(),
      },
      {
        id: "sh-1",
        kind: "shell",
        name: "pnpm dev",
        state: "running",
        awaited: false,
        canStop: true,
        startedAt: new Date(NOW - 14 * MIN).toISOString(),
      },
      {
        id: "sh-2",
        kind: "shell",
        name: "pnpm test --watch",
        state: "running",
        awaited: false,
        canStop: true,
        startedAt: new Date(NOW - 6 * MIN).toISOString(),
      },
    ];
    const jobs = buildJobBar({ jobs: jobList, now: NOW });
    const summary = computeTraySignals({
      asks: [],
      work: emptyWork(),
      jobs,
      tray: emptyTray(),
      queuedCount: 0,
      now: NOW,
    });

    assert.equal(summary.supervisionCase, "monitors_shells");
    assert.equal(summary.dotTone, "neutral");
    assert.equal(summary.counts.waitingJobs, 1);
    assert.equal(summary.counts.monitors, 1);
    assert.equal(summary.counts.shells, 2);
    assert.equal(summary.why?.winner.kind, "waiting_job");
    assert.equal(summary.why?.overruled.some((s) => s.kind === "running_shell"), true);
  });

  it("Case 4: Board tasks & parts classify tasks_parts with toCheck and queuedTasks counts", () => {
    const t42 = makeTask({
      id: "t-42",
      n: 42,
      title: "Ship Pro checkout",
      parts: [
        { id: "p1", text: "Schema", state: "done" },
        { id: "p2", text: "Webhook", state: "doing" },
      ],
      tries: [
        {
          id: "tr-1",
          n: 1,
          part: "p2",
          terminal: "w1",
          name: "Codex",
          state: "working",
          at: new Date(NOW - 4 * MIN).toISOString(),
          by: "terminal:mgr",
          worktree: "/repo",
          asked: false,
          going: false,
        },
      ],
    });
    const t39 = makeTask({
      id: "t-39",
      n: 39,
      title: "Fix browser sign-in lock",
      tries: [
        {
          id: "tr-2",
          n: 1,
          part: null,
          terminal: "w2",
          name: "Claude",
          state: "reported",
          at: new Date(NOW - 2 * MIN).toISOString(),
          by: "terminal:mgr",
          worktree: "/repo",
          asked: false,
          going: false,
        },
      ],
      requests: [
        {
          id: "chk-1",
          kind: "check",
          try: "tr-2",
          part: null,
          by: "terminal:w2",
          byName: "Claude",
          text: "166 tests passed",
          at: new Date(NOW - MIN).toISOString(),
        },
      ],
    });
    const t44 = makeTask({
      id: "t-44",
      n: 44,
      title: "Sync feynest.si",
      tries: [
        {
          id: "tr-3",
          n: 1,
          part: null,
          terminal: "w1",
          name: "Codex",
          state: "queued",
          at: new Date(NOW - MIN).toISOString(),
          by: "terminal:mgr",
          worktree: "/repo",
          asked: false,
          going: false,
        },
      ],
    });

    const tray = buildTray({
      tasks: [t42, t39, t44],
      chat: "mgr",
      workers: new Set(["w1", "w2"]),
      names: new Map([
        ["w1", "Codex"],
        ["w2", "Claude"],
      ]),
      types: new Map([
        ["w1", "codex"],
        ["w2", "claude"],
      ]),
      busy: (id) => id === "w1",
    });

    const summary = computeTraySignals({
      asks: [],
      work: emptyWork(),
      jobs: emptyJobs(),
      tray,
      queuedCount: 0,
      now: NOW,
    });

    assert.equal(summary.supervisionCase, "tasks_parts");
    assert.equal(summary.counts.tasks, 3);
    assert.equal(summary.counts.toCheck, 1);
    assert.equal(summary.counts.queuedTasks, 1);
    assert.deepEqual(summary.activeWorkerTypes, ["codex"]);
  });

  it("Case 5: Pending permissions & asks fold while typing or scrolled up, open when idle at bottom", () => {
    const approval = makeApprovalAsk("w1", "req-1", NOW - 42 * SEC);
    const asks = dockAsks({
      chat: "mgr",
      tree: new Set(["w1"]),
      tasks: [],
      asksOf: (id) => (id === "w1" ? [approval] : []),
      canvas: [],
    });

    const idleBottom = computeTraySignals({
      asks,
      work: emptyWork(),
      jobs: emptyJobs(),
      tray: emptyTray(),
      queuedCount: 0,
      typing: false,
      scrolledUp: false,
      now: NOW,
    });
    assert.equal(idleBottom.supervisionCase, "permissions_asks");
    assert.equal(idleBottom.dotTone, "warn");
    assert.equal(idleBottom.askPresentation, "open");

    const whileTyping = computeTraySignals({
      asks,
      work: emptyWork(),
      jobs: emptyJobs(),
      tray: emptyTray(),
      queuedCount: 0,
      typing: true,
      scrolledUp: false,
      now: NOW,
    });
    assert.equal(whileTyping.askPresentation, "folded");

    const whileScrolledUp = computeTraySignals({
      asks,
      work: emptyWork(),
      jobs: emptyJobs(),
      tray: emptyTray(),
      queuedCount: 0,
      typing: false,
      scrolledUp: true,
      now: NOW,
    });
    assert.equal(whileScrolledUp.askPresentation, "folded");
  });

  it("Case 6: Full busy combined state aggregates asks, workers, shells, monitors, tasks, and queued messages", () => {
    const approval = makeApprovalAsk("w1", "req-1", NOW - 42 * SEC);
    const asks = dockAsks({
      chat: "mgr",
      tree: new Set(["w1", "w2"]),
      tasks: [],
      asksOf: (id) => (id === "w1" ? [approval] : []),
      canvas: [],
    });
    const work = buildChatWork({
      chat: "mgr",
      terminals: [
        { id: "w1", name: "Codex", type: "codex", parentTerminalId: "mgr", origin: "agent" },
        { id: "w2", name: "Claude", type: "claude", parentTerminalId: "mgr", origin: "agent" },
      ],
      activity: (id) =>
        ({
          terminalId: id,
          workdeskId: "desk-1",
          life: "live",
          work: { state: "none" },
          confidence: "full",
          turn: { state: "active", outcome: null, seq: 1, startedAt: NOW - 2 * MIN, endedAt: null },
        }) as PublishedActivity,
      openAsk: (id) => id === "w1",
      records: [],
      wakes: emptyWakes,
      hidden: {},
      onTasks: new Set(),
      dismissed: new Set(),
      now: NOW,
    });
    const jobs = buildJobBar({
      jobs: [
        {
          id: "sh-1",
          kind: "shell",
          name: "pnpm dev",
          state: "running",
          awaited: false,
          canStop: true,
          startedAt: new Date(NOW - 5 * MIN).toISOString(),
        },
        {
          id: "sh-bad",
          kind: "shell",
          name: "pnpm lint",
          state: "failed",
          awaited: false,
          canStop: false,
          startedAt: new Date(NOW - 3 * MIN).toISOString(),
          endedAt: new Date(NOW - MIN).toISOString(),
        },
      ],
      now: NOW,
    });

    const summary = computeTraySignals({
      asks,
      work,
      jobs,
      tray: emptyTray(),
      queuedCount: 2,
      linkedCount: 1,
      now: NOW,
    });

    assert.equal(summary.supervisionCase, "full_busy");
    assert.equal(summary.dotTone, "warn");
    assert.equal(summary.counts.asks, 1);
    assert.equal(summary.counts.failed, 1);
    assert.equal(summary.counts.workingAgents, 1);
    assert.equal(summary.counts.shells, 1);
    assert.equal(summary.counts.queuedMessages, 2);
    assert.equal(summary.counts.linked, 1);
  });
});

// ── 2. "Why this dot" Winning Signal Explanation ────────────────────────────

describe('Track A2 · "Why this dot" truth explanation', () => {
  it("explains winning signal kind, age, and overruled lower-priority signals", () => {
    const approval = makeApprovalAsk("w1", "req-1", NOW - 42 * SEC);
    const asks = dockAsks({
      chat: "mgr",
      tree: new Set(["w1"]),
      tasks: [],
      asksOf: (id) => (id === "w1" ? [approval] : []),
      canvas: [],
    });
    const jobs = buildJobBar({
      jobs: [
        {
          id: "sh-1",
          kind: "shell",
          name: "pnpm dev",
          state: "running",
          awaited: false,
          canStop: true,
          startedAt: new Date(NOW - 6 * MIN).toISOString(),
        },
      ],
      now: NOW,
    });

    const summary = computeTraySignals({
      asks,
      work: emptyWork(),
      jobs,
      tray: emptyTray(),
      queuedCount: 0,
      now: NOW,
    });

    assert.ok(summary.why);
    assert.equal(summary.why.tone, "warn");
    assert.equal(summary.why.winner.kind, "pending_approval");
    assert.equal(summary.why.winner.age, "42s");
    assert.deepEqual(
      summary.why.overruled.map((s) => s.kind),
      ["running_shell"],
    );
    assert.equal(summary.why.sentence, "Pending command approval (42s) overruled running shell.");
  });

  it("gives red dot to failed jobs when no asks are pending and overrules healthy shells", () => {
    const jobs = buildJobBar({
      jobs: [
        {
          id: "sh-err",
          kind: "shell",
          name: "pnpm build",
          state: "failed",
          awaited: false,
          canStop: false,
          startedAt: new Date(NOW - 2 * MIN).toISOString(),
          endedAt: new Date(NOW - 30 * SEC).toISOString(),
        },
        {
          id: "sh-ok",
          kind: "shell",
          name: "pnpm dev",
          state: "running",
          awaited: false,
          canStop: true,
          startedAt: new Date(NOW - 10 * MIN).toISOString(),
        },
      ],
      now: NOW,
    });

    const summary = computeTraySignals({
      asks: [],
      work: emptyWork(),
      jobs,
      tray: emptyTray(),
      queuedCount: 0,
      now: NOW,
    });

    assert.equal(summary.dotTone, "err");
    assert.equal(summary.why?.winner.kind, "failed_job");
    assert.equal(summary.why?.winner.age, "30s");
    assert.match(summary.why?.sentence ?? "", /Failed background job \(30s\) overruled running shell\./);
  });

  it("formats signal ages cleanly across seconds, minutes, hours, and days", () => {
    assert.equal(formatSignalAge(500), null);
    assert.equal(formatSignalAge(42 * SEC), "42s");
    assert.equal(formatSignalAge(4 * MIN), "4m");
    assert.equal(formatSignalAge(2 * 60 * MIN), "2h");
    assert.equal(formatSignalAge(49 * 60 * MIN), "2d");
  });

  it("Activity renders a quiet collapsible 'Why' row inside its expanded drawer", async () => {
    const now = Date.now();
    const approval = makeApprovalAsk("w1", "req-why-1", now - 42 * SEC);
    const asks = dockAsks({
      chat: "mgr-why",
      tree: new Set(["w1"]),
      tasks: [],
      asksOf: (id) => (id === "w1" ? [approval] : []),
      canvas: [],
    });
    useManagerChatStore.getState().apply("mgr-why", {
      kind: "queue",
      queue: { items: [{ id: "q-why", text: "after approval", at: new Date(now).toISOString(), when: "next" }] },
    });

    const { host } = await render(
      createElement(Activity, {
        terminalId: "mgr-why",
        agent: "claude",
        tray: emptyTray(),
        asks,
        askOpen: true,
        interruptsOnSendNow: false,
        onSendNow: () => {},
        onJumpToAsk: () => {},
      }),
    );

    // Open Activity drawer
    await act(async () => host.querySelector<HTMLButtonElement>(".tc-dock-act-line")!.click());
    const whyToggle = host.querySelector<HTMLButtonElement>(".tc-dock-why-toggle");
    assert.ok(whyToggle, "Why toggle row should render in expanded Activity");
    assert.equal(host.querySelector(".tc-dock-why-body"), null);

    // Expand Why row to reveal read-only truth sentence
    await act(async () => whyToggle.click());
    const whyBody = host.querySelector(".tc-dock-why-body");
    assert.ok(whyBody, "Why explanation should expand on click");
    assert.match(whyBody.textContent!, /Why this dot:/);
    assert.match(whyBody.textContent!, /Pending command approval/);
  });
});

// ── 3. 400ms Double-Click Guard & report:{id} Ask Ordering ──────────────────

describe("Track A2 · 400ms Click Guard & Bug Report Ask Kind", () => {
  it("guards newly promoted ask keys for exactly 400ms", () => {
    const s0 = { key: null, shownAt: 0 };
    const s1 = nextClickGuard(s0, "ask:1", 1000);
    assert.deepEqual(s1, { key: "ask:1", shownAt: 1000 });
    assert.equal(isAskClickGuarded(s1, "ask:1", 1000), true);
    assert.equal(clickGuardRemainingMs(s1, "ask:1", 1150), 250);
    assert.equal(isAskClickGuarded(s1, "ask:1", 1399), true);
    assert.equal(isAskClickGuarded(s1, "ask:1", 1400), false);
    assert.equal(clickGuardRemainingMs(s1, "ask:1", 1500), 0);

    // Same key does not restart the timer
    assert.equal(nextClickGuard(s1, "ask:1", 1800), s1);

    // Switching to ask:2 immediately re-arms the 400ms guard
    const s2 = nextClickGuard(s1, "ask:2", 1800);
    assert.equal(s2.key, "ask:2");
    assert.equal(s2.shownAt, 1800);
    assert.equal(isAskClickGuarded(s2, "ask:2", 1900), true);
    assert.equal(isAskClickGuarded(s2, "ask:2", 2200), false);
    assert.equal(ASK_CLICK_GUARD_MS, 400);
  });

  it("orders report:{id} asks after blocking asks, filters user/filed reports, and supports mergeReportAsks", () => {
    const blocking = makeApprovalAsk("w1", "req-approve", NOW - 10 * SEC);
    const agentDraft = makeBugReport({ id: "br_agent", state: "draft", updatedAt: NOW - 60 * SEC });
    const userDraft = makeBugReport({ id: "br_user", origin: { by: "you" }, state: "draft" });
    const filedReport = makeBugReport({ id: "br_filed", state: "filed" });
    const outOfScope = makeBugReport({
      id: "br_other",
      origin: { by: "agent", terminalId: "unrelated-worker" },
      state: "draft",
    });

    const asks = dockAsks({
      chat: "mgr",
      tree: new Set(["w1"]),
      tasks: [],
      asksOf: (id) => (id === "w1" ? [blocking] : []),
      canvas: [],
      reports: [agentDraft, userDraft, filedReport, outOfScope],
    });

    assert.equal(asks.length, 2);
    assert.equal(asks[0].key, blocking.key);
    assert.equal(asks[0].blocking, true);
    assert.equal(asks[1].key, "report:br_agent");
    assert.equal(asks[1].kind, "report");
    assert.equal(asks[1].blocking, false);

    // mergeReportAsks deduplicates existing report keys
    const mergedAgain = mergeReportAsks(asks, [agentDraft], {
      chat: "mgr",
      tree: new Set(["w1"]),
      tasks: [],
    });
    assert.equal(mergedAgain.length, 2);
  });

  it("NeedsYou renders report:{id}, enforces 400ms click guard, and dispatches feynest:open-bug-report without posting", async () => {
    const report = makeBugReport({
      id: "br_ui_1",
      title: "Copy link clips on narrow chat pane",
      asset: { id: "a1", sha256: "abc", bytes: 1024, width: 400, height: 300 },
    });
    const asks = dockAsks({
      chat: "mgr",
      tree: new Set(["w1"]),
      tasks: [],
      asksOf: () => [],
      canvas: [],
      reports: [report],
    });

    const opened: string[] = [];
    const dismissed: string[] = [];
    const onOpen = (e: Event) => opened.push((e as CustomEvent<{ id: string }>).detail.id);
    window.addEventListener(OPEN_BUG_REPORT_EVENT, onOpen);

    try {
      const { host } = await render(
        createElement(NeedsYou, {
          terminalId: "mgr",
          agent: "claude",
          asks,
          front: asks[0],
          names: new Map([["w1", "Claude"]]),
          types: new Map([["w1", "claude"]]),
          onDismissReport: (id: string) => dismissed.push(id),
        }),
      );

      assert.match(host.textContent!, /Copy link clips on narrow chat pane/);
      assert.match(host.textContent!, /Public on jshreyansh\/feynest/);
      assert.match(host.textContent!, /1 covered screenshot attached/);

      const findBtn = (label: string) =>
        [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label);
      const reviewBtn = findBtn("Review draft")!;
      const notNowBtn = findBtn("Not now")!;

      // Immediately after mount (within 400ms guard), buttons are disabled and clicks do nothing
      assert.equal(reviewBtn.disabled, true);
      await act(async () => reviewBtn.click());
      assert.deepEqual(opened, []);

      // After 400ms guard window passes, Review draft dispatches feynest:open-bug-report
      await act(async () => {
        await new Promise((r) => setTimeout(r, ASK_CLICK_GUARD_MS + 40));
      });
      assert.equal(reviewBtn.disabled, false);
      await act(async () => reviewBtn.click());
      assert.deepEqual(opened, ["br_ui_1"]);

      await act(async () => notNowBtn.click());
      assert.deepEqual(dismissed, ["br_ui_1"]);
    } finally {
      window.removeEventListener(OPEN_BUG_REPORT_EVENT, onOpen);
    }
  });
});

// ── 4. Collapsed Multi-Finish Grouping & Queued 5s Undo ─────────────────────

describe("Track A2 · Collapsed Multi-Finish Grouping & Queued 5s Undo", () => {
  it("cleans raw line counts and 'Manager has it' and collapses 2+ finishes into one expandable line", () => {
    assert.equal(cleanWorkerOutcome("42 passing, 0 failed (18 lines of output)"), "42 passing, 0 failed");
    assert.equal(cleanWorkerOutcome("Updated 4 files · 12 lines · Manager has it"), "Updated 4 files");

    const results = [
      {
        key: "r1",
        targetId: "w1",
        title: "Auth tests",
        kind: "settled" as const,
        summary: "42 passing, 0 failed (24 lines)",
        state: "received" as const,
        reason: null,
        since: NOW - 30 * SEC,
        finishedAt: NOW - 30 * SEC,
        promotedTaskId: null,
        taskId: null,
        canPromote: true,
      },
      {
        key: "r2",
        targetId: "w2",
        title: "Dark tokens",
        kind: "settled" as const,
        summary: "Updated 4 files · Manager has it",
        state: "received" as const,
        reason: null,
        since: NOW - 20 * SEC,
        finishedAt: NOW - 20 * SEC,
        promotedTaskId: null,
        taskId: null,
        canPromote: true,
      },
      {
        key: "r3",
        targetId: "w3",
        title: "Mobile relay",
        kind: "settled" as const,
        summary: "Verified reconnect loop",
        state: "received" as const,
        reason: null,
        since: NOW - 10 * SEC,
        finishedAt: NOW - 10 * SEC,
        promotedTaskId: null,
        taskId: null,
        canPromote: true,
      },
    ];

    const grouped = groupFinishedResults(results, (r) => ({
      name: r.title ?? "Agent",
      type: "codex",
      text: r.summary,
    }));

    assert.equal(grouped.collapsed, true);
    assert.equal(grouped.headline, "3 agents finished");
    assert.equal(grouped.preview, "Auth tests, Dark tokens, Mobile relay");
    assert.equal(grouped.items[0].outcome, "42 passing, 0 failed");
    assert.equal(grouped.items[1].outcome, "Updated 4 files");
    assert.equal(grouped.items.some((i) => /manager has it|\blines\b/i.test(i.outcome)), false);

    // Single result does not collapse
    const single = groupFinishedResults([results[0]], (r) => ({
      name: r.title ?? "Agent",
      type: "codex",
      text: r.summary,
    }));
    assert.equal(single.collapsed, false);
  });

  it("WorkerResultsInline collapses multiple finishes into one expandable summary line without 'Manager has it'", async () => {
    const now = Date.now();
    const recent = (key: string, title: string, summary: string): RecentWakeOutcome => ({
      key,
      subscriberId: "mgr-multi",
      workdesk: "desk-1",
      source: "watch",
      kind: "settled",
      targetId: `t-${key}`,
      targetTitle: title,
      summary,
      finishedAt: now - 10 * SEC,
      deliveryState: "received",
      deliveredAt: now - 10 * SEC,
    });

    await act(async () => {
      useWakeVisibilityStore.setState({
        updatedAt: now,
        bySubscriber: {
          "mgr-multi": {
            subscriberId: "mgr-multi",
            pausedAfterStop: false,
            held: [] as HeldWakeEntry[],
            recent: [
              recent("k1", "Auth tests", "42 passing, 0 failed (14 lines)"),
              recent("k2", "Dark tokens", "Updated 4 files"),
              recent("k3", "Mobile relay", "Reconnect verified"),
            ],
          },
        },
      });
    });

    const { host } = await render(createElement(WorkerResultsInline, { terminalId: "mgr-multi" }));
    assert.match(host.textContent!, /3 agents finished/);
    assert.match(host.textContent!, /Auth tests, Dark tokens, Mobile relay/);
    assert.doesNotMatch(host.textContent!, /Manager has it/i);
    assert.equal(host.querySelector(".tc-finish-list"), null);

    // Clicking expands the compact outcome rows
    await act(async () => host.querySelector<HTMLButtonElement>(".tc-finish-summary")!.click());
    assert.ok(host.querySelector(".tc-finish-list"));
    assert.match(host.textContent!, /42 passing, 0 failed/);
    assert.doesNotMatch(host.textContent!, /14 lines/);
    assert.doesNotMatch(host.textContent!, /Manager has it/i);
  });

  it("QueuedStrip shows a 5-second Undo bar after removing a queued message and restores it on Undo", async () => {
    const id = "undo-chat";
    const at = new Date(NOW).toISOString();
    useQueuedUndoStore.getState().clear(id);
    useManagerChatStore.getState().apply(id, {
      kind: "queue",
      queue: { items: [{ id: "q-1", text: "Run arm64 build after tests", at, when: "next" }] },
    });

    const { host } = await render(createElement(QueuedStrip, { terminalId: id, onSendNow: () => {} }));
    chatCalls.length = 0;

    const removeBtn = host.querySelector<HTMLButtonElement>(`button[aria-label="${en.chat_queued_remove}"]`)!;
    await act(async () => removeBtn.click());
    assert.deepEqual(chatCalls, [["removeQueued", id, "q-1"]]);

    // Main process confirms removal
    await act(async () => {
      useManagerChatStore.getState().apply(id, { kind: "queue", queue: { items: [] } });
    });

    const undoBtn = host.querySelector<HTMLButtonElement>(".tc-dock-undo-btn");
    assert.ok(undoBtn, "Undo bar appears after main process removes queued item");
    assert.match(host.textContent!, /Removed queued message/);

    chatCalls.length = 0;
    await act(async () => undoBtn.click());
    assert.deepEqual(chatCalls, [["queue", id, "Run arm64 build after tests", []]]);
    assert.equal(host.querySelector(".tc-dock-undo-btn"), null);
  });
});
