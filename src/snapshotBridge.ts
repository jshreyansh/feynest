import { coerceRecordPlaces } from "./stores/recordPlaceStore";
import type { DrawingElement } from "./stores/drawingStore";
import type {
  PersistedProjectData,
  PersistedStashedTerminal,
  ProjectData,
  StashedTerminal,
  TerminalData,
  TerminalOrigin,
  TerminalStatus,
  TerminalType,
} from "./types";
import type { SceneDocument } from "./types/scene";
import type { AxiomIdentity } from "./types";
import type {
  BrowserIdentity,
  WorkspaceCanvas,
  WorkspaceDocument,
} from "./types/workspace";
import type { BrowserProfileCategorySummary } from "../shared/browser-profile-import";
import type { ChatInputOverride } from "../shared/chat-delivery";
import { isValidBrowserIdentityId } from "../shared/browser-profile-import";
import { managedBrowserBinding } from "../shared/browser-controller";
import { cleanSiteRule, isBrowserApproval, isBrowserLevel, isRuleHost, type BrowserLevel, type SiteRule } from "../shared/browser-permission";
import {
  DEFAULT_CANVAS_NAME,
  DEFAULT_IDENTITY_ID,
  DEFAULT_IDENTITY_NAME,
} from "./types/workspace";
import type { useProjectStore } from "./stores/projectStore";
import type { useCanvasStore } from "./stores/canvasStore";
import type { useDrawingStore } from "./stores/drawingStore";
import { coerceBoardElements } from "./board/boardMigration";
import { coerceFileTiles } from "./stores/fileTileStore";
import type { useBrowserCardStore } from "./stores/browserCardStore";
import { normalizeProjectsFocus } from "./stores/projectFocus";
import {
  buildSceneDocumentFromLegacyState,
  drawingToAnnotation,
  sceneDocumentToLegacyState,
} from "./canvas/sceneProjection";
import { clusterByTag } from "./clustering";
import { JOB_ID } from "../shared/chat-jobs";
import { validPtySize, type PtySize } from "../shared/pty-size";

/** A saved terminal's Axiom ids, if they are whole. */
/**
 * Whether a saved terminal's initial prompt went out in an earlier run. It
 * did for any terminal launched with one, whether or not the flag existed
 * then, except a Axiom worker on Claude or Codex with no session: those
 * agents' sessions are always captured, so none means the CLI never got
 * past a question at startup (trust this folder, update now) and the task
 * never reached it. Restored as sent, that worker came back idle, its task
 * lost (29 Oct).
 */
function initialPromptWentOut(terminal: Record<string, unknown>): boolean | undefined {
  if (typeof terminal.initialPrompt !== "string") return undefined;
  const neverStarted =
    readAxiomIdentity(terminal.axiom) !== undefined &&
    (terminal.type === "claude" || terminal.type === "codex") &&
    typeof terminal.sessionId !== "string";
  return neverStarted ? undefined : true;
}

function readAxiomIdentity(value: unknown): AxiomIdentity | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  return typeof v.workflowId === "string" && typeof v.assignmentId === "string" && typeof v.repoPath === "string"
    ? { workflowId: v.workflowId, assignmentId: v.assignmentId, repoPath: v.repoPath }
    : undefined;
}

export interface LegacyWorkspaceSnapshot {
  version: 1;
  viewport: ReturnType<typeof useCanvasStore.getState>["viewport"];
  projects: PersistedProjectData[];
  drawings: ReturnType<typeof useDrawingStore.getState>["elements"];
  browserCards: ReturnType<typeof useBrowserCardStore.getState>["cards"];
  stashedTerminals?: PersistedStashedTerminal[];
}

export interface SceneWorkspaceSnapshot {
  version: 2;
  scene: SceneDocument;
}

export interface MultiCanvasWorkspaceSnapshot {
  version: 3;
  workspace: WorkspaceDocument;
  /**
   * Mirror of the active canvas's scene at the top level. Lets older
   * single-canvas-aware readers (e.g. snapshot-history diff) keep working
   * without learning about the canvas registry.
   */
  scene: SceneDocument;
}

export type WorkspaceSnapshot =
  | LegacyWorkspaceSnapshot
  | SceneWorkspaceSnapshot
  | MultiCanvasWorkspaceSnapshot;

export interface RestoredWorkspaceSnapshot {
  legacy: LegacyWorkspaceSnapshot;
  scene: SceneDocument;
  /**
   * Multi-canvas workspace document. Test fixtures that construct a
   * RestoredWorkspaceSnapshot literal can omit this field; the loader
   * will wrap the active scene as a single "Default" canvas.
   */
  workspace?: WorkspaceDocument;
  sourceVersion: number;
}

let canvasIdCounter = 0;
function generateCanvasId(): string {
  return `canvas-${Date.now().toString(36)}-${++canvasIdCounter}`;
}

export interface SkipRestoreSnapshot {
  skipRestore: true;
}

function normalizeViewport(
  value: unknown,
): LegacyWorkspaceSnapshot["viewport"] {
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { x?: unknown }).x === "number" &&
    typeof (value as { y?: unknown }).y === "number" &&
    typeof (value as { scale?: unknown }).scale === "number"
  ) {
    return {
      scale: (value as { scale: number }).scale,
      x: (value as { x: number }).x,
      y: (value as { y: number }).y,
    };
  }

  return { scale: 1, x: 0, y: 0 };
}

/** A saved terminal's last process size, if it's one a terminal could have. */
function readPtySize(value: unknown): PtySize | undefined {
  if (!isRecord(value)) return undefined;
  return validPtySize(value.cols, value.rows) ?? undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}

function hasOwn(record: Record<string, unknown>, key: string) {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function normalizePosition(value: unknown): { x: number; y: number } {
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { x?: unknown }).x === "number" &&
    typeof (value as { y?: unknown }).y === "number"
  ) {
    return {
      x: (value as { x: number }).x,
      y: (value as { y: number }).y,
    };
  }

  return { x: 0, y: 0 };
}

function normalizeTerminalType(value: unknown): TerminalType {
  switch (value) {
    case "claude":
    case "codex":
    case "kimi":
    case "antigravity":
    case "opencode":
    case "wuu":
    case "lazygit":
    case "tmux":
    case "custom":
    case "shell":
      return value;
    default:
      return "shell";
  }
}

function normalizeTerminalStatus(value: unknown): TerminalStatus {
  switch (value) {
    case "running":
    case "active":
    case "waiting":
    case "completed":
    case "success":
    case "error":
    case "idle":
      return value;
    default:
      return "idle";
  }
}

function isScenePoint(value: unknown): value is { x: number; y: number } {
  return (
    isRecord(value) &&
    typeof value.x === "number" &&
    typeof value.y === "number"
  );
}

function isSceneStrokePoint(
  value: unknown,
): value is { x: number; y: number; pressure?: number } {
  return (
    isRecord(value) &&
    typeof value.x === "number" &&
    typeof value.y === "number" &&
    (typeof value.pressure === "undefined" ||
      typeof value.pressure === "number")
  );
}

function isAnnotationAnchor(
  value: unknown,
): value is SceneDocument["annotations"][number]["anchor"] {
  if (!isRecord(value) || typeof value.kind !== "string") {
    return false;
  }

  if (value.kind === "world") {
    return isScenePoint(value.position);
  }

  if (value.kind === "entity") {
    return typeof value.entityId === "string" && isScenePoint(value.offset);
  }

  return false;
}

function isSceneAnnotation(
  value: unknown,
): value is SceneDocument["annotations"][number] {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.type !== "string" ||
    typeof value.color !== "string" ||
    !isAnnotationAnchor(value.anchor)
  ) {
    return false;
  }

  switch (value.type) {
    case "pen":
      return (
        typeof value.size === "number" &&
        Array.isArray(value.points) &&
        value.points.every(isSceneStrokePoint)
      );
    case "text":
      return (
        typeof value.fontSize === "number" && typeof value.content === "string"
      );
    case "rect":
      return (
        typeof value.strokeWidth === "number" &&
        typeof value.width === "number" &&
        typeof value.height === "number"
      );
    case "arrow":
      return typeof value.strokeWidth === "number" && isScenePoint(value.end);
    default:
      return false;
  }
}

function isLegacyDrawingElement(value: unknown): value is DrawingElement {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.type !== "string" ||
    typeof value.color !== "string"
  ) {
    return false;
  }

  switch (value.type) {
    case "pen":
      return (
        typeof value.size === "number" &&
        Array.isArray(value.points) &&
        value.points.every(isSceneStrokePoint)
      );
    case "text":
      return (
        typeof value.x === "number" &&
        typeof value.y === "number" &&
        typeof value.fontSize === "number" &&
        typeof value.content === "string"
      );
    case "rect":
      return (
        typeof value.x === "number" &&
        typeof value.y === "number" &&
        typeof value.w === "number" &&
        typeof value.h === "number" &&
        typeof value.strokeWidth === "number"
      );
    case "arrow":
      return (
        typeof value.x1 === "number" &&
        typeof value.y1 === "number" &&
        typeof value.x2 === "number" &&
        typeof value.y2 === "number" &&
        typeof value.strokeWidth === "number"
      );
    default:
      return false;
  }
}

function normalizeSceneCamera(value: unknown): SceneDocument["camera"] {
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { x?: unknown }).x === "number" &&
    typeof (value as { y?: unknown }).y === "number"
  ) {
    if (typeof (value as { zoom?: unknown }).zoom === "number") {
      return {
        x: (value as { x: number }).x,
        y: (value as { y: number }).y,
        zoom: (value as { zoom: number }).zoom,
      };
    }

    if (typeof (value as { scale?: unknown }).scale === "number") {
      return {
        x: (value as { x: number }).x,
        y: (value as { y: number }).y,
        zoom: (value as { scale: number }).scale,
      };
    }
  }

  return { x: 0, y: 0, zoom: 1 };
}

interface LegacySpan {
  cols?: unknown;
  rows?: unknown;
}

function widthFromSpan(span: LegacySpan, baseW: number): number {
  const cols = Math.max(1, Number(span?.cols ?? 1));
  return cols * baseW + Math.max(0, cols - 1) * 8;
}

function heightFromSpan(span: LegacySpan, baseH: number): number {
  const rows = Math.max(1, Number(span?.rows ?? 1));
  return rows * baseH + Math.max(0, rows - 1) * 8;
}

/** A damaged output-tile source stays read-only instead of becoming a shell. */
function readJobSource(raw: unknown) {
  if (raw === undefined) return undefined;
  if (isRecord(raw) && typeof raw.terminalId === "string" && JOB_ID.test(raw.terminalId) && typeof raw.jobId === "string" && JOB_ID.test(raw.jobId))
    return { terminalId: raw.terminalId, jobId: raw.jobId };
  return { terminalId: "unavailable", jobId: "unavailable" };
}

const FREE_CANVAS_DEFAULT_TILE = { w: 640, h: 480 };

function migrateProjects(projects: Record<string, unknown>[]): ProjectData[] {
  // Track terminal IDs that need cluster placement (legacy v1 records that
  // lack x/y/tags). After we project everything, we run clusterByTag to
  // assign positions for these.
  const pendingClusterIds = new Set<string>();
  const result = projects.flatMap((project) => {
    if (
      typeof project.id !== "string" ||
      typeof project.name !== "string" ||
      typeof project.path !== "string"
    ) {
      return [];
    }

    const worktrees = Array.isArray(project.worktrees)
      ? project.worktrees.filter(isRecord).flatMap((worktree) => {
          if (
            typeof worktree.id !== "string" ||
            typeof worktree.name !== "string" ||
            typeof worktree.path !== "string"
          ) {
            return [];
          }

          const terminals = Array.isArray(worktree.terminals)
            ? worktree.terminals.filter(isRecord).flatMap((terminal) => {
                if (
                  typeof terminal.id !== "string" ||
                  typeof terminal.title !== "string"
                ) {
                  return [];
                }

                const hasNumericWidth = typeof terminal.width === "number";
                const hasNumericHeight = typeof terminal.height === "number";
                const hasNumericX = typeof terminal.x === "number";
                const hasNumericY = typeof terminal.y === "number";
                const span =
                  isRecord(terminal.span)
                    ? (terminal.span as LegacySpan)
                    : undefined;

                const width = hasNumericWidth
                  ? (terminal.width as number)
                  : span
                    ? widthFromSpan(span, FREE_CANVAS_DEFAULT_TILE.w)
                    : FREE_CANVAS_DEFAULT_TILE.w;
                const height = hasNumericHeight
                  ? (terminal.height as number)
                  : span
                    ? heightFromSpan(span, FREE_CANVAS_DEFAULT_TILE.h)
                    : FREE_CANVAS_DEFAULT_TILE.h;
                const x = hasNumericX ? (terminal.x as number) : 0;
                const y = hasNumericY ? (terminal.y as number) : 0;
                const existingTags = Array.isArray(terminal.tags)
                  ? (terminal.tags as string[])
                  : [];
                const needsAutoTags =
                  existingTags.length === 0 || (!hasNumericX && !hasNumericY);
                const tags = needsAutoTags
                  ? [
                      `project:${project.name as string}`,
                      `worktree:${worktree.name as string}`,
                      `type:${normalizeTerminalType(terminal.type)}`,
                      ...existingTags.filter((tag) => tag.startsWith("custom:")),
                    ]
                  : existingTags;
                const origin: TerminalOrigin =
                  terminal.origin === "agent" ? "agent" : "user";

                if (!hasNumericX && !hasNumericY) {
                  pendingClusterIds.add(terminal.id as string);
                }

                return [
                  {
                    autoApprove:
                      typeof terminal.autoApprove === "boolean"
                        ? terminal.autoApprove
                        : undefined,
                    // A manager that runs in the docked chat (T6) stays there.
                    chatMode: terminal.chatMode === true ? true : undefined,
                    jobSource: readJobSource(terminal.jobSource),
                    customTitle:
                      typeof terminal.customTitle === "string"
                        ? terminal.customTitle
                        : undefined,
                    ...readAgentName(terminal),
                    focused: terminal.focused === true,
                    id: terminal.id,
                    initialPrompt:
                      typeof terminal.initialPrompt === "string"
                        ? terminal.initialPrompt
                        : undefined,
                    initialPromptSent: initialPromptWentOut(terminal),
                    minimized: terminal.minimized === true,
                    origin,
                    parentTerminalId:
                      typeof terminal.parentTerminalId === "string"
                        ? terminal.parentTerminalId
                        : undefined,
                    delegationRootId: typeof terminal.delegationRootId === "string" ? terminal.delegationRootId : undefined,
                    delegationDepth: typeof terminal.delegationDepth === "number" && Number.isSafeInteger(terminal.delegationDepth) && terminal.delegationDepth >= 0 ? terminal.delegationDepth : undefined,
                    axiom: readAxiomIdentity(terminal.axiom),
                    ptyId: null,
                    ptySize: readPtySize(terminal.ptySize),
                    ...(typeof terminal.profileId === "string" && terminal.profileId
                      ? { profileId: terminal.profileId }
                      : {}),
                    ...(typeof terminal.customAgentId === "string" && terminal.customAgentId
                      ? { customAgentId: terminal.customAgentId }
                      : {}),
                    scrollback:
                      typeof terminal.scrollback === "string"
                        ? terminal.scrollback
                        : undefined,
                    sessionId:
                      typeof terminal.sessionId === "string"
                        ? terminal.sessionId
                        : undefined,
                    starred: terminal.starred === true,
                    status: normalizeTerminalStatus(terminal.status),
                    tags,
                    title: terminal.title,
                    type: normalizeTerminalType(terminal.type),
                    width,
                    height,
                    x,
                    y,
                  },
                ];
              })
            : [];

          return [
            {
              id: worktree.id,
              name: worktree.name,
              path: worktree.path,
              ...(typeof worktree.isPrimary === "boolean"
                ? { isPrimary: worktree.isPrimary }
                : {}),
              terminals,
            },
          ];
        })
      : [];

    return [
      {
        id: project.id,
        name: project.name,
        path: project.path,
        worktrees,
      },
    ];
  });

  if (pendingClusterIds.size > 0) {
    const tilesForCluster = result.flatMap((project) =>
      project.worktrees.flatMap((worktree) =>
        worktree.terminals
          .filter((terminal) => pendingClusterIds.has(terminal.id))
          .map((terminal) => ({
            id: terminal.id,
            width: terminal.width,
            height: terminal.height,
            tags: terminal.tags,
          })),
      ),
    );
    const positions = clusterByTag(tilesForCluster, "project");
    for (const project of result) {
      for (const worktree of project.worktrees) {
        for (const terminal of worktree.terminals) {
          const position = positions.get(terminal.id);
          if (position) {
            terminal.x = position.x;
            terminal.y = position.y;
          }
        }
      }
    }
  }

  return result;
}

function migrateLegacySnapshot(
  value: Record<string, unknown>,
): LegacyWorkspaceSnapshot {
  const projectsSource = Array.isArray(value.projects)
    ? value.projects.filter(isRecord)
    : [];
  const drawingsSource = Array.isArray(value.drawings) ? value.drawings : [];
  const browserCardsSource =
    value.browserCards && typeof value.browserCards === "object"
      ? value.browserCards
      : {};

  const stashedTerminals = normalizeStashedTerminals(value.stashedTerminals);

  return {
    version: 1,
    browserCards: browserCardsSource as LegacyWorkspaceSnapshot["browserCards"],
    drawings: drawingsSource as LegacyWorkspaceSnapshot["drawings"],
    projects: normalizeProjectsFocus(migrateProjects(projectsSource)).projects,
    viewport: normalizeViewport(value.viewport),
    ...(stashedTerminals.length > 0 ? { stashedTerminals } : {}),
  };
}

function normalizeStashedTerminals(raw: unknown): StashedTerminal[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).flatMap((entry) => {
    if (
      typeof entry.projectId !== "string" ||
      typeof entry.worktreeId !== "string" ||
      typeof entry.stashedAt !== "number" ||
      !isRecord(entry.terminal)
    ) {
      return [];
    }
    const t = entry.terminal;
    if (typeof t.id !== "string" || typeof t.title !== "string") {
      return [];
    }
    const width = typeof t.width === "number" ? t.width : 640;
    const height = typeof t.height === "number" ? t.height : 480;
    const x = typeof t.x === "number" ? t.x : 0;
    const y = typeof t.y === "number" ? t.y : 0;
    const tags = Array.isArray(t.tags) ? (t.tags as string[]) : [];
    const origin: TerminalOrigin = t.origin === "agent" ? "agent" : "user";
    return [
      {
        projectId: entry.projectId,
        worktreeId: entry.worktreeId,
        stashedAt: entry.stashedAt,
        terminal: {
          autoApprove:
            typeof t.autoApprove === "boolean" ? t.autoApprove : undefined,
          chatMode: t.chatMode === true ? true : undefined,
          jobSource: readJobSource(t.jobSource),
          customTitle:
            typeof t.customTitle === "string" ? t.customTitle : undefined,
          ...readAgentName(t),
          focused: false,
          id: t.id,
          initialPrompt:
            typeof t.initialPrompt === "string" ? t.initialPrompt : undefined,
          initialPromptSent: initialPromptWentOut(t),
          minimized: false,
          origin,
          parentTerminalId:
            typeof t.parentTerminalId === "string"
              ? t.parentTerminalId
              : undefined,
          delegationRootId: typeof t.delegationRootId === "string" ? t.delegationRootId : undefined,
          delegationDepth: typeof t.delegationDepth === "number" && Number.isSafeInteger(t.delegationDepth) && t.delegationDepth >= 0 ? t.delegationDepth : undefined,
          axiom: readAxiomIdentity(t.axiom),
          ptyId: null,
          ptySize: readPtySize(t.ptySize),
          ...(typeof t.profileId === "string" && t.profileId
            ? { profileId: t.profileId }
            : {}),
          ...(typeof t.customAgentId === "string" && t.customAgentId
            ? { customAgentId: t.customAgentId }
            : {}),
          scrollback:
            typeof t.scrollback === "string" ? t.scrollback : undefined,
          sessionId: typeof t.sessionId === "string" ? t.sessionId : undefined,
          starred: t.starred === true,
          status: normalizeTerminalStatus(t.status),
          tags,
          title: t.title,
          type: normalizeTerminalType(t.type),
          width,
          height,
          x,
          y,
        },
      },
    ];
  });
}

function coerceSceneDocument(value: unknown): SceneDocument | null {
  if (!isRecord(value)) {
    return null;
  }

  const record = value;
  const rawProjects = Array.isArray(record.projects) ? record.projects : null;
  if (rawProjects === null) {
    return null;
  }

  const projectRecords = rawProjects.filter(isRecord);
  if (projectRecords.length !== rawProjects.length) {
    return null;
  }

  const projects = normalizeProjectsFocus(
    migrateProjects(projectRecords),
  ).projects;

  if (!projects) {
    return null;
  }

  const annotations = Array.isArray(record.annotations)
    ? record.annotations.flatMap((annotation) => {
        if (isSceneAnnotation(annotation)) {
          return [annotation];
        }

        if (isLegacyDrawingElement(annotation)) {
          return [drawingToAnnotation(annotation)];
        }

        return [];
      })
    : [];

  const stashedTerminals = normalizeStashedTerminals(record.stashedTerminals);
  const fileTiles = coerceFileTiles(record.fileTiles);
  const recordPlaces = coerceRecordPlaces(record.recordPlaces);

  return {
    version: 2,
    camera: normalizeSceneCamera(record.camera),
    projects,
    browserCards:
      record.browserCards && typeof record.browserCards === "object"
        ? (record.browserCards as SceneDocument["browserCards"])
        : {},
    connections:
      record.connections && typeof record.connections === "object"
        ? (record.connections as SceneDocument["connections"])
        : {},
    ...(Object.keys(fileTiles).length > 0 ? { fileTiles } : {}),
    ...(Object.keys(recordPlaces).length > 0 ? { recordPlaces } : {}),
    annotations,
    ...(Array.isArray(record.board) ? { board: coerceBoardElements(record.board) } : {}),
    ...(stashedTerminals.length > 0 ? { stashedTerminals } : {}),
    ...(typeof record.sidePanelWorktreeId === "string"
      ? { sidePanelWorktreeId: record.sidePanelWorktreeId }
      : {}),
  };
}

function looksLikeSceneWorkspaceSnapshot(record: Record<string, unknown>) {
  return (
    hasOwn(record, "scene") ||
    record.version === 2 ||
    hasOwn(record, "camera") ||
    hasOwn(record, "annotations")
  );
}

function looksLikeLegacyWorkspaceSnapshot(record: Record<string, unknown>) {
  return (
    record.version === 1 ||
    hasOwn(record, "viewport") ||
    hasOwn(record, "drawings") ||
    hasOwn(record, "browserCards")
  );
}

function looksLikeMultiCanvasSnapshot(record: Record<string, unknown>) {
  return (
    hasOwn(record, "workspace") ||
    hasOwn(record, "canvases") ||
    record.version === 3
  );
}

/** A terminal's kept agent name, when it's well formed; otherwise it's named again (agentNames.ts). */
function readAgentName(t: Record<string, unknown>): Pick<TerminalData, "agentName" | "agentNameFrom" | "agentNameBasis"> {
  const name = typeof t.agentName === "string" ? t.agentName.trim() : "";
  const from = t.agentNameFrom;
  if (!name || (from !== "role" && from !== "session" && from !== "prompt" && from !== "number")) return {};
  const basis = typeof t.agentNameBasis === "string" && t.agentNameBasis.trim() ? { agentNameBasis: t.agentNameBasis } : {};
  return { agentName: name, agentNameFrom: from, ...basis };
}

function coerceWorkspaceCanvas(value: unknown): WorkspaceCanvas | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "string" ? value.id : null;
  const name = typeof value.name === "string" ? value.name : null;
  const createdAt =
    typeof value.createdAt === "number" ? value.createdAt : Date.now();
  const scene = coerceSceneDocument(value.scene);
  if (!id || !name || !scene) return null;
  const workspaceManagerTerminalId =
    typeof value.workspaceManagerTerminalId === "string"
      ? value.workspaceManagerTerminalId
      : null;
  // Three states, not two: a valid id is the canvas's answer, `null` records
  // that the question was asked and dismissed, and absent means never asked —
  // which is the only one that makes the prompt appear again.
  const agentDefaultIdentityId = isValidBrowserIdentityId(value.agentDefaultIdentityId)
    ? { agentDefaultIdentityId: value.agentDefaultIdentityId as string }
    : value.agentDefaultIdentityId === null
      ? { agentDefaultIdentityId: null }
      : {};
  // Levels for agents in browser tiles: anything not a level is dropped, never read as a freer one.
  const browserAgentLevel = isBrowserLevel(value.browserAgentLevel) ? { browserAgentLevel: value.browserAgentLevel } : {};
  const levels = isRecord(value.browserAgentLevels)
    ? Object.fromEntries(Object.entries(value.browserAgentLevels).filter((e): e is [string, BrowserLevel] => isBrowserLevel(e[1])))
    : {};
  const browserAgentLevels = Object.keys(levels).length ? { browserAgentLevels: levels } : {};
  // Standing site approvals: only well-formed ones, and never for paying or passwords.
  const sites = Array.isArray(value.browserSiteApprovals) ? value.browserSiteApprovals.filter((a) => isBrowserApproval(a) && a.scope === "site").slice(0, 200) : [];
  const browserSiteApprovals = sites.length ? { browserSiteApprovals: sites } : {};
  // Site rules: only real hosts and rules; a broken one is dropped, never read as a freer one.
  const rules = isRecord(value.browserSiteRules)
    ? Object.fromEntries(Object.entries(value.browserSiteRules).flatMap(([host, r]): Array<[string, SiteRule]> => { const rule = isRuleHost(host) ? cleanSiteRule(r) : null; return rule ? [[host, rule]] : []; }))
    : {};
  const browserSiteRules = Object.keys(rules).length ? { browserSiteRules: rules } : {};
  // Agent names given here, so none is given twice (src/tasks/agentNames.ts).
  const names = Array.isArray(value.agentNamesUsed) ? value.agentNamesUsed.filter((n): n is string => typeof n === "string" && n.trim().length > 0) : [];
  const agentNamesUsed = names.length ? { agentNamesUsed: names } : {};
  return { id, name, createdAt, scene, workspaceManagerTerminalId, ...agentNamesUsed, ...agentDefaultIdentityId, ...browserAgentLevel, ...browserAgentLevels, ...browserSiteApprovals, ...browserSiteRules };
}

function coerceBrowserIdentity(value: unknown): BrowserIdentity | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "string" ? value.id : null;
  const name = typeof value.name === "string" ? value.name : null;
  const createdAt =
    typeof value.createdAt === "number" ? value.createdAt : Date.now();
  if (!isValidBrowserIdentityId(id) || !name) return null;
  const rawProvenance = isRecord(value.provenance) ? value.provenance : null;
  const sourceProfileId = rawProvenance && typeof rawProvenance.sourceProfileId === "string"
    ? rawProvenance.sourceProfileId : null;
  const sourceProfileName = rawProvenance && typeof rawProvenance.sourceProfileName === "string"
    ? rawProvenance.sourceProfileName : null;
  const importedAt = rawProvenance && typeof rawProvenance.importedAt === "number"
    ? rawProvenance.importedAt : null;
  const rawCategories = rawProvenance && isRecord(rawProvenance.categories)
    ? rawProvenance.categories : null;
  const categoryNames = ["profileMetadata", "cookies", "siteStorage", "history", "bookmarks", "savedPasswords", "openTabs", "cacheAndWorkers", "protectedState"] as const;
  const categories = rawCategories ? Object.fromEntries(categoryNames.flatMap((category) => {
    const entry = rawCategories[category];
    if (!isRecord(entry) || !["imported", "partial", "empty", "unsupported", "failed"].includes(String(entry.status)) || typeof entry.count !== "number") return [];
    return [[category, { status: entry.status, count: entry.count, ...(typeof entry.detail === "string" ? { detail: entry.detail } : {}) }]];
  })) : null;
  const provenance = rawProvenance?.source === "chrome" && sourceProfileId && sourceProfileName && importedAt !== null && categories && Object.keys(categories).length === categoryNames.length
    ? {
        source: "chrome" as const, sourceProfileId, sourceProfileName, importedAt,
        ...(typeof rawProvenance.syncedAt === "number" ? { syncedAt: rawProvenance.syncedAt } : {}),
        categories: categories as BrowserProfileCategorySummary,
      }
    : undefined;
  // Only an explicit `false` withholds a profile from agents. Anything else —
  // absent, or a value from a future version this build cannot read — leaves it
  // allowed, matching `isAgentAllowed` so old workspaces keep working.
  const agentAllowed = value.agentAllowed === false ? { agentAllowed: false } : {};
  const lastOpenedAt = typeof value.lastOpenedAt === "number" && Number.isFinite(value.lastOpenedAt) && value.lastOpenedAt > 0 ? { lastOpenedAt: value.lastOpenedAt } : {};
  return { id, name, createdAt, ...lastOpenedAt, ...agentAllowed, ...(provenance ? { provenance } : {}) };
}

function defaultIdentities(): {
  identities: BrowserIdentity[];
  activeIdentityId: string;
} {
  return {
    identities: [
      { id: DEFAULT_IDENTITY_ID, name: DEFAULT_IDENTITY_NAME, createdAt: Date.now() },
    ],
    activeIdentityId: DEFAULT_IDENTITY_ID,
  };
}

/**
 * Parses `identities`/`activeIdentityId` if present (a save from after this
 * feature shipped), otherwise seeds the single built-in Guest profile — so a
 * save from before browser profiles existed still loads instead of crashing.
 */
function coerceIdentities(value: Record<string, unknown>): {
  identities: BrowserIdentity[];
  activeIdentityId: string;
} {
  const rawIdentities = Array.isArray(value.identities)
    ? value.identities
    : null;
  const identities = rawIdentities
    ? rawIdentities
        .map(coerceBrowserIdentity)
        .filter((i): i is BrowserIdentity => i !== null)
    : [];
  if (identities.length === 0) return defaultIdentities();
  const requestedActive =
    typeof value.activeIdentityId === "string" ? value.activeIdentityId : null;
  const activeIdentityId =
    requestedActive && identities.some((i) => i.id === requestedActive)
      ? requestedActive
      : identities[0].id;
  return { identities, activeIdentityId };
}

function repairSceneIdentityReferences(
  scene: SceneDocument,
  identities: BrowserIdentity[],
  activeIdentityId: string,
): SceneDocument {
  const identityIds = new Set(identities.map((identity) => identity.id));
  return {
    ...scene,
    browserCards: Object.fromEntries(
      Object.entries(scene.browserCards).map(([cardId, card]) => {
        if (card.backend?.kind === "connected-tab") return [cardId, card];
        const requestedIdentityId = card.backend?.kind === "managed"
          ? card.backend.identityId
          : card.identityId;
        const identityId = isValidBrowserIdentityId(requestedIdentityId) && identityIds.has(requestedIdentityId)
          ? requestedIdentityId
          : activeIdentityId;
        return [cardId, { ...card, identityId, backend: managedBrowserBinding(identityId) }];
      }),
    ),
  };
}

/**
 * Per-host message boxes the user pointed at.
 *
 * One entry per host, last wins — a duplicated host in the file (hand-edited,
 * or merged from two saves) would otherwise let a stale selector shadow the
 * correction the user made most recently.
 */
function coerceChatInputOverrides(value: unknown): ChatInputOverride[] {
  if (!Array.isArray(value)) return [];
  const byHost = new Map<string, ChatInputOverride>();
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const host = typeof entry.host === "string" ? entry.host.trim().toLowerCase() : "";
    const selector = typeof entry.selector === "string" ? entry.selector.trim() : "";
    if (!host || !selector) continue;
    byHost.set(host, { host, selector });
  }
  return [...byHost.values()];
}

function coerceWorkspaceDocument(value: unknown): WorkspaceDocument | null {
  if (!isRecord(value)) return null;
  const rawCanvases = Array.isArray(value.canvases) ? value.canvases : null;
  if (!rawCanvases) return null;
  const canvases = rawCanvases
    .map(coerceWorkspaceCanvas)
    .filter((c): c is WorkspaceCanvas => c !== null);
  if (canvases.length === 0) return null;
  const requestedActive =
    typeof value.activeCanvasId === "string" ? value.activeCanvasId : null;
  const activeCanvasId =
    requestedActive && canvases.some((c) => c.id === requestedActive)
      ? requestedActive
      : canvases[0].id;
  const { identities, activeIdentityId } = coerceIdentities(value);
  const repairedCanvases = canvases.map((canvas) => ({
    ...canvas,
    scene: repairSceneIdentityReferences(canvas.scene, identities, activeIdentityId),
  }));
  const chatInputOverrides = coerceChatInputOverrides(value.chatInputOverrides);
  return {
    version: 3,
    activeCanvasId,
    canvases: repairedCanvases,
    identities,
    activeIdentityId,
    ...(chatInputOverrides.length > 0 ? { chatInputOverrides } : {}),
  };
}

function wrapSceneAsWorkspace(scene: SceneDocument): WorkspaceDocument {
  const id = generateCanvasId();
  const { identities, activeIdentityId } = defaultIdentities();
  return {
    version: 3,
    activeCanvasId: id,
    canvases: [
      {
        id,
        name: DEFAULT_CANVAS_NAME,
        createdAt: Date.now(),
        scene: repairSceneIdentityReferences(scene, identities, activeIdentityId),
      },
    ],
    identities,
    activeIdentityId,
  };
}

function pickActiveScene(workspace: WorkspaceDocument): SceneDocument {
  const active = workspace.canvases.find(
    (c) => c.id === workspace.activeCanvasId,
  );
  return (active ?? workspace.canvases[0]).scene;
}

function legacySnapshotFromScene(
  scene: SceneDocument,
): LegacyWorkspaceSnapshot {
  const legacyState = sceneDocumentToLegacyState(scene);
  return {
    version: 1,
    viewport: legacyState.viewport,
    projects: normalizeProjectsFocus(legacyState.projects).projects,
    drawings: legacyState.drawings,
    browserCards: legacyState.browserCards,
    ...(scene.stashedTerminals && scene.stashedTerminals.length > 0
      ? { stashedTerminals: scene.stashedTerminals }
      : {}),
  };
}

export function readWorkspaceSnapshot(
  source: unknown,
): RestoredWorkspaceSnapshot | SkipRestoreSnapshot | null {
  let parsed = source;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch (error) {
      console.error(
        "[snapshotBridge] failed to parse workspace snapshot:",
        error,
      );
      return null;
    }
  }

  if (!isRecord(parsed)) {
    return null;
  }

  if ((parsed as { skipRestore?: boolean }).skipRestore) {
    return { skipRestore: true };
  }

  if (looksLikeMultiCanvasSnapshot(parsed)) {
    const candidate = hasOwn(parsed, "workspace") ? parsed.workspace : parsed;
    const workspace = coerceWorkspaceDocument(candidate);
    if (workspace) {
      const scene = pickActiveScene(workspace);
      return {
        legacy: legacySnapshotFromScene(scene),
        scene,
        workspace,
        sourceVersion: 3,
      };
    }
  }

  if (hasOwn(parsed, "scene")) {
    const scene = coerceSceneDocument(parsed.scene);
    if (!scene) {
      return null;
    }

    const workspace = wrapSceneAsWorkspace(scene);
    const repairedScene = pickActiveScene(workspace);
    return {
      legacy: legacySnapshotFromScene(repairedScene),
      scene: repairedScene,
      workspace,
      sourceVersion: 2,
    };
  }

  if (looksLikeSceneWorkspaceSnapshot(parsed)) {
    const scene = coerceSceneDocument(parsed);
    if (!scene) {
      return null;
    }

    const workspace = wrapSceneAsWorkspace(scene);
    const repairedScene = pickActiveScene(workspace);
    return {
      legacy: legacySnapshotFromScene(repairedScene),
      scene: repairedScene,
      workspace,
      sourceVersion: 2,
    };
  }

  if (looksLikeLegacyWorkspaceSnapshot(parsed)) {
    const legacy = migrateLegacySnapshot(parsed);
    const scene = buildSceneDocumentFromLegacyState(legacy);
    const workspace = wrapSceneAsWorkspace(scene);
    const repairedScene = pickActiveScene(workspace);
    return {
      legacy: legacySnapshotFromScene(repairedScene),
      scene: repairedScene,
      workspace,
      sourceVersion: 1,
    };
  }

  return null;
}
