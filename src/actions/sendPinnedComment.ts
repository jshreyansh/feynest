import { getWorkspaceManagerTerminalId } from "../stores/canvasRegistryStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { useChatDraftStore } from "../stores/chatDraftStore";
import { useNotificationStore } from "../stores/notificationStore";
import { openListedLiveChat } from "./openSession";
import { findTerminal } from "./terminalLookup";

export interface PinnedCommentWords {
  sent: string;
  copied: string;
  failed: string;
}

/**
 * A comment pinned on something an agent made (a Design Board, a page on this
 * computer), put in a message box for the person to send: the agent's own chat
 * if it's still open, otherwise the workdesk manager's. False when neither the
 * chat nor the clipboard took it, so the words can stay where they were typed.
 */
export async function sendPinnedComment(
  note: string,
  author: string | null | undefined,
  words: PinnedCommentWords,
  opts: {
    /** Only an author with a chat of its own: one in a plain terminal has no message box to show this in. */
    chatOnly?: boolean;
    picture?: File | null;
  } = {},
): Promise<boolean> {
  const notify = useNotificationStore.getState().notify;
  const managerId = getWorkspaceManagerTerminalId();
  const found = author && author !== managerId ? findTerminal(author) : null;
  const creator = found && (!opts.chatOnly || found.terminal.chatMode) ? found.terminal.id : null;
  try {
    if (creator) {
      useChatDraftStore.getState().setText(creator, (prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${note}` : note));
      openListedLiveChat(creator);
    } else {
      const dock = useChatDockStore.getState();
      // One the chat hasn't taken yet (no manager so far) stays, with this after it.
      dock.insertIntoDraft(dock.draftInsert ? `${dock.draftInsert}\n\n${note}` : note);
    }
  } catch {
    try {
      await navigator.clipboard.writeText(note);
      notify("warn", words.copied);
      return true;
    } catch {
      notify("error", words.failed);
      return false;
    }
  }
  const chat = creator ?? managerId;
  if (opts.picture && chat) await attach(chat, opts.picture);
  notify("info", words.sent);
  // A copy is a convenience. It's refused while the page itself has the focus, and nothing is lost.
  await navigator.clipboard?.writeText(note).catch(() => {});
  return true;
}

async function attach(chat: string, picture: File): Promise<void> {
  const drafts = useChatDraftStore.getState();
  drafts.beginAttach(chat);
  try {
    const result = await window.feynest.chat.attachFiles([picture]);
    drafts.appendAttachments(chat, result.attachments);
    if (result.errors.length) useNotificationStore.getState().notify("warn", result.errors.join("\n"));
  } catch (error) {
    useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));
  } finally {
    drafts.endAttach(chat);
  }
}
