import assert from "node:assert/strict";
import test from "node:test";
import {
  buildHandoffBrief,
  collectHandoffTargets,
  pickDefaultHandoffTarget,
} from "../shared/chat-handoff";
import { chatLimitScope } from "../electron/manager-chat/chat-engine";
import { EMPTY_TRANSCRIPT, type ChatTranscript } from "../shared/chat-transcript";
import type { CustomAgentRecord } from "../shared/custom-agents";
import type { HarnessProfile, ModelConnectionView } from "../shared/harness-profiles";

function makeTranscript(overrides: Partial<ChatTranscript> = {}): ChatTranscript {
  return {
    ...EMPTY_TRANSCRIPT,
    ...overrides,
  };
}

test("buildHandoffBrief extracts goal, plan, touched files, progress (without thinking), and pending prompt on rate limit", () => {
  const transcript = makeTranscript({
    model: "claude-sonnet-5",
    plan: [
      { text: "Inspect auth middleware", status: "done" },
      { text: "Fix token refresh race", status: "active" },
      { text: "Add unit test", status: "pending" },
    ],
    messages: [
      { role: "note", id: "n1", kind: "briefing", text: "Internal briefing note" },
      { role: "user", id: "u1", text: "Fix the intermittent 401 refresh bug in auth middleware", at: "2026-12-11T10:00:00Z" },
      {
        role: "assistant",
        id: "a1",
        done: true,
        outcome: "success",
        parts: [
          { type: "thinking", key: "th1", text: "SECRET_INTERNAL_THOUGHT_DO_NOT_LEAK", done: true },
          {
            type: "tool",
            key: "t1",
            callId: "c1",
            name: "Read",
            inputJson: "{}",
            input: { file_path: "src/auth/refresh.ts" },
            status: "done",
          },
          {
            type: "tool",
            key: "t2",
            callId: "c2",
            name: "Edit",
            inputJson: "{}",
            input: { paths: ["src/auth/refresh.ts", "tests/auth-refresh.test.ts"] },
            status: "done",
          },
          { type: "text", key: "tx1", text: "Found the race condition in refreshToken() and added a single-flight mutex.", done: true },
        ],
      },
      { role: "user", id: "u2", text: "Now run the auth test suite and fix any failures.", at: "2026-12-11T10:02:00Z" },
    ],
  });

  const result = buildHandoffBrief({
    sourceLabel: "Claude Code",
    sourceModel: "claude-sonnet-5",
    workspacePath: "/Users/dev/app",
    reason: "limit",
    transcript,
  });

  assert.equal(result.stats.userTurns, 2);
  assert.equal(result.stats.assistantTurns, 1);
  assert.equal(result.stats.filesCount, 2);
  assert.equal(result.stats.hasPlan, true);
  assert.equal(result.stats.hasPendingPrompt, true);

  assert.match(result.prompt, /# Handoff from Claude Code \(claude-sonnet-5\)/);
  assert.match(result.prompt, /usage\/rate limit/);
  assert.match(result.prompt, /## Original Goal/);
  assert.match(result.prompt, /intermittent 401 refresh bug/);
  assert.match(result.prompt, /✓ Inspect auth middleware/);
  assert.match(result.prompt, /▸ Fix token refresh race/);
  assert.match(result.prompt, /`src\/auth\/refresh\.ts`/);
  assert.match(result.prompt, /`tests\/auth-refresh\.test\.ts`/);
  assert.match(result.prompt, /single-flight mutex/);
  assert.match(result.prompt, /## Pending Request to Complete/);
  assert.match(result.prompt, /Now run the auth test suite and fix any failures\./);
  assert.equal(result.prompt.includes("SECRET_INTERNAL_THOUGHT_DO_NOT_LEAK"), false);
});

test("buildHandoffBrief includes queued messages and manager guidance when handing off a manager", () => {
  const transcript = makeTranscript({
    messages: [
      { role: "user", id: "u1", text: "Track Phase 4 work", at: "2026-12-11T10:00:00Z" },
      {
        role: "assistant",
        id: "a1",
        done: true,
        outcome: "success",
        parts: [{ type: "text", key: "tx1", text: "Tracking Phase 4.", done: true }],
      },
    ],
  });

  const result = buildHandoffBrief({
    sourceLabel: "Antigravity",
    isManager: true,
    reason: "manual",
    transcript,
    queuedMessages: ["Please also verify Codex on OpenRouter"],
  });

  assert.equal(result.stats.hasPendingPrompt, true);
  assert.match(result.prompt, /workdesk manager/);
  assert.match(result.prompt, /list_tasks/);
  assert.match(result.prompt, /Please also verify Codex on OpenRouter/);
});

test("buildHandoffBrief handles empty transcripts cleanly and respects maxChars budget", () => {
  const empty = buildHandoffBrief({
    sourceLabel: "Codex",
    sourceTerminalId: "term-123",
    reason: "manual",
    transcript: EMPTY_TRANSCRIPT,
  });
  assert.equal(empty.stats.userTurns, 0);
  assert.equal(empty.stats.hasPendingPrompt, false);
  assert.match(empty.prompt, /No chat transcript messages were captured/);
  assert.match(empty.prompt, /term-123/);

  const hugeTranscript = makeTranscript({
    messages: Array.from({ length: 12 }, (_, i) =>
      i % 2 === 0
        ? ({ role: "user" as const, id: `u${i}`, text: `Turn ${i} ` + "x".repeat(600), at: "2026-12-11T10:00:00Z" })
        : ({
            role: "assistant" as const,
            id: `a${i}`,
            done: true,
            outcome: "success" as const,
            parts: [{ type: "text" as const, key: `k${i}`, text: `Reply ${i} ` + "y".repeat(900), done: true }],
          }),
    ),
  });
  const bounded = buildHandoffBrief({
    sourceLabel: "Claude Code",
    reason: "context",
    transcript: hugeTranscript,
    maxChars: 1800,
  });
  assert.ok(bounded.prompt.length <= 1800, `expected <= 1800 chars, got ${bounded.prompt.length}`);
});

test("collectHandoffTargets and pickDefaultHandoffTarget prefer saved OpenRouter profiles when a built-in harness hits a limit", () => {
  const connections: ModelConnectionView[] = [
    {
      id: "conn-or",
      name: "OpenRouter",
      presetId: "openrouter",
      kind: "multi",
      baseURL: "https://openrouter.ai/api",
      openaiBaseURL: "https://openrouter.ai/api/v1",
      authMode: "bearer",
      wireApi: "responses",
      hasSecret: true,
      secretHint: "sk-o…1234",
      createdAt: "2026-12-11T00:00:00Z",
      updatedAt: "2026-12-11T00:00:00Z",
    },
  ];
  const profiles: HarnessProfile[] = [
    {
      id: "prof-claude-or",
      label: "Claude · OpenRouter Free",
      harnessId: "claude",
      connectionId: "conn-or",
      defaultModel: "openrouter/free",
      createdAt: "2026-12-11T00:00:00Z",
      updatedAt: "2026-12-11T00:00:00Z",
    },
    {
      id: "prof-codex-or",
      label: "Codex · OpenRouter Free",
      harnessId: "codex",
      connectionId: "conn-or",
      defaultModel: "openrouter/free",
      createdAt: "2026-12-11T00:00:00Z",
      updatedAt: "2026-12-11T00:00:00Z",
    },
  ];
  const customAgents: CustomAgentRecord[] = [
    {
      id: "acp:gemini",
      name: "Gemini CLI",
      protocol: "acp",
      command: "npx",
      args: ["-y", "@google/gemini-cli", "--experimental-acp"],
      enabled: true,
      source: "registry",
      registryId: "gemini",
      registryVersion: "0.72.1",
      createdAt: "2026-12-11T00:00:00Z",
      updatedAt: "2026-12-11T00:00:00Z",
    },
    {
      id: "custom:disabled",
      name: "Disabled CLI",
      protocol: "pty-only",
      command: "echo",
      args: [],
      enabled: false,
      source: "custom",
      createdAt: "2026-12-11T00:00:00Z",
      updatedAt: "2026-12-11T00:00:00Z",
    },
  ];

  const fromClaudeBuiltin = collectHandoffTargets({
    profiles,
    connections,
    customAgents,
    current: { type: "claude" },
  });

  // Disabled custom agent excluded
  assert.equal(fromClaudeBuiltin.some((t) => t.customAgentId === "custom:disabled"), false);
  // Built-in claude marked current, Claude OpenRouter profile NOT current
  assert.equal(fromClaudeBuiltin.find((t) => t.key === "harness:claude")?.isCurrent, true);
  assert.equal(fromClaudeBuiltin.find((t) => t.key === "profile:prof-claude-or")?.isCurrent, false);
  // Default target on limit is the first non-current profile
  const picked = pickDefaultHandoffTarget(fromClaudeBuiltin, "limit");
  assert.equal(picked?.key, "profile:prof-claude-or");

  // If already on Claude · OpenRouter Free, default target switches to Codex · OpenRouter Free
  const fromClaudeProfile = collectHandoffTargets({
    profiles,
    connections,
    customAgents,
    current: { type: "claude", profileId: "prof-claude-or" },
  });
  assert.equal(fromClaudeProfile.find((t) => t.key === "profile:prof-claude-or")?.isCurrent, true);
  assert.equal(fromClaudeProfile.find((t) => t.key === "harness:claude")?.isCurrent, false);
  assert.equal(pickDefaultHandoffTarget(fromClaudeProfile, "limit")?.key, "profile:prof-codex-or");
});

test("chatLimitScope isolates profile and custom-agent rate limits from built-in subscriptions", () => {
  assert.equal(chatLimitScope("claude"), "claude");
  assert.equal(chatLimitScope("claude", "prof-claude-or"), "claude:profile:prof-claude-or");
  assert.equal(chatLimitScope("custom", undefined, "acp:gemini"), "custom:custom:acp:gemini");
  assert.notEqual(chatLimitScope("claude"), chatLimitScope("claude", "prof-claude-or"));
});
