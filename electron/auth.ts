import { createClient, type SupabaseClient, type Session } from "@supabase/supabase-js";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import os from "os";
import { FEYNEST_DIR } from "./state-persistence";
import { startOAuthCallbackServer, type CallbackResult } from "./oauth-callback-server";
const isDev = !!process.env.VITE_DEV_SERVER_URL;

export interface AuthUser {
  id: string;
  username: string;
  avatarUrl: string;
  email: string;
}

type AuthStateCallback = (user: AuthUser | null) => void;
type LoginResult = { ok: boolean; url?: string; error?: string };

const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? "";
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY ?? "";

const DEFAULT_AUTH_FILE = path.join(FEYNEST_DIR, "auth.json");
/**
 * The device id lives in one fixed directory, deliberately outside the
 * per-instance data dirs: prod (`~/.feynest`) and dev (`~/.feynest-dev`) must agree
 * on which machine they are, or a developer running both double-counts every
 * usage record uploaded to Supabase.
 */
const DEFAULT_DEVICE_ID_DIR = path.join(os.homedir(), ".feynest");
const DEFAULT_DEVICE_ID_FILE = path.join(DEFAULT_DEVICE_ID_DIR, "device-id");

export const AUTH_VERIFY_TIMEOUT_MS = 8_000;

interface AuthTestOverrides {
  authFile?: string;
  deviceIdFile?: string;
  isConfigured?: () => boolean;
  createSupabaseClient?: (customFetch: typeof fetch) => SupabaseClient;
  fetch?: typeof fetch;
}

let testOverrides: AuthTestOverrides | null = null;
let supabase: SupabaseClient | null = null;
let disposeActiveAuthFetch: (() => void) | null = null;
let currentUser: AuthUser | null = null;
let deviceId: string = "";
let pendingAuthVerification: Promise<void> | null = null;
let authEpoch = 0;
const inFlightBackgroundVerifies: Set<symbol> = new Set();
const timedOutBackgroundVerifies: Set<symbol> = new Set();
const activeVerifyControllers: Set<AbortController> = new Set();
const listeners: Set<AuthStateCallback> = new Set();

function getAuthFilePath(): string {
  return testOverrides?.authFile ?? DEFAULT_AUTH_FILE;
}

function getDeviceIdFilePath(): string {
  return testOverrides?.deviceIdFile ?? DEFAULT_DEVICE_ID_FILE;
}

function isConfigured(): boolean {
  if (testOverrides?.isConfigured) return testOverrides.isConfigured();
  return SUPABASE_URL.length > 0 && SUPABASE_ANON_KEY.length > 0;
}

function ensureDirFor(filePath: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function saveSession(session: Session): void {
  try {
    const authFile = getAuthFilePath();
    ensureDirFor(authFile);
    const tmp = authFile + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(session, null, 2), {
      encoding: "utf-8",
      mode: 0o600,
    });
    fs.renameSync(tmp, authFile);
    if (isDev) console.log("[Auth] Session saved");
  } catch (err) {
    console.error("[Auth] Failed to save session:", err);
  }
}

function loadSession(): Session | null {
  try {
    const authFile = getAuthFilePath();
    if (!fs.existsSync(authFile)) return null;
    const data = fs.readFileSync(authFile, "utf-8");
    return JSON.parse(data) as Session;
  } catch (err) {
    console.error("[Auth] Failed to load session:", err);
    return null;
  }
}

function clearSession(): void {
  try {
    const authFile = getAuthFilePath();
    if (fs.existsSync(authFile)) {
      fs.unlinkSync(authFile);
    }
    if (isDev) console.log("[Auth] Session cleared");
  } catch (err) {
    console.error("[Auth] Failed to clear session:", err);
  }
}

function loadOrCreateDeviceId(): string {
  try {
    const deviceFile = getDeviceIdFilePath();
    ensureDirFor(deviceFile);
    if (fs.existsSync(deviceFile)) {
      return fs.readFileSync(deviceFile, "utf-8").trim();
    }
    const id = crypto.randomUUID();
    fs.writeFileSync(deviceFile, id, { encoding: "utf-8", mode: 0o600 });
    if (isDev) console.log("[Auth] Generated device ID");
    return id;
  } catch (err) {
    console.error("[Auth] Failed to manage device ID:", err);
    return crypto.randomUUID();
  }
}

function extractUser(session: Session): AuthUser | null {
  const { user } = session;
  if (!user) return null;

  const meta = user.user_metadata ?? {};
  const username = (
    meta.user_name ??
    meta.preferred_username ??
    meta.login ??
    meta.name ??
    meta.full_name ??
    user.email?.split("@")[0] ??
    ""
  ) as string;
  return {
    id: user.id,
    username,
    avatarUrl: (meta.avatar_url ?? "") as string,
    email: user.email ?? "",
  };
}

function setUser(user: AuthUser | null): void {
  currentUser = user;
  for (const cb of listeners) {
    try {
      cb(user);
    } catch (err) {
      console.error("[Auth] Listener error:", err);
    }
  }
}

/**
 * Process the result from the OAuth callback server.
 * Exchanges the authorization code for a session, or surfaces errors.
 */
async function processCallbackResult(result: CallbackResult): Promise<LoginResult> {
  if (!supabase) {
    return { ok: false, error: "Auth not configured" };
  }

  switch (result.type) {
    case "error": {
      const msg = `OAuth error: ${result.error} — ${result.description}`;
      console.error(`[Auth] ${msg}`);
      return { ok: false, error: result.description };
    }

    case "timeout": {
      const msg = "Login timed out. The browser authorization took too long — please try again.";
      console.error(`[Auth] ${msg}`);
      return { ok: false, error: msg };
    }

    case "success": {
      try {
        if (isDev) console.log("[Auth] Exchanging authorization code for session...");
        const { data, error } = await supabase.auth.exchangeCodeForSession(result.code);

        if (error) {
          console.error("[Auth] Code exchange failed:", error.message);
          return { ok: false, error: `Login failed: ${error.message}` };
        }

        if (data.session) {
          saveSession(data.session);
          const user = extractUser(data.session);
          setUser(user);
          if (isDev) console.log("[Auth] Login successful, user:", user?.username);
          return { ok: true };
        }

        console.error("[Auth] Code exchange returned no session");
        return { ok: false, error: "Login failed: no session returned" };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[Auth] Code exchange error:", msg);
        return { ok: false, error: `Login failed: ${msg}` };
      }
    }
  }
}

export function getSupabase(): SupabaseClient | null {
  return ensureSupabaseClient();
}

export function getAuthUser(): AuthUser | null {
  return currentUser;
}

export function getDeviceId(): string {
  return deviceId;
}

export function isLoggedIn(): boolean {
  return currentUser !== null;
}

export async function login(): Promise<LoginResult> {
  const client = ensureSupabaseClient();
  if (!client) {
    console.warn("[Auth] Supabase not configured, cannot login");
    return { ok: false, error: "Auth not configured" };
  }

  try {
    // Start the local callback server before generating the OAuth URL,
    // so the redirect URL is ready when the browser redirects back.
    const { port, resultPromise, shutdown } = startOAuthCallbackServer();
    const redirectUrl = `http://127.0.0.1:${port}/callback`;

    const { data, error } = await client.auth.signInWithOAuth({
      provider: "github",
      options: {
        redirectTo: redirectUrl,
        skipBrowserRedirect: true,
      },
    });

    if (error) {
      console.error("[Auth] OAuth error:", error.message);
      shutdown();
      return { ok: false, error: error.message };
    }

    if (!data.url) {
      shutdown();
      return { ok: false, error: "Failed to generate OAuth URL" };
    }

    // Log the OAuth URL for debugging PKCE issues
    const oauthUrl = new URL(data.url);
    if (isDev) console.log(
      `[Auth] OAuth URL generated (code_challenge present: ${oauthUrl.searchParams.has("code_challenge")})`,
    );

    try {
      const { shell } = await import("electron");
      await shell.openExternal(data.url);
    } catch (err) {
      console.error("[Auth] Failed to open browser:", err);
      shutdown();
      return { ok: false, url: data.url, error: "Failed to open browser" };
    }

    const result = await resultPromise;
    return await processCallbackResult(result);
  } catch (err) {
    console.error("[Auth] Login failed:", err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function logout(): Promise<void> {
  authEpoch += 1;
  for (const controller of activeVerifyControllers) {
    controller.abort();
  }

  const client = supabase ?? ensureSupabaseClient();
  if (client) {
    try {
      await client.auth.signOut();
    } catch (err) {
      console.error("[Auth] Supabase signOut error:", err);
    }
  }

  clearSession();
  setUser(null);
  if (isDev) console.log("[Auth] Logged out");
}

const NETWORK_ERROR_CODES = new Set([
  "ENOTFOUND",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const EXPLICIT_AUTH_REJECTION_CODES = new Set([
  "invalid_grant",
  "refresh_token_not_found",
  "refresh_token_already_used",
  "bad_jwt",
  "session_not_found",
  "user_not_found",
  "user_banned",
]);

const NETWORK_ERROR_MESSAGE_RE =
  /fetch failed|network|offline|timed?\s*out|abort|ECONN|ENOTFOUND|EAI_AGAIN|socket/i;

const EXPLICIT_AUTH_REJECTION_MESSAGE_RE =
  /invalid_grant|invalid refresh token|refresh token not found|refresh token already used|session_not_found|user_banned/i;

/**
 * Distinguishes explicit auth rejections (HTTP 400/401 or revoked refresh token)
 * from offline/network/timeout/5xx failures. Only explicit auth rejections may
 * call `clearSession()` and delete `auth.json`.
 */
export function isExplicitAuthRejection(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (error instanceof TypeError) return false;

  const err = error as {
    name?: unknown;
    message?: unknown;
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    cause?: unknown;
  };

  const name = typeof err.name === "string" ? err.name : "";
  const message = typeof err.message === "string" ? err.message : "";
  const code = typeof err.code === "string" ? err.code : "";
  const causeCode =
    err.cause && typeof err.cause === "object" && typeof (err.cause as { code?: unknown }).code === "string"
      ? (err.cause as { code: string }).code
      : "";
  const status =
    typeof err.status === "number"
      ? err.status
      : typeof err.statusCode === "number"
        ? err.statusCode
        : undefined;

  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    name === "AuthRetryableFetchError" ||
    name === "AuthUnknownError"
  ) {
    return false;
  }
  if (NETWORK_ERROR_CODES.has(code) || NETWORK_ERROR_CODES.has(causeCode)) {
    return false;
  }
  if (status === 0 || (status !== undefined && (status >= 500 || status === 408 || status === 429))) {
    return false;
  }
  if (NETWORK_ERROR_MESSAGE_RE.test(message)) {
    return false;
  }

  if (status === 400 || status === 401) {
    return true;
  }
  if (EXPLICIT_AUTH_REJECTION_CODES.has(code)) {
    return true;
  }
  if (EXPLICIT_AUTH_REJECTION_MESSAGE_RE.test(message)) {
    return true;
  }
  return false;
}

function combineAbortSignals(signals: AbortSignal[]): AbortSignal {
  if (signals.length === 1) return signals[0];
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any(signals);
  }
  const controller = new AbortController();
  const onAbort = (event: Event) => {
    const target = event.target as AbortSignal | null;
    controller.abort(target?.reason);
  };
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }
  return controller.signal;
}

function createAuthFetch(): { fetch: typeof fetch; dispose: () => void } {
  const baseFetch = testOverrides?.fetch ?? globalThis.fetch;
  let disposed = false;

  const wrappedFetch: typeof fetch = async (input, init) => {
    if (disposed) {
      return new Response("", { status: 499, statusText: "Client Reset" });
    }
    const urlStr =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (urlStr.includes("/logout") || activeVerifyControllers.size === 0) {
      return baseFetch(input, init);
    }

    const controllers = Array.from(activeVerifyControllers);
    if (controllers.some((controller) => controller.signal.aborted)) {
      return new Response("", { status: 499, statusText: "Request Aborted" });
    }

    const signals: AbortSignal[] = [];
    if (init?.signal) signals.push(init.signal);
    for (const controller of controllers) {
      signals.push(controller.signal);
    }

    try {
      return await baseFetch(input, {
        ...init,
        signal: combineAbortSignals(signals),
      });
    } catch (err) {
      // If our verify timeout/reset aborted this request, return a synthetic 499 so
      // GoTrueClient._refreshAccessToken exits its 30s retryable() loop immediately
      // instead of scheduling exponential-backoff retries after timeout.
      if (disposed || controllers.some((controller) => controller.signal.aborted)) {
        return new Response("", { status: 499, statusText: "Request Aborted" });
      }
      throw err;
    }
  };

  return {
    fetch: wrappedFetch,
    dispose: () => {
      disposed = true;
    },
  };
}

function ensureSupabaseClient(): SupabaseClient | null {
  if (supabase) return supabase;
  if (!isConfigured()) return null;

  const { fetch: authFetch, dispose } = createAuthFetch();
  const client = testOverrides?.createSupabaseClient
    ? testOverrides.createSupabaseClient(authFetch)
    : createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
          autoRefreshToken: true,
          persistSession: false, // We handle persistence ourselves
          flowType: "pkce",
        },
        global: {
          fetch: authFetch,
        },
      });
  supabase = client;

  const authSubscription = client.auth.onAuthStateChange((event, session) => {
    if (client !== supabase) return;
    if (session) {
      if (timedOutBackgroundVerifies.size > 0) {
        return;
      }
      saveSession(session);
      setUser(extractUser(session));
    } else if (event === "SIGNED_OUT") {
      if (inFlightBackgroundVerifies.size > 0) {
        // Real GoTrueClient._callRefreshToken emits SIGNED_OUT before setSession()
        // returns on HTTP 500/429/408 or non-JSON captive-portal HTML. Let
        // verifyAuthInBackground() be the sole decider via isExplicitAuthRejection().
        return;
      }
      // Never clear local session on INITIAL_SESSION(null) when persistSession is false.
      clearSession();
      setUser(null);
    }
  });

  disposeActiveAuthFetch = () => {
    dispose();
    try {
      authSubscription?.data?.subscription?.unsubscribe?.();
    } catch {
      // ignore cleanup errors from mock clients
    }
  };

  return client;
}

/**
 * Fast synchronous local hydration (< 5 ms, zero network I/O):
 * loads/creates `deviceId`, reads saved `auth.json`, and optimistically hydrates
 * `currentUser` so `createWindow()` and `auth:get-user` never wait on Supabase.
 */
export function initAuthSync(): AuthUser | null {
  deviceId = loadOrCreateDeviceId();
  if (isDev) console.log("[Auth] Device ID loaded");

  const saved = loadSession();
  const hydrated = saved ? extractUser(saved) : null;
  if (hydrated) {
    setUser(hydrated);
  }
  return hydrated;
}

/**
 * Non-blocking background verification with explicit timeout.
 * Preserves `auth.json` and optimistic user on offline/network/timeout/5xx errors;
 * clears session ONLY on explicit 400/401 auth rejection.
 */
export async function verifyAuthInBackground(options?: {
  timeoutMs?: number;
}): Promise<void> {
  if (!deviceId) {
    deviceId = loadOrCreateDeviceId();
  }

  if (!isConfigured()) {
    if (isDev) console.log("[Auth] Supabase not configured, skipping auth verify");
    return;
  }

  const client = ensureSupabaseClient();
  if (!client) return;

  const saved = loadSession();
  if (!saved) return;

  const timeoutMs = options?.timeoutMs ?? AUTH_VERIFY_TIMEOUT_MS;
  const verifyEpoch = authEpoch;
  const verifyToken = Symbol("auth-verify");
  const abortController = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const timeoutError = new Error(`Auth verification timed out after ${timeoutMs}ms`);
  timeoutError.name = "TimeoutError";

  activeVerifyControllers.add(abortController);
  inFlightBackgroundVerifies.add(verifyToken);

  let setSessionPromise: ReturnType<typeof client.auth.setSession>;
  try {
    setSessionPromise = client.auth.setSession({
      access_token: saved.access_token,
      refresh_token: saved.refresh_token,
    });
  } catch (err) {
    activeVerifyControllers.delete(abortController);
    inFlightBackgroundVerifies.delete(verifyToken);
    if (verifyEpoch === authEpoch && isExplicitAuthRejection(err)) {
      console.error("[Auth] Session restore explicitly rejected, clearing saved session:", err);
      clearSession();
      setUser(null);
    } else {
      console.warn("[Auth] Session verify deferred (offline/timeout); preserving local session:", err);
    }
    return;
  }

  // Keep in-flight verify guard active until the underlying setSession() settles
  // (NOT when Promise.race settles), so late post-timeout callbacks cannot clear
  // or mutate local auth state.
  void setSessionPromise.then(
    () => {},
    () => {},
  ).finally(() => {
    activeVerifyControllers.delete(abortController);
    inFlightBackgroundVerifies.delete(verifyToken);
    timedOutBackgroundVerifies.delete(verifyToken);
  });

  try {
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOutBackgroundVerifies.add(verifyToken);
        abortController.abort(timeoutError);
        reject(timeoutError);
      }, timeoutMs);
      timer.unref?.();
    });

    const { data, error } = await Promise.race([
      setSessionPromise,
      timeoutPromise,
    ]);

    if (verifyEpoch !== authEpoch) return;

    if (error) {
      if (isExplicitAuthRejection(error)) {
        console.error("[Auth] Session rejected by server, clearing saved session:", error.message);
        clearSession();
        setUser(null);
      } else {
        console.warn("[Auth] Session verify failed due to network/transient error; preserving local session:", error.message);
      }
    } else if (data.session) {
      saveSession(data.session);
      setUser(extractUser(data.session));
      if (isDev) console.log("[Auth] Session verified");
    }
  } catch (err) {
    if (verifyEpoch !== authEpoch) return;
    if (isExplicitAuthRejection(err)) {
      console.error("[Auth] Session restore explicitly rejected, clearing saved session:", err);
      clearSession();
      setUser(null);
    } else {
      console.warn("[Auth] Session verify deferred (offline/timeout); preserving local session:", err);
    }
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Backward-compatible entrypoint: immediately hydrates local session synchronously
 * and kicks off background verification without blocking `createWindow()`.
 */
export async function initAuth(): Promise<void> {
  initAuthSync();
  const verification = verifyAuthInBackground().catch((err) => {
    console.warn("[Auth] Background verification error:", err);
  });
  pendingAuthVerification = verification;
  void verification.finally(() => {
    if (pendingAuthVerification === verification) {
      pendingAuthVerification = null;
    }
  });
}

/** Returns the active background verification promise, if any (useful for tests/diagnostics). */
export function getPendingAuthVerification(): Promise<void> | null {
  return pendingAuthVerification;
}

/** Test-only helper to isolate `auth.json`, `device-id`, and Supabase client in unit tests. */
export function configureAuthForTests(overrides: AuthTestOverrides | null): void {
  testOverrides = overrides;
}

/** Test-only helper to reset in-memory auth state cleanly between test cases. */
export function resetAuthForTests(): void {
  authEpoch += 1;
  disposeActiveAuthFetch?.();
  disposeActiveAuthFetch = null;
  for (const controller of activeVerifyControllers) {
    controller.abort();
  }
  activeVerifyControllers.clear();
  inFlightBackgroundVerifies.clear();
  timedOutBackgroundVerifies.clear();
  try {
    void supabase?.auth.stopAutoRefresh?.();
  } catch {
    // ignore test cleanup errors from mock clients
  }
  supabase = null;
  currentUser = null;
  deviceId = "";
  pendingAuthVerification = null;
  listeners.clear();
  testOverrides = null;
}

export function onAuthStateChange(cb: AuthStateCallback): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export async function handleAuthCallback(url: string): Promise<void> {
  const client = ensureSupabaseClient();
  if (!client) {
    console.warn("[Auth] Supabase not configured, cannot handle callback");
    return;
  }

  try {
    // Parse the callback URL to extract tokens or error info
    // Supabase redirects with fragment: feynest://auth/callback#access_token=...&refresh_token=...
    // Or with error: feynest://auth/callback#error=xxx&error_description=yyy
    const hashIndex = url.indexOf("#");
    const queryIndex = url.indexOf("?");
    const paramsString = hashIndex !== -1
      ? url.slice(hashIndex + 1)
      : queryIndex !== -1
        ? url.slice(queryIndex + 1)
        : "";

    const params = new URLSearchParams(paramsString);

    const error = params.get("error");
    const errorDescription = params.get("error_description");
    if (error) {
      console.error(
        `[Auth] OAuth callback error: ${error} — ${errorDescription ?? "no description"}`,
      );
      return;
    }

    const accessToken = params.get("access_token");
    const refreshToken = params.get("refresh_token");

    if (!accessToken || !refreshToken) {
      console.error("[Auth] Callback missing tokens. Params:", paramsString);
      return;
    }

    const { data, error: setError } = await client.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });

    if (setError) {
      console.error("[Auth] Failed to set session from callback:", setError.message);
      return;
    }

    if (data.session) {
      saveSession(data.session);
      setUser(extractUser(data.session));
      if (isDev) console.log("[Auth] Login successful, user:", extractUser(data.session)?.username);
    }
  } catch (err) {
    console.error("[Auth] Callback handling error:", err);
  }
}
