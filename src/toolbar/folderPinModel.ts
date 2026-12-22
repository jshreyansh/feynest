/**
 * Pure helpers for pinning folders to the top of the Navigator sidebar.
 * Stored by folder path so pins survive across sessions.
 */

const STORAGE_KEY = "feynest.nav.pinnedFolders.v1";

export function normalizePinnedFolders(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0) seen.add(item);
  }
  return [...seen];
}

export function togglePinnedFolder(pinned: readonly string[], folderPath: string): string[] {
  return pinned.includes(folderPath) ? pinned.filter((p) => p !== folderPath) : [...pinned, folderPath];
}

export function orderFoldersByPin<T extends { path: string }>(
  folders: readonly T[],
  pinnedPaths: readonly string[],
): T[] {
  if (pinnedPaths.length === 0) return [...folders];
  const pinIndex = new Map(pinnedPaths.map((p, idx) => [p, idx]));
  return [...folders].sort((a, b) => {
    const ai = pinIndex.get(a.path);
    const bi = pinIndex.get(b.path);
    if (ai !== undefined && bi !== undefined) return ai - bi;
    if (ai !== undefined) return -1;
    if (bi !== undefined) return 1;
    return 0;
  });
}

function storage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadPinnedFolders(): string[] {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return [];
    return normalizePinnedFolders(JSON.parse(raw));
  } catch {
    return [];
  }
}

export const PINNED_FOLDERS_EVENT = "feynest:pinned-folders-changed";

export function savePinnedFolders(pinned: readonly string[]): void {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(pinned));
  } catch {
    // Storage full or blocked: pins stay active for this session.
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(PINNED_FOLDERS_EVENT, { detail: [...pinned] }));
  }
}

export function subscribePinnedFolders(onChange: (pinned: string[]) => void): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return () => {};
  }
  const onCustom = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    onChange(Array.isArray(detail) ? normalizePinnedFolders(detail) : loadPinnedFolders());
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) onChange(loadPinnedFolders());
  };
  window.addEventListener(PINNED_FOLDERS_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(PINNED_FOLDERS_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}
