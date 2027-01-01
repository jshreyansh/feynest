import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { addScripts, folderChecks, type FolderCheck, type FolderFix, type FolderFixResult } from "../shared/folder-checkup";
import { checkProjectInstructions, planProjectInstructions, setUpProjectInstructions } from "./project-instructions";
import type { FolderConfigStore } from "./folder-config-store";
import { expandCopyPattern } from "./worktree-lifecycle";

const run = promisify(execFile);

/**
 * Folder settings' check-up: what the folder is missing for agents, read when
 * the window opens. Checking only reads. A fix is worked out again when it's
 * applied, and goes ahead only if it's still the one the person was shown.
 */

/** Files at the top of a repository that a new worktree of it wouldn't have. */
async function leftBehind(folder: string, envFiles: readonly string[], patterns: readonly string[]): Promise<string[]> {
  const root = await run("git", ["rev-parse", "--show-toplevel"], { cwd: folder, timeout: 10_000 }).then(
    ({ stdout }) => fs.realpathSync(stdout.trim()),
    () => null,
  );
  // Worktrees are of the whole repository, so a folder inside one has no list of its own.
  const real = fs.realpathSync(folder);
  if (root !== real) return [];
  const names = [...envFiles, "AGENTS.md", "CLAUDE.md"].filter((name) => fs.lstatSync(path.join(real, name), { throwIfNoEntry: false })?.isFile());
  if (names.length === 0) return [];
  const { stdout } = await run("git", ["ls-files", "-z", "--", ...names.map((name) => `:(literal)${name}`)], { cwd: real, timeout: 10_000 });
  const tracked = new Set(stdout.split("\0"));
  const copied = new Set((await Promise.all(patterns.map((pattern) => expandCopyPattern(real, pattern)))).flat());
  return names.filter((name) => !tracked.has(name) && !copied.has(name)).sort();
}

const tokenOf = (fix: FolderFix): string => createHash("sha256").update(JSON.stringify(fix)).digest("hex");

export async function checkFolder(store: FolderConfigStore, folder: string, homeDir = os.homedir()): Promise<FolderCheck[]> {
  const status = await checkProjectInstructions(folder, homeDir);
  const config = await store.getEffectiveConfigAsync(folder);
  const files = status.offered ? status.files : null;
  const checks = folderChecks({
    config,
    instructions: files,
    instructionChanges: files?.some((f) => f.name === "AGENTS.md" && !f.exists) ? await planProjectInstructions(folder) : [],
    leftBehind: await leftBehind(path.resolve(folder), config.detected.detectedCopyFiles, config.copyFiles),
  });
  return checks.map((check) => (check.fix ? { ...check, token: tokenOf(check.fix) } : check));
}

export async function applyFolderFix(store: FolderConfigStore, folder: string, id: string, token: string, homeDir = os.homedir()): Promise<FolderFixResult> {
  try {
    const checks = await checkFolder(store, folder, homeDir);
    const fix = checks.find((check) => check.id === id && check.token === token)?.fix;
    if (!fix) return { ok: false, changed: true, checks };
    if (fix.kind === "instructions") {
      const done = await setUpProjectInstructions(folder, homeDir, fix.files);
      if (!done.ok) return done.changed ? { ok: false, changed: true, checks: await checkFolder(store, folder, homeDir) } : { ok: false, error: done.error };
    } else {
      // Only this is added to what's saved: changes waiting in the window stay there.
      const config = await store.getEffectiveConfigAsync(folder);
      await store.saveLocalSettingsAsync(folder, {
        ...config.localOverride,
        ...(fix.kind === "scripts"
          ? { scripts: addScripts(config.scripts, fix.scripts) }
          : { copyFiles: [...new Set([...config.copyFiles, ...fix.files])] }),
      });
    }
    return { ok: true, fix, config: await store.getEffectiveConfigAsync(folder), checks: await checkFolder(store, folder, homeDir) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
