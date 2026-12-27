import fs from "node:fs";
import path from "node:path";

/**
 * One JSON file of per-chat state, written whole and swapped in, so a crash
 * mid-write leaves the last good one. `set` throws when it can't be saved:
 * what is told as saved has to be.
 */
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
  const save = () => {
    fs.mkdirSync(path.dirname(options.file), { recursive: true });
    const temp = `${options.file}.tmp`;
    const fd = fs.openSync(temp, "w", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify({ version: 1, chats: Object.fromEntries(chats) }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, options.file);
  };
  return {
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
