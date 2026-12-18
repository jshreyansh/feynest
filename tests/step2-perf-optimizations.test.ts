import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TranscriptKeeper } from "../electron/transcript-keeper.ts";
import { StatePersistence } from "../electron/state-persistence.ts";
import { SnapshotHistory } from "../electron/snapshot-history.ts";
import { BuiltinMemoryEngine, type EngineProcess } from "../electron/memory-search/client.ts";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `feynest-step2-${prefix}-`));
}

/* ---------- TranscriptKeeper incremental append & coalescing ---------- */

test("TranscriptKeeper skips unchanged files, incrementally appends deltas, and falls back on truncation", async () => {
  const srcDir = tempDir("tk-src");
  const recordDir = tempDir("tk-rec");
  const sessionFile = path.join(srcDir, "sess-1.jsonl");
  const targetFile = path.join(recordDir, "transcripts/claude/sess-1.jsonl");

  fs.writeFileSync(sessionFile, '{"type":"user","text":"first secret password: alpha"}\n');

  const keeper = new TranscriptKeeper(recordDir);
  // Duplicate entries in the same batch coalesce to one copy.
  await keeper.keep([
    { provider: "claude", sessionId: "sess-1", sessionFile },
    { provider: "claude", sessionId: "sess-1", sessionFile },
  ]);
  const initialLines = fs.readFileSync(targetFile, "utf-8").trim().split("\n");
  assert.equal(initialLines.length, 1);
  assert.ok(initialLines[0].includes("[masked:password]"));
  const stat1 = fs.statSync(targetFile);

  // Unchanged file: skipped with 0 bytes written (same inode and mtime).
  await new Promise((r) => setTimeout(r, 20));
  await new TranscriptKeeper(recordDir).keep([{ provider: "claude", sessionId: "sess-1", sessionFile }]);
  const stat2 = fs.statSync(targetFile);
  assert.equal(stat2.ino, stat1.ino);
  assert.equal(stat2.mtimeMs, stat1.mtimeMs);

  // Append a complete line + partial line without trailing newline: only complete line appended.
  fs.appendFileSync(sessionFile, '{"type":"assistant","text":"OTP is 991122"}\n{"type":"partial"');
  await new TranscriptKeeper(recordDir).keep([{ provider: "claude", sessionId: "sess-1", sessionFile }]);
  const afterPartial = fs.readFileSync(targetFile, "utf-8").trim().split("\n");
  assert.equal(afterPartial.length, 2);
  assert.ok(afterPartial[1].includes("[masked:otp]"));
  assert.equal(fs.statSync(targetFile).ino, stat1.ino, "incremental append updates file in place");

  // Finish the partial line: now appended cleanly on newline boundary.
  fs.appendFileSync(sessionFile, ',"ok":true}\n');
  await new TranscriptKeeper(recordDir).keep([{ provider: "claude", sessionId: "sess-1", sessionFile }]);
  const afterFinish = fs.readFileSync(targetFile, "utf-8").trim().split("\n");
  assert.equal(afterFinish.length, 3);
  assert.equal(JSON.parse(afterFinish[2]).ok, true);

  // Truncation: safely falls back to full atomic rewrite.
  fs.writeFileSync(sessionFile, '{"type":"user","text":"fresh"}\n');
  await new TranscriptKeeper(recordDir).keep([{ provider: "claude", sessionId: "sess-1", sessionFile }]);
  const afterTruncate = fs.readFileSync(targetFile, "utf-8").trim().split("\n");
  assert.equal(afterTruncate.length, 1);
  assert.equal(JSON.parse(afterTruncate[0]).text, "fresh");
});

/* ---------- StatePersistence compact async writes & in-memory indexes ---------- */

test("StatePersistence saveAsync writes compact JSON, preserves guards, and keeps indexes warm", async () => {
  const dir = tempDir("state");
  const persistence = new StatePersistence(dir);
  assert.equal(persistence.open(), null);
  persistence.opened();

  const doc = {
    version: 3,
    workspace: {
      activeCanvasId: "c1",
      canvases: [
        {
          id: "c1",
          name: "Main",
          scene: {
            projects: [
              {
                id: "p1",
                name: "repo",
                path: "/tmp/repo",
                worktrees: [{ id: "w1", path: "/tmp/repo", terminals: [{ id: "t-1" }] }],
              },
            ],
          },
        },
      ],
    },
  };

  await persistence.saveAsync(doc);
  const raw = fs.readFileSync(path.join(dir, "state.json"), "utf-8");
  assert.ok(!raw.includes("\n  "), "state.json is written compactly without 2-space indent");
  assert.deepEqual(persistence.workdeskFolders(), ["/tmp/repo"]);
  assert.deepEqual(persistence.workdeskIds(), ["c1"]);
  assert.deepEqual([...persistence.knownTerminalIds()], ["t-1"]);

  // Saving empty workdesk backs up previous state into state.before-empty.json.
  await persistence.saveAsync({ version: 3, workspace: { activeCanvasId: "c1", canvases: [{ id: "c1", scene: { projects: [] } }] } });
  assert.ok(fs.existsSync(path.join(dir, "state.before-empty.json")));
});

/* ---------- SnapshotHistory index.json fast listing ---------- */

test("SnapshotHistory maintains index.json for fast list() and auto-rebuilds when missing", async () => {
  const dir = tempDir("snaps");
  const history = new SnapshotHistory(dir);

  await history.appendAsync({ savedAt: 1000, terminalCount: 3, projectCount: 1, label: "first", body: { v: 1 } });
  await history.appendAsync({ savedAt: 2000, terminalCount: 5, projectCount: 2, label: "second", body: { v: 2 } });

  const indexPath = path.join(dir, "index.json");
  assert.ok(fs.existsSync(indexPath), "index.json created");
  const list1 = history.list();
  assert.deepEqual(
    list1.map((m) => [m.id, m.terminalCount, m.label]),
    [["2000", 5, "second"], ["1000", 3, "first"]],
  );

  // Removing index.json transparently rebuilds from entry-*.json on next list().
  fs.rmSync(indexPath);
  const list2 = history.list();
  assert.deepEqual(list2, list1);
  assert.ok(fs.existsSync(indexPath), "index.json rebuilt automatically");
  assert.deepEqual(history.read("2000"), { v: 2 });
});

/* ---------- BuiltinMemoryEngine idle worker shutdown ---------- */

test("BuiltinMemoryEngine shuts down idle utility process and transparently respawns on next query", async () => {
  let forks = 0;
  let kills = 0;
  const fork = (): EngineProcess => {
    forks += 1;
    let onMsg: ((msg: unknown) => void) | null = null;
    return {
      postMessage(value: unknown) {
        const { id } = value as { id: number };
        setImmediate(() => {
          onMsg?.({
            id,
            result: {
              hits: [],
              sessions: {},
              abstained: true,
              coverage: { notes: "ok", sessions: "ok" },
            },
          });
        });
      },
      on(event, cb) {
        if (event === "message") onMsg = cb;
      },
      kill() {
        kills += 1;
      },
    };
  };

  const engine = new BuiltinMemoryEngine(fork, () => {}, 5000, 40);
  await engine.searchDetailed("hello", { notes: [] });
  assert.equal(forks, 1);
  assert.equal(kills, 0);

  // Wait past the 40ms idle timeout: child process is reaped automatically.
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(kills, 1, "idle utility process should be stopped");

  // Subsequent search transparently respawns a fresh worker.
  await engine.searchDetailed("again", { notes: [] });
  assert.equal(forks, 2, "worker should respawn transparently on next query");
  engine.dispose();
});
