import fs from "fs";
import path from "path";
import { getFeynestDataDir } from "../shared/feynest-instance";
import { workdeskFolders } from "./file-tiles";

const isDev = !!process.env.VITE_DEV_SERVER_URL;
export const FEYNEST_DIR = getFeynestDataDir(isDev ? "dev" : "prod");
/**
 * The saved workdesks. Nothing is saved until the window has opened what was
 * there: a window that couldn't (a bug, a file from a newer Feynest) shows an
 * empty workdesk, and saving that would lose every other one.
 */
export class StatePersistence {
  private folders: string[] | null = null;
  private ids: string[] | null = null;
  private terminals: Set<string> | null = null;
  private held = true;
  private readonly file: string;

  constructor(private readonly dir: string = FEYNEST_DIR) {
    this.file = path.join(dir, "state.json");
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  /** For the window to open: holds saving until it says it has. Throws when it can't be read. */
  open(): unknown | null {
    this.held = true;
    if (!fs.existsSync(this.file)) return null;
    return JSON.parse(fs.readFileSync(this.file, "utf-8"));
  }

  /** The window has opened it. */
  opened(): void {
    this.held = false;
  }

  /** What's open replaces what's saved, which is kept beside it. */
  replace(): void {
    if (!this.held) return;
    if (fs.existsSync(this.file)) fs.copyFileSync(this.file, path.join(this.dir, `state.kept-${new Date().toISOString().replace(/[:.]/g, "-")}.json`));
    this.held = false;
  }

  load(): unknown | null {
    try {
      if (!fs.existsSync(this.file)) return null;
      const data = fs.readFileSync(this.file, "utf-8");
      return JSON.parse(data);
    } catch (err) {
      console.error("[StatePersistence] failed to load state:", err);
      return null;
    }
  }

  save(state: unknown) {
    if (this.held) throw new Error("The saved workdesks haven't been opened, so nothing is saved over them.");
    const serialized =
      typeof state === "string" ? state : JSON.stringify(state, null, 2);
    // From folders to none at all: it may be meant, so it's saved, but what was there is kept.
    if (this.workdeskFolders().length > 0 && workdeskFolders(JSON.parse(serialized)).length === 0) {
      fs.copyFileSync(this.file, path.join(this.dir, "state.before-empty.json"));
    }
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, serialized, "utf-8");
    fs.renameSync(tmp, this.file);
    this.folders = null;
    this.ids = null;
    this.terminals = null;
  }

  /** Every workdesk's folders as last saved, read again after each save. */
  workdeskFolders(): string[] {
    if (!this.folders) this.folders = workdeskFolders(this.load());
    return this.folders;
  }

  /** Every workdesk's id as last saved, read again after each save. */
  workdeskIds(): string[] {
    if (!this.ids) {
      const canvases = (this.load() as { workspace?: { canvases?: unknown } } | null)?.workspace?.canvases;
      this.ids = Array.isArray(canvases) ? canvases.flatMap((c) => (c && typeof c.id === "string" ? [c.id] : [])) : [];
    }
    return this.ids;
  }

  /** Every terminal id present on any saved workdesk (active or background). */
  knownTerminalIds(): Set<string> {
    if (!this.terminals) this.terminals = knownTerminalIdsInState(this.load());
    return this.terminals;
  }
}

/** Collects every terminal id from all canvases (active + background) and stashed lists in a saved state. */
export function knownTerminalIdsInState(raw: unknown): Set<string> {
  const out = new Set<string>();
  const collectProjects = (projects: unknown) => {
    if (!Array.isArray(projects)) return;
    for (const p of projects) {
      const worktrees = (p as { worktrees?: unknown } | null)?.worktrees;
      if (!Array.isArray(worktrees)) continue;
      for (const w of worktrees) {
        const terms = (w as { terminals?: unknown } | null)?.terminals;
        if (!Array.isArray(terms)) continue;
        for (const t of terms) {
          const id = (t as { id?: unknown } | null)?.id;
          if (typeof id === "string" && id) out.add(id);
        }
      }
    }
  };
  const collectScene = (scene: unknown) => {
    if (!scene || typeof scene !== "object") return;
    const s = scene as { projects?: unknown; stashedTerminals?: unknown };
    collectProjects(s.projects);
    if (Array.isArray(s.stashedTerminals)) {
      for (const item of s.stashedTerminals) {
        const id = (item as { id?: unknown; terminal?: { id?: unknown } } | null)?.id ??
          (item as { terminal?: { id?: unknown } } | null)?.terminal?.id;
        if (typeof id === "string" && id) out.add(id);
      }
    }
  };
  if (!raw || typeof raw !== "object") return out;
  const root = raw as { projects?: unknown; workspace?: { canvases?: unknown } };
  collectProjects(root.projects);
  const canvases = root.workspace?.canvases;
  if (Array.isArray(canvases)) {
    for (const c of canvases) {
      collectScene((c as { scene?: unknown } | null)?.scene);
    }
  }
  return out;
}
