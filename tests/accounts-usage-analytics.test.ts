import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildAccountUsageReport,
  computeTimeToLimitForecast,
  pickBestAccountForHarness,
  type AccountView,
} from "../shared/accounts.ts";
import {
  collectHandoffTargets,
  pickDefaultHandoffTarget,
} from "../shared/chat-handoff.ts";
import { LaunchLedger } from "../electron/accounts/launch-ledger.ts";
import { AccountRegistry } from "../electron/accounts/account-registry.ts";
import { createRequire } from "node:module";
import {
  aggregateRichAgentActivityFromSources,
  collectAccountAnalytics,
  collectOpenCodeUsageRecords,
  dedupeUsageRecords,
  parseClaudeSession,
  setAccountAttributionResolver,
  type UsageRecord,
} from "../electron/usage-collector.ts";
import { computePeakParallel } from "../shared/workdesk-activity.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("T-105 Phase 2 & 3: LaunchLedger, Multi-Account Analytics, Reports & Failover", () => {
  it("LaunchLedger persists launches, binds sessionId, and matches Codex rollout suffixes", () => {
    const dir = makeTempDir("feynest-ledger-");
    try {
      const ledger = new LaunchLedger({ feynestDir: dir, now: () => "2026-12-13T10:00:00.000Z" });
      ledger.recordLaunch({
        terminalId: "term-1",
        harness: "claude",
        connectionId: "conn_openrouter",
        profileId: "prof_or",
        cwd: "/tmp/repo-a",
      });
      ledger.attachSessionId("term-1", "11111111-2222-3333-4444-555555555555");

      // Reload from disk to verify persistence
      const reloaded = new LaunchLedger({ feynestDir: dir });
      const direct = reloaded.lookupBySessionId("11111111-2222-3333-4444-555555555555");
      assert.equal(direct?.connectionId, "conn_openrouter");
      assert.equal(direct?.profileId, "prof_or");

      // Rollout filename suffix lookup
      const rollout = reloaded.lookupBySessionId(
        "rollout-2026-12-13T10-00-00-11111111-2222-3333-4444-555555555555",
      );
      assert.equal(rollout?.connectionId, "conn_openrouter");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("dedupeUsageRecords prevents cross-folder double counting on (harness, msgId)", () => {
    const records: UsageRecord[] = [
      {
        ts: "2026-12-13T10:00:00",
        msgId: "msg_abc",
        harness: "claude",
        model: "claude-sonnet-4-6",
        input: 1000,
        output: 500,
        cacheRead: 0,
        cacheCreate5m: 0,
        cacheCreate1h: 0,
        projectPath: "/Users/alice/app",
        sourceFile: "/Users/alice/.claude/projects/a/s1.jsonl",
      },
      {
        ts: "2026-12-13T10:00:00",
        msgId: "msg_abc",
        harness: "claude",
        model: "claude-sonnet-4-6",
        input: 1000,
        output: 500,
        cacheRead: 0,
        cacheCreate5m: 0,
        cacheCreate1h: 0,
        projectPath: "/Users/alice/app",
        sourceFile: "/Users/alice/.feynest/accounts/claude/acct_1/projects/a/s1.jsonl",
      },
      {
        ts: "2026-12-13T10:05:00",
        msgId: "msg_abc",
        harness: "codex",
        model: "gpt-5.4",
        input: 800,
        output: 200,
        cacheRead: 0,
        cacheCreate5m: 0,
        cacheCreate1h: 0,
        projectPath: "/Users/alice/app",
      },
    ];
    const deduped = dedupeUsageRecords(records);
    assert.equal(deduped.length, 2);
    assert.equal(deduped.filter((r) => r.harness === "claude").length, 1);
    assert.equal(deduped.filter((r) => r.harness === "codex").length, 1);
  });

  it("collectAccountAnalytics separates subscription API-equivalent vs real API spend and filters in memory", async () => {
    try {
      setAccountAttributionResolver(({ sessionId }) => {
        if (sessionId === "sess-or") {
          return {
            accountId: "connection:openrouter",
            label: "OpenRouter",
            harness: "claude",
            kind: "api_connection",
          };
        }
        return {
          accountId: "acct_work01",
          label: "Work",
          harness: "claude",
          kind: "subscription",
          email: "alice@acme.com",
          orgName: "Acme Corp",
          planTier: "Max",
        };
      });

      const records: UsageRecord[] = [
        {
          ts: "2026-12-13T08:00:00",
          msgId: "m1",
          harness: "claude",
          sessionId: "sess-work",
          model: "claude-sonnet-4-6",
          input: 1_000_000,
          output: 100_000,
          cacheRead: 0,
          cacheCreate5m: 0,
          cacheCreate1h: 0,
          projectPath: "/Users/alice/client-a",
        },
        {
          ts: "2026-12-13T09:00:00",
          msgId: "m2",
          harness: "claude",
          sessionId: "sess-or",
          model: "claude-sonnet-4-6",
          input: 500_000,
          output: 50_000,
          cacheRead: 0,
          cacheCreate5m: 0,
          cacheCreate1h: 0,
          projectPath: "/Users/alice/client-b",
        },
      ];

      const full = await collectAccountAnalytics({
        startDate: "2026-12-13",
        endDate: "2026-12-13",
        recordsOverride: records,
      });
      assert.equal(full.accounts.length, 2);
      assert.ok(full.subscriptionApiEquivalentUsd > 4);
      assert.ok(full.apiRealSpendUsd > 2);
      assert.equal(full.accountProjects.length, 2);
      assert.equal(full.accountModels.length, 2);

      // Filter to single project (billing filter)
      const filtered = await collectAccountAnalytics({
        startDate: "2026-12-13",
        endDate: "2026-12-13",
        projectPath: "/Users/alice/client-a",
        recordsOverride: records,
      });
      assert.equal(filtered.accounts.length, 1);
      assert.equal(filtered.accounts[0].accountId, "acct_work01");
      assert.equal(filtered.apiRealSpendUsd, 0);

      // Redacted export (default ON) scrubs email, org name, and local path
      const redactedMd = buildAccountUsageReport(full, { format: "markdown" });
      assert.equal(redactedMd.ok, true);
      assert.ok(!redactedMd.content.includes("alice@acme.com"));
      assert.ok(!redactedMd.content.includes("Acme Corp"));
      assert.ok(!redactedMd.content.includes("/Users/alice/client-a"));
      assert.ok(redactedMd.content.includes("<workspace>/client-a"));
      assert.ok(redactedMd.content.includes("Org #1"));

      // CSV & JSON exports succeed and respect redact=false when requested
      const csv = buildAccountUsageReport(full, { format: "csv", redact: true });
      assert.ok(csv.content.includes("account_x_project"));
      assert.ok(csv.content.includes("api_spend_usd"));
      assert.ok(csv.content.includes("api_equivalent_usd"));
      assert.ok(!csv.content.includes("/Users/alice/"));

      const unredactedJson = buildAccountUsageReport(full, { format: "json", redact: false });
      const parsed = JSON.parse(unredactedJson.content);
      assert.equal(parsed.redacted, false);
      assert.equal(parsed.accounts.find((a: { accountId: string }) => a.accountId === "acct_work01").email, "alice@acme.com");
    } finally {
      setAccountAttributionResolver(null);
    }
  });

  it("computeTimeToLimitForecast warns when 5h pace will exhaust before reset", () => {
    const nowMs = Date.parse("2026-12-13T12:00:00.000Z");
    // 5h window started at 11:00, resets at 16:00 (1h elapsed, 4h remaining); 60% used -> 60%/hr -> 40m to limit!
    const forecast = computeTimeToLimitForecast({
      accountId: "acct_work",
      harness: "claude",
      label: "Work",
      usedPercent: 60,
      resetsAt: "2026-12-13T16:00:00.000Z",
      windowHours: 5,
      nowMs,
    });
    assert.equal(forecast.usedPercent, 60);
    assert.equal(forecast.remainingPercent, 40);
    assert.equal(forecast.burnPctPerHour, 60);
    assert.equal(forecast.estimatedMinutesToLimit, 40);
    assert.equal(forecast.willExhaustBeforeReset, true);
  });

  it("AccountRegistry supports per-folder defaults (including worktree inheritance), precedence #3, and deduped threshold events", async () => {
    const feynestDir = makeTempDir("feynest-reg-");
    const homeDir = makeTempDir("feynest-home-");
    const workDir = path.join(feynestDir, "accounts", "claude", "acct_work99");
    fs.mkdirSync(workDir, { recursive: true });
    try {
      const reg = new AccountRegistry({
        feynestDir,
        homeDir,
        now: () => "2026-12-13T10:00:00.000Z",
      });
      const acctId = reg.registerLegacyProfileHome({
        harness: "claude",
        configDir: workDir,
        profileId: "p1",
        profileLabel: "Work",
      });

      const bindRes = reg.setFolderDefault("/tmp/client-repo", "claude", acctId);
      assert.equal(bindRes.ok, true);
      assert.equal(reg.getFolderDefaultAccountId("/tmp/client-repo", "claude"), acctId);
      // Nested worktree inherits parent repo default
      assert.equal(
        reg.getFolderDefaultAccountId("/tmp/client-repo/.worktrees/feat-1", "claude"),
        acctId,
      );

      // Precedence: folder default wins over global default (system:claude), loses to explicit
      const resolvedFolder = reg.resolveLaunchAccount({
        harness: "claude",
        cwd: "/tmp/client-repo/.worktrees/feat-1",
      });
      assert.equal(resolvedFolder.accountId, acctId);

      const resolvedExplicit = reg.resolveLaunchAccount({
        harness: "claude",
        explicitAccountId: "system:claude",
        cwd: "/tmp/client-repo",
      });
      assert.equal(resolvedExplicit.accountId, "system:claude");

      // Threshold events deduplicate within cooldown and list newest first
      reg.recordQuotaThresholdEvent({
        type: "quota.warning",
        accountId: acctId,
        detail: "Crossed 80%",
      });
      reg.recordQuotaThresholdEvent({
        type: "quota.warning",
        accountId: acctId,
        detail: "Duplicate warning within cooldown",
      });
      const events = reg.listEvents({ types: ["quota.warning"] });
      assert.equal(events.length, 1);
      assert.equal(events[0].detail, "Crossed 80%");
    } finally {
      fs.rmSync(feynestDir, { recursive: true, force: true });
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  });

  it("429 failover recommends healthiest alternate sign-in on same harness first", () => {
    const accounts: AccountView[] = [
      {
        id: "system:claude",
        harness: "claude",
        label: "Work",
        isSystemDefault: true,
        isDefault: true,
        sourceLabel: "~/.claude",
        status: "rate_limited",
        quota: {
          fiveHour: { utilization: 1.0, resetsAt: "2026-12-13T16:00:00Z" },
          sevenDay: { utilization: 0.5, resetsAt: "2026-12-20T00:00:00Z" },
          fetchedAt: Date.now(),
          source: "oauth-api",
          rateLimited: true,
        },
        activeSessions: 1,
      },
      {
        id: "acct_personal",
        harness: "claude",
        label: "Personal",
        isSystemDefault: false,
        isDefault: false,
        sourceLabel: "~/.feynest/accounts/claude/acct_personal",
        status: "connected",
        quota: {
          fiveHour: { utilization: 0.12, resetsAt: "2026-12-13T17:00:00Z" },
          sevenDay: { utilization: 0.1, resetsAt: "2026-12-20T00:00:00Z" },
          fetchedAt: Date.now(),
          source: "oauth-api",
        },
        activeSessions: 0,
      },
    ];

    const best = pickBestAccountForHarness(accounts, "claude", "system:claude");
    assert.equal(best?.id, "acct_personal");

    const targets = collectHandoffTargets({
      profiles: [],
      connections: [],
      customAgents: [],
      accounts,
      current: { type: "claude", accountId: "system:claude" },
    });
    const picked = pickDefaultHandoffTarget(targets, "limit");
    assert.equal(picked?.kind, "account");
    assert.equal(picked?.accountId, "acct_personal");
  });

  it("429 failover ranks weekly-exhausted accounts behind healthy ones", () => {
    const accounts: AccountView[] = [
      {
        id: "acct_weekly_full",
        harness: "claude",
        label: "Weekly Full",
        isSystemDefault: true,
        isDefault: true,
        sourceLabel: "~/.claude",
        status: "near_limit",
        quota: {
          fiveHour: { utilization: 0.1, resetsAt: "2026-12-13T16:00:00Z" },
          sevenDay: { utilization: 0.99, resetsAt: "2026-12-20T00:00:00Z" },
          fetchedAt: Date.now(),
          source: "oauth-api",
        },
        activeSessions: 0,
      },
      {
        id: "acct_healthy",
        harness: "claude",
        label: "Healthy",
        isSystemDefault: false,
        isDefault: false,
        sourceLabel: "~/.feynest/accounts/claude/acct_healthy",
        status: "connected",
        quota: {
          fiveHour: { utilization: 0.25, resetsAt: "2026-12-13T17:00:00Z" },
          sevenDay: { utilization: 0.3, resetsAt: "2026-12-20T00:00:00Z" },
          fetchedAt: Date.now(),
          source: "oauth-api",
        },
        activeSessions: 0,
      },
    ];
    const targets = collectHandoffTargets({
      profiles: [],
      connections: [],
      customAgents: [],
      accounts,
      current: { type: "claude", accountId: "other" },
    });
    assert.equal(targets[0]?.accountId, "acct_healthy");
  });

  it("terminal connection-profile launches attach sessionId and attribute to connection:<id> (not subscription)", async () => {
    const dir = makeTempDir("feynest-term-ledger-");
    try {
      const ledger = new LaunchLedger({ feynestDir: dir, now: () => "2026-12-13T10:00:00.000Z" });
      ledger.recordLaunch({
        terminalId: "term-api-1",
        harness: "claude",
        connectionId: "conn_openrouter",
        profileId: "prof_or",
      });
      // Simulate telemetryService.onSessionLinked / SessionStart hook attaching sessionId for a terminal agent
      ledger.attachSessionId("term-api-1", "sess-term-or-99");

      setAccountAttributionResolver(({ sessionId }) => {
        const hit = ledger.lookupBySessionId(sessionId);
        if (hit?.connectionId) {
          return {
            accountId: `connection:${hit.connectionId}`,
            label: "OpenRouter",
            harness: hit.harness,
            kind: "api_connection",
          };
        }
        return { accountId: "unattributed", label: "Unattributed", harness: "claude", kind: "unattributed" };
      });

      const records: UsageRecord[] = [
        {
          ts: "2026-12-13T10:15:00",
          msgId: "m-or-1",
          harness: "claude",
          sessionId: "sess-term-or-99",
          sourceFile: "/Users/alice/.claude/projects/-tmp-app/sess-term-or-99.jsonl",
          model: "claude-sonnet-4-5",
          input: 1000,
          output: 500,
          cacheRead: 0,
          cacheCreate5m: 0,
          cacheCreate1h: 0,
          projectPath: "/tmp/app",
        },
        {
          ts: "2026-12-13T10:20:00",
          msgId: "m-unattr-1",
          harness: "claude",
          sessionId: "sess-outside",
          sourceFile: "/tmp/unknown/sess-outside.jsonl",
          model: "claude-sonnet-4-5",
          input: 1000,
          output: 500,
          cacheRead: 0,
          cacheCreate5m: 0,
          cacheCreate1h: 0,
          projectPath: "/tmp/app",
        },
      ];

      const summary = await collectAccountAnalytics({
        startDate: "2026-12-13",
        endDate: "2026-12-13",
        recordsOverride: records,
      });

      assert.ok(summary.apiRealSpendUsd > 0, "terminal API-connection session should attribute to apiRealSpendUsd");
      assert.equal(summary.subscriptionApiEquivalentUsd, 0, "unattributed + API sessions must not inflate subscription bucket");
      assert.ok((summary.unattributedApiEquivalentUsd ?? 0) > 0, "unattributed usage should sit in its own bucket");
      assert.equal(summary.accounts.find((a) => a.accountId === "connection:conn_openrouter")?.kind, "api_connection");
    } finally {
      setAccountAttributionResolver(null);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("collectOpenCodeUsageRecords reads per-message timestamps, parses JSON model, honors free cost=0, and dedupes v1/v2", () => {
    const dir = makeTempDir("feynest-oc-db-");
    const dbPath = path.join(dir, "opencode.db");
    const req = createRequire(import.meta.url);
    const { DatabaseSync } = req("node:sqlite") as {
      DatabaseSync: new (p: string) => { exec: (sql: string) => void; close: () => void };
    };
    try {
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, model TEXT, time_created INTEGER, time_updated INTEGER);
        CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
        CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, model TEXT, time_created INTEGER, time_updated INTEGER);
        CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
      `);
      const day1Ms = Date.parse("2026-12-11T12:00:00Z");
      const day2Ms = Date.parse("2026-12-13T12:00:00Z");
      const msg1Data = JSON.stringify({
        model: { id: "big-pickle", providerID: "opencode" },
        tokens: { input: 2000, output: 500, reasoning: 100, cache: { read: 1000, write: 0 } },
        cost: 0,
        time: { created: day1Ms, completed: day1Ms + 1000 },
      });
      const msg2Data = JSON.stringify({
        model: { id: "claude-sonnet-4-5", providerID: "anthropic" },
        tokens: { input: 3000, output: 1000, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0.042,
        time: { created: day2Ms, completed: day2Ms + 1000 },
      });
      const v1DupData = JSON.stringify({
        role: "assistant",
        modelID: "big-pickle",
        providerID: "opencode",
        tokens: { input: 2000, output: 500, reasoning: 100, cache: { read: 1000, write: 0 } },
        cost: 0,
        time: { created: day1Ms, completed: day1Ms + 1000 },
      });
      db.exec(`
        INSERT INTO session_v2 VALUES ('ses-1', '/tmp/proj', '{"id":"big-pickle","providerID":"opencode"}', ${day1Ms}, ${day2Ms});
        INSERT INTO session VALUES ('ses-1', '/tmp/proj', '{"id":"big-pickle","providerID":"opencode"}', ${day1Ms}, ${day2Ms});
        INSERT INTO session_message VALUES ('msg-1', 'ses-1', 'assistant', 1, ${day1Ms}, ${day1Ms + 1000}, '${msg1Data.replace(/'/g, "''")}');
        INSERT INTO session_message VALUES ('msg-2', 'ses-1', 'assistant', 2, ${day2Ms}, ${day2Ms + 1000}, '${msg2Data.replace(/'/g, "''")}');
        INSERT INTO message VALUES ('msg-1', 'ses-1', ${day1Ms}, ${day1Ms + 1000}, '${v1DupData.replace(/'/g, "''")}');
      `);
      db.close();

      // Day 1 window must see ONLY msg-1 (not msg-2), deduped against v1 message table, with cost=0
      const day1 = collectOpenCodeUsageRecords("2026-12-11T00:00:00", "2026-12-12T00:00:00", dbPath);
      assert.equal(day1.length, 1);
      assert.equal(day1[0].model, "opencode:big-pickle");
      assert.equal(day1[0].explicitCost, 0);
      assert.equal(day1[0].input, 2000);
      assert.equal(day1[0].output, 600);
      assert.equal(day1[0].projectPath, "/tmp/proj");

      // Day 2 window must see ONLY msg-2 with parsed provider/model and explicit cost 0.042
      const day2 = collectOpenCodeUsageRecords("2026-12-13T00:00:00", "2026-12-14T00:00:00", dbPath);
      assert.equal(day2.length, 1);
      assert.equal(day2[0].model, "opencode:anthropic/claude-sonnet-4-5");
      assert.equal(day2[0].explicitCost, 0.042);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aggregateRichAgentActivityFromSources deduplicates overlapping/cloned/forked session files without phantom parallel agents", async () => {
    const dir = makeTempDir("feynest-dedup-");
    try {
      const f1 = path.join(dir, "projects", "-tmp-repo", "s1.jsonl");
      const f2 = path.join(dir, "projects", "-tmp-repo", "s2-fork.jsonl");
      fs.mkdirSync(path.dirname(f1), { recursive: true });
      const nowIso = new Date().toISOString();
      const line1 = JSON.stringify({
        timestamp: nowIso,
        message: {
          id: "msg_shared_1",
          model: "claude-sonnet-4-5",
          usage: { input_tokens: 1000, output_tokens: 200 },
        },
      });
      const line2 = JSON.stringify({
        timestamp: new Date(Date.now() + 60_000).toISOString(),
        message: {
          id: "msg_fork_only_2",
          model: "claude-sonnet-4-5",
          usage: { input_tokens: 500, output_tokens: 100 },
        },
      });
      fs.writeFileSync(f1, `${line1}\n`, "utf8");
      // Fork contains BOTH msg_shared_1 (duplicate) and msg_fork_only_2 (new)
      fs.writeFileSync(f2, `${line1}\n${line2}\n`, "utf8");

      const today = new Date();
      const startLocal = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      const endLocal = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
      const fmt = (ms: number) => new Date(ms).toISOString().replace("Z", "").split(".")[0];
      const startDateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

      const { result } = await aggregateRichAgentActivityFromSources({
        fileSources: [{ files: [f1, f2], parser: parseClaudeSession }],
        utcStart: fmt(startLocal.getTime()),
        utcEnd: fmt(endLocal.getTime()),
        startDateStr,
      });

      const bucket = result[startDateStr];
      assert.ok(bucket, "expected activity bucket for today");
      // Total tokens must be (1000+200) + (500+100) = 1800, NOT 3000
      assert.equal(bucket.tokens, 1800);
      assert.equal(bucket.turns, 2);
      // Peak parallel must be 1 (msg_shared_1 was deduplicated, not counted as 2 concurrent spans)
      assert.equal(computePeakParallel(bucket.spans), 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("buildAccountUsageReport scrubs /home and Windows paths, email labels, and CSV formula injection", () => {
    const reportCsv = buildAccountUsageReport(
      {
        startDate: "2026-12-13",
        endDate: "2026-12-13",
        filterAccountId: null,
        filterProjectPath: null,
        totalSessions: 1,
        totalCalls: 1,
        totalTokens: 1000,
        subscriptionApiEquivalentUsd: 1,
        apiRealSpendUsd: 0,
        unattributedApiEquivalentUsd: 0.25,
        accounts: [
          {
            accountId: "a1",
            label: "alice@example.com",
            harness: "claude",
            kind: "subscription",
            email: "alice@example.com",
            sessions: 1,
            calls: 1,
            input: 500,
            output: 500,
            cacheRead: 0,
            cacheCreate5m: 0,
            cacheCreate1h: 0,
            totalTokens: 1000,
            cost: 1,
          },
        ],
        accountProjects: [
          {
            accountId: "a1",
            accountLabel: "=SUM(A1:A2)",
            harness: "claude",
            kind: "subscription",
            projectPath: "/home/alice/secret-repo",
            projectName: "secret-repo",
            calls: 1,
            totalTokens: 1000,
            cost: 1,
          },
        ],
        accountModels: [],
        forecasts: [
          {
            accountId: "a1",
            harness: "claude",
            label: "alice@example.com",
            usedPercent: 40,
            remainingPercent: 60,
            burnPctPerHour: 20,
            estimatedMinutesToLimit: 180,
            resetsAt: "2026-12-13T16:00:00Z",
            resetsInMinutes: 240,
            willExhaustBeforeReset: true,
          },
        ],
        throttleEvents: [
          {
            ts: "2026-12-13T10:00:00Z",
            type: "quota.warning",
            accountId: "a1",
            accountLabel: "alice@example.com",
            harness: "claude",
            detail: "Checked /home/alice/proj and C:\\Users\\alice\\work for alice@example.com",
          },
        ],
        dailyByAccount: [],
      },
      { format: "csv", redact: true },
    );
    assert.ok(reportCsv.content.includes("'=SUM(A1:A2)"), "CSV formula values must be neutralized");

    const reportJson = buildAccountUsageReport(
      {
        startDate: "2026-12-13",
        endDate: "2026-12-13",
        filterAccountId: null,
        filterProjectPath: null,
        totalSessions: 1,
        totalCalls: 1,
        totalTokens: 1000,
        subscriptionApiEquivalentUsd: 1,
        apiRealSpendUsd: 0,
        unattributedApiEquivalentUsd: 0.25,
        accounts: [
          {
            accountId: "a1",
            label: "alice@example.com",
            harness: "claude",
            kind: "subscription",
            email: "alice@example.com",
            sessions: 1,
            calls: 1,
            input: 500,
            output: 500,
            cacheRead: 0,
            cacheCreate5m: 0,
            cacheCreate1h: 0,
            totalTokens: 1000,
            cost: 1,
          },
        ],
        accountProjects: [],
        accountModels: [],
        forecasts: [
          {
            accountId: "a1",
            harness: "claude",
            label: "alice@example.com",
            usedPercent: 40,
            remainingPercent: 60,
            burnPctPerHour: 20,
            estimatedMinutesToLimit: 180,
            resetsAt: "2026-12-13T16:00:00Z",
            resetsInMinutes: 240,
            willExhaustBeforeReset: true,
          },
        ],
        throttleEvents: [
          {
            ts: "2026-12-13T10:00:00Z",
            type: "quota.warning",
            accountId: "a1",
            accountLabel: "alice@example.com",
            harness: "claude",
            detail: "Checked /home/alice/proj and C:\\Users\\alice\\work for alice@example.com",
          },
        ],
        dailyByAccount: [],
      },
      { format: "json", redact: true },
    );
    assert.ok(!reportJson.content.includes("alice@example.com"), "email in labels/forecasts/events must be redacted");
    assert.ok(!reportJson.content.includes("/home/alice"), "/home paths must be redacted");
    assert.ok(!reportJson.content.includes("C:\\\\Users\\\\alice"), "Windows paths must be redacted");
  });
});
