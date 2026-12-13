import { create } from "zustand";
import { findAgentAdapter } from "../../shared/agent-adapters";
import type { HandoffReason, HandoffTarget } from "../../shared/chat-handoff";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useProjectStore } from "../stores/projectStore";
import type { TerminalData } from "../types";
import { visibleCanvasCenter } from "./dockActions";
import { hasChatMode, sendToManagerChat, startTerminalChat } from "./managerChatMode";
import { currentManagerId, startManager } from "./managerSeat";
import { openListedLiveChat } from "./openSession";
import { findTerminal } from "./terminalLookup";
import { createTerminalInScene } from "./terminalSceneActions";

/**
 * Cross-Harness Handoff modal state & launch action (Phase 4A).
 *
 * Lets the user continue any chat (manager or regular) in another built-in
 * harness, saved Harness Profile (e.g. OpenRouter / Ollama), or installed ACP
 * / Custom CLI — carrying an instant structured transcript brief while keeping
 * the original chat open for reference.
 */

export interface ChatHandoffRequest {
  terminalId: string;
  reason: HandoffReason;
}

interface ChatHandoffStore {
  request: ChatHandoffRequest | null;
  open: (terminalId: string, reason?: HandoffReason) => void;
  close: () => void;
}

export const useChatHandoffStore = create<ChatHandoffStore>((set) => ({
  request: null,
  open: (terminalId, reason = "manual") => set({ request: { terminalId, reason } }),
  close: () => set({ request: null }),
}));

export function openChatHandoff(terminalId: string, reason: HandoffReason = "manual"): void {
  useChatHandoffStore.getState().open(terminalId, reason);
}

/** Human-readable name for the source harness/profile/custom agent of a terminal. */
export function resolveHandoffSourceLabel(
  terminal: Pick<TerminalData, "type" | "profileId" | "customAgentId" | "customTitle">,
): string {
  if (terminal.profileId) {
    const profile = useHarnessProfilesStore.getState().profiles.find((p) => p.id === terminal.profileId);
    if (profile?.label) return profile.label;
  }
  if (terminal.customAgentId) {
    const agent = useCustomAgentsStore.getState().agents.find((a) => a.id === terminal.customAgentId);
    if (agent?.name) return agent.name;
  }
  return findAgentAdapter(terminal.type)?.displayName ?? terminal.customTitle ?? terminal.type;
}

export interface ExecuteChatHandoffOptions {
  terminalId: string;
  target: HandoffTarget;
  brief: string;
  /** When handing off the current workdesk manager, whether the new chat takes the manager seat (default true). */
  takeOverManager?: boolean;
}

/**
 * Launches the target harness/profile/custom agent in the same workspace with
 * the handoff brief, keeping the original chat open as reference.
 */
export async function executeChatHandoff(options: ExecuteChatHandoffOptions): Promise<string | null> {
  const { terminalId, target, brief, takeOverManager = true } = options;
  const found = findTerminal(terminalId);
  if (!found) {
    useNotificationStore.getState().notify("warn", "Couldn't find the original chat to hand off.");
    return null;
  }

  const trimmedBrief = brief.trim();
  const isManager = currentManagerId() === terminalId;
  const namedTitle =
    target.kind === "profile" || target.kind === "custom" || target.kind === "account"
      ? target.label
      : undefined;

  // Manager handoff: seat the new harness/profile/custom agent as manager and
  // pass the structured handoff brief as its first message.
  if (isManager && takeOverManager) {
    const ok = startManager(target.terminalType, {
      projectId: found.project.id,
      worktreeId: found.worktree.id,
      ...(target.profileId ? { profileId: target.profileId } : {}),
      ...(target.customAgentId ? { customAgentId: target.customAgentId } : {}),
      ...(target.accountId ? { accountId: target.accountId } : {}),
      ...(namedTitle ? { title: namedTitle, role: namedTitle } : {}),
      ...(trimmedBrief ? { firstMessage: trimmedBrief } : {}),
    });
    if (ok) {
      useNotificationStore.getState().notify("info", `Continued manager in ${target.label}`);
      return currentManagerId();
    }
    return null;
  }

  // Regular chat (or manager opened as a standalone chat): spawn a fresh
  // agent in the same project/worktree, focus it, and send the handoff brief.
  const opensInChat = hasChatMode(target.terminalType, target.customAgentId);
  const created = createTerminalInScene({
    projectId: found.project.id,
    worktreeId: found.worktree.id,
    type: target.terminalType,
    ...(target.profileId ? { profileId: target.profileId } : {}),
    ...(target.customAgentId ? { customAgentId: target.customAgentId } : {}),
    ...(target.accountId ? { accountId: target.accountId } : {}),
    ...(namedTitle ? { title: namedTitle, role: namedTitle } : {}),
    parentTerminalId: terminalId,
    position: visibleCanvasCenter(),
    ...(!opensInChat && trimmedBrief ? { initialPrompt: trimmedBrief } : {}),
  });

  if (opensInChat) {
    useProjectStore.getState().setTerminalChatMode(found.project.id, found.worktree.id, created.id, true);
    openListedLiveChat(created.id);
    const started = await startTerminalChat(created.id);
    if (started && trimmedBrief) {
      const sent = await sendToManagerChat(created.id, trimmedBrief);
      if (!sent) {
        useNotificationStore.getState().notify("warn", `Opened ${target.label}, but couldn't send the handoff brief automatically.`);
      }
    }
  } else {
    openListedLiveChat(created.id);
  }

  useNotificationStore.getState().notify("info", `Continued in ${target.label}`);
  return created.id;
}
