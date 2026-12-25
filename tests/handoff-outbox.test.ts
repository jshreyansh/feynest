import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git, gitText, sha256, snapshot, collectOutbox, importOutbox, inspectOutboxes, HandoffRefusal, DEFAULT_POLICY, type OutboxManifest } from "../electron/cloud-sessions/handoff-snapshot";

function write(repo: string, name: string, bytes: string | Buffer) { const p = path.join(repo, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, bytes); }
function fixture(t: any) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-outbox-")); const repo = path.join(dir, "repo"); fs.mkdirSync(repo); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(repo, ["init", "-q", "-b", "main"]); git(repo, ["config", "user.name", "Fixture"]); git(repo, ["config", "user.email", "fixture@invalid"]);
  write(repo, "code.txt", "base\n"); write(repo, ".gitignore", "/artifacts/\n/.feynest/\n"); git(repo, ["add", "."]); git(repo, ["commit", "-qm", "base"]);
  write(repo, ".feynest/outbox/demo/index.html", "<h1>Demo</h1>"); write(repo, ".feynest/outbox/demo/data/info.txt", "details");
  const result = snapshot({ repo, handoffId: "outbox-test", outboxSlug: "demo", capsule: { schema: "feynest/handoff-capsule/v1", handoffId: "outbox-test", sourceTerminalId: "t1", provider: "codex", goal: "Review artifact", summary: "Ready", createdAt: 1000 } });
  const manifest = JSON.parse(git(repo, ["show", `${result.commit}:.feynest/outbox/demo/manifest.feynest.json`]).toString()) as OutboxManifest;
  return { repo, dir, commit: result.commit, manifest };
}
function amend(repo: string, commit: string, edits: Record<string, { bytes: string | Buffer; mode?: string }>): string {
  const index = path.join(path.dirname(repo), "attack-index"); fs.rmSync(index, { force: true }); const env = { GIT_INDEX_FILE: index };
  git(repo, ["read-tree", commit], undefined, env);
  for (const [p, item] of Object.entries(edits)) { const oid = git(repo, ["hash-object", "-w", "--stdin"], item.bytes).toString().trim(); git(repo, ["update-index", "--add", "--cacheinfo", item.mode ?? "100644", oid, p], undefined, env); }
  const tree = git(repo, ["write-tree"], undefined, env).toString().trim(); return git(repo, ["commit-tree", tree, "-p", commit], "Attack fixture\n").toString().trim();
}
const manifestPath = ".feynest/outbox/demo/manifest.feynest.json";
function reject(fn: () => unknown, code = "outbox_invalid") { assert.throws(fn, (e) => e instanceof HandoffRefusal && e.blocker.code === code); }

test("ignored outbox goes through the pinned git commit and never writes a manifest into the checkout", (t) => {
  const f = fixture(t); assert.equal(fs.existsSync(path.join(f.repo, manifestPath)), false);
  const before = git(f.repo, ["status", "--porcelain", "-z"]).toString("base64"); const candidate = inspectOutboxes(f.repo, f.commit)[0]; assert.equal(candidate.fileCount, 2); assert.equal(candidate.existsLocally, false);
  const imported = importOutbox(f.repo, f.commit, "demo"); assert.equal(imported.manifestSha256, candidate.manifestSha256); assert.equal(fs.readFileSync(path.join(imported.artifactDir, "index.html"), "utf8"), "<h1>Demo</h1>");
  assert.equal(git(f.repo, ["status", "--porcelain", "-z"]).toString("base64"), before); assert.equal(fs.existsSync(path.join(f.repo, ".feynest/outbox/demo/index.html")), true);
});

for (const badPath of ["../escape", "/absolute", "dir\\escape", "C:/escape", ".git/config", "nested/.GIT/config", "a//b", "./index.html", "bad\0file"]) test(`manifest path rejected: ${JSON.stringify(badPath)}`, (t) => {
  const f = fixture(t); f.manifest.files[0].path = badPath; const oid = amend(f.repo, f.commit, { [manifestPath]: { bytes: JSON.stringify(f.manifest) } }); reject(() => importOutbox(f.repo, oid, "demo")); assert.equal(fs.existsSync(path.join(f.repo, "artifacts/demo")), false);
});

test("duplicate manifest entries and case collisions are rejected", (t) => {
  const f = fixture(t); f.manifest.files.push(f.manifest.files[0]); let oid = amend(f.repo, f.commit, { [manifestPath]: { bytes: JSON.stringify(f.manifest) } }); reject(() => importOutbox(f.repo, oid, "demo"));
  f.manifest.files[f.manifest.files.length - 1] = { ...f.manifest.files[0], path: f.manifest.files[0].path.toUpperCase() }; oid = amend(f.repo, f.commit, { [manifestPath]: { bytes: JSON.stringify(f.manifest) } }); reject(() => importOutbox(f.repo, oid, "demo"));
});

test("blob tampering, altered checksums, missing files and unmanifested extras refuse import", (t) => {
  const f = fixture(t);
  for (const edits of [{ ".feynest/outbox/demo/index.html": { bytes: "tampered" } }, { ".feynest/outbox/demo/extra.txt": { bytes: "extra" } }]) { const oid = amend(f.repo, f.commit, edits); reject(() => importOutbox(f.repo, oid, "demo")); }
  f.manifest.files[0].sha256 = "a".repeat(64); let oid = amend(f.repo, f.commit, { [manifestPath]: { bytes: JSON.stringify(f.manifest) } }); reject(() => importOutbox(f.repo, oid, "demo"));
  f.manifest.files[0].path = "missing.txt"; oid = amend(f.repo, f.commit, { [manifestPath]: { bytes: JSON.stringify(f.manifest) } }); reject(() => importOutbox(f.repo, oid, "demo"));
});

test("manifest and payload symlinks are rejected from the commit without following them", (t) => {
  const f = fixture(t);
  for (const p of [manifestPath, ".feynest/outbox/demo/index.html"]) { const oid = amend(f.repo, f.commit, { [p]: { mode: "120000", bytes: "../../../../etc/passwd" } }); reject(() => importOutbox(f.repo, oid, "demo")); }
});

test("local escaping outbox symlinks and artifact destination symlinks are rejected", (t) => {
  const f = fixture(t); fs.symlinkSync(path.join(f.dir, "outside"), path.join(f.repo, ".feynest/outbox/demo/escape")); reject(() => collectOutbox(f.repo, "demo"), "symlink_unsupported");
  fs.mkdirSync(path.join(f.repo, "artifacts")); fs.symlinkSync(f.dir, path.join(f.repo, "artifacts/demo")); reject(() => importOutbox(f.repo, f.commit, "demo"), "symlink_unsupported");
});

test("size and file-count caps apply before writes and selected binary data requires review", (t) => {
  const f = fixture(t); reject(() => importOutbox(f.repo, f.commit, "demo", { policy: { ...DEFAULT_POLICY, maxFiles: 1 } }), "tree_limit_exceeded");
  reject(() => collectOutbox(f.repo, "demo", { ...DEFAULT_POLICY, maxFileBytes: 1 }), "file_too_large");
  write(f.repo, ".feynest/outbox/demo/media.bin", Buffer.from([0, 1])); reject(() => collectOutbox(f.repo, "demo"), "binary_requires_review");
  assert.ok(collectOutbox(f.repo, "demo", { ...DEFAULT_POLICY, binaryAllow: [".feynest/outbox/demo/media.bin"] }).manifest.files.some((p) => p.path === "media.bin"));
});

test("existing artifacts are preserved unless that exact slug has overwrite approval", (t) => {
  const f = fixture(t); write(f.repo, "artifacts/demo/index.html", "original");
  reject(() => importOutbox(f.repo, f.commit, "demo")); reject(() => importOutbox(f.repo, f.commit, "demo", { overwriteExistingArtifacts: ["other"] })); assert.equal(fs.readFileSync(path.join(f.repo, "artifacts/demo/index.html"), "utf8"), "original");
  const result = importOutbox(f.repo, f.commit, "demo", { overwriteExistingArtifacts: ["demo"] }); assert.equal(result.fileCount, 2); assert.equal(fs.readFileSync(path.join(result.artifactDir, "index.html"), "utf8"), "<h1>Demo</h1>");
  assert.deepEqual(fs.readdirSync(path.join(f.repo, "artifacts")), ["demo"]);
});

test("an interrupted staged import preserves the original and removes temporary files", (t) => {
  const f = fixture(t); write(f.repo, "artifacts/demo/index.html", "original");
  assert.throws(() => importOutbox(f.repo, f.commit, "demo", { overwriteExistingArtifacts: ["demo"], beforeRename: () => { throw new Error("simulated crash"); } }), /simulated crash/);
  assert.equal(fs.readFileSync(path.join(f.repo, "artifacts/demo/index.html"), "utf8"), "original"); assert.deepEqual(fs.readdirSync(path.join(f.repo, "artifacts")), ["demo"]);
});

test("import pins a full commit OID rather than a moving branch or abbreviated object name", (t) => {
  const f = fixture(t); reject(() => importOutbox(f.repo, "HEAD", "demo")); reject(() => importOutbox(f.repo, f.commit.slice(0, 12), "demo"));
  write(f.repo, ".feynest/outbox/demo/index.html", "new working bytes"); const result = importOutbox(f.repo, f.commit, "demo"); assert.equal(fs.readFileSync(path.join(result.artifactDir, "index.html"), "utf8"), "<h1>Demo</h1>");
});

test("cleanup only removes exact verified outbox bytes in a separate linked worktree", (t) => {
  const f = fixture(t); const target = path.join(f.dir, "return-worktree"); git(f.repo, ["worktree", "add", "--detach", target, f.commit]);
  importOutbox(f.repo, f.commit, "demo", { cleanupSourceWorktree: target }); assert.equal(fs.existsSync(path.join(target, ".feynest/outbox/demo")), false); assert.equal(fs.existsSync(path.join(f.repo, ".feynest/outbox/demo/index.html")), true);
});

test("cleanup preserves a changed linked worktree and always preserves the source main checkout", (t) => {
  const f = fixture(t); const target = path.join(f.dir, "changed-worktree"); git(f.repo, ["worktree", "add", "--detach", target, f.commit]); write(target, ".feynest/outbox/demo/index.html", "work in progress");
  importOutbox(f.repo, f.commit, "demo", { cleanupSourceWorktree: target }); assert.equal(fs.readFileSync(path.join(target, ".feynest/outbox/demo/index.html"), "utf8"), "work in progress");
  importOutbox(f.repo, f.commit, "demo", { cleanupSourceWorktree: f.repo, overwriteExistingArtifacts: ["demo"] }); assert.equal(fs.existsSync(path.join(f.repo, ".feynest/outbox/demo/index.html")), true);
});

test("collector never accepts a caller-authored transfer manifest", (t) => { const f = fixture(t); write(f.repo, manifestPath, "{}"); reject(() => collectOutbox(f.repo, "demo")); });

test("secret outbox data is blocked with a relative path and category, without echoing the value", (t) => {
  const f = fixture(t); const value = "sk-" + "q".repeat(32); write(f.repo, ".feynest/outbox/demo/private.txt", value);
  assert.throws(() => collectOutbox(f.repo, "demo"), (e) => e instanceof HandoffRefusal && e.blocker.path === ".feynest/outbox/demo/private.txt" && e.blocker.category === "token_pattern" && !JSON.stringify(e.blocker).includes(value));
});

test("imported HTML gets canonical artifact metadata and appears in the existing artifact store", async (t) => {
  const f = fixture(t); const result = importOutbox(f.repo, f.commit, "demo");
  const { readManifest } = await import("../electron/artifact-store"); const manifest = await readManifest(result.artifactDir);
  assert.equal(manifest?.schema, "feynest/artifact/v1"); assert.equal(manifest?.entry, "index.html"); assert.equal(manifest?.origin, "imported"); assert.notEqual(manifest?.allowInternet, true);
  assert.equal(inspectOutboxes(f.repo, f.commit)[0].entry, "index.html");
});
