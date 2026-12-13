/**
 * Pure shared contracts and resolution helpers for Multi-Account Sign-ins (T-105).
 *
 * Platform boundary (AGENTS.md): zero Electron or Node built-in imports.
 * All credential storage, Keychain lookups, CLI spawns, and filesystem work
 * stay strictly in the Electron main process (`electron/accounts/*`).
 */

export type AccountHarnessId = "claude" | "codex" | "antigravity";
export type ParallelAccountHarnessId = "claude" | "codex";
export type AccountIsolationMode = "env-dir" | "active-slot" | "none";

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

export const ACCOUNT_ID_RE = /^(system:(claude|codex|antigravity)|acct_[a-z0-9]{6,24})$/;

export interface AccountQuotaWindow {
  /** Normalized utilization in [0, 1]. */
  utilization: number;
  /** ISO-8601 timestamp when this window resets. */
  resetsAt: string;
}

export interface AccountQuotaGroupSnapshot {
  name: string;
  fiveHour: AccountQuotaWindow;
  sevenDay: AccountQuotaWindow;
}

export interface AccountQuotaSnapshot {
  fiveHour: AccountQuotaWindow;
  sevenDay: AccountQuotaWindow;
  fetchedAt: number;
  source: "oauth-api" | "app-server" | "jsonl" | "stream" | "agy-cli";
  stale?: boolean;
  rateLimited?: boolean;
  /** Optional model-group breakdown (e.g. Antigravity Gemini Models vs Claude & GPT models). */
  groups?: AccountQuotaGroupSnapshot[];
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
  harness: "opencode";
  title: string;
  badge: string;
  detail: string;
  note: string;
  connected: boolean;
}

export interface AccountsSnapshot {
  accounts: AccountView[];
  defaults: Partial<Record<AccountHarnessId, string>>;
  /** Per-folder default sign-in overrides (`folderPath -> { claude?: accountId, codex?: accountId }`). */
  folderDefaults: Record<string, Partial<Record<AccountHarnessId, string>>>;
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
  return value === "claude" || value === "codex" || value === "antigravity";
}

/** Harnesses that support parallel env-dir isolation (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`). */
export function isParallelAccountHarnessId(value: unknown): value is ParallelAccountHarnessId {
  return value === "claude" || value === "codex";
}

export function accountIsolationForHarness(harness: AccountHarnessId): AccountIsolationMode {
  return harness === "antigravity" ? "active-slot" : "env-dir";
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
    (provider &&
      provider !== "firstparty" &&
      provider !== "chatgpt" &&
      provider !== "oauth" &&
      provider !== "google" &&
      provider !== "google oauth")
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

export interface AgyLoginStatusParsed {
  loggedIn: boolean;
  email?: string;
  authMethod?: string;
}

/**
 * Parses `agy login --status` output, e.g.:
 *   "Signed in as user@example.com (Google OAuth)."
 * or error output:
 *   "Error: not signed in; run 'agy login' to sign in"
 */
export function parseAgyLoginStatusOutput(stdout: string, stderr = ""): AgyLoginStatusParsed {
  const combined = `${stdout}\n${stderr}`;
  const match = combined.match(/Signed in as\s+([^\s()]+@[^\s()]+)(?:\s*\(([^)]+)\))?/i);
  if (match) {
    const email = match[1]?.trim();
    const authMethod = match[2]?.trim() || "Google OAuth";
    return {
      loggedIn: true,
      ...(email ? { email } : {}),
      authMethod,
    };
  }
  if (/Signed in as\s+(\S+)/i.test(combined)) {
    const fallback = combined.match(/Signed in as\s+([^\s(.]+)/i);
    return {
      loggedIn: true,
      ...(fallback?.[1] ? { email: fallback[1].trim() } : {}),
      authMethod: "Google OAuth",
    };
  }
  return { loggedIn: false };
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

/* -------------------------------------------------------------------------- */
/* Phase 2 & 3: Multi-Account Analytics, Forecasts, Reports & Failover        */
/* -------------------------------------------------------------------------- */

export type UsageAttributionKind = "subscription" | "api_connection" | "unattributed";

export interface AccountUsageBreakdown {
  accountId: string;
  label: string;
  harness: string;
  kind: UsageAttributionKind;
  email?: string;
  orgName?: string;
  planTier?: string;
  sessions: number;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
  totalTokens: number;
  /**
   * For `kind === "subscription"`: API-equivalent value (NOT a bill).
   * For `kind === "api_connection"`: estimated/real API spend.
   */
  cost: number;
}

export interface AccountProjectCell {
  accountId: string;
  accountLabel: string;
  harness: string;
  kind: UsageAttributionKind;
  projectPath: string;
  projectName: string;
  calls: number;
  totalTokens: number;
  cost: number;
}

export interface AccountModelCell {
  accountId: string;
  accountLabel: string;
  harness: string;
  kind: UsageAttributionKind;
  model: string;
  calls: number;
  totalTokens: number;
  cost: number;
}

export interface TimeToLimitForecast {
  accountId: string;
  harness: AccountHarnessId;
  label: string;
  window: "5h" | "7d";
  usedPercent: number;
  remainingPercent: number;
  /** Estimated percentage points consumed per hour in the active window (null when insufficient data). */
  burnPctPerHour: number | null;
  /** Estimated minutes until hitting 100% at current burn pace (null when idle/insufficient data). */
  estimatedMinutesToLimit: number | null;
  resetsAt: string;
  resetsInMinutes: number | null;
  willExhaustBeforeReset: boolean;
}

export interface AccountAnalyticsSummary {
  startDate: string;
  endDate: string;
  filterAccountId: string | null;
  filterProjectPath: string | null;
  totalSessions: number;
  totalCalls: number;
  totalTokens: number;
  /** Estimated active agent work time (ms) across sessions in range. */
  activeAgentMs?: number;
  /** Peak number of concurrent agents working simultaneously in range. */
  peakParallelAgents?: number;
  /** Subscription API-equivalent value (never presented as a direct bill). */
  subscriptionApiEquivalentUsd: number;
  /** API / proxy connection spend (visually separated from subscription value). */
  apiRealSpendUsd: number;
  /** Unattributed local usage not matched to a subscription sign-in or API connection. */
  unattributedApiEquivalentUsd?: number;
  accounts: AccountUsageBreakdown[];
  accountProjects: AccountProjectCell[];
  accountModels: AccountModelCell[];
  forecasts: TimeToLimitForecast[];
  throttleEvents: AccountEventRecord[];
  dailyByAccount: Array<{
    date: string;
    totalTokens: number;
    totalCost: number;
    byAccount: Record<string, { tokens: number; cost: number; calls: number }>;
  }>;
}

export type AccountReportFormat = "markdown" | "csv" | "json";

export interface AccountReportExportInput {
  format: AccountReportFormat;
  startDate: string;
  endDate: string;
  accountId?: string | null;
  projectPath?: string | null;
  /** Defaults to true: redacts emails, org names, and local filesystem paths. */
  redact?: boolean;
}

export interface AccountReportExportResult {
  ok: boolean;
  filename: string;
  content: string;
  mimeType: string;
  error?: string;
}

/**
 * Pure Time-to-Limit forecast for a 5-hour rolling subscription window.
 *
 * Uses elapsed time inside the current 5h window (`resetsAt - 5h` to `nowMs`)
 * to estimate current pace (`usedPercent / elapsedHours`) when utilization is
 * meaningful (>= 5% and at least 5 minutes elapsed).
 */
export function computeTimeToLimitForecast(input: {
  accountId: string;
  harness: AccountHarnessId;
  label: string;
  usedPercent: number;
  resetsAt: string;
  windowHours?: number;
  nowMs?: number;
}): TimeToLimitForecast {
  const nowMs = input.nowMs ?? Date.now();
  const windowHours = input.windowHours ?? 5;
  const used = Math.max(0, Math.min(100, Math.round(input.usedPercent)));
  const remaining = Math.max(0, 100 - used);
  const resetMs = input.resetsAt ? Date.parse(input.resetsAt) : Number.NaN;
  const resetsInMinutes =
    Number.isFinite(resetMs) && resetMs > nowMs
      ? Math.max(1, Math.round((resetMs - nowMs) / 60_000))
      : null;

  let burnPctPerHour: number | null = null;
  let estimatedMinutesToLimit: number | null = null;
  let willExhaustBeforeReset = false;

  if (used >= 100) {
    estimatedMinutesToLimit = 0;
    willExhaustBeforeReset = true;
  } else if (used >= 5 && resetsInMinutes !== null) {
    const windowMs = windowHours * 3_600_000;
    const elapsedMs = windowMs - (resetMs - nowMs);
    const elapsedHours = elapsedMs / 3_600_000;
    if (elapsedHours >= 5 / 60 && elapsedHours <= windowHours) {
      const rate = used / elapsedHours;
      if (rate > 0.25) {
        burnPctPerHour = Math.round(rate * 10) / 10;
        estimatedMinutesToLimit = Math.max(1, Math.round((remaining / rate) * 60));
        willExhaustBeforeReset = estimatedMinutesToLimit < resetsInMinutes;
      }
    }
  }

  return {
    accountId: input.accountId,
    harness: input.harness,
    label: input.label,
    window: windowHours === 168 ? "7d" : "5h",
    usedPercent: used,
    remainingPercent: remaining,
    burnPctPerHour,
    estimatedMinutesToLimit,
    resetsAt: input.resetsAt,
    resetsInMinutes,
    willExhaustBeforeReset,
  };
}

/**
 * Picks the healthiest available sign-in for a harness (used for launch "best headroom" hint
 * and 429 failover recommendation). Excludes `excludeAccountId` when provided.
 */
export function pickBestAccountForHarness(
  accounts: readonly AccountView[],
  harness: AccountHarnessId,
  excludeAccountId?: string | null,
): AccountView | null {
  const eligible = accounts.filter(
    (a) =>
      a.harness === harness &&
      a.id !== excludeAccountId &&
      a.status !== "signed_out" &&
      a.status !== "expired" &&
      a.status !== "rate_limited",
  );
  if (eligible.length === 0) return null;
  const score = (a: AccountView): number => {
    const statusPenalty = a.status === "near_limit" ? 1 : a.status === "unknown" ? 0.5 : 0;
    const util = a.quota
      ? Math.max(a.quota.fiveHour.utilization, a.quota.sevenDay.utilization * 0.7)
      : 0.35;
    return statusPenalty * 10 + util;
  };
  return [...eligible].sort((a, b) => score(a) - score(b))[0] ?? null;
}

export function redactEmailForReport(email: string | undefined): string {
  if (!email) return "";
  return "user@redacted";
}

export function redactPathForReport(projectPath: string, projectName: string): string {
  if (!projectPath || projectPath === "unknown") return projectName || "Other";
  const base = projectName || projectPath.split(/[\\/]/).filter(Boolean).pop() || "project";
  return `<workspace>/${base}`;
}

function csvEscape(value: string | number | boolean | null | undefined): string {
  let s = value === null || value === undefined ? "" : String(value);
  // Prevent CSV formula injection in spreadsheet apps (Excel / Sheets / Numbers).
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function scrubSensitiveText(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "user@redacted")
    .replace(/\/Users\/[^/\s]+/g, "~")
    .replace(/\/home\/[^/\s]+/g, "~")
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, "~");
}

function fmtUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}

/**
 * Builds a clean, shareable Markdown, CSV, or JSON usage report.
 * Defaults to `redact: true` so emails, org names, and absolute local paths
 * are never accidentally leaked when sharing with a team or client.
 */
export function buildAccountUsageReport(
  analytics: AccountAnalyticsSummary,
  options: { format: AccountReportFormat; redact?: boolean },
): AccountReportExportResult {
  const redact = options.redact !== false;
  const orgAliasMap = new Map<string, string>();
  const aliasOrg = (org?: string): string => {
    if (!org) return "";
    if (!redact) return org;
    if (!orgAliasMap.has(org)) {
      orgAliasMap.set(org, `Org #${orgAliasMap.size + 1}`);
    }
    return orgAliasMap.get(org)!;
  };

  const labelAliasMap = new Map<string, string>();
  const aliasLabel = (accountId: string, label: string): string => {
    if (!redact) return label;
    // Always scrub emails/paths even in user-chosen labels; alias labels that contain emails.
    const scrubbed = scrubSensitiveText(label);
    if (scrubbed !== label) {
      if (!labelAliasMap.has(accountId)) {
        labelAliasMap.set(accountId, `Account #${labelAliasMap.size + 1}`);
      }
      return labelAliasMap.get(accountId)!;
    }
    return scrubbed;
  };

  const sanitizedAccounts = analytics.accounts.map((a) => ({
    ...a,
    label: aliasLabel(a.accountId, a.label),
    email: redact ? redactEmailForReport(a.email) : a.email,
    orgName: a.orgName ? aliasOrg(a.orgName) : undefined,
  }));

  const sanitizedProjects = analytics.accountProjects.map((p) => ({
    ...p,
    accountLabel: aliasLabel(p.accountId, p.accountLabel),
    projectPath: redact ? redactPathForReport(p.projectPath, p.projectName) : p.projectPath,
  }));

  const sanitizedModels = analytics.accountModels.map((m) => ({
    ...m,
    accountLabel: aliasLabel(m.accountId, m.accountLabel),
  }));

  const sanitizedForecasts = analytics.forecasts.map((f) => ({
    ...f,
    label: aliasLabel(f.accountId, f.label),
  }));

  const sanitizedEvents = analytics.throttleEvents.map((ev) => ({
    ...ev,
    accountLabel: ev.accountLabel
      ? aliasLabel(ev.accountId ?? ev.accountLabel, ev.accountLabel)
      : ev.accountLabel,
    detail: redact ? scrubSensitiveText(ev.detail) : ev.detail,
  }));

  const rangeTag =
    analytics.startDate === analytics.endDate
      ? analytics.startDate
      : `${analytics.startDate}_to_${analytics.endDate}`;

  if (options.format === "json") {
    const payload = {
      generatedBy: "Feynest",
      redacted: redact,
      startDate: analytics.startDate,
      endDate: analytics.endDate,
      filterAccountId: analytics.filterAccountId,
      filterProjectPath:
        analytics.filterProjectPath && redact
          ? redactPathForReport(analytics.filterProjectPath, "")
          : analytics.filterProjectPath,
      totals: {
        sessions: analytics.totalSessions,
        calls: analytics.totalCalls,
        tokens: analytics.totalTokens,
        activeAgentMs: analytics.activeAgentMs ?? 0,
        peakParallelAgents: analytics.peakParallelAgents ?? 0,
        subscriptionApiEquivalentUsd: Number(analytics.subscriptionApiEquivalentUsd.toFixed(4)),
        apiRealSpendUsd: Number(analytics.apiRealSpendUsd.toFixed(4)),
        unattributedApiEquivalentUsd: Number((analytics.unattributedApiEquivalentUsd ?? 0).toFixed(4)),
      },
      accounts: sanitizedAccounts,
      accountProjects: sanitizedProjects,
      accountModels: sanitizedModels,
      forecasts: sanitizedForecasts,
      throttleEvents: sanitizedEvents,
    };
    return {
      ok: true,
      filename: `feynest-usage-${rangeTag}${redact ? "-redacted" : ""}.json`,
      content: JSON.stringify(payload, null, 2),
      mimeType: "application/json",
    };
  }

  if (options.format === "csv") {
    const rows: string[] = [
      [
        "section",
        "account_id",
        "account_label",
        "harness",
        "billing_kind",
        "project",
        "model",
        "calls",
        "tokens",
        "value_usd",
        "value_label",
      ].join(","),
    ];
    for (const p of sanitizedProjects) {
      rows.push(
        [
          "account_x_project",
          p.accountId,
          p.accountLabel,
          p.harness,
          p.kind,
          p.projectPath,
          "",
          p.calls,
          p.totalTokens,
          p.cost.toFixed(4),
          p.kind === "api_connection" ? "api_spend_usd" : "api_equivalent_usd",
        ]
          .map(csvEscape)
          .join(","),
      );
    }
    for (const m of sanitizedModels) {
      rows.push(
        [
          "account_x_model",
          m.accountId,
          m.accountLabel,
          m.harness,
          m.kind,
          "",
          m.model,
          m.calls,
          m.totalTokens,
          m.cost.toFixed(4),
          m.kind === "api_connection" ? "api_spend_usd" : "api_equivalent_usd",
        ]
          .map(csvEscape)
          .join(","),
      );
    }
    return {
      ok: true,
      filename: `feynest-usage-${rangeTag}${redact ? "-redacted" : ""}.csv`,
      content: rows.join("\n") + "\n",
      mimeType: "text/csv",
    };
  }

  // Markdown report
  const md: string[] = [
    `# Feynest Usage Report (${analytics.startDate} to ${analytics.endDate})`,
    "",
    redact
      ? "> Privacy mode: Redacted (emails, organization names, and local filesystem paths are scrubbed)."
      : "> Full detail export (contains account metadata and workspace paths).",
    "",
    "## Summary",
    `- **Sessions:** ${analytics.totalSessions}`,
    `- **Model Calls:** ${analytics.totalCalls.toLocaleString()}`,
    `- **Total Tokens:** ${analytics.totalTokens.toLocaleString()}`,
    ...(analytics.activeAgentMs && analytics.activeAgentMs > 0
      ? [`- **Active Agent Time:** ${Math.round(analytics.activeAgentMs / 60_000)}m`]
      : []),
    ...(analytics.peakParallelAgents && analytics.peakParallelAgents > 0
      ? [`- **Peak Parallel Agents:** ${analytics.peakParallelAgents}`]
      : []),
    `- **Subscription API-Equivalent Value:** ${fmtUsd(analytics.subscriptionApiEquivalentUsd)} *(estimated at public API rates; not billed separately)*`,
    `- **API & Proxy Spend:** ${fmtUsd(analytics.apiRealSpendUsd)}`,
    ...((analytics.unattributedApiEquivalentUsd ?? 0) > 0
      ? [`- **Unattributed Local Value:** ${fmtUsd(analytics.unattributedApiEquivalentUsd ?? 0)}`]
      : []),
    "",
    "## By Sign-in / Connection",
    "| Account | Harness | Kind | Sessions | Calls | Tokens | Value |",
    "|---|---|---|---:|---:|---:|---:|",
  ];
  for (const a of sanitizedAccounts) {
    const kindLabel =
      a.kind === "api_connection"
        ? "API spend"
        : a.kind === "subscription"
          ? "API-equivalent"
          : "Unattributed";
    md.push(
      `| ${a.label}${a.orgName ? ` (${a.orgName})` : ""} | ${a.harness} | ${kindLabel} | ${a.sessions} | ${a.calls} | ${a.totalTokens.toLocaleString()} | ${fmtUsd(a.cost)} |`,
    );
  }
  if (sanitizedProjects.length > 0) {
    md.push("", "## Account x Project", "| Account | Project | Calls | Tokens | Value |", "|---|---|---:|---:|---:|");
    for (const p of sanitizedProjects.slice(0, 50)) {
      md.push(
        `| ${p.accountLabel} | ${p.projectPath} | ${p.calls} | ${p.totalTokens.toLocaleString()} | ${fmtUsd(p.cost)} |`,
      );
    }
  }
  if (sanitizedModels.length > 0) {
    md.push("", "## Account x Model", "| Account | Model | Calls | Tokens | Value |", "|---|---|---:|---:|---:|");
    for (const m of sanitizedModels.slice(0, 50)) {
      md.push(
        `| ${m.accountLabel} | ${m.model} | ${m.calls} | ${m.totalTokens.toLocaleString()} | ${fmtUsd(m.cost)} |`,
      );
    }
  }
  if (sanitizedEvents.length > 0) {
    md.push("", "## Rate-Limit & Throttle Events", "| Time | Account | Type | Detail |", "|---|---|---|---|");
    for (const ev of sanitizedEvents.slice(0, 30)) {
      md.push(`| ${ev.ts} | ${ev.accountLabel} | ${ev.type} | ${ev.detail} |`);
    }
  }

  return {
    ok: true,
    filename: `feynest-usage-${rangeTag}${redact ? "-redacted" : ""}.md`,
    content: md.join("\n") + "\n",
    mimeType: "text/markdown",
  };
}
