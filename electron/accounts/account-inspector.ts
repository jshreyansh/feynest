import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const nodeRequire = createRequire(import.meta.url);
import {
  computeAccountStatus,
  formatPlanTier,
  parseAgyLoginStatusOutput,
  parseClaudeAuthStatusJson,
  type AccountHarnessId,
  type AccountStatus,
  type HarnessReadOnlySummary,
} from "../../shared/accounts";

const execFileAsync = promisify(execFile);

const STATUS_TIMEOUT_MS = 10_000;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const LOGOUT_TIMEOUT_MS = 15_000;

export interface AccountIdentityInspection {
  loggedIn: boolean;
  email?: string;
  orgId?: string;
  orgName?: string;
  planTier?: string;
  authMethod?: string;
  apiProvider?: string;
  loginExpiresAt?: string | null;
  configDirectory?: string;
  status: AccountStatus;
}

export interface CliCommandEnvOptions {
  /** Login shell env (contains user PATH like ~/.local/bin, /opt/homebrew/bin). */
  baseEnv?: Record<string, string | undefined>;
  claudeBinary?: string;
  codexBinary?: string;
  antigravityBinary?: string;
  homeDir?: string;
}

function buildCliEnv(
  baseEnv: Record<string, string | undefined> | undefined,
  extra: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = {
    ...process.env,
    ...(baseEnv ?? {}),
  };
  // Ensure ~/.local/bin and Homebrew are always searchable even in packaged Electron.
  const home = merged.HOME || os.homedir();
  const extraPaths = [
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const currentPath = merged.PATH || "";
  const parts = currentPath.split(path.delimiter).filter(Boolean);
  for (const p of extraPaths) {
    if (!parts.includes(p)) parts.unshift(p);
  }
  merged.PATH = parts.join(path.delimiter);

  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete merged[k];
    else merged[k] = v;
  }
  return merged;
}

function normalizePathForCompare(p: string): string {
  const normalized = path.normalize(p.trim()).replace(/\/+$/, "");
  try {
    return fs.realpathSync(normalized);
  } catch {
    return normalized;
  }
}

/**
 * Inspects a Claude Code account via `claude auth status --json`.
 * CRITICAL: `configDir` MUST be omitted/undefined for the system default account so
 * CLAUDE_CONFIG_DIR is never set (setting it changes Claude's Keychain service hash).
 */
export async function inspectClaudeAccount(
  configDir: string | undefined,
  options?: CliCommandEnvOptions,
): Promise<AccountIdentityInspection> {
  const bin = options?.claudeBinary?.trim() || "claude";
  const env = buildCliEnv(options?.baseEnv, {
    // Explicitly unset CLAUDE_CONFIG_DIR when inspecting system default so an
    // inherited shell env var cannot mask the system default login.
    CLAUDE_CONFIG_DIR: configDir?.trim() ? configDir.trim() : undefined,
  });

  let stdout = "";
  try {
    const res = await execFileAsync(bin, ["auth", "status", "--json"], {
      env,
      encoding: "utf8",
      timeout: STATUS_TIMEOUT_MS,
    });
    stdout = res.stdout ?? "";
  } catch (err) {
    // Claude exits with code 1 when loggedIn === false while still emitting valid JSON.
    const execErr = err as { stdout?: string; stderr?: string };
    stdout = typeof execErr.stdout === "string" ? execErr.stdout : "";
  }

  const parsed = parseClaudeAuthStatusJson(stdout);
  if (!parsed) {
    return { loggedIn: false, status: "unknown" };
  }

  const planTier = formatPlanTier(parsed.planTier || parsed.subscriptionType);
  const status = computeAccountStatus({
    loggedIn: parsed.loggedIn,
    authMethod: parsed.authMethod,
    apiProvider: parsed.apiProvider,
    loginExpiresAt: parsed.loginExpiresAt,
  });

  return {
    loggedIn: parsed.loggedIn,
    ...(parsed.email ? { email: parsed.email } : {}),
    ...(parsed.orgId ? { orgId: parsed.orgId } : {}),
    ...(parsed.orgName ? { orgName: parsed.orgName } : {}),
    ...(planTier ? { planTier } : {}),
    ...(parsed.authMethod ? { authMethod: parsed.authMethod } : {}),
    ...(parsed.apiProvider ? { apiProvider: parsed.apiProvider } : {}),
    ...(parsed.configDirectory ? { configDirectory: parsed.configDirectory } : {}),
    loginExpiresAt: parsed.loginExpiresAt ?? null,
    status,
  };
}

/**
 * Decodes non-secret identity claims from Codex `auth.json` (`id_token` JWT payload).
 * Never returns or logs access/refresh tokens.
 */
export function parseCodexAuthJsonMetadata(rawJson: string): {
  authMode?: string;
  hasApiKey?: boolean;
  email?: string;
  orgId?: string;
  orgName?: string;
  planTier?: string;
  loginExpiresAt?: string | null;
} | null {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const authMode = typeof parsed.auth_mode === "string" ? parsed.auth_mode : undefined;
    const hasApiKey = typeof parsed.OPENAI_API_KEY === "string" && parsed.OPENAI_API_KEY.trim().length > 0;
    const tokens = parsed.tokens as Record<string, unknown> | undefined;
    const idToken = typeof tokens?.id_token === "string" ? tokens.id_token : undefined;
    const fallbackAccountId = typeof tokens?.account_id === "string" ? tokens.account_id : undefined;

    let email: string | undefined;
    let orgId = fallbackAccountId;
    let orgName: string | undefined;
    let planTier: string | undefined;
    let loginExpiresAt: string | null = null;

    if (idToken) {
      const parts = idToken.split(".");
      if (parts.length >= 2) {
        const payloadStr = Buffer.from(parts[1], "base64url").toString("utf8");
        const claims = JSON.parse(payloadStr) as Record<string, unknown>;
        if (typeof claims.email === "string" && claims.email.trim()) {
          email = claims.email.trim();
        }
        if (typeof claims.exp === "number" && Number.isFinite(claims.exp)) {
          loginExpiresAt = new Date(claims.exp * 1000).toISOString();
        }
        const authClaim = claims["https://api.openai.com/auth"] as Record<string, unknown> | undefined;
        if (authClaim && typeof authClaim === "object") {
          if (typeof authClaim.chatgpt_account_id === "string" && authClaim.chatgpt_account_id.trim()) {
            orgId = authClaim.chatgpt_account_id.trim();
          }
          if (typeof authClaim.chatgpt_plan_type === "string" && authClaim.chatgpt_plan_type.trim()) {
            planTier = formatPlanTier(authClaim.chatgpt_plan_type);
          }
          if (Array.isArray(authClaim.organizations) && authClaim.organizations.length > 0) {
            const firstOrg = authClaim.organizations[0] as Record<string, unknown> | undefined;
            if (typeof firstOrg?.title === "string" && firstOrg.title.trim()) {
              orgName = firstOrg.title.trim();
            }
          }
        }
      }
    }

    return {
      ...(authMode ? { authMode } : {}),
      hasApiKey,
      ...(email ? { email } : {}),
      ...(orgId ? { orgId } : {}),
      ...(orgName ? { orgName } : {}),
      ...(planTier ? { planTier } : {}),
      loginExpiresAt,
    };
  } catch {
    return null;
  }
}

/**
 * Inspects a Codex account via `codex login status` (works even when
 * `cli_auth_credentials_store = keyring`) enriched with non-secret JWT claims
 * from `<codexHome>/auth.json` when present.
 */
export async function inspectCodexAccount(
  configDir: string | undefined,
  options?: CliCommandEnvOptions,
): Promise<AccountIdentityInspection> {
  const bin = options?.codexBinary?.trim() || "codex";
  const homeDir = options?.homeDir ?? os.homedir();
  const effectiveDir = configDir?.trim() || path.join(homeDir, ".codex");
  const env = buildCliEnv(options?.baseEnv, {
    CODEX_HOME: configDir?.trim() ? configDir.trim() : undefined,
  });

  let statusText = "";
  let cliOk = false;
  try {
    const res = await execFileAsync(bin, ["login", "status"], {
      env,
      encoding: "utf8",
      timeout: STATUS_TIMEOUT_MS,
    });
    statusText = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
    cliOk = true;
  } catch (err) {
    const execErr = err as { stdout?: string; stderr?: string };
    statusText = `${execErr.stdout ?? ""}\n${execErr.stderr ?? ""}`.trim();
  }

  let authMeta: ReturnType<typeof parseCodexAuthJsonMetadata> = null;
  const authPath = path.join(effectiveDir, "auth.json");
  try {
    if (fs.existsSync(authPath)) {
      authMeta = parseCodexAuthJsonMetadata(fs.readFileSync(authPath, "utf8"));
    }
  } catch {
    // ignore unreadable auth.json
  }

  const lower = statusText.toLowerCase();
  const apiKeyLogin =
    lower.includes("api key") ||
    authMeta?.authMode === "apikey" ||
    Boolean(!cliOk && env.OPENAI_API_KEY && !authMeta?.email);
  const cliReportsLoggedIn = cliOk && lower.includes("logged in");
  const loggedIn =
    cliReportsLoggedIn ||
    Boolean(authMeta?.email && !lower.includes("not logged in"));

  // Note: Codex's id_token JWT `exp` is short-lived and auto-refreshed via its
  // refresh_token on the next CLI turn. When `codex login status` reports logged in,
  // do not mark the account expired based on the stale id_token `exp`.
  const effectiveExpiresAt = cliReportsLoggedIn ? null : (authMeta?.loginExpiresAt ?? null);

  const status = computeAccountStatus({
    loggedIn,
    authMethod: apiKeyLogin ? "api_key" : loggedIn ? "chatgpt" : "none",
    apiProvider: apiKeyLogin ? "openai_api" : "chatgpt",
    loginExpiresAt: effectiveExpiresAt,
  });

  return {
    loggedIn,
    ...(authMeta?.email ? { email: authMeta.email } : {}),
    ...(authMeta?.orgId ? { orgId: authMeta.orgId } : {}),
    ...(authMeta?.orgName ? { orgName: authMeta.orgName } : {}),
    ...(authMeta?.planTier ? { planTier: authMeta.planTier } : {}),
    authMethod: apiKeyLogin ? "api_key" : loggedIn ? "chatgpt" : "none",
    apiProvider: apiKeyLogin ? "openai_api" : "chatgpt",
    configDirectory: effectiveDir,
    loginExpiresAt: effectiveExpiresAt,
    status,
  };
}

const ANTIGRAVITY_AUTH_DIRS = [
  path.join(".gemini", "antigravity-cli"),
  path.join(".gemini", "antigravity-cli", "daemon"),
  ".gemini",
  path.join(".gemini", "config"),
  path.join(".gemini", "antigravity"),
] as const;

const ANTIGRAVITY_AUTH_FILE_RE =
  /^(\.?antigravity[-_]?unified|.*oauth[-_]?token.*|.*unified[-_]?session.*|.*keyring[-_]?marker.*)$/i;

export function isAntigravityAuthFileName(name: string): boolean {
  return ANTIGRAVITY_AUTH_FILE_RE.test(name);
}

/**
 * Lists relative paths (from `homeDir`) of all file-backed Antigravity auth/session
 * files (both legacy `antigravity-oauth-token` and unified login files such as
 * `antigravity-unified-oauth-token` / `*-unified-session`).
 */
export function listAntigravityAuthFiles(homeDir: string): string[] {
  const found: string[] = [];
  for (const relDir of ANTIGRAVITY_AUTH_DIRS) {
    const absDir = path.join(homeDir, relDir);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!isAntigravityAuthFileName(entry.name)) continue;
      found.push(path.join(relDir, entry.name));
    }
  }
  found.sort();
  return found;
}

export function hasAntigravityAuthFiles(homeDir: string): boolean {
  return listAntigravityAuthFiles(homeDir).length > 0;
}

export function readAntigravityAuthBundle(homeDir: string): Map<string, Buffer> {
  const bundle = new Map<string, Buffer>();
  for (const relPath of listAntigravityAuthFiles(homeDir)) {
    try {
      const bytes = fs.readFileSync(path.join(homeDir, relPath));
      if (bytes.length > 0) {
        bundle.set(relPath, bytes);
      }
    } catch {
      // skip unreadable file
    }
  }
  return bundle;
}

function listAllRelativeFilesShallow(rootDir: string, maxDepth = 4): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full);
      if (entry.isDirectory()) {
        if (entry.name === "builtin" || entry.name === "log" || entry.name === "mcp") continue;
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  };
  walk(rootDir, 0);
  return out.sort();
}

/**
 * Inspects an Antigravity (`agy`) account via `agy login --status`.
 * - When `vaultHomeDir` is omitted/undefined, inspects the live machine login (`~/.gemini/antigravity-cli`).
 * - When `vaultHomeDir` is provided (inactive vault slot), sets `HOME` + `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`
 *   ONLY for this read-only CLI call so live `~/.gemini` and macOS Keychain are never touched.
 */
export function antigravityEnvForHome(
  vaultHomeDir: string | undefined,
  realHomeDir: string,
  options?: { alwaysForceFileStorage?: boolean },
): Record<string, string | undefined> {
  const trimmedVault = vaultHomeDir?.trim();
  if (trimmedVault) {
    // Vault folders never have a macOS Login Keychain (`$HOME/Library/Keychains/`).
    // Setting AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 bypasses go-keyring so macOS never pops
    // "A keychain cannot be found to store 'antigravity-unified'" and agy reads/writes
    // strictly file-backed auth files under `<vaultHome>/.gemini/antigravity-cli/`.
    return {
      HOME: trimmedVault,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    };
  }
  if (options?.alwaysForceFileStorage || hasAntigravityAuthFiles(realHomeDir)) {
    return { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" };
  }
  return {};
}

export async function inspectAntigravityAccount(
  vaultHomeDir: string | undefined,
  options?: CliCommandEnvOptions,
): Promise<AccountIdentityInspection> {
  const bin = options?.antigravityBinary?.trim() || "agy";
  const realHome = options?.homeDir || os.homedir();
  const env = buildCliEnv(options?.baseEnv, antigravityEnvForHome(vaultHomeDir, realHome));
  const effectiveHome = vaultHomeDir?.trim() || realHome;
  const effectiveDir = path.join(effectiveHome, ".gemini", "antigravity-cli");

  let stdout = "";
  let stderr = "";
  let notInstalled = false;
  try {
    const res = await execFileAsync(bin, ["login", "--status"], {
      env,
      encoding: "utf8",
      timeout: STATUS_TIMEOUT_MS,
    });
    stdout = res.stdout ?? "";
    stderr = res.stderr ?? "";
  } catch (err) {
    const execErr = err as { code?: unknown; stdout?: string; stderr?: string };
    if (execErr.code === "ENOENT") {
      notInstalled = true;
    } else {
      stdout = typeof execErr.stdout === "string" ? execErr.stdout : "";
      stderr = typeof execErr.stderr === "string" ? execErr.stderr : "";
    }
  }

  if (notInstalled) {
    return { loggedIn: false, status: "unknown", configDirectory: effectiveDir };
  }

  const parsed = parseAgyLoginStatusOutput(stdout, stderr);
  return {
    loggedIn: parsed.loggedIn,
    ...(parsed.email ? { email: parsed.email } : {}),
    authMethod: parsed.loggedIn ? parsed.authMethod ?? "Google OAuth" : "none",
    apiProvider: "google",
    configDirectory: effectiveDir,
    loginExpiresAt: null,
    status: parsed.loggedIn ? "connected" : "signed_out",
  };
}

export async function inspectAccountIdentity(
  harness: AccountHarnessId,
  configDir: string | undefined,
  options?: CliCommandEnvOptions,
): Promise<AccountIdentityInspection> {
  if (harness === "claude") return inspectClaudeAccount(configDir, options);
  if (harness === "antigravity") return inspectAntigravityAccount(configDir, options);
  return inspectCodexAccount(configDir, options);
}

/**
 * Reads safe read-only summaries for harnesses that don't yet support multi-account switching
 * (OpenCode v2.1.4 SQLite provider count — never reads credential values).
 */
export async function inspectReadOnlyHarnessSummaries(
  options?: { homeDir?: string },
): Promise<HarnessReadOnlySummary[]> {
  const homeDir = options?.homeDir ?? os.homedir();
  const summaries: HarnessReadOnlySummary[] = [];

  // OpenCode v2.1.4 — read-only provider count from SQLite opencode.db (never reads credential.value!)
  let openCodeCount = 0;
  const openCodeDb = path.join(
    process.env.XDG_DATA_HOME || path.join(homeDir, ".local", "share"),
    "opencode",
    "opencode.db",
  );
  if (fs.existsSync(openCodeDb)) {
    try {
      const sqliteMod = nodeRequire("node:sqlite") as {
        DatabaseSync?: new (p: string, opts?: { readonly?: boolean }) => {
          prepare(sql: string): { get(): Record<string, unknown> | undefined };
          close(): void;
        };
      };
      if (typeof sqliteMod.DatabaseSync === "function") {
        const db = new sqliteMod.DatabaseSync(openCodeDb, { readonly: true });
        try {
          const row = db
            .prepare("SELECT COUNT(DISTINCT integration_id) AS cnt FROM credential WHERE active = 1")
            .get();
          if (typeof row?.cnt === "number") openCodeCount = row.cnt;
        } catch {
          try {
            const row = db.prepare("SELECT COUNT(*) AS cnt FROM credential").get();
            if (typeof row?.cnt === "number") openCodeCount = row.cnt;
          } catch {
            // table schema differs
          }
        } finally {
          db.close();
        }
      }
    } catch (err) {
      console.warn(`[AccountInspector] failed reading opencode.db summary: ${String(err)}`);
    }
  }

  summaries.push({
    harness: "opencode",
    title: "OpenCode",
    badge: "Read-only summary",
    detail:
      openCodeCount > 0
        ? `${openCodeCount} active provider${openCodeCount === 1 ? "" : "s"} in opencode.db`
        : fs.existsSync(openCodeDb)
          ? "opencode.db detected"
          : "Not configured yet",
    note: "Usage is tracked read-only; multi-account OpenCode isolation is pending shared-service support.",
    connected: openCodeCount > 0,
  });

  return summaries;
}

export interface GuidedLoginRunResult {
  ok: boolean;
  identity?: AccountIdentityInspection;
  error?: string;
  errorCode?: "cancelled" | "timeout" | "wrong_directory" | "cli_error";
}

/**
 * Runs `claude auth login` or `codex login` inside the isolated account directory
 * (or without env var when re-authenticating the system default), with a 5-minute
 * timeout, cancellation support, and post-login `configDirectory` verification.
 */
export async function runGuidedAccountLogin(input: {
  harness: AccountHarnessId;
  configDir?: string;
  isSystemDefault: boolean;
  signal?: AbortSignal;
  cliOptions?: CliCommandEnvOptions;
}): Promise<GuidedLoginRunResult> {
  const bin =
    input.harness === "claude"
      ? input.cliOptions?.claudeBinary?.trim() || "claude"
      : input.harness === "antigravity"
        ? input.cliOptions?.antigravityBinary?.trim() || "agy"
        : input.cliOptions?.codexBinary?.trim() || "codex";
  const args = input.harness === "claude" ? ["auth", "login"] : ["login"];

  const envExtra: Record<string, string | undefined> =
    input.harness === "claude"
      ? { CLAUDE_CONFIG_DIR: input.isSystemDefault ? undefined : input.configDir }
      : input.harness === "antigravity"
        ? antigravityEnvForHome(
            input.isSystemDefault ? undefined : input.configDir,
            input.cliOptions?.homeDir || os.homedir(),
            { alwaysForceFileStorage: true },
          )
        : { CODEX_HOME: input.isSystemDefault ? undefined : input.configDir };

  if (!input.isSystemDefault && input.configDir) {
    fs.mkdirSync(input.configDir, { recursive: true, mode: 0o700 });
  }

  const env = buildCliEnv(input.cliOptions?.baseEnv, envExtra);

  const exitResult = await new Promise<{
    code: number | null;
    timedOut: boolean;
    cancelled: boolean;
    stderr: string;
  }>((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(bin, args, {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({
        code: -1,
        timedOut: false,
        cancelled: false,
        stderr: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let cancelled = false;

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      const combinedErr = [stderr.trim(), stdout.trim()].filter(Boolean).join("\n").slice(0, 1200);
      resolve({ code, timedOut, cancelled, stderr: combinedErr });
    };

    const onAbort = () => {
      cancelled = true;
      try { child.kill("SIGTERM"); } catch {}
      finish(null);
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGTERM"); } catch {}
      finish(null);
    }, LOGIN_TIMEOUT_MS);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 4000) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      stderr += `\n${err.message}`;
      finish(-1);
    });
    child.on("close", (code) => finish(code));
  });

  if (exitResult.cancelled) {
    return { ok: false, errorCode: "cancelled", error: "Sign-in cancelled." };
  }
  if (exitResult.timedOut) {
    return {
      ok: false,
      errorCode: "timeout",
      error: "Sign-in timed out after 5 minutes. Close the browser tab and try again.",
    };
  }
  if (exitResult.code !== 0) {
    return {
      ok: false,
      errorCode: "cli_error",
      error: exitResult.stderr || `${bin} ${args.join(" ")} exited with code ${exitResult.code}.`,
    };
  }

  // Verify credentials actually landed inside the expected isolated directory!
  const identity = await inspectAccountIdentity(
    input.harness,
    input.isSystemDefault ? undefined : input.configDir,
    input.cliOptions,
  );

  if (!input.isSystemDefault && input.configDir && input.harness === "claude" && identity.configDirectory) {
    const expected = normalizePathForCompare(input.configDir);
    const actual = normalizePathForCompare(identity.configDirectory);
    if (expected !== actual) {
      return {
        ok: false,
        errorCode: "wrong_directory",
        error: `Credentials landed in "${identity.configDirectory}" instead of the isolated folder "${input.configDir}". Aborted safely.`,
      };
    }
  }

  if (!input.isSystemDefault && input.configDir && input.harness === "antigravity") {
    const authFiles = listAntigravityAuthFiles(input.configDir);
    if (authFiles.length === 0) {
      const seenFiles = listAllRelativeFilesShallow(input.configDir);
      console.warn(
        `[AccountInspector] Antigravity login exited 0 but no auth files found in ${input.configDir}. ` +
          `loggedIn=${identity.loggedIn} email=${identity.email ?? "none"} seenFiles=${JSON.stringify(seenFiles)} ` +
          `cliOutput=${JSON.stringify(exitResult.stderr.slice(0, 300))}`,
      );
      const detail =
        seenFiles.length > 0
          ? ` (files written: ${seenFiles.slice(0, 6).join(", ")})`
          : exitResult.stderr
            ? ` (${exitResult.stderr.slice(0, 180)})`
            : "";
      return {
        ok: false,
        errorCode: "wrong_directory",
        error: `Antigravity sign-in did not write credentials into the isolated vault folder "${input.configDir}"${detail}. Aborted safely.`,
      };
    }
  }

  if (!identity.loggedIn) {
    return {
      ok: false,
      errorCode: "cli_error",
      error: `Browser sign-in finished, but ${input.harness} still reports signed out in this folder.`,
    };
  }

  return { ok: true, identity };
}

/**
 * Runs `claude auth logout` / `codex logout` under an isolated account's env so
 * macOS Keychain credentials are cleaned up before moving the folder to Trash.
 */
export async function runIsolatedAccountLogout(input: {
  harness: AccountHarnessId;
  configDir: string;
  cliOptions?: CliCommandEnvOptions;
}): Promise<boolean> {
  const bin =
    input.harness === "claude"
      ? input.cliOptions?.claudeBinary?.trim() || "claude"
      : input.harness === "antigravity"
        ? input.cliOptions?.antigravityBinary?.trim() || "agy"
        : input.cliOptions?.codexBinary?.trim() || "codex";
  const args = input.harness === "claude" ? ["auth", "logout"] : ["logout"];
  const env = buildCliEnv(
    input.cliOptions?.baseEnv,
    input.harness === "claude"
      ? { CLAUDE_CONFIG_DIR: input.configDir }
      : input.harness === "antigravity"
        ? antigravityEnvForHome(input.configDir, input.cliOptions?.homeDir || os.homedir(), {
            alwaysForceFileStorage: true,
          })
        : { CODEX_HOME: input.configDir },
  );

  try {
    await execFileAsync(bin, args, {
      env,
      encoding: "utf8",
      timeout: LOGOUT_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}
