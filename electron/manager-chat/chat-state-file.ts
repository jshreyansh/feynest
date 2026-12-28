import fs from "node:fs";
import path from "node:path";

const pendingFlushes = new Set<() => void>();
const asyncFlushes = new Set<() => Promise<void>>();
export async function flushChatStateFiles(): Promise<void> {
  await Promise.all([...asyncFlushes].map(flush => flush()));
}
/** Last safeguard on Electron quit and normal Node exit. */
export function flushChatStateFilesSync(): void {
  for (const flush of pendingFlushes) flush();
}
process.once("exit", flushChatStateFilesSync);

/** Coalesced atomic persistence; failures stay dirty for the quit safeguard. */
export function chatStateFile<T>(options: {
  file: string;
  what: string;
  log: (line: string) => void;
  /** The saved entry checked, or null when it isn't one. */
  parse: (value: unknown) => T | null;
  /** Nothing in it would be missed: first to go when there are too many chats. */
  spare: (state: T) => boolean;
  max?: number;
}) {
  const max = options.max ?? 500;
  const chats = new Map<string, T>();
  try {
    if (fs.existsSync(options.file)) {
      const saved = JSON.parse(fs.readFileSync(options.file, "utf8"));
      if (saved?.version !== 1 || !saved.chats || typeof saved.chats !== "object") throw new Error("not a format this version reads");
      for (const [id, value] of Object.entries(saved.chats)) {
        const state = options.parse(value);
        if (state) chats.set(id, state);
      }
    }
  } catch (error) {
    options.log(`[${options.what}] couldn't be read: ${String(error)}`);
    // Kept beside the new one: it may hold messages nobody has read.
    try {
      fs.copyFileSync(options.file, `${options.file}.unreadable`);
    } catch {
      // Gone, or not ours to read.
    }
  }
  let revision = 0;
  let savedRevision = 0;
  let scheduled: NodeJS.Timeout | null = null;
  let writing: Promise<void> | null = null;
  const serialize = () => JSON.stringify({ version: 1, chats: Object.fromEntries(chats) });
  const flushSync = () => {
    if (scheduled) clearTimeout(scheduled);
    scheduled = null;
    if (revision === savedRevision && !writing) return;
    fs.mkdirSync(path.dirname(options.file), { recursive: true });
    const temp = `${options.file}.${process.pid}.quit.tmp`;
    const fd = fs.openSync(temp, "w", 0o600);
    try { fs.writeFileSync(fd, serialize()); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temp, options.file);
    savedRevision = revision;
    if (!writing) { pendingFlushes.delete(flushSync); asyncFlushes.delete(flush); }
  };
  const flush = async (): Promise<void> => {
    if (scheduled) clearTimeout(scheduled);
    scheduled = null;
    if (writing) return writing.then(() => revision !== savedRevision ? flush() : undefined);
    if (revision === savedRevision) return Promise.resolve();
    const version = revision;
    const data = serialize();
    const temp = `${options.file}.${process.pid}.${version}.tmp`;
    writing = (async () => {
      await fs.promises.mkdir(path.dirname(options.file), { recursive: true });
      const file = await fs.promises.open(temp, "w", 0o600);
      try { await file.writeFile(data); await file.sync(); }
      finally { await file.close(); }
      // A synchronous quit flush may have overtaken this write.
      if (savedRevision < version) {
        await fs.promises.rename(temp, options.file);
        if (savedRevision > version) { savedRevision = 0; flushSync(); }
        else savedRevision = version;
      } else await fs.promises.unlink(temp);
      if (savedRevision === revision) { pendingFlushes.delete(flushSync); asyncFlushes.delete(flush); }
    })().finally(() => { writing = null; });
    return writing;
  };
  const save = () => {
    revision++;
    pendingFlushes.add(flushSync);
    asyncFlushes.add(flush);
    if (scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      void flush().catch(error => options.log(`[${options.what}] couldn't be saved: ${String(error)}`));
    }, 25);
  };
  return {
    flush,
    flushSync,
    get: (id: string): T | null => chats.get(id) ?? null,
    set: (id: string, state: T): void => {
      const was = chats.get(id);
      chats.delete(id);
      chats.set(id, state);
      for (const [other, held] of chats) {
        if (chats.size <= max) break;
        if (other !== id && options.spare(held)) chats.delete(other);
      }
      try {
        save();
      } catch (error) {
        if (was === undefined) chats.delete(id);
        else chats.set(id, was);
        throw error;
      }
    },
    delete: (id: string): void => {
      if (!chats.delete(id)) return;
      try {
        save();
      } catch (error) {
        options.log(`[${options.what}] couldn't be saved: ${String(error)}`);
      }
    },
  };
}
