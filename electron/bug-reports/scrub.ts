/**
 * Idempotent text scrubber for Feynest Bug Reports (§2.4).
 *
 * Runs `maskSecrets` first, then strips local paths, usernames, hostnames,
 * known workdesk/repo/branch names, emails, IPv4/IPv6 addresses, URL
 * credentials/queries/fragments, KEY=value secrets, Feynest/Stripe tokens,
 * and long high-entropy tokens.
 *
 * Invariant: `scrubText(scrubText(x, ctx).text, ctx).text === scrubText(x, ctx).text`.
 */

import os from "node:os";
import path from "node:path";
import { maskSecrets } from "../../shared/secret-mask";

export interface ScrubContext {
  homeDir?: string;
  username?: string;
  hostname?: string;
  workdeskNames?: readonly string[];
  repoNames?: readonly string[];
  branchNames?: readonly string[];
}

export interface ScrubResult {
  text: string;
  changed: boolean;
}

const SAFE_PLACEHOLDER_WORDS = new Set([
  "user",
  "home",
  "host",
  "path",
  "email",
  "ip",
  "secret",
  "token",
  "key",
  "workdesk",
  "repo",
  "branch",
  "redacted",
  "masked",
  "password",
  "otp",
  "root",
  "admin",
  "main",
  "master",
  "dev",
  "test",
  "prod",
  "stage",
  "staging",
  "local",
  "localhost",
  "default",
  "other",
  "feynest",
  "macos",
]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function defaultScrubContext(): ScrubContext {
  let username: string | undefined;
  try {
    username = os.userInfo().username;
  } catch {
    username = process.env.USER || process.env.USERNAME;
  }
  let hostname: string | undefined;
  try {
    hostname = os.hostname();
  } catch {
    hostname = undefined;
  }
  return {
    homeDir: os.homedir(),
    username,
    hostname,
  };
}

function pathReplacement(matchedPath: string): string {
  const clean = matchedPath.replace(/[\\/]+$/, "");
  const lastSlash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  const base = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean;
  const extMatch = /(?:\.[A-Za-z0-9]{1,8})$/.exec(base);
  if (extMatch && base.length > extMatch[0].length) {
    return `[path]${extMatch[0]}`;
  }
  return "[path]";
}

/** Scrub credentials, query strings, and fragments from URLs without touching report asset URLs. */
function scrubUrls(text: string): string {
  return text.replace(/\b((?:https?|wss?):\/\/[^\s"'<>)\]]+)/gi, (full) => {
    // Preserve trailing sentence punctuation that is not part of the URL.
    let trailing = "";
    let candidate = full;
    while (/[.,;:!?]$/.test(candidate)) {
      trailing = candidate.slice(-1) + trailing;
      candidate = candidate.slice(0, -1);
    }
    try {
      const parsed = new URL(candidate);
      if (!parsed.username && !parsed.password && !parsed.search && !parsed.hash) {
        return candidate + trailing;
      }
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}${trailing}`;
    } catch {
      // Malformed URL with credentials/query/fragment: strip conservatively.
      const stripped = candidate
        .replace(/^((?:https?|wss?):\/\/)[^/@\s]+@/i, "$1")
        .replace(/[?#].*$/, "");
      return stripped + trailing;
    }
  });
}

function shannonEntropy(token: string): number {
  const counts = new Map<string, number>();
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / token.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function looksHighEntropySecret(token: string): boolean {
  if (token.length < 32) return false;
  if (/^(?:br|ra|ri)_[A-Za-z0-9_-]+$/.test(token)) return false;
  if (token.startsWith("[") || token.endsWith("]")) return false;
  // Require mixed character classes so long camelCase / snake_case identifiers aren't false positives.
  const hasLower = /[a-z]/.test(token);
  const hasUpper = /[A-Z]/.test(token);
  const hasDigit = /\d/.test(token);
  const hasSymbol = /[_+/-]/.test(token);
  const classes = Number(hasLower) + Number(hasUpper) + Number(hasDigit) + Number(hasSymbol);
  const ent = shannonEntropy(token);

  if (classes >= 3 && ent >= 4.0) return true;
  // Pure hex strings of 48+ chars (e.g., 256-bit hex secrets)
  if (token.length >= 48 && /^[0-9a-fA-F]+$/.test(token) && hasDigit && (hasLower || hasUpper) && ent >= 3.5) {
    return true;
  }
  return false;
}

function replaceNamedTerms(text: string, terms: readonly string[] | undefined, placeholder: string): string {
  if (!terms || terms.length === 0) return text;
  const unique = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 3 && !SAFE_PLACEHOLDER_WORDS.has(t.toLowerCase())))]
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const term of unique) {
    const re = new RegExp(`(?<![A-Za-z0-9_\\[])${escapeRegExp(term)}(?![A-Za-z0-9_\\]])`, "gi");
    out = out.replace(re, placeholder);
  }
  return out;
}

const KNOWN_KEY_TOKEN_RE =
  /\b(?:pdl_(?:live|sdbx)_apikey_[A-Za-z0-9_-]{12,}|fs_[A-Za-z0-9_-]{12,}|adm_[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,})\b/g;

const ENV_SECRET_RE =
  /(\b[A-Z0-9_]*(?:SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|AUTH_?KEY|CREDENTIAL|COOKIE|SESSION_?ID|SIGNING_?KEY|CLIENT_SECRET|WEBHOOK_SECRET|DATABASE_URL|CONN(?:ECTION)?_STR(?:ING)?)[A-Z0-9_]*\s*[:=]\s*["']?)(\[[a-z:_-]+\]|[^\s"'`,;)\]}]+)(["']?)/gi;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;

// Full 8-group IPv6 or compressed IPv6 containing `::` (avoids matching HH:MM:SS timestamps).
const IPV6_FULL_RE = /(?<![A-Za-z0-9:])(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}(?![A-Za-z0-9:])/g;
const IPV6_COMPRESSED_RE =
  /(?<![A-Za-z0-9:])(?:(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){0,5}|(?:[0-9a-fA-F]{1,4}:){1,7}:|:(?::[0-9a-fA-F]{1,4}){1,7})(?![A-Za-z0-9:])/g;

// Absolute POSIX paths (at least 2 segments, or rooted in standard OS directories) and Windows / tilde paths.
const UNIX_ROOTED_PATH_RE =
  /(^|[\s"'(=:,\[])(\/(?:Users|home|var|tmp|private|etc|opt|usr|Volumes|Applications|Library|System|mnt|srv|root|proc|dev)(?:\/[^\s"'`<>|)\]},;]+)*)/g;
const UNIX_MULTI_SEG_PATH_RE =
  /(^|[\s"'(=:,\[])(\/(?:[A-Za-z0-9._@+-]+\/)+[A-Za-z0-9._@+-]+)/g;
const TILDE_PATH_RE =
  /(^|[\s"'(=:,\[])(~\/[^\s"'`<>|)\]},;]+)/g;
const WINDOWS_PATH_RE =
  /(^|[\s"'(=:,\[])([A-Za-z]:\\[^\s"'`<>|)\]},;]+)/g;

export function scrubText(input: string, context?: ScrubContext): ScrubResult {
  if (!input) return { text: input, changed: false };
  const ctx = { ...defaultScrubContext(), ...context };

  // 1. Shared secret masker (private keys, provider keys, JWTs, Bearer, passwords, OTPs).
  let out = maskSecrets(input);

  // 2. Feynest / Stripe / package registry tokens.
  out = out.replace(KNOWN_KEY_TOKEN_RE, "[secret]");

  // 3. URL credentials, queries, and fragments (before general path scrubbing so URL paths aren't mangled).
  out = scrubUrls(out);

  // Quoted JSON and shell values may contain spaces; redact the entire value.
  out = out.replace(/(\b[A-Z0-9_]*(?:SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIAL|COOKIE|SESSION_?ID|DATABASE_URL)[A-Z0-9_]*["']?\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*')/gi,
    (_full, prefix: string) => `${prefix}[secret]`);

  // 4. KEY=value secret assignments.
  out = out.replace(ENV_SECRET_RE, (full, prefix: string, value: string, suffix: string) => {
    if (/^\[[a-z:_-]+\]$/i.test(value)) return full;
    return `${prefix}[secret]${suffix}`;
  });

  // 5. Home directory paths (keep extension if a file path, otherwise `[home]`).
  if (ctx.homeDir && ctx.homeDir.length >= 2) {
    const cleanHome = ctx.homeDir.replace(/[\\/]+$/, "");
    const homeWithSubpathRe = new RegExp(
      `(^|[\\s"'(=:,\\[])${escapeRegExp(cleanHome)}([\\/\\\\][^\\s"'\`<>|)\\]},;]+)`,
      "g",
    );
    out = out.replace(homeWithSubpathRe, (_m, lead: string, sub: string) => `${lead}${pathReplacement(sub)}`);
    const homeExactRe = new RegExp(`(^|[\\s"'(=:,\\[])${escapeRegExp(cleanHome)}(?=$|[\\s"'\`<>|)\\]},;\\/\\\\])`, "g");
    out = out.replace(homeExactRe, "$1[home]");
  }

  // 6. Absolute POSIX, tilde, and Windows file paths (keep extension only, e.g. `[path].ts`).
  out = out.replace(UNIX_ROOTED_PATH_RE, (_m, lead: string, p: string) => `${lead}${pathReplacement(p)}`);
  out = out.replace(UNIX_MULTI_SEG_PATH_RE, (_m, lead: string, p: string) => `${lead}${pathReplacement(p)}`);
  out = out.replace(TILDE_PATH_RE, (_m, lead: string, p: string) => `${lead}${pathReplacement(p)}`);
  out = out.replace(WINDOWS_PATH_RE, (_m, lead: string, p: string) => `${lead}${pathReplacement(p)}`);

  // 7. Email addresses.
  out = out.replace(EMAIL_RE, "[email]");

  // 8. IPv4 and IPv6 addresses.
  out = out.replace(IPV4_RE, "[ip]");
  out = out.replace(IPV6_FULL_RE, "[ip]");
  out = out.replace(IPV6_COMPRESSED_RE, "[ip]");

  // 9. Hostname, OS username, and known workdesk / repo / branch names.
  const hostTerms: string[] = [];
  if (ctx.hostname && ctx.hostname.length >= 3) {
    hostTerms.push(ctx.hostname);
    if (ctx.hostname.endsWith(".local")) {
      const short = ctx.hostname.slice(0, -".local".length);
      if (short.length >= 3) hostTerms.push(short);
    }
  }
  out = replaceNamedTerms(out, hostTerms, "[host]");
  if (ctx.username && ctx.username.length >= 3) {
    out = replaceNamedTerms(out, [ctx.username], "[user]");
  }
  out = replaceNamedTerms(out, ctx.workdeskNames, "[workdesk]");
  out = replaceNamedTerms(out, ctx.repoNames, "[repo]");
  out = replaceNamedTerms(out, ctx.branchNames, "[branch]");

  // 10. Long high-entropy standalone tokens (skipping URLs and `[...]` placeholders).
  out = out.replace(/(?:https?:\/\/[^\s"'<>)\]]+)|(?:\[[a-z:_-]+\])|(\b[A-Za-z0-9+/_-]{32,}={0,2}\b)/gi, (full, token?: string) => {
    if (!token) return full;
    return looksHighEntropySecret(token) ? "[secret]" : full;
  });

  return { text: out, changed: out !== input };
}

/**
 * Extracts known workdesk, repository, and branch names from a persisted
 * Feynest state snapshot for local scrubbing.
 */
export function extractScrubNamesFromSnapshot(
  snapshot: unknown,
  folderPaths: readonly string[] = [],
): Pick<ScrubContext, "workdeskNames" | "repoNames" | "branchNames"> {
  const workdesks = new Set<string>();
  const repos = new Set<string>();
  const branches = new Set<string>();

  for (const fp of folderPaths) {
    if (typeof fp === "string" && fp.trim()) {
      const base = path.basename(fp.trim());
      if (base.length >= 3) repos.add(base);
    }
  }

  if (snapshot && typeof snapshot === "object") {
    const root = snapshot as Record<string, unknown>;
    const canvases = Array.isArray(root.canvases) ? root.canvases : [];
    for (const c of canvases) {
      if (!c || typeof c !== "object") continue;
      const canvas = c as Record<string, unknown>;
      if (typeof canvas.name === "string" && canvas.name.trim().length >= 3) {
        workdesks.add(canvas.name.trim());
      }
      const scene = canvas.scene && typeof canvas.scene === "object" ? canvas.scene as Record<string, unknown> : canvas;
      const projects = Array.isArray(scene.projects) ? scene.projects : [];
      for (const p of projects) {
        if (!p || typeof p !== "object") continue;
        const proj = p as Record<string, unknown>;
        if (typeof proj.name === "string" && proj.name.trim().length >= 3) repos.add(proj.name.trim());
        if (typeof proj.path === "string" && proj.path.trim()) {
          const base = path.basename(proj.path.trim());
          if (base.length >= 3) repos.add(base);
        }
        const wts = Array.isArray(proj.worktrees) ? proj.worktrees : [];
        for (const wt of wts) {
          if (!wt || typeof wt !== "object") continue;
          const w = wt as Record<string, unknown>;
          if (typeof w.branch === "string" && w.branch.trim().length >= 3) branches.add(w.branch.trim());
          // SceneDocument worktrees persist their branch label as `name`.
          if (typeof w.name === "string" && w.name.trim().length >= 3) branches.add(w.name.trim());
          if (typeof w.name === "string" && w.name.trim().length >= 3) repos.add(w.name.trim());
        }
      }
    }
  }

  return {
    workdeskNames: [...workdesks],
    repoNames: [...repos],
    branchNames: [...branches],
  };
}
