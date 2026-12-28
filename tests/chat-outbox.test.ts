import { flushChatStateFiles } from "../electron/manager-chat/chat-state-file";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { ChatEngine, type ChatAgent, type ChatEngineDeps } from "../electron/manager-chat/chat-engine";
import { chatOutboxStore } from "../electron/manager-chat/outbox-store";
import { chatReactionStore } from "../electron/manager-chat/reaction-store";
import type { ChatEvent } from "../shared/chat-events";
import { replayChat, type ChatTranscript } from "../shared/chat-transcript";
import { MAX_QUEUED, mayRelease, queueReceipt } from "../shared/chat-outbox";
import { reactionNote, withoutReactionNote, withReaction } from "../shared/chat-reactions";

/** The durable outbox (T-147): nothing accepted is lost mid-turn, on Stop, in a crash or a restart, whoever the agent is. */

class Child extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin = new PassThrough();
  written: any[] = [];
  onWrite: (msg: any) => void = () => {};
  constructor() {
    super();
    let rest = "";
    this.stdin.on("data", (chunk) => {
      rest += chunk.toString();
      for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n")) {
        const msg = JSON.parse(rest.slice(0, at));
        rest = rest.slice(at + 1);
        this.written.push(msg);
        this.onWrite(msg);
      }
    });
  }
  print(msg: object) {
    this.stdout.write(`${JSON.stringify(msg)}\n`);
  }
  kill() {
    return true;
  }
}

/** An ACP agent (one message at a time) whose turns end when told. */
class Acp extends Child {
  private open: number[] = [];
  history: object[] = [];
  holdLoad = false;
  loadId = 0;
  constructor() {
    super();
    this.onWrite = (msg) => {
      if (msg.method === "initialize") this.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      if (msg.method === "session/new") this.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "ses_1" } });
      if (msg.method === "session/load") {
        this.loadId = msg.id;
        if (!this.holdLoad) this.load();
      }
      if (msg.method === "session/prompt") this.open.push(msg.id);
      if (msg.method === "session/cancel") this.end("cancelled");
    };
  }
  load() {
    for (const update of this.history) this.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_1", update } });
    this.print({ jsonrpc: "2.0", id: this.loadId, result: {} });
  }
  say(text: string) {
    this.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "ses_1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
  }
  end(stopReason = "end_turn") {
    for (const id of this.open.splice(0)) this.print({ jsonrpc: "2.0", id, result: { stopReason } });
  }
  prompts(): string[] {
    return this.written.filter((m) => m.method === "session/prompt").map((m) => m.params.prompt.map((p: any) => p.text ?? "").join(""));
  }
}

class Claude extends Child {
  say(text: string) {
    this.print({ type: "assistant", message: { id: `m${this.written.length}`, role: "assistant", content: [{ type: "text", text }] } });
  }
  end() {
    this.print({ type: "result", subtype: "success", is_error: false });
  }
  said(): string[] {
    return this.written.filter((m) => m.type === "user").map((m) => m.message.content.map((c: any) => c.text).join(""));
  }
}

const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};

function tmp(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-outbox-"));
  t.after(async () => { await flushChatStateFiles(); fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

let clock = Date.parse("2026-12-27T10:00:00Z");

function open(dir: string, agent: ChatAgent, child: Child, deps: Partial<ChatEngineDeps> = {}) {
  const events: ChatEvent[] = [];
  const children = [child];
  const engine = new ChatEngine({
    spawn: () => (children.length > 1 ? children.shift()! : children[0]) as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: agent, bridgeArgs: [], env: {} }),
    onEvent: (_id, event) => events.push(event),
    now: () => new Date((clock += 10)),
    outbox: chatOutboxStore(path.join(dir, "outbox.json"), () => {}),
    reactions: chatReactionStore(path.join(dir, "reactions.json"), () => {}),
    ...deps,
  });
  const start = (sessionId: string | null = null) => engine.start({ terminalId: "t1", agent, cwd: "/repo", sessionId });
  const view = (): ChatTranscript => replayChat(engine.snapshot("t1"));
  const live = (): ChatTranscript => replayChat(events);
  const said = () => view().messages.flatMap((m) => (m.role === "user" ? [m.text] : []));
  const waiting = () => view().queue.items.map((i) => i.text);
  return { engine, events, children, start, view, live, said, waiting };
}

test("ACP: messages sent mid-turn wait saved in the queue, and go one at a time in order", async (t) => {
  const dir = tmp(t);
  const acp = new Acp();
  const { engine, start, said, waiting, live } = open(dir, "opencode", acp);
  await start();
  await settle();
  engine.send("t1", "one");
  await settle();
  for (const text of ["two", "three", "four"]) assert.equal(engine.send("t1", text), true);
  assert.deepEqual(waiting(), ["two", "three", "four"]);
  await flushChatStateFiles();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "outbox.json"), "utf8"));
  assert.deepEqual(saved.chats.t1.items.map((i: any) => i.text), ["two", "three", "four"], "on disk after the coalesced write is flushed");
  for (let i = 0; i < 4; i++) {
    acp.say("ok");
    await settle();
    acp.end();
    await settle();
  }
  assert.deepEqual(acp.prompts(), ["one", "two", "three", "four"]);
  assert.deepEqual(said(), ["one", "two", "three", "four"]);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(live().queue.items, []);
});

test("ACP: Send now cuts in ahead and keeps everything else that was queued", async (t) => {
  const acp = new Acp();
  const { engine, start, waiting, view } = open(tmp(t), "antigravity", acp);
  await start();
  await settle();
  engine.send("t1", "one");
  await settle();
  acp.say("working");
  engine.send("t1", "two");
  engine.send("t1", "three");
  await settle();
  assert.equal(engine.sendNow("t1", "urgent"), true);
  await settle();
  assert.deepEqual(acp.prompts(), ["one", "urgent"]);
  assert.deepEqual(waiting(), ["two", "three"], "not discarded, as they once were");
  assert.equal(view().queue.paused, undefined);
  for (let i = 0; i < 3; i++) {
    acp.say("ok");
    await settle();
    acp.end();
    await settle();
  }
  assert.deepEqual(acp.prompts(), ["one", "urgent", "two", "three"]);
});

test("Stop keeps the queue for the person, across a restart, until a turn goes through or they send it", async (t) => {
  const dir = tmp(t);
  const acp = new Acp();
  const first = open(dir, "opencode", acp);
  await first.start();
  await settle();
  first.engine.send("t1", "one");
  await settle();
  acp.say("working");
  first.engine.send("t1", "two");
  first.engine.send("t1", "three");
  await settle();
  first.engine.interrupt("t1");
  await settle();
  assert.deepEqual(acp.prompts(), ["one"], "Stop sends nothing");
  assert.deepEqual(first.waiting(), ["two", "three"]);
  assert.equal(first.view().queue.paused, "stopped");
  first.engine.stopAll("restart");

  const acp2 = new Acp();
  await flushChatStateFiles();
  const second = open(dir, "opencode", acp2);
  assert.deepEqual(second.waiting(), ["two", "three"], "shown before the agent is even started");
  await second.start("ses_1");
  await settle();
  assert.deepEqual(acp2.prompts(), []);
  assert.equal(second.engine.sendQueued("t1", second.view().queue.items[1].id), true);
  await settle();
  assert.deepEqual(acp2.prompts(), ["three"]);
  acp2.say("ok");
  await settle();
  acp2.end();
  await settle();
  assert.deepEqual(acp2.prompts(), ["three", "two"], "a turn went through, so the rest follow");
});

test("Feynest dies mid-turn: what waited goes on by itself; the message being read is left to the person unless the record has it", async (t) => {
  const dir = tmp(t);
  const acp = new Acp();
  const first = open(dir, "opencode", acp);
  await first.start();
  await settle();
  first.engine.send("t1", "one");
  first.engine.send("t1", "two");
  await settle();
  // Nothing said yet, and Feynest is killed: no exit is ever recorded.
  const copy = path.join(dir, "after-crash.json");
  await flushChatStateFiles();
  fs.copyFileSync(path.join(dir, "outbox.json"), copy);

  const unread = new Acp();
  const a = open(dir, "opencode", unread, { outbox: chatOutboxStore(copy, () => {}) });
  await a.start("ses_1");
  await settle();
  assert.deepEqual(a.view().queue.items.map((i) => [i.text, i.held]), [["one", "unconfirmed"]]);
  assert.deepEqual(unread.prompts(), ["two"], "never sent twice, never dropped");

  await flushChatStateFiles();
  fs.copyFileSync(path.join(dir, "outbox.json"), copy);
  const read = new Acp();
  read.history = [{ sessionUpdate: "user_message_chunk", content: { type: "text", text: "one" } }, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hm" } }];
  const b = open(dir, "opencode", read, { outbox: chatOutboxStore(copy, () => {}) });
  await b.start("ses_1");
  await settle();
  assert.deepEqual(b.view().queue.items, [], "its own record shows it read that one");
  assert.deepEqual(read.prompts(), ["two"]);
});

test("an earlier message with the same words isn't taken for the one that was lost", async (t) => {
  const dir = tmp(t);
  const history: ChatEvent[] = [{ kind: "user_message", id: "h1", text: "yes", at: "2026-12-27T09:00:00Z" }, { kind: "turn_ended", outcome: "success" }];
  const claude = new Claude();
  const { engine, start, view } = open(dir, "claude", claude, { loadHistory: async () => history });
  await start("s1");
  engine.send("t1", "yes");
  claude.emit("exit", 1, null);
  await settle();
  assert.deepEqual(view().queue.items.map((i) => [i.text, i.held]), [["yes", "unconfirmed"]]);
  await start("s1");
  assert.equal(view().queue.items.length, 1);
  engine.stop("t1");
});

test("Claude: sent mid-turn it steers at once; 'after this' waits for the turn to end", async (t) => {
  const claude = new Claude();
  const { engine, start, said, waiting, view } = open(tmp(t), "claude", claude);
  await start();
  engine.send("t1", "one");
  claude.say("working");
  await settle();
  engine.send("t1", "steer", []);
  engine.send("t1", "later", [], { when: "after" });
  engine.send("t1", "last", [], { when: "after" });
  assert.deepEqual(claude.said(), ["one", "steer"]);
  assert.deepEqual(waiting(), ["later", "last"]);
  assert.ok(view().messages.some((m) => m.role === "user" && m.text === "steer" && m.steered));
  claude.end();
  await settle();
  assert.deepEqual(claude.said(), ["one", "steer", "later"], "one at a time");
  claude.say("ok");
  claude.end();
  await settle();
  assert.deepEqual(said(), ["one", "steer", "later", "last"]);
  engine.stop("t1");
});

test("a failed turn and an open question hold the queue", async (t) => {
  const claude = new Claude();
  const { engine, start, view } = open(tmp(t), "claude", claude);
  await start();
  engine.send("t1", "one");
  claude.say("working");
  await settle();
  engine.queue("t1", "later");
  claude.print({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["boom"] });
  await settle();
  assert.deepEqual(claude.said(), ["one"]);
  assert.equal(view().queue.paused, "failed");
  assert.equal(queueReceipt(view().queue, view().queue.items[0]), "paused");
  // A new message goes straight away; once it is through, so does the rest.
  engine.send("t1", "again");
  assert.deepEqual(claude.said(), ["one", "again"]);
  claude.say("ok");
  claude.end();
  await settle();
  assert.deepEqual(claude.said(), ["one", "again", "later"]);
  const base = { running: false, asking: false, retrying: false, limited: false, paused: false, waitUntil: null, now: 5 };
  assert.equal(mayRelease(base), true);
  for (const held of ["running", "asking", "retrying", "limited", "paused"] as const) assert.equal(mayRelease({ ...base, [held]: true }), false, held);
  engine.stop("t1");
});

test("out of usage: the queue waits for the reset and then goes by itself", async (t) => {
  const claude = new Claude();
  let now = Date.parse("2026-12-27T10:00:00Z");
  const { engine, start, view } = open(tmp(t), "claude", claude, { now: () => new Date(now) });
  await start();
  const until = "2026-12-27T10:00:01.000Z";
  engine.waitForLimit("t1", until);
  engine.queue("t1", "after the reset");
  await settle();
  assert.deepEqual(claude.said(), []);
  assert.equal(queueReceipt(view().queue, view().queue.items[0]), "limit");
  now += 2000;
  engine.waitForLimit("t1", until);
  await settle();
  assert.deepEqual(claude.said(), ["after the reset"]);
  assert.equal(view().queue.waitUntil, undefined);
  engine.stop("t1");
});

test("a message sent before the agent is ready and then stopped goes back to the queue", async (t) => {
  const acp = new Acp();
  acp.holdLoad = true;
  const { engine, start, view, live, said, waiting } = open(tmp(t), "antigravity", acp);
  await start("ses_1");
  await settle();
  engine.send("t1", "too soon");
  assert.deepEqual(said(), ["too soon"]);
  engine.interrupt("t1");
  acp.load();
  await settle();
  assert.deepEqual(acp.prompts(), []);
  assert.deepEqual(live().messages, []);
  assert.equal(live().running, false);
  assert.deepEqual(waiting(), ["too soon"]);
  assert.equal(view().queue.paused, "stopped");
});

test("the same id sent again is the same message, also after a restart", async (t) => {
  const dir = tmp(t);
  const claude = new Claude();
  const { engine, start } = open(dir, "claude", claude);
  await start();
  const opts = { fromHost: true, fromPhone: true, id: "phone-123456" };
  assert.equal(engine.send("t1", "hi", [], opts), true);
  assert.equal(engine.send("t1", "hi", [], opts), true);
  assert.deepEqual(claude.said(), ["hi"]);
  claude.say("hello");
  claude.end();
  await settle();
  engine.stop("t1");
  await flushChatStateFiles();
  const again = open(dir, "claude", new Claude());
  assert.equal(again.engine.send("t1", "hi", [], opts), true);
  assert.deepEqual(again.waiting(), []);
});

test("a send that can't be saved is refused, and so is one past the limit", async (t) => {
  const acp = new Acp();
  let broken = false;
  const { engine, start, waiting } = open(tmp(t), "opencode", acp, {
    outbox: { get: () => null, set: () => { if (broken) throw new Error("ENOSPC"); }, delete: () => {} },
  });
  await start();
  await settle();
  engine.send("t1", "one");
  broken = true;
  assert.equal(engine.send("t1", "two", [], { id: "id-000002" }), false);
  assert.deepEqual(waiting(), []);
  broken = false;
  assert.equal(engine.send("t1", "two", [], { id: "id-000002" }), true, "a refused id can be tried again");
  for (let i = 1; i < MAX_QUEUED; i++) assert.equal(engine.send("t1", `m${i}`), true);
  assert.equal(engine.send("t1", "one too many"), false);
  assert.equal(waiting().length, MAX_QUEUED);
});

test("queued messages can be edited and removed; one whose file is gone is set aside and the rest go", async (t) => {
  const acp = new Acp();
  const { engine, start, view, waiting } = open(tmp(t), "opencode", acp, { fileExists: (p) => p !== "/gone.png" });
  await start();
  await settle();
  engine.send("t1", "one");
  await settle();
  engine.send("t1", "with a file", [{ name: "gone.png", path: "/gone.png", kind: "image" }]);
  engine.send("t1", "two");
  engine.send("t1", "three");
  const [, two, three] = view().queue.items;
  assert.equal(engine.editQueued("t1", two.id, "two, edited"), true);
  assert.equal(engine.removeQueued("t1", three.id), true);
  assert.equal(engine.editQueued("t1", three.id, "x"), false);
  acp.say("ok");
  await settle();
  acp.end();
  await settle();
  assert.deepEqual(acp.prompts(), ["one", "two, edited"]);
  assert.deepEqual(waiting(), ["with a file"]);
  assert.equal(view().queue.items[0].held, "failed");
});

test("Feynest's own messages wait in the same queue without being listed as the person's", async (t) => {
  const acp = new Acp();
  const { engine, start, waiting } = open(tmp(t), "opencode", acp);
  await start();
  await settle();
  engine.send("t1", "one");
  await settle();
  engine.send("t1", "Fixer finished.", [], { fromHost: true });
  engine.send("t1", "from my phone", [], { fromHost: true, fromPhone: true });
  assert.deepEqual(waiting(), ["from my phone"]);
  acp.say("ok");
  await settle();
  acp.end();
  await settle();
  assert.deepEqual(acp.prompts(), ["one", "Fixer finished."]);
});

test("an unreadable outbox file is kept beside the new one, never silently overwritten", (t) => {
  const dir = tmp(t);
  const file = path.join(dir, "outbox.json");
  fs.writeFileSync(file, "{ half a fi");
  const store = chatOutboxStore(file, () => {});
  store.set("t1", { items: [], handed: [], recent: [] });
  assert.equal(fs.readFileSync(`${file}.unreadable`, "utf8"), "{ half a fi");
});

test("reactions: kept across a restart, told to the agent once with the next message, and stripped from the record", async (t) => {
  const dir = tmp(t);
  const claude = new Claude();
  const { engine, start, view } = open(dir, "claude", claude);
  await start();
  engine.send("t1", "ship it?");
  claude.say("Shipped the fix.");
  await settle();
  const reply = () => view().messages.find((m) => m.role === "assistant")!;
  assert.equal(engine.react("t1", reply().id, "👍"), false, "not while it is still being written");
  claude.end();
  await settle();
  assert.equal(engine.react("t1", reply().id, "👍"), true);
  assert.equal(engine.react("t1", view().messages[0].id, "👍"), false, "the person's reactions go on what the agent said");
  assert.equal(engine.react("t1", "nope", "👍"), false);
  assert.deepEqual((reply() as any).reactions, { user: "👍" });
  assert.deepEqual(claude.said(), ["ship it?"], "a reaction starts no turn");
  assert.equal(engine.reactAsAgent("t1", "👀"), true);
  assert.deepEqual((view().messages[0] as any).reactions, { agent: "👀" });

  engine.send("t1", "next thing");
  const told = claude.said()[1];
  assert.ok(told.startsWith("next thing\n\n<feynest-note>") && told.includes("👍") && told.includes("Shipped the fix."));
  assert.equal(view().messages.filter((m) => m.role === "user").at(-1)!.role === "user" && (view().messages.at(-1) as any).text, "next thing");
  engine.send("t1", "and more");
  assert.equal(claude.said()[2], "and more", "told once");
  engine.stop("t1");

  const history: ChatEvent[] = [
    { kind: "user_message", id: "h1", text: "ship it?", at: "2026-12-27T09:00:00Z" },
    { kind: "block_start", key: "k", block: "text" }, { kind: "text_delta", key: "k", text: "Shipped the fix." }, { kind: "block_done", key: "k", text: "Shipped the fix." },
    { kind: "turn_ended", outcome: "success" },
    { kind: "user_message", id: "h2", text: told, at: "2026-12-27T09:01:00Z" },
  ];
  await flushChatStateFiles();
  const again = open(dir, "claude", new Claude(), { loadHistory: async () => history });
  await again.start("s1");
  const { messages } = again.view();
  assert.deepEqual((messages[0] as any).reactions, { agent: "👀" });
  assert.deepEqual((messages[1] as any).reactions, { user: "👍" });
  assert.equal((messages[2] as any).text, "next thing");
  assert.equal(again.engine.react("t1", messages[1].id, null), true);
  assert.equal((again.view().messages[1] as any).reactions, undefined);
  again.engine.stop("t1");
});

test("a reaction replaces the one before it, each side its own", () => {
  assert.deepEqual(withReaction({ user: "👍", agent: "👀" }, "user", "✅"), { user: "✅", agent: "👀" });
  assert.deepEqual(withReaction({ user: "👍" }, "user", null), undefined);
  assert.equal(withoutReactionNote(`hi${reactionNote([{ emoji: "❤️", excerpt: "a </feynest-note> b" }])}`), "hi");
});
