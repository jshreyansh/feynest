import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AUTO_COMPACT_DEFAULT, autoCompactSetting, planAutoCompact } from "../shared/auto-compact";
import { autoCompactLaunch } from "../electron/auto-compact-launch";

test("Claude gets its own auto-compact window, Codex its own limit as a global option", () => {
  assert.deepEqual(planAutoCompact("claude", 250_000, { env: {} }), { applied: true, args: [], env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "250000" } });
  assert.deepEqual(planAutoCompact("codex", 200_000, { env: {} }), { applied: true, args: ["-c", "model_auto_compact_token_limit=200000"], env: {} });
});

test("Off and other agents launch as they were", () => {
  assert.deepEqual(planAutoCompact("claude", null, { env: {} }), { applied: false, why: "off" });
  assert.deepEqual(planAutoCompact("opencode", 250_000, { env: {} }), { applied: false, why: "unsupported" });
  assert.deepEqual(planAutoCompact(undefined, 250_000, { env: {} }), { applied: false, why: "unsupported" });
});

test("a limit the person set, or auto-compact they turned off, is theirs", () => {
  for (const env of [{ CLAUDE_CODE_AUTO_COMPACT_WINDOW: "500k" }, { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "50" }, { DISABLE_AUTO_COMPACT: "1" }, { DISABLE_COMPACT: "1" }]) {
    assert.deepEqual(planAutoCompact("claude", 250_000, { env }), { applied: false, why: "yours" }, JSON.stringify(env));
  }
  assert.equal(planAutoCompact("claude", 250_000, { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "" } }).applied, true);
  const settings = (text: string) => planAutoCompact("claude", 250_000, { env: {}, claudeSettings: [text] });
  assert.equal(settings('{"autoCompactWindow": 400000}').applied, false);
  assert.equal(settings('{"modelSettings": {"opus": {"autoCompactWindow": "300k"}}}').applied, false);
  assert.equal(settings('{"autoCompactEnabled": false}').applied, false);
  assert.equal(settings('{"env":{"CLAUDE_CODE_AUTO_COMPACT_WINDOW":"400k"}}').applied, false);
  assert.equal(settings('{"env":{"DISABLE_AUTO_COMPACT":"1"}}').applied, false);
  assert.equal(planAutoCompact("claude", 250_000, { env: {}, args: ["--autocompact", "500k"] }).applied, false);
  assert.equal(planAutoCompact("claude", 250_000, { env: {}, args: ["--settings", "/custom/settings.json"] }).applied, false);
  assert.equal(planAutoCompact("codex", 250_000, { env: {}, args: ["-c", "model_auto_compact_token_limit=120000", "resume", "id"] }).applied, false);
  // Claude's own cache key and an enabled flag aren't a choice the person made.
  assert.equal(settings('{"autoCompactWindowsCache": null, "autoCompactEnabled": true}').applied, true);
  const codex = (text: string) => planAutoCompact("codex", 250_000, { env: {}, codexConfigs: [text] });
  assert.equal(codex("model = \"gpt\"\nmodel_auto_compact_token_limit = 900000\n").applied, false);
  assert.equal(codex("[profiles.long]\n  model_auto_compact_token_limit = 100000\n").applied, false);
  assert.equal(codex("# model_auto_compact_token_limit = 1\nmodel = \"gpt\"\n").applied, true);
});

test("only the offered sizes, or off, are accepted as the setting", () => {
  assert.equal(autoCompactSetting(250_000), 250_000);
  assert.equal(autoCompactSetting(null), null);
  for (const bad of [0, 1, 99_999, 250_001, "250000", undefined, Number.NaN, {}]) assert.equal(autoCompactSetting(bad), undefined, String(bad));
  assert.equal(AUTO_COMPACT_DEFAULT, 250_000);
});

test("at launch it reads the person's Claude and Codex settings files", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-auto-compact-"));
  try {
    const claudeDir = path.join(dir, "claude"), codexHome = path.join(dir, "codex"), cwd = path.join(dir, "repo");
    fs.mkdirSync(claudeDir);
    fs.mkdirSync(codexHome);
    fs.mkdirSync(path.join(cwd, ".claude"), { recursive: true });
    fs.mkdirSync(path.join(cwd, ".codex"), { recursive: true });
    const env = { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexHome };
    assert.equal((await autoCompactLaunch("claude", 250_000, cwd, env)).applied, true);
    assert.equal((await autoCompactLaunch("codex", 250_000, cwd, env)).applied, true);

    fs.writeFileSync(path.join(cwd, ".claude", "settings.local.json"), '{"autoCompactWindow": 600000}');
    assert.deepEqual(await autoCompactLaunch("claude", 250_000, cwd, env), { applied: false, why: "yours" });
    fs.rmSync(path.join(cwd, ".claude", "settings.local.json"));
    fs.writeFileSync(path.join(claudeDir, ".claude.json"), '{"autoCompactEnabled": false}');
    assert.deepEqual(await autoCompactLaunch("claude", 250_000, cwd, env), { applied: false, why: "yours" });

    fs.writeFileSync(path.join(cwd, ".codex", "config.toml"), "model_auto_compact_token_limit = 120000\n");
    assert.deepEqual(await autoCompactLaunch("codex", 250_000, cwd, env), { applied: false, why: "yours" });
    const nested = path.join(cwd, "src", "nested");
    fs.mkdirSync(nested, { recursive: true });
    assert.deepEqual(await autoCompactLaunch("codex", 250_000, nested, env), { applied: false, why: "yours" });
    assert.deepEqual(await autoCompactLaunch("claude", 250_000, nested, env), { applied: false, why: "yours" });
    fs.rmSync(path.join(cwd, ".codex", "config.toml"));
    fs.writeFileSync(path.join(codexHome, "config.toml"), "model_auto_compact_token_limit = 120000\n");
    assert.deepEqual(await autoCompactLaunch("codex", 250_000, cwd, env), { applied: false, why: "yours" });
    // An inspection failure skips only optional tuning, with a path-specific diagnostic.
    fs.rmSync(path.join(codexHome, "config.toml"));
    fs.mkdirSync(path.join(codexHome, "config.toml"));
    const skipped = await autoCompactLaunch("codex", 250_000, cwd, env);
    assert.equal(skipped.applied, false);
    assert.equal(!skipped.applied && skipped.why, "config-unavailable");
    assert.ok(!skipped.applied && "reason" in skipped && skipped.reason.includes(path.join(codexHome, "config.toml")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("malformed Claude settings skip optional tuning with the file named, then recover", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-compact-invalid-"));
  const file = path.join(dir, ".claude", "settings.local.json");
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const env = { CLAUDE_CONFIG_DIR: path.join(dir, "config") };
    for (const text of ["", "{", '{"permissions": {},}', "null", "[]"]) {
      fs.writeFileSync(file, text);
      const result = await autoCompactLaunch("claude", 250_000, dir, env);
      assert.equal(result.applied, false);
      assert.equal(!result.applied && result.why, "config-unavailable");
      assert.ok(!result.applied && "reason" in result && result.reason.includes(file));
    }
    fs.writeFileSync(file, '{}');
    assert.equal((await autoCompactLaunch("claude", 250_000, dir, env)).applied, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
