import { create } from "zustand";
import { pushRecent, type NodeMenuTab } from "../toolbar/nodeMenuModel";

/**
 * What sits in the left bar's dock, and whether the All Nodes tray is open.
 *
 * The dock shows only what is pinned; everything else is one click away in
 * the tray, which is also the only place to pin or unpin. Pinned ids are
 * kept in their own localStorage entry so a damaged value costs the dock
 * order and nothing else in the preferences.
 */

export const DOCK_IDS = ["claude", "codex", "antigravity", "opencode", "shell", "browser", "task", "note"] as const;
export type BuiltInDockId = (typeof DOCK_IDS)[number];
export type ProfileDockId = `profile:${string}`;
export type CustomAgentDockId = `custom:${string}`;
export type DockId = BuiltInDockId | ProfileDockId | CustomAgentDockId;

export const DEFAULT_PINNED: readonly BuiltInDockId[] = ["claude", "codex", "browser", "task", "note"];

const STORAGE_KEY = "feynest.dock.pinned.v1";

export function isBuiltInDockId(value: string): value is BuiltInDockId {
  return (DOCK_IDS as readonly string[]).includes(value);
}

export function profileDockId(profileId: string): ProfileDockId {
  return `profile:${profileId}`;
}

export function customAgentDockId(agentId: string): CustomAgentDockId {
  return `custom:${agentId}`;
}

export type ParsedDockPin =
  | { kind: "builtin"; id: BuiltInDockId }
  | { kind: "profile"; profileId: string }
  | { kind: "custom"; agentId: string };

export function parseDockPinId(value: string): ParsedDockPin | null {
  if (isBuiltInDockId(value)) return { kind: "builtin", id: value };
  if (value.startsWith("profile:")) {
    const profileId = value.slice("profile:".length).trim();
    if (profileId.length > 0 && !/\s/.test(profileId)) return { kind: "profile", profileId };
    return null;
  }
  if (value.startsWith("custom:")) {
    const agentId = value.slice("custom:".length).trim();
    if (agentId.length > 0 && !/\s/.test(agentId)) return { kind: "custom", agentId };
    return null;
  }
  return null;
}

/** Known built-in, profile:<id>, or custom:<id> pins, each once, in the order given; null when unusable. */
export function normalizePinned(value: unknown): DockId[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<DockId>();
  for (const id of value) {
    if (typeof id === "string" && parseDockPinId(id) !== null) seen.add(id as DockId);
  }
  return [...seen];
}

/** Pinning adds to the end; unpinning removes. */
export function togglePinned(pinned: readonly DockId[], id: DockId): DockId[] {
  return pinned.includes(id) ? pinned.filter((p) => p !== id) : [...pinned, id];
}

function storage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadPinned(): DockId[] {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (raw == null) return [...DEFAULT_PINNED];
    return normalizePinned(JSON.parse(raw)) ?? [...DEFAULT_PINNED];
  } catch {
    return [...DEFAULT_PINNED];
  }
}

function savePinned(pinned: readonly DockId[]): void {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(pinned));
  } catch {
    // Storage full or blocked: the dock still works for this session.
  }
}

/** What the All Nodes menu opens with (T-82): ⌘P and the Hub can start it searching. */
export type TrayRequest = { query?: string; tab?: NodeMenuTab };

const RECENT_KEY = "feynest.nodeMenu.recentCommands";

function loadRecent(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string").slice(0, 3) : [];
  } catch {
    return [];
  }
}

interface DockStore {
  pinned: DockId[];
  trayOpen: boolean;
  /** What the menu was last opened with; read as it opens. */
  trayRequest: TrayRequest;
  /** Whether the menu has been opened this session: the palette cue stops then. */
  trayOpenedOnce: boolean;
  /** Commands last run from the menu, newest first. */
  recentCommands: string[];
  togglePin: (id: DockId) => void;
  openTray: (request?: TrayRequest) => void;
  closeTray: () => void;
  toggleTray: () => void;
  noteCommandRun: (id: string) => void;
}

export const useDockStore = create<DockStore>((set, get) => ({
  pinned: loadPinned(),
  trayOpen: false,
  trayRequest: {},
  trayOpenedOnce: false,
  recentCommands: loadRecent(),
  togglePin: (id) => {
    const pinned = togglePinned(get().pinned, id);
    savePinned(pinned);
    set({ pinned });
  },
  openTray: (request = {}) => set({ trayOpen: true, trayRequest: request, trayOpenedOnce: true }),
  closeTray: () => set({ trayOpen: false }),
  toggleTray: () => (get().trayOpen ? get().closeTray() : get().openTray()),
  noteCommandRun: (id) => {
    const recentCommands = pushRecent(get().recentCommands, id);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(recentCommands));
    } catch {
      // Storage blocked: remembered for this session only.
    }
    set({ recentCommands });
  },
}));
