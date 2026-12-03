/**
 * T-60: the live harnesses' usage-limit guard. A row whose agent output says
 * the account hit its limit stops the run and makes it invalid; it is never
 * scored as a failed (not done) check.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { guardUsageLimit, usageLimitLine, UsageLimitHit, verdict } from "../eval/memory/compounding/prove/usage-limit.ts";

// The output T-55's limit-hit rows had (Claude Code, 3 Dec 2026).
const CLAUDE_T55 = "You've hit your 5-hour limit · resets 4:50pm (Asia/Calcutta) · out of usage credits";
const CLAUDE_JSON = JSON.stringify({ type: "result", subtype: "success", is_error: true, result: CLAUDE_T55, duration_ms: 412 });
// Codex exec --json, as its workers reported it on 2 Dec 2026.
const CODEX_JSONL = [
  JSON.stringify({ type: "thread.started", thread_id: "t" }),
  JSON.stringify({ type: "turn.started" }),
  JSON.stringify({ type: "error", message: "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 6:02 PM." }),
  JSON.stringify({ type: "turn.failed", error: { message: "You’ve hit your usage limit." } }),
].join("\n");

test("account-limit output from Claude and Codex is recognised", () => {
  assert.equal(usageLimitLine(CLAUDE_T55), CLAUDE_T55);
  assert.match(usageLimitLine(CLAUDE_JSON) ?? "", /5-hour limit/);
  assert.match(usageLimitLine("", CODEX_JSONL) ?? "", /hit your usage limit/);
  assert.ok(usageLimitLine("Claude AI usage limit reached|1764770400"));
  assert.ok(usageLimitLine("You've hit your weekly limit · resets Dec 8"));
  assert.ok(usageLimitLine(null, undefined, "stderr: You've reached your usage limit"));
});

test("ordinary answers that mention limits are not mistaken for a limit hit", () => {
  for (const text of [
    "Keep each changelog line under 80 characters and end it with the task id in brackets.",
    "Write it in docs/changes/2026-12-03.md; the file has no length limit.",
    JSON.stringify({ type: "result", is_error: false, result: "CSV, ISO 8601 dates; still open: currency column. The rate limit on the export API is unchanged." }),
    "recall returned 8 notes (limit 8)",
    "",
  ]) assert.equal(usageLimitLine(text), null, text);
});

test("the guard stops a row whose output says the account hit its limit", () => {
  assert.doesNotThrow(() => guardUsageLimit("claude l1-correction", '{"result":"Saved the correction."}'));
  assert.throws(() => guardUsageLimit("claude l1-correction", CLAUDE_JSON, ""), (e: unknown) =>
    e instanceof UsageLimitHit && e.label === "claude l1-correction" && /5-hour limit/.test(e.line));
});

test("a limit stop makes the run invalid, not failed, and keeps the checks before it", () => {
  const before = [{ id: "L1", ok: true }, { id: "L1", ok: true }];
  let stopped: unknown;
  try { guardUsageLimit("codex l1-swap", "", CODEX_JSONL); } catch (e) { stopped = e; }
  const v = verdict(before, stopped);
  assert.equal(v.status, "invalid");
  assert.equal(v.exitCode, 3);
  assert.equal(v.passed, 2);
  assert.equal(v.failed, 0, "the limit-hit row is never scored as not done");
  assert.deepEqual(v.invalid, { reason: "usage-limit", row: "codex l1-swap", line: v.invalid?.line });
  assert.match(v.invalid?.line ?? "", /hit your usage limit/);

  assert.deepEqual(verdict(before), { status: "passed", passed: 2, failed: 0, invalid: null, exitCode: 0 });
  assert.equal(verdict([...before, { ok: false }]).status, "failed");
  assert.equal(verdict(before, new Error("timed out")).exitCode, 1);
});

test("both live harnesses run every agent's output through the guard before scoring it", () => {
  const live = fs.readFileSync(new URL("../eval/memory/compounding/prove/live.mjs", import.meta.url), "utf8");
  assert.match(live, /guardUsageLimit\(`claude \$\{label\}`, run\.stdout, run\.stderr\)/);
  assert.match(live, /guardUsageLimit\(`codex \$\{label\}`, run\.stdout, run\.stderr\)/);
  assert.match(live, /process\.exit\(v\.exitCode\)/);
  const curator = fs.readFileSync(new URL("../eval/memory/compounding/prove/live-agent-curator.mjs", import.meta.url), "utf8");
  const guard = curator.indexOf("guardUsageLimit('claude curator'");
  assert.ok(guard > 0 && guard < curator.indexOf("check('Claude exits successfully'"), "the curator's output is guarded before its first check");
  assert.match(curator, /process\.exitCode=v\.exitCode/);
});
