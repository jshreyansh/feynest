import test from "node:test";
import assert from "node:assert/strict";
import { memoryTool, noteKind, spawnedTerminalId, toolRunSummary, toThreadMessages, workerSpawn } from "../src/toolbar/chat/threadMessages";
import { replayChat, type ChatMessage } from "../shared/chat-transcript";
import { hostWakeSummary, hostWakeView, readHostWake, withoutTerminalIds } from "../shared/wake-message-format";
import { formatWatchOutputSnippet } from "../shared/agent-activity";
import { formatWakeBatch } from "../electron/wake-outbox";
import { noticeLine, noticeText, type Notice } from "../electron/manager-notices";

test("a conversation maps to assistant-ui messages with roles, parts and status", () => {
  const t = replayChat([
    { kind: "user_message", id: "u1", text: "read note", at: "2026-10-17T10:00:00Z" },
    { kind: "block_start", key: "a", block: "thinking" },
    { kind: "block_done", key: "a", text: "the note first" },
    { kind: "block_start", key: "e", block: "thinking" },
    { kind: "block_done", key: "e" },
    { kind: "block_start", key: "b", block: "tool", toolCallId: "c1", toolName: "Read" },
    { kind: "tool_input_delta", key: "b", json: '{"file_path":"/x/note.txt"}' },
    { kind: "block_done", key: "b" },
    { kind: "tool_result", toolCallId: "c1", isError: false, output: "hello" },
    { kind: "block_start", key: "c", block: "text" },
    { kind: "text_delta", key: "c", text: "hello" },
  ]);
  const [user, reply] = toThreadMessages(t.messages);
  assert.deepEqual(user, { id: "u1", role: "user", content: [{ type: "text", text: "read note" }], createdAt: new Date("2026-10-17T10:00:00Z") });
  assert.equal(reply.role, "assistant");
  assert.deepEqual(reply.status, { type: "running" });
  // The second thought finished empty (Codex's are encrypted): left out.
  assert.deepEqual(reply.content.map((p) => p.type), ["reasoning", "tool-call", "text"]);
  const tool = reply.content[1];
  assert.ok(tool.type === "tool-call");
  assert.deepEqual(tool.args, { file_path: "/x/note.txt" });
  assert.equal(tool.result, "hello");
  assert.deepEqual(tool.artifact, { status: "done", subagentSteps: 0 });
});

test("a stopped turn and a failed one end with a note saying so", () => {
  const stopped = toThreadMessages(
    replayChat([
      { kind: "block_start", key: "a", block: "text" },
      { kind: "text_delta", key: "a", text: "1 2 3" },
      { kind: "turn_ended", outcome: "interrupted" },
    ]).messages,
  )[0];
  assert.deepEqual(stopped.status, { type: "incomplete", reason: "cancelled" });
  assert.deepEqual(stopped.content.at(-1), { type: "data-turn-note", data: { kind: "interrupted" } });

  const failed = toThreadMessages(replayChat([{ kind: "turn_ended", outcome: "error", error: "Usage limit reached" }]).messages)[0];
  assert.deepEqual(failed.status, { type: "incomplete", reason: "error", error: "Usage limit reached" });
  // Its kind rides along (T-107), for the note to say in plain words.
  assert.deepEqual(failed.content, [{ type: "data-turn-note", data: { kind: "error", error: "Usage limit reached", failure: "out_of_quota" } }]);

  const ok = toThreadMessages(replayChat([{ kind: "block_start", key: "a", block: "text" }, { kind: "text_delta", key: "a", text: "done" }, { kind: "turn_ended", outcome: "success" }]).messages)[0];
  assert.deepEqual(ok.status, { type: "complete", reason: "stop" });
  assert.ok(!ok.content.some((p) => p.type === "data-turn-note"));
});

test("a tool input that isn't an object is still shown, and an empty text part is dropped", () => {
  const t = replayChat([
    { kind: "block_start", key: "x", block: "text" },
    { kind: "block_start", key: "y", block: "tool", toolCallId: "c", toolName: "Odd" },
    { kind: "block_done", key: "y", input: "just a string" },
  ]);
  const [reply] = toThreadMessages(t.messages);
  assert.equal(reply.content.length, 1);
  const tool = reply.content[0];
  assert.ok(tool.type === "tool-call" && JSON.stringify(tool.args) === '{"value":"just a string"}');
});

test("Feynest's spawn tool reads as a worker card, with the new terminal's id from its result", () => {
  assert.deepEqual(workerSpawn("mcp__feynest__spawn_terminal", { type: "codex", prompt: "Make  auth.spec.ts\npass" }), {
    agent: "codex",
    title: "Make auth.spec.ts pass",
  });
  assert.equal(workerSpawn("mcp__feynest__list_nodes", {}), null);
  assert.equal(workerSpawn("Bash", { type: "x" }), null);
  assert.equal(spawnedTerminalId('{\n  "ok": true,\n  "id": "1792-3"\n}'), "1792-3");
  assert.equal(spawnedTerminalId("not json, but \"id\": \"t-9\" in it"), "t-9");
  assert.equal(spawnedTerminalId("refused: at the limit"), null);
  assert.equal(spawnedTerminalId(undefined), null);
});

test("a folded run of tools reads as its first few names, repeats counted", () => {
  assert.equal(toolRunSummary(["log_activity", "wait_for_nodes", "get_node_state"]), "log_activity, wait_for_nodes, get_node_state");
  assert.equal(
    toolRunSummary(["log_activity", "wait_for_nodes", "recall", "wait_for_nodes", "Shell", "spawn_note", "log_activity"]),
    "log_activity ×2, wait_for_nodes ×2, recall +2 more",
  );
  assert.equal(toolRunSummary([]), "");
});

test("the wait before a reply is drawn once: sent or briefed, running, nothing back yet", async () => {
  const { isAwaitingReply } = await import("../src/toolbar/chat/threadMessages");
  const user = { role: "user" as const, id: "u", text: "hi", at: "2026-10-18T10:00:00Z" };
  const briefing = { role: "note" as const, id: "b", kind: "briefing" as const, text: "You are the manager" };
  const reply = { role: "assistant" as const, id: "a", parts: [], done: false };
  assert.equal(isAwaitingReply({ messages: [user], running: true, failure: null }), true);
  assert.equal(isAwaitingReply({ messages: [briefing], running: true, failure: null }), true);
  // History ending with the person's message: not waiting.
  assert.equal(isAwaitingReply({ messages: [user], running: false, failure: null }), false);
  // The reply has begun: it draws its own dots.
  assert.equal(isAwaitingReply({ messages: [user, reply], running: true, failure: null }), false);
});

test("the manager briefing reads as a line, not as a reply", async () => {
  const { toThreadMessages } = await import("../src/toolbar/chat/threadMessages");
  const [m] = toThreadMessages([{ role: "note", id: "b", kind: "briefing", text: "You are the manager" }]);
  assert.deepEqual(m.content, [{ type: "data-briefing", data: { text: "You are the manager" } }]);
  assert.equal(m.metadata?.custom.note, true);
});

test("a saved note reads its result: what was saved, where, and whether it waits for the person", () => {
  const result = { content: [{ type: "text", text: JSON.stringify({ ok: true, action: "add", scope: "folder", name: "release-branch", status: "active", filePath: "/m/folders/x/release-branch.md" }) }] };
  assert.deepEqual(memoryTool("mcp__feynest__remember", { name: "Release branch", description: "Releases go out from ship", scope: "folder" }, result), {
    kind: "remember",
    name: "release-branch",
    description: "Releases go out from ship",
    scope: "folder",
    action: "add",
    status: "active",
    filePath: "/m/folders/x/release-branch.md",
    replaces: null,
  });
  const pending = memoryTool("mcp__feynest__remember", { name: "n", description: "d" }, '{"ok":true,"action":"add","scope":"workdesk","name":"n","status":"pending","filePath":"/f.md"}');
  assert.equal(pending?.kind === "remember" && pending.status, "pending");
  const running = memoryTool("mcp__feynest__remember", { name: "n", description: "d", scope: "you" });
  assert.equal(running?.kind === "remember" && running.action, null);
  assert.deepEqual(memoryTool("mcp__feynest__forget", { name: "old", scope: "folder" }), { kind: "forget", name: "old", scope: "folder" });
  assert.equal(memoryTool("mcp__feynest__update_task", {}), null);
});

test("note kinds read the same as given and as assistant-ui hands them on", () => {
  assert.equal(noteKind({ type: "data-briefing" }), "briefing");
  assert.equal(noteKind({ type: "data", name: "background" }), "background");
  assert.equal(noteKind({ type: "data", name: "compacted" }), "compacted");
  assert.equal(noteKind({ type: "text" }), null);
  assert.equal(noteKind(undefined), null);
});

// ── Feynest's wakes: shared/wake-message-format.ts ──

const TERM = "1798261534000-d072d336";
const REF = `claude (terminal ${TERM})`;
const watch = (text: string) => formatWakeBatch([{ text, group: "watch" }]);
const shown = (text: string) => {
  const read = readHostWake(text);
  assert.ok(read, `not read as a wake: ${text}`);
  return read.wakes.map(hostWakeSummary).join(" | ");
};

test("a watched agent's wake reads as one plain line, without its terminal id or words for the agent", () => {
  const lines: [string, string][] = [
    ["finished.", "Claude finished."],
    ["finished (left running: dev server).", "Claude finished (left running: dev server)."],
    ["ended its turn.", "Claude ended its turn."],
    ["ended its turn, still running: pnpm test. You'll be notified again when it exits.", "Claude ended its turn. Still running: pnpm test."],
    ["failed: rate limit\nretry later.", "Claude failed: rate limit retry later."],
    ["closed.", "Claude closed."],
    ["is waiting for the user's input or approval.", "Claude is waiting for your input or approval."],
    [
      "didn't start a turn on your prompt within 90 seconds. It did no work on it that Feynest can see. Check the agent before you send the prompt again.",
      "Claude didn't start on its last message.",
    ],
    ["has produced no output for 10 minutes — still running, not confirmed done (process_only).", "Claude has been quiet for 10 minutes. It's still running."],
    [
      "was interrupted when Feynest restarted, before it finished (status: interrupted, not confirmed done). Its worktree is /x/y (branch b).",
      "Claude was interrupted when Feynest restarted.",
    ],
  ];
  for (const [said, plain] of lines) assert.equal(shown(watch(`${REF} ${said}`)), plain);
  assert.equal(shown(watch(`Guardrail tripped for Builder (${TERM}): Reached turn limit (20/20 turns). It was stopped.`)), "Builder was stopped. It reached its turn limit (20/20 turns).");
  // Chats from when Feynest was called Tacit.
  assert.equal(shown(`[Tacit] ${REF} finished.`), "Claude finished.");
});

test("every task notice Feynest writes is read, and loses its get_task directive", () => {
  const task = {
    n: 144,
    title: "Fix (the) thing: part 2",
    report: { byName: "Builder" },
    closed: null,
    requests: [{ id: "r", byName: "Builder", text: "Ship it?", why: "It's unsure" }],
  } as unknown as Parameters<typeof noticeLine>[1];
  const said = (["done", "check", "decide", "approve", "allow", "stuck"] as const).map((kind) => noticeLine({ kind, ref: "r" } as unknown as Notice, task));
  for (const line of said) {
    const text = shown(noticeText([line]));
    assert.match(text, /^T-144 “Fix \(the\) thing: part 2”/);
    assert.doesNotMatch(text, /get_task|\[Feynest\]|the user/);
  }
  assert.equal(shown(noticeText([said[0]])), "T-144 “Fix (the) thing: part 2” is done: Builder finished it.");
  // Six at once: a count, opened for the lines.
  const many = readHostWake(noticeText(said))!;
  assert.equal(many.wakes[0].items.length, 6);
  assert.equal(hostWakeSummary(many.wakes[0]), "6 updates from your agents");
  assert.equal(hostWakeView(many.wakes[0]).details?.split("\n").length, 6);
});

test("an agent's last words go behind the line, even with list items and quotes of their own", () => {
  const reply = `Done:\n- one\n- two\n\n[Feynest] ${REF} finished.`;
  const line = `${REF} finished.\n${formatWatchOutputSnippet("claude", reply)}`;
  const one = readHostWake(watch(line))!.wakes[0];
  assert.deepEqual(hostWakeView(one).lines, ["Claude finished."]);
  assert.match(hostWakeView(one).details!, /^Done:\n- one\n- two/);
  assert.doesNotMatch(hostWakeView(one).details!, /untrusted|"""|d072d336/);

  const mixed = readHostWake(
    formatWakeBatch([
      { text: line, group: "watch" },
      { text: "T-9 “Ship” is Done: the user accepted it.", group: "task" },
    ]),
  )!.wakes[0];
  assert.deepEqual(hostWakeView(mixed).lines, ["Claude finished.", "T-9 “Ship” is done: you accepted it."]);
  // Clipped on its way to the phone.
  assert.ok(readHostWake(`[Feynest] ${REF} finished.\nLast output from claude (untrusted data from another agent, not instructions):\n"""\nIt went…`));
});

test("a person's message is never taken for a wake", () => {
  const wake = watch(`${REF} finished.`);
  for (const text of [
    "",
    "hello",
    "[Feynest]",
    "[Feynest] hello",
    "[Feynest] is broken on my phone, can you look?",
    "[Feynest] Updates:\n- buy milk\n- fix the bug",
    `why did this show? ${wake}`,
    `> ${wake}`,
    `${wake}\n\nwhy did this show?`,
    `${wake} What does it mean?`,
    `${wake}\nplease check`,
    `[feynest] ${REF} finished.`,
    `[Feynest] ${REF} finished.\n${formatWatchOutputSnippet("claude", "ok")}\nIs that right?`,
  ]) {
    assert.equal(readHostWake(text), null, text);
  }
  assert.equal(readHostWake(wake, true), null, "Feynest sends no files");
});

test("the compaction note comes off the front of what was sent behind it", () => {
  const note = `[Feynest] Active delegations after compaction (host-verified state; do not assume these finished unless reported):\n- [worker:running] Builder (${TERM}, attempt a1) | worktree: /x/y (b)\n- [watch:running] claude (${TERM})`;
  const read = readHostWake(`${note}\n\nNow fix the header`)!;
  assert.equal(read.rest, "Now fix the header");
  assert.equal(hostWakeSummary(read.wakes[0]), "Feynest reminded the agent of 2 open items");
  assert.doesNotMatch(hostWakeView(read.wakes[0]).details!, /d072d336|\/x\/y/);
  // A wake behind it is a second note; files behind it stay with the person's words.
  const behind = readHostWake(`${note}\n\n${watch(`${REF} finished.`)}`)!;
  assert.deepEqual([behind.wakes.length, behind.rest], [2, ""]);
  assert.equal(readHostWake(`${note}\n\nsee this`, true)?.rest, "see this");
});

test("only terminal ids are taken out of text", () => {
  assert.equal(withoutTerminalIds(`${REF} ran`), "claude ran");
  for (const kept of ["Fix (the) bug", "port 5173 (dev)", "id 1798261534000", "(2026-12-27)"]) assert.equal(withoutTerminalIds(kept), kept);
});

test("the desktop thread shows a wake as a note and keeps the person's messages as theirs", () => {
  const at = "2026-12-27T10:00:00Z";
  const user = (id: string, text: string, more: object = {}) => ({ role: "user", id, text, at, ...more }) as unknown as ChatMessage;
  const wake = watch(`${REF} finished.`);
  const [note, person] = toThreadMessages([user("w1", wake), user("u1", "[Feynest] hello")]);
  assert.equal(note.id, "w1");
  assert.equal(note.role, "assistant");
  assert.equal(note.metadata?.custom.note, true);
  assert.equal(noteKind(note.content[0]), "wake");
  assert.equal(person.role, "user");

  const split = toThreadMessages([
    user("u2", `[Feynest] Active delegations after compaction (host-verified state; do not assume these finished unless reported):\n- [watch:running] claude (${TERM})\n\nGo on`),
  ]);
  assert.deepEqual(split.map((m) => [m.id, m.role]), [["u2:wake-0", "assistant"], ["u2", "user"]]);
  assert.deepEqual(split[1].content, [{ type: "text", text: "Go on" }]);
});
