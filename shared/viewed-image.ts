/**
 * Pictures an agent looked at (T-80): Codex's ViewImage, a Read of an image
 * file by Claude or OpenCode, and the like. The chat shows these as the
 * picture, not just the path. Pure: the renderer uses it to choose the card,
 * and main uses it to decide which file a tool call may show. Main never
 * takes a path from the renderer, only a tool call's id.
 */

import type { ChatEvent } from "./chat-events";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg", "heic", "heif", "tif", "tiff"]);

/** Image formats Chromium draws in an <img>; others (HEIC, TIFF) open in Quick Look only. */
const DRAWABLE = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg"]);

/** Tools whose whole job is showing the agent a picture: any path they name counts. */
const VIEW_TOOLS = new Set(["ViewImage", "view_image", "viewImage"]);

/** Tools that read any file: they count only when the file is a picture. */
const READ_TOOLS = new Set(["Read", "read", "read_file", "ReadFile"]);

const PATH_KEYS = ["path", "Path", "file_path", "filePath", "image_path", "imagePath"];

/** What main says about a picture a tool call viewed: served by id, or no longer there. */
export type ViewedImage =
  | { status: "ok"; id: string; name: string; path: string; drawable: boolean }
  | { status: "missing"; name: string; path: string };

function extensionOf(file: string): string {
  return /\.([A-Za-z0-9]+)$/.exec(file)?.[1]?.toLowerCase() ?? "";
}

export function isImageFile(file: string): boolean {
  return IMAGE_EXTENSIONS.has(extensionOf(file));
}

export function isDrawableImage(file: string): boolean {
  return DRAWABLE.has(extensionOf(file));
}

/** The picture this tool call looked at, as the agent named it, or null when it isn't one. */
export function viewedImagePath(toolName: string | undefined, input: unknown): string | null {
  if (!toolName || !input || typeof input !== "object" || Array.isArray(input)) return null;
  const isView = VIEW_TOOLS.has(toolName);
  if (!isView && !READ_TOOLS.has(toolName)) return null;
  const args = input as Record<string, unknown>;
  for (const key of PATH_KEYS) {
    const value = args[key];
    if (typeof value !== "string") continue;
    const file = value.trim();
    // Only an absolute path: a relative one depends on a folder the card can't know.
    if (!file || file.length > 4096 || !(file.startsWith("/") || /^[A-Za-z]:[\\/]/.test(file))) continue;
    // A view tool shows only pictures, whatever the name; a Read, only when the name says picture.
    if (isView || isImageFile(file)) return file;
  }
  return null;
}

/**
 * The picture a tool call in this chat looked at, found by the call's id in
 * the chat's own events. A block's key is unique only within its turn, so a
 * call's events end where its key opens for another call; Codex opens the
 * same call again as it completes, which carries on with it.
 */
export function findViewedImage(events: readonly ChatEvent[], toolCallId: string): string | null {
  let key: string | null = null;
  let toolName: string | undefined;
  let input: unknown;
  let json = "";
  for (const e of events) {
    if (e.kind === "block_start") {
      if (e.block === "tool" && e.toolCallId === toolCallId) {
        key = e.key;
        toolName = e.toolName ?? toolName;
        json = "";
      } else if (e.key === key) key = null;
      continue;
    }
    if (key === null) continue;
    if (e.kind === "tool_input_delta" && e.key === key) json += e.json;
    if (e.kind === "block_done" && e.key === key && e.input !== undefined) input = e.input;
  }
  if (input === undefined && json) {
    try {
      input = JSON.parse(json);
    } catch {
      return null;
    }
  }
  return viewedImagePath(toolName, input);
}
