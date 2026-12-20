import fs from "node:fs/promises";
import path from "node:path";
import type { ThumbnailResult } from "../shared/fs-thumbnail";

interface ThumbnailImage {
  isEmpty(): boolean;
  resize(options: { width: number; height: number; quality: "good" }): ThumbnailImage;
  toDataURL(): string;
}
interface Images {
  createThumbnailFromPath(path: string, size: { width: number; height: number }): Promise<ThumbnailImage>;
  createFromPath(path: string): ThumbnailImage;
}

/** Scoped to saved workdesk roots, including realpath checks for symbolic links. */
export class FsThumbnails {
  private cache = new Map<string, string>();
  constructor(private folders: () => readonly string[], private images: Images, private limit = 64) {}

  async thumbnail(filePath: unknown, maxSize: unknown = 240): Promise<ThumbnailResult> {
    if (typeof filePath !== "string" || !path.isAbsolute(filePath) || filePath.includes("\0") || typeof maxSize !== "number" || !Number.isFinite(maxSize)) return { ok: false, error: "invalid" };
    const size = Math.round(Math.max(64, Math.min(512, maxSize)));
    try {
      const resolved = await fs.realpath(filePath);
      const roots = await Promise.all(this.folders().map(folder => fs.realpath(folder).catch(() => null)));
      if (!roots.some(root => root && resolved.startsWith(root.replace(/\/$/, "") + path.sep))) return { ok: false, error: "outside-folders" };
      const stat = await fs.stat(resolved);
      if (!stat.isFile() || stat.size > 100 * 1024 * 1024) return { ok: false, error: "too-large-or-not-file" };
      const key = JSON.stringify([resolved, stat.mtimeMs, stat.size, size]);
      const cached = this.cache.get(key);
      if (cached) { this.cache.delete(key); this.cache.set(key, cached); return { ok: true, dataUrl: cached }; }
      let image: ThumbnailImage | null = await this.images.createThumbnailFromPath(resolved, { width: size, height: size }).catch(() => null);
      if ((!image || image.isEmpty()) && /\.(png|jpe?g|webp|gif|bmp|ico|avif)$/i.test(resolved)) image = this.images.createFromPath(resolved).resize({ width: size, height: size, quality: "good" });
      if (!image || image.isEmpty()) return { ok: false, error: "unavailable" };
      const dataUrl = image.toDataURL();
      if (dataUrl.length > 4 * 1024 * 1024) return { ok: false, error: "too-large" };
      this.cache.set(key, dataUrl);
      while (this.cache.size > this.limit) this.cache.delete(this.cache.keys().next().value!);
      return { ok: true, dataUrl };
    } catch { return { ok: false, error: "unreadable" }; }
  }
}

/** Registration kept injectable so sender validation is tested without starting Electron. */
export function registerThumbnailIpc<Event>(
  ipc: { handle(channel: string, handler: (event: Event, filePath: unknown, maxSize?: unknown) => Promise<ThumbnailResult>): void },
  trusted: (event: Event) => boolean,
  thumbnails: FsThumbnails,
): void {
  ipc.handle("fs:thumbnail", async (event, filePath, maxSize) => {
    if (!trusted(event)) return { ok: false, error: "invalid-sender" };
    return thumbnails.thumbnail(filePath, maxSize);
  });
}
