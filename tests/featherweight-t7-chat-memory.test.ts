import { after, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import type { ChatEvent } from "../shared/chat-events";
import type { ChatEventItem } from "../shared/chat-event-batch";
import {
  EMPTY_TRANSCRIPT,
  MAX_TOOL_OUTPUT_CHARS,
  estimateTranscriptBytes,
  reduceChat,
  replayChat,
  type ChatTranscript,
} from "../shared/chat-transcript";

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

let resizeConstructed = 0;
let resizeDisconnected = 0;
let activeResizeObservers = 0;

class TrackedResizeObserver {
  private disconnected = false;
  constructor(_cb: ResizeObserverCallback) {
    resizeConstructed++;
    activeResizeObservers++;
  }
  observe() {}
  unobserve() {}
  disconnect() {
    if (!this.disconnected) {
      this.disconnected = true;
      resizeDisconnected++;
      activeResizeObservers--;
    }
  }
}

class MockIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let activeMutationObservers = 0;
const BaseMutationObserver = w.MutationObserver;
class TrackedMutationObserver extends BaseMutationObserver {
  private observing = false;
  override observe(target: Node, options?: MutationObserverInit): void {
    if (!this.observing) {
      this.observing = true;
      activeMutationObservers++;
    }
    super.observe(target, options);
  }
  override disconnect(): void {
    if (this.observing) {
      this.observing = false;
      activeMutationObservers--;
    }
    super.disconnect();
  }
}

Object.assign(w, {
  ResizeObserver: TrackedResizeObserver,
  IntersectionObserver: MockIntersectionObserver,
  MutationObserver: TrackedMutationObserver,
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

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const {
  useManagerChatStore,
  aboutChats,
  loadChat,
  retainChat,
  MAX_CHAT_TRANSCRIPT_BYTES,
  MAX_CHAT_TRANSCRIPT_MESSAGES,
  MAX_INACTIVE_CHATS,
} = await import("../src/stores/managerChatStore.ts");
const { useJobBarUi, forgetJobBarUi } = await import("../src/toolbar/chat/useJobBar.ts");
const { toThreadMessages } = await import("../src/toolbar/chat/threadMessages.ts");
const { LazyMessages } = await import("../src/toolbar/chat/lazyMessages.ts");
const { ChatIdContext, ViewedImageCard } = await import("../src/toolbar/chat/ViewedImageCard.tsx");
const { ChatThread, MOST_SHOWN, LONGEST_SHOWN, MAX_SHOWN_BYTES, getLastShownCacheStats } = await import("../src/toolbar/chat/ChatThread.tsx");
const { SessionChatBody } = await import("../src/toolbar/chat/SessionChat.tsx");

const roots: Array<{ unmount: () => void }> = [];
after(async () => {
  await act(async () => roots.forEach((r) => r.unmount()));
  dom.window.close();
});

function clearChatStore(): void {
  const ids = Object.keys(useManagerChatStore.getState().transcripts);
  for (const id of ids) useManagerChatStore.getState().drop(id);
  useManagerChatStore.setState({ transcripts: {}, earlyAsks: {}, pendingMoves: {}, notes: {} });
  useJobBarUi.setState({ open: {}, showAll: {}, dismissed: {} });
}

test("A1: reducer clears inputJson on block_done, caps tool_result output at 64 KiB, and toThreadMessages avoids eager argsText", () => {
  const bigInput = JSON.stringify({ file_path: "/repo/big.ts", content: "a".repeat(100 * 1024) });
  const bigOutput = "b".repeat(100 * 1024);

  const t = replayChat([
    { kind: "user_message", id: "u1", text: "edit big file", at: "2026-12-29T00:00:00Z" },
    { kind: "block_start", key: "k1", block: "tool", toolCallId: "c1", toolName: "Write" },
    { kind: "tool_input_delta", key: "k1", json: bigInput },
    { kind: "block_done", key: "k1" },
    { kind: "tool_result", toolCallId: "c1", isError: false, output: bigOutput },
    { kind: "turn_ended", outcome: "success" },
  ]);

  const reply = t.messages[1];
  assert.equal(reply.role, "assistant");
  const part = reply.parts[0];
  assert.equal(part.type, "tool");
  assert.equal(part.inputJson, "", "inputJson must be cleared once input parses cleanly");
  assert.equal((part.input as { file_path: string }).file_path, "/repo/big.ts");
  assert.ok(part.output !== undefined && part.output.length <= MAX_TOOL_OUTPUT_CHARS);
  assert.match(part.output!, /\[truncated for memory budget\]$/);

  const thread = toThreadMessages(t.messages);
  const threadPart = thread[1].content[0];
  assert.equal(threadPart.type, "tool-call");
  assert.equal(threadPart.argsText, "", "toThreadMessages must not eagerly JSON.stringify(part.input)");

  // Malformed JSON keeps raw inputJson when parsing fails.
  const broken = replayChat([
    { kind: "block_start", key: "k2", block: "tool", toolCallId: "c2", toolName: "Bash" },
    { kind: "tool_input_delta", key: "k2", json: '{"command":"unterminated' },
    { kind: "block_done", key: "k2" },
  ]);
  const brokenPart = broken.messages[0].role === "assistant" ? broken.messages[0].parts[0] : null;
  assert.ok(brokenPart && brokenPart.type === "tool");
  assert.equal(brokenPart.input, undefined);
  assert.equal(brokenPart.inputJson, '{"command":"unterminated');
});

test("A1: 1,000 tool calls with 100 KiB inputs/outputs across 8 chats stay under per-chat & global LRU budgets and re-hydrate cleanly", async () => {
  clearChatStore();
  const payload100K = "x".repeat(100 * 1024);
  const inputJson100K = JSON.stringify({ file_path: "/repo/file.ts", data: payload100K });
  const chatIds = Array.from({ length: 8 }, (_, i) => `stress-chat-${i}`);
  const store = useManagerChatStore.getState();

  // Feed 1,000 tool calls (125 per chat across 8 chats) via applyAll.
  let seq = 1;
  for (let call = 0; call < 1_000; call++) {
    const chatIdx = Math.floor(call / 125);
    const terminalId = chatIds[chatIdx];
    const key = `k-${call}`;
    const callId = `c-${call}`;
    const batch: ChatEventItem[] = [
      { terminalId, seq: seq++, event: { kind: "user_message", id: `u-${call}`, text: `Turn ${call}`, at: "2026-12-29T00:00:00Z" } },
      { terminalId, seq: seq++, event: { kind: "block_start", key, block: "tool", toolCallId: callId, toolName: "Read" } },
      { terminalId, seq: seq++, event: { kind: "tool_input_delta", key, json: inputJson100K } },
      { terminalId, seq: seq++, event: { kind: "block_done", key } },
      { terminalId, seq: seq++, event: { kind: "tool_result", toolCallId: callId, isError: false, output: payload100K } },
      { terminalId, seq: seq++, event: { kind: "turn_ended", outcome: "success" } },
    ];
    store.applyAll(batch);
  }

  const { transcripts } = useManagerChatStore.getState();
  const keptIds = Object.keys(transcripts);
  assert.equal(keptIds.length, MAX_INACTIVE_CHATS, "only 4 MRU inactive chats should remain");
  assert.deepEqual(keptIds.sort(), chatIds.slice(-MAX_INACTIVE_CHATS).sort());

  let totalBytes = 0;
  for (const id of keptIds) {
    const t = transcripts[id];
    const bytes = estimateTranscriptBytes(t);
    totalBytes += bytes;
    assert.ok(bytes <= MAX_CHAT_TRANSCRIPT_BYTES, `${id} bytes ${bytes} exceeded cap ${MAX_CHAT_TRANSCRIPT_BYTES}`);
    assert.ok(t.messages.length <= MAX_CHAT_TRANSCRIPT_MESSAGES);
    assert.ok((t.evictedCount ?? 0) > 0, `${id} should record evictedCount`);
    for (const msg of t.messages) {
      if (msg.role !== "assistant") continue;
      for (const part of msg.parts) {
        if (part.type !== "tool") continue;
        assert.equal(part.inputJson, "", `${id} tool ${part.callId} retained inputJson`);
        if (part.output !== undefined) assert.ok(part.output.length <= MAX_TOOL_OUTPUT_CHARS);
      }
    }
  }
  assert.ok(totalBytes <= MAX_INACTIVE_CHATS * MAX_CHAT_TRANSCRIPT_BYTES);

  // Evicted inactive chat seamlessly re-hydrates via loadChat({ keep: true }) from main.
  const evictedId = chatIds[0];
  assert.equal(evictedId in useManagerChatStore.getState().transcripts, false);
  let snapshotCalls = 0;
  const restoredEvents: ChatEvent[] = [
    { kind: "user_message", id: "u-restored", text: "back on desk 1", at: "2026-12-29T00:01:00Z" },
    { kind: "block_start", key: "r1", block: "text" },
    { kind: "text_delta", key: "r1", text: "Welcome back!" },
    { kind: "block_done", key: "r1" },
    { kind: "turn_ended", outcome: "success" },
  ];
  (window as unknown as { feynest: unknown }).feynest = {
    chat: {
      snapshot: async (id: string) => {
        snapshotCalls++;
        assert.equal(id, evictedId);
        return { running: false, sessionId: "sess-restored", events: restoredEvents, seq: 1 };
      },
    },
  };
  await loadChat(evictedId, { keep: true });
  assert.equal(snapshotCalls, 1);
  assert.deepEqual(useManagerChatStore.getState().transcripts[evictedId], replayChat(restoredEvents));

  // Active (retained) chats are never evicted while inactive chats beyond 4 are evicted.
  clearChatStore();
  const releaseActive = retainChat("pinned-active");
  try {
    useManagerChatStore.getState().applyAll([
      { terminalId: "pinned-active", event: { kind: "user_message", id: "u0", text: "pinned", at: "2026-12-29T00:00:00Z" } },
      { terminalId: "pinned-active", event: { kind: "turn_ended", outcome: "success" } },
    ]);
    // Give one inactive chat a pending approval to confirm asks survive eviction via earlyAsks.
    useManagerChatStore.getState().applyAll([
      { terminalId: "inactive-ask", event: { kind: "approval_request", requestId: "req-1", toolName: "Bash", input: { command: "ls" } } },
    ]);
    for (let i = 0; i < 6; i++) {
      useManagerChatStore.getState().applyAll([
        { terminalId: `inactive-${i}`, event: { kind: "user_message", id: `u-${i}`, text: `msg ${i}`, at: "2026-12-29T00:00:00Z" } },
        { terminalId: `inactive-${i}`, event: { kind: "turn_ended", outcome: "success" } },
      ]);
    }
    const state = useManagerChatStore.getState();
    assert.ok("pinned-active" in state.transcripts, "retained active chat must stay loaded");
    assert.equal(Object.keys(state.transcripts).length, 1 + MAX_INACTIVE_CHATS);
    assert.equal("inactive-ask" in state.transcripts, false, "oldest inactive chat evicted");
    assert.equal(state.earlyAsks["inactive-ask"]?.approvals.length, 1, "evicted chat preserves pending asks in earlyAsks");
  } finally {
    releaseActive();
  }
});

test("A1: single oversized assistant turn with 80 x 100 KiB tool calls is compacted under per-chat byte cap", () => {
  clearChatStore();
  const payload = "z".repeat(100 * 1024);
  const inputJson = JSON.stringify({ file_path: "/repo/a.ts", content: payload });
  const terminalId = "giant-turn";
  const events: ChatEventItem[] = [
    { terminalId, event: { kind: "user_message", id: "u1", text: "do a huge refactor", at: "2026-12-29T00:00:00Z" } },
  ];
  for (let i = 0; i < 80; i++) {
    events.push(
      { terminalId, event: { kind: "block_start", key: `k${i}`, block: "tool", toolCallId: `c${i}`, toolName: "Write" } },
      { terminalId, event: { kind: "tool_input_delta", key: `k${i}`, json: inputJson } },
      { terminalId, event: { kind: "block_done", key: `k${i}` } },
      { terminalId, event: { kind: "tool_result", toolCallId: `c${i}`, isError: false, output: payload } },
    );
  }
  useManagerChatStore.getState().applyAll(events);
  const transcript = useManagerChatStore.getState().transcripts[terminalId];
  assert.ok(transcript);
  const bytes = estimateTranscriptBytes(transcript);
  assert.ok(bytes <= MAX_CHAT_TRANSCRIPT_BYTES, `single giant turn bytes ${bytes} exceeded cap ${MAX_CHAT_TRANSCRIPT_BYTES}`);
});

test("A1 & A7: drop() clears transcripts, notes, pendingMoves, earlyAsks, and useJobBarUi", () => {
  clearChatStore();
  const id = "closing-chat";
  const store = useManagerChatStore.getState();
  store.apply(id, { kind: "user_message", id: "u1", text: "hello", at: "2026-12-29T00:00:00Z" });
  store.leaveNote(id, "Undo summary");
  store.setPendingMove(id, "terminal");
  useJobBarUi.getState().setOpen(id, true);
  useJobBarUi.getState().setShowAll(id, true);
  useJobBarUi.getState().dismiss(id, ["job-1"]);

  assert.ok(id in useManagerChatStore.getState().transcripts);
  assert.ok(id in useManagerChatStore.getState().notes);
  assert.ok(id in useJobBarUi.getState().open);
  assert.ok(id in useJobBarUi.getState().showAll);
  assert.ok(id in useJobBarUi.getState().dismissed);

  useManagerChatStore.getState().drop(id);

  assert.equal(id in useManagerChatStore.getState().transcripts, false);
  assert.equal(id in useManagerChatStore.getState().notes, false);
  assert.equal(id in useManagerChatStore.getState().pendingMoves, false);
  assert.equal(id in useManagerChatStore.getState().earlyAsks, false);
  assert.equal(id in useJobBarUi.getState().open, false);
  assert.equal(id in useJobBarUi.getState().showAll, false);
  assert.equal(id in useJobBarUi.getState().dismissed, false);

  // Also test note-only drop (no transcript present) and direct forgetJobBarUi.
  useManagerChatStore.getState().leaveNote("note-only", "draft");
  useManagerChatStore.getState().drop("note-only");
  assert.equal("note-only" in useManagerChatStore.getState().notes, false);

  useJobBarUi.getState().setOpen("jb-direct", true);
  forgetJobBarUi("jb-direct");
  assert.equal("jb-direct" in useJobBarUi.getState().open, false);

  // aboutChats keeps reference stability when summaries don't change without pinning old transcript maps.
  const rows = aboutChats((t) => ({ count: t.messages.length }));
  const tA = replayChat([{ kind: "user_message", id: "u1", text: "a", at: "2026-12-29T00:00:00Z" }]);
  const first = rows({ transcripts: { a: tA } });
  const second = rows({ transcripts: { a: { ...tA } } });
  assert.equal(second, first);
});

test("A3: LazyMessages cleanup disconnects ResizeObserver & clears messages, and idle rest caps pre-rendering to visible ±1 viewport", async () => {
  const beforeConstructed = resizeConstructed;
  const beforeDisconnected = resizeDisconnected;
  const beforeActive = activeResizeObservers;

  const viewport = document.createElement("div");
  Object.defineProperty(viewport, "clientHeight", { value: 800, configurable: true });
  viewport.getBoundingClientRect = () => ({ top: 0, bottom: 800, left: 0, right: 600, width: 600, height: 800, x: 0, y: 0, toJSON() {} });

  const lazy = new LazyMessages("lazy-test-chat");
  const sampleMessages = toThreadMessages([
    { role: "user", id: "far-1", text: "far above", at: "2026-12-29T00:00:00Z" },
    { role: "user", id: "near-1", text: "within 1 viewport", at: "2026-12-29T00:00:00Z" },
    { role: "user", id: "vis-1", text: "in view", at: "2026-12-29T00:00:00Z" },
  ]);
  lazy.show(sampleMessages, 0);

  const drawnIds = new Set<string>();
  const makeEl = (id: string, top: number, bottom: number) => {
    const el = document.createElement("div");
    el.dataset.msgId = id;
    el.getBoundingClientRect = () => ({ top, bottom, left: 0, right: 600, width: 600, height: bottom - top, x: 0, y: top, toJSON() {} });
    return el;
  };

  const farEl = makeEl("far-1", -2400, -2300); // outside [-800, 1600]
  const nearEl = makeEl("near-1", -400, -300); // inside [-800, 1600]
  const belowFarEl = makeEl("below-far", 2400, 2500); // outside [-800, 1600]

  const unwait1 = lazy.wait("far-1", farEl, () => drawnIds.add("far-1"));
  const unwait2 = lazy.wait("near-1", nearEl, () => drawnIds.add("near-1"));
  const unwait3 = lazy.wait("below-far", belowFarEl, () => drawnIds.add("below-far"));

  const detach = lazy.attach(viewport);
  assert.ok(resizeConstructed > beforeConstructed, "ResizeObserver created on attach");

  // Wait for REST_MS (600ms) + idle tick.
  await new Promise((r) => setTimeout(r, 850));
  assert.equal(drawnIds.has("near-1"), true, "waiting message within ±1 viewport should pre-render on idle");
  assert.equal(drawnIds.has("far-1"), false, "far historical message above ±1 viewport must not eagerly mount");
  assert.equal(drawnIds.has("below-far"), false, "far message below ±1 viewport must not eagerly mount");

  detach();
  unwait1();
  unwait2();
  unwait3();

  assert.equal(resizeDisconnected - beforeDisconnected, resizeConstructed - beforeConstructed, "attach cleanup must disconnect ResizeObserver");
  assert.equal(activeResizeObservers, beforeActive, "no leaked active ResizeObservers");
  assert.equal((lazy as unknown as { sizes: unknown }).sizes, null);
  assert.deepEqual((lazy as unknown as { messages: unknown[] }).messages, []);
});

test("A3: ChatThread cache caps, lazy PlainToolRow args formatting, T-157 selection survival, and showEarlier MutationObserver cleanup", async () => {
  assert.equal(MOST_SHOWN, 80);
  assert.equal(LONGEST_SHOWN, 8_000);
  assert.equal(MAX_SHOWN_BYTES, 2 * 1024 * 1024);

  // Build 60 turns (120 messages) so "Show earlier" is rendered and hidden messages aren't mapped eagerly.
  const events: ChatEvent[] = [];
  for (let i = 0; i < 60; i++) {
    events.push(
      { kind: "user_message", id: `u-${i}`, text: `Prompt ${i}`, at: "2026-12-29T00:00:00Z" },
      { kind: "block_start", key: `t-${i}`, block: "tool", toolCallId: `tc-${i}`, toolName: "Read" },
      { kind: "tool_input_delta", key: `t-${i}`, json: JSON.stringify({ file_path: `/repo/file-${i}.ts`, line: i }) },
      { kind: "block_done", key: `t-${i}` },
      { kind: "tool_result", toolCallId: `tc-${i}`, isError: false, output: `content ${i}` },
      { kind: "block_start", key: `txt-${i}`, block: "text" },
      { kind: "text_delta", key: `txt-${i}`, text: `Reply ${i} paragraph text` },
      { kind: "block_done", key: `txt-${i}` },
      { kind: "turn_ended", outcome: "success" },
    );
  }
  const transcript = replayChat(events);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);

  await act(async () => {
    root.render(
      createElement(ChatThread, {
        chatId: "thread-test",
        transcript,
        agent: "claude",
        onSend: async () => {},
        onCancel: async () => {},
      }),
    );
  });

  // Only the visible page (40 messages) is mounted initially.
  assert.equal(host.querySelectorAll("[data-msg-id]").length, 40);

  // Expand the last tool row and confirm args are formatted lazily from props.args even though argsText is "".
  const toolButton = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("file-59.ts"));
  assert.ok(toolButton, "latest tool row should be present");
  assert.equal(host.querySelectorAll(".tc-tool-payload-field").length, 0, "collapsed tool rows do not build payload fields");
  await act(async () => {
    toolButton.click();
  });
  const lineField = [...host.querySelectorAll(".tc-tool-payload-field")].find((field) => field.querySelector("dt")?.textContent === "line");
  assert.equal(lineField?.querySelector("dd")?.textContent, "59", "expanding lazily builds structured args from props.args");

  // Verify T-157 selection survival during live streaming updates in TextPart.
  const streamEvents: ChatEvent[] = [
    { kind: "user_message", id: "u-stream", text: "stream", at: "2026-12-29T00:00:00Z" },
    { kind: "block_start", key: "s1", block: "text" },
    { kind: "text_delta", key: "s1", text: "Selectable words in streaming reply" },
  ];
  await act(async () => {
    root.render(
      createElement(ChatThread, {
        chatId: "stream-sel",
        transcript: replayChat(streamEvents),
        agent: "claude",
        onSend: async () => {},
        onCancel: async () => {},
      }),
    );
  });
  const para = host.querySelector(".tc-chat-md p");
  assert.ok(para?.firstChild);
  const textNode = para.firstChild as Text;
  const sel = document.getSelection()!;
  sel.setBaseAndExtent(textNode, 0, textNode, 10);
  assert.equal(sel.toString(), "Selectable");

  await act(async () => {
    root.render(
      createElement(ChatThread, {
        chatId: "stream-sel",
        transcript: replayChat([...streamEvents, { kind: "text_delta", key: "s1", text: " and even more text appended." }]),
        agent: "claude",
        onSend: async () => {},
        onCancel: async () => {},
      }),
    );
  });
  assert.equal(sel.toString(), "Selectable", "T-157: active selection must survive streaming TextPart updates");
  assert.equal(sel.anchorNode, textNode);

  // Click "Show earlier" then unmount; verify every MutationObserver created during the mount is disconnected.
  const observersBeforeMount = activeMutationObservers;
  const host2 = document.body.appendChild(document.createElement("div"));
  const root2 = createRoot(host2);
  roots.push(root2);
  await act(async () => {
    root2.render(
      createElement(ChatThread, {
        chatId: "earlier-test",
        transcript,
        agent: "claude",
        onSend: async () => {},
        onCancel: async () => {},
      }),
    );
  });
  const earlierBtn = [...host2.querySelectorAll("button")].find((b) => b.textContent?.toLowerCase().includes("earlier"));
  assert.ok(earlierBtn, "Show earlier button should exist");
  await act(async () => {
    earlierBtn.click();
  });
  await act(async () => {
    root2.unmount();
  });
  assert.equal(activeMutationObservers, observersBeforeMount, "showEarlier MutationObserver must disconnect cleanly on unmount");
  host2.remove();

  // Verify lastShown HTML cache respects MOST_SHOWN (80) and MAX_SHOWN_BYTES (2 MiB) on unmount.
  const cacheEvents: ChatEvent[] = [];
  for (let i = 0; i < 100; i++) {
    cacheEvents.push(
      { kind: "user_message", id: `cu-${i}`, text: `q ${i}`, at: "2026-12-29T00:00:00Z" },
      { kind: "block_start", key: `ck-${i}`, block: "text" },
      { kind: "text_delta", key: `ck-${i}`, text: `Entry ${i}: ${"markdown text ".repeat(350)}` },
      { kind: "block_done", key: `ck-${i}` },
      { kind: "turn_ended", outcome: "success" },
    );
  }
  const cacheTranscript = replayChat(cacheEvents);
  const cacheHost = document.body.appendChild(document.createElement("div"));
  const cacheRoot = createRoot(cacheHost);
  roots.push(cacheRoot);
  await act(async () => {
    cacheRoot.render(
      createElement(ChatThread, {
        chatId: "cache-test",
        transcript: cacheTranscript,
        agent: "claude",
        onSend: async () => {},
        onCancel: async () => {},
      }),
    );
  });
  await act(async () => {
    cacheRoot.unmount();
  });
  cacheHost.remove();
  const cacheStats = getLastShownCacheStats();
  assert.ok(cacheStats.size <= MOST_SHOWN, `lastShown size ${cacheStats.size} exceeded ${MOST_SHOWN}`);
  assert.ok(cacheStats.bytes <= MAX_SHOWN_BYTES, `lastShown bytes ${cacheStats.bytes} exceeded ${MAX_SHOWN_BYTES}`);

  await act(async () => {
    root.unmount();
  });
  host.remove();
});

test("A2: ViewedImageCard uses loading=lazy decoding=async and optional thumbUrl inline while keeping full url in modal", async () => {
  const thumbUrl = "tc-attachment://viewed/img-42?thumb=440";
  const fullUrl = "tc-attachment://viewed/img-42";
  (window as unknown as { feynest: unknown }).feynest = {
    chat: {
      viewedImage: async () => ({
        status: "ok",
        id: "img-42",
        name: "screen.png",
        path: "/tmp/screen.png",
        drawable: true,
        thumbUrl,
      }),
      quickLookViewedImage: async () => {},
    },
  };

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);

  await act(async () => {
    root.render(
      createElement(
        ChatIdContext.Provider,
        { value: "chat-img" },
        createElement(ViewedImageCard, {
          toolCallId: "tc-img",
          path: "/tmp/screen.png",
          running: false,
          fallback: createElement("span", null, "fallback"),
        }),
      ),
    );
  });

  const inlineImg = host.querySelector<HTMLImageElement>('[data-viewed-image="ok"] img');
  assert.ok(inlineImg, "inline viewed image should render");
  assert.equal(inlineImg.getAttribute("loading"), "lazy");
  assert.equal(inlineImg.getAttribute("decoding"), "async");
  assert.equal(inlineImg.getAttribute("src"), thumbUrl);

  // The frame hugs the picture: a column stretches its children, so a long file name left blank space beside it. And the whole picture shows, uncropped.
  const card = inlineImg.closest('[data-viewed-image="ok"]')?.parentElement;
  assert.ok(card?.classList.contains("items-start"), "the picture's frame must not stretch to its file name");
  assert.ok(inlineImg.classList.contains("object-contain"), "the picture must not be cropped");

  // Open AttachmentViewer modal: modal must receive full-res URL, not thumbUrl.
  const openBtn = host.querySelector<HTMLButtonElement>('[data-viewed-image="ok"]');
  assert.ok(openBtn);
  await act(async () => {
    openBtn.click();
  });

  const modalImg = document.body.querySelector<HTMLImageElement>('[role="dialog"] img');
  assert.ok(modalImg, "AttachmentViewer modal image should render");
  assert.equal(modalImg.getAttribute("src"), fullUrl);

  await act(async () => {
    root.unmount();
  });
  host.remove();
});

test("A7: mounting 50 MemoryToolCards registers only ONE window.feynest.memory.onStoreChanged IPC listener and cleans up on unmount", async () => {
  let listenerAdds = 0;
  let listenerRemoves = 0;
  let activeListeners = 0;
  let noteStatusCalls = 0;
  const listeners = new Set<() => void>();
  let currentStatus: "active" | "outdated" = "active";

  (window as unknown as { feynest: unknown }).feynest = {
    memory: {
      noteStatus: async () => {
        noteStatusCalls++;
        return currentStatus;
      },
      onStoreChanged: (cb: () => void) => {
        listenerAdds++;
        activeListeners++;
        listeners.add(cb);
        return () => {
          if (listeners.delete(cb)) {
            listenerRemoves++;
            activeListeners--;
          }
        };
      },
      act: async () => ({ ok: true }),
    },
  };

  // Build 1 turn with 50 mcp__feynest__remember tool calls (all stay visible even while folded).
  const events: ChatEvent[] = [
    { kind: "user_message", id: "u-mem", text: "save 50 notes", at: "2026-12-29T00:00:00Z" },
  ];
  for (let i = 0; i < 50; i++) {
    const filePath = `/tmp/mem/note-${i}.md`;
    events.push(
      { kind: "block_start", key: `m-${i}`, block: "tool", toolCallId: `mc-${i}`, toolName: "mcp__feynest__remember" },
      { kind: "block_done", key: `m-${i}`, input: { name: `note-${i}`, description: `Note ${i}`, scope: "folder" } },
      {
        kind: "tool_result",
        toolCallId: `mc-${i}`,
        isError: false,
        output: JSON.stringify({ ok: true, action: "add", scope: "folder", name: `note-${i}`, status: "active", filePath }),
      },
    );
  }
  events.push({ kind: "turn_ended", outcome: "success" });

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);

  await act(async () => {
    root.render(
      createElement(ChatThread, {
        chatId: "mem-chat",
        transcript: replayChat(events),
        agent: "claude",
        onSend: async () => {},
        onCancel: async () => {},
      }),
    );
  });

  // Confirm all 50 MemoryToolCards rendered with only 1 shared IPC subscription.
  assert.match(host.textContent ?? "", /Note 0/);
  assert.match(host.textContent ?? "", /Note 49/);
  assert.equal(listenerAdds, 1, "50 MemoryToolCards must share ONE onStoreChanged IPC listener");
  assert.equal(activeListeners, 1);
  assert.equal(noteStatusCalls, 50);

  // Triggering the shared store-changed event refreshes all 50 cards.
  currentStatus = "outdated";
  await act(async () => {
    for (const cb of listeners) cb();
    await Promise.resolve();
  });
  assert.equal(noteStatusCalls, 100);

  // Unmounting tears down the single shared listener cleanly.
  await act(async () => {
    root.unmount();
  });
  assert.equal(listenerRemoves, 1);
  assert.equal(activeListeners, 0);
  host.remove();
});

test("Blocker 1: running & pending-move chats are never evicted; post-eviction events never fabricate partial transcripts and capture new asks", async () => {
  clearChatStore();
  const store = useManagerChatStore.getState();

  // Seed 1 running chat, 1 pending-move chat, and 1 idle chat that will be evicted.
  store.applyAll([
    { terminalId: "running-bg", event: { kind: "user_message", id: "ur", text: "still running", at: "2026-12-29T00:00:00Z" } },
    { terminalId: "moving-bg", event: { kind: "user_message", id: "um", text: "moving", at: "2026-12-29T00:00:00Z" } },
    { terminalId: "moving-bg", event: { kind: "turn_ended", outcome: "success" } },
    { terminalId: "idle-victim", event: { kind: "user_message", id: "uv", text: "victim", at: "2026-12-29T00:00:00Z" } },
    { terminalId: "idle-victim", event: { kind: "turn_ended", outcome: "success" } },
  ]);
  store.setPendingMove("moving-bg", "terminal");

  // Push 5 newer idle chats to trigger LRU eviction.
  for (let i = 0; i < 5; i++) {
    store.applyAll([
      { terminalId: `newer-idle-${i}`, event: { kind: "user_message", id: `un-${i}`, text: `idle ${i}`, at: "2026-12-29T00:00:00Z" } },
      { terminalId: `newer-idle-${i}`, event: { kind: "turn_ended", outcome: "success" } },
    ]);
  }

  let state = useManagerChatStore.getState();
  assert.ok("running-bg" in state.transcripts, "running chat must be exempt from LRU eviction");
  assert.ok("moving-bg" in state.transcripts, "chat with pending move must be exempt from LRU eviction");
  assert.equal("idle-victim" in state.transcripts, false, "oldest idle chat should be evicted");

  // Background text/tool events arriving for the evicted chat must NOT fabricate a partial transcript.
  store.applyAll([
    { terminalId: "idle-victim", event: { kind: "block_start", key: "bg1", block: "text" } },
    { terminalId: "idle-victim", event: { kind: "text_delta", key: "bg1", text: "late background chunk" } },
  ]);
  assert.equal("idle-victim" in useManagerChatStore.getState().transcripts, false, "evicted chat must not get a broken partial transcript");

  // New approval_request and question_request on an evicted chat must be captured in earlyAsks and settle cleanly.
  store.applyAll([
    { terminalId: "idle-victim", event: { kind: "approval_request", requestId: "req-evicted", toolName: "Bash", input: { command: "echo hi" } } },
    {
      terminalId: "idle-victim",
      event: {
        kind: "question_request",
        requestId: "q-evicted",
        questions: [{ id: "q1", header: "Choice", question: "Proceed?", options: [{ label: "Yes" }], multiSelect: false, secret: false }],
      },
    },
  ]);
  state = useManagerChatStore.getState();
  assert.equal("idle-victim" in state.transcripts, false);
  assert.equal(state.earlyAsks["idle-victim"]?.approvals.length, 1);
  assert.equal(state.earlyAsks["idle-victim"]?.approvals[0].requestId, "req-evicted");
  assert.equal(state.earlyAsks["idle-victim"]?.questions.length, 1);
  assert.equal(state.earlyAsks["idle-victim"]?.questions[0].requestId, "q-evicted");

  store.applyAll([
    { terminalId: "idle-victim", event: { kind: "approval_settled", requestId: "req-evicted" } },
    { terminalId: "idle-victim", event: { kind: "question_settled", requestId: "q-evicted" } },
  ]);
  assert.equal("idle-victim" in useManagerChatStore.getState().earlyAsks, false, "settled asks must be cleared from earlyAsks");

  // If a viewer is attached when an event arrives on an evicted chat, applyAll triggers re-hydration.
  (window as unknown as { feynest: unknown }).feynest = {};
  const releaseViewer = retainChat("idle-victim");
  let rehydrated = 0;
  const fullEvents: ChatEvent[] = [
    { kind: "user_message", id: "uv", text: "victim", at: "2026-12-29T00:00:00Z" },
    { kind: "block_start", key: "bg1", block: "text" },
    { kind: "text_delta", key: "bg1", text: "full restored text" },
    { kind: "block_done", key: "bg1" },
    { kind: "turn_ended", outcome: "success" },
  ];
  (window as unknown as { feynest: unknown }).feynest = {
    chat: {
      snapshot: async () => {
        rehydrated++;
        return { running: false, sessionId: "s-victim", events: fullEvents, seq: 99 };
      },
    },
  };
  try {
    store.applyAll([{ terminalId: "idle-victim", event: { kind: "text_delta", key: "bg1", text: "trigger" }, seq: 100 }]);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(rehydrated, 1);
    assert.ok("idle-victim" in useManagerChatStore.getState().transcripts);
  } finally {
    releaseViewer();
  }
});

test("Blocker 2: retainChat re-hydrates evicted chats, drop()+stale release is token-safe, and SessionChatBody re-loads when terminalId changes", async () => {
  clearChatStore();
  const store = useManagerChatStore.getState();

  // 1) Evict "evicted-return", then retainChat() must auto-rehydrate from snapshot.
  for (let i = 0; i < 6; i++) {
    const id = i === 0 ? "evicted-return" : `filler-idle-${i}`;
    store.applyAll([
      { terminalId: id, event: { kind: "user_message", id: `u-${i}`, text: `hello ${i}`, at: "2026-12-29T00:00:00Z" } },
      { terminalId: id, event: { kind: "turn_ended", outcome: "success" } },
    ]);
  }
  assert.equal("evicted-return" in useManagerChatStore.getState().transcripts, false);

  const restoredEvents: ChatEvent[] = [
    { kind: "user_message", id: "u-0", text: "hello 0", at: "2026-12-29T00:00:00Z" },
    { kind: "block_start", key: "a0", block: "text" },
    { kind: "text_delta", key: "a0", text: "rehydrated via retainChat" },
    { kind: "block_done", key: "a0" },
    { kind: "turn_ended", outcome: "success" },
  ];
  let snapshotCount = 0;
  (window as unknown as { feynest: unknown }).feynest = {
    chat: {
      snapshot: async (id: string) => {
        snapshotCount++;
        return { running: true, sessionId: `sess-${id}`, events: restoredEvents, seq: 10 };
      },
      setDraftState: async () => {},
    },
    memory: {
      startedWith: async () => null,
      onStoreChanged: () => () => {},
    },
  };

  const releaseReturn = retainChat("evicted-return");
  try {
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(snapshotCount, 1, "retainChat on an evicted chat must trigger loadChat snapshot");
    assert.deepEqual(useManagerChatStore.getState().transcripts["evicted-return"], replayChat(restoredEvents));
  } finally {
    releaseReturn();
  }

  // 2) Token-safe retainChat: a stale release from before drop() must never unpin a fresh mount.
  clearChatStore();
  const staleRelease = retainChat("reused-term");
  useManagerChatStore.getState().drop("reused-term");
  useManagerChatStore.getState().hydrate("reused-term", [
    { kind: "user_message", id: "u-new", text: "new mount", at: "2026-12-29T00:00:00Z" },
    { kind: "turn_ended", outcome: "success" },
  ]);
  const freshRelease = retainChat("reused-term");
  try {
    // Calling the stale release must be a complete no-op on the new mount's token.
    staleRelease();
    for (let i = 0; i < 6; i++) {
      useManagerChatStore.getState().applyAll([
        { terminalId: `post-stale-${i}`, event: { kind: "user_message", id: `ps-${i}`, text: `idle ${i}`, at: "2026-12-29T00:00:00Z" } },
        { terminalId: `post-stale-${i}`, event: { kind: "turn_ended", outcome: "success" } },
      ]);
    }
    assert.ok("reused-term" in useManagerChatStore.getState().transcripts, "stale release after drop() must not decrement or unpin fresh mount");
  } finally {
    freshRelease();
  }

  // 3) SessionChatBody switching terminalId in place calls ensureManagerChat for the new terminalId.
  clearChatStore();
  const snapshotsRequested: string[] = [];
  (window as unknown as { feynest: unknown }).feynest = {
    chat: {
      snapshot: async (id: string) => {
        snapshotsRequested.push(id);
        return {
          running: true,
          sessionId: `sess-${id}`,
          events: [
            { kind: "user_message", id: `u-${id}`, text: `msg for ${id}`, at: "2026-12-29T00:00:00Z" },
            { kind: "turn_ended", outcome: "success" },
          ],
          seq: 1,
        };
      },
      setDraftState: async () => {},
    },
    memory: {
      startedWith: async () => null,
      onStoreChanged: () => () => {},
    },
  };

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(createElement(SessionChatBody, { terminalId: "session-A", agent: "claude" }));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(snapshotsRequested.includes("session-A"), "SessionChatBody should load initial terminalId");

  await act(async () => {
    root.render(createElement(SessionChatBody, { terminalId: "session-B", agent: "claude" }));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(snapshotsRequested.includes("session-B"), "SessionChatBody switching terminalId in place must call ensureManagerChat for the new id");

  await act(async () => {
    root.unmount();
  });
  host.remove();
});

test("Blocker 3: single-turn Pass 2/3 compaction preserves earlier running tool calls, in-flight streaming tool_input_delta, and unfinished text", () => {
  clearChatStore();
  const terminalId = "inflight-compact";
  const store = useManagerChatStore.getState();
  const medPayload = "m".repeat(1200);
  const medInput = { file_path: "/repo/settled.ts", data: medPayload };
  const earlyRunningInput = { command: "long-running-monitor", detail: "r".repeat(3000) };
  const streamingPrefix = `{"file_path":"/repo/live.ts","body":"${"s".repeat(3000)}`;
  const streamingText = `Live streaming text: ${"t".repeat(3500)}`;

  // Construct an assistant message with:
  // - 1 settled part before an earlier running tool call
  // - 1 earlier RUNNING tool call (index 1)
  // - 7,500 settled tool parts (~5.2 MiB even AFTER Pass 2 shrinks strings to 256 bytes -> forces Pass 3!)
  // - 1 in-flight streaming tool call receiving tool_input_delta (status: "running", input: undefined)
  // - 1 unsettled streaming text part (done: false)
  const parts: Array<import("../shared/chat-transcript").ChatPart> = [
    { type: "tool", key: "s-first", callId: "c-first", name: "Read", inputJson: "", input: medInput, status: "done", output: medPayload, subagentSteps: 0 },
    { type: "tool", key: "early-run", callId: "c-early-run", name: "Bash", inputJson: "", input: earlyRunningInput, status: "running", subagentSteps: 0 },
  ];
  for (let i = 0; i < 7_500; i++) {
    parts.push({
      type: "tool",
      key: `settled-${i}`,
      callId: `c-settled-${i}`,
      name: "Read",
      inputJson: "",
      input: medInput,
      status: "done",
      output: medPayload,
      subagentSteps: 0,
    });
  }
  parts.push(
    { type: "tool", key: "stream-tool", callId: "c-stream-tool", name: "Write", inputJson: streamingPrefix, status: "running", subagentSteps: 0 },
    { type: "text", key: "stream-text", text: streamingText, done: false },
  );

  // Seed directly into store then trigger applyAll with a tool_input_delta to force boundTranscript Pass 1+2+3.
  useManagerChatStore.setState({
    transcripts: {
      [terminalId]: {
        ...EMPTY_TRANSCRIPT,
        running: true,
        messages: [{ role: "assistant", id: "a1", parts, done: false }],
      },
    },
  });

  store.applyAll([
    { terminalId, event: { kind: "tool_input_delta", key: "stream-tool", json: "tail-chunk" } },
  ]);

  const afterCompact = useManagerChatStore.getState().transcripts[terminalId];
  assert.ok(afterCompact);
  const assistantMsg = afterCompact.messages[0];
  assert.equal(assistantMsg.role, "assistant");

  // Confirm Pass 3 actually dropped oldest settled parts to get under budget.
  assert.ok(assistantMsg.parts.length < parts.length, "Pass 3 must drop oldest settled parts when over cap");
  assert.ok(estimateTranscriptBytes(afterCompact) <= MAX_CHAT_TRANSCRIPT_BYTES);

  // Earlier running tool call must remain 100% intact (not dropped, not truncated).
  const earlyRun = assistantMsg.parts.find((p) => p.key === "early-run");
  assert.ok(earlyRun && earlyRun.type === "tool");
  assert.equal(earlyRun.status, "running");
  assert.deepEqual(earlyRun.input, earlyRunningInput);

  // In-flight streaming tool call must keep its full uncorrupted inputJson.
  const streamTool = assistantMsg.parts.find((p) => p.key === "stream-tool");
  assert.ok(streamTool && streamTool.type === "tool");
  assert.equal(streamTool.status, "running");
  assert.equal(streamTool.inputJson, `${streamingPrefix}tail-chunk`);

  // Unfinished streaming text part must remain intact (not truncated).
  const liveText = assistantMsg.parts.find((p) => p.key === "stream-text");
  assert.ok(liveText && liveText.type === "text");
  assert.equal(liveText.done, false);
  assert.equal(liveText.text, streamingText);

  // Closing the streaming tool call parses cleanly with zero JSON corruption.
  store.applyAll([
    { terminalId, event: { kind: "tool_input_delta", key: "stream-tool", json: '"}' } },
    { terminalId, event: { kind: "block_done", key: "stream-tool" } },
  ]);
  const finalMsg = useManagerChatStore.getState().transcripts[terminalId].messages[0];
  assert.equal(finalMsg.role, "assistant");
  const finishedTool = finalMsg.parts.find((p) => p.key === "stream-tool");
  assert.ok(finishedTool && finishedTool.type === "tool");
  assert.equal(finishedTool.inputJson, "");
  assert.deepEqual(finishedTool.input, { file_path: "/repo/live.ts", body: `${"s".repeat(3000)}tail-chunk` });
});
