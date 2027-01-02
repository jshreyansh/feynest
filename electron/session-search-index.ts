/**
 * In-memory metadata index for historical agent sessions.
 *
 * Purpose: power the Cmd+K "find a past session" flow without paying
 * the cost of re-parsing JSONL on every keystroke. The index stores
 * just enough per session (first user prompt, provider, project dir,
 * recency) for the renderer to fuzzy-match titles client-side and
 * render a recognisable list. Full-content search stays opt-in and
 * scoped to a single project's session directory.
 *
 * Design notes:
 *  - One per-file cache entry, invalidated when the file's mtime
 *    changes. Listing the same project twice is O(sessions) stat
 *    calls, not O(sessions) JSONL parses.
 *  - Claude sessions live under `~/.claude/projects/<encoded-path>/`
 *    where encoded-path is the project's absolute path with `/`
 *    replaced by `-`. We map a user's real project path to that
 *    encoded dir and enumerate only that subdirectory — avoids
 *    scanning the whole Claude projects tree.
 *  - Codex sessions live in `~/.codex/sessions/**` without any
 *    project scoping in the filesystem. We read each file's
 *    `session_meta.payload.cwd` (Codex writes the real cwd into
 *    the session meta) and filter by match against the caller's
 *    project set.
 *  - Skip files > MAX_FILE_SIZE_FOR_INDEX (20 MB) — real-world
 *    JSONLs rarely exceed a few hundred KB; a 20 MB file is either
 *    corrupt or a fuzz/log-dump run and not worth indexing.
 *  - Cap readline to HEAD_LINES_FOR_PROMPT (50). First user prompt
 *    shows up in the first ~5 lines for both providers; 50 is a
 *    safety margin for weird headers or metadata-heavy sessions.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";
import { createHash } from "node:crypto";

import { findCodexJsonlFiles, findKimiSessionFiles } from "./usage-collector.ts";
import { canonicalPathKey, listOpenCodeSessionsForProjects } from "./opencode-session.ts";
import { stripSyntheticUserBlocks } from "./session-scanner.ts";

export interface SessionSearchEntry {
  sessionId: string;
  provider: "claude" | "codex" | "kimi" | "opencode";
  /**
   * Canonicalised absolute path of the project the session belongs to.
   * For Claude, reconstructed from the encoded dir name. For Codex,
   * read from `session_meta.payload.cwd`.
   */
  projectDir: string;
  filePath: string;
  firstPrompt: string;
  /** ISO, file birthtime. */
  startedAt: string;
  /** ISO, file mtime. */
  lastActivityAt: string;
  /** Rough estimate from file size; exact count would require full scan. */
  estimatedMessageCount: number;
  fileSize: number;
}

interface CacheEntry {
  entry: SessionSearchEntry | null;
  mtimeMs: number;
  schemaVersion: number;
}

/**
 * Bump whenever the extraction logic changes in a way that makes
 * previously-cached entries wrong (e.g. when we start stripping a
 * new synthetic wrapper from "first prompt"). Entries tagged with
 * an older schema are recomputed even when the file's mtime hasn't
 * moved, so users see the fix without having to touch their
 * session files.
 */
const FIRST_PROMPT_SCHEMA_VERSION = 5;

export const SESSION_INDEX_FILE_CACHE_MAX = 2_000;
const fileCache = new Map<string, CacheEntry>();

function setSessionIndexCacheEntry(filePath: string, entry: CacheEntry): void {
  fileCache.delete(filePath);
  fileCache.set(filePath, entry);
  while (fileCache.size > SESSION_INDEX_FILE_CACHE_MAX) {
    const oldest = fileCache.keys().next().value;
    if (oldest === undefined) break;
    fileCache.delete(oldest);
  }
}

const HEAD_LINES_FOR_PROMPT = 50;
const MAX_FILE_SIZE_FOR_INDEX = 20 * 1024 * 1024;
const AVG_LINE_BYTES_ESTIMATE = 500;
const FIRST_PROMPT_MAX_LENGTH = 200;

function decodeClaudeEncodedPath(encoded: string): string {
  // Claude stores projects under `-Users-foo-bar`; decode back to
  // `/Users/foo/bar`. This is a lossy encoding — a project with an
  // actual `-` in its path will round-trip to a different real
  // path. We tolerate that: the reverse mapping is used only for
  // *display*; match is done on forward encoding.
  return encoded.startsWith("-") ? `/${encoded.slice(1).replace(/-/g, "/")}` : encoded.replace(/-/g, "/");
}

function encodeProjectPathForClaude(projectDir: string): string {
  return projectDir.replaceAll(/[/\\.:]/g, "-");
}

/**
 * Extract the first meaningful user prompt from a session JSONL.
 * Returns empty string if none found within HEAD_LINES_FOR_PROMPT.
 */
async function readFirstPromptAndMeta(
  filePath: string,
  provider: "claude" | "codex" | "kimi",
): Promise<{
  firstPrompt: string;
  codexCwd: string | null;
  codexSessionId: string | null;
  claudeCwd: string | null;
  kimiCwd: string | null;
  hasMessages: boolean;
}> {
  let firstPrompt = "";
  let codexCwd: string | null = null;
  let codexSessionId: string | null = null;
  let claudeCwd: string | null = null;
  let kimiCwd: string | null = null;
  let linesRead = 0;
  let hasMessages = false;

  const stream = fs.createReadStream(filePath, { encoding: "utf-8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  try {
    for await (const line of rl) {
      linesRead += 1;
      if (linesRead > HEAD_LINES_FOR_PROMPT) break;
      if (!line.trim()) continue;

      let raw: Record<string, unknown>;
      try {
        raw = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      const payload = raw.payload as Record<string, unknown> | undefined;
      if (raw.type === "user" || raw.type === "assistant" || raw.role === "user" || raw.role === "assistant"
        || payload?.type === "user_message" || payload?.type === "agent_message"
        || (payload?.type === "message" && (payload.role === "user" || payload.role === "assistant"))) hasMessages = true;

      // Codex: session_meta carries both the cwd (project dir) and
      // the real session id. The filename stem is `rollout-<ts>-<uuid>`
      // but `codex resume <id>` expects `payload.id` from inside the
      // file — mixing them up is why every Codex Resume used to
      // print "[Session expired, starting fresh...]".
      if (provider === "codex" && raw.type === "session_meta") {
        const payload = raw.payload as Record<string, unknown> | undefined;
        if (payload) {
          if (codexCwd === null && typeof payload.cwd === "string") {
            codexCwd = payload.cwd;
          }
          if (codexSessionId === null && typeof payload.id === "string") {
            codexSessionId = payload.id;
          }
        }
      }

      // Claude: each record has a top-level `cwd` field with the
      // real absolute working directory. Grab the first one we see.
      // Without this, downstream code falls back to the dash-encoded
      // directory name (e.g. "-Users-foo-bar") which breaks the
      // "Continue" button — it compares against worktree.path which
      // holds a real absolute path, so matches always failed.
      if (provider === "claude" && claudeCwd === null && typeof raw.cwd === "string" && raw.cwd) {
        claudeCwd = raw.cwd;
      }

      // Claude: first message with `type === "user"` and non-tool
      // content blocks is the prompt. Skip synthetic messages:
      //  - isMeta:true (command banners, caveats)
      //  - messages whose content is entirely <system-reminder>
      //    wrappers (that's where CLAUDE.md auto-injection lands —
      //    we don't want the project instructions to masquerade as
      //    "the first thing the user asked").
      if (provider === "claude" && !firstPrompt) {
        if (raw.isMeta === true) continue;
        const message = raw.message as Record<string, unknown> | undefined;
        const messageRole = message?.role ?? raw.type;
        if (
          (message && messageRole === "user") ||
          raw.type === "user"
        ) {
          const extracted = extractClaudeUserText(message ?? raw);
          if (extracted) {
            const cleaned = stripSyntheticUserBlocks(extracted);
            if (cleaned) firstPrompt = cleaned.slice(0, FIRST_PROMPT_MAX_LENGTH);
          }
        }
      }

      // Codex: user_message payload OR response_item with role user.
      // For `response_item` messages the `content` array can carry
      // multiple `input_text` blocks — first is typically the
      // AGENTS.md injection, second is `<environment_context>…`,
      // and the real user prompt (if any) is only in a third block.
      // Iterate rather than grabbing block[0], otherwise the
      // AGENTS.md injection masks a real question typed in the same
      // turn.
      if (provider === "codex" && !firstPrompt) {
        const payload = raw.payload as Record<string, unknown> | undefined;
        if (
          raw.type === "event_msg" &&
          payload?.type === "user_message" &&
          typeof payload.message === "string"
        ) {
          const cleaned = stripSyntheticUserBlocks(payload.message);
          if (cleaned) firstPrompt = cleaned.slice(0, FIRST_PROMPT_MAX_LENGTH);
        } else if (
          raw.type === "response_item" &&
          payload?.type === "message" &&
          payload.role === "user"
        ) {
          const candidate = pickRealCodexText(payload.content);
          if (candidate) firstPrompt = candidate.slice(0, FIRST_PROMPT_MAX_LENGTH);
        }
      }

      // Kimi: context.jsonl stores standard OpenAI-format messages.
      if (provider === "kimi" && !firstPrompt && raw.role === "user") {
        const text = extractKimiUserText(raw.content);
        if (text) {
          const cleaned = stripSyntheticUserBlocks(text);
          if (cleaned) firstPrompt = cleaned.slice(0, FIRST_PROMPT_MAX_LENGTH);
        }
      }

      // Short-circuit once we have everything we needed.
      if (
        firstPrompt &&
        ((provider === "claude" && claudeCwd !== null) ||
          (provider === "codex" && codexCwd !== null && codexSessionId !== null) ||
          (provider === "kimi" && kimiCwd !== null))
      ) {
        break;
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }

  return { firstPrompt, codexCwd, codexSessionId, claudeCwd, kimiCwd, hasMessages };
}

function extractKimiUserText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const entry = block as Record<string, unknown>;
    if (entry.type === "text" && typeof entry.text === "string") return entry.text;
  }
  return "";
}

function extractClaudeUserText(source: unknown): string {
  if (!source || typeof source !== "object") return "";
  const content = (source as Record<string, unknown>).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const entry = block as Record<string, unknown>;
    if (entry.type === "text" && typeof entry.text === "string") return entry.text;
    // Skip tool_result blocks — those are tool responses, not the user's text.
  }
  return "";
}

function extractCodexContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const entry = block as Record<string, unknown>;
    if (typeof entry.text === "string") return entry.text;
    if (typeof entry.content === "string") return entry.content;
  }
  return "";
}

/**
 * Iterate every text-bearing block in a Codex message's `content`
 * array, strip synthetic framework wrappers from each, and return
 * the first one that still has real content. Needed because the
 * AGENTS.md and <environment_context> injections live in dedicated
 * `input_text` blocks alongside the user's real text — grabbing
 * block[0] would always return the AGENTS.md text and mask the
 * real question.
 */
function pickRealCodexText(content: unknown): string {
  if (typeof content === "string") {
    return stripSyntheticUserBlocks(content);
  }
  if (!Array.isArray(content)) return "";
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const entry = block as Record<string, unknown>;
    const text =
      typeof entry.text === "string"
        ? entry.text
        : typeof entry.content === "string"
          ? entry.content
          : "";
    if (!text) continue;
    const cleaned = stripSyntheticUserBlocks(text);
    if (cleaned) return cleaned;
  }
  return "";
}

async function buildEntry(
  filePath: string,
  provider: "claude" | "codex" | "kimi",
  claudeProjectDir: string | null,
): Promise<SessionSearchEntry | null> {
  try {
    const stat = await fsp.stat(filePath);
    if (stat.size === 0) return null;
    if (stat.size > MAX_FILE_SIZE_FOR_INDEX) return null;

    const cached = fileCache.get(filePath);
    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.schemaVersion === FIRST_PROMPT_SCHEMA_VERSION
    ) {
      // Refresh LRU position on hit.
      fileCache.delete(filePath);
      fileCache.set(filePath, cached);
      return cached.entry;
    }

    const { firstPrompt, codexCwd, codexSessionId, claudeCwd, kimiCwd, hasMessages } =
      await readFirstPromptAndMeta(filePath, provider);

    // Prefer the recorded cwd. Claude's directory hint is the caller's real
    // path (dash decoding is lossy); Kimi's comes from its work_dirs mapping.
    const projectDir =
      provider === "claude"
        ? claudeCwd ?? claudeProjectDir ?? ""
        : provider === "kimi"
          ? kimiCwd ?? claudeProjectDir ?? ""
          : codexCwd ?? "";

    // Codex session ID lives inside `session_meta.payload.id`, NOT
    // the filename (which is `rollout-<ts>-<uuid>`). `codex resume`
    // only accepts the real id. Claude's filename IS its sessionId
    // so the fallback is correct there.
    const resolvedSessionId =
      provider === "codex" && codexSessionId
        ? codexSessionId
        : provider === "kimi"
          ? path.basename(path.dirname(filePath))
          : path.basename(filePath, ".jsonl");

    if (!projectDir || !hasMessages) {
      setSessionIndexCacheEntry(filePath, { entry: null, mtimeMs: stat.mtimeMs, schemaVersion: FIRST_PROMPT_SCHEMA_VERSION });
      return null;
    }

    const entry: SessionSearchEntry = {
      sessionId: resolvedSessionId,
      provider,
      projectDir,
      filePath,
      firstPrompt,
      startedAt: new Date(stat.birthtimeMs).toISOString(),
      lastActivityAt: new Date(stat.mtimeMs).toISOString(),
      estimatedMessageCount: Math.max(
        1,
        Math.round(stat.size / AVG_LINE_BYTES_ESTIMATE),
      ),
      fileSize: stat.size,
    };

    setSessionIndexCacheEntry(filePath, {
      entry,
      mtimeMs: stat.mtimeMs,
      schemaVersion: FIRST_PROMPT_SCHEMA_VERSION,
    });
    return entry;
  } catch {
    return null;
  }
}

/**
 * Cheap first step: enumerate every candidate session file with
 * just its mtime/size (no JSONL parse). For Claude we can filter by
 * project up-front (the encoded project dir *is* the scoping). For
 * Codex there is no filesystem-level scoping, so we need the
 * per-file `session_meta.payload.cwd` to know which project it
 * belongs to — meaning the CHEAP path can only emit "candidate
 * claude files" confidently. Codex files have to be hydrated to
 * know their project, so they're emitted as candidates with
 * claudeProjectDir=null, and filtered after hydration.
 *
 * Hydration resolves project membership before pagination counts entries.
 */
interface SessionFileCandidate {
  filePath: string;
  provider: "claude" | "codex" | "kimi" | "opencode";
  claudeProjectDir: string | null;
  mtimeMs: number;
  size: number;
  /** Pre-hydrated entry for database-backed providers (OpenCode). */
  preBuilt?: SessionSearchEntry;
}

async function listSessionFileCandidates(
  projectDirs: string[],
): Promise<SessionFileCandidate[]> {
  const candidates: SessionFileCandidate[] = [];

  const claudeRoot = path.join(os.homedir(), ".claude", "projects");
  const claudeDirs = new Map<string, string>();
  let storedDirs: string[] = [];
  try { storedDirs = await fsp.readdir(claudeRoot); } catch { /* No Claude history. */ }
  for (const dir of new Set(projectDirs.flatMap((dir) => [dir, canonicalPathKey(dir)]))) {
    const encoded = encodeProjectPathForClaude(dir);
    const legacyEncoded = dir.replace(/\//g, "-");
    claudeDirs.set(path.join(claudeRoot, encoded), dir);
    claudeDirs.set(path.join(claudeRoot, legacyEncoded), dir);
    // Worktrees may have been removed from the canvas or disk. Their logs remain.
    for (const stored of storedDirs) {
      if (stored.startsWith(`${encoded}--worktrees-`) || stored.startsWith(`${legacyEncoded}-.worktrees-`)) {
        claudeDirs.set(path.join(claudeRoot, stored), dir);
      }
    }
  }
  for (const [claudeProjectDir, projectDir] of claudeDirs) {
    try {
      const stat = await fsp.stat(claudeProjectDir);
      if (!stat.isDirectory()) continue;
    } catch {
      continue;
    }

    let entries: string[];
    try {
      entries = await fsp.readdir(claudeProjectDir);
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.endsWith(".jsonl")) continue;
      const filePath = path.join(claudeProjectDir, entry);
      try {
        const fileStat = await fsp.stat(filePath);
        if (fileStat.size === 0) continue;
        if (fileStat.size > MAX_FILE_SIZE_FOR_INDEX) continue;
        candidates.push({
          filePath,
          provider: "claude",
          claudeProjectDir: projectDir,
          mtimeMs: fileStat.mtimeMs,
          size: fileStat.size,
        });
      } catch {
        // Unreadable file — skip silently.
      }
    }
  }

  // Codex: we don't know per-file project without parsing, so emit
  // all candidates and let `buildEntry` filter after reading cwd.
  const codexFiles = findCodexJsonlFiles();
  for (const filePath of codexFiles) {
    try {
      const fileStat = await fsp.stat(filePath);
      if (fileStat.size === 0) continue;
      if (fileStat.size > MAX_FILE_SIZE_FOR_INDEX) continue;
      candidates.push({
        filePath,
        provider: "codex",
        claudeProjectDir: null,
        mtimeMs: fileStat.mtimeMs,
        size: fileStat.size,
      });
    } catch {}
  }

  // Kimi: emit all candidates; project dir is resolved from metadata.
  const kimiDirs = new Map<string, string>();
  const kimiRoot = path.join(os.homedir(), ".kimi");
  let kimiProjects: Array<{ path: string; sessions_dir?: string }> = [];
  try {
    const workDirs = JSON.parse(await fsp.readFile(path.join(kimiRoot, "kimi.json"), "utf8")).work_dirs;
    if (Array.isArray(workDirs)) kimiProjects = workDirs.filter(p => p && typeof p.path === "string");
  } catch { /* Old Kimi installs may only have hashed folders. */ }
  for (const project of [...kimiProjects, ...projectDirs.map(dir => ({ path: dir, sessions_dir: undefined }))]) {
    if (typeof project.path !== "string" || !project.path) continue;
    if (project.sessions_dir) kimiDirs.set(path.resolve(project.sessions_dir), project.path);
    for (const variant of new Set([project.path, canonicalPathKey(project.path)])) {
      const hash = createHash("md5").update(variant).digest("hex");
      kimiDirs.set(path.join(kimiRoot, "sessions", hash), project.path);
      kimiDirs.set(path.join(kimiRoot, "sessions", `local_${hash}`), project.path);
    }
  }
  const kimiFiles = findKimiSessionFiles();
  for (const { filePath } of kimiFiles) {
    try {
      const fileStat = await fsp.stat(filePath);
      if (fileStat.size === 0) continue;
      if (fileStat.size > MAX_FILE_SIZE_FOR_INDEX) continue;
      candidates.push({
        filePath,
        provider: "kimi",
        claudeProjectDir: kimiDirs.get(path.dirname(path.dirname(filePath))) ?? null,
        mtimeMs: fileStat.mtimeMs,
        size: fileStat.size,
      });
    } catch {}
  }

  // OpenCode: sessions live in SQLite (`opencode.db`), already filtered to
  // `projectDirs` with canonical path matching.
  for (const oc of listOpenCodeSessionsForProjects(projectDirs)) {
    const mtimeMs = Date.parse(oc.lastActivityAt);
    candidates.push({
      filePath: oc.filePath,
      provider: "opencode",
      claudeProjectDir: oc.projectDir,
      mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : 0,
      size: oc.fileSize,
      preBuilt: {
        ...oc,
        provider: "opencode",
      },
    });
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates;
}

/**
 * Enumerate sessions belonging to any of the given project
 * directories. If the caller passes an empty list, returns an empty
 * list — the caller is expected to own the "which projects" logic
 * (typically "projects currently on the canvas").
 *
 * Returns the full list (parsed). Used by Cmd+K which needs every
 * entry for fuzzy title matching. For UI surfaces that only show a
 * handful of rows, use `listSessionsForProjectsPaged` for bounded output.
 */
export async function listSessionsForProjects(
  projectDirs: string[],
): Promise<SessionSearchEntry[]> {
  if (projectDirs.length === 0) return [];
  const canonical = new Map<string, string>();
  const keyOf = (dir: string) => {
    if (!canonical.has(dir)) canonical.set(dir, canonicalPathKey(dir));
    return canonical.get(dir)!;
  };
  const requested = projectDirs.map((dir) => ({ dir, key: keyOf(dir) }));
  const candidates = await listSessionFileCandidates(projectDirs);

  const results: SessionSearchEntry[] = [];
  for (const candidate of candidates) {
    if (candidate.preBuilt) {
      results.push(candidate.preBuilt);
      continue;
    }
    if (candidate.provider === "opencode") continue;
    const built = await buildEntry(
      candidate.filePath,
      candidate.provider,
      candidate.claudeProjectDir,
    );
    if (!built) continue;
    const key = keyOf(built.projectDir);
    const match = requested.find((p) => p.key === key)
      ?? requested.find((p) => key.startsWith(`${p.key}${path.sep}.worktrees${path.sep}`));
    if (!match) continue;
    results.push({ ...built, projectDir: key === match.key ? match.dir : built.projectDir });
  }

  results.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || a.filePath.localeCompare(b.filePath));
  return results;
}

/** Page only valid, project-scoped entries. Totals and offsets share one index. */
export async function listSessionsForProjectsPaged(
  projectDirs: string[],
  options: { limit: number; offset?: number; excludeSessionIds?: string[] },
): Promise<{ entries: SessionSearchEntry[]; total: number; hasMore: boolean }> {
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const limit = Math.max(1, Math.trunc(options.limit));
  // Hydration is necessary to know every candidate's cwd. Unchanged files use
  // the metadata cache, including candidates belonging to other projects.
  const all = await listSessionsForProjects(projectDirs);
  const seen = new Set<string>();
  const excluded = new Set(options.excludeSessionIds ?? []);
  const entries = all.filter((entry) => {
    if (excluded.has(entry.sessionId)) return false;
    const key = `${entry.provider}:${entry.sessionId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { entries: entries.slice(offset, offset + limit), total: entries.length, hasMore: offset + limit < entries.length };
}

/**
 * Expose for tests and for an eventual "the file changed, drop its
 * cache entry" hook if we wire into SessionWatcher later.
 */
export function invalidateSessionIndexForFile(filePath: string): void {
  fileCache.delete(filePath);
}

export function clearSessionIndexCache(): void {
  fileCache.clear();
}

export function sessionIndexCacheSize(): number {
  return fileCache.size;
}

/**
 * Decode a Claude-style encoded project dir back to the real path.
 * Exported for edge cases where a caller has only the encoded form.
 */
export { decodeClaudeEncodedPath, encodeProjectPathForClaude };
