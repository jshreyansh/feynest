import { createTerminal, useProjectStore } from "../stores/projectStore";
import { closeTerminalInScene, createTerminalInScene } from "./terminalSceneActions";
import { moveManagerToTerminal, startTerminalChat } from "./managerChatMode";
import { findTerminal } from "./terminalLookup";
import { useNotificationStore } from "../stores/notificationStore";
import { useSessionStore } from "../stores/sessionStore";
import { useCanvasStore } from "../stores/canvasStore";
import { panToTerminal } from "../utils/panToTerminal";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { flyToChatTile } from "./chatTileFocus";
import type { ResumableAgent } from "../toolbar/sessionReaderModel";

/**
 * Picking a past session up again, from the reader: in chat (its own chat,
 * a node on the canvas with the conversation inside; the manager's seat is
 * not touched), in the agent's own terminal, or forked from a turn.
 */

export interface ResumeTarget {
  agent: ResumableAgent;
  sessionId: string;
  projectId: string;
  worktreeId: string;
  title: string;
  /** Bound sign-in account id inferred from the session file path (T-105). */
  accountId?: string;
}

function normalizeDirForMatch(dir: string): string {
  const normalized = dir.replace(/\\/g, "/");
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

/** The worktree on this canvas a session ran in, to resume it there. */
export function resumeTargetFor(
  agent: ResumableAgent | null,
  sessionId: string,
  projectDir: string,
  title: string,
  accountId?: string,
): ResumeTarget | null {
  if (!agent) return null;
  const want = normalizeDirForMatch(projectDir);
  for (const project of useProjectStore.getState().projects) {
    for (const worktree of project.worktrees) {
      if (worktree.path === projectDir || normalizeDirForMatch(worktree.path) === want) {
        return {
          agent,
          sessionId,
          projectId: project.id,
          worktreeId: worktree.id,
          title,
          ...(accountId ? { accountId } : {}),
        };
      }
    }
  }
  return null;
}

/** A terminal on the canvas already holding this session, if one is. */
export function terminalHoldingSession(sessionId: string): string | null {
  for (const project of useProjectStore.getState().projects) {
    for (const worktree of project.worktrees) {
      const terminal = worktree.terminals.find((t) => t.sessionId === sessionId);
      if (terminal) return terminal.id;
    }
  }
  return null;
}

function newTerminal(target: ResumeTarget, sessionId: string, chatMode: boolean) {
  const base = createTerminal(
    target.agent,
    target.title.slice(0, 60) || undefined,
    undefined,
    undefined,
    "user",
    undefined,
    undefined,
    target.accountId,
  );
  base.sessionId = sessionId;
  if (chatMode) base.chatMode = true;
  return createTerminalInScene({ projectId: target.projectId, worktreeId: target.worktreeId, terminal: base, origin: "user" });
}

/**
 * Continues the session as its own chat: a tile on the canvas that is the
 * chat, flown to with the cursor in its box; the reader it was read in
 * closes. The tile starts no process; the chat agent resumes the session.
 * `onOpened`: the session was read in a tab of the workdesk view, which
 * becomes the live agent's tab instead.
 */
export async function continueSessionInChat(target: ResumeTarget, onOpened?: (terminalId: string) => void): Promise<void> {
  const created = newTerminal(target, target.sessionId, true);
  if (onOpened) onOpened(created.id);
  else {
    closeReader();
    flyToChatTile(created.id);
  }
  const ok = await startTerminalChat(created.id);
  if (!ok) {
    // It couldn't start: the node goes back to being a terminal that resumes it.
    useProjectStore.getState().setTerminalChatMode(target.projectId, target.worktreeId, created.id, false);
    if (onOpened) return;
    useSessionStore.getState().exitReplay();
    useCanvasStore.getState().closeSessionsOverlay();
    panToTerminal(created.id);
  }
}

/** Resumes the session in the agent's own terminal on the canvas (or in the tab it was read in). */
export function resumeSessionInTerminal(target: ResumeTarget, notice: string, onOpened?: (terminalId: string) => void): void {
  const created = newTerminal(target, target.sessionId, false);
  if (onOpened) {
    onOpened(created.id);
    useNotificationStore.getState().notify("info", notice);
    return;
  }
  useSessionStore.getState().exitReplay();
  useCanvasStore.getState().closeSessionsOverlay();
  panToTerminal(created.id);
  useNotificationStore.getState().notify("info", notice);
}

/**
 * A new session made of this one up to a turn, resumed in a terminal: to
 * try that turn again, or go another way from it.
 */
export async function forkSessionAt(
  target: ResumeTarget,
  filePath: string,
  promptIndex: number,
  notice: string,
  onOpened?: (terminalId: string) => void,
): Promise<void> {
  if (target.agent !== "claude" && target.agent !== "codex") return;
  try {
    const { newSessionId } = await useSessionStore.getState().forkSession(filePath, promptIndex, target.agent);
    const created = newTerminal(target, newSessionId, false);
    if (onOpened) {
      onOpened(created.id);
      useNotificationStore.getState().notify("info", notice);
      return;
    }
    useSessionStore.getState().exitReplay();
    useCanvasStore.getState().closeSessionsOverlay();
    panToTerminal(created.id);
    useNotificationStore.getState().notify("info", notice);
  } catch (err) {
    useNotificationStore.getState().notify("error", err instanceof Error ? err.message : String(err));
  }
}

function closeReader(): void {
  useSessionStore.getState().exitReplay();
  useCanvasStore.getState().closeSessionsOverlay();
  if (useCanvasPageStore.getState().page === "session") useCanvasPageStore.getState().close();
}

/**
 * A session continued in chat goes on in its terminal: the chat closes and
 * the node becomes the agent's own terminal, resuming the same session.
 */
export async function continueChatSessionInTerminal(terminalId: string): Promise<void> {
  closeReader();
  await moveManagerToTerminal(terminalId);
  panToTerminal(terminalId);
}

/** Ends a session continued in chat: its node closes, and it joins the past sessions. */
export function closeChatSession(terminalId: string): void {
  const found = findTerminal(terminalId);
  closeReader();
  if (found) closeTerminalInScene(found.project.id, found.worktree.id, terminalId);
}
