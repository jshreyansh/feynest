import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Minus } from "lucide-react";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { answerChatQuestion, answerManagerApproval, configureChat } from "../../actions/managerChatMode";
import { CanvasAskCard } from "../../board/CanvasAskCard";
import { wantsTo } from "../../board/canvasRequests";
import { BrowserAskCard } from "../../browser/BrowserAsk";
import { useT } from "../../i18n/useT";
import { settleChatAsk, useAskStore } from "../../stores/askStore";
import { useManagerChatStore } from "../../stores/managerChatStore";
import { TaskAsks } from "../../tasks/TaskAsks";
import { goToTerminal, openTask } from "../../tasks/taskActions";
import { ApprovalCards, approvalSubject, approvalTitle } from "./ChatThread";
import { canSwitchToAuto } from "./composerSettingsModel";
import { askGroups, needsYouView, type DockAsk, type DockSource } from "./dockModel";
import { QuestionForm } from "./QuestionForm";

type Dict = ReturnType<typeof useT>;

function askHeadline(ask: DockAsk, t: Dict): string {
  if (ask.kind === "chat") {
    if (ask.ask.kind === "question") {
      return ask.ask.question.questions[0]?.question || t.dock.needsYou;
    }
    const title = approvalTitle(t, ask.ask.approval.toolName);
    const subj = approvalSubject(ask.ask.approval.input);
    return subj ? `${title}: ${subj}` : title;
  }
  if (ask.kind === "canvas") {
    const verb = wantsTo(ask.request);
    const name = ask.request.titles[0] ? `"${ask.request.titles[0]}"` : "";
    return name ? `${t.dock.wantsChange[verb]} (${name})` : t.dock.wantsChange[verb];
  }
  if (ask.kind === "browser") {
    return ask.ask.what || t.dock.needsYou;
  }
  const first = ask.requests[0];
  return first?.text || t.dock.needsYou;
}

function sourceLabel(
  source: DockSource,
  names: ReadonlyMap<string, string>,
  t: Dict,
): string {
  if (source.kind === "chat") return t.dock.thisChat;
  if (source.kind === "task") return `T-${source.task.n}${source.task.title ? ` · ${source.task.title}` : ""}`;
  return names.get(source.terminal) ?? source.terminal;
}

function whoOf(
  ask: DockAsk,
  names: ReadonlyMap<string, string>,
  types: ReadonlyMap<string, string>,
  fallbackAgent: string,
): string {
  if (ask.terminal) {
    const named = names.get(ask.terminal);
    if (named) return named;
    const ty = types.get(ask.terminal);
    if (ty) return findAgentAdapter(ty)?.displayName ?? ty;
  }
  if (ask.byName) return ask.byName;
  return findAgentAdapter(fallbackAgent)?.displayName ?? fallbackAgent;
}

/**
 * Slot 1 of the ComposerDock (and the floating ask card above the resting pill):
 * shows ONE front ask at a time with a `‹ 1 of N ▾ ›` grouped jump list, a quiet
 * 1-line folded bar (auto-folded when arriving while typing or scrolled up), and
 * shared drafts/sending locks across every surface in the window.
 */
export function NeedsYou({
  terminalId,
  agent,
  asks,
  front,
  names,
  types,
  typing = false,
  scrolledUp = false,
  floating = false,
  glass = "",
  onOpenActivityFold,
}: {
  terminalId: string;
  agent: string;
  asks: readonly DockAsk[];
  front: DockAsk | null;
  names: ReadonlyMap<string, string>;
  types: ReadonlyMap<string, string>;
  typing?: boolean;
  scrolledUp?: boolean;
  /** Floating over the canvas above the resting manager pill. */
  floating?: boolean;
  glass?: string;
  /** Called when NeedsYou unfolds, so Activity can stay quiet/closed. */
  onOpenActivityFold?: () => void;
}) {
  const t = useT();
  const chosenView = useAskStore((s) => s.views[terminalId]);
  const drafts = useAskStore((s) => s.drafts);
  const sending = useAskStore((s) => (front ? !!s.sending[front.key] : false));
  const problem = useAskStore((s) => (front ? s.problems[front.key] ?? null : null));
  const transcripts = useManagerChatStore((s) => s.transcripts);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [focusCard, setFocusCard] = useState(false);
  const [jumpIdx, setJumpIdx] = useState(0);
  const jumpRef = useRef<HTMLDivElement>(null);

  const count = asks.length;
  const view = floating ? "open" : needsYouView(chosenView, { typing, scrolledUp });

  // Reset per-chat view & reading pointer once every ask is settled.
  useEffect(() => {
    if (count === 0) {
      useAskStore.getState().setView(terminalId, null);
      useAskStore.getState().read(terminalId, null);
      setJumpOpen(false);
      setFocusCard(false);
      return;
    }
    // Latch "open" once an ask auto-opens so typing later never collapses it.
    if (!floating && !chosenView && !typing && !scrolledUp) {
      useAskStore.getState().setView(terminalId, "open");
    }
  }, [count, floating, chosenView, typing, scrolledUp, terminalId]);

  // Close the jump list when the front ask changes or drops to 1.
  useEffect(() => {
    if (count <= 1) setJumpOpen(false);
  }, [count]);

  const groups = useMemo(() => askGroups(asks), [asks]);
  const flatOrder = useMemo(() => groups.flatMap((g) => g.asks), [groups]);

  if (!front || count === 0) return null;

  const frontIndex = Math.max(0, asks.findIndex((a) => a.key === front.key));
  const step = (delta: number) => {
    const next = asks[(frontIndex + delta + count) % count];
    if (next) {
      useAskStore.getState().read(terminalId, next.key);
      setJumpOpen(false);
    }
  };
  const selectAsk = (key: string) => {
    useAskStore.getState().read(terminalId, key);
    useAskStore.getState().setView(terminalId, "open");
    setJumpOpen(false);
    setFocusCard(true);
    onOpenActivityFold?.();
  };

  const headline = askHeadline(front, t);
  const who = whoOf(front, names, types, agent);

  if (view === "folded") {
    return (
      <div className="tc-behind tc-dock-folded" role="region" aria-label={t.dock.needsYou}>
        <button
          type="button"
          className="tc-dock-folded-main"
          onClick={() => {
            useAskStore.getState().setView(terminalId, "open");
            setFocusCard(true);
            onOpenActivityFold?.();
          }}
        >
          <span className="tc-dock-dot" aria-hidden="true" />
          <span className="tc-dock-folded-label">{count === 1 ? t.dock.needsYou : t.dock.waiting(count)}</span>
          <span className="tc-dock-sep" aria-hidden="true">·</span>
          <span className="tc-dock-folded-who">{who}:</span>
          <span className="tc-dock-folded-text">{headline}</span>
        </button>
        <button
          type="button"
          className="tc-dock-answer-btn"
          onClick={() => {
            useAskStore.getState().setView(terminalId, "open");
            setFocusCard(true);
            onOpenActivityFold?.();
          }}
        >
          {(front.kind === "chat" && front.ask.kind === "approval") || front.kind === "browser" ? t.dock.review : t.dock.answer}
        </button>
      </div>
    );
  }

  const onJumpKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      setJumpOpen(false);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setJumpIdx((i) => (i + 1) % Math.max(1, flatOrder.length));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setJumpIdx((i) => (i - 1 + flatOrder.length) % Math.max(1, flatOrder.length));
      return;
    }
    if (e.key === "Enter" && flatOrder[jumpIdx]) {
      e.preventDefault();
      selectAsk(flatOrder[jumpIdx].key);
    }
  };

  const targetAgent = front.terminal ? (types.get(front.terminal) ?? agent) : agent;
  const targetTranscript = front.terminal ? transcripts[front.terminal] : undefined;
  const showSourceLink = front.source.kind !== "chat";
  const showHeader = !floating || count > 1 || showSourceLink;

  const body = (() => {
    if (front.kind === "chat") {
      const chatAsk = front.ask;
      if (chatAsk.kind === "question") {
        return (
          <QuestionForm
            key={front.key}
            inline
            draftKey={front.key}
            pending={chatAsk.question}
            agentName={who}
            busy={sending}
            problem={problem}
            focus={focusCard}
            onSubmit={(answers) => void settleChatAsk(chatAsk, () => answerChatQuestion(chatAsk.terminalId, chatAsk.requestId, answers))}
            onSkip={() => void settleChatAsk(chatAsk, () => answerChatQuestion(chatAsk.terminalId, chatAsk.requestId, null))}
          />
        );
      }
      return (
        <ApprovalCards
          inline
          approvals={[chatAsk.approval]}
          agent={targetAgent}
          busy={sending}
          problem={problem}
          onAnswer={(requestId, decision, note) => settleChatAsk(chatAsk, () => answerManagerApproval(chatAsk.terminalId, requestId, decision, note))}
          onPlanMode={(mode) => void configureChat(chatAsk.terminalId, { mode })}
          onSwitchToAuto={targetTranscript && canSwitchToAuto(targetTranscript) ? () => void configureChat(chatAsk.terminalId, { mode: "auto" }) : undefined}
          onFollowUp={(text) => useManagerChatStore.getState().enqueue(chatAsk.terminalId, text, [])}
        />
      );
    }
    if (front.kind === "canvas") {
      return <CanvasAskCard key={front.key} request={front.request} inline />;
    }
    if (front.kind === "browser") {
      return <BrowserAskCard key={front.key} ask={front.ask} inline />;
    }
    return (
      <div className="tc-dock-task-body">
        <TaskAsks key={front.key} task={front.task} requests={front.requests} />
      </div>
    );
  })();

  const frameClass = floating
    ? `tc-dock-needs tc-dock-needs--floating w-[min(34rem,calc(100vw-2rem))] overflow-hidden rounded-[16px] ${glass}`
    : "tc-behind tc-dock-needs";

  return (
    <div className={frameClass} role="region" aria-label={t.dock.needsYou}>
      {showHeader && (
        <div className="tc-dock-head">
          <div className="tc-dock-source">
            <span className="tc-dock-dot" data-blocking={front.blocking || undefined} aria-hidden="true" />
            {front.source.kind === "task" ? (
              <button
                type="button"
                className="tc-dock-source-btn"
                title={front.source.task.title}
                onClick={() => openTask(front.source.kind === "task" ? front.source.task.id : "")}
              >
                <span className="tc-dock-task-id">{`T-${front.source.task.n}`}</span>
                <span className="min-w-0 truncate">{front.source.task.title}</span>
              </button>
            ) : front.source.kind === "agent" ? (
              <button
                type="button"
                className="tc-dock-source-btn"
                title={t.dock.openChat}
                onClick={() => goToTerminal(front.source.kind === "agent" ? front.source.terminal : "")}
              >
                <span className="min-w-0 truncate">{who}</span>
                <ArrowUpRight size={11} className="shrink-0 opacity-70" aria-hidden="true" />
              </button>
            ) : (
              <span className="tc-dock-source-label">{t.dock.thisChat}</span>
            )}
            {front.source.kind === "task" && front.terminal && front.terminal !== terminalId && (
              <button
                type="button"
                className="tc-dock-who-chip"
                title={t.dock.openChat}
                onClick={() => goToTerminal(front.terminal!)}
              >
                <span className="min-w-0 truncate">{who}</span>
                <ArrowUpRight size={10} className="shrink-0 opacity-70" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="tc-dock-controls">
            {count > 1 && (
              <div className="tc-dock-pager">
                <button type="button" className="tc-dock-icon-btn" aria-label={t.chat_plan_back} onClick={() => step(-1)}>
                  <ChevronLeft size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="tc-dock-pos-btn"
                  aria-expanded={jumpOpen}
                  title={jumpOpen ? t.dock.hideAll : t.dock.showAll}
                  onClick={() => {
                    setJumpIdx(Math.max(0, flatOrder.findIndex((a) => a.key === front.key)));
                    setJumpOpen((v) => !v);
                  }}
                >
                  <span className="tabular-nums">{t.dock.position(frontIndex + 1, count)}</span>
                  <ChevronDown size={11} className={jumpOpen ? "rotate-180 transition-transform" : "transition-transform"} aria-hidden="true" />
                </button>
                <button type="button" className="tc-dock-icon-btn" aria-label={t.chat_question_next} onClick={() => step(1)}>
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
              </div>
            )}
            {!floating && (
              <button
                type="button"
                className="tc-dock-icon-btn"
                title={t.dock.fold}
                aria-label={t.dock.fold}
                onClick={() => {
                  setJumpOpen(false);
                  useAskStore.getState().setView(terminalId, "folded");
                }}
              >
                <Minus size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}

      {jumpOpen && count > 1 && (
        <div ref={jumpRef} className="tc-dock-jump" role="listbox" aria-label={t.dock.needsYou} tabIndex={0} onKeyDown={onJumpKeyDown}>
          {groups.map((group) => (
            <div key={group.id} className="tc-dock-jump-group">
              <div className="tc-dock-jump-head">{sourceLabel(group.source, names, t)}</div>
              {group.asks.map((ask) => {
                const flatPos = flatOrder.findIndex((a) => a.key === ask.key);
                const selected = ask.key === front.key;
                const draft = drafts[ask.key];
                const hasDraft = !!draft && Object.keys(draft.answers).length > 0;
                const askWho = whoOf(ask, names, types, agent);
                return (
                  <button
                    key={ask.key}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className="tc-dock-jump-row"
                    data-selected={selected || undefined}
                    data-active={flatPos === jumpIdx || undefined}
                    onMouseEnter={() => setJumpIdx(flatPos)}
                    onClick={() => selectAsk(ask.key)}
                  >
                    <span className="tc-dock-dot" data-blocking={ask.blocking || undefined} aria-hidden="true" />
                    <span className="tc-dock-jump-who">{askWho}</span>
                    <span className="tc-dock-jump-text">{askHeadline(ask, t)}</span>
                    {hasDraft && <span className="tc-dock-jump-draft" title={t.dock.started}>{t.dock.started}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}

      <div className="tc-dock-body">{body}</div>
    </div>
  );
}
