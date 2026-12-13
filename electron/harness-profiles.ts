import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomically } from "./agent-launch";
import { isValidAccountId } from "../shared/accounts";
import {
  PROFILE_ID_RE,
  connectionCompatibleWithHarness,
  isProfileHarnessId,
  maskSecretHint,
  planProfileLaunch,
  validateConnectionBaseURL,
  validateModelName,
  validateProfileEnv,
  type HarnessProfile,
  type HarnessProfileInput,
  type HarnessProfilesSnapshot,
  type ModelConnectionAuthMode,
  type ModelConnectionInput,
  type ModelConnectionKind,
  type ModelConnectionView,
  type OpenAiWireApi,
  type ProfileLaunchPlan,
  type ResolvedModelConnection,
} from "../shared/harness-profiles";

/**
 * Main-process encrypted vault for Model Connections and Named Harness Profiles
 * (Phase 2 / T-98).
 *
 * Persisted to `${FEYNEST_DIR}/harness-profiles.json` with `0o600` permissions.
 * API keys are encrypted via Electron `safeStorage` and NEVER returned to the
 * renderer in plaintext; `resolveLaunch` decrypts strictly inside the main
 * process when building a PTY or Chat launch environment.
 */

export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plaintext: string): string;
  decrypt(ciphertextBase64: string): string;
}

interface StoredModelConnection {
  id: string;
  name: string;
  presetId?: string;
  kind: ModelConnectionKind;
  authMode: ModelConnectionAuthMode;
  wireApi?: OpenAiWireApi;
  baseURL: string;
  openaiBaseURL?: string;
  defaultModel?: string;
  encryptedApiKey?: string;
  secretHint?: string;
  createdAt: string;
  updatedAt: string;
}

interface StoredVaultFile {
  version: 1;
  connections: StoredModelConnection[];
  profiles: HarnessProfile[];
}

export interface ResolvedProfileLaunch {
  profile: HarnessProfile;
  connection: ModelConnectionView | null;
  plan: ProfileLaunchPlan;
}

const VALID_KINDS: ReadonlySet<string> = new Set(["multi", "anthropic", "openai"]);
const VALID_AUTH_MODES: ReadonlySet<string> = new Set(["api-key", "bearer", "none"]);
const VALID_WIRE_APIS: ReadonlySet<string> = new Set(["responses", "chat"]);

/**
 * Seamlessly upgrades legacy split OpenRouter/Ollama connections saved before
 * unified dual-protocol support so an existing encrypted API key immediately
 * works across Claude Code, Codex, and OpenCode without re-entry.
 */
function upgradeLegacyConnection(c: StoredModelConnection): StoredModelConnection {
  const normalizedBase = c.baseURL.replace(/\/+$/, "");
  if (
    (c.presetId === "openrouter-anthropic" && normalizedBase === "https://openrouter.ai/api") ||
    (c.presetId === "openrouter-openai" && normalizedBase === "https://openrouter.ai/api/v1")
  ) {
    return {
      ...c,
      presetId: "openrouter",
      kind: "multi",
      wireApi: "responses",
      baseURL: "https://openrouter.ai/api",
      openaiBaseURL: "https://openrouter.ai/api/v1",
    };
  }
  if (
    (c.presetId === "ollama-anthropic" && normalizedBase === "http://localhost:11434") ||
    (c.presetId === "ollama-openai" && normalizedBase === "http://localhost:11434/v1")
  ) {
    return {
      ...c,
      presetId: "ollama",
      kind: "multi",
      wireApi: "responses",
      baseURL: "http://localhost:11434",
      openaiBaseURL: "http://localhost:11434/v1",
    };
  }
  return c;
}

function normalizeHomeDir(raw: string | undefined, homeDir = os.homedir()): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("\0") || trimmed.includes("\n") || trimmed.includes("\r")) {
    throw new Error("Config folder path contains invalid characters.");
  }
  const expanded =
    trimmed === "~"
      ? homeDir
      : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? path.join(homeDir, trimmed.slice(2))
        : trimmed;
  if (!path.isAbsolute(expanded)) {
    throw new Error("Config folder must be an absolute path (or start with ~/ ).");
  }
  return path.normalize(expanded);
}

function sanitizeCustomModels(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const valid = validateModelName(item);
    if (valid && !seen.has(valid)) {
      seen.add(valid);
      out.push(valid);
    }
    if (out.length >= 32) break;
  }
  return out.length > 0 ? out : undefined;
}

function toConnectionView(stored: StoredModelConnection): ModelConnectionView {
  return {
    id: stored.id,
    name: stored.name,
    ...(stored.presetId ? { presetId: stored.presetId } : {}),
    kind: stored.kind,
    authMode: stored.authMode,
    ...(stored.wireApi ? { wireApi: stored.wireApi } : {}),
    baseURL: stored.baseURL,
    ...(stored.openaiBaseURL ? { openaiBaseURL: stored.openaiBaseURL } : {}),
    ...(stored.defaultModel ? { defaultModel: stored.defaultModel } : {}),
    hasSecret: Boolean(stored.encryptedApiKey),
    ...(stored.secretHint ? { secretHint: stored.secretHint } : {}),
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
  };
}

function makeSlugId(prefix: string, name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  const suffix = randomUUID().slice(0, 8);
  return slug ? `${prefix}-${slug}-${suffix}` : `${prefix}-${suffix}`;
}

export class HarnessProfileStore {
  private connections = new Map<string, StoredModelConnection>();
  private profiles = new Map<string, HarnessProfile>();

  constructor(
    private readonly filePath: string,
    private readonly cipher: SecretCipher,
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly homeDir: string = os.homedir(),
  ) {
    this.load();
  }

  private load(): void {
    this.connections.clear();
    this.profiles.clear();
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      console.warn(`[HarnessProfileStore] failed reading ${this.filePath}: ${String(error)}`);
      return;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<StoredVaultFile>;
      if (Array.isArray(parsed.connections)) {
        for (const c of parsed.connections) {
          if (
            c &&
            typeof c.id === "string" &&
            PROFILE_ID_RE.test(c.id) &&
            typeof c.name === "string" &&
            c.name.trim() &&
            VALID_KINDS.has(c.kind) &&
            VALID_AUTH_MODES.has(c.authMode) &&
            typeof c.baseURL === "string"
          ) {
            const loaded = upgradeLegacyConnection({
              id: c.id,
              name: c.name.trim(),
              ...(typeof c.presetId === "string" && c.presetId ? { presetId: c.presetId } : {}),
              kind: c.kind,
              authMode: c.authMode,
              ...(c.wireApi && VALID_WIRE_APIS.has(c.wireApi) ? { wireApi: c.wireApi } : {}),
              baseURL: c.baseURL,
              ...(typeof c.openaiBaseURL === "string" && c.openaiBaseURL
                ? { openaiBaseURL: c.openaiBaseURL }
                : {}),
              ...(typeof c.defaultModel === "string" && c.defaultModel ? { defaultModel: c.defaultModel } : {}),
              ...(typeof c.encryptedApiKey === "string" && c.encryptedApiKey
                ? { encryptedApiKey: c.encryptedApiKey }
                : {}),
              ...(typeof c.secretHint === "string" && c.secretHint ? { secretHint: c.secretHint } : {}),
              createdAt: typeof c.createdAt === "string" ? c.createdAt : this.now(),
              updatedAt: typeof c.updatedAt === "string" ? c.updatedAt : this.now(),
            });
            this.connections.set(loaded.id, loaded);
          }
        }
      }
      if (Array.isArray(parsed.profiles)) {
        for (const p of parsed.profiles) {
          if (
            p &&
            typeof p.id === "string" &&
            PROFILE_ID_RE.test(p.id) &&
            isProfileHarnessId(p.harnessId) &&
            typeof p.label === "string" &&
            p.label.trim()
          ) {
            this.profiles.set(p.id, {
              id: p.id,
              harnessId: p.harnessId,
              label: p.label.trim(),
              connectionId:
                typeof p.connectionId === "string" && this.connections.has(p.connectionId)
                  ? p.connectionId
                  : null,
              ...(isValidAccountId(p.accountId) ? { accountId: p.accountId } : p.accountId === null ? { accountId: null } : {}),
              ...(typeof p.defaultModel === "string" && p.defaultModel ? { defaultModel: p.defaultModel } : {}),
              ...(Array.isArray(p.customModels) && p.customModels.length > 0
                ? { customModels: p.customModels.filter((m): m is string => typeof m === "string" && Boolean(m.trim())) }
                : {}),
              ...(typeof p.homeDir === "string" && p.homeDir ? { homeDir: p.homeDir } : {}),
              ...(p.env && typeof p.env === "object" && !Array.isArray(p.env)
                ? { env: validateProfileEnv(p.env as Record<string, string>) }
                : {}),
              enabled: p.enabled !== false,
              createdAt: typeof p.createdAt === "string" ? p.createdAt : this.now(),
              updatedAt: typeof p.updatedAt === "string" ? p.updatedAt : this.now(),
            });
          }
        }
      }
    } catch (error) {
      console.warn(`[HarnessProfileStore] failed parsing ${this.filePath}: ${String(error)}`);
    }
  }

  private persist(): void {
    const payload: StoredVaultFile = {
      version: 1,
      connections: [...this.connections.values()],
      profiles: [...this.profiles.values()],
    };
    writeFileAtomically(this.filePath, JSON.stringify(payload, null, 2));
  }

  snapshot(): HarnessProfilesSnapshot {
    return {
      connections: [...this.connections.values()].map(toConnectionView),
      profiles: [...this.profiles.values()].map((p) => ({
        ...p,
        ...(p.customModels ? { customModels: [...p.customModels] } : {}),
        ...(p.env ? { env: { ...p.env } } : {}),
      })),
      encryptionAvailable: this.cipher.isAvailable(),
    };
  }

  getProfile(id: string): HarnessProfile | null {
    return this.profiles.get(id) ?? null;
  }

  /**
   * Main-process-only helper that decrypts a saved connection for live model
   * catalog discovery. Never exposed over IPC.
   */
  resolveConnectionForDiscovery(id: string): {
    connection: ResolvedModelConnection;
    presetId?: string;
  } | null {
    const stored = this.connections.get(id);
    if (!stored) return null;
    let apiKey = "";
    if (stored.encryptedApiKey) {
      if (!this.cipher.isAvailable()) {
        throw new Error(
          `Cannot decrypt API key for connection "${stored.name}": OS secure storage is unavailable.`,
        );
      }
      apiKey = this.cipher.decrypt(stored.encryptedApiKey);
    }
    return {
      connection: {
        id: stored.id,
        name: stored.name,
        kind: stored.kind,
        authMode: stored.authMode,
        ...(stored.wireApi ? { wireApi: stored.wireApi } : {}),
        baseURL: stored.baseURL,
        ...(stored.openaiBaseURL ? { openaiBaseURL: stored.openaiBaseURL } : {}),
        ...(stored.defaultModel ? { defaultModel: stored.defaultModel } : {}),
        apiKey,
      },
      ...(stored.presetId ? { presetId: stored.presetId } : {}),
    };
  }

  saveConnection(input: ModelConnectionInput): ModelConnectionView {
    if (!input || typeof input !== "object") {
      throw new Error("Invalid model connection payload.");
    }
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 80) {
      throw new Error("Connection name must be between 1 and 80 characters.");
    }
    if (!VALID_KINDS.has(input.kind)) {
      throw new Error("Connection type must be 'multi', 'anthropic', or 'openai'.");
    }
    const authMode: ModelConnectionAuthMode =
      input.authMode && VALID_AUTH_MODES.has(input.authMode)
        ? input.authMode
        : "api-key";
    const wireApi: OpenAiWireApi | undefined =
      input.kind === "openai" || input.kind === "multi"
        ? input.wireApi && VALID_WIRE_APIS.has(input.wireApi)
          ? input.wireApi
          : "responses"
        : undefined;
    const baseURL = validateConnectionBaseURL(input.baseURL);
    const openaiBaseURL =
      input.kind === "multi" && typeof input.openaiBaseURL === "string" && input.openaiBaseURL.trim()
        ? validateConnectionBaseURL(input.openaiBaseURL)
        : undefined;
    const defaultModel = validateModelName(input.defaultModel);
    const existing =
      input.id && PROFILE_ID_RE.test(input.id)
        ? this.connections.get(input.id)
        : undefined;
    if (input.id && !PROFILE_ID_RE.test(input.id)) {
      throw new Error("Invalid connection id.");
    }

    let encryptedApiKey = existing?.encryptedApiKey;
    let secretHint = existing?.secretHint;

    if (input.apiKey !== undefined) {
      const trimmedKey = input.apiKey.trim();
      if (!trimmedKey) {
        encryptedApiKey = undefined;
        secretHint = undefined;
      } else {
        if (!this.cipher.isAvailable()) {
          throw new Error(
            "OS secure storage (safeStorage) is unavailable; refusing to store an unencrypted API key.",
          );
        }
        encryptedApiKey = this.cipher.encrypt(trimmedKey);
        secretHint = maskSecretHint(trimmedKey);
      }
    }

    const timestamp = this.now();
    const id = existing?.id ?? input.id ?? makeSlugId("conn", name);
    const record: StoredModelConnection = {
      id,
      name,
      ...(typeof input.presetId === "string" && input.presetId.trim()
        ? { presetId: input.presetId.trim().slice(0, 48) }
        : {}),
      kind: input.kind,
      authMode,
      ...(wireApi ? { wireApi } : {}),
      baseURL,
      ...(openaiBaseURL ? { openaiBaseURL } : {}),
      ...(defaultModel ? { defaultModel } : {}),
      ...(encryptedApiKey ? { encryptedApiKey } : {}),
      ...(secretHint ? { secretHint } : {}),
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };

    this.connections.set(id, record);
    this.persist();
    return toConnectionView(record);
  }

  deleteConnection(id: string): boolean {
    if (!this.connections.delete(id)) return false;
    const timestamp = this.now();
    for (const [profileId, profile] of this.profiles.entries()) {
      if (profile.connectionId === id) {
        this.profiles.set(profileId, {
          ...profile,
          connectionId: null,
          updatedAt: timestamp,
        });
      }
    }
    this.persist();
    return true;
  }

  saveProfile(input: HarnessProfileInput): HarnessProfile {
    if (!input || typeof input !== "object") {
      throw new Error("Invalid harness profile payload.");
    }
    if (!isProfileHarnessId(input.harnessId)) {
      throw new Error("Unsupported harness for profile.");
    }
    const label = typeof input.label === "string" ? input.label.trim() : "";
    if (!label || label.length > 80) {
      throw new Error("Profile label must be between 1 and 80 characters.");
    }
    if (input.id && !PROFILE_ID_RE.test(input.id)) {
      throw new Error("Invalid profile id.");
    }
    const existing = input.id ? this.profiles.get(input.id) : undefined;

    let connectionId: string | null = null;
    if (input.connectionId) {
      const connection = this.connections.get(input.connectionId);
      if (!connection) {
        throw new Error("Selected model connection does not exist.");
      }
      if (!connectionCompatibleWithHarness(connection.kind, input.harnessId)) {
        throw new Error(
          `Connection "${connection.name}" (${connection.kind}) is not compatible with ${input.harnessId}.`,
        );
      }
      connectionId = connection.id;
    }

    const defaultModel = validateModelName(input.defaultModel);
    const customModels = sanitizeCustomModels(input.customModels);
    const accountId =
      input.accountId === null
        ? null
        : isValidAccountId(input.accountId)
          ? input.accountId
          : input.accountId === undefined
            ? existing?.accountId
            : undefined;
    const homeDir = accountId ? undefined : normalizeHomeDir(input.homeDir, this.homeDir);
    const env = validateProfileEnv(input.env);
    const timestamp = this.now();
    const id = existing?.id ?? input.id ?? makeSlugId("prof", `${input.harnessId}-${label}`);

    const profile: HarnessProfile = {
      id,
      harnessId: input.harnessId,
      label,
      connectionId,
      ...(accountId !== undefined ? { accountId } : {}),
      ...(defaultModel ? { defaultModel } : {}),
      ...(customModels ? { customModels } : {}),
      ...(homeDir ? { homeDir } : {}),
      ...(env ? { env } : {}),
      enabled: input.enabled ?? existing?.enabled ?? true,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };

    this.profiles.set(id, profile);
    this.persist();
    return {
      ...profile,
      ...(profile.customModels ? { customModels: [...profile.customModels] } : {}),
      ...(profile.env ? { env: { ...profile.env } } : {}),
    };
  }

  deleteProfile(id: string): boolean {
    if (!this.profiles.delete(id)) return false;
    this.persist();
    return true;
  }

  /**
   * One-time startup migration (T-105): converts legacy `profile.homeDir` entries
   * into first-class Accounts owned by `AccountRegistry`, links `profile.accountId`,
   * and clears `homeDir` so there is never dual ownership of `CLAUDE_CONFIG_DIR` / `CODEX_HOME`.
   */
  migrateLegacyHomeDirs(
    registerLegacyHome: (input: {
      harness: "claude" | "codex";
      configDir: string;
      profileId: string;
      profileLabel: string;
    }) => string,
  ): string[] {
    const notices: string[] = [];
    let dirty = false;
    const timestamp = this.now();

    for (const [id, profile] of this.profiles.entries()) {
      if (!profile.homeDir?.trim()) continue;
      const normalized = normalizeHomeDir(profile.homeDir, this.homeDir);
      if (!normalized) continue;

      if (profile.harnessId === "claude" || profile.harnessId === "codex") {
        // API-connected profiles use a Model Connection (not a subscription sign-in),
        // so preserve their isolated homeDir untouched instead of converting it to a subscription account.
        if (profile.connectionId) continue;
        const accountId = registerLegacyHome({
          harness: profile.harnessId,
          configDir: normalized,
          profileId: profile.id,
          profileLabel: profile.label,
        });
        const next: HarnessProfile = { ...profile, accountId, updatedAt: timestamp };
        delete next.homeDir;
        this.profiles.set(id, next);
        dirty = true;
        notices.push(`Migrated profile "${profile.label}" home folder into Sign-ins.`);
      } else if (profile.harnessId === "opencode") {
        notices.push(
          `Profile "${profile.label}" uses OpenCode config folder "${normalized}", which does not isolate OpenCode credentials (SQLite opencode.db).`,
        );
      } else if (profile.harnessId === "antigravity") {
        const next: HarnessProfile = { ...profile, updatedAt: timestamp };
        delete next.homeDir;
        this.profiles.set(id, next);
        dirty = true;
        notices.push(
          `Cleared unused config folder on Antigravity profile "${profile.label}" (agy always uses system login).`,
        );
      }
    }

    if (dirty) this.persist();
    return notices;
  }

  /** Clears `accountId` references on any profile pointing to a deleted account. */
  clearDeletedAccountId(accountId: string): void {
    let dirty = false;
    const timestamp = this.now();
    for (const [id, profile] of this.profiles.entries()) {
      if (profile.accountId === accountId) {
        this.profiles.set(id, { ...profile, accountId: null, updatedAt: timestamp });
        dirty = true;
      }
    }
    if (dirty) this.persist();
  }

  /**
   * Resolves a profile into a launch plan with decrypted credentials placed
   * strictly in `plan.env` (never in `plan.args`).
   */
  resolveLaunch(
    profileId: string | null | undefined,
    options: {
      expectedHarnessId?: string;
      inheritedEnv?: Record<string, string | undefined>;
      mode: "terminal" | "chat";
    },
  ): ResolvedProfileLaunch | null {
    if (!profileId) return null;
    const profile = this.profiles.get(profileId);
    if (!profile) return null;
    if (options.expectedHarnessId && profile.harnessId !== options.expectedHarnessId) {
      throw new Error(
        `Profile "${profile.label}" is configured for ${profile.harnessId}, not ${options.expectedHarnessId}.`,
      );
    }

    let resolvedConnection: ResolvedModelConnection | null = null;
    let connectionView: ModelConnectionView | null = null;
    if (profile.connectionId) {
      const stored = this.connections.get(profile.connectionId);
      if (!stored) {
        throw new Error(`Profile "${profile.label}" references a deleted connection.`);
      }
      let apiKey = "";
      if (stored.encryptedApiKey) {
        if (!this.cipher.isAvailable()) {
          throw new Error(
            `Cannot decrypt API key for connection "${stored.name}": OS secure storage is unavailable.`,
          );
        }
        apiKey = this.cipher.decrypt(stored.encryptedApiKey);
      }
      resolvedConnection = {
        id: stored.id,
        name: stored.name,
        kind: stored.kind,
        authMode: stored.authMode,
        ...(stored.wireApi ? { wireApi: stored.wireApi } : {}),
        baseURL: stored.baseURL,
        ...(stored.openaiBaseURL ? { openaiBaseURL: stored.openaiBaseURL } : {}),
        ...(stored.defaultModel ? { defaultModel: stored.defaultModel } : {}),
        apiKey,
      };
      connectionView = toConnectionView(stored);
    }

    const plan = planProfileLaunch(profile, resolvedConnection, {
      inheritedEnv: options.inheritedEnv,
      mode: options.mode,
    });

    return { profile, connection: connectionView, plan };
  }
}
