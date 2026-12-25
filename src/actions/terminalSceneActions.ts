import { hasRunningChatJobs, settleChatJobsBeforeLeaving } from "./chatJobLifecycle";
import type { AxiomIdentity, TerminalData, TerminalOrigin, TerminalType } from "../types";
import {
  createTerminal as createProjectTerminal,
  destroyAllStashedTerminals as destroyAllProjectStashedTerminals,
  destroyStashedTerminal as destroyProjectStashedTerminal,
  stashTerminal as stashProjectTerminal,
  unstashTerminal as unstashProjectTerminal,
  useProjectStore,
} from "../stores/projectStore";
import { destroyTerminalRuntime } from "../terminal/terminalRuntimeStore";
import { recordRenderDiagnostic } from "../terminal/renderDiagnostics";
import { pickPlacement } from "../canvas/terminalPlacement";
import { useCanvasStore } from "../stores/canvasStore";
import { getVisibleCanvasWorldRect } from "../canvas/viewportBounds";
import { tileDropped, tileGone } from "../board/boardMembership";
import { createConnectionInScene } from "./sceneConnectionActions";
import { recordDecision } from "../capture";
import type { CaptureActor } from "../../shared/capture";
import { removeConnectionsInvolving } from "../stores/connectionStore";
import { forgetAgentBrowserLevel } from "../browser/browserLevels";
import { forgetAgentApprovals } from "../browser/browserApprovals";
import { withAgentName } from "../tasks/stableAgentNames";
import type { CloudLaunchRequest } from "../../shared/execution-target";
import { cloudOpensInChat, useCloudExecutionStore } from "../stores/cloudExecutionStore";

interface CreateTerminalInSceneOptions {
  projectId: string;
  worktreeId: string;
  terminal?: TerminalData;
  /** Set when main has already settled the id. */
  terminalId?: string;
  type?: TerminalType;
  title?: string;
  initialPrompt?: string;
  autoApprove?: boolean;
  origin?: TerminalOrigin;
  parentTerminalId?: string;
  delegationRootId?: string;
  delegationDepth?: number;
  /** Set when Axiom dispatched this terminal as a worker. */
  axiom?: AxiomIdentity;
  position?: { x: number; y: number };
  /** The agent's name, as the manager gave it (spawn_terminal `name`); see tasks/agentNames.ts. */
  role?: string;
  /** Prompt-derived fallback name (`agentNameFrom: "prompt"`), yields to session title later. */
  promptName?: string;
  /** Optional Named Harness Profile id (T-98). */
  profileId?: string;
  /** Optional Custom CLI / ACP Registry agent id (T-99). */
  customAgentId?: string;
  /** Optional bound Subscription Sign-in account id (T-105). */
  accountId?: string;
  /** Optional one-shot Step B folder script reference. */
  folderScript?: TerminalData["folderScript"];
}

interface WorktreeGroupMovePreview {
  positions: Map<string, { x: number; y: number }>;
  worktreeOffset: { x: number; y: number };
}

function snapToGrid(value: number, grid = 10) {
  return Math.round(value / grid) * grid;
}

function collectWorktreeTerminals(projectId: string, worktreeId: string) {
  const project = useProjectStore
    .getState()
    .projects.find((candidate) => candidate.id === projectId);
  const worktree = project?.worktrees.find(
    (candidate) => candidate.id === worktreeId,
  );
  return worktree?.terminals.filter((terminal) => !terminal.stashed) ?? [];
}

export function addTerminalToScene(
  projectId: string,
  worktreeId: string,
  terminal: TerminalData,
  role?: string,
  promptName?: string,
): TerminalData {
  // An agent gets its one name here, as it goes on the workdesk.
  const named = withAgentName(terminal, role, promptName);
  useProjectStore.getState().addTerminal(projectId, worktreeId, named);
  return named;
}

export function buildWorktreeGroupMove(
  projectId: string,
  worktreeId: string,
  deltaX: number,
  deltaY: number,
): WorktreeGroupMovePreview | null {
  const terminals = collectWorktreeTerminals(projectId, worktreeId);
  if (terminals.length === 0) {
    return null;
  }

  const positions = new Map<string, { x: number; y: number }>();
  for (const terminal of terminals) {
    positions.set(terminal.id, {
      x: terminal.x + deltaX,
      y: terminal.y + deltaY,
    });
  }

  return {
    positions,
    worktreeOffset: { x: deltaX, y: deltaY },
  };
}

export function commitWorktreeGroupMove(
  projectId: string,
  worktreeId: string,
  preview: WorktreeGroupMovePreview,
): void {
  const terminals = collectWorktreeTerminals(projectId, worktreeId);
  if (terminals.length === 0) {
    return;
  }

  const updates = terminals.map((terminal) => {
    const next = preview.positions.get(terminal.id);
    return {
      projectId,
      worktreeId,
      terminalId: terminal.id,
      x: snapToGrid(next?.x ?? terminal.x),
      y: snapToGrid(next?.y ?? terminal.y),
    };
  });

  useProjectStore.getState().updateTerminalPositions(updates);
}

export function createTerminalInScene({
  projectId,
  worktreeId,
  terminal,
  terminalId,
  type = "shell",
  title,
  initialPrompt,
  autoApprove,
  origin = "user",
  parentTerminalId,
  delegationRootId,
  delegationDepth,
  axiom,
  position,
  role,
  promptName,
  profileId,
  customAgentId,
  accountId,
  folderScript,
}: CreateTerminalInSceneOptions): TerminalData {
  const made =
    terminal ??
    createProjectTerminal(
      type,
      title,
      initialPrompt,
      autoApprove,
      origin,
      parentTerminalId,
      profileId,
      customAgentId,
      accountId,
    );
  const identified = terminalId ? { ...made, id: terminalId } : made;
  const withAxiom = axiom ? { ...identified, axiom } : identified;
  const lineage = { ...withAxiom, ...(delegationRootId ? { delegationRootId } : {}), ...(delegationDepth !== undefined ? { delegationDepth } : {}) };
  const baseTerminal = folderScript ? { ...lineage, folderScript } : lineage;

  // Compute placement if the caller did not specify explicit x/y on the
  // terminal record. The default createTerminal() returns x=0, y=0, so we
  // treat that as "needs auto placement".
  const projectStore = useProjectStore.getState();
  const canvasState = useCanvasStore.getState();
  const viewportRect =
    typeof window !== "undefined"
      ? getVisibleCanvasWorldRect(
          canvasState.viewport,
          canvasState.rightPanelCollapsed,
          canvasState.rightPanelWidth,
        )
      : undefined;
  const placement = pickPlacement({
    projects: projectStore.projects,
    projectId,
    worktreeId,
    parentTerminalId,
    width: baseTerminal.width,
    height: baseTerminal.height,
    preferredPosition: position,
    viewportRect,
  });

  const placedTerminal: TerminalData = {
    ...baseTerminal,
    x: placement.x,
    y: placement.y,
  };

  // Apply collision-resolved nudges to existing tiles.
  for (const nudge of placement.nudged) {
    for (const project of projectStore.projects) {
      for (const worktree of project.worktrees) {
        if (worktree.terminals.some((t) => t.id === nudge.id)) {
          projectStore.updateTerminalPosition(
            project.id,
            worktree.id,
            nudge.id,
            nudge.x,
            nudge.y,
          );
        }
      }
    }
  }

  const created = addTerminalToScene(projectId, worktreeId, placedTerminal, role, promptName);
  // In the board section it opened in, if any.
  tileDropped(created.id, { x: placement.x, y: placement.y, w: placedTerminal.width, h: placedTerminal.height });

  // Spawn lineage is a real connection now, not a separately-drawn overlay
  // derived from parentTerminalId — so the line an agent's sub-agent gets is
  // the same object as a hand-drawn wire, with the same persistence and the
  // same live-activity pulse. No-op for user-created terminals, which have
  // no parent.
  if (parentTerminalId) {
    createConnectionInScene(
      { kind: "terminal", id: parentTerminalId },
      { kind: "terminal", id: created.id },
      { origin: "spawn", by: `terminal:${parentTerminalId}` },
    );
  }

  // Recorded here rather than at the MCP call site so both paths are covered by
  // one choke point — a terminal you open from the dock is as much a decision
  // as one an agent delegates. `origin` is what tells them apart, and the
  // initial prompt is the interesting half of a delegation: it is the agent's
  // own framing of the subtask, which is judgement rather than activity.
  recordDecision({
    kind: "spawn",
    node: `terminal:${created.id}`,
    by: origin === "agent" && parentTerminalId
      ? `terminal:${parentTerminalId}`
      : "user",
    parent: parentTerminalId ? `terminal:${parentTerminalId}` : null,
    detail: initialPrompt ?? null,
    node_type: created.type,
  });

  return created;
}

/**
 * A terminal for a session in a vendor's Cloud. Main has the record before
 * the terminal exists: its process or chat starts as soon as it's on the
 * workdesk, and one main didn't know of would run on this Mac instead.
 * Throws, adding nothing, when main refuses it.
 */
export async function createCloudTerminalInScene({
  cloud,
  ...options
}: Omit<CreateTerminalInSceneOptions, "terminal" | "terminalId" | "type" | "profileId" | "customAgentId" | "folderScript"> & {
  cloud: CloudLaunchRequest;
}): Promise<TerminalData> {
  const made = createProjectTerminal(
    cloud.provider,
    options.title,
    options.initialPrompt,
    options.autoApprove,
    options.origin ?? "user",
    options.parentTerminalId,
    undefined,
    undefined,
    options.accountId,
  );
  const execution = await useCloudExecutionStore.getState().registerExecution(made.id, cloud);
  return createTerminalInScene({
    ...options,
    terminal: { ...made, execution, chatMode: cloudOpensInChat(cloud.provider) },
  });
}

export function focusTerminalInScene(
  terminalId: string | null,
  options?: { focusComposer?: boolean; focusInput?: boolean },
): void {
  recordRenderDiagnostic({
    kind: "focus_terminal_in_scene",
    terminalId: terminalId ?? undefined,
    data: {
      focus_composer: options?.focusComposer ?? false,
      focus_input: options?.focusInput ?? false,
    },
  });
  useProjectStore.getState().setFocusedTerminal(terminalId, options);
}

export async function closeTerminalInScene(
  projectId: string,
  worktreeId: string,
  terminalId: string,
  closedBy: CaptureActor = "user",
  reason?: string,
): Promise<boolean> {
  if (hasRunningChatJobs(terminalId) && !(await settleChatJobsBeforeLeaving(terminalId, "close"))) return false;
  destroyTerminalRuntime(terminalId, {
    caller: "closeTerminalInScene",
    reason: "close_terminal",
  });
  useProjectStore.getState().removeTerminal(projectId, worktreeId, terminalId);
  tileGone(terminalId);
  removeConnectionsInvolving("terminal", terminalId);
  forgetAgentBrowserLevel(terminalId);
  forgetAgentApprovals(terminalId);
  // A closed agent is a decision — often the abandoned half of a delegation
  // whose spawn entry is already in the record. `closedBy` keeps a manager's
  // close_node apart from yours.
  recordDecision({
    kind: "close",
    node: `terminal:${terminalId}`,
    by: closedBy,
    ...(reason ? { reason } : {}),
  });
  return true;
}

export function updateTerminalCustomTitleInScene(
  projectId: string,
  worktreeId: string,
  terminalId: string,
  customTitle: string,
): void {
  useProjectStore
    .getState()
    .updateTerminalCustomTitle(projectId, worktreeId, terminalId, customTitle);
  // Naming a tile is judgement — it's you saying what this agent is for, in
  // your own words, which is often more precise than the prompt that started it.
  recordDecision({
    kind: "rename",
    node: `terminal:${terminalId}`,
    title: customTitle,
    by: "user",
  });
}

export function toggleTerminalStarredInScene(
  projectId: string,
  worktreeId: string,
  terminalId: string,
): void {
  useProjectStore
    .getState()
    .toggleTerminalStarred(projectId, worktreeId, terminalId);
}

export function toggleTerminalMinimizeInScene(
  projectId: string,
  worktreeId: string,
  terminalId: string,
): void {
  useProjectStore
    .getState()
    .toggleTerminalMinimize(projectId, worktreeId, terminalId);
}

export function stashTerminalInScene(
  projectId: string,
  worktreeId: string,
  terminalId: string,
): void {
  stashProjectTerminal(projectId, worktreeId, terminalId);
}

export function unstashTerminalInScene(terminalId: string): void {
  unstashProjectTerminal(terminalId);
}

export function destroyStashedTerminalInScene(terminalId: string): void {
  destroyProjectStashedTerminal(terminalId);
}

export function destroyAllStashedTerminalsInScene(): void {
  destroyAllProjectStashedTerminals();
}
