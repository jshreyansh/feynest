/**
 * Main-Process Unmounted Workdesk Registry (Phase 3).
 *
 * Keeps an authoritative catalog of every local workdesk, its folder roots,
 * and its Manager's launch specification in Electron main, hydrated from
 * persisted workspace snapshots and live updates. This allows cross-workdesk
 * links and schedules to wake a partner workdesk's Manager directly in
 * `ChatEngine` even when that workdesk's React canvas tab is not mounted.
 */

import type { ChatAgent } from "./manager-chat/chat-engine";

export interface WorkdeskManagerSpec {
  terminalId: string;
  agent: ChatAgent;
  cwd: string;
  sessionId: string | null;
  fullAccess?: boolean;
  profileId?: string;
  customAgentId?: string;
  accountId?: string;
}

export interface RegisteredWorkdesk {
  id: string;
  name: string;
  managerId: string | null;
  managerSpec: WorkdeskManagerSpec | null;
  folderPaths: string[];
  updatedAt: number;
}

const VALID_CHAT_AGENTS = new Set<string>(["claude", "codex", "opencode", "antigravity", "custom"]);

function asChatAgent(raw: unknown): ChatAgent | null {
  if (typeof raw !== "string") return null;
  return VALID_CHAT_AGENTS.has(raw) ? (raw as ChatAgent) : null;
}

function readCanvasProjects(canvas: Record<string, unknown>): Record<string, unknown>[] {
  const scene = canvas.scene && typeof canvas.scene === "object" ? (canvas.scene as Record<string, unknown>) : null;
  const list = Array.isArray(scene?.projects)
    ? scene.projects
    : Array.isArray(canvas.projects)
      ? canvas.projects
      : [];
  return list.filter((p): p is Record<string, unknown> => !!p && typeof p === "object");
}

function extractManagerSpec(
  canvas: Record<string, unknown>,
  managerId: string | null,
): { managerSpec: WorkdeskManagerSpec | null; folderPaths: string[] } {
  const folderPaths: string[] = [];
  let managerSpec: WorkdeskManagerSpec | null = null;

  for (const project of readCanvasProjects(canvas)) {
    if (typeof project.path === "string" && project.path.trim()) {
      folderPaths.push(project.path.trim());
    }
    const worktrees = Array.isArray(project.worktrees) ? project.worktrees : [];
    for (const wt of worktrees) {
      if (!wt || typeof wt !== "object") continue;
      const wtRec = wt as Record<string, unknown>;
      const wtPath = typeof wtRec.path === "string" && wtRec.path.trim()
        ? wtRec.path.trim()
        : typeof project.path === "string"
          ? project.path.trim()
          : "";
      if (wtPath && !folderPaths.includes(wtPath)) folderPaths.push(wtPath);

      if (!managerId || managerSpec) continue;
      const terminals = Array.isArray(wtRec.terminals) ? wtRec.terminals : [];
      for (const term of terminals) {
        if (!term || typeof term !== "object") continue;
        const t = term as Record<string, unknown>;
        if (t.id !== managerId) continue;
        const agent = asChatAgent(t.type);
        if (!agent || !wtPath) continue;
        managerSpec = {
          terminalId: managerId,
          agent,
          cwd: wtPath,
          sessionId: typeof t.sessionId === "string" && t.sessionId.trim() ? t.sessionId.trim() : null,
          ...(typeof t.autoApprove === "boolean" ? { fullAccess: t.autoApprove } : {}),
          ...(typeof t.profileId === "string" && t.profileId.trim() ? { profileId: t.profileId.trim() } : {}),
          ...(typeof t.customAgentId === "string" && t.customAgentId.trim() ? { customAgentId: t.customAgentId.trim() } : {}),
          ...(typeof t.accountId === "string" && t.accountId.trim() ? { accountId: t.accountId.trim() } : {}),
        };
      }
    }
  }

  return { managerSpec, folderPaths };
}

export interface WorkdeskRegistryDeps {
  loadSnapshot: () => unknown;
  now?: () => number;
}

export class WorkdeskRegistry {
  private readonly entries = new Map<string, RegisteredWorkdesk>();
  private readonly liveSessionIds = new Map<string, string>();
  private readonly now: () => number;
  private hydrated = false;

  constructor(private readonly deps: WorkdeskRegistryDeps) {
    this.now = deps.now ?? Date.now;
  }

  private snapshot(): RegisteredWorkdesk[] {
    return [...this.entries.values()].map((e) => structuredClone(e));
  }

  /** Re-reads saved workspace canvases into the main-process catalog. */
  refresh(): RegisteredWorkdesk[] {
    const raw = this.deps.loadSnapshot();
    const state = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
    const workspace =
      state?.workspace && typeof state.workspace === "object"
        ? (state.workspace as Record<string, unknown>)
        : state;
    const canvases = Array.isArray(workspace?.canvases) ? workspace.canvases : [];
    const seen = new Set<string>();
    const at = this.now();

    for (const item of canvases) {
      if (!item || typeof item !== "object") continue;
      const c = item as Record<string, unknown>;
      if (typeof c.id !== "string" || !c.id.trim()) continue;
      const id = c.id.trim();
      seen.add(id);
      const scene = c.scene && typeof c.scene === "object" ? (c.scene as Record<string, unknown>) : null;
      const managerId =
        typeof c.workspaceManagerTerminalId === "string" && c.workspaceManagerTerminalId.trim()
          ? c.workspaceManagerTerminalId.trim()
          : typeof scene?.workspaceManagerTerminalId === "string" && scene.workspaceManagerTerminalId.trim()
            ? scene.workspaceManagerTerminalId.trim()
            : null;
      const name = typeof c.name === "string" && c.name.trim() ? c.name.trim() : id;
      const { managerSpec, folderPaths } = extractManagerSpec(c, managerId);
      const prev = this.entries.get(id);
      const baseSpec = managerSpec ?? (prev?.managerId === managerId ? prev.managerSpec : null);
      const liveSession = managerId ? this.liveSessionIds.get(managerId) : undefined;
      const mergedSpec = baseSpec
        ? { ...baseSpec, ...(liveSession ? { sessionId: liveSession } : {}) }
        : null;
      this.entries.set(id, {
        id,
        name,
        managerId,
        managerSpec: mergedSpec,
        folderPaths,
        updatedAt: at,
      });
    }

    for (const existingId of [...this.entries.keys()]) {
      if (!seen.has(existingId)) this.entries.delete(existingId);
    }

    this.hydrated = true;
    return this.snapshot();
  }

  /** Updates live manager runtime info (e.g. newly captured sessionId or newly started manager). */
  noteManagerLive(workdeskId: string, spec: WorkdeskManagerSpec): void {
    const prev = this.entries.get(workdeskId);
    const at = this.now();
    this.entries.set(workdeskId, {
      id: workdeskId,
      name: prev?.name ?? workdeskId,
      managerId: spec.terminalId,
      managerSpec: { ...spec },
      folderPaths: prev?.folderPaths ?? [spec.cwd],
      updatedAt: at,
    });
  }

  /** Updates a known manager's sessionId without needing its workdesk id. */
  noteSessionId(terminalId: string, sessionId: string): void {
    this.liveSessionIds.set(terminalId, sessionId);
    for (const entry of this.entries.values()) {
      if (entry.managerId === terminalId && entry.managerSpec) {
        entry.managerSpec = { ...entry.managerSpec, sessionId };
        entry.updatedAt = this.now();
      }
    }
  }

  list(): RegisteredWorkdesk[] {
    if (!this.hydrated) return this.refresh();
    return this.snapshot();
  }

  get(workdeskId: string): RegisteredWorkdesk | null {
    this.refresh();
    const entry = this.entries.get(workdeskId);
    return entry ? structuredClone(entry) : null;
  }

  findByManagerId(terminalId: string): RegisteredWorkdesk | null {
    this.refresh();
    for (const entry of this.entries.values()) {
      if (entry.managerId === terminalId) return structuredClone(entry);
    }
    return null;
  }

  getManagerSpec(workdeskId: string): WorkdeskManagerSpec | null {
    return this.get(workdeskId)?.managerSpec ?? null;
  }
}
