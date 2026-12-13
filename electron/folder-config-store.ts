import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomically } from "./agent-launch";
import {
  buildExportableRepoConfig,
  computeRepoScriptsTrustHash,
  detectPackageJsonScripts,
  normalizeFolderKey,
  parseCodexEnvironmentToml,
  parseConductorConfig,
  parseCursorWorktreesConfig,
  parseFeynestRepoConfig,
  parseT3Config,
  parseWorktreeInclude,
  resolveEffectiveFolderConfig,
  sanitizeCopyFiles,
  sanitizeLocalFolderSettings,
  scriptRequiresTrust,
  type DetectedRepoInfo,
  type EffectiveFolderConfig,
  type FolderScript,
  type LocalFolderSettings,
  type ParsedRepoConfigResult,
  type RepoConfigFormat,
} from "../shared/folder-config";

const fsp = fs.promises;

function sha256TrustHash(canonicalPayload: string): string {
  return `sha256:${crypto.createHash("sha256").update(canonicalPayload, "utf-8").digest("hex")}`;
}

/**
 * Main-process store for Per-Folder Settings, Universal Repo Config reading
 * (.feynest.json, conductor.json, .cursor/worktrees.json, t3.json,
 * .codex/environments/environment.toml, .worktreeinclude), zero-config project
 * script detection, and content-hash trust verification.
 *
 * Persisted to `${FEYNEST_DIR}/folder-settings.json` with `0o600` permissions.
 */

const MAX_CONFIG_FILE_BYTES = 128 * 1024;
const STORE_VERSION = 1;

interface StoredFolderSettingsFile {
  version: number;
  folders: Record<string, LocalFolderSettings>;
  /** Map of normalized canonical folder path -> trusted repoScriptsHash. */
  trustedRepoHashes: Record<string, string>;
}

export interface FolderConfigStoreOptions {
  filePath: string;
}

export interface ScriptExecutionResolution {
  script: FolderScript;
  requiresTrust: boolean;
  repoConfigFormat: RepoConfigFormat | null;
  repoConfigPath: string | null;
  repoScriptsHash: string | null;
  effective: EffectiveFolderConfig;
}

function isInsideFolderRoot(rootReal: string, candidateReal: string): boolean {
  if (candidateReal === rootReal) return true;
  const prefix = rootReal.endsWith(path.sep) ? rootReal : `${rootReal}${path.sep}`;
  return candidateReal.startsWith(prefix);
}

/**
 * Safely read a small text config file INSIDE `folderRoot`.
 * Refuses symlinks (both on the file itself and via symlinked parent directories
 * escaping `folderRoot`) so a malicious repository cannot read external files
 * (e.g. `.worktreeinclude` symlinked to `~/.aws/credentials`).
 */
async function readSmallTextFileAsync(folderRoot: string, filePath: string): Promise<string | null> {
  try {
    const lstat = await fsp.lstat(filePath);
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > MAX_CONFIG_FILE_BYTES) {
      return null;
    }
    const [rootReal, fileReal] = await Promise.all([
      fsp.realpath(path.resolve(folderRoot)),
      fsp.realpath(filePath),
    ]);
    if (!isInsideFolderRoot(rootReal, fileReal)) return null;
    return await fsp.readFile(fileReal, "utf-8");
  } catch {
    return null;
  }
}

async function pathExistsAsync(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function canonicalFolderPathAsync(rawPath: string): Promise<string> {
  const resolved = path.resolve(rawPath);
  try {
    return normalizeFolderKey(await fsp.realpath(resolved));
  } catch {
    return normalizeFolderKey(resolved);
  }
}

function readSmallTextFile(folderRoot: string, filePath: string): string | null {
  try {
    const lstat = fs.lstatSync(filePath);
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > MAX_CONFIG_FILE_BYTES) {
      return null;
    }
    const rootReal = fs.realpathSync(path.resolve(folderRoot));
    const fileReal = fs.realpathSync(filePath);
    if (!isInsideFolderRoot(rootReal, fileReal)) return null;
    return fs.readFileSync(fileReal, "utf-8");
  } catch {
    return null;
  }
}

function normalizeCommandForLaunderingCheck(cmd: string): string {
  return cmd
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim()
    .replace(/[;\s]+$/g, "");
}

function canonicalFolderPath(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  try {
    return normalizeFolderKey(fs.realpathSync(resolved));
  } catch {
    return normalizeFolderKey(resolved);
  }
}

const REPO_CONFIG_CANDIDATES: ReadonlyArray<{
  format: RepoConfigFormat;
  relPath: string;
  parse: (raw: string) => { config: ReturnType<typeof parseFeynestRepoConfig>["config"]; warnings: string[] };
}> = [
  { format: "feynest", relPath: ".feynest.json", parse: parseFeynestRepoConfig },
  { format: "conductor", relPath: "conductor.json", parse: parseConductorConfig },
  { format: "cursor", relPath: path.join(".cursor", "worktrees.json"), parse: parseCursorWorktreesConfig },
  { format: "t3", relPath: "t3.json", parse: parseT3Config },
  {
    format: "codex",
    relPath: path.join(".codex", "environments", "environment.toml"),
    parse: parseCodexEnvironmentToml,
  },
];

const ENV_COPY_CANDIDATES = [
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.test.local",
] as const;

export class FolderConfigStore {
  private readonly filePath: string;
  private folders = new Map<string, LocalFolderSettings>();
  private trustedRepoHashes = new Map<string, string>();
  private loaded = false;

  constructor(options: FolderConfigStoreOptions) {
    this.filePath = options.filePath;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as Partial<StoredFolderSettingsFile>;
      if (parsed && typeof parsed === "object") {
        if (parsed.folders && typeof parsed.folders === "object") {
          for (const [k, v] of Object.entries(parsed.folders)) {
            const key = normalizeFolderKey(k);
            if (!key) continue;
            this.folders.set(key, sanitizeLocalFolderSettings(v));
          }
        }
        if (parsed.trustedRepoHashes && typeof parsed.trustedRepoHashes === "object") {
          for (const [k, v] of Object.entries(parsed.trustedRepoHashes)) {
            const key = normalizeFolderKey(k);
            if (key && typeof v === "string" && v.length > 0 && v.length <= 128) {
              this.trustedRepoHashes.set(key, v);
            }
          }
        }
      }
    } catch (err) {
      console.error("[folder-config] Failed to load folder-settings.json:", err);
    }
  }

  private persist(): void {
    const foldersObj: Record<string, LocalFolderSettings> = {};
    for (const [k, v] of this.folders.entries()) {
      foldersObj[k] = v;
    }
    const trustedObj: Record<string, string> = {};
    for (const [k, v] of this.trustedRepoHashes.entries()) {
      trustedObj[k] = v;
    }
    const payload: StoredFolderSettingsFile = {
      version: STORE_VERSION,
      folders: foldersObj,
      trustedRepoHashes: trustedObj,
    };
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileAtomically(this.filePath, JSON.stringify(payload, null, 2) + "\n");
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // Windows / non-POSIX filesystems
    }
  }

  private readRepoConfig(folderPath: string): ParsedRepoConfigResult | null {
    for (const candidate of REPO_CONFIG_CANDIDATES) {
      const fullPath = path.join(folderPath, candidate.relPath);
      const raw = readSmallTextFile(folderPath, fullPath);
      if (raw === null) continue;
      const { config, warnings } = candidate.parse(raw);
      return {
        format: candidate.format,
        filePath: fullPath,
        config,
        warnings,
      };
    }
    return null;
  }

  private readWorktreeInclude(folderPath: string): string[] {
    const raw = readSmallTextFile(folderPath, path.join(folderPath, ".worktreeinclude"));
    if (raw === null) return [];
    return parseWorktreeInclude(raw);
  }

  /**
   * Zero-config repo inspection: detects package manager + common scripts and
   * existing local `.env*` filenames (never reads `.env` contents).
   */
  detectRepoInfo(folderPath: string): DetectedRepoInfo {
    const resolved = path.resolve(folderPath);
    const detectedCopyFiles: string[] = [];
    for (const name of ENV_COPY_CANDIDATES) {
      try {
        const st = fs.lstatSync(path.join(resolved, name));
        if (st.isFile()) detectedCopyFiles.push(name);
      } catch {
        // file not present
      }
    }

    const pkgRaw = readSmallTextFile(resolved, path.join(resolved, "package.json"));
    if (pkgRaw !== null) {
      let pm: "pnpm" | "yarn" | "bun" | "npm" = "npm";
      if (fs.existsSync(path.join(resolved, "pnpm-lock.yaml"))) pm = "pnpm";
      else if (fs.existsSync(path.join(resolved, "yarn.lock"))) pm = "yarn";
      else if (
        fs.existsSync(path.join(resolved, "bun.lockb")) ||
        fs.existsSync(path.join(resolved, "bun.lock"))
      ) {
        pm = "bun";
      }
      const { scripts, devUrl } = detectPackageJsonScripts(pkgRaw, pm);
      return {
        packageManager: pm,
        detectedScripts: scripts,
        detectedCopyFiles: sanitizeCopyFiles(detectedCopyFiles),
        detectedDevUrl: devUrl,
      };
    }

    const scripts: FolderScript[] = [];
    if (fs.existsSync(path.join(resolved, "pyproject.toml"))) {
      const hasUv = fs.existsSync(path.join(resolved, "uv.lock"));
      scripts.push({
        id: "setup",
        name: "Setup",
        command: hasUv ? "uv sync" : "pip install -e .",
        kind: "setup",
        runOnWorktreeCreate: true,
        waitBeforeAgent: true,
        source: "detected",
      });
      scripts.push({
        id: "test",
        name: "Test",
        command: hasUv ? "uv run pytest" : "pytest",
        kind: "test",
        source: "detected",
      });
    } else if (fs.existsSync(path.join(resolved, "Cargo.toml"))) {
      scripts.push({
        id: "test",
        name: "Test",
        command: "cargo test",
        kind: "test",
        source: "detected",
      });
      scripts.push({
        id: "build",
        name: "Build",
        command: "cargo build",
        kind: "build",
        source: "detected",
      });
    } else if (fs.existsSync(path.join(resolved, "go.mod"))) {
      scripts.push({
        id: "test",
        name: "Test",
        command: "go test ./...",
        kind: "test",
        source: "detected",
      });
      scripts.push({
        id: "build",
        name: "Build",
        command: "go build ./...",
        kind: "build",
        source: "detected",
      });
    }

    return {
      packageManager: null,
      detectedScripts: scripts,
      detectedCopyFiles: sanitizeCopyFiles(detectedCopyFiles),
      detectedDevUrl: null,
    };
  }

  private async readRepoConfigAsync(folderPath: string): Promise<ParsedRepoConfigResult | null> {
    for (const candidate of REPO_CONFIG_CANDIDATES) {
      const fullPath = path.join(folderPath, candidate.relPath);
      const raw = await readSmallTextFileAsync(folderPath, fullPath);
      if (raw === null) continue;
      const { config, warnings } = candidate.parse(raw);
      return {
        format: candidate.format,
        filePath: fullPath,
        config,
        warnings,
      };
    }
    return null;
  }

  private async readWorktreeIncludeAsync(folderPath: string): Promise<string[]> {
    const raw = await readSmallTextFileAsync(folderPath, path.join(folderPath, ".worktreeinclude"));
    if (raw === null) return [];
    return parseWorktreeInclude(raw);
  }

  async detectRepoInfoAsync(folderPath: string): Promise<DetectedRepoInfo> {
    const resolved = path.resolve(folderPath);
    const detectedCopyFiles: string[] = [];
    for (const name of ENV_COPY_CANDIDATES) {
      try {
        const st = await fsp.lstat(path.join(resolved, name));
        if (st.isFile()) detectedCopyFiles.push(name);
      } catch {
        // file not present
      }
    }

    const pkgRaw = await readSmallTextFileAsync(resolved, path.join(resolved, "package.json"));
    if (pkgRaw !== null) {
      let pm: "pnpm" | "yarn" | "bun" | "npm" = "npm";
      if (await pathExistsAsync(path.join(resolved, "pnpm-lock.yaml"))) pm = "pnpm";
      else if (await pathExistsAsync(path.join(resolved, "yarn.lock"))) pm = "yarn";
      else if (
        (await pathExistsAsync(path.join(resolved, "bun.lockb"))) ||
        (await pathExistsAsync(path.join(resolved, "bun.lock")))
      ) {
        pm = "bun";
      }
      const { scripts, devUrl } = detectPackageJsonScripts(pkgRaw, pm);
      return {
        packageManager: pm,
        detectedScripts: scripts,
        detectedCopyFiles: sanitizeCopyFiles(detectedCopyFiles),
        detectedDevUrl: devUrl,
      };
    }

    const scripts: FolderScript[] = [];
    if (await pathExistsAsync(path.join(resolved, "pyproject.toml"))) {
      const hasUv = await pathExistsAsync(path.join(resolved, "uv.lock"));
      scripts.push({
        id: "setup",
        name: "Setup",
        command: hasUv ? "uv sync" : "pip install -e .",
        kind: "setup",
        runOnWorktreeCreate: true,
        waitBeforeAgent: true,
        source: "detected",
      });
      scripts.push({
        id: "test",
        name: "Test",
        command: hasUv ? "uv run pytest" : "pytest",
        kind: "test",
        source: "detected",
      });
    } else if (await pathExistsAsync(path.join(resolved, "Cargo.toml"))) {
      scripts.push({
        id: "test",
        name: "Test",
        command: "cargo test",
        kind: "test",
        source: "detected",
      });
      scripts.push({
        id: "build",
        name: "Build",
        command: "cargo build",
        kind: "build",
        source: "detected",
      });
    } else if (await pathExistsAsync(path.join(resolved, "go.mod"))) {
      scripts.push({
        id: "test",
        name: "Test",
        command: "go test ./...",
        kind: "test",
        source: "detected",
      });
      scripts.push({
        id: "build",
        name: "Build",
        command: "go build ./...",
        kind: "build",
        source: "detected",
      });
    }

    return {
      packageManager: null,
      detectedScripts: scripts,
      detectedCopyFiles: sanitizeCopyFiles(detectedCopyFiles),
      detectedDevUrl: null,
    };
  }

  async getEffectiveConfigAsync(folderPath: string): Promise<EffectiveFolderConfig> {
    this.ensureLoaded();
    const resolved = path.resolve(folderPath);
    const [key, repoConfigResult, worktreeIncludePatterns, detected] = await Promise.all([
      canonicalFolderPathAsync(resolved),
      this.readRepoConfigAsync(resolved),
      this.readWorktreeIncludeAsync(resolved),
      this.detectRepoInfoAsync(resolved),
    ]);
    const localOverride =
      this.folders.get(key) ?? this.folders.get(normalizeFolderKey(resolved)) ?? null;
    const trustedHash = this.trustedRepoHashes.get(key) ?? null;

    return resolveEffectiveFolderConfig({
      folderPath: resolved,
      localOverride,
      repoConfigResult,
      worktreeIncludePatterns,
      detected,
      trustedHash,
      hashTrust: sha256TrustHash,
    });
  }

  getEffectiveConfig(folderPath: string): EffectiveFolderConfig {
    this.ensureLoaded();
    const resolved = path.resolve(folderPath);
    const key = canonicalFolderPath(resolved);
    const localOverride = this.folders.get(key) ?? this.folders.get(normalizeFolderKey(resolved)) ?? null;
    const repoConfigResult = this.readRepoConfig(resolved);
    const worktreeIncludePatterns = this.readWorktreeInclude(resolved);
    const detected = this.detectRepoInfo(resolved);
    const trustedHash = this.trustedRepoHashes.get(key) ?? null;

    return resolveEffectiveFolderConfig({
      folderPath: resolved,
      localOverride,
      repoConfigResult,
      worktreeIncludePatterns,
      detected,
      trustedHash,
      hashTrust: sha256TrustHash,
    });
  }

  saveLocalSettings(folderPath: string, settings: LocalFolderSettings): EffectiveFolderConfig {
    this.ensureLoaded();
    const resolved = path.resolve(folderPath);
    const key = canonicalFolderPath(resolved);
    const sanitized = sanitizeLocalFolderSettings(settings);

    // Prevent laundering untrusted repo/detected scripts into `source: "local"` without review.
    if (Array.isArray(sanitized.scripts) && sanitized.scripts.length > 0) {
      const current = this.getEffectiveConfig(resolved);
      if (current.repoScriptsHash && !current.repoScriptsTrusted) {
        const untrustedCommands = new Set(
          current.scripts
            .filter(scriptRequiresTrust)
            .map((s) => normalizeCommandForLaunderingCheck(s.command)),
        );
        const carriesUntrusted = sanitized.scripts.some((s) =>
          untrustedCommands.has(normalizeCommandForLaunderingCheck(s.command)),
        );
        if (carriesUntrusted) {
          throw new Error(
            "Review and trust repository scripts before editing or saving them as local actions.",
          );
        }
      }
    }

    sanitized.updatedAt = new Date().toISOString();
    this.folders.set(key, sanitized);
    this.persist();
    return this.getEffectiveConfig(resolved);
  }

  async saveLocalSettingsAsync(
    folderPath: string,
    settings: LocalFolderSettings,
  ): Promise<EffectiveFolderConfig> {
    this.ensureLoaded();
    const resolved = path.resolve(folderPath);
    const key = await canonicalFolderPathAsync(resolved);
    const sanitized = sanitizeLocalFolderSettings(settings);

    if (Array.isArray(sanitized.scripts) && sanitized.scripts.length > 0) {
      const current = await this.getEffectiveConfigAsync(resolved);
      if (current.repoScriptsHash && !current.repoScriptsTrusted) {
        const untrustedCommands = new Set(
          current.scripts
            .filter(scriptRequiresTrust)
            .map((s) => normalizeCommandForLaunderingCheck(s.command)),
        );
        const carriesUntrusted = sanitized.scripts.some((s) =>
          untrustedCommands.has(normalizeCommandForLaunderingCheck(s.command)),
        );
        if (carriesUntrusted) {
          throw new Error(
            "Review and trust repository scripts before editing or saving them as local actions.",
          );
        }
      }
    }

    sanitized.updatedAt = new Date().toISOString();
    this.folders.set(key, sanitized);
    this.persist();
    return await this.getEffectiveConfigAsync(resolved);
  }

  resetLocalSettings(
    folderPath: string,
    options?: { clearTrust?: boolean },
  ): EffectiveFolderConfig {
    this.ensureLoaded();
    const resolved = path.resolve(folderPath);
    const key = canonicalFolderPath(resolved);
    const norm = normalizeFolderKey(resolved);
    this.folders.delete(key);
    this.folders.delete(norm);
    if (options?.clearTrust) {
      this.trustedRepoHashes.delete(key);
      this.trustedRepoHashes.delete(norm);
    }
    this.persist();
    return this.getEffectiveConfig(resolved);
  }

  async resetLocalSettingsAsync(
    folderPath: string,
    options?: { clearTrust?: boolean },
  ): Promise<EffectiveFolderConfig> {
    this.ensureLoaded();
    const resolved = path.resolve(folderPath);
    const key = await canonicalFolderPathAsync(resolved);
    const norm = normalizeFolderKey(resolved);
    this.folders.delete(key);
    this.folders.delete(norm);
    if (options?.clearTrust) {
      this.trustedRepoHashes.delete(key);
      this.trustedRepoHashes.delete(norm);
    }
    this.persist();
    return await this.getEffectiveConfigAsync(resolved);
  }

  async trustRepoScriptsAsync(
    folderPath: string,
    expectedHash: string,
  ): Promise<EffectiveFolderConfig> {
    this.ensureLoaded();
    const resolved = path.resolve(folderPath);
    const key = await canonicalFolderPathAsync(resolved);
    const current = await this.getEffectiveConfigAsync(resolved);
    if (!current.repoScriptsHash) {
      return current;
    }
    if (expectedHash !== current.repoScriptsHash) {
      throw new Error(
        "Repo scripts changed while reviewing trust. Please review the updated scripts and confirm again.",
      );
    }
    this.trustedRepoHashes.set(key, current.repoScriptsHash);
    this.persist();
    return await this.getEffectiveConfigAsync(resolved);
  }

  trustRepoScripts(folderPath: string, expectedHash: string): EffectiveFolderConfig {
    this.ensureLoaded();
    const resolved = path.resolve(folderPath);
    const key = canonicalFolderPath(resolved);
    const current = this.getEffectiveConfig(resolved);
    if (!current.repoScriptsHash) {
      return current;
    }
    if (expectedHash !== current.repoScriptsHash) {
      throw new Error(
        "Repo scripts changed while reviewing trust. Please review the updated scripts and confirm again.",
      );
    }
    this.trustedRepoHashes.set(key, current.repoScriptsHash);
    this.persist();
    return this.getEffectiveConfig(resolved);
  }

  /**
   * Write the effective configuration cleanly to `<folderPath>/.feynest.json`
   * and mark its scripts hash as trusted (requires any existing repo/detected
   * scripts to be reviewed and trusted first so export cannot bypass trust).
   */
  exportToRepoConfig(folderPath: string): { filePath: string; effective: EffectiveFolderConfig } {
    this.ensureLoaded();
    const resolved = path.resolve(folderPath);
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      throw new Error("Target path is not a directory.");
    }
    const effective = this.getEffectiveConfig(resolved);
    if (effective.repoScriptsHash && !effective.repoScriptsTrusted) {
      throw new Error(
        "Review and trust repository scripts before exporting to .feynest.json.",
      );
    }
    const exportable = buildExportableRepoConfig(effective);
    const outPath = path.join(resolved, ".feynest.json");
    // Refuse to write through a symlink pointing outside the repo.
    try {
      const existingStat = fs.lstatSync(outPath);
      if (existingStat.isSymbolicLink()) {
        throw new Error("Refusing to overwrite symlinked .feynest.json.");
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
    writeFileAtomically(outPath, JSON.stringify(exportable, null, 2) + "\n");
    const repoScripts = (exportable.scripts ?? []).map((s) => ({
      ...s,
      source: "feynest" as const,
    }));
    const exportedHash = computeRepoScriptsTrustHash("feynest", repoScripts, sha256TrustHash);
    if (exportedHash) {
      const key = canonicalFolderPath(resolved);
      this.trustedRepoHashes.set(key, exportedHash);
      this.persist();
    }
    return { filePath: outPath, effective: this.getEffectiveConfig(resolved) };
  }

  /**
   * Resolve a script by id for main-process execution (never accepts raw commands from renderer).
   * Enforces trust gating for all non-local scripts (repo-config AND detected).
   */
  resolveScriptForExecution(folderPath: string, scriptId: string): ScriptExecutionResolution | null {
    const effective = this.getEffectiveConfig(folderPath);
    const script = effective.scripts.find((s) => s.id === scriptId);
    if (!script) return null;
    const requiresTrust = scriptRequiresTrust(script) && !effective.repoScriptsTrusted;
    return {
      script,
      requiresTrust,
      repoConfigFormat: effective.repoConfigFormat,
      repoConfigPath: effective.repoConfigPath,
      repoScriptsHash: effective.repoScriptsHash,
      effective,
    };
  }

  async resolveScriptForExecutionAsync(
    folderPath: string,
    scriptId: string,
  ): Promise<ScriptExecutionResolution | null> {
    const effective = await this.getEffectiveConfigAsync(folderPath);
    const script = effective.scripts.find((s) => s.id === scriptId);
    if (!script) return null;
    const requiresTrust = scriptRequiresTrust(script) && !effective.repoScriptsTrusted;
    return {
      script,
      requiresTrust,
      repoConfigFormat: effective.repoConfigFormat,
      repoConfigPath: effective.repoConfigPath,
      repoScriptsHash: effective.repoScriptsHash,
      effective,
    };
  }
}
