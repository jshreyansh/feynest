import test from "node:test";
import assert from "node:assert/strict";
import { claudeUsage, codexUsage, acpUsage, totalChatUsage } from "../shared/chat-usage";
import { advertisedCompact, suggestCompaction } from "../shared/chat-context";
import { EMPTY_TRANSCRIPT, reduceChat, replayChat } from "../shared/chat-transcript";
import { appendEvent } from "../electron/manager-chat/chat-engine";
import { parseClaudeLine, createClaudeStreamState } from "../shared/chat-stream-claude";
import { parseAcpUpdate, createAcpStreamState } from "../shared/chat-stream-acp";
import type { ChatEvent } from "../shared/chat-events";

test("consumption keeps provider-specific cache semantics and unknown values", () => {
  const c = claudeUsage("m", { input_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 10 })!;
  assert.equal(c.input, 122);
  const x = codexUsage("t", { inputTokens: 122, cachedInputTokens: 100, outputTokens: 10 })!;
  assert.equal(x.input, 122);
  assert.equal(acpUsage("t", { inputTokens: 50, outputTokens: 3 })?.cacheRead, undefined);
  assert.equal(acpUsage("t", { inputTokens: 50, outputTokens: 3 })?.completeness, "partial");
  for (const value of [null, {}, { inputTokens: NaN, outputTokens: 3 }, { inputTokens: -1, outputTokens: 3 }]) assert.equal(codexUsage("t", value), null);
  assert.equal(totalChatUsage({}), null);
});

test("replayed usage snapshots replace, and context is separate from consumed tokens", () => {
  const usage = claudeUsage("same", { input_tokens: 5, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 })!;
  const events: ChatEvent[] = [];
  appendEvent(events, { kind: "usage", usage });
  appendEvent(events, { kind: "usage", usage: { ...usage, output: 20 } });
  assert.equal(events.length, 1);
  const t = replayChat([...events, { kind: "context", used: 900, window: 1000 }]);
  assert.equal(totalChatUsage(t.usage)?.output, 20);
  assert.equal(t.context?.used, 900);
  const compacted = reduceChat(t, { kind: "compacted" });
  assert.equal(compacted.contextStale, true);
  assert.equal(totalChatUsage(compacted.usage)?.output, 20);
  const next = reduceChat(compacted, { kind: "context", used: 90 });
  assert.deepEqual(next.context, { used: 90, window: 1000 });
  assert.equal(next.contextStale, false);
  const switched = reduceChat(next, { kind: "session", sessionId: "different" });
  const fresh = reduceChat(switched, { kind: "session", sessionId: "another" });
  assert.equal(fresh.context, null);
  assert.deepEqual(fresh.usage, {});
});

test("subagent messages are not charged to the main chat's consumption", () => {
  const events = parseClaudeLine(createClaudeStreamState(), JSON.stringify({ type: "assistant", parent_tool_use_id: "parent", message: { id: "child", usage: { input_tokens: 50, output_tokens: 10 }, content: [] } }));
  assert.equal(events.some((e) => e.kind === "usage"), false);
});

test("compaction suggestions need known large context and capabilities use advertised commands", () => {
  assert.equal(suggestCompaction(null), false);
  assert.equal(suggestCompaction({ used: NaN, window: null }), false);
  assert.equal(suggestCompaction({ used: 10_000, window: 20_000 }), false);
  assert.equal(suggestCompaction({ used: 674_000, window: 1_000_000 }), true);
  assert.equal(advertisedCompact(["compact"]), true);
  assert.equal(advertisedCompact([{ name: "compact" }]), true);
  assert.equal(advertisedCompact(["please compact"]), false);
});

test("ACP compaction failure and completion are explicit in both supported notification shapes", () => {
  const state = createAcpStreamState();
  assert.deepEqual(parseAcpUpdate(state, { sessionUpdate: "compaction_update", status: "completed" }), [{ kind: "compacted" }]);
  const [failed] = parseAcpUpdate(state, { sessionUpdate: "session_info_update", _meta: { "opencode/compaction": { status: "failed", error: { message: "quota" } } } });
  assert.deepEqual(failed, { kind: "compaction", compaction: { status: "failed", error: "quota" } });
});

test("context IPC rejects foreign frames, arbitrary identities and invalid policy before any operation", async () => {
  const { registerContextIpc } = await import("../electron/manager-chat/context-ipc");
  const handlers = new Map<string, Function>();
  const calls: string[] = [];
  registerContextIpc({ handle: (name: string, handler: Function) => { handlers.set(name, handler); } } as any,
    { compact: (id) => { calls.push(id); return { ok: true }; }, configureContext: (id) => { calls.push(id); return { ok: true }; } }, (e) => (e as any).trusted === true);
  assert.equal(handlers.get("chat:compact")!({ trusted: false }, "a").ok, false);
  assert.equal(handlers.get("chat:compact")!({ trusted: true }, "../../a").ok, false);
  assert.equal(handlers.get("chat:context-policy")!({ trusted: false }, "a", {}).ok, false);
  assert.deepEqual(calls, []);
  assert.equal(handlers.get("chat:compact")!({ trusted: true }, "a").ok, true);
});

test("Claude occupancy uses the largest iteration, not cumulative consumption", () => {
  const state = createClaudeStreamState();
  const events = parseClaudeLine(state, JSON.stringify({ type: "assistant", message: { id: "iter", content: [], usage: {
    input_tokens: 400_000, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
    iterations: [{ input_tokens: 200_000, output_tokens: 10 }, { input_tokens: 200_000, output_tokens: 10 }],
  } } }));
  assert.ok(events.some((e) => e.kind === "context" && e.used === 200_010));
  assert.ok(events.some((e) => e.kind === "usage" && e.usage.input === 400_000));
});

test("child ACP usage and compaction never replace parent state", () => {
  const state = createAcpStreamState();
  assert.deepEqual(parseAcpUpdate(state, { sessionUpdate: "usage_update", used: 10, size: 100, _meta: { "opencode/child-session": { id: "child" } } }), []);
  assert.deepEqual(parseAcpUpdate(state, { sessionUpdate: "compaction_update", status: "completed", _meta: { "opencode/child-session": { id: "child" } } }), []);
});

test("Claude child compaction does not stale the parent's context", () => {
  const state = createClaudeStreamState();
  state.lastContext = 500;
  assert.deepEqual(parseClaudeLine(state, JSON.stringify({ type: "system", subtype: "compact_boundary", parent_tool_use_id: "child", compact_metadata: { pre_tokens: 300_000 } })), []);
  assert.equal(state.lastContext, 500);
});
