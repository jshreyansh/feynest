import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { WakeOutbox, WAKE_COALESCE_MS, type WakeRecipient } from "../electron/wake-outbox.ts";
import { isTaskWakeStillValid, ManagerNotices, renderTaskWakeLine } from "../electron/manager-notices.ts";
import { TaskStore } from "../electron/task-store.ts";
import { TaskRunner, type TaskTerminal } from "../electron/task-runner.ts";
import { parseNewTask } from "../shared/task-ops.ts";
import * as T from "../shared/task.ts";
import { ChatEngine } from "../electron/manager-chat/chat-engine.ts";
import type { ChatEvent } from "../shared/chat-events.ts";

function makeWorld(opts: { maxWakesPerHour?: number } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wake-outbox-"));
  let now = 1_000_000;
  const busy = new Set<string>();
  const drafts = new Set<string>();
  const delivered: Array<{ to: string; text: string }> = [];
  const capAlerts: Array<{ subscriberId: string; detail: string }> = [];
  const wakeTargets: Array<{ subscriberId: string; targets: readonly string[] }> = [];
  const recipients = new Map<string, WakeRecipient>([
    ["mgr", { id: "mgr", name: "Manager", running: true, inChat: true }],
    ["w1", { id: "w1", name: "Worker 1", running: true, inChat: false }],
  ]);
  const outbox = new WakeOutbox({
    recipient: async (id) => recipients.get(id) ?? null,
    isBusy: (id) => busy.has(id),
    hasDraft: (id) => drafts.has(id),
    deliver: async (to, text) => {
      delivered.push({ to: to.id, text });
      return { status: "delivered" };
    },
    onWakeDelivered: (subscriberId, targets) => wakeTargets.push({ subscriberId, targets }),
    onCapHit: (subscriberId, detail) => capAlerts.push({ subscriberId, detail }),
    file: path.join(root, "wake-outbox.json"),
    coalesceMs: WAKE_COALESCE_MS,
    maxWakesPerHour: opts.maxWakesPerHour ?? 60,
    now: () => now,
  });
  return {
    root,
    outbox,
    busy,
    drafts,
    delivered,
    capAlerts,
    wakeTargets,
    advance: async (ms = WAKE_COALESCE_MS) => {
      now += ms;
      await outbox.flush();
    },
    cleanup: () => {
      outbox.stop();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test("episode priority dedupe: ask > task > watch delivers only one wake", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const w = makeWorld();
  t.after(w.cleanup);

  // Watch arrives first, then task for same (mgr, worker1:ep1) -> watch dropped.
  w.outbox.enqueue({
    key: "watch:1",
    subscriberId: "mgr",
    workdesk: "wd",
    source: "watch",
    group: "watch",
    episodeKey: "worker1:1",
    targetId: "worker1",
    text: "Worker 1 finished.",
  });
  w.outbox.enqueue({
    key: "task:1",
    subscriberId: "mgr",
    workdesk: "wd",
    source: "task",
    group: "task",
    episodeKey: "worker1:1",
    targetId: "worker1",
    text: 'T-1 "Fix" is Done.',
  });
  await w.advance();
  assert.equal(w.delivered.length, 1);
  assert.match(w.delivered[0].text, /A task you handed out: T-1 "Fix" is Done\./);
  assert.doesNotMatch(w.delivered[0].text, /Worker 1 finished/);

  // Ask handles episode 2 -> both task and watch for episode 2 are suppressed.
  w.outbox.recordHandledEpisode("mgr", "worker1:2", "ask");
  const watchEnqueued = w.outbox.enqueue({
    key: "watch:2",
    subscriberId: "mgr",
    workdesk: "wd",
    source: "watch",
    group: "watch",
    episodeKey: "worker1:2",
    targetId: "worker1",
    text: "Worker 1 finished ep 2.",
  });
  assert.equal(watchEnqueued, false);
  await w.advance();
  assert.equal(w.delivered.length, 1);
});

test("Bug F: busy subscriber holds wakes in host, Stop pauses until next user turn, draft holds wakes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const w = makeWorld();
  t.after(w.cleanup);

  // Subscriber is busy (e.g. ACP chat mid-turn or Codex mid-turn).
  w.busy.add("mgr");
  w.outbox.enqueue({
    key: "watch:busy",
    subscriberId: "mgr",
    workdesk: "wd",
    source: "watch",
    group: "watch",
    targetId: "w1",
    text: "Worker 1 finished.",
  });
  await w.advance();
  assert.equal(w.delivered.length, 0, "held while busy");
  assert.equal(w.outbox.waiting("mgr").length, 1);

  // User presses Stop -> subscriber becomes idle, but wake MUST survive and NOT restart agent.
  w.outbox.onSubscriberInterrupted("mgr");
  w.busy.delete("mgr");
  w.outbox.pokeSubscriber("mgr");
  await w.advance(100);
  assert.equal(w.delivered.length, 0, "held after Stop so Stop never restarts the agent");
  assert.equal(w.outbox.waiting("mgr").length, 1, "held wake survived Stop");

  // User starts typing a draft, then sends a new turn -> cleared Stop pause, but still held while draft exists.
  w.drafts.add("mgr");
  w.outbox.onSubscriberUserTurn("mgr");
  await w.advance(100);
  assert.equal(w.delivered.length, 0, "held while user has unsent composer draft");

  // Draft cleared and subscriber idle -> wake delivers once!
  w.drafts.delete("mgr");
  w.outbox.pokeSubscriber("mgr");
  await w.advance(100);
  assert.equal(w.delivered.length, 1);
  assert.match(w.delivered[0].text, /Worker 1 finished/);
  assert.deepEqual(w.wakeTargets, [{ subscriberId: "mgr", targets: ["w1"] }]);
});

test("hourly wake cap holds excess wakes and alerts the user once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const w = makeWorld({ maxWakesPerHour: 2 });
  t.after(w.cleanup);

  for (let i = 1; i <= 3; i++) {
    w.outbox.enqueue({
      key: `watch:cap:${i}`,
      subscriberId: "mgr",
      workdesk: "wd",
      source: "watch",
      group: "watch",
      text: `Update ${i}`,
    });
    await w.advance();
  }
  assert.equal(w.delivered.length, 2, "capped at 2 wakes/hour");
  assert.equal(w.capAlerts.length, 1, "user alerted once when cap hit");
  assert.match(w.capAlerts[0].detail, /safety limit of 2 automatic wakes/i);
});

test("ManagerNotices wired to shared WakeOutbox deduplicates task + watch on same episode", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notices-outbox-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let now = 2_000_000;
  const store = new TaskStore(path.join(root, "tasks"));
  const terminals = new Map<string, TaskTerminal>([
    ["m", { id: "m", name: "Manager", type: "antigravity", workdesk: "w", worktree: "/p", running: true, agent: true, manager: true, here: true }],
    ["a", { id: "a", name: "Worker A", type: "claude", workdesk: "w", worktree: "/p", running: true, agent: true, manager: false, here: true }],
  ]);
  const told: Array<{ to: string; text: string }> = [];
  const outbox = new WakeOutbox({
    recipient: async (id) => {
      const term = terminals.get(id);
      return term ? { id: term.id, name: term.name, running: term.running, inChat: true } : null;
    },
    isBusy: () => false,
    hasDraft: () => false,
    stillValid: (item) => (item.source === "task" ? isTaskWakeStillValid(item, (wd, id) => store.get(wd, id)) : true),
    renderItem: (item, recipient) => (item.source === "task" ? renderTaskWakeLine(item, recipient, (wd, id) => store.get(wd, id)) : item.text),
    deliver: async (to, text) => {
      told.push({ to: to.id, text });
      return { status: "delivered" };
    },
    now: () => now,
  });
  const runner = new TaskRunner({
    store,
    terminal: async (id) => terminals.get(id) ?? null,
    send: async () => ({ status: "delivered" }),
    unsend: () => {},
    flush: async () => {},
    hasMail: () => false,
    busy: () => false,
    interrupt: () => true,
    snapshot: () => null,
    tokens: () => null,
    observe: async () => ({ files: [], known: true, shared: false }),
    landed: async () => null,
    inChat: () => false,
    awaits: () => false,
    cantOpen: async () => null,
    reaches: async () => false,
    reach: async () => "",
    now: () => now,
  });
  const notices = new ManagerNotices({
    get: (wd, id) => store.get(wd, id),
    terminal: async (id) => terminals.get(id) ?? null,
    manager: async () => "m",
    send: async () => ({ status: "delivered" }),
    outbox,
    episodeKeyOf: (workerId) => `${workerId}:1`,
    now: () => now,
  });
  store.on("changed", (c) => notices.observe(c));
  t.after(() => {
    runner.stop();
    notices.stop();
  });

  const task = store.create("w", parseNewTask({ title: "Build feature", check: "never" }), "user");
  await runner.agentHandOver("m", task.id, { terminal: "a" });
  await runner.agentAsk("a", task.id, { question: "Which app?" }, "decide");
  assert.equal(outbox.waiting("m")[0]?.episodeKey, undefined, "question must not claim the completion episode");
  now += WAKE_COALESCE_MS;
  await outbox.flush();
  assert.equal(told.length, 1);
  await runner.answer("w", task.id, store.get("w", task.id)!.requests[0].id, "Feynest", "user");
  // Simulate watch firing for worker a episode 1 right before task finishes on same episode.
  outbox.enqueue({
    key: "watch:a:1",
    subscriberId: "m",
    workdesk: "w",
    source: "watch",
    group: "watch",
    episodeKey: "a:1",
    targetId: "a",
    text: "Worker A finished.",
  });
  await runner.agentFinish("a", task.id, { summary: "All good", lines: [] });
  now += WAKE_COALESCE_MS;
  await outbox.flush();
  assert.equal(told.length, 2, "question and later completion both delivered");
  assert.match(told[1].text, /T-1 “Build feature” is Done/);
  assert.doesNotMatch(told[1].text, /Worker A finished\./, "lower-priority watch dropped for same episode");
});

test("a queued wake that the user accepted a task is dropped, from the outbox file or the old notices file (T-142)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "notices-accepted-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let now = 3_000_000;
  const store = new TaskStore(path.join(root, "tasks"));
  const get = (wd: string, id: string) => store.get(wd, id);
  // One task closed by the user, one by its worker, both handed out by m.
  const closedBy = (title: string, by: "user" | "terminal:a") => {
    const id = store.create("w", parseNewTask({ title }), "user").id;
    store.change("w", id, by, (task, ctx) => T.accept(task, ctx));
    return store.get("w", id)!;
  };
  const accepted = closedBy("Accepted", "user");
  const finished = closedBy("Finished", "terminal:a");
  const notice = (task: T.Task) => ({ key: `w/${task.id}|done|${task.closed!.at}`, workdesk: "w", task: task.id, kind: "done" as const, ref: task.closed!.at, to: "m", worker: "a", at: now });
  const wake = (task: T.Task) => ({ key: notice(task).key, subscriberId: "m", workdesk: "w", source: "task" as const, group: "task" as const, text: `${task.title} is Done`, meta: { taskNotice: notice(task) }, at: now });
  const recipient: WakeRecipient = { id: "m", name: "Manager", running: true, inChat: true };

  assert.equal(isTaskWakeStillValid(wake(accepted), get), false);
  assert.equal(renderTaskWakeLine(wake(accepted), recipient, get), null);
  assert.equal(isTaskWakeStillValid(wake(finished), get), true);
  assert.match(renderTaskWakeLine(wake(finished), recipient, get)!, /“Finished” is Done/);

  const told: string[] = [];
  const open = (file: string) =>
    new WakeOutbox({
      recipient: async () => recipient,
      isBusy: () => false,
      hasDraft: () => false,
      stillValid: (item) => isTaskWakeStillValid(item, get),
      renderItem: (item, to) => renderTaskWakeLine(item, to, get),
      deliver: async (_to, text) => {
        told.push(text);
        return { status: "delivered" };
      },
      file,
      now: () => now,
    });

  // Saved in the outbox by the version before.
  const outboxFile = path.join(root, "wake-outbox.json");
  fs.writeFileSync(outboxFile, JSON.stringify({ pending: [wake(accepted), wake(finished)], sent: [] }));
  const restored = open(outboxFile);
  t.after(() => restored.stop());
  assert.equal(restored.waiting("m").length, 2);
  now += WAKE_COALESCE_MS;
  await restored.flush();
  assert.equal(told.length, 1);
  assert.match(told[0], /“Finished” is Done/);
  assert.doesNotMatch(told[0], /Accepted/);
  assert.equal(restored.waiting("m").length, 0);

  // Saved in the notices file from before the outbox: never moved into it.
  const noticesFile = path.join(root, "manager-notices.json");
  fs.writeFileSync(noticesFile, JSON.stringify({ pending: [notice(accepted), notice(finished)], sent: [] }));
  const migrated = open(path.join(root, "wake-outbox-2.json"));
  const notices = new ManagerNotices({ get, terminal: async () => null, manager: async () => "m", send: async () => ({ status: "delivered" }), outbox: migrated, file: noticesFile, now: () => now });
  t.after(() => notices.stop());
  assert.deepEqual(notices.waiting().map((n) => n.task), [finished.id]);
});

test("ACP Send now cancels open prompt and dispatches the new message immediately", async () => {
  const sentRpc: Array<Record<string, unknown>> = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    kill: () => {
      child.emit("exit", 0, null);
      return true;
    },
  }) as unknown as ChildProcessWithoutNullStreams;

  let activePromptRpcId: number | null = null;
  let lineBuf = "";
  stdin.on("data", (chunk: Buffer) => {
    lineBuf += chunk.toString();
    let idx = lineBuf.indexOf("\n");
    while (idx >= 0) {
      const msg = JSON.parse(lineBuf.slice(0, idx)) as Record<string, unknown>;
      lineBuf = lineBuf.slice(idx + 1);
      sentRpc.push(msg);
      if (msg.method === "initialize") {
        stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } })}\n`);
      } else if (msg.method === "session/new") {
        stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess-1" } })}\n`);
      } else if (msg.method === "session/prompt") {
        activePromptRpcId = msg.id as number;
        const promptParts = (msg.params as { prompt?: Array<{ text?: string }> })?.prompt ?? [];
        const text = promptParts[0]?.text ?? "";
        if (text === "Second urgent message") {
          stdout.write(
            `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Handled immediately!" } } } })}\n`,
          );
          stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } })}\n`);
        }
      } else if (msg.method === "session/cancel" && activePromptRpcId !== null) {
        const cancelledId = activePromptRpcId;
        activePromptRpcId = null;
        stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: cancelledId, result: { stopReason: "cancelled" } })}\n`);
      }
      idx = lineBuf.indexOf("\n");
    }
  });

  const events: ChatEvent[] = [];
  let userTurns = 0;
  let interrupts = 0;
  const engine = new ChatEngine({
    spawn: () => child,
    prepare: async () => ({ command: "agy", bridgeArgs: [], env: {} }),
    onEvent: (_id, event) => events.push(event),
    onUserTurn: () => { userTurns += 1; },
    onInterrupt: () => { interrupts += 1; },
  });

  await engine.start({ terminalId: "t1", agent: "antigravity", cwd: "/tmp", sessionId: null });
  await new Promise((r) => setTimeout(r, 20));

  // Start a turn that hangs open (like a `schedule` timer).
  engine.send("t1", "First long turn");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(engine.isBusy("t1"), true);

  // User clicks "Send now" -> sends session/cancel, waits for cancelled turn_ended, immediately sends second message!
  const ok = engine.sendNow("t1", "Second urgent message");
  assert.equal(ok, true);
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(interrupts, 0, "Send now does not trigger Stop pause");
  assert.equal(userTurns, 2);
  assert.ok(sentRpc.some((m) => m.method === "session/cancel"), "sent session/cancel");
  const prompts = sentRpc.filter((m) => m.method === "session/prompt");
  assert.equal(prompts.length, 2, "dispatched second prompt immediately after cancel");
  assert.equal(engine.lastAssistantReply("t1")?.text, "Handled immediately!");
  engine.send("t1", "Automated worker result", [], { fromHost: true });
  assert.equal(userTurns, 2, "host messages never lift the user Stop pause");
  engine.stop("t1");
});
