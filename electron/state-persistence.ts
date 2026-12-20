import fs from "fs";
import path from "path";
import { getFeynestDataDir } from "../shared/feynest-instance";
import { workdeskFolders } from "./file-tiles";
import { workdeskPlaces, type FolderPlace } from "./artifacts";

const isDev = !!process.env.VITE_DEV_SERVER_URL;
export const FEYNEST_DIR = getFeynestDataDir(isDev ? "dev" : "prod");

function extractWorkdeskIds(raw: unknown): string[] {
  const canvases = (raw as { workspace?: { canvases?: unknown } } | null)?.workspace?.canvases;
  return Array.isArray(canvases)
    ? canvases.flatMap((c) => (c && typeof c.id === "string" ? [c.id] : []))
    : [];
}

/**
 * The saved workdesks. Nothing is saved until the window has opened what was
 * there: a window that couldn't (a bug, a file from a newer Feynest) shows an
 * empty workdesk, and saving that would lose every other one.
 */
export class StatePersistence {
  private folders: string[] | null = null;
  private ids: string[] | null = null;
  private terminals: Set<string> | null = null;
  private places: Map<string, FolderPlace[]> | null = null;
  private placesSignature = "";
  /** Called when a save changes any workdesk's folders or worktrees (artifacts rewatch on it). */
  onPlacesChanged: (() => void) | null = null;
  private held = true;
  private readonly file: string;
  private writeQueue: Promise<void> = Promise.resolve();
  private pendingWrites = 0;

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
    const parsed = JSON.parse(fs.readFileSync(this.file, "utf-8"));
    this.updateIndexes(parsed);
    return parsed;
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
      const parsed = JSON.parse(data);
      // Do not overwrite fresher in-memory indexes with older disk contents
      // while an async save is still flushing to disk.
      if (this.pendingWrites === 0) {
        this.updateIndexes(parsed);
      }
      return parsed;
    } catch (err) {
      console.error("[StatePersistence] failed to load state:", err);
      return null;
    }
  }

  private updateIndexes(parsed: unknown): void {
    this.folders = workdeskFolders(parsed);
    this.ids = extractWorkdeskIds(parsed);
    this.terminals = knownTerminalIdsInState(parsed);
    this.places = workdeskPlaces(parsed);
    const signature = JSON.stringify([...this.places]);
    if (signature !== this.placesSignature) {
      this.placesSignature = signature;
      this.onPlacesChanged?.();
    }
  }

  private prepareSave(state: unknown): { serialized: string; parsed: unknown; backupBeforeEmpty: boolean } {
    if (this.held) throw new Error("The saved workdesks haven't been opened, so nothing is saved over them.");
    const serialized = typeof state === "string" ? state : JSON.stringify(state);
    const parsed = typeof state === "string" ? JSON.parse(serialized) : state;
    const nextFolders = workdeskFolders(parsed);
    const backupBeforeEmpty = this.workdeskFolders().length > 0 && nextFolders.length === 0;
    return { serialized, parsed, backupBeforeEmpty };
  }

  save(state: unknown) {
    const { serialized, parsed, backupBeforeEmpty } = this.prepareSave(state);
    // From folders to none at all: it may be meant, so it's saved, but what was there is kept.
    if (backupBeforeEmpty && fs.existsSync(this.file)) {
      fs.copyFileSync(this.file, path.join(this.dir, "state.before-empty.json"));
    }
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, serialized, "utf-8");
    fs.renameSync(tmp, this.file);
    this.updateIndexes(parsed);
  }

  /**
   * Serialized, non-blocking atomic write for routine autosaves so writing
   * multi-MB workspace state doesn't stall Electron's main event loop.
   */
  saveAsync(state: unknown): Promise<void> {
    const { serialized, parsed, backupBeforeEmpty } = this.prepareSave(state);
    this.updateIndexes(parsed);
    this.pendingWrites += 1;
    const run = this.writeQueue.then(async () => {
      try {
        if (backupBeforeEmpty) {
          try {
            await fs.promises.copyFile(this.file, path.join(this.dir, "state.before-empty.json"));
          } catch {
            // Source file absent; nothing to preserve.
          }
        }
        const tmp = `${this.file}.${process.pid}.tmp`;
        await fs.promises.writeFile(tmp, serialized, "utf-8");
        await fs.promises.rename(tmp, this.file);
      } catch (err) {
        if (this.pendingWrites <= 1) {
          this.folders = null;
          this.ids = null;
          this.terminals = null;
          this.places = null;
        }
        throw err;
      } finally {
        this.pendingWrites = Math.max(0, this.pendingWrites - 1);
      }
    });
    // Keep the chain alive even if one write fails.
    this.writeQueue = run.catch(() => {});
    return run;
  }

  /** Every workdesk's folders as last saved. */
  workdeskFolders(): string[] {
    if (!this.folders) this.folders = workdeskFolders(this.load());
    return this.folders;
  }

  /** A workdesk's folders and worktrees as last saved, with their names: where its artifacts are. */
  workdeskPlaces(workdeskId: string): FolderPlace[] {
    if (!this.places) this.places = workdeskPlaces(this.load());
    return this.places.get(workdeskId) ?? [];
  }

  /** Every workdesk's id as last saved. */
  workdeskIds(): string[] {
    if (!this.ids) {
      this.ids = extractWorkdeskIds(this.load());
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
  const doc = raw as { workspace?: { canvases?: unknown }; scene?: unknown; projects?: unknown };
  const canvases = doc.workspace?.canvases;
  if (Array.isArray(canvases)) {
    for (const c of canvases) {
      collectScene((c as { scene?: unknown } | null)?.scene);
    }
  }
  collectScene(doc.scene);
  collectProjects(doc.projects);
  return out;
}
