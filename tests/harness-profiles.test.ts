import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

import {
  agentCapabilities,
  findAgentAdapter,
  makeBridgeDescriptor,
  planBridgeLaunch,
} from "../shared/agent-adapters.ts";
import {
  CODEX_CUSTOM_ENV_KEY,
  OPENCODE_CUSTOM_ENV_KEY,
  OPENCODE_CUSTOM_PROVIDER_ID,
  connectionCompatibilitySummary,
  connectionCompatibleWithHarness,
  findConnectionPreset,
  harnessSupportsConnections,
  isAllowedProfileEnvKey,
  maskSecretHint,
  mergeProfileArgs,
  planProfileLaunch,
  resolveConnectionOpenAiBaseURL,
  validateProfileEnv,
  type HarnessProfile,
  type ResolvedModelConnection,
} from "../shared/harness-profiles.ts";
import {
  HarnessProfileStore,
  type SecretCipher,
} from "../electron/harness-profiles.ts";
import { ChatEngine } from "../electron/manager-chat/chat-engine.ts";
import { findSessionFile } from "../electron/manager-chat/session-file.ts";
import { readWorkspaceSnapshot } from "../src/snapshotBridge.ts";

function fakeCipher(available = true): SecretCipher {
  return {
    isAvailable: () => available,
    encrypt: (plaintext) => Buffer.from(`enc:${plaintext}`, "utf8").toString("base64"),
    decrypt: (blob) => {
      const decoded = Buffer.from(blob, "base64").toString("utf8");
      assert.ok(decoded.startsWith("enc:"), "expected encrypted blob");
      return decoded.slice(4);
    },
  };
}

function makeTempFile(name: string): { dir: string; file: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-profiles-"));
  return {
    dir,
    file: path.join(dir, name),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test("Phase 1 × Phase 2 capability manifest declares custom endpoint compatibility per harness", () => {
  assert.equal(agentCapabilities("claude")?.customEndpoint, "anthropic");
  assert.equal(agentCapabilities("codex")?.customEndpoint, "openai-codex");
  assert.equal(agentCapabilities("opencode")?.customEndpoint, "opencode-config");
  assert.equal(agentCapabilities("antigravity")?.customEndpoint, "none");

  assert.equal(connectionCompatibleWithHarness("anthropic", "claude"), true);
  assert.equal(connectionCompatibleWithHarness("openai", "claude"), false);
  assert.equal(connectionCompatibleWithHarness("openai", "codex"), true);
  assert.equal(connectionCompatibleWithHarness("anthropic", "codex"), false);
  assert.equal(connectionCompatibleWithHarness("anthropic", "opencode"), true);
  assert.equal(connectionCompatibleWithHarness("openai", "opencode"), true);
  assert.equal(connectionCompatibleWithHarness("anthropic", "antigravity"), false);
  assert.equal(connectionCompatibleWithHarness("openai", "antigravity"), false);
  assert.equal(connectionCompatibleWithHarness("multi", "claude"), true);
  assert.equal(connectionCompatibleWithHarness("multi", "codex"), true);
  assert.equal(connectionCompatibleWithHarness("multi", "opencode"), true);
  assert.equal(connectionCompatibleWithHarness("multi", "antigravity"), false);
  assert.equal(connectionCompatibilitySummary("multi"), "Claude · Codex · OpenCode");
  assert.equal(connectionCompatibilitySummary("anthropic"), "Claude · OpenCode");
  assert.equal(connectionCompatibilitySummary("openai"), "Codex · OpenCode");
  assert.equal(findConnectionPreset("openrouter-anthropic")?.id, "openrouter");
  assert.equal(findConnectionPreset("ollama-openai")?.id, "ollama");
  assert.equal(
    resolveConnectionOpenAiBaseURL({ baseURL: "https://openrouter.ai/api" }),
    "https://openrouter.ai/api/v1",
  );
  assert.equal(
    resolveConnectionOpenAiBaseURL({
      baseURL: "https://proxy.example/anthropic",
      openaiBaseURL: "https://proxy.example/openai/v1/",
    }),
    "https://proxy.example/openai/v1",
  );
  assert.equal(harnessSupportsConnections("claude"), true);
  assert.equal(harnessSupportsConnections("antigravity"), false);
});

test("Unified multi-protocol OpenRouter connection adapts endpoints automatically for Claude, Codex, and OpenCode", () => {
  const conn: ResolvedModelConnection = {
    id: "conn-or-unified",
    name: "OpenRouter",
    kind: "multi",
    authMode: "bearer",
    wireApi: "responses",
    baseURL: "https://openrouter.ai/api",
    openaiBaseURL: "https://openrouter.ai/api/v1",
    apiKey: "sk-or-v1-unified-secret-4242",
  };
  const baseProfile = {
    connectionId: conn.id,
    defaultModel: "openrouter/free",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  const claudePlan = planProfileLaunch(
    { ...baseProfile, id: "prof-cl", harnessId: "claude", label: "Claude · OR" },
    conn,
    { mode: "chat" },
  );
  assert.equal(claudePlan.env.ANTHROPIC_BASE_URL, "https://openrouter.ai/api");
  assert.equal(claudePlan.env.ANTHROPIC_AUTH_TOKEN, "sk-or-v1-unified-secret-4242");
  assert.equal(claudePlan.env.ANTHROPIC_API_KEY, "");
  assert.equal(claudePlan.env.ANTHROPIC_MODEL, "openrouter/free");

  const codexPlan = planProfileLaunch(
    { ...baseProfile, id: "prof-cx", harnessId: "codex", label: "Codex · OR" },
    conn,
    { mode: "chat" },
  );
  assert.equal(codexPlan.env[CODEX_CUSTOM_ENV_KEY], "sk-or-v1-unified-secret-4242");
  assert.equal(codexPlan.args.join(" ").includes("sk-or-v1-unified-secret-4242"), false);
  assert.ok(codexPlan.args.includes('model_providers.feynest_custom.base_url="https://openrouter.ai/api/v1"'));
  assert.ok(codexPlan.args.includes('model_providers.feynest_custom.wire_api="responses"'));
  assert.ok(codexPlan.args.includes('model="openrouter/free"'));

  const opencodePlan = planProfileLaunch(
    { ...baseProfile, id: "prof-oc", harnessId: "opencode", label: "OpenCode · OR" },
    conn,
    { mode: "chat" },
  );
  const ocConfig = JSON.parse(opencodePlan.env.OPENCODE_CONFIG_CONTENT ?? "{}");
  assert.equal(ocConfig.provider[OPENCODE_CUSTOM_PROVIDER_ID].npm, "@ai-sdk/openai-compatible");
  assert.equal(
    ocConfig.provider[OPENCODE_CUSTOM_PROVIDER_ID].options.baseURL,
    "https://openrouter.ai/api/v1",
  );
});

test("HarnessProfileStore seamlessly upgrades legacy split OpenRouter/Ollama connections on load while preserving encrypted secrets", () => {
  const tmp = makeTempFile("harness-profiles.json");
  try {
    const store = new HarnessProfileStore(tmp.file, fakeCipher(true), () => "2026-12-11T10:00:00.000Z");
    const legacy = store.saveConnection({
      name: "OpenRouter (Claude API)",
      presetId: "openrouter-anthropic",
      kind: "anthropic",
      authMode: "bearer",
      baseURL: "https://openrouter.ai/api",
      apiKey: "sk-or-v1-legacy-preserved-9999",
    });
    assert.equal(legacy.kind, "anthropic");

    // Reloading in a fresh store upgrades it to unified multi-protocol OpenRouter.
    const reloaded = new HarnessProfileStore(tmp.file, fakeCipher(true), () => "2026-12-11T10:01:00.000Z");
    const view = reloaded.snapshot().connections.find((c) => c.id === legacy.id);
    assert.ok(view);
    assert.equal(view.kind, "multi");
    assert.equal(view.presetId, "openrouter");
    assert.equal(view.baseURL, "https://openrouter.ai/api");
    assert.equal(view.openaiBaseURL, "https://openrouter.ai/api/v1");
    assert.equal(view.wireApi, "responses");
    assert.equal(view.hasSecret, true);

    // Same upgraded connection can now be bound to BOTH Claude AND Codex!
    const codexProfile = reloaded.saveProfile({
      harnessId: "codex",
      label: "Codex · OpenRouter Free",
      connectionId: legacy.id,
      defaultModel: "openrouter/free",
    });
    const codexLaunch = reloaded.resolveLaunch(codexProfile.id, {
      expectedHarnessId: "codex",
      mode: "chat",
    });
    assert.ok(codexLaunch);
    assert.equal(codexLaunch.plan.env[CODEX_CUSTOM_ENV_KEY], "sk-or-v1-legacy-preserved-9999");
    assert.ok(
      codexLaunch.plan.args.includes(
        'model_providers.feynest_custom.base_url="https://openrouter.ai/api/v1"',
      ),
    );
  } finally {
    tmp.cleanup();
  }
});

test("Claude + OpenRouter (bearer) injects ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, empty ANTHROPIC_API_KEY, and model without argv secrets", () => {
  const profile: HarnessProfile = {
    id: "prof-claude-or",
    harnessId: "claude",
    label: "Claude · OpenRouter",
    connectionId: "conn-or",
    defaultModel: "anthropic/claude-sonnet-4",
    homeDir: "/Users/me/.claude-work",
    env: { CLAUDE_CODE_USE_BEDROCK: "0", CUSTOM_TAG: "work" },
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const conn: ResolvedModelConnection = {
    id: "conn-or",
    name: "OpenRouter",
    kind: "anthropic",
    authMode: "bearer",
    baseURL: "https://openrouter.ai/api",
    apiKey: "sk-or-v1-supersecret9999",
  };

  const plan = planProfileLaunch(profile, conn, { mode: "chat" });
  assert.deepEqual(plan.args, []);
  assert.equal(plan.env.ANTHROPIC_BASE_URL, "https://openrouter.ai/api");
  assert.equal(plan.env.ANTHROPIC_AUTH_TOKEN, "sk-or-v1-supersecret9999");
  assert.equal(plan.env.ANTHROPIC_API_KEY, "");
  assert.equal(plan.env.ANTHROPIC_MODEL, "anthropic/claude-sonnet-4");
  assert.equal(plan.env.CLAUDE_CONFIG_DIR, "/Users/me/.claude-work");
  assert.equal(plan.env.CUSTOM_TAG, "work");
  assert.equal(plan.initialModel, "anthropic/claude-sonnet-4");
});

test("Claude + Anthropic API (api-key) sets ANTHROPIC_API_KEY and clears inherited ANTHROPIC_AUTH_TOKEN", () => {
  const profile: HarnessProfile = {
    id: "prof-claude-api",
    harnessId: "claude",
    label: "Claude · API",
    connectionId: "conn-ant",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const conn: ResolvedModelConnection = {
    id: "conn-ant",
    name: "Anthropic",
    kind: "anthropic",
    authMode: "api-key",
    baseURL: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-4-20250514",
    apiKey: "sk-ant-key123456",
  };

  const plan = planProfileLaunch(profile, conn, { mode: "terminal" });
  assert.equal(plan.env.ANTHROPIC_API_KEY, "sk-ant-key123456");
  assert.equal(plan.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal("ANTHROPIC_AUTH_TOKEN" in plan.env, true);
  assert.equal(plan.env.ANTHROPIC_MODEL, "claude-sonnet-4-20250514");
});

test("Codex + OpenAI/Ollama keeps API key strictly in env (never in argv) and prepends -c overrides before subcommands", () => {
  const profile: HarnessProfile = {
    id: "prof-codex-ollama",
    harnessId: "codex",
    label: "Codex · Ollama",
    connectionId: "conn-ollama",
    defaultModel: "qwen3-coder",
    homeDir: "/Users/me/.codex-local",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const conn: ResolvedModelConnection = {
    id: "conn-ollama",
    name: "Ollama Local",
    kind: "openai",
    authMode: "none",
    wireApi: "chat",
    baseURL: "http://localhost:11434/v1",
    apiKey: "",
  };

  const plan = planProfileLaunch(profile, conn, { mode: "terminal" });
  assert.equal(plan.placement, "prepend");
  assert.equal(plan.env.CODEX_HOME, "/Users/me/.codex-local");
  assert.equal(plan.env[CODEX_CUSTOM_ENV_KEY], "ollama");
  assert.ok(plan.args.includes('model_provider="feynest_custom"'));
  assert.ok(plan.args.includes('model_providers.feynest_custom.base_url="http://localhost:11434/v1"'));
  assert.ok(plan.args.includes(`model_providers.feynest_custom.env_key="${CODEX_CUSTOM_ENV_KEY}"`));
  assert.ok(plan.args.includes('model_providers.feynest_custom.wire_api="chat"'));
  assert.ok(plan.args.includes("model_providers.feynest_custom.requires_openai_auth=false"));
  assert.ok(plan.args.includes('model="qwen3-coder"'));

  const merged = mergeProfileArgs(["resume", "thread-42"], plan);
  assert.equal(merged.at(-2), "resume");
  assert.equal(merged.at(-1), "thread-42");

  // With a real secret: must NEVER appear anywhere in argv.
  const secretPlan = planProfileLaunch(
    profile,
    { ...conn, authMode: "bearer", apiKey: "sk-secret-must-not-leak-in-argv" },
    { mode: "chat" },
  );
  assert.equal(secretPlan.env[CODEX_CUSTOM_ENV_KEY], "sk-secret-must-not-leak-in-argv");
  assert.equal(secretPlan.args.join(" ").includes("sk-secret-must-not-leak-in-argv"), false);
});

test("OpenCode profile merges provider.feynest_custom into OPENCODE_CONFIG_CONTENT and composes cleanly with Phase 1 MCP bridge", () => {
  const profile: HarnessProfile = {
    id: "prof-oc-or",
    harnessId: "opencode",
    label: "OpenCode · OpenRouter",
    connectionId: "conn-or-openai",
    defaultModel: "deepseek/deepseek-r1",
    customModels: ["qwen/qwen3-coder"],
    homeDir: "/Users/me/.config/opencode-alt",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const conn: ResolvedModelConnection = {
    id: "conn-or-openai",
    name: "OpenRouter",
    kind: "openai",
    authMode: "bearer",
    baseURL: "https://openrouter.ai/api/v1",
    apiKey: "sk-or-opencode-secret-7777",
  };

  const profilePlan = planProfileLaunch(profile, conn, {
    mode: "chat",
    inheritedEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ theme: "dark" }) },
  });
  assert.equal(profilePlan.env.OPENCODE_CONFIG_DIR, "/Users/me/.config/opencode-alt");
  assert.equal(profilePlan.env[OPENCODE_CUSTOM_ENV_KEY], "sk-or-opencode-secret-7777");
  // Secret referenced via {env:...}, never written in plaintext inside OPENCODE_CONFIG_CONTENT.
  assert.equal(
    profilePlan.env.OPENCODE_CONFIG_CONTENT?.includes("sk-or-opencode-secret-7777"),
    false,
  );

  // Now feed profile env into Phase 1 opencode bridge adapter (exact main.ts order).
  const adapter = findAgentAdapter("opencode")!;
  const bridge = makeBridgeDescriptor({
    execPath: "/Applications/Feynest.app/Contents/MacOS/Feynest",
    serverPath: "/Applications/Feynest.app/Contents/Resources/feynest-bridge/feynest-bridge.js",
    terminalId: "term-oc-1",
    portFile: "/Users/me/.feynest/port",
  });
  const bridgePlan = planBridgeLaunch(adapter, bridge, {
    terminalId: "term-oc-1",
    tempFile: (n) => `/tmp/${n}`,
    version: "2.1.4",
    inheritedEnv: { ...profilePlan.env },
  });

  const combined = JSON.parse(bridgePlan.env.OPENCODE_CONFIG_CONTENT);
  assert.equal(combined.theme, "dark");
  assert.equal(combined.provider[OPENCODE_CUSTOM_PROVIDER_ID].npm, "@ai-sdk/openai-compatible");
  assert.equal(
    combined.provider[OPENCODE_CUSTOM_PROVIDER_ID].options.baseURL,
    "https://openrouter.ai/api/v1",
  );
  assert.equal(
    combined.provider[OPENCODE_CUSTOM_PROVIDER_ID].options.apiKey,
    `{env:${OPENCODE_CUSTOM_ENV_KEY}}`,
  );
  assert.ok(combined.mcp.feynest, "Phase 1 MCP bridge must coexist with Phase 2 custom provider");
});

test("validateProfileEnv blocks dangerous / reserved environment variable names", () => {
  for (const blocked of [
    "PATH",
    "LD_PRELOAD",
    "DYLD_INSERT_LIBRARIES",
    "ELECTRON_RUN_AS_NODE",
    "FEYNEST_TERMINAL_TOKEN",
    "NODE_OPTIONS",
  ]) {
    assert.equal(isAllowedProfileEnvKey(blocked), false, `${blocked} should be blocked`);
    assert.throws(() => validateProfileEnv({ [blocked]: "bad" }), /reserved or invalid/);
  }
  assert.deepEqual(
    validateProfileEnv({ CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "us-east-1" }),
    { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "us-east-1" },
  );
});

test("HarnessProfileStore encrypts secrets at rest (0600), hides plaintext from snapshot, and supports rotation/clear/reload", () => {
  const tmp = makeTempFile("harness-profiles.json");
  try {
    const store = new HarnessProfileStore(tmp.file, fakeCipher(true), () => "2026-12-08T10:00:00.000Z", "/Users/tester");

    const conn = store.saveConnection({
      name: "OpenRouter",
      presetId: "openrouter-anthropic",
      kind: "anthropic",
      authMode: "bearer",
      baseURL: "https://openrouter.ai/api/",
      defaultModel: "anthropic/claude-sonnet-4",
      apiKey: "sk-or-v1-abcd1234efgh",
    });

    assert.equal(conn.baseURL, "https://openrouter.ai/api");
    assert.equal(conn.hasSecret, true);
    assert.equal(conn.secretHint, maskSecretHint("sk-or-v1-abcd1234efgh"));
    assert.equal("apiKey" in conn, false);
    assert.equal("encryptedApiKey" in conn, false);

    // File on disk is 0600 and never contains plaintext API key.
    const rawDisk = fs.readFileSync(tmp.file, "utf8");
    assert.equal(rawDisk.includes("sk-or-v1-abcd1234efgh"), false);
    const mode = fs.statSync(tmp.file).mode & 0o777;
    assert.equal(mode, 0o600);

    // Editing without apiKey preserves the existing secret.
    const updated = store.saveConnection({
      id: conn.id,
      name: "OpenRouter Prod",
      kind: "anthropic",
      authMode: "bearer",
      baseURL: "https://openrouter.ai/api",
    });
    assert.equal(updated.hasSecret, true);
    assert.equal(updated.name, "OpenRouter Prod");

    // Create profile with ~/ homeDir expansion.
    const profile = store.saveProfile({
      harnessId: "claude",
      label: "Claude · OpenRouter",
      connectionId: conn.id,
      homeDir: "~/.claude-openrouter",
    });
    assert.equal(profile.homeDir, path.join("/Users/tester", ".claude-openrouter"));

    // Reload from disk in a fresh store instance and resolve launch.
    const reloaded = new HarnessProfileStore(tmp.file, fakeCipher(true), () => "2026-12-08T10:01:00.000Z", "/Users/tester");
    const resolved = reloaded.resolveLaunch(profile.id, { expectedHarnessId: "claude", mode: "chat" });
    assert.ok(resolved);
    assert.equal(resolved.plan.env.ANTHROPIC_AUTH_TOKEN, "sk-or-v1-abcd1234efgh");
    assert.equal(resolved.plan.env.ANTHROPIC_BASE_URL, "https://openrouter.ai/api");
    assert.equal(resolved.plan.env.CLAUDE_CONFIG_DIR, path.join("/Users/tester", ".claude-openrouter"));

    // Harness mismatch throws loudly.
    assert.throws(
      () => reloaded.resolveLaunch(profile.id, { expectedHarnessId: "codex", mode: "terminal" }),
      /configured for claude, not codex/,
    );

    // Clearing secret with "" removes stored ciphertext.
    const cleared = reloaded.saveConnection({
      id: conn.id,
      name: "OpenRouter Prod",
      kind: "anthropic",
      authMode: "bearer",
      baseURL: "https://openrouter.ai/api",
      apiKey: "",
    });
    assert.equal(cleared.hasSecret, false);
    assert.equal(cleared.secretHint, undefined);

    // Deleting connection detaches referencing profile cleanly.
    assert.equal(reloaded.deleteConnection(conn.id), true);
    assert.equal(reloaded.getProfile(profile.id)?.connectionId, null);
  } finally {
    tmp.cleanup();
  }
});

test("HarnessProfileStore refuses to save API keys when safeStorage is unavailable, while still allowing keyless Ollama", () => {
  const tmp = makeTempFile("harness-profiles.json");
  try {
    const store = new HarnessProfileStore(tmp.file, fakeCipher(false));
    assert.throws(
      () =>
        store.saveConnection({
          name: "OpenAI",
          kind: "openai",
          authMode: "api-key",
          baseURL: "https://api.openai.com/v1",
          apiKey: "sk-plaintext-refused",
        }),
      /safeStorage/,
    );
    const local = store.saveConnection({
      name: "Ollama Local",
      kind: "openai",
      authMode: "none",
      wireApi: "chat",
      baseURL: "http://localhost:11434/v1",
      defaultModel: "qwen3-coder",
    });
    assert.equal(local.hasSecret, false);
  } finally {
    tmp.cleanup();
  }
});

test("ChatEngine passes profileId to prepare and applies initialModel on driver start", async () => {
  const stdinChunks: string[] = [];
  const fakeChild = () => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    const stdin = new PassThrough();
    stdin.on("data", (chunk) => stdinChunks.push(chunk.toString("utf8")));
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    child.stdin = stdin as unknown as ChildProcessWithoutNullStreams["stdin"];
    child.stdout = stdout as unknown as ChildProcessWithoutNullStreams["stdout"];
    child.stderr = stderr as unknown as ChildProcessWithoutNullStreams["stderr"];
    child.kill = () => {
      child.emit("exit", 0, null);
      return true;
    };
    return child;
  };

  let preparedProfileId: string | undefined;
  const engine = new ChatEngine({
    spawn: () => fakeChild(),
    prepare: async (req) => {
      preparedProfileId = req.profileId;
      return {
        command: "claude",
        bridgeArgs: [],
        env: { ANTHROPIC_MODEL: "anthropic/claude-sonnet-4" },
        initialModel: "anthropic/claude-sonnet-4",
      };
    },
    onEvent: () => {},
  });

  await engine.start({
    terminalId: "term-prof-1",
    agent: "claude",
    cwd: os.tmpdir(),
    sessionId: null,
    profileId: "prof-claude-or",
  });

  assert.equal(preparedProfileId, "prof-claude-or");
  const joined = stdinChunks.join("");
  assert.ok(
    joined.includes('"subtype":"set_model"') && joined.includes('"model":"anthropic/claude-sonnet-4"'),
    `expected set_model control request in Claude stdin, got: ${joined}`,
  );
  engine.stop("term-prof-1");
});

test("snapshotBridge persists TerminalData.profileId across save and reload", () => {
  const restored = readWorkspaceSnapshot({
    version: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    projects: [
      {
        id: "proj-1",
        name: "demo",
        path: "/tmp/demo",
        worktrees: [
          {
            id: "wt-1",
            name: "main",
            path: "/tmp/demo",
            isPrimary: true,
            terminals: [
              {
                id: "term-1",
                title: "Claude · OpenRouter",
                type: "claude",
                profileId: "prof-claude-or",
                minimized: false,
                focused: false,
                x: 100,
                y: 120,
                width: 640,
                height: 480,
                tags: [],
              },
            ],
          },
        ],
      },
    ],
    drawings: [],
    browserCards: [],
  });
  assert.ok(restored && !("skipRestore" in restored));
  const terminal = restored.legacy.projects[0]?.worktrees[0]?.terminals[0];
  assert.equal(terminal?.profileId, "prof-claude-or");
});

test("findSessionFile locates sessions inside isolated CLAUDE_CONFIG_DIR and CODEX_HOME profile directories", () => {
  const tmp = makeTempFile("root");
  try {
    const claudeCfg = path.join(tmp.dir, "claude-work");
    const claudeProj = path.join(claudeCfg, "projects", "demo");
    fs.mkdirSync(claudeProj, { recursive: true });
    const claudeSession = path.join(claudeProj, "abcd1234-5678.jsonl");
    fs.writeFileSync(claudeSession, "{}\n", "utf8");

    const codexHome = path.join(tmp.dir, "codex-work");
    const codexDay = path.join(codexHome, "sessions", "2026", "12", "08");
    fs.mkdirSync(codexDay, { recursive: true });
    const codexSession = path.join(codexDay, "rollout-2026-12-08-thread9999.jsonl");
    fs.writeFileSync(codexSession, "{}\n", "utf8");

    assert.equal(findSessionFile("claude", "abcd1234-5678", "/nonexistent", claudeCfg), claudeSession);
    assert.equal(findSessionFile("codex", "thread9999", "/nonexistent", codexHome), codexSession);
    assert.equal(findSessionFile("claude", "abcd1234-5678", "/nonexistent"), null);
  } finally {
    tmp.cleanup();
  }
});
