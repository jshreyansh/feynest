import { useId, useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Circle, type LucideIcon } from "lucide-react";
import { Button } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import type { ChatTranscript } from "../../../shared/chat-transcript";
import type { PlanStep } from "../../../shared/chat-events";
import { useManagerChatStore } from "../../stores/managerChatStore";
import { waitForChatLimit } from "../../actions/managerChatMode";
import { EMPTY_QUEUE, type ChatQueuedMessage } from "../../../shared/chat-outbox";
import { formatTokens, resetLabel } from "./longRunningModel";
import { findTerminal } from "../../actions/terminalLookup";
import { openChatHandoff } from "../../actions/chatHandoff";
import { pickBestAccountForHarness } from "../../../shared/accounts";
import { useAccountsStore } from "../../stores/accountsStore";
import { FailureRaw, FailureWaysOut, HandOverStuck } from "./FailureCard";
import { failureSurface, shownFailure } from "./failureSurface";
import type { StuckAsk } from "./dockModel";
import { ContextUsage } from "./ContextUsage";
import { extractCompactionCarriedForward, formatCompactionTime } from "./contextUsageModel";
import { useChatId } from "./ViewedImageCard";
import "./composerBar.css";

/**
 * A chat that runs long (Phase L): messages written while the agent works
 * wait in a queue and go one at a time as each turn ends (any can go now,
 * to steer the running turn); the composer strip shows context health;
 * the agent's plan sits above the message box; and when the account runs
 * out of usage, a card says when it comes back and what else you can do.
 */

type Dict = ReturnType<typeof useT>;

/** What waits to be sent in this chat. The main process keeps it and sends it; this only shows it. */
export function useQueue(terminalId: string | null): ChatQueuedMessage[] {
  return useManagerChatStore((s) => (terminalId ? s.transcripts[terminalId]?.queue : undefined) ?? EMPTY_QUEUE).items;
}

/**
 * Single Apple Battery Health context meter + popover in the composer strip.
 * Replaces the previous split compact-button / ContextSizeChip / AccountContextMeter cluster.
 */
export function UsageMeter({
  transcript,
  agent,
  terminalId,
}: {
  transcript: ChatTranscript;
  agent: string | null;
  terminalId?: string;
}) {
  return <ContextUsage transcript={transcript} agent={agent} terminalId={terminalId} />;
}

const STEP_ICON: Record<PlanStep["status"], { icon: LucideIcon; color: string }> = {
  done: { icon: Check, color: "var(--text-muted)" },
  active: { icon: ChevronRight, color: "var(--text-primary)" },
  pending: { icon: Circle, color: "var(--text-muted)" },
};

/** The agent's plan, as a checklist. */
export function PlanSteps({ steps }: { steps: readonly PlanStep[] }) {
  return (
    <div className="flex flex-col gap-1 text-[length:var(--text-base)]">
      {steps.map((step, i) => {
        const { icon: Icon, color } = STEP_ICON[step.status];
        return (
        <div key={i} className="flex gap-2">
          <span className="flex h-[1.5em] w-3.5 shrink-0 items-center justify-center" style={{ color }} aria-hidden="true">
            <Icon size={step.status === "pending" ? 8 : 14} strokeWidth={1.75} />
          </span>
          <span
            className={
              step.status === "done"
                ? "text-[var(--text-muted)]"
                : step.status === "active"
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)]"
            }
          >
            {step.text}
          </span>
        </div>
        );
      })}
    </div>
  );
}

/** The running turn's plan, above the message box, folded to its current step. */
export function PlanCard({ transcript }: { transcript: ChatTranscript }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const steps = transcript.plan;
  if (!steps || !transcript.running) return null;
  const done = steps.filter((s) => s.status === "done").length;
  const current = steps.find((s) => s.status === "active") ?? steps.find((s) => s.status === "pending");
  return (
    <div className="tc-plan-card">
      <button type="button" className="tc-plan-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="font-medium text-[var(--text-secondary)]">{t.chat_plan}</span>
        <span className="tabular-nums">
          {done}/{steps.length}
        </span>
        <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{!open && current?.text}</span>
        <ChevronDown
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          className={`shrink-0 transition-transform duration-quick ${open ? "" : "rotate-180"}`}
        />
      </button>
      {open && (
        <div className="px-3 pb-2.5 pt-0.5">
          <PlanSteps steps={steps} />
        </div>
      )}
    </div>
  );
}

/**
 * Out of usage: when it comes back, and what to do meanwhile. Waiting holds
 * the queue (with your last message in it again) until the limit lifts. It
 * stands in for the failure card when the limit is what failed the turn, with
 * that card's ways out.
 */
export function LimitCard({
  terminalId,
  transcript,
  agent,
  agentName,
  handOver,
  stuck,
}: {
  terminalId: string;
  transcript: ChatTranscript;
  agent: string;
  agentName: string;
  /** The tasks this chat's agent is stuck on because of it: handed over from here. */
  stuck?: readonly StuckAsk[];
  /** Hand the manager's seat to another agent; only for the manager. */
  handOver?: { label: string; run: () => void };
}) {
  const t = useT();
  const waitUntil = transcript.queue.waitUntil ?? null;
  const queued = transcript.queue.items.length;
  const accounts = useAccountsStore((s) => s.accounts);
  if (transcript.limit?.status !== "limited" || transcript.running) return null;
  const foundTerm = findTerminal(terminalId)?.terminal;
  const bestAlternateAccount =
    foundTerm && (foundTerm.type === "claude" || foundTerm.type === "codex")
      ? pickBestAccountForHarness(accounts, foundTerm.type, foundTerm.accountId)
      : null;
  const resets = resetLabel(transcript.limit.resetsAt);
  if (waitUntil) {
    return (
      <div className="mx-3 mb-2 flex items-center gap-2 tc-sq-card border border-[var(--divider)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--text-muted)]">
        <span className="min-w-0 flex-1">{t.chat_limit_waiting(resetLabel(waitUntil) ?? "", queued)}</span>
        <Button size="sm" tone="quiet" onClick={() => void waitForChatLimit(terminalId, null)}>
          {t.cancel}
        </Button>
      </div>
    );
  }
  // Something other than the limit went wrong: the failure card says so.
  if (failureSurface(transcript) !== "limit") return null;
  const failure = shownFailure(transcript);
  const lastUser = [...transcript.messages].reverse().find((m) => m.role === "user");
  const wait = () => {
    if (!transcript.limit?.resetsAt) return;
    void waitForChatLimit(
      terminalId,
      transcript.limit.resetsAt,
      queued === 0 && lastUser?.role === "user" ? lastUser.text : undefined,
    );
  };
  return (
    <div
      className="mx-3 mb-2 flex flex-col gap-2 tc-sq-card border px-3 py-2.5"
      style={{
        borderColor: "color-mix(in srgb, var(--status-warn) 40%, transparent)",
        background: "var(--status-warn-soft)",
      }}
    >
      <div className="text-[length:var(--text-base)] font-medium text-[var(--text-primary)]">
        {t.chat_limit_title(agentName)}
      </div>
      <div className="text-[length:var(--text-sm)] leading-relaxed text-[var(--text-secondary)]">
        {resets ? t.chat_limit_body(resets) : t.chat_limit_body_unknown}
      </div>
      {failure && <FailureRaw failure={failure} />}
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" tone="neutral" onClick={() => openChatHandoff(terminalId, "limit")}>
          {bestAlternateAccount
            ? t.cbar.continueOn(bestAlternateAccount.label)
            : t.cbar.continueInAnother}
        </Button>
        {handOver && (
          <Button size="sm" tone="neutral" onClick={handOver.run}>
            {handOver.label}
          </Button>
        )}
        {resets && (
          <Button size="sm" tone="neutral" onClick={wait}>
            {t.chat_limit_wait(resets)}
          </Button>
        )}
        <HandOverStuck stuck={stuck} />
      </div>
      {failure && (
        <FailureWaysOut
          terminalId={terminalId}
          agent={agent}
          transcript={transcript}
          failure={failure}
          lead={false}
        />
      )}
    </div>
  );
}

/**
 * Expandable compaction divider: clicking reveals when compaction occurred and
 * what Feynest re-attached afterward, honestly labelled "Feynest added these
 * back" (never claiming the agent remembers prior turns).
 */
export function CompactedDivider({
  preTokens,
  t,
  at,
  carriedForward,
  noteId,
}: {
  preTokens?: number;
  t: Dict;
  at?: string | Date;
  carriedForward?: readonly string[];
  noteId?: string;
}) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const chatId = useChatId();
  const transcriptMessages = useManagerChatStore((s) =>
    chatId ? s.transcripts[chatId]?.messages : undefined,
  );

  const extracted = useMemo(
    () =>
      carriedForward !== undefined
        ? { at: null, items: [...carriedForward] }
        : transcriptMessages
          ? extractCompactionCarriedForward(transcriptMessages, preTokens, noteId)
          : { at: null, items: [] },
    [carriedForward, transcriptMessages, preTokens, noteId],
  );

  const when = formatCompactionTime(at ?? extracted.at);
  const headline = preTokens
    ? t.chat_compacted_from(formatTokens(preTokens))
    : t.chat_compacted;

  return (
    <div className="tc-compact-divider">
      <button
        type="button"
        className="tc-compact-divider-btn"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tc-compact-divider-line" aria-hidden="true" />
        <span className="tc-compact-divider-label">
          <span>{headline}</span>
          {when && <span className="tabular-nums text-[var(--text-muted)]">· {when}</span>}
          <ChevronDown
            size={12}
            strokeWidth={1.75}
            aria-hidden="true"
            className={`transition-transform duration-quick ${open ? "rotate-180" : ""}`}
          />
        </span>
        <span className="tc-compact-divider-line" aria-hidden="true" />
      </button>

      {open && (
        <div id={bodyId} className="tc-compact-divider-body">
          <span className="tc-compact-divider-heading">{t.cbar.addedBack}</span>
          {extracted.items.length > 0 ? (
            <ul className="tc-compact-divider-list">
              {extracted.items.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          ) : (
            <span>
              {t.cbar.nothingAddedBack}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
