import { totalChatUsage } from "../../../shared/chat-usage";
import { suggestCompaction } from "../../../shared/chat-context";
import { useEffect, useRef, useState } from "react";
import { Dropdown } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import type { ChatTranscript } from "../../../shared/chat-transcript";
import type { ChatAttachmentInfo, PlanStep } from "../../../shared/chat-events";
import { useNotificationStore } from "../../stores/notificationStore";
import { PaperclipIcon } from "./Attachments";
import { useManagerChatStore, type QueuedMessage } from "../../stores/managerChatStore";
import { contextPercent, formatSpend, formatTokens, lastOutcome, limitTone, limitWindowMinutes, nextQueued, normalizeUsageWindows, primaryUsageWindow, resetLabel, shouldSendQueued } from "./longRunningModel";
import { agentIcon } from "../agentIcons";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { ContextSizeChip } from "../../components/ContextSizeChip";
import { startFreshFrom } from "../../terminal/TerminalContextChip";
import { findTerminal } from "../../actions/terminalLookup";
import { currentManagerId } from "../../actions/managerSeat";
import { openChatHandoff } from "../../actions/chatHandoff";
import { pickBestAccountForHarness } from "../../../shared/accounts";
import { useAccountsStore } from "../../stores/accountsStore";
import { FailureRaw, FailureWaysOut, HandOverStuck } from "./FailureCard";
import { failureSurface, shownFailure } from "./failureSurface";
import type { StuckAsk } from "./dockModel";

/**
 * A chat that runs long (Phase L): messages written while the agent works
 * wait in a queue and go one at a time as each turn ends (any can go now,
 * to steer the running turn); the header says how full the context is;
 * the agent's plan sits above the message box; and when the account runs
 * out of usage, a card says when it comes back and what else you can do.
 */

type Dict = ReturnType<typeof useT>;

const EMPTY: QueuedMessage[] = [];

export function useQueue(terminalId: string | null): QueuedMessage[] {
  return useManagerChatStore((s) => (terminalId ? s.queues[terminalId] : undefined) ?? EMPTY);
}

/**
 * Sends the queue: the first message when the agent is free again, and the
 * rest as each turn ends. A message that can't be sent goes back first in
 * line; one whose send failed outright (a file it carried is gone) waits
 * there until a turn has run, while the ones behind it go.
 */
export function useQueueSender(
  terminalId: string | null,
  transcript: ChatTranscript,
  send: (text: string, attachments?: ChatAttachmentInfo[]) => Promise<boolean>,
): void {
  const queue = useQueue(terminalId);
  const waitUntil = useManagerChatStore((s) => (terminalId ? s.waitUntil[terminalId] : undefined) ?? null);
  const awaiting = useRef(false);
  const heldBack = useRef(new Set<string>());
  const [now, setNow] = useState(() => Date.now());

  // Waiting out a usage limit: wake when it lifts.
  useEffect(() => {
    if (!waitUntil) return;
    const ms = Date.parse(waitUntil) - Date.now();
    if (ms <= 0) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(ms + 1000, 2 ** 31 - 1));
    return () => window.clearTimeout(timer);
  }, [waitUntil]);

  useEffect(() => {
    if (!transcript.running) return;
    awaiting.current = false;
    heldBack.current.clear();
  }, [transcript.running]);

  useEffect(() => {
    if (!terminalId || awaiting.current) return;
    const ready = shouldSendQueued({
      running: transcript.running,
      asking: transcript.questions.length > 0 || transcript.approvals.length > 0,
      queued: queue.length,
      failure: transcript.failure !== null,
      outcome: lastOutcome(transcript),
      limited: transcript.limit?.status === "limited",
      waitUntil,
      now: Math.max(now, Date.now()),
    });
    if (!ready) return;
    const next = nextQueued(queue, heldBack.current);
    if (!next) return;
    const store = useManagerChatStore.getState();
    store.removeQueued(terminalId, next.id);
    if (waitUntil) store.setWaitUntil(terminalId, null);
    awaiting.current = true;
    const putBack = () => useManagerChatStore.setState((s) => ({ queues: { ...s.queues, [terminalId]: [next, ...(s.queues[terminalId] ?? [])] } }));
    send(next.text, next.attachments).then(
      (ok) => {
        if (ok) return;
        awaiting.current = false;
        putBack();
      },
      (error: unknown) => {
        // Nothing was sent, so no turn will come to clear this: the queue is
        // free again, and this one waits for the next turn, not for a retry
        // at once.
        awaiting.current = false;
        heldBack.current.add(next.id);
        useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));
        putBack();
      },
    );
  }, [terminalId, transcript, queue, waitUntil, now, send]);
}

/** The queue above the message box: each message can go now, be edited, or removed. */
export function QueuedMessages({
  terminalId,
  onSendNow,
  interruptsOnSendNow = false,
}: {
  terminalId: string;
  onSendNow: (text: string, attachments?: ChatAttachmentInfo[]) => void;
  interruptsOnSendNow?: boolean;
}) {
  const t = useT();
  const queue = useQueue(terminalId);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  if (queue.length === 0) return null;
  const store = useManagerChatStore.getState();
  const icon = "tc-sq-ctl inline-flex h-7 w-7 shrink-0 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]";
  const sendNowTitle = interruptsOnSendNow ? t.chat_queued_interrupt_send_now : t.chat_queued_send_now;
  // Behind the message box, like everything else waiting on its turn.
  return (
    <div className="tc-behind flex flex-col">
      {queue.map((q, i) => (
        <div key={q.id} className="flex items-center gap-2 py-1.5 pl-3.5 pr-2 text-[length:var(--text-sm)] text-[var(--text-secondary)]">
          <span className="shrink-0 text-[length:calc(11.5px*var(--chat-scale,1))] text-[var(--text-muted)]">
            {i === 0 ? t.chat_queued_next : t.chat_queued(i + 1)}
          </span>
          {editing === q.id ? (
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" && draft.trim()) {
                  store.editQueued(terminalId, q.id, draft.trim());
                  setEditing(null);
                } else if (e.key === "Escape") setEditing(null);
              }}
              onBlur={() => setEditing(null)}
              aria-label={t.chat_queued_edit}
              className="min-w-0 flex-1 bg-transparent text-[length:var(--text-sm)] text-[var(--text-primary)] outline-none"
            />
          ) : (
            <span className="flex min-w-0 flex-1 items-center gap-1.5" title={[q.text, ...(q.attachments ?? []).map((a) => a.name)].filter(Boolean).join("\n")}>
              <span className="min-w-0 truncate">{q.text}</span>
              {q.attachments?.length ? (
                <span className="inline-flex shrink-0 items-center gap-0.5 text-[length:var(--text-xs)] text-[var(--text-muted)]">
                  <PaperclipIcon size={11} />
                  {q.attachments.length}
                </span>
              ) : null}
            </span>
          )}
          <button
            type="button"
            className={icon}
            title={sendNowTitle}
            aria-label={sendNowTitle}
            style={interruptsOnSendNow ? { color: "var(--amber)" } : undefined}
            onClick={() => {
              store.removeQueued(terminalId, q.id);
              onSendNow(q.text, q.attachments);
            }}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 8h10M9 4l4 4-4 4" />
            </svg>
          </button>
          <button
            type="button"
            className={icon}
            title={t.chat_queued_edit}
            aria-label={t.chat_queued_edit}
            onClick={() => {
              setDraft(q.text);
              setEditing(q.id);
            }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 13h3l7-7-3-3-7 7z" />
            </svg>
          </button>
          <button type="button" className={icon} title={t.chat_queued_remove} aria-label={t.chat_queued_remove} onClick={() => store.removeQueued(terminalId, q.id)}>
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * How full the context is: a small bar and the percent. Hovering or
 * focusing it opens a card with the tokens and the usage limit.
 */
const TONE_COLOR = { muted: "var(--text-muted)", amber: "var(--amber)", red: "var(--red)" } as const;

/** A small ring filled to a percentage. */
function Ring({ percent, color }: { percent: number; color: string }) {
  const r = 6;
  const length = 2 * Math.PI * r;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 -rotate-90">
      <circle cx="8" cy="8" r={r} fill="none" stroke="var(--border-hover)" strokeWidth="2.2" />
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeDasharray={`${(Math.max(percent, 3) / 100) * length} ${length}`}
      />
    </svg>
  );
}

/**
 * How much of the usage limit is used, as a ring beside the composer's
 * chips; hovering tells whose limit it is, when it resets, and how full
 * the context is. Before the agent has reported its usage, the ring shows
 * the context.
 */
export function UsageMeter({ transcript, agent, terminalId }: { transcript: ChatTranscript; agent: string | null; terminalId?: string }) {
  const t = useT();
  const [requesting, setRequesting] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const compacting = transcript.compaction?.status === "running";
  const suggested = !transcript.contextStale && suggestCompaction(transcript.context);
  const blocked = transcript.running || transcript.approvals.length > 0 || transcript.questions.length > 0 || transcript.jobs.some((j) => j.state === "running");
  const compact = async () => {
    if (!terminalId) return;
    setRequesting(true);
    try {
      const result = await window.feynest.chat.compact(terminalId);
      if (!result.ok) useNotificationStore.getState().notify("warn", result.reason ?? t.chat_compact_failed);
    } catch (error) { useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error)); }
    finally { setRequesting(false); }
  };
  return <span className="flex items-center gap-1">
    {terminalId && transcript.contextControls?.compact && <span className="relative flex" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setControlsOpen(false); }} onKeyDown={(e) => { if (e.key === "Escape") setControlsOpen(false); }}>
      <button type="button" className="tc-rail-btn flex h-7 w-6 items-center justify-center" aria-label={t.chat_context_policy} aria-expanded={controlsOpen} title={suggested ? t.chat_compact_suggest : t.chat_context_policy} onClick={() => setControlsOpen((v) => !v)}>
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke={suggested ? "var(--amber)" : "currentColor"} strokeWidth="1.4" aria-hidden="true"><path d="M1 5h4V1m10 10h-4v4M5 5 1 1m10 10 4 4M11 1v4h4M5 15v-4H1" /></svg>
      </button>
      {controlsOpen && <div className="tc-float absolute bottom-full right-0 z-40 mb-2 flex w-[230px] flex-col gap-2 p-3 text-left">
        <span className="tc-eyebrow">{t.chat_context_policy}</span>
        <button type="button" className="tc-rail-btn h-7 px-1.5 text-[12px] text-[var(--text-primary)]" disabled={requesting || blocked || compacting}
          title={compacting ? t.chat_compacting : blocked ? t.chat_compact_wait : t.chat_compact_hint} aria-label={t.chat_compact} onClick={() => void compact()}>{compacting ? t.chat_compacting : t.chat_compact}</button>
        <Dropdown
          label={t.chat_context_policy}
          value={transcript.contextPolicy.mode === "suggest" ? "suggest" : String(transcript.contextPolicy.threshold)}
          options={[
            { value: "suggest", label: t.chat_context_suggest_only },
            ...[...new Set([150000, 200000, 300000, 500000, transcript.contextPolicy.threshold])]
              .sort((a, b) => a - b)
              .map((n) => ({ value: String(n), label: `${t.chat_context_auto} · ${n / 1000}k` })),
          ]}
          onChange={async (value) => {
            try {
              const result = await window.feynest.chat.configureContext(terminalId, { mode: value === "suggest" ? "suggest" : "auto", threshold: value === "suggest" ? transcript.contextPolicy.threshold : Number(value) });
              if (!result.ok) useNotificationStore.getState().notify("warn", result.reason ?? t.chat_compact_failed);
            } catch (error) { useNotificationStore.getState().notify("warn", String(error)); }
          }}
        />
        <span className="text-[11px] leading-snug text-[var(--text-muted)]">{t.chat_context_policy_hint}</span>
        {transcript.compaction?.status === "failed" && <span className="text-[11px] text-[var(--amber)]" role="status">{transcript.compaction.error ?? t.chat_compact_failed}</span>}
      </div>}
    </span>}
    {terminalId && <ContextSizeChip
      used={transcript.contextStale ? null : transcript.context?.used}
      placement="above"
      responsive="composer"
      compactBlocked={!transcript.contextControls?.compact ? t.context_compact_unsupported : blocked || compacting ? t.chat_compact_wait : null}
      onCompact={async () => {
        const result = await window.feynest.chat.compact(terminalId);
        return result.ok ? null : result.reason ?? t.chat_compact_failed;
      }}
      freshHint={currentManagerId() === terminalId ? t.context_start_fresh_manager : t.context_start_fresh_worker}
      onStartFresh={() => {
        const found = findTerminal(terminalId);
        if (found) startFreshFrom(found.terminal, { projectId: found.project.id, worktreeId: found.worktree.id });
      }}
      onContinueElsewhere={() => openChatHandoff(terminalId, "context")}
    />}
    <AccountContextMeter transcript={transcript} agent={agent} />
    {(transcript.compaction?.status === "failed" || transcript.compaction?.status === "interrupted") && <span className="text-[11px] text-[var(--amber)]" role="status" title={transcript.compaction.error ?? t.chat_compact_failed} aria-label={t.chat_compact_failed}>⚠</span>}
  </span>;

}

function AccountContextMeter({ transcript, agent }: { transcript: ChatTranscript; agent: string | null }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const context = transcript.contextStale ? null : transcript.context;
  const consumption = totalChatUsage(transcript.usage);
  const percent = contextPercent(context);
  const limit = transcript.limit;
  const windows = normalizeUsageWindows(limit).filter((w) => w.usedPercent !== undefined || w.spend !== undefined);
  const primary = primaryUsageWindow(limit);
  const used = primary?.usedPercent ?? limit?.usedPercent;
  // Before the agent's first reply nothing is known yet: an empty ring
  // that says so, rather than no meter at all.
  if ((percent === null || !context) && used === undefined && windows.length === 0 && !consumption) {
    return (
      <span className="flex h-7 shrink-0 items-center gap-1 px-1.5 text-[11px] text-[var(--text-muted)]" title={t.chat_context_pending} aria-label={t.chat_context_pending}>
        <Ring percent={0} color="var(--text-muted)" />
        <span className="@max-[340px]:hidden">-</span>
      </span>
    );
  }
  const tone = percent === null ? "var(--text-muted)" : percent >= 85 ? "var(--red)" : percent >= 65 ? "var(--amber)" : "var(--text-muted)";
  const usedTone = used !== undefined ? (limitTone(used) === "muted" ? "var(--accent)" : TONE_COLOR[limitTone(used)]) : tone;
  const windowTitle = (w: (typeof windows)[number]): string => {
    if (w.label) return w.label;
    if (w.kind === "monthly") return "Monthly limit";
    const mins = limitWindowMinutes(w.window);
    return mins ? t.chat_limit_window_title(t.chat_limit_window(mins)) : t.chat_usage_limit;
  };
  const icon = agentIcon(agent) ?? null;
  const agentName = agent ? (findAgentAdapter(agent)?.displayName ?? agent) : null;
  const summary = context ? (percent !== null ? t.chat_context_detail(percent, formatTokens(context.used), formatTokens(context.window ?? 0)) : `${formatTokens(context.used)} ${t.chat_context}`) : null;
  const label = [
    ...windows.map((w) => {
      const title = windowTitle(w);
      if (w.usedPercent !== undefined) return `${title}: ${w.usedPercent}%`;
      if (w.spend) return `${title}: ${formatSpend(w.spend)}`;
      return null;
    }),
    summary,
    consumption ? t.chat_tokens_reported : null,
  ].filter(Boolean).join(" · ");
  return (
    <span className="relative flex shrink-0" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        className="tc-rail-btn flex h-7 shrink-0 items-center justify-center gap-1 px-1.5"
        aria-label={label}
        aria-expanded={open}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen((v) => !v)}
      >
        <Ring percent={used ?? percent ?? 0} color={used !== undefined ? usedTone : tone} />
        {/* The number says it's a meter, not a spinner. */}
        <span className="text-[11px] tabular-nums text-[var(--text-secondary)] @max-[340px]:hidden">{used !== undefined || percent !== null ? `${Math.round(used ?? percent ?? 0)}%` : "-"}</span>
      </button>
      {open && (
        <div
          role="tooltip"
          className="tc-float absolute bottom-full right-0 z-30 mb-2 flex w-[250px] flex-col gap-2 p-3 text-left"
          style={{ borderRadius: 12 }}
        >
          {agentName && (
            <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-primary)]">
              {icon && <img src={icon} alt="" className="h-3.5 w-3.5 object-contain" draggable={false} />}
              <span className="min-w-0 truncate">{limit?.group ? `${agentName} · ${limit.group}` : agentName}</span>
            </div>
          )}
          {windows.map((w, idx) => {
            const title = windowTitle(w);
            const resets = resetLabel(w.resetsAt);
            const pct = w.usedPercent;
            const winTone = pct !== undefined && limitTone(pct) !== "muted" ? TONE_COLOR[limitTone(pct)] : undefined;
            return (
              <div key={`${w.kind}-${w.window ?? idx}`} className="flex flex-col gap-0.5">
                <span className={idx === 0 ? "text-[13px] text-[var(--text-primary)]" : "text-[12px] text-[var(--text-secondary)]"}>
                  {title}:{" "}
                  {pct !== undefined && <span className="tabular-nums" style={{ color: winTone }}>{pct}%</span>}
                  {w.spend && (
                    <span className="ml-1 text-[11px] tabular-nums text-[var(--text-muted)]">
                      ({formatSpend(w.spend)})
                    </span>
                  )}
                </span>
                {resets && <span className={idx === 0 ? "text-[12px] text-[var(--text-muted)]" : "text-[11px] text-[var(--text-muted)]"}>{t.chat_limit_resets(resets)}</span>}
              </div>
            );
          })}
          {consumption && <div className="flex flex-col gap-0.5 border-t border-[var(--border)] pt-2 text-[11px] text-[var(--text-secondary)]">
            <span className="tc-eyebrow">{t.chat_tokens_reported}</span>
            <span>{t.usage_input}: {formatTokens(consumption.input)} · {t.usage_output}: {formatTokens(consumption.output)}</span>
            <span>{t.chat_tokens_cached}: {consumption.cacheKnown ? formatTokens(consumption.cacheRead) : "-"}</span>
            <span className="leading-snug text-[var(--text-muted)]">{t.chat_tokens_scope}</span>
          </div>}
          {summary && (
            <div className={`flex flex-col gap-1 ${used !== undefined ? "border-t border-[var(--border)] pt-2" : ""}`}>
              <span className="tc-eyebrow">{t.chat_context}</span>
              <span aria-hidden="true" className="block h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-hover)]">
                <span className="block h-1.5 rounded-full" style={{ width: `${percent ?? 0}%`, background: tone }} />
              </span>
              <span className="text-[12px] text-[var(--text-secondary)]">{summary}</span>
              <span className="text-[11px] leading-snug text-[var(--text-muted)]">{t.chat_context_hint}</span>
            </div>
          )}
        </div>
      )}
    </span>
  );
}

const STEP_MARK: Record<PlanStep["status"], { mark: string; color: string }> = {
  done: { mark: "✓", color: "var(--green)" },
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
            className={step.status === "done" ? "text-[var(--text-muted)] line-through" : step.status === "active" ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"}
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
      <button type="button" className="flex w-full items-center gap-2 text-left text-[length:var(--text-sm)] text-[var(--text-muted)]" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="uppercase tracking-[0.06em]">{t.chat_plan}</span>
        <span className="tabular-nums">
          {done}/{steps.length}
        </span>
        {!open && current && <span className="min-w-0 flex-1 truncate text-[length:var(--text-sm)] text-[var(--text-secondary)]">{current.text}</span>}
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
  const waitUntil = useManagerChatStore((s) => s.waitUntil[terminalId] ?? null);
  const queued = useQueue(terminalId).length;
  const accounts = useAccountsStore((s) => s.accounts);
  if (transcript.limit?.status !== "limited" || transcript.running) return null;
  const foundTerm = findTerminal(terminalId)?.terminal;
  const bestAlternateAccount =
    foundTerm && (foundTerm.type === "claude" || foundTerm.type === "codex")
      ? pickBestAccountForHarness(accounts, foundTerm.type, foundTerm.accountId)
      : null;
  const resets = resetLabel(transcript.limit.resetsAt);
  const store = useManagerChatStore.getState();
  if (waitUntil) {
    return (
      <div className="mx-3 mb-2 flex items-center gap-2 tc-sq-card border border-[var(--border)] px-3 py-2 text-[length:var(--text-sm)] text-[var(--text-muted)]">
        <span className="min-w-0 flex-1">{t.chat_limit_waiting(resetLabel(waitUntil) ?? "", queued)}</span>
        <button type="button" className="tc-rail-btn min-h-7 px-2 py-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]" onClick={() => store.setWaitUntil(terminalId, null)}>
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
    if (queued === 0 && lastUser?.role === "user") store.enqueue(terminalId, lastUser.text);
    store.setWaitUntil(terminalId, transcript.limit.resetsAt);
  };
  return (
    <div className="mx-3 mb-2 flex flex-col gap-2 tc-sq-card border px-3 py-2.5" style={{ borderColor: "color-mix(in srgb, var(--amber) 40%, transparent)", background: "color-mix(in srgb, var(--amber) 6%, transparent)" }}>
      <div className="text-[length:var(--text-base)] font-medium text-[var(--text-primary)]">{t.chat_limit_title(agentName)}</div>
      <div className="text-[length:var(--text-sm)] leading-relaxed text-[var(--text-secondary)]">{resets ? t.chat_limit_body(resets) : t.chat_limit_body_unknown}</div>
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
          <button type="button" className="tc-rail-btn min-h-8 border border-[var(--border)] px-3 py-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]" onClick={handOver.run}>
            {handOver.label}
          </button>
        )}
        {resets && (
          <button type="button" className="tc-rail-btn min-h-8 border border-[var(--border)] px-3 py-1 text-[length:var(--text-sm)] text-[var(--text-secondary)]" onClick={wait}>
            {t.chat_limit_wait(resets)}
          </button>
        )}
        <HandOverStuck stuck={stuck} />
      </div>
      {failure && <FailureWaysOut terminalId={terminalId} agent={agent} transcript={transcript} failure={failure} lead={false} />}
    </div>
  );
}

/** The line where earlier turns were summarized to make room. */
export function CompactedDivider({ preTokens, t }: { preTokens?: number; t: Dict }) {
  return (
    <div className="my-3 flex items-center gap-2 text-[length:var(--text-xs)] text-[var(--text-muted)]" role="separator">
      <span className="h-px flex-1 bg-[var(--border)]" />
      {preTokens ? t.chat_compacted_from(formatTokens(preTokens)) : t.chat_compacted}
      <span className="h-px flex-1 bg-[var(--border)]" />
    </div>
  );
}
