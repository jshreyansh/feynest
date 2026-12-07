import { hasRunningChatJobs, settleChatJobsBeforeLeaving } from "./chatJobLifecycle";
import type { ApprovalDecision, ChatAttachResult, ChatAttachmentInfo } from "../../shared/chat-events";
import type { ViewedImage } from "../../shared/viewed-image";
import { useManagerChatStore } from "../stores/managerChatStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useProjectStore } from "../stores/projectStore";
import { usePreferencesStore } from "../stores/preferencesStore";
import { resolveTerminalRuntimeState } from "../stores/terminalRuntimeStateStore";
import { findTerminal } from "./terminalLookup";
import { folderIsThere, isMissingFolderError, noteMissingFolder } from "./missingFolders";

/**
 * Moving the workdesk manager between its terminal tile and the docked chat
 * (T6). The manager keeps its terminal: Feynest knows it by that id. In chat
 * mode the tile starts no process and the agent runs in its structured
 * protocol; only one of the two holds the session at a time, and each picks
 * up the other's session when it takes over.
 */

/**
 * The session the tile holds now. A terminal's agent reports its session
 * to the runtime's state, which reaches the saved tile only later: reading
 * the saved one alone, a tile just talked to went to the chat with none,
 * and the chat started a new, empty conversation.
 */
function currentSessionId(terminal: Parameters<typeof resolveTerminalRuntimeState>[0]): string | null {
  return resolveTerminalRuntimeState(terminal).sessionId ?? null;
}

/**
 * Records the chat's session as the tile's live one, which wins over the
 * saved one: writing only the saved one, the terminal resumed the session
 * from before the chat.
 */
function recordChatSession(terminalId: string, sessionId: string): void {
  const found = findTerminal(terminalId);
  if (found) useProjectStore.getState().updateTerminalSessionId(found.project.id, found.worktree.id, terminalId, sessionId);
}

/** Agents with a chat mode so far. */
export function hasChatMode(type: string | null | undefined): type is "claude" | "codex" | "opencode" | "antigravity" {
  return type === "claude" || type === "codex" || type === "opencode" || type === "antigravity";
}

/**
 * Starts a terminal's chat agent, resuming the terminal's session: the
 * manager's, or a past session continued in chat.
 */
export async function startTerminalChat(terminalId: string): Promise<boolean> {
  const found = findTerminal(terminalId);
  if (!found || !hasChatMode(found.terminal.type)) return false;
  if (!(await folderIsThere(found.worktree.path))) {
    noteMissingFolder(found.worktree.path, terminalId);
    return false;
  }
  const result = await window.feynest.chat.start({
    terminalId,
    agent: found.terminal.type,
    cwd: found.worktree.path,
    sessionId: currentSessionId(found.terminal),
    ...(found.terminal.type === "codex"
      ? { fullAccess: !!found.terminal.autoApprove }
      : found.terminal.type === "antigravity" && found.terminal.autoApprove !== undefined
        ? { fullAccess: found.terminal.autoApprove }
        : {}),
  });
  if (!result.ok) {
    if (result.error && isMissingFolderError(result.error)) {
      noteMissingFolder(found.worktree.path, terminalId);
      return false;
    }
    useNotificationStore.getState().notify("warn", result.error ?? "The chat couldn't start the agent.");
    return false;
  }
  // Starting read the session's history from the agent's record: the chat
  // shows it, including what was said in the terminal.
  const snapshot = await window.feynest.chat.snapshot(terminalId);
  useManagerChatStore.getState().hydrate(terminalId, snapshot.events);
  return true;
}

/**
 * An agent you just started opens the way Settings says: in its terminal
 * (the default) or as a chat. Called right after it's created, before its
 * tile starts a terminal; one given a first prompt opens in its terminal,
 * which is what types the prompt in.
 */
export function openNewAgentAsSet(terminalId: string): void {
  if (usePreferencesStore.getState().newAgentMode !== "chat") return;
  const found = findTerminal(terminalId);
  if (!found || !hasChatMode(found.terminal.type) || found.terminal.initialPrompt || found.terminal.sessionId) return;
  void moveManagerToChat(terminalId);
}

/**
 * Carries out a switch that was waiting for the turn to end, once it has.
 * Read and cleared in one go, so the places showing the agent (its tile,
 * its tab, the manager panel) can all watch for the turn's end and still
 * switch it once.
 */
export function runPendingMove(terminalId: string, busy: boolean, chatMode: boolean): void {
  const to = useManagerChatStore.getState().pendingMoves[terminalId];
  if (!to) return;
  if ((to === "terminal") !== chatMode) {
    // Already there.
    useManagerChatStore.getState().setPendingMove(terminalId, null);
    return;
  }
  if (!busy) requestManagerMove(terminalId, to, false);
}

/** Moves the manager out of its tile and into the chat. */
export async function moveManagerToChat(terminalId: string): Promise<void> {
  const found = findTerminal(terminalId);
  if (!found || !hasChatMode(found.terminal.type)) return;
  // Stopping the tile's process first, so one owner holds the session.
  useProjectStore.getState().setTerminalChatMode(found.project.id, found.worktree.id, terminalId, true);
  const ok = await startTerminalChat(terminalId);
  if (!ok) useProjectStore.getState().setTerminalChatMode(found.project.id, found.worktree.id, terminalId, false);
}

/** Moves the manager back into its tile, which resumes the chat's session. */
export async function moveManagerToTerminal(terminalId: string): Promise<void> {
  const found = findTerminal(terminalId);
  if (!found) return;
  if (hasRunningChatJobs(terminalId) && !(await settleChatJobsBeforeLeaving(terminalId, "switch"))) return;
  await window.feynest.chat.stop(terminalId);
  const snapshot = await window.feynest.chat.snapshot(terminalId);
  if (snapshot.sessionId) recordChatSession(terminalId, snapshot.sessionId);
  useProjectStore.getState().setTerminalChatMode(found.project.id, found.worktree.id, terminalId, false);
}

/**
 * Asks to move the manager to the terminal or into the chat. While it's
 * mid-turn the move waits for the turn to end (the pill carries it out),
 * since moving stops the process the turn runs in; otherwise it moves now.
 */
export function requestManagerMove(terminalId: string, to: "terminal" | "chat", busy: boolean): void {
  if (busy) {
    useManagerChatStore.getState().setPendingMove(terminalId, to);
    return;
  }
  useManagerChatStore.getState().setPendingMove(terminalId, null);
  void (to === "terminal" ? moveManagerToTerminal(terminalId) : moveManagerToChat(terminalId));
}

/** Carries out a waiting move at once, stopping the turn. */
export function moveManagerNow(terminalId: string): void {
  const to = useManagerChatStore.getState().pendingMoves[terminalId];
  if (to) requestManagerMove(terminalId, to, false);
}

export function cancelManagerMove(terminalId: string): void {
  useManagerChatStore.getState().setPendingMove(terminalId, null);
}

/**
 * For a manager already in chat mode: catches up on the conversation and,
 * when its agent isn't running (the app just started), starts it again on
 * the same session.
 */
export async function ensureManagerChat(terminalId: string): Promise<void> {
  const snapshot = await window.feynest.chat.snapshot(terminalId);
  useManagerChatStore.getState().hydrate(terminalId, snapshot.events);
  if (!snapshot.running) await startTerminalChat(terminalId);
}

/** Sends a message and its files. Rejects when an attached file is no longer available. */
export function sendToManagerChat(terminalId: string, text: string, attachments: readonly ChatAttachmentInfo[] = []): Promise<boolean> {
  return window.feynest.chat.send(terminalId, text, attachments.map((a) => a.id));
}

/** The open dialog, for files to send with a message. */
export function pickChatAttachments(terminalId: string): Promise<ChatAttachResult> {
  return window.feynest.chat.pickAttachments(terminalId);
}

/** Where the chat's viewer reads an attached file from. */
export function attachmentUrl(id: string): string {
  return `tc-attachment://chat/${encodeURIComponent(id)}`;
}

/** Opens an attached file in Quick Look; rejects when it's gone. */
export function quickLookAttachment(id: string): Promise<void> {
  return window.feynest.chat.quickLook(id);
}

/** A picture an agent looked at in this chat, by the tool call that viewed it (T-80). */
export function viewedImage(terminalId: string, toolCallId: string): Promise<ViewedImage | null> {
  return window.feynest.chat.viewedImage(terminalId, toolCallId);
}

/** Where the chat draws a picture an agent looked at, by the id viewedImage gave it. */
export function viewedImageUrl(id: string): string {
  return `tc-attachment://viewed/${encodeURIComponent(id)}`;
}

/** Opens a picture an agent looked at in Quick Look; rejects when it's gone. */
export function quickLookViewedImage(id: string): Promise<void> {
  return window.feynest.chat.quickLookViewedImage(id);
}

/** Part of Feynest's window (a tile, or an area), as an image for the message. */
export function attachChatScreenshot(rect: { x: number; y: number; width: number; height: number }): Promise<ChatAttachResult> {
  return window.feynest.chat.attachScreenshot(rect);
}

/** Files dropped or pasted on the message box; paths when they come from the Files panel. */
export function attachChatFiles(files: File[] | { paths: string[] }): Promise<ChatAttachResult> {
  return Array.isArray(files) ? window.feynest.chat.attachFiles(files) : window.feynest.chat.attachPaths(files.paths);
}

export function interruptManagerChat(terminalId: string): Promise<void> {
  return window.feynest.chat.interrupt(terminalId);
}

export function answerManagerApproval(terminalId: string, requestId: string, decision: ApprovalDecision, note?: string): Promise<void> {
  return window.feynest.chat.answer(terminalId, requestId, decision, note);
}

/**
 * Feeds the engine's events into the store, and keeps the terminal's
 * session id in step with the chat's, so "Open in terminal" and the next
 * launch resume the right conversation.
 */
export function installManagerChatListener(): () => void {
  return window.feynest.chat.onEvent(({ terminalId, event }) => {
    useManagerChatStore.getState().apply(terminalId, event);
    if (event.kind === "session") recordChatSession(terminalId, event.sessionId);
  });
}

export function answerChatQuestion(terminalId: string, requestId: string, answers: Record<string, string[]> | null): Promise<void> {
  return window.feynest.chat.answerQuestion(terminalId, requestId, answers);
}

export function configureChat(terminalId: string, settings: { model?: string | null; effort?: string | null; mode?: string | null }): Promise<void> {
  return window.feynest.chat.configure(terminalId, settings).then(() => {
    const found = findTerminal(terminalId);
    if (!found || !settings.mode || settings.mode === "plan") return;
    const full = settings.mode === "full-access";
    if (found.terminal.type === "codex") {
      usePreferencesStore.getState().setCodexFullAccess(full);
      useProjectStore.getState().updateTerminalAutoApprove(found.project.id, found.worktree.id, terminalId, full);
    } else if (found.terminal.type === "antigravity") {
      usePreferencesStore.getState().setAntigravityFullAccess(full);
      useProjectStore.getState().updateTerminalAutoApprove(found.project.id, found.worktree.id, terminalId, full);
    }
  });
}
