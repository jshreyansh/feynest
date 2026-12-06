import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { planAutoCompact, type AutoCompactPlan } from "../shared/auto-compact";

class SettingsInspectionError extends Error {}

async function readText(file: string, json: boolean): Promise<string | null> {
  try {
    const text = await fs.readFile(file, "utf8");
    if (json) {
      let value: unknown;
      try { value = JSON.parse(text); }
      catch { throw new Error("Invalid JSON settings"); }
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a settings object");
    }
    return text;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new SettingsInspectionError(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const texts = async (files: string[], json = false) => (await Promise.all(files.map((file) => readText(file, json)))).filter((t): t is string => t !== null);

function ancestorFolders(cwd: string): string[] {
  const folders: string[] = [];
  for (let folder = path.resolve(cwd); ; folder = path.dirname(folder)) {
    folders.push(folder);
    if (path.dirname(folder) === folder) return folders;
  }
}

/**
 * Plans the agent's own auto-compact limit for a tile Feynest starts, after
 * reading where the person could have set one (shared/auto-compact.ts).
 */
export async function autoCompactLaunch(
  agent: string | undefined,
  limit: number | null,
  cwd: string,
  env: Record<string, string | undefined>,
  args: readonly string[] = [],
): Promise<AutoCompactPlan> {
  if (agent !== "claude" && agent !== "codex") return { applied: false, why: "unsupported" };
  if (limit === null) return { applied: false, why: "off" };
  try {
    const home = os.homedir();
    if (agent === "claude") {
      const configDir = env.CLAUDE_CONFIG_DIR || path.join(home, ".claude");
      const claudeSettings = await texts([
        path.join(configDir, "settings.json"),
        env.CLAUDE_CONFIG_DIR ? path.join(configDir, ".claude.json") : path.join(home, ".claude.json"),
        ...ancestorFolders(cwd).flatMap((folder) => [
          path.join(folder, ".claude", "settings.json"),
          path.join(folder, ".claude", "settings.local.json"),
        ]),
        "/Library/Application Support/ClaudeCode/managed-settings.json",
      ], true);
      return planAutoCompact(agent, limit, { env, args, claudeSettings });
    }
    const codexHome = env.CODEX_HOME || path.join(home, ".codex");
    const codexConfigs = await texts([
      path.join(codexHome, "config.toml"),
      ...ancestorFolders(cwd).map((folder) => path.join(folder, ".codex", "config.toml")),
    ]);
    return planAutoCompact(agent, limit, { env, args, codexConfigs });
  } catch (error) {
    if (!(error instanceof SettingsInspectionError)) throw error;
    // Leave native settings alone when we cannot safely inspect them. The
    // caller must show this diagnostic; optional tuning must not block launch.
    return { applied: false, why: "config-unavailable", reason: error.message };
  }
}
