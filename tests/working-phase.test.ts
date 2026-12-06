import test from "node:test";
import assert from "node:assert/strict";
import { activeStep, commandPhase, currentPhase, isPlayful, toolPhase } from "../src/toolbar/chat/workingPhase";
import { playfulWord } from "../src/toolbar/chat/workingModel";

const turn = (parts: unknown[], extra: Record<string, unknown> = {}) => ({
  messages: [
    { role: "user" as const, id: "u1", text: "go", at: "2026-11-29T10:00:00Z" },
    { role: "assistant" as const, id: "a1", done: false, parts: parts as never },
  ],
  approvals: [],
  questions: [],
  ...extra,
});
const tool = (name: string, input: unknown, status = "running") => ({ type: "tool", key: name, callId: name, name, inputJson: "", input, status, subagentSteps: 0 });

test("before anything comes back it's starting; then thinking, writing", () => {
  assert.deepEqual(currentPhase({ messages: [{ role: "user", id: "u1", text: "go", at: "x" }], approvals: [], questions: [] }), { kind: "starting" });
  assert.deepEqual(currentPhase(turn([{ type: "thinking", key: "k", text: "hm", done: false }])), { kind: "thinking" });
  assert.deepEqual(currentPhase(turn([{ type: "text", key: "k", text: "Hi", done: false }])), { kind: "writing" });
  // Between steps: a tool just finished, nothing new yet.
  assert.deepEqual(currentPhase(turn([tool("Read", { file_path: "/a/b.ts" }, "done")])), { kind: "thinking" });
});

test("a running tool says what it's doing, with the file or site", () => {
  assert.deepEqual(currentPhase(turn([tool("Read", { file_path: "/repo/src/Composer.tsx" })])), { kind: "reading", name: "Composer.tsx" });
  assert.deepEqual(currentPhase(turn([tool("Edit", { file_path: "src/x/Chat.tsx" })])), { kind: "editing", name: "Chat.tsx" });
  assert.deepEqual(toolPhase("Edit", { changes: [{ path: "/r/a.md" }] }), { kind: "editing", name: "a.md" }); // Codex
  assert.deepEqual(toolPhase("Grep", { pattern: "x" }), { kind: "searching" });
  assert.deepEqual(toolPhase("WebSearch", { query: "x" }), { kind: "web_search" });
  assert.deepEqual(toolPhase("WebFetch", { url: "https://www.example.com/a" }), { kind: "web_page", host: "example.com" });
  assert.deepEqual(toolPhase("mcp__feynest__spawn_browser", { url: "https://www.google.com/search?q=x" }), { kind: "browsing", host: "google.com" });
  assert.deepEqual(toolPhase("mcp__feynest__browser_act", { browser: "b1" }), { kind: "browsing", host: null });
  assert.deepEqual(toolPhase("mcp__feynest__request_agent", {}), { kind: "agent_start" });
  assert.deepEqual(toolPhase("mcp__feynest__draw", {}), { kind: "canvas_draw" });
  assert.deepEqual(toolPhase("mcp__feynest__recall", {}), { kind: "memory" });
  assert.deepEqual(toolPhase("mcp__feynest__list_tasks", {}), { kind: "tasks" });
  assert.deepEqual(toolPhase("mcp__linear__get_issue", {}), { kind: "tool", tool: "get issue" });
});

test("the latest running tool wins when several run at once", () => {
  assert.deepEqual(currentPhase(turn([tool("Read", { file_path: "a.ts" }), tool("Grep", {})])), { kind: "searching" });
});

test("a tool whose input is still streaming still gets its kind", () => {
  const part = { ...tool("Bash", undefined), inputJson: '{"command":"pnpm te' };
  assert.deepEqual(currentPhase(turn([part])), { kind: "command" });
});

test("a command is named by what it runs", () => {
  assert.deepEqual(commandPhase("pnpm -s test 2>&1 | tail"), { kind: "tests" });
  assert.deepEqual(commandPhase("npx tsx --test tests/a.test.ts"), { kind: "tests" });
  assert.deepEqual(commandPhase(["bash", "-lc", "cargo test"]), { kind: "tests" });
  assert.deepEqual(commandPhase("pnpm -s typecheck"), { kind: "building" });
  assert.deepEqual(commandPhase("git status --short"), { kind: "git" });
  assert.deepEqual(commandPhase("cd x && git log -3"), { kind: "git" });
  assert.deepEqual(commandPhase("pnpm add zod"), { kind: "installing" });
  assert.deepEqual(commandPhase("ls -la"), { kind: "command" });
  assert.deepEqual(commandPhase(undefined), { kind: "command" });
});

test("asking you wins over everything", () => {
  const t = turn([tool("Bash", { command: "rm x" })], { approvals: [{ requestId: "r", toolName: "Bash", input: {} }] });
  assert.deepEqual(currentPhase(t), { kind: "waiting" });
});

test("playful only before anything happens, or after long thought", () => {
  assert.equal(isPlayful({ kind: "starting" }, 0), true);
  assert.equal(isPlayful({ kind: "thinking" }, 5_000), false);
  assert.equal(isPlayful({ kind: "thinking" }, 16_000), true);
  assert.equal(isPlayful({ kind: "tests" }, 120_000), false);
});

test("playful words change each stretch and never repeat back to back", () => {
  const words = ["A", "B", "C", "D", "E", "F"];
  let prev = "";
  for (let n = 0; n < 40; n++) {
    const w = playfulWord("seed", n, words);
    assert.notEqual(w, prev, `repeat at ${n}`);
    prev = w;
  }
  assert.equal(playfulWord("seed", 3, words), playfulWord("seed", 3, words));
});

test("the plan step it's on", () => {
  assert.deepEqual(activeStep({ plan: [{ text: "Read", status: "done" }, { text: "Fix it", status: "active" }, { text: "Test", status: "pending" }] }), { n: 2, of: 3, text: "Fix it" });
  assert.equal(activeStep({ plan: null }), null);
});
