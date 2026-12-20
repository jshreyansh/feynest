import { addTerminal, addBrowser, addNote, addTask } from "../actions/dockActions";
import { useAgentDetection } from "../stores/agentAvailabilityStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useProjectStore } from "../stores/projectStore";
import { getTranslations } from "../i18n/useT";
import type { BuiltInDockId } from "../stores/dockStore";
import { useWorkdeskViewStore, type OpenNode } from "../stores/workdeskViewStore";
import type { TerminalType } from "../types";
import type { HarnessProfile } from "../../shared/harness-profiles";
import type { CustomAgentRecord } from "../../shared/custom-agents";
import { AGENT_ICON } from "./agentIcons";
import { PebbleIcon, type PebbleName } from "../icons/pebbles/PebbleIcon";
import type { useT } from "../i18n/useT";

type Dict = ReturnType<typeof useT>;

/**
 * Everything the dock and the All Nodes tray can add to the canvas.
 *
 * Moved here from the right rail when the rail went away (the dock now
 * lives in the left bar and the tray). One list, so the bar and the tray
 * can't disagree about what exists.
 */

/**
 * A dock mark, and whether it brings its own tile.
 *
 * These assets are not alike. Shell is drawn as a dark squircle and Note as a
 * card, so the artwork *is* the icon tile. Claude, Codex, Antigravity and
 * Chrome are bare vendor logos on transparency, so they get a shell behind
 * them and the tiled ones do not, which is what a macOS dock does: every icon
 * occupies the same squircle, some supplied by the app and some by us.
 *
 * `inner` exists because the marks are cropped at different tightnesses, so
 * one box size renders them at visibly different weights.
 */
export interface DockArt {
  /** A vendor's own logo (agents); the built-in nodes draw a Pebble instead. */
  icon?: string;
  /** Feynest's own mark for a built-in node (icons/pebbles). */
  pebble?: PebbleName;
  /** Artwork already carries its own tile; render it without a shell. */
  tiled?: boolean;
  /** Size of the mark inside the shell (or the footprint, when tiled), at rail size. */
  inner?: number;
}

export interface DockEntry {
  id: BuiltInDockId;
  group: "agents" | "tools";
  art: DockArt;
  /** The name shown under the icon in the tray. */
  label: (t: Dict) => string;
  /** Set for agents: its CLI may be missing on this Mac. */
  terminalType?: TerminalType;
  /** Adds it; what was added, or null when there was nowhere to add it. */
  create: () => Added;
}

type Added = OpenNode | null | Promise<OpenNode | null>;

const terminalNode = (id: string | null): OpenNode | null => (id ? { kind: "terminal", id } : null);

const agent = (id: BuiltInDockId & TerminalType, name: string, art: DockArt): DockEntry => ({
  id,
  group: "agents",
  art,
  label: () => name,
  terminalType: id,
  create: () => terminalNode(addTerminal(id)),
});

export const DOCK_ENTRIES: readonly DockEntry[] = [
  agent("claude", "Claude Code", { icon: AGENT_ICON.claude, inner: 24 }),
  agent("codex", "Codex", { icon: AGENT_ICON.codex, inner: 24 }),
  // Google's successor to the Gemini CLI, which stopped serving consumer
  // accounts on 18 June 2026.
  agent("antigravity", "Antigravity", { icon: AGENT_ICON.antigravity, inner: 22 }),
  agent("opencode", "OpenCode", { icon: AGENT_ICON.opencode, inner: 24 }),
  {
    id: "shell",
    group: "tools",
    art: { pebble: "terminal" },
    label: (t) => t.dock_terminal,
    terminalType: "shell",
    create: () => terminalNode(addTerminal("shell")),
  },
  {
    id: "browser",
    group: "tools",
    art: { pebble: "browser" },
    label: (t) => t.dock_browser,
    create: () => ({ kind: "browser", id: addBrowser() }),
  },
  { id: "task", group: "tools", art: { pebble: "task" }, label: (t) => t.dock_task, create: () => addTask() },
  { id: "note", group: "tools", art: { pebble: "note" }, label: (t) => t.dock_note, create: () => ({ kind: "note", id: addNote() }) },
];

/**
 * Adds an entry's node, and in the grid opens its tab. The grid is for
 * looking at one thing, so what you just added is that thing; the canvas
 * already places it in view.
 */
export function addFromDock(entry: DockEntry): void {
  void Promise.resolve(entry.create()).then((node) => {
    const view = useWorkdeskViewStore.getState();
    if (node && view.mode === "grid") view.setOpenNode(node);
  });
}

export function dockEntry(id: BuiltInDockId): DockEntry {
  const entry = DOCK_ENTRIES.find((e) => e.id === id);
  if (!entry) throw new Error(`unknown dock entry ${id}`);
  return entry;
}

/** Entries whose name contains the query, any case; all of them for an empty one. */
export function filterDockEntries(entries: readonly DockEntry[], query: string, t: Dict): DockEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...entries];
  return entries.filter((e) => e.label(t).toLowerCase().includes(q) || e.id.includes(q));
}

/** The icon, at rail size (scale 1) or larger in the tray. */
export function DockIcon({ art, scale = 1 }: { art: DockArt; scale?: number }) {
  if (art.pebble) return <PebbleIcon name={art.pebble} size={Math.round(28 * scale)} />;
  if (art.tiled) {
    const size = (art.inner ?? 33) * scale;
    return <img src={art.icon} alt="" style={{ width: size, height: size }} className="object-contain" draggable={false} />;
  }
  const shell = 30 * scale;
  const inner = (art.inner ?? 24) * scale;
  return (
    <span className="tc-icon-shell" style={{ width: shell, height: shell }}>
      <img src={art.icon} alt="" style={{ width: inner, height: inner }} className="object-contain" draggable={false} />
    </span>
  );
}

/**
 * Whether an entry can be added: an agent whose CLI isn't installed stays
 * visible but says why instead of opening a terminal that fails with
 * "executable not found".
 */
export function useDockAvailability(entry: DockEntry): { missing: boolean; title: string | null } {
  // Tools (shell, browser, note) need no CLI; an empty id is never detected.
  const detection = useAgentDetection(entry.group === "agents" ? entry.terminalType ?? "" : "");
  if (!detection) return { missing: false, title: null };
  if (!detection.installed) return { missing: true, title: detection.reason ?? null };
  return { missing: false, title: detection.version ?? null };
}

export function createFromDock(
  entry: DockEntry,
  missingReason: string | null,
  missing: boolean,
  profile?: HarnessProfile,
  customAgent?: CustomAgentRecord,
): boolean {
  if (missing) {
    useNotificationStore.getState().notify("warn", missingReason ?? "This agent isn't installed");
    return false;
  }
  if (customAgent || (entry.group === "agents" && entry.terminalType)) {
    // An agent from the bar is a worker, never the manager; it starts in the
    // focused folder, or the only one.
    const folders = workerFolders();
    const { focusedProjectId, focusedWorktreeId } = useProjectStore.getState();
    const where = folders.find((f) => f.projectId === focusedProjectId && f.worktreeId === focusedWorktreeId) ?? folders[0];
    if (!where) {
      useNotificationStore.getState().notify("warn", getTranslations().worker_needs_folder);
      return false;
    }
    startWorker(entry, where, profile, customAgent);
    return true;
  }
  addFromDock(entry);
  return true;
}

export interface WorkerFolder {
  projectId: string;
  worktreeId: string;
  /** Folder, and branch when the folder has more than one worktree. */
  label: string;
}

/** Every folder (worktree) on the workdesk an agent could start in. */
export function workerFolders(): WorkerFolder[] {
  const out: WorkerFolder[] = [];
  for (const project of useProjectStore.getState().projects) {
    for (const worktree of project.worktrees) {
      const label = project.worktrees.length > 1 && worktree.name ? `${project.name} · ${worktree.name}` : project.name;
      out.push({ projectId: project.id, worktreeId: worktree.id, label });
    }
  }
  return out;
}

/** Starts an agent (or Named Harness Profile / Custom Agent) as a worker in a folder, and says so. */
export function startWorker(
  entry: DockEntry,
  where: WorkerFolder,
  profile?: HarnessProfile,
  customAgent?: CustomAgentRecord,
  accountId?: string,
): void {
  const terminalType = customAgent ? "custom" : entry.terminalType;
  if (!terminalType) return;
  const id = addTerminal(
    terminalType,
    where,
    customAgent
      ? { customAgentId: customAgent.id, title: customAgent.name, role: customAgent.name }
      : profile
        ? { profileId: profile.id, title: profile.label, role: profile.label }
        : accountId
          ? { accountId }
          : undefined,
  );
  if (!id) return;
  const t = getTranslations();
  useNotificationStore
    .getState()
    .notify("info", t.worker_started(customAgent ? customAgent.name : profile ? profile.label : entry.label(t), where.label));
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") view.setOpenNode({ kind: "terminal", id });
}
