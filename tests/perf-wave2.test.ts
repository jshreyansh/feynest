import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { changeWorktrees } from "../electron/api-server";
import { GitFileWatcher } from "../electron/git-watcher";
import { chatStateFile } from "../electron/manager-chat/chat-state-file";
import { appendEvent, MAX_CHAT_EVENT_BYTES, MAX_CHAT_SINGLE_EVENT_BYTES, boundChatEvent } from "../electron/manager-chat/chat-engine";
import type { ChatEvent } from "../shared/chat-events";
import { browserMemoryPolicy, selectDiscardCandidates } from "../src/stores/browserDiscardStore";
import type { BrowserCardData } from "../src/stores/browserCardStore";
import { startWorktreePolling } from "../src/lib/worktree-polling";
import { TranscriptKeeper } from "../electron/transcript-keeper";

function temp(t: { after: (fn: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perf-wave2-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("git mutation queues isolate repositories, serialize each repo, and recover after timeout", async t => {
  const a = temp(t), b = temp(t);
  for (const dir of [a,b]) execFileSync("git", ["init", "-q"], { cwd: dir });
  const order: string[] = [];
  const stuck = changeWorktrees(a, ["-c", "alias.slow=!sleep 10", "slow"], 1500);
  const rejected = assert.rejects(stuck, /timed out/);
  const same = changeWorktrees(a, ["rev-parse", "--git-dir"]).then(() => order.push("a"));
  await changeWorktrees(b, ["rev-parse", "--git-dir"]);
  assert.deepEqual(order, [], "a remains queued while b completes");
  await rejected;
  await same;
  assert.deepEqual(order, ["a"]);
});

test("a timed-out git hook cannot keep running after its repository queue advances", async t => {
  const dir = temp(t);
  const command = ["-c", "alias.late=!sleep 0.3; touch late-mutation", "late"];
  await assert.rejects(changeWorktrees(dir, command, 50), /timed out/);
  await delay(400);
  assert.equal(fs.existsSync(path.join(dir, "late-mutation")), false);
});

test("git watcher discovery returns immediately, times out, and cancels on close", async t => {
  const dir = temp(t);
  const git = path.join(dir, "slow-git");
  fs.mkdirSync(path.join(dir, ".git"));
  fs.writeFileSync(git, '#!/bin/sh\nexec sleep 10\n', { mode: 0o700 });
  const watcher = new GitFileWatcher(git, 40);
  const states = (watcher as any).states as Map<string, any>;
  watcher.watch(dir, { onPresenceChanged: () => assert.fail("timed out discovery must not report presence") });
  assert.equal(states.get(dir).resolution.signal.aborted, false);
  await delay(150);
  assert.equal(states.get(dir).resolution, null);
  watcher.unwatchAll();
  const closing = new GitFileWatcher(git, 5000);
  closing.watch(dir, {});
  const signal = (closing as any).states.get(dir).resolution.signal as AbortSignal;
  closing.unwatchAll();
  assert.equal(signal.aborted, true);
  await delay(30);
  assert.equal((closing as any).states.size, 0);
});

function state(file: string, log: string[] = []) {
  return chatStateFile<number>({ file, what: "test", log: line => log.push(line), parse: v => typeof v === "number" ? v : null, spare: () => true });
}

test("chat state coalesces bursts asynchronously and persists the newest set/delete atomically", async t => {
  const dir = temp(t), file = path.join(dir, "state.json");
  const store = state(file);
  for (let i = 0; i < 100; i++) store.set("chat", i);
  store.set("gone", 1); store.delete("gone");
  assert.equal(fs.existsSync(file), false, "set performs no synchronous disk write");
  await store.flush();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).chats, { chat: 99 });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), ["state.json"]);
});

test("synchronous quit flush overtakes an in-flight write without stale state winning", async t => {
  const dir = temp(t), file = path.join(dir, "state.json");
  const store = state(file);
  store.set("chat", 1);
  const pending = store.flush();
  store.set("chat", 2);
  store.flushSync();
  assert.equal(state(file).get("chat"), 2);
  await pending;
  assert.equal(state(file).get("chat"), 2);
  store.set("chat", 3);
  await store.flush();
  assert.equal(state(file).get("chat"), 3);
});

test("process exit synchronously saves a state change still waiting in the coalescer", t => {
  const dir = temp(t), file = path.join(dir, "state.json");
  execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { chatStateFile } from "./electron/manager-chat/chat-state-file.ts";
    const store = chatStateFile({ file: ${JSON.stringify(file)}, what: "exit test", log: console.error, parse: v => v, spare: () => false });
    store.set("chat", 42);
    process.exit(0);
  `], { cwd: process.cwd(), stdio: "pipe" });
  assert.equal(state(file).get("chat"), 42);
});

test("quit flush wins even when an already-submitted async rename completes later", async t => {
  const dir = temp(t), file = path.join(dir, "state.json");
  const rename = fs.promises.rename.bind(fs.promises);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { entered = resolve; });
  t.mock.method(fs.promises, "rename", async (from: string, to: string) => {
    entered(); await gate; await rename(from, to);
  });
  const store = state(file);
  store.set("chat", 1);
  const writing = store.flush();
  await ready;
  store.set("chat", 2);
  store.flushSync();
  release();
  await writing;
  assert.equal(state(file).get("chat"), 2);
});

test("failed async state writes retain in-memory state and can be flushed after repair", async t => {
  const dir = temp(t), blocker = path.join(dir, "blocker");
  fs.writeFileSync(blocker, "file");
  const store = state(path.join(blocker, "state.json"));
  store.set("chat", 7);
  await assert.rejects(store.flush());
  assert.equal(store.get("chat"), 7);
  fs.unlinkSync(blocker);
  await store.flush();
  assert.equal(state(path.join(blocker, "state.json")).get("chat"), 7);
});

test("chat byte cap bounds multibyte tool results, merged deltas, oldest events, and event count", () => {
  const events: ChatEvent[] = [];
  appendEvent(events, { kind: "tool_result", toolCallId: "huge", isError: false, output: "界".repeat(1_000_000) });
  assert.ok(Buffer.byteLength(JSON.stringify(events[0])) <= MAX_CHAT_SINGLE_EVENT_BYTES);
  assert.match((events[0] as any).output, /truncated/);
  for (let i = 0; i < 150; i++) appendEvent(events, { kind: "tool_result", toolCallId: String(i), isError: false, output: "x".repeat(100_000) });
  assert.ok(Buffer.byteLength(JSON.stringify(events)) <= MAX_CHAT_EVENT_BYTES);
  assert.equal((events.at(-1) as any).toolCallId, "149");
  for (let i = 0; i < 100; i++) appendEvent(events, { kind: "text_delta", key: "same", text: "x".repeat(100_000) });
  assert.ok(Buffer.byteLength(JSON.stringify(events.at(-1))) <= MAX_CHAT_SINGLE_EVENT_BYTES);
  const many: ChatEvent[] = [];
  for (let i = 0; i < 20_010; i++) appendEvent(many, { kind: "tool_result", toolCallId: String(i), isError: false, output: "ok" });
  assert.equal(many.length, 20_000);
  assert.equal((many[0] as any).toolCallId, "10");
  assert.equal(boundChatEvent({ kind: "text_delta", key: "small", text: "unchanged" }).text, "unchanged");
  const approval: ChatEvent = { kind: "approval_request", requestId: "permission", toolName: "write", input: "x".repeat(300_000) };
  assert.equal(boundChatEvent(approval), approval, "permission decisions keep their actual input");
});

test("memory tiers shorten idle eviction while every protected browser remains live", () => {
  const gb = 1024 ** 3;
  assert.deepEqual(browserMemoryPolicy(), { maxLive: 6, idleMs: 300_000 });
  assert.deepEqual(browserMemoryPolicy({ totalBytes: 8*gb, availableBytes: 3*gb }), { maxLive: 4, idleMs: 120_000 });
  const policy = browserMemoryPolicy({ totalBytes: 16*gb, availableBytes: gb });
  assert.deepEqual(policy, { maxLive: 2, idleMs: 30_000 });
  const ids = ["visible", "projected", "audible", "driven", "connected", "idle", "recent"];
  const cards = ids.map(id => ({ id, ...(id === "connected" ? { backend: { kind: "connected-tab" } } : {}) })) as BrowserCardData[];
  const selected = selectDiscardCandidates({ cards, mountedIds: new Set(ids), visibleIds: new Set(["visible"]), projectedIds: new Set(["projected"]), audibleIds: new Set(["audible"]), drivenIds: new Set(["driven"]), discardedIds: new Set(), lastActiveAt: { recent: 90_000 }, now: 100_000, ...policy });
  assert.deepEqual(selected, ["idle"]);
});

test("worktree polling pauses while hidden or blurred and immediately resumes on focus/visibility", () => {
  const win = new EventTarget(), doc = new EventTarget();
  let active = true, calls = 0, tick: (() => void) | undefined;
  const stop = startWorktreePolling({ active: () => active, rescan: () => calls++, window: win as any, document: doc as any,
    setTimer: ((fn: () => void, ms: number) => { assert.equal(ms, 5000); tick = fn; return 1; }) as any,
    clearTimer: () => { tick = undefined; } });
  assert.equal(calls, 1);
  tick!(); assert.equal(calls, 2);
  active = false; win.dispatchEvent(new Event("blur"));
  assert.equal(tick, undefined);
  doc.dispatchEvent(new Event("visibilitychange")); assert.equal(calls, 2);
  active = true; doc.dispatchEvent(new Event("visibilitychange")); assert.equal(calls, 3);
  stop(); win.dispatchEvent(new Event("focus")); assert.equal(calls, 3); assert.equal(tick, undefined);
});

test("transcript budget prunes oldest unreferenced copies and protects record, current-run, live and pending sessions", async t => {
  const dir = temp(t), root = path.join(dir, "transcripts", "claude");
  fs.mkdirSync(root, { recursive: true });
  const names = ["old", "new", "record", "current", "live", "pending"];
  for (const name of names) { const file = path.join(root, `${name}.jsonl`); fs.writeFileSync(file, '{}\n'); fs.utimesSync(file, 1, name === "new" ? 3 : 2); }
  const currentRunFile = path.join(dir, "current-run.json");
  fs.writeFileSync(currentRunFile, JSON.stringify({ sessions: [{ provider: "claude", session_id: "current" }] }));
  fs.writeFileSync(path.join(dir, "2026-12-29.jsonl"), JSON.stringify({ kind: "run_ended", transcripts: [{ provider: "claude", session_id: "record" }] }) + "\n");
  fs.mkdirSync(path.join(root, "record", "subagents"), { recursive: true });
  fs.writeFileSync(path.join(root, "record", "subagents", "agent-a.jsonl"), "{}\n");
  const keeper = new TranscriptKeeper(dir, { maxBytes: 12, retentionMs: Number.MAX_SAFE_INTEGER, currentRunFile, protectedSessions: () => [{ provider: "claude", sessionId: "live" }] });
  await keeper.keep([{ provider: "claude", sessionId: "pending", sessionFile: path.join(root, "pending.jsonl") }]);
  assert.deepEqual(fs.readdirSync(root).sort(), ["current.jsonl", "live.jsonl", "pending.jsonl", "record", "record.jsonl"]);
  // References remain resolvable even when protected files exceed the budget.
  await new TranscriptKeeper(dir, { maxBytes: 0, currentRunFile, protectedSessions: () => [{ provider: "claude", sessionId: "live" }, { provider: "claude", sessionId: "pending" }] }).prune();
  assert.equal(fs.readdirSync(root).length, 5);
  assert.equal(fs.readFileSync(path.join(root, "record", "subagents", "agent-a.jsonl"), "utf8"), "{}\n");
});

test("transcript size pruning removes oldest orphans first and clears their incremental cursors", async t => {
  const dir = temp(t), root = path.join(dir, "transcripts", "codex");
  fs.mkdirSync(root, { recursive: true });
  for (const [i, name] of ["old", "middle", "new"].entries()) {
    const file = path.join(root, `${name}.jsonl`);
    fs.writeFileSync(file, '{}\n'); fs.utimesSync(file, i + 1, i + 1);
  }
  const cursors = path.join(dir, "transcripts", ".cursors.json");
  fs.writeFileSync(cursors, JSON.stringify({ "transcripts/codex/old.jsonl": {}, "transcripts/codex/new.jsonl": {} }));
  await new TranscriptKeeper(dir, { maxBytes: 6, retentionMs: Number.MAX_SAFE_INTEGER }).prune();
  assert.deepEqual(fs.readdirSync(root).sort(), ["middle.jsonl", "new.jsonl"]);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(cursors, "utf8"))), ["transcripts/codex/new.jsonl"]);
});

test("transcript retention expires old orphans, ignores symlinks, and refuses malformed provenance", async t => {
  const dir = temp(t), root = path.join(dir, "transcripts", "codex");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "old.jsonl"), '{}\n'); fs.utimesSync(path.join(root, "old.jsonl"), 1, 1);
  const outside = path.join(dir, "outside.jsonl"); fs.writeFileSync(outside, '{}\n');
  fs.symlinkSync(outside, path.join(root, "link.jsonl"));
  await new TranscriptKeeper(dir, { retentionMs: 100, now: () => 10_000 }).prune();
  assert.equal(fs.existsSync(path.join(root, "old.jsonl")), false); assert.equal(fs.existsSync(outside), true);
  fs.writeFileSync(path.join(root, "keep.jsonl"), '{}\n');
  fs.writeFileSync(path.join(dir, "2026-12-29.jsonl"), 'bad json\n');
  await assert.rejects(new TranscriptKeeper(dir, { maxBytes: 0 }).prune());
  assert.equal(fs.existsSync(path.join(root, "keep.jsonl")), true);
});
