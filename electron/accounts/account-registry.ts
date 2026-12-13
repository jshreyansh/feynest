import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomically } from "../agent-launch";
import {
  buildAccountEnv,
  canonicalAccountIdentityKey,
  computeAccountStatus,
  isAccountHarnessId,
  isValidAccountId,
  resolveEffectiveAccountId,
  systemAccountId,
  type AccountEventRecord,
  type AccountHarnessId,
  type AccountLoginResult,
  type AccountMutationResult,
  type AccountQuotaSnapshot,
  type AccountRecord,
  type AccountsSnapshot,
  type AccountView,
  type HarnessReadOnlySummary,
  type StartAccountLoginInput,
} from "../../shared/accounts";
import {
  inspectAccountIdentity,
  inspectReadOnlyHarnessSummaries,
  runGuidedAccountLogin,
  runIsolatedAccountLogout,
  type AccountIdentityInspection,
  type CliCommandEnvOptions,
} from "./account-inspector";
import { copyAllowlistedConfigFromDefault } from "./account-provisioner";
import { QuotaHub } from "./quota-hub";

/**
 * Main-process AccountRegistry & AccountHomes resolver (T-105).
 *
 * - Owns `${FEYNEST_DIR}/accounts.json` (`0o600` atomic writes) and
 *   `${FEYNEST_DIR}/accounts/<harness>/acct_<hex>/` (`0o700` isolated dirs).
 * - Auto-seeds `system:claude` and `system:codex` (read-only discovery; NEVER sets
 *   `CLAUDE_CONFIG_DIR` or `CODEX_HOME` for system defaults).
 * - Provides `dirsFor(harness)` so every subsystem (quota, usage, sessions, skills,
 *   history) resolves all registered homes from one place.
 * - Appends structured audit events to `${FEYNEST_DIR}/account-events.jsonl` (rotated).
 */

interface StoredAccountsFile {
  version: 1;
  defaults: Partial<Record<AccountHarnessId, string>>;
  accounts: AccountRecord[];
}

export interface AccountHomeEntry {
  accountId: string;
  harness: AccountHarnessId;
  dir: string;
  isSystemDefault: boolean;
}

export interface ResolvedLaunchAccount {
  accountId: string;
  harness: AccountHarnessId;
  isSystemDefault: boolean;
  /** Isolated configDir for env injection (undefined for system default!). */
  configDir?: string;
  /** Always-present on-disk directory (e.g. ~/.claude for system default). */
  diskDir: string;
  /** Env vars to inject (`{}` for system default). */
  env: Record<string, string>;
}

export interface AccountRegistryOptions {
  feynestDir: string;
  homeDir?: string;
  quotaHub?: QuotaHub;
  now?: () => string;
  getCliOptions?: () => Promise<CliCommandEnvOptions> | CliCommandEnvOptions;
  getActiveSessionCounts?: () => Map<string, number>;
  provisionHooks?: (harness: AccountHarnessId, configDir: string) => void;
  moveToTrash?: (dirPath: string) => Promise<void> | void;
  inspectIdentity?: (
    harness: AccountHarnessId,
    configDir: string | undefined,
    options?: CliCommandEnvOptions,
  ) => Promise<AccountIdentityInspection>;
  inspectReadOnly?: (options?: { homeDir?: string }) => Promise<HarnessReadOnlySummary[]>;
  runLogin?: typeof runGuidedAccountLogin;
  runLogout?: typeof runIsolatedAccountLogout;
}

const MAX_EVENT_LOG_BYTES = 10 * 1024 * 1024;
const EVENT_KEEP_LINES = 2000;

function generateOpaqueAccountId(): string {
  return `acct_${randomBytes(5).toString("hex")}`;
}

function formatSourceLabel(account: AccountRecord, homeDir: string): string {
  if (account.isSystemDefault) {
    return account.harness === "claude"
      ? "~/.claude (System default)"
      : "~/.codex (System default)";
  }
  const dir = account.configDir ?? "";
  if (dir.startsWith(homeDir + path.sep)) {
    return `~/${dir.slice(homeDir.length + 1)}`;
  }
  return dir;
}

function isPathInsideDir(childPath: string, parentDir: string): boolean {
  let realParent: string;
  let realChild: string;
  try {
    realParent = fs.realpathSync(parentDir);
    realChild = fs.realpathSync(childPath);
  } catch {
    return false;
  }
  const rel = path.relative(realParent, realChild);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export class AccountRegistry {
  private readonly filePath: string;
  private readonly accountsRootDir: string;
  private readonly eventLogPath: string;
  private readonly homeDir: string;
  private readonly now: () => string;
  private readonly quotaHub: QuotaHub;
  private readonly accounts = new Map<string, AccountRecord>();
  private readonly defaults: Partial<Record<AccountHarnessId, string>> = {};
  private readonly activeLoginAborts = new Map<string, AbortController>();
  private readonly migrationNotices: string[] = [];
  private cachedReadOnlySummaries: HarnessReadOnlySummary[] = [];

  private readonly getCliOptions: () => Promise<CliCommandEnvOptions> | CliCommandEnvOptions;
  private readonly getActiveSessionCounts: () => Map<string, number>;
  private readonly provisionHooks?: (harness: AccountHarnessId, configDir: string) => void;
  private readonly moveToTrash: (dirPath: string) => Promise<void> | void;
  private readonly inspectIdentityFn: typeof inspectAccountIdentity;
  private readonly inspectReadOnlyFn: typeof inspectReadOnlyHarnessSummaries;
  private readonly runLoginFn: typeof runGuidedAccountLogin;
  private readonly runLogoutFn: typeof runIsolatedAccountLogout;

  constructor(options: AccountRegistryOptions) {
    this.filePath = path.join(options.feynestDir, "accounts.json");
    this.accountsRootDir = path.join(options.feynestDir, "accounts");
    this.eventLogPath = path.join(options.feynestDir, "account-events.jsonl");
    this.homeDir = options.homeDir ?? os.homedir();
    this.now = options.now ?? (() => new Date().toISOString());
    this.quotaHub = options.quotaHub ?? new QuotaHub();
    this.getCliOptions = options.getCliOptions ?? (() => ({ homeDir: this.homeDir }));
    this.getActiveSessionCounts = options.getActiveSessionCounts ?? (() => new Map());
    this.provisionHooks = options.provisionHooks;
    this.moveToTrash =
      options.moveToTrash ??
      ((dirPath) => {
        fs.rmSync(dirPath, { recursive: true, force: true });
      });
    this.inspectIdentityFn = options.inspectIdentity ?? inspectAccountIdentity;
    this.inspectReadOnlyFn = options.inspectReadOnly ?? inspectReadOnlyHarnessSummaries;
    this.runLoginFn = options.runLogin ?? runGuidedAccountLogin;
    this.runLogoutFn = options.runLogout ?? runIsolatedAccountLogout;

    this.load();
    this.ensureSystemDefaults();
  }

  getQuotaHub(): QuotaHub {
    return this.quotaHub;
  }

  addMigrationNotices(notices: readonly string[]): void {
    for (const notice of notices) {
      if (notice && !this.migrationNotices.includes(notice)) {
        this.migrationNotices.push(notice);
      }
    }
  }

  private load(): void {
    this.accounts.clear();
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      console.warn(`[AccountRegistry] failed reading ${this.filePath}: ${String(err)}`);
      return;
    }

    try {
      const parsed = JSON.parse(raw) as Partial<StoredAccountsFile>;
      if (Array.isArray(parsed.accounts)) {
        for (const a of parsed.accounts) {
          if (
            a &&
            isValidAccountId(a.id) &&
            isAccountHarnessId(a.harness) &&
            typeof a.label === "string" &&
            a.label.trim()
          ) {
            const isSystem = Boolean(a.isSystemDefault || a.id === systemAccountId(a.harness));
            this.accounts.set(a.id, {
              id: a.id,
              harness: a.harness,
              label: a.label.trim().slice(0, 80),
              isSystemDefault: isSystem,
              // System default MUST NEVER store configDir.
              ...(!isSystem && typeof a.configDir === "string" && a.configDir.trim()
                ? { configDir: path.normalize(a.configDir.trim()) }
                : {}),
              ...(typeof a.email === "string" && a.email ? { email: a.email } : {}),
              ...(typeof a.orgId === "string" && a.orgId ? { orgId: a.orgId } : {}),
              ...(typeof a.orgName === "string" && a.orgName ? { orgName: a.orgName } : {}),
              ...(typeof a.planTier === "string" && a.planTier ? { planTier: a.planTier } : {}),
              ...(typeof a.authMethod === "string" && a.authMethod ? { authMethod: a.authMethod } : {}),
              ...(typeof a.apiProvider === "string" && a.apiProvider ? { apiProvider: a.apiProvider } : {}),
              ...(a.loginExpiresAt !== undefined ? { loginExpiresAt: a.loginExpiresAt } : {}),
              status: a.status ?? "unknown",
              ...(typeof a.lastCheckedAt === "string" ? { lastCheckedAt: a.lastCheckedAt } : {}),
              ...(typeof a.lastUsedAt === "string" ? { lastUsedAt: a.lastUsedAt } : {}),
              createdAt: typeof a.createdAt === "string" ? a.createdAt : this.now(),
              updatedAt: typeof a.updatedAt === "string" ? a.updatedAt : this.now(),
              ...(typeof a.migratedFromProfileId === "string"
                ? { migratedFromProfileId: a.migratedFromProfileId }
                : {}),
            });
          }
        }
      }
      if (parsed.defaults && typeof parsed.defaults === "object") {
        for (const harness of ["claude", "codex"] as const) {
          const defId = parsed.defaults[harness];
          if (isValidAccountId(defId) && this.accounts.get(defId)?.harness === harness) {
            this.defaults[harness] = defId;
          }
        }
      }
    } catch (err) {
      console.warn(`[AccountRegistry] failed parsing ${this.filePath}: ${String(err)}`);
    }
  }

  private ensureSystemDefaults(): void {
    let dirty = false;
    const timestamp = this.now();
    for (const harness of ["claude", "codex"] as const) {
      const sysId = systemAccountId(harness);
      if (!this.accounts.has(sysId)) {
        this.accounts.set(sysId, {
          id: sysId,
          harness,
          label: "Default",
          isSystemDefault: true,
          status: "unknown",
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        dirty = true;
      }
      if (!this.defaults[harness] || !this.accounts.has(this.defaults[harness]!)) {
        this.defaults[harness] = sysId;
        dirty = true;
      }
    }
    if (dirty) this.persist();
  }

  private persist(): void {
    const payload: StoredAccountsFile = {
      version: 1,
      defaults: { ...this.defaults },
      accounts: [...this.accounts.values()],
    };
    writeFileAtomically(this.filePath, JSON.stringify(payload, null, 2));
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // ignore chmod failures on non-POSIX
    }
  }

  appendEvent(event: Omit<AccountEventRecord, "ts">): void {
    const record: AccountEventRecord = {
      ts: this.now(),
      ...event,
    };
    try {
      fs.mkdirSync(path.dirname(this.eventLogPath), { recursive: true });
      fs.appendFileSync(this.eventLogPath, JSON.stringify(record) + "\n", { mode: 0o600 });
      const stat = fs.statSync(this.eventLogPath);
      if (stat.size > MAX_EVENT_LOG_BYTES) {
        const lines = fs.readFileSync(this.eventLogPath, "utf8").split("\n").filter(Boolean);
        const kept = lines.slice(-EVENT_KEEP_LINES).join("\n") + "\n";
        writeFileAtomically(this.eventLogPath, kept);
      }
    } catch {
      // event logging must never break primary actions
    }
  }

  /**
   * AccountHomes resolver: returns every registered home directory on disk for a
   * harness (system default + all isolated accounts). Used by quota, usage,
   * session-scanner, session-file, and skill-manager provisioning.
   */
  dirsFor(harness: AccountHarnessId): AccountHomeEntry[] {
    const out: AccountHomeEntry[] = [];
    for (const acct of this.accounts.values()) {
      if (acct.harness !== harness) continue;
      const dir = acct.isSystemDefault
        ? path.join(this.homeDir, harness === "claude" ? ".claude" : ".codex")
        : acct.configDir;
      if (!dir) continue;
      out.push({
        accountId: acct.id,
        harness,
        dir,
        isSystemDefault: acct.isSystemDefault,
      });
    }
    return out;
  }

  /**
   * Re-provisions Feynest plugin & lifecycle hooks into every isolated account folder
   * (called on startup / app update so extra accounts stay in sync).
   */
  provisionAllIsolatedAccounts(): void {
    if (!this.provisionHooks) return;
    for (const acct of this.accounts.values()) {
      if (!acct.isSystemDefault && acct.configDir) {
        try {
          this.provisionHooks(acct.harness, acct.configDir);
        } catch (err) {
          console.warn(`[AccountRegistry] failed provisioning ${acct.id}: ${String(err)}`);
        }
      }
    }
  }

  getAccount(accountId: string | null | undefined): AccountRecord | null {
    if (!accountId) return null;
    return this.accounts.get(accountId) ?? null;
  }

  hasAccountForHarness(harness: AccountHarnessId, accountId: string | null | undefined): boolean {
    const acct = this.getAccount(accountId);
    return Boolean(acct && acct.harness === harness);
  }

  /** Returns the on-disk config directory for a specific accountId (or system default path). */
  diskDirForAccount(harness: AccountHarnessId, accountId: string | null | undefined): string {
    const acct = this.getAccount(accountId);
    if (acct && acct.harness === harness && !acct.isSystemDefault && acct.configDir) {
      return acct.configDir;
    }
    return path.join(this.homeDir, harness === "claude" ? ".claude" : ".codex");
  }

  /** Returns `configDir` ONLY for isolated accounts (`undefined` for system default). */
  isolatedConfigDirForAccount(harness: AccountHarnessId, accountId: string | null | undefined): string | undefined {
    const acct = this.getAccount(accountId);
    if (acct && acct.harness === harness && !acct.isSystemDefault && acct.configDir) {
      return acct.configDir;
    }
    return undefined;
  }

  getDefaultAccountId(harness: AccountHarnessId): string {
    const id = this.defaults[harness];
    if (id && this.accounts.has(id)) return id;
    return systemAccountId(harness);
  }

  /**
   * Resolves which concrete account a NEW session launch binds to using the single
   * precedence chain: per-launch > profile.accountId > folder > harness default > system.
   */
  resolveLaunchAccount(input: {
    harness: AccountHarnessId;
    explicitAccountId?: string | null;
    profileAccountId?: string | null;
    folderAccountId?: string | null;
    touchLastUsed?: boolean;
  }): ResolvedLaunchAccount {
    const availableIds = new Set(
      [...this.accounts.values()]
        .filter((a) => a.harness === input.harness)
        .map((a) => a.id),
    );
    const resolvedId = resolveEffectiveAccountId({
      harness: input.harness,
      explicitAccountId: input.explicitAccountId,
      profileAccountId: input.profileAccountId,
      folderAccountId: input.folderAccountId,
      harnessDefaultAccountId: this.defaults[input.harness],
      availableAccountIds: availableIds,
    });
    const acct = this.accounts.get(resolvedId) ?? this.accounts.get(systemAccountId(input.harness))!;
    const diskDir = acct.isSystemDefault
      ? path.join(this.homeDir, input.harness === "claude" ? ".claude" : ".codex")
      : acct.configDir!;

    // Update lastUsedAt when launching an actual agent session (skipped for passive plain-shell env lookups).
    if (input.touchLastUsed !== false) {
      acct.lastUsedAt = this.now();
      this.persist();
    }

    return {
      accountId: acct.id,
      harness: input.harness,
      isSystemDefault: acct.isSystemDefault,
      ...(acct.isSystemDefault ? {} : { configDir: acct.configDir }),
      diskDir,
      env: buildAccountEnv(acct),
    };
  }

  /**
   * Registers a legacy `HarnessProfile.homeDir` as a first-class Account during startup
   * migration, deduplicating if an account for that path already exists.
   */
  registerLegacyProfileHome(input: {
    harness: AccountHarnessId;
    configDir: string;
    profileId: string;
    profileLabel: string;
  }): string {
    const normalized = path.normalize(input.configDir);
    const sysPath = path.join(this.homeDir, input.harness === "claude" ? ".claude" : ".codex");
    if (normalized === path.normalize(sysPath)) {
      return systemAccountId(input.harness);
    }
    for (const existing of this.accounts.values()) {
      if (existing.harness === input.harness && existing.configDir === normalized) {
        return existing.id;
      }
    }
    const id = generateOpaqueAccountId();
    const timestamp = this.now();
    this.accounts.set(id, {
      id,
      harness: input.harness,
      label: input.profileLabel.slice(0, 60) || "Migrated",
      isSystemDefault: false,
      configDir: normalized,
      status: "unknown",
      migratedFromProfileId: input.profileId,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    this.persist();
    return id;
  }

  private toView(account: AccountRecord, activeCounts: Map<string, number>): AccountView {
    const quota = this.quotaHub.getCached(account.id);
    const computedStatus =
      account.status === "unknown" ||
      account.status === "signed_out" ||
      account.status === "expired" ||
      account.status === "api_key_mode"
        ? account.status
        : computeAccountStatus({
            loggedIn: true,
            authMethod: account.authMethod,
            apiProvider: account.apiProvider,
            loginExpiresAt: account.loginExpiresAt,
            quota,
          });

    return {
      id: account.id,
      harness: account.harness,
      label: account.label,
      isSystemDefault: account.isSystemDefault,
      isDefault: this.defaults[account.harness] === account.id,
      sourceLabel: formatSourceLabel(account, this.homeDir),
      ...(account.email ? { email: account.email } : {}),
      ...(account.orgId ? { orgId: account.orgId } : {}),
      ...(account.orgName ? { orgName: account.orgName } : {}),
      ...(account.planTier ? { planTier: account.planTier } : {}),
      ...(account.authMethod ? { authMethod: account.authMethod } : {}),
      ...(account.apiProvider ? { apiProvider: account.apiProvider } : {}),
      ...(account.loginExpiresAt !== undefined ? { loginExpiresAt: account.loginExpiresAt } : {}),
      status: account.status === "unknown" && !quota ? "unknown" : computedStatus,
      quota,
      activeSessions: activeCounts.get(account.id) ?? 0,
      ...(account.lastCheckedAt ? { lastCheckedAt: account.lastCheckedAt } : {}),
      ...(account.lastUsedAt ? { lastUsedAt: account.lastUsedAt } : {}),
    };
  }

  snapshot(): AccountsSnapshot {
    const activeCounts = this.getActiveSessionCounts();
    const ordered = [...this.accounts.values()].sort((a, b) => {
      if (a.harness !== b.harness) return a.harness.localeCompare(b.harness);
      if (a.isSystemDefault !== b.isSystemDefault) return a.isSystemDefault ? -1 : 1;
      return a.createdAt.localeCompare(b.createdAt);
    });
    return {
      accounts: ordered.map((a) => this.toView(a, activeCounts)),
      defaults: { ...this.defaults },
      readOnlySummaries: [...this.cachedReadOnlySummaries],
      migrationNotices: [...this.migrationNotices],
    };
  }

  private applyInspection(account: AccountRecord, insp: AccountIdentityInspection): void {
    const timestamp = this.now();
    account.email = insp.email;
    account.orgId = insp.orgId;
    account.orgName = insp.orgName;
    account.planTier = insp.planTier;
    account.authMethod = insp.authMethod;
    account.apiProvider = insp.apiProvider;
    account.loginExpiresAt = insp.loginExpiresAt ?? null;
    account.status = insp.status;
    account.lastCheckedAt = timestamp;
    account.updatedAt = timestamp;
  }

  /**
   * Refreshes identity + quotas for all registered accounts (and read-only summaries).
   * Uses `QuotaHub` so repeated refreshes stay debounced and backoff-safe.
   */
  async refreshAll(options?: { forceQuota?: boolean }): Promise<AccountsSnapshot> {
    const cliOptions = await this.getCliOptions();
    const accounts = [...this.accounts.values()];

    await Promise.all([
      ...accounts.map(async (acct) => {
        try {
          const insp = await this.inspectIdentityFn(
            acct.harness,
            acct.isSystemDefault ? undefined : acct.configDir,
            cliOptions,
          );
          this.applyInspection(acct, insp);
        } catch {
          // keep last known metadata
        }
      }),
      this.inspectReadOnlyFn({ homeDir: this.homeDir })
        .then((summaries) => {
          this.cachedReadOnlySummaries = summaries;
        })
        .catch(() => undefined),
    ]);

    // Auto-poll quotas for connected/active accounts via QuotaHub (skip signed-out / API-key mode).
    const pollTargets = accounts
      .filter((a) => a.status !== "signed_out" && a.status !== "api_key_mode")
      .map((a) => ({
        accountId: a.id,
        harness: a.harness,
        isSystemDefault: a.isSystemDefault,
        configDir: a.configDir,
      }));
    await this.quotaHub.refreshAll(pollTargets, { force: options?.forceQuota });

    // Recompute status now that quotas are updated.
    for (const acct of accounts) {
      const quota = this.quotaHub.getCached(acct.id);
      if (
        acct.status !== "unknown" &&
        acct.status !== "signed_out" &&
        acct.status !== "expired" &&
        acct.status !== "api_key_mode"
      ) {
        acct.status = computeAccountStatus({
          loggedIn: true,
          authMethod: acct.authMethod,
          apiProvider: acct.apiProvider,
          loginExpiresAt: acct.loginExpiresAt,
          quota,
        });
      }
    }

    this.persist();
    return this.snapshot();
  }

  async addAccountGuided(input: StartAccountLoginInput): Promise<AccountLoginResult> {
    if (!input || !isAccountHarnessId(input.harness)) {
      return { ok: false, errorCode: "invalid_input", error: "Unsupported harness." };
    }
    const label = typeof input.label === "string" ? input.label.trim() : "";
    if (!label || label.length > 80) {
      return { ok: false, errorCode: "invalid_input", error: "Label must be 1 to 80 characters." };
    }

    const id = generateOpaqueAccountId();
    const isolatedDir = path.normalize(path.join(this.accountsRootDir, input.harness, id));
    fs.mkdirSync(isolatedDir, { recursive: true, mode: 0o700 });

    const abort = new AbortController();
    this.activeLoginAborts.set(id, abort);

    try {
      const cliOptions = await this.getCliOptions();
      const loginRes = await this.runLoginFn({
        harness: input.harness,
        configDir: isolatedDir,
        isSystemDefault: false,
        signal: abort.signal,
        cliOptions,
      });

      if (!loginRes.ok || !loginRes.identity) {
        // Discard empty/failed folder safely.
        try { fs.rmSync(isolatedDir, { recursive: true, force: true }); } catch {}
        return {
          ok: false,
          errorCode: loginRes.errorCode ?? "cli_error",
          error: loginRes.error ?? "Sign-in did not complete.",
        };
      }

      // Check canonical (harness, orgId, email) deduplication so the user doesn't
      // accidentally create two isolated folders for the exact same org + email.
      const newKey = canonicalAccountIdentityKey({
        harness: input.harness,
        orgId: loginRes.identity.orgId,
        email: loginRes.identity.email,
      });
      if (newKey) {
        for (const existing of this.accounts.values()) {
          const existingKey = canonicalAccountIdentityKey({
            harness: existing.harness,
            orgId: existing.orgId,
            email: existing.email,
          });
          if (existingKey && existingKey === newKey) {
            // Logout & remove duplicate isolated folder cleanly.
            await this.runLogoutFn({ harness: input.harness, configDir: isolatedDir, cliOptions }).catch(() => false);
            try { fs.rmSync(isolatedDir, { recursive: true, force: true }); } catch {}
            return {
              ok: false,
              errorCode: "duplicate_identity",
              duplicateOfLabel: existing.label,
              error: `This sign-in is already added as "${existing.label}" (${existing.orgName || existing.email}).`,
            };
          }
        }
      }

      const timestamp = this.now();
      const record: AccountRecord = {
        id,
        harness: input.harness,
        label,
        isSystemDefault: false,
        configDir: isolatedDir,
        status: loginRes.identity.status,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      try {
        // Optional one-time allowlisted copy (never symlinks, never secrets/history).
        if (input.copyFromDefault) {
          copyAllowlistedConfigFromDefault(input.harness, isolatedDir, { homeDir: this.homeDir });
        }
        // Always provision Feynest's plugin & lifecycle hooks inside the new isolated dir.
        this.provisionHooks?.(input.harness, isolatedDir);

        this.applyInspection(record, loginRes.identity);
        this.accounts.set(id, record);
        this.persist();
      } catch (setupErr) {
        // Roll back cleanly so failed provisioning or persistence never leaves orphaned folders or Keychain entries.
        this.accounts.delete(id);
        await this.runLogoutFn({ harness: input.harness, configDir: isolatedDir, cliOptions }).catch(() => false);
        try { fs.rmSync(isolatedDir, { recursive: true, force: true }); } catch {}
        return {
          ok: false,
          errorCode: "cli_error",
          error: `Failed finishing sign-in setup: ${setupErr instanceof Error ? setupErr.message : String(setupErr)}`,
        };
      }

      // Prime quota via QuotaHub.
      await this.quotaHub.getQuota({
        accountId: id,
        harness: input.harness,
        isSystemDefault: false,
        configDir: isolatedDir,
      });

      this.appendEvent({
        type: "account.added",
        harness: input.harness,
        accountId: id,
        accountLabel: label,
        detail: `Added isolated ${input.harness} sign-in (${record.email ?? "connected"})`,
      });

      return {
        ok: true,
        account: this.toView(record, this.getActiveSessionCounts()),
      };
    } finally {
      this.activeLoginAborts.delete(id);
    }
  }

  cancelPendingLogins(): void {
    for (const abort of this.activeLoginAborts.values()) {
      abort.abort();
    }
    this.activeLoginAborts.clear();
  }

  async reauthAccount(accountId: string): Promise<AccountLoginResult> {
    if (!isValidAccountId(accountId)) {
      return { ok: false, errorCode: "invalid_input", error: "Invalid account id." };
    }
    const account = this.accounts.get(accountId);
    if (!account) {
      return { ok: false, errorCode: "invalid_input", error: "Account not found." };
    }

    const abort = new AbortController();
    this.activeLoginAborts.set(accountId, abort);
    try {
      const cliOptions = await this.getCliOptions();
      const res = await this.runLoginFn({
        harness: account.harness,
        configDir: account.isSystemDefault ? undefined : account.configDir,
        isSystemDefault: account.isSystemDefault,
        signal: abort.signal,
        cliOptions,
      });
      if (!res.ok || !res.identity) {
        return {
          ok: false,
          errorCode: res.errorCode ?? "cli_error",
          error: res.error ?? "Re-authentication failed.",
        };
      }
      this.applyInspection(account, res.identity);
      this.persist();
      await this.quotaHub.getQuota(
        {
          accountId: account.id,
          harness: account.harness,
          isSystemDefault: account.isSystemDefault,
          configDir: account.configDir,
        },
        { force: true },
      );
      this.appendEvent({
        type: "auth.refreshed",
        harness: account.harness,
        accountId: account.id,
        accountLabel: account.label,
        detail: account.isSystemDefault
          ? "System default sign-in re-authenticated"
          : "Isolated sign-in re-authenticated and verified",
      });
      return {
        ok: true,
        account: this.toView(account, this.getActiveSessionCounts()),
      };
    } finally {
      this.activeLoginAborts.delete(accountId);
    }
  }

  setDefault(accountId: string, source = "Settings"): AccountMutationResult {
    if (!isValidAccountId(accountId)) {
      return { ok: false, error: "Invalid account id." };
    }
    const target = this.accounts.get(accountId);
    if (!target) {
      return { ok: false, error: "Account not found." };
    }
    const prevId = this.defaults[target.harness];
    const prevLabel = prevId ? this.accounts.get(prevId)?.label ?? prevId : "none";
    if (prevId === target.id) {
      return { ok: true, snapshot: this.snapshot() };
    }
    this.defaults[target.harness] = target.id;
    target.updatedAt = this.now();
    this.persist();

    this.appendEvent({
      type: "account.switched",
      harness: target.harness,
      accountId: target.id,
      accountLabel: target.label,
      detail: `Default for new launches (${source}): ${prevLabel} -> ${target.label} (running chats unchanged)`,
    });
    return { ok: true, snapshot: this.snapshot() };
  }

  renameAccount(accountId: string, label: string): AccountMutationResult {
    if (!isValidAccountId(accountId)) {
      return { ok: false, error: "Invalid account id." };
    }
    const trimmed = label.trim();
    if (!trimmed || trimmed.length > 80) {
      return { ok: false, error: "Label must be 1 to 80 characters." };
    }
    const target = this.accounts.get(accountId);
    if (!target) {
      return { ok: false, error: "Account not found." };
    }
    const prev = target.label;
    target.label = trimmed;
    target.updatedAt = this.now();
    this.persist();
    this.appendEvent({
      type: "account.renamed",
      harness: target.harness,
      accountId: target.id,
      accountLabel: trimmed,
      detail: `Renamed display label "${prev}" -> "${trimmed}" (folder path unchanged)`,
    });
    return { ok: true, snapshot: this.snapshot() };
  }

  async removeAccount(
    accountId: string,
    onDeleted?: (accountId: string) => void,
  ): Promise<AccountMutationResult> {
    if (!isValidAccountId(accountId)) {
      return { ok: false, error: "Invalid account id." };
    }
    const target = this.accounts.get(accountId);
    if (!target) {
      return { ok: false, error: "Account not found." };
    }
    if (target.isSystemDefault) {
      return { ok: false, error: "System default sign-in cannot be removed." };
    }

    const activeSessions = this.getActiveSessionCounts().get(accountId) ?? 0;
    if (activeSessions > 0) {
      return {
        ok: false,
        activeSessions,
        error: `${activeSessions} active session${activeSessions === 1 ? "" : "s"} currently bound to "${target.label}". Close or hand off those sessions before removing.`,
      };
    }

    // Only logout CLI credentials and trash folders whose realpath is strictly inside `${FEYNEST_DIR}/accounts/`.
    // Legacy migrated folders outside Feynest's vault are unlinked only so user-owned logins outside Feynest stay intact.
    const isInsideVault = Boolean(target.configDir && isPathInsideDir(target.configDir, this.accountsRootDir));
    if (isInsideVault && target.configDir) {
      const cliOptions = await this.getCliOptions();
      await this.runLogoutFn({
        harness: target.harness,
        configDir: target.configDir,
        cliOptions,
      }).catch(() => false);

      try {
        await this.moveToTrash(target.configDir);
      } catch (err) {
        console.warn(`[AccountRegistry] failed trashing ${target.configDir}: ${String(err)}`);
      }
    }

    this.accounts.delete(accountId);
    this.quotaHub.clearAccount(accountId);
    if (this.defaults[target.harness] === accountId) {
      this.defaults[target.harness] = systemAccountId(target.harness);
    }
    onDeleted?.(accountId);
    this.persist();

    this.appendEvent({
      type: "account.removed",
      harness: target.harness,
      accountId: target.id,
      accountLabel: target.label,
      detail: isInsideVault
        ? `Logged out credentials and removed isolated sign-in "${target.label}"`
        : `Unlinked external sign-in "${target.label}" (folder and credentials untouched)`,
    });

    return { ok: true, snapshot: this.snapshot() };
  }
}
