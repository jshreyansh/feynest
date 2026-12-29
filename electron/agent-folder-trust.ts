import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Trust for worktrees and Axiom folders, so workers don't stop at a prompt.
 *
 * Claude, Codex, and Antigravity each ask whether to trust a folder the first
 * time they start in it, and every worktree / Axiom workbench is a new folder
 * (<repo>/.worktrees/…). Each worker sat at that question, out of sight, while
 * its wire said "working". Feynest marks such a folder trusted for the agent,
 * but only when the folder is inside (or a verified git worktree of) the repo
 * it belongs to and that agent already trusts that repo itself. Anything else
 * is left for the agent to ask.
 *
 *  - Claude keeps trust in ~/.claude.json, `projects[<folder>]`.
 *  - Codex keeps it in ~/.codex/config.toml, `[projects."<folder>"]`.
 *  - Antigravity keeps it in ~/.gemini/antigravity-cli/settings.json,
 *    `trustedWorkspaces` (string array).
 *
 * All three files belong to the agents and are rewritten by them; each is read,
 * changed in the one place, and written whole (temporary file with O_NOFOLLOW,
 * then rename), so it is never left half-written. An existing setting for the
 * folder is never overridden.
 */

export type TrustAgent = "claude" | "codex" | "antigravity";

export function isTrustAgent(value: unknown): value is TrustAgent {
  return value === "claude" || value === "codex" || value === "antigravity";
}

export type TrustOutcome =
  | { status: "trusted" }
  | { status: "already" }
  /** The agent doesn't trust the repo itself; it will ask, as it would. */
  | { status: "repo_not_trusted" }
  | { status: "not_inside_repo" }
  /** The user set something for this folder already; left as it is. */
  | { status: "left_alone" }
  | { status: "failed"; detail: string };

/** True when `p` is a non-empty absolute path containing no NUL bytes. */
function isValidAbsolutePath(p: unknown): p is string {
  return typeof p === "string" && p.length > 0 && !p.includes("\0") && path.isAbsolute(p);
}

/** Normalize an absolute path by resolving segments and stripping trailing separators except root. */
export function normalizeTrustPath(p: string): string {
  const resolved = path.resolve(p);
  const root = path.parse(resolved).root;
  if (resolved === root) return resolved;
  return resolved.replace(/[\\/]+$/, "");
}

// ------------------------------------------------------------- Claude

/** Settings a worktree shares with its repo; not its history or costs. */
const CLAUDE_SHARED_FIELDS = [
  "allowedTools",
  "mcpContextUris",
  "mcpServers",
  "enabledMcpjsonServers",
  "disabledMcpjsonServers",
  "hasClaudeMdExternalIncludesApproved",
  "hasClaudeMdExternalIncludesWarningShown",
] as const;

type ClaudeConfig = { projects?: Record<string, Record<string, unknown>> } & Record<string, unknown>;

export function claudeTrusts(config: ClaudeConfig, folder: string): boolean {
  return config.projects?.[folder]?.hasTrustDialogAccepted === true;
}

/**
 * The config with `folder` trusted, its settings copied from the repo's.
 * Null when there is nothing to do or it must be left alone.
 */
export function claudeWithTrust(config: ClaudeConfig, repo: string, folder: string): ClaudeConfig | null {
  const existing = config.projects?.[folder];
  if (existing?.hasTrustDialogAccepted === true) return null;
  // The user (or Claude) decided about this folder already: an explicit
  // false is a "no" and stays one.
  if (existing && existing.hasTrustDialogAccepted === false) return null;
  const fromRepo = config.projects?.[repo] ?? {};
  const shared = Object.fromEntries(
    CLAUDE_SHARED_FIELDS.filter((key) => key in fromRepo).map((key) => [key, structuredClone(fromRepo[key])]),
  );
  return {
    ...config,
    projects: {
      ...config.projects,
      [folder]: { allowedTools: [], mcpContextUris: [], mcpServers: {}, ...shared, ...existing, hasTrustDialogAccepted: true },
    },
  };
}

// ------------------------------------------------------------- Codex

function tomlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** The trust_level line in the `[projects."<folder>"]` table, if there is one. */
export function codexTrustLevel(toml: string, folder: string): string | null | undefined {
  const lines = toml.split("\n");
  const header = `[projects.${tomlString(folder)}]`;
  const start = lines.findIndex((line) => line.trim() === header);
  if (start < 0) return undefined;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (line.startsWith("[")) break;
    const match = line.match(/^trust_level\s*=\s*"([^"]*)"/);
    if (match) return match[1]!;
  }
  return null;
}

/** The config with `folder` trusted, or null when it is already or must be left alone. */
export function codexWithTrust(toml: string, folder: string): string | null {
  const level = codexTrustLevel(toml, folder);
  if (level === "trusted") return null;
  // A table for the folder exists already (with another level, or none):
  // someone decided something; it stays.
  if (level !== undefined) return null;
  const separator = toml === "" || toml.endsWith("\n\n") ? "" : toml.endsWith("\n") ? "\n" : "\n\n";
  return `${toml}${separator}[projects.${tomlString(folder)}]\ntrust_level = "trusted"\n`;
}

// ------------------------------------------------------------- Antigravity

export type AntigravitySettings = {
  trustedWorkspaces?: unknown;
} & Record<string, unknown>;

export function antigravityTrusts(config: AntigravitySettings, folder: string): boolean {
  if (!isValidAbsolutePath(folder)) return false;
  if (!Array.isArray(config.trustedWorkspaces)) return false;
  const target = normalizeTrustPath(folder);
  return config.trustedWorkspaces.some(
    (entry) => isValidAbsolutePath(entry) && normalizeTrustPath(entry) === target,
  );
}

/**
 * The Antigravity settings with `folder` appended to `trustedWorkspaces`,
 * preserving all other keys untouched. Returns null when already trusted,
 * when `folder` is not a valid absolute path, or when `trustedWorkspaces`
 * exists as a non-array (never clobbers user config).
 */
export function antigravityWithTrust(config: AntigravitySettings, folder: string): AntigravitySettings | null {
  if (!isValidAbsolutePath(folder)) return null;
  if (antigravityTrusts(config, folder)) return null;
  if (config.trustedWorkspaces !== undefined && !Array.isArray(config.trustedWorkspaces)) return null;
  const existing = Array.isArray(config.trustedWorkspaces) ? config.trustedWorkspaces : [];
  const normalizedFolder = normalizeTrustPath(folder);
  return {
    ...config,
    trustedWorkspaces: [...existing, normalizedFolder],
  };
}

// ------------------------------------------------------------- files & containment

const O_NOFOLLOW = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0;

export function parseTrustJsonObject(raw: string, label: string): Record<string, unknown> {
  const cleaned = raw.replace(/^\uFEFF/, "");
  const parsed: unknown = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must contain a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

export function readTrustFileNoFollow(file: string): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error(`Refusing to read non-regular config file: ${file}`);
    }
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

export function writeTrustFileAtomic(
  file: string,
  content: string,
  options?: { createDirs?: boolean; defaultMode?: number },
): void {
  const createDirs = options?.createDirs === true;
  if (createDirs) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  }

  let mode = options?.defaultMode ?? 0o600;
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlinked config file: ${file}`);
    }
    if (!stat.isFile()) {
      throw new Error(`Refusing to overwrite non-regular config file: ${file}`);
    }
    mode = stat.mode & 0o777;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" && createDirs) {
      // New file under explicit onboarding opt-in: keep restrictive permissions.
    } else {
      throw err;
    }
  }

  const temp = `${file}.feynest-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.tmp`;
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW;
  let fd: number | null = null;
  try {
    fd = fs.openSync(temp, flags, mode);
    try {
      fs.fchmodSync(fd, mode);
    } catch {
      // Platforms without fchmod still honor the openSync mode.
    }
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temp, file);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors while unwinding.
      }
    }
    try {
      fs.unlinkSync(temp);
    } catch {
      // Ignore cleanup errors if temp wasn't created.
    }
    throw err;
  }
}

function writeWhole(file: string, content: string): void {
  writeTrustFileAtomic(file, content, { createDirs: false });
}

function isLexicallyInside(folder: string, repo: string): boolean {
  const relative = path.relative(repo, folder);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function resolveRealOrNearestAncestor(targetPath: string, depth = 0): string | null {
  if (!isValidAbsolutePath(targetPath)) return null;
  if (depth > 16) return null;
  const normalized = normalizeTrustPath(targetPath);
  const tail: string[] = [];
  let current = normalized;
  while (true) {
    try {
      const real = fs.realpathSync(current);
      return normalizeTrustPath(tail.length > 0 ? path.join(real, ...tail.reverse()) : real);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        // Fail closed on EACCES, ELOOP, ERR_INVALID_ARG_VALUE, etc.
        return null;
      }
      // Guard against dangling symlinks: if `current` itself is a symlink whose
      // target doesn't exist yet, resolve its physical parent first so relative
      // targets cannot escape through a live parent symlink.
      try {
        const lstat = fs.lstatSync(current);
        if (lstat.isSymbolicLink()) {
          const linkTarget = fs.readlinkSync(current);
          if (!linkTarget || linkTarget.includes("\0")) return null;
          let realParent: string;
          try {
            realParent = fs.realpathSync(path.dirname(current));
          } catch {
            return null;
          }
          const resolvedTarget = path.resolve(realParent, linkTarget);
          const rejoined = tail.length > 0 ? path.join(resolvedTarget, ...tail.reverse()) : resolvedTarget;
          return resolveRealOrNearestAncestor(rejoined, depth + 1);
        }
      } catch (lstatErr) {
        const lstatCode = (lstatErr as NodeJS.ErrnoException)?.code;
        if (lstatCode !== "ENOENT" && lstatCode !== "ENOTDIR") {
          return null;
        }
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return null;
      }
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

function isInside(folder: string, repo: string): boolean {
  if (!isValidAbsolutePath(folder) || !isValidAbsolutePath(repo)) return false;
  const normFolder = normalizeTrustPath(folder);
  const normRepo = normalizeTrustPath(repo);
  if (!isLexicallyInside(normFolder, normRepo)) return false;
  const realFolder = resolveRealOrNearestAncestor(normFolder);
  const realRepo = resolveRealOrNearestAncestor(normRepo);
  if (!realFolder || !realRepo) return false;
  return isLexicallyInside(realFolder, realRepo);
}

function isSameOrInside(inner: string, outer: string): boolean {
  if (!isValidAbsolutePath(inner) || !isValidAbsolutePath(outer)) return false;
  const realInner = resolveRealOrNearestAncestor(inner);
  const realOuter = resolveRealOrNearestAncestor(outer);
  if (!realInner || !realOuter) return false;
  if (realInner === realOuter) return true;
  return isInside(inner, outer);
}

/**
 * Resolve a standard git worktree's main repository root via its `.git` file,
 * verified strictly by standard `<mainRepo>/.git/worktrees/<name>` directory
 * ownership, matching `commondir` (if present), and bidirectional `<gitdir>/gitdir`
 * back-reference so an untrusted directory cannot forge `.git` metadata.
 */
function resolveGitWorktreeMainRepo(folder: string): string | null {
  if (!isValidAbsolutePath(folder)) return null;
  try {
    const realFolder = fs.realpathSync(folder);
    const dotGit = path.join(realFolder, ".git");
    const stat = fs.lstatSync(dotGit);
    if (!stat.isFile() || stat.size > 4096) return null;

    const raw = fs.readFileSync(dotGit, "utf8");
    const match = raw.match(/^\s*gitdir:\s*(.+?)\s*$/m);
    if (!match?.[1] || match[1].includes("\0")) return null;

    const gitDir = path.resolve(realFolder, match[1]);
    const realGitDir = fs.realpathSync(gitDir);
    if (!fs.lstatSync(realGitDir).isDirectory()) return null;

    // Enforce standard `<mainRepo>/.git/worktrees/<name>` layout owned by the main repo.
    const worktreesDir = path.dirname(realGitDir);
    if (path.basename(worktreesDir) !== "worktrees") return null;
    const expectedCommonGitDir = path.dirname(worktreesDir);
    if (path.basename(expectedCommonGitDir) !== ".git") return null;
    if (!fs.statSync(expectedCommonGitDir).isDirectory()) return null;
    const realExpectedCommonGitDir = fs.realpathSync(expectedCommonGitDir);
    if (realExpectedCommonGitDir !== expectedCommonGitDir) return null;

    // If `commondir` exists, it must resolve strictly to `realExpectedCommonGitDir`
    // (never allow `commondir` to redirect to an arbitrary `.git` directory).
    const commonDirPath = path.join(realGitDir, "commondir");
    let hasCommonDir = false;
    try {
      const commonStat = fs.lstatSync(commonDirPath);
      hasCommonDir = true;
      if (!commonStat.isFile() || commonStat.size > 4096) return null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") return null;
    }
    if (hasCommonDir) {
      const commonRel = fs.readFileSync(commonDirPath, "utf8").trim();
      if (!commonRel || commonRel.includes("\0")) return null;
      const resolvedCommon = fs.realpathSync(path.resolve(realGitDir, commonRel));
      if (resolvedCommon !== realExpectedCommonGitDir) return null;
    }

    // Bidirectional proof: the main repo's worktree metadata must point back to this worktree's `.git`.
    const backRefPath = path.join(realGitDir, "gitdir");
    const backRefStat = fs.lstatSync(backRefPath);
    if (!backRefStat.isFile() || backRefStat.size > 4096) return null;
    const backRefRaw = fs.readFileSync(backRefPath, "utf8").trim();
    if (!backRefRaw || backRefRaw.includes("\0")) return null;
    const backRefResolved = path.resolve(realGitDir, backRefRaw);
    const realBackRef = fs.realpathSync(backRefResolved);
    if (realBackRef !== fs.realpathSync(dotGit)) return null;

    const mainRepo = normalizeTrustPath(path.dirname(realExpectedCommonGitDir));
    if (mainRepo === normalizeTrustPath(realFolder)) return null;
    return mainRepo;
  } catch {
    return null;
  }
}

function isVerifiedGitWorktreeOf(folder: string, repo: string): boolean {
  if (!isValidAbsolutePath(folder) || !isValidAbsolutePath(repo)) return false;
  const mainRepo = resolveGitWorktreeMainRepo(folder);
  if (!mainRepo) return false;
  const realMain = resolveRealOrNearestAncestor(mainRepo);
  const realRepo = resolveRealOrNearestAncestor(repo);
  return realMain !== null && realRepo !== null && realMain === realRepo;
}

/**
 * Resolve the workdesk parent repository that `folder` may inherit trust from,
 * or `null` if `folder` is not inside (or a verified git worktree of) a known
 * workdesk repository.
 */
export function resolveTrustedParentRepo(
  folder: string,
  candidateRepos: readonly string[],
  explicitRepo?: string,
): string | null {
  if (!isValidAbsolutePath(folder)) return null;
  if (!Array.isArray(candidateRepos) || candidateRepos.length === 0) return null;
  const normFolder = normalizeTrustPath(folder);

  const candidates = candidateRepos
    .filter((c): c is string => isValidAbsolutePath(c))
    .map((c) => normalizeTrustPath(c));
  if (candidates.length === 0) return null;

  if (typeof explicitRepo === "string" && isValidAbsolutePath(explicitRepo)) {
    const normExplicit = normalizeTrustPath(explicitRepo);
    if (
      (isInside(normFolder, normExplicit) || isVerifiedGitWorktreeOf(normFolder, normExplicit)) &&
      candidates.some((c) => isSameOrInside(normExplicit, c))
    ) {
      return normExplicit;
    }
  }

  // Deepest (most specific) workdesk folder strictly containing `folder`.
  let best: string | null = null;
  for (const candidate of candidates) {
    if (isInside(normFolder, candidate)) {
      if (!best || candidate.length > best.length) {
        best = candidate;
      }
    }
  }
  if (best) return best;

  // Standard git worktree `.git` file indirection — ONLY if the resolved main repo
  // is ALSO one of this workdesk's candidateRepos.
  const mainRepo = resolveGitWorktreeMainRepo(normFolder);
  if (mainRepo) {
    const realMain = resolveRealOrNearestAncestor(mainRepo);
    const realFolder = resolveRealOrNearestAncestor(normFolder);
    if (realMain && realFolder && realMain !== realFolder) {
      const matched = candidates.find((c) => {
        const realC = resolveRealOrNearestAncestor(c);
        return realC !== null && realC === realMain;
      });
      if (matched) {
        return matched;
      }
    }
  }

  return null;
}

/**
 * Before a worker starts in `folder`: trust it for `agent` when the
 * agent trusts `repo` and `folder` is inside (or a verified git worktree of) it.
 */
export function trustAxiomFolder(input: {
  agent: TrustAgent;
  repo: string;
  folder: string;
  home?: string;
}): TrustOutcome {
  if (!isValidAbsolutePath(input.repo) || !isValidAbsolutePath(input.folder)) {
    return { status: "not_inside_repo" };
  }
  const home = input.home ?? os.homedir();
  if (!isValidAbsolutePath(home)) {
    return { status: "failed", detail: "Home directory must be a valid absolute path" };
  }
  const repo = normalizeTrustPath(input.repo);
  const folder = normalizeTrustPath(input.folder);
  if (!isInside(folder, repo) && !isVerifiedGitWorktreeOf(folder, repo)) {
    return { status: "not_inside_repo" };
  }
  try {
    if (input.agent === "claude") {
      const file = path.join(home, ".claude.json");
      const config = parseTrustJsonObject(readTrustFileNoFollow(file), file) as ClaudeConfig;
      if (claudeTrusts(config, folder)) return { status: "already" };
      if (!claudeTrusts(config, repo)) return { status: "repo_not_trusted" };
      const next = claudeWithTrust(config, repo, folder);
      if (!next) return { status: "left_alone" };
      // As Claude writes it: two-space indent, no newline at the end.
      writeWhole(file, JSON.stringify(next, null, 2));
      return { status: "trusted" };
    }
    if (input.agent === "antigravity") {
      const file = path.join(home, ".gemini", "antigravity-cli", "settings.json");
      const config = parseTrustJsonObject(readTrustFileNoFollow(file), file) as AntigravitySettings;
      if (antigravityTrusts(config, folder)) return { status: "already" };
      if (!antigravityTrusts(config, repo)) return { status: "repo_not_trusted" };
      const next = antigravityWithTrust(config, folder);
      if (!next) return { status: "left_alone" };
      writeWhole(file, `${JSON.stringify(next, null, 2)}\n`);
      return { status: "trusted" };
    }
    const file = path.join(home, ".codex", "config.toml");
    const toml = readTrustFileNoFollow(file);
    if (codexTrustLevel(toml, folder) === "trusted") return { status: "already" };
    if (codexTrustLevel(toml, repo) !== "trusted") return { status: "repo_not_trusted" };
    const next = codexWithTrust(toml, folder);
    if (next === null) return { status: "left_alone" };
    writeWhole(file, next);
    return { status: "trusted" };
  } catch (err) {
    return { status: "failed", detail: err instanceof Error ? err.message : String(err) };
  }
}
