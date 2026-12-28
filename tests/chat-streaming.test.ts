import { after, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import type { ChatEvent } from "../shared/chat-events";
import { ChatEventBatcher, CHAT_BATCH_MS, type ChatEventItem } from "../shared/chat-event-batch";
import { EMPTY_TRANSCRIPT, reduceChat, replayChat, type ChatTranscript } from "../shared/chat-transcript";

/**
 * A chat being written shows the same thing however its events reach it: one
 * by one, in groups, or all at once from the record (T-154). The components
 * are the real ones, drawn into jsdom.
 */
registerHooks({
  resolve: (specifier, context, next) =>
    /\.(png|svg|css|webp|jpg)(\?.*)?$/.test(specifier) ? { url: `data:text/javascript,export default ""`, shortCircuit: true } : next(specifier, context),
});
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost", pretendToBeVisual: true });
const w = dom.window as unknown as Window & typeof globalThis;
class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(w, { ResizeObserver: Observer, IntersectionObserver: Observer, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
(w.HTMLElement.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
for (const key of ["window", "document", "HTMLElement", "Element", "Node", "MutationObserver", "ResizeObserver", "IntersectionObserver", "localStorage", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "matchMedia", "CSS", "DOMParser", "HTMLInputElement", "HTMLTextAreaElement", "Event", "CustomEvent"] as const) {
  const value = key === "window" ? w : (w as unknown as Record<string, unknown>)[key];
  if (value !== undefined) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ChatThread } = await import("../src/toolbar/chat/ChatThread.tsx");
const { toThreadMessages } = await import("../src/toolbar/chat/threadMessages.ts");
const { patchHtml } = await import("../src/toolbar/chat/patchHtml.ts");
const { useManagerChatStore, chatAsks, loadChat } = await import("../src/stores/managerChatStore.ts");

const roots: Array<{ unmount: () => void }> = [];
after(async () => {
  await act(async () => roots.forEach((r) => r.unmount()));
  dom.window.close();
});
const view = (transcript: ChatTranscript) => createElement(ChatThread, { transcript, agent: "claude", onSend: async () => {}, onCancel: async () => {} });
async function draw(transcript: ChatTranscript) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(view(transcript)));
  return { host, render: (next: ChatTranscript) => act(async () => root.render(view(next))) };
}

/** Repeatable randomness: a failure names its seed. */
function random(seed: number) {
  let s = seed;
  const next = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  return { next, below: (n: number) => Math.floor(next() * n), pick: <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)] };
}

const PIECES = ["Hello ", "**bold", "** and ", "`code", "` ", "\n\n", "- item\n", "- [ ] todo\n", "1. one\n", "```ts\n", "const a = 1;\n", "```\n", "| a | b |\n|---|---|\n", "| 1 | 2 |\n", "[docs](https://example.com/", "x) ", "### Title\n", "<b>raw</b> ", "\n> quote\n", "😀 ", "[ref]: https://example.com\n", "[ref] "];

/** A conversation as an agent makes one: turns of text, thought and tool calls, some failing, some stopped. */
function conversation(seed: number, turns = 4): ChatEvent[] {
  const r = random(seed);
  const events: ChatEvent[] = [];
  let n = 0;
  for (let t = 0; t < turns; t++) {
    events.push({ kind: "user_message", id: `u${seed}-${t}`, text: `Question ${t}`, at: "2026-12-28T10:00:00Z" });
    const waiting: string[] = [];
    for (let b = 0, blocks = 1 + r.below(9); b < blocks; b++) {
      const key = `k${n++}`;
      const block = r.pick(["text", "text", "thinking", "tool", "tool", "tool"] as const);
      if (block === "tool") {
        const name = r.pick(["Read", "Bash", "Edit", "TodoWrite", "mcp__feynest__create_task", "mcp__feynest__remember"]);
        events.push({ kind: "block_start", key, block, toolCallId: `c-${key}`, toolName: name });
        const json = JSON.stringify({ file_path: `/x/${key}.ts`, title: `Task ${key}`, todos: [] });
        const cut = r.below(json.length);
        events.push({ kind: "tool_input_delta", key, json: json.slice(0, cut) }, { kind: "tool_input_delta", key, json: json.slice(cut) }, { kind: "block_done", key });
        waiting.push(`c-${key}`);
        // Results come back in any order, or never.
        while (waiting.length && r.next() < 0.6) events.push({ kind: "tool_result", toolCallId: waiting.splice(r.below(waiting.length), 1)[0], isError: r.next() < 0.15, output: `out ${key}` });
      } else {
        events.push({ kind: "block_start", key, block });
        for (let i = 0, pieces = r.below(25); i < pieces; i++) events.push({ kind: block === "text" ? "text_delta" : "thinking_delta", key, text: r.pick(PIECES) });
        if (r.next() < 0.9) events.push({ kind: "block_done", key });
      }
      if (r.next() < 0.1) events.push({ kind: "approval_request", requestId: `r-${key}`, toolName: "Bash", input: { command: "ls" } }, { kind: "approval_settled", requestId: `r-${key}` } as ChatEvent);
    }
    const outcome = r.pick(["success", "success", "success", "interrupted", "error"] as const);
    if (t < turns - 1 || r.next() < 0.5) events.push({ kind: "turn_ended", outcome, durationMs: 1000 + r.below(9000), ...(outcome === "error" ? { error: "it broke" } : {}) });
  }
  return events;
}

/** What's drawn, without what differs between two drawings of the same thing: made-up ids, clocks, the moving icon. */
const drawn = (host: Element) => {
  const copy = host.cloneNode(true) as Element;
  copy.querySelectorAll("svg, [role=status], [role=status] ~ *").forEach((el) => el.remove());
  return copy.innerHTML.replace(/ (id|aria-controls|aria-labelledby|for)="[^"]*"/g, "");
};

test("grouped events give the same chats as one by one, with interleaved chats and any timing", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = random(seed);
    const chats = ["a", "b", "c"].map((id, i) => ({ id, events: conversation(seed * 10 + i) }));
    let clock = 0;
    const got: Record<string, ChatTranscript> = {};
    let groups = 0;
    const batcher = new ChatEventBatcher((items) => {
      groups++;
      for (const { terminalId, event } of items) got[terminalId] = reduceChat(got[terminalId] ?? EMPTY_TRANSCRIPT, event);
    }, () => clock);
    const left = chats.map((c) => [...c.events]);
    let sent = 0;
    while (left.some((l) => l.length)) {
      const i = r.below(3);
      const event = left[i].shift();
      if (!event) continue;
      batcher.push(chats[i].id, event);
      sent++;
      clock += r.below(30);
    }
    batcher.flush();
    for (const { id, events } of chats) assert.deepEqual(got[id], replayChat(events), `seed ${seed}, chat ${id}`);
    assert.ok(groups < sent, `seed ${seed}: nothing was grouped`);
  }
});

test("the first piece goes at once, the rest wait, and a question never waits", async () => {
  const sent: ChatEventItem[][] = [];
  const batcher = new ChatEventBatcher((items) => sent.push(items));
  const say = (text: string): ChatEvent => ({ kind: "text_delta", key: "k", text });
  batcher.push("a", say("1"));
  assert.equal(sent.length, 1);
  batcher.push("a", say("2"));
  batcher.push("a", say("3"));
  assert.equal(sent.length, 1);
  batcher.push("b", { kind: "approval_request", requestId: "r", toolName: "Bash", input: {} });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].map((i) => [i.terminalId, i.event.kind]), [["a", "text_delta"], ["b", "approval_request"]]);
  assert.equal((sent[1][0].event as { text: string }).text, "23");
  batcher.push("a", say("4"));
  await new Promise((r) => setTimeout(r, CHAT_BATCH_MS + 40));
  assert.equal(sent.length, 3, "what waits is sent by itself");
});

test("a closing chat sends nothing more, and the others keep what they had", () => {
  const sent: ChatEventItem[] = [];
  const batcher = new ChatEventBatcher((items) => sent.push(...items), () => 0);
  batcher.push("a", { kind: "text_delta", key: "k", text: "x" });
  batcher.push("b", { kind: "text_delta", key: "k", text: "y" });
  batcher.forget("a", () => batcher.push("a", { kind: "exited", code: null } as ChatEvent));
  assert.deepEqual(sent.map((i) => [i.terminalId, i.event.kind]), [["a", "text_delta"], ["b", "text_delta"]]);
  batcher.push("a", { kind: "session", sessionId: "new" } as ChatEvent);
  assert.equal(sent.length, 3, "the same tile can hold a chat again");
});

test("a chat drawn as it's written ends up the same as one drawn from its record", async () => {
  for (let seed = 100; seed < 116; seed++) {
    const r = random(seed);
    const events = conversation(seed);
    let transcript = EMPTY_TRANSCRIPT;
    const live = await draw(transcript);
    for (let i = 0; i < events.length; ) {
      for (const until = Math.min(events.length, i + 1 + r.below(6)); i < until; i++) transcript = reduceChat(transcript, events[i]);
      await live.render(transcript);
    }
    // A reply slow enough to draw is caught up a moment later.
    const fresh = await draw(replayChat(events));
    for (let i = 0; i < 40 && drawn(live.host) !== drawn(fresh.host); i++) await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
    const [a, b] = [drawn(live.host), drawn(fresh.host)];
    let at = 0;
    while (at < a.length && a[at] === b[at]) at++;
    assert.ok(a === b, `seed ${seed}, first difference:\n live ${a.slice(at - 80, at + 160)}\nfresh ${b.slice(at - 80, at + 160)}`);
  }
});

test("a redraw that changes nothing visible keeps the text, and the elements before it", async () => {
  const reply = (text: string) => replayChat([{ kind: "user_message", id: "u", text: "go", at: "2026-12-28T10:00:00Z" }, { kind: "block_start", key: "k", block: "text" }, { kind: "text_delta", key: "k", text }]);
  const { host, render } = await draw(reply("First paragraph.\n\nSec"));
  const kept = [...host.querySelectorAll("p")].find((p) => p.textContent === "First paragraph.");
  assert.ok(kept);
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 400)); });
  await render(reply("First paragraph.\n\nSecond one, whole."));
  await settle();
  assert.match(host.textContent ?? "", /Second one, whole\./);
  await render(reply("First paragraph.\n\nSecond one, whole.\n\n"));
  await settle();
  assert.match(host.textContent ?? "", /Second one, whole\./, "blank lines don't bring the first text back");
  assert.ok(host.contains(kept), "the paragraph before is still the same element");
});

test("messages that didn't change keep their object, so nothing redraws them", () => {
  const events = conversation(7, 5);
  const before = replayChat(events);
  const after = reduceChat(reduceChat(before, { kind: "user_message", id: "last", text: "more", at: "2026-12-28T10:00:00Z" }), { kind: "block_start", key: "z", block: "text" });
  const a = toThreadMessages(before.messages), b = toThreadMessages(after.messages);
  assert.ok(a.length > 3);
  const ended = a.length - (before.running ? 1 : 0);
  for (let i = 0; i < ended; i++) assert.equal(a[i], b[i]);
});

test("changing text in place gives exactly what writing it whole would", () => {
  const r = random(3);
  const box = document.createElement("div"), whole = document.createElement("div");
  const blocks = ["<p>one</p>", "<p>two <b>x</b></p>", "<ul><li>a</li></ul>", "text", "\n", "<table><tbody><tr><td>1</td></tr></tbody></table>", '<p><a href="#">l</a></p>', "<!--c-->"];
  for (let i = 0; i < 500; i++) {
    const html = Array.from({ length: r.below(7) }, () => r.pick(blocks)).join("");
    patchHtml(box, html);
    whole.innerHTML = html;
    assert.equal(box.innerHTML, whole.innerHTML);
  }
  patchHtml(box, "<p>kept</p><p>a</p>");
  const kept = box.firstChild;
  patchHtml(box, "<p>kept</p><p>ab</p>");
  assert.equal(box.firstChild, kept, "what's before the change stays the same element");
});

test("a step you opened stays open while its run goes on", async () => {
  const call = (n: number): ChatEvent[] => [
    { kind: "block_start", key: `k${n}`, block: "tool", toolCallId: `c${n}`, toolName: "Read" },
    { kind: "tool_input_delta", key: `k${n}`, json: `{"file_path":"/x/${n}.ts"}` },
    { kind: "block_done", key: `k${n}` },
    { kind: "tool_result", toolCallId: `c${n}`, isError: false, output: `output number ${n}` },
  ];
  const start: ChatEvent[] = [{ kind: "user_message", id: "u", text: "go", at: "2026-12-28T10:00:00Z" }];
  const { host, render } = await draw(replayChat([...start, ...call(1), ...call(2)]));
  const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); });
  assert.doesNotMatch(host.textContent ?? "", /1\.ts/, "folded to one line");
  await click(host.querySelector("button[aria-expanded]"));
  await click([...host.querySelectorAll("button")].find((b) => b.textContent?.includes("1.ts")));
  assert.match(host.textContent ?? "", /output number 1/);
  await render(replayChat([...start, ...call(1), ...call(2), ...call(3)]));
  assert.match(host.textContent ?? "", /output number 1/, "still open");
  assert.match(host.textContent ?? "", /3\.ts/);
});

test("a folded run keeps failed calls and questions in view", async () => {
  const events: ChatEvent[] = [{ kind: "user_message", id: "u", text: "go", at: "2026-12-28T10:00:00Z" }];
  for (let n = 0; n < 40; n++) {
    events.push({ kind: "block_start", key: `k${n}`, block: "tool", toolCallId: `c${n}`, toolName: "Read" }, { kind: "tool_input_delta", key: `k${n}`, json: `{"file_path":"/x/file-${n}.ts"}` }, { kind: "block_done", key: `k${n}` }, { kind: "tool_result", toolCallId: `c${n}`, isError: n === 20, output: `output ${n}` });
  }
  const { host } = await draw(replayChat(events));
  assert.match(host.textContent ?? "", /file-20\.ts/);
  assert.doesNotMatch(host.textContent ?? "", /file-19\.ts/);
});

test("who waits on you keeps its object while agents only write", () => {
  const s = useManagerChatStore;
  s.getState().applyAll([{ terminalId: "a", event: { kind: "block_start", key: "k", block: "text" } }, { terminalId: "b", event: { kind: "approval_request", requestId: "r", toolName: "Bash", input: {} } }]);
  const asks = chatAsks(s.getState().transcripts);
  assert.deepEqual(Object.keys(asks), ["b"]);
  s.getState().applyAll([{ terminalId: "a", event: { kind: "text_delta", key: "k", text: "hi" } }]);
  assert.equal(chatAsks(s.getState().transcripts), asks);
  s.getState().applyAll([{ terminalId: "b", event: { kind: "approval_settled", requestId: "r" } as ChatEvent }]);
  assert.deepEqual(chatAsks(s.getState().transcripts), {});
});

test("a chat loaded mid-reply shows every letter once, whichever way its record and its text cross", async () => {
  for (let seed = 1; seed <= 200; seed++) {
    const r = random(seed);
    const id = `load-${seed}`;
    const events = conversation(seed, 2);
    // Main's side: a record, and what goes to the window, each on its own road.
    const record: ChatEvent[] = [];
    const road: ChatEventItem[][] = [];
    let clock = 0;
    const batcher = new ChatEventBatcher((items) => road.push(items), () => clock);
    let answer: (() => void) | null = null;
    (window as unknown as { feynest: unknown }).feynest = {
      chat: {
        snapshot: () => {
          batcher.flush();
          const got = { running: true, sessionId: null, events: [...record], seq: batcher.sent };
          return new Promise((done) => { answer = () => done(got); });
        },
      },
    };
    const deliver = () => { const items = road.shift(); if (items) useManagerChatStore.getState().applyAll(items); };
    let load: Promise<unknown> | null = null;
    const loadAt = r.below(events.length), answerAt = loadAt + r.below(12);
    for (let i = 0; i < events.length || i <= answerAt; i++) {
      if (events[i]) { record.push(events[i]); batcher.push(id, events[i]); }
      clock += r.below(60);
      if (i === loadAt) load = loadChat(id);
      if (i === answerAt) { answer!(); await load; }
      while (road.length && r.next() < 0.6) deliver();
    }
    batcher.flush();
    while (road.length) deliver();
    assert.deepEqual(useManagerChatStore.getState().transcripts[id], replayChat(events), `seed ${seed}`);
  }
});

test("text on its way to a chat that was just closed doesn't bring it back, and its tile can hold a chat again", () => {
  const s = useManagerChatStore.getState();
  const late: ChatEventItem = { terminalId: "gone", event: { kind: "text_delta", key: "k", text: "late" }, seq: 9e9 };
  s.applyAll([{ terminalId: "gone", event: { kind: "block_start", key: "k", block: "text" } }]);
  s.drop("gone");
  s.applyAll([late]);
  assert.ok(!("gone" in useManagerChatStore.getState().transcripts));
  s.hydrate("gone", conversation(1), 1);
  assert.ok(useManagerChatStore.getState().transcripts.gone.messages.length > 0);
});
