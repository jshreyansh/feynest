import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AccountHarnessId } from "../../shared/accounts";

/**
 * Provisioning & allowlisted one-time settings copy for isolated accounts (T-105).
 *
 * Security & correctness guarantees:
 * 1. NEVER uses symlinks (avoids atomic `.tmp` overwrite & SQLite WAL corruption).
 * 2. Strict allowlist ONLY — NEVER copies `.claude.json`, `.credentials.json`,
 *    `auth.json`, `projects/`, `sessions/`, `history*`, `todos/`, `statsig/`, or `*.sqlite*`.
 * 3. Strips `env` and `apiKeyHelper` from copied Claude `settings.json` so API keys
 *    and provider secrets never leak into a new isolated account.
 */

export const CLAUDE_COPY_ALLOWLIST_DIRS = ["skills", "commands", "agents"] as const;
export const CLAUDE_COPY_ALLOWLIST_FILES = ["CLAUDE.md"] as const;

export interface CopyFromDefaultResult {
  copied: string[];
  skipped: string[];
}

function copyDirRecursiveNoSymlinks(srcDir: string, destDir: string, skipped: string[]): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isSymbolicLink()) {
      // Never follow or recreate symlinks (prevents secret exfiltration and WAL corruption).
      skipped.push(entry.name);
      continue;
    }
    if (entry.isDirectory()) {
      copyDirRecursiveNoSymlinks(srcPath, destPath, skipped);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Sanitizes Claude `settings.json` before copying into an isolated account:
 * strips `env`, `apiKeyHelper`, `forceLoginOrgUUID`, and `forceLoginMethod` so
 * secrets, proxy overrides, and default-org login pins never bleed into a new account.
 */
export function sanitizeClaudeSettingsForCopy(rawJson: string): string | null {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const sanitized: Record<string, unknown> = { ...parsed };
    delete sanitized.env;
    delete sanitized.apiKeyHelper;
    delete sanitized.forceLoginOrgUUID;
    delete sanitized.forceLoginMethod;
    return JSON.stringify(sanitized, null, 2);
  } catch {
    return null;
  }
}

/**
 * Detects obvious inline API keys, tokens, auth headers, or MCP env secrets in
 * Codex `config.toml` (quoted or unquoted keys, inline tables, and `[...env]` blocks).
 */
export function codexTomlContainsSecrets(content: string): boolean {
  // 1. Key/value assignments (quoted or unquoted key names) holding secret-like values.
  if (
    /["']?[A-Za-z0-9_.-]*(?:api[_-]?key|bearer[_-]?token|auth(?:orization)?|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|credential|private[_-]?key)["']?\s*=\s*["'][^"']{4,}["']/i.test(
      content,
    )
  ) {
    return true;
  }
  // 2. Inline `env = { ... }` or `http_headers = { ... }` tables with non-empty string values.
  if (/\b(?:env|http_headers)\s*=\s*\{[^}]*["'][^"']{4,}["']/i.test(content)) {
    return true;
  }
  // 3. Dedicated `[...env]` / `[...http_headers]` TOML sections containing string assignments.
  if (/^\[[^\]]*\.(?:env|http_headers)\]\s*[\r\n]+(?:[^[\r\n]*=\s*["'][^"']{4,}["'])/im.test(content)) {
    return true;
  }
  // 4. Recognizable bearer headers or well-known API token prefixes anywhere in string literals.
  if (/["'](?:Bearer\s+\S{8,}|sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})["']/.test(content)) {
    return true;
  }
  return false;
}

/**
 * Copies allowlisted non-secret preferences from the user's system default directory
 * (`~/.claude` or `~/.codex`) into a newly created isolated account directory.
 */
export function copyAllowlistedConfigFromDefault(
  harness: AccountHarnessId,
  targetDir: string,
  options?: { homeDir?: string },
): CopyFromDefaultResult {
  const homeDir = options?.homeDir ?? os.homedir();
  const copied: string[] = [];
  const skipped: string[] = [];

  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });

  if (harness === "claude") {
    const defaultDir = path.join(homeDir, ".claude");
    if (!fs.existsSync(defaultDir)) return { copied, skipped };

    for (const dirName of CLAUDE_COPY_ALLOWLIST_DIRS) {
      const src = path.join(defaultDir, dirName);
      if (fs.existsSync(src)) {
        try {
          if (fs.statSync(src).isDirectory()) {
            copyDirRecursiveNoSymlinks(src, path.join(targetDir, dirName), skipped);
            copied.push(`${dirName}/`);
          }
        } catch {
          skipped.push(`${dirName}/`);
        }
      }
    }

    for (const fileName of CLAUDE_COPY_ALLOWLIST_FILES) {
      const src = path.join(defaultDir, fileName);
      if (fs.existsSync(src)) {
        try {
          if (fs.statSync(src).isFile()) {
            fs.copyFileSync(src, path.join(targetDir, fileName));
            copied.push(fileName);
          }
        } catch {
          skipped.push(fileName);
        }
      }
    }

    const settingsSrc = path.join(defaultDir, "settings.json");
    if (fs.existsSync(settingsSrc)) {
      try {
        const sanitized = sanitizeClaudeSettingsForCopy(fs.readFileSync(settingsSrc, "utf8"));
        if (sanitized) {
          fs.writeFileSync(path.join(targetDir, "settings.json"), sanitized, { mode: 0o600 });
          copied.push("settings.json (sanitized)");
        } else {
          skipped.push("settings.json");
        }
      } catch {
        skipped.push("settings.json");
      }
    }

    return { copied, skipped };
  }

  if (harness === "antigravity") {
    // Antigravity runs against the user's real ~/.gemini/antigravity-cli (active-slot model),
    // so settings, skills, and MCP config are already shared natively without copying.
    return { copied, skipped };
  }

  // Codex: only copy `config.toml` if it contains no obvious inline API key/token assignments.
  // Never copy `auth.json`, `sessions/`, `archived_sessions/`, `history.jsonl`, or `*.sqlite*`.
  const defaultCodex = path.join(homeDir, ".codex");
  const configToml = path.join(defaultCodex, "config.toml");
  if (fs.existsSync(configToml)) {
    try {
      const content = fs.readFileSync(configToml, "utf8");
      if (codexTomlContainsSecrets(content)) {
        skipped.push("config.toml (contains inline secrets)");
      } else {
        fs.writeFileSync(path.join(targetDir, "config.toml"), content, { mode: 0o600 });
        copied.push("config.toml");
      }
    } catch {
      skipped.push("config.toml");
    }
  }

  return { copied, skipped };
}
