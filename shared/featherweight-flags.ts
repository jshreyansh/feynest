/**
 * Featherweight Feynest feature flags & rollback switches (Wave 0 — Track T0;
 * updated in v0.67 to promote `livingPaper` to default-on).
 *
 * Canonical spec: docs/research/2026-12-29-featherweight-feynest-architecture.md
 * (Section 4.5 — Shipping and undoing).
 *
 * `livingPaper` defaults to `true` in v0.67 (with instant rollback via
 * `FEYNEST_FW_LIVING_PAPER=0` or persisted config `{ livingPaper: false }`),
 * while all other switches (`pipeChats`, `daemonUserTerminals`,
 * `compressedTranscripts`, `sharedArtifactProcess`) remain default-off (`false`).
 *
 * Pure shared module: zero Electron or Node built-in imports so renderer,
 * Electron main, and headless runtimes can all consume the exact same types
 * and resolution rules.
 */

export const FEATHERWEIGHT_FLAG_KEYS = [
  "pipeChats",
  "daemonUserTerminals",
  "livingPaper",
  "compressedTranscripts",
  "sharedArtifactProcess",
] as const;

export type FeatherweightFlagKey = (typeof FEATHERWEIGHT_FLAG_KEYS)[number];

export type FeatherweightFlags = Record<FeatherweightFlagKey, boolean>;

export type FeatherweightFlagSource = "default" | "config" | "env";

export interface FeatherweightFlagsSnapshot {
  readonly flags: FeatherweightFlags;
  readonly sources: Record<FeatherweightFlagKey, FeatherweightFlagSource>;
}

export interface FeatherweightFlagSpec {
  readonly key: FeatherweightFlagKey;
  readonly envVar: string;
  readonly defaultValue: boolean;
  readonly ownerTrack: "T3" | "T4" | "T6" | "T9";
  readonly rolloutWave: "Wave 1" | "Wave 2" | "Post-security-review";
  readonly description: string;
}

export const FEATHERWEIGHT_FLAG_ENV_VARS: Readonly<Record<FeatherweightFlagKey, string>> = Object.freeze({
  pipeChats: "FEYNEST_FW_PIPE_CHATS",
  daemonUserTerminals: "FEYNEST_FW_DAEMON_USER_TERMINALS",
  livingPaper: "FEYNEST_FW_LIVING_PAPER",
  compressedTranscripts: "FEYNEST_FW_COMPRESSED_TRANSCRIPTS",
  sharedArtifactProcess: "FEYNEST_FW_SHARED_ARTIFACT_PROCESS",
});

export const FEATHERWEIGHT_FLAG_SPECS: Readonly<Record<FeatherweightFlagKey, FeatherweightFlagSpec>> = Object.freeze({
  pipeChats: Object.freeze({
    key: "pipeChats",
    envVar: FEATHERWEIGHT_FLAG_ENV_VARS.pipeChats,
    defaultValue: false,
    ownerTrack: "T4",
    rolloutWave: "Wave 2",
    description: "Host manager chats on daemon pipe sessions so chats survive app quits and reloads.",
  }),
  daemonUserTerminals: Object.freeze({
    key: "daemonUserTerminals",
    envVar: FEATHERWEIGHT_FLAG_ENV_VARS.daemonUserTerminals,
    defaultValue: false,
    ownerTrack: "T3",
    rolloutWave: "Wave 2",
    description: "Host user-opened terminals in the detached worker daemon alongside agent terminals.",
  }),
  livingPaper: Object.freeze({
    key: "livingPaper",
    envVar: FEATHERWEIGHT_FLAG_ENV_VARS.livingPaper,
    defaultValue: true,
    ownerTrack: "T6",
    rolloutWave: "Wave 2",
    description: "Unified Living Paper surface lease broker (shared browser + artifact live budget and stillness by default).",
  }),
  compressedTranscripts: Object.freeze({
    key: "compressedTranscripts",
    envVar: FEATHERWEIGHT_FLAG_ENV_VARS.compressedTranscripts,
    defaultValue: false,
    ownerTrack: "T9",
    rolloutWave: "Wave 1",
    description: "Write zstd-compressed transcripts and deduplicated transcript images after dual-format reader support.",
  }),
  sharedArtifactProcess: Object.freeze({
    key: "sharedArtifactProcess",
    envVar: FEATHERWEIGHT_FLAG_ENV_VARS.sharedArtifactProcess,
    defaultValue: false,
    ownerTrack: "T6",
    rolloutWave: "Post-security-review",
    description: "Allow artifacts within the same workdesk to share a renderer process after security review.",
  }),
});

/**
 * Default Featherweight switches (v0.67): `livingPaper` is default-on (`true`,
 * rollback via `FEYNEST_FW_LIVING_PAPER=0` or `{ livingPaper: false }`), while
 * all other switches remain default-off (`false`).
 */
export const DEFAULT_FEATHERWEIGHT_FLAGS: Readonly<FeatherweightFlags> = Object.freeze({
  pipeChats: false,
  daemonUserTerminals: false,
  livingPaper: true,
  compressedTranscripts: false,
  sharedArtifactProcess: false,
});

const TRUTHY_ENV_VALUES = new Set(["1", "true", "yes", "on"]);
const FALSY_ENV_VALUES = new Set(["0", "false", "no", "off"]);

/**
 * Parses a boolean environment variable value (`1/0`, `true/false`, `yes/no`, `on/off`).
 * Returns `null` when unset, blank, or unrecognized so typos never silently enable a flag.
 */
export function parseFeatherweightEnvBoolean(raw: string | undefined): boolean | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return null;
  if (TRUTHY_ENV_VALUES.has(normalized)) return true;
  if (FALSY_ENV_VALUES.has(normalized)) return false;
  return null;
}

/**
 * Parses a persisted config/preferences payload (JSON string or plain object)
 * into a sanitized partial flag map. Unknown keys and non-boolean values are
 * ignored safely so corrupt or forward-version config files never throw.
 */
export function parseFeatherweightFlagConfig(raw: unknown): Partial<FeatherweightFlags> {
  let candidate: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return {};
    }
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return {};
  }
  const source = candidate as Record<string, unknown>;
  const nested =
    source.flags && typeof source.flags === "object" && !Array.isArray(source.flags)
      ? (source.flags as Record<string, unknown>)
      : source;

  const parsed: Partial<FeatherweightFlags> = {};
  for (const key of FEATHERWEIGHT_FLAG_KEYS) {
    const value = nested[key];
    if (typeof value === "boolean") {
      parsed[key] = value;
    }
  }
  return parsed;
}

/**
 * Serializes a partial or complete flag set for persistence in a config/prefs file.
 */
export function serializeFeatherweightFlagConfig(flags: Partial<FeatherweightFlags>): string {
  const sanitized = parseFeatherweightFlagConfig(flags);
  return `${JSON.stringify({ version: 1, flags: sanitized }, null, 2)}\n`;
}

export interface ResolveFeatherweightFlagsOptions {
  /** Environment map (e.g. `process.env` in main/headless). Takes highest precedence. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Persisted preferences/config object or raw JSON string. Overrides defaults when env is unset. */
  config?: Partial<FeatherweightFlags> | string | Record<string, unknown> | null;
}

/**
 * Resolves all Featherweight feature flags together with the source of each value.
 * Precedence: `env` (`FEYNEST_FW_*`) > `config` (persisted prefs) > `default` (`DEFAULT_FEATHERWEIGHT_FLAGS`).
 */
export function resolveFeatherweightFlagsWithSources(
  options: ResolveFeatherweightFlagsOptions = {},
): FeatherweightFlagsSnapshot {
  const env = options.env ?? {};
  const config = parseFeatherweightFlagConfig(options.config);

  const flags: FeatherweightFlags = { ...DEFAULT_FEATHERWEIGHT_FLAGS };
  const sources = {} as Record<FeatherweightFlagKey, FeatherweightFlagSource>;

  for (const key of FEATHERWEIGHT_FLAG_KEYS) {
    const envParsed = parseFeatherweightEnvBoolean(env[FEATHERWEIGHT_FLAG_ENV_VARS[key]]);
    if (envParsed !== null) {
      flags[key] = envParsed;
      sources[key] = "env";
      continue;
    }
    if (typeof config[key] === "boolean") {
      flags[key] = config[key];
      sources[key] = "config";
      continue;
    }
    flags[key] = DEFAULT_FEATHERWEIGHT_FLAGS[key];
    sources[key] = "default";
  }

  return { flags, sources };
}

/**
 * Resolves all Featherweight feature flags into a plain boolean map.
 * Precedence: `env` (`FEYNEST_FW_*`) > `config` (persisted prefs) > `default` (`DEFAULT_FEATHERWEIGHT_FLAGS`).
 */
export function resolveFeatherweightFlags(
  options: ResolveFeatherweightFlagsOptions = {},
): FeatherweightFlags {
  return resolveFeatherweightFlagsWithSources(options).flags;
}

export function isFeatherweightFlagEnabled(
  flags: Readonly<FeatherweightFlags>,
  key: FeatherweightFlagKey,
): boolean {
  return flags[key] === true;
}
