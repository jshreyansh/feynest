/**
 * T-60: the usage-limit guard for the live harnesses (live.mjs, live-agent-curator.mjs).
 *
 * In T-55's retest, rows run after the Claude account hit its 5-hour limit were
 * scored as "not done" when the agent never ran: their output was "You've hit
 * your 5-hour limit · resets 4:50pm …". A row like that says nothing about
 * memory. The guard reads every agent's raw output (stdout, stderr, JSON or
 * JSONL) before any check looks at it; if the account hit its limit it throws,
 * the run stops there, and the run is recorded as invalid, never as a failure.
 *
 * Plain erasable TypeScript, so node runs it from the .mjs harnesses as is.
 */

/** Account-limit wording from Claude Code and Codex. Transient API rate limits (429s) are not account limits. */
const LIMIT_WORDS: RegExp[] = [
  // Claude Code: "You've hit your 5-hour limit · resets 4:50pm", "You've hit your weekly limit";
  // Codex: "You’ve hit your usage limit. Upgrade to Pro …". The apostrophe varies, so it is not matched.
  /\bhit your (?:[\w-]+ ){0,2}limit\b/i,
  // Older Claude Code: "Claude AI usage limit reached|1764770400"; "Usage limit reached for …".
  /\busage limit (?:has been )?reached\b/i,
  /\breached your (?:[\w-]+ ){0,2}limit\b/i,
  /\bout of (?:usage )?credits\b/i,
];

/** The first line of `texts` that says the account hit its usage limit, or null. */
export function usageLimitLine(...texts: unknown[]): string | null {
  for (const t of texts) {
    if (t == null) continue;
    for (const line of String(t).split(/\r?\n/)) {
      if (LIMIT_WORDS.some((re) => re.test(line))) return line.trim().slice(0, 300);
    }
  }
  return null;
}

/** Thrown when an agent's output says the account hit its limit: the run stops and is invalid. */
export class UsageLimitHit extends Error {
  readonly label: string;
  readonly line: string;
  constructor(label: string, line: string) {
    super(`${label}: the account hit its usage limit; the run is invalid and stops here (${line})`);
    this.name = "UsageLimitHit";
    this.label = label;
    this.line = line;
  }
}

/** Throws UsageLimitHit if any of `texts` (one agent row's raw output) says the account hit its limit. */
export function guardUsageLimit(label: string, ...texts: unknown[]): void {
  const line = usageLimitLine(...texts);
  if (line) throw new UsageLimitHit(label, line);
}

export type Row = { ok: boolean; [k: string]: unknown };
export type Verdict = {
  /** passed: every check passed; failed: a check failed; invalid: an agent hit its account limit, nothing after it was scored. */
  status: "passed" | "failed" | "invalid";
  passed: number;
  failed: number;
  invalid: { reason: "usage-limit"; row: string; line: string } | null;
  exitCode: 0 | 1 | 3;
};

/**
 * The run's outcome from its checks and the error that ended it, if any. A
 * usage-limit stop is not a failed check: the row that hit it is never scored,
 * the checks before it keep their results, and the run exits 3 (invalid).
 * `results` must not already hold a row for the error.
 */
export function verdict(results: Row[], error?: unknown): Verdict {
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  if (error instanceof UsageLimitHit) return { status: "invalid", passed, failed, invalid: { reason: "usage-limit", row: error.label, line: error.line }, exitCode: 3 };
  if (error || failed) return { status: "failed", passed, failed: failed + (error ? 1 : 0), invalid: null, exitCode: 1 };
  return { status: "passed", passed, failed: 0, invalid: null, exitCode: 0 };
}
