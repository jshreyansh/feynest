/**
 * Shared types and strict host-matching rules for Feynest's encrypted logins
 * store and agent blind sign-in (docs/architecture/logins-and-keys.md, Step 1).
 *
 * Security invariant: no renderer-facing or agent-facing type here carries a
 * plaintext password. Secrets stay in main and enter a web page only through
 * verified CDP input after exact host, frame, and approval checks pass.
 */
import { isChromeManagedSignInSite, siteKeyForHost } from "./browser-local-signins";
import { isMoneySite } from "./browser-permission";

export type LoginAskPolicy = "ask" | "always_touch_id";
export type LoginSourceKind = "feynest" | "chrome_import";

/** Renderer-safe summary of a saved login. Never includes the password. */
export interface BrowserLoginSummary {
  id: string;
  /** Browser profile (identityId) this login belongs to. */
  identityId: string;
  /** Exact normalized host (lowercase; includes port only for localhost or non-443 HTTPS). */
  site: string;
  username: string;
  label?: string;
  /** Optional workdesk allowlist; empty or omitted means any workdesk may use it. */
  workdeskIds?: string[];
  /** Stored policy; bank/payment sites always enforce "always_touch_id" regardless. */
  askPolicy: LoginAskPolicy;
  /** Effective policy after applying built-in money-site protection. */
  effectivePolicy: LoginAskPolicy;
  /** True when built-in bank/payment site rules force Touch ID every time. */
  moneySite: boolean;
  source: LoginSourceKind;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
}

/** Input accepted by main when creating or updating a saved login. */
export interface SaveBrowserLoginInput {
  id?: string;
  identityId: string;
  site: string;
  username: string;
  /** Required when creating a new login; optional when editing metadata of an existing login. */
  password?: string;
  label?: string;
  workdeskIds?: string[];
  askPolicy?: LoginAskPolicy;
  source?: LoginSourceKind;
}

/** The only login fields ever returned to an agent by browser_list_logins. */
export interface AgentLoginCandidate {
  id: string;
  site: string;
  username: string;
  label?: string;
}

export type SignInOutcomeStatus = "signed_in" | "needs_you" | "failed" | "declined";

/** The only result shape returned to an agent by browser_sign_in. Never carries secrets. */
export interface SignInOutcome {
  status: SignInOutcomeStatus;
  reason?: string;
  site?: string;
  username?: string;
  message?: string;
}

/**
 * Preview of a login found in a local Chrome profile before the user opts in
 * to import it. Never carries the password.
 */
export interface ChromeImportableLoginPreview {
  /** Deterministic selection key (`${site}\0${username}`). */
  key: string;
  site: string;
  username: string;
}

export interface ChromeLoginImportResult {
  imported: number;
  skipped: number;
  unsupported: number;
  failed: number;
  logins: BrowserLoginSummary[];
}

/** Renderer-safe offer shown on a browser tile after the person submits a login form. */
export interface PendingSaveLoginOffer {
  offerId: string;
  cardId: string;
  webContentsId?: number;
  identityId: string;
  site: string;
  username: string;
  at: number;
}

/** Viewport-relative bounding box of the primary login field (top frame only), used to anchor the autofill popover. */
export interface LoginFieldAnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
}

/** Renderer-safe autofill prompt shown on a browser tile when saved logins match the page. */
export interface BrowserAutofillMatch {
  site: string;
  identityId: string;
  anchorRect?: LoginFieldAnchorRect;
  logins: Array<{
    id: string;
    username: string;
    label?: string;
  }>;
}

/**
 * Main-process credential source contract. Feynest's local Keychain-encrypted
 * store implements this first; 1Password and future sources plug in beside it.
 */
export interface CredentialSource {
  readonly sourceId: string;
  isAvailable(): boolean;
  list(filter?: { identityId?: string; site?: string; workdeskId?: string }): BrowserLoginSummary[];
  getSummary(id: string): BrowserLoginSummary | null;
  getSecret(id: string): { summary: BrowserLoginSummary; password: string } | null;
  save(input: SaveBrowserLoginInput): BrowserLoginSummary;
  delete(id: string): boolean;
  recordUse(id: string): void;
}

function isLocalhostHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]";
}

/** Strips port from a normalized site key (`localhost:3000` -> `localhost`). */
export function siteHostname(site: string): string {
  const trimmed = site.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const close = trimmed.indexOf("]");
    return close > 0 ? trimmed.slice(0, close + 1) : trimmed;
  }
  const colon = trimmed.indexOf(":");
  return colon >= 0 ? trimmed.slice(0, colon) : trimmed;
}

/**
 * Extracts an exact normalized site key from a real page or frame URL.
 *
 * Security rules:
 * - Only HTTPS URLs or HTTP loopback URLs (localhost, 127.0.0.1, [::1]) are accepted.
 * - Rejects embedded userinfo (`https://user:pass@...`), non-web schemes, empty hosts,
 *   and wildcards.
 * - Keeps non-default ports so `localhost:3000` never matches `localhost:4000`.
 */
export function extractExactOriginSite(rawUrl: string): { site: string; isLocalhost: boolean } | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!hostname || hostname.includes("*") || /\s/.test(hostname)) return null;
  const local = isLocalhostHostname(hostname);
  if (parsed.protocol === "https:") {
    const port = parsed.port && parsed.port !== "443" ? `:${parsed.port}` : "";
    return { site: `${hostname}${port}`, isLocalhost: local };
  }
  if (parsed.protocol === "http:" && local) {
    const port = parsed.port && parsed.port !== "80" ? `:${parsed.port}` : "";
    return { site: `${hostname}${port}`, isLocalhost: true };
  }
  return null;
}

/**
 * Normalizes a site string entered in Settings (either a bare host like
 * `vercel.com` / `localhost:3000` or a full HTTPS/localhost URL).
 */
export function normalizeLoginSiteInput(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    return extractExactOriginSite(trimmed)?.site ?? null;
  }
  if (trimmed.includes("://") || /[\s*@/?#]/.test(trimmed)) return null;
  const hostOnly = siteHostname(trimmed);
  const proto = isLocalhostHostname(hostOnly) ? "http://" : "https://";
  return extractExactOriginSite(`${proto}${trimmed}`)?.site ?? null;
}

/** Effective ask policy for a login: bank/payment sites always require Touch ID every time. */
export function effectiveLoginPolicy(site: string, stored: LoginAskPolicy): { effectivePolicy: LoginAskPolicy; moneySite: boolean } {
  const host = siteHostname(site);
  const moneySite = isMoneySite(host);
  return {
    effectivePolicy: moneySite ? "always_touch_id" : stored,
    moneySite,
  };
}

/**
 * Google, Microsoft, Apple, and Yahoo sign-ins stay on Sync from Chrome
 * rather than password fill inside an embedded browser.
 */
export function isChromeManagedSignInHost(site: string): boolean {
  const host = siteHostname(site);
  const key = siteKeyForHost(host) ?? host;
  return isChromeManagedSignInSite(key);
}
