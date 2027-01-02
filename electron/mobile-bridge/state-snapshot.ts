/**
 * Pure, zero-Electron main-process snapshot extractor & cache for Feynest Mobile.
 *
 * Mirrors `window.__tcApi.mobileManagers()`, `mobileWorkdesks()`, and
 * `mobileNotes(workdeskId)` in `src/App.tsx` 1:1 from persisted `state.json`
 * so paired phones keep seeing every workdesk, manager, running agent, and note
 * even when the desktop BrowserWindow is closed, disposed, or not yet mounted.
 *
 * Security invariant:
 * - `managers`, `workdesks`, and `notesByWorkdesk` NEVER contain raw filesystem
 *   paths (`project.path`, `worktree.path`, `cwd`).
 * - `terminalSpecs` holds main-process-only launch metadata (including `cwd`)
 *   for headless `startChat(terminalId)` and MUST NEVER be serialized over the
 *   mobile wire protocol.
 */

import { agentSupportsChat, findAgentAdapter, isAgentTerminalType } from "../../shared/agent-adapters";
import type { MobileFolder, MobileNoteSummary } from "../../shared/mobile-protocol";

export const MOBILE_NOTES_MAX = 60;
export const MOBILE_NOTE_TITLE_MAX = 120;
export const MOBILE_NOTE_PREVIEW_MAX = 180;
export const MOBILE_NOTE_BODY_MAX = 12_000;

/** Matches the shape returned by `window.__tcApi.mobileManagers()` (consumed by `managersFrom`). */
export interface MobileManagerSnapshot {
  terminalId: string;
  workdeskId: string;
  workdeskName: string;
  name: string;
  type: string;
  chat: boolean;
}

/** Matches a thread entry returned by `window.__tcApi.mobileWorkdesks()` (consumed by `workdesksFrom`). */
export interface MobileThreadSnapshot {
  terminalId: string;
  name: string;
  type: string;
  chat: boolean;
  canChat: boolean;
  isManager: boolean;
  parentTerminalId?: string;
  origin?: "agent" | "user";
  folderId: string;
  folderName: string;
}

/** Matches the shape returned by `window.__tcApi.mobileWorkdesks()` (consumed by `workdesksFrom`). */
export interface MobileWorkdeskSnapshot {
  workdeskId: string;
  name: string;
  active: boolean;
  managerId: string | null;
  folders: MobileFolder[];
  threads: MobileThreadSnapshot[];
  noteCount: number;
}

/** Alias matching `MobileNoteSummary` (returned by `window.__tcApi.mobileNotes(workdeskId)`). */
export type MobileNoteSnapshot = MobileNoteSummary;

/**
 * Main-process-ONLY launch spec for starting/resuming a chat headlessly when
 * the BrowserWindow is closed. NEVER serialize or send over the mobile wire.
 */
export interface SavedTerminalLaunchSpec {
  terminalId: string;
  workdeskId: string;
  folderId: string;
  cwd: string;
  type: string;
  customAgentId?: string;
  chatMode: boolean;
  canChat: boolean;
  title: string;
  sessionId: string | null;
  profileId?: string;
  accountId?: string;
  autoApprove?: boolean;
}

export interface MobileStateSnapshot {
  managers: MobileManagerSnapshot[];
  workdesks: MobileWorkdeskSnapshot[];
  notesByWorkdesk: Record<string, MobileNoteSnapshot[]>;
  terminalSpecs: Map<string, SavedTerminalLaunchSpec>;
}

export interface ExtractMobileSnapshotOptions {
  /**
   * Optional main-process resolver for custom ACP agents (`type === "custom"`).
   * Matches `hasChatMode(type, customAgentId)` in `src/actions/managerChatMode.ts`.
   */
  customAgentSupportsChat?: (customAgentId: string) => boolean;
}

export type MobileSnapshotSource = "renderer" | "persisted" | "empty";

export interface MobileSnapshotCacheOptions extends ExtractMobileSnapshotOptions {
  /** Loads the persisted `state.json` document on demand (e.g. `() => statePersistence.load()`). */
  loadPersistedState?: () => unknown | null;
  /** Clock override for tests. */
  now?: () => number;
}

export interface RendererSnapshotUpdate {
  managers?: unknown;
  workdesks?: unknown;
  notes?: { workdeskId: string; list: unknown };
}

export interface RendererSnapshotUpdateOptions {
  /** Only set true when caller verified the renderer is live & hydrated with 0 managers. */
  allowEmptyManagers?: boolean;
  /** Only set true when caller verified the renderer is live & hydrated with 0 notes for this workdesk. */
  allowEmptyNotes?: boolean;
}

// ── Pure helpers ────────────────────────────────────────────────────

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function agentShortName(type: string): string {
  const shown = findAgentAdapter(type)?.displayName ?? type;
  return shown.replace(/\s+(?:Code|CLI)$/i, "") || type;
}

function resolveAgentName(terminal: {
  type: string;
  title: string;
  customTitle?: string;
  agentName?: string;
}): string {
  const custom = terminal.customTitle?.trim();
  if (custom) return custom;
  if (isAgentTerminalType(terminal.type)) {
    const named = terminal.agentName?.trim();
    if (named) return named;
    if (findAgentAdapter(terminal.type)) return agentShortName(terminal.type);
  }
  return terminal.title.trim() || "Agent";
}

function supportsChatMode(
  type: string,
  customAgentId: string | undefined,
  chatMode: boolean,
  customAgentSupportsChat?: (customAgentId: string) => boolean,
): boolean {
  if (agentSupportsChat(type)) return true;
  if (type === "custom" && customAgentId) {
    if (customAgentSupportsChat) return customAgentSupportsChat(customAgentId) === true;
    // Without a registry lookup, trust persisted chatMode or official ACP registry prefix.
    return chatMode || customAgentId.startsWith("acp:");
  }
  return false;
}

/**
 * Strips raw absolute filesystem paths if a malformed project/worktree name
 * ever contained one (e.g. `/Users/alice/repo` or `C:\Users\alice\repo`),
 * while preserving ordinary names and branch labels like `feat/mobile`.
 */
function sanitizeFolderLabel(raw: unknown, fallback: string): string {
  const text = nonEmptyString(raw);
  if (!text) return fallback;
  const looksLikeAbsolutePath =
    text.startsWith("/") ||
    text.startsWith("~/") ||
    text.startsWith("\\") ||
    /^[A-Za-z]:[\\/]/.test(text);
  if (!looksLikeAbsolutePath) return text;
  const parts = text.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || fallback;
}

/**
 * Sanitizes compound `"Project · Worktree"` folder labels segment-by-segment so
 * embedded absolute paths (e.g. `"payments · /Users/secret/wt"` or
 * `"/Users/secret/payments · feat/mobile"`) never leak while branch slashes stay intact.
 */
export function sanitizeCompoundFolderLabel(raw: unknown, fallback: string): string {
  const text = nonEmptyString(raw);
  if (!text) return fallback;
  if (!text.includes(" · ")) {
    return sanitizeFolderLabel(text, fallback);
  }
  const segments = text
    .split(" · ")
    .map((segment) => sanitizeFolderLabel(segment, ""))
    .filter(Boolean);
  return segments.length > 0 ? segments.join(" · ") : fallback;
}

function extractNoteTitle(text: string): string {
  const line = text.split("\n").find((l) => l.trim());
  return line ? line.trim().replace(/^#+\s*/, "").slice(0, MOBILE_NOTE_TITLE_MAX) : "Note";
}

function extractNotesFromBoard(workdeskId: string, boardRaw: unknown): {
  noteCount: number;
  notes: MobileNoteSnapshot[];
} {
  if (!Array.isArray(boardRaw)) return { noteCount: 0, notes: [] };
  const stickies: Array<{ id: string; text: string }> = [];
  for (const el of boardRaw) {
    const obj = asObject(el);
    if (!obj || obj.type !== "sticky") continue;
    const id = nonEmptyString(obj.id);
    if (!id) continue;
    const text = typeof obj.text === "string" ? obj.text : "";
    stickies.push({ id, text });
  }
  const notes: MobileNoteSnapshot[] = stickies.slice(0, MOBILE_NOTES_MAX).map((n) => ({
    id: n.id,
    workdeskId,
    title: extractNoteTitle(n.text).slice(0, MOBILE_NOTE_TITLE_MAX),
    preview: n.text.replace(/\s+/g, " ").trim().slice(0, MOBILE_NOTE_PREVIEW_MAX),
    body: n.text.slice(0, MOBILE_NOTE_BODY_MAX),
  }));
  return { noteCount: stickies.length, notes };
}

function emptySnapshot(): MobileStateSnapshot {
  return {
    managers: [],
    workdesks: [],
    notesByWorkdesk: {},
    terminalSpecs: new Map(),
  };
}

/**
 * Extracts a complete, wire-safe mobile snapshot from persisted `state.json`
 * (or any in-memory snapshot matching `WorkspaceSnapshot`).
 *
 * Parity with `src/App.tsx`:
 * - Multi-canvas (`workspace.canvases` + `workspace.activeCanvasId`) and legacy
 *   single-scene (`scene` / `projects`) documents.
 * - Skips stashed terminals (`terminal.stashed === true`).
 * - Matches `mobileManagers()`, `mobileWorkdesks()`, `mobileNotes(workdeskId)`.
 * - Keeps `terminalSpecs` strictly internal (never copied into wire objects).
 */
export function extractMobileSnapshotFromState(
  rawState: unknown,
  options: ExtractMobileSnapshotOptions = {},
): MobileStateSnapshot {
  const doc = asObject(rawState);
  if (!doc) return emptySnapshot();

  const workspace = asObject(doc.workspace);
  const rawCanvases = Array.isArray(workspace?.canvases) ? workspace.canvases : null;
  const activeCanvasId = nonEmptyString(workspace?.activeCanvasId) ?? null;

  interface NormalizedCanvas {
    id: string;
    name: string;
    active: boolean;
    managerId: string | null;
    scene: Record<string, unknown> | null;
  }

  const canvases: NormalizedCanvas[] = [];
  if (rawCanvases && rawCanvases.length > 0) {
    for (const item of rawCanvases) {
      const c = asObject(item);
      if (!c) continue;
      const id = nonEmptyString(c.id);
      if (!id) continue;
      const isActive = activeCanvasId !== null && id === activeCanvasId;
      const canvasScene = asObject(c.scene) ?? (isActive ? asObject(doc.scene) : null);
      canvases.push({
        id,
        name: nonEmptyString(c.name) ?? "Workdesk",
        active: isActive,
        managerId: nonEmptyString(c.workspaceManagerTerminalId) ?? null,
        scene: canvasScene,
      });
    }
  } else {
    // Legacy v2 / single-scene fallback when `workspace.canvases` is absent.
    const topScene = asObject(doc.scene);
    const legacyProjects = Array.isArray(doc.projects) ? doc.projects : null;
    if (topScene || legacyProjects) {
      canvases.push({
        id: "default",
        name: "Default",
        active: true,
        managerId: null,
        scene: topScene ?? { projects: legacyProjects },
      });
    }
  }

  if (canvases.length === 0) return emptySnapshot();

  const managers: MobileManagerSnapshot[] = [];
  const workdesks: MobileWorkdeskSnapshot[] = [];
  const notesByWorkdesk: Record<string, MobileNoteSnapshot[]> = {};
  const terminalSpecs = new Map<string, SavedTerminalLaunchSpec>();

  for (const canvas of canvases) {
    const rawProjects = Array.isArray(canvas.scene?.projects) ? canvas.scene!.projects : [];
    const folders: MobileFolder[] = [];
    const threads: MobileThreadSnapshot[] = [];
    const folderByPath = new Map<string, { folderId: string; folderName: string }>();
    let managerEntry: MobileManagerSnapshot | null = null;

    for (const rawProject of rawProjects) {
      const project = asObject(rawProject);
      if (!project) continue;
      const projectId = nonEmptyString(project.id);
      if (!projectId) continue;
      const projectName = sanitizeFolderLabel(project.name, "Folder");
      const rawWorktrees = Array.isArray(project.worktrees) ? project.worktrees : [];

      for (const rawWorktree of rawWorktrees) {
        const worktree = asObject(rawWorktree);
        if (!worktree) continue;
        const worktreeId = nonEmptyString(worktree.id);
        if (!worktreeId) continue;
        const pathKey = typeof worktree.path === "string" ? worktree.path.replace(/\/+$/, "") : "";
        const existingFolder = pathKey ? folderByPath.get(pathKey) : undefined;
        const folderId = existingFolder?.folderId ?? `${projectId}:${worktreeId}`;
        const rawWorktreeName = nonEmptyString(worktree.name);
        const safeWorktreeName = rawWorktreeName ? sanitizeFolderLabel(rawWorktreeName, "") : "";
        const isPrimary =
          worktree.isPrimary === true ||
          safeWorktreeName === "main" ||
          rawWorktrees.length === 1;
        const folderName =
          existingFolder?.folderName ?? (safeWorktreeName && !isPrimary ? `${projectName} · ${safeWorktreeName}` : projectName);

        if (pathKey) folderByPath.set(pathKey, { folderId, folderName });
        if (!existingFolder && !folders.some(f => f.folderId === folderId)) folders.push({
          folderId,
          projectName,
          ...(safeWorktreeName && !isPrimary ? { worktreeName: safeWorktreeName } : {}),
          isPrimary,
        });

        const worktreeCwd = typeof worktree.path === "string" ? worktree.path : "";
        const rawTerminals = Array.isArray(worktree.terminals) ? worktree.terminals : [];

        for (const rawTerminal of rawTerminals) {
          const terminal = asObject(rawTerminal);
          if (!terminal) continue;
          if (terminal.stashed === true) continue;
          const terminalId = nonEmptyString(terminal.id);
          if (!terminalId) continue;

          const type = nonEmptyString(terminal.type) ?? "shell";
          const title = typeof terminal.title === "string" ? terminal.title : "";
          const customTitle = nonEmptyString(terminal.customTitle);
          const agentName = nonEmptyString(terminal.agentName);
          const customAgentId = nonEmptyString(terminal.customAgentId);
          const chatMode = terminal.chatMode === true;
          const isManager = canvas.managerId !== null && terminalId === canvas.managerId;
          const canChat = supportsChatMode(type, customAgentId, chatMode, options.customAgentSupportsChat);
          const resolvedName = resolveAgentName({ type, title, customTitle, agentName });

          // Record main-process-only launch spec for every non-stashed terminal.
          terminalSpecs.set(terminalId, {
            terminalId,
            workdeskId: canvas.id,
            folderId,
            cwd: worktreeCwd,
            type,
            ...(customAgentId ? { customAgentId } : {}),
            chatMode,
            canChat,
            title: resolvedName,
            sessionId: nonEmptyString(terminal.sessionId) ?? null,
            ...(nonEmptyString(terminal.profileId) ? { profileId: nonEmptyString(terminal.profileId) } : {}),
            ...(nonEmptyString(terminal.accountId) ? { accountId: nonEmptyString(terminal.accountId) } : {}),
            ...(typeof terminal.autoApprove === "boolean" ? { autoApprove: terminal.autoApprove } : {}),
          });

          if (isManager && !managerEntry) {
            managerEntry = {
              terminalId,
              workdeskId: canvas.id,
              workdeskName: canvas.name,
              name: resolvedName,
              type,
              chat: chatMode,
            };
          }

          const isAgent =
            chatMode ||
            isManager ||
            Boolean(findAgentAdapter(type)) ||
            (type === "custom" && Boolean(customAgentId));
          if (!isAgent) continue;

          const parentTerminalId = nonEmptyString(terminal.parentTerminalId);
          const origin = terminal.origin === "agent" || terminal.origin === "user" ? terminal.origin : undefined;

          threads.push({
            terminalId,
            name: resolvedName,
            type,
            chat: chatMode,
            canChat,
            isManager,
            ...(parentTerminalId ? { parentTerminalId } : {}),
            ...(origin ? { origin } : {}),
            folderId,
            folderName,
          });
        }
      }
    }

    if (managerEntry) {
      managers.push(managerEntry);
    }

    const { noteCount, notes } = extractNotesFromBoard(canvas.id, canvas.scene?.board);
    notesByWorkdesk[canvas.id] = notes;

    workdesks.push({
      workdeskId: canvas.id,
      name: canvas.name,
      active: canvas.active,
      managerId: canvas.managerId,
      folders,
      threads,
      noteCount,
    });
  }

  // Match canvasRegistryStore.hydrate: if activeCanvasId was missing/stale, default first workdesk active.
  if (workdesks.length > 0 && !workdesks.some((w) => w.active)) {
    workdesks[0]!.active = true;
  }

  return {
    managers,
    workdesks,
    notesByWorkdesk,
    terminalSpecs,
  };
}

// ── Renderer payload sanitizers (defensive against malformed/extra fields) ──

function sanitizeRendererManagers(raw: unknown): MobileManagerSnapshot[] | null {
  if (!Array.isArray(raw)) return null;
  const out: MobileManagerSnapshot[] = [];
  for (const item of raw) {
    const m = asObject(item);
    if (!m) continue;
    const terminalId = nonEmptyString(m.terminalId);
    const workdeskId = nonEmptyString(m.workdeskId);
    if (!terminalId || !workdeskId) continue;
    out.push({
      terminalId,
      workdeskId,
      workdeskName: nonEmptyString(m.workdeskName) ?? "Workdesk",
      name: nonEmptyString(m.name) ?? "Manager",
      type: nonEmptyString(m.type) ?? "shell",
      chat: m.chat === true,
    });
  }
  return out;
}

function sanitizeRendererWorkdesks(raw: unknown): MobileWorkdeskSnapshot[] | null {
  if (!Array.isArray(raw)) return null;
  const out: MobileWorkdeskSnapshot[] = [];
  for (const item of raw) {
    const w = asObject(item);
    if (!w) continue;
    const workdeskId = nonEmptyString(w.workdeskId);
    if (!workdeskId) continue;
    const name = nonEmptyString(w.name) ?? "Workdesk";
    const managerId = nonEmptyString(w.managerId) ?? null;

    const folders: MobileFolder[] = [];
    const folderNameById = new Map<string, string>();
    if (Array.isArray(w.folders)) {
      for (const f of w.folders) {
        const fo = asObject(f);
        if (!fo) continue;
        const folderId = nonEmptyString(fo.folderId);
        if (!folderId || folders.some(f => f.folderId === folderId)) continue;
        const projectName = sanitizeFolderLabel(fo.projectName, "Folder");
        const worktreeName = fo.worktreeName !== undefined ? sanitizeFolderLabel(fo.worktreeName, "") : "";
        const isPrimary = fo.isPrimary === true;
        folders.push({
          folderId,
          projectName,
          ...(worktreeName ? { worktreeName } : {}),
          isPrimary,
        });
        folderNameById.set(
          folderId,
          worktreeName && !isPrimary ? `${projectName} · ${worktreeName}` : projectName,
        );
      }
    }

    const threads: MobileThreadSnapshot[] = [];
    if (Array.isArray(w.threads)) {
      for (const t of w.threads) {
        const to = asObject(t);
        if (!to) continue;
        const terminalId = nonEmptyString(to.terminalId);
        if (!terminalId) continue;
        const type = nonEmptyString(to.type) ?? "shell";
        const parentTerminalId = nonEmptyString(to.parentTerminalId);
        const origin = to.origin === "agent" || to.origin === "user" ? to.origin : undefined;
        const folderId = nonEmptyString(to.folderId) ?? "";
        const fallbackFolderName = (folderId && folderNameById.get(folderId)) || "Folder";
        threads.push({
          terminalId,
          name: nonEmptyString(to.name) ?? "Agent",
          type,
          chat: to.chat === true,
          canChat: to.canChat === true,
          isManager: to.isManager === true || terminalId === managerId,
          ...(parentTerminalId ? { parentTerminalId } : {}),
          ...(origin ? { origin } : {}),
          folderId,
          folderName: sanitizeCompoundFolderLabel(to.folderName, fallbackFolderName),
        });
      }
    }

    out.push({
      workdeskId,
      name,
      active: w.active === true,
      managerId,
      folders,
      threads,
      noteCount: typeof w.noteCount === "number" && Number.isFinite(w.noteCount) ? Math.max(0, Math.floor(w.noteCount)) : 0,
    });
  }
  return out;
}

function sanitizeRendererNotes(workdeskId: string, raw: unknown): MobileNoteSnapshot[] | null {
  if (!Array.isArray(raw)) return null;
  const out: MobileNoteSnapshot[] = [];
  for (const item of raw.slice(0, MOBILE_NOTES_MAX)) {
    const n = asObject(item);
    if (!n) continue;
    const id = nonEmptyString(n.id);
    if (!id) continue;
    const title = (typeof n.title === "string" && n.title.trim() ? n.title.trim() : "Note").slice(0, MOBILE_NOTE_TITLE_MAX);
    const body = typeof n.body === "string" ? n.body.slice(0, MOBILE_NOTE_BODY_MAX) : "";
    const preview =
      typeof n.preview === "string"
        ? n.preview.slice(0, MOBILE_NOTE_PREVIEW_MAX)
        : body.replace(/\s+/g, " ").trim().slice(0, MOBILE_NOTE_PREVIEW_MAX);
    out.push({
      id,
      workdeskId,
      title,
      preview,
      body,
    });
  }
  return out;
}

function cloneManagers(list: readonly MobileManagerSnapshot[]): MobileManagerSnapshot[] {
  return list.map((m) => ({ ...m }));
}

function cloneWorkdesks(list: readonly MobileWorkdeskSnapshot[]): MobileWorkdeskSnapshot[] {
  return list.map((w) => ({
    ...w,
    folders: w.folders.map((f) => ({ ...f })),
    threads: w.threads.map((t) => ({ ...t })),
  }));
}

function cloneNotes(list: readonly MobileNoteSnapshot[] | undefined): MobileNoteSnapshot[] {
  return list ? list.map((n) => ({ ...n })) : [];
}

/**
 * Holds the latest live renderer-supplied mobile snapshot while the window is
 * open, and seamlessly falls back to `extractMobileSnapshotFromState(loadPersistedState())`
 * whenever the window is closed, destroyed, crashed, or not yet hydrated.
 *
 * Critical invariant: a closing/destroyed/unmounted renderer returning `[]`
 * NEVER overwrites a valid non-empty cached snapshot.
 */
export class MobileSnapshotCache {
  private managers: MobileManagerSnapshot[] = [];
  private workdesks: MobileWorkdeskSnapshot[] = [];
  private notesByWorkdesk: Record<string, MobileNoteSnapshot[]> = {};
  private terminalSpecs = new Map<string, SavedTerminalLaunchSpec>();
  private headlessChatOverrides = new Map<string, boolean>();
  private source: MobileSnapshotSource = "empty";
  private updatedAt: number | null = null;
  private hydratedFromDisk = false;

  constructor(private readonly options: MobileSnapshotCacheOptions = {}) {}

  private now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  getSource(): MobileSnapshotSource {
    return this.source;
  }

  getUpdatedAt(): number | null {
    return this.updatedAt;
  }

  hasWorkdesk(workdeskId: string): boolean {
    this.ensureHydrated();
    return this.workdesks.some((w) => w.workdeskId === workdeskId);
  }

  getWorkdeskNoteCount(workdeskId: string): number | null {
    this.ensureHydrated();
    const wd = this.workdesks.find((w) => w.workdeskId === workdeskId);
    return wd ? wd.noteCount : null;
  }

  private ensureHydrated(): void {
    if (this.source !== "empty" || this.hydratedFromDisk) return;
    if (!this.options.loadPersistedState) return;
    this.hydratedFromDisk = true;
    const raw = this.options.loadPersistedState();
    if (raw) {
      this.refreshFromState(raw);
    }
  }

  private ensureSpecsHydrated(): void {
    if (this.terminalSpecs.size > 0 || !this.options.loadPersistedState) return;
    const raw = this.options.loadPersistedState();
    if (!raw) return;
    const extracted = extractMobileSnapshotFromState(raw, this.options);
    if (extracted.terminalSpecs.size > 0) {
      this.terminalSpecs = extracted.terminalSpecs;
      this.applyHeadlessOverridesToSpecs();
    }
    if (this.source === "empty" && (extracted.workdesks.length > 0 || extracted.managers.length > 0)) {
      this.managers = extracted.managers;
      this.workdesks = extracted.workdesks;
      this.notesByWorkdesk = extracted.notesByWorkdesk;
      this.applyHeadlessOverridesToWire();
      this.source = "persisted";
      this.updatedAt = this.now();
    }
  }

  private applyHeadlessOverridesToSpecs(): void {
    for (const [terminalId, chatMode] of this.headlessChatOverrides) {
      const spec = this.terminalSpecs.get(terminalId);
      if (spec) {
        spec.chatMode = chatMode;
        if (chatMode) spec.canChat = true;
      }
    }
  }

  private applyHeadlessOverridesToWire(): void {
    if (this.headlessChatOverrides.size === 0) return;
    for (const m of this.managers) {
      const override = this.headlessChatOverrides.get(m.terminalId);
      if (override !== undefined) m.chat = override;
    }
    for (const wd of this.workdesks) {
      for (const t of wd.threads) {
        const override = this.headlessChatOverrides.get(t.terminalId);
        if (override !== undefined) {
          t.chat = override;
          if (override) t.canChat = true;
        }
      }
    }
  }

  getManagers(): MobileManagerSnapshot[] {
    this.ensureHydrated();
    return cloneManagers(this.managers);
  }

  getWorkdesks(): MobileWorkdeskSnapshot[] {
    this.ensureHydrated();
    return cloneWorkdesks(this.workdesks);
  }

  getNotes(workdeskId: string): MobileNoteSnapshot[] {
    this.ensureHydrated();
    return cloneNotes(this.notesByWorkdesk[workdeskId]);
  }

  getTerminalSpec(terminalId: string): SavedTerminalLaunchSpec | null {
    this.ensureSpecsHydrated();
    let spec = this.terminalSpecs.get(terminalId);
    // If a new terminal was added after initial hydration, try a fresh disk read for specs only.
    if (!spec && this.options.loadPersistedState) {
      const raw = this.options.loadPersistedState();
      if (raw) {
        const extracted = extractMobileSnapshotFromState(raw, this.options);
        if (extracted.terminalSpecs.size > 0) {
          this.terminalSpecs = extracted.terminalSpecs;
          this.applyHeadlessOverridesToSpecs();
          spec = this.terminalSpecs.get(terminalId);
        }
      }
    }
    return spec ? { ...spec } : null;
  }

  /**
   * Records a headless chat-mode transition (e.g. phone invoked `start_chat`
   * while the desktop window was closed) so subsequent `getWorkdesks()` /
   * `getManagers()` immediately reflect `chat: true`.
   */
  markTerminalChatMode(terminalId: string, chatMode: boolean): void {
    this.headlessChatOverrides.set(terminalId, chatMode);
    this.applyHeadlessOverridesToWire();
    this.applyHeadlessOverridesToSpecs();
    if (this.source !== "empty") {
      this.updatedAt = this.now();
    }
  }

  /**
   * Updates the cache from a live renderer response.
   *
   * Never overwrites a valid non-empty snapshot with `[]` from a closing,
   * unmounted, or not-yet-hydrated window.
   */
  updateFromRenderer(
    update: RendererSnapshotUpdate,
    opts: RendererSnapshotUpdateOptions = {},
  ): void {
    let changed = false;

    if (update.workdesks !== undefined) {
      const parsed = sanitizeRendererWorkdesks(update.workdesks);
      if (parsed !== null && parsed.length > 0) {
        this.workdesks = parsed;
        // Prune cached notes for deleted workdesks and zero notes for workdesks with noteCount === 0.
        const validWorkdeskIds = new Set(parsed.map((w) => w.workdeskId));
        for (const existingId of Object.keys(this.notesByWorkdesk)) {
          if (!validWorkdeskIds.has(existingId)) {
            delete this.notesByWorkdesk[existingId];
          }
        }
        for (const wd of parsed) {
          if (wd.noteCount === 0) {
            this.notesByWorkdesk[wd.workdeskId] = [];
          }
        }
        // Clear any headless overrides that the renderer has already caught up on.
        for (const wd of parsed) {
          for (const t of wd.threads) {
            if (this.headlessChatOverrides.get(t.terminalId) === t.chat) {
              this.headlessChatOverrides.delete(t.terminalId);
            }
          }
        }
        this.applyHeadlessOverridesToWire();
        // If every live workdesk has managerId === null, sync managers to [] honestly.
        if (parsed.every((w) => w.managerId === null)) {
          this.managers = [];
        }
        changed = true;
      }
    }

    if (update.managers !== undefined) {
      const parsed = sanitizeRendererManagers(update.managers);
      if (parsed !== null) {
        if (parsed.length > 0 || this.managers.length === 0 || opts.allowEmptyManagers === true) {
          this.managers = parsed;
          for (const m of parsed) {
            if (this.headlessChatOverrides.get(m.terminalId) === m.chat) {
              this.headlessChatOverrides.delete(m.terminalId);
            }
          }
          this.applyHeadlessOverridesToWire();
          changed = true;
        }
      }
    }

    if (update.notes !== undefined) {
      const { workdeskId, list } = update.notes;
      if (typeof workdeskId === "string" && workdeskId) {
        const parsed = sanitizeRendererNotes(workdeskId, list);
        if (parsed !== null) {
          const prev = this.notesByWorkdesk[workdeskId];
          if (parsed.length > 0 || !prev || prev.length === 0 || opts.allowEmptyNotes === true) {
            this.notesByWorkdesk[workdeskId] = parsed;
            changed = true;
          }
        }
      }
    }

    if (changed) {
      this.source = "renderer";
      this.updatedAt = this.now();
    }
  }

  /**
   * Refreshes the cache from a `StatePersistence` load/save payload (or right
   * before window disposal). Never wipes an existing non-empty cache if `rawState`
   * is null/corrupt/empty.
   */
  refreshFromState(rawState: unknown): MobileStateSnapshot {
    const extracted = extractMobileSnapshotFromState(rawState, this.options);
    const hasContent = extracted.workdesks.length > 0 || extracted.managers.length > 0;
    if (extracted.terminalSpecs.size > 0) {
      this.terminalSpecs = extracted.terminalSpecs;
      this.applyHeadlessOverridesToSpecs();
    }
    if (hasContent) {
      this.managers = extracted.managers;
      this.workdesks = extracted.workdesks;
      this.notesByWorkdesk = extracted.notesByWorkdesk;
      // Clear overrides already persisted in state.json.
      for (const [terminalId, override] of [...this.headlessChatOverrides]) {
        const spec = extracted.terminalSpecs.get(terminalId);
        if (spec && spec.chatMode === override) {
          this.headlessChatOverrides.delete(terminalId);
        }
      }
      this.applyHeadlessOverridesToWire();
      this.source = "persisted";
      this.updatedAt = this.now();
      this.hydratedFromDisk = true;
    }
    return extracted;
  }
}
