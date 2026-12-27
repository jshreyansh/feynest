import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { ChatQueuedMessage } from "../../../shared/chat-outbox";
import { editQueuedMessage, removeQueuedMessage } from "../../actions/managerChatMode";
import { useT } from "../../i18n/useT";
import { PaperclipIcon } from "./Attachments";
import { useQueue } from "./LongRunning";
import { useReceipt } from "./QueuedBubbles";

/**
 * Editable row for one queued message, shared by the 1-line Queued strip and
 * the Queued group inside expanded Activity.
 */
export function QueuedRow({
  terminalId,
  item,
  label,
  interruptsOnSendNow,
  onSendNow,
}: {
  terminalId: string;
  item: ChatQueuedMessage;
  label: string;
  interruptsOnSendNow: boolean;
  onSendNow: (id: string) => void;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.text);
  const icon = "tc-sq-ctl inline-flex h-6 w-6 shrink-0 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]";
  const sendNowTitle = interruptsOnSendNow ? t.chat_queued_interrupt_send_now : t.chat_queued_send_now;

  const receipt = useReceipt(terminalId, item);
  // Next in line needs no words here; what waits for the person does.
  const waits = receipt.kind !== "next" && receipt.kind !== "after";

  return (
    <div className="tc-dock-qrow" title={receipt.text}>
      <span className="tc-dock-qtag">{label}</span>
      {editing ? (
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && draft.trim()) {
              void editQueuedMessage(terminalId, item.id, draft.trim());
              setEditing(false);
            } else if (e.key === "Escape") setEditing(false);
          }}
          onBlur={() => setEditing(false)}
          aria-label={t.chat_queued_edit}
          className="min-w-0 flex-1 bg-transparent text-[length:var(--text-sm)] text-[var(--text-primary)] outline-none"
        />
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-1.5" title={[item.text, ...(item.attachments ?? []).map((a) => a.name)].filter(Boolean).join("\n")}>
          <span className="min-w-0 truncate text-[var(--text-secondary)]">{item.text}</span>
          {item.attachments?.length ? (
            <span className="inline-flex shrink-0 items-center gap-0.5 text-[length:var(--text-xs)] text-[var(--text-muted)]">
              <PaperclipIcon size={11} />
              {item.attachments.length}
            </span>
          ) : null}
          {waits && <span className="shrink-0 text-[length:var(--text-xs)] text-[var(--status-warn-ink)]">{receipt.text}</span>}
        </span>
      )}
      <span className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          className={icon}
          title={sendNowTitle}
          aria-label={sendNowTitle}
          style={interruptsOnSendNow ? { color: "var(--amber)" } : undefined}
          onClick={() => onSendNow(item.id)}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 8h10M9 4l4 4-4 4" />
          </svg>
        </button>
        <button
          type="button"
          className={icon}
          title={t.chat_queued_edit}
          aria-label={t.chat_queued_edit}
          onClick={() => {
            setDraft(item.text);
            setEditing(true);
          }}
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 13h3l7-7-3-3-7 7z" />
          </svg>
        </button>
        <button type="button" className={icon} title={t.chat_queued_remove} aria-label={t.chat_queued_remove} onClick={() => void removeQueuedMessage(terminalId, item.id)}>
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </span>
    </div>
  );
}

/**
 * Slot 2: 1 compact line above Activity when no ask is open and Activity is
 * closed. `+N` expands inline; when an ask is open or Activity is open, queued
 * messages fold into Activity so they are never shown twice.
 */
export function QueuedStrip({
  terminalId,
  interruptsOnSendNow = false,
  onSendNow,
}: {
  terminalId: string;
  interruptsOnSendNow?: boolean;
  onSendNow: (id: string) => void;
}) {
  const t = useT();
  const queue = useQueue(terminalId);
  const [expanded, setExpanded] = useState(false);
  if (queue.length === 0) return null;
  const rest = queue.length - 1;
  const Chev = expanded ? ChevronDown : ChevronUp;

  return (
    <div className="tc-behind tc-dock-queue" role="region" aria-label={t.dock.queuedTitle}>
      <div className="tc-dock-qhead">
        <QueuedRow
          terminalId={terminalId}
          item={queue[0]}
          label={t.chat_queued_next}
          interruptsOnSendNow={interruptsOnSendNow}
          onSendNow={onSendNow}
        />
        {rest > 0 && (
          <button
            type="button"
            className="tc-dock-qmore"
            aria-expanded={expanded}
            title={t.dock.showQueue}
            onClick={() => setExpanded((v) => !v)}
          >
            <span>{t.dock.moreQueued(rest)}</span>
            <Chev size={12} aria-hidden="true" />
          </button>
        )}
      </div>
      {expanded && rest > 0 && (
        <div className="tc-dock-qrest">
          {queue.slice(1).map((q, i) => (
            <QueuedRow
              key={q.id}
              terminalId={terminalId}
              item={q}
              label={t.chat_queued(i + 2)}
              interruptsOnSendNow={interruptsOnSendNow}
              onSendNow={onSendNow}
            />
          ))}
        </div>
      )}
    </div>
  );
}
