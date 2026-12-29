import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  antigravityTrusts,
  antigravityWithTrust,
  claudeTrusts,
  codexTrustLevel,
  codexWithTrust,
  normalizeTrustPath,
  parseTrustJsonObject,
  readTrustFileNoFollow,
  writeTrustFileAtomic,
  type AntigravitySettings,
  type TrustAgent,
} from "./agent-folder-trust";

/**
 * Scoped main-process helpers for first-run onboarding:
 *  - Creating/reusing ~/Feynest Starter (non-destructive if user edited files)
 *  - Classifying a chosen folder (starter | code | general) for starter prompts
 *  - Pre-trusting a chosen folder for Claude / Codex when explicitly opted in
 */

export type OnboardingFolderKind = "starter" | "code" | "general";

export interface StarterFolderResult {
  path: string;
  name: string;
  created: boolean;
}

export interface OnboardingFolderInspection {
  kind: OnboardingFolderKind;
  hasGit: boolean;
  hasPackageJson: boolean;
  fileCount: number;
}

export interface OnboardingTrustResult {
  agent: TrustAgent;
  status: "trusted" | "already" | "left_alone" | "failed";
  detail?: string;
}

const STARTER_DIR_NAME = "Feynest Starter";

const STARTER_FILES: ReadonlyArray<{ name: string; content: string }> = [
  {
    name: "README.md",
    content: `# Feynest Starter

Welcome to your first Feynest workdesk. This lightweight folder gives your Manager real files to read, organize, and build from right away — no Git setup required.

## What's inside
- \`product-brief.md\` — a sample project brief ready to summarize, critique, or turn into tasks
- \`notes.md\` — rough ideas you can turn into a structured plan or visual artifact
- \`demo.ts\` — a tiny TypeScript helper if you want to try a quick code review or test

Try picking one of the starter prompts in your Manager chat, or ask anything in your own words.
`,
  },
  {
    name: "product-brief.md",
    content: `# Launch Brief — Quiet Workspace Companion

## Goal
Ship a focused desktop workspace where people can coordinate multiple AI assistants on a spatial canvas without losing track of tasks, notes, or outputs.

## Key Questions
1. What are the top 3 onboarding friction points for a first-time user?
2. Which two starter tasks should we prioritize for week one?
3. How do we explain spatial tile wiring clearly in under 10 seconds?

## Constraints
- Keep the interface calm and monochrome.
- Everything should work locally with the user's own files and tools.
`,
  },
  {
    name: "notes.md",
    content: `# Scratchpad Notes

- Organize the week-one milestones from \`product-brief.md\` into clear, checkable tasks.
- Draft a crisp one-page visual roadmap artifact we can share for feedback.
- Later: bring in a second folder on the same canvas so research and implementation stay side by side.
`,
  },
  {
    name: "demo.ts",
    content: `export interface StarterItem {
  id: string;
  title: string;
  done: boolean;
}

export function summarizeProgress(items: readonly StarterItem[]): string {
  const completed = items.filter((item) => item.done).length;
  return \`\${completed} of \${items.length} completed\`;
}
`,
  },
];

export function getStarterFolderPath(homeDir = os.homedir()): string {
  return path.join(homeDir, STARTER_DIR_NAME);
}

/**
 * Creates ~/Feynest Starter with practical sample files if missing.
 * Existing user-modified files are never overwritten.
 */
export function ensureStarterFolder(homeDir = os.homedir()): StarterFolderResult {
  const target = getStarterFolderPath(homeDir);
  const existed = fs.existsSync(target);
  fs.mkdirSync(target, { recursive: true });
  for (const file of STARTER_FILES) {
    const filePath = path.join(target, file.name);
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, file.content, "utf8");
    }
  }
  return {
    path: target,
    name: STARTER_DIR_NAME,
    created: !existed,
  };
}

const CODE_MARKER_FILES = [
  "package.json",
  "tsconfig.json",
  "pyproject.toml",
  "requirements.txt",
  "Cargo.toml",
  "go.mod",
  "Makefile",
  "pom.xml",
  "build.gradle",
  "Gemfile",
  "composer.json",
] as const;

export function inspectOnboardingFolder(
  dirPath: string,
  homeDir = os.homedir(),
): OnboardingFolderInspection {
  const resolved = path.resolve(dirPath);
  const starterResolved = path.resolve(getStarterFolderPath(homeDir));
  const hasGit = fs.existsSync(path.join(resolved, ".git"));
  const hasPackageJson = fs.existsSync(path.join(resolved, "package.json"));

  let fileCount = 0;
  try {
    fileCount = fs
      .readdirSync(resolved)
      .filter((name) => !name.startsWith(".")).length;
  } catch {
    fileCount = 0;
  }

  if (resolved === starterResolved) {
    return { kind: "starter", hasGit, hasPackageJson, fileCount };
  }

  const hasCodeMarker =
    hasGit ||
    CODE_MARKER_FILES.some((marker) => fs.existsSync(path.join(resolved, marker)));

  return {
    kind: hasCodeMarker ? "code" : "general",
    hasGit,
    hasPackageJson,
    fileCount,
  };
}

function writeAtomic(file: string, content: string): void {
  writeTrustFileAtomic(file, content, { createDirs: true, defaultMode: 0o600 });
}

function readOptionalTrustFileNoFollow(file: string): string | null {
  try {
    return readTrustFileNoFollow(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw err;
  }
}

function isValidAbsolutePath(p: unknown): p is string {
  return typeof p === "string" && p.length > 0 && !p.includes("\0") && path.isAbsolute(p);
}

/**
 * Explicitly pre-trusts a user-chosen onboarding folder for Claude, Codex,
 * and/or Antigravity ONLY after the user confirmed the Step 2 consent toggle.
 * Never overrides an explicit `false`, existing non-trusted decision, or
 * malformed user configuration.
 */
export function trustOnboardingFolder(input: {
  folder: string;
  agents: readonly TrustAgent[];
  home?: string;
}): OnboardingTrustResult[] {
  const home = input.home ?? os.homedir();
  if (!isValidAbsolutePath(input.folder) || !isValidAbsolutePath(home)) {
    return input.agents.map((agent) => ({
      agent,
      status: "failed",
      detail: "Folder and home paths must be absolute paths without NUL bytes",
    }));
  }
  const folder = normalizeTrustPath(input.folder);
  const results: OnboardingTrustResult[] = [];

  for (const agent of input.agents) {
    try {
      if (agent === "claude") {
        const file = path.join(home, ".claude.json");
        const raw = readOptionalTrustFileNoFollow(file);
        const config: { projects?: Record<string, Record<string, unknown>> } & Record<string, unknown> =
          raw !== null ? (parseTrustJsonObject(raw, file) as { projects?: Record<string, Record<string, unknown>> } & Record<string, unknown>) : {};
        if (claudeTrusts(config, folder)) {
          results.push({ agent, status: "already" });
          continue;
        }
        const existing = config.projects?.[folder];
        if (existing && existing.hasTrustDialogAccepted === false) {
          results.push({ agent, status: "left_alone" });
          continue;
        }
        const next = {
          ...config,
          projects: {
            ...config.projects,
            [folder]: {
              allowedTools: [],
              mcpContextUris: [],
              mcpServers: {},
              ...existing,
              hasTrustDialogAccepted: true,
            },
          },
        };
        writeAtomic(file, JSON.stringify(next, null, 2));
        results.push({ agent, status: "trusted" });
        continue;
      }

      if (agent === "antigravity") {
        const file = path.join(home, ".gemini", "antigravity-cli", "settings.json");
        const raw = readOptionalTrustFileNoFollow(file);
        const config: AntigravitySettings =
          raw !== null ? (parseTrustJsonObject(raw, file) as AntigravitySettings) : {};
        if (antigravityTrusts(config, folder)) {
          results.push({ agent, status: "already" });
          continue;
        }
        const next = antigravityWithTrust(config, folder);
        if (!next) {
          results.push({ agent, status: "left_alone" });
          continue;
        }
        writeAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
        results.push({ agent, status: "trusted" });
        continue;
      }

      const file = path.join(home, ".codex", "config.toml");
      const toml = readOptionalTrustFileNoFollow(file) ?? "";
      const current = codexTrustLevel(toml, folder);
      if (current === "trusted") {
        results.push({ agent, status: "already" });
        continue;
      }
      if (current !== undefined) {
        results.push({ agent, status: "left_alone" });
        continue;
      }
      const next = codexWithTrust(toml, folder);
      if (next === null) {
        results.push({ agent, status: "left_alone" });
        continue;
      }
      writeAtomic(file, next);
      results.push({ agent, status: "trusted" });
    } catch (error) {
      results.push({
        agent,
        status: "failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return results;
}
