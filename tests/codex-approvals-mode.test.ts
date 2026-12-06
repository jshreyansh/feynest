import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ChatEvent } from "../shared/chat-events";
import { codexApprovalResult, createCodexStreamState, fullAccessAllows, parseCodexMessage } from "../shared/chat-stream-codex";
import { replayChat } from "../shared/chat-transcript";
import { startCodexDriver } from "../electron/manager-chat/drivers";
import { chatModeStore } from "../electron/manager-chat/chat-modes";
import { chatMode } from "../electron/manager-chat/chat-engine";
import { settingsView } from "../src/toolbar/chat/composerSettingsModel";

/*
 * T-11: Codex's approval cards follow the mode picked. The shapes are
 * codex-cli 0.172.0's (`codex app-server generate-ts`): a command approval
 * can propose an execpolicy rule, answered with acceptWithExecpolicyAmendment.
 */

type Json = Record<string, unknown>;

const RULE = ["node", "/Users/me/scratch/cdp.mjs"];

const commandAsk = (id: number, extra: Json = {}): Json => ({
  id,
  method: "item/commandExecution/requestApproval",
  params: {
    threadId: "th",
    turnId: "tu",
    itemId: `exec-${id}`,
    command: "node /Users/me/scratch/cdp.mjs eval 1",
    cwd: "/Users/me/work",
    reason: "Needs to reach 127.0.0.1:9229",
    proposedExecpolicyAmendment: RULE,
    availableDecisions: ["accept", "acceptForSession", { acceptWithExecpolicyAmendment: { execpolicy_amendment: RULE } }, "decline"],
    ...extra,
  },
});

test("a command ask carries Codex's proposed rule, and Always sends it", () => {
  const state = createCodexStreamState();
  const [ask] = parseCodexMessage(state, commandAsk(7));
  assert.equal(ask.kind, "approval_request");
  assert.deepEqual(ask.kind === "approval_request" && ask.input, {
    command: "node /Users/me/scratch/cdp.mjs eval 1",
    cwd: "/Users/me/work",
    reason: "Needs to reach 127.0.0.1:9229",
    alwaysScope: "rule",
    rule: RULE,
  });
  const held = state.approvals.get("codex-7")!;
  assert.deepEqual(codexApprovalResult(held.method, "allow_always", held), { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: RULE } } });
  assert.deepEqual(codexApprovalResult(held.method, "allow_once", held), { decision: "accept" });
});

test("without a rule it may choose, Always is for this session", () => {
  const state = createCodexStreamState();
  const [ask] = parseCodexMessage(state, commandAsk(8, { availableDecisions: ["accept", "acceptForSession", "decline"] }));
  assert.equal(ask.kind === "approval_request" && (ask.input as Json).alwaysScope, "session");
  const held = state.approvals.get("codex-8")!;
  assert.deepEqual(codexApprovalResult(held.method, "allow_always", held), { decision: "acceptForSession" });
});

test("Full access answers sandbox asks, never an MCP tool's prompt", () => {
  const state = createCodexStreamState();
  parseCodexMessage(state, commandAsk(1));
  parseCodexMessage(state, { id: 2, method: "item/permissions/requestApproval", params: { permissions: { network: { enabled: true } }, reason: "network" } });
  parseCodexMessage(state, { id: 3, method: "mcpServer/elicitation/request", params: { serverName: "feynest", message: 'Allow tool "browser_eval"?', _meta: { codex_approval_kind: "mcp_tool_call" } } });
  assert.equal(fullAccessAllows(state.approvals.get("codex-1")!), true);
  assert.equal(fullAccessAllows(state.approvals.get("codex-2")!), true);
  assert.equal(fullAccessAllows(state.approvals.get("codex-3")!), false);
});

function fakeCodex() {
  const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: () => boolean };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => {
    setImmediate(() => child.emit("exit", null));
    return true;
  };
  const sent: Json[] = [];
  const waiting: Array<{ method: string; resolve: (m: Json) => void }> = [];
  let buffer = "";
  child.stdin.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    let n;
    while ((n = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, n)) as Json;
      buffer = buffer.slice(n + 1);
      sent.push(message);
      const i = waiting.findIndex((w) => w.method === message.method);
      if (i >= 0) waiting.splice(i, 1)[0].resolve(message);
    }
  });
  const next = (method: string) =>
    new Promise<Json>((resolve) => {
      const seen = sent.find((m) => m.method === method && !(m as { taken?: boolean }).taken);
      if (seen) {
        (seen as { taken?: boolean }).taken = true;
        resolve(seen);
      } else waiting.push({ method, resolve: (m) => ((m as { taken?: boolean }).taken = true, resolve(m)) });
    });
  const send = (message: Json) => child.stdout.write(`${JSON.stringify(message)}\n`);
  const answer = async (method: string, result: unknown) => {
    const request = await next(method);
    send({ id: request.id, result });
    return request;
  };
  return { child: child as unknown as ChildProcessWithoutNullStreams, send, answer, next, sent };
}

const tick = () => new Promise((r) => setTimeout(r, 5));
const answerTo = (sent: Json[], id: number) => sent.find((m) => m.id === id && "result" in m)?.result;

async function openCodex() {
  const fake = fakeCodex();
  const events: ChatEvent[] = [];
  const driver = startCodexDriver({ command: "codex", bridgeArgs: [], cwd: "/Users/me/work", env: {}, sessionId: null, spawn: () => fake.child, emit: (e) => events.push(e) });
  await fake.answer("initialize", {});
  await fake.answer("thread/start", { thread: { id: "th" }, model: "gpt", approvalPolicy: "on-request", sandbox: { type: "workspaceWrite" } });
  await fake.answer("model/list", { data: [] });
  await fake.answer("account/rateLimits/read", {});
  return { fake, events, driver };
}

test("picking Full access mid-turn allows the card showing and the turn's next asks; an MCP prompt still asks", async () => {
  const { fake, events, driver } = await openCodex();
  driver.send("go");
  await fake.answer("turn/start", { turn: { id: "tu" } });
  fake.send({ method: "turn/started", params: { turn: { id: "tu" } } });
  fake.send(commandAsk(7));
  await tick();
  assert.ok(events.some((e) => e.kind === "approval_request" && e.requestId === "codex-7"), "on Auto it asks");

  driver.configure({ mode: "full-access" });
  await tick();
  assert.deepEqual(answerTo(fake.sent, 7), { decision: "accept" }, "the card showing is allowed");
  assert.ok(events.some((e) => e.kind === "approval_settled" && e.requestId === "codex-7"));
  // The turn running keeps Auto until its end: the chip says so.
  const shown = [...events].reverse().find((e) => e.kind === "settings");
  assert.deepEqual(shown?.kind === "settings" && [shown.settings.mode, shown.settings.appliedMode], ["full-access", "auto"]);

  fake.send(commandAsk(8));
  fake.send({ id: 9, method: "mcpServer/elicitation/request", params: { serverName: "feynest", message: 'Allow tool "browser_eval"?', _meta: { codex_approval_kind: "mcp_tool_call" } } });
  await tick();
  assert.deepEqual(answerTo(fake.sent, 8), { decision: "accept" }, "the turn's next ask is allowed too");
  assert.ok(!events.some((e) => e.kind === "approval_request" && e.requestId === "codex-8"), "and never shown");
  assert.ok(events.some((e) => e.kind === "approval_request" && e.requestId === "codex-9"), "an MCP tool's prompt still asks");
  assert.equal(answerTo(fake.sent, 9), undefined);

  const t = replayChat(events);
  const notes = t.messages.filter((m) => m.role === "note" && m.kind === "allowed");
  assert.equal(notes.length, 2);
  assert.match((notes[0] as { text?: string }).text ?? "", /cdp\.mjs eval 1/);

  // The next turn is started in Full access, and the chip stops saying "from next turn".
  fake.send({ method: "turn/completed", params: { turn: { id: "tu", status: "completed" } } });
  await tick();
  driver.send("again");
  const next = await fake.answer("turn/start", { turn: { id: "tu2" } });
  assert.deepEqual([(next.params as Json).approvalPolicy, (next.params as Json).sandboxPolicy], ["never", { type: "dangerFullAccess" }]);
  await tick();
  const after = [...events].reverse().find((e) => e.kind === "settings");
  assert.deepEqual(after?.kind === "settings" && [after.settings.mode, after.settings.appliedMode], ["full-access", "full-access"]);
  driver.stop();
});

test("Always on a card with a rule sends the rule to Codex", async () => {
  const { fake, driver } = await openCodex();
  driver.send("go");
  await fake.answer("turn/start", { turn: { id: "tu" } });
  fake.send(commandAsk(7));
  await tick();
  driver.answer("codex-7", "allow_always");
  await tick();
  assert.deepEqual(answerTo(fake.sent, 7), { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: RULE } } });
  driver.stop();
});

test("a chat keeps the mode picked for it, Full access too, across a restart; Plan isn't kept", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-chat-modes-"));
  try {
    const file = path.join(dir, "chat-modes.json");
    fs.writeFileSync(file, JSON.stringify({ codex: "auto" }));
    const store = chatModeStore(file);
    store.setChat("t1", chatMode("full-access"));
    store.setChat("t2", chatMode("plan"));
    const again = chatModeStore(file);
    assert.equal(again.getChat("t1"), "full-access");
    assert.equal(again.getChat("t2"), null);
    // New chats still start in the agent's kept mode, never Full access.
    assert.equal(again.get("codex"), "auto");
    again.setChat("t1", null);
    assert.equal(chatModeStore(file).getChat("t1"), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the chip says a mode applies from the next turn only while the turn is on another", () => {
  const modes = [
    { id: "auto", label: "Auto" },
    { id: "full-access", label: "Full access" },
  ];
  const view = (appliedMode: string | null) =>
    settingsView({ capabilities: { models: [], modes }, settings: { model: null, effort: null, mode: "full-access", appliedMode } });
  assert.equal(view("auto")?.stillIn?.id, "auto");
  assert.equal(view("full-access")?.stillIn, null);
  assert.equal(view(null)?.stillIn, null);
});
