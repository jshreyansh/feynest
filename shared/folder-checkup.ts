/**
 * What a folder is missing for agents to work well in it, and the exact change
 * that would fix each. Main reads the folder (electron/folder-checkup.ts);
 * this decides. Nothing is ever made up: a command is offered only when the
 * project's own files name it.
 */

import { inferScriptKind, type EffectiveFolderConfig, type FolderScript } from "./folder-config";
import type { InstructionFileName, ProjectInstructionFile } from "./project-instructions";

export type FolderCheckId = "instructions" | "instructions-copy" | "instructions-commit" | "test" | "build" | "env";

/** A file as it will read, and as it reads now (null when there's none). */
export interface InstructionFileChange {
  name: InstructionFileName;
  before: string | null;
  after: string;
}

export type FolderFix =
  | { kind: "instructions"; files: InstructionFileChange[] }
  | { kind: "scripts"; scripts: FolderScript[] }
  | { kind: "copy"; files: string[] };

export interface FolderCheck {
  id: FolderCheckId;
  /** The files it's about. */
  files?: string[];
  fix?: FolderFix;
  /** Stands for exactly this fix: applying needs it, and refuses once the fix would be another. */
  token?: string;
}

export type FolderFixResult =
  | { ok: true; fix: FolderFix; config: EffectiveFolderConfig; checks: FolderCheck[] }
  /** `changed`: the folder isn't as it was shown; `checks` are as they are now. */
  | { ok: false; changed: true; checks: FolderCheck[] }
  | { ok: false; changed?: false; error: string };

export interface FolderFacts {
  config: EffectiveFolderConfig;
  /** AGENTS.md and CLAUDE.md as they are; null for a folder that isn't to have them (home). */
  instructions: readonly ProjectInstructionFile[] | null;
  /** What setting up would write. Asked for only when AGENTS.md is missing. */
  instructionChanges: readonly InstructionFileChange[];
  /** Files at its top that a new worktree wouldn't have: git doesn't carry them and the copy list doesn't name them. */
  leftBehind: readonly string[];
}

function isKind(script: FolderScript, kind: "test" | "build"): boolean {
  return script.kind === kind || (script.kind === "custom" && inferScriptKind(script.name, script.command) === kind);
}

export function folderChecks({ config, instructions, instructionChanges, leftBehind }: FolderFacts): FolderCheck[] {
  const checks: FolderCheck[] = [];
  const missing = instructions?.find((f) => f.name === "AGENTS.md" && !f.exists);
  if (missing) {
    checks.push({
      id: "instructions",
      files: [missing.name],
      ...(instructionChanges.length > 0 ? { fix: { kind: "instructions", files: [...instructionChanges] } } : {}),
    });
  }
  const behind = (instructions ?? []).filter((f) => f.exists && leftBehind.includes(f.name));
  const ignored = behind.filter((f) => f.git === "ignored").map((f) => f.name);
  if (ignored.length > 0) checks.push({ id: "instructions-copy", files: ignored, fix: { kind: "copy", files: ignored } });
  // Not ignored, only not in git yet: committing it is the person's to do.
  const uncommitted = behind.filter((f) => f.git === "untracked").map((f) => f.name);
  if (uncommitted.length > 0) checks.push({ id: "instructions-commit", files: uncommitted });

  for (const kind of ["test", "build"] as const) {
    if (config.scripts.some((s) => isKind(s, kind))) continue;
    const scripts = config.detected.detectedScripts.filter((s) => isKind(s, kind));
    checks.push({ id: kind, ...(scripts.length > 0 ? { fix: { kind: "scripts", scripts } } : {}) });
  }

  const env = leftBehind.filter((name) => name.startsWith(".env"));
  if (env.length > 0) checks.push({ id: "env", files: env, fix: { kind: "copy", files: env } });
  return checks;
}

/** `current` with `added` at the end, each as the person's own, and none of them twice. */
export function addScripts(current: readonly FolderScript[], added: readonly FolderScript[]): FolderScript[] {
  const out = [...current];
  for (const script of added) {
    if (out.some((s) => s.command === script.command && s.name === script.name)) continue;
    let id = script.id;
    for (let n = 2; out.some((s) => s.id === id); n += 1) id = `${script.id}-${n}`;
    out.push({ ...script, id, source: "local" });
  }
  return out;
}
