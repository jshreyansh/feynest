import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git, gitText, sha256, snapshot, preflightSnapshot, HandoffRefusal, type SnapshotOptions } from "../electron/cloud-sessions/handoff-snapshot";

function write(repo: string, name: string, data: string | Buffer) { const file = path.join(repo, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); }
function fixture(t: any) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-snapshot-")); const repo = path.join(dir, "repo"); fs.mkdirSync(repo);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(repo, ["init", "-q", "-b", "main"]); git(repo, ["config", "user.name", "Fixture"]); git(repo, ["config", "user.email", "fixture@invalid"]);
  write(repo, "source.txt", "base\n"); write(repo, ".gitignore", "/artifacts/\n/.feynest/\n"); git(repo, ["add", "."]); git(repo, ["commit", "-qm", "base"]); return { dir, repo };
}
function options(repo: string): SnapshotOptions { return { repo, handoffId: "handoff-1", capsule: { schema: "feynest/handoff-capsule/v1", handoffId: "handoff-1", sourceTerminalId: "t1", provider: "codex", goal: "Review source", summary: "Continue", createdAt: 1000 } }; }
function evidence(repo: string) {
  const files: Record<string, unknown> = {};
  const walk = (dir: string) => { for (const name of fs.readdirSync(dir).sort()) { if (dir === repo && name === ".git") continue; const file = path.join(dir, name); const stat = fs.lstatSync(file); if (stat.isDirectory()) walk(file); else files[path.relative(repo, file)] = { mode: stat.mode, data: stat.isSymbolicLink() ? fs.readlinkSync(file) : sha256(fs.readFileSync(file)) }; } };
  walk(repo); return { head: gitText(repo, ["rev-parse", "HEAD"]), branch: gitText(repo, ["symbolic-ref", "HEAD"]), index: sha256(fs.readFileSync(path.join(repo, ".git/index"))), status: git(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]).toString("base64"), files };
}
function reject(fn: () => unknown, code: string) { assert.throws(fn, (e) => e instanceof HandoffRefusal && e.blocker.code === code); }

test("H -> S -> W preserves exact index bytes, staged and unstaged edits, branch and all user files", (t) => {
  const { repo } = fixture(t); write(repo, "source.txt", "staged\n"); git(repo, ["add", "source.txt"]); const staged = gitText(repo, ["rev-parse", ":source.txt"]);
  write(repo, "source.txt", "unstaged\n"); write(repo, "opt-in.txt", "selected\n"); write(repo, "draft.txt", "excluded\n"); write(repo, "artifacts/ignored.html", "stay local");
  const before = evidence(repo); const result = snapshot({ ...options(repo), untrackedAllow: ["opt-in.txt"] });
  assert.deepEqual(evidence(repo), before); assert.equal(gitText(repo, ["show", `${result.commit}:source.txt`]), "unstaged");
  assert.equal(gitText(repo, ["rev-parse", `${result.stagedCommit}:source.txt`]), staged); assert.equal(gitText(repo, ["rev-parse", `${result.stagedCommit}^`]), before.head);
  assert.equal(gitText(repo, ["rev-parse", `${result.commit}^`]), result.stagedCommit); assert.equal(gitText(repo, ["show", `${result.commit}:opt-in.txt`]), "selected");
  assert.throws(() => git(repo, ["show", `${result.commit}:draft.txt`])); assert.throws(() => git(repo, ["show", `${result.commit}:artifacts/ignored.html`]));
  const metadata = JSON.parse(git(repo, ["show", `${result.commit}:.feynest/handoff/handoff-1.json`]).toString()); assert.equal(metadata.statusPorcelainZBase64, before.status); assert.ok(metadata.omittedUntracked.includes("draft.txt"));
});

test("staged deletion, working deletion and executable modes remain distinct", (t) => {
  const { repo } = fixture(t); write(repo, "delete.txt", "tracked"); write(repo, "run.sh", "exit 0\n"); git(repo, ["add", "."]); git(repo, ["commit", "-qm", "add files"]);
  git(repo, ["rm", "delete.txt"]); fs.unlinkSync(path.join(repo, "source.txt")); fs.chmodSync(path.join(repo, "run.sh"), 0o755);
  const before = evidence(repo); const result = snapshot(options(repo)); assert.deepEqual(evidence(repo), before);
  assert.throws(() => git(repo, ["show", `${result.stagedCommit}:delete.txt`])); assert.equal(gitText(repo, ["show", `${result.stagedCommit}:source.txt`]), "base");
  assert.throws(() => git(repo, ["show", `${result.commit}:source.txt`])); assert.match(gitText(repo, ["ls-tree", result.commit, "run.sh"]), /^100755/);
});

for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "index.lock"]) test(`preflight refuses operation marker ${marker}`, (t) => {
  const { repo } = fixture(t); const p = path.join(repo, ".git", marker); if (["rebase-merge", "rebase-apply", "sequencer"].includes(marker)) fs.mkdirSync(p); else fs.writeFileSync(p, gitText(repo, ["rev-parse", "HEAD"]) + "\n");
  reject(() => snapshot(options(repo)), "git_operation_in_progress");
});

test("active clean filters are rejected before git status can execute them", (t) => {
  const { repo, dir } = fixture(t); const sentinel = path.join(dir, "filter-ran");
  write(repo, ".gitattributes", "source.txt filter=trip\n"); git(repo, ["add", ".gitattributes"]); git(repo, ["config", "filter.trip.clean", `sh -c 'touch ${sentinel}; cat'`]);
  const before = sha256(fs.readFileSync(path.join(repo, ".git/index")));
  reject(() => snapshot(options(repo)), "clean_filter_active"); assert.equal(fs.existsSync(sentinel), false); assert.equal(sha256(fs.readFileSync(path.join(repo, ".git/index"))), before);
});

test("clean filter checks include opt-in untracked files", (t) => {
  const { repo } = fixture(t); write(repo, ".gitattributes", "new.txt filter=unconfigured\n"); git(repo, ["add", ".gitattributes"]); write(repo, "new.txt", "new");
  reject(() => snapshot({ ...options(repo), untrackedAllow: ["new.txt"] }), "clean_filter_active");
});

for (const flag of ["--skip-worktree", "--assume-unchanged"]) test(`preflight refuses hidden index flag ${flag}`, (t) => { const { repo } = fixture(t); git(repo, ["update-index", flag, "source.txt"]); reject(() => snapshot(options(repo)), "hidden_index_flags"); });

test("preflight refuses missing repository and unborn HEAD", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handoff-unborn-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(preflightSnapshot({ terminalId: "t1", cwd: dir, provider: "codex" }).blockers[0].code, "not_git_repo");
  git(dir, ["init", "-q"]); assert.equal(preflightSnapshot({ terminalId: "t1", cwd: dir, provider: "codex" }).blockers[0].code, "no_head");
});

test("shallow and grafted histories are blocked rather than incompletely scanned", (t) => {
  const { repo } = fixture(t); const shallow = path.join(repo, ".git/shallow"); fs.writeFileSync(shallow, gitText(repo, ["rev-parse", "HEAD"]) + "\n"); reject(() => snapshot(options(repo)), "shallow_or_grafted"); fs.unlinkSync(shallow);
  fs.writeFileSync(path.join(repo, ".git/info/grafts"), ""); reject(() => snapshot(options(repo)), "shallow_or_grafted");
});

test("submodules, symlinks and LFS pointers are blocked", (t) => {
  const { repo } = fixture(t); git(repo, ["update-index", "--add", "--cacheinfo", "160000", gitText(repo, ["rev-parse", "HEAD"]), "dependency"]); reject(() => snapshot(options(repo)), "submodule_unsupported"); git(repo, ["update-index", "--force-remove", "dependency"]);
  fs.symlinkSync("source.txt", path.join(repo, "link")); reject(() => snapshot({ ...options(repo), untrackedAllow: ["link"] }), "symlink_unsupported");
  write(repo, "pointer", `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 2000\n`); reject(() => snapshot({ ...options(repo), untrackedAllow: ["pointer"] }), "lfs_pointer_unsupported");
});

test("tracked staged env blob blocks even when the working copy is deleted", (t) => {
  const { repo } = fixture(t); write(repo, ".env", "PRIVATE=keep-local"); git(repo, ["add", ".env"]); fs.unlinkSync(path.join(repo, ".env")); reject(() => snapshot(options(repo)), "secret_detected");
});

test("deleted historical env files and secret commit messages still block", (t) => {
  const { repo } = fixture(t); write(repo, ".env", "PRIVATE=keep-local"); git(repo, ["add", ".env"]); git(repo, ["commit", "-qm", "private config"]); git(repo, ["rm", ".env"]); git(repo, ["commit", "-qm", "remove config"]);
  const report = preflightSnapshot({ terminalId: "t1", cwd: repo, provider: "codex" }); assert.equal(report.blockers[0].path, ".env"); assert.equal(report.blockers[0].category, "env_file");
  const other = fixture(t); const token = "sk-" + "a".repeat(32); git(other.repo, ["commit", "--allow-empty", "-qm", token]);
  assert.throws(() => snapshot(options(other.repo)), (e) => e instanceof HandoffRefusal && e.blocker.code === "secret_detected" && !JSON.stringify(e.blocker).includes(token));
});

test("working files, explicit untracked selection and capsule are scanned without reporting secret values", (t) => {
  const { repo } = fixture(t); const token = "sk-" + "b".repeat(32);
  write(repo, "source.txt", token); reject(() => snapshot(options(repo)), "secret_detected"); write(repo, "source.txt", "base\n");
  write(repo, ".env", "PRIVATE=local"); assert.equal(preflightSnapshot({ terminalId: "t1", cwd: repo, provider: "codex" }).ok, true); reject(() => snapshot({ ...options(repo), untrackedAllow: [".env"] }), "secret_detected");
  const opts = options(repo); opts.capsule.summary = token; assert.throws(() => snapshot(opts), (e) => e instanceof HandoffRefusal && !JSON.stringify(e.blocker).includes(token));
});

test("PEM, credential assignment and high-entropy tokens are blocked", (t) => {
  const { repo } = fixture(t);
  for (const value of ["-----BEGIN PRIVATE KEY-----", "api_key=" + "x".repeat(32), "Ab7xQ9jM2pR5sT8vW1yZ4cD6fG0hJ3kL"]) { write(repo, "source.txt", value); reject(() => snapshot(options(repo)), "secret_detected"); }
});

test("binary opt-in and file, tree and history limits are enforced", (t) => {
  const { repo } = fixture(t); write(repo, "media.bin", Buffer.from([0, 1, 2]));
  reject(() => snapshot({ ...options(repo), untrackedAllow: ["media.bin"] }), "binary_requires_review"); assert.ok(snapshot({ ...options(repo), untrackedAllow: ["media.bin"], binaryAllow: ["media.bin"] }).commit);
  reject(() => snapshot({ ...options(repo), policy: { maxFileBytes: 2 } }), "file_too_large"); reject(() => snapshot({ ...options(repo), policy: { maxFiles: 1 } }), "tree_limit_exceeded"); reject(() => snapshot({ ...options(repo), policy: { maxHistoryCommits: 0 } }), "tree_limit_exceeded");
});

test("idempotent snapshot retry preserves its OID and refuses changed input for the same handoff ID", (t) => {
  const { repo } = fixture(t); const first = snapshot(options(repo)); const second = snapshot(options(repo)); assert.equal(second.reused, true); assert.equal(second.commit, first.commit);
  write(repo, "source.txt", "changed"); reject(() => snapshot(options(repo)), "stale_epoch"); assert.equal(gitText(repo, ["rev-parse", first.ref]), first.commit);
});

test("same-status content races and ignored outbox additions abort before ref publication", (t) => {
  const { repo } = fixture(t); write(repo, "source.txt", "already modified\n");
  reject(() => snapshot({ ...options(repo), beforePublish: () => write(repo, "source.txt", "different modified\n") }), "dirty_target_checkout"); assert.throws(() => git(repo, ["rev-parse", "--verify", "refs/feynest/wip/handoff-1"]));
  write(repo, ".feynest/outbox/demo/index.html", "hello");
  reject(() => snapshot({ ...options(repo), outboxSlug: "demo", beforePublish: () => write(repo, ".feynest/outbox/demo/extra.txt", "raced") }), "dirty_target_checkout");
});

test("inherited GIT variables cannot redirect reads or overwrite a foreign index", (t) => {
  const { repo, dir } = fixture(t); const foreign = path.join(dir, "foreign-index"); fs.writeFileSync(foreign, "preserve");
  const old = { GIT_INDEX_FILE: process.env.GIT_INDEX_FILE, GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE, GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT };
  t.after(() => { for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  Object.assign(process.env, { GIT_INDEX_FILE: foreign, GIT_DIR: "/not-a-repo", GIT_WORK_TREE: "/not-a-tree", GIT_CONFIG_COUNT: "999" });
  assert.ok(snapshot(options(repo)).commit); assert.equal(fs.readFileSync(foreign, "utf8"), "preserve");
});

test("CI and unknown remote visibility warnings do not claim public/private knowledge", (t) => {
  const { repo } = fixture(t); write(repo, ".github/workflows/ci.yml", "name: test\n"); git(repo, ["add", ".github"]); git(repo, ["remote", "add", "origin", "https://github.com/example/private-or-public.git"]);
  const report = preflightSnapshot({ terminalId: "t1", cwd: repo, provider: "codex" }); assert.equal(report.isPublicRemote, null); assert.ok(report.warnings.some((w) => w.code === "ci_workflows_present")); assert.ok(report.warnings.some((w) => w.code === "public_remote"));
});

test("unmerged index stages are rejected even without a merge marker", (t) => {
  const { repo } = fixture(t); const oid = gitText(repo, ["rev-parse", ":source.txt"]);
  git(repo, ["update-index", "--index-info"], `0 ${"0".repeat(40)}\tsource.txt\n100644 ${oid} 1\tsource.txt\n100644 ${oid} 2\tsource.txt\n`);
  reject(() => snapshot(options(repo)), "unmerged_conflicts");
});

test("WIP ref publication uses compare-and-swap and cannot replace a concurrent publisher", (t) => {
  const { repo } = fixture(t); const before = evidence(repo); let winner = "";
  assert.throws(() => snapshot({ ...options(repo), beforePublish: () => { winner = snapshot(options(repo)).commit; } }), /update-ref failed/);
  assert.equal(gitText(repo, ["rev-parse", "refs/feynest/wip/handoff-1"]), winner); assert.deepEqual(evidence(repo), before);
});

test("preflight keeps branch, untracked files, remote and all unapproved binaries when binary review blocks", (t) => {
  const { repo } = fixture(t);
  git(repo, ["remote", "add", "origin", "https://github.com/example/private-repo.git"]);
  write(repo, "a.bin", Buffer.from([0, 1, 2, 3]));
  write(repo, "b.bin", Buffer.from([0, 4, 5, 6]));
  write(repo, "notes.txt", "keep me visible");
  const report = preflightSnapshot({ terminalId: "t1", cwd: repo, provider: "codex", untrackedAllow: ["a.bin", "b.bin"] });
  assert.equal(report.ok, false);
  assert.equal(report.branch, "main");
  assert.equal(report.remoteName, "origin");
  assert.deepEqual(report.untrackedFiles.sort(), ["a.bin", "b.bin", "notes.txt"]);
  assert.deepEqual(report.binaryFiles, ["a.bin", "b.bin"]);
  assert.deepEqual(report.blockers.map((b) => b.path), ["a.bin", "b.bin"]);
});

test("preflight keeps branch and untracked files when an opted-in untracked file triggers secret_detected", (t) => {
  const { repo } = fixture(t);
  write(repo, "leak.txt", "ghp_AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQqRr1234\n");
  const report = preflightSnapshot({ terminalId: "t1", cwd: repo, provider: "codex", untrackedAllow: ["leak.txt"] });
  assert.equal(report.ok, false);
  assert.equal(report.branch, "main");
  assert.ok(report.untrackedFiles.includes("leak.txt"));
  assert.equal(report.blockers[0]?.code, "secret_detected");
});
