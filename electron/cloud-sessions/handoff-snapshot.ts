import { ARTIFACT_SCHEMA, kindForEntry, parseManifest, type ArtifactManifest } from "../../shared/artifacts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { isValidHandoffId, isValidOutboxSlug, wipRefForHandoff, type HandoffBlocker, type HandoffBlockerCode, type HandoffCapsuleV1, type HandoffPreflightReport, type HandoffPreflightRequest, type OutboxCandidate, type ImportedOutboxArtifact } from "../../shared/handoff-contract";

export class HandoffRefusal extends Error {
  readonly blocker: HandoffBlocker;
  constructor(code: HandoffBlockerCode, message: string, relativePath?: string, category?: string) {
    super(message); this.name = "HandoffRefusal";
    this.blocker = { code, message, ...(relativePath ? { path: relativePath } : {}), ...(category ? { category } : {}) };
  }
}
export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export interface SnapshotPolicy { maxFileBytes: number; maxTotalBytes: number; maxFiles: number; maxHistoryCommits: number; maxHistoryBytes: number; binaryAllow: string[] }
export const DEFAULT_POLICY: SnapshotPolicy = { maxFileBytes: 5 * 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024, maxFiles: 10_000, maxHistoryCommits: 2000, maxHistoryBytes: 256 * 1024 * 1024, binaryAllow: [] };
export function git(repo: string, args: readonly string[], input?: Buffer | string, extra: Record<string, string> = {}): Buffer {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  Object.assign(env, { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1", ...extra });
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "core.untrackedCache=false", ...args],
      { cwd: repo, env, input, timeout: 120_000, maxBuffer: 128 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });
  } catch {
    // Git stderr can contain credentials, remote URLs, file contents or hook output.
    throw new Error(`Git ${args[0] ?? "operation"} failed. Inspect the repository locally for details.`);
  }
}
export const gitText = (repo: string, args: readonly string[]) => git(repo, args).toString("utf8").trim();
const nul = (b: Buffer) => b.toString("utf8").split("\0").filter(Boolean);
function refuse(code: HandoffBlockerCode, message: string, p?: string, category?: string): never { throw new HandoffRefusal(code, message, p, category); }
export function safeRelative(value: string): string {
  if (typeof value !== "string" || !value || /[\\:\x00-\x1f\x7f]/.test(value) || path.posix.isAbsolute(value)
    || value.split("/").some((p) => !p || p === "." || p === ".." || p.toLowerCase() === ".git")) refuse("outbox_invalid", "Unsafe relative path");
  return value;
}
function noSymlinks(root: string, relative: string): void {
  safeRelative(relative); let cursor = root;
  for (const part of relative.split("/")) {
    cursor = path.join(cursor, part);
    try { if (fs.lstatSync(cursor).isSymbolicLink()) refuse("symlink_unsupported", "Symbolic links are not transferred", relative); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  }
}
function entropy(s: string): number { const counts = new Map<string, number>(); for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1); return [...counts.values()].reduce((n, c) => n - c / s.length * Math.log2(c / s.length), 0); }
export function scanSecret(label: string, bytes: Buffer): void {
  const secret = (category: string): never => refuse("secret_detected", `Potential secret detected (${category}). Review locally before transfer.`, label, category);
  if (label.split("/").some((p) => /^\.env(?:\.|$)/i.test(p))) secret("env_file");
  const s = bytes.toString("utf8");
  if (/-----BEGIN (?:[A-Z0-9]+ )?(?:PRIVATE KEY|CERTIFICATE)-----/.test(s)) secret("pem_key");
  if (/\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{24,}|AIza[A-Za-z0-9_-]{30,})\b/.test(s)) secret("token_pattern");
  if (/(?:api[_-]?key|secret|(?:access|refresh|auth)[_-]?token|password)\s*["']?\s*[:=]\s*["']?[A-Za-z0-9_+\/-]{16,}/i.test(s)) secret("credential_assignment");
  for (const token of s.match(/[A-Za-z0-9_+\/-]{32,}={0,2}/g) ?? []) if (!/^[a-f0-9]+$/i.test(token) && entropy(token) >= 4.3) secret("high_entropy");
}
export function checkBytes(label: string, bytes: Buffer, policy: SnapshotPolicy, unapprovedBinaries?: Set<string>): boolean {
  if (bytes.length > policy.maxFileBytes) refuse("file_too_large", "File exceeds the transfer limit", label);
  scanSecret(label, bytes);
  if (/^version https:\/\/git-lfs.github.com\/spec\/v1\r?\noid sha256:[a-f0-9]{64}\r?\nsize \d+/m.test(bytes.toString())) refuse("lfs_pointer_unsupported", "LFS objects require a separate transfer", label);
  const binary = !isUtf8(bytes) || bytes.includes(0);
  if (binary && !policy.binaryAllow.includes(label)) {
    if (unapprovedBinaries) unapprovedBinaries.add(label);
    else refuse("binary_requires_review", "Binary file requires explicit approval", label);
  }
  return binary;
}
export interface TreeEntry { path: string; mode: string; oid: string }
export function treeEntries(repo: string, rev: string): TreeEntry[] {
  return nul(git(repo, ["ls-tree", "-r", "-z", rev])).map((line) => { const tab = line.indexOf("\t"); const [mode, , oid] = line.slice(0, tab).split(" "); return { mode, oid, path: line.slice(tab + 1) }; });
}
function indexEntries(repo: string): TreeEntry[] {
  return nul(git(repo, ["ls-files", "--stage", "-z"])).map((line) => {
    const tab = line.indexOf("\t"); const [mode, oid, stage] = line.slice(0, tab).split(" ");
    if (stage !== "0") refuse("unmerged_conflicts", "Resolve unmerged index entries first");
    if (/^0+$/.test(oid)) refuse("hidden_index_flags", "Intent-to-add entries require explicit staging first");
    return { mode, oid, path: line.slice(tab + 1) };
  });
}
function checkMode(entry: TreeEntry): void {
  safeRelative(entry.path);
  if (entry.mode === "160000") refuse("submodule_unsupported", "Submodules require a separate transfer", entry.path);
  if (entry.mode === "120000") refuse("symlink_unsupported", "Symbolic links are not transferred", entry.path);
  if (!["100644", "100755"].includes(entry.mode)) refuse("outbox_invalid", "Unsupported git file mode", entry.path);
}
function readRegular(repo: string, relative: string, maxBytes: number): { bytes: Buffer; mode: string } | null {
  noSymlinks(repo, relative); const file = path.join(repo, relative);
  let before: fs.Stats;
  try { before = fs.lstatSync(file); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  if (!before.isFile()) refuse("outbox_invalid", "Only regular files can be transferred", relative);
  if (before.size > maxBytes) refuse("file_too_large", "File exceeds the transfer limit", relative);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd);
    if (opened.ino !== before.ino || opened.dev !== before.dev) refuse("dirty_target_checkout", "File changed while preparing snapshot", relative);
    const chunks: Buffer[] = []; let total = 0;
    while (total <= maxBytes) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, maxBytes + 1 - total));
      const count = fs.readSync(fd, chunk, 0, chunk.length, null); if (!count) break;
      total += count; chunks.push(chunk.subarray(0, count));
    }
    if (total > maxBytes) refuse("file_too_large", "File grew beyond the transfer limit", relative);
    const bytes = Buffer.concat(chunks); const after = fs.lstatSync(file); noSymlinks(repo, relative);
    if (opened.ino !== after.ino || opened.size !== after.size || opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs) refuse("dirty_target_checkout", "File changed while preparing snapshot", relative);
    return { bytes, mode: before.mode & 0o111 ? "100755" : "100644" };
  } finally { fs.closeSync(fd); }
}
function blob(repo: string, entry: TreeEntry, policy: SnapshotPolicy): Buffer {
  checkMode(entry);
  if (Number(gitText(repo, ["cat-file", "-s", entry.oid])) > policy.maxFileBytes) refuse("file_too_large", "Git blob exceeds the transfer limit", entry.path);
  return git(repo, ["cat-file", "blob", entry.oid]);
}
function gitPath(repo: string, name: string): string { return path.resolve(repo, gitText(repo, ["rev-parse", "--git-path", name])); }
function strictPreflight(repo: string, included: string[]): void {
  try { if (gitText(repo, ["rev-parse", "--is-bare-repository"]) !== "false" || fs.realpathSync(repo) !== fs.realpathSync(gitText(repo, ["rev-parse", "--show-toplevel"]))) throw new Error(); }
  catch { refuse("not_git_repo", "Select the root of a non-bare git checkout"); }
  try { git(repo, ["rev-parse", "--verify", "HEAD^{commit}"]); } catch { refuse("no_head", "Create the initial commit before handoff"); }
  for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "index.lock"]) if (fs.existsSync(gitPath(repo, marker))) refuse("git_operation_in_progress", "Finish the current git operation before handoff", undefined, marker);
  if (git(repo, ["ls-files", "-u", "-z"]).length) refuse("unmerged_conflicts", "Resolve unmerged index entries first");
  if (gitText(repo, ["rev-parse", "--is-shallow-repository"]) === "true" || fs.existsSync(gitPath(repo, "info/grafts"))) refuse("shallow_or_grafted", "Complete ungrafted history is required for secret scanning");
  if (nul(git(repo, ["ls-files", "-v", "-z"])).some((l) => /^[a-zS]/.test(l))) refuse("hidden_index_flags", "Clear skip-worktree and assume-unchanged flags first");
  const tracked = nul(git(repo, ["ls-files", "-z"]));
  const paths = [...new Set([...tracked, ...included])];
  for (const p of paths) safeRelative(p);
  if (paths.length) {
    const attrs = nul(git(repo, ["check-attr", "--all", "-z", "--stdin"], Buffer.from(paths.join("\0") + "\0")));
    for (let i = 0; i < attrs.length; i += 3) if (attrs[i + 1] === "filter" && !["unset", "unspecified"].includes(attrs[i + 2])) refuse("clean_filter_active", "Active clean filters require a separate reviewed transfer", attrs[i]);
  }
  // All filter and special-index checks happen before the first git status.
}
function fingerprint(repo: string) {
  const index = gitPath(repo, "index");
  return { head: gitText(repo, ["rev-parse", "HEAD"]), symbolicHead: gitText(repo, ["rev-parse", "--symbolic-full-name", "HEAD"]), indexHash: fs.existsSync(index) ? sha256(fs.readFileSync(index)) : null,
    status: git(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all"]).toString("base64") };
}
function limits(count: number, total: number, policy: SnapshotPolicy): void { if (count > policy.maxFiles || total > policy.maxTotalBytes) refuse("tree_limit_exceeded", "Transfer exceeds the file count or total size limit"); }
export interface OutboxManifest { schema: "feynest/outbox/v1"; slug: string; files: Array<{ path: string; bytes: number; sha256: string; mode: string }> }
export function collectOutbox(repo: string, slug: string, policy = DEFAULT_POLICY) {
  if (!isValidOutboxSlug(slug)) refuse("outbox_invalid", "Invalid outbox slug");
  const prefix = `.feynest/outbox/${slug}`; noSymlinks(repo, prefix);
  const files: Array<{ path: string; bytes: Buffer; mode: string }> = []; let total = 0;
  function walk(relative: string, depth: number): void {
    if (depth > 64) refuse("outbox_invalid", "Outbox nesting exceeds the transfer limit");
    for (const name of fs.readdirSync(path.join(repo, relative)).sort()) {
      const rel = safeRelative(`${relative}/${name}`); noSymlinks(repo, rel);
      const s = fs.lstatSync(path.join(repo, rel));
      if (s.isDirectory()) walk(rel, depth + 1);
      else {
        if (name === "manifest.feynest.json") refuse("outbox_invalid", "The transfer manifest is generated in the snapshot only", rel);
        const file = readRegular(repo, rel, policy.maxFileBytes)!; checkBytes(rel, file.bytes, policy); files.push({ path: rel, ...file }); total += file.bytes.length; limits(files.length, total, policy);
      }
    }
  }
  walk(prefix, 0);
  const manifest: OutboxManifest = { schema: "feynest/outbox/v1", slug, files: files.map((f) => ({ path: f.path.slice(prefix.length + 1), bytes: f.bytes.length, sha256: sha256(f.bytes), mode: f.mode })) };
  return { prefix, files, manifest };
}
export interface SnapshotOptions { repo: string; handoffId: string; capsule: HandoffCapsuleV1; untrackedAllow?: string[]; binaryAllow?: string[]; outboxSlug?: string; policy?: Partial<SnapshotPolicy>; beforePublish?: () => void }
interface PrepareInternalOptions extends SnapshotOptions { onStrictPassed?: () => void; unapprovedBinaries?: Set<string> }
function prepare(options: PrepareInternalOptions) {
  const { repo, unapprovedBinaries } = options;
  if (!isValidHandoffId(options.handoffId)) refuse("outbox_invalid", "Invalid handoff ID");
  const policy = { ...DEFAULT_POLICY, ...options.policy, binaryAllow: options.binaryAllow ?? options.policy?.binaryAllow ?? [] };
  const allowed = options.untrackedAllow ?? [];
  // Collecting plain bytes does not execute git filters. Include outbox paths in check-attr.
  const box = options.outboxSlug ? collectOutbox(repo, options.outboxSlug, policy) : undefined;
  strictPreflight(repo, [...allowed, ...(box?.files.map((f) => f.path) ?? []), `.feynest/handoff/${options.handoffId}.json`, `.feynest/handoff/${options.handoffId}.capsule.json`, ...(box ? [`${box.prefix}/manifest.feynest.json`] : [])]);
  options.onStrictPassed?.();
  const indexPath = gitPath(repo, "index");
  const indexHash = fs.existsSync(indexPath) ? sha256(fs.readFileSync(indexPath)) : null;
  const realIndex = indexEntries(repo);
  for (const entry of realIndex) checkMode(entry);
  const capsuleBytes = Buffer.from(JSON.stringify(options.capsule)); checkBytes("handoff-capsule.json", capsuleBytes, policy, unapprovedBinaries);
  if (realIndex.length > policy.maxFiles) refuse("tree_limit_exceeded", "Index exceeds the file count limit");
  const binary = new Set<string>();
  const blobCache = new Map<string, Buffer>(); let cachedBytes = 0;
  const readBlob = (entry: TreeEntry) => {
    const cached = blobCache.get(entry.oid); if (cached) return cached;
    const bytes = blob(repo, entry, policy); cachedBytes += bytes.length;
    if (cachedBytes > policy.maxHistoryBytes) refuse("tree_limit_exceeded", "Blob scan exceeds the bounded memory limit");
    blobCache.set(entry.oid, bytes); return bytes;
  };
  for (const entry of realIndex) if (checkBytes(entry.path, readBlob(entry), policy, unapprovedBinaries)) binary.add(entry.path);
  const before = fingerprint(repo);
  if (before.indexHash !== indexHash) refuse("dirty_target_checkout", "Index changed during preflight");
  const commits = gitText(repo, ["rev-list", `--max-count=${policy.maxHistoryCommits + 1}`, "HEAD"]).split("\n").filter(Boolean);
  if (commits.length > policy.maxHistoryCommits) refuse("tree_limit_exceeded", "History exceeds the bounded secret scan limit");
  const scanned = new Set<string>(); let historyBytes = 0;
  for (const oid of commits) {
    scanSecret("commit-message", git(repo, ["show", "-s", "--format=%B", oid]));
    const entries = treeEntries(repo, oid); limits(entries.length, 0, policy);
    for (const entry of entries) {
      checkMode(entry); scanSecret(entry.path, Buffer.alloc(0));
      if (scanned.has(`${entry.oid}:${entry.path}`)) continue;
      const bytes = readBlob(entry); historyBytes += bytes.length;
      if (historyBytes > policy.maxHistoryBytes) refuse("tree_limit_exceeded", "History exceeds the bounded secret scan byte limit");
      if (checkBytes(entry.path, bytes, policy, unapprovedBinaries)) binary.add(entry.path);
      scanned.add(`${entry.oid}:${entry.path}`);
    }
  }
  const untracked = new Set(nul(git(repo, ["ls-files", "--others", "--exclude-standard", "-z"])));
  if (new Set(allowed).size !== allowed.length) refuse("outbox_invalid", "Duplicate untracked allowlist path");
  for (const relative of allowed) { safeRelative(relative); if (!untracked.has(relative)) refuse("outbox_invalid", "Allowlisted path is not an untracked candidate", relative); }
  const observed = new Map<string, { bytes: Buffer; mode: string } | null>();
  const files = new Map<string, { bytes: Buffer; mode: string }>();
  for (const relative of [...realIndex.map((e) => e.path), ...allowed]) {
    const file = readRegular(repo, relative, policy.maxFileBytes); observed.set(relative, file);
    if (file) { if (checkBytes(relative, file.bytes, policy, unapprovedBinaries)) binary.add(relative); files.set(relative, file); }
  }
  if (box) {
    for (const file of box.files) { files.set(file.path, file); observed.set(file.path, file); }
    files.set(`${box.prefix}/manifest.feynest.json`, { bytes: Buffer.from(JSON.stringify(box.manifest)), mode: "100644" });
  }
  limits(files.size + 2, [...files.values()].reduce((n, f) => n + f.bytes.length, 0) + capsuleBytes.length, policy);
  return { policy, before, realIndex, capsuleBytes, observed, files, box, binary: [...binary], untracked: [...untracked] };
}
export function preflightSnapshot(request: HandoffPreflightRequest, policy?: Partial<SnapshotPolicy>, capsule?: HandoffCapsuleV1): HandoffPreflightReport {
  const report: HandoffPreflightReport = { ok: false, cwd: request.cwd, branch: null, headOid: null, remoteName: null, remoteUrl: null, isPublicRemote: null, trackedModified: [], stagedFiles: [], untrackedFiles: [], binaryFiles: [], outboxSlugs: [], blockers: [], warnings: [], checkedAt: Date.now() };
  const unapprovedBinaries = new Set<string>();
  const populateRepoFacts = () => {
    report.headOid = gitText(request.cwd, ["rev-parse", "HEAD"]);
    report.branch = gitText(request.cwd, ["branch", "--show-current"]) || null;
    report.stagedFiles = nul(git(request.cwd, ["diff", "--cached", "--name-only", "-z", "--no-ext-diff"]));
    report.trackedModified = nul(git(request.cwd, ["diff", "--name-only", "-z", "--no-ext-diff"]));
    report.untrackedFiles = nul(git(request.cwd, ["ls-files", "--others", "--exclude-standard", "-z"]));
    try {
      const raw = gitText(request.cwd, ["remote", "get-url", "origin"]);
      report.remoteName = "origin";
      report.remoteUrl = redactRemote(raw);
    } catch { /* No origin is valid for a local bundle. */ }
  };
  try {
    const data = prepare({
      repo: request.cwd,
      handoffId: "preflight-check",
      capsule: capsule ?? { schema: "feynest/handoff-capsule/v1", handoffId: "preflight-check", sourceTerminalId: request.terminalId, provider: request.provider, goal: "", summary: "", createdAt: 0 },
      ...request,
      policy,
      onStrictPassed: populateRepoFacts,
      unapprovedBinaries,
    });
    report.headOid = data.before.head;
    report.untrackedFiles = data.untracked;
    report.binaryFiles = [...new Set([...data.binary, ...unapprovedBinaries])].sort();
    if (data.box) report.outboxSlugs = [data.box.manifest.slug];
    else {
      const root = path.join(request.cwd, ".feynest/outbox");
      if (fs.existsSync(root)) { noSymlinks(request.cwd, ".feynest/outbox"); for (const slug of fs.readdirSync(root)) if (isValidOutboxSlug(slug) && fs.lstatSync(path.join(root, slug)).isDirectory()) { collectOutbox(request.cwd, slug, data.policy); report.outboxSlugs.push(slug); } }
    }
    if (report.remoteName) report.warnings.push({ code: "public_remote", message: "Remote visibility is unknown. A push may publish all reachable history. Verify repository access before pushing." });
    if (treeEntries(request.cwd, "HEAD").some((e) => e.path.startsWith(".github/workflows/")) || [...data.files.keys()].some((p) => p.startsWith(".github/workflows/"))) report.warnings.push({ code: "ci_workflows_present", message: "Pushing the WIP branch may run repository workflows." });
    if (data.binary.some((p) => !unapprovedBinaries.has(p))) report.warnings.push({ code: "binary_files_present", message: "Explicitly approved binary files are included." });
    if (data.untracked.some((p) => !(request.untrackedAllow ?? []).includes(p))) report.warnings.push({ code: "untracked_excluded", message: "Untracked files are excluded unless explicitly selected." });
    if (unapprovedBinaries.size > 0) {
      report.blockers = [...unapprovedBinaries].sort().map((filePath) => ({ code: "binary_requires_review", message: "Binary file requires explicit approval", path: filePath }));
      report.ok = false;
      return report;
    }
    report.ok = true;
  } catch (error) {
    report.blockers = [error instanceof HandoffRefusal ? error.blocker : { code: "outbox_invalid", message: "Snapshot inspection failed. Review the repository locally." }];
    if (unapprovedBinaries.size > 0) report.binaryFiles = [...unapprovedBinaries].sort();
    else if (error instanceof HandoffRefusal && error.blocker.code === "binary_requires_review" && error.blocker.path) report.binaryFiles = [error.blocker.path];
  }
  return report;
}
export function redactRemote(raw: string): string {
  try { const url = new URL(raw); url.username = ""; url.password = ""; url.search = ""; url.hash = ""; return url.toString(); } catch { return raw.replace(/^[^/@\s]+@/, ""); }
}
function writeTree(repo: string, list: TreeEntry[], index: string): string {
  const env = { GIT_INDEX_FILE: index }; git(repo, ["read-tree", "--empty"], undefined, env);
  if (list.length) git(repo, ["update-index", "-z", "--index-info"], Buffer.from(list.map((e) => `${e.mode} ${e.oid}\t${e.path}\0`).join("")), env);
  return git(repo, ["write-tree"], undefined, env).toString("utf8").trim();
}
function commit(repo: string, tree: string, parent: string, message: string): string {
  return git(repo, ["commit-tree", tree, "-p", parent], message, { GIT_AUTHOR_NAME: "Feynest Snapshot", GIT_AUTHOR_EMAIL: "snapshot@invalid", GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z", GIT_COMMITTER_NAME: "Feynest Snapshot", GIT_COMMITTER_EMAIL: "snapshot@invalid", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z" }).toString("utf8").trim();
}
export function snapshot(options: SnapshotOptions) {
  const { repo, handoffId } = options;
  if (options.capsule.schema !== "feynest/handoff-capsule/v1" || options.capsule.handoffId !== handoffId) refuse("outbox_invalid", "Capsule identity does not match the handoff");
  const data = prepare(options);
  const { before, realIndex, files, policy, capsuleBytes, box } = data;
  const content = [...files].sort(([a], [b]) => a.localeCompare(b)).map(([p, f]) => ({ path: p, mode: f.mode, sha256: sha256(f.bytes) }));
  const requestHash = sha256(JSON.stringify({ head: before.head, index: realIndex, content, capsuleHash: sha256(capsuleBytes), policy, allowed: options.untrackedAllow ?? [] }));
  const ref = wipRefForHandoff(handoffId); const metadataPath = `.feynest/handoff/${handoffId}.json`; const capsulePath = `.feynest/handoff/${handoffId}.capsule.json`;
  let existing: string | null = null;
  try { existing = gitText(repo, ["rev-parse", "--verify", "--quiet", ref]); } catch { /* Absence is expected on the first attempt. CAS below rejects concurrent publishers. */ }
  if (existing) {
    const metadata = JSON.parse(git(repo, ["show", `${existing}:${metadataPath}`]).toString()) as { requestHash: string; stagedCommit: string };
    if (metadata.requestHash !== requestHash) refuse("stale_epoch", "This handoff ID already describes a different snapshot");
    if (JSON.stringify(before) !== JSON.stringify(fingerprint(repo))) refuse("dirty_target_checkout", "Checkout changed during snapshot");
    return { commit: existing, stagedCommit: metadata.stagedCommit, ref, manifest: box?.manifest, reused: true };
  }
  for (const p of [metadataPath, capsulePath]) if (files.has(p) || realIndex.some((e) => e.path === p)) refuse("outbox_invalid", "Reserved snapshot metadata path already exists", p);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-wip-index-"));
  try {
    const stagedTree = writeTree(repo, realIndex, path.join(temp, "staged-index"));
    const stagedCommit = commit(repo, stagedTree, before.head, `Feynest staged checkpoint ${handoffId}\n`);
    const metadata = { schema: "feynest/wip/v1", handoffId, requestHash, originalHead: before.head, stagedTree, stagedCommit, indexEntries: realIndex, statusPorcelainZBase64: before.status, includedUntracked: options.untrackedAllow ?? [], omittedUntracked: data.untracked.filter((p) => !(options.untrackedAllow ?? []).includes(p)), content };
    const metadataBytes = Buffer.from(JSON.stringify(metadata)); if (metadataBytes.length > policy.maxFileBytes) refuse("file_too_large", "Snapshot metadata exceeds the limit");
    files.set(metadataPath, { bytes: metadataBytes, mode: "100644" }); files.set(capsulePath, { bytes: capsuleBytes, mode: "100644" });
    limits(files.size, [...files.values()].reduce((n, f) => n + f.bytes.length, 0), policy);
    const list = [...files].map(([p, f]) => ({ path: p, mode: f.mode, oid: git(repo, ["hash-object", "-w", "--stdin"], f.bytes).toString("utf8").trim() }));
    const tree = writeTree(repo, list, path.join(temp, "work-index")); const result = commit(repo, tree, stagedCommit, `Feynest worktree checkpoint ${handoffId}\n`);
    options.beforePublish?.(); strictPreflight(repo, [...data.observed.keys()]);
    if (JSON.stringify(before) !== JSON.stringify(fingerprint(repo))) refuse("dirty_target_checkout", "Checkout changed during snapshot");
    for (const [relative, previous] of data.observed) {
      const now = readRegular(repo, relative, policy.maxFileBytes);
      if ((!previous !== !now) || (previous && now && (previous.mode !== now.mode || sha256(previous.bytes) !== sha256(now.bytes)))) refuse("dirty_target_checkout", "Included content changed during snapshot", relative);
    }
    if (box && JSON.stringify(collectOutbox(repo, box.manifest.slug, policy).manifest) !== JSON.stringify(box.manifest)) refuse("dirty_target_checkout", "Outbox changed during snapshot");
    git(repo, ["update-ref", ref, result, "0".repeat(before.head.length)]);
    return { commit: result, stagedCommit, ref, manifest: box?.manifest, reused: false };
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

export function pinCommit(repo: string, oid: string): string {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) refuse("outbox_invalid", "A full pinned commit OID is required");
  if (gitText(repo, ["rev-parse", "--verify", `${oid}^{commit}`]) !== oid) refuse("outbox_invalid", "Invalid pinned commit");
  return oid;
}
function verifiedOutbox(repo: string, commitOid: string, slug: string, policy: SnapshotPolicy) {
  pinCommit(repo, commitOid); if (!isValidOutboxSlug(slug)) refuse("outbox_invalid", "Invalid outbox slug");
  const prefix = `.feynest/outbox/${slug}/`; const all = treeEntries(repo, commitOid); const entries = all.filter((e) => e.path.startsWith(prefix)); limits(entries.length, 0, { ...policy, maxFiles: policy.maxFiles + 1 });
  for (const entry of all.filter((e) => `.feynest/outbox/${slug}`.startsWith(e.path + "/"))) checkMode(entry);
  const manifestEntry = entries.find((e) => e.path === prefix + "manifest.feynest.json");
  if (!manifestEntry || manifestEntry.mode !== "100644") refuse("outbox_invalid", "Outbox manifest is missing or invalid");
  const manifestBytes = blob(repo, manifestEntry, policy);
  let manifest: OutboxManifest;
  try { manifest = JSON.parse(manifestBytes.toString("utf8")); } catch { return refuse("outbox_invalid", "Outbox manifest is not valid JSON"); }
  if (manifest?.schema !== "feynest/outbox/v1" || manifest.slug !== slug || !Array.isArray(manifest.files)) refuse("outbox_invalid", "Outbox manifest schema is invalid");
  limits(manifest.files.length, 0, policy);
  const seen = new Set<string>(); const outputs: Array<{ path: string; data: Buffer; mode: string }> = []; let total = 0;
  for (const file of manifest.files) {
    if (!file || typeof file.path !== "string") refuse("outbox_invalid", "Invalid manifest entry"); safeRelative(file.path);
    const canonical = file.path.normalize("NFC").toLowerCase(); if (seen.has(canonical)) refuse("outbox_invalid", "Duplicate or case-colliding outbox entry"); seen.add(canonical);
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > policy.maxFileBytes || typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(file.sha256)) refuse("outbox_invalid", "Invalid manifest checksum or size");
    const entry = entries.find((e) => e.path === prefix + file.path);
    if (!entry || !["100644", "100755"].includes(entry.mode) || entry.mode !== file.mode) refuse("outbox_invalid", "Manifest entry mode or path does not match the commit");
    const bytes = blob(repo, entry, policy);
    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) refuse("outbox_invalid", "Outbox checksum verification failed", entry.path);
    checkBytes(entry.path, bytes, policy); total += bytes.length; limits(outputs.length + 1, total, policy); outputs.push({ path: file.path, data: bytes, mode: entry.mode });
  }
  if (entries.length !== outputs.length + 1) refuse("outbox_invalid", "Unmanifested outbox entries are not imported");
  return { manifest, outputs, totalBytes: total, manifestSha256: sha256(manifestBytes) };
}
function artifactMetadata(slug: string, outputs: Array<{ path: string; data: Buffer }>, manifestSha256: string): ArtifactManifest {
  const source = outputs.find((file) => file.path === "artifact.json");
  if (source) {
    let raw: unknown;
    try { raw = JSON.parse(source.data.toString("utf8")); } catch { return refuse("outbox_invalid", "Artifact metadata is not valid JSON"); }
    const parsed = parseManifest(raw);
    if (!parsed.ok) refuse("outbox_invalid", "Artifact metadata is invalid");
    safeRelative(parsed.manifest.entry);
    if (!outputs.some((file) => file.path === parsed.manifest.entry || file.path.startsWith(parsed.manifest.entry + "/"))) refuse("outbox_invalid", "Artifact entry is missing from the verified payload");
    if (parsed.manifest.allowInternet) refuse("outbox_invalid", "Imported artifacts must not enable internet access without local approval");
    return parsed.manifest;
  }
  const entry = ["index.html", "board.json", "README.md", "index.md"].find((name) => outputs.some((file) => file.path === name)) ?? outputs[0]?.path;
  if (!entry) refuse("outbox_invalid", "An empty outbox cannot be imported as an artifact");
  return { schema: ARTIFACT_SCHEMA, id: `handoff-${manifestSha256.slice(0, 24)}`, title: slug, kind: kindForEntry(entry), entry, version: 0, size: outputs.reduce((sum, file) => sum + file.data.length, 0), origin: "imported" };
}
export function inspectOutboxes(repo: string, commitOid: string, policy = DEFAULT_POLICY): OutboxCandidate[] {
  pinCommit(repo, commitOid); const slugs = new Set<string>();
  for (const entry of treeEntries(repo, commitOid)) if (entry.path.startsWith(".feynest/outbox/")) { const slug = entry.path.split("/")[2]; if (!isValidOutboxSlug(slug)) refuse("outbox_invalid", "Invalid outbox path"); slugs.add(slug); }
  return [...slugs].sort().map((slug) => { const result = verifiedOutbox(repo, commitOid, slug, policy); return { slug, fileCount: result.outputs.length, totalBytes: result.totalBytes, manifestSha256: result.manifestSha256, existsLocally: fs.existsSync(path.join(repo, "artifacts", slug)), title: artifactMetadata(slug, result.outputs, result.manifestSha256).title, entry: artifactMetadata(slug, result.outputs, result.manifestSha256).entry }; });
}
export function importOutbox(repo: string, commitOid: string, slug: string, options: { overwriteExistingArtifacts?: string[]; policy?: SnapshotPolicy; cleanupSourceWorktree?: string; beforeRename?: () => void } = {}): ImportedOutboxArtifact {
  const result = verifiedOutbox(repo, commitOid, slug, options.policy ?? DEFAULT_POLICY);
  const metadata = artifactMetadata(slug, result.outputs, result.manifestSha256);
  const parent = path.join(repo, "artifacts"); noSymlinks(repo, "artifacts"); fs.mkdirSync(parent, { recursive: true }); noSymlinks(repo, `artifacts/${slug}`);
  const destination = path.join(parent, slug); const overwrite = options.overwriteExistingArtifacts?.includes(slug) === true;
  if (fs.existsSync(destination) && !overwrite) refuse("outbox_invalid", "Artifact already exists. Explicit overwrite approval is required", `artifacts/${slug}`);
  const staging = fs.mkdtempSync(path.join(parent, ".feynest-import-")); let backup: string | null = null;
  try {
    for (const out of result.outputs) { const target = path.join(staging, out.path); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, out.data, { flag: "wx", mode: out.mode === "100755" ? 0o700 : 0o600 }); }
    if (!result.outputs.some((file) => file.path === "artifact.json")) fs.writeFileSync(path.join(staging, "artifact.json"), JSON.stringify(metadata), { mode: 0o600, flag: "wx" });
    options.beforeRename?.(); noSymlinks(repo, `artifacts/${slug}`);
    if (fs.existsSync(destination)) {
      if (!overwrite) refuse("outbox_invalid", "Artifact appeared during import. Explicit overwrite approval is required");
      backup = path.join(parent, `.feynest-backup-${randomUUID()}`); fs.renameSync(destination, backup);
    }
    try { fs.renameSync(staging, destination); }
    catch (error) { if (backup && !fs.existsSync(destination)) { fs.renameSync(backup, destination); backup = null; } throw error; }
    if (backup) { fs.rmSync(backup, { recursive: true }); backup = null; }
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  if (options.cleanupSourceWorktree) {
    const source = fs.realpathSync(options.cleanupSourceWorktree);
    const common = fs.realpathSync(path.resolve(source, gitText(source, ["rev-parse", "--git-common-dir"])));
    const gitDir = fs.realpathSync(path.resolve(source, gitText(source, ["rev-parse", "--absolute-git-dir"])));
    if (source !== fs.realpathSync(repo) && gitDir !== common && gitText(source, ["rev-parse", "HEAD"]) === commitOid) {
      // Only remove exact verified bytes from a separate linked worktree.
      const prefix = `.feynest/outbox/${slug}`;
      try {
        noSymlinks(source, prefix);
        const expected = new Map(result.outputs.map((out) => [out.path, sha256(out.data)])); expected.set("manifest.feynest.json", result.manifestSha256);
        const actual: string[] = [];
        const walk = (rel: string) => { noSymlinks(source, rel); for (const name of fs.readdirSync(path.join(source, rel))) { const p = safeRelative(`${rel}/${name}`); noSymlinks(source, p); if (fs.lstatSync(path.join(source, p)).isDirectory()) walk(p); else { const file = readRegular(source, p, (options.policy ?? DEFAULT_POLICY).maxFileBytes)!; const local = p.slice(prefix.length + 1); if (sha256(file.bytes) !== expected.get(local)) throw new Error("Changed source"); actual.push(local); } } };
        walk(prefix); if (actual.length === expected.size) fs.rmSync(path.join(source, prefix), { recursive: true });
      } catch { /* Preserve changed source files. Import has already succeeded. */ }
    }
  }
  return { slug, artifactDir: destination, fileCount: result.outputs.length, manifestSha256: result.manifestSha256 };
}
