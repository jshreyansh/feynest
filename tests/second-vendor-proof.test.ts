import { test } from "node:test";
import assert from "node:assert/strict";
import type { Task } from "../shared/task";
import { pickVerifierCli, buildVerifierPrompt, parseVerifierOutput, verifyTaskFinish } from "../electron/task-verifier";
const task = { title: "Fix counter", body: "Count all entries", doneWhen: [{ id: "one", text: "All counted", proof: { src: "says", text: "secret claim" } }], report: { summary: "secret summary", facts: [{ src: "saw", text: "observed fact" }], observedTests: { passed: true }, files: [{ path: "counter.ts", kind: "changed" }] } } as unknown as Task;
test("vendor preference, same session fallback, and unavailable", () => {
  assert.equal(pickVerifierCli("claude", ["codex", "claude"])?.cli, "codex");
  assert.equal(pickVerifierCli("codex", ["codex", "claude"])?.cli, "claude");
  assert.deepEqual(pickVerifierCli("claude", ["claude"]), { cli: "claude", label: "Claude", crossVendor: false });
  assert.equal(pickVerifierCli(null, []), null);
  assert.equal(pickVerifierCli("antigravity", ["codex", "claude"])?.cli, "claude");
  assert.equal(pickVerifierCli(null, ["codex", "claude"])?.cli, "codex");
});
test("blind prompt includes requirements and files without author claims", () => {
  const prompt = buildVerifierPrompt(task, task.report!.files);
  for (const text of [task.title, task.body, "All counted", "counter.ts", "PASS:", "FAIL:"]) assert.ok(prompt.includes(text));
  for (const text of ["secret summary", "secret claim", "observed fact"]) assert.ok(!prompt.includes(text));
});
test("last explicit verdict wins and fallback is bounded", () => {
  assert.deepEqual(parseVerifierOutput("PASS: first\nFAIL: missing counter\nnoise", 0), { passed: false, summary: "missing counter" });
  assert.deepEqual(parseVerifierOutput("pass: complete", 1), { passed: false, summary: "complete" });
  assert.deepEqual(parseVerifierOutput("", null), { passed: false, summary: "Verifier did not provide an explicit PASS: or FAIL: result." });
  assert.deepEqual(parseVerifierOutput("log\nfinished", 0), { passed: false, summary: "Verifier did not provide an explicit PASS: or FAIL: result." });
  assert.equal(parseVerifierOutput(`PASS: ${"x".repeat(300)}`, 0).summary.length, 240);
});
test("verification produces separate metadata without mutating proof", async () => {
  const before = structuredClone(task);
  const result = await verifyTaskFinish({ task, authorCli: "claude", cwd: "/tmp", installedClis: ["codex"], now: () => new Date("2026-01-01Z"), runCli: async spec => {
    assert.equal(spec.cli, "codex"); assert.equal(spec.timeoutMs, 240_000);
    assert.ok(!spec.prompt.includes("secret summary"));
    return { stdout: "PASS: counter checked", exitCode: 0 };
  } });
  assert.deepEqual(result, { cli: "codex", label: "Codex", crossVendor: true, passed: true, summary: "counter checked", at: "2026-01-01T00:00:00.000Z" });
  assert.deepEqual(task, before);
});
test("missing CLI returns null and execution failures record non-passing evidence", async () => {
  assert.equal(await verifyTaskFinish({ task, authorCli: null, cwd: "/tmp", installedClis: [] }), null);
  const failed = await verifyTaskFinish({ task, authorCli: null, cwd: "/tmp", installedClis: ["codex"], runCli: async () => { throw new Error("spawn failed"); } });
  assert.equal(failed?.passed,false); assert.match(failed?.summary ?? "", /spawn failed/);
});
