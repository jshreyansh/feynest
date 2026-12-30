import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowUp, ChevronDown } from "lucide-react";
import { useT } from "../../i18n/useT";
import { usePreferencesStore } from "../../stores/preferencesStore";
import type { ChatAttachResult, ChatAttachmentInfo } from "../../../shared/chat-events";
import { attachChatFiles, attachChatScreenshot, pickChatAttachments } from "../../actions/managerChatMode";
import { useNotificationStore } from "../../stores/notificationStore";
import { useChatDraftAttachBusy, useChatDraftAttachments, useChatDraftStore } from "../../stores/chatDraftStore";
import { useAutoGrow } from "../../hooks/useAutoGrow";
import { useDismissLayer } from "../../components/ui/dismissStack";
import { AttachmentTray } from "./Attachments";
import { AddMenu, SuggestList, useWorkdeskRefs } from "./ComposerAssist";
import { chatCommands, filterRefs, replaceTrigger, triggerAt, type WorkdeskRef } from "./composerRefs";
import type { SlashCommand } from "../../terminal/slashCommands";
import "./composerBar.css";

/**
 * The message box both chats share: the files going with the message, the
 * text, and a row under it of +, the chat's chips, the context ring, a fixed
 * Stop slot while running, and Send (or Send split when mid-turn send options
 * apply).
 */

const MAX_ATTACHMENTS = 20;

export interface ComposerActionSlotsInput {
  running: boolean;
  canSend: boolean;
  showSend: boolean;
  hasStop: boolean;
  hasSendNow: boolean;
  hasSendAfter: boolean;
}

export interface ComposerActionSlots {
  /** Fixed Stop slot to the left of Send whenever a turn is running and stoppable. */
  showStopSlot: boolean;
  /** Send always occupies the rightmost slot when showSend is true — never swaps into Stop. */
  showSendSlot: boolean;
  /** Whether Send can be triggered right now. */
  sendEnabled: boolean;
  /** Whether Send shows the split chevron menu for honest mid-turn delivery options. */
  showSplitChevron: boolean;
  /**
   * Honest per-provider mid-turn send mode:
   * - `queue_or_interrupt`: ACP (Antigravity / OpenCode) — primary queues after turn, `⌥↵` interrupts & sends now.
   * - `steer_or_queue`: Claude / Codex — primary steers running turn, `⌥↵` queues after turn.
   * - `none`: idle, empty draft, or chat has no alternate mid-turn send path.
   */
  midTurnMode: "none" | "queue_or_interrupt" | "steer_or_queue";
}

/** Pure slot resolver guaranteeing Stop stays in a fixed slot left of Send and never swaps. */
export function composerActionSlots(input: ComposerActionSlotsInput): ComposerActionSlots {
  const showStopSlot = input.running && input.hasStop;
  const showSendSlot = input.showSend;
  const sendEnabled = input.canSend;
  const midTurnMode: ComposerActionSlots["midTurnMode"] =
    !input.running || !input.canSend
      ? "none"
      : input.hasSendNow
        ? "queue_or_interrupt"
        : input.hasSendAfter
          ? "steer_or_queue"
          : "none";
  return {
    showStopSlot,
    showSendSlot,
    sendEnabled,
    showSplitChevron: showSendSlot && midTurnMode !== "none",
    midTurnMode,
  };
}

export interface Attachments {
  items: ChatAttachmentInfo[];
  busy: boolean;
  pick: () => void;
  addFiles: (files: File[]) => void;
  addPaths: (paths: string[]) => void;
  /** Part of the window, captured as an image. */
  addScreenshot: (rect: { x: number; y: number; width: number; height: number }) => void;
  remove: (id: string) => void;
  clear: () => void;
}

export function useAttachments(terminalId: string | null, draftKey?: string | null): Attachments {
  const key = draftKey !== undefined ? draftKey : terminalId;
  const storedItems = useChatDraftAttachments(key);
  const storedBusy = useChatDraftAttachBusy(key);
  const [localItems, setLocalItems] = useState<ChatAttachmentInfo[]>([]);
  const [localBusy, setLocalBusy] = useState(false);

  const items = key ? storedItems : localItems;
  const busy = key ? storedBusy : localBusy;

  const run = useCallback(
    (pending: Promise<ChatAttachResult>) => {
      const targetKey = key;
      if (targetKey) {
        useChatDraftStore.getState().beginAttach(targetKey);
      } else {
        setLocalBusy(true);
      }
      pending
        .then((result) => {
          if (result.attachments.length > 0) {
            if (targetKey) {
              useChatDraftStore.getState().appendAttachments(targetKey, result.attachments, MAX_ATTACHMENTS);
            } else {
              setLocalItems((prev) => [...prev, ...result.attachments].slice(0, MAX_ATTACHMENTS));
            }
          }
          if (result.errors.length) useNotificationStore.getState().notify("warn", result.errors.join("\n"));
        })
        .catch((error: unknown) => useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error)))
        .finally(() => {
          if (targetKey) {
            useChatDraftStore.getState().endAttach(targetKey);
          } else {
            setLocalBusy(false);
          }
        });
    },
    [key],
  );

  return useMemo<Attachments>(
    () => ({
      items,
      busy,
      // Without a chat (a task's box), the dialog opens where it last was.
      pick: () => run(pickChatAttachments(terminalId ?? "")),
      addFiles: (files) => {
        if (files.length) run(attachChatFiles(files));
      },
      addPaths: (paths) => {
        if (paths.length) run(attachChatFiles({ paths }));
      },
      addScreenshot: (rect) => run(attachChatScreenshot(rect)),
      remove: (id) => {
        if (key) useChatDraftStore.getState().removeAttachment(key, id);
        else setLocalItems((prev) => prev.filter((a) => a.id !== id));
      },
      clear: () => {
        if (key) useChatDraftStore.getState().clearAttachments(key);
        else setLocalItems([]);
      },
    }),
    [items, busy, run, terminalId, key],
  );
}

/** ↓ in an empty box, sent to what sits behind it (the job bar); handled when it's cancelled. */
export const COMPOSER_DOWN_EVENT = "feynest:composer-down";

export function ComposerBox({
  value,
  onChange,
  onSubmit,
  placeholder,
  disabled = false,
  inputRef,
  rows = 2,
  attachments,
  settings,
  meter,
  trailing,
  showSend = true,
  canSend,
  compact = false,
  behind,
  place,
  running = false,
  onStop,
  onSendNow,
  onSendAfter,
  agent,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  placeholder: string;
  disabled?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  rows?: number;
  attachments: Attachments;
  /** The permission mode and merged model + thinking chips. */
  settings?: ReactNode;
  /** The context health ring, beside the action slots. */
  meter?: ReactNode;
  /** Optional custom trailing control. */
  trailing?: ReactNode;
  showSend?: boolean;
  canSend: boolean;
  compact?: boolean;
  /**
   * What waits behind the box: a question, an approval, a plan, a queued
   * message. Drawn above it, tucked under its top edge.
   */
  behind?: ReactNode;
  /** Where the agent works, on a line under the box. */
  place?: ReactNode;
  /** A turn is running: Stop sits in a fixed slot to the left of Send. */
  running?: boolean;
  onStop?: () => void;
  /** Interrupts the current ACP turn and sends immediately when running and text is typed. */
  onSendNow?: () => void;
  /** Keeps what's typed for after the running turn, where Send would steer it. */
  onSendAfter?: () => void;
  /** Whose chat it is, for the / commands it takes. */
  agent?: string;
}) {
  const t = useT();
  const [dragging, setDragging] = useState(false);
  const [sendMenuOpen, setSendMenuOpen] = useState(false);
  const sendMenuRef = useRef<HTMLDivElement>(null);
  const sendMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const textRef = inputRef ?? ownRef;
  const rootRef = useRef<HTMLDivElement>(null);

  const slots = composerActionSlots({
    running,
    canSend,
    showSend,
    hasStop: Boolean(onStop),
    hasSendNow: Boolean(onSendNow),
    hasSendAfter: Boolean(onSendAfter),
  });

  useDismissLayer({
    open: sendMenuOpen,
    onDismiss: () => setSendMenuOpen(false),
    containerRef: sendMenuRef,
    triggerRef: sendMenuTriggerRef,
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
  });

  useEffect(() => {
    if (!slots.showSplitChevron && sendMenuOpen) {
      setSendMenuOpen(false);
    }
  }, [slots.showSplitChevron, sendMenuOpen]);

  // Size to this chat, including a short floating window or a session pane,
  // rather than to the desktop viewport. The input and conversation keep room.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const box = root?.querySelector<HTMLElement>("[data-composer-box]");
    const host = root?.closest<HTMLElement>("[data-chat-body], .tc-manager-panel");
    if (!root || !box) return;
    const measure = () => {
      const height = host?.clientHeight ?? window.innerHeight;
      const available = Math.max(0, Math.min(height * 0.58, height - box.offsetHeight - 140));
      root.style.setProperty("--composer-sheets-height", `${available}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    if (host) observer.observe(host);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  useAutoGrow(textRef, value);
  const chatFontScale = usePreferencesStore((s) => s.chatFontScale);
  const takesDrop = (e: React.DragEvent) =>
    e.dataTransfer.types.includes("Files") || e.dataTransfer.types.includes("application/x-feynest-file");

  // @ and /: what's being typed at the caret opens a list above the box.
  const refs = useWorkdeskRefs();
  const [trigger, setTrigger] = useState<ReturnType<typeof triggerAt>>(null);
  const [active, setActive] = useState(0);
  const mentionHits = trigger?.kind === "mention" ? filterRefs(refs, trigger.query) : [];
  const commandHits = trigger?.kind === "command" ? chatCommands(agent ?? "", trigger.query) : [];
  const hitCount = trigger?.kind === "mention" ? mentionHits.length : commandHits.length;
  // A / with nothing this agent takes stays plain text, with no list.
  const suggesting = !!trigger && (trigger.kind === "mention" || commandHits.length > 0);
  const readTrigger = (text: string, caret: number | null) => {
    const next = caret === null ? null : triggerAt(text, caret);
    setTrigger(next);
    setActive(0);
  };
  const putCaret = (at: number) =>
    requestAnimationFrame(() => {
      const el = textRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(at, at);
    });
  const insertAtTrigger = (text: string) => {
    if (!trigger) return;
    const caret = textRef.current?.selectionStart ?? value.length;
    const next = replaceTrigger(value, trigger.start, caret, text);
    onChange(next.text);
    setTrigger(null);
    putCaret(next.caret);
  };
  /** From @ or the +: a file goes with the message; anything else is written in. */
  const pickRef = (ref: WorkdeskRef, fromTrigger: boolean) => {
    if ("path" in ref.insert) {
      attachments.addPaths([ref.insert.path]);
      if (fromTrigger) insertAtTrigger("");
      return;
    }
    const text = `${ref.insert.text} `;
    if (fromTrigger) return insertAtTrigger(text);
    const el = textRef.current;
    const at = el?.selectionStart ?? value.length;
    const before = value.slice(0, at);
    const spaced = before && !/\s$/.test(before) ? ` ${text}` : text;
    onChange(before + spaced + value.slice(at));
    putCaret(at + spaced.length);
  };
  const pickCommand = (command: SlashCommand) => insertAtTrigger(`${command.command} `);

  const primarySendTitle =
    slots.midTurnMode === "queue_or_interrupt"
      ? t.chat_send_after_hint
      : slots.midTurnMode === "steer_or_queue"
        ? t.project_chat_send
        : t.project_chat_send;

  return (
    <div ref={rootRef} className="flex min-w-0 shrink-0 flex-col" data-composer="">
      {behind && <div className="tc-composer-sheets">{behind}</div>}
      <div
        data-composer-box=""
        className="@container relative z-[1] flex flex-col gap-1.5 border px-3 pb-2 pt-2.5 transition-colors"
        style={
          {
            borderRadius: compact ? 20 : 24,
            cornerShape: "squircle",
            borderColor: dragging
              ? "var(--status-info)"
              : "color-mix(in srgb, var(--text-primary) 15%, transparent)",
            background: dragging
              ? "color-mix(in srgb, var(--status-info) 6%, var(--bg))"
              : "color-mix(in srgb, var(--bg) 94%, var(--surface-card))",
            boxShadow:
              "0 0 0 4px color-mix(in srgb, var(--text-primary) 2.5%, transparent), 0 -10px 26px rgba(0, 0, 0, 0.22)",
          } as React.CSSProperties
        }
        onDragOver={(e) => {
          if (!takesDrop(e)) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          if (!takesDrop(e)) return;
          e.preventDefault();
          e.stopPropagation();
          setDragging(false);
          // Feynest's Files panel gives paths; Finder gives files.
          const fromPanel = e.dataTransfer.getData("application/x-feynest-file");
          if (fromPanel) attachments.addPaths(fromPanel.split("\n").filter(Boolean));
          else attachments.addFiles(Array.from(e.dataTransfer.files));
        }}
      >
        {suggesting && trigger && (
          <SuggestList
            kind={trigger.kind}
            refs={mentionHits}
            commands={commandHits}
            active={active}
            onActive={setActive}
            onPickRef={(ref) => pickRef(ref, true)}
            onPickCommand={pickCommand}
          />
        )}
        <AttachmentTray items={attachments.items} onRemove={attachments.remove} />
        <label className="min-w-0">
          <span className="sr-only">{placeholder}</span>
          <textarea
            ref={textRef}
            rows={rows}
            value={value}
            disabled={disabled}
            placeholder={dragging ? t.chat_attach_drop : placeholder}
            onChange={(e) => {
              onChange(e.target.value);
              readTrigger(e.target.value, e.target.selectionStart);
            }}
            onClick={(e) => readTrigger(value, e.currentTarget.selectionStart)}
            onBlur={() => setTrigger(null)}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length === 0) return;
              e.preventDefault();
              attachments.addFiles(files);
            }}
            onKeyDown={(e) => {
              // The canvas listens globally for single-key shortcuts.
              e.stopPropagation();
              if (suggesting && hitCount > 0) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setActive((i) => (i + (e.key === "ArrowDown" ? 1 : hitCount - 1)) % hitCount);
                  return;
                }
                if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (trigger?.kind === "mention") pickRef(mentionHits[active] ?? mentionHits[0], true);
                  else pickCommand(commandHits[active] ?? commandHits[0]);
                  return;
                }
              }
              if (suggesting && e.key === "Escape") {
                e.preventDefault();
                setTrigger(null);
                return;
              }
              // ↓ with nothing typed: what sits behind the box (the job bar) may take it.
              if (e.key === "ArrowDown" && !value && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
                const ask = new Event(COMPOSER_DOWN_EVENT, { bubbles: false, cancelable: true });
                e.currentTarget.closest("[data-composer]")?.dispatchEvent(ask);
                if (ask.defaultPrevented) e.preventDefault();
                return;
              }
              // ⌥↵ (Alt+Enter) while running invokes the alternate mid-turn delivery mode
              // (Interrupt & send now on ACP; Send after this turn on Claude/Codex).
              // Verified conflict-free against src/stores/shortcutStore.ts.
              if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (e.altKey && running && canSend) {
                  if (onSendNow) {
                    setSendMenuOpen(false);
                    onSendNow();
                    return;
                  }
                  if (onSendAfter) {
                    setSendMenuOpen(false);
                    onSendAfter();
                    return;
                  }
                }
                if (!e.altKey) {
                  setSendMenuOpen(false);
                  onSubmit();
                }
              }
            }}
            style={{ fontSize: `${+(13 * (chatFontScale / 100)).toFixed(2)}px` }}
            className={`block ${compact ? "max-h-32" : "max-h-[min(40vh,22rem)]"} min-h-[1.5rem] w-full resize-none bg-transparent leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]`}
          />
        </label>
        <div className="flex min-w-0 items-center gap-0.5">
          <AddMenu
            busy={attachments.busy}
            onPickFiles={attachments.pick}
            onPickRef={(ref) => pickRef(ref, false)}
            onScreenshot={attachments.addScreenshot}
          />
          <span className="flex min-w-0 flex-1 items-center">{settings}</span>
          {meter && <span className="flex shrink-0 items-center">{meter}</span>}
          {trailing}

          <span className="tc-composer-actions">
            {/* Fixed Stop slot to the left of Send while running — Send never swaps into Stop. */}
            {slots.showStopSlot && onStop && (
              <button
                type="button"
                data-testid="chat-stop"
                className="tc-composer-stop"
                onClick={onStop}
                aria-label={t.project_chat_stop}
                title={t.project_chat_stop}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <rect width="10" height="10" rx="2.5" fill="currentColor" />
                </svg>
              </button>
            )}

            {slots.showSendSlot &&
              (slots.showSplitChevron ? (
                <div className="tc-send-split" role="group" aria-label="Send options">
                  <button
                    type="button"
                    data-testid="chat-send-primary"
                    className="tc-send-split-main"
                    onClick={() => {
                      setSendMenuOpen(false);
                      onSubmit();
                    }}
                    aria-label={t.project_chat_send}
                    title={primarySendTitle}
                  >
                    <ArrowUp size={15} strokeWidth={2} aria-hidden="true" />
                  </button>
                  <button
                    ref={sendMenuTriggerRef}
                    type="button"
                    data-testid="chat-send-split-toggle"
                    className="tc-send-split-chev"
                    aria-haspopup="menu"
                    aria-expanded={sendMenuOpen}
                    aria-label="More send options"
                    title="More send options"
                    onClick={() => setSendMenuOpen((v) => !v)}
                  >
                    <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
                  </button>

                  {sendMenuOpen && (
                    <div
                      ref={sendMenuRef}
                      role="menu"
                      aria-label="Send options"
                      className="tc-menu-pop tc-send-menu"
                    >
                      {slots.midTurnMode === "queue_or_interrupt" ? (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            data-testid="chat-send-after"
                            className="tc-menu-option !items-start"
                            onClick={() => {
                              setSendMenuOpen(false);
                              onSubmit();
                            }}
                          >
                            <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                              <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                                Send after this turn
                              </span>
                              <span className="tc-menu-option-detail">
                                Queues cleanly — lets current step finish
                              </span>
                            </span>
                            <span className="tc-mono shrink-0 text-[11px] text-[var(--text-muted)]">
                              ↵
                            </span>
                          </button>
                          {onSendNow && (
                            <button
                              type="button"
                              role="menuitem"
                              data-testid="chat-send-now"
                              className="tc-menu-option !items-start"
                              onClick={() => {
                                setSendMenuOpen(false);
                                onSendNow();
                              }}
                            >
                              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                                <span
                                  className="text-[12.5px] font-medium"
                                  style={{ color: "var(--status-warn-ink)" }}
                                >
                                  Interrupt &amp; send now
                                </span>
                                <span className="tc-menu-option-detail">
                                  Stops current step and sends immediately
                                </span>
                              </span>
                              <span className="tc-mono shrink-0 text-[11px] text-[var(--text-muted)]">
                                ⌥↵
                              </span>
                            </button>
                          )}
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            className="tc-menu-option !items-start"
                            onClick={() => {
                              setSendMenuOpen(false);
                              onSubmit();
                            }}
                          >
                            <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                              <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                                Send now
                              </span>
                              <span className="tc-menu-option-detail">
                                Steers the running turn as it works
                              </span>
                            </span>
                            <span className="tc-mono shrink-0 text-[11px] text-[var(--text-muted)]">
                              ↵
                            </span>
                          </button>
                          {onSendAfter && (
                            <button
                              type="button"
                              role="menuitem"
                              data-testid="chat-send-after"
                              className="tc-menu-option !items-start"
                              onClick={() => {
                                setSendMenuOpen(false);
                                onSendAfter();
                              }}
                            >
                              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                                <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                                  Send after this turn
                                </span>
                                <span className="tc-menu-option-detail">
                                  Queues cleanly — waits until this turn ends
                                </span>
                              </span>
                              <span className="tc-mono shrink-0 text-[11px] text-[var(--text-muted)]">
                                ⌥↵
                              </span>
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="chat-send"
                  className="tc-composer-send"
                  disabled={!slots.sendEnabled}
                  onClick={onSubmit}
                  aria-label={t.project_chat_send}
                  title={t.project_chat_send}
                >
                  <ArrowUp size={15} strokeWidth={2} aria-hidden="true" />
                </button>
              ))}
          </span>
        </div>
      </div>
      {place}
    </div>
  );
}
