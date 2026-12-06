/**
 * Agents compact themselves earlier (follow-up to T-16).
 *
 * Every step an agent takes re-reads its whole context, and Claude Code and
 * Codex only compact near their full window (up to 1M). Both have their own
 * setting for when to do it, which they check mid-turn as well as between
 * turns, so Feynest sets it when it starts an agent tile rather than typing
 * /compact into a terminal:
 *
 *   Claude Code: CLAUDE_CODE_AUTO_COMPACT_WINDOW (its window; it compacts a
 *     summary buffer before it, ~33k on 2.1.332). Minimum 100k.
 *   Codex: model_auto_compact_token_limit (the trigger itself).
 *
 * A limit the person set themselves, or auto-compact they turned off, is
 * theirs: Feynest leaves the launch alone.
 */

export const AUTO_COMPACT_CHOICES = [200_000, 250_000, 300_000, 400_000] as const;
export const AUTO_COMPACT_DEFAULT = 250_000;

/** A preference value as Feynest stores and accepts it: one of the choices, or null for off. */
export function autoCompactSetting(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && (AUTO_COMPACT_CHOICES as readonly number[]).includes(value) ? value : undefined;
}

/** What the person already has, read before launch. Texts that couldn't be read are left out. */
export interface OwnCompactSettings {
  env: Record<string, string | undefined>;
  args?: readonly string[];
  /** Claude Code settings files and ~/.claude.json, as text. */
  claudeSettings?: readonly string[];
  /** Codex config.toml files, as text. */
  codexConfigs?: readonly string[];
}

export type AutoCompactPlan =
  | { applied: true; args: string[]; env: Record<string, string> }
  | { applied: false; why: "off" | "unsupported" | "yours" }
  | { applied: false; why: "config-unavailable"; reason: string };

const CLAUDE_ENV_OWN = ["CLAUDE_CODE_AUTO_COMPACT_WINDOW", "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE", "DISABLE_AUTO_COMPACT", "DISABLE_COMPACT"];
const CLAUDE_SETTING_OWN = [/"autoCompactWindow"\s*:\s*[0-9"{]/, /"autoCompactEnabled"\s*:\s*false/];
const CODEX_SETTING_OWN = /^\s*model_auto_compact_token_limit\s*=/m;

export function planAutoCompact(agent: string | undefined, limit: number | null, own: OwnCompactSettings): AutoCompactPlan {
  if (agent !== "claude" && agent !== "codex") return { applied: false, why: "unsupported" };
  if (limit === null) return { applied: false, why: "off" };
  if (agent === "claude") {
    if (own.args?.some((arg) => ["--autocompact", "--settings", "--setting-sources"].some((flag) => arg === flag || arg.startsWith(`${flag}=`)))) return { applied: false, why: "yours" };
    if (CLAUDE_ENV_OWN.some((name) => own.env[name] !== undefined && own.env[name] !== "")) return { applied: false, why: "yours" };
    if ((own.claudeSettings ?? []).some((text) => CLAUDE_SETTING_OWN.some((re) => re.test(text)))) return { applied: false, why: "yours" };
    if ((own.claudeSettings ?? []).some((text) => {
      const env = JSON.parse(text).env;
      return env && CLAUDE_ENV_OWN.some((name) => env[name] !== undefined && env[name] !== "");
    })) return { applied: false, why: "yours" };
    return { applied: true, args: [], env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(limit) } };
  }
  if (own.args?.some((arg) => /^model_auto_compact_token_limit\s*=/.test(arg) || /^--config=model_auto_compact_token_limit\s*=/.test(arg))) return { applied: false, why: "yours" };
  if ((own.codexConfigs ?? []).some((text) => CODEX_SETTING_OWN.test(text))) return { applied: false, why: "yours" };
  // A global option: it must come before a subcommand such as `codex resume <id>`.
  return { applied: true, args: ["-c", `model_auto_compact_token_limit=${limit}`], env: {} };
}
