import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, RotateCcw } from "lucide-react";
import { create } from "zustand";
import type { ChatQueuedMessage } from "../../../shared/chat-outbox";
import { editQueuedMessage, removeQueuedMessage } from "../../actions/managerChatMode";
import { useT } from "../../i18n/useT";
import { PaperclipIcon } from "./Attachments";
import { useQueue } from "./LongRunning";
import { useReceipt } from "./QueuedBubbles";

/** Duration of the inline Undo restore window after removing a queued message. */
export const QUEUED_UNDO_MS = 5_000;

interface UndoEntry {
  item: ChatQueuedMessage;
  expiresAt: number;
}

interface QueuedUndoStore {
  entries: Record<string, UndoEntry>;
  remember: (terminalId: string, item: ChatQueuedMessage) => void;
  clear: (terminalId: string) => void;
}

const undoTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearUndoTimer(terminalId: string) {
  const existing = undoTimers.get(terminalId);
  if (existing !== undefined) {
    clearTimeout(existing);
    undoTimers.delete(terminalId);
  }
}

export const useQueuedUndoStore = create<QueuedUndoStore>((set) => ({
  entries: {},
  remember: (terminalId, item) => {
    clearUndoTimer(terminalId);
    const expiresAt = Date.now() + QUEUED_UNDO_MS;
    set((s) => ({ entries: { ...s.entries, [terminalId]: { item, expiresAt } } }));
    const timer = setTimeout(() => {
      undoTimers.delete(terminalId);
      set((s) => {
        if (!(terminalId in s.entries)) return s;
        const { [terminalId]: _gone, ...rest } = s.entries;
        return { entries: rest };
      });
    }, QUEUED_UNDO_MS);
    if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
      timer.unref();
    }
    undoTimers.set(terminalId, timer);
  },
  clear: (terminalId) => {
    clearUndoTimer(terminalId);
    set((s) => {
      if (!(terminalId in s.entries)) return s;
      const { [terminalId]: _gone, ...rest } = s.entries;
      return { entries: rest };
    });
  },
}));

/** Quiet 5-second Undo bar shown after a queued message is removed. */
export function QueuedUndoBar({ terminalId }: { terminalId: string }) {
  const entry = useQueuedUndoStore((s) => s.entries[terminalId]);
  const queue = useQueue(terminalId);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => () => clearUndoTimer(terminalId), [terminalId]);

  // Only show Undo once the main process actually removed the item from the queue.
  if (!entry || queue.some((q) => q.id === entry.item.id)) return null;

  const restore = async () => {
    if (restoring) return;
    setRestoring(true);
    try {
      const attachmentIds = (entry.item.attachments ?? [])
        .map((a) => a.id)
        .filter((id): id is string => typeof id === "string");
      const ok = await window.feynest.chat.queue(terminalId, entry.item.text, attachmentIds);
      if (ok) useQueuedUndoStore.getState().clear(terminalId);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="tc-dock-undo" role="status" aria-live="polite" title={entry.item.text}>
      <span className="tc-dock-undo-label">Removed queued message</span>
      <button
        type="button"
        className="tc-dock-undo-btn"
        disabled={restoring}
        onClick={() => void restore()}
      >
        <RotateCcw size={11} strokeWidth={1.75} aria-hidden="true" />
        <span>Undo</span>
      </button>
    </div>
  );
}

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
  const icon =
    "tc-sq-ctl inline-flex h-6 w-6 shrink-0 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]";
  const sendNowTitle = interruptsOnSendNow ? t.chat_queued_interrupt_send_now : t.chat_queued_send_now;

  const receipt = useReceipt(terminalId, item);
  // Next in line needs no words here; what waits for the person does.
  const waits = receipt.kind !== "next" && receipt.kind !== "after";

  const onRemove = async () => {
    const ok = await removeQueuedMessage(terminalId, item.id);
    if (ok) useQueuedUndoStore.getState().remember(terminalId, item);
  };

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
        <span
          className="tc-dock-qtext flex min-w-0 flex-1 items-center gap-1.5"
          title={[item.text, ...(item.attachments ?? []).map((a) => a.name)].filter(Boolean).join("\n")}
        >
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
      <span className="tc-dock-qacts flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          className={icon}
          title={sendNowTitle}
          aria-label={sendNowTitle}
          style={interruptsOnSendNow ? { color: "var(--status-warn-ink)" } : undefined}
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
        <button
          type="button"
          className={icon}
          title={t.chat_queued_remove}
          aria-label={t.chat_queued_remove}
          onClick={() => void onRemove()}
        >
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
  const undoEntry = useQueuedUndoStore((s) => s.entries[terminalId]);
  const [expanded, setExpanded] = useState(false);

  const hasVisibleUndo = !!undoEntry && !queue.some((q) => q.id === undoEntry.item.id);
  if (queue.length === 0 && !hasVisibleUndo) return null;

  const rest = Math.max(0, queue.length - 1);
  const Chev = expanded ? ChevronDown : ChevronUp;

  return (
    <div className="tc-behind tc-dock-queue" role="region" aria-label={t.dock.queuedTitle}>
      {queue.length > 0 && (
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
      )}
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
      <QueuedUndoBar terminalId={terminalId} />
    </div>
  );
}
