import { validateProfileEnv } from "./harness-profiles";

/**
 * Shared pure contracts for Phase 3 (T-99): Official ACP Registry agents
 * and user-defined Custom CLI / Custom ACP agents.
 *
 * Strictly pure: zero Node or Electron imports so renderer, main process,
 * and unit tests share one validation and planning contract.
 */

export const ACP_REGISTRY_URL =
  "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

export const CUSTOM_AGENT_ID_RE = /^(acp|custom):[a-z0-9][a-z0-9._-]{0,63}$/;
export const ACP_REGISTRY_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const PACKAGE_SPEC_RE = /^(?!-)[A-Za-z0-9@._/+:=~^-]{1,200}$/;
const FLAG_RE = /^--?[A-Za-z0-9][A-Za-z0-9._=-]{0,63}$/;

export type CustomAgentProtocol = "acp" | "pty-only";
export type CustomAgentSource = "acp-registry" | "custom";
export type AcpRunnerKind = "binary" | "npx" | "uvx";

export type AcpPlatformTarget =
  | "darwin-aarch64"
  | "darwin-x86_64"
  | "linux-aarch64"
  | "linux-x86_64"
  | "linux-aarch64-musl"
  | "linux-x86_64-musl"
  | "windows-x86_64"
  | "windows-aarch64";

export interface AcpBinaryTargetSpec {
  archive: string;
  cmd: string;
  args?: string[];
  env?: Record<string, string>;
  sha256?: string;
}

export interface AcpPackageDistribution {
  package: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface AcpRegistryDistribution {
  binary?: Partial<Record<AcpPlatformTarget, AcpBinaryTargetSpec>>;
  npx?: AcpPackageDistribution;
  uvx?: AcpPackageDistribution;
}

export interface AcpRegistryAgent {
  id: string;
  name: string;
  version: string;
  description: string;
  repository?: string;
  website?: string;
  authors?: string[];
  license?: string;
  icon?: string;
  distribution: AcpRegistryDistribution;
}

export interface AcpRegistryCatalog {
  version: string;
  fetchedAt: string;
  source: "live" | "cache";
  agents: AcpRegistryAgent[];
}

export type AcpResolvedRunner =
  | {
      kind: "binary";
      target: AcpPlatformTarget;
      archive: string;
      cmd: string;
      args: string[];
      env: Record<string, string>;
      sha256?: string;
    }
  | {
      kind: "npx";
      package: string;
      args: string[];
      env: Record<string, string>;
    }
  | {
      kind: "uvx";
      package: string;
      args: string[];
      env: Record<string, string>;
    };

export interface CustomAgentRecord {
  /** Stable id: `acp:<registryId>` for registry installs, `custom:<slug>` for local CLIs. */
  id: string;
  source: CustomAgentSource;
  /** `"acp"` runs through Feynest's shared ACP chat driver; `"pty-only"` runs as a Native Terminal tile. */
  protocol: CustomAgentProtocol;
  name: string;
  description?: string;
  iconUrl?: string;
  enabled: boolean;
  /** Executable invoked for ACP chat (when protocol="acp") or terminal (when protocol="pty-only"). */
  command: string;
  args: string[];
  env?: Record<string, string>;
  /**
   * Whether this agent can also run interactively in a Native Terminal tile.
   * Always true for `pty-only`; false by default for pure ACP stdio servers
   * unless an interactive terminal command/args are configured.
   */
  supportsTerminal?: boolean;
  terminalCommand?: string;
  terminalArgs?: string[];
  resumeFlag?: string;
  promptFlag?: string;
  autoApproveFlag?: string;
  /** Official ACP Registry provenance (when `source === "acp-registry"`). */
  registryId?: string;
  registryVersion?: string;
  runnerKind?: AcpRunnerKind;
  installedPath?: string;
  repository?: string;
  website?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomAgentInput {
  id?: string;
  name: string;
  description?: string;
  protocol: CustomAgentProtocol;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  supportsTerminal?: boolean;
  terminalCommand?: string;
  terminalArgs?: string[];
  resumeFlag?: string;
  promptFlag?: string;
  autoApproveFlag?: string;
  enabled?: boolean;
}

export interface CustomAgentsSnapshot {
  agents: CustomAgentRecord[];
  platformTarget: AcpPlatformTarget | null;
  runners: {
    npx: boolean;
    uvx: boolean;
  };
}

export interface CustomAgentPreset {
  id: string;
  label: string;
  description: string;
  protocol: CustomAgentProtocol;
  command: string;
  args: string[];
  supportsTerminal?: boolean;
  terminalCommand?: string;
  terminalArgs?: string[];
  resumeFlag?: string;
  promptFlag?: string;
  autoApproveFlag?: string;
}

export const CUSTOM_AGENT_PRESETS: readonly CustomAgentPreset[] = [
  {
    id: "aider",
    label: "Aider",
    description: "AI pair programming in your terminal",
    protocol: "pty-only",
    command: "aider",
    args: [],
    supportsTerminal: true,
    promptFlag: "--message",
    autoApproveFlag: "--yes-always",
  },
  {
    id: "goose",
    label: "Goose (ACP + Terminal)",
    description: "Block's open-source coding agent via ACP chat or terminal",
    protocol: "acp",
    command: "goose",
    args: ["acp"],
    supportsTerminal: true,
    terminalCommand: "goose",
    terminalArgs: ["session"],
  },
  {
    id: "pi",
    label: "Pi Coding Agent",
    description: "Minimal multi-provider coding agent CLI",
    protocol: "pty-only",
    command: "pi",
    args: [],
    supportsTerminal: true,
  },
  {
    id: "openclaw",
    label: "OpenClaw",
    description: "Local agent CLI in a Native Terminal tile",
    protocol: "pty-only",
    command: "openclaw",
    args: [],
    supportsTerminal: true,
  },
  {
    id: "custom-acp",
    label: "Custom ACP Server",
    description: "Any local executable speaking Agent Client Protocol over stdio",
    protocol: "acp",
    command: "",
    args: ["--acp"],
    supportsTerminal: false,
  },
  {
    id: "custom-cli",
    label: "Custom Terminal CLI",
    description: "Any local command-line agent or script",
    protocol: "pty-only",
    command: "",
    args: [],
    supportsTerminal: true,
  },
];

const BUILTIN_REGISTRY_OVERLAP: Readonly<Record<string, "claude" | "codex" | "antigravity" | "opencode">> = {
  "claude-acp": "claude",
  "codex-acp": "codex",
  "antigravity-acp": "antigravity",
  opencode: "opencode",
  "opencode-v2": "opencode",
};

const VALID_PLATFORM_TARGETS: ReadonlySet<string> = new Set<AcpPlatformTarget>([
  "darwin-aarch64",
  "darwin-x86_64",
  "linux-aarch64",
  "linux-x86_64",
  "linux-aarch64-musl",
  "linux-x86_64-musl",
  "windows-x86_64",
  "windows-aarch64",
]);

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function isValidHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function nodePlatformToAcpTarget(
  platform: string,
  arch: string,
): AcpPlatformTarget | null {
  if (platform === "darwin") {
    if (arch === "arm64") return "darwin-aarch64";
    if (arch === "x64") return "darwin-x86_64";
    return null;
  }
  if (platform === "linux") {
    if (arch === "arm64") return "linux-aarch64";
    if (arch === "x64") return "linux-x86_64";
    return null;
  }
  if (platform === "win32") {
    if (arch === "x64") return "windows-x86_64";
    if (arch === "arm64") return "windows-aarch64";
    return null;
  }
  return null;
}

export function builtinOverlapForRegistryId(
  registryId: string,
): "claude" | "codex" | "antigravity" | "opencode" | null {
  return BUILTIN_REGISTRY_OVERLAP[registryId] ?? null;
}

export function validateCustomAgentCommand(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1024) return null;
  if (/[\0\r\n]/.test(trimmed)) return null;
  return trimmed;
}

export function validateCustomAgentArgs(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  if (raw.length > 64) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return null;
    if (item.length > 2048 || /[\0\r\n]/.test(item)) return null;
    out.push(item);
  }
  return out;
}

export function validateCustomAgentFlag(raw: unknown): string | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!FLAG_RE.test(trimmed)) return null;
  return trimmed;
}

export function validateCustomAgentEnv(raw: unknown): Record<string, string> | null {
  if (raw === undefined || raw === null) return {};
  const obj = asObject(raw);
  if (!obj) return null;
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value !== "string") return null;
    record[key] = value;
  }
  try {
    return validateProfileEnv(record) ?? {};
  } catch {
    return null;
  }
}

export function makeCustomAgentSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "agent";
}

function sanitizePackageDistribution(raw: unknown): AcpPackageDistribution | undefined {
  const obj = asObject(raw);
  if (!obj) return undefined;
  if (typeof obj.package !== "string") return undefined;
  const pkg = obj.package.trim();
  if (!PACKAGE_SPEC_RE.test(pkg)) return undefined;
  const args = validateCustomAgentArgs(obj.args);
  if (args === null) return undefined;
  const env = obj.env !== undefined ? validateCustomAgentEnv(obj.env) : undefined;
  if (env === null) return undefined;
  return {
    package: pkg,
    ...(args.length > 0 ? { args } : {}),
    ...(env && Object.keys(env).length > 0 ? { env } : {}),
  };
}

function sanitizeBinaryTarget(raw: unknown): AcpBinaryTargetSpec | undefined {
  const obj = asObject(raw);
  if (!obj) return undefined;
  if (!isValidHttpsUrl(obj.archive)) return undefined;
  const cmd = validateCustomAgentCommand(obj.cmd);
  if (!cmd) return undefined;
  // Reject absolute paths or parent traversals in archive-relative binary commands.
  if (cmd.startsWith("/") || cmd.startsWith("\\") || /^[A-Za-z]:/.test(cmd) || cmd.split(/[\\/]/).includes("..")) {
    return undefined;
  }
  const args = validateCustomAgentArgs(obj.args);
  if (args === null) return undefined;
  const env = obj.env !== undefined ? validateCustomAgentEnv(obj.env) : undefined;
  if (env === null) return undefined;
  let sha256: string | undefined;
  if (obj.sha256 !== undefined) {
    if (typeof obj.sha256 !== "string" || !SHA256_RE.test(obj.sha256.trim())) return undefined;
    sha256 = obj.sha256.trim().toLowerCase();
  }
  return {
    archive: obj.archive.trim(),
    cmd,
    ...(args.length > 0 ? { args } : {}),
    ...(env && Object.keys(env).length > 0 ? { env } : {}),
    ...(sha256 ? { sha256 } : {}),
  };
}

/**
 * Parses and validates an official ACP Registry payload (`registry.json`).
 * Malformed individual entries are skipped rather than poisoning the catalog.
 */
export function parseAcpRegistryPayload(raw: unknown): { version: string; agents: AcpRegistryAgent[] } {
  const obj = asObject(raw);
  if (!obj || !Array.isArray(obj.agents)) {
    throw new Error("Invalid ACP Registry payload: missing agents array.");
  }
  const version = typeof obj.version === "string" && obj.version.trim() ? obj.version.trim() : "1.0.0";
  const agents: AcpRegistryAgent[] = [];
  const seen = new Set<string>();

  for (const entry of obj.agents) {
    const item = asObject(entry);
    if (!item) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const agentVersion = typeof item.version === "string" ? item.version.trim() : "";
    const description = typeof item.description === "string" ? item.description.trim() : "";
    if (!ACP_REGISTRY_ID_RE.test(id) || seen.has(id) || !name || !agentVersion) continue;

    const rawDist = asObject(item.distribution);
    if (!rawDist) continue;

    const distribution: AcpRegistryDistribution = {};
    const rawBinary = asObject(rawDist.binary);
    if (rawBinary) {
      const binary: Partial<Record<AcpPlatformTarget, AcpBinaryTargetSpec>> = {};
      for (const [targetKey, targetVal] of Object.entries(rawBinary)) {
        if (!VALID_PLATFORM_TARGETS.has(targetKey)) continue;
        const spec = sanitizeBinaryTarget(targetVal);
        if (spec) binary[targetKey as AcpPlatformTarget] = spec;
      }
      if (Object.keys(binary).length > 0) distribution.binary = binary;
    }
    const npx = sanitizePackageDistribution(rawDist.npx);
    if (npx) distribution.npx = npx;
    const uvx = sanitizePackageDistribution(rawDist.uvx);
    if (uvx) distribution.uvx = uvx;

    if (!distribution.binary && !distribution.npx && !distribution.uvx) continue;

    const authors = Array.isArray(item.authors)
      ? item.authors.filter((a): a is string => typeof a === "string" && a.trim().length > 0).map((a) => a.trim())
      : undefined;

    seen.add(id);
    agents.push({
      id,
      name,
      version: agentVersion,
      description,
      ...(isValidHttpsUrl(item.repository) ? { repository: item.repository.trim() } : {}),
      ...(isValidHttpsUrl(item.website) ? { website: item.website.trim() } : {}),
      ...(authors && authors.length > 0 ? { authors } : {}),
      ...(typeof item.license === "string" && item.license.trim() ? { license: item.license.trim() } : {}),
      ...(isValidHttpsUrl(item.icon) ? { icon: item.icon.trim() } : {}),
      distribution,
    });
  }

  return { version, agents };
}

/**
 * Selects the best execution runner for an ACP Registry agent on this platform.
 * Order:
 *  1. Native `binary` for this platform (fastest, SHA-256 verifiable, zero runtime dep)
 *  2. Available package runner (`npx` then `uvx`)
 *  3. Any declared package runner (`npx` then `uvx`) so UI can show which tool is needed
 */
export function selectAcpDistribution(
  agent: AcpRegistryAgent,
  target: AcpPlatformTarget | null,
  availableRunners?: { npx?: boolean; uvx?: boolean },
): AcpResolvedRunner | null {
  const { binary, npx, uvx } = agent.distribution;

  if (binary && target) {
    const candidates: AcpPlatformTarget[] =
      target === "linux-x86_64"
        ? ["linux-x86_64", "linux-x86_64-musl"]
        : target === "linux-aarch64"
          ? ["linux-aarch64", "linux-aarch64-musl"]
          : [target];
    for (const candidate of candidates) {
      const spec = binary[candidate];
      if (spec) {
        return {
          kind: "binary",
          target: candidate,
          archive: spec.archive,
          cmd: spec.cmd,
          args: [...(spec.args ?? [])],
          env: { ...(spec.env ?? {}) },
          ...(spec.sha256 ? { sha256: spec.sha256 } : {}),
        };
      }
    }
  }

  const npxReady = availableRunners?.npx !== false;
  const uvxReady = availableRunners?.uvx !== false;
  if (npx && npxReady) {
    return { kind: "npx", package: npx.package, args: [...(npx.args ?? [])], env: { ...(npx.env ?? {}) } };
  }
  if (uvx && uvxReady) {
    return { kind: "uvx", package: uvx.package, args: [...(uvx.args ?? [])], env: { ...(uvx.env ?? {}) } };
  }
  if (npx) {
    return { kind: "npx", package: npx.package, args: [...(npx.args ?? [])], env: { ...(npx.env ?? {}) } };
  }
  if (uvx) {
    return { kind: "uvx", package: uvx.package, args: [...(uvx.args ?? [])], env: { ...(uvx.env ?? {}) } };
  }
  return null;
}

export function customAgentSupportsChat(
  agent: Pick<CustomAgentRecord, "protocol"> | null | undefined,
): boolean {
  return agent?.protocol === "acp";
}

export function customAgentSupportsTerminal(
  agent: Pick<CustomAgentRecord, "protocol" | "supportsTerminal"> | null | undefined,
): boolean {
  if (!agent) return false;
  if (agent.protocol === "pty-only") return true;
  return agent.supportsTerminal === true;
}

export function customAgentSwitchable(
  agent: Pick<CustomAgentRecord, "protocol" | "supportsTerminal"> | null | undefined,
): boolean {
  return customAgentSupportsChat(agent) && customAgentSupportsTerminal(agent);
}

/** Builds interactive terminal arguments for a custom CLI launch. */
export function buildCustomTerminalArgs(
  agent: Pick<
    CustomAgentRecord,
    "protocol" | "args" | "terminalArgs" | "resumeFlag" | "promptFlag" | "autoApproveFlag"
  >,
  options: {
    sessionId?: string;
    initialPrompt?: string;
    autoApprove?: boolean;
  } = {},
): string[] {
  const base =
    agent.protocol === "acp"
      ? [...(agent.terminalArgs ?? [])]
      : [...agent.args];
  if (options.autoApprove && agent.autoApproveFlag) {
    base.push(agent.autoApproveFlag);
  }
  if (options.sessionId && agent.resumeFlag) {
    base.push(agent.resumeFlag, options.sessionId);
  }
  if (options.initialPrompt && agent.promptFlag) {
    base.push(agent.promptFlag, options.initialPrompt);
  }
  return base;
}

/** Splits a user-entered space-separated argument string respecting basic quotes. */
export function splitArgString(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) args.push(current);
  return args;
}

export function formatArgString(args: readonly string[]): string {
  return args
    .map((arg) => (/[\s"'\\]/.test(arg) ? JSON.stringify(arg) : arg))
    .join(" ");
}
