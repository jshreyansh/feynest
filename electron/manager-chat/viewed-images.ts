import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { baseName } from "../../shared/chat-attachments";
import { isDrawableImage, type ViewedImage } from "../../shared/viewed-image";

/**
 * Pictures an agent looked at, served to the chat by id (T-80). The renderer
 * names a tool call; the engine finds the path in that chat's own events, so
 * only a file an agent actually viewed can be shown, never a path the page
 * asks for. Each gets an id, as a chat attachment does, and
 * tc-attachment://viewed/<id> serves it.
 */

/** Bigger than this is not drawn as a thumbnail: it still opens in Quick Look. */
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_HELD = 1000;

export class ViewedImages {
  private readonly byId = new Map<string, string>();
  private readonly byPath = new Map<string, string>();

  /** The picture at this path, which the caller found in an agent's own tool call. */
  hold(filePath: string): ViewedImage {
    const name = baseName(filePath);
    let real: string;
    try {
      real = fs.realpathSync(filePath);
    } catch {
      return { status: "missing", name, path: filePath };
    }
    const stat = fs.statSync(real, { throwIfNoEntry: false });
    if (!stat?.isFile()) return { status: "missing", name, path: filePath };
    let id = this.byPath.get(real);
    if (!id) {
      id = randomUUID();
      this.byPath.set(real, id);
      this.byId.set(id, real);
      while (this.byId.size > MAX_HELD) {
        const [oldId, oldPath] = this.byId.entries().next().value as [string, string];
        this.byId.delete(oldId);
        this.byPath.delete(oldPath);
      }
    }
    return { status: "ok", id, name, path: filePath, drawable: isDrawableImage(real) && stat.size <= MAX_BYTES };
  }

  /** The file behind an id, while it's held and still there. */
  pathFor(id: unknown): string | null {
    if (typeof id !== "string") return null;
    const held = this.byId.get(id);
    if (!held || !fs.existsSync(held)) return null;
    return held;
  }
}
