import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { applyFolderFix, checkFolder } from "../electron/folder-checkup.ts";
import { FolderConfigStore } from "../electron/folder-config-store.ts";

const HOME = "/nowhere";

function setup(t: test.TestContext, files: Record<string, string>, git = true) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "feynest-checkup-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "project");
  fs.mkdirSync(dir);
  const write = (name: string, text: string) => fs.writeFileSync(path.join(dir, name), text);
  for (const [name, text] of Object.entries(files)) write(name, text);
  const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" });
  if (git) run("init", "-q");
  const store = new FolderConfigStore({ filePath: path.join(root, "folder-settings.json") });
  const check = () => checkFolder(store, dir, HOME);
  const fix = async (id: string) => applyFolderFix(store, dir, id, (await check()).find((c) => c.id === id)!.token!, HOME);
  return { dir, write, run, store, check, fix, read: (name: string) => fs.readFileSync(path.join(dir, name), "utf8") };
}
const ids = (checks: Array<{ id: string }>) => checks.map((c) => c.id);
const PKG = JSON.stringify({ scripts: { test: "vitest", build: "vite build", typecheck: "tsc" } });

test("a folder with everything is ready, and checking writes nothing", async (t) => {
  const f = setup(t, { "package.json": PKG, "AGENTS.md": "# Here\n", ".env": "A=1", ".gitignore": ".env\n" });
  f.run("add", ".");
  f.run("commit", "-qm", "one");
  assert.deepEqual(await f.check(), []);
  assert.equal(f.run("status", "--porcelain"), "");
  assert.equal(fs.existsSync(path.join(f.dir, "..", "folder-settings.json")), false);
});

test("the instructions written are the ones shown, and a file that came since is left alone", async (t) => {
  const f = setup(t, { "package.json": PKG, "CLAUDE.md": "# Mine\n" });
  const shown = (await f.check()).find((c) => c.id === "instructions")!;
  assert.equal(shown.fix?.kind, "instructions");
  const changes = shown.fix?.kind === "instructions" ? shown.fix.files : [];
  assert.deepEqual(changes.map((c) => [c.name, c.before]), [["AGENTS.md", null], ["CLAUDE.md", "# Mine\n"]]);

  f.write("AGENTS.md", "someone else's");
  const late = await applyFolderFix(f.store, f.dir, "instructions", shown.token!, HOME);
  assert.ok(!late.ok && late.changed);
  assert.equal(f.read("AGENTS.md"), "someone else's");
  assert.equal(f.read("CLAUDE.md"), "# Mine\n");

  // CLAUDE.md edited since it was shown: that's another change, so it's shown again first.
  fs.rmSync(path.join(f.dir, "AGENTS.md"));
  f.write("CLAUDE.md", "# Mine, edited\n");
  assert.equal((await applyFolderFix(f.store, f.dir, "instructions", shown.token!, HOME)).ok, false);
  assert.equal(fs.existsSync(path.join(f.dir, "AGENTS.md")), false);

  f.write("CLAUDE.md", "# Mine\n");
  const done = await applyFolderFix(f.store, f.dir, "instructions", shown.token!, HOME);
  assert.ok(done.ok);
  for (const change of changes) assert.equal(f.read(change.name), change.after);
  // Written, but worktrees are made from commits: said, with nothing to press.
  assert.deepEqual(done.checks.map((c) => [c.id, c.files, c.fix]), [["instructions-commit", ["AGENTS.md", "CLAUDE.md"], undefined]]);
});

test("a command is offered only when the project names it, and saving it keeps the folder's other settings", async (t) => {
  const f = setup(t, { "package.json": PKG, "AGENTS.md": "x" }, false);
  await f.store.saveLocalSettingsAsync(f.dir, { workspaceMode: "worktree", scripts: [{ id: "test", name: "Lint", command: "pnpm lint", kind: "custom" }] });
  const checks = await f.check();
  assert.deepEqual(ids(checks), ["test", "build"]);
  const build = checks[1].fix;
  assert.deepEqual(build?.kind === "scripts" && build.scripts.map((s) => s.command), ["npm run build", "npm run typecheck"]);
  const done = await f.fix("test");
  assert.ok(done.ok);
  assert.deepEqual(done.config.scripts.map((s) => [s.id, s.command, s.source]), [["test", "pnpm lint", "local"], ["test-2", "npm run test", "local"]]);
  assert.equal(done.config.workspaceMode, "worktree");
  assert.deepEqual(ids(done.checks), ["build"]);

  const bare = setup(t, { "AGENTS.md": "x", "package.json": JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) }, false);
  assert.deepEqual((await bare.check()).map((c) => [c.id, c.fix]), [["test", undefined], ["build", undefined]]);
});

test("files git leaves behind are offered for copying, unless a pattern already covers them", async (t) => {
  const f = setup(t, { "package.json": PKG, "AGENTS.md": "x", ".env": "A=1", ".env.local": "B=1", ".env.example": "A=", ".gitignore": "AGENTS.md\n.env\n.env.local\n" });
  await f.store.saveLocalSettingsAsync(f.dir, { copyFiles: [".env"] });
  const checks = await f.check();
  assert.deepEqual(checks.map((c) => [c.id, c.files]), [["instructions-copy", ["AGENTS.md"]], ["env", [".env.local"]]]);
  const first = await f.fix("instructions-copy");
  assert.ok(first.ok);
  const both = await f.fix("env");
  assert.ok(both.ok);
  assert.deepEqual(both.config.copyFiles, [".env", "AGENTS.md", ".env.local"]);
  assert.deepEqual(both.checks, []);
  await f.store.saveLocalSettingsAsync(f.dir, { copyFiles: [".env*", "AGENTS.md"] });
  assert.deepEqual(await f.check(), []);
});

test("the folder settings window still has every control it had", () => {
  const source = fs.readFileSync(new URL("../src/components/FolderSettingsModal.tsx", import.meta.url), "utf8");
  for (const control of [
    "Close folder settings", '"Defaults"', "Actions &amp; Worktrees", "{provenanceLabel}", "onChange={handleTogglePin}", "onClick={handleNewTerminal}",
    "onClick={handleCopyPath}", "openInEditors.map", "Default agent or profile", "Default Claude Code account for folder", "Default Codex account for folder",
    "onClick={handleInitGit}", '"Current checkout"', '"New git worktree"', "Default base branch", "Automatically run Setup scripts when creating a new worktree",
    "Wait for Setup to finish before launching the agent", "disabled={!autoSetupWorktrees}", "default agent after creating a worktree", "handleRemoveFolder()",
    "Review &amp; Trust", "removeCopyPattern(pattern)", "None configured yet.", "detectedEnvSuggestions.map", "addCopyPattern(newCopyPattern)", "Add Action",
    "Action name", "Folder action kind", '"Command"', "Preview URL (optional)", "Auto on new worktree", "Wait before agent starts", "Run on worktree archive",
    "commitScriptDraft", '"Update"', "Auto on worktree", "Archive hook", "auto-detected", "runScriptPreview(script)", "`Edit ${script.name}`", "`Delete ${script.name}`",
    "deleteScript(script.id)", "importDetectedScript(d)", "Quick presets:", "Reset overrides", "Save to .feynest.json", "handleExportRepo()", "handleSave()",
  ]) assert.ok(source.includes(control), `missing: ${control}`);
});
