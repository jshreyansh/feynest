import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { startAcpDriver } from "../electron/manager-chat/acp-driver";
import { acpTurnEnded } from "../shared/chat-stream-acp";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createClaudeStreamState, parseClaudeLine } from "../shared/chat-stream-claude";
import { createCodexStreamState, parseCodexMessage } from "../shared/chat-stream-codex";
import { createAcpStreamState, parseAcpUpdate } from "../shared/chat-stream-acp";
import { EMPTY_TRANSCRIPT, reduceChat, replayChat } from "../shared/chat-transcript";
import { patchSubagentRun } from "../shared/chat-subagents";
import type { ChatEvent } from "../shared/chat-events";
import { SubagentTraces, parseClaudeChildTrace } from "../electron/manager-chat/subagent-traces";
import { registerSubagentIpc } from "../electron/manager-chat/subagent-ipc";
import { ChatEngine } from "../electron/manager-chat/chat-engine";
import { settleRunning } from "../shared/chat-jobs";
const at = "2026-12-31T00:00:00.000Z";
const fixture = async (file: string) => (await fs.readFile(path.join(import.meta.dirname, "fixtures", file), "utf8")).trim().split("\n");
const runEvents = (events: ChatEvent[]) => events.filter((e): e is Extract<ChatEvent, {
  kind: "subagent_run";
}> => e.kind === "subagent_run");
const run = (id = "run-1") => patchSubagentRun({}, { id, subagentId: "child-1", chatId: "terminal-1", provider: "claude", state: "running", title: "Review" }, at)[id];
const sys = (subtype: string, fields: object) => JSON.stringify({ type: "system", subtype, ...fields });
test("Claude captured background run preserves progress, nested trace, native correlation and final output internally", async () => {
  const state = createClaudeStreamState();
  const events = (await fixture("chat-jobs/claude-subagent.jsonl")).flatMap(line => parseClaudeLine(state, line, Date.parse(at)));
  const t = replayChat(events), runs = Object.values(t.subagentRuns);
  assert.equal(runs.length, 1, "list-before-start and spawn are one run");
  const [r] = runs;
  assert.equal(r.state, "completed");
  assert.equal(r.native?.taskId, "a75cf390c44b135cc");
  assert.equal(r.native?.runId, "0mx28bosn-0e948146");
  assert.equal(r.usage?.tokens, 22343);
  assert.equal(r.usage?.durationMs, 2999);
  assert.equal(r.usage?.toolCalls, 1);
  assert.equal(r.role, "general-purpose");
  assert.equal(r.capabilities.stop, true);
  assert.equal(r.capabilities.fullTrace, true);
  assert.ok(r.brief?.includes("Run the shell"));
  const progress = runEvents(events).find(e => e.patch.usage?.tokens === 16864)!;
  assert.equal(progress.patch.headline, "Bash");
  assert.equal(progress.patch.usage?.durationMs, 1241);
  assert.ok(runEvents(events).some(e => e.trace?.some(t => t.toolName === "Bash")));
  assert.ok(runEvents(events).some(e => e.source?.outputFilePath?.endsWith(".output")));
  assert.equal("output_file" in r, false);
  assert.ok(t.jobs[0].native?.runId);
  assert.ok(events.some(e => e.kind === "subagent_activity"));
  assert.deepEqual(replayChat(events).subagentRuns, t.subagentRuns);
});
test("Claude foreground Task, child messages/results, and resumed task IDs are distinct executions", () => {
  const state = createClaudeStreamState();
  const events: ChatEvent[] = [];
  const parse = (value: object) => { const e = parseClaudeLine(state, JSON.stringify(value)); events.push(...e); return e; };
  parse({
    type: "assistant", message: {
      id: "m1", content: [{ type: "tool_use", id: "call-1", name: "Task", input: { description: "Read", prompt: "Read file", subagent_type: "Explore" } }]
    }
  });
  events.push(...parseClaudeLine(state, sys("task_started", { task_id: "task-1", run_id: "execution-1", tool_use_id: "call-1", task_type: "local_agent", is_backgrounded: false })));
  parse({
    type: "assistant", parent_tool_use_id: "call-1", agent_id: "agent-1", message: { id: "c1", content: [{ type: "text", text: "Public child reply" }] }
  });
  parse({ type: "user", parent_tool_use_id: "call-1", message: { content: [{ type: "tool_result", tool_use_id: "read", content: "done" }] } });
  parse({ type: "result", subtype: "success" });
  let t = replayChat(events);
  const first = Object.values(t.subagentRuns)[0];
  assert.equal(first.state, "running");
  assert.equal(first.native?.agentId, "agent-1");
  assert.equal(first.background, false);
  assert.equal(t.jobs.length, 0);
  assert.ok(runEvents(events).some(e => e.trace?.some(t => t.outputPreview === "done")));
  const tool = t.messages.flatMap(m => m.role === "assistant" ? m.parts : []).find(p => p.type === "tool");
  assert.equal(tool?.type === "tool" && tool.status, "running");
  events.push(...parseClaudeLine(state, sys("task_notification", { task_id: "task-1", run_id: "execution-1", status: "completed", summary: "Done" })));
  events.push(...parseClaudeLine(state, sys("task_started", { task_id: "task-1", run_id: "execution-2", tool_use_id: "call-2", task_type: "local_agent", is_backgrounded: false })));
  t = replayChat(events);
  const runs = Object.values(t.subagentRuns);
  assert.equal(runs.length, 2);
  assert.notEqual(runs[0].id, runs[1].id);
  assert.equal(runs[0].subagentId, runs[1].subagentId);
  assert.equal(runs[0].state, "completed");
  assert.equal(runs[1].state, "running");
});
test("Codex fixture retains collaboration operations and isolates foreign thread state", async () => {
  const state = createCodexStreamState(), lines = await fixture("chat-subagents/codex-collab.jsonl");
  const events: ChatEvent[] = [];
  for (const line of lines.slice(0, 4))
    events.push(...parseCodexMessage(state, JSON.parse(line), at));
  let runs = Object.values(replayChat(events).subagentRuns);
  assert.equal(runs.length, 2);
  assert.ok(runs.every(r => r.state === "running"));
  assert.equal(runs[0].model, "test-model");
  const input = events.find(e => e.kind === "block_done" && e.input) as Extract<ChatEvent, {
    kind: "block_done";
  }>;
  assert.equal((input.input as Record<string, unknown>).operation, "spawnAgent");
  assert.equal((input.input as Record<string, unknown>).reasoningEffort, "high");
  assert.deepEqual((input.input as Record<string, unknown>).receiverThreadIds, ["child-1", "child-2"]);
  const firstId = runs[0].id;
  for (const line of lines.slice(4))
    events.push(...parseCodexMessage(state, JSON.parse(line), at));
  assert.equal(state.threadId, "root");
  assert.equal(state.turnId, "root-turn");
  runs = Object.values(replayChat(events).subagentRuns);
  assert.equal(runs.length, 3);
  assert.equal(runs.find(r => r.id === firstId)?.state, "completed");
  assert.equal(runs.filter(r => r.subagentId === "child-1" && r.state === "running").length, 1);
  assert.equal(events.filter(e => e.kind === "block_start" && e.toolCallId === "child-tool").length, 0);
  assert.ok(runEvents(events).some(e => e.trace?.some(t => t.toolCallId === "child-tool")));
});
test("Codex wait/send_input/resume/close retain targets and follow reported states", () => {
  const state = createCodexStreamState();
  const events: ChatEvent[] = [];
  for (const [i, operation] of ["spawn", "wait", "send_input", "resume", "close"].entries()) {
    events.push(...parseCodexMessage(state, {
      method: "item/completed", params: {
        item: {
          id: `op-${i}`, type: "collabAgentToolCall", tool: operation, senderThreadId: "root", receiverThreadIds: ["child"], prompt: "work", agentsStates: {}
        }
      }
    }, at));
  }
  const inputs = events.filter((e): e is Extract<ChatEvent, {
    kind: "block_done";
  }> => e.kind === "block_done").map(e => (e.input as Record<string, unknown>)?.operation).filter(Boolean);
  assert.deepEqual(inputs, ["spawn", "wait", "send_input", "resume", "close"]);
  const runs = Object.values(replayChat(events).subagentRuns);
  assert.equal(runs.length, 2);
  assert.equal(runs.at(-1)?.state, "cancelled");
});
test("OpenCode child text, tools, private thoughts and plan never contaminate the parent", async () => {
  const state = createAcpStreamState();
  const events = (await fixture("chat-subagents/opencode-child.jsonl")).flatMap(line => parseAcpUpdate(state, JSON.parse(line)));
  const t = replayChat(events), json = JSON.stringify(t.messages);
  assert.ok(json.includes("Parent reply"));
  assert.equal(json.includes("Child reply"), false);
  assert.equal(json.includes("PRIVATE CHILD THINKING"), false);
  assert.equal(json.includes("read-1"), false);
  assert.deepEqual(t.plan?.map(p => p.text), ["Parent plan"]);
  const runs = Object.values(t.subagentRuns);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].native?.depth, 1);
  assert.equal(runs[0].native?.parentSessionId, "ses_root");
  assert.equal(runs[0].state, "running", "child tool completion is not child completion");
  assert.ok(runEvents(events).some(e => e.trace?.some(t => t.text === "Child reply")));
  assert.equal(JSON.stringify(runEvents(events)).includes("PRIVATE CHILD THINKING"), false);
});
test("Antigravity batches are provider groups with honest observation and no speculative Stop", () => {
  const state = createAcpStreamState();
  const events = parseAcpUpdate(state, {
    sessionUpdate: "tool_call", name: "invoke_subagent", toolCallId: "invoke", status: "in_progress", rawInput: {
      Subagents: [
        { Role: "Review", TypeName: "reviewer", Prompt: "Review code", Workspace: "/work" }, { Role: "Test", TypeName: "tester", Prompt: "Run tests" }
      ]
    }
  });
  events.push(...parseAcpUpdate(state, { sessionUpdate: "tool_call_update", toolCallId: "invoke", status: "completed" }));
  const runs = Object.values(replayChat(events).subagentRuns);
  assert.equal(runs.length, 2);
  assert.ok(runs.every(r => r.groupEvidence === "provider" && r.groupId === "invoke"));
  assert.equal(runs[0].brief, "Review code");
  assert.equal(runs[0].role, "reviewer");
  assert.ok(runs.every(r => r.state === "running" && !r.capabilities.stop && r.observation.trace === "unavailable"));
});
test("Antigravity subagents settle on SYSTEM_MESSAGE replies and manage_subagents list/kill/kill_all", () => {
  const state = createAcpStreamState({ provider: "antigravity" });
  const events: ChatEvent[] = [];
  events.push(...parseAcpUpdate(state, {
    sessionUpdate: "tool_call", name: "invoke_subagent", toolCallId: "inv-1", status: "in_progress", rawInput: {
      Role: "Backdrop Artist", TypeName: "image-generator", Prompt: "Draw backdrop"
    }
  }));
  events.push(...parseAcpUpdate(state, {
    sessionUpdate: "tool_call_update", toolCallId: "inv-1", status: "completed",
    content: [{ type: "content", content: { type: "text", text: 'Created the following subagent:\n{\n  "conversationId": "conv-1"\n}' } }]
  }));
  events.push(...parseAcpUpdate(state, {
    sessionUpdate: "tool_call", name: "invoke_subagent", toolCallId: "inv-2", status: "in_progress", rawInput: {
      Role: "Paper Artist", TypeName: "image-generator", Prompt: "Draw paper"
    }
  }));
  events.push(...parseAcpUpdate(state, {
    sessionUpdate: "tool_call_update", toolCallId: "inv-2", status: "completed",
    rawOutput: { output: 'Created the following subagent:\n{"conversationId": "conv-2"}' }
  }));
  events.push(...parseAcpUpdate(state, {
    sessionUpdate: "tool_call", name: "invoke_subagent", toolCallId: "inv-3", status: "in_progress", rawInput: {
      Role: "Glass Artist", TypeName: "image-generator", Prompt: "Draw glass"
    }
  }));
  events.push(...parseAcpUpdate(state, {
    sessionUpdate: "tool_call_update", toolCallId: "inv-3", status: "completed",
    rawOutput: { conversationId: "conv-3" }
  }));

  // 1. Subagent 1 finishes via host SYSTEM_MESSAGE reply
  events.push(...parseAcpUpdate(state, {
    sessionUpdate: "user_message_chunk", messageId: "sys-1",
    content: { type: "text", text: "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-31T14:21:10Z sender=conv-1 priority=MESSAGE_PRIORITY_HIGH content=Saved backdrop.jpg\n</SYSTEM_MESSAGE>" }
  }));
  events.push(...parseAcpUpdate(state, { sessionUpdate: "agent_message_chunk", messageId: "a-1", content: { type: "text", text: "Got it" } }));

  // 2. Subagent 2 reported idle by manage_subagents(list) (omitting name on tool_call_update)
  events.push(...parseAcpUpdate(state, {
    sessionUpdate: "tool_call", name: "manage_subagents", toolCallId: "mgr-list", status: "in_progress", rawInput: { Action: "list" }
  }));
  events.push(...parseAcpUpdate(state, {
    sessionUpdate: "tool_call_update", toolCallId: "mgr-list", status: "completed",
    content: [{ type: "content", content: { type: "text", text: 'You have 2 active subagent(s):\n[{"conversationId":"conv-2","state":"idle"},{"conversationId":"conv-3","state":"running"}]' } }]
  }));

  // 3. Subagent 3 stopped by manage_subagents(kill_all)
  events.push(...parseAcpUpdate(state, {
    sessionUpdate: "tool_call", name: "manage_subagents", toolCallId: "mgr-kill", status: "in_progress", rawInput: { Action: "kill_all" }
  }));
  events.push(...parseAcpUpdate(state, {
    sessionUpdate: "tool_call_update", toolCallId: "mgr-kill", status: "completed"
  }));

  const runs = Object.values(replayChat(events).subagentRuns);
  const byTitle = (t: string) => runs.find(r => r.title === t)!;
  assert.equal(byTitle("Backdrop Artist").state, "completed");
  assert.equal(byTitle("Backdrop Artist").result?.text, "Saved backdrop.jpg");
  assert.equal(byTitle("Paper Artist").state, "completed");
  assert.equal(byTitle("Glass Artist").state, "cancelled");
});
test("process exit loses observation without fabricating completion; history and new session preserve/reset correctly", () => {
  const start: ChatEvent = { kind: "subagent_run", at, patch: run() };
  const t = replayChat([start, { kind: "exited", code: 0 }]);
  assert.equal(t.subagentRuns["run-1"].state, "unknown");
  assert.equal(t.subagentRuns["run-1"].observation.live, false);
  const history = reduceChat(replayChat([start]), { kind: "history", events: [] });
  assert.equal(Object.keys(history.subagentRuns).length, 1);
  const changed = replayChat([{ kind: "session", sessionId: "old" }, start, { kind: "session", sessionId: "new" }]);
  assert.deepEqual(changed.subagentRuns, {});
});
test("list disappearance leaves agent jobs and subagent runs unconfirmed, shells still settle", () => {
  const t = replayChat([{ kind: "job", job: { id: "a", kind: "agent", name: "Review" } }, { kind: "job", job: { id: "s", kind: "shell", name: "ls" } }]);
  const jobs = settleRunning(t.jobs, []);
  assert.equal(jobs[0].state, "running");
  assert.equal(jobs[1].state, "done");
});
test("scoped trace reader validates ownership, bounds, cursors, and honest absence", async () => {
  const traces = new SubagentTraces();
  traces.record("terminal-1", run());
  for (const req of [
    { terminalId: "wrong", runId: "run-1" }, { terminalId: "terminal-1", runId: "wrong" }, { terminalId: "terminal-1", runId: "run-1", limit: 201 }, { terminalId: "terminal-1", runId: "run-1", cursor: "other:0" }
  ])
    assert.equal((await traces.getTracePage(req)).ok, false);
  const empty = await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1" });
  assert.equal(empty.completeness, "unavailable");
  assert.ok(empty.reason);
  traces.record("terminal-1", run(), Array.from({ length: 5 }, (_, i) => ({ id: `m${i}`, at, kind: "message" as const, text: `Message ${i}` })));
  const page = await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1", limit: 2 });
  assert.equal(page.entries.length, 2);
  assert.ok(page.nextCursor);
  const next = await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1", limit: 2, cursor: page.nextCursor });
  assert.equal(next.entries.length, 2);
  assert.notEqual(next.entries[0].id, page.entries[0].id);
  assert.equal(page.completeness, "partial");
  traces.forget("terminal-1");
  assert.equal((await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1" })).ok, false);
});
test("Claude local JSONL is safely parsed, private reasoning omitted, and file refs observed", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "subagent-trace-"));
  try {
    const file = path.join(dir, "child.jsonl");
    const text = [
      'invalid', JSON.stringify({
        type: "assistant", message: {
          id: "child", content: [
            { type: "thinking", thinking: "PRIVATE" }, { type: "text", text: "Public result" }, { type: "tool_use", id: "read", name: "Read", input: { file_path: "file.ts" } }
          ]
        }
      }), '{"partial":'
    ].join("\n");
    await fs.writeFile(file, text);
    assert.equal(JSON.stringify(parseClaudeChildTrace(text)).includes("PRIVATE"), false);
    const traces = new SubagentTraces({ allowedRoots: [dir] });
    traces.record("terminal-1", { ...run(), state: "completed" }, [], { outputFilePath: file });
    const page = await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1" });
    assert.ok(page.entries.some(e => e.text === "Public result"));
    assert.ok(page.files?.some(f => f.path === "file.ts"));
    await fs.symlink("/etc/passwd", path.join(dir, "escape.jsonl"));
    traces.record("terminal-1", run("escape"), [], { outputFilePath: path.join(dir, "escape.jsonl") });
    const escape = await traces.getTracePage({ terminalId: "terminal-1", runId: "escape" });
    assert.equal(escape.completeness, "unavailable");
    assert.match(escape.reason ?? "", /outside allowed storage/);
  }
  finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("bounded trace buffers report truncation and never accept renderer path or RPC requests", async () => {
  const traces = new SubagentTraces({ maxEntries: 3 });
  traces.record("terminal-1", run(), Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, at, kind: "message" as const, text: String(i) })));
  const page = await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1" });
  assert.equal(page.entries.length, 3);
  assert.equal(page.truncated, true);
  assert.equal(page.completeness, "partial");
  const handlers = new Map<string, (event: boolean, value: unknown) => unknown>();
  let calls = 0;
  registerSubagentIpc({ handle: (name, fn) => { handlers.set(name, fn); } }, {
    getSubagentRuns: () => { calls++; return []; }, getSubagentTrace: async () => { calls++; return page; }, stopSubagent: () => { calls++; return { ok: true }; }
  }, event => event);
  for (const [event, request] of [
    [false, { terminalId: "terminal-1", runId: "run-1" }], [true, { terminalId: "terminal-1", runId: "run-1", path: "/etc/passwd" }], [true, { terminalId: "terminal-1", runId: "run-1", rpc: "thread/resume" }], [true, { terminalId: "terminal-1", runId: "run-1", limit: -1 }]
  ] as const) {
    const result = await handlers.get("chat:subagent-trace")!(event, request) as {
      ok: boolean;
    };
    assert.equal(result.ok, false);
  }
  assert.equal(calls, 0);
  await handlers.get("chat:subagent-trace")!(true, { terminalId: "terminal-1", runId: "run-1" });
  assert.equal(calls, 1);
});
test("engine strips internal trace metadata before broadcast and keeps run ownership scoped", async () => {
  const events: ChatEvent[] = [];
  const engine = new ChatEngine({
    spawn: (() => { throw new Error("not spawning"); }) as never, prepare: async () => { throw new Error("not preparing"); }, onEvent: (_, e) => events.push(e)
  });
  // Minimal engine session exercises the real record path without a provider process.
  const internal = engine as unknown as {
    sessions: Map<string, unknown>;
    record(id: string, event: ChatEvent): void;
  };
  internal.sessions.set("terminal-1", {
    agent: "claude", instanceId: "generation", sessionId: "session", events: [], control: EMPTY_TRANSCRIPT, jobs: [], askLedger: new Map(), urgent: new Set(), run: 1, generation: Symbol(), driver: null
  });
  internal.record("terminal-1", {
    kind: "subagent_run", patch: { ...run(), native: { taskId: "task" }, capabilities: { stop: true, fullTrace: true, message: false } }, at, source: { outputFilePath: "/not/exposed" }, trace: [{ id: "message", at, kind: "message", text: "Child reply" }]
  });
  assert.equal(JSON.stringify(events).includes("/not/exposed"), false);
  assert.equal(JSON.stringify(events).includes("Child reply"), false);
  assert.equal(engine.getSubagentRuns("terminal-1").length, 1);
  assert.equal(engine.getSubagentRuns("wrong").length, 0);
  assert.equal((await engine.getSubagentTrace({ terminalId: "wrong", runId: "run-1" })).ok, false);
  assert.equal(engine.stopSubagent({ terminalId: "wrong", runId: "run-1" }).ok, false);
  const trace = await engine.getSubagentTrace({ terminalId: "terminal-1", runId: "run-1" });
  assert.ok(trace.entries.some(e => e.text === "Child reply"));
});
test("trace page cursors remain stable across live-ring eviction and reject stale snapshots", async () => {
  const traces = new SubagentTraces({ maxEntries: 3 });
  traces.record("terminal-1", run(), [0, 1, 2].map(i => ({ id: `m${i}`, kind: "message", at, text: String(i) })));
  const first = await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1", limit: 1 });
  traces.record("terminal-1", run(), [3, 4, 5].map(i => ({ id: `m${i}`, kind: "message", at, text: String(i) })));
  const next = await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1", cursor: first.nextCursor, limit: 1 });
  assert.equal(next.entries[0].id, "m2", "next page refers to the original snapshot, not the shifted ring");
  await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1" });
  await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1" });
  const expired = await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1", cursor: first.nextCursor });
  assert.equal(expired.ok, false);
  assert.match(expired.reason ?? "", /expired/);
});
test("engine Stop uses only the current generation's registered task, including foreground subagents", () => {
  const stopped: string[] = [];
  const engine = new ChatEngine({
    spawn: (() => { throw new Error("not spawning"); }) as never, prepare: async () => { throw new Error("not preparing"); }, onEvent: () => { }
  });
  const current = {
    ...run(), processGeneration: "current", native: { taskId: "provider-task" }, capabilities: { stop: true, message: false, fullTrace: false }
  };
  const sessions = (engine as unknown as {
    sessions: Map<string, unknown>;
  }).sessions;
  const session = {
    instanceId: "current", control: { ...EMPTY_TRANSCRIPT, subagentRuns: { [current.id]: current } }, driver: { stopJob: (id: string) => stopped.push(id) }
  };
  sessions.set("terminal-1", session);
  assert.deepEqual(engine.stopSubagent({ terminalId: "terminal-1", runId: "run-1" }), { ok: true });
  assert.deepEqual(stopped, ["provider-task"]);
  session.instanceId = "replacement";
  assert.equal(engine.stopSubagent({ terminalId: "terminal-1", runId: "run-1" }).ok, false);
  assert.equal(stopped.length, 1);
});
test("clean local Claude trace is complete only after a confirmed terminal outcome", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "subagent-complete-"));
  try {
    const file = path.join(dir, "child.jsonl");
    await fs.writeFile(file, JSON.stringify({ type: "assistant", message: { id: "m", content: [{ type: "text", text: "Result" }] } }) + "\n");
    const traces = new SubagentTraces({ allowedRoots: [dir] });
    traces.record("terminal-1", run(), [], { outputFilePath: file });
    assert.equal((await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1" })).completeness, "partial");
    traces.record("terminal-1", { ...run(), state: "completed" });
    assert.equal((await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1" })).completeness, "complete");
    await fs.appendFile(file, '{"unfinished":');
    assert.equal((await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1" })).completeness, "partial");
  }
  finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("stale progress cannot revive terminal observation or erase sparse native identity", () => {
  let runs = patchSubagentRun({}, { ...run(), native: { childSessionId: "child", parentSessionId: "parent", depth: 1 }, state: "completed" }, at);
  runs = patchSubagentRun(runs, {
    id: "run-1", state: "running", observation: { live: true }, native: { childSessionId: "child", parentSessionId: undefined, depth: undefined }
  }, at);
  assert.equal(runs["run-1"].state, "completed");
  assert.equal(runs["run-1"].observation.live, false);
  assert.equal(runs["run-1"].native?.parentSessionId, "parent");
  assert.equal(runs["run-1"].native?.depth, 1);
});

test("Claude missing output-file source falls back to its scoped session/subagents JSONL", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "subagent-fallback-"));
  try {
    const sessionFile = path.join(dir, "session.jsonl");
    await fs.mkdir(path.join(dir, "session", "subagents"), { recursive: true });
    await fs.writeFile(path.join(dir, "session", "subagents", "agent-child.jsonl"), JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Recovered child trace" }] } }));
    const traces = new SubagentTraces({ allowedRoots: [dir] });
    traces.record("terminal-1", { ...run(), native: { agentId: "child" } }, [], { outputFilePath: path.join(dir, "missing.output") }, { sessionFile });
    const page = await traces.getTracePage({ terminalId: "terminal-1", runId: "run-1" });
    assert.ok(page.entries.some(e => e.text === "Recovered child trace"));
    assert.equal(page.completeness, "partial");
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("ACP driver preserves outer child metadata and session envelope before the parser", async () => {
  class FakeAcp extends EventEmitter {
    stdout = new PassThrough(); stderr = new PassThrough();
    stdin = new Writable({ write: (chunk, _encoding, done) => {
      for (const line of String(chunk).trim().split("\n")) {
        const request = JSON.parse(line);
        if (request.method === "initialize") this.print({ id: request.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        if (request.method === "session/new") this.print({ id: request.id, result: { sessionId: "root" } });
      }
      done();
    } });
    print(message: object) { this.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n"); }
    kill() { this.emit("exit", 0); return true; }
  }
  const child = new FakeAcp(), events: ChatEvent[] = [];
  const driver = startAcpDriver({ command: "opencode", bridgeArgs: [], cwd: "/tmp", env: {}, sessionId: null, spawn: () => child as unknown as ChildProcessWithoutNullStreams, emit: e => events.push(e) }, { name: "OpenCode", logPrefix: "opencode", defaultExitPlanMode: "default" });
  try {
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    child.print({ method: "session/update", params: { sessionId: "root", _meta: { "opencode/child-session": { id: "ses_child", parentID: "root", depth: 1, title: "Review" } }, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Child only" } } } });
    await new Promise(resolve => setImmediate(resolve));
    const t = replayChat(events);
    assert.equal(JSON.stringify(t.messages).includes("Child only"), false);
    const runs = Object.values(t.subagentRuns); assert.equal(runs.length, 1); assert.equal(runs[0].native?.childSessionId, "ses_child");
    assert.equal(runs[0].result?.text, "Child only"); assert.equal(runs[0].result?.complete, false);
  } finally { driver.stop(); }
});

test("OpenCode prompt end reports loss of child streaming without inventing a completed outcome", () => {
  const state = createAcpStreamState();
  const events = parseAcpUpdate(state, { sessionUpdate: "agent_message_chunk", content: { text: "Partial child result" }, _meta: { "opencode/child-session": { id: "child", parentID: "parent", title: "Review" } } });
  events.push(...acpTurnEnded(state, "success"));
  const r = Object.values(replayChat(events).subagentRuns)[0];
  assert.equal(r.state, "running"); assert.equal(r.observation.live, false); assert.match(r.observation.reason ?? "", /Parent prompt ended/);
});

test("ACP Registry / Custom ACP subagents preserve provider='acp', providerName, and customAgentId", () => {
  const state = createAcpStreamState({ provider: "acp", providerName: "Goose", customAgentId: "acp:goose" });
  const events: ChatEvent[] = [
    ...parseAcpUpdate(state, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-del-1",
      name: "delegate",
      status: "in_progress",
      rawInput: { title: "Audit API routes", prompt: "Check auth middleware" },
      rawOutput: { childSessionId: "goose-child-1" },
    }),
    ...parseAcpUpdate(state, {
      sessionUpdate: "agent_message_chunk",
      content: { text: "Checking routes..." },
      _meta: { "acp/child-session": { id: "goose-child-1", parentSessionId: "root", title: "Audit API routes", status: "running" } },
    }),
  ];
  const runs = Object.values(replayChat(events).subagentRuns);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].provider, "acp");
  assert.equal(runs[0].providerName, "Goose");
  assert.equal(runs[0].customAgentId, "acp:goose");
  assert.equal(runs[0].title, "Audit API routes");
  assert.equal(runs[0].result?.text, "Checking routes...");

  // Completing the parent delegation call (even without repeating name or childSessionId) settles the custom ACP subagent.
  const finish = parseAcpUpdate(state, {
    sessionUpdate: "tool_call_update",
    toolCallId: "call-del-1",
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: "All auth routes verified." } }],
  });
  const settled = Object.values(replayChat([...events, ...finish]).subagentRuns);
  assert.equal(settled[0].state, "completed");
  assert.equal(settled[0].observation.live, false);
  assert.equal(settled[0].result?.text, "All auth routes verified.");
});

test("Claude sync subagent with agentId in tool_result and Codex shutdown/interrupted states settle cleanly", () => {
  // 1. Claude synchronous Agent returning agentId for resumption must still settle
  const claude = createClaudeStreamState();
  const cEvents = [
    ...parseClaudeLine(claude, JSON.stringify({
      type: "assistant",
      message: { id: "m-sync", content: [{ type: "tool_use", id: "call-sync", name: "Agent", input: { description: "Check CSS", prompt: "Inspect CSS" } }] },
    })),
    ...parseClaudeLine(claude, JSON.stringify({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "call-sync", content: "CSS looks clean.\nagentId: abc-123" }] },
    })),
  ];
  const cRuns = Object.values(replayChat(cEvents).subagentRuns);
  assert.equal(cRuns.length, 1);
  assert.equal(cRuns[0].state, "completed");

  // 2. Codex shutdown and interrupted turn outcomes settle
  const codex = createCodexStreamState();
  const xEvents = [
    ...parseCodexMessage(codex, { method: "thread/started", params: { thread: { id: "root" } } }, at),
    ...parseCodexMessage(codex, {
      method: "item/completed",
      params: { item: { id: "sp-1", type: "collabAgentToolCall", tool: "spawn", senderThreadId: "root", receiverThreadIds: ["c-a", "c-b"], agentsStates: {} } },
    }, at),
    ...parseCodexMessage(codex, {
      method: "item/completed",
      params: { item: { id: "wt-1", type: "collabAgentToolCall", tool: "wait", senderThreadId: "root", receiverThreadIds: ["c-a"], agentsStates: { "c-a": { status: "shutdown" } } } },
    }, at),
    ...parseCodexMessage(codex, { method: "turn/completed", params: { threadId: "c-b", turn: { status: "interrupted" } } }, at),
  ];
  const xRuns = Object.values(replayChat(xEvents).subagentRuns);
  assert.equal(xRuns.find((r) => r.subagentId === "c-a")?.state, "cancelled");
  assert.equal(xRuns.find((r) => r.subagentId === "c-b")?.state, "cancelled");
});

test("Antigravity driver reconciles live subagents from parent transcript.jsonl SYSTEM_MESSAGE on turn end", async () => {
  const { startAntigravityDriver } = await import("../electron/manager-chat/antigravity-driver");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-subagent-live-"));
  const transcriptPath = path.join(dir, "transcript.jsonl");
  await fs.writeFile(transcriptPath, "");
  class FakeAgy extends EventEmitter {
    stdout = new PassThrough();
    stderr = new PassThrough();
    stdin = new Writable({
      write: (chunk, _enc, done) => {
        for (const line of String(chunk).trim().split("\n")) {
          const req = JSON.parse(line);
          if (req.method === "initialize") this.print({ id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
          if (req.method === "session/new") this.print({ id: req.id, result: { sessionId: "parent-conv" } });
          if (req.method === "session/prompt") {
            this.print({
              method: "session/update",
              params: {
                sessionId: "parent-conv",
                update: {
                  sessionUpdate: "tool_call",
                  toolCallId: "inv-live",
                  name: "invoke_subagent",
                  status: "in_progress",
                  rawInput: { Role: "Image Artist", TypeName: "image-generator", Prompt: "Draw" },
                },
              },
            });
            this.print({
              method: "session/update",
              params: {
                sessionId: "parent-conv",
                update: {
                  sessionUpdate: "tool_call_update",
                  toolCallId: "inv-live",
                  status: "completed",
                  content: [{ type: "content", content: { type: "text", text: 'Created the following subagent:\n{"conversationId": "sub-live-1"}' } }],
                },
              },
            });
            void fs.appendFile(
              transcriptPath,
              JSON.stringify({
                step_index: 10,
                type: "SYSTEM_MESSAGE",
                created_at: at,
                content: "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-31T15:00:00Z sender=sub-live-1 priority=MESSAGE_PRIORITY_HIGH content=Generated art.webp\n</SYSTEM_MESSAGE>",
              }) + "\n",
            ).then(() => {
              this.print({ id: req.id, result: { stopReason: "end_turn" } });
            });
          }
        }
        done();
      },
    });
    print(message: object) {
      this.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    }
    kill() {
      this.emit("exit", 0);
      return true;
    }
  }
  const child = new FakeAgy();
  const events: ChatEvent[] = [];
  const driver = startAntigravityDriver(
    {
      command: "agy",
      bridgeArgs: [],
      cwd: "/tmp",
      env: {},
      sessionId: null,
      spawn: () => child as unknown as ChildProcessWithoutNullStreams,
      emit: (e) => events.push(e),
    },
    { mcpReadyTimeoutMs: 0, transcriptFile: () => transcriptPath },
  );
  try {
    await new Promise((r) => setTimeout(r, 20));
    driver.send("make art");
    await new Promise((r) => setTimeout(r, 40));
    const runs = Object.values(replayChat(events).subagentRuns);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].title, "Image Artist");
    assert.equal(runs[0].state, "completed");
    assert.equal(runs[0].result?.text, "Generated art.webp");
  } finally {
    driver.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
