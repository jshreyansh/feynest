import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Minus } from "lucide-react";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { answerChatQuestion, answerManagerApproval, configureChat, queueFollowUp } from "../../actions/managerChatMode";
import { CanvasAskCard } from "../../board/CanvasAskCard";
import { wantsTo } from "../../board/canvasRequests";
import { BrowserAskCard } from "../../browser/BrowserAsk";
import { SecretAskCard } from "../../components/ask/SecretAskCard";
import { Button, StatusChip } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { settleChatAsk, useAskStore } from "../../stores/askStore";
import { useManagerChatStore } from "../../stores/managerChatStore";
import { TaskAsks } from "../../tasks/TaskAsks";
import { goToTerminal, openTask } from "../../tasks/taskActions";
import { agentIcon } from "../agentIcons";
import { ApprovalCards, approvalSubject, approvalTitle } from "./ChatThread";
import { canSwitchToAuto } from "./composerSettingsModel";
import {
  ASK_CLICK_GUARD_MS,
  askGroups,
  isAskClickGuarded,
  needsYouView,
  nextClickGuard,
  type AskClickGuardState,
  type DockAsk,
  type DockSource,
} from "./dockModel";
import { QuestionForm } from "./QuestionForm";
import { nameOf } from "./SubagentRow";
import { subagentAsking, type SubagentRuns } from "./subagentModel";

/** Dispatched when the user clicks "Review draft" on an agent-drafted bug report ask. */
export const OPEN_BUG_REPORT_EVENT = "feynest:open-bug-report";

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
  if (ask.kind === "secret") return t.secret_ask.short[ask.ask.operation];
  if (ask.kind === "browser") {
    return ask.ask.what || t.dock.needsYou;
  }
  if (ask.kind === "report") {
    return ask.report.title || t.dock.report.source;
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

/** The chat an ask was made in. */
const chatOf = (ask: DockAsk | null): string | null => (ask?.kind === "chat" ? ask.ask.terminalId : null);

function whoOf(
  ask: DockAsk,
  names: ReadonlyMap<string, string>,
  types: ReadonlyMap<string, string>,
  fallbackAgent: string,
  t: Dict,
  runs: SubagentRuns | undefined,
): string {
  const subagent = ask.kind === "chat" ? subagentAsking(runs, ask.key) : null;
  if (subagent) return t.subagents.who(nameOf(subagent, t));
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
  onDismissReport,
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
  /** Called when the user clicks "Not now" on an agent-drafted bug report ask. */
  onDismissReport?: (reportId: string) => void;
}) {
  const t = useT();
  const chosenView = useAskStore((s) => s.views[terminalId]);
  const drafts = useAskStore((s) => s.drafts);
  const sending = useAskStore((s) => (front ? !!s.sending[front.key] : false));
  const problem = useAskStore((s) => (front ? s.problems[front.key] ?? null : null));
  const offersAuto = useManagerChatStore((s) => {
    const asker = front?.terminal ? s.transcripts[front.terminal] : undefined;
    return !!asker && canSwitchToAuto(asker);
  });
  // Whose ask it is can be one of the chat's own subagents. A task's part or a worker asks from a chat of its own.
  const runs = useManagerChatStore((s) => s.transcripts[chatOf(front) ?? terminalId]?.subagentRuns);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [focusCard, setFocusCard] = useState(false);
  const [jumpIdx, setJumpIdx] = useState(0);
  const jumpRef = useRef<HTMLDivElement>(null);

  // 400ms action-enable guard whenever the front ask's key changes so a
  // double-click on Ask 1 can never accidentally approve newly-promoted Ask 2.
  const frontKey = front?.key ?? null;
  const guardRef = useRef<AskClickGuardState>({ key: null, shownAt: 0 });
  const [guardTick, setGuardTick] = useState(0);
  const renderNow = Date.now();
  if (guardRef.current.key !== frontKey) {
    guardRef.current = nextClickGuard(guardRef.current, frontKey, renderNow);
  }
  const clickGuarded = isAskClickGuarded(guardRef.current, frontKey, renderNow, ASK_CLICK_GUARD_MS);

  useEffect(() => {
    if (!frontKey) return;
    const remaining = Math.max(0, ASK_CLICK_GUARD_MS - Math.max(0, Date.now() - guardRef.current.shownAt));
    if (remaining === 0) return;
    const timer = window.setTimeout(() => setGuardTick((n) => n + 1), remaining + 10);
    return () => window.clearTimeout(timer);
  }, [frontKey, guardTick]);

  // Keep latest open ask keys in a ref for external-resolution identity checks.
  const openAskKeysRef = useRef<Set<string>>(new Set());
  openAskKeysRef.current = new Set(asks.map((a) => a.key));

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
  const who = whoOf(front, names, types, agent, t, runs);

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
          {(front.kind === "chat" && front.ask.kind === "approval") || front.kind === "browser" || front.kind === "secret" || front.kind === "report"
            ? t.dock.review
            : t.dock.answer}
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
  const providerIcon = front.kind === "report" ? null : agentIcon(targetAgent);
  const showSourceLink = front.source.kind !== "chat";
  const fromSubagent = front.kind === "chat" && subagentAsking(runs, front.key) !== null;
  const showHeader = !floating || count > 1 || showSourceLink || fromSubagent || front.kind === "report";
  const actionsLocked = sending || clickGuarded;

  /** Identity + click-guard gate: actions only fire if `boundKey` is still the live, unguarded front ask. */
  const canActOn = (boundKey: string) =>
    !sending &&
    !isAskClickGuarded(guardRef.current, boundKey, Date.now(), ASK_CLICK_GUARD_MS) &&
    guardRef.current.key === boundKey &&
    openAskKeysRef.current.has(boundKey);

  const boundKey = front.key;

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
            busy={actionsLocked}
            problem={problem}
            focus={focusCard}
            onSubmit={(answers) => {
              if (!canActOn(boundKey)) return;
              void settleChatAsk(chatAsk, () => answerChatQuestion(chatAsk.terminalId, chatAsk.requestId, answers));
            }}
            onSkip={() => {
              if (!canActOn(boundKey)) return;
              void settleChatAsk(chatAsk, () => answerChatQuestion(chatAsk.terminalId, chatAsk.requestId, null));
            }}
          />
        );
      }
      return (
        <ApprovalCards
          inline
          approvals={[chatAsk.approval]}
          agent={targetAgent}
          busy={actionsLocked}
          problem={problem}
          onAnswer={async (requestId, decision, note) => {
            if (!canActOn(boundKey)) return false;
            return settleChatAsk(chatAsk, () => answerManagerApproval(chatAsk.terminalId, requestId, decision, note));
          }}
          onPlanMode={(mode) => {
            if (!canActOn(boundKey)) return;
            void configureChat(chatAsk.terminalId, { mode });
          }}
          onSwitchToAuto={
            offersAuto
              ? () => {
                  if (!canActOn(boundKey)) return;
                  void configureChat(chatAsk.terminalId, { mode: "auto" });
                }
              : undefined
          }
          onFollowUp={(text) => {
            if (!canActOn(boundKey)) return;
            void queueFollowUp(chatAsk.terminalId, text);
          }}
        />
      );
    }
    if (front.kind === "canvas") {
      return <CanvasAskCard key={front.key} request={front.request} inline />;
    }
    if (front.kind === "secret") {
      return <SecretAskCard key={front.key} ask={front.ask} inline disabled={actionsLocked} />;
    }
    if (front.kind === "browser") {
      return <BrowserAskCard key={front.key} ask={front.ask} inline />;
    }
    if (front.kind === "report") {
      const report = front.report;
      const metaBits = [
        t.dock.report.drafted,
        report.asset ? t.dock.report.screenshot : null,
        t.dock.report.reviewFirst,
      ].filter(Boolean);
      return (
        <div key={front.key} className="tc-dock-report" data-report-id={report.id}>
          <div className="tc-dock-report-head">
            <strong className="tc-dock-report-title">{report.title || t.dock.report.untitled}</strong>
            <StatusChip tone="warn">{t.dock.report.publicOn}</StatusChip>
          </div>
          <p className="tc-dock-report-meta">{metaBits.join(" · ")}</p>
          {report.body.trim() && <p className="tc-dock-report-body">{report.body.trim()}</p>}
          <div className="tc-dock-report-actions">
            <Button
              size="sm"
              tone="primary"
              disabled={actionsLocked}
              onClick={() => {
                if (!canActOn(boundKey)) return;
                window.dispatchEvent(new CustomEvent(OPEN_BUG_REPORT_EVENT, { detail: { id: report.id } }));
              }}
            >
              {t.dock.report.review}
            </Button>
            <Button
              size="sm"
              tone="quiet"
              disabled={actionsLocked}
              onClick={() => {
                if (!canActOn(boundKey)) return;
                onDismissReport?.(report.id);
              }}
            >
              {t.dock.report.notNow}
            </Button>
          </div>
        </div>
      );
    }
    return (
      <div className="tc-dock-task-body">
        <TaskAsks key={front.key} task={front.task} requests={front.requests} />
      </div>
    );
  })();

  const frameClass = floating
    ? `tc-dock-needs tc-dock-needs--floating w-[min(34rem,calc(100vw-2rem))] overflow-hidden ${glass}`
    : "tc-behind tc-dock-needs";

  return (
    <div className={frameClass} role="region" aria-label={t.dock.needsYou}>
      {showHeader && (
        <div className="tc-dock-head">
          <div className="tc-dock-source">
            <span className="tc-dock-dot" data-blocking={front.blocking || undefined} aria-hidden="true" />
            {providerIcon && <img src={providerIcon} alt="" className="tc-dock-prov-ic" />}
            {front.kind === "report" ? (
              <span className="tc-dock-source-label">{t.dock.report.source}</span>
            ) : front.source.kind === "task" ? (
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
                <ArrowUpRight size={12} strokeWidth={1.75} className="shrink-0 opacity-70" aria-hidden="true" />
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
                <ArrowUpRight size={12} strokeWidth={1.75} className="shrink-0 opacity-70" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="tc-dock-controls">
            {count > 1 && (
              <div className="tc-dock-pager">
                <button type="button" className="tc-dock-icon-btn" aria-label={t.dock.previousAsk} title={t.dock.previousAsk} onClick={() => step(-1)}>
                  <ChevronLeft size={14} strokeWidth={1.75} aria-hidden="true" />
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
                  <ChevronDown size={12} strokeWidth={1.75} className={`transition-transform duration-quick ${jumpOpen ? "rotate-180" : ""}`} aria-hidden="true" />
                </button>
                <button type="button" className="tc-dock-icon-btn" aria-label={t.dock.nextAsk} title={t.dock.nextAsk} onClick={() => step(1)}>
                  <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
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
                <Minus size={14} strokeWidth={1.75} aria-hidden="true" />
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
                const askWho = whoOf(ask, names, types, agent, t, useManagerChatStore.getState().transcripts[chatOf(ask) ?? terminalId]?.subagentRuns);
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

      <div
        className="tc-dock-body"
        data-guarded={clickGuarded || undefined}
        onClickCapture={(e) => {
          if (clickGuarded) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        {body}
      </div>
    </div>
  );
}
