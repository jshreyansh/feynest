import { create } from "zustand";
import { findAgentAdapter } from "../../shared/agent-adapters";
import type { HandoffReason, HandoffTarget } from "../../shared/chat-handoff";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import {
  useNotificationStore,
  type NotificationAction,
  type NotificationType,
  type NotifyOptions,
} from "../stores/notificationStore";
import { useProjectStore } from "../stores/projectStore";
import type { TerminalData } from "../types";
import { visibleCanvasCenter } from "./dockActions";
import { hasChatMode, sendToManagerChat, startTerminalChat } from "./managerChatMode";
import { currentManagerId, startManager } from "./managerSeat";
import { openListedLiveChat } from "./openSession";
import { findTerminal } from "./terminalLookup";
import { createTerminalInScene } from "./terminalSceneActions";

/**
 * Cross-Harness Handoff modal state & launch action (Phase 4A + Phase 2 Truthful Receipt).
 *
 * Lets the user continue any chat (manager or regular) in another built-in
 * harness, saved Harness Profile (e.g. OpenRouter / Ollama), or installed ACP
 * / Custom CLI — carrying an instant structured transcript brief while keeping
 * the original chat open for reference.
 *
 * Truth rule: "Continued in …" is shown ONLY when `delivered === true`.
 * If the target chat opened but failed to start or send the brief, Feynest
 * reports `"Opened {agent}. The brief wasn't sent."` with retry & copy helpers.
 */

export interface ChatHandoffRequest {
  terminalId: string;
  reason: HandoffReason;
}

export interface ChatHandoffReceipt {
  terminalId: string | null;
  opened: boolean;
  started: boolean;
  delivered: boolean;
  targetLabel: string;
  brief: string;
  error?: string;
  retry?: () => Promise<ChatHandoffReceipt>;
  copyBrief?: () => Promise<boolean>;
}

interface ChatHandoffStore {
  request: ChatHandoffRequest | null;
  lastReceipt: ChatHandoffReceipt | null;
  open: (terminalId: string, reason?: HandoffReason) => void;
  close: () => void;
  setLastReceipt: (receipt: ChatHandoffReceipt | null) => void;
}

export const useChatHandoffStore = create<ChatHandoffStore>((set) => ({
  request: null,
  lastReceipt: null,
  open: (terminalId, reason = "manual") => set({ request: { terminalId, reason } }),
  close: () => set({ request: null }),
  setLastReceipt: (lastReceipt) => set({ lastReceipt }),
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

export interface ExecuteChatHandoffDeps {
  findTerminal?: typeof findTerminal;
  currentManagerId?: typeof currentManagerId;
  startManager?: typeof startManager;
  hasChatMode?: typeof hasChatMode;
  createTerminalInScene?: typeof createTerminalInScene;
  setTerminalChatMode?: (
    projectId: string,
    worktreeId: string,
    terminalId: string,
    chatMode: boolean,
  ) => void;
  openListedLiveChat?: typeof openListedLiveChat;
  startTerminalChat?: typeof startTerminalChat;
  sendToManagerChat?: typeof sendToManagerChat;
  visibleCanvasCenter?: typeof visibleCanvasCenter;
  notify?: (
    type: NotificationType,
    message: string,
    action?: NotificationAction,
    label?: string,
    options?: NotifyOptions,
  ) => string;
  copyText?: (text: string) => Promise<boolean>;
}

async function defaultCopyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Launches the target harness/profile/custom agent in the same workspace with
 * the handoff brief, keeping the original chat open as reference.
 */
export async function executeChatHandoff(
  options: ExecuteChatHandoffOptions,
  deps: ExecuteChatHandoffDeps = {},
): Promise<ChatHandoffReceipt> {
  const { terminalId, target, brief, takeOverManager = true } = options;
  const lookup = deps.findTerminal ?? findTerminal;
  const getManagerId = deps.currentManagerId ?? currentManagerId;
  const launchManager = deps.startManager ?? startManager;
  const supportsChat = deps.hasChatMode ?? hasChatMode;
  const spawnTerminal = deps.createTerminalInScene ?? createTerminalInScene;
  const setChatMode =
    deps.setTerminalChatMode ??
    ((projectId, worktreeId, id, enabled) =>
      useProjectStore.getState().setTerminalChatMode(projectId, worktreeId, id, enabled));
  const openLiveChat = deps.openListedLiveChat ?? openListedLiveChat;
  const startChat = deps.startTerminalChat ?? startTerminalChat;
  const sendChat = deps.sendToManagerChat ?? sendToManagerChat;
  const center = deps.visibleCanvasCenter ?? visibleCanvasCenter;
  const notify = deps.notify ?? ((...args) => useNotificationStore.getState().notify(...args));
  const copyText = deps.copyText ?? defaultCopyText;

  const trimmedBrief = brief.trim();
  const copyBrief = async (): Promise<boolean> => {
    const ok = await copyText(trimmedBrief);
    if (ok) {
      notify("info", "Copied handoff brief.");
    } else {
      notify("warn", "Couldn't copy the handoff brief.");
    }
    return ok;
  };

  const found = lookup(terminalId);
  if (!found) {
    const receipt: ChatHandoffReceipt = {
      terminalId: null,
      opened: false,
      started: false,
      delivered: false,
      targetLabel: target.label,
      brief: trimmedBrief,
      error: "Couldn't find the original chat to hand off.",
      copyBrief,
    };
    useChatHandoffStore.getState().setLastReceipt(receipt);
    notify("warn", receipt.error!);
    return receipt;
  }

  const isManager = getManagerId() === terminalId;
  const namedTitle =
    target.kind === "profile" || target.kind === "custom" || target.kind === "account"
      ? target.label
      : undefined;

  // Manager handoff: seat the new harness/profile/custom agent as manager and
  // pass the structured handoff brief as its first message.
  if (isManager && takeOverManager) {
    const opensManagerInChat = supportsChat(target.terminalType, target.customAgentId);
    const ok = launchManager(target.terminalType, {
      projectId: found.project.id,
      worktreeId: found.worktree.id,
      ...(target.profileId ? { profileId: target.profileId } : {}),
      ...(target.customAgentId ? { customAgentId: target.customAgentId } : {}),
      ...(target.accountId ? { accountId: target.accountId } : {}),
      ...(namedTitle ? { title: namedTitle, role: namedTitle } : {}),
      ...(!opensManagerInChat && trimmedBrief ? { firstMessage: trimmedBrief } : {}),
    });
    if (!ok) {
      const receipt: ChatHandoffReceipt = {
        terminalId: null,
        opened: false,
        started: false,
        delivered: false,
        targetLabel: target.label,
        brief: trimmedBrief,
        error: `Couldn't open ${target.label} as manager.`,
        copyBrief,
      };
      useChatHandoffStore.getState().setLastReceipt(receipt);
      return receipt;
    }

    const managerId = getManagerId();
    if (opensManagerInChat && managerId && trimmedBrief) {
      const deliverToManager = async (): Promise<ChatHandoffReceipt> => {
        let started = false;
        let delivered = false;
        let error: string | undefined;
        try {
          started = await startChat(managerId);
        } catch (err) {
          started = false;
          error = err instanceof Error ? err.message : String(err);
        }
        if (started) {
          try {
            delivered = await sendChat(managerId, trimmedBrief);
            if (!delivered) error = "The brief wasn't sent.";
          } catch (err) {
            delivered = false;
            error = err instanceof Error ? err.message : String(err);
          }
        } else if (!error) {
          error = "The chat didn't start.";
        }
        const nextReceipt: ChatHandoffReceipt = {
          terminalId: managerId,
          opened: true,
          started,
          delivered,
          targetLabel: target.label,
          brief: trimmedBrief,
          ...(error ? { error } : {}),
          retry: deliverToManager,
          copyBrief,
        };
        useChatHandoffStore.getState().setLastReceipt(nextReceipt);
        if (delivered) {
          notify("info", `Continued manager in ${target.label}`);
        } else {
          notify(
            "warn",
            `Opened ${target.label}. The brief wasn't sent.`,
            undefined,
            undefined,
            {
              actions: [
                { label: "Send again", run: () => void deliverToManager() },
                { label: "Copy brief", run: () => void copyBrief() },
              ],
            },
          );
        }
        return nextReceipt;
      };
      return deliverToManager();
    }

    const receipt: ChatHandoffReceipt = {
      terminalId: managerId,
      opened: true,
      started: true,
      delivered: true,
      targetLabel: target.label,
      brief: trimmedBrief,
      copyBrief,
    };
    useChatHandoffStore.getState().setLastReceipt(receipt);
    notify("info", `Continued manager in ${target.label}`);
    return receipt;
  }

  // Regular chat (or manager opened as a standalone chat): spawn a fresh
  // agent in the same project/worktree, focus it, and send the handoff brief.
  const opensInChat = supportsChat(target.terminalType, target.customAgentId);
  const created = spawnTerminal({
    projectId: found.project.id,
    worktreeId: found.worktree.id,
    type: target.terminalType,
    ...(target.profileId ? { profileId: target.profileId } : {}),
    ...(target.customAgentId ? { customAgentId: target.customAgentId } : {}),
    ...(target.accountId ? { accountId: target.accountId } : {}),
    ...(namedTitle ? { title: namedTitle, role: namedTitle } : {}),
    parentTerminalId: terminalId,
    position: center(),
    ...(!opensInChat && trimmedBrief ? { initialPrompt: trimmedBrief } : {}),
  });

  if (opensInChat) {
    setChatMode(found.project.id, found.worktree.id, created.id, true);
    openLiveChat(created.id);

    const deliver = async (): Promise<ChatHandoffReceipt> => {
      let started = false;
      let delivered = false;
      let error: string | undefined;

      try {
        started = await startChat(created.id);
      } catch (err) {
        started = false;
        error = err instanceof Error ? err.message : String(err);
      }

      if (!started) {
        error = error ?? "Chat didn't start.";
      } else if (!trimmedBrief) {
        delivered = true;
      } else {
        try {
          delivered = await sendChat(created.id, trimmedBrief);
          if (!delivered) {
            error = "The brief wasn't sent.";
          }
        } catch (err) {
          delivered = false;
          error = err instanceof Error ? err.message : String(err);
        }
      }

      const receipt: ChatHandoffReceipt = {
        terminalId: created.id,
        opened: true,
        started,
        delivered,
        targetLabel: target.label,
        brief: trimmedBrief,
        ...(error ? { error } : {}),
        retry: deliver,
        copyBrief,
      };
      useChatHandoffStore.getState().setLastReceipt(receipt);

      if (delivered) {
        notify("info", `Continued in ${target.label}`);
      } else {
        notify(
          "warn",
          `Opened ${target.label}. The brief wasn't sent.`,
          undefined,
          undefined,
          {
            actions: [
              { label: "Send again", run: () => void deliver() },
              { label: "Copy brief", run: () => void copyBrief() },
            ],
          },
        );
      }
      return receipt;
    };

    return deliver();
  }

  openLiveChat(created.id);
  const receipt: ChatHandoffReceipt = {
    terminalId: created.id,
    opened: true,
    started: true,
    delivered: true,
    targetLabel: target.label,
    brief: trimmedBrief,
    copyBrief,
  };
  useChatHandoffStore.getState().setLastReceipt(receipt);
  notify("info", `Continued in ${target.label}`);
  return receipt;
}
