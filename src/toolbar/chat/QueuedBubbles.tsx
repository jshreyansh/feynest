import { Check, CircleAlert } from "lucide-react";
import { EMPTY_QUEUE, queueReceipt, type ChatQueue, type ChatQueuedMessage, type QueueReceipt } from "../../../shared/chat-outbox";
import type { ChatTranscript } from "../../../shared/chat-transcript";
import { useT } from "../../i18n/useT";
import { useManagerChatStore } from "../../stores/managerChatStore";
import { AttachmentTile } from "./Attachments";

function receiptText(t: ReturnType<typeof useT>, queue: ChatQueue, item: ChatQueuedMessage): { kind: QueueReceipt; text: string } {
  const kind = queueReceipt(queue, item);
  return { kind, text: t.chat_receipt[kind] };
}

/** What is known of a waiting message, in words. */
export function useReceipt(terminalId: string, item: ChatQueuedMessage): { kind: QueueReceipt; text: string } {
  const t = useT();
  return receiptText(t, useManagerChatStore((s) => s.transcripts[terminalId]?.queue) ?? EMPTY_QUEUE, item);
}

/**
 * What the person sent and the agent hasn't read, as messages of theirs at
 * the end of the thread, each saying what is known of it: only the main
 * process, which saved them, puts them here (T-147). Sending one now,
 * rewording and removing stay above the message box.
 */
export function QueuedBubbles({ transcript }: { transcript: ChatTranscript }) {
  const t = useT();
  const { queue } = transcript;
  if (queue.items.length === 0) return null;
  return (
    <div role="group" aria-label={t.dock.queuedTitle}>
      {queue.items.map((item) => {
        const receipt = receiptText(t, queue, item);
        const unsure = receipt.kind === "unconfirmed" || receipt.kind === "failed";
        const Icon = unsure ? CircleAlert : Check;
        return (
          <div key={item.id} className="tc-enter-fade-up mb-[18px] flex flex-col items-end" data-queued-id={item.id}>
            {item.attachments?.length ? (
              <div className="mb-1.5 flex max-w-[86%] flex-wrap justify-end gap-2">
                {item.attachments.map((a, i) => (
                  <AttachmentTile key={a.id ?? i} attachment={a} />
                ))}
              </div>
            ) : null}
            {item.text && (
              <div
                className="max-w-[86%] whitespace-pre-wrap break-words border border-[var(--border)] bg-[var(--surface-hover)] px-3.5 py-2.5 text-[var(--text-primary)]"
                style={{ fontSize: "var(--text-md)", borderRadius: "16px 16px 6px 16px", cornerShape: "squircle", lineHeight: 1.65 } as React.CSSProperties}
              >
                {item.text}
              </div>
            )}
            <div
              role="status"
              className={`mt-1 flex items-center gap-1 text-[length:var(--text-xs)] ${unsure ? "text-[var(--status-warn-ink)]" : "text-[var(--text-muted)]"}`}
            >
              <Icon size={11} strokeWidth={1.75} aria-hidden="true" />
              {receipt.text}
            </div>
          </div>
        );
      })}
    </div>
  );
}
