import test from "node:test";
import assert from "node:assert/strict";
import { buildChatList, formatShortModel, liveDot, matchRanges, partitionStarredLive, searchChats, threadAge, threadLastActivityAt, threadLastSnippet, threadModelLabel } from "../src/toolbar/chatListModel";
import { AUTO_SETTLE_DAYS, canSettleChat, isChatSettled, loadSettledChats, normalizeSettledChats, reconcileSettledChats, saveSettledChats, settleChat } from "../src/toolbar/chatSettleModel";
import type { CanvasTerminalItem } from "../src/components/sessionPanelModel";
import type { ChatHistoryEntry } from "../src/toolbar/chatHistoryModel";

const live = (over: Partial<CanvasTerminalItem>): CanvasTerminalItem => ({
  terminalId: "t1",
  projectId: "p1",
  projectName: "lantern",
  worktreeId: "w1",
  worktreeName: "main",
  title: "Testimonials strip",
  locationLabel: "lantern · main",
  focused: false,
  state: "active",
  ...over,
});

const past = (over: Partial<ChatHistoryEntry>): ChatHistoryEntry => ({
  sessionId: "s1",
  provider: "claude",
  projectDir: "/code/lantern",
  filePath: "/x/s1.jsonl",
  firstPrompt: "Tighten the hero copy",
  startedAt: "2026-11-16T10:00:00Z",
  lastActivityAt: "2026-11-16T10:30:00Z",
  estimatedMessageCount: 4,
  ...over,
});

const folders = [
  { id: "p1", name: "lantern", path: "/code/lantern", worktreePaths: ["/code/lantern", "/code/lantern-wt"] },
  { id: "p2", name: "feynest", path: "/code/feynest", worktreePaths: ["/code/feynest"] },
];

test("chats are grouped by folder, live first, finished newest first", () => {
  const list = buildChatList(
    folders,
    [live({}), live({ terminalId: "t2", projectId: "p2", title: "Mask secrets" })],
    [
      past({ sessionId: "old", lastActivityAt: "2026-11-01T00:00:00Z" }),
      past({ sessionId: "new", projectDir: "/code/lantern-wt", lastActivityAt: "2026-11-15T00:00:00Z" }),
    ],
  );
  assert.deepEqual(list.map((f) => f.name), ["lantern", "feynest"]);
  assert.deepEqual(list[0].live.map((i) => i.terminalId), ["t1"]);
  assert.deepEqual(list[0].past.map((e) => e.sessionId), ["new", "old"]);
  assert.deepEqual(list[1].live.map((i) => i.terminalId), ["t2"]);
});

test("the manager and shells are left out, and a running session is listed once", () => {
  const list = buildChatList(
    folders,
    [live({ terminalId: "mgr" }), live({ terminalId: "shell" }), live({ terminalId: "t1", sessionId: "s-live" })],
    [past({ sessionId: "s-live" }), past({ sessionId: "s-done" })],
    { hidden: new Set(["mgr", "shell"]) },
  );
  assert.deepEqual(list[0].live.map((i) => i.terminalId), ["t1"]);
  assert.deepEqual(list[0].past.map((e) => e.sessionId), ["s-done"]);
});

test("history from a directory that isn't a folder here gets its own group; empty folders are dropped", () => {
  const list = buildChatList(folders, [], [past({ projectDir: "/old/termcanvas" })]);
  assert.deepEqual(list.map((f) => [f.name, f.past.length]), [["termcanvas", 1]]);
});

test("search narrows both live and finished chats", () => {
  const list = buildChatList(
    folders,
    [live({ title: "Testimonials strip" }), live({ terminalId: "t2", title: "Footer links" })],
    [past({ firstPrompt: "Tighten the hero copy" }), past({ sessionId: "s2", firstPrompt: "Footer spacing" })],
    { query: "footer" },
  );
  assert.deepEqual(list[0].live.map((i) => i.title), ["Footer links"]);
  assert.deepEqual(list[0].past.map((e) => e.sessionId), ["s2"]);
});

test("a live row's dot: running, needs you, or none", () => {
  assert.equal(liveDot("active"), "run");
  assert.equal(liveDot("attention"), "need");
  assert.equal(liveDot("idle"), null);
  assert.equal(liveDot("done"), null);
});

test("history recorded with a bare folder name joins the folder of that name", () => {
  const list = buildChatList(folders, [], [past({ projectDir: "feynest" })]);
  assert.deepEqual(list.map((f) => [f.key, f.past.length]), [["p2", 1]]);
});

const sources = [{ id: "p1", name: "feynest", path: "/code/feynest", worktreePaths: ["/code/feynest"] }];
const titleOf = (e: ChatHistoryEntry) => (e.firstPrompt.startsWith("You've been assigned") ? "Manager session" : e.firstPrompt.split("\n")[0]);

test("search matches what the row shows and what was typed, never the folder, agent or a briefing", () => {
  const entries = [
    past({ sessionId: "a", projectDir: "/code/feynest", firstPrompt: "hey" }),
    past({ sessionId: "b", projectDir: "/code/feynest", firstPrompt: "You've been assigned the workdesk manager role. Help the user." }),
    past({ sessionId: "c", projectDir: "/code/feynest", provider: "claude", firstPrompt: "Fix the footer\nthen ship the header too" }),
  ];
  const ids = (q: string) => searchChats(sources, [], entries, { query: q, pastTitle: titleOf }).map((h) => (h.kind === "past" ? h.entry.sessionId : h.item.terminalId));
  assert.deepEqual(ids("he").sort(), ["a", "c"]);
  assert.deepEqual(ids("feynest"), []);
  assert.deepEqual(ids("claude"), []);
  assert.deepEqual(ids("help"), []);
  assert.deepEqual(ids("manager"), ["b"]);
  assert.deepEqual(ids("header"), ["c"]);
  assert.deepEqual(ids("   "), []);
});

test("search results: live first, needing you on top, then finished newest first, each with its folder", () => {
  const hits = searchChats(
    sources,
    [live({ terminalId: "t1", title: "Hero copy", state: "idle", sessionId: "s-live" }), live({ terminalId: "t2", title: "Hero image", state: "attention", projectName: "feynest" }), live({ terminalId: "m", title: "Hero manager" })],
    [
      past({ sessionId: "old", projectDir: "/code/feynest", firstPrompt: "hero old", lastActivityAt: "2026-11-01T00:00:00Z" }),
      past({ sessionId: "new", projectDir: "/elsewhere/site", firstPrompt: "hero new", lastActivityAt: "2026-11-10T00:00:00Z" }),
      past({ sessionId: "s-live", projectDir: "/code/feynest", firstPrompt: "hero again" }),
    ],
    { query: "hero", hidden: new Set(["m"]), pastTitle: titleOf },
  );
  assert.deepEqual(
    hits.map((h) => (h.kind === "live" ? `live:${h.item.terminalId}` : `past:${h.entry.sessionId}:${h.folder}`)),
    ["live:t2", "live:t1", "past:new:site", "past:old:feynest"],
  );
});

test("matched words are found in the title, any case, overlaps merged", () => {
  assert.deepEqual(matchRanges("Hello there", "he"), [[0, 2], [7, 9]]);
  assert.deepEqual(matchRanges("Manager session", "man ager"), [[0, 7]]);
  assert.deepEqual(matchRanges("abc", "zz"), []);
});

test("starred live chats stay on top in stable order while unstarred keep state order (T-90)", () => {
  const items = [
    live({ terminalId: "u-idle", state: "idle", starred: false }),
    live({ terminalId: "s-idle", state: "idle", starred: true }),
    live({ terminalId: "u-attn", state: "attention", starred: false }),
    live({ terminalId: "s-attn", state: "attention", starred: true }),
    live({ terminalId: "u-run", state: "active", starred: false }),
  ];
  const { starred, rest } = partitionStarredLive(items);
  // Starred keep their own stable order regardless of state changes.
  assert.deepEqual(starred.map((i) => i.terminalId), ["s-idle", "s-attn"]);
  // Unstarred keep today's attention -> active -> idle order.
  assert.deepEqual(rest.map((i) => i.terminalId), ["u-attn", "u-run", "u-idle"]);
});

test("row status compares activity with the last-opened stamp while attention and working win", async () => {
  const { liveStatus } = await import("../src/toolbar/chatListModel");
  const at = "2026-12-19T12:00:00Z";
  const seen = Date.parse(at);
  assert.equal(liveStatus(live({ state: "done", activityAt: at })), "unread");
  assert.equal(liveStatus(live({ state: "done", activityAt: at }), seen - 1), "unread");
  assert.equal(liveStatus(live({ state: "done", activityAt: at }), seen), "done");
  assert.equal(liveStatus(live({ state: "attention", activityAt: at })), "need");
  assert.equal(liveStatus(live({ state: "active", activityAt: at })), "run");
  assert.equal(liveStatus(live({ state: "idle", activityAt: at }), seen), null);
  assert.equal(liveStatus(live({ state: "done", activityAt: "bad" })), "done");
  assert.equal(liveStatus(live({ state: "idle", activityAt: undefined })), null);
});

// Settled belongs to the same list; keep it in this suite so npm test's
// explicit file list runs these model checks without changing package scripts.

const settleNow = Date.parse("2026-12-19T12:00:00Z");
const day = 86_400_000;

test("manual settle records a quiet chat and does not change the input", () => {
  const before = [{ id: "other", settledAt: 10 }];
  const entries = settleChat(before, "t1", settleNow);
  assert.deepEqual(before, [{ id: "other", settledAt: 10 }]);
  assert.deepEqual(entries, [...before, { id: "t1", settledAt: settleNow }]);
  assert.equal(isChatSettled(live({ state: "done", activityAt: new Date(settleNow).toISOString() }), entries), true);
  assert.equal(isChatSettled(live({ state: "idle" }), entries), true);
  assert.equal(canSettleChat(live({ state: "active" })), false);
  assert.equal(canSettleChat(live({ state: "attention" })), false);
  assert.equal(settleChat(entries, "t1", settleNow + 1).length, 2);
});

test("auto-settle defaults to exactly three idle days, including an open list's clock tick", () => {
  assert.equal(AUTO_SETTLE_DAYS, 3);
  const chat = live({ state: "done", activityAt: new Date(settleNow - 3 * day).toISOString() });
  assert.deepEqual(reconcileSettledChats([], [chat], settleNow - 1), []);
  const entries = reconcileSettledChats([], [chat], settleNow);
  assert.deepEqual(entries, [{ id: "t1", settledAt: settleNow }]);
  assert.deepEqual(reconcileSettledChats(entries, [chat], settleNow + day), entries);
  assert.equal(isChatSettled(chat, entries), true);
});

test("idle days are configurable; missing, invalid, recent and future activity stays visible", () => {
  const old = live({ state: "idle", activityAt: new Date(settleNow - day).toISOString() });
  assert.equal(reconcileSettledChats([], [old], settleNow, 1).length, 1);
  assert.equal(reconcileSettledChats([], [old], settleNow, 2).length, 0);
  for (const activityAt of [undefined, "bad", new Date(settleNow + day).toISOString()]) {
    assert.deepEqual(reconcileSettledChats([], [live({ state: "done", activityAt })], settleNow), []);
  }
});

test("attention and working chats never auto-settle, however old their activity", () => {
  const activityAt = new Date(settleNow - 10 * day).toISOString();
  const chats = [live({ state: "attention", activityAt }), live({ terminalId: "t2", state: "active", activityAt })];
  assert.deepEqual(reconcileSettledChats([], chats, settleNow), []);
});

test("a settled chat wakes on newer activity; equal timestamps stay settled", () => {
  const entries = [{ id: "t1", settledAt: settleNow }];
  const same = live({ state: "idle", activityAt: new Date(settleNow).toISOString() });
  const newer = { ...same, activityAt: new Date(settleNow + 1).toISOString() };
  assert.equal(isChatSettled(same, entries), true);
  assert.equal(isChatSettled(newer, entries), false);
  assert.deepEqual(reconcileSettledChats(entries, [newer], settleNow + 1), []);
});

test("a working or needs-you state wakes even without activity, and stays awake after returning idle", () => {
  const entries = [{ id: "t1", settledAt: settleNow }];
  for (const state of ["active", "attention"] as const) {
    const chat = live({ state, activityAt: undefined });
    assert.equal(isChatSettled(chat, entries), false);
    const awake = reconcileSettledChats(entries, [chat], settleNow);
    assert.deepEqual(awake, []);
    assert.equal(isChatSettled({ ...chat, state: "idle" }, awake), false);
  }
});

test("settled normalization ignores corrupt entries and keeps the latest duplicate", () => {
  assert.deepEqual(normalizeSettledChats({ t1: 1 }), []);
  assert.deepEqual(normalizeSettledChats([null, "t1", {}, { id: " ", settledAt: 1 }, { id: "bad", settledAt: -1 }, { id: "bad", settledAt: Infinity }, { id: "bad", settledAt: "1" },
    { id: "t1", settledAt: 20 }, { id: "t1", settledAt: 10 }]), [{ id: "t1", settledAt: 20 }]);
  const unknown = [{ id: "not-hydrated-yet", settledAt: settleNow }];
  assert.deepEqual(reconcileSettledChats(unknown, [], settleNow), unknown);
});

test("settled persistence is isolated by workdesk and tolerates malformed or blocked storage", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    } });
    saveSettledChats("desk/a", [{ id: "same", settledAt: 12 }]);
    saveSettledChats("desk/b", [{ id: "same", settledAt: 34 }]);
    assert.deepEqual(loadSettledChats("desk/a"), [{ id: "same", settledAt: 12 }]);
    assert.deepEqual(loadSettledChats("desk/b"), [{ id: "same", settledAt: 34 }]);
    assert.deepEqual(loadSettledChats("empty"), []);
    values.set([...values.keys()][0], "not json");
    assert.deepEqual(loadSettledChats("desk/a"), []);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw Error("blocked"); } });
    assert.deepEqual(loadSettledChats("desk/a"), []);
    assert.doesNotThrow(() => saveSettledChats("desk/a", []));
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("threadAge formats recent times as now/minutes/hours and older times cleanly", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  assert.equal(threadAge(undefined, now), "");
  assert.equal(threadAge("not-a-date", now), "");
  assert.equal(threadAge("2026-12-20T11:59:40Z", now), "now");
  assert.equal(threadAge("2026-12-20T11:48:00Z", now), "12m");
  assert.equal(threadAge("2026-12-20T09:00:00Z", now), "3h");
  assert.ok(threadAge("2026-12-18T12:00:00Z", now).length > 0);
  assert.ok(threadAge("2026-11-01T12:00:00Z", now).length > 0);
});

test("formatShortModel and threadModelLabel resolve concise model names and fallback cleanly", () => {
  assert.equal(formatShortModel("claude-opus-5-5-20261101"), "Opus 5.5");
  assert.equal(formatShortModel("anthropic/claude-sonnet-4-6"), "Sonnet 4.6");
  assert.equal(formatShortModel("gpt-5.4"), "GPT-5.4");
  assert.equal(formatShortModel("openai/gpt-5.3-codex"), "GPT-5.3 Codex");
  assert.equal(formatShortModel("gemini-3.1-pro-preview"), "Gemini 3.1 Pro");
  assert.equal(formatShortModel("o4-mini"), "o4-mini");
  assert.equal(
    threadModelLabel({
      transcript: {
        model: "claude-opus-5-5",
        settings: { model: null, effort: null, mode: null },
        capabilities: {
          models: [{ id: "claude-opus-5-5", label: "Claude Opus 5.5", short: "Opus 5.5", efforts: [] }],
          modes: [],
        },
      },
      fallbackAgent: "Claude Code",
    }),
    "Opus 5.5",
  );
  assert.equal(threadModelLabel({ transcript: null, fallbackAgent: "Codex" }), "Codex");
});

test("threadLastSnippet and threadLastActivityAt pull the latest reply text and timestamp", () => {
  const transcript = {
    messages: [
      { id: "m1", role: "user" as const, text: "Check mobile PRs", at: "2026-12-20T10:00:00Z" },
      { id: "m2", role: "assistant" as const, parts: [{ type: "text" as const, key: "p1", done: true, text: "All three PRs merged cleanly.\nReady for review." }] },
    ],
  };
  assert.equal(threadLastSnippet(transcript), "All three PRs merged cleanly. Ready for review.");
  assert.equal(threadLastActivityAt(undefined, transcript), "2026-12-20T10:00:00Z");
  assert.equal(threadLastActivityAt("2026-12-20T11:00:00Z", transcript), "2026-12-20T11:00:00Z");
});
