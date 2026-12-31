import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useAuiState } from "@assistant-ui/react";
import { Check, Copy, CornerUpLeft, GitFork, Loader2, SmilePlus } from "lucide-react";
import type { ChatForkCapability } from "../../../shared/chat-events";
import { CHAT_REACTIONS, type ChatReactionEmoji, type ChatReactions } from "../../../shared/chat-reactions";
import { extractReplyExcerpt, type ChatReplyQuote } from "../../../shared/chat-reply";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { useDismissLayer } from "../../components/ui/dismissStack";
import { useT } from "../../i18n/useT";
import { continueInNewChat, forkLiveChat, reactInChat } from "../../actions/managerChatMode";
import { agentIcon } from "../agentIcons";
import {
  crossForkTarget,
  extractMessageCopyText,
  resolveMessageForkMode,
  turnIndexForMessage,
  type MessageCopyPart,
  type MessageForkMode,
} from "./messageActionsModel";

export interface MessageActionsContextValue {
  chatId: string | null;
  agent: string;
  agentName: string;
  forkCapability: ChatForkCapability | null;
  hasTranscript: boolean;
  latestFinishedAssistantId: string | null;
  turnIndexById: ReadonlyMap<string, number>;
  onReply: ((quote: ChatReplyQuote) => void) | null;
}

export const MessageActionsContext = createContext<MessageActionsContextValue>({
  chatId: null,
  agent: "",
  agentName: "Agent",
  forkCapability: null,
  hasTranscript: false,
  latestFinishedAssistantId: null,
  turnIndexById: new Map(),
  onReply: null,
});

function useMessageReactions(): ChatReactions | undefined {
  return useAuiState(
    (s) => (s.message.metadata as { custom?: { reactions?: ChatReactions } } | undefined)?.custom?.reactions,
  );
}

function copyText(text: string): Promise<boolean> {
  if (!text) return Promise.resolve(false);
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => false,
    );
  }
  return Promise.resolve(false);
}

function CopyButton({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const handleCopy = () => {
    void copyText(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <button
      type="button"
      className="tc-msg-action-btn"
      data-copied={copied ? "" : undefined}
      title={copied ? t.chat_msg_copied : t.chat_msg_copy}
      aria-label={copied ? t.chat_msg_copied : t.chat_msg_copy}
      onClick={handleCopy}
    >
      {copied ? <Check size={13} strokeWidth={2.2} /> : <Copy size={13} strokeWidth={1.85} />}
    </button>
  );
}

function ReplyButton({
  messageId,
  role,
  authorLabel,
  text,
}: {
  messageId: string;
  role: "user" | "assistant";
  authorLabel: string;
  text: string;
}) {
  const t = useT();
  const { onReply } = useContext(MessageActionsContext);
  if (!onReply || !text) return null;
  return (
    <button
      type="button"
      className="tc-msg-action-btn"
      title={t.chat_msg_reply}
      aria-label={t.chat_msg_reply}
      onClick={() =>
        onReply({
          messageId,
          role,
          authorLabel,
          excerpt: extractReplyExcerpt(text),
        })
      }
    >
      <CornerUpLeft size={13} strokeWidth={1.85} />
    </button>
  );
}

function ReactionPickerButton({
  chatId,
  messageId,
  mine,
  open,
  onOpenChange,
}: {
  chatId: string;
  messageId: string;
  mine: ChatReactionEmoji | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const trayRef = useRef<HTMLDivElement>(null);

  useDismissLayer({
    open,
    onDismiss: () => onOpenChange(false),
    containerRef: trayRef,
    triggerRef,
  });

  useEffect(() => {
    if (open) {
      trayRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    }
  }, [open]);

  return (
    <div className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        className="tc-msg-action-btn"
        data-active={open || mine ? "" : undefined}
        aria-haspopup="true"
        aria-expanded={open}
        title={t.chat_react}
        aria-label={t.chat_react}
        onClick={() => onOpenChange(!open)}
      >
        <SmilePlus size={13} strokeWidth={1.85} />
      </button>
      {open && (
        <div
          ref={trayRef}
          role="group"
          aria-label={t.chat_react}
          className="tc-reaction-tray tc-enter-fade-up"
          data-reaction-tray=""
        >
          {CHAT_REACTIONS.map((emoji) => {
            const selected = mine === emoji;
            return (
              <button
                key={emoji}
                type="button"
                className="tc-reaction-option"
                aria-pressed={selected}
                title={t.chat_reactions[emoji]}
                aria-label={t.chat_reactions[emoji]}
                onClick={() => {
                  onOpenChange(false);
                  void reactInChat(chatId, messageId, selected ? null : emoji);
                }}
              >
                {emoji}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ForkButton({
  chatId,
  messageId,
  agent,
  agentName,
  forkMode,
  turnIndex,
  align,
  open,
  onOpenChange,
}: {
  chatId: string;
  messageId: string;
  agent: string;
  agentName: string;
  forkMode: MessageForkMode;
  turnIndex: number | null;
  align: "start" | "end";
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const [forking, setForking] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const cross = forkMode === "native-turn" ? crossForkTarget(agent) : null;
  const crossName = cross ? (findAgentAdapter(cross)?.displayName ?? cross) : null;

  useDismissLayer({
    open,
    onDismiss: () => onOpenChange(false),
    containerRef: menuRef,
    triggerRef,
  });

  useEffect(() => {
    if (open) {
      menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    }
  }, [open]);

  const runFork = async (targetProvider?: "claude" | "codex") => {
    if (forking) return;
    onOpenChange(false);
    setForking(true);
    try {
      if (forkMode === "carry-over") {
        await continueInNewChat(chatId, { messageId });
      } else {
        await forkLiveChat(chatId, {
          ...(forkMode === "native-turn" && turnIndex !== null ? { turnIndex } : {}),
          ...(targetProvider ? { targetProvider } : {}),
        });
      }
    } finally {
      setForking(false);
    }
  };

  const label =
    forkMode === "native-turn"
      ? t.chat_msg_fork
      : forkMode === "native-latest"
        ? t.chat_msg_fork_latest
        : t.chat_msg_continue_new_chat;
  const tooltip = forkMode === "carry-over" ? t.chat_msg_continue_new_chat_detail : label;

  if (!cross) {
    return (
      <button
        type="button"
        className="tc-msg-action-btn"
        data-fork-mode={forkMode}
        disabled={forking}
        title={tooltip}
        aria-label={label}
        onClick={() => void runFork()}
      >
        {forking ? <Loader2 size={13} className="animate-spin" /> : <GitFork size={13} strokeWidth={1.85} />}
      </button>
    );
  }

  const ownIcon = agentIcon(agent);
  const crossIcon = agentIcon(cross);

  return (
    <div className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        className="tc-msg-action-btn"
        data-active={open ? "" : undefined}
        disabled={forking}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
        aria-label={label}
        onClick={() => onOpenChange(!open)}
      >
        {forking ? <Loader2 size={13} className="animate-spin" /> : <GitFork size={13} strokeWidth={1.85} />}
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          className="tc-fork-menu tc-enter-fade-up"
          data-align={align}
        >
          <button
            type="button"
            role="menuitem"
            className="tc-fork-menu-item"
            onClick={() => void runFork(agent as "claude" | "codex")}
          >
            {ownIcon && <img src={ownIcon} alt="" className="h-3.5 w-3.5 shrink-0 object-contain" />}
            <span className="min-w-0 flex-1 text-left">
              <span className="block text-[length:var(--text-xs)] font-medium text-[var(--text-primary)]">
                {t.chat_msg_fork_in(agentName)}
              </span>
              <span className="block text-[11px] text-[var(--text-muted)]">
                {t.chat_msg_fork_same_detail}
              </span>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="tc-fork-menu-item"
            onClick={() => void runFork(cross)}
          >
            {crossIcon && <img src={crossIcon} alt="" className="h-3.5 w-3.5 shrink-0 object-contain" />}
            <span className="min-w-0 flex-1 text-left">
              <span className="block text-[length:var(--text-xs)] font-medium text-[var(--text-primary)]">
                {t.chat_msg_fork_in(crossName!)}
              </span>
              <span className="block text-[11px] text-[var(--text-muted)]">
                {t.chat_msg_fork_switch_detail(crossName!)}
              </span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Calm in-flow footer below a finished assistant turn:
 * - Chosen reaction chip stays visible at all times.
 * - Monochrome action strip (Copy, Reply, React tray trigger, capability-gated Fork)
 *   reveals cleanly on hover/focus on older turns and sits subtly visible on the latest reply.
 */
export function AssistantMessageFooter() {
  const t = useT();
  const ctx = useContext(MessageActionsContext);
  const messageId = useAuiState((s) => s.message.id);
  const running = useAuiState((s) => s.message.status?.type === "running");
  const content = useAuiState((s) => s.message.content) as readonly MessageCopyPart[];
  const mine = useMessageReactions()?.user;
  const [reactOpen, setReactOpen] = useState(false);
  const [forkOpen, setForkOpen] = useState(false);

  const text = extractMessageCopyText("assistant", content);
  if (running || !text) return null;

  const isLatest = ctx.latestFinishedAssistantId === messageId;
  const turnIndex = turnIndexForMessage(ctx.turnIndexById, messageId);
  const forkMode = ctx.chatId
    ? resolveMessageForkMode({
        forkCapability: ctx.forkCapability,
        isLatestFinishedAssistant: isLatest,
        turnIndex,
        hasTranscript: ctx.hasTranscript,
      })
    : null;
  const menuOpen = reactOpen || forkOpen;

  return (
    <div
      className="tc-msg-footer"
      data-align="start"
      data-latest={isLatest ? "" : undefined}
      data-open={menuOpen ? "" : undefined}
      data-has-reaction={mine ? "" : undefined}
    >
      {mine && ctx.chatId && (
        <button
          type="button"
          className="tc-reaction tc-enter-fade-up"
          data-chosen=""
          title={t.chat_reaction_remove(t.chat_reactions[mine])}
          aria-label={t.chat_reaction_remove(t.chat_reactions[mine])}
          onClick={() => void reactInChat(ctx.chatId!, messageId, null)}
        >
          {mine}
        </button>
      )}
      <div role="toolbar" aria-label={t.chat_msg_actions} className="tc-msg-actions">
        <CopyButton text={text} />
        <ReplyButton messageId={messageId} role="assistant" authorLabel={ctx.agentName} text={text} />
        {ctx.chatId && (
          <ReactionPickerButton
            chatId={ctx.chatId}
            messageId={messageId}
            mine={mine}
            open={reactOpen}
            onOpenChange={(next) => {
              setReactOpen(next);
              if (next) setForkOpen(false);
            }}
          />
        )}
        {forkMode && ctx.chatId && (
          <ForkButton
            chatId={ctx.chatId}
            messageId={messageId}
            agent={ctx.agent}
            agentName={ctx.agentName}
            forkMode={forkMode}
            turnIndex={turnIndex}
            align="start"
            open={forkOpen}
            onOpenChange={(next) => {
              setForkOpen(next);
              if (next) setReactOpen(false);
            }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * Calm in-flow footer below a user bubble (right-aligned):
 * - Monochrome action strip (Copy, Reply, and turn-level Fork when supported).
 * - Agent's chosen reaction chip stays visible at all times beside it.
 */
export function UserMessageFooter() {
  const t = useT();
  const ctx = useContext(MessageActionsContext);
  const messageId = useAuiState((s) => s.message.id);
  const content = useAuiState((s) => s.message.content) as readonly MessageCopyPart[];
  const agentEmoji = useMessageReactions()?.agent;
  const [forkOpen, setForkOpen] = useState(false);

  const text = extractMessageCopyText("user", content);
  const turnIndex = turnIndexForMessage(ctx.turnIndexById, messageId);
  const forkMode = ctx.chatId
    ? resolveMessageForkMode({
        forkCapability: ctx.forkCapability,
        isLatestFinishedAssistant: false,
        turnIndex,
        hasTranscript: ctx.hasTranscript,
      })
    : null;

  if (!text && !agentEmoji) return null;

  const agentLabel = agentEmoji ? t.chat_reaction_agent(t.chat_reactions[agentEmoji]) : "";

  return (
    <div
      className="tc-msg-footer"
      data-align="end"
      data-open={forkOpen ? "" : undefined}
      data-has-reaction={agentEmoji ? "" : undefined}
    >
      {text && (
        <div role="toolbar" aria-label={t.chat_msg_actions} className="tc-msg-actions">
          <CopyButton text={text} />
          <ReplyButton messageId={messageId} role="user" authorLabel={t.chat_msg_you} text={text} />
          {forkMode && ctx.chatId && (
            <ForkButton
              chatId={ctx.chatId}
              messageId={messageId}
              agent={ctx.agent}
              agentName={ctx.agentName}
              forkMode={forkMode}
              turnIndex={turnIndex}
              align="end"
              open={forkOpen}
              onOpenChange={setForkOpen}
            />
          )}
        </div>
      )}
      {agentEmoji && (
        <span role="img" aria-label={agentLabel} title={agentLabel} className="tc-reaction tc-enter-fade-up" data-chosen="">
          {agentEmoji}
        </span>
      )}
    </div>
  );
}

/**
 * Selection-aware floating pill inside the thread viewport:
 * Highlighting any sentence inside any message (including prose blocks between
 * folded WorkRow accordions) surfaces a quiet [Copy | Reply] pill above it.
 */
export function SelectionActionPill({
  viewportRef,
  agentName,
  onReply,
}: {
  viewportRef: React.RefObject<HTMLDivElement | null>;
  agentName: string;
  onReply: ((quote: ChatReplyQuote) => void) | null;
}) {
  const t = useT();
  const [pill, setPill] = useState<{
    top: number;
    left: number;
    text: string;
    messageId: string;
    role: "user" | "assistant";
  } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const readSelection = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setPill(null);
        return;
      }
      const text = sel.toString().trim();
      if (!text) {
        setPill(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const ancestor = range.commonAncestorContainer;
      const el = ancestor.nodeType === Node.ELEMENT_NODE ? (ancestor as Element) : ancestor.parentElement;
      if (!el || !viewport.contains(el)) {
        setPill(null);
        return;
      }
      const msgEl = el.closest<HTMLElement>("[data-msg-id]");
      if (!msgEl) {
        setPill(null);
        return;
      }
      const msgId = msgEl.dataset.msgId;
      const msgRole = msgEl.dataset.msgRole === "user" ? "user" : "assistant";
      if (!msgId) {
        setPill(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      const vpRect = viewport.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setPill(null);
        return;
      }
      const left = Math.max(68, Math.min(vpRect.width - 68, rect.left - vpRect.left + rect.width / 2));
      const top = Math.max(8, rect.top - vpRect.top + viewport.scrollTop - 36);
      setCopied(false);
      setPill({ top, left, text, messageId: msgId, role: msgRole });
    };

    const onMouseUp = () => requestAnimationFrame(readSelection);
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPill(null);
      else if (e.shiftKey) requestAnimationFrame(readSelection);
    };
    const onScroll = () => setPill(null);
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) setPill(null);
    };

    viewport.addEventListener("mouseup", onMouseUp);
    viewport.addEventListener("keyup", onKeyUp);
    viewport.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      viewport.removeEventListener("mouseup", onMouseUp);
      viewport.removeEventListener("keyup", onKeyUp);
      viewport.removeEventListener("scroll", onScroll);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [viewportRef]);

  if (!pill) return null;

  return (
    <div
      className="tc-selection-pill tc-enter-fade-up"
      style={{ top: pill.top, left: pill.left }}
      onMouseDown={(e) => {
        // Keep text selection intact while clicking Copy / Reply.
        e.preventDefault();
      }}
    >
      <button
        type="button"
        className="tc-selection-pill-btn"
        onClick={() => {
          void copyText(pill.text).then((ok) => {
            if (!ok) return;
            setCopied(true);
            setTimeout(() => {
              setPill(null);
              window.getSelection()?.removeAllRanges();
            }, 420);
          });
        }}
      >
        {copied ? <Check size={12} strokeWidth={2.2} /> : <Copy size={12} strokeWidth={1.85} />}
        <span>{copied ? t.chat_msg_copied : t.chat_msg_copy}</span>
      </button>
      {onReply && (
        <>
          <span className="tc-selection-pill-sep" aria-hidden="true" />
          <button
            type="button"
            className="tc-selection-pill-btn"
            onClick={() => {
              onReply({
                messageId: pill.messageId,
                role: pill.role,
                authorLabel: pill.role === "user" ? t.chat_msg_you : agentName,
                excerpt: extractReplyExcerpt(pill.text),
              });
              setPill(null);
              window.getSelection()?.removeAllRanges();
            }}
          >
            <CornerUpLeft size={12} strokeWidth={1.85} />
            <span>{t.chat_msg_reply}</span>
          </button>
        </>
      )}
    </div>
  );
}
