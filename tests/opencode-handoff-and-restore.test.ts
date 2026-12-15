import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  directoriesMatch,
  findBestOpenCodeSession,
  formatOpenCodeSessionRef,
  listOpenCodeSessionsForProjects,
  listRecentOpenCodeSessions,
  loadOpenCodeReplay,
  parseOpenCodeSessionRef,
  resolveOpenCodeSessionFile,
} from "../electron/opencode-session.ts";
import { isSessionFile } from "../electron/manager-chat/session-file.ts";
import { SessionScanner } from "../electron/session-scanner.ts";
import { captureOpenCodeSessionBeforeChat } from "../src/actions/managerChatMode.ts";
import {
  agentOfSessionFile,
  canForkAgent,
  resumeCommand,
  revealPathOfSessionFile,
} from "../src/toolbar/sessionReaderModel.ts";

function setupV2OpenCodeEnv() {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-oc-restore-"));
  const repoDir = path.join(homeDir, "real-repo");
  const symlinkDir = path.join(homeDir, "link-repo");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.symlinkSync(repoDir, symlinkDir);

  const xdgData = path.join(homeDir, ".local", "share");
  const dbPath = path.join(xdgData, "opencode", "opencode.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY,
      directory TEXT NOT NULL,
      title TEXT,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `);

  const now = Date.now();
  // Real non-empty session stored under the realpath directory
  db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)").run(
    "ses_real_conv_001",
    repoDir,
    "Refactor auth",
    now - 60_000,
    now - 5_000,
  );
  const insertMsg = db.prepare(
    "INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  insertMsg.run(
    "m1",
    "ses_real_conv_001",
    "user",
    1,
    now - 60_000,
    now - 60_000,
    JSON.stringify({ text: "Please check login flow" }),
  );
  insertMsg.run(
    "m2",
    "ses_real_conv_001",
    "assistant",
    2,
    now - 55_000,
    now - 50_000,
    JSON.stringify({
      tokens: { input: 1200, output: 300, cache: { read: 500, write: 0 } },
      content: [
        { type: "reasoning", text: "Inspecting auth.ts first." },
        {
          type: "tool",
          id: "call_edit",
          name: "edit",
          state: {
            status: "completed",
            input: { filePath: "/repo/auth.ts" },
            output: "Updated auth.ts",
          },
        },
        { type: "text", text: "Fixed the token refresh path." },
      ],
      finish: "stop",
    }),
  );
  insertMsg.run(
    "m3",
    "ses_real_conv_001",
    "idle",
    3,
    now - 49_000,
    now - 49_000,
    JSON.stringify({ outcome: "succeeded" }),
  );

  // Empty session (0 messages) — should NOT clutter History
  db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)").run(
    "ses_empty_002",
    repoDir,
    "New session - 2026-12-14T10:00:00.000Z",
    now - 2_000,
    now - 2_000,
  );

  db.close();
  return {
    homeDir,
    xdgData,
    repoDir,
    symlinkDir,
    dbPath,
    cleanup: () => fs.rmSync(homeDir, { recursive: true, force: true }),
  };
}

test("OpenCode path matching resolves symlinks and trailing slashes", () => {
  const env = setupV2OpenCodeEnv();
  try {
    assert.equal(directoriesMatch(env.repoDir, env.symlinkDir), true);
    assert.equal(directoriesMatch(env.repoDir, `${env.symlinkDir}/`), true);
    assert.equal(directoriesMatch(env.repoDir, path.join(env.homeDir, "other")), false);

    const found = findBestOpenCodeSession(
      `${env.symlinkDir}/`,
      new Date(Date.now() - 120_000).toISOString(),
      env.homeDir,
      new Set(["ses_empty_002"]),
      env.xdgData,
    );
    assert.equal(found?.sessionId, "ses_real_conv_001");
    assert.equal(
      resolveOpenCodeSessionFile("ses_real_conv_001", env.symlinkDir, env.homeDir, env.xdgData),
      env.dbPath,
    );
  } finally {
    env.cleanup();
  }
});

test("OpenCode session refs validate strictly against opencode.db and reject traversal", () => {
  const env = setupV2OpenCodeEnv();
  const prevXdg = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = env.xdgData;
  try {
    const ref = formatOpenCodeSessionRef(env.dbPath, "ses_real_conv_001");
    assert.deepEqual(parseOpenCodeSessionRef(ref), {
      dbPath: env.dbPath,
      sessionId: "ses_real_conv_001",
    });
    assert.equal(parseOpenCodeSessionRef("/etc/passwd#ses_real_conv_001"), null);
    assert.equal(parseOpenCodeSessionRef(`${env.dbPath}#../evil`), null);

    assert.equal(isSessionFile(ref, env.homeDir), true);
    assert.equal(isSessionFile(`/tmp/other/opencode.db#ses_real_conv_001`, env.homeDir), false);

    assert.equal(agentOfSessionFile(ref), "opencode");
    assert.equal(canForkAgent("opencode"), false);
    assert.equal(canForkAgent("claude"), true);
    assert.equal(resumeCommand("opencode", "ses_real_conv_001"), "opencode -s ses_real_conv_001");
    assert.equal(revealPathOfSessionFile(ref), env.dbPath);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevXdg;
    env.cleanup();
  }
});

test("OpenCode history listing skips empty sessions and SessionScanner loads full replay", async () => {
  const env = setupV2OpenCodeEnv();
  try {
    const listed = listOpenCodeSessionsForProjects([env.symlinkDir], env.homeDir, env.xdgData);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.sessionId, "ses_real_conv_001");
    assert.equal(listed[0]!.projectDir, env.symlinkDir);
    assert.equal(listed[0]!.firstPrompt, "Please check login flow");

    const recent = listRecentOpenCodeSessions(Date.now() - 86_400_000, env.homeDir, env.xdgData);
    assert.equal(recent.length, 1);
    assert.equal(recent[0]!.sessionId, "ses_real_conv_001");

    const replay = loadOpenCodeReplay(env.dbPath, "ses_real_conv_001");
    assert.equal(replay.sessionId, "ses_real_conv_001");
    assert.equal(replay.totalTokens, 2000);
    assert.deepEqual(
      replay.events.map((e) => e.type),
      ["user_prompt", "thinking", "tool_use", "tool_result", "assistant_text", "turn_complete"],
    );
    assert.deepEqual(replay.editIndices, [{ index: 2, filePath: "/repo/auth.ts" }]);

    // SessionScanner delegates OpenCode virtual refs cleanly to loadOpenCodeReplay
    const scanner = new SessionScanner();
    const viaScanner = await scanner.loadReplay(listed[0]!.filePath);
    assert.equal(viaScanner.sessionId, "ses_real_conv_001");
    assert.equal(viaScanner.events.length, replay.events.length);
  } finally {
    env.cleanup();
  }
});

test("captureOpenCodeSessionBeforeChat retries after WAL flush and records discovered session", async () => {
  let calls = 0;
  let waited = 0;
  const recorded: Array<[string, string]> = [];

  // Already has session -> no lookup
  const kept = await captureOpenCodeSessionBeforeChat("t1", "/repo", "2026-12-14T00:00:00Z", "ses_existing", {
    findOpenCode: async () => {
      calls += 1;
      return { sessionId: "ses_other" };
    },
    wait: async () => {
      waited += 1;
    },
    record: (id, sid) => recorded.push([id, sid]),
  });
  assert.equal(kept, "ses_existing");
  assert.equal(calls, 0);

  // Missing session -> first lookup misses while WAL flushes, second succeeds
  const recovered = await captureOpenCodeSessionBeforeChat("t2", "/repo", "2026-12-14T00:00:00Z", null, {
    findOpenCode: async () => {
      calls += 1;
      return calls === 2 ? { sessionId: "ses_recovered" } : null;
    },
    wait: async () => {
      waited += 1;
    },
    record: (id, sid) => recorded.push([id, sid]),
  });
  assert.equal(recovered, "ses_recovered");
  assert.equal(calls, 2);
  assert.equal(waited, 1);
  assert.deepEqual(recorded, [["t2", "ses_recovered"]]);
});

test("listSessionsForProjects and listSessionsForProjectsPaged include OpenCode sessions", async () => {
  const env = setupV2OpenCodeEnv();
  const prevXdg = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = env.xdgData;
  try {
    const { listSessionsForProjects, listSessionsForProjectsPaged } = await import(
      "../electron/session-search-index.ts"
    );
    const all = await listSessionsForProjects([env.symlinkDir]);
    const ocAll = all.filter((e) => e.provider === "opencode");
    assert.equal(ocAll.length, 1);
    assert.equal(ocAll[0]!.sessionId, "ses_real_conv_001");
    assert.equal(ocAll[0]!.firstPrompt, "Please check login flow");

    const paged = await listSessionsForProjectsPaged([env.symlinkDir], { limit: 10, offset: 0 });
    const ocPaged = paged.entries.filter((e) => e.provider === "opencode");
    assert.equal(ocPaged.length, 1);
    assert.equal(ocPaged[0]!.sessionId, "ses_real_conv_001");
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevXdg;
    env.cleanup();
  }
});
