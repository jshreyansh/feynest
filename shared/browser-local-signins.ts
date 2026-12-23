/**
 * Tracks sites where the user signed in inside Feynest ("signed in here"),
 * per browser profile, so automatic Sync from Chrome never overwrites a
 * fresher Feynest login with an older or different Chrome session.
 */

export type LocalSignInReason = "manual" | "saved_login";

export interface LocalSignInEntry {
  site: string;
  signedInAt: number;
  reason: LocalSignInReason;
}

/**
 * Multi-part public suffixes common on real websites so `app.bbc.co.uk` and
 * `accounts.bbc.co.uk` normalize to `bbc.co.uk`, not `co.uk`.
 */
const MULTI_PART_SUFFIXES = new Set([
  "ac.uk", "co.uk", "gov.uk", "org.uk", "me.uk",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
  "co.in", "net.in", "org.in", "gov.in", "ac.in",
  "com.br", "net.br", "org.br",
  "com.cn", "net.cn", "org.cn",
  "com.hk", "com.sg", "com.tw", "com.mx", "com.ar", "com.tr", "com.ua", "com.pl",
  "co.nz", "co.kr", "co.za", "co.il", "co.id",
]);

/**
 * Identity providers that stay on Sync from Chrome (Google/Microsoft refuse
 * embedded browsers; see electron/external-url.ts). Manual browsing never
 * auto-marks these as "signed in here".
 */
const CHROME_MANAGED_SITES = new Set([
  "google.com",
  "youtube.com",
  "microsoft.com",
  "microsoftonline.com",
  "office.com",
  "outlook.com",
  "live.com",
  "windows.net",
  "apple.com",
  "yahoo.com",
]);

const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const LOGIN_URL_PATH = /(?:^|\/)(?:log[-_]?in|sign[-_]?in|auth|oauth2?|sso|session|sessions|authorize|callback|verify|2fa|mfa|otp|challenge|users\/sign_in)(?:\/|$|\?)/i;
const LOGIN_HOST_PREFIX = /^(?:auth|login|signin|sign-in|sso|id|accounts)\./i;
/** Cookie names that commonly hold a session/login (matches chrome-login-watch.ts). */
const LOGIN_COOKIE_NAME = /sid|sess|auth|token|login|logged|jwt|^user|uid$/i;

/**
 * Normalizes a cookie host_key or hostname to its registrable site (eTLD+1).
 * Returns null for empty or invalid host strings.
 */
export function siteKeyForHost(rawHost: string): string | null {
  if (typeof rawHost !== "string") return null;
  let host = rawHost.trim().toLowerCase();
  if (!host) return null;
  // Strip leading dots from Chromium domain cookie host_keys (e.g. ".github.com").
  host = host.replace(/^\.+/, "").replace(/\.+$/, "");
  // Strip optional port (but preserve bracketed IPv6).
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    if (end > 1) host = host.slice(1, end);
  } else if (host.includes(":")) {
    host = host.split(":")[0] ?? "";
  }
  if (!host || /\s|[/?#\\]/.test(host)) return null;
  if (host === "localhost" || IPV4_PATTERN.test(host) || host.includes(":")) {
    return host;
  }
  const labels = host.split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
  if (MULTI_PART_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return `${labels[labels.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

export function siteKeyForUrl(url: string): string | null {
  if (typeof url !== "string" || !url.trim()) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return siteKeyForHost(parsed.hostname);
  } catch {
    return null;
  }
}

export function isChromeManagedSignInSite(site: string): boolean {
  return CHROME_MANAGED_SITES.has(site.trim().toLowerCase());
}

/**
 * Returns the matched protected site key if a Chrome cookie's host_key belongs
 * to any site marked "signed in here" for this profile; otherwise null.
 */
export function matchProtectedSite(
  hostKey: string,
  protectedSites: ReadonlySet<string>,
): string | null {
  if (protectedSites.size === 0) return null;
  const site = siteKeyForHost(hostKey);
  if (!site) return null;
  if (protectedSites.has(site)) return site;
  const exact = hostKey.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
  if (exact && protectedSites.has(exact)) return exact;
  return null;
}

export function isLoginLikeUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return LOGIN_HOST_PREFIX.test(parsed.hostname) || LOGIN_URL_PATH.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isLoginCookieName(name: string): boolean {
  return typeof name === "string" && LOGIN_COOKIE_NAME.test(name);
}
