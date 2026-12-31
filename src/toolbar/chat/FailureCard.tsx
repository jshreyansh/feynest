import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { useT } from "../../i18n/useT";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { failureDiagnostics, wantsFallback, type ChatFailure, type ChatFailureAction } from "../../../shared/chat-failure";
import { FallbackModelPicker, RetryStatus } from "./RecoveryControls";
import type { ChatTranscript } from "../../../shared/chat-transcript";
import { configureChat, moveManagerToTerminal, restartChat } from "../../actions/managerChatMode";
import { openChatHandoff } from "../../actions/chatHandoff";
import { openUsage } from "../../actions/openSession";
import { useNotificationStore } from "../../stores/notificationStore";
import { HandOverButton } from "../../tasks/HandOver";
import type { StuckAsk } from "./dockModel";
import { shownFailure } from "./failureSurface";

type Dict = ReturnType<typeof useT>;

/**
 * What failed in a chat, in plain words, and the ways out (T-107). One card
 * for every agent (Claude, Codex, OpenCode, Antigravity, a custom ACP
 * agent): the kind says what it is, the agent's own words are one click
 * away, and Restart is always there.
 */
export function FailureCard({ terminalId, agent, transcript, stuck, compact = false }: {
  terminalId: string;
  agent: string;
  transcript: ChatTranscript;
  /** The tasks this chat's agent is stuck on because of it: handed over from here. */
  stuck?: readonly StuckAsk[];
  compact?: boolean;
}) {
  const t = useT();
  const failure = shownFailure(transcript);
  if (!failure) return null;
  const agentName = findAgentAdapter(agent)?.displayName ?? agent;
  const size = compact ? "text-[length:var(--text-xs)]" : "text-[length:var(--text-sm)]";
  return (
    <div
      role="alert"
      data-failure-kind={failure.kind}
      className={`${compact ? "mx-2 mb-1.5 px-2.5 py-2" : "mx-3 mb-2 px-3 py-2.5"} shrink-0 rounded-[var(--radius-card)] border`}
      style={{ borderColor: "color-mix(in srgb, var(--status-err) 32%, transparent)", background: "var(--status-err-soft)" }}
    >
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="mt-[0.45em] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: "var(--status-err)" }} />
        <div className="min-w-0 flex-1">
          <div className={`${compact ? "text-[length:var(--text-sm)]" : "text-[length:var(--text-base)]"} font-medium`} style={{ color: "var(--status-err-ink)" }}>
            {failureHeadlineText(t, failure, agentName)}
          </div>
          {transcript.retry?.status === "waiting" ? (
            <div className="mt-1">
              <RetryStatus terminalId={terminalId} retry={transcript.retry} compact={compact} />
            </div>
          ) : (
            <div className={`mt-0.5 ${size} leading-relaxed text-[var(--text-secondary)]`}>{t.chat_failure_hint[failure.kind === "crashed" ? "crashed" : failure.kind]}</div>
          )}
          <FailureRaw failure={failure} compact={compact} />
        </div>
      </div>
      <div className="mt-2 pl-3.5">
        <FailureWaysOut terminalId={terminalId} agent={agent} transcript={transcript} failure={failure} compact={compact}>
          <HandOverStuck stuck={stuck} compact={compact} />
        </FailureWaysOut>
      </div>
    </div>
  );
}

/** What the agent itself said, one click away. */
export function FailureRaw({ failure, compact = false }: { failure: ChatFailure; compact?: boolean }) {
  const t = useT();
  if (!failure.raw) return null;
  return (
    <details className="group mt-1">
      <summary className={`flex cursor-pointer list-none items-center gap-1 ${compact ? "text-[length:var(--text-xs)]" : "text-[length:var(--text-sm)]"} text-[var(--text-muted)] hover:text-[var(--text-secondary)]`}>
        <ChevronRight size={12} strokeWidth={1.75} className="transition-transform duration-quick group-open:rotate-90" aria-hidden="true" />
        {t.chat_failure_details}
      </summary>
      <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-ctrl)] bg-[var(--surface-inset)] px-2 py-1.5 tc-mono text-[length:var(--text-xs)] text-[var(--text-secondary)] select-text">
        {failure.raw}
      </pre>
    </details>
  );
}

/** Its task to another agent, or this one again: what its own "is stuck" card would offer, which isn't shown beside this one. */
export function HandOverStuck({ stuck = [], compact = false }: { stuck?: readonly StuckAsk[]; compact?: boolean }) {
  const t = useT();
  return (
    <>
      {stuck.map(({ key, task, part }) => (
        <HandOverButton
          key={key}
          task={task}
          part={part}
          label={`T-${task.n} · ${t.tb.startOver}`}
          className={`tc-rail-btn ${compact ? "h-6 px-2 text-[length:var(--text-xs)]" : "h-7 px-2.5 text-[length:var(--text-sm)]"} border border-[var(--divider)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]`}
        />
      ))}
    </>
  );
}

/** The buttons for a failure, on its own card and on the limit card: restart, another model, sign in, the terminal, diagnostics. */
export function FailureWaysOut({ terminalId, agent, transcript, failure, compact = false, lead = true, children }: {
  terminalId: string;
  agent: string;
  transcript: ChatTranscript;
  failure: ChatFailure;
  compact?: boolean;
  /** The first one stands out and Continue in… follows; not on the limit card, which leads with its own. */
  lead?: boolean;
  /** More buttons, after these. */
  children?: ReactNode;
}) {
  const t = useT();
  const [busy, setBusy] = useState<ChatFailureAction | null>(null);
  const [picking, setPicking] = useState(false);
  const agentName = findAgentAdapter(agent)?.displayName ?? agent;
  const models = transcript.capabilities?.models ?? [];
  // Nothing to pick from: the agent hasn't said what it offers.
  const actions = failure.actions.filter((a) => a !== "pick_model" || models.length > 0);
  if (!actions.includes("restart")) actions.unshift("restart");

  const run = async (action: ChatFailureAction) => {
    if (busy) return;
    if (action === "pick_model") {
      setPicking((open) => !open);
      return;
    }
    setBusy(action);
    try {
      if (action === "restart") await restartChat(terminalId);
      else if (action === "open_terminal") await moveManagerToTerminal(terminalId);
      else if (action === "sign_in") openUsage();
      else if (action === "copy_diagnostics") {
        const appVersion = await window.feynest.updater.getVersion().catch(() => undefined);
        await navigator.clipboard.writeText(
          failureDiagnostics({ agent: agentName, failure, sessionId: transcript.sessionId, model: transcript.model, settings: transcript.settings, ...(appVersion ? { appVersion } : {}) }),
        );
        useNotificationStore.getState().notify("info", t.chat_failure_copied);
      }
    } catch (error) {
      useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const pick = async (model: string) => {
    setPicking(false);
    setBusy("pick_model");
    try {
      await configureChat(terminalId, { model });
      // A process that's gone takes the model when it starts again.
      if (failure.exited) await restartChat(terminalId);
    } finally {
      setBusy(null);
    }
  };

  const size = compact ? "text-[length:var(--text-xs)]" : "text-[length:var(--text-sm)]";
  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        {actions.map((action, i) => (
          <button
            key={action}
            type="button"
            disabled={busy !== null}
            aria-expanded={action === "pick_model" ? picking : undefined}
            className={`tc-rail-btn ${compact ? "h-6 px-2 text-[length:var(--text-xs)]" : "h-7 px-2.5 text-[length:var(--text-sm)]"} border ${lead && i === 0 ? "border-[var(--divider-strong)] text-[var(--text-primary)]" : "border-[var(--divider)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"} disabled:opacity-[var(--opacity-disabled)]`}
            onClick={() => void run(action)}
          >
            {busy === action && action === "restart" ? t.chat_failure_restarting : t.chat_failure_action[action]}
          </button>
        ))}
        {lead && (
          <button
            type="button"
            disabled={busy !== null}
            className={`tc-rail-btn ${compact ? "h-6 px-2 text-[length:var(--text-xs)]" : "h-7 px-2.5 text-[length:var(--text-sm)]"} text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-[var(--opacity-disabled)]`}
            onClick={() => openChatHandoff(terminalId, "error")}
          >
            {t.chat_failure_continue_in}
          </button>
        )}
        <button
          type="button"
          disabled={busy !== null}
          className={`tc-rail-btn ${compact ? "h-6 px-2 text-[length:var(--text-xs)]" : "h-7 px-2.5 text-[length:var(--text-sm)]"} text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-[var(--opacity-disabled)]`}
          onClick={() => {
            const headline = failureHeadlineText(t, failure, agentName);
            const rawSnippet = failure.raw ? `\n\n${failure.raw.slice(0, 600)}` : "";
            window.dispatchEvent(
              new CustomEvent("feynest:open-bug-report", {
                detail: { area: "chat", failure: `${headline}${rawSnippet}` },
              }),
            );
          }}
        >
          {t.settings_report_problem}
        </button>
        {children}
      </div>
      {picking && models.length > 0 && (
        <div className="mt-2 max-h-40 overflow-auto rounded-[var(--radius-ctrl)] border border-[var(--divider)] py-1" role="listbox" aria-label={t.chat_failure_action.pick_model}>
          {models.map((m) => {
            const current = m.id === transcript.settings.model;
            return (
              <button
                key={m.id}
                type="button"
                role="option"
                aria-selected={current}
                title={m.description ?? t.chat_failure_pick_model}
                className={`flex w-full items-center gap-2 px-2.5 py-1 text-left ${size} hover:bg-[var(--fill-hover)] ${current ? "text-[var(--text-muted)]" : "text-[var(--text-primary)]"}`}
                onClick={() => void pick(m.id)}
              >
                <span className="min-w-0 flex-1 truncate">{m.label}</span>
                {current && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: "var(--text-primary)" }} />}
              </button>
            );
          })}
        </div>
      )}
      {picking && wantsFallback(failure.kind) && (
        <FallbackModelPicker terminalId={terminalId} transcript={transcript} compact />
      )}
    </>
  );
}

export function failureHeadlineText(t: Dict, failure: ChatFailure, agentName: string): string {
  if (failure.kind === "crashed") return (failure.exited ? t.chat_failure_headline.crashed_exited : t.chat_failure_headline.crashed_turn)(agentName);
  return t.chat_failure_headline[failure.kind](agentName);
}
