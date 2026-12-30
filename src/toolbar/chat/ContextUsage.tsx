import { useEffect, useRef, useState } from "react";
import { ArrowRightLeft, ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import { totalChatUsage } from "../../../shared/chat-usage";
import type { ChatTranscript } from "../../../shared/chat-transcript";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { Button, Dropdown } from "../../components/ui/parts";
import { useDismissLayer } from "../../components/ui/dismissStack";
import { useT } from "../../i18n/useT";
import { useNotificationStore } from "../../stores/notificationStore";
import { startFreshFrom } from "../../terminal/TerminalContextChip";
import { findTerminal } from "../../actions/terminalLookup";
import { currentManagerId } from "../../actions/managerSeat";
import { openChatHandoff } from "../../actions/chatHandoff";
import { agentIcon } from "../agentIcons";
import {
  contextPercent,
  formatSpend,
  formatTokens,
  limitTone,
  limitWindowMinutes,
  normalizeUsageWindows,
  primaryUsageWindow,
  resetLabel,
} from "./longRunningModel";
import {
  buildContextThresholdOptions,
  contextHealthTone,
  isContextNearFull,
  thresholdTickPercent,
  type ContextHealthTone,
} from "./contextUsageModel";
import "./composerBar.css";

type SubView = "overview" | "plan" | "more";

const RING_TONE_STROKE: Record<ContextHealthTone, string> = {
  neutral: "var(--text-secondary)",
  warn: "var(--status-warn)",
  err: "var(--status-err)",
};

const LIMIT_INK: Record<"muted" | "amber" | "red", string | undefined> = {
  muted: undefined,
  amber: "var(--status-warn-ink)",
  red: "var(--status-err-ink)",
};

function ContextRing({
  percent,
  stroke,
  pending = false,
}: {
  percent: number;
  stroke: string;
  pending?: boolean;
}) {
  const r = 5.5;
  const length = 2 * Math.PI * r;
  const fill = pending ? 0 : (Math.max(percent, 3) / 100) * length;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 -rotate-90">
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.22"
        strokeWidth="2"
      />
      {!pending && (
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          stroke={stroke}
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={`${fill} ${length}`}
        />
      )}
    </svg>
  );
}

/**
 * Apple Battery Health Context Popover:
 * One calm ring + % trigger in the composer strip opening a single popover with:
 * - Overview: capacity bar (`used / window`) with auto-summarise tick mark,
 *   `Auto-summarise at` selector filtering/disabling thresholds larger than
 *   `context.window`, quiet `Summarise now` button (primary only when near full),
 *   and drill-in rows to `Plan ›` and `More ›`.
 * - Plan: active chat provider's 5h / 7d / monthly quota bars & reset countdown.
 * - More: token breakdown + `Start fresh` + `Continue elsewhere…`.
 */
export function ContextUsage({
  transcript,
  agent,
  terminalId,
}: {
  transcript: ChatTranscript;
  agent: string | null;
  terminalId?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [subview, setSubview] = useState<SubView>("overview");
  const [requesting, setRequesting] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useDismissLayer({
    open,
    onDismiss: () => setOpen(false),
    containerRef: popoverRef,
    triggerRef,
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
  });

  useEffect(() => {
    if (!open) setSubview("overview");
  }, [open]);

  const context = transcript.contextStale ? null : transcript.context;
  const consumption = totalChatUsage(transcript.usage);
  const percent = contextPercent(context);
  const usedTokens = context?.used ?? null;
  const windowTokens = context?.window ?? null;

  const limit = transcript.limit;
  const windows = normalizeUsageWindows(limit).filter(
    (w) => w.usedPercent !== undefined || w.spend !== undefined,
  );
  const primaryWindow = primaryUsageWindow(limit);
  const primaryPlanPercent = primaryWindow?.usedPercent ?? limit?.usedPercent;

  const policy = transcript.contextPolicy;
  const compaction = transcript.compaction;
  const compacting = compaction?.status === "running";
  const blocked =
    transcript.running ||
    transcript.approvals.length > 0 ||
    transcript.questions.length > 0 ||
    transcript.jobs.some((j) => j.state === "running");

  const healthTone = contextHealthTone({
    percent,
    used: usedTokens,
    policy,
    compaction,
  });
  const nearFull = isContextNearFull(percent, usedTokens);
  const tickPercent = thresholdTickPercent(policy, windowTokens);
  const thresholdList = buildContextThresholdOptions(policy, windowTokens, {
    suggestOnly: t.chat_context_suggest_only,
    autoPrefix: t.chat_context_auto,
  });

  const canCompact = Boolean(terminalId && transcript.contextControls?.compact);
  const icon = agentIcon(agent) ?? null;
  const agentName = agent ? (findAgentAdapter(agent)?.displayName ?? agent) : null;

  const windowTitle = (w: (typeof windows)[number]): string => {
    if (w.label) return w.label;
    if (w.kind === "monthly") return "Monthly limit";
    const mins = limitWindowMinutes(w.window);
    return mins ? t.chat_limit_window_title(t.chat_limit_window(mins)) : t.chat_usage_limit;
  };

  const windowShortName = (w: (typeof windows)[number]): string => {
    if (w.label) return w.label;
    if (w.kind === "monthly") return "monthly";
    const mins = limitWindowMinutes(w.window);
    if (mins === 300) return "5h";
    if (mins === 7 * 1440) return "7d";
    return mins ? t.chat_limit_window(mins) : "plan";
  };

  const compactNow = async () => {
    if (!terminalId || requesting || blocked || compacting) return;
    setRequesting(true);
    try {
      const result = await window.feynest.chat.compact(terminalId);
      if (!result.ok) {
        useNotificationStore.getState().notify("warn", result.reason ?? t.chat_compact_failed);
      }
    } catch (error) {
      useNotificationStore
        .getState()
        .notify("warn", error instanceof Error ? error.message : String(error));
    } finally {
      setRequesting(false);
    }
  };

  const updatePolicy = async (value: string) => {
    if (!terminalId) return;
    try {
      const result = await window.feynest.chat.configureContext(terminalId, {
        mode: value === "suggest" ? "suggest" : "auto",
        threshold: value === "suggest" ? policy.threshold : Number(value),
      });
      if (!result.ok) {
        useNotificationStore.getState().notify("warn", result.reason ?? t.chat_compact_failed);
      }
    } catch (error) {
      useNotificationStore.getState().notify("warn", String(error));
    }
  };

  const isPending =
    percent === null &&
    usedTokens === null &&
    primaryPlanPercent === undefined &&
    windows.length === 0 &&
    !consumption;

  const ringPercent = percent ?? primaryPlanPercent ?? 0;
  const ringStroke = isPending ? "var(--text-muted)" : RING_TONE_STROKE[healthTone];
  const triggerText =
    percent !== null
      ? `${percent}%`
      : usedTokens !== null && usedTokens > 0
        ? formatTokens(usedTokens)
        : primaryPlanPercent !== undefined
          ? `${Math.round(primaryPlanPercent)}%`
          : "-";

  const capacityText =
    context && windowTokens
      ? `${formatTokens(context.used)} / ${formatTokens(windowTokens)}`
      : context
        ? formatTokens(context.used)
        : "Pending";

  const ariaSummary = isPending
    ? t.chat_context_pending
    : percent !== null && context && windowTokens
      ? t.chat_context_detail(percent, formatTokens(context.used), formatTokens(windowTokens))
      : context
        ? `${formatTokens(context.used)} ${t.chat_context}`
        : primaryPlanPercent !== undefined
          ? `${agentName ?? t.chat_usage_limit}: ${Math.round(primaryPlanPercent)}%`
          : t.chat_context;

  const planSummary = primaryWindow
    ? primaryWindow.usedPercent !== undefined
      ? `${agentName ?? "Plan"} · ${Math.round(primaryWindow.usedPercent)}% of ${windowShortName(primaryWindow)}`
      : primaryWindow.spend
        ? `${agentName ?? "Plan"} · ${formatSpend(primaryWindow.spend)}`
        : `${agentName ?? "Plan"} plan`
    : `${agentName ?? "Plan"} plan`;

  const freshHint =
    terminalId && currentManagerId() === terminalId
      ? t.context_start_fresh_manager
      : t.context_start_fresh_worker;

  const handleStartFresh = () => {
    if (!terminalId) return;
    const found = findTerminal(terminalId);
    if (found) {
      setOpen(false);
      startFreshFrom(found.terminal, {
        projectId: found.project.id,
        worktreeId: found.worktree.id,
      });
    }
  };

  const handleContinueElsewhere = () => {
    if (!terminalId) return;
    setOpen(false);
    openChatHandoff(terminalId, "context");
  };

  return (
    <span className="relative inline-flex shrink-0">
      <button
        ref={triggerRef}
        type="button"
        className="tc-ctx-trigger"
        aria-label={ariaSummary}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={ariaSummary}
        data-context-tone={healthTone}
        onClick={() => setOpen((v) => !v)}
      >
        <ContextRing percent={ringPercent} stroke={ringStroke} pending={isPending} />
        <span className="@max-[359px]:hidden">{triggerText}</span>
      </button>

      {open && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={t.chat_context}
          className="tc-menu-pop tc-ctx-pop"
        >
          {subview === "overview" && (
            <>
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[13px] font-medium text-[var(--text-primary)]">
                    Chat context
                  </span>
                  <span className="tc-mono text-[12px] tabular-nums text-[var(--text-secondary)]">
                    {capacityText}
                  </span>
                </div>

                <div className="tc-ctx-bar-wrap">
                  <div className="tc-ctx-bar-track">
                    <div
                      className="tc-ctx-bar-fill"
                      data-tone={healthTone}
                      style={{ width: `${percent ?? 0}%` }}
                    />
                  </div>
                  {tickPercent !== null && (
                    <span
                      className="tc-ctx-tick"
                      style={{ left: `${tickPercent}%` }}
                      title={`Auto-summarise mark at ${formatTokens(policy.threshold)}`}
                      aria-hidden="true"
                    />
                  )}
                </div>

                {compacting ? (
                  <span className="text-[11px] leading-snug text-[var(--text-secondary)]" role="status">
                    {t.chat_compacting}
                  </span>
                ) : compaction?.status === "failed" ? (
                  <span
                    className="text-[11px] leading-snug"
                    style={{ color: "var(--status-err-ink)" }}
                    role="status"
                  >
                    {compaction.error ?? t.chat_compact_failed}
                  </span>
                ) : compaction?.status === "interrupted" ? (
                  <span
                    className="text-[11px] leading-snug"
                    style={{ color: "var(--status-warn-ink)" }}
                    role="status"
                  >
                    {compaction.error ?? t.chat_compact_failed}
                  </span>
                ) : thresholdList.savedExceedsWindow && windowTokens ? (
                  <span
                    className="text-[11px] leading-snug"
                    style={{ color: "var(--status-warn-ink)" }}
                    role="status"
                  >
                    Saved threshold ({formatTokens(policy.threshold)}) exceeds this{" "}
                    {formatTokens(windowTokens)} model window. Pick a lower limit for auto-summarise
                    to trigger.
                  </span>
                ) : policy.mode === "auto" ? (
                  <span className="text-[11px] leading-snug text-[var(--text-secondary)]">
                    Auto-summarises at{" "}
                    <strong className="font-medium text-[var(--text-primary)]">
                      {formatTokens(policy.threshold)}
                    </strong>
                  </span>
                ) : (
                  <span className="text-[11px] leading-snug text-[var(--text-secondary)]">
                    Auto-summarise is off ({t.chat_context_suggest_only.toLowerCase()})
                  </span>
                )}
              </div>

              {canCompact && (
                <div className="tc-ctx-section">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] text-[var(--text-primary)]">Auto-summarise at</span>
                    <Dropdown
                      label="Auto-summarise threshold"
                      size="sm"
                      value={policy.mode === "suggest" ? "suggest" : String(policy.threshold)}
                      options={thresholdList.options}
                      onChange={(value) => void updatePolicy(value)}
                    />
                  </div>
                  {thresholdList.hasDisabledThresholds && windowTokens && (
                    <span className="text-[11px] leading-snug text-[var(--text-muted)]">
                      Thresholds above {formatTokens(windowTokens)} are disabled on this{" "}
                      {formatTokens(windowTokens)} model.
                    </span>
                  )}
                </div>
              )}

              <div className="tc-ctx-section !gap-0.5">
                {(agentName || windows.length > 0) && (
                  <button
                    type="button"
                    className="tc-cbar-drill"
                    onClick={() => setSubview("plan")}
                  >
                    <span className="flex min-w-0 items-center gap-2 text-[var(--text-primary)]">
                      {icon && (
                        <img
                          src={icon}
                          alt=""
                          className="tc-cbar-prov-icon"
                          draggable={false}
                        />
                      )}
                      <span className="truncate">{planSummary}</span>
                    </span>
                    <ChevronRight size={13} strokeWidth={1.75} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                  </button>
                )}

                <button
                  type="button"
                  className="tc-cbar-drill"
                  onClick={() => setSubview("more")}
                >
                  <span className="truncate text-[var(--text-primary)]">
                    More · Breakdown &amp; actions
                  </span>
                  <ChevronRight size={13} strokeWidth={1.75} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                </button>
              </div>

              {canCompact && (
                <div className="tc-ctx-section flex-row items-center justify-between gap-2 !flex-row">
                  <span className="min-w-0 truncate text-[11px] text-[var(--text-muted)]" title={blocked ? t.chat_compact_wait : t.chat_compact_hint}>
                    {compacting ? t.chat_compacting : blocked ? "Waits for turn" : nearFull ? "Near full" : "Quiet until full"}
                  </span>
                  <Button
                    size="sm"
                    tone={nearFull ? "primary" : "quiet"}
                    disabled={requesting || blocked || compacting}
                    busy={requesting || compacting}
                    title={compacting ? t.chat_compacting : blocked ? t.chat_compact_wait : t.chat_compact_hint}
                    onClick={() => void compactNow()}
                  >
                    {compacting ? t.chat_compacting : "Summarise now"}
                  </Button>
                </div>
              )}
            </>
          )}

          {subview === "plan" && (
            <>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className="tc-cbar-back"
                  onClick={() => setSubview("overview")}
                >
                  <ChevronLeft size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t.back}</span>
                </button>
                <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                  {icon && (
                    <img src={icon} alt="" className="tc-cbar-prov-icon" draggable={false} />
                  )}
                  <span className="truncate">
                    {limit?.group && agentName
                      ? `${agentName} · ${limit.group}`
                      : (agentName ?? t.chat_usage_limit)}
                  </span>
                </span>
              </div>

              {windows.length > 0 ? (
                <div className="flex flex-col gap-3">
                  {windows.map((w, idx) => {
                    const title = windowTitle(w);
                    const resets = resetLabel(w.resetsAt);
                    const pct = w.usedPercent;
                    const lTone = pct !== undefined ? limitTone(pct) : "muted";
                    const barTone = lTone === "red" ? "err" : lTone === "amber" ? "warn" : "neutral";
                    return (
                      <div key={`${w.kind}-${w.window ?? idx}`} className="flex flex-col gap-1">
                        <div className="flex items-baseline justify-between gap-2 text-[12px]">
                          <span className="truncate text-[var(--text-primary)]">{title}</span>
                          <span className="tc-mono shrink-0 text-[11px] tabular-nums text-[var(--text-secondary)]">
                            {pct !== undefined && (
                              <span style={{ color: LIMIT_INK[lTone] }}>{Math.round(pct)}%</span>
                            )}
                            {w.spend && (
                              <span className="ml-1 text-[var(--text-muted)]">
                                ({formatSpend(w.spend)})
                              </span>
                            )}
                            {resets && (
                              <span className="ml-1.5 text-[var(--text-muted)]">
                                · {t.chat_limit_resets(resets)}
                              </span>
                            )}
                          </span>
                        </div>
                        {pct !== undefined && (
                          <div className="tc-ctx-meter-track">
                            <div
                              className="tc-ctx-meter-fill"
                              data-tone={barTone}
                              style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <span className="text-[12px] leading-snug text-[var(--text-secondary)]">
                  No active plan usage limits reported for this chat yet.
                </span>
              )}
            </>
          )}

          {subview === "more" && (
            <>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className="tc-cbar-back"
                  onClick={() => setSubview("overview")}
                >
                  <ChevronLeft size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t.back}</span>
                </button>
                <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                  Context breakdown
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                {consumption && (
                  <>
                    <div className="tc-ctx-breakdown-row">
                      <span className="text-[var(--text-secondary)]">{t.usage_input}</span>
                      <span className="tc-mono tabular-nums text-[var(--text-primary)]">
                        {formatTokens(consumption.input)}
                      </span>
                    </div>
                    <div className="tc-ctx-breakdown-row">
                      <span className="text-[var(--text-secondary)]">{t.usage_output}</span>
                      <span className="tc-mono tabular-nums text-[var(--text-primary)]">
                        {formatTokens(consumption.output)}
                      </span>
                    </div>
                    <div className="tc-ctx-breakdown-row">
                      <span className="text-[var(--text-secondary)]">{t.chat_tokens_cached}</span>
                      <span className="tc-mono tabular-nums text-[var(--text-primary)]">
                        {consumption.cacheKnown ? formatTokens(consumption.cacheRead) : "-"}
                      </span>
                    </div>
                  </>
                )}
                <div className="tc-ctx-breakdown-row border-t border-[var(--divider)] pt-1.5">
                  <span className="font-medium text-[var(--text-primary)]">Total in window</span>
                  <span className="tc-mono font-medium tabular-nums text-[var(--text-primary)]">
                    {capacityText}
                  </span>
                </div>
                {consumption && (
                  <span className="text-[11px] leading-snug text-[var(--text-muted)]">
                    {t.chat_tokens_scope}
                  </span>
                )}
              </div>

              {terminalId && (
                <div className="tc-ctx-section">
                  <Button
                    size="sm"
                    tone="neutral"
                    leading={<RotateCcw size={12} strokeWidth={1.75} aria-hidden="true" />}
                    className="w-full justify-start"
                    onClick={handleStartFresh}
                  >
                    {t.context_start_fresh}
                  </Button>
                  <span className="text-[11px] leading-snug text-[var(--text-muted)]">
                    {freshHint}
                  </span>
                  <Button
                    size="sm"
                    tone="quiet"
                    leading={<ArrowRightLeft size={12} strokeWidth={1.75} aria-hidden="true" />}
                    className="w-full justify-start"
                    onClick={handleContinueElsewhere}
                  >
                    Continue elsewhere…
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </span>
  );
}
