import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { MAP_SCHEMA, mapBody, mapPrompt, type FolderMapResult, type PathKind } from "../shared/architecture-map";
import type { CuratorChoice } from "../shared/curator";
import { hideSecrets } from "../shared/secret-scan";
import type { MemoryNightlyTidyService } from "./memory-nightly-tidy";
import { AGENT_LABELS, lastJsonObject, readonlyArgs, readonlyQueue, runReadonlyAgent, type ReadonlyRunResult, type ReadonlyRunSpec } from "./readonly-agent-run";

const run = promisify(execFile);
const TIMEOUT_MS = 300_000;
const SKIP = new Set(["node_modules", "dist", "build", "out", "target", "vendor"]);

/** What's at a path, as long as it's inside the folder, links included. */
export function pathKindIn(folder: string): PathKind {
  const root = fs.realpathSync(folder);
  return (relative) => {
    try {
      const real = fs.realpathSync(path.join(root, relative));
      if (!real.startsWith(root + path.sep)) return null;
      const stat = fs.statSync(real);
      return stat.isDirectory() ? "folder" : stat.isFile() ? "file" : null;
    } catch {
      return null;
    }
  };
}

/** The folder's own top folders: the committed ones, or without git the ones that aren't hidden or built. Empty when it can't be read. */
export function topFoldersOf(folder: string): string[] {
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: folder, encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (fs.realpathSync(top) === fs.realpathSync(folder)) {
      const names = execFileSync("git", ["ls-tree", "-d", "-z", "--name-only", "HEAD"], { cwd: folder, encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }).split("\0");
      return names.filter((n) => n && !n.startsWith(".") && fs.existsSync(path.join(folder, n))).sort();
    }
  } catch {
    /* not a repository, or nothing committed yet */
  }
  try {
    return fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name)).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

async function topFoldersOfAsync(folder: string): Promise<string[]> {
  try {
    const { stdout: topOut } = await run("git", ["rev-parse", "--show-toplevel"], { cwd: folder, encoding: "utf8", timeout: 5_000 });
    const top = topOut.trim();
    if (fs.realpathSync(top) === fs.realpathSync(folder)) {
      const { stdout: namesOut } = await run("git", ["ls-tree", "-d", "-z", "--name-only", "HEAD"], { cwd: folder, encoding: "utf8", timeout: 5_000 });
      return namesOut.split("\0").filter((n) => n && !n.startsWith(".") && fs.existsSync(path.join(folder, n))).sort();
    }
  } catch {
    /* not a repository, or nothing committed yet */
  }
  try {
    return (await fs.promises.readdir(folder, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name)).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

/** Names two levels down, folders with how many files they hold. */
async function listingOf(folder: string): Promise<string[]> {
  let files: string[];
  try {
    const { stdout } = await run("git", ["ls-files", "-z"], { cwd: folder, timeout: 20_000, maxBuffer: 64 * 1024 * 1024 });
    files = stdout.split("\0").filter(Boolean);
  } catch {
    files = [];
  }
  if (files.length === 0) {
    const names = (at: string) => { try { return fs.readdirSync(path.join(folder, at), { withFileTypes: true }); } catch { return []; } };
    files = names("").flatMap((e) => (SKIP.has(e.name) || e.name.startsWith(".") ? [] : e.isDirectory() ? names(e.name).map((c) => `${e.name}/${c.name}${c.isDirectory() ? "/" : ""}`) : [e.name]));
  }
  const count = new Map<string, number>();
  for (const file of files) {
    const parts = file.split("/");
    const name = parts.length <= 2 ? file : `${parts[0]}/${parts[1]}/`;
    count.set(name, (count.get(name) ?? 0) + 1);
  }
  // Folders first: they're what a map is made of, and a long list is cut from the end.
  return [...count].map(([name, n]) => (name.endsWith("/") && n > 1 ? `${name} (${n} files)` : name)).sort((a, b) => Number(b.includes("/ (")) - Number(a.includes("/ (")) || a.localeCompare(b));
}

export interface ArchitectureMapDeps {
  choice: () => CuratorChoice;
  tidy: Pick<MemoryNightlyTidyService, "putMap">;
  /** The curator's local model, when that's what the person chose. */
  local?: () => Promise<((request: { prompt: string; schema: string }) => Promise<unknown>) | null>;
  runCli?: (spec: ReadonlyRunSpec) => Promise<ReadonlyRunResult>;
}

/** Makes a folder's map with the curator's runner, when the person asks for one. */
export class ArchitectureMaps {
  private readonly running = new Map<string, Promise<FolderMapResult>>();
  private readonly controllers = new Map<string, AbortController>();

  constructor(private readonly deps: ArchitectureMapDeps) {}

  stop(): void {
    for (const c of this.controllers.values()) c.abort();
    this.controllers.clear();
  }

  make(place: { workdeskId: string; folder: string }): Promise<FolderMapResult> {
    const already = this.running.get(place.folder);
    if (already) return already;
    const controller = new AbortController();
    this.controllers.set(place.folder, controller);
    const made = this.write(place, controller.signal)
      .catch((error: unknown): FolderMapResult => ({ ok: false, reason: "failed", error: error instanceof Error ? error.message : String(error) }))
      .finally(() => {
        if (this.controllers.get(place.folder) === controller) this.controllers.delete(place.folder);
        this.running.delete(place.folder);
      });
    this.running.set(place.folder, made);
    return made;
  }

  private async write(place: { workdeskId: string; folder: string }, signal: AbortSignal): Promise<FolderMapResult> {
    const choice = this.deps.choice();
    if (choice.runner === "none") return { ok: false, reason: "no_curator" };
    if (choice.runner === "agent" && !readonlyArgs(choice.cli, "")) return { ok: false, reason: "not_read_only", error: AGENT_LABELS[choice.cli] ?? choice.cli };
    const { folder } = place;
    const prompt = mapPrompt(await listingOf(folder), choice.runner === "agent");
    let answer: Record<string, unknown> | null;
    if (choice.runner === "agent") {
      const { stdout } = await readonlyQueue.run((s) => (this.deps.runCli ?? runReadonlyAgent)({ cli: choice.cli, prompt, cwd: folder, timeoutMs: TIMEOUT_MS, signal: s }), signal);
      answer = lastJsonObject(stdout);
    } else {
      const ask = await this.deps.local?.();
      if (!ask) throw new Error("The local model isn't ready.");
      const said = await ask({ prompt, schema: MAP_SCHEMA });
      answer = said && typeof said === "object" && !Array.isArray(said) ? (said as Record<string, unknown>) : null;
    }
    const body = mapBody(answer, await topFoldersOfAsync(folder), pathKindIn(folder));
    if (!body) throw new Error("The answer had no map in it.");
    return this.deps.tidy.putMap(place, { body: hideSecrets("", body), learnedBy: `curator:${choice.runner === "agent" ? choice.cli : "local"}` });
  }
}
