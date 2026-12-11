import { execFile as nodeExecFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { writeFileAtomically } from "./agent-launch";
import {
  ACP_REGISTRY_ID_RE,
  ACP_REGISTRY_URL,
  CUSTOM_AGENT_ID_RE,
  buildCustomTerminalArgs,
  customAgentSupportsTerminal,
  isValidHttpsUrl,
  makeCustomAgentSlug,
  nodePlatformToAcpTarget,
  parseAcpRegistryPayload,
  selectAcpDistribution,
  validateCustomAgentArgs,
  validateCustomAgentCommand,
  validateCustomAgentEnv,
  validateCustomAgentFlag,
  type AcpPlatformTarget,
  type AcpRegistryAgent,
  type AcpRegistryCatalog,
  type CustomAgentInput,
  type CustomAgentProtocol,
  type CustomAgentRecord,
  type CustomAgentsSnapshot,
} from "../shared/custom-agents";

const execFileAsync = promisify(nodeExecFile);

/**
 * Main-process ACP Registry client, verified binary/npx/uvx installer, and
 * persistent Custom CLI / Custom ACP agent store (Phase 3 / T-99).
 *
 * Security invariants:
 * - Registry fetches & binary downloads allow HTTPS only (including redirects).
 * - Binary archives are SHA-256 verified whenever the registry provides a hash.
 * - Archive extraction inspects entries first, rejects absolute paths & `..`
 *   traversal, invokes `tar`/`unzip` via `execFile` (never a shell), and checks
 *   post-extraction symlinks cannot escape the extraction directory.
 * - Persisted store uses atomic `0o600` writes in `${FEYNEST_DIR}/custom-agents.json`.
 */

const REGISTRY_CACHE_TTL_MS = 15 * 60 * 1000;
const REGISTRY_FETCH_TIMEOUT_MS = 15_000;
const BINARY_DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const VALID_PROTOCOLS: ReadonlySet<string> = new Set<CustomAgentProtocol>(["acp", "pty-only"]);

export type FetchLike = typeof fetch;

interface StoredCustomAgentsFile {
  version: 1;
  agents: CustomAgentRecord[];
}

interface StoredRegistryCache {
  version: string;
  fetchedAt: string;
  agents: AcpRegistryAgent[];
}

export interface ResolvedCustomLaunch {
  agent: CustomAgentRecord;
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** Validates an archive member entry path against zip-slip / path traversal. */
export function isSafeArchiveEntry(entry: string): boolean {
  const cleaned = entry.replace(/\r$/, "");
  if (!cleaned) return true;
  if (cleaned.includes("\0")) return false;
  if (cleaned.startsWith("/") || cleaned.startsWith("\\")) return false;
  if (/^[A-Za-z]:/.test(cleaned)) return false;
  const segments = cleaned.split(/[\\/]/);
  return !segments.includes("..");
}

function isPathInsideDir(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function assertNoSymlinkEscapes(rootDir: string): void {
  const canonicalRoot = fs.realpathSync.native(rootDir);
  const stack: string[] = [canonicalRoot];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        let resolved: string;
        try {
          resolved = fs.realpathSync.native(fullPath);
        } catch {
          throw new Error(`Archive contains a broken or unreadable symlink: ${entry.name}`);
        }
        if (!isPathInsideDir(resolved, canonicalRoot)) {
          throw new Error(`Archive symlink escapes target directory: ${entry.name}`);
        }
      } else if (stat.isDirectory()) {
        stack.push(fullPath);
      }
    }
  }
}

function resolveExtractedCommand(rootDir: string, cmd: string): string {
  const canonicalRoot = fs.realpathSync.native(rootDir);
  const direct = path.resolve(canonicalRoot, cmd);
  if (isPathInsideDir(direct, canonicalRoot) && fs.existsSync(direct) && fs.statSync(direct).isFile()) {
    const real = fs.realpathSync.native(direct);
    if (isPathInsideDir(real, canonicalRoot)) return real;
  }

  // Some release archives wrap files inside one top-level versioned directory.
  const topEntries = fs.readdirSync(canonicalRoot, { withFileTypes: true });
  const subdirs = topEntries.filter((e) => e.isDirectory());
  if (subdirs.length === 1) {
    const nested = path.resolve(canonicalRoot, subdirs[0].name, cmd);
    if (isPathInsideDir(nested, canonicalRoot) && fs.existsSync(nested) && fs.statSync(nested).isFile()) {
      const real = fs.realpathSync.native(nested);
      if (isPathInsideDir(real, canonicalRoot)) return real;
    }
  }

  throw new Error(`Installed archive is missing expected executable "${cmd}".`);
}

function archiveKindFromUrl(url: string): "tar.gz" | "tar.bz2" | "zip" | "raw" {
  let pathname = url;
  try {
    pathname = new URL(url).pathname.toLowerCase();
  } catch {
    pathname = url.toLowerCase();
  }
  if (pathname.endsWith(".tar.gz") || pathname.endsWith(".tgz")) return "tar.gz";
  if (pathname.endsWith(".tar.bz2") || pathname.endsWith(".tbz2")) return "tar.bz2";
  if (pathname.endsWith(".zip")) return "zip";
  return "raw";
}

async function listArchiveEntries(archivePath: string, kind: "tar.gz" | "tar.bz2" | "zip"): Promise<string[]> {
  if (kind === "tar.gz") {
    const { stdout } = await execFileAsync("tar", ["-tzf", archivePath], { maxBuffer: 16 * 1024 * 1024 });
    return stdout.split("\n").filter(Boolean);
  }
  if (kind === "tar.bz2") {
    const { stdout } = await execFileAsync("tar", ["-tjf", archivePath], { maxBuffer: 16 * 1024 * 1024 });
    return stdout.split("\n").filter(Boolean);
  }
  try {
    const { stdout } = await execFileAsync("unzip", ["-Z1", archivePath], { maxBuffer: 16 * 1024 * 1024 });
    return stdout.split("\n").filter(Boolean);
  } catch {
    const { stdout } = await execFileAsync("tar", ["-tf", archivePath], { maxBuffer: 16 * 1024 * 1024 });
    return stdout.split("\n").filter(Boolean);
  }
}

async function extractArchive(
  archivePath: string,
  kind: "tar.gz" | "tar.bz2" | "zip",
  destDir: string,
): Promise<void> {
  const entries = await listArchiveEntries(archivePath, kind);
  for (const entry of entries) {
    if (!isSafeArchiveEntry(entry)) {
      throw new Error(`Archive contains unsafe path entry: ${entry}`);
    }
  }
  if (kind === "tar.gz") {
    await execFileAsync("tar", ["-xzf", archivePath, "-C", destDir], { maxBuffer: 16 * 1024 * 1024 });
    return;
  }
  if (kind === "tar.bz2") {
    await execFileAsync("tar", ["-xjf", archivePath, "-C", destDir], { maxBuffer: 16 * 1024 * 1024 });
    return;
  }
  try {
    await execFileAsync("unzip", ["-q", "-o", archivePath, "-d", destDir], { maxBuffer: 16 * 1024 * 1024 });
  } catch {
    await execFileAsync("tar", ["-xf", archivePath, "-C", destDir], { maxBuffer: 16 * 1024 * 1024 });
  }
}

async function downloadHttpsBuffer(
  url: string,
  fetchFn: FetchLike,
  timeoutMs: number,
  maxBytes: number,
): Promise<Buffer> {
  if (!isValidHttpsUrl(url)) {
    throw new Error("Only HTTPS URLs are permitted for ACP downloads.");
  }
  const response = await fetchFn(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "Feynest-ACP/1.0" },
  });
  if (!response.ok) {
    throw new Error(`Download failed (${response.status} ${response.statusText}).`);
  }
  if (response.url && !isValidHttpsUrl(response.url)) {
    throw new Error("Download redirected to a non-HTTPS URL.");
  }
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`Archive exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`);
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`Archive exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`);
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancel failure.
      }
      throw new Error(`Archive exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

export async function installAcpBinary(options: {
  acpAgentsDir: string;
  agentId: string;
  version: string;
  target: AcpPlatformTarget;
  archiveUrl: string;
  cmd: string;
  sha256?: string;
  fetchFn?: FetchLike;
}): Promise<{ command: string; installedPath: string }> {
  if (!ACP_REGISTRY_ID_RE.test(options.agentId)) {
    throw new Error(`Invalid ACP registry agent id: ${options.agentId}`);
  }
  const safeVersion = options.version.replace(/[^A-Za-z0-9._+-]/g, "_").slice(0, 64) || "latest";
  fs.mkdirSync(options.acpAgentsDir, { recursive: true, mode: 0o700 });

  const fetchFn = options.fetchFn ?? fetch;
  const archiveBuffer = await downloadHttpsBuffer(
    options.archiveUrl,
    fetchFn,
    BINARY_DOWNLOAD_TIMEOUT_MS,
    MAX_ARCHIVE_BYTES,
  );

  if (options.sha256) {
    const actual = createHash("sha256").update(archiveBuffer).digest("hex").toLowerCase();
    const expected = options.sha256.trim().toLowerCase();
    if (actual !== expected) {
      throw new Error(`SHA-256 verification failed for ${options.agentId} (expected ${expected.slice(0, 12)}…, got ${actual.slice(0, 12)}…).`);
    }
  }

  const stagingRoot = path.join(options.acpAgentsDir, `.staging-${randomUUID()}`);
  const extractDir = path.join(stagingRoot, "extracted");
  fs.mkdirSync(extractDir, { recursive: true, mode: 0o700 });

  try {
    const kind = archiveKindFromUrl(options.archiveUrl);
    if (kind === "raw") {
      const targetFile = path.resolve(extractDir, options.cmd);
      if (!isPathInsideDir(targetFile, extractDir)) {
        throw new Error(`Unsafe binary command path: ${options.cmd}`);
      }
      fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      fs.writeFileSync(targetFile, archiveBuffer, { mode: 0o755 });
    } else {
      const ext = kind === "tar.gz" ? ".tar.gz" : kind === "tar.bz2" ? ".tar.bz2" : ".zip";
      const archivePath = path.join(stagingRoot, `download${ext}`);
      fs.writeFileSync(archivePath, archiveBuffer, { mode: 0o600 });
      await extractArchive(archivePath, kind, extractDir);
      assertNoSymlinkEscapes(extractDir);
    }

    const stagedCmd = resolveExtractedCommand(extractDir, options.cmd);
    if (process.platform !== "win32") {
      fs.chmodSync(stagedCmd, 0o755);
    }

    const finalDir = path.join(options.acpAgentsDir, options.agentId, safeVersion, options.target);
    fs.mkdirSync(path.dirname(finalDir), { recursive: true, mode: 0o700 });
    fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(extractDir, finalDir);

    const finalCmd = resolveExtractedCommand(finalDir, options.cmd);
    return { command: finalCmd, installedPath: finalDir };
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

export class AcpRegistryClient {
  private memoryCache: AcpRegistryCatalog | null = null;

  constructor(
    private readonly cacheFilePath: string,
    private readonly fetchFn: FetchLike = fetch,
    private readonly registryUrl: string = ACP_REGISTRY_URL,
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  private readDiskCache(): AcpRegistryCatalog | null {
    try {
      const raw = fs.readFileSync(this.cacheFilePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoredRegistryCache>;
      const validated = parseAcpRegistryPayload(parsed);
      return {
        version: validated.version,
        fetchedAt: typeof parsed.fetchedAt === "string" ? parsed.fetchedAt : new Date(0).toISOString(),
        source: "cache",
        agents: validated.agents,
      };
    } catch {
      return null;
    }
  }

  private writeDiskCache(catalog: AcpRegistryCatalog): void {
    try {
      const payload: StoredRegistryCache = {
        version: catalog.version,
        fetchedAt: catalog.fetchedAt,
        agents: catalog.agents,
      };
      writeFileAtomically(this.cacheFilePath, JSON.stringify(payload, null, 2));
      if (process.platform !== "win32") {
        fs.chmodSync(this.cacheFilePath, 0o600);
      }
    } catch (error) {
      console.warn(`[AcpRegistryClient] failed writing cache: ${String(error)}`);
    }
  }

  async fetchCatalog(options: { forceRefresh?: boolean } = {}): Promise<AcpRegistryCatalog> {
    if (!options.forceRefresh && this.memoryCache) {
      const age = this.nowMs() - Date.parse(this.memoryCache.fetchedAt);
      if (Number.isFinite(age) && age >= 0 && age < REGISTRY_CACHE_TTL_MS) {
        return this.memoryCache;
      }
    }

    const diskCache = this.readDiskCache();
    if (!options.forceRefresh && diskCache) {
      const age = this.nowMs() - Date.parse(diskCache.fetchedAt);
      if (Number.isFinite(age) && age >= 0 && age < REGISTRY_CACHE_TTL_MS) {
        this.memoryCache = diskCache;
        return diskCache;
      }
    }

    try {
      if (!isValidHttpsUrl(this.registryUrl)) {
        throw new Error("ACP Registry URL must use HTTPS.");
      }
      const response = await this.fetchFn(this.registryUrl, {
        signal: AbortSignal.timeout(REGISTRY_FETCH_TIMEOUT_MS),
        headers: { Accept: "application/json", "User-Agent": "Feynest-ACP/1.0" },
      });
      if (!response.ok) {
        throw new Error(`ACP Registry returned HTTP ${response.status}.`);
      }
      const json: unknown = await response.json();
      const parsed = parseAcpRegistryPayload(json);
      const catalog: AcpRegistryCatalog = {
        version: parsed.version,
        fetchedAt: new Date(this.nowMs()).toISOString(),
        source: "live",
        agents: parsed.agents,
      };
      this.memoryCache = catalog;
      this.writeDiskCache(catalog);
      return catalog;
    } catch (error) {
      if (diskCache) {
        this.memoryCache = diskCache;
        return diskCache;
      }
      throw error;
    }
  }
}

export async function detectRunnerAvailability(
  env: Record<string, string | undefined>,
): Promise<{ npx: boolean; uvx: boolean }> {
  const check = async (cmd: string): Promise<boolean> => {
    try {
      await execFileAsync(cmd, ["--version"], { env, timeout: 4000 });
      return true;
    } catch {
      return false;
    }
  };
  const [npx, uvx] = await Promise.all([check("npx"), check("uvx")]);
  return { npx, uvx };
}

export class CustomAgentStore {
  private agents = new Map<string, CustomAgentRecord>();

  constructor(
    private readonly filePath: string,
    private readonly acpAgentsDir: string,
    private readonly platformTarget: AcpPlatformTarget | null = nodePlatformToAcpTarget(
      process.platform,
      process.arch,
    ),
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.load();
  }

  private load(): void {
    this.agents.clear();
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      console.warn(`[CustomAgentStore] failed reading ${this.filePath}: ${String(error)}`);
      return;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<StoredCustomAgentsFile>;
      if (!Array.isArray(parsed.agents)) return;
      for (const item of parsed.agents) {
        if (
          !item ||
          typeof item.id !== "string" ||
          !CUSTOM_AGENT_ID_RE.test(item.id) ||
          typeof item.name !== "string" ||
          !item.name.trim() ||
          !VALID_PROTOCOLS.has(item.protocol) ||
          typeof item.command !== "string" ||
          !item.command.trim() ||
          !Array.isArray(item.args)
        ) {
          continue;
        }
        const safeArgs = validateCustomAgentArgs(item.args);
        if (safeArgs === null) continue;
        const safeEnv = item.env ? validateCustomAgentEnv(item.env) ?? undefined : undefined;
        this.agents.set(item.id, {
          id: item.id,
          source: item.source === "acp-registry" ? "acp-registry" : "custom",
          protocol: item.protocol,
          name: item.name.trim(),
          ...(typeof item.description === "string" && item.description.trim()
            ? { description: item.description.trim() }
            : {}),
          ...(isValidHttpsUrl(item.iconUrl) ? { iconUrl: item.iconUrl.trim() } : {}),
          enabled: item.enabled !== false,
          command: item.command.trim(),
          args: safeArgs,
          ...(safeEnv && Object.keys(safeEnv).length > 0 ? { env: safeEnv } : {}),
          ...(typeof item.supportsTerminal === "boolean" ? { supportsTerminal: item.supportsTerminal } : {}),
          ...(typeof item.terminalCommand === "string" && item.terminalCommand.trim()
            ? { terminalCommand: item.terminalCommand.trim() }
            : {}),
          ...(Array.isArray(item.terminalArgs) && validateCustomAgentArgs(item.terminalArgs)
            ? { terminalArgs: validateCustomAgentArgs(item.terminalArgs)! }
            : {}),
          ...(validateCustomAgentFlag(item.resumeFlag) ? { resumeFlag: validateCustomAgentFlag(item.resumeFlag)! } : {}),
          ...(validateCustomAgentFlag(item.promptFlag) ? { promptFlag: validateCustomAgentFlag(item.promptFlag)! } : {}),
          ...(validateCustomAgentFlag(item.autoApproveFlag)
            ? { autoApproveFlag: validateCustomAgentFlag(item.autoApproveFlag)! }
            : {}),
          ...(typeof item.registryId === "string" && ACP_REGISTRY_ID_RE.test(item.registryId)
            ? { registryId: item.registryId }
            : {}),
          ...(typeof item.registryVersion === "string" && item.registryVersion.trim()
            ? { registryVersion: item.registryVersion.trim() }
            : {}),
          ...(item.runnerKind === "binary" || item.runnerKind === "npx" || item.runnerKind === "uvx"
            ? { runnerKind: item.runnerKind }
            : {}),
          ...(typeof item.installedPath === "string" && item.installedPath.trim()
            ? { installedPath: item.installedPath.trim() }
            : {}),
          ...(isValidHttpsUrl(item.repository) ? { repository: item.repository.trim() } : {}),
          ...(isValidHttpsUrl(item.website) ? { website: item.website.trim() } : {}),
          createdAt: typeof item.createdAt === "string" ? item.createdAt : this.now(),
          updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : this.now(),
        });
      }
    } catch (error) {
      console.warn(`[CustomAgentStore] malformed store ${this.filePath}: ${String(error)}`);
    }
  }

  private persist(): void {
    const payload: StoredCustomAgentsFile = {
      version: 1,
      agents: [...this.agents.values()],
    };
    writeFileAtomically(this.filePath, JSON.stringify(payload, null, 2));
    if (process.platform !== "win32") {
      fs.chmodSync(this.filePath, 0o600);
    }
  }

  list(): CustomAgentRecord[] {
    return [...this.agents.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  snapshot(runners: { npx: boolean; uvx: boolean }): CustomAgentsSnapshot {
    return {
      agents: this.list(),
      platformTarget: this.platformTarget,
      runners,
    };
  }

  get(id: string | undefined | null): CustomAgentRecord | null {
    if (!id) return null;
    return this.agents.get(id) ?? null;
  }

  saveCustomAgent(input: CustomAgentInput): CustomAgentRecord {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 80) {
      throw new Error("Agent name must be 1–80 characters.");
    }
    if (!VALID_PROTOCOLS.has(input.protocol)) {
      throw new Error("Protocol must be 'acp' or 'pty-only'.");
    }
    const command = validateCustomAgentCommand(input.command);
    if (!command) {
      throw new Error("Executable command is required and must be a valid single-line command or path.");
    }
    const args = validateCustomAgentArgs(input.args);
    if (args === null) {
      throw new Error("Arguments must be an array of valid strings.");
    }
    const env = input.env !== undefined ? validateCustomAgentEnv(input.env) : undefined;
    if (env === null) {
      throw new Error(
        "Environment overrides contain invalid or protected variable names (PATH, HOME, ELECTRON_*, FEYNEST_*, DYLD_*, LD_*).",
      );
    }
    const terminalCommand =
      input.terminalCommand !== undefined && input.terminalCommand.trim()
        ? validateCustomAgentCommand(input.terminalCommand)
        : undefined;
    if (input.terminalCommand !== undefined && input.terminalCommand.trim() && !terminalCommand) {
      throw new Error("Interactive terminal command is invalid.");
    }
    const terminalArgs =
      input.terminalArgs !== undefined ? validateCustomAgentArgs(input.terminalArgs) : undefined;
    if (terminalArgs === null) {
      throw new Error("Interactive terminal arguments are invalid.");
    }
    const resumeFlag = validateCustomAgentFlag(input.resumeFlag);
    if (resumeFlag === null) throw new Error("Resume flag must look like --resume or -s.");
    const promptFlag = validateCustomAgentFlag(input.promptFlag);
    if (promptFlag === null) throw new Error("Prompt flag must look like --prompt or -m.");
    const autoApproveFlag = validateCustomAgentFlag(input.autoApproveFlag);
    if (autoApproveFlag === null) throw new Error("Auto-approve flag must look like --yes.");

    const existing = input.id ? this.agents.get(input.id) : undefined;
    if (existing && existing.source === "acp-registry") {
      throw new Error("Registry-installed agents cannot be overwritten as custom CLIs; uninstall or toggle them instead.");
    }

    let id: string;
    if (input.id) {
      if (!CUSTOM_AGENT_ID_RE.test(input.id) || !input.id.startsWith("custom:")) {
        throw new Error("Custom agent id must start with 'custom:'.");
      }
      id = input.id;
    } else {
      const baseSlug = makeCustomAgentSlug(name);
      id = `custom:${baseSlug}`;
      if (this.agents.has(id)) {
        id = `custom:${baseSlug.slice(0, 40)}-${randomUUID().slice(0, 6)}`;
      }
    }

    const now = this.now();
    const supportsTerminal =
      input.protocol === "pty-only" ? true : input.supportsTerminal === true;
    const record: CustomAgentRecord = {
      id,
      source: "custom",
      protocol: input.protocol,
      name,
      ...(typeof input.description === "string" && input.description.trim()
        ? { description: input.description.trim().slice(0, 240) }
        : {}),
      enabled: input.enabled ?? existing?.enabled ?? true,
      command,
      args,
      ...(env && Object.keys(env).length > 0 ? { env } : {}),
      supportsTerminal,
      ...(supportsTerminal && terminalCommand ? { terminalCommand } : {}),
      ...(supportsTerminal && terminalArgs && terminalArgs.length > 0 ? { terminalArgs } : {}),
      ...(resumeFlag ? { resumeFlag } : {}),
      ...(promptFlag ? { promptFlag } : {}),
      ...(autoApproveFlag ? { autoApproveFlag } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.agents.set(id, record);
    this.persist();
    return record;
  }

  setEnabled(id: string, enabled: boolean): CustomAgentRecord {
    const existing = this.agents.get(id);
    if (!existing) throw new Error(`Unknown custom agent: ${id}`);
    const next: CustomAgentRecord = {
      ...existing,
      enabled,
      updatedAt: this.now(),
    };
    this.agents.set(id, next);
    this.persist();
    return next;
  }

  async installRegistryAgent(
    agent: AcpRegistryAgent,
    options: {
      runners?: { npx: boolean; uvx: boolean };
      fetchFn?: FetchLike;
    } = {},
  ): Promise<CustomAgentRecord> {
    const runner = selectAcpDistribution(agent, this.platformTarget, options.runners);
    if (!runner) {
      throw new Error(
        `${agent.name} has no compatible distribution for this platform (${this.platformTarget ?? "unknown"}).`,
      );
    }

    let command: string;
    let args: string[];
    let env: Record<string, string> = { ...runner.env };
    let installedPath: string | undefined;

    if (runner.kind === "binary") {
      const installed = await installAcpBinary({
        acpAgentsDir: this.acpAgentsDir,
        agentId: agent.id,
        version: agent.version,
        target: runner.target,
        archiveUrl: runner.archive,
        cmd: runner.cmd,
        sha256: runner.sha256,
        fetchFn: options.fetchFn,
      });
      command = installed.command;
      args = [...runner.args];
      installedPath = installed.installedPath;
    } else if (runner.kind === "npx") {
      if (options.runners && !options.runners.npx) {
        throw new Error(`${agent.name} requires Node.js / npx, which was not found on PATH.`);
      }
      command = "npx";
      args = ["-y", runner.package, ...runner.args];
    } else {
      if (options.runners && !options.runners.uvx) {
        throw new Error(`${agent.name} requires uv / uvx, which was not found on PATH.`);
      }
      command = "uvx";
      args = [runner.package, ...runner.args];
    }

    const id = `acp:${agent.id}`;
    const existing = this.agents.get(id);
    const now = this.now();
    const record: CustomAgentRecord = {
      id,
      source: "acp-registry",
      protocol: "acp",
      name: agent.name,
      ...(agent.description ? { description: agent.description } : {}),
      ...(agent.icon ? { iconUrl: agent.icon } : {}),
      enabled: true,
      command,
      args,
      ...(Object.keys(env).length > 0 ? { env } : {}),
      supportsTerminal: false,
      registryId: agent.id,
      registryVersion: agent.version,
      runnerKind: runner.kind,
      ...(installedPath ? { installedPath } : {}),
      ...(agent.repository ? { repository: agent.repository } : {}),
      ...(agent.website ? { website: agent.website } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.agents.set(id, record);
    this.persist();
    return record;
  }

  remove(id: string): boolean {
    const existing = this.agents.get(id);
    if (!existing) return false;
    this.agents.delete(id);
    this.persist();

    if (existing.source === "acp-registry" && existing.registryId) {
      const agentRoot = path.resolve(this.acpAgentsDir, existing.registryId);
      const canonicalBase = path.resolve(this.acpAgentsDir);
      if (isPathInsideDir(agentRoot, canonicalBase) && agentRoot !== canonicalBase) {
        try {
          fs.rmSync(agentRoot, { recursive: true, force: true });
        } catch (error) {
          console.warn(`[CustomAgentStore] failed removing ${agentRoot}: ${String(error)}`);
        }
      }
    }
    return true;
  }

  resolveChatLaunch(id: string | undefined | null): ResolvedCustomLaunch {
    const agent = this.get(id);
    if (!agent) throw new Error("This custom agent is no longer installed.");
    if (!agent.enabled) throw new Error(`${agent.name} is currently disabled in Settings.`);
    if (agent.protocol !== "acp") {
      throw new Error(`${agent.name} is a terminal-only CLI and does not support ACP chat mode.`);
    }
    if (agent.runnerKind === "binary" && !fs.existsSync(agent.command)) {
      throw new Error(`${agent.name}'s installed binary is missing. Reinstall it from Settings → Agent.`);
    }
    return {
      agent,
      command: agent.command,
      args: [...agent.args],
      env: { ...(agent.env ?? {}) },
    };
  }

  resolveTerminalLaunch(
    id: string | undefined | null,
    options: { sessionId?: string; initialPrompt?: string; autoApprove?: boolean } = {},
  ): ResolvedCustomLaunch {
    const agent = this.get(id);
    if (!agent) throw new Error("This custom agent is no longer installed.");
    if (!agent.enabled) throw new Error(`${agent.name} is currently disabled in Settings.`);
    if (!customAgentSupportsTerminal(agent)) {
      throw new Error(`${agent.name} is an ACP chat agent and has no interactive terminal mode.`);
    }
    const command =
      agent.protocol === "acp"
        ? agent.terminalCommand ?? agent.command
        : agent.command;
    const args = buildCustomTerminalArgs(agent, options);
    return {
      agent,
      command,
      args,
      env: { ...(agent.env ?? {}) },
    };
  }
}
