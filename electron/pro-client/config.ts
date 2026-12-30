/**
 * Where the Feynest cloud lives, and the sign-in apps registered for it.
 * FEYNEST_CLOUD_API_URL points Feynest at another one, such as staging. Setting
 * it to an empty string turns the account off; nothing else needs it.
 */

import type { ProProvider } from "../../shared/pro-account";

const DEFAULT_API_URL = "https://api.feynest.si";
/**
 * The public ids of Feynest's sign-in apps. A provider without one is shown as
 * not available yet. The environment can set them for staging.
 */
const CLIENT_IDS = { github: "Ov23li0THlK7GTjcmEIr", google: "", apple: "" };
/** One port for GitHub and Apple: the cloud and GitHub both compare the whole redirect address. */
const DEFAULT_CALLBACK_PORT = 8915;

export interface GithubSignIn {
  clientId: string;
  redirectUri: string;
}
export interface GoogleSignIn {
  clientId: string;
  /** Google gives desktop apps one and says it isn't a secret; the exchange wants it all the same. */
  clientSecret: string | null;
}
export interface AppleSignIn {
  clientId: string;
  /** An https page registered with Apple that hands the answer on to `callbackPort` on this Mac. */
  redirectUri: string;
  callbackPort: number;
}
export interface ProEndpoints {
  githubAuthorize: string;
  googleAuthorize: string;
  googleToken: string;
  appleAuthorize: string;
}
export interface ProConfig {
  apiUrl: string | null;
  github: GithubSignIn | null;
  google: GoogleSignIn | null;
  apple: AppleSignIn | null;
  endpoints: ProEndpoints;
}

export const PROVIDER_ENDPOINTS: ProEndpoints = {
  githubAuthorize: "https://github.com/login/oauth/authorize",
  googleAuthorize: "https://accounts.google.com/o/oauth2/v2/auth",
  googleToken: "https://oauth2.googleapis.com/token",
  appleAuthorize: "https://appleid.apple.com/auth/authorize",
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** https, or plain http to this Mac for development. The token goes there, so nothing else will do. */
export function cloudApiUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) return null;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** The loopback address a GitHub sign-in comes back to. Anything that isn't on this Mac is refused. */
export function loopbackRedirect(raw: string): { port: number; path: string } | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.search || url.hash) return null;
    return { port: Number(url.port), path: url.pathname };
  } catch {
    return null;
  }
}

export function proConfig(env: NodeJS.ProcessEnv = process.env): ProConfig {
  const read = (name: string) => env[name]?.trim() ?? "";
  const port = Number(read("FEYNEST_PRO_CALLBACK_PORT") || DEFAULT_CALLBACK_PORT);
  const callbackPort = Number.isInteger(port) && port >= 1024 && port <= 65_535 ? port : DEFAULT_CALLBACK_PORT;

  const githubId = read("FEYNEST_PRO_GITHUB_CLIENT_ID") || CLIENT_IDS.github;
  const githubRedirect = `http://127.0.0.1:${callbackPort}/callback/github`;
  const googleId = read("FEYNEST_PRO_GOOGLE_CLIENT_ID") || CLIENT_IDS.google;
  const appleId = read("FEYNEST_PRO_APPLE_CLIENT_ID") || CLIENT_IDS.apple;
  const appleRedirect = read("FEYNEST_PRO_APPLE_REDIRECT_URI");
  return {
    apiUrl: cloudApiUrl(env.FEYNEST_CLOUD_API_URL ?? DEFAULT_API_URL),
    github: githubId ? { clientId: githubId, redirectUri: githubRedirect } : null,
    google: googleId ? { clientId: googleId, clientSecret: read("FEYNEST_PRO_GOOGLE_CLIENT_SECRET") || null } : null,
    apple: appleId && /^https:\/\/[^\s/]+/.test(appleRedirect) ? { clientId: appleId, redirectUri: appleRedirect, callbackPort } : null,
    endpoints: PROVIDER_ENDPOINTS,
  };
}

export function configuredProviders(config: ProConfig): Record<ProProvider, boolean> {
  const on = config.apiUrl !== null;
  return { apple: on && !!config.apple, google: on && !!config.google, github: on && !!config.github };
}
