import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

import {
  buildAccountEnv,
  canonicalAccountIdentityKey,
  computeAccountStatus,
  parseClaudeAuthStatusJson,
  resolveEffectiveAccountId,
  systemAccountId,
} from "../shared/accounts.ts";
import { claudeKeychainServiceName } from "../electron/quota-fetcher.ts";
import { parseCodexQuotaFromContent } from "../electron/codex-quota-fetcher.ts";
import {
  codexTomlContainsSecrets,
  copyAllowlistedConfigFromDefault,
  sanitizeClaudeSettingsForCopy,
} from "../electron/accounts/account-provisioner.ts";
import { sanitizeLoginShellSeedEnv } from "../electron/pty-launch.ts";
import { QuotaHub } from "../electron/accounts/quota-hub.ts";
import { AccountRegistry } from "../electron/accounts/account-registry.ts";
import { HarnessProfileStore } from "../electron/harness-profiles.ts";
import { chatLimitScope } from "../electron/manager-chat/chat-engine.ts";
import { parseClaudeSession } from "../electron/usage-collector.ts";
import { accountIdOfSessionFile, agentOfSessionFile } from "../src/toolbar/sessionReaderModel.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("claudeKeychainServiceName leaves system default unsuffixed and hashes isolated configDir with NFC SHA-256[:8]", () => {
  assert.equal(claudeKeychainServiceName(undefined), "Claude Code-credentials");
  assert.equal(claudeKeychainServiceName(""), "Claude Code-credentials");

  const dir = "/Users/openclaw/.feynest/accounts/claude/acct_1234567890";
  const expectedSuffix = createHash("sha256")
    .update(dir.normalize("NFC"), "utf8")
    .digest("hex")
    .slice(0, 8);
  assert.equal(
    claudeKeychainServiceName(dir),
    `Claude Code-credentials-${expectedSuffix}`,
  );
});

test("buildAccountEnv never sets CLAUDE_CONFIG_DIR or CODEX_HOME for system default accounts", () => {
  assert.deepEqual(
    buildAccountEnv({ harness: "claude", isSystemDefault: true, configDir: "/Users/openclaw/.claude" }),
    {},
  );
  assert.deepEqual(
    buildAccountEnv({ harness: "codex", isSystemDefault: true, configDir: "/Users/openclaw/.codex" }),
    {},
  );
  assert.deepEqual(
    buildAccountEnv({ harness: "claude", isSystemDefault: false, configDir: "/tmp/acct_1" }),
    { CLAUDE_CONFIG_DIR: "/tmp/acct_1" },
  );
  assert.deepEqual(
    buildAccountEnv({ harness: "codex", isSystemDefault: false, configDir: "/tmp/acct_2" }),
    { CODEX_HOME: "/tmp/acct_2" },
  );
});

test("resolveEffectiveAccountId enforces per-launch > profile > folder > harness default > system precedence", () => {
  const available = new Set(["system:claude", "acct_def", "acct_folder", "acct_prof", "acct_explicit"]);

  assert.equal(
    resolveEffectiveAccountId({
      harness: "claude",
      explicitAccountId: "acct_explicit",
      profileAccountId: "acct_prof",
      folderAccountId: "acct_folder",
      harnessDefaultAccountId: "acct_def",
      availableAccountIds: available,
    }),
    "acct_explicit",
  );
  assert.equal(
    resolveEffectiveAccountId({
      harness: "claude",
      profileAccountId: "acct_prof",
      folderAccountId: "acct_folder",
      harnessDefaultAccountId: "acct_def",
      availableAccountIds: available,
    }),
    "acct_prof",
  );
  assert.equal(
    resolveEffectiveAccountId({
      harness: "claude",
      folderAccountId: "acct_folder",
      harnessDefaultAccountId: "acct_def",
      availableAccountIds: available,
    }),
    "acct_folder",
  );
  assert.equal(
    resolveEffectiveAccountId({
      harness: "claude",
      harnessDefaultAccountId: "acct_def",
      availableAccountIds: available,
    }),
    "acct_def",
  );
  assert.equal(
    resolveEffectiveAccountId({
      harness: "claude",
      explicitAccountId: "acct_deleted",
      availableAccountIds: new Set(["system:claude"]),
    }),
    systemAccountId("claude"),
  );
});

test("parseClaudeAuthStatusJson parses loggedIn false output with trailing bytes and computeAccountStatus uses 80%/95%", () => {
  const parsed = parseClaudeAuthStatusJson(
    '{\n  "loggedIn": false,\n  "authMethod": "none",\n  "configDirectory": "/tmp/probe"\n}\nB ',
  );
  assert.ok(parsed);
  assert.equal(parsed.loggedIn, false);
  assert.equal(parsed.configDirectory, "/tmp/probe");

  assert.equal(
    computeAccountStatus({
      loggedIn: true,
      authMethod: "claude.ai",
      apiProvider: "firstParty",
      quota: {
        fiveHour: { utilization: 0.79, resetsAt: "2099-01-01T00:00:00Z" },
        sevenDay: { utilization: 0.2, resetsAt: "2099-01-01T00:00:00Z" },
        fetchedAt: Date.now(),
        source: "oauth-api",
      },
    }),
    "connected",
  );
  assert.equal(
    computeAccountStatus({
      loggedIn: true,
      authMethod: "claude.ai",
      apiProvider: "firstParty",
      quota: {
        fiveHour: { utilization: 0.8, resetsAt: "2099-01-01T00:00:00Z" },
        sevenDay: { utilization: 0.2, resetsAt: "2099-01-01T00:00:00Z" },
        fetchedAt: Date.now(),
        source: "oauth-api",
      },
    }),
    "near_limit",
  );
  assert.equal(
    computeAccountStatus({
      loggedIn: true,
      authMethod: "claude.ai",
      apiProvider: "firstParty",
      quota: {
        fiveHour: { utilization: 0.95, resetsAt: "2099-01-01T00:00:00Z" },
        sevenDay: { utilization: 0.2, resetsAt: "2099-01-01T00:00:00Z" },
        fetchedAt: Date.now(),
        source: "oauth-api",
      },
    }),
    "rate_limited",
  );
  assert.equal(
    computeAccountStatus({ loggedIn: true, authMethod: "api_key", apiProvider: "anthropic" }),
    "api_key_mode",
  );
});

test("copyAllowlistedConfigFromDefault copies allowlisted skills/settings without secrets, history, or .claude.json / auth.json", () => {
  const fakeHome = makeTempDir("feynest-acct-home-");
  const targetClaude = makeTempDir("feynest-acct-claude-");
  const targetCodex = makeTempDir("feynest-acct-codex-");

  try {
    // Seed fake ~/.claude with both allowlisted and forbidden files.
    const defaultClaude = path.join(fakeHome, ".claude");
    fs.mkdirSync(path.join(defaultClaude, "skills", "my-skill"), { recursive: true });
    fs.mkdirSync(path.join(defaultClaude, "projects", "-Users-test"), { recursive: true });
    fs.writeFileSync(path.join(defaultClaude, "skills", "my-skill", "SKILL.md"), "# Skill");
    fs.writeFileSync(path.join(defaultClaude, "CLAUDE.md"), "# Global prompt");
    fs.writeFileSync(
      path.join(defaultClaude, "settings.json"),
      JSON.stringify({
        theme: "dark",
        env: { ANTHROPIC_API_KEY: "sk-ant-secret" },
        apiKeyHelper: "/usr/bin/secret-helper",
      }),
    );
    fs.writeFileSync(path.join(defaultClaude, ".claude.json"), '{"oauthAccount":"secret"}');
    fs.writeFileSync(path.join(defaultClaude, ".credentials.json"), '{"accessToken":"secret"}');
    fs.writeFileSync(path.join(defaultClaude, "projects", "-Users-test", "abc.jsonl"), "{}");

    const clRes = copyAllowlistedConfigFromDefault("claude", targetClaude, { homeDir: fakeHome });
    assert.ok(clRes.copied.includes("skills/"));
    assert.ok(clRes.copied.includes("CLAUDE.md"));
    assert.ok(clRes.copied.includes("settings.json (sanitized)"));

    assert.equal(fs.existsSync(path.join(targetClaude, "skills", "my-skill", "SKILL.md")), true);
    assert.equal(fs.existsSync(path.join(targetClaude, ".claude.json")), false);
    assert.equal(fs.existsSync(path.join(targetClaude, ".credentials.json")), false);
    assert.equal(fs.existsSync(path.join(targetClaude, "projects")), false);

    const copiedSettings = JSON.parse(fs.readFileSync(path.join(targetClaude, "settings.json"), "utf8"));
    assert.equal(copiedSettings.theme, "dark");
    assert.equal(copiedSettings.env, undefined);
    assert.equal(copiedSettings.apiKeyHelper, undefined);

    // Also test sanitize helper directly
    assert.equal(sanitizeClaudeSettingsForCopy("not-json"), null);

    // Seed fake ~/.codex with auth.json, sessions, and secret-bearing config.toml
    const defaultCodex = path.join(fakeHome, ".codex");
    fs.mkdirSync(path.join(defaultCodex, "sessions"), { recursive: true });
    fs.writeFileSync(path.join(defaultCodex, "auth.json"), '{"tokens":{"access_token":"secret"}}');
    fs.writeFileSync(path.join(defaultCodex, "sessions", "rollout-1.jsonl"), "{}");
    fs.writeFileSync(path.join(defaultCodex, "config.toml"), 'api_key = "sk-1234567890123"\n');

    const cxRes = copyAllowlistedConfigFromDefault("codex", targetCodex, { homeDir: fakeHome });
    assert.equal(fs.existsSync(path.join(targetCodex, "auth.json")), false);
    assert.equal(fs.existsSync(path.join(targetCodex, "sessions")), false);
    assert.equal(fs.existsSync(path.join(targetCodex, "config.toml")), false);
    assert.ok(cxRes.skipped.some((s) => s.includes("config.toml")));
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(targetClaude, { recursive: true, force: true });
    fs.rmSync(targetCodex, { recursive: true, force: true });
  }
});

test("AccountRegistry handles homeDir migration, duplicate org detection, same-email multi-org, session protection, and logout-before-trash", async () => {
  const feynestDir = makeTempDir("feynest-acct-vault-");
  const fakeHome = makeTempDir("feynest-acct-userhome-");
  const loggedOutDirs: string[] = [];
  const trashedDirs: string[] = [];
  const provisioned: string[] = [];
  const activeCounts = new Map<string, number>();

  let loginCallIdx = 0;
  try {
    const registry = new AccountRegistry({
      feynestDir,
      homeDir: fakeHome,
      getActiveSessionCounts: () => activeCounts,
      provisionHooks: (harness, dir) => provisioned.push(`${harness}:${dir}`),
      moveToTrash: (dir) => {
        trashedDirs.push(dir);
        fs.rmSync(dir, { recursive: true, force: true });
      },
      runLogout: async ({ configDir }) => {
        loggedOutDirs.push(configDir);
        return true;
      },
      runLogin: async ({ configDir }) => {
        loginCallIdx += 1;
        // Call 1: Personal org; Call 2: duplicate Personal org; Call 3: Acme Team org (same email!)
        const isPersonal = loginCallIdx <= 2;
        return {
          ok: true,
          identity: {
            loggedIn: true,
            email: "shreyansh@acme.io",
            orgId: isPersonal ? "org-personal" : "org-team",
            orgName: isPersonal ? "Personal" : "Acme Corp",
            planTier: isPersonal ? "Pro" : "Team",
            authMethod: "claude.ai",
            apiProvider: "firstParty",
            configDirectory: configDir,
            status: "connected",
          },
        };
      },
    });

    // 1. Legacy HarnessProfile.homeDir migration
    const profileStore = new HarnessProfileStore(
      path.join(feynestDir, "harness-profiles.json"),
      {
        isAvailable: () => true,
        encrypt: (s) => `enc:${s}`,
        decrypt: (s) => s.replace(/^enc:/, ""),
      },
      () => "2026-12-13T00:00:00.000Z",
      fakeHome,
    );
    const legacyDir = path.join(fakeHome, ".claude-legacy-work");
    const saved = profileStore.saveProfile({
      harnessId: "claude",
      label: "Legacy Work",
      homeDir: legacyDir,
    });
    assert.equal(saved.homeDir, legacyDir);

    // An API-connected profile with a legacy homeDir must KEEP its homeDir untouched (not converted to a subscription account).
    const apiConn = profileStore.saveConnection({
      kind: "multi",
      name: "OpenRouter",
      baseURL: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-test-1234",
    });
    const apiProfileDir = path.join(fakeHome, ".codex-openrouter");
    const savedApiProfile = profileStore.saveProfile({
      harnessId: "codex",
      label: "Codex OpenRouter",
      connectionId: apiConn.id,
      homeDir: apiProfileDir,
    });

    const notices = profileStore.migrateLegacyHomeDirs((leg) => registry.registerLegacyProfileHome(leg));
    assert.equal(notices.length, 1);
    const migratedProfile = profileStore.getProfile(saved.id)!;
    assert.equal(migratedProfile.homeDir, undefined);
    assert.ok(migratedProfile.accountId?.startsWith("acct_"));
    const preservedApiProfile = profileStore.getProfile(savedApiProfile.id)!;
    assert.equal(preservedApiProfile.homeDir, apiProfileDir);
    assert.equal(preservedApiProfile.accountId, undefined);

    // 2. Add Personal org -> succeeds; duplicate Personal org -> blocked; Acme Team with SAME email -> succeeds!
    const add1 = await registry.addAccountGuided({ harness: "claude", label: "Personal Org" });
    assert.equal(add1.ok, true);
    assert.ok(add1.account);
    assert.ok(provisioned.some((p) => p.startsWith("claude:")));

    const dup = await registry.addAccountGuided({ harness: "claude", label: "Personal Copy" });
    assert.equal(dup.ok, false);
    assert.equal(dup.errorCode, "duplicate_identity");
    assert.equal(dup.duplicateOfLabel, "Personal Org");

    const add2 = await registry.addAccountGuided({ harness: "claude", label: "Acme Team" });
    assert.equal(add2.ok, true);
    assert.ok(add2.account);
    assert.notEqual(
      canonicalAccountIdentityKey({ harness: "claude", orgId: "org-personal", email: "shreyansh@acme.io" }),
      canonicalAccountIdentityKey({ harness: "claude", orgId: "org-team", email: "shreyansh@acme.io" }),
    );

    // 3. Switch default -> new launches bind to new default, old session retains old accountId & distinct limit scope
    const sw = registry.setDefault(add2.account.id, "Test");
    assert.equal(sw.ok, true);
    assert.equal(registry.getDefaultAccountId("claude"), add2.account.id);
    assert.notEqual(
      chatLimitScope("claude", undefined, undefined, add1.account.id),
      chatLimitScope("claude", undefined, undefined, add2.account.id),
    );
    // Same shared subscription profile across two accounts must also have distinct limit scopes!
    assert.notEqual(
      chatLimitScope("claude", "prof_shared", undefined, add1.account.id),
      chatLimitScope("claude", "prof_shared", undefined, add2.account.id),
    );

    // 4. Removal blocked while active sessions are bound to the account
    activeCounts.set(add2.account.id, 1);
    const blocked = await registry.removeAccount(add2.account.id);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.activeSessions, 1);

    // 5. Once sessions finish, removal logs out Keychain first and trashes only inside accountsRootDir
    activeCounts.delete(add2.account.id);
    const removed = await registry.removeAccount(add2.account.id);
    assert.equal(removed.ok, true);
    // 1 logout from duplicate cleanup + 1 logout from removeAccount
    assert.equal(loggedOutDirs.length, 2);
    assert.equal(trashedDirs.length, 1);
    // Default falls back cleanly to system:claude
    assert.equal(registry.getDefaultAccountId("claude"), "system:claude");

    // 6. Removing a migrated legacy folder OUTSIDE the vault unlinks only — never logs out or trashes user dir!
    const legacyAccountId = migratedProfile.accountId!;
    const logoutCountBeforeLegacy = loggedOutDirs.length;
    const trashCountBeforeLegacy = trashedDirs.length;
    const legacyRemoved = await registry.removeAccount(legacyAccountId);
    assert.equal(legacyRemoved.ok, true);
    assert.equal(loggedOutDirs.length, logoutCountBeforeLegacy);
    assert.equal(trashedDirs.length, trashCountBeforeLegacy);
  } finally {
    fs.rmSync(feynestDir, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("QuotaHub caches within TTL, deduplicates concurrent callers, and backs off on 429", async () => {
  let now = 1_000_000;
  let claudeCalls = 0;
  let next429 = false;

  const hub = new QuotaHub({
    ttlMs: 5 * 60_000,
    baseBackoffMs: 5 * 60_000,
    now: () => now,
    fetchClaude: async () => {
      claudeCalls += 1;
      if (next429) return { ok: false, rateLimited: true };
      return {
        ok: true,
        data: {
          fiveHour: { utilization: 0.4, resetsAt: "2099-01-01T00:00:00Z" },
          sevenDay: { utilization: 0.2, resetsAt: "2099-01-01T00:00:00Z" },
          fetchedAt: now,
        },
      };
    },
  });

  const target = { accountId: "system:claude", harness: "claude" as const, isSystemDefault: true };

  // Concurrent callers (Renderer + Notch) share ONE in-flight fetch.
  const [r1, r2] = await Promise.all([hub.getQuota(target), hub.getQuota(target)]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(claudeCalls, 1);

  // Within TTL -> cached, zero new calls.
  now += 60_000;
  const r3 = await hub.getQuota(target);
  assert.equal(r3.ok, true);
  assert.equal(claudeCalls, 1);

  // After TTL expires, trigger a 429 -> enters backoff and preserves stale snapshot.
  now += 6 * 60_000;
  next429 = true;
  const r4 = await hub.getQuota(target);
  assert.equal(r4.ok, true);
  assert.equal(r4.data?.stale, true);
  assert.equal(claudeCalls, 2);

  // Immediate follow-up during backoff -> does NOT hit network again.
  now += 30_000;
  const r5 = await hub.getQuota(target, { force: true });
  assert.equal(r5.data?.stale, true);
  assert.equal(claudeCalls, 2);

  // Live quota reading clears backoff and is NOT reported stale.
  now += 10_000;
  hub.recordLiveQuota(target.accountId, {
    fiveHour: { utilization: 0.55, resetsAt: "2099-01-01T00:00:00Z" },
    sevenDay: { utilization: 0.25, resetsAt: "2099-01-01T00:00:00Z" },
    fetchedAt: now,
    source: "stream",
    stale: false,
    rateLimited: false,
  });
  const r6 = await hub.getQuota(target);
  assert.equal(r6.ok, true);
  assert.equal(r6.data?.stale, false);
  assert.equal(r6.data?.fiveHour.utilization, 0.55);

  // Transient non-429 failure on a brand new account must NOT report rateLimited: true during backoff.
  const otherTarget = { accountId: "acct_aabbccddee", harness: "claude" as const, isSystemDefault: false, configDir: "/tmp/x" };
  const hub2 = new QuotaHub({
    ttlMs: 5 * 60_000,
    baseBackoffMs: 5 * 60_000,
    now: () => now,
    fetchClaude: async () => ({ ok: false, rateLimited: false }),
  });
  const t1 = await hub2.getQuota(otherTarget);
  assert.equal(t1.ok, false);
  assert.equal(t1.rateLimited, false);
  now += 10_000;
  const t2 = await hub2.getQuota(otherTarget);
  assert.equal(t2.ok, false);
  assert.equal(t2.rateLimited, false);
});

test("sanitizeLoginShellSeedEnv strips CLAUDE_CONFIG_DIR and provisioner catches Codex MCP secrets + Claude org pins", () => {
  const cleaned = sanitizeLoginShellSeedEnv(
    {
      PATH: "/usr/bin",
      CLAUDE_CONFIG_DIR: "/Users/openclaw/.feynest/accounts/claude/acct_1122334455",
      CODEX_HOME: "/Users/openclaw/.feynest/accounts/codex/acct_1122334455",
    },
    { platform: "darwin", pathDelimiter: ":" },
  );
  assert.equal(cleaned.CLAUDE_CONFIG_DIR, undefined);
  assert.equal(cleaned.CODEX_HOME, undefined);

  const sanitizedClaude = sanitizeClaudeSettingsForCopy(
    JSON.stringify({
      theme: "dark",
      env: { ANTHROPIC_API_KEY: "sk-ant-123" },
      apiKeyHelper: "/bin/echo",
      forceLoginOrgUUID: "org-1234",
      forceLoginMethod: "claudeai",
    }),
  );
  assert.ok(sanitizedClaude);
  const parsed = JSON.parse(sanitizedClaude) as Record<string, unknown>;
  assert.equal(parsed.theme, "dark");
  assert.equal(parsed.env, undefined);
  assert.equal(parsed.apiKeyHelper, undefined);
  assert.equal(parsed.forceLoginOrgUUID, undefined);
  assert.equal(parsed.forceLoginMethod, undefined);

  assert.equal(codexTomlContainsSecrets(`model = "gpt-5.4"\napproval_policy = "on-request"\n`), false);
  assert.equal(codexTomlContainsSecrets(`[mcp_servers.gh]\nenv = { GITHUB_TOKEN = "ghp_secret123456" }\n`), true);
  assert.equal(codexTomlContainsSecrets(`[mcp_servers.api.http_headers]\n"Authorization" = "Bearer supersecret123"\n`), true);
});

test("parseCodexQuotaFromContent maps window_minutes accurately and resets expired windows to 0%", () => {
  const nowMs = Date.parse("2026-12-13T10:00:00.000Z");
  const pastSec = Math.floor(Date.parse("2026-12-13T09:00:00.000Z") / 1000);
  const futureSec = Math.floor(Date.parse("2026-12-15T10:00:00.000Z") / 1000);

  // Deliberately swap primary (7d) and secondary (5h, expired) to test window_minutes mapping!
  const line = JSON.stringify({
    type: "event_msg",
    payload: {
      type: "token_count",
      rate_limits: {
        primary: { used_percent: 42, window_minutes: 10080, resets_at: futureSec },
        secondary: { used_percent: 88, window_minutes: 300, resets_at: pastSec },
      },
    },
  });

  const quota = parseCodexQuotaFromContent(line, nowMs);
  assert.ok(quota);
  assert.equal(quota.fiveHour.utilization, 0); // expired -> 0%
  assert.equal(quota.sevenDay.utilization, 0.42);
});

test("parseClaudeSession attributes projectPath accurately from isolated account projects directory", () => {
  const root = makeTempDir("feynest-claude-proj-");
  try {
    const file = path.join(root, "acct_7f3a", "projects", "-Users-openclaw-tacit", "sess-1.jsonl");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        timestamp: "2026-12-13T05:00:00Z",
        message: {
          id: "msg_1",
          model: "claude-sonnet-4-6",
          usage: { input_tokens: 100, output_tokens: 50 },
        },
      }) + "\n",
    );
    const res = parseClaudeSession(file, "2026-12-13T00:00:00", "2026-12-14T00:00:00");
    assert.equal(res.projectPath, "/Users/openclaw/tacit");
    assert.equal(res.records.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("sessionReaderModel detects isolated account Claude/Codex session files and infers accountId", () => {
  const isoClaude = "/Users/openclaw/.feynest/accounts/claude/acct_7f3a12bc90/projects/-Users-openclaw-tacit/abc.jsonl";
  const isoCodex = "/Users/openclaw/.feynest/accounts/codex/acct_deadbeef01/sessions/2026/12/13/rollout-1.jsonl";
  const sysClaude = "/Users/openclaw/.claude/projects/-Users-openclaw-tacit/xyz.jsonl";
  const sysCodex = "/Users/openclaw/.codex/archived_sessions/rollout-2.jsonl";

  assert.equal(agentOfSessionFile(isoClaude), "claude");
  assert.equal(accountIdOfSessionFile(isoClaude), "acct_7f3a12bc90");
  assert.equal(agentOfSessionFile(isoCodex), "codex");
  assert.equal(accountIdOfSessionFile(isoCodex), "acct_deadbeef01");
  assert.equal(agentOfSessionFile(sysClaude), "claude");
  assert.equal(accountIdOfSessionFile(sysClaude), "system:claude");
  assert.equal(agentOfSessionFile(sysCodex), "codex");
  assert.equal(accountIdOfSessionFile(sysCodex), "system:codex");
});
