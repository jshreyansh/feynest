import { agentCapabilities } from "./agent-adapters";

/**
 * Decoupled Harness × Model Connections & Named Profiles (Phase 2 / T-98).
 *
 * Pure module — zero Node or Electron imports so renderer UI, Electron main
 * process, and unit tests all share one contract and launch planner.
 *
 * Security invariants:
 * - Plaintext API keys never live in `ModelConnectionView` (what the renderer
 *   reads) and are never placed into CLI argv (`args`).
 * - Secrets only enter `env` inside the main process immediately before launch.
 * - Default built-in launches (no `profileId`) bypass this module completely.
 */

export type ProfileHarnessId = "claude" | "codex" | "opencode" | "antigravity";

export const PROFILE_HARNESS_IDS: readonly ProfileHarnessId[] = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
];

export function isProfileHarnessId(value: unknown): value is ProfileHarnessId {
  return (
    typeof value === "string" &&
    (PROFILE_HARNESS_IDS as readonly string[]).includes(value)
  );
}

/** Wire protocol family spoken by a Model Connection endpoint. */
export type ModelConnectionKind = "multi" | "anthropic" | "openai";

/** How the endpoint authenticates requests. */
export type ModelConnectionAuthMode = "api-key" | "bearer" | "none";

/** Codex wire_api setting for OpenAI-compatible endpoints. */
export type OpenAiWireApi = "responses" | "chat";

export interface ModelConnectionPreset {
  id: string;
  name: string;
  kind: ModelConnectionKind;
  authMode: ModelConnectionAuthMode;
  wireApi?: OpenAiWireApi;
  baseURL: string;
  /** OpenAI-compatible endpoint URL when `kind === "multi"` (defaults to `${baseURL}/v1`). */
  openaiBaseURL?: string;
  defaultModel: string;
  modelPlaceholder?: string;
  keyPlaceholder: string;
  hint: string;
  /** Custom presets expand Advanced endpoint fields by default in Settings. */
  isCustom?: boolean;
}

export const MODEL_CONNECTION_PRESETS: readonly ModelConnectionPreset[] = [
  {
    id: "openrouter",
    name: "OpenRouter",
    kind: "multi",
    authMode: "bearer",
    wireApi: "responses",
    baseURL: "https://openrouter.ai/api",
    openaiBaseURL: "https://openrouter.ai/api/v1",
    defaultModel: "",
    modelPlaceholder: "e.g. openrouter/free, anthropic/claude-sonnet-4",
    keyPlaceholder: "sk-or-v1-...",
    hint: "Works with Claude Code, Codex, and OpenCode — paste your key once",
  },
  {
    id: "ollama",
    name: "Ollama (Local)",
    kind: "multi",
    authMode: "none",
    wireApi: "responses",
    baseURL: "http://localhost:11434",
    openaiBaseURL: "http://localhost:11434/v1",
    defaultModel: "qwen3-coder",
    modelPlaceholder: "e.g. qwen3-coder, llama3.3",
    keyPlaceholder: "Not required for local Ollama",
    hint: "Works with Claude Code, Codex, and OpenCode — no API key needed",
  },
  {
    id: "anthropic",
    name: "Anthropic API",
    kind: "anthropic",
    authMode: "api-key",
    baseURL: "https://api.anthropic.com",
    defaultModel: "",
    modelPlaceholder: "e.g. claude-sonnet-4-20250514",
    keyPlaceholder: "sk-ant-...",
    hint: "Direct Anthropic API key for Claude Code or OpenCode",
  },
  {
    id: "openai",
    name: "OpenAI API",
    kind: "openai",
    authMode: "api-key",
    wireApi: "responses",
    baseURL: "https://api.openai.com/v1",
    defaultModel: "",
    modelPlaceholder: "e.g. gpt-5, gpt-4.1",
    keyPlaceholder: "sk-...",
    hint: "Direct OpenAI API key for Codex or OpenCode",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    kind: "openai",
    authMode: "api-key",
    wireApi: "responses",
    baseURL: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    modelPlaceholder: "e.g. deepseek-chat, deepseek-reasoner",
    keyPlaceholder: "sk-...",
    hint: "DeepSeek API for Codex or OpenCode",
  },
  {
    id: "google",
    name: "Google Gemini",
    kind: "openai",
    authMode: "api-key",
    wireApi: "responses",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-pro",
    modelPlaceholder: "e.g. gemini-2.5-pro, gemini-2.5-flash",
    keyPlaceholder: "AIza...",
    hint: "Gemini OpenAI-compatible API for Codex or OpenCode",
  },
  {
    id: "custom-anthropic",
    name: "Custom (Anthropic-compatible)",
    kind: "anthropic",
    authMode: "bearer",
    baseURL: "",
    defaultModel: "",
    modelPlaceholder: "e.g. claude-sonnet-4",
    keyPlaceholder: "API key or bearer token",
    hint: "Any Anthropic Messages API proxy or gateway (Claude Code, OpenCode)",
    isCustom: true,
  },
  {
    id: "custom-openai",
    name: "Custom (OpenAI-compatible)",
    kind: "openai",
    authMode: "api-key",
    wireApi: "responses",
    baseURL: "",
    defaultModel: "",
    modelPlaceholder: "e.g. gpt-4.1, qwen3-coder",
    keyPlaceholder: "API key",
    hint: "Any OpenAI-compatible gateway (vLLM, LiteLLM, LM Studio — Codex, OpenCode)",
    isCustom: true,
  },
];

const LEGACY_PRESET_ALIASES: Readonly<Record<string, string>> = {
  "openrouter-anthropic": "openrouter",
  "openrouter-openai": "openrouter",
  "ollama-anthropic": "ollama",
  "ollama-openai": "ollama",
};

export function canonicalPresetId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  return LEGACY_PRESET_ALIASES[id] ?? id;
}

export function findConnectionPreset(id: string | undefined): ModelConnectionPreset | undefined {
  const canonical = canonicalPresetId(id);
  if (!canonical) return undefined;
  return MODEL_CONNECTION_PRESETS.find((preset) => preset.id === canonical);
}

/**
 * Renderer-safe representation of a Model Connection.
 * Never carries plaintext secrets across IPC.
 */
export interface ModelConnectionView {
  id: string;
  name: string;
  presetId?: string;
  kind: ModelConnectionKind;
  authMode: ModelConnectionAuthMode;
  wireApi?: OpenAiWireApi;
  baseURL: string;
  openaiBaseURL?: string;
  defaultModel?: string;
  hasSecret: boolean;
  secretHint?: string;
  createdAt: string;
  updatedAt: string;
}

/** Input accepted from Settings UI when creating or updating a Model Connection. */
export interface ModelConnectionInput {
  id?: string;
  name: string;
  presetId?: string;
  kind: ModelConnectionKind;
  authMode?: ModelConnectionAuthMode;
  wireApi?: OpenAiWireApi;
  baseURL: string;
  openaiBaseURL?: string;
  defaultModel?: string;
  /**
   * `undefined` keeps any existing secret on edit;
   * `""` clears the stored secret;
   * a non-empty string encrypts and replaces the stored secret.
   */
  apiKey?: string;
}

/** A Named Harness Profile shown in agent pickers alongside built-in harnesses. */
export interface HarnessProfile {
  id: string;
  harnessId: ProfileHarnessId;
  label: string;
  connectionId?: string | null;
  /** Optional bound Subscription Sign-in (`AccountRecord.id`). `null`/omitted follows the harness default. */
  accountId?: string | null;
  defaultModel?: string;
  customModels?: string[];
  /** @deprecated Migrated to `accountId` on startup (T-105). Kept temporarily for backward-compatible reads. */
  homeDir?: string;
  /** Optional non-secret extra env vars (e.g. CLAUDE_CODE_USE_BEDROCK=1, AWS_REGION=us-east-1). */
  env?: Record<string, string>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface HarnessProfileInput {
  id?: string;
  harnessId: ProfileHarnessId;
  label: string;
  connectionId?: string | null;
  accountId?: string | null;
  defaultModel?: string;
  customModels?: string[];
  /** @deprecated Prefer `accountId`. */
  homeDir?: string;
  env?: Record<string, string>;
  enabled?: boolean;
}

export interface HarnessProfilesSnapshot {
  connections: ModelConnectionView[];
  profiles: HarnessProfile[];
  encryptionAvailable: boolean;
}

/** Main-process-only connection view with decrypted secret for launch planning. */
export interface ResolvedModelConnection {
  id: string;
  name: string;
  kind: ModelConnectionKind;
  authMode: ModelConnectionAuthMode;
  wireApi?: OpenAiWireApi;
  baseURL: string;
  openaiBaseURL?: string;
  defaultModel?: string;
  apiKey: string;
}

export interface ProfileLaunchPlan {
  /** Extra CLI flags to prepend or place before `--`. Never contains secrets. */
  args: string[];
  placement: "prepend" | "before-double-dash";
  /**
   * Env overrides for the launched agent process.
   * `undefined` explicitly unsets an inherited variable.
   */
  env: Record<string, string | undefined>;
  /** Initial model to request after chat session start when the protocol needs it. */
  initialModel?: string;
}

export const PROFILE_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MODEL_NAME_RE = /^[A-Za-z0-9._:[\]/@ -]{1,120}$/;

const BLOCKED_ENV_KEYS: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "SHELL",
  "USER",
  "LOGNAME",
  "NODE_OPTIONS",
  "ELECTRON_RUN_AS_NODE",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
]);

const BLOCKED_ENV_PREFIXES: readonly string[] = [
  "FEYNEST_",
  "DYLD_",
  "LD_",
  "ELECTRON_",
];

export function isAllowedProfileEnvKey(key: string): boolean {
  if (!ENV_KEY_RE.test(key)) return false;
  const upper = key.toUpperCase();
  if (BLOCKED_ENV_KEYS.has(upper)) return false;
  return !BLOCKED_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

/** Non-reversible display hint for a saved API key (never exposes the full key). */
export function maskSecretHint(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 10) return "••••";
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

/** Whether a Model Connection kind can be paired with a given harness. */
export function connectionCompatibleWithHarness(
  kind: ModelConnectionKind,
  harnessId: string,
): boolean {
  const support = agentCapabilities(harnessId)?.customEndpoint ?? "none";
  if (support === "anthropic") return kind === "anthropic" || kind === "multi";
  if (support === "openai-codex") return kind === "openai" || kind === "multi";
  if (support === "opencode-config") {
    return kind === "anthropic" || kind === "openai" || kind === "multi";
  }
  return false;
}

/** Short human-readable compatibility badge label for a connection kind. */
export function connectionCompatibilitySummary(kind: ModelConnectionKind): string {
  if (kind === "multi") return "Claude · Codex · OpenCode";
  if (kind === "anthropic") return "Claude · OpenCode";
  return "Codex · OpenCode";
}

/** Resolves the OpenAI-compatible base URL for a multi-protocol or OpenAI connection. */
export function resolveConnectionOpenAiBaseURL(connection: {
  baseURL: string;
  openaiBaseURL?: string;
}): string {
  const explicit = connection.openaiBaseURL?.trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const base = connection.baseURL.trim().replace(/\/+$/, "");
  if (/\/(v1|openai)$/i.test(base)) return base;
  return `${base}/v1`;
}

/** Whether a harness supports custom Model Connections at all. */
export function harnessSupportsConnections(harnessId: string): boolean {
  const support = agentCapabilities(harnessId)?.customEndpoint ?? "none";
  return support !== "none";
}

export function validateConnectionBaseURL(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Base URL is required.");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Base URL must be a valid http:// or https:// URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Base URL must use http:// or https://.");
  }
  return trimmed.replace(/\/+$/, "");
}

export function validateModelName(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!MODEL_NAME_RE.test(trimmed)) {
    throw new Error(`Invalid model name "${trimmed}".`);
  }
  return trimmed;
}

export function validateProfileEnv(
  raw: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!raw) return undefined;
  const entries = Object.entries(raw);
  if (entries.length === 0) return undefined;
  if (entries.length > 32) {
    throw new Error("A profile may define at most 32 custom environment variables.");
  }
  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of entries) {
    const key = rawKey.trim();
    if (!key) continue;
    if (!isAllowedProfileEnvKey(key)) {
      throw new Error(`Environment variable "${key}" is reserved or invalid.`);
    }
    if (typeof rawVal !== "string" || rawVal.includes("\0")) {
      throw new Error(`Environment variable "${key}" has an invalid value.`);
    }
    if (rawVal.length > 4096) {
      throw new Error(`Environment variable "${key}" is too long.`);
    }
    out[key] = rawVal;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function parseJsonObject(text: string | undefined): Record<string, unknown> {
  if (!text?.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Caller should not lose a launch because of unrelated invalid inherited JSON;
    // fail explicitly only when malformed JSON would silently wipe MCP config.
    throw new Error("Inherited OPENCODE_CONFIG_CONTENT is not valid JSON.");
  }
  throw new Error("Inherited OPENCODE_CONFIG_CONTENT must be a JSON object.");
}

function objectOrEmpty(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export const CODEX_CUSTOM_PROVIDER_ID = "feynest_custom";
export const CODEX_CUSTOM_ENV_KEY = "FEYNEST_CODEX_API_KEY";
export const OPENCODE_CUSTOM_PROVIDER_ID = "feynest_custom";
export const OPENCODE_CUSTOM_ENV_KEY = "FEYNEST_PROVIDER_API_KEY";

/**
 * Pure per-launch planner for a Named Harness Profile.
 *
 * Produces the exact CLI args and isolated env overrides for both Native
 * Terminal PTY launches and Structured Chat launches without mutating any
 * global CLI dotfiles (`~/.claude`, `~/.codex`, `~/.config/opencode`, etc.).
 */
export function planProfileLaunch(
  profile: HarnessProfile,
  connection: ResolvedModelConnection | null,
  options: {
    inheritedEnv?: Record<string, string | undefined>;
    mode: "terminal" | "chat";
  },
): ProfileLaunchPlan {
  if (connection && !connectionCompatibleWithHarness(connection.kind, profile.harnessId)) {
    throw new Error(
      `Connection "${connection.name}" (${connection.kind}) is not compatible with ${profile.harnessId}.`,
    );
  }

  const env: Record<string, string | undefined> = {};
  if (profile.env) {
    for (const [k, v] of Object.entries(profile.env)) {
      if (isAllowedProfileEnvKey(k)) env[k] = v;
    }
  }

  const effectiveModel = profile.defaultModel?.trim() || connection?.defaultModel?.trim() || undefined;

  if (profile.harnessId === "claude") {
    if (profile.homeDir?.trim()) {
      env.CLAUDE_CONFIG_DIR = profile.homeDir.trim();
    }
    if (connection) {
      env.ANTHROPIC_BASE_URL = connection.baseURL;
      if (connection.authMode === "api-key") {
        if (connection.apiKey) env.ANTHROPIC_API_KEY = connection.apiKey;
        env.ANTHROPIC_AUTH_TOKEN = undefined;
      } else if (connection.authMode === "bearer") {
        if (connection.apiKey) env.ANTHROPIC_AUTH_TOKEN = connection.apiKey;
        // Empty ANTHROPIC_API_KEY suppresses Claude Code's subscription login prompt
        // when routing through OpenRouter or an Anthropic-compatible proxy.
        env.ANTHROPIC_API_KEY = "";
      } else {
        // Local keyless endpoints (e.g. Ollama Anthropic API) still expect a non-empty token.
        env.ANTHROPIC_AUTH_TOKEN = connection.apiKey || "ollama";
        env.ANTHROPIC_API_KEY = "";
      }
    }
    if (effectiveModel) {
      env.ANTHROPIC_MODEL = effectiveModel;
    }
    return {
      args: [],
      placement: "before-double-dash",
      env,
      ...(effectiveModel ? { initialModel: effectiveModel } : {}),
    };
  }

  if (profile.harnessId === "codex") {
    const args: string[] = [];
    if (profile.homeDir?.trim()) {
      env.CODEX_HOME = profile.homeDir.trim();
    }
    if (connection) {
      const prefix = `model_providers.${CODEX_CUSTOM_PROVIDER_ID}`;
      const wireApi: OpenAiWireApi = connection.wireApi ?? "responses";
      const openAiBaseURL =
        connection.kind === "multi"
          ? resolveConnectionOpenAiBaseURL(connection)
          : connection.baseURL;
      // Secret stays strictly in env; argv only names the env var.
      env[CODEX_CUSTOM_ENV_KEY] =
        connection.apiKey || (connection.authMode === "none" ? "ollama" : "");
      const overrides = [
        `model_provider=${tomlString(CODEX_CUSTOM_PROVIDER_ID)}`,
        `${prefix}.name=${tomlString(connection.name)}`,
        `${prefix}.base_url=${tomlString(openAiBaseURL)}`,
        `${prefix}.env_key=${tomlString(CODEX_CUSTOM_ENV_KEY)}`,
        `${prefix}.wire_api=${tomlString(wireApi)}`,
        ...(connection.authMode === "none" ? [`${prefix}.requires_openai_auth=false`] : []),
      ];
      for (const override of overrides) args.push("-c", override);
    }
    if (effectiveModel) {
      args.push("-c", `model=${tomlString(effectiveModel)}`);
    }
    return {
      args,
      placement: "prepend",
      env,
      ...(effectiveModel ? { initialModel: effectiveModel } : {}),
    };
  }

  if (profile.harnessId === "opencode") {
    if (profile.homeDir?.trim()) {
      env.OPENCODE_CONFIG_DIR = profile.homeDir.trim();
    }
    let initialModel = effectiveModel;
    if (connection || effectiveModel) {
      const existingRaw =
        (typeof env.OPENCODE_CONFIG_CONTENT === "string"
          ? env.OPENCODE_CONFIG_CONTENT
          : undefined) ?? options.inheritedEnv?.OPENCODE_CONFIG_CONTENT;
      const config = parseJsonObject(existingRaw);

      if (connection) {
        env[OPENCODE_CUSTOM_ENV_KEY] =
          connection.apiKey || (connection.authMode === "none" ? "ollama" : "");
        const modelIds = new Set<string>();
        if (effectiveModel) {
          const bare = effectiveModel.startsWith(`${OPENCODE_CUSTOM_PROVIDER_ID}/`)
            ? effectiveModel.slice(`${OPENCODE_CUSTOM_PROVIDER_ID}/`.length)
            : effectiveModel;
          modelIds.add(bare);
        }
        for (const m of profile.customModels ?? []) {
          const trimmed = m.trim();
          if (trimmed) modelIds.add(trimmed);
        }
        const models: Record<string, { name: string }> = {};
        for (const id of modelIds) models[id] = { name: id };

        const providers = objectOrEmpty(config.provider);
        const openCodeBaseURL =
          connection.kind === "multi"
            ? resolveConnectionOpenAiBaseURL(connection)
            : connection.baseURL;
        config.provider = {
          ...providers,
          [OPENCODE_CUSTOM_PROVIDER_ID]: {
            npm:
              connection.kind === "anthropic"
                ? "@ai-sdk/anthropic"
                : "@ai-sdk/openai-compatible",
            name: connection.name,
            options: {
              baseURL: openCodeBaseURL,
              apiKey: `{env:${OPENCODE_CUSTOM_ENV_KEY}}`,
            },
            ...(Object.keys(models).length > 0 ? { models } : {}),
          },
        };
        if (effectiveModel) {
          initialModel = effectiveModel.includes("/")
            ? effectiveModel
            : `${OPENCODE_CUSTOM_PROVIDER_ID}/${effectiveModel}`;
          config.model = initialModel;
        }
      } else if (effectiveModel) {
        config.model = effectiveModel;
      }

      env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
    }

    return {
      args: [],
      placement: "prepend",
      env,
      ...(initialModel ? { initialModel } : {}),
    };
  }

  // Antigravity: multi-model single-account harness (`agy` reads `$HOME/.gemini/antigravity-cli`
  // directly and ignores GEMINI_CLI_HOME, so profiles supply model and custom non-secret env vars only).
  return {
    args: [],
    placement: "prepend",
    env,
    ...(effectiveModel ? { initialModel: effectiveModel } : {}),
  };
}

/** Applies a ProfileLaunchPlan's arguments onto existing CLI args without shifting `--`. */
export function mergeProfileArgs(
  baseArgs: readonly string[],
  plan: Pick<ProfileLaunchPlan, "args" | "placement">,
): string[] {
  if (plan.args.length === 0) return [...baseArgs];
  if (plan.placement === "prepend") {
    return [...plan.args, ...baseArgs];
  }
  const sep = baseArgs.indexOf("--");
  if (sep < 0) return [...baseArgs, ...plan.args];
  return [...baseArgs.slice(0, sep), ...plan.args, ...baseArgs.slice(sep)];
}
