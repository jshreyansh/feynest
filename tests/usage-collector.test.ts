import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

import {
  computeCost,
  findAntigravityTranscriptFiles,
  normalizeModelForPricing,
  parseAntigravityTranscript,
  parseClaudeSession,
  parseCodexSession,
  parseKimiWireFile,
  parseWuuSession,
  resolveUsageHarness,
  shouldReuseTimedCache,
  shouldReuseUsageSummary,
} from "../electron/usage-collector.ts";
import { parseCodexQuotaFromContent } from "../electron/codex-quota-fetcher.ts";
import { parseAntigravityUsage } from "../electron/antigravity-quota-fetcher.ts";

test("shouldReuseUsageSummary keeps historical dates hot indefinitely in-process", () => {
  const now = new Date("2026-03-21T12:00:00Z").getTime();
  const cachedAt = new Date("2026-03-20T00:00:00Z").getTime();

  assert.equal(
    shouldReuseUsageSummary("2026-03-20", cachedAt, now),
    true,
  );
});

test("shouldReuseUsageSummary expires today's cache after its ttl", () => {
  const now = new Date("2026-03-21T12:00:31Z").getTime();
  const cachedAt = new Date("2026-03-21T12:00:00Z").getTime();

  assert.equal(
    shouldReuseUsageSummary("2026-03-21", cachedAt, now),
    false,
  );
});

test("shouldReuseTimedCache respects ttl windows", () => {
  const cachedAt = 1_000;
  assert.equal(shouldReuseTimedCache(cachedAt, 500, 1_400), true);
  assert.equal(shouldReuseTimedCache(cachedAt, 500, 1_501), false);
});

function writeCodexJsonl(lines: object[]): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-test-"));
  const filePath = path.join(tmpDir, "test-session.jsonl");
  fs.writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join("\n"));
  return filePath;
}

test("parseCodexSession subtracts cached_input_tokens from input_tokens", () => {
  const filePath = writeCodexJsonl([
    {
      timestamp: "2026-03-20T10:00:00Z",
      type: "session_meta",
      payload: { cwd: "/tmp/test-project" },
    },
    {
      timestamp: "2026-03-20T10:01:00Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 100_000,
            cached_input_tokens: 80_000,
            output_tokens: 5_000,
            total_tokens: 105_000,
          },
        },
      },
    },
  ]);

  const { records } = parseCodexSession(
    filePath,
    "2026-03-20T00:00:00",
    "2026-03-21T00:00:00",
  );

  assert.equal(records.length, 1);
  const r = records[0];
  assert.equal(r.input, 20_000);
  assert.equal(r.cacheRead, 80_000);
  assert.equal(r.output, 5_000);

  fs.rmSync(path.dirname(filePath), { recursive: true });
});

test("parseCodexSession includes reasoning_output_tokens in output usage", () => {
  const filePath = writeCodexJsonl([
    {
      timestamp: "2026-03-20T10:00:00Z",
      type: "session_meta",
      payload: { cwd: "/tmp/test-project" },
    },
    {
      timestamp: "2026-03-20T10:01:00Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: {
            input_tokens: 100_000,
            cached_input_tokens: 80_000,
            output_tokens: 5_000,
            reasoning_output_tokens: 1_200,
            total_tokens: 105_000,
          },
          total_token_usage: {
            input_tokens: 100_000,
            cached_input_tokens: 80_000,
            output_tokens: 5_000,
            reasoning_output_tokens: 1_200,
            total_tokens: 105_000,
          },
        },
      },
    },
  ]);

  const { records } = parseCodexSession(
    filePath,
    "2026-03-20T00:00:00",
    "2026-03-21T00:00:00",
  );

  assert.equal(records.length, 1);
  assert.equal(records[0].output, 6_200);

  fs.rmSync(path.dirname(filePath), { recursive: true });
});

test("parseCodexSession derives per-event deltas from cumulative token_count events", () => {
  const filePath = writeCodexJsonl([
    {
      timestamp: "2026-03-20T10:00:00Z",
      type: "session_meta",
      payload: { cwd: "/tmp/test-project" },
    },
    {
      timestamp: "2026-03-20T10:01:00Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 10_000,
            cached_input_tokens: 5_000,
            output_tokens: 1_000,
            reasoning_output_tokens: 400,
            total_tokens: 11_000,
          },
        },
      },
    },
    {
      timestamp: "2026-03-20T10:02:00Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 50_000,
            cached_input_tokens: 40_000,
            output_tokens: 3_000,
            reasoning_output_tokens: 1_000,
            total_tokens: 53_000,
          },
        },
      },
    },
  ]);

  const { records } = parseCodexSession(
    filePath,
    "2026-03-20T00:00:00",
    "2026-03-21T00:00:00",
  );

  assert.equal(records.length, 2);

  const first = records[0];
  assert.equal(first.input, 5_000);
  assert.equal(first.cacheRead, 5_000);
  assert.equal(first.output, 1_400);

  const second = records[1];
  assert.equal(second.input, 5_000);
  assert.equal(second.cacheRead, 35_000);
  assert.equal(second.output, 2_600);

  fs.rmSync(path.dirname(filePath), { recursive: true });
});

test("parseCodexSession clamps input to zero when cached exceeds total", () => {
  const filePath = writeCodexJsonl([
    {
      timestamp: "2026-03-20T10:00:00Z",
      type: "session_meta",
      payload: { cwd: "/tmp/test-project" },
    },
    {
      timestamp: "2026-03-20T10:01:00Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 100,
            cached_input_tokens: 200,  // malformed: cached > total
            output_tokens: 50,
            total_tokens: 150,
          },
        },
      },
    },
  ]);

  const { records } = parseCodexSession(
    filePath,
    "2026-03-20T00:00:00",
    "2026-03-21T00:00:00",
  );

  assert.equal(records.length, 1);
  assert.equal(records[0].input, 0);  // clamped, not negative
  assert.equal(records[0].cacheRead, 200);

  fs.rmSync(path.dirname(filePath), { recursive: true });
});

test("parseCodexSession ignores model_provider aliases and uses turn_context model", () => {
  const filePath = writeCodexJsonl([
    {
      timestamp: "2026-03-20T10:00:00Z",
      type: "session_meta",
      payload: {
        cwd: "/tmp/test-project",
        model_provider: "gmn",
      },
    },
    {
      timestamp: "2026-03-20T10:00:30Z",
      type: "turn_context",
      payload: {
        model: "gpt-5.4",
      },
    },
    {
      timestamp: "2026-03-20T10:01:00Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 100_000,
            cached_input_tokens: 80_000,
            output_tokens: 5_000,
            total_tokens: 105_000,
          },
        },
      },
    },
  ]);

  const { records } = parseCodexSession(
    filePath,
    "2026-03-20T00:00:00",
    "2026-03-21T00:00:00",
  );

  assert.equal(records.length, 1);
  assert.equal(records[0].model, "gpt-5.4");

  fs.rmSync(path.dirname(filePath), { recursive: true });
});

test("computeCost applies codex pricing correctly", () => {
  const cost = computeCost("codex", 20_000, 5_000, 80_000, 0, 0);

  const expected = (20_000 / 1e6) * 1.50
                 + (5_000 / 1e6) * 6.00
                 + (80_000 / 1e6) * 0.375;
  assert.equal(Math.abs(cost - expected) < 1e-10, true);
});

test("computeCost applies official gpt-5.4 pricing for Codex CLI sessions", () => {
  const cost = computeCost("gpt-5.4", 20_000, 5_000, 80_000, 0, 0);

  const expected = (20_000 / 1e6) * 2.50
                 + (5_000 / 1e6) * 15.00
                 + (80_000 / 1e6) * 0.25;
  assert.equal(Math.abs(cost - expected) < 1e-10, true);
});

test("computeCost applies official gpt-5.5 pricing for Codex CLI sessions", () => {
  const cost = computeCost("gpt-5.5", 20_000, 5_000, 80_000, 0, 0);

  const expected = (20_000 / 1e6) * 5.00
                 + (5_000 / 1e6) * 30.00
                 + (80_000 / 1e6) * 0.50;
  assert.equal(Math.abs(cost - expected) < 1e-10, true);
});

test("computeCost applies official claude-opus-4-7 pricing", () => {
  const cost = computeCost("claude-opus-4-7", 20_000, 5_000, 80_000, 10_000, 4_000);

  const expected = (20_000 / 1e6) * 5.00
                 + (5_000 / 1e6) * 25.00
                 + (80_000 / 1e6) * 0.50
                 + (10_000 / 1e6) * 6.25
                 + (4_000 / 1e6) * 10.00;
  assert.equal(Math.abs(cost - expected) < 1e-10, true);
});

test("computeCost uses longest prefix match for Codex model snapshots", () => {
  const cost = computeCost("gpt-5.1-codex-mini-2026-04-01", 10_000, 2_000, 40_000, 0, 0);

  const expected = (10_000 / 1e6) * 0.25
                 + (2_000 / 1e6) * 2.00
                 + (40_000 / 1e6) * 0.025;
  assert.equal(Math.abs(cost - expected) < 1e-10, true);
});

test("computeCost applies gpt-5.4 long-context multipliers above 272k input tokens", () => {
  const cost = computeCost("gpt-5.4", 120_000, 8_000, 160_001, 0, 0);

  const expected = (120_000 / 1e6) * 2.50 * 2
                 + (160_001 / 1e6) * 0.25 * 2
                 + (8_000 / 1e6) * 15.00 * 1.5;
  assert.equal(Math.abs(cost - expected) < 1e-10, true);
});

test("parseCodexQuotaFromContent reads primary and secondary rate limits", () => {
  const quota = parseCodexQuotaFromContent([
    JSON.stringify({
      timestamp: "2026-03-20T10:01:00Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        rate_limits: {
          primary: {
            used_percent: 12,
            window_minutes: 300,
            resets_at: 1_774_390_447,
          },
          secondary: {
            used_percent: 61,
            window_minutes: 10_080,
            resets_at: 1_774_881_282,
          },
        },
      },
    }),
  ].join("\n"));

  assert.ok(quota);
  assert.equal(quota.fiveHour.utilization, 0.12);
  assert.equal(quota.sevenDay.utilization, 0.61);
  assert.equal(quota.fiveHour.resetsAt, "2026-03-24T22:14:07.000Z");
  assert.equal(quota.sevenDay.resetsAt, "2026-03-30T14:34:42.000Z");
});

// The shape `agy usage --json` printed on agy 1.5.25 (descriptions trimmed).
const AGY_USAGE_REPLY = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response: "Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-14T14:51:38Z\n",
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.75, reset_time: "2026-12-14T14:51:38Z" },
            { id: "gemini-5h", window: "5h", remaining_fraction: 1, reset_time: "2026-12-07T19:51:38Z" },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "3p-weekly", window: "weekly", remaining_fraction: 0.96, reset_time: "2026-12-14T14:42:44Z" },
            { id: "3p-5h", window: "5h", remaining_fraction: 0.08, reset_time: "2026-12-07T19:42:44Z" },
          ],
        },
      ],
    },
  },
});

test("parseAntigravityUsage turns each model group's remaining fractions into used fractions", () => {
  const groups = parseAntigravityUsage(AGY_USAGE_REPLY, 1_000);

  assert.ok(groups);
  assert.deepEqual(groups.map((g) => g.name), ["Gemini Models", "Claude and GPT models"]);
  assert.equal(groups[0].quota.fiveHour.utilization, 0);
  assert.equal(groups[0].quota.sevenDay.utilization, 0.25);
  assert.equal(groups[0].quota.sevenDay.resetsAt, "2026-12-14T14:51:38Z");
  assert.equal(Math.round(groups[1].quota.fiveHour.utilization * 100), 92);
  assert.equal(groups[1].quota.fiveHour.resetsAt, "2026-12-07T19:42:44Z");
  assert.equal(groups[1].quota.fetchedAt, 1_000);
});

test("parseAntigravityUsage skips a group missing a window and refuses a failed or foreign reply", () => {
  const partial = JSON.parse(AGY_USAGE_REPLY);
  partial.command.data.groups[0].buckets = partial.command.data.groups[0].buckets.filter((b: { window: string }) => b.window !== "5h");
  assert.deepEqual(parseAntigravityUsage(JSON.stringify(partial))?.map((g) => g.name), ["Claude and GPT models"]);

  assert.equal(parseAntigravityUsage(JSON.stringify({ ...JSON.parse(AGY_USAGE_REPLY), status: "ERROR" })), null);
  assert.equal(parseAntigravityUsage(JSON.stringify({ status: "SUCCESS", command: { name: "conversations", data: {} } })), null);
  assert.equal(parseAntigravityUsage("Failed to start: not signed in"), null);
});

test("parseAntigravityTranscript counts each model call's tokens under Antigravity, with the conversation's folder", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const agyDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-usage-"));
  try {
    const db = new DatabaseSync(path.join(agyDir, "conversation_summaries.db"));
    db.exec("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL)");
    db.prepare("INSERT INTO conversation_summaries VALUES (?, ?)").run("conv-1", JSON.stringify(["file:///Users/me/app"]));
    db.close();
    const logs = path.join(agyDir, "brain", "conv-1", ".system_generated", "logs");
    fs.mkdirSync(logs, { recursive: true });
    fs.mkdirSync(path.join(agyDir, "brain", "no-log"), { recursive: true });
    const file = path.join(logs, "transcript.jsonl");
    // Step shapes from agy 1.5.25.
    fs.writeFileSync(file, [
      { step_index: 0, type: "USER_INPUT", created_at: "2026-12-07T09:00:00Z", content: "hi" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-07T09:00:05Z", model: "claude-opus-5-5-medium", input_tokens: 18_047, cache_read_tokens: 8_689, output_tokens: 518 },
      { step_index: 2, type: "GENERIC", created_at: "2026-12-07T09:00:06Z", content: "tool output" },
      // No model on this call: it ran on the last one named.
      { step_index: 3, type: "PLANNER_RESPONSE", created_at: "2026-12-07T09:00:09Z", input_tokens: 1_919, cache_read_tokens: 28_842, output_tokens: 233 },
      { step_index: 4, type: "PLANNER_RESPONSE", created_at: "2026-12-08T09:00:00Z", model: "gemini-4-hydrogen-high", input_tokens: 5, output_tokens: 5 },
    ].map((s) => JSON.stringify(s)).join("\n") + "\nnot json\n");

    assert.deepEqual(findAntigravityTranscriptFiles(agyDir), [file]);
    const { records, projectPath } = parseAntigravityTranscript(file, "2026-12-07T00:00:00", "2026-12-08T00:00:00");
    assert.equal(projectPath, "/Users/me/app");
    assert.deepEqual(records.map((r) => [r.msgId, r.model, r.input, r.cacheRead, r.output, r.ts]), [
      ["conv-1:step:1", "antigravity:claude-opus-5-5-medium", 18_047, 8_689, 518, "2026-12-07T09:00:05"],
      ["conv-1:step:3", "antigravity:claude-opus-5-5-medium", 1_919, 28_842, 233, "2026-12-07T09:00:09"],
    ]);
    assert.ok(records.every((r) => r.projectPath === "/Users/me/app"));
  } finally {
    fs.rmSync(agyDir, { recursive: true, force: true });
  }
});

test("computeCost prices an Antigravity record as the model it ran", () => {
  assert.equal(
    computeCost("antigravity:gpt-5.4", 20_000, 5_000, 80_000, 0, 0),
    computeCost("gpt-5.4", 20_000, 5_000, 80_000, 0, 0),
  );
  // Gemini 4 models use Gemini pricing rather than falling back to Claude Opus default ($5/$25).
  assert.ok(
    computeCost("antigravity:gemini-4-neon-high", 100_000, 10_000, 0, 0, 0) <
      computeCost("claude-opus-4-7", 100_000, 10_000, 0, 0, 0),
  );
});

function writeClaudeJsonl(dirName: string, lines: object[]): { filePath: string; dir: string } {
  const projectsDir = path.join(os.homedir(), ".claude", "projects");
  const dir = path.join(projectsDir, dirName);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, "test-session.jsonl");
  fs.writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join("\n"));
  return { filePath, dir };
}

const sampleClaudeMessage = [
  {
    timestamp: "2026-03-20T10:00:00Z",
    message: {
      id: "msg_001",
      model: "claude-sonnet-4-6",
      usage: {
        input_tokens: 1000,
        output_tokens: 500,
        cache_read_input_tokens: 200,
        cache_creation_input_tokens: 0,
      },
    },
  },
];

test("parseClaudeSession maps Axiom .worktrees path to parent project", () => {
  const { filePath, dir } = writeClaudeJsonl(
    "-tmp-test-proj-.worktrees-axiom-abc123",
    sampleClaudeMessage,
  );

  try {
    const { records, projectPath } = parseClaudeSession(
      filePath,
      "2026-03-20T00:00:00",
      "2026-03-21T00:00:00",
    );

    assert.equal(projectPath, "/tmp/test/proj");
    assert.equal(records.length, 1);
    assert.equal(records[0].projectPath, "/tmp/test/proj");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("parseClaudeSession maps --worktrees path to parent project", () => {
  const { filePath, dir } = writeClaudeJsonl(
    "-tmp-test-proj--worktrees-feature-branch",
    sampleClaudeMessage,
  );

  try {
    const { records, projectPath } = parseClaudeSession(
      filePath,
      "2026-03-20T00:00:00",
      "2026-03-21T00:00:00",
    );

    assert.equal(projectPath, "/tmp/test/proj");
    assert.equal(records.length, 1);
    assert.equal(records[0].projectPath, "/tmp/test/proj");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("parseClaudeSession preserves normal project path (no worktree)", () => {
  const { filePath, dir } = writeClaudeJsonl(
    "-tmp-test-proj",
    sampleClaudeMessage,
  );

  try {
    const { projectPath } = parseClaudeSession(
      filePath,
      "2026-03-20T00:00:00",
      "2026-03-21T00:00:00",
    );

    assert.equal(projectPath, "/tmp/test/proj");
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});


test("parseKimiWireFile accumulates StatusUpdate token_usage records", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kimi-test-"));
  const sessionDir = path.join(tmpDir, "test-session");
  fs.mkdirSync(sessionDir, { recursive: true });
  const wirePath = path.join(sessionDir, "wire.jsonl");

  const lines = [
    JSON.stringify({ timestamp: 1775348199.587724, message: { type: "StatusUpdate", payload: { token_usage: { input_other: 4235, output: 69, input_cache_read: 4608, input_cache_creation: 0 } } } }),
    JSON.stringify({ timestamp: 1775348201.33165, message: { type: "StatusUpdate", payload: { token_usage: { input_other: 315, output: 69, input_cache_read: 8704, input_cache_creation: 0 } } } }),
    JSON.stringify({ timestamp: 1775348204.4787781, message: { type: "ToolResult", payload: { tool_call_id: "ReadFile:1" } } }),
  ];
  fs.writeFileSync(wirePath, lines.join("\n"));

  const { records } = parseKimiWireFile(
    wirePath,
    "2026-04-01T00:00:00",
    "2026-04-10T00:00:00",
  );

  assert.equal(records.length, 2);
  assert.equal(records[0].model, "kimi");
  assert.equal(records[0].input, 4235);
  assert.equal(records[0].output, 69);
  assert.equal(records[0].cacheRead, 4608);
  assert.equal(records[1].input, 315);
  assert.equal(records[1].output, 69);
  assert.equal(records[1].cacheRead, 8704);

  fs.rmSync(tmpDir, { recursive: true });
});

test("parseWuuSession accumulates meta token_usage records", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wuu-test-"));
  const filePath = path.join(tmpDir, "20260413-161133-7209.jsonl");

  const lines = [
    JSON.stringify({ role: "user", content: "hello", at: "2026-04-13T08:11:35.702832Z" }),
    JSON.stringify({ role: "assistant", content: "hi", at: "2026-04-13T08:11:52.229692Z" }),
    JSON.stringify({ role: "meta", content: "token_usage", at: "2026-04-13T08:11:52.230198Z", input_tokens: 2667, output_tokens: 14 }),
    JSON.stringify({ role: "meta", content: "token_usage", at: "2026-04-13T08:12:00.000000Z", input_tokens: 100, output_tokens: 50 }),
  ];
  fs.writeFileSync(filePath, lines.join("\n"));

  const { records } = parseWuuSession(
    filePath,
    "2026-04-13T00:00:00",
    "2026-04-14T00:00:00",
  );

  assert.equal(records.length, 2);
  assert.equal(records[0].model, "wuu");
  assert.equal(records[0].harness, "wuu");
  assert.equal(records[0].input, 2667);
  assert.equal(records[0].output, 14);
  assert.equal(records[1].input, 100);
  assert.equal(records[1].output, 50);

  fs.rmSync(tmpDir, { recursive: true });
});

test("T-97: pricing resolves by model family regardless of harness or provider namespace", () => {
  assert.equal(normalizeModelForPricing("antigravity:claude-sonnet-5"), "claude-sonnet-5");
  assert.equal(normalizeModelForPricing("opencode:anthropic/claude-sonnet-5"), "claude-sonnet-5");
  assert.equal(normalizeModelForPricing("openrouter/openai/gpt-5.4-mini"), "gpt-5.4-mini");

  const direct = computeCost("claude-sonnet-5", 1_000_000, 100_000, 0, 0, 0);
  assert.equal(computeCost("antigravity:claude-sonnet-5", 1_000_000, 100_000, 0, 0, 0), direct);
  assert.equal(computeCost("anthropic/claude-sonnet-5", 1_000_000, 100_000, 0, 0, 0), direct);
  assert.equal(computeCost("opencode:openrouter/anthropic/claude-sonnet-5", 1_000_000, 100_000, 0, 0, 0), direct);

  assert.equal(resolveUsageHarness({ harness: "opencode", model: "anthropic/claude-sonnet-5" }), "opencode");
  assert.equal(resolveUsageHarness({ model: "antigravity:gemini-4-flash" }), "antigravity");
  assert.equal(resolveUsageHarness({ model: "claude-opus-5" }), "claude");
  assert.equal(resolveUsageHarness({ model: "gpt-5.4" }), "codex");
});
