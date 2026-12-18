import fs from "fs";
import path from "path";
import { FEYNEST_DIR } from "./state-persistence";

const SNAPSHOTS_DIR = path.join(FEYNEST_DIR, "snapshots");

export interface SnapshotHistoryEntryMeta {
  id: string;
  savedAt: number;
  terminalCount: number;
  projectCount: number;
  label?: string;
}

interface AppendArgs {
  savedAt: number;
  terminalCount: number;
  projectCount: number;
  label?: string;
  body: unknown;
}

const MAX_RETAINED = 20;

const ENTRY_FILENAME_PATTERN = /^entry-(\d+)\.json$/;
const INDEX_FILENAME = "index.json";

function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function entryPath(dir: string, id: string): string {
  return path.join(dir, `entry-${id}.json`);
}

function isValidMeta(parsed: unknown): parsed is SnapshotHistoryEntryMeta {
  if (!parsed || typeof parsed !== "object") return false;
  const p = parsed as Partial<SnapshotHistoryEntryMeta>;
  return (
    typeof p.id === "string" &&
    /^[0-9]+$/.test(p.id) &&
    typeof p.savedAt === "number" &&
    typeof p.terminalCount === "number" &&
    typeof p.projectCount === "number"
  );
}

function safeReadEntry(file: string): SnapshotHistoryEntryMeta | null {
  try {
    const raw = fs.readFileSync(file, "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidMeta(parsed)) return null;
    return {
      id: parsed.id,
      savedAt: parsed.savedAt,
      terminalCount: parsed.terminalCount,
      projectCount: parsed.projectCount,
      label: typeof parsed.label === "string" ? parsed.label : undefined,
    };
  } catch (err) {
    console.warn(
      `[snapshotHistory] failed to read entry ${path.basename(file)}:`,
      err,
    );
    return null;
  }
}

function listEntryFiles(dir: string): { id: string; file: string }[] {
  ensureDir(dir);
  return fs
    .readdirSync(dir)
    .flatMap((name) => {
      const match = name.match(ENTRY_FILENAME_PATTERN);
      if (!match) return [];
      return [{ id: match[1], file: path.join(dir, name) }];
    })
    .sort((a, b) => Number(b.id) - Number(a.id));
}

function readIndex(dir: string): SnapshotHistoryEntryMeta[] | null {
  const indexFile = path.join(dir, INDEX_FILENAME);
  if (!fs.existsSync(indexFile)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(indexFile, "utf-8")) as unknown;
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(isValidMeta).map((m) => ({
      id: m.id,
      savedAt: m.savedAt,
      terminalCount: m.terminalCount,
      projectCount: m.projectCount,
      label: typeof m.label === "string" ? m.label : undefined,
    }));
    if (valid.length !== parsed.length) return null;
    return valid;
  } catch {
    return null;
  }
}

function writeIndex(dir: string, entries: readonly SnapshotHistoryEntryMeta[]): void {
  const indexFile = path.join(dir, INDEX_FILENAME);
  const tmp = `${indexFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(entries), "utf-8");
  fs.renameSync(tmp, indexFile);
}

export class SnapshotHistory {
  private readonly dir: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(dir: string = SNAPSHOTS_DIR) {
    this.dir = dir;
  }

  /**
   * Reads snapshot metadata from the compact `index.json` instead of parsing
   * up to 20 full multi-MB snapshot JSON files synchronously. Rebuilds the
   * index automatically if missing or out of sync with `entry-*.json`.
   */
  list(): SnapshotHistoryEntryMeta[] {
    const files = listEntryFiles(this.dir);
    const indexed = readIndex(this.dir);
    if (
      indexed &&
      indexed.length === files.length &&
      indexed.every((meta, i) => meta.id === files[i].id)
    ) {
      return indexed;
    }
    const rebuilt = files.flatMap(({ file }) => {
      const meta = safeReadEntry(file);
      return meta ? [meta] : [];
    });
    try {
      writeIndex(this.dir, rebuilt);
    } catch {
      // Non-fatal; list still returns accurate metadata.
    }
    return rebuilt;
  }

  read(id: string): unknown | null {
    if (!/^[0-9]+$/.test(id)) return null;
    const file = entryPath(this.dir, id);
    if (!fs.existsSync(file)) return null;
    try {
      const raw = fs.readFileSync(file, "utf-8");
      const parsed = JSON.parse(raw) as { body?: unknown };
      return parsed.body ?? null;
    } catch (err) {
      console.error(`[snapshotHistory] failed to read body for ${id}:`, err);
      return null;
    }
  }

  append(args: AppendArgs): SnapshotHistoryEntryMeta {
    if (
      typeof args.savedAt !== "number" ||
      !Number.isFinite(args.savedAt) ||
      args.savedAt <= 0
    ) {
      throw new Error("snapshot-history: invalid savedAt");
    }
    ensureDir(this.dir);
    const id = String(args.savedAt);
    const meta: SnapshotHistoryEntryMeta = {
      id,
      savedAt: args.savedAt,
      terminalCount: args.terminalCount,
      projectCount: args.projectCount,
      label: args.label,
    };
    const entry = { ...meta, body: args.body };

    const file = entryPath(this.dir, id);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entry), "utf-8");
    fs.renameSync(tmp, file);

    this.pruneAndUpdateIndex(meta);
    return meta;
  }

  /** Async atomic append used by Electron's IPC handler to avoid blocking main. */
  async appendAsync(args: AppendArgs): Promise<SnapshotHistoryEntryMeta> {
    if (
      typeof args.savedAt !== "number" ||
      !Number.isFinite(args.savedAt) ||
      args.savedAt <= 0
    ) {
      throw new Error("snapshot-history: invalid savedAt");
    }
    const id = String(args.savedAt);
    const meta: SnapshotHistoryEntryMeta = {
      id,
      savedAt: args.savedAt,
      terminalCount: args.terminalCount,
      projectCount: args.projectCount,
      label: args.label,
    };
    const payload = JSON.stringify({ ...meta, body: args.body });

    const run = this.writeQueue.then(async () => {
      await fs.promises.mkdir(this.dir, { recursive: true });
      const file = entryPath(this.dir, id);
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.promises.writeFile(tmp, payload, "utf-8");
      await fs.promises.rename(tmp, file);
      this.pruneAndUpdateIndex(meta);
    });
    this.writeQueue = run.catch(() => {});
    await run;
    return meta;
  }

  private pruneAndUpdateIndex(added: SnapshotHistoryEntryMeta) {
    const files = listEntryFiles(this.dir);
    for (const stale of files.slice(MAX_RETAINED)) {
      try {
        fs.unlinkSync(stale.file);
      } catch (err) {
        console.warn(
          `[snapshotHistory] failed to prune ${path.basename(stale.file)}:`,
          err,
        );
      }
    }
    const keptIds = new Set(files.slice(0, MAX_RETAINED).map((f) => f.id));
    const prev = readIndex(this.dir) ?? [];
    const next = [added, ...prev.filter((m) => m.id !== added.id && keptIds.has(m.id))]
      .sort((a, b) => Number(b.id) - Number(a.id));
    try {
      if (next.length === keptIds.size) {
        writeIndex(this.dir, next);
      } else {
        const rebuilt = files.slice(0, MAX_RETAINED).flatMap(({ file }) => {
          const m = safeReadEntry(file);
          return m ? [m] : [];
        });
        writeIndex(this.dir, rebuilt);
      }
    } catch {
      // Non-fatal; list() will rebuild on demand.
    }
  }
}
