/**
 * Canvas registry — multiple named canvases, each carrying its own
 * SceneDocument (projects + viewport + drawings + cards + stash). The
 * active canvas is the one currently mirrored into the live per-canvas
 * stores (useProjectStore, useCanvasStore, useDrawingStore, …); the
 * inactive ones live frozen in `canvases[*].scene` until you switch.
 *
 * Single-canvas users see no difference — first run seeds one entry
 * named "Default" and every action keeps editing that one. The plural
 * is opt-in via the create command.
 */
import { create } from "zustand";
import { recordManagerRoleChange } from "../managerRole";
import {
  applyCanvasSceneToLive,
  captureLiveCanvasScene,
} from "../canvas/canvasSceneIO";
import { destroyTerminalRuntimesById } from "../terminal/terminalRuntimeStore";
import { forgetManagerChat } from "./managerChatStore";
import { buildSceneDocument } from "../canvas/sceneProjection";
import type { SceneDocument } from "../types/scene";
import type { WorkspaceCanvas } from "../types/workspace";
import type { PersistedTerminalData, TerminalData } from "../types";
import type { ConnectionData } from "./connectionStore";
import { generateId } from "./projectStore";
import type { BrowserApproval, BrowserLevel, SiteRule } from "../../shared/browser-permission";
import { DEFAULT_CANVAS_NAME } from "../types/workspace";
import { useWorkspaceStore } from "./workspaceStore";
import { nextCanvasName } from "../canvas/canvasNames";

let canvasIdCounter = 0;

export function generateCanvasId(): string {
  return `canvas-${Date.now().toString(36)}-${++canvasIdCounter}`;
}

function emptyScene(): SceneDocument {
  return buildSceneDocument({
    viewport: { x: 0, y: 0, scale: 1 },
    projects: [],
    drawings: [],
    browserCards: {},
  });
}

function collectSceneTerminalIds(scene: SceneDocument | undefined): string[] {
  if (!scene) return [];
  const ids = new Set<string>();
  for (const project of scene.projects ?? []) {
    for (const worktree of project.worktrees ?? []) {
      for (const terminal of worktree.terminals ?? []) {
        if (terminal?.id) ids.add(terminal.id);
      }
    }
  }
  for (const stashed of scene.stashedTerminals ?? []) {
    const id = (stashed as { id?: string; terminal?: { id?: string } })?.id ??
      (stashed as { terminal?: { id?: string } })?.terminal?.id;
    if (id) ids.add(id);
  }
  return [...ids];
}

function uniqueCanvasName(
  baseName: string,
  canvases: readonly WorkspaceCanvas[],
): string {
  const trimmed = baseName.trim() || DEFAULT_CANVAS_NAME;
  const taken = new Set(canvases.map((c) => c.name.toLowerCase()));
  if (!taken.has(trimmed.toLowerCase())) return trimmed;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${trimmed} ${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${trimmed} ${Date.now()}`;
}

interface CanvasRegistryState {
  canvases: WorkspaceCanvas[];
  activeCanvasId: string;
}

interface CanvasRegistryActions {
  /**
   * Replace the entire registry from a persisted document. Used during
   * snapshot restore. Caller is responsible for applying the active
   * canvas's scene to the live stores.
   */
  hydrate: (canvases: WorkspaceCanvas[], activeCanvasId: string) => void;
  /** Sync the live stores' state into the active canvas, then return the registry. */
  syncActiveFromLive: () => WorkspaceCanvas[];
  /** Create a new empty canvas, switch to it, mark dirty. Returns the new id. */
  createCanvas: (name?: string) => string;
  renameCanvas: (id: string, name: string) => void;
  /** Delete a canvas. If it was active, switch to a sibling. No-op if last canvas. */
  deleteCanvas: (id: string) => void;
  /** Switch to canvas `id`. Captures live state into the previous canvas first. */
  switchCanvas: (id: string) => void;
  cycleCanvas: (direction: 1 | -1) => void;
  /** Assign (or clear, with `null`) which terminal holds the workspace
   * manager role for canvas `id`. See docs/workspace_project_manager.md. */
  setWorkspaceManager: (id: string, terminalId: string | null) => void;
  /** Whether an agent on a canvas that isn't open starts with full access again. The open one's is in the project store. */
  setFrozenAutoApprove: (terminalId: string, autoApprove: boolean) => void;
  /** Add a spawned terminal (and any spawn/extra connections) directly to an inactive workdesk's scene. */
  addTerminalToBackgroundCanvas: (
    canvasId: string,
    projectId: string,
    worktreeId: string,
    terminal: TerminalData,
    connections?: readonly ConnectionData[],
  ) => boolean;
  /** Apply a live state patch (sessionId, accountId, type, initialPromptSent, etc.) to a terminal on an inactive workdesk. */
  patchBackgroundTerminal: (
    canvasId: string,
    projectId: string,
    worktreeId: string,
    terminalId: string,
    updater: (terminal: PersistedTerminalData) => PersistedTerminalData,
  ) => void;
  /** Remove a terminal (and any connections touching it) from an inactive workdesk's scene. */
  removeTerminalFromBackgroundCanvas: (
    canvasId: string,
    terminalId: string,
  ) => boolean;
  /** Sync newly created/removed git worktrees into an inactive workdesk's scene. */
  syncBackgroundWorktrees: (
    canvasId: string,
    projectPath: string,
    worktrees: { path: string; branch: string; isPrimary: boolean }[],
  ) => void;
  /**
   * Record this canvas's answer to "which profile do agents work as here?".
   * `null` is not the same as never setting it: it records that the question
   * was asked and dismissed, so it is not re-asked at every action. Absent —
   * the state this never writes — is the only one that shows the prompt.
   */
  setAgentDefaultIdentity: (id: string, identityId: string | null) => void;
  /** Adds agent names given on canvas `id` to the ones never to give again. */
  noteAgentNames: (id: string, names: readonly string[]) => void;
  /** How freely agents act in browser tiles on canvas `id`; null goes back to Ask for big steps. */
  setBrowserAgentLevel: (id: string, level: BrowserLevel | null) => void;
  /** One agent's level on every tile of canvas `id`; null goes back to the workdesk's. */
  setBrowserAgentLevelFor: (id: string, terminalId: string, level: BrowserLevel | null) => void;
  /** The steps allowed "always on this site" on canvas `id` (src/browser/browserApprovals.ts). */
  setBrowserSiteApprovals: (id: string, approvals: BrowserApproval[]) => void;
  /** How agents act on one site on canvas `id`; null takes the rule away. */
  setBrowserSiteRule: (id: string, host: string, rule: SiteRule | null) => void;
}

export type CanvasRegistryStore = CanvasRegistryState & CanvasRegistryActions;

function seedDefaultCanvas(): CanvasRegistryState {
  const id = generateCanvasId();
  return {
    canvases: [
      {
        id,
        name: DEFAULT_CANVAS_NAME,
        createdAt: Date.now(),
        scene: emptyScene(),
      },
    ],
    activeCanvasId: id,
  };
}

function markDirty() {
  useWorkspaceStore.getState().markDirty();
}

export const useCanvasRegistryStore = create<CanvasRegistryStore>(
  (set, get) => ({
    ...seedDefaultCanvas(),

    hydrate: (canvases, activeCanvasId) => {
      if (canvases.length === 0) {
        set(seedDefaultCanvas());
        return;
      }
      const activeId = canvases.some((c) => c.id === activeCanvasId)
        ? activeCanvasId
        : canvases[0].id;
      set({ canvases, activeCanvasId: activeId });
    },

    syncActiveFromLive: () => {
      const { canvases, activeCanvasId } = get();
      const liveScene = captureLiveCanvasScene({ canvasId: activeCanvasId });
      const next = canvases.map((c) =>
        c.id === activeCanvasId ? { ...c, scene: liveScene } : c,
      );
      set({ canvases: next });
      return next;
    },

    createCanvas: (name) => {
      const { canvases, activeCanvasId } = get();
      const liveScene = captureLiveCanvasScene({
        skipLiveSerialization: true,
        canvasId: activeCanvasId,
      });
      const updatedExisting = canvases.map((c) =>
        c.id === activeCanvasId ? { ...c, scene: liveScene } : c,
      );
      const id = generateCanvasId();
      const finalName = uniqueCanvasName(
        name?.trim() || nextCanvasName(canvases.map((c) => c.name)),
        updatedExisting,
      );
      const fresh: WorkspaceCanvas = {
        id,
        name: finalName,
        createdAt: Date.now(),
        scene: emptyScene(),
      };
      set({
        canvases: [...updatedExisting, fresh],
        activeCanvasId: id,
      });
      applyCanvasSceneToLive(fresh.scene, { fromCanvasId: activeCanvasId });
      markDirty();
      return id;
    },

    renameCanvas: (id, name) => {
      const { canvases } = get();
      const target = canvases.find((c) => c.id === id);
      if (!target) return;
      const others = canvases.filter((c) => c.id !== id);
      const finalName = uniqueCanvasName(name, others);
      if (finalName === target.name) return;
      set({
        canvases: canvases.map((c) =>
          c.id === id ? { ...c, name: finalName } : c,
        ),
      });
      markDirty();
    },

    deleteCanvas: (id) => {
      const { canvases, activeCanvasId } = get();
      if (canvases.length <= 1) return;
      const target = canvases.find((c) => c.id === id);
      const remaining = canvases.filter((c) => c.id !== id);
      const deletedTerminalIds = collectSceneTerminalIds(
        id === activeCanvasId ? captureLiveCanvasScene() : target?.scene,
      );
      if (id !== activeCanvasId) {
        destroyTerminalRuntimesById(deletedTerminalIds, id);
        for (const terminalId of deletedTerminalIds) {
          forgetManagerChat(terminalId);
          if (typeof window !== "undefined") {
            void window.feynest?.terminal?.destroyByTerminal?.(terminalId)?.catch(() => {});
          }
        }
        set({ canvases: remaining });
        markDirty();
        return;
      }
      for (const terminalId of deletedTerminalIds) {
        forgetManagerChat(terminalId);
      }
      const fallback = remaining[0];
      set({ canvases: remaining, activeCanvasId: fallback.id });
      applyCanvasSceneToLive(fallback.scene, {
        destroyExisting: true,
        destroyTerminalIds: deletedTerminalIds,
        deletedCanvasId: id,
      });
      markDirty();
    },

    switchCanvas: (id) => {
      const { canvases, activeCanvasId } = get();
      if (id === activeCanvasId) return;
      const target = canvases.find((c) => c.id === id);
      if (!target) return;
      const liveScene = captureLiveCanvasScene({
        skipLiveSerialization: true,
        canvasId: activeCanvasId,
      });
      const updated = canvases.map((c) =>
        c.id === activeCanvasId ? { ...c, scene: liveScene } : c,
      );
      set({ canvases: updated, activeCanvasId: id });
      applyCanvasSceneToLive(target.scene, { fromCanvasId: activeCanvasId });
      markDirty();
    },

    cycleCanvas: (direction) => {
      const { canvases, activeCanvasId } = get();
      if (canvases.length < 2) return;
      const idx = canvases.findIndex((c) => c.id === activeCanvasId);
      if (idx === -1) return;
      const nextIdx =
        (idx + direction + canvases.length) % canvases.length;
      get().switchCanvas(canvases[nextIdx].id);
    },

    setFrozenAutoApprove: (terminalId, autoApprove) => {
      const { canvases, activeCanvasId } = get();
      const home = canvases.find((c) => c.id !== activeCanvasId && collectSceneTerminalIds(c.scene).includes(terminalId));
      if (!home) return;
      const scene = {
        ...home.scene,
        projects: home.scene.projects.map((p) => ({
          ...p,
          worktrees: p.worktrees.map((w) => ({
            ...w,
            terminals: w.terminals.map((t) => (t.id === terminalId ? { ...t, autoApprove: autoApprove || undefined } : t)),
          })),
        })),
      };
      set({ canvases: canvases.map((c) => (c === home ? { ...c, scene } : c)) });
      markDirty();
    },

    addTerminalToBackgroundCanvas: (canvasId, projectId, worktreeId, terminal, connections) => {
      const { canvases, activeCanvasId } = get();
      if (canvasId === activeCanvasId) return false;
      const home = canvases.find((c) => c.id === canvasId);
      if (!home) return false;
      const { ptyId: _ptyId, status: _status, ...persistedTerminal } = terminal;
      let added = false;
      const nextProjects = home.scene.projects.map((p) => {
        if (p.id !== projectId) return p;
        return {
          ...p,
          worktrees: p.worktrees.map((w) => {
            if (w.id !== worktreeId) return w;
            added = true;
            return {
              ...w,
              terminals: [...w.terminals, persistedTerminal],
            };
          }),
        };
      });
      if (!added) return false;
      const existingConnections: Record<string, ConnectionData> = home.scene.connections ?? {};
      const nextConnections: Record<string, ConnectionData> = { ...existingConnections };
      if (connections && connections.length > 0) {
        for (const conn of connections) {
          nextConnections[conn.id] = conn;
        }
      }
      const scene: SceneDocument = {
        ...home.scene,
        projects: nextProjects,
        ...(Object.keys(nextConnections).length > 0 ? { connections: nextConnections } : {}),
      };
      set({ canvases: canvases.map((c) => (c.id === canvasId ? { ...c, scene } : c)) });
      markDirty();
      return true;
    },

    patchBackgroundTerminal: (canvasId, projectId, worktreeId, terminalId, updater) => {
      const { canvases, activeCanvasId } = get();
      if (canvasId === activeCanvasId) return;
      const home = canvases.find((c) => c.id === canvasId);
      if (!home) return;
      let changed = false;
      const nextProjects = home.scene.projects.map((p) => {
        if (p.id !== projectId) return p;
        return {
          ...p,
          worktrees: p.worktrees.map((w) => {
            if (w.id !== worktreeId) return w;
            return {
              ...w,
              terminals: w.terminals.map((t) => {
                if (t.id !== terminalId) return t;
                const next = updater(t);
                if (next !== t) changed = true;
                return next;
              }),
            };
          }),
        };
      });
      if (!changed) return;
      const scene: SceneDocument = { ...home.scene, projects: nextProjects };
      set({ canvases: canvases.map((c) => (c.id === canvasId ? { ...c, scene } : c)) });
      markDirty();
    },

    removeTerminalFromBackgroundCanvas: (canvasId, terminalId) => {
      const { canvases, activeCanvasId } = get();
      if (canvasId === activeCanvasId) return false;
      const home = canvases.find((c) => c.id === canvasId);
      if (!home) return false;
      let removed = false;
      const nextProjects = home.scene.projects.map((p) => ({
        ...p,
        worktrees: p.worktrees.map((w) => {
          if (!w.terminals.some((t) => t.id === terminalId)) return w;
          removed = true;
          return {
            ...w,
            terminals: w.terminals.filter((t) => t.id !== terminalId),
          };
        }),
      }));
      if (!removed) return false;
      const existingConnections = home.scene.connections ?? {};
      const nextConnections: Record<string, ConnectionData> = {};
      for (const [id, conn] of Object.entries(existingConnections)) {
        if (
          (conn.from.kind === "terminal" && conn.from.id === terminalId) ||
          (conn.to.kind === "terminal" && conn.to.id === terminalId)
        ) {
          continue;
        }
        nextConnections[id] = conn;
      }
      const scene: SceneDocument = {
        ...home.scene,
        projects: nextProjects,
        connections: nextConnections,
      };
      set({ canvases: canvases.map((c) => (c.id === canvasId ? { ...c, scene } : c)) });
      markDirty();
      return true;
    },

    syncBackgroundWorktrees: (canvasId, projectPath, worktrees) => {
      const { canvases, activeCanvasId } = get();
      if (canvasId === activeCanvasId) return;
      const home = canvases.find((c) => c.id === canvasId);
      if (!home) return;
      let changed = false;
      const nextProjects = home.scene.projects.map((project) => {
        if (project.path !== projectPath) return project;
        const existingByPath = new Map(project.worktrees.map((w) => [w.path, w]));
        const synced = worktrees.map((wt) => {
          const existing = existingByPath.get(wt.path);
          if (!existing) {
            return {
              id: generateId(),
              name: wt.branch,
              path: wt.path,
              isPrimary: wt.isPrimary,
              terminals: [],
            };
          }
          if (existing.name === wt.branch && existing.isPrimary === wt.isPrimary) {
            return existing;
          }
          return { ...existing, name: wt.branch, isPrimary: wt.isPrimary };
        });
        if (!synced.some((w) => w.path === project.path)) {
          const existingMain = existingByPath.get(project.path);
          if (existingMain) synced.unshift(existingMain);
        }
        if (
          synced.length === project.worktrees.length &&
          synced.every((worktree, index) => worktree === project.worktrees[index])
        ) {
          return project;
        }
        changed = true;
        return { ...project, worktrees: synced };
      });
      if (!changed) return;
      const scene: SceneDocument = { ...home.scene, projects: nextProjects };
      set({ canvases: canvases.map((c) => (c.id === canvasId ? { ...c, scene } : c)) });
      markDirty();
    },

    setWorkspaceManager: (id, terminalId) => {
      const { canvases } = get();
      if (!canvases.some((c) => c.id === id)) return;
      const previous =
        canvases.find((c) => c.id === id)?.workspaceManagerTerminalId ?? null;
      set({
        canvases: canvases.map((c) =>
          c.id === id
            ? { ...c, workspaceManagerTerminalId: terminalId }
            : c,
        ),
      });
      markDirty();

      // Recorded here, not at the call sites: the pill and the __tcApi surface
      // both land on this action, and only the latter used to record — so
      // assigning the role the normal way (through the pill) left no trace at
      // all. One choke point is the whole reason both now do.
      if (previous !== terminalId) {
        recordManagerRoleChange(id, terminalId);
      }
    },

    setAgentDefaultIdentity: (id, identityId) => {
      const { canvases } = get();
      if (!canvases.some((c) => c.id === id)) return;
      set({
        canvases: canvases.map((c) =>
          c.id === id ? { ...c, agentDefaultIdentityId: identityId } : c,
        ),
      });
      markDirty();
    },

    noteAgentNames: (id, names) => {
      const { canvases } = get();
      const canvas = canvases.find((c) => c.id === id);
      if (!canvas) return;
      const used = canvas.agentNamesUsed ?? [];
      const known = new Set(used.map((n) => n.toLowerCase()));
      const added = names.filter((n) => n && !known.has(n.toLowerCase()) && (known.add(n.toLowerCase()), true));
      if (added.length === 0) return;
      set({
        canvases: canvases.map((c) =>
          c.id === id ? { ...c, agentNamesUsed: [...used, ...added] } : c,
        ),
      });
      markDirty();
    },

    setBrowserAgentLevel: (id, level) => {
      const { canvases } = get();
      const canvas = canvases.find((c) => c.id === id);
      if (!canvas || (canvas.browserAgentLevel ?? null) === level) return;
      set({
        canvases: canvases.map((c) => {
          if (c.id !== id) return c;
          const { browserAgentLevel: _was, ...rest } = c;
          return level ? { ...rest, browserAgentLevel: level } : rest;
        }),
      });
      markDirty();
    },

    setBrowserAgentLevelFor: (id, terminalId, level) => {
      const { canvases } = get();
      const canvas = canvases.find((c) => c.id === id);
      if (!canvas || (canvas.browserAgentLevels?.[terminalId] ?? null) === level) return;
      set({
        canvases: canvases.map((c) => {
          if (c.id !== id) return c;
          const { [terminalId]: _was, ...others } = c.browserAgentLevels ?? {};
          const levels = level ? { ...others, [terminalId]: level } : others;
          const { browserAgentLevels: _old, ...rest } = c;
          return Object.keys(levels).length ? { ...rest, browserAgentLevels: levels } : rest;
        }),
      });
      markDirty();
    },

    setBrowserSiteApprovals: (id, approvals) => {
      const { canvases } = get();
      if (!canvases.some((c) => c.id === id)) return;
      set({
        canvases: canvases.map((c) => {
          if (c.id !== id) return c;
          const { browserSiteApprovals: _old, ...rest } = c;
          return approvals.length ? { ...rest, browserSiteApprovals: approvals } : rest;
        }),
      });
      markDirty();
    },

    setBrowserSiteRule: (id, host, rule) => {
      const { canvases } = get();
      const canvas = canvases.find((c) => c.id === id);
      if (!canvas || (!rule && !canvas.browserSiteRules?.[host])) return;
      set({
        canvases: canvases.map((c) => {
          if (c.id !== id) return c;
          const { [host]: _was, ...others } = c.browserSiteRules ?? {};
          const rules = rule ? { ...others, [host]: rule } : others;
          const { browserSiteRules: _old, ...rest } = c;
          return Object.keys(rules).length ? { ...rest, browserSiteRules: rules } : rest;
        }),
      });
      markDirty();
    },
  }),
);

export function getActiveCanvas(): WorkspaceCanvas {
  const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
  return (
    canvases.find((c) => c.id === activeCanvasId) ?? canvases[0]
  );
}

/** Terminal id currently holding the workspace manager role for a canvas
 * (defaults to the active canvas), or null if unassigned. */
export function getWorkspaceManagerTerminalId(canvasId?: string): string | null {
  const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
  const targetId = canvasId ?? activeCanvasId;
  const canvas = canvases.find((c) => c.id === targetId);
  return canvas?.workspaceManagerTerminalId ?? null;
}

/**
 * This canvas's agent profile default, in three states: a string is the
 * answer, `null` means asked and dismissed, and `undefined` means never
 * asked — which is what makes the prompt appear. Do not collapse the last two
 * with `?? null`; dismissing would then re-ask forever.
 */
export function getAgentDefaultIdentityId(
  canvasId?: string,
): string | null | undefined {
  const { canvases, activeCanvasId } = useCanvasRegistryStore.getState();
  const targetId = canvasId ?? activeCanvasId;
  const canvas = canvases.find((c) => c.id === targetId);
  if (!canvas || !("agentDefaultIdentityId" in canvas)) return undefined;
  return canvas.agentDefaultIdentityId;
}

/** The canvas (if any) whose workspace manager is `terminalId`. Used to
 * gate PM-only API routes without the caller having to know which canvas
 * it belongs to. */
export function findCanvasByWorkspaceManager(
  terminalId: string,
): WorkspaceCanvas | null {
  const { canvases } = useCanvasRegistryStore.getState();
  return (
    canvases.find((c) => c.workspaceManagerTerminalId === terminalId) ?? null
  );
}
