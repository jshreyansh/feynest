import { useState, useEffect, useRef } from "react";
import { useQuotaStore } from "../../stores/quotaStore";
import { useCodexQuotaStore } from "../../stores/codexQuotaStore";
import { useAntigravityQuotaStore } from "../../stores/antigravityQuotaStore";
import { useT } from "../../i18n/useT";
import type { AntigravityQuotaGroup, QuotaData } from "../../types";
import { computeQuotaElapsedPct, isQuotaNearlyUsed } from "./usage-ink-model";

function formatCountdown(resetsAt: string): string {
  const diff = new Date(resetsAt).getTime() - Date.now();
  if (diff <= 0) return "now";
  const h = Math.floor(diff / 3_600_000);
  const m = Math.floor((diff % 3_600_000) / 60_000);
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const rh = h % 24;
    return `${d}d ${rh}h`;
  }
  return `${h}:${String(m).padStart(2, "0")}:${String(Math.floor((diff % 60_000) / 1000)).padStart(2, "0")}`;
}

function QuotaBar({
  utilization,
  resetsAt,
  windowHours,
}: {
  utilization: number;
  resetsAt?: string;
  windowHours?: number;
}) {
  const pct = Math.max(0, Math.min(100, Math.round(utilization * 100)));
  const warn = isQuotaNearlyUsed(pct);
  const elapsedPct =
    resetsAt && windowHours ? computeQuotaElapsedPct(resetsAt, windowHours) : null;
  return (
    <div
      className="tc-usage-meter shrink-0"
      data-warn={warn ? "true" : undefined}
      style={{ width: "clamp(48px, 26%, 88px)" }}
    >
      {pct > 0 && (
        <i className="tc-usage-meter-fill" style={{ width: `${pct}%` }} />
      )}
      {elapsedPct !== null && (
        <u
          className="tc-usage-meter-pace"
          style={{ left: `calc(${elapsedPct}% - 1px)` }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

function QuotaWindowRow({
  label,
  utilization,
  resetsAt,
  windowHours,
}: {
  label: string;
  utilization: number;
  resetsAt: string;
  windowHours: number;
}) {
  const t = useT();
  return (
    <div className="flex items-center gap-2 min-w-0">
      <span className="text-[10px] text-[var(--text-secondary)] font-medium w-6 shrink-0 tc-mono tc-num">
        {label}
      </span>
      <QuotaBar utilization={utilization} resetsAt={resetsAt} windowHours={windowHours} />
      <span className="text-[10px] text-[var(--text-secondary)] font-medium shrink-0 w-9 text-right tc-mono tc-num">
        {Math.round(utilization * 100)}%
      </span>
      <span className="text-[10px] text-[var(--text-secondary)] font-medium tc-mono tc-num truncate">
        {t.usage_quota_resets} {formatCountdown(resetsAt)}
      </span>
    </div>
  );
}

function ProviderQuotaSection({
  title,
  quota,
  loading,
  error,
  inline = false,
}: {
  title: string;
  quota: QuotaData | null;
  loading: boolean;
  error: "rate_limited" | "unavailable" | null;
  inline?: boolean;
}) {
  const t = useT();

  if (!quota && !loading && !error) return null;

  return (
    <div className={inline ? "w-[min(260px,100%)] shrink-0" : undefined}>
      <div className="flex items-center gap-1.5">
        <span className="tc-eyebrow tc-color-secondary">{title}</span>
        {error === "rate_limited" && quota && (
          <span className="text-[10px] text-[var(--text-muted)]" title="Rate limited, showing cached data">
            &#9203;
          </span>
        )}
      </div>

      {loading && !quota ? (
        <div className="mt-2 tc-caption tc-color-secondary font-medium">{t.loading}</div>
      ) : quota ? (
        <div className="mt-1.5 flex flex-col gap-1.5">
          <QuotaWindowRow
            label={t.usage_quota_5h}
            utilization={quota.fiveHour.utilization}
            resetsAt={quota.fiveHour.resetsAt}
            windowHours={5}
          />
          <QuotaWindowRow
            label={t.usage_quota_7d}
            utilization={quota.sevenDay.utilization}
            resetsAt={quota.sevenDay.resetsAt}
            windowHours={168}
          />
        </div>
      ) : error ? (
        <div className="mt-1.5 tc-caption tc-color-secondary font-medium">
          {error === "rate_limited" ? t.usage_quota_rate_limited : t.usage_quota_unavailable}
        </div>
      ) : null}
    </div>
  );
}

function formatQuotaPct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function ProviderQuotaStatus({
  title,
  quota,
  loading,
  error,
}: {
  title: string;
  quota: QuotaData | null;
  loading: boolean;
  error: "rate_limited" | "unavailable" | null;
}): React.ReactElement | null {
  const t = useT();

  if (!quota && !loading && !error) return null;

  let detail: string;
  if (quota) {
    detail = `${t.usage_quota_5h} ${formatQuotaPct(quota.fiveHour.utilization)} / ${t.usage_quota_7d} ${formatQuotaPct(quota.sevenDay.utilization)}`;
  } else if (loading) {
    detail = t.loading;
  } else {
    detail =
      error === "rate_limited"
        ? t.usage_quota_rate_limited
        : t.usage_quota_unavailable;
  }

  return (
    <span className="min-w-0 truncate">
      <span className="text-[var(--text-secondary)] font-medium">{title}</span>{" "}
      <span className="text-[var(--text-secondary)]">{detail}</span>
    </span>
  );
}

type QuotaError = "rate_limited" | "unavailable" | null;

interface QuotaEntry {
  key: string;
  title: string;
  quota: QuotaData | null;
  loading: boolean;
  error: QuotaError;
}

/**
 * Antigravity's quota as entries: one per model group agy reports (they have
 * separate limits), or a single one while loading or unavailable.
 */
function antigravityEntries(
  title: string,
  groups: AntigravityQuotaGroup[] | null,
  loading: boolean,
  error: QuotaError,
): QuotaEntry[] {
  if (groups && groups.length > 0) {
    return groups.map((group) => ({
      key: `antigravity:${group.name}`,
      title: `${title} · ${group.name}`,
      quota: group.quota,
      loading,
      error,
    }));
  }
  return [{ key: "antigravity", title, quota: null, loading, error }];
}

function useQuotaEntries(): QuotaEntry[] {
  const t = useT();
  const claudeQuota = useQuotaStore((s) => s.quota);
  const claudeLoading = useQuotaStore((s) => s.loading);
  const claudeError = useQuotaStore((s) => s.error);
  const codexQuota = useCodexQuotaStore((s) => s.quota);
  const codexLoading = useCodexQuotaStore((s) => s.loading);
  const codexError = useCodexQuotaStore((s) => s.error);
  const agyGroups = useAntigravityQuotaStore((s) => s.groups);
  const agyLoading = useAntigravityQuotaStore((s) => s.loading);
  const agyError = useAntigravityQuotaStore((s) => s.error);
  return [
    { key: "claude", title: t.usage_quota, quota: claudeQuota, loading: claudeLoading, error: claudeError },
    { key: "codex", title: t.usage_quota_codex, quota: codexQuota, loading: codexLoading, error: codexError },
    ...antigravityEntries(t.usage_quota_antigravity, agyGroups, agyLoading, agyError),
  ].filter((entry) => entry.quota || entry.loading || entry.error);
}

export function QuotaStatus(): React.ReactElement | null {
  const entries = useQuotaEntries();

  if (entries.length === 0) return null;

  return (
    <div className="relative group min-w-0 max-w-full">
      <button
        type="button"
        className="max-w-full overflow-hidden rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[10px] tc-mono tc-num text-left cursor-default"
      >
        <span className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
          {entries.map((entry, index) => (
            <span key={entry.key} className="contents">
              {index > 0 && <span className="text-[var(--text-muted)] shrink-0">·</span>}
              <ProviderQuotaStatus
                title={entry.title}
                quota={entry.quota}
                loading={entry.loading}
                error={entry.error}
              />
            </span>
          ))}
        </span>
      </button>
      <div className="absolute right-0 top-full z-30 mt-1 hidden w-[min(520px,calc(100vw-32px))] group-hover:block group-focus-within:block">
        <QuotaSection inline framed />
      </div>
    </div>
  );
}

export function QuotaSection({
  inline = false,
  framed = false,
}: {
  inline?: boolean;
  framed?: boolean;
}): React.ReactElement | null {
  const entries = useQuotaEntries();
  const [, setTick] = useState(0);
  const intervalRef = useRef<ReturnType<typeof setInterval>>(null);
  const hasAnyQuota = entries.some((entry) => entry.quota);

  useEffect(() => {
    if (!hasAnyQuota) return;
    intervalRef.current = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [hasAnyQuota]);

  if (entries.length === 0) return null;

  return (
    <div
      className={
        `${framed ? "rounded-lg border border-[var(--border)] bg-[var(--surface)]" : ""} ${
          inline
            ? `${framed ? "px-3 py-2" : "px-0 py-0"} flex flex-wrap items-start gap-x-4 gap-y-2 max-w-full`
            : "px-3 py-2 flex flex-col gap-2"
        }`
      }
    >
      {entries.map((entry) => (
        <ProviderQuotaSection
          key={entry.key}
          title={entry.title}
          quota={entry.quota}
          loading={entry.loading}
          error={entry.error}
          inline={inline}
        />
      ))}
    </div>
  );
}
