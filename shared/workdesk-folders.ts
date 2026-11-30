/**
 * Which of a workdesk's folders a worker opens in, and whether a terminal sits
 * where a task's work is.
 *
 * A worker is only ever opened in a folder the workdesk already has (one of its
 * projects' worktrees), never an arbitrary path: asking for one that isn't
 * there is refused with the ones that are. A folder inside one of them opens in
 * the worktree that holds it, the deepest one when worktrees nest.
 */

export interface WorkdeskFolder {
  projectId: string;
  worktreeId: string;
  path: string;
}

/** A folder path as compared: absolute, no trailing slash. Null for anything that isn't one. */
export function folderKey(dir: unknown): string | null {
  if (typeof dir !== "string" || dir.length === 0 || dir.length > 4096 || dir.includes("\0")) return null;
  if (!dir.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(dir)) return null;
  const parts: string[] = [];
  for (const part of dir.replace(/\\/g, "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  const drive = /^[A-Za-z]:$/.test(parts[0] ?? "") ? `${parts.shift()}/` : "/";
  return drive + parts.join("/");
}

/** `inner` is `outer` or inside it. */
export function within(inner: string, outer: string): boolean {
  const a = folderKey(inner), b = folderKey(outer);
  if (!a || !b) return false;
  return a === b || a.startsWith(b.endsWith("/") ? b : `${b}/`);
}

/** The workdesk folder a wanted path opens in, or null when the workdesk has none that holds it. */
export function pickFolder<F extends WorkdeskFolder>(folders: readonly F[], wanted: string): F | null {
  if (!folderKey(wanted)) return null;
  let best: F | null = null;
  for (const f of folders) if (within(wanted, f.path) && (!best || (folderKey(f.path)?.length ?? 0) > (folderKey(best.path)?.length ?? 0))) best = f;
  return best;
}

/** Why a wanted folder can't be used, naming the ones that can. */
export function notAFolderHere(wanted: string, folders: readonly WorkdeskFolder[]): string {
  const have = [...new Set(folders.map((f) => f.path))];
  return `${wanted} isn't a folder this workdesk has, so no terminal can open there. ${have.length ? `Its folders: ${have.join(", ")}.` : "It has no folders."} Add the folder (or create a worktree) on the workdesk first.`;
}

/**
 * Whether a terminal in `dir` is where a task with `folder` is worked on: it
 * is the task's folder, or holds it. A task without a folder fits anywhere; a
 * terminal whose folder isn't known doesn't fit one that has.
 */
export function fitsTaskFolder(folder: string | null | undefined, dir: string | null | undefined): boolean {
  if (!folder) return true;
  if (!dir) return false;
  return within(folder, dir);
}
