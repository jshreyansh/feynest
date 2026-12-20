export type FilesView = "list" | "columns" | "grid";
export type SortField = "name" | "kind" | "size" | "mtimeMs";
export interface FilesPreferences { view: FilesView; sort: SortField; descending: boolean; showHidden: boolean }
export interface FileEntry { name: string; isDirectory: boolean; size: number; mtimeMs: number; isSymlink: boolean }
export const DEFAULT_FILES_PREFERENCES: FilesPreferences = { view: "list", sort: "name", descending: false, showHidden: false };
export const FILES_PREFERENCES_KEY = "feynest.files-panel.v1";
export function parseFilesPreferences(raw: string | null): FilesPreferences {
  try {
    const p = JSON.parse(raw ?? "null");
    return { view: ["list", "columns", "grid"].includes(p?.view) ? p.view : "list", sort: ["name", "kind", "size", "mtimeMs"].includes(p?.sort) ? p.sort : "name", descending: p?.descending === true, showHidden: p?.showHidden === true };
  } catch { return { ...DEFAULT_FILES_PREFERENCES }; }
}
export function childPath(parent: string, name: string): string { return `${parent.replace(/\/$/, "")}/${name}`; }
export function kindLabel(entry: Pick<FileEntry, "name" | "isDirectory">): string {
  if (entry.isDirectory) return "Folder";
  const dot = entry.name.lastIndexOf(".");
  return dot > 0 ? `${entry.name.slice(dot + 1).toUpperCase()} file` : "File";
}
/** Includes root; never allows sibling prefixes or a path above the root. */
export function columnPaths(root: string, current: string): string[] {
  root = root.replace(/\/$/, "") || "/";
  if (current === root) return [root];
  const prefix = root === "/" ? "/" : root + "/";
  if (!current.startsWith(prefix)) return [root];
  const parts = current.slice(prefix.length).split("/").filter(Boolean);
  if (parts.some(p => p === "." || p === "..")) return [root];
  return parts.reduce((paths, part) => [...paths, childPath(paths[paths.length - 1], part)], [root]);
}
export function visibleEntries(entries: readonly FileEntry[], prefs: FilesPreferences, query = "", changed?: ReadonlySet<string>, relativeDir = ""): FileEntry[] {
  const changedFolders = new Set<string>();
  if (changed) for (const path of changed) {
    let slash = path.indexOf("/");
    while (slash >= 0) { changedFolders.add(path.slice(0, slash)); slash = path.indexOf("/", slash + 1); }
  }
  const filtered = entries.filter(e => (prefs.showHidden || !e.name.startsWith(".")) && e.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()) && (!changed || changed.has(relativeDir + e.name) || (e.isDirectory && changedFolders.has(relativeDir + e.name))));
  return filtered.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    const order = prefs.sort === "name" ? a.name.localeCompare(b.name, undefined, { numeric: true }) : prefs.sort === "kind" ? kindLabel(a).localeCompare(kindLabel(b)) : a[prefs.sort] - b[prefs.sort];
    return (order || a.name.localeCompare(b.name)) * (prefs.descending ? -1 : 1);
  });
}
export function navigateHistory(history: readonly string[], index: number, path: string): { history: string[]; index: number } {
  if (history[index] === path) return { history: [...history], index };
  const next = [...history.slice(0, index + 1), path];
  return { history: next, index: next.length - 1 };
}
export function validEntryName(name: string): boolean { return !!name.trim() && name !== "." && name !== ".." && !/[\/\\\0]/.test(name); }
/**
 * Expanded folders (list view) that are on screen under `current`: every folder
 * between it and `current` is expanded too, and its parent's listing, once
 * loaded, still has it. Collapsed or deleted folders are neither listed nor watched.
 */
export function openFolders(current: string, expanded: Iterable<string>, listed: (parent: string, name: string) => boolean | undefined): string[] {
  const base = current.replace(/\/$/, "");
  const open = new Set(expanded);
  return [...open].filter(path => {
    if (!path.startsWith(base + "/")) return false;
    let child = path;
    while (child.length > base.length + 1) {
      const parent = child.slice(0, child.lastIndexOf("/"));
      if (listed(parent || "/", child.slice(child.lastIndexOf("/") + 1)) === false) return false;
      if (parent.length > base.length && !open.has(parent)) return false;
      child = parent;
    }
    return true;
  });
}
/**
 * Drop sources that would copy onto themselves: already in the target folder,
 * the target itself, or a folder the target is inside of.
 */
export function withoutDropNoOps(sources: readonly string[], directory: string): string[] {
  const target = directory.replace(/\/$/, "") || "/";
  return sources.filter(source => {
    const parent = source.slice(0, source.lastIndexOf("/")) || "/";
    return parent !== target && source !== target && !target.startsWith(source + "/");
  });
}
