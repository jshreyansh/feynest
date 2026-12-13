/**
 * Pure shared contracts and resolution helpers for Multi-Account Sign-ins (T-105).
 *
 * Platform boundary (AGENTS.md): zero Electron or Node built-in imports.
 * All credential storage, Keychain lookups, CLI spawns, and filesystem work
 * stay strictly in the Electron main process (`electron/accounts/*`).
 */

export type AccountHarnessId = "claude" | "codex";
export type AccountIsolationMode = "env-dir" | "none";

export type AccountStatus =
  | "connected"
  | "near_limit"
  | "rate_limited"
  | "expired"
  | "signed_out"
  | "api_key_mode"
  | "unknown";

export const ACCOUNT_WARN_THRESHOLD = 0.8;
export const ACCOUNT_CRIT_THRESHOLD = 0.95;

export const ACCOUNT_ID_RE = /^(system:(claude|codex)|acct_[a-z0-9]{6,24})$/;

export interface AccountQuotaWindow {
  /** Normalized utilization in [0, 1]. */
  utilization: number;
  /** ISO-8601 timestamp when this window resets. */
  resetsAt: string;
}

export interface AccountQuotaSnapshot {
  fiveHour: AccountQuotaWindow;
  sevenDay: AccountQuotaWindow;
  fetchedAt: number;
  source: "oauth-api" | "app-server" | "jsonl" | "stream";
  stale?: boolean;
  rateLimited?: boolean;
}

export interface AccountRecord {
  id: string;
  harness: AccountHarnessId;
  label: string;
  isSystemDefault: boolean;
  /**
   * Canonicalized isolated directory path.
   * MUST be undefined for `isSystemDefault: true` so CLAUDE_CONFIG_DIR / CODEX_HOME
   * is never injected for the system default (Claude hashes CLAUDE_CONFIG_DIR into
   * its macOS Keychain service name whenever the env var is set).
   */
  configDir?: string;
  email?: string;
  orgId?: string;
  orgName?: string;
  planTier?: string;
  authMethod?: string;
  apiProvider?: string;
  loginExpiresAt?: string | null;
  status: AccountStatus;
  lastCheckedAt?: string;
  lastUsedAt?: string;
  createdAt: string;
  updatedAt: string;
  migratedFromProfileId?: string;
}

/** Renderer-safe account view. Never contains OAuth tokens or secrets. */
export interface AccountView {
  id: string;
  harness: AccountHarnessId;
  label: string;
  isSystemDefault: boolean;
  isDefault: boolean;
  /** Display-friendly source path (e.g. "~/.claude (System default)" or "~/.feynest/accounts/claude/acct_xxxx"). */
  sourceLabel: string;
  email?: string;
  orgId?: string;
  orgName?: string;
  planTier?: string;
  authMethod?: string;
  apiProvider?: string;
  loginExpiresAt?: string | null;
  status: AccountStatus;
  quota: AccountQuotaSnapshot | null;
  activeSessions: number;
  lastCheckedAt?: string;
  lastUsedAt?: string;
}

export interface HarnessReadOnlySummary {
  harness: "antigravity" | "opencode";
  title: string;
  badge: string;
  detail: string;
  note: string;
  connected: boolean;
}

export interface AccountsSnapshot {
  accounts: AccountView[];
  defaults: Partial<Record<AccountHarnessId, string>>;
  readOnlySummaries: HarnessReadOnlySummary[];
  migrationNotices: string[];
}

export interface StartAccountLoginInput {
  harness: AccountHarnessId;
  label: string;
  copyFromDefault?: boolean;
}

export interface ReauthAccountInput {
  accountId: string;
}

export type AccountLoginErrorCode =
  | "cancelled"
  | "timeout"
  | "wrong_directory"
  | "duplicate_identity"
  | "cli_error"
  | "invalid_input";

export interface AccountLoginResult {
  ok: boolean;
  account?: AccountView;
  error?: string;
  errorCode?: AccountLoginErrorCode;
  duplicateOfLabel?: string;
}

export interface AccountMutationResult {
  ok: boolean;
  error?: string;
  activeSessions?: number;
  snapshot?: AccountsSnapshot;
}

export interface AccountEventRecord {
  ts: string;
  type:
    | "account.added"
    | "account.removed"
    | "account.switched"
    | "account.renamed"
    | "session.launched"
    | "quota.warning"
    | "quota.rate_limited"
    | "auth.expired"
    | "auth.refreshed";
  harness: AccountHarnessId | "openrouter" | "other";
  accountId?: string;
  accountLabel: string;
  detail: string;
}

export interface ClaudeAuthStatusParsed {
  loggedIn: boolean;
  authMethod?: string;
  apiProvider?: string;
  configDirectory?: string;
  projectsDirectory?: string;
  loginExpiresAt?: string | null;
  email?: string;
  orgId?: string;
  orgName?: string;
  planTier?: string;
  subscriptionType?: string;
}

export function isAccountHarnessId(value: unknown): value is AccountHarnessId {
  return value === "claude" || value === "codex";
}

export function systemAccountId(harness: AccountHarnessId): string {
  return `system:${harness}`;
}

export function isValidAccountId(value: unknown): value is string {
  return typeof value === "string" && ACCOUNT_ID_RE.test(value);
}

/**
 * Canonical deduplication key: (harness, orgId/account_id, email).
 * Allows the same email across Personal and Team workspaces while detecting
 * duplicate logins to the same org.
 */
export function canonicalAccountIdentityKey(input: {
  harness: AccountHarnessId;
  orgId?: string | null;
  email?: string | null;
}): string | null {
  const email = input.email?.trim().toLowerCase() || "";
  const orgId = input.orgId?.trim().toLowerCase() || "";
  if (!email && !orgId) return null;
  return `${input.harness}:${orgId || "_"}:${email || "_"}`;
}

/**
 * Computes consistent account health using unified 80% warning / 95% critical thresholds.
 */
export function computeAccountStatus(input: {
  loggedIn: boolean;
  authMethod?: string;
  apiProvider?: string;
  loginExpiresAt?: string | null;
  quota?: AccountQuotaSnapshot | null;
  nowMs?: number;
}): AccountStatus {
  const nowMs = input.nowMs ?? Date.now();
  const method = (input.authMethod ?? "").toLowerCase();
  const provider = (input.apiProvider ?? "").toLowerCase();

  if (
    method === "api_key" ||
    method === "apikey" ||
    method === "console" ||
    (provider && provider !== "firstparty" && provider !== "chatgpt" && provider !== "oauth")
  ) {
    return "api_key_mode";
  }

  if (!input.loggedIn) {
    return "signed_out";
  }

  if (input.loginExpiresAt) {
    const expMs = Date.parse(input.loginExpiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      return "expired";
    }
  }

  if (input.quota) {
    if (input.quota.rateLimited) return "rate_limited";
    const maxUtil = Math.max(input.quota.fiveHour.utilization, input.quota.sevenDay.utilization);
    if (maxUtil >= ACCOUNT_CRIT_THRESHOLD) return "rate_limited";
    if (maxUtil >= ACCOUNT_WARN_THRESHOLD) return "near_limit";
  }

  return "connected";
}

/**
 * Single precedence rule for choosing which sign-in a NEW session launch binds to:
 *   1. Explicit per-launch `accountId`
 *   2. `profile.accountId`
 *   3. Per-folder default `accountId` (Step B)
 *   4. Harness global default `accountId`
 *   5. System default (`system:<harness>`)
 */
export function resolveEffectiveAccountId(input: {
  harness: AccountHarnessId;
  explicitAccountId?: string | null;
  profileAccountId?: string | null;
  folderAccountId?: string | null;
  harnessDefaultAccountId?: string | null;
  availableAccountIds: ReadonlySet<string>;
}): string {
  const candidates = [
    input.explicitAccountId,
    input.profileAccountId,
    input.folderAccountId,
    input.harnessDefaultAccountId,
    systemAccountId(input.harness),
  ];
  for (const id of candidates) {
    if (id && input.availableAccountIds.has(id)) {
      return id;
    }
  }
  return systemAccountId(input.harness);
}

/**
 * Returns the environment variable override for an isolated account.
 * CRITICAL: Returns `{}` for `isSystemDefault: true` so CLAUDE_CONFIG_DIR / CODEX_HOME
 * is NEVER set for the system default account.
 */
export function buildAccountEnv(
  account: Pick<AccountRecord, "harness" | "isSystemDefault" | "configDir"> | null | undefined,
): Record<string, string> {
  if (!account || account.isSystemDefault || !account.configDir?.trim()) {
    return {};
  }
  if (account.harness === "claude") {
    return { CLAUDE_CONFIG_DIR: account.configDir };
  }
  if (account.harness === "codex") {
    return { CODEX_HOME: account.configDir };
  }
  return {};
}

/**
 * Robustly extracts JSON from `claude auth status --json` output even when
 * Claude exits with code 1 (`loggedIn: false`) or prints trailing control bytes.
 */
export function parseClaudeAuthStatusJson(stdout: string): ClaudeAuthStatusParsed | null {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const raw = JSON.parse(stdout.slice(start, end + 1)) as Record<string, unknown>;
    return {
      loggedIn: Boolean(raw.loggedIn),
      ...(typeof raw.authMethod === "string" ? { authMethod: raw.authMethod } : {}),
      ...(typeof raw.apiProvider === "string" ? { apiProvider: raw.apiProvider } : {}),
      ...(typeof raw.configDirectory === "string" ? { configDirectory: raw.configDirectory } : {}),
      ...(typeof raw.projectsDirectory === "string" ? { projectsDirectory: raw.projectsDirectory } : {}),
      loginExpiresAt: typeof raw.loginExpiresAt === "string" ? raw.loginExpiresAt : null,
      ...(typeof raw.email === "string" && raw.email.trim() ? { email: raw.email.trim() } : {}),
      ...(typeof raw.orgId === "string" && raw.orgId.trim() ? { orgId: raw.orgId.trim() } : {}),
      ...(typeof raw.orgName === "string" && raw.orgName.trim() ? { orgName: raw.orgName.trim() } : {}),
      ...(typeof raw.planTier === "string" && raw.planTier.trim() ? { planTier: raw.planTier.trim() } : {}),
      ...(typeof raw.subscriptionType === "string" && raw.subscriptionType.trim()
        ? { subscriptionType: raw.subscriptionType.trim() }
        : {}),
    };
  } catch {
    return null;
  }
}

/** Formats a plan tier slug like "pro", "max", "plus", "team" into a clean badge label. */
export function formatPlanTier(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === "pro") return "Pro";
  if (lower === "plus") return "Plus";
  if (lower === "team") return "Team";
  if (lower === "enterprise") return "Enterprise";
  if (lower === "max") return "Max";
  if (lower.includes("max_20x") || lower.includes("20x")) return "Max 20x";
  if (lower.includes("max_5x") || lower.includes("5x")) return "Max 5x";
  return raw.trim();
}
