import test from "node:test";
import assert from "node:assert/strict";
import { buildTaskFileContent, buildSpawnInput } from "../src/prompt.ts";

test("buildTaskFileContent includes task and worktree context", () => {
  const result = buildTaskFileContent({
    task: "Fix the login bug",
    worktreePath: "/tmp/repo/.worktrees/axiom-abc123",
    branch: "axiom/axiom-abc123",
    baseBranch: "main",
    resultFile: ".axiom-result-abc123.md",
  });
  assert.ok(result.includes("Fix the login bug"));
  assert.ok(result.includes("/tmp/repo/.worktrees/axiom-abc123"));
  assert.ok(result.includes("axiom/axiom-abc123"));
  assert.ok(result.includes("main"));
});

test("buildTaskFileContent handles null branch (existing worktree)", () => {
  const result = buildTaskFileContent({
    task: "Refactor utils",
    worktreePath: "/tmp/repo/.worktrees/existing",
    branch: null,
    baseBranch: "develop",
    resultFile: ".axiom-result-existing.md",
  });
  assert.ok(result.includes("(existing worktree)"));
  assert.ok(result.includes("Refactor utils"));
  assert.ok(result.includes("develop"));
});

test("buildTaskFileContent includes result file name in rules", () => {
  const result = buildTaskFileContent({
    task: "Do something",
    worktreePath: "/tmp/wt",
    branch: "axiom/test",
    baseBranch: "main",
    resultFile: ".axiom-result-abc.md",
  });
  assert.ok(result.includes("Do not push to remote"));
  assert.ok(result.includes("Commit your changes"));
  assert.ok(result.includes(".axiom-result-abc.md"));
});

test("buildSpawnInput is a single line with task file name", () => {
  const result = buildSpawnInput("Fix the bug in auth module", ".axiom-task-abc.md");
  assert.ok(!result.includes("\n"), "Must be single line");
  assert.ok(result.includes("Fix the bug in auth module"));
  assert.ok(result.includes(".axiom-task-abc.md"));
});

test("buildSpawnInput collapses newlines in task", () => {
  const result = buildSpawnInput("Line one\nLine two\r\nLine three");
  assert.ok(!result.includes("\n"), "Must not contain newlines");
  assert.ok(!result.includes("\r"), "Must not contain carriage returns");
  assert.ok(result.includes("Line one Line two Line three"));
});
