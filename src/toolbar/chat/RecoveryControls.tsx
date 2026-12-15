import { useEffect, useState } from "react";
import { useT } from "../../i18n/useT";
import { FALLBACK_DISABLED } from "../../../shared/chat-failure";
import type { ChatTranscript } from "../../../shared/chat-transcript";
import { moveManagerToTerminal } from "../../actions/managerChatMode";
import { useNotificationStore } from "../../stores/notificationStore";

/**
 * Fallback model preference (T-107): per agent. Defaults to Auto (next
 * available offered model) so a retired or rate-limited model recovers without
 * manual pre-configuration; the person can pin a specific model or turn off
 * automatic switching at any time. Every switch is announced inline in chat.
 */
export function FallbackModelPicker({ terminalId, transcript, compact = false }: {
  terminalId: string;
  transcript: Pick<ChatTranscript, "capabilities" | "fallbackModel" | "settings">;
  compact?: boolean;
}) {
  const t = useT();
  const [saving, setSaving] = useState(false);
  const models = transcript.capabilities?.models ?? [];
  if (models.length < 2 && !transcript.fallbackModel) return null;
  const chosen = transcript.fallbackModel;
  const isDisabled = chosen === FALLBACK_DISABLED;
  const offered = !chosen || isDisabled || models.some((m) => m.id === chosen);

  const pick = async (value: string) => {
    setSaving(true);
    try {
      const result = await window.feynest.chat.setFallbackModel(terminalId, value || null);
      if (!result.ok) useNotificationStore.getState().notify("warn", result.reason ?? t.chat_fallback_refused);
    } catch (error) {
      useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const hint =
    chosen === null
      ? t.chat_fallback_auto_hint
      : isDisabled
        ? t.chat_fallback_never_hint
        : !offered
          ? t.chat_fallback_not_offered_hint
          : t.chat_fallback_hint;

  return (
    <div className={`${compact ? "mt-1.5" : "mt-1 border-t border-[var(--border)] px-2.5 pb-1 pt-2"}`} onMouseDown={(e) => e.stopPropagation()}>
      <label className="flex flex-col gap-1">
        <span className="text-[11.5px] text-[var(--text-muted)]">{t.chat_fallback_label}</span>
        <select
          className="h-7 w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-1.5 text-[12px] text-[var(--text-primary)] disabled:opacity-60"
          value={chosen ?? ""}
          disabled={saving}
          onChange={(e) => void pick(e.target.value)}
          aria-label={t.chat_fallback_label}
        >
          <option value="">{t.chat_fallback_auto}</option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
              {m.id === transcript.settings.model ? ` · ${t.chat_fallback_current}` : ""}
            </option>
          ))}
          <option value={FALLBACK_DISABLED}>{t.chat_fallback_never}</option>
          {chosen && !offered && <option value={chosen}>{`${chosen} · ${t.chat_fallback_not_offered}`}</option>}
        </select>
      </label>
      <div className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">{hint}</div>
    </div>
  );
}

/** Seconds until an ISO time, never below zero; ticks while it counts down. */
function useSecondsUntil(at: string | undefined): number {
  const due = at ? Date.parse(at) : NaN;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(due)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [due]);
  return Number.isFinite(due) ? Math.max(0, Math.ceil((due - now) / 1000)) : 0;
}

/** Tracks browser network reachability so offline reconnects surface immediately. */
function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
  return online;
}

function formatRetryText(
  t: ReturnType<typeof useT>,
  retry: NonNullable<ChatTranscript["retry"]>,
  seconds: number,
): string {
  if (retry.status === "sending") {
    return retry.max !== undefined ? t.chat_retry_sending(retry.attempt, retry.max) : t.chat_retry_sending_open(retry.attempt);
  }
  if (seconds > 0) {
    return retry.max !== undefined ? t.chat_retry_waiting(retry.attempt, retry.max, seconds) : t.chat_retry_waiting_open(retry.attempt, seconds);
  }
  return retry.max !== undefined ? t.chat_retry_now(retry.attempt, retry.max) : t.chat_retry_now_open(retry.attempt);
}

/**
 * Feynest trying a failed turn again (T-107 step 3): the count, the wait,
 * and a way to call it off. Shown inside the failure card while it waits,
 * and as a line while the try runs.
 */
export function RetryStatus({ terminalId, retry, compact = false }: {
  terminalId: string;
  retry: NonNullable<ChatTranscript["retry"]>;
  compact?: boolean;
}) {
  const t = useT();
  const seconds = useSecondsUntil(retry.status === "waiting" ? retry.dueAt : undefined);
  const size = compact ? "text-[11.5px]" : "text-[12px]";
  const text = formatRetryText(t, retry, seconds);
  return (
    <div role="status" aria-live="polite" data-retry-status={retry.status} className={`flex items-center gap-2 ${size}`} style={{ color: "var(--amber)" }}>
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" className={retry.status === "sending" ? "animate-spin" : ""}>
        <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" />
      </svg>
      <span className="min-w-0 flex-1">{text}</span>
      {retry.status === "waiting" && (
        <button
          type="button"
          className="tc-rail-btn h-6 shrink-0 border border-[var(--border)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          onClick={() => void window.feynest.chat.interrupt(terminalId)}
        >
          {t.chat_retry_cancel}
        </button>
      )}
    </div>
  );
}

/**
 * Live retry / reconnecting indicator shown while a turn is running:
 * - For agent-driven mid-turn retries (OpenCode offline backoff, Codex
 *   "Reconnecting… 1/5", Claude API retry): a clear warm-amber banner showing
 *   connection/offline status, countdown, collapsible raw error, Stop, and
 *   Open in terminal. Replaces the normal playful WorkingLine.
 * - For Feynest's own multi-attempt resends: a compact amber inline status.
 */
export function RetryLine({ terminalId, transcript, compact = false }: {
  terminalId: string;
  transcript: Pick<ChatTranscript, "retry" | "running">;
  compact?: boolean;
}) {
  const t = useT();
  const online = useOnlineStatus();
  const [openingTerminal, setOpeningTerminal] = useState(false);
  const retry = transcript.retry;
  const seconds = useSecondsUntil(retry?.status === "waiting" ? retry.dueAt : undefined);
  if (!transcript.running || !retry) return null;
  if (retry.source !== "agent" && (retry.status !== "sending" || (retry.max !== undefined && retry.max <= 1))) return null;

  if (retry.source !== "agent") {
    return (
      <div className={`${compact ? "mx-2 mb-1.5" : "mx-3 mb-2"} shrink-0`}>
        <RetryStatus terminalId={terminalId} retry={retry} compact={compact} />
      </div>
    );
  }

  const headline = !online
    ? t.chat_retry_offline_headline
    : retry.failureKind === "out_of_quota"
      ? t.chat_retry_quota_headline
      : t.chat_retry_network_headline;
  const detailText = formatRetryText(t, retry, seconds);
  const size = compact ? "text-[11.5px]" : "text-[12px]";

  const openTerminal = async () => {
    if (openingTerminal) return;
    setOpeningTerminal(true);
    try {
      await moveManagerToTerminal(terminalId);
    } catch (error) {
      useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));
    } finally {
      setOpeningTerminal(false);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-retry-status={retry.status}
      data-retry-source="agent"
      className={`${compact ? "mx-2 mb-1.5 px-2.5 py-2" : "mx-3 mb-2 px-3 py-2.5"} shrink-0 rounded-xl border`}
      style={{
        borderColor: "color-mix(in srgb, var(--amber) 42%, transparent)",
        background: "color-mix(in srgb, var(--amber) 7%, transparent)",
      }}
    >
      <div className="flex items-start gap-2">
        <svg
          width="13"
          height="13"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
          className={`mt-[0.2em] shrink-0 ${retry.status === "sending" ? "animate-spin" : ""}`}
          style={{ color: "var(--amber)" }}
        >
          <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" />
        </svg>
        <div className="min-w-0 flex-1">
          <div className={`${compact ? "text-[12px]" : "text-[12.5px]"} font-medium`} style={{ color: "var(--amber)" }}>
            {headline}
          </div>
          <div className={`mt-0.5 ${size} text-[var(--text-secondary)]`}>{detailText}</div>
          {retry.error && (
            <details className="group mt-1">
              <summary className={`flex cursor-pointer list-none items-center gap-1 ${size} text-[var(--text-muted)] hover:text-[var(--text-secondary)]`}>
                <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" className="transition-transform group-open:rotate-90" aria-hidden="true">
                  <path d="M6 3l5 5-5 5" />
                </svg>
                {t.chat_failure_details}
              </summary>
              <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-md bg-[color-mix(in_srgb,var(--text-primary)_5%,transparent)] px-2 py-1.5 font-mono text-[11px] text-[var(--text-secondary)] select-text">
                {retry.error}
              </pre>
            </details>
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5 pl-5">
        <button
          type="button"
          className={`tc-rail-btn ${compact ? "h-6 px-2 text-[11.5px]" : "h-7 px-2.5 text-[12px]"} border border-[var(--border-hover)] text-[var(--text-primary)]`}
          onClick={() => void window.feynest.chat.interrupt(terminalId)}
        >
          {t.chat_retry_stop}
        </button>
        <button
          type="button"
          disabled={openingTerminal}
          className={`tc-rail-btn ${compact ? "h-6 px-2 text-[11.5px]" : "h-7 px-2.5 text-[12px]"} border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-60`}
          onClick={() => void openTerminal()}
        >
          {t.chat_failure_action.open_terminal}
        </button>
      </div>
    </div>
  );
}
