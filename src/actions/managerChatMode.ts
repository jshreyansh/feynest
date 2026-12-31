import { hasRunningChatJobs, settleChatJobsBeforeLeaving } from "./chatJobLifecycle";
import { resolveLaunchSurface } from "../../shared/agent-capabilities";
import type { ApprovalDecision, ChatAttachResult, ChatAttachmentInfo, SettleAskResult } from "../../shared/chat-events";
import type { ChatReactionEmoji } from "../../shared/chat-reactions";
import type { ViewedImage } from "../../shared/viewed-image";
import { getTranslations } from "../i18n/useT";
import { useManagerChatStore, loadChat } from "../stores/managerChatStore";
import { useNotificationStore } from "../stores/notificationStore";
import { createTerminal, useProjectStore } from "../stores/projectStore";
import { usePreferencesStore } from "../stores/preferencesStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { createTerminalInScene } from "./terminalSceneActions";
import { flyToChatTile } from "./chatTileFocus";
import { showTerminalInGrid } from "../utils/panToTerminal";
import { agentSupportsStickyFullAccess, findAgentAdapter } from "../../shared/agent-adapters";
import { buildCarryOverForkBrief } from "../../shared/chat-handoff";
import { useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import {
  customAgentSupportsChat,
  customAgentSupportsTerminal,
  customAgentSwitchable,
} from "../../shared/custom-agents";
import { findCustomAgent } from "../stores/customAgentsStore";
import { resolveTerminalRuntimeState } from "../stores/terminalRuntimeStateStore";
import { findTerminal } from "./terminalLookup";
import { folderIsThere, isMissingFolderError, noteMissingFolder } from "./missingFolders";
import {
  destroyTerminalRuntimeAndWait,
  getTerminalLaunchTimestamp,
  markTerminalAwakeNextStart,
} from "../terminal/terminalRuntimeStore";

/** Serializes Terminal ↔ Chat transitions per terminal so rapid toggles never interleave. */
const inFlightMoves = new Map<string, Promise<void>>();

function runSerializedMove(terminalId: string, fn: () => Promise<void>): Promise<void> {
  const prev = inFlightMoves.get(terminalId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  inFlightMoves.set(terminalId, next);
  return next.finally(() => {
    if (inFlightMoves.get(terminalId) === next) {
      inFlightMoves.delete(terminalId);
    }
  });
}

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

/** Agents with a chat mode (built-in + registered ACP custom agents). */
export function hasChatMode(
  type: string | null | undefined,
  customAgentId?: string,
): type is "claude" | "codex" | "opencode" | "antigravity" | "custom" {
  if (type === "claude" || type === "codex" || type === "opencode" || type === "antigravity") {
    return true;
  }
  if (type === "custom") {
    return customAgentSupportsChat(findCustomAgent(customAgentId));
  }
  return false;
}

/** Whether an agent can swap between Terminal and Chat modes. */
export function canSwitchAgentMode(
  type: string | null | undefined,
  customAgentId?: string,
): boolean {
  if (type === "claude" || type === "codex" || type === "opencode" || type === "antigravity") {
    return true;
  }
  if (type === "custom") {
    return customAgentSwitchable(findCustomAgent(customAgentId));
  }
  return false;
}

/**
 * Starts a terminal's chat agent, resuming the terminal's session: the
 * manager's, or a past session continued in chat.
 */
export async function startTerminalChat(terminalId: string): Promise<boolean> {
  const found = findTerminal(terminalId);
  if (!found || !hasChatMode(found.terminal.type, found.terminal.customAgentId)) return false;
  if (!(await folderIsThere(found.worktree.path))) {
    noteMissingFolder(found.worktree.path, terminalId);
    return false;
  }
  const result = await window.feynest.chat.start({
    terminalId,
    agent: found.terminal.type,
    cwd: found.worktree.path,
    sessionId: currentSessionId(found.terminal),
    ...(found.terminal.profileId ? { profileId: found.terminal.profileId } : {}),
    ...(found.terminal.customAgentId ? { customAgentId: found.terminal.customAgentId } : {}),
    ...(found.terminal.accountId ? { accountId: found.terminal.accountId } : {}),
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
  // Persist the concrete resolved accountId on first launch so future default switches
  // never break session resume or history lookup (T-105).
  if (result.accountId && found.terminal.accountId !== result.accountId) {
    useProjectStore
      .getState()
      .updateTerminalAccountId(found.project.id, found.worktree.id, terminalId, result.accountId);
  }
  // Starting read the session's history from the agent's record: the chat
  // shows it, including what was said in the terminal.
  await loadChat(terminalId);
  return true;
}

/**
 * An agent you just started opens the way Settings says: Auto (picks the best
 * surface per agent/cloud target), Chat when supported, or Terminal. Manager-
 * spawned local workers stay in Terminal by default for reliable TUI/MCP use.
 */
export function openNewAgentAsSet(terminalId: string): void {
  const found = findTerminal(terminalId);
  if (!found) return;
  const supportsChat = hasChatMode(found.terminal.type, found.terminal.customAgentId);
  const supportsTerminal =
    found.terminal.type !== "custom" ||
    customAgentSupportsTerminal(findCustomAgent(found.terminal.customAgentId));
  const surface = resolveLaunchSurface({
    agent: found.terminal.type,
    origin: found.terminal.origin === "agent" ? "agent" : "user",
    preference: usePreferencesStore.getState().newAgentMode,
    inCloud: found.terminal.execution?.location.kind === "vendor_cloud",
    supportsChat,
    supportsTerminal,
    hasInitialPrompt: Boolean(found.terminal.initialPrompt),
    hasResumeSession: Boolean(found.terminal.sessionId),
  });
  if (surface !== "chat") return;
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

const OPENCODE_FINAL_CAPTURE_RETRY_MS = 200;

/**
 * OpenCode has no SessionStart hook; its session is discovered asynchronously
 * by watching `opencode.db-wal`. If the user switches Terminal → Chat before
 * the watcher fires (or right after a prompt), run a final lookup after the
 * PTY exits and flushes SQLite so we resume the conversation instead of
 * opening a brand-new empty session that would overwrite `terminal.sessionId`.
 */
export async function captureOpenCodeSessionBeforeChat(
  terminalId: string,
  cwd: string,
  startedAt: string | null,
  existingSessionId: string | null,
  deps?: {
    findOpenCode?: (cwd: string, startedAt?: string, terminalId?: string) => Promise<{ sessionId: string } | null>;
    wait?: (ms: number) => Promise<void>;
    record?: (terminalId: string, sessionId: string) => void;
  },
): Promise<string | null> {
  if (existingSessionId) return existingSessionId;
  const findOpenCode = deps?.findOpenCode ?? window.feynest?.session?.findOpenCode;
  if (typeof findOpenCode !== "function") return null;
  const wait = deps?.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const record = deps?.record ?? recordChatSession;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) await wait(OPENCODE_FINAL_CAPTURE_RETRY_MS);
    try {
      const candidate = await findOpenCode(cwd, startedAt ?? undefined, terminalId);
      if (candidate?.sessionId) {
        record(terminalId, candidate.sessionId);
        return candidate.sessionId;
      }
    } catch {
      // Non-fatal: fall through to retry / fresh start.
    }
  }
  return null;
}

/** Moves the manager out of its tile and into the chat. */
export function moveManagerToChat(terminalId: string): Promise<void> {
  return runSerializedMove(terminalId, async () => {
    const found = findTerminal(terminalId);
    if (!found || !hasChatMode(found.terminal.type, found.terminal.customAgentId)) return;
    const prevSessionId = currentSessionId(found.terminal);
    const launchStartedAt = getTerminalLaunchTimestamp(terminalId);
    // Flip to chatMode first so no React effect resurrects the PTY while we tear it down,
    // then wait for the outgoing PTY process to exit so only one owner holds the session.
    useProjectStore.getState().setTerminalChatMode(found.project.id, found.worktree.id, terminalId, true);
    // Before its process stops, so what waits for it, and who waits on it, carry over.
    await window.feynest.chat.expectMove(terminalId);
    await destroyTerminalRuntimeAndWait(terminalId, { caller: "moveManagerToChat", reason: "terminal_moved_to_chat" });
    if (found.terminal.type === "opencode" && !prevSessionId) {
      await captureOpenCodeSessionBeforeChat(terminalId, found.worktree.path, launchStartedAt, currentSessionId(found.terminal));
    }
    const ok = await startTerminalChat(terminalId);
    if (!ok) {
      markTerminalAwakeNextStart(terminalId);
      useProjectStore.getState().setTerminalChatMode(found.project.id, found.worktree.id, terminalId, false);
    }
  });
}

/** Moves the manager back into its tile, which resumes the chat's session. */
export function moveManagerToTerminal(terminalId: string): Promise<void> {
  return runSerializedMove(terminalId, async () => {
    const found = findTerminal(terminalId);
    if (!found) return;
    if (hasRunningChatJobs(terminalId) && !(await settleChatJobsBeforeLeaving(terminalId, "switch"))) return;
    await window.feynest.chat.stop(terminalId);
    const snapshot = await window.feynest.chat.snapshot(terminalId);
    if (snapshot.sessionId) recordChatSession(terminalId, snapshot.sessionId);
    markTerminalAwakeNextStart(terminalId);
    useProjectStore.getState().setTerminalChatMode(found.project.id, found.worktree.id, terminalId, false);
  });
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
  const { running } = await loadChat(terminalId, { keep: true });
  if (!running) await startTerminalChat(terminalId);
}

/**
 * Stops a chat's agent and starts it again on the same session (T-107): the
 * way out of a failed or stuck agent, whether or not its process is still
 * there. What the person picked, less a model found missing, is set again.
 */
export async function restartChat(terminalId: string): Promise<boolean> {
  await window.feynest.chat.stop(terminalId);
  return startTerminalChat(terminalId);
}

/** Sends a message and its files. Rejects when an attached file is no longer available. */
export function sendToManagerChat(terminalId: string, text: string, attachments: readonly ChatAttachmentInfo[] = []): Promise<boolean> {
  return window.feynest.chat.send(terminalId, text, attachments.map((a) => a.id));
}

/** Interrupts an open ACP prompt and sends immediately, or steers on steering drivers. */
export function sendNowToManagerChat(terminalId: string, text: string, attachments: readonly ChatAttachmentInfo[] = []): Promise<boolean> {
  return window.feynest.chat.sendNow(terminalId, text, attachments.map((a) => a.id));
}

/** Keeps a message for after this turn, though the agent could take it now. The main process holds it. */
export function queueForManagerChat(terminalId: string, text: string, attachments: readonly ChatAttachmentInfo[] = []): Promise<boolean> {
  return window.feynest.chat.queue(terminalId, text, attachments.map((a) => a.id));
}

/** A change to what waits, said when it didn't happen: the message had just gone, or can't go. */
function onQueue(change: Promise<boolean>): Promise<boolean> {
  return change.then(
    (ok) => {
      if (!ok) useNotificationStore.getState().notify("warn", getTranslations().chat_queue_change_failed);
      return ok;
    },
    (error: unknown) => {
      useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));
      return false;
    },
  );
}

/** What was typed under an approval, for when the turn is over. */
export function queueFollowUp(terminalId: string, text: string): Promise<boolean> {
  return onQueue(queueForManagerChat(terminalId, text));
}

/** A waiting message goes now: it steers the running turn, or cuts it short where the agent takes one at a time. */
export function sendQueuedNow(terminalId: string, id: string): Promise<boolean> {
  return onQueue(window.feynest.chat.sendQueued(terminalId, id));
}

export function editQueuedMessage(terminalId: string, id: string, text: string): Promise<boolean> {
  return onQueue(window.feynest.chat.editQueued(terminalId, id, text));
}

export function removeQueuedMessage(terminalId: string, id: string): Promise<boolean> {
  return onQueue(window.feynest.chat.removeQueued(terminalId, id));
}

/** Out of usage: what waits goes by itself once the limit resets. `again`: said once more when nothing else waits. */
export async function waitForChatLimit(terminalId: string, until: string | null, again?: string): Promise<void> {
  // The wait first, so what is put in line can't go before it.
  if (!(await onQueue(window.feynest.chat.waitForLimit(terminalId, until)))) return;
  if (again) await onQueue(queueForManagerChat(terminalId, again));
}

/** The person's reaction on something the agent said; null takes it away. */
export function reactInChat(terminalId: string, messageId: string, emoji: ChatReactionEmoji | null): Promise<boolean> {
  return window.feynest.chat.react(terminalId, messageId, emoji).then(
    (ok) => {
      if (!ok) useNotificationStore.getState().notify("warn", getTranslations().chat_react_failed);
      return ok;
    },
    () => false,
  );
}

/**
 * Forks a live chat at a turn (or at the latest tip for ACP `session/fork`),
 * creating and opening a new Chat tile with the branched session right away.
 */
export async function forkLiveChat(
  terminalId: string,
  options?: { turnIndex?: number; targetProvider?: "claude" | "codex" },
): Promise<string | null> {
  const t = getTranslations();
  const found = findTerminal(terminalId);
  if (!found) return null;
  try {
    const res = await window.feynest.chat.fork(terminalId, options);
    if (!res.ok) {
      useNotificationStore.getState().notify("warn", res.error || t.chat_fork_failed);
      return null;
    }
    const baseTitle = found.terminal.title?.trim() || res.agent;
    const forkTitle = `${baseTitle.replace(/\s*\(fork\)$/i, "").slice(0, 52)} (fork)`;
    const base = createTerminal(
      res.agent,
      forkTitle,
      undefined,
      found.terminal.autoApprove,
      "user",
      undefined,
      res.profileId,
      res.customAgentId,
      res.accountId,
    );
    base.sessionId = res.sessionId;
    base.chatMode = true;
    const created = createTerminalInScene({
      projectId: found.project.id,
      worktreeId: found.worktree.id,
      terminal: base,
      origin: "user",
    });
    if (useWorkdeskViewStore.getState().mode === "grid") {
      showTerminalInGrid(created.id);
    } else {
      flyToChatTile(created.id);
    }
    const started = await startTerminalChat(created.id);
    if (!started) {
      useProjectStore.getState().setTerminalChatMode(found.project.id, found.worktree.id, created.id, false);
    }
    useNotificationStore.getState().notify("info", t.chat_forked_toast);
    return created.id;
  } catch (error) {
    useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : t.chat_fork_failed);
    return null;
  }
}

/**
 * Honest universal carry-over branch for agents or earlier messages that do not
 * support native turn-level session forking: creates a fresh chat on the same
 * agent/profile/custom-agent and sends a structured carry-over brief sliced
 * strictly up through `messageId`.
 */
export async function continueInNewChat(
  terminalId: string,
  options: { messageId: string },
): Promise<string | null> {
  const t = getTranslations();
  const found = findTerminal(terminalId);
  if (!found) return null;
  const transcript = useManagerChatStore.getState().transcripts[terminalId];
  if (!transcript || transcript.messages.length === 0) {
    useNotificationStore.getState().notify("warn", t.chat_carry_over_failed);
    return null;
  }

  const profileLabel = found.terminal.profileId
    ? useHarnessProfilesStore.getState().profiles.find((p) => p.id === found.terminal.profileId)?.label
    : undefined;
  const customLabel = found.terminal.customAgentId
    ? findCustomAgent(found.terminal.customAgentId)?.name
    : undefined;
  const sourceLabel =
    profileLabel ??
    customLabel ??
    findAgentAdapter(found.terminal.type)?.displayName ??
    found.terminal.type;

  const brief = buildCarryOverForkBrief({
    sourceLabel,
    sourceModel: transcript.settings.model,
    workspacePath: found.worktree.path,
    transcript,
    messageId: options.messageId,
  });

  const baseTitle = found.terminal.title?.trim() || sourceLabel;
  const branchTitle = `${baseTitle.replace(/\s*\((?:fork|branch)\)$/i, "").slice(0, 50)} (branch)`;
  const base = createTerminal(
    found.terminal.type,
    branchTitle,
    undefined,
    found.terminal.autoApprove,
    "user",
    undefined,
    found.terminal.profileId,
    found.terminal.customAgentId,
    found.terminal.accountId,
  );
  base.chatMode = true;

  const created = createTerminalInScene({
    projectId: found.project.id,
    worktreeId: found.worktree.id,
    terminal: base,
    origin: "user",
  });
  if (useWorkdeskViewStore.getState().mode === "grid") {
    showTerminalInGrid(created.id);
  } else {
    flyToChatTile(created.id);
  }

  const copyBrief = () => {
    void navigator.clipboard?.writeText(brief.prompt).catch(() => {});
  };

  try {
    const started = await startTerminalChat(created.id);
    if (!started) {
      useProjectStore.getState().setTerminalChatMode(found.project.id, found.worktree.id, created.id, false);
      useNotificationStore.getState().notify("warn", t.chat_carry_over_failed, undefined, undefined, {
        actions: [{ label: "Copy context", run: copyBrief }],
      });
      return created.id;
    }
    const delivered = await sendToManagerChat(created.id, brief.prompt);
    if (!delivered) {
      useNotificationStore.getState().notify("warn", t.chat_carry_over_failed, undefined, undefined, {
        actions: [{ label: "Copy context", run: copyBrief }],
      });
      return created.id;
    }
    useNotificationStore.getState().notify("info", t.chat_carry_over_toast);
    return created.id;
  } catch (error) {
    useNotificationStore.getState().notify(
      "warn",
      error instanceof Error ? error.message : t.chat_carry_over_failed,
      undefined,
      undefined,
      { actions: [{ label: "Copy context", run: copyBrief }] },
    );
    return created.id;
  }
}

/** Reports whether the chat composer currently has unsent text so host wakes hold until sent/cleared. */
export function setChatDraftState(terminalId: string, hasDraft: boolean): Promise<void> {
  return window.feynest.chat.setDraftState(terminalId, hasDraft);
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

export function answerManagerApproval(terminalId: string, requestId: string, decision: ApprovalDecision, note?: string): Promise<SettleAskResult> {
  return window.feynest.chat.answer(terminalId, requestId, decision, note);
}

/**
 * Feeds the engine's events into the store, and keeps the terminal's
 * session id in step with the chat's, so "Open in terminal" and the next
 * launch resume the right conversation.
 */
export function installManagerChatListener(): () => void {
  return window.feynest.chat.onEvents((items) => {
    useManagerChatStore.getState().applyAll(items);
    for (const { terminalId, event } of items) if (event.kind === "session") recordChatSession(terminalId, event.sessionId);
  });
}

export function answerChatQuestion(terminalId: string, requestId: string, answers: Record<string, string[]> | null): Promise<SettleAskResult> {
  return window.feynest.chat.answerQuestion(terminalId, requestId, answers);
}

export function configureChat(terminalId: string, settings: { model?: string | null; effort?: string | null; mode?: string | null }): Promise<void> {
  return window.feynest.chat.configure(terminalId, settings).then(() => {
    const found = findTerminal(terminalId);
    if (!found || !settings.mode || settings.mode === "plan") return;
    const full = settings.mode === "full-access";
    if (agentSupportsStickyFullAccess(found.terminal.type)) {
      usePreferencesStore.getState().setAgentFullAccess(found.terminal.type, full);
      useProjectStore.getState().updateTerminalAutoApprove(found.project.id, found.worktree.id, terminalId, full);
    }
  });
}

/**
 * The same from a paired phone, for that chat alone: it may be on a workdesk
 * that isn't open, and it never changes what new agents start with.
 */
export async function configureChatFromPhone(terminalId: string, settings: { model?: string | null; effort?: string | null; mode?: string }): Promise<void> {
  await window.feynest.chat.configure(terminalId, settings);
  if (!settings.mode || settings.mode === "plan") return;
  const full = settings.mode === "full-access";
  const found = findTerminal(terminalId);
  if (!found) useCanvasRegistryStore.getState().setFrozenAutoApprove(terminalId, full);
  else if (agentSupportsStickyFullAccess(found.terminal.type)) useProjectStore.getState().updateTerminalAutoApprove(found.project.id, found.worktree.id, terminalId, full);
}
