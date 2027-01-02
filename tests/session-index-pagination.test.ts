import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-pages-"));
const originalHome = process.env.HOME;
process.env.HOME = home;
const { listSessionsForProjectsPaged, clearSessionIndexCache } = await import("../electron/session-search-index.ts");
const { MobileHistory } = await import("../electron/mobile-bridge/history.ts");
const project = path.join(home, "project-with-dashes");
fs.mkdirSync(project);
function write(file: string, lines: unknown[]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join("\n"));
}
function codex(id: string, cwd: string) {
  write(path.join(home, ".codex/sessions/2027/01/01", `${id}.jsonl`), [
    { type: "session_meta", payload: { id, cwd } }, { type: "event_msg", payload: { type: "user_message", message: `Prompt ${id}` } },
  ]);
}
function claude(id: string, cwd: string) {
  write(path.join(home, ".claude/projects", cwd.replace(/\//g, "-"), `${id}.jsonl`), [{ type: "user", cwd, message: { role: "user", content: `Prompt ${id}` } }]);
}
test.after(() => {
  clearSessionIndexCache();
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  fs.rmSync(home, { recursive: true, force: true });
});

test("pages count valid project sessions, preserve removed worktrees and resolve symlinks", async () => {
  for (let i = 0; i < 13; i++) codex(`ours-${i}`, project);
  for (let i = 0; i < 17; i++) codex(`other-${i}`, `${project}-other`);
  codex("removed", path.join(project, ".worktrees/gone"));
  claude("claude", project);
  claude("old-worktree", path.join(project, ".worktrees/old"));
  const claudeDir = path.join(home, ".claude/projects", project.replace(/\//g, "-"));
  fs.writeFileSync(path.join(claudeDir, "empty.jsonl"), "");
  fs.writeFileSync(path.join(claudeDir, "corrupt.jsonl"), "not json");
  write(path.join(home, ".codex/sessions/2027/01/01/bad.jsonl"), [{ type: "event_msg", payload: { message: "no cwd" } }]);
  const kimiDir = path.join(home, ".kimi/sessions/known");
  write(path.join(kimiDir, "kimi-1/context.jsonl"), [{ role: "user", content: "A Kimi prompt" }]);
  fs.writeFileSync(path.join(home, ".kimi/kimi.json"), JSON.stringify({ work_dirs: [{ path: project, sessions_dir: kimiDir }] }));
  const alias = path.join(home, "alias");
  fs.symlinkSync(project, alias);
  codex("aliased", alias);
  const ids: string[] = [];
  for (let offset = 0; ; offset += 4) {
    const page = await listSessionsForProjectsPaged([project, project, alias], { offset, limit: 4 });
    assert.equal(page.total, 18);
    assert.equal(page.hasMore, offset + 4 < 18);
    ids.push(...page.entries.map(e => e.sessionId));
    assert.ok(page.entries.every(e => !e.sessionId.startsWith("other")));
    if (!page.hasMore) break;
  }
  assert.equal(ids.length, 18);
  assert.equal(new Set(ids).size, 18);
  assert.ok(ids.includes("kimi-1"));
  const filtered = await listSessionsForProjectsPaged([project], { limit: 100, excludeSessionIds: ["ours-0", "ours-1"] });
  assert.equal(filtered.total, 16, "represented or hidden sessions cannot inflate earlier counts");
  assert.ok(filtered.entries.every(e => e.sessionId !== "ours-0" && e.sessionId !== "ours-1"));
  const exhausted = await listSessionsForProjectsPaged([project], { offset: 18, limit: 4 });
  assert.deepEqual(exhausted, { entries: [], total: 18, hasMore: false });
  assert.deepEqual(await listSessionsForProjectsPaged([], { limit: 4 }), { entries: [], total: 0, hasMore: false });
});

test("relay history resolves only scoped opaque keys and excludes live sessions", async () => {
  let read = "";
  let continued = "";
  const history = new MobileHistory({
    folders: async id => id === "w" ? [{ path: project, folderId: "p:main", folderName: "Project", sessionIds: ["ours-0"] }] : [],
    read: async e => { read = e.sessionId; return { messages: [] } as never; },
    continue: async (_id, e) => { continued = e.sessionId; return { ok: false, refusal: "unsupported" }; },
  });
  const first = await history.list("w", 0, 5);
  assert.equal(first.total, 17);
  assert.equal(first.hasMore, true);
  const all = (await history.list("w", 0, 100)).entries;
  assert.ok(!JSON.stringify(all).includes(home), "wire metadata has no absolute paths");
  assert.ok(all.every(e => e.sessionId !== "ours-0"));
  assert.equal(all.find(e => e.sessionId === "removed")?.canContinue, false);
  assert.equal(await history.open("elsewhere", all[0].sessionKey), null);
  assert.equal(await history.open("w", "/etc/passwd"), null);
  assert.equal(read, "");
  await history.open("w", all[0].sessionKey);
  assert.equal(read, all[0].sessionId);
  await history.continue("w", "/etc/passwd");
  assert.equal(continued, "");
  await history.continue("w", "codex:ours-1");
  assert.equal(continued, "ours-1");
});
