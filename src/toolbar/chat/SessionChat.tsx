import { useEffect, useRef, useState } from "react";
import { StartedWithMemory } from "../../components/StartedWithMemory";
import { useT } from "../../i18n/useT";
import { agentSupportsMidTurnSteer, findAgentAdapter } from "../../../shared/agent-adapters";
import { useManagerTranscript } from "../../stores/managerChatStore";
import {
  answerChatQuestion,
  answerManagerApproval,
  configureChat,
  ensureManagerChat,
  interruptManagerChat,
  sendNowToManagerChat,
  sendToManagerChat,
  setChatDraftState,
} from "../../actions/managerChatMode";
import { useNotificationStore } from "../../stores/notificationStore";
import { CanvasAsks } from "../../board/CanvasAskCard";
import { ApprovalCards, ChatThread } from "./ChatThread";
import { canSwitchToAuto } from "./composerSettingsModel";
import { QuestionForm } from "./QuestionForm";
import { ComposerSettings } from "./ComposerSettings";
import { LimitCard, PlanCard, QueuedMessages, UsageMeter, useQueue, useQueueSender } from "./LongRunning";
import { ComposerBox, useAttachments } from "./Composer";
import { TaskTray } from "./TaskTray";
import type { ChatAttachmentInfo } from "../../../shared/chat-events";

const notifyFailure = (error: unknown) => useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));
import { useManagerChatStore, useTakeChatNote } from "../../stores/managerChatStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { chatFontStyle } from "./ChatTextSize";
import { FailureCard } from "./FailureCard";
import { RetryLine } from "./RecoveryControls";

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
  onStop,
  compact = false,
  settings,
  meter,
  behind,
  place,
  agent,
}: {
  terminalId: string;
  running: boolean;
  placeholder: string;
  onSend: (text: string, attachments: ChatAttachmentInfo[]) => Promise<boolean>;
  onSendNow?: (text: string, attachments: ChatAttachmentInfo[]) => Promise<boolean>;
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
}) {
  const [draft, setDraft] = useState("");
  useTakeChatNote(terminalId, setDraft);
  const [sending, setSending] = useState(false);
  const attachments = useAttachments(terminalId);
  const hasDraft = draft.trim().length > 0;
  useEffect(() => {
    void setChatDraftState(terminalId, hasDraft).catch(() => {});
  }, [terminalId, hasDraft]);
  useEffect(() => {
    return () => {
      void setChatDraftState(terminalId, false).catch(() => {});
    };
  }, [terminalId]);
  const ready = (draft.trim() || attachments.items.length > 0) && !attachments.busy;
  const dispatch = async (fn: (text: string, files: ChatAttachmentInfo[]) => Promise<boolean>) => {
    if (!ready || sending) return;
    setSending(true);
    try {
      if (await fn(draft.trim(), attachments.items)) {
        setDraft("");
        attachments.clear();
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
        value={draft}
        onChange={setDraft}
        onSubmit={() => void dispatch(onSend)}
        placeholder={placeholder}
        rows={compact ? 1 : 2}
        attachments={attachments}
        settings={settings}
        meter={meter}
        compact={compact}
        canSend={!!ready && !sending}
        running={running}
        onStop={onStop}
        onSendNow={onSendNow ? () => void dispatch(onSendNow) : undefined}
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
  const started = useRef(false);
  // After a restart, or opened from its node: catch up, and start its agent
  // again on the same session if it isn't running.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void ensureManagerChat(terminalId);
  }, [terminalId]);
  const agentName = findAgentAdapter(agent)?.displayName ?? agent;
  const queue = useQueue(terminalId);
  const sendNow = async (text: string, attachments: ChatAttachmentInfo[] = []) => {
    const ok = await sendToManagerChat(terminalId, text, attachments);
    if (!ok) useNotificationStore.getState().notify("warn", t.project_chat_send_not_ready);
    return ok;
  };
  const interruptsOnSendNow = !agentSupportsMidTurnSteer(agent);
  const interruptAndSend = async (text: string, attachments: ChatAttachmentInfo[] = []) => {
    const ok = await sendNowToManagerChat(terminalId, text, attachments);
    if (!ok) useNotificationStore.getState().notify("warn", t.project_chat_send_not_ready);
    return ok;
  };
  // Written while it works: queued, to go when the turn ends.
  const send = async (text: string, attachments: ChatAttachmentInfo[] = []) => {
    if (transcript.running || queue.length > 0) {
      useManagerChatStore.getState().enqueue(terminalId, text, attachments);
      return true;
    }
    return sendNow(text, attachments);
  };
  useQueueSender(terminalId, transcript, sendNow);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-chat-body="" data-chat-surface="" style={chatFontStyle(chatFontScale)}>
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
      />
      {!transcript.running && (transcript.failure || transcript.problem) && (
        <FailureCard terminalId={terminalId} agent={agent} transcript={transcript} compact={compact} />
      )}
      <RetryLine terminalId={terminalId} transcript={transcript} compact={compact} />
      <PlanCard transcript={transcript} />
      <LimitCard terminalId={terminalId} transcript={transcript} agentName={agentName} />
      <ChatComposer
        terminalId={terminalId}
        running={transcript.running}
        placeholder={t.reader_message_session}
        onSend={send}
        onSendNow={interruptsOnSendNow ? interruptAndSend : undefined}
        onStop={() => void interruptManagerChat(terminalId)}
        compact={compact}
        agent={agent}
        settings={<ComposerSettings terminalId={terminalId} transcript={transcript} agent={agent} />}
        meter={<UsageMeter transcript={transcript} agent={agent} terminalId={terminalId} />}
        behind={
          <>
            <TaskTray terminalId={terminalId} agent={agent} />
            <QueuedMessages
              terminalId={terminalId}
              interruptsOnSendNow={interruptsOnSendNow}
              onSendNow={(text, attachments) => void interruptAndSend(text, attachments).catch(notifyFailure)}
            />
            <CanvasAsks terminalId={terminalId} />
            <ApprovalCards
              approvals={transcript.approvals}
              onAnswer={(id, decision, note) => void answerManagerApproval(terminalId, id, decision, note)}
              onPlanMode={(mode) => void configureChat(terminalId, { mode })}
              onSwitchToAuto={canSwitchToAuto(transcript) ? () => void configureChat(terminalId, { mode: "auto" }) : undefined}
              onFollowUp={(text) => useManagerChatStore.getState().enqueue(terminalId, text, [])}
              agent={agent}
            />
            {transcript.questions[0] && (
              <QuestionForm
                key={transcript.questions[0].requestId}
                pending={transcript.questions[0]}
                agentName={agentName}
                onSubmit={(answers) => void answerChatQuestion(terminalId, transcript.questions[0].requestId, answers)}
                onSkip={() => void answerChatQuestion(terminalId, transcript.questions[0].requestId, null)}
              />
            )}
          </>
        }
      />
    </div>
  );
}
