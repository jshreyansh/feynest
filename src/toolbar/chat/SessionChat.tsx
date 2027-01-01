import { useEffect, useRef, useState } from "react";
import { StartedWithMemory } from "../../components/StartedWithMemory";
import { useT } from "../../i18n/useT";
import { agentSupportsMidTurnSteer, findAgentAdapter } from "../../../shared/agent-adapters";
import { useManagerTranscript } from "../../stores/managerChatStore";
import {
  ensureManagerChat,
  interruptManagerChat,
  queueForManagerChat,
  sendNowToManagerChat,
  sendQueuedNow,
  sendToManagerChat,
  setChatDraftState,
} from "../../actions/managerChatMode";
import { useNotificationStore } from "../../stores/notificationStore";
import { ChatThread } from "./ChatThread";
import { ComposerSettings } from "./ComposerSettings";
import { LimitCard, PlanCard, UsageMeter } from "./LongRunning";
import { ComposerBox, useAttachments } from "./Composer";
import { ComposerDock, dockPlaceholder } from "./ComposerDock";
import { useDockAsks } from "./useDockAsks";
import type { ChatAttachmentInfo } from "../../../shared/chat-events";

import { useTakeChatNote } from "../../stores/managerChatStore";
import { useChatDraftReply, useChatDraftStore, useChatDraftText } from "../../stores/chatDraftStore";
import { useRepeatOfferStore } from "../../stores/repeatOfferStore";
import { formatQuotedReply } from "../../../shared/chat-reply";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { chatFontStyle } from "./ChatTextSize";
import { FailureCard } from "./FailureCard";
import { failureSurface, repeatedFailureNote } from "./failureSurface";
import { ownStuck } from "./dockModel";
import { RetryLine } from "./RecoveryControls";
import { CloudSessionBar, useHidesTokenUsage } from "./CloudSessionBar";

/**
 * A chat with one session that isn't the manager: a past session continued
 * in chat. The reader shows it live beside the manager's chat, and its node
 * on the canvas shows the same conversation (T6's engine runs it, keyed by
 * the node's terminal id).
 */

export function ChatComposer({
  terminalId,
  running,
  placeholder,
  onSend,
  onSendNow,
  onSendAfter,
  onStop,
  compact = false,
  settings,
  meter,
  behind,
  place,
  agent,
  onTypingChange,
}: {
  terminalId: string;
  running: boolean;
  placeholder: string;
  onSend: (text: string, attachments: ChatAttachmentInfo[]) => Promise<boolean>;
  onSendNow?: (text: string, attachments: ChatAttachmentInfo[]) => Promise<boolean>;
  /** Keeps it for after the running turn, for an agent a message would steer. */
  onSendAfter?: (text: string, attachments: ChatAttachmentInfo[]) => Promise<boolean>;
  onStop: () => void;
  compact?: boolean;
  /** The model, effort and mode chips, under the text. */
  settings?: React.ReactNode;
  /** The usage ring, beside send. */
  meter?: React.ReactNode;
  /** Questions, approvals and queued messages, behind the box. */
  behind?: React.ReactNode;
  /** Where it works, under the box. */
  place?: React.ReactNode;
  /** Whose chat it is, for its / commands. */
  agent?: string;
  /** Reports whether the person has unsent text in the box. */
  onTypingChange?: (typing: boolean) => void;
}) {
  const [draft, setDraft] = useChatDraftText(terminalId);
  const [replyTo, setReplyTo] = useChatDraftReply(terminalId);
  useTakeChatNote(terminalId, setDraft);
  const [sending, setSending] = useState(false);
  const attachments = useAttachments(terminalId);
  const hasDraft = draft.trim().length > 0 || attachments.items.length > 0;
  useEffect(() => {
    onTypingChange?.(hasDraft);
    void setChatDraftState(terminalId, hasDraft).catch(() => {});
  }, [terminalId, hasDraft, onTypingChange]);
  useEffect(() => {
    return () => {
      void setChatDraftState(terminalId, false).catch(() => {});
    };
  }, [terminalId]);
  const ready = (draft.trim() || attachments.items.length > 0) && !attachments.busy;
  const dispatch = async (fn: (text: string, files: ChatAttachmentInfo[]) => Promise<boolean>) => {
    if (!ready || sending) return;
    const sentTerminalId = terminalId;
    const typed = draft.trim();
    const text = formatQuotedReply(replyTo, typed);
    const files = attachments.items;
    setSending(true);
    try {
      if (await fn(text, files)) {
        useChatDraftStore.getState().clearDraft(sentTerminalId);
        void useRepeatOfferStore.getState().typed(sentTerminalId, typed);
      }
    } catch (error) {
      useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className={compact ? "shrink-0 px-2 pb-2" : "shrink-0 px-3 pb-3"}>
      <ComposerBox
        chatId={terminalId}
        value={draft}
        onChange={setDraft}
        onSubmit={() => void dispatch(onSend)}
        placeholder={placeholder}
        rows={compact ? 1 : 2}
        attachments={attachments}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
        settings={settings}
        meter={meter}
        compact={compact}
        canSend={!!ready && !sending}
        running={running}
        onStop={onStop}
        onSendNow={onSendNow ? () => void dispatch(onSendNow) : undefined}
        onSendAfter={onSendAfter ? () => void dispatch(onSendAfter) : undefined}
        behind={behind}
        place={place}
        agent={agent}
      />
    </div>
  );
}

/** The conversation, its waiting approvals and the message box. */
export function SessionChatBody({ terminalId, agent, compact = false }: { terminalId: string; agent: string; compact?: boolean }) {
  const t = useT();
  const chatFontScale = usePreferencesStore((s) => s.chatFontScale);
  const transcript = useManagerTranscript(terminalId);
  const startedFor = useRef<string | null>(null);
  // After a restart, or opened from its node: catch up, and start its agent
  // again on the same session if it isn't running.
  useEffect(() => {
    if (startedFor.current === terminalId) return;
    startedFor.current = terminalId;
    void ensureManagerChat(terminalId);
  }, [terminalId]);
  const agentName = findAgentAdapter(agent)?.displayName ?? agent;
  const hidesTokenUsage = useHidesTokenUsage(terminalId);
  const [typing, setTyping] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(false);
  const { asks } = useDockAsks(terminalId);
  const surface = failureSurface(transcript);
  const stuck = ownStuck(asks, terminalId);
  const interruptsOnSendNow = !agentSupportsMidTurnSteer(agent);
  // The main process has it saved when this is true: read mid-turn where the agent can, in line where it can't.
  const deliver = (how: typeof sendToManagerChat) => async (text: string, attachments: ChatAttachmentInfo[] = []) => {
    try {
      const ok = await how(terminalId, text, attachments);
      if (!ok) useNotificationStore.getState().notify("warn", t.project_chat_send_not_ready);
      return ok;
    } catch (error) {
      useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));
      return false;
    }
  };
  const send = deliver(sendToManagerChat);
  const sendNow = deliver(sendNowToManagerChat);
  const sendAfter = deliver(queueForManagerChat);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-chat-body="" data-chat-surface="" style={chatFontStyle(chatFontScale)}>
      <CloudSessionBar terminalId={terminalId} />
      <div className="flex shrink-0 justify-end px-3 pt-1.5 empty:hidden">
        <StartedWithMemory terminalId={terminalId} variant="chat" />
      </div>
      <ChatThread
        chatId={terminalId}
        transcript={transcript}
        agent={agent}
        emptyText={t.chat_session_empty(agentName)}
        onSend={async (text) => void (await send(text))}
        onCancel={() => interruptManagerChat(terminalId)}
        onScrolledUp={setScrolledUp}
        repeatedNote={repeatedFailureNote(transcript)}
      />
      {surface === "failure" && (
        <FailureCard terminalId={terminalId} agent={agent} transcript={transcript} stuck={stuck} compact={compact} />
      )}
      <RetryLine terminalId={terminalId} transcript={transcript} compact={compact} />
      <PlanCard transcript={transcript} />
      <LimitCard terminalId={terminalId} transcript={transcript} agent={agent} agentName={agentName} stuck={stuck} />
      <ChatComposer
        terminalId={terminalId}
        running={transcript.running}
        placeholder={dockPlaceholder(terminalId, asks, t.reader_message_session, t)}
        onSend={send}
        onSendNow={interruptsOnSendNow ? sendNow : undefined}
        onSendAfter={interruptsOnSendNow ? undefined : sendAfter}
        onStop={() => void interruptManagerChat(terminalId)}
        compact={compact}
        agent={agent}
        onTypingChange={setTyping}
        settings={<ComposerSettings terminalId={terminalId} transcript={transcript} agent={agent} />}
        meter={hidesTokenUsage ? undefined : <UsageMeter transcript={transcript} agent={agent} terminalId={terminalId} />}
        behind={
          <ComposerDock
            terminalId={terminalId}
            agent={agent}
            typing={typing}
            scrolledUp={scrolledUp}
            interruptsOnSendNow={interruptsOnSendNow}
            failureShown={surface !== null}
            onSendNow={(id) => void sendQueuedNow(terminalId, id)}
          />
        }
      />
    </div>
  );
}
