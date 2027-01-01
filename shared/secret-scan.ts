/**
 * Finds secrets in text that is about to leave the person's hands: a commit, a
 * push, a diff shown to an agent. Pure and local. What it returns is safe to
 * show: a masked snippet, never the secret itself. `start`/`end` locate it for
 * the caller that holds the text.
 */

export type SecretRule = "private_key" | "provider_key" | "token" | "connection_string" | "assigned_secret";

export interface SecretHit {
  rule: SecretRule;
  /** 1-based. */
  line: number;
  /** The line around it, with every secret on it masked. */
  masked: string;
  start: number;
  end: number;
}

interface Rule {
  rule: SecretRule;
  pattern: RegExp;
  group?: number;
}

/** Shapes only a credential has: they always count, wherever they are. */
const SHAPED: readonly Rule[] = [
  { rule: "private_key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$(?![\s\S]))/g },
  {
    rule: "provider_key",
    pattern:
      /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{20,}|rk_live_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36}|SG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{30,})(?![A-Za-z0-9])/g,
  },
  { rule: "token", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { rule: "connection_string", pattern: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"'`]{0,100}:([^\s:/@"'`]{6,200})@[^\s"'`]+/gi, group: 1 },
];

/** A random-looking value given to something named like a secret. Guesswork, so it's held to more. */
const ASSIGNED = /\b[A-Za-z0-9_.-]{0,60}(?:secret|token|passwd|password|api[_-]?key|access[_-]?key|private[_-]?key|credential)[A-Za-z0-9_-]{0,40}["'`]?\s*(?:=>|:=|[:=])\s*["'`]?([A-Za-z0-9+/_=.~-]{16,200})/gi;

const QUIET_FILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|cargo\.lock|poetry\.lock|uv\.lock|gemfile\.lock|composer\.lock|go\.sum|podfile\.lock)$|(?:^|\/)\.env\.(?:example|sample|template|dist)$|(?:^|\/)(?:tests?|__tests__|fixtures?|__fixtures__|testdata|spec|mocks?|__mocks__)\/|\.(?:test|spec)\.[a-z]+$|\.(?:snap|svg|map)$/i;
const PLACEHOLDER = /^(?:x+|\*+|\.+|0+)$|example|placeholder|change[_-]?me|your[_-]|dummy|redacted|masked|process\.env|import\.meta|^\$|<|\bnull\b|undefined/i;

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) bits -= (n / s.length) * Math.log2(n / s.length);
  return bits;
}

/** A file of settings for running the thing, where what's named like a secret is one, however it looks. Not its examples. */
const ENV_FILE = /(?:^|\/)(?!(?:[^/]*[._-])?(?:example|sample|template|dist|defaults)(?:[._-][^/]*)?$)(?:\.env(?:rc|[._-][^/]+)?|[^/]+\.env)$/i;
/** One setting, commented out or not. */
const SETTING = /^[ \t]*(?:#[ \t]*)?(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]{0,99})[ \t]*=[ \t]*(?:"([^"\n]{1,2000})"|'([^'\n]{1,2000})'|([^\s"'#][^\s]{0,2000}))/gm;
const SECRET_NAME = /secret|token|passw|passphrase|api_?key|credential|(?:^|[_.-])(?:\w*pass|pwd|key|auth|salt|dsn|cred|creds)(?:$|[_.-])/i;
/** Meant for everyone, or about a secret rather than one. */
const OPEN_NAME = /^(?:NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|GATSBY|PUBLIC)_|PUBLIC_?KEY|PUBLISHABLE|^SENTRY_DSN$|CLIENT_ID$|[_.-](?:URL|URI|HOST|PORT|PATH|FILE|DIR|NAME|USER|TTL|EXPIRY|EXPIRES(?:_IN)?|LENGTH|LIMIT|COUNT|MAX|SIZE|TOKENS|ALGORITHM|ALG|ISSUER|AUDIENCE|ENABLED|TYPE|REGION|PROVIDER|PREFIX|SUFFIX|MODEL|HEADER|MODE|STRATEGY|METHOD|VERSION)$/i;
/** What people put for a database on their own machine. */
const EVERYDAY = /^(?:password|postgres|secret|root|admin|user|test|dev|local|none|true|false|yes|no|on|off|\d{1,5})$/i;

function isSetSecret(name: string, value: string): boolean {
  if (value.length < 4 || PLACEHOLDER.test(value) || EVERYDAY.test(value) || /^\$|\[hidden\]/.test(value) || OPEN_NAME.test(name)) return false;
  return SECRET_NAME.test(name) || (value.length >= 20 && /^[A-Za-z0-9+/_=.~-]+$/.test(value) && looksRandom(value));
}

/** Random enough to be a key: mixed, not a hash, not words or a property path. */
function looksRandom(value: string): boolean {
  if (PLACEHOLDER.test(value)) return false;
  if (/^[0-9a-f]+$/i.test(value)) return false;
  if (!/[0-9]/.test(value) || !/[A-Za-z]/.test(value)) return false;
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(value)) return false;
  return entropy(value) >= 3.5;
}

const mask = (value: string) => (value.length >= 20 ? `${value.slice(0, 4)}…[hidden]` : "[hidden]");

interface Found {
  rule: SecretRule;
  start: number;
  end: number;
}

interface Candidate extends Found {
  priority: number;
}

/**
 * Collect candidate matches across rules and deduplicate overlapping spans in
 * O(n log n) time, preserving earlier-rule priority without per-hit linear scans.
 */
function find(path: string, text: string): Found[] {
  const raw: Candidate[] = [];
  let priority = 0;
  const push = (rule: SecretRule, start: number, end: number) => {
    raw.push({ rule, start, end, priority: priority++ });
  };
  const run = (rule: SecretRule, pattern: RegExp, group: number | undefined, keep: (value: string) => boolean) => {
    for (const m of text.matchAll(pattern)) {
      const value = group === undefined ? m[0] : m[group];
      if (!value || !keep(value)) continue;
      const start = m.index + (group === undefined ? 0 : m[0].indexOf(value, group === 1 && rule === "connection_string" ? m[0].indexOf("://") + 3 : 0));
      push(rule, start, start + value.length);
    }
  };
  for (const r of SHAPED) run(r.rule, r.pattern, r.group, (v) => r.rule !== "connection_string" || !PLACEHOLDER.test(v) && !/^(?:password|postgres|secret|root|admin|user)$/i.test(v) && !/[${}]/.test(v));
  if (!QUIET_FILE.test(path)) {
    for (const m of text.matchAll(ASSIGNED)) {
      if (!looksRandom(m[1])) continue;
      const end = m.index + m[0].length;
      push("assigned_secret", end - m[1].length, end);
    }
  }
  if (ENV_FILE.test(path)) {
    for (const m of text.matchAll(SETTING)) {
      const value = m[2] ?? m[3] ?? m[4];
      if (!isSetSecret(m[1], value)) continue;
      const end = m.index + m[0].length - (m[4] === undefined ? 1 : 0);
      push("assigned_secret", end - value.length, end);
    }
  }
  if (raw.length <= 1) return raw.map(({ rule, start, end }) => ({ rule, start, end }));

  // Sort by start offset, then by rule priority so higher-priority rules win ties.
  raw.sort((a, b) => a.start - b.start || a.priority - b.priority);
  const kept: Candidate[] = [];
  for (const cand of raw) {
    // Check overlap against the rightmost kept interval; if cand overlaps with higher priority,
    // displace overlapped lower-priority tail intervals (usually 0 or 1).
    let blocked = false;
    while (kept.length > 0 && kept[kept.length - 1].end > cand.start) {
      const prev = kept[kept.length - 1];
      if (prev.priority < cand.priority) {
        blocked = true;
        break;
      }
      kept.pop();
    }
    if (!blocked) kept.push(cand);
  }
  return kept.map(({ rule, start, end }) => ({ rule, start, end }));
}

function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

/** 0-based line index containing `offset` in O(log L). */
function lineIndexAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function scanSecrets(path: string, text: string): SecretHit[] {
  const found = find(path, text);
  if (found.length === 0) return [];
  const starts = lineStartsOf(text);
  const maskedLineCache = new Map<number, string>();
  const hits: SecretHit[] = [];

  // Two-pointer sweep over sorted `found` to mask each line once in O(total hits + masked line chars).
  let firstOnLine = 0;
  for (let i = 0; i < found.length; i += 1) {
    const f = found[i];
    const idx = lineIndexAt(starts, f.start);
    const lineStart = starts[idx];
    const lineEnd = idx + 1 < starts.length ? starts[idx + 1] - 1 : text.length;
    let clipped = maskedLineCache.get(idx);
    if (clipped === undefined) {
      while (firstOnLine < i && found[firstOnLine].end <= lineStart) firstOnLine += 1;
      let masked = "";
      let at = lineStart;
      for (let j = firstOnLine; j < found.length; j += 1) {
        const g = found[j];
        if (g.start >= lineEnd) break;
        if (g.end <= lineStart) continue;
        masked += text.slice(at, Math.max(at, g.start)) + (g.rule === "private_key" ? "[private key]" : mask(text.slice(g.start, g.end)));
        at = Math.min(Math.max(at, g.end), lineEnd);
      }
      masked += text.slice(at, lineEnd);
      clipped = clipAround(masked.trim());
      maskedLineCache.set(idx, clipped);
    }
    hits.push({ rule: f.rule, line: idx + 1, masked: clipped, start: f.start, end: f.end });
  }
  return hits;
}

function clipAround(s: string): string {
  if (s.length <= 160) return s;
  const at = Math.max(0, s.search(/\[hidden\]|\[private key\]/) - 60);
  return `${at > 0 ? "…" : ""}${s.slice(at, at + 150)}…`;
}

/** The text with every secret in it hidden, for handing to an agent. */
export function hideSecrets(path: string, text: string): string {
  let out = "";
  let at = 0;
  for (const f of find(path, text)) {
    out += text.slice(at, f.start) + "[hidden]";
    at = f.end;
  }
  return out + text.slice(at);
}
