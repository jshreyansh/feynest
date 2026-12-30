import { useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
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

const STEP_MARK: Record<PlanStep["status"], { mark: string; color: string }> = {
  done: { mark: "✓", color: "var(--status-ok-ink)" },
  active: { mark: "▸", color: "var(--accent)" },
  pending: { mark: "○", color: "var(--text-muted)" },
};

/** The agent's plan, as a checklist. */
export function PlanSteps({ steps }: { steps: readonly PlanStep[] }) {
  return (
    <div className="flex flex-col gap-1 text-[length:var(--text-base)]">
      {steps.map((step, i) => (
        <div key={i} className="flex gap-2">
          <span className="shrink-0" style={{ color: STEP_MARK[step.status].color }} aria-hidden="true">
            {STEP_MARK[step.status].mark}
          </span>
          <span
            className={
              step.status === "done"
                ? "text-[var(--text-muted)] line-through"
                : step.status === "active"
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)]"
            }
          >
            {step.text}
          </span>
        </div>
      ))}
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
    <div className="mx-3 mb-2 tc-sq-card border border-[var(--border)] px-3 py-2">
      <button
        type="button"
        className="flex w-full items-center gap-2 text-left text-[length:var(--text-sm)] text-[var(--text-muted)]"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="uppercase tracking-[0.06em]">{t.chat_plan}</span>
        <span className="tabular-nums">
          {done}/{steps.length}
        </span>
        {!open && current && (
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-sm)] text-[var(--text-secondary)]">
            {current.text}
          </span>
        )}
      </button>
      {open && (
        <div className="mt-1.5">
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
      <div className="mx-3 mb-2 flex items-center gap-2 tc-sq-card border border-[var(--border)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--text-muted)]">
        <span className="min-w-0 flex-1">{t.chat_limit_waiting(resetLabel(waitUntil) ?? "", queued)}</span>
        <button
          type="button"
          className="tc-rail-btn min-h-7 px-2 py-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
          onClick={() => void waitForChatLimit(terminalId, null)}
        >
          {t.cancel}
        </button>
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
        <button
          type="button"
          className="tc-rail-btn min-h-8 border border-[var(--border-hover)] px-3 py-1 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]"
          onClick={() => openChatHandoff(terminalId, "limit")}
        >
          {bestAlternateAccount
            ? `Continue in new chat on ${bestAlternateAccount.label} (handoff)…`
            : "Continue in another harness…"}
        </button>
        {handOver && (
          <button
            type="button"
            className="tc-rail-btn min-h-8 border border-[var(--border)] px-3 py-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
            onClick={handOver.run}
          >
            {handOver.label}
          </button>
        )}
        {resets && (
          <button
            type="button"
            className="tc-rail-btn min-h-8 border border-[var(--border)] px-3 py-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]"
            onClick={wait}
          >
            {t.chat_limit_wait(resets)}
          </button>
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
    <div className="tc-compact-divider" role="separator">
      <button
        type="button"
        className="tc-compact-divider-btn"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tc-compact-divider-line" aria-hidden="true" />
        <span className="tc-compact-divider-label">
          <span>{headline}</span>
          {when && <span className="tc-mono text-[var(--text-muted)]">· {when}</span>}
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
        <div className="tc-compact-divider-body">
          <div className="flex items-baseline justify-between gap-2">
            <span className="tc-compact-divider-heading">Feynest added these back</span>
            {when && <span className="tc-mono text-[var(--text-muted)]">{when}</span>}
          </div>
          {extracted.items.length > 0 ? (
            <ul className="tc-compact-divider-list">
              {extracted.items.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          ) : (
            <span>
              No separate active delegations or tasks were re-attached after this summary.
              {preTokens
                ? ` Earlier turns were summarised by the agent from ${formatTokens(preTokens)} tokens.`
                : " Earlier turns were summarised by the agent to stay within the context window."}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
