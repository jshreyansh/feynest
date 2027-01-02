import test from "node:test";
import assert from "node:assert/strict";
import { activityOf, attachmentRef, chatTasks, cleanAttachments, fitSingleMessage, imageSource, threadMessagePage, threadMessages, trimMessage, trimQueue, viewedRef, type Shot } from "../electron/mobile-bridge/thread.ts";
import { MOBILE_LIMITS } from "../shared/mobile-protocol.ts";
import { RELAY_LIMITS } from "../shared/relay-protocol.ts";
import type { ChatAssistantMessage, ChatTranscript, ChatUserMessage } from "../shared/chat-transcript.ts";
import type { Task } from "../shared/task.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]).toString("base64");

function assistant(parts: ChatAssistantMessage["parts"], id = "a1"): ChatAssistantMessage {
  return { role: "assistant", id, parts, done: true };
}

function transcriptOf(messages: ChatTranscript["messages"], extra: Partial<ChatTranscript> = {}): ChatTranscript {
  return { messages, plan: null, jobs: [], queue: { items: [] }, ...extra } as unknown as ChatTranscript;
}

test("a tool step travels with its input and a clipped output, not its streamed JSON", () => {
  const out = trimMessage(
    assistant([
      { type: "thinking", key: "t", text: "x".repeat(MOBILE_LIMITS.thinkingChars + 500), done: true },
      { type: "tool", key: "k1", callId: "c1", name: "Bash", inputJson: '{"command":"ls"}', input: { command: "ls" }, status: "done", output: "y".repeat(10_000), subagentSteps: 0 },
    ]),
  ) as ChatAssistantMessage;
  const [thinking, tool] = out.parts;
  assert.equal(thinking.type, "thinking");
  assert.ok(thinking.type === "thinking" && thinking.text.length <= MOBILE_LIMITS.thinkingChars + 1);
  assert.ok(tool.type === "tool");
  if (tool.type !== "tool") return;
  assert.equal(tool.inputJson, "");
  assert.deepEqual(tool.input, { command: "ls" });
  assert.ok((tool.output ?? "").length <= MOBILE_LIMITS.toolOutputChars + 1);
});

test("a user's pictures go by ref, without their path or preview", () => {
  const user: ChatUserMessage = {
    role: "user",
    id: "u1",
    text: "look",
    at: "2026-12-20T00:00:00Z",
    attachments: [{ id: "x", name: "shot.png", path: "/Users/me/secret/shot.png", kind: "image", preview: "data:image/png;base64,AAAA" }],
  };
  const out = trimMessage(user) as ChatUserMessage;
  assert.deepEqual(out.attachments, [{ id: attachmentRef("u1", 0), name: "shot.png", path: "", kind: "image" }]);
});

test("a screenshot sits right after the tool call that took it", () => {
  const shot: Shot = { ref: "shot:1", messageId: "a1", afterKey: "k1", mime: "image/jpeg", data: JPEG };
  const out = trimMessage(
    assistant([
      { type: "tool", key: "k1", callId: "c1", name: "browser_screenshot", inputJson: "", input: {}, status: "done", subagentSteps: 0 },
      { type: "text", key: "k2", text: "Here it is", done: true },
    ]),
    [shot],
  ) as ChatAssistantMessage;
  assert.deepEqual(
    out.parts.map((p) => p.type),
    ["tool", "image", "text"],
  );
});

test("only the last messages travel", () => {
  const messages = Array.from({ length: 50 }, (_, i) => assistant([{ type: "text", key: "k", text: String(i), done: true }], `a${i}`));
  const out = threadMessages(transcriptOf(messages), [], 10);
  assert.equal(out.length, 10);
  assert.equal(out[0].id, "a40");
});

test("a massive manager thread compacts to stay safely under the relay frame cap while keeping the latest replies", () => {
  const heavyTurn = (i: number) =>
    assistant(
      [
        { type: "thinking", key: `th-${i}`, text: "t".repeat(3_500), done: true },
        ...Array.from({ length: 25 }, (_, j) => ({
          type: "tool" as const,
          key: `tool-${i}-${j}`,
          callId: `c-${i}-${j}`,
          name: "Bash",
          inputJson: "",
          input: { command: `cmd-${i}-${j} ${"a".repeat(800)}` },
          status: "done" as const,
          output: "o".repeat(1_800),
          subagentSteps: 0,
        })),
        { type: "text", key: `txt-${i}`, text: `Final reply for turn ${i}`, done: true },
      ],
      `a${i}`,
    );
  const messages = Array.from({ length: 40 }, (_, i) => heavyTurn(i));
  const out = threadMessages(transcriptOf(messages));
  const rawBytes = Buffer.byteLength(JSON.stringify(out), "utf8");
  assert.ok(rawBytes <= MOBILE_LIMITS.threadMaxBytes, `expected <= ${MOBILE_LIMITS.threadMaxBytes}, got ${rawBytes}`);
  // Even after AES-GCM + base64 expansion (~1.34x), stays well under the 900 KB relay frame cap.
  assert.ok(Math.ceil(rawBytes * 1.35) < RELAY_LIMITS.maxFrameBytes);
  const newest = out.at(-1);
  assert.ok(newest?.role === "assistant" && newest.id === "a39");
  assert.ok(newest.parts.some((p) => p.type === "text" && p.text === "Final reply for turn 39"));

  // A single extreme turn with 200 tool calls still fits via fitSingleMessage.
  const monster = assistant(
    [
      ...Array.from({ length: 200 }, (_, j) => ({
        type: "tool" as const,
        key: `m-${j}`,
        callId: `mc-${j}`,
        name: "Read",
        inputJson: "",
        input: { file_path: `/repo/file-${j}.ts`, extra: "z".repeat(1_000) },
        status: "done" as const,
        output: "y".repeat(2_000),
        subagentSteps: 0,
      })),
      { type: "text", key: "final", text: "Latest live answer", done: false },
    ],
    "monster",
  );
  const fitted = fitSingleMessage(trimMessage(monster), 40_000);
  assert.ok(Buffer.byteLength(JSON.stringify(fitted), "utf8") <= 40_000);
  assert.ok(fitted.role === "assistant" && fitted.parts.some((p) => p.type === "text" && p.text.includes("Latest live answer")));
});

test("an image ref resolves only to what this chat recorded", () => {
  const user: ChatUserMessage = { role: "user", id: "u:1", text: "", at: "", attachments: [{ name: "a.png", path: "/tmp/a.png", kind: "image" }, { name: "b.txt", path: "/tmp/b.txt", kind: "file" }] };
  const t = transcriptOf([user, assistant([{ type: "tool", key: "k", callId: "c1", name: "Read", inputJson: "", input: { file_path: "/tmp/seen.png" }, status: "done", subagentSteps: 0 }])]);
  assert.deepEqual(imageSource(attachmentRef("u:1", 0), t, []), { kind: "file", path: "/tmp/a.png", name: "a.png" });
  // A file that isn't a picture, an index past the end, or a made-up message: nothing.
  assert.equal(imageSource(attachmentRef("u:1", 1), t, []), null);
  assert.equal(imageSource(attachmentRef("u:1", 5), t, []), null);
  assert.equal(imageSource("att:nope:0", t, []), null);
  // A path the phone names is never read.
  assert.equal(imageSource("/etc/passwd", t, []), null);
  // The engine's answer first; then the chat's own record of the call.
  assert.deepEqual(imageSource(viewedRef("c1"), t, [], () => "/tmp/engine.png"), { kind: "file", path: "/tmp/engine.png", name: "engine.png" });
  const shot: Shot = { ref: "shot:3", messageId: "a1", afterKey: null, mime: "image/jpeg", data: JPEG };
  assert.deepEqual(imageSource("shot:3", t, [shot]), { kind: "shot", shot });
  assert.equal(imageSource("shot:4", t, [shot]), null);
  // One that still waits to be sent is this chat's too.
  const waiting = transcriptOf([], { queue: { items: [{ id: "msg-wait", text: "", at: "", when: "next", attachments: [{ name: "q.png", path: "/tmp/q.png", kind: "image" }] }] } });
  assert.deepEqual(imageSource(attachmentRef("msg-wait", 0), waiting, []), { kind: "file", path: "/tmp/q.png", name: "q.png" });
});

test("what waits travels without paths, and long ones are clipped only when all of it is too much", () => {
  const item = (id: string, text: string) => ({ id, text, at: "", when: "after" as const, attachments: [{ name: "q.png", path: "/tmp/q.png", kind: "image" as const, preview: "data:x" }] });
  const out = trimQueue({ items: [item("msg-one", "hello")], paused: "stopped" });
  assert.equal(out.paused, "stopped");
  assert.equal(out.items[0].text, "hello");
  assert.deepEqual(out.items[0].attachments, [{ id: attachmentRef("msg-one", 0), name: "q.png", path: "", kind: "image" }]);
  const many = trimQueue({ items: Array.from({ length: 50 }, (_, i) => item(`msg-${i}xx`, "字".repeat(20_000))) }, 200_000);
  assert.equal(many.items.length, 50, "none is left out");
  assert.ok(Buffer.byteLength(JSON.stringify(many)) <= 200_000);
});

test("a phone's photos must be small JPEGs or PNGs that are what they say", () => {
  assert.equal(cleanAttachments(undefined), null);
  const ok = cleanAttachments([
    { name: "IMG 1.HEIC", mime: "image/jpeg", data: JPEG },
    { name: "../../evil.png", mime: "image/png", data: PNG },
  ]);
  assert.ok(ok);
  assert.deepEqual(
    ok?.map((a) => a.name),
    ["IMG 1.HEIC.jpg", "....evil.png"],
  );
  assert.equal(cleanAttachments([{ name: "x", mime: "image/png", data: JPEG }]), undefined);
  assert.equal(cleanAttachments([{ name: "x", mime: "image/gif", data: JPEG }]), undefined);
  assert.equal(cleanAttachments([{ name: "x", mime: "image/jpeg", data: "not base64!" }]), undefined);
  assert.equal(cleanAttachments(Array.from({ length: MOBILE_LIMITS.attachmentsPerMessage + 1 }, () => ({ name: "x", mime: "image/jpeg", data: JPEG }))), undefined);
  assert.equal(cleanAttachments([{ name: "x", mime: "image/jpeg", data: "A".repeat(MOBILE_LIMITS.attachmentChars + 4) }]), undefined);
});

test("the activity line carries the plan, recent jobs and the chat's tasks", () => {
  const jobs = Array.from({ length: 40 }, (_, i) => ({ id: `j${i}`, kind: "shell", name: `job ${i}`, state: i === 39 ? "running" : "done" }));
  const a = activityOf(transcriptOf([], { plan: [{ text: "Read the code", status: "done" }, { text: "Fix it", status: "active" }], jobs } as never));
  assert.equal(a.jobs.length, 30);
  assert.equal(a.jobs.at(-1)?.state, "running");
  assert.deepEqual(a.plan, [
    { text: "Read the code", status: "done" },
    { text: "Fix it", status: "active" },
  ]);
  assert.deepEqual(activityOf(null), { plan: null, jobs: [], tasks: [] });
});

test("a chat's tasks are the open ones it holds or handed out", () => {
  const task = (n: number, tries: Array<{ terminal: string; by?: string }>, closed = false) =>
    ({
      id: `t${n}`,
      n,
      title: `Task ${n}`,
      parts: [
        { id: "p1", text: "a", state: "done" },
        { id: "p2", text: "b", state: "doing" },
      ],
      tries: tries.map((t, i) => ({ id: `r${n}${i}`, n: i + 1, part: i === 0 ? null : `p${i}`, terminal: t.terminal, name: "x", state: "working", at: "", ...(t.by ? { by: t.by } : {}) })),
      requests: [],
      wait: "next",
      ...(closed ? { closed: { as: "done", at: "" } } : {}),
    }) as unknown as Task;
  const list = chatTasks(
    [task(1, [{ terminal: "mgr" }]), task(2, [{ terminal: "other" }, { terminal: "w1", by: "terminal:mgr" }]), task(3, [{ terminal: "other" }]), task(4, [{ terminal: "mgr" }], true)],
    "mgr",
  );
  assert.deepEqual(
    list.map((t) => [t.n, t.column, t.partsDone, t.partsTotal]),
    [
      [2, "working", 1, 2],
      [1, "working", 1, 2],
    ],
  );
});


test("backward pages reach every message beyond five scrolls, including byte-budgeted pages", () => {
  const messages: ChatUserMessage[] = Array.from({ length: 301 }, (_, i) => ({ role: "user", id: `u${i}`, text: "x".repeat(i % 2 ? 25_000 : 100), at: "2027-01-01T00:00:00Z" }));
  const transcript = transcriptOf(messages);
  let before: number | undefined;
  const ids: string[] = [];
  let pages = 0;
  do {
    const page = threadMessagePage(transcript, before, 40);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < MOBILE_LIMITS.threadMaxBytes + 1_000);
    assert.ok(page.messages.length > 0);
    ids.unshift(...page.messages.map(m => m.id));
    pages++;
    if (!page.hasMore) break;
    assert.ok(page.nextBefore < (before ?? messages.length));
    before = page.nextBefore;
  } while (pages < 100);
  assert.ok(pages > 5);
  assert.deepEqual(ids, messages.map(m => m.id));
});
