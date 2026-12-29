import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import type { ChatAttachment, ChatAttachmentInfo } from "../../shared/chat-events";
import { attachmentKind, baseName } from "../../shared/chat-attachments";

/**
 * The files a chat message can carry. Only files the person chose reach an
 * agent: picked in the open dialog, dropped on the message box, or pasted
 * (a pasted image is saved first, since both agents read files by path).
 * Each gets an id; a message names its files by id, never by path, and
 * the chat's viewer reads a file by its id too.
 */

export type AttachmentInfo = ChatAttachmentInfo;

/** A pasted image: up to 20 MB, and only the formats both agents read. */
const MAX_PASTED_BYTES = 20 * 1024 * 1024;
/** Pasted images and disk previews are kept a week, long enough for the agent to read them again. */
const PASTED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** Runtime Leak Audit B4/B6: bounded held metadata count (zero base64 previews retained in RAM). */
export const MAX_HELD_ATTACHMENTS = 200;
/** Maximum byte size written or read for a single on-disk preview image. */
export const MAX_PREVIEW_BYTES = 256 * 1024;
/** Maximum cached preview files kept on disk under `${dir}/.previews`. */
export const MAX_DISK_PREVIEWS = 200;
/** Fast pre-check ceiling before running regex/base64 decode on preview data URLs. */
const MAX_PREVIEW_DATA_URL_CHARS = Math.ceil(MAX_PREVIEW_BYTES * 1.5) + 64;
/** Strict safe attachment id grammar: rejects `.`, `/`, `\`, NUL, and traversal. */
const SAFE_ATTACHMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

interface HeldAttachmentRecord {
  id: string;
  name: string;
  path: string;
  kind: "image" | "file";
  size: number;
  previewPath?: string;
  previewMime?: string;
}

const DATA_IMAGE_RE = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;

export function isSafeAttachmentId(id: unknown): id is string {
  return typeof id === "string" && SAFE_ATTACHMENT_ID.test(id);
}

function parseDataUrlPreview(preview: string): { mime: string; ext: string; bytes: Buffer } | null {
  if (typeof preview !== "string" || preview.length === 0 || preview.length > MAX_PREVIEW_DATA_URL_CHARS) {
    return null;
  }
  const match = DATA_IMAGE_RE.exec(preview);
  if (!match) return null;
  const rawMime = match[1].toLowerCase();
  const mime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const ext = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : "png";
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_PREVIEW_BYTES) return null;
  return { mime, ext, bytes };
}

function previewUrlFor(id: string): string {
  return `tc-attachment://chat/${encodeURIComponent(id)}/preview`;
}

/** The image format a pasted file is, from its first bytes. */
export function imageExtension(bytes: Uint8Array): "png" | "jpg" | "gif" | "webp" | null {
  const at = (i: number, ...values: number[]) => values.every((v, k) => bytes[i + k] === v);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "png";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  return null;
}

export class ChatAttachments {
  /** Lightweight metadata only (~200 B/entry); base64 preview strings are NEVER retained here. */
  private readonly held = new Map<string, HeldAttachmentRecord>();
  private readonly maxHeld: number;
  private readonly maxDiskPreviews: number;
  private readonly previewsDir: string;

  constructor(
    private readonly deps: {
      /** Where pasted images are saved. */
      dir: string;
      /** A picture of the file (an image, a PDF's first page, a video frame…), as a data URL; undefined when there's none. */
      preview: (filePath: string) => Promise<string | undefined>;
      /** Optional override for held metadata cache cap (defaults to MAX_HELD_ATTACHMENTS = 200). */
      maxHeld?: number;
      /** Optional override for on-disk preview file cap (defaults to MAX_DISK_PREVIEWS = 200). */
      maxDiskPreviews?: number;
      /** When true, resolved/reheld attachments expose `tc-attachment://chat/<id>/preview` instead of omitting preview. */
      usePreviewUrl?: boolean;
      now?: () => number;
      log?: (line: string) => void;
    },
  ) {
    this.maxHeld = Math.max(1, deps.maxHeld ?? MAX_HELD_ATTACHMENTS);
    this.maxDiskPreviews = Math.max(1, deps.maxDiskPreviews ?? MAX_DISK_PREVIEWS);
    this.previewsDir = path.resolve(deps.dir, ".previews");
  }

  /** A file the person picked or dropped: an existing file, by absolute path. */
  async addPath(filePath: unknown): Promise<AttachmentInfo> {
    if (typeof filePath !== "string" || filePath.length > 4096 || !path.isAbsolute(filePath)) throw new Error("not a file path");
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!stat?.isFile()) throw new Error(`${baseName(filePath)} isn't a file`);
    return this.hold(filePath, baseName(filePath), stat.size);
  }

  /** A pasted image, saved so the agent can read it. */
  async addImage(name: unknown, bytes: unknown): Promise<AttachmentInfo> {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) throw new Error("no image");
    if (bytes.byteLength > MAX_PASTED_BYTES) throw new Error("the image is over 20 MB");
    const ext = imageExtension(bytes);
    if (!ext) throw new Error("only PNG, JPEG, GIF and WebP images can be pasted");
    fs.mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    const filePath = path.join(this.deps.dir, `${randomUUID()}.${ext}`);
    fs.writeFileSync(filePath, bytes, { mode: 0o600 });
    const shown = typeof name === "string" && name.trim() && name.length <= 255 ? name.trim() : `pasted-image.${ext}`;
    return this.hold(filePath, attachmentKind(shown) === "image" ? shown : `${shown}.${ext}`, bytes.byteLength);
  }

  /** The files a message names. Throws when one isn't known, so nothing goes half-sent. */
  resolve(ids: unknown): ChatAttachment[] {
    if (ids === undefined || ids === null) return [];
    if (!Array.isArray(ids) || ids.length > 20) throw new Error("invalid attachments");
    return ids.map((id) => {
      const held = isSafeAttachmentId(id) ? this.held.get(id) : undefined;
      if (!held) throw new Error("an attached file is no longer available; attach it again");
      return {
        id: held.id,
        name: held.name,
        path: held.path,
        kind: held.kind,
        ...(this.deps.usePreviewUrl && held.previewPath ? { preview: previewUrlFor(held.id) } : {}),
      };
    });
  }

  /** The file behind an id, for the chat's viewer and Quick Look. */
  get(id: unknown): AttachmentInfo | null {
    const held = isSafeAttachmentId(id) ? this.held.get(id) : undefined;
    if (!held) return null;
    return { id: held.id, name: held.name, path: held.path, kind: held.kind, size: held.size };
  }

  /**
   * Symlink-safe, containment-verified on-disk preview path for `tc-attachment://chat/<id>/preview`,
   * or null when unavailable or unsafe.
   */
  previewPath(id: unknown): string | null {
    if (!isSafeAttachmentId(id)) return null;
    const held = this.held.get(id);
    if (!held?.previewPath) return null;
    return this.resolveSafePreviewFile(held.previewPath);
  }

  /** Reads bounded on-disk preview bytes (`O_RDONLY | O_NOFOLLOW`) without retaining them in RAM. */
  readPreview(id: unknown): { data: Buffer; mime: string } | null {
    if (!isSafeAttachmentId(id)) return null;
    const held = this.held.get(id);
    if (!held?.previewPath || !held.previewMime) return null;
    const safePath = this.resolveSafePreviewFile(held.previewPath);
    if (!safePath) return null;
    let fd: number | null = null;
    try {
      fd = fs.openSync(safePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_PREVIEW_BYTES) return null;
      return { data: fs.readFileSync(fd), mime: held.previewMime };
    } catch {
      return null;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
    }
  }

  /** Removes a held attachment from the in-memory metadata cache and unlinks its unused disk preview. */
  release(id: string): boolean {
    if (!isSafeAttachmentId(id)) return false;
    const removed = this.held.get(id);
    if (!removed) return false;
    this.held.delete(id);
    this.unlinkPreviewIfUnused(removed.previewPath);
    return true;
  }

  /** Diagnostic cache counters proving bounded metadata and zero retained base64 previews. */
  stats(): {
    heldCount: number;
    maxHeld: number;
    diskPreviewCount: number;
    maxDiskPreviews: number;
    retainedPreviewBytes: number;
  } {
    let diskPreviewCount = 0;
    try {
      diskPreviewCount = fs.readdirSync(this.previewsDir).length;
    } catch {
      diskPreviewCount = 0;
    }
    return {
      heldCount: this.held.size,
      maxHeld: this.maxHeld,
      diskPreviewCount,
      maxDiskPreviews: this.maxDiskPreviews,
      retainedPreviewBytes: 0,
    };
  }

  /**
   * A file a reopened conversation mentions, so it can be viewed again:
   * held under an id like a fresh one, when it still exists.
   */
  async rehold(attachment: ChatAttachment): Promise<ChatAttachment> {
    const known = [...this.held.values()].find((h) => h.path === attachment.path);
    if (known) {
      const { preview: _dropInline, ...rest } = attachment;
      return {
        ...rest,
        id: known.id,
        ...(this.deps.usePreviewUrl && known.previewPath ? { preview: previewUrlFor(known.id) } : {}),
      };
    }
    const stat = fs.statSync(attachment.path, { throwIfNoEntry: false });
    if (!stat?.isFile()) return attachment;
    const held = await this.hold(attachment.path, attachment.name, stat.size);
    const { preview: _dropInline, ...rest } = attachment;
    return {
      ...rest,
      id: held.id,
      ...(this.deps.usePreviewUrl && this.held.get(held.id)?.previewPath ? { preview: previewUrlFor(held.id) } : {}),
    };
  }

  /**
   * A file on a message that waited in the outbox while Feynest was closed:
   * viewable again under the id the message has for it (strictly validated id; never retains inline base64).
   */
  restore(attachment: ChatAttachment): void {
    if (!isSafeAttachmentId(attachment.id) || this.held.has(attachment.id)) return;
    const stat = fs.statSync(attachment.path, { throwIfNoEntry: false });
    if (!stat?.isFile()) return;
    const diskPreview = attachment.preview ? this.writeDiskPreview(attachment.id, attachment.preview) : null;
    this.putHeld({
      id: attachment.id,
      name: attachment.name,
      path: attachment.path,
      kind: attachment.kind,
      size: stat.size,
      ...(diskPreview ? { previewPath: diskPreview.path, previewMime: diskPreview.mime } : {}),
    });
  }

  /** Removes pasted images and cached previews older than a week or above disk cap (symlink-safe). */
  prune(): void {
    const cutoff = (this.deps.now?.() ?? Date.now()) - PASTED_KEEP_MS;
    try {
      const names = fs.readdirSync(this.deps.dir);
      for (const name of names) {
        if (name === ".previews") continue;
        const file = path.join(this.deps.dir, name);
        try {
          const stat = fs.lstatSync(file);
          if (!stat.isSymbolicLink() && stat.isFile() && stat.mtimeMs < cutoff) fs.unlinkSync(file);
        } catch (error) {
          this.deps.log?.(`chat attachments: couldn't remove ${name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch {
      // Nothing pasted yet.
    }
    this.pruneDiskPreviews(cutoff);
  }

  private resolveSafePreviewFile(candidatePath: string): string | null {
    try {
      const resolvedDir = path.resolve(this.previewsDir);
      const resolvedCandidate = path.resolve(candidatePath);
      if (!resolvedCandidate.startsWith(`${resolvedDir}${path.sep}`)) return null;
      const dirStat = fs.lstatSync(resolvedDir, { throwIfNoEntry: false });
      if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
      const lst = fs.lstatSync(resolvedCandidate, { throwIfNoEntry: false });
      if (!lst || lst.isSymbolicLink() || !lst.isFile() || lst.size === 0 || lst.size > MAX_PREVIEW_BYTES) {
        return null;
      }
      const realDir = fs.realpathSync(resolvedDir);
      const realFile = fs.realpathSync(resolvedCandidate);
      if (!realFile.startsWith(`${realDir}${path.sep}`)) return null;
      return realFile;
    } catch {
      return null;
    }
  }

  private unlinkPreviewIfUnused(previewPath: string | undefined): void {
    if (!previewPath) return;
    for (const other of this.held.values()) {
      if (other.previewPath === previewPath) return;
    }
    const safePath = this.resolveSafePreviewFile(previewPath);
    if (!safePath) return;
    try {
      fs.unlinkSync(safePath);
    } catch {
      // Already unlinked.
    }
  }

  private putHeld(record: HeldAttachmentRecord): void {
    this.held.delete(record.id);
    this.held.set(record.id, record);
    while (this.held.size > this.maxHeld) {
      const oldestKey = this.held.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.held.get(oldestKey);
      this.held.delete(oldestKey);
      this.unlinkPreviewIfUnused(evicted?.previewPath);
    }
  }

  private writeDiskPreview(id: string, dataUrl: string): { path: string; mime: string } | null {
    if (!isSafeAttachmentId(id)) return null;
    const parsed = parseDataUrlPreview(dataUrl);
    if (!parsed) return null;
    const resolvedDir = path.resolve(this.previewsDir);
    const targetPath = path.resolve(resolvedDir, `${id}.${parsed.ext}`);
    if (!targetPath.startsWith(`${resolvedDir}${path.sep}`)) return null;
    const temp = `${targetPath}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
    let fd: number | null = null;
    try {
      fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
      const dirStat = fs.lstatSync(resolvedDir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
      const existingTarget = fs.lstatSync(targetPath, { throwIfNoEntry: false });
      if (existingTarget?.isSymbolicLink()) return null;
      const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;
      fd = fs.openSync(temp, flags, 0o600);
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, parsed.bytes);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(temp, targetPath);
      this.pruneDiskPreviews(undefined, targetPath);
      return { path: targetPath, mime: parsed.mime };
    } catch (error) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
      try {
        fs.unlinkSync(temp);
      } catch {
        // ignore
      }
      this.deps.log?.(`chat attachments: preview cache write failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  private pruneDiskPreviews(cutoffMs?: number, protectPath?: string): void {
    const resolvedDir = path.resolve(this.previewsDir);
    let names: string[];
    try {
      const dirStat = fs.lstatSync(resolvedDir, { throwIfNoEntry: false });
      if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;
      names = fs.readdirSync(resolvedDir);
    } catch {
      return;
    }
    const activePaths = new Set<string>();
    if (protectPath) activePaths.add(path.resolve(protectPath));
    for (const h of this.held.values()) {
      if (h.previewPath) activePaths.add(path.resolve(h.previewPath));
    }

    const entries: Array<{ file: string; mtimeMs: number; active: boolean }> = [];
    for (const name of names) {
      const file = path.resolve(resolvedDir, name);
      if (!file.startsWith(`${resolvedDir}${path.sep}`)) continue;
      try {
        const stat = fs.lstatSync(file);
        if (stat.isSymbolicLink() || !stat.isFile()) continue;
        const active = activePaths.has(file);
        if (!active && cutoffMs !== undefined && stat.mtimeMs < cutoffMs) {
          fs.unlinkSync(file);
          continue;
        }
        entries.push({ file, mtimeMs: stat.mtimeMs, active });
      } catch {
        // Already removed.
      }
    }
    if (entries.length <= this.maxDiskPreviews) return;
    // Evict inactive previews first (oldest first); only touch active entries if still over cap.
    entries.sort((a, b) => Number(a.active) - Number(b.active) || a.mtimeMs - b.mtimeMs);
    let remaining = entries.length;
    for (const entry of entries) {
      if (remaining <= this.maxDiskPreviews) break;
      if (entry.active) continue;
      try {
        fs.unlinkSync(entry.file);
        remaining -= 1;
      } catch {
        // Ignore race.
      }
    }
  }

  private async hold(filePath: string, name: string, size: number): Promise<AttachmentInfo> {
    const kind = attachmentKind(name);
    const id = randomUUID();
    const rawPreview = await this.deps.preview(filePath);
    const diskPreview = rawPreview ? this.writeDiskPreview(id, rawPreview) : null;
    this.putHeld({
      id,
      name,
      path: filePath,
      kind,
      size,
      ...(diskPreview ? { previewPath: diskPreview.path, previewMime: diskPreview.mime } : {}),
    });
    const transientPreview = rawPreview
      ? this.deps.usePreviewUrl && diskPreview
        ? previewUrlFor(id)
        : rawPreview
      : undefined;
    return {
      id,
      name,
      path: filePath,
      kind,
      size,
      ...(transientPreview ? { preview: transientPreview } : {}),
    };
  }
}
