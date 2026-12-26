import test from "node:test";
import assert from "node:assert/strict";
import type { CanvasRequest } from "../shared/canvas-ops.ts";
import type { OpenAsk } from "../shared/chat-transcript.ts";
import type { Task } from "../shared/task.ts";
import { activitySummary, askGroups, asksOnTask, chatTree, dockAsks, frontAsk, needsYouView, openAsksOf, ownStuck, withoutOwnStuck } from "../src/toolbar/chat/dockModel.ts";
import { belongsTo } from "../src/toolbar/chat/taskTrayModel.ts";
import { answerProblem, stepAfter } from "../src/toolbar/chat/questionModel.ts";
import { askedView, withoutAnswerEchoes } from "../src/toolbar/chat/askedModel.ts";
import { acpQuestions, acpQuestionToolOutput } from "../shared/chat-stream-acp.ts";
import { CHAT_ANSWER_LIMITS } from "../shared/chat-events.ts";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: overrides.id ?? "t-1",
    n: overrides.n ?? 1,
    workdesk: "desk-1",
    title: overrides.title ?? "Fix bugs",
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
    created: "2026-12-17T10:00:00.000Z",
    updated: "2026-12-17T10:00:00.000Z",
    rev: 1,
  };
}

function makeQuestionAsk(terminalId: string, requestId: string, at: string, afterTurn = false): OpenAsk {
  return {
    key: `${terminalId}:1:${requestId}`,
    at,
    terminalId,
    requestId,
    blocking: !afterTurn,
    kind: "question",
    question: {
      requestId,
      afterTurn,
      questions: [{ id: "q1", header: "Choice", question: "Which route?", options: [{ label: "A" }, { label: "B" }], multiSelect: false, allowOther: true, secret: false }],
    },
  };
}

test("chatTree finds transitive agent descendants, ignores user/stashed terminals, and guards cycles", () => {
  const tree = chatTree("mgr", [
    { id: "w1", parentTerminalId: "mgr", origin: "agent" },
    { id: "w2", parentTerminalId: "w1", origin: "agent" },
    { id: "stashed", parentTerminalId: "mgr", origin: "agent", stashed: true },
    { id: "user-child", parentTerminalId: "mgr", origin: "user" },
    { id: "other", parentTerminalId: "other-root", origin: "agent" },
    // Cycle back to mgr & w1
    { id: "mgr", parentTerminalId: "w2", origin: "agent" },
  ]);
  assert.deepEqual([...tree].sort(), ["w1", "w2"]);
});

test("dockAsks orders blocking first then oldest, deduplicates chat ask + task allow, groups decide, and drops check", () => {
  const task = makeTask({
    id: "t-114",
    n: 114,
    title: "Composer dock",
    tries: [
      { id: "try-w1", n: 1, part: null, terminal: "w1", name: "Claude", state: "working", at: "2026-12-17T10:00:00.000Z", by: "terminal:mgr", worktree: "/repo", asked: false, going: false },
      { id: "try-pty", n: 2, part: null, terminal: "pty-w2", name: "Codex PTY", state: "working", at: "2026-12-17T10:01:00.000Z", by: "terminal:mgr", worktree: "/repo", asked: false, going: false },
    ],
    requests: [
      // Duplicate allow for chat worker w1 -> must be deduplicated against w1's chat ask
      { id: "req-allow-w1", kind: "allow", try: "try-w1", part: null, by: "terminal:w1", byName: "Claude", text: "Waiting on permission", at: "2026-12-17T10:01:00.000Z" },
      // Plain PTY worker allow (no chat ask) -> stays as task ask
      { id: "req-allow-pty", kind: "allow", try: "try-pty", part: null, by: "terminal:pty-w2", byName: "Codex PTY", text: "Run command", at: "2026-12-17T10:02:00.000Z" },
      // Two decide requests from same asker -> grouped into 1 ask
      { id: "req-d1", kind: "decide", try: "try-w1", part: null, by: "terminal:w1", byName: "Claude", text: "Q1?", at: "2026-12-17T10:03:00.000Z" },
      { id: "req-d2", kind: "decide", try: "try-w1", part: null, by: "terminal:w1", byName: "Claude", text: "Q2?", at: "2026-12-17T10:04:00.000Z" },
      // Finished task check -> NOT an ask in NeedsYou
      { id: "req-check", kind: "check", try: "try-w1", part: null, by: "terminal:w1", byName: "Claude", text: "Ready to check", at: "2026-12-17T10:05:00.000Z" },
    ],
  });

  const ownFallback = makeQuestionAsk("mgr", "req-fallback", "2026-12-17T09:59:00.000Z", true);
  const workerBlocking = makeQuestionAsk("w1", "req-w1-chat", "2026-12-17T10:01:00.000Z", false);
  const canvasAsk: CanvasRequest = {
    id: "cv-1",
    kind: "change",
    terminalId: "w1",
    name: "Claude",
    titles: ["Flowchart"],
    at: Date.parse("2026-12-17T09:58:00.000Z"),
    ops: [],
    task: { id: "t-114", n: 114, title: "Composer dock" },
  };

  const asks = dockAsks({
    chat: "mgr",
    tree: new Set(["w1", "pty-w2"]),
    tasks: [task],
    asksOf: (id) => (id === "mgr" ? [ownFallback] : id === "w1" ? [workerBlocking] : []),
    canvas: [canvasAsk],
  });

  // 3 blocking (w1 chat ask, pty allow, grouped decide) before 2 non-blocking (canvas, fallback)
  assert.equal(asks.length, 5);
  assert.equal(asks[0].key, workerBlocking.key);
  assert.equal(asks[0].source.kind, "task");
  assert.equal(asks[1].key, "task:t-114:req-allow-pty");
  assert.equal(asks[2].key, "task:t-114:decide:terminal:w1");
  assert.equal(asks[2].kind === "task" ? asks[2].requests.length : 0, 2);
  // Non-blocking sorted oldest first: canvas (09:58) before fallback (09:59)
  assert.equal(asks[3].key, "canvas:cv-1");
  assert.equal(asks[4].key, ownFallback.key);
  // Check request is NOT included
  assert.equal(asks.some((a) => a.key.includes("req-check")), false);
  // asksOnTask counts task-attributed asks (w1 chat ask + pty allow + grouped decide + canvas on task)
  assert.equal(asksOnTask(asks, "t-114").length, 4);
  // askGroups puts "This chat" first
  const groups = askGroups(asks);
  assert.equal(groups[0].id, "chat");
  assert.equal(groups[1].id, "task:t-114");
});

test("frontAsk keeps the ask currently being read even when a higher-priority ask arrives", () => {
  const first = makeQuestionAsk("mgr", "q-1", "2026-12-17T10:00:00.000Z", false);
  const second = makeQuestionAsk("mgr", "q-2", "2026-12-17T10:01:00.000Z", false);
  const asks = dockAsks({ chat: "mgr", tree: new Set(), tasks: [], asksOf: () => [first, second], canvas: [] });
  assert.equal(frontAsk(asks, second.key)?.key, second.key);
  assert.equal(frontAsk(asks, "gone-key")?.key, first.key);
});

test("multi-chat tray isolation: madeFrom creator drops task once another chat claims or hands it out", () => {
  const unowned = makeTask({ id: "t-115", n: 115, madeFrom: { kind: "chat", label: "UserChat", target: "user-chat" }, tries: [] });
  assert.equal(belongsTo(unowned, { chat: "user-chat", workers: new Set() }), true);
  assert.equal(belongsTo(unowned, { chat: "mgr", workers: new Set() }), false);

  const claimedByManager = makeTask({
    id: "t-115",
    n: 115,
    madeFrom: { kind: "chat", label: "UserChat", target: "user-chat" },
    tries: [{ id: "try-1", n: 1, part: null, terminal: "codex-w", name: "Codex", state: "working", at: "2026-12-17T10:00:00.000Z", by: "terminal:mgr", worktree: "/repo", asked: false, going: false }],
  });
  assert.equal(belongsTo(claimedByManager, { chat: "user-chat", workers: new Set() }), false);
  assert.equal(belongsTo(claimedByManager, { chat: "mgr", workers: new Set(["codex-w"]) }), true);
});

test("needsYouView folds when typing or scrolled up, auto-opens when idle at bottom, and honors explicit choice", () => {
  assert.equal(needsYouView(undefined, { typing: false, scrolledUp: false }), "open");
  assert.equal(needsYouView(undefined, { typing: true, scrolledUp: false }), "folded");
  assert.equal(needsYouView(undefined, { typing: false, scrolledUp: true }), "folded");
  assert.equal(needsYouView("open", { typing: true, scrolledUp: true }), "open");
  assert.equal(needsYouView("folded", { typing: false, scrolledUp: false }), "folded");
});

test("openAsksOf merges transcript asks and earlyAsks without duplicating requestId", () => {
  const q = { requestId: "r1", questions: [], ask: { key: "t1:1:r1", at: "2026-12-17T10:00:00.000Z" } };
  const merged = openAsksOf("t1", { approvals: [], questions: [q] }, { approvals: [], questions: [q] });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].key, "t1:1:r1");
});

test("activitySummary counts tasks, toCheck, and deduplicated task workers", () => {
  const summary = activitySummary(
    [
      {
        task: makeTask({ id: "t-1", n: 1 }),
        tone: "working",
        partsDone: 1,
        partsTotal: 2,
        working: 1,
        first: null,
        queuedFor: null,
        parts: [
          {
            id: "p1",
            text: "Backend",
            state: "doing",
            agent: { terminal: "w1", tryId: "tr1", name: "Claude", type: "claude", state: "working", tone: "working", spinning: true, since: "", here: true, after: null },
            meantFor: null,
            asks: [],
          },
        ],
        agents: [],
        asks: [],
        coordinating: true,
        carries: 0,
      },
    ],
    { waiting: 0, shells: 1, monitors: 0, agents: 0, workers: 0, tasks: 0, other: 0, failed: 0, done: 0, workerTypes: [] },
  );
  assert.equal(summary.tasks, 1);
  assert.equal(summary.task?.task.n, 1);
  assert.equal(summary.counts.workers, 1);
  assert.equal(summary.counts.shells, 1);
  assert.deepEqual(summary.counts.workerTypes, ["claude"]);
});

test("a chat's own stuck task gives way to its failure card; a worker's, and every other ask, stays", () => {
  const at = "2026-12-26T10:00:00.000Z";
  const tryOn = (id: string, terminal: string, part: string | null = null) => ({ id, n: 1, part, terminal, name: terminal, state: "failed" as const, at, by: "user", worktree: "/repo", asked: false, going: false });
  const req = (id: string, kind: "stuck" | "decide" | "approve", tryId: string, terminal: string) => ({ id, kind, try: tryId, part: null, by: kind === "stuck" ? "feynest" : `terminal:${terminal}`, byName: terminal, text: id, at });
  const task = makeTask({
    tries: [tryOn("t-me", "me", "p1"), tryOn("t-w", "w")],
    requests: [req("mine", "stuck", "t-me", "me"), req("theirs", "stuck", "t-w", "w"), req("my-question", "decide", "t-me", "me"), req("my-approval", "approve", "t-me", "me")],
  });
  const asks = dockAsks({ chat: "me", tree: new Set(["w"]), tasks: [task], asksOf: () => [], canvas: [] });
  assert.equal(asks.length, 4);
  assert.deepEqual(ownStuck(asks, "me").map((s) => [s.key, s.task.id, s.part]), [["task:t-1:mine", "t-1", "p1"]]);
  assert.deepEqual(withoutOwnStuck(asks, "me"), asks.filter((a) => a.key !== "task:t-1:mine"));
  // From the worker's own chat it's the other way round.
  assert.deepEqual(ownStuck(asks, "w").map((s) => s.key), ["task:t-1:theirs"]);
});

test("questionModel sends directly from last step and enforces CHAT_ANSWER_LIMITS", () => {
  assert.deepEqual(stepAfter(0, 3), { question: 1 });
  assert.deepEqual(stepAfter(1, 3), { question: 2 });
  assert.equal(stepAfter(2, 3), "submit");
  assert.equal(stepAfter(0, 1), "submit");

  const qs = [{ id: "q1", header: "H", question: "Q?", options: null, multiSelect: false, allowOther: true, secret: false }];
  assert.equal(answerProblem(qs, [{ picked: [], other: "ok", otherOn: true }]), null);
  assert.deepEqual(answerProblem(qs, [{ picked: [], other: "x".repeat(CHAT_ANSWER_LIMITS.maxAnswerChars + 1), otherOn: true }]), { index: 0, problem: "too_long" });
});

test("askedModel renders Antigravity ask_question cards and withoutAnswerEchoes hides answersAsk duplicates", () => {
  const args = { questions: [{ question: "Which shell?", options: ["zsh", "bash"] }] };
  const qs = acpQuestions(args);
  const parsed = askedView("ask_question", args, acpQuestionToolOutput(qs, { [qs[0].id]: ["zsh"] }));
  assert.ok(parsed);
  assert.equal(parsed.settled, true);
  assert.equal(parsed.questions.length, 1);
  assert.equal(parsed.questions[0].question, "Which shell?");
  assert.deepEqual(parsed.questions[0].answer, ["zsh"]);

  const filtered = withoutAnswerEchoes([
    { id: "m1", role: "user", text: "normal prompt" },
    { id: "m2", role: "user", text: "A1: zsh", answersAsk: "t1:1:r1" },
    { id: "m3", role: "assistant", blocks: [] },
  ]);
  assert.deepEqual(filtered.map((m) => m.id), ["m1", "m3"]);
});

test("dockAsks surfaces browser asks in the asking chat and workdesk manager NeedsYou", () => {
  const browserAsk = {
    id: "ask-br-1",
    cardId: "browser-1",
    workdeskId: "a",
    actor: "terminal:mgr",
    level: "ask_risky" as const,
    kind: "sign_in" as const,
    what: "Sign in to vercel.com as builder",
    url: "https://vercel.com/login",
    at: Date.parse("2026-12-24T06:00:00.000Z"),
    answers: ["once", "task", "site", "deny"] as const,
  };
  const standaloneAsk = {
    ...browserAsk,
    id: "ask-br-2",
    actor: "terminal:other-agent",
    what: "Sign in to studioos.fit as owner",
  };

  // Manager sees both its own browser ask and standalone asks on the workdesk it manages.
  const managerAsks = dockAsks({
    chat: "mgr",
    tree: new Set(),
    tasks: [],
    asksOf: () => [],
    canvas: [],
    browser: [browserAsk as any, standaloneAsk as any],
    managesWorkdesk: "a",
  });
  assert.equal(managerAsks.length, 2);
  assert.equal(managerAsks[0].kind, "browser");
  assert.equal(managerAsks[0].blocking, true);
  assert.deepEqual(managerAsks[0].source, { kind: "chat" });
  assert.deepEqual(managerAsks[1].source, { kind: "agent", terminal: "other-agent" });

  // Non-manager chat only sees its own / worker-tree browser asks.
  const workerAsks = dockAsks({
    chat: "w1",
    tree: new Set(),
    tasks: [],
    asksOf: () => [],
    canvas: [],
    browser: [browserAsk as any, standaloneAsk as any],
    managesWorkdesk: null,
  });
  assert.equal(workerAsks.length, 0);
});
