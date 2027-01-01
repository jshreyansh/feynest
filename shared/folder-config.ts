/**
 * Pure shared model, universal repo-config parser, precedence resolver,
 * deterministic port allocator, and content-hash trust verifier for Step B
 * (Per-Folder Settings, Project Actions & Worktree Ergonomics).
 *
 * Platform boundary: ZERO Node or Electron imports. Safe for both renderer and main.
 */

import type { ProfileHarnessId } from "./harness-profiles";

export type FolderWorkspaceMode = "local" | "worktree";

export type FolderScriptKind = "setup" | "dev" | "test" | "build" | "archive" | "custom";

export type FolderScriptSource =
  | "local"
  | "feynest"
  | "conductor"
  | "cursor"
  | "t3"
  | "codex"
  | "detected";

export type RepoConfigFormat =
  | "feynest"
  | "conductor"
  | "cursor"
  | "t3"
  | "codex";

export type FolderDefaultAgent =
  | { kind: "harness"; harnessId: ProfileHarnessId; model?: string }
  | { kind: "profile"; profileId: string; model?: string }
  | { kind: "custom"; customAgentId: string };

export interface FolderScript {
  id: string;
  name: string;
  command: string;
  kind: FolderScriptKind;
  /** Run automatically when creating a new git worktree. */
  runOnWorktreeCreate?: boolean;
  /** Block launching the agent until this setup script finishes. */
  waitBeforeAgent?: boolean;
  /** Run automatically before removing/archiving a git worktree. */
  runOnWorktreeArchive?: boolean;
  /** Optional preview URL template (supports $FEYNEST_PORT), e.g. http://localhost:$FEYNEST_PORT. */
  openBrowserUrl?: string;
  /** Provenance for UI display and trust gating. */
  source?: FolderScriptSource;
}

/** Local user-owned override persisted in ~/.feynest/folder-settings.json. */
export interface LocalFolderSettings {
  defaultAgent?: FolderDefaultAgent | null;
  workspaceMode?: FolderWorkspaceMode;
  baseBranch?: string | null;
  /** When defined, overrides repo/detected copyFiles list. */
  copyFiles?: string[] | null;
  /** When defined, overrides repo/detected scripts list. */
  scripts?: FolderScript[] | null;
  autoSetupWorktrees?: boolean;
  waitForSetupBeforeAgent?: boolean;
  openDefaultAgentOnWorktree?: boolean;
  updatedAt?: string;
}

/** Clean team-shareable subset written to <repo>/.feynest.json. */
export interface RepoFolderConfig {
  version?: 1;
  defaultAgent?: FolderDefaultAgent;
  workspaceMode?: FolderWorkspaceMode;
  baseBranch?: string;
  copyFiles?: string[];
  scripts?: Omit<FolderScript, "source">[];
  autoSetupWorktrees?: boolean;
  waitForSetupBeforeAgent?: boolean;
  openDefaultAgentOnWorktree?: boolean;
}

export interface DetectedRepoInfo {
  packageManager?: "pnpm" | "yarn" | "bun" | "npm" | null;
  detectedScripts: FolderScript[];
  detectedCopyFiles: string[];
  detectedDevUrl?: string | null;
}

export interface ParsedRepoConfigResult {
  format: RepoConfigFormat;
  filePath: string;
  config: RepoFolderConfig;
  warnings: string[];
}

export interface EffectiveFolderConfig {
  folderPath: string;
  /** Effective resolved settings after Local > Repo > Auto-detect precedence. */
  defaultAgent: FolderDefaultAgent | null;
  workspaceMode: FolderWorkspaceMode;
  baseBranch: string | null;
  copyFiles: string[];
  scripts: FolderScript[];
  autoSetupWorktrees: boolean;
  waitForSetupBeforeAgent: boolean;
  openDefaultAgentOnWorktree: boolean;
  /** Provenance metadata for clear UI badges. */
  hasLocalOverride: boolean;
  repoConfigFormat: RepoConfigFormat | null;
  repoConfigPath: string | null;
  hasWorktreeInclude: boolean;
  /** Non-null when repo-sourced scripts exist; hash of their exact commands. */
  repoScriptsHash: string | null;
  /** True when no repo scripts exist, or the user trusted this exact hash. */
  repoScriptsTrusted: boolean;
  /** Detected suggestions from package.json / pyproject.toml / Cargo.toml / .env*. */
  detected: DetectedRepoInfo;
  /** Raw local override record (for editing in modal). */
  localOverride: LocalFolderSettings | null;
  /** Raw parsed repo config (for "Reset to repo" / provenance). */
  repoConfig: RepoFolderConfig | null;
}

export interface WorktreeEnvVars {
  FEYNEST_ROOT_PATH: string;
  FEYNEST_WORKTREE_PATH: string;
  FEYNEST_BRANCH: string;
  FEYNEST_WORKSPACE_NAME: string;
  FEYNEST_PORT: string;
  PORT: string;
}

/** Optional cryptographic hash function injected by the main process (e.g. SHA-256). */
export type TrustHashFn = (canonicalPayload: string) => string;

const VALID_HARNESS_IDS = new Set<ProfileHarnessId>([
  "claude",
  "codex",
  "opencode",
  "antigravity",
]);

const VALID_SCRIPT_KINDS = new Set<FolderScriptKind>([
  "setup",
  "dev",
  "test",
  "build",
  "archive",
  "custom",
]);

const MAX_SCRIPTS = 30;
const MAX_COPY_FILES = 60;
const MAX_COMMAND_LEN = 2000;
const MAX_NAME_LEN = 80;
const MAX_URL_LEN = 512;

/** Normalize a folder path consistently across platforms (trim trailing slashes). */
export function normalizeFolderKey(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  const unified = trimmed.replace(/\\/g, "/");
  if (unified === "/") return "/";
  return unified.replace(/\/+$/, "");
}

/** Deterministic FNV-1a 64-bit-ish hex hash (two independent 32-bit lanes) — pure JS, zero Node deps. */
export function hashStringDeterministic(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const hex2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${hex1}${hex2}`;
}

/**
 * Deterministic 10-port slice allocation per worktree (Conductor pattern).
 * Primary checkout gets basePort (default 3000); secondary worktrees get a
 * stable 10-port slice in [3100, 58990] derived from (repoPath, worktreePath).
 */
export function allocateWorktreePort(
  repoPath: string,
  worktreePath: string,
  isPrimary = false,
): number {
  if (isPrimary) return 3000;
  const key = `${normalizeFolderKey(repoPath)}::${normalizeFolderKey(worktreePath)}`;
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // 5,500 distinct 10-port slices from 3100 to 58090
  const sliceIndex = (h >>> 0) % 5500;
  return 3100 + sliceIndex * 10;
}

export function buildWorktreeEnvVars(params: {
  repoPath: string;
  worktreePath: string;
  branch: string;
  isPrimary?: boolean;
}): WorktreeEnvVars {
  const cleanRoot = normalizeFolderKey(params.repoPath);
  const cleanWt = normalizeFolderKey(params.worktreePath);
  const name = cleanWt.split("/").filter(Boolean).pop() || "workspace";
  const port = allocateWorktreePort(cleanRoot, cleanWt, params.isPrimary === true);
  return {
    FEYNEST_ROOT_PATH: params.repoPath,
    FEYNEST_WORKTREE_PATH: params.worktreePath,
    FEYNEST_BRANCH: params.branch || "HEAD",
    FEYNEST_WORKSPACE_NAME: name,
    FEYNEST_PORT: String(port),
    PORT: String(port),
  };
}

/**
 * Whether a script explicitly supports Feynest's deterministic worktree port
 * (either via an explicit `openBrowserUrl` or by referencing `$FEYNEST_PORT`,
 * `$CONDUCTOR_PORT`, or `$PORT` in its command).
 */
export function scriptSupportsPreviewPort(script: FolderScript): boolean {
  if (script.openBrowserUrl && script.openBrowserUrl.trim().length > 0) return true;
  return /\$\{?(?:FEYNEST_PORT|CONDUCTOR_PORT|PORT)\b/.test(script.command);
}

/**
 * Whether executing a script requires explicit user trust for the repo's script hash.
 * Only user-authored local scripts (`source === "local"`) bypass the trust prompt;
 * both repo-config scripts and auto-detected package/project scripts require trust
 * because commands like `pnpm install` execute repository lifecycle hooks.
 */
export function scriptRequiresTrust(script: FolderScript): boolean {
  return script.source !== undefined && script.source !== "local";
}

/**
 * Validate a git branch name safely (used for both local settings AND repo configs
 * to prevent git option injection such as `--output=...`).
 * Follows git-check-ref-format rules while rejecting leading `-` and whitespace.
 */
export function sanitizeBaseBranch(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, 120);
  if (!trimmed || trimmed === "@") return null;
  if (trimmed.startsWith("-") || trimmed.startsWith("/") || trimmed.endsWith("/")) return null;
  if (trimmed.startsWith(".") || trimmed.endsWith(".") || trimmed.endsWith(".lock")) return null;
  if (trimmed.includes("..") || trimmed.includes("//") || trimmed.includes("@{")) return null;
  if (trimmed.includes("/.") || trimmed.includes(".lock/")) return null;
  if (/[\x00-\x1f\x7f-\x9f\s~^:?*\[\\]/.test(trimmed)) return null;
  if (/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(trimmed)) return null;
  return trimmed;
}

/** Strip terminal control chars (C0/C1/ESC) and Unicode bidi overrides to prevent spoofing. */
function stripUnsafeDisplayChars(input: string, preserveNewlines = false): string {
  const withoutBidi = input.replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "");
  if (preserveNewlines) {
    return withoutBidi.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
  }
  return withoutBidi.replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}

/** Expand $FEYNEST_PORT / ${FEYNEST_PORT} in a preview URL safely. Only http/https allowed. */
export function resolvePreviewUrl(
  template: string | null | undefined,
  port: number,
): string | null {
  if (!template || typeof template !== "string") return null;
  const trimmed = template.trim();
  if (!trimmed || trimmed.length > MAX_URL_LEN) return null;
  const expanded = trimmed
    .replace(/\$\{FEYNEST_PORT\}/g, String(port))
    .replace(/\$FEYNEST_PORT\b/g, String(port));
  if (!/^https?:\/\/[^\s]+$/i.test(expanded)) return null;
  return expanded;
}

/** Validate a relative copyFiles pattern. Rejects traversal, absolutes, .git, and node_modules. */
export function isSafeCopyPattern(raw: string): boolean {
  if (typeof raw !== "string") return false;
  const p = raw.trim();
  if (!p || p.length > 240) return false;
  if (p.startsWith("/") || p.startsWith("\\") || /^[a-zA-Z]:/.test(p)) return false;
  if (p.includes("\0") || p.includes("\n") || p.includes("\r")) return false;
  const segments = p.replace(/\\/g, "/").split("/").filter(Boolean);
  if (segments.length === 0) return false;
  for (const seg of segments) {
    if (seg === ".." || seg === ".") return false;
    if (seg === ".git" || seg === "node_modules" || seg === ".worktrees") return false;
  }
  return true;
}

export function sanitizeCopyFiles(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
    if (!isSafeCopyPattern(cleaned)) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_COPY_FILES) break;
  }
  return out;
}

/** Sanitize a script id to safe ASCII slug characters. */
export function sanitizeScriptId(raw: unknown, fallbackIndex: number): string {
  if (typeof raw === "string") {
    const slug = raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    if (slug) return slug;
  }
  return `script-${fallbackIndex + 1}`;
}

export function inferScriptKind(name: string, command: string, explicit?: unknown): FolderScriptKind {
  if (typeof explicit === "string" && VALID_SCRIPT_KINDS.has(explicit as FolderScriptKind)) {
    return explicit as FolderScriptKind;
  }
  const lower = `${name} ${command}`.toLowerCase();
  if (/\b(setup|bootstrap|install|init)\b/.test(lower)) return "setup";
  if (/\b(archive|teardown|cleanup|down)\b/.test(lower)) return "archive";
  if (/\b(dev|start|serve|preview|watch)\b/.test(lower)) return "dev";
  if (/\b(test|vitest|jest|pytest|spec)\b/.test(lower)) return "test";
  if (/\b(build|compile|bundle|typecheck)\b/.test(lower)) return "build";
  return "custom";
}

export function sanitizeFolderScript(
  raw: unknown,
  index: number,
  forcedSource?: FolderScriptSource,
): FolderScript | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const name =
    typeof obj.name === "string"
      ? stripUnsafeDisplayChars(obj.name).trim().slice(0, MAX_NAME_LEN)
      : "";
  const command =
    typeof obj.command === "string"
      ? stripUnsafeDisplayChars(obj.command, true).trim().slice(0, MAX_COMMAND_LEN)
      : "";
  if (!name || !command) return null;
  const kind = inferScriptKind(name, command, obj.kind);
  const id = sanitizeScriptId(obj.id ?? name, index);
  const runOnWorktreeCreate =
    typeof obj.runOnWorktreeCreate === "boolean"
      ? obj.runOnWorktreeCreate
      : kind === "setup"
        ? true
        : undefined;
  const waitBeforeAgent =
    typeof obj.waitBeforeAgent === "boolean"
      ? obj.waitBeforeAgent
      : runOnWorktreeCreate
        ? true
        : undefined;
  const runOnWorktreeArchive =
    typeof obj.runOnWorktreeArchive === "boolean"
      ? obj.runOnWorktreeArchive
      : kind === "archive"
        ? true
        : undefined;
  const rawUrl =
    typeof obj.openBrowserUrl === "string"
      ? stripUnsafeDisplayChars(obj.openBrowserUrl).trim().slice(0, MAX_URL_LEN)
      : "";
  const openBrowserUrl =
    rawUrl && /^https?:\/\/[^\s]+$/i.test(rawUrl.replace(/\$\{?FEYNEST_PORT\}?/g, "3000"))
      ? rawUrl
      : undefined;

  return {
    id,
    name,
    command,
    kind,
    ...(runOnWorktreeCreate !== undefined ? { runOnWorktreeCreate } : {}),
    ...(waitBeforeAgent !== undefined ? { waitBeforeAgent } : {}),
    ...(runOnWorktreeArchive !== undefined ? { runOnWorktreeArchive } : {}),
    ...(openBrowserUrl ? { openBrowserUrl } : {}),
    ...(forcedSource ? { source: forcedSource } : {}),
  };
}

export function sanitizeFolderScripts(
  list: unknown,
  forcedSource?: FolderScriptSource,
): FolderScript[] {
  if (!Array.isArray(list)) return [];
  const usedIds = new Set<string>();
  const out: FolderScript[] = [];
  for (let i = 0; i < list.length && out.length < MAX_SCRIPTS; i += 1) {
    const parsed = sanitizeFolderScript(list[i], i, forcedSource);
    if (!parsed) continue;
    let id = parsed.id;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${parsed.id}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);
    out.push({ ...parsed, id });
  }
  return out;
}

export function sanitizeDefaultAgent(raw: unknown): FolderDefaultAgent | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const model =
    typeof obj.model === "string" && obj.model.trim()
      ? obj.model.trim().slice(0, 120)
      : undefined;
  if (obj.kind === "harness" && typeof obj.harnessId === "string" && VALID_HARNESS_IDS.has(obj.harnessId as ProfileHarnessId)) {
    return { kind: "harness", harnessId: obj.harnessId as ProfileHarnessId, ...(model ? { model } : {}) };
  }
  if (obj.kind === "profile" && typeof obj.profileId === "string" && obj.profileId.trim()) {
    return { kind: "profile", profileId: obj.profileId.trim().slice(0, 120), ...(model ? { model } : {}) };
  }
  if (obj.kind === "custom" && typeof obj.customAgentId === "string" && obj.customAgentId.trim()) {
    return { kind: "custom", customAgentId: obj.customAgentId.trim().slice(0, 120) };
  }
  return null;
}

export function sanitizeLocalFolderSettings(raw: unknown): LocalFolderSettings {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const out: LocalFolderSettings = {};
  if (obj.defaultAgent === null) out.defaultAgent = null;
  else if (obj.defaultAgent !== undefined) {
    const parsed = sanitizeDefaultAgent(obj.defaultAgent);
    if (parsed) out.defaultAgent = parsed;
  }
  if (obj.workspaceMode === "local" || obj.workspaceMode === "worktree") {
    out.workspaceMode = obj.workspaceMode;
  }
  if (obj.baseBranch === null) out.baseBranch = null;
  else if (typeof obj.baseBranch === "string") {
    const cleanBranch = sanitizeBaseBranch(obj.baseBranch);
    if (cleanBranch) {
      out.baseBranch = cleanBranch;
    }
  }
  if (obj.copyFiles === null) out.copyFiles = null;
  else if (Array.isArray(obj.copyFiles)) {
    out.copyFiles = sanitizeCopyFiles(obj.copyFiles);
  }
  if (obj.scripts === null) out.scripts = null;
  else if (Array.isArray(obj.scripts)) {
    out.scripts = sanitizeFolderScripts(obj.scripts, "local");
  }
  if (typeof obj.autoSetupWorktrees === "boolean") out.autoSetupWorktrees = obj.autoSetupWorktrees;
  if (typeof obj.waitForSetupBeforeAgent === "boolean") out.waitForSetupBeforeAgent = obj.waitForSetupBeforeAgent;
  if (typeof obj.openDefaultAgentOnWorktree === "boolean") out.openDefaultAgentOnWorktree = obj.openDefaultAgentOnWorktree;
  if (typeof obj.updatedAt === "string") out.updatedAt = obj.updatedAt;
  return out;
}

/**
 * Parse `.worktreeinclude` (Claude Code standard: one relative pattern per line, `#` comments).
 */
export function parseWorktreeInclude(content: string): string[] {
  const lines = content.split(/\r?\n/);
  const patterns: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    patterns.push(line);
  }
  return sanitizeCopyFiles(patterns);
}

/** Parse `<repo>/.feynest.json`. */
export function parseFeynestRepoConfig(rawJson: string): { config: RepoFolderConfig; warnings: string[] } {
  const warnings: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { config: {}, warnings: [".feynest.json contains invalid JSON"] };
  }
  if (!parsed || typeof parsed !== "object") {
    return { config: {}, warnings: [".feynest.json root must be an object"] };
  }
  const obj = parsed as Record<string, unknown>;
  const config: RepoFolderConfig = { version: 1 };
  const agent = sanitizeDefaultAgent(obj.defaultAgent);
  if (agent) config.defaultAgent = agent;
  if (obj.workspaceMode === "local" || obj.workspaceMode === "worktree") {
    config.workspaceMode = obj.workspaceMode;
  }
  if (typeof obj.baseBranch === "string") {
    const cleanBranch = sanitizeBaseBranch(obj.baseBranch);
    if (cleanBranch) {
      config.baseBranch = cleanBranch;
    } else if (obj.baseBranch.trim()) {
      warnings.push("Ignored invalid baseBranch in .feynest.json");
    }
  }
  if (Array.isArray(obj.copyFiles)) {
    config.copyFiles = sanitizeCopyFiles(obj.copyFiles);
  }
  if (Array.isArray(obj.scripts)) {
    config.scripts = sanitizeFolderScripts(obj.scripts, "feynest");
  }
  if (typeof obj.autoSetupWorktrees === "boolean") config.autoSetupWorktrees = obj.autoSetupWorktrees;
  if (typeof obj.waitForSetupBeforeAgent === "boolean") config.waitForSetupBeforeAgent = obj.waitForSetupBeforeAgent;
  if (typeof obj.openDefaultAgentOnWorktree === "boolean") config.openDefaultAgentOnWorktree = obj.openDefaultAgentOnWorktree;
  return { config, warnings };
}

/** Parse Conductor's `conductor.json` ({ scripts: { setup, run, archive }, copyFiles? }). */
export function parseConductorConfig(rawJson: string): { config: RepoFolderConfig; warnings: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { config: {}, warnings: ["conductor.json contains invalid JSON"] };
  }
  if (!parsed || typeof parsed !== "object") return { config: {}, warnings: [] };
  const obj = parsed as Record<string, unknown>;
  const scriptsObj = obj.scripts && typeof obj.scripts === "object" ? (obj.scripts as Record<string, unknown>) : {};
  const scripts: FolderScript[] = [];
  if (typeof scriptsObj.setup === "string" && scriptsObj.setup.trim()) {
    scripts.push({
      id: "setup",
      name: "Setup",
      command: scriptsObj.setup.trim().slice(0, MAX_COMMAND_LEN),
      kind: "setup",
      runOnWorktreeCreate: true,
      waitBeforeAgent: true,
      source: "conductor",
    });
  }
  if (typeof scriptsObj.run === "string" && scriptsObj.run.trim()) {
    scripts.push({
      id: "dev",
      name: "Run",
      command: scriptsObj.run.trim().slice(0, MAX_COMMAND_LEN),
      kind: "dev",
      openBrowserUrl: "http://localhost:$FEYNEST_PORT",
      source: "conductor",
    });
  }
  if (typeof scriptsObj.archive === "string" && scriptsObj.archive.trim()) {
    scripts.push({
      id: "archive",
      name: "Archive",
      command: scriptsObj.archive.trim().slice(0, MAX_COMMAND_LEN),
      kind: "archive",
      runOnWorktreeArchive: true,
      source: "conductor",
    });
  }
  return {
    config: {
      ...(scripts.length > 0 ? { scripts } : {}),
    },
    warnings: [],
  };
}

/** Parse Cursor's `.cursor/worktrees.json` ({ "setup-worktree-unix" | "setup-worktree": string[] | string }). */
export function parseCursorWorktreesConfig(rawJson: string): { config: RepoFolderConfig; warnings: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { config: {}, warnings: [".cursor/worktrees.json contains invalid JSON"] };
  }
  if (!parsed || typeof parsed !== "object") return { config: {}, warnings: [] };
  const obj = parsed as Record<string, unknown>;
  const rawSteps = obj["setup-worktree-unix"] ?? obj["setup-worktree"];
  let command = "";
  if (typeof rawSteps === "string") {
    command = rawSteps.trim();
  } else if (Array.isArray(rawSteps)) {
    command = rawSteps
      .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      .map((s) => s.trim())
      .join(" && ");
  }
  if (!command) return { config: {}, warnings: [] };
  // Rewrite Cursor's $ROOT_WORKTREE_PATH variable to our portable $FEYNEST_ROOT_PATH
  const adapted = command.replace(/\$ROOT_WORKTREE_PATH\b/g, "$FEYNEST_ROOT_PATH");
  return {
    config: {
      scripts: [
        {
          id: "setup",
          name: "Setup",
          command: adapted.slice(0, MAX_COMMAND_LEN),
          kind: "setup",
          runOnWorktreeCreate: true,
          waitBeforeAgent: true,
        },
      ],
    },
    warnings: [],
  };
}

/** Parse T3 Code's `t3.json` ({ scripts: [{ name, command, runOnWorktreeCreate, async? }] }). */
export function parseT3Config(rawJson: string): { config: RepoFolderConfig; warnings: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { config: {}, warnings: ["t3.json contains invalid JSON"] };
  }
  if (!parsed || typeof parsed !== "object") return { config: {}, warnings: [] };
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.scripts)) return { config: {}, warnings: [] };
  const mapped = obj.scripts.map((entry) => {
    if (!entry || typeof entry !== "object") return null;
    const item = entry as Record<string, unknown>;
    return {
      ...item,
      waitBeforeAgent:
        typeof item.async === "boolean"
          ? !item.async
          : item.runOnWorktreeCreate === true
            ? true
            : undefined,
    };
  });
  return {
    config: {
      scripts: sanitizeFolderScripts(mapped, "t3"),
    },
    warnings: [],
  };
}

/**
 * Lightweight, zero-dependency parser for Codex Desktop's `.codex/environments/environment.toml`.
 * Supports `[setup] script = "..."` (or `"""..."""`) and `[[actions]] name/command`.
 */
export function parseCodexEnvironmentToml(rawToml: string): { config: RepoFolderConfig; warnings: string[] } {
  const scripts: FolderScript[] = [];
  const lines = rawToml.split(/\r?\n/);
  let section: "root" | "setup" | "action" | "other" = "root";
  let currentAction: { name?: string; command?: string } | null = null;

  const flushAction = () => {
    if (currentAction?.name && currentAction?.command) {
      const idx = scripts.length;
      const sanitized = sanitizeFolderScript(
        { name: currentAction.name, command: currentAction.command },
        idx,
        "codex",
      );
      if (sanitized) scripts.push(sanitized);
    }
    currentAction = null;
  };

  let inMultiline: { target: "setup" | "action-command"; buf: string[] } | null = null;

  for (const rawLine of lines) {
    if (inMultiline) {
      const endIdx = rawLine.indexOf('"""');
      if (endIdx >= 0) {
        inMultiline.buf.push(rawLine.slice(0, endIdx));
        const val = inMultiline.buf.join("\n").trim();
        if (inMultiline.target === "setup" && val) {
          scripts.push({
            id: "setup",
            name: "Setup",
            command: val.slice(0, MAX_COMMAND_LEN),
            kind: "setup",
            runOnWorktreeCreate: true,
            waitBeforeAgent: true,
            source: "codex",
          });
        } else if (inMultiline.target === "action-command" && currentAction) {
          currentAction.command = val;
        }
        inMultiline = null;
      } else {
        inMultiline.buf.push(rawLine);
      }
      continue;
    }

    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    if (line === "[[actions]]") {
      flushAction();
      section = "action";
      currentAction = {};
      continue;
    }
    if (line.startsWith("[")) {
      flushAction();
      if (line === "[setup]" || line === "[setup.darwin]") {
        section = "setup";
      } else {
        section = "other";
      }
      continue;
    }

    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const valRaw = line.slice(eq + 1).trim();

    if (valRaw.startsWith('"""')) {
      const rest = valRaw.slice(3);
      const endIdx = rest.indexOf('"""');
      if (endIdx >= 0) {
        const val = rest.slice(0, endIdx).trim();
        if (section === "setup" && key === "script" && val) {
          scripts.push({
            id: "setup",
            name: "Setup",
            command: val.slice(0, MAX_COMMAND_LEN),
            kind: "setup",
            runOnWorktreeCreate: true,
            waitBeforeAgent: true,
            source: "codex",
          });
        } else if (section === "action" && key === "command" && currentAction) {
          currentAction.command = val;
        }
      } else if (section === "setup" && key === "script") {
        inMultiline = { target: "setup", buf: [rest] };
      } else if (section === "action" && key === "command") {
        inMultiline = { target: "action-command", buf: [rest] };
      }
      continue;
    }

    const unquoted =
      (valRaw.startsWith('"') && valRaw.endsWith('"')) ||
      (valRaw.startsWith("'") && valRaw.endsWith("'"))
        ? valRaw.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, "\n")
        : valRaw;

    if (section === "setup" && key === "script" && unquoted.trim()) {
      scripts.push({
        id: "setup",
        name: "Setup",
        command: unquoted.trim().slice(0, MAX_COMMAND_LEN),
        kind: "setup",
        runOnWorktreeCreate: true,
        waitBeforeAgent: true,
        source: "codex",
      });
    } else if (section === "action" && currentAction) {
      if (key === "name") currentAction.name = unquoted.trim();
      else if (key === "command") currentAction.command = unquoted.trim();
    }
  }
  flushAction();

  return {
    config: scripts.length > 0 ? { scripts } : {},
    warnings: [],
  };
}

/**
 * Auto-detect common project scripts from package.json contents + lockfile info.
 */
export function detectPackageJsonScripts(
  rawPackageJson: string,
  packageManager: "pnpm" | "yarn" | "bun" | "npm",
): { scripts: FolderScript[]; devUrl: string | null } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawPackageJson);
  } catch {
    return { scripts: [], devUrl: null };
  }
  if (!parsed || typeof parsed !== "object") return { scripts: [], devUrl: null };
  const pkg = parsed as Record<string, unknown>;
  const rawScripts =
    pkg.scripts && typeof pkg.scripts === "object"
      ? (pkg.scripts as Record<string, unknown>)
      : {};
  const deps = {
    ...(pkg.dependencies && typeof pkg.dependencies === "object" ? (pkg.dependencies as Record<string, unknown>) : {}),
    ...(pkg.devDependencies && typeof pkg.devDependencies === "object" ? (pkg.devDependencies as Record<string, unknown>) : {}),
  };

  const runPrefix =
    packageManager === "npm" ? "npm run" : packageManager;
  const installCmd =
    packageManager === "pnpm"
      ? "pnpm install --frozen-lockfile || pnpm install"
      : packageManager === "yarn"
        ? "yarn install"
        : packageManager === "bun"
          ? "bun install"
          : "npm install";

  // Only attach a `$FEYNEST_PORT` preview URL when the framework honors `$PORT`
  // or the dev script explicitly references `$FEYNEST_PORT` / `$PORT` (Vite ignores `$PORT` by default).
  const devKey = typeof rawScripts.dev === "string" ? "dev" : typeof rawScripts.start === "string" ? "start" : null;
  const devRawCmd = devKey && typeof rawScripts[devKey] === "string" ? (rawScripts[devKey] as string) : "";
  const honorsPortEnv =
    "next" in deps ||
    "nuxt" in deps ||
    "react-scripts" in deps ||
    /\$\{?(?:FEYNEST_PORT|CONDUCTOR_PORT|PORT)\b/.test(devRawCmd);
  const devUrl: string | null = honorsPortEnv ? "http://localhost:$FEYNEST_PORT" : null;

  const out: FolderScript[] = [
    {
      id: "setup",
      name: "Setup",
      command: installCmd,
      kind: "setup",
      runOnWorktreeCreate: true,
      waitBeforeAgent: true,
      source: "detected",
    },
  ];

  if (devKey) {
    out.push({
      id: "dev",
      name: "Dev",
      command: `${runPrefix} ${devKey}`,
      kind: "dev",
      ...(devUrl ? { openBrowserUrl: devUrl } : {}),
      source: "detected",
    });
  }
  const testKey =
    // npm init's own placeholder only ever fails.
    typeof rawScripts.test === "string" && !/no test specified/i.test(rawScripts.test)
      ? "test"
      : typeof rawScripts["test:bounded"] === "string"
        ? "test:bounded"
        : null;
  if (testKey) {
    out.push({
      id: "test",
      name: "Test",
      command: `${runPrefix} ${testKey}`,
      kind: "test",
      source: "detected",
    });
  }
  if (typeof rawScripts.build === "string") {
    out.push({
      id: "build",
      name: "Build",
      command: `${runPrefix} build`,
      kind: "build",
      source: "detected",
    });
  }
  if (typeof rawScripts.typecheck === "string") {
    out.push({
      id: "typecheck",
      name: "Typecheck",
      command: `${runPrefix} typecheck`,
      kind: "build",
      source: "detected",
    });
  }

  return { scripts: out, devUrl };
}

/**
 * Compute a stable trust hash over all non-local scripts (repo-config AND detected).
 * Any change to a script's command or lifecycle trigger invalidates trust.
 * In Electron main, pass a SHA-256 `hashFn` so the trust hash is cryptographically strong.
 */
export function computeRepoScriptsTrustHash(
  format: RepoConfigFormat | null,
  scripts: readonly FolderScript[],
  hashFn: TrustHashFn = hashStringDeterministic,
): string | null {
  const gatedScripts = scripts.filter((s) => scriptRequiresTrust(s));
  if (gatedScripts.length === 0) return null;
  const canonical = JSON.stringify({
    format: format ?? "detected",
    scripts: [...gatedScripts]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((s) => ({
        id: s.id,
        name: s.name,
        kind: s.kind,
        source: s.source ?? "unknown",
        command: s.command,
        openBrowserUrl: s.openBrowserUrl ?? "",
        runOnWorktreeCreate: Boolean(s.runOnWorktreeCreate),
        runOnWorktreeArchive: Boolean(s.runOnWorktreeArchive),
      })),
  });
  return hashFn(canonical);
}

/**
 * Resolve the effective folder configuration using clean precedence:
 *   1. Local Override (~/.feynest/folder-settings.json)
 *   2. Repo Config (.feynest.json > conductor.json > .cursor/worktrees.json > t3.json > .codex/environments/environment.toml)
 *   3. .worktreeinclude (merged into copyFiles unless overridden locally)
 *   4. Auto-detected scripts & .env* files (fallback when neither local nor repo defines them)
 */
export function resolveEffectiveFolderConfig(params: {
  folderPath: string;
  localOverride: LocalFolderSettings | null;
  repoConfigResult: ParsedRepoConfigResult | null;
  worktreeIncludePatterns: string[];
  detected: DetectedRepoInfo;
  trustedHash: string | null;
  hashTrust?: TrustHashFn;
}): EffectiveFolderConfig {
  const {
    folderPath,
    localOverride,
    repoConfigResult,
    worktreeIncludePatterns,
    detected,
    trustedHash,
    hashTrust,
  } = params;
  const repo = repoConfigResult?.config ?? null;
  const repoFormat = repoConfigResult?.format ?? null;

  const defaultAgent =
    localOverride?.defaultAgent !== undefined
      ? localOverride.defaultAgent
      : repo?.defaultAgent ?? null;

  const workspaceMode: FolderWorkspaceMode =
    localOverride?.workspaceMode ?? repo?.workspaceMode ?? "local";

  const baseBranch =
    localOverride?.baseBranch !== undefined
      ? localOverride.baseBranch
      : repo?.baseBranch ?? null;

  let copyFiles: string[];
  if (localOverride?.copyFiles !== undefined && localOverride.copyFiles !== null) {
    copyFiles = sanitizeCopyFiles(localOverride.copyFiles);
  } else {
    const mergedRepoCopy = sanitizeCopyFiles([
      ...(repo?.copyFiles ?? []),
      ...worktreeIncludePatterns,
    ]);
    copyFiles =
      mergedRepoCopy.length > 0
        ? mergedRepoCopy
        : sanitizeCopyFiles(detected.detectedCopyFiles);
  }

  let scripts: FolderScript[];
  if (localOverride?.scripts !== undefined && localOverride.scripts !== null) {
    scripts = sanitizeFolderScripts(localOverride.scripts, "local");
  } else if (repo?.scripts && repo.scripts.length > 0) {
    scripts = sanitizeFolderScripts(repo.scripts, repoFormat ?? "feynest");
  } else {
    scripts = sanitizeFolderScripts(detected.detectedScripts, "detected");
  }

  const autoSetupWorktrees =
    localOverride?.autoSetupWorktrees ??
    repo?.autoSetupWorktrees ??
    true;

  const waitForSetupBeforeAgent =
    localOverride?.waitForSetupBeforeAgent ??
    repo?.waitForSetupBeforeAgent ??
    true;

  const openDefaultAgentOnWorktree =
    localOverride?.openDefaultAgentOnWorktree ??
    repo?.openDefaultAgentOnWorktree ??
    true;

  const repoScriptsHash = computeRepoScriptsTrustHash(repoFormat, scripts, hashTrust);
  const repoScriptsTrusted =
    repoScriptsHash === null || (trustedHash !== null && trustedHash === repoScriptsHash);

  const hasLocalOverride =
    localOverride !== null &&
    Object.keys(localOverride).some((k) => k !== "updatedAt" && (localOverride as Record<string, unknown>)[k] !== undefined);

  return {
    folderPath,
    defaultAgent,
    workspaceMode,
    baseBranch,
    copyFiles,
    scripts,
    autoSetupWorktrees,
    waitForSetupBeforeAgent,
    openDefaultAgentOnWorktree,
    hasLocalOverride,
    repoConfigFormat: repoFormat,
    repoConfigPath: repoConfigResult?.filePath ?? null,
    hasWorktreeInclude: worktreeIncludePatterns.length > 0,
    repoScriptsHash,
    repoScriptsTrusted,
    detected,
    localOverride,
    repoConfig: repo,
  };
}

/** Build a clean JSON object ready to write to `<repo>/.feynest.json`. */
export function buildExportableRepoConfig(effective: EffectiveFolderConfig): RepoFolderConfig {
  const out: RepoFolderConfig = { version: 1 };
  if (effective.defaultAgent) out.defaultAgent = effective.defaultAgent;
  if (effective.workspaceMode !== "local") out.workspaceMode = effective.workspaceMode;
  if (effective.baseBranch) out.baseBranch = effective.baseBranch;
  if (effective.copyFiles.length > 0) out.copyFiles = [...effective.copyFiles];
  if (effective.scripts.length > 0) {
    out.scripts = effective.scripts.map(({ source: _source, ...rest }) => rest);
  }
  out.autoSetupWorktrees = effective.autoSetupWorktrees;
  out.waitForSetupBeforeAgent = effective.waitForSetupBeforeAgent;
  out.openDefaultAgentOnWorktree = effective.openDefaultAgentOnWorktree;
  return out;
}
