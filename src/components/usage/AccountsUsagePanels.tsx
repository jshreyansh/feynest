import { createPortal } from "react-dom";
import { Button, Dropdown, Checkbox } from "../ui/parts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Laptop,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import type {
  AccountAnalyticsSummary,
  AccountEventRecord,
  AccountReportFormat,
  AccountView,
  TimeToLimitForecast,
} from "../../../shared/accounts";
import { formatAgentDuration } from "../../../shared/workdesk-activity";
import { WeekShareCardPanel } from "./WeekShareCard";
import { useAccountsStore } from "../../stores/accountsStore";
import { useAntigravityQuotaStore } from "../../stores/antigravityQuotaStore";
import { useHarnessProfilesStore } from "../../stores/harnessProfilesStore";
import { useNotificationStore } from "../../stores/notificationStore";
import { agentIcon } from "../../toolbar/agentIcons";
import { arrangeRemoteSignIns, NO_REMOTE_SIGN_INS, type RemoteSignIns } from "./multi-device-utils";
import { fmtCost, fmtTokens } from "../UsagePanel";
import { computeQuotaElapsedPct, isQuotaNearlyUsed } from "./usage-ink-model";

function formatResetShort(iso: string | undefined): string {
  if (!iso) return "";
  const diffMs = Date.parse(iso) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "now";
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hrs < 24) return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
  return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
}

function formatMinutes(mins: number | null): string {
  if (mins === null) return "—";
  if (mins <= 0) return "At limit";
  if (mins < 60) return `~${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `~${h}h ${m}m` : `~${h}h`;
}

function limitValueColor(pct: number): string {
  if (isQuotaNearlyUsed(pct)) return "var(--status-warn-ink)";
  return "var(--text-primary)";
}

function statusText(status: AccountView["status"]): string {
  switch (status) {
    case "connected":
      return "Connected";
    case "near_limit":
      return "Near limit";
    case "rate_limited":
      return "Rate limited";
    case "expired":
      return "Expired";
    case "signed_out":
      return "Signed out";
    case "api_key_mode":
      return "API key";
    default:
      return "Unchecked";
  }
}

function harnessLabel(harness: string): string {
  if (harness === "claude") return "Claude";
  if (harness === "antigravity") return "Antigravity";
  if (harness === "codex") return "Codex";
  if (harness === "opencode") return "OpenCode";
  return harness;
}

function accountDisplayTitle(harness: string, label: string | undefined, isMulti: boolean): string {
  const base = harnessLabel(harness);
  const trimmed = label?.trim() ?? "";
  if (!trimmed || (!isMulti && (trimmed.toLowerCase() === "default" || trimmed.toLowerCase() === base.toLowerCase()))) {
    return base;
  }
  return `${base} · ${trimmed}`;
}

function QuotaWindow({
  label,
  pct,
  resetsAt,
  windowHours,
}: {
  label: string;
  pct: number;
  resetsAt?: string;
  windowHours: number;
}) {
  const clamped = Math.min(100, Math.max(0, Math.round(pct)));
  const warn = isQuotaNearlyUsed(clamped);
  const elapsedPct = computeQuotaElapsedPct(resetsAt, windowHours);
  const resetShort = formatResetShort(resetsAt);
  const titleParts = [`${label}: ${clamped}% used`];
  if (resetShort) titleParts.push(`resets in ${resetShort}`);
  if (elapsedPct !== null) titleParts.push(`${elapsedPct}% of window elapsed`);

  return (
    <div title={titleParts.join(" · ")}>
      <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)] mb-1.5">
        <span>{label}</span>
        <span className="tc-num">
          <b className="font-semibold text-[var(--text-primary)]">{clamped}%</b>
          {resetShort ? ` · resets in ${resetShort}` : " used"}
        </span>
      </div>
      <div
        className="tc-usage-meter"
        data-warn={warn ? "true" : undefined}
        role="progressbar"
        aria-label={label}
        aria-valuenow={clamped}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        {clamped > 0 && (
          <i className="tc-usage-meter-fill" style={{ width: `${clamped}%` }} />
        )}
        {elapsedPct !== null && (
          <u
            className="tc-usage-meter-pace"
            style={{ left: `calc(${elapsedPct}% - 1px)` }}
            aria-hidden="true"
          />
        )}
      </div>
    </div>
  );
}

/** Which device a sign-in is on. */
function OnDevices({ names, prefix = "" }: { names: string[]; prefix?: string }) {
  const text = `${prefix}${names.join(", ")}`;
  return (
    <div className="mt-1 flex items-center gap-1 text-[11px] text-[var(--text-muted)]" title={text}>
      <Laptop size={11} className="shrink-0" aria-hidden />
      <span className="truncate">{text}</span>
    </div>
  );
}

/** Sign-ins on the person's other devices. They're managed there, so there's nothing to press here. */
function RemoteSignInCards({ rows, remote }: { rows: ReturnType<typeof arrangeRemoteSignIns>["rows"]; remote: RemoteSignIns }) {
  return (
    <>
      {rows.map(({ key, account: a, hostNames, asOf }) => {
        const icon = agentIcon(a.harness);
        const who = [a.email, a.orgName && !(a.email && a.orgName.toLowerCase().includes(a.email.toLowerCase())) ? a.orgName : null]
          .filter(Boolean)
          .join(" · ");
        return (
          <div key={`remote:${key}`} className="min-w-0">
            <div className="flex items-center gap-2.5 mb-3.5">
              {icon && <img src={icon} alt="" className="h-5 w-5 shrink-0 object-contain" draggable={false} />}
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13.5px] font-semibold text-[var(--text-primary)] leading-tight">
                  {accountDisplayTitle(a.harness, a.label, false)}
                </div>
                <div className="truncate text-[12px] text-[var(--text-muted)] leading-snug">
                  {who || statusText(a.status)}
                  {a.status !== "connected" && who ? ` · ${statusText(a.status)}` : ""}
                </div>
              </div>
              {a.planTier && (
                <span className="ml-auto shrink-0 rounded-[6px] bg-[var(--fill-hover)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                  {a.planTier}
                </span>
              )}
            </div>
            {(a.fiveHour || a.sevenDay) && (
              <div className="grid gap-3">
                {a.fiveHour && (
                  <QuotaWindow
                    label="5-hour limit"
                    pct={Math.round(a.fiveHour.usedPct)}
                    resetsAt={a.fiveHour.resetsAt}
                    windowHours={5}
                  />
                )}
                {a.sevenDay && (
                  <QuotaWindow
                    label="7-day limit"
                    pct={Math.round(a.sevenDay.usedPct)}
                    resetsAt={a.sevenDay.resetsAt}
                    windowHours={168}
                  />
                )}
                {a.groups && a.groups.length > 1 && (
                  <div className="flex flex-wrap gap-1">
                    {a.groups.map((g) => (
                      <span
                        key={g.name}
                        className="rounded border border-[var(--divider)] bg-[var(--surface-inset)] px-1.5 py-0.5 text-[10px] tc-mono text-[var(--text-muted)]"
                      >
                        {g.name.replace(/\s+models?$/i, "")}: {[g.fiveHour, g.sevenDay].map((w) => (w ? `${Math.round(w.usedPct)}%` : "—")).join(" / ")}
                      </span>
                    ))}
                  </div>
                )}
                {asOf && <div className="text-[11px] text-[var(--text-muted)]">{asOf}</div>}
              </div>
            )}
            <OnDevices names={hostNames} />
          </div>
        );
      })}
      {remote.apiConnections.map((c) => (
        <div key={`remote-api:${c.hostId}:${c.id}`} className="min-w-0">
          <div className="flex items-center gap-2 mb-2">
            <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">{c.name}</span>
            <span className="ml-auto shrink-0 rounded-[6px] bg-[var(--fill-hover)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
              API{c.kind ? ` · ${c.kind}` : ""}
            </span>
          </div>
          {c.defaultModel && <div className="truncate text-[12px] text-[var(--text-muted)]">{c.defaultModel}</div>}
          <OnDevices names={[c.hostName]} />
        </div>
      ))}
    </>
  );
}

/**
 * Compact Connected Accounts Headroom Strip shown at the top of Usage -> Overview.
 * Surfaces all registered subscription sign-ins, read-only harnesses (OpenCode),
 * and API Model Connections with 1-click "Use next" switching when multiple accounts exist.
 */
export function AccountsHeadroomStrip({
  onManageSignIns,
  selectedAccountId,
  onSelectAccountFilter,
  remote = NO_REMOTE_SIGN_INS,
  onRefreshDevices,
}: {
  /** What the person's other devices have signed in. */
  remote?: RemoteSignIns;
  onRefreshDevices?: () => void;
  onManageSignIns: () => void;
  selectedAccountId: string | null;
  onSelectAccountFilter?: (accountId: string | null) => void;
}) {
  const accounts = useAccountsStore((s) => s.accounts);
  const readOnlySummaries = useAccountsStore((s) => s.readOnlySummaries);
  const refreshing = useAccountsStore((s) => s.refreshing);
  const refresh = useAccountsStore((s) => s.refresh);
  const setDefault = useAccountsStore((s) => s.setDefault);
  const fetchAntigravityQuota = useAntigravityQuotaStore((s) => s.fetch);
  const connections = useHarnessProfilesStore((s) => s.connections);
  const notify = useNotificationStore((s) => s.notify);

  const countByHarness = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of accounts) {
      map.set(a.harness, (map.get(a.harness) ?? 0) + 1);
    }
    return map;
  }, [accounts]);

  const { rows: remoteRows, alsoOn } = useMemo(
    () => arrangeRemoteSignIns(accounts, remote.accounts),
    [accounts, remote],
  );
  const signInCount = accounts.length + remoteRows.length;
  const apiCount = connections.length + remote.apiConnections.length;

  const handleUseNext = async (acct: AccountView) => {
    const res = await setDefault(acct.id, "Usage");
    if (res.ok) {
      notify(
        "info",
        acct.harness === "antigravity"
          ? `Active Antigravity sign-in switched to ${acct.label}.`
          : `New ${harnessLabel(acct.harness)} launches will use ${acct.label} (running chats stay unchanged).`,
      );
    } else if (res.error) {
      notify("warn", res.error);
    }
  };

  if (signInCount + apiCount + readOnlySummaries.length + remote.readOnlyHarnesses.length === 0) {
    return null;
  }

  const hasGridItems = signInCount + apiCount > 0;
  const hasCompactReadOnly = readOnlySummaries.length + remote.readOnlyHarnesses.length > 0;

  return (
    <section
      className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] px-5 py-4"
      data-usage-sign-ins=""
    >
      <div className="flex items-center gap-2.5 min-h-[24px] mb-3.5">
        <h2 className="text-[14px] font-semibold text-[var(--text-primary)] m-0">
          Connected sign-ins
        </h2>
        <span className="text-[12px] tc-num text-[var(--text-muted)]">
          {signInCount}
          {apiCount > 0 ? ` · ${apiCount} API` : ""}
        </span>
        <div className="flex-1" />
        <Button
          type="button"
          onClick={() => {
            void refresh({ forceQuota: true });
            void fetchAntigravityQuota();
            onRefreshDevices?.();
          }}
          disabled={refreshing}
          title="Refresh sign-in status and quotas"
        >
          <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} aria-hidden />
          <span>{refreshing ? "Refreshing…" : "Refresh"}</span>
        </Button>
      </div>

      {hasGridItems && (
        <div className="grid grid-cols-1 @[640px]:grid-cols-2 @[960px]:grid-cols-3 gap-x-8 gap-y-5">
          {accounts.map((acct) => {
            const isMulti = (countByHarness.get(acct.harness) ?? 0) > 1;
            const icon = agentIcon(acct.harness);
            const fivePct = acct.quota ? Math.round(acct.quota.fiveHour.utilization * 100) : null;
            const sevenPct = acct.quota ? Math.round(acct.quota.sevenDay.utilization * 100) : null;
            const isSelected = selectedAccountId === acct.id;
            const subtitleParts: string[] = [];
            if (acct.email) subtitleParts.push(acct.email);
            if (
              acct.orgName &&
              (!acct.email || !acct.orgName.toLowerCase().includes(acct.email.toLowerCase()))
            ) {
              subtitleParts.push(acct.orgName);
            }
            if (acct.status !== "connected" && acct.status !== "near_limit") {
              subtitleParts.push(statusText(acct.status));
            }
            const subtitle = subtitleParts.join(" · ") || statusText(acct.status);

            return (
              <div
                key={acct.id}
                className={`min-w-0 rounded-[10px] transition-colors ${
                  isSelected
                    ? "bg-[var(--fill-selected)] -m-2 p-2"
                    : ""
                }`}
              >
                <div className="flex items-center gap-2.5 mb-3.5">
                  {icon && (
                    <img
                      src={icon}
                      alt=""
                      className="h-5 w-5 shrink-0 object-contain"
                      draggable={false}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          onSelectAccountFilter?.(isSelected ? null : acct.id)
                        }
                        className="truncate text-left text-[13.5px] font-semibold text-[var(--text-primary)] leading-tight hover:underline cursor-pointer"
                        title={
                          onSelectAccountFilter
                            ? isSelected
                              ? "Clear filter"
                              : `Filter analytics to ${acct.label}`
                            : acct.label
                        }
                      >
                        {accountDisplayTitle(acct.harness, acct.label, isMulti)}
                      </button>
                      {acct.isDefault && isMulti && (
                        <span className="shrink-0 rounded-[6px] bg-[var(--fill-selected)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-primary)]">
                          Default
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[12px] text-[var(--text-muted)] leading-snug">
                      {subtitle}
                    </div>
                  </div>
                  <div className="ml-auto flex items-center gap-1.5 shrink-0">
                    {acct.planTier && (
                      <span className="rounded-[6px] bg-[var(--fill-hover)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                        {acct.planTier}
                      </span>
                    )}
                    {isMulti && !acct.isDefault && acct.status !== "signed_out" && (
                      <button
                        type="button"
                        onClick={() => void handleUseNext(acct)}
                        className="rounded-[6px] border border-[var(--divider-strong)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                        title="Set as default for new launches (running sessions stay bound)"
                      >
                        Use next
                      </button>
                    )}
                  </div>
                </div>

                {acct.status === "api_key_mode" ? (
                  <div className="text-[12px] text-[var(--text-muted)]">
                    Routed via API key — no subscription limits.
                  </div>
                ) : fivePct !== null && sevenPct !== null ? (
                  <div className="grid gap-3">
                    <QuotaWindow
                      label="5-hour limit"
                      pct={fivePct}
                      resetsAt={acct.quota?.fiveHour.resetsAt}
                      windowHours={5}
                    />
                    <QuotaWindow
                      label="7-day limit"
                      pct={sevenPct}
                      resetsAt={acct.quota?.sevenDay.resetsAt}
                      windowHours={168}
                    />
                    {acct.quota?.groups && acct.quota.groups.length > 1 && (
                      <div className="flex flex-wrap gap-1">
                        {acct.quota.groups.map((g) => (
                          <span
                            key={g.name}
                            className="rounded border border-[var(--divider)] bg-[var(--surface-inset)] px-1.5 py-0.5 text-[10px] tc-mono text-[var(--text-muted)]"
                            title={`${g.name}: 5h ${Math.round(g.fiveHour.utilization * 100)}% · 7d ${Math.round(g.sevenDay.utilization * 100)}%`}
                          >
                            {g.name.replace(/\s+models?$/i, "")}: {Math.round(g.fiveHour.utilization * 100)}% / {Math.round(g.sevenDay.utilization * 100)}%
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-[12px] text-[var(--text-muted)]">
                    {acct.activeSessions > 0
                      ? `${acct.activeSessions} active session${acct.activeSessions === 1 ? "" : "s"}`
                      : "Quota refreshes on next check"}
                  </div>
                )}

                {alsoOn[acct.id] && <OnDevices names={alsoOn[acct.id]} prefix="Also on " />}
              </div>
            );
          })}

          {connections.map((conn) => {
            const connKey = `connection:${conn.id}`;
            const isSelected = selectedAccountId === connKey;
            return (
              <div
                key={connKey}
                className={`min-w-0 rounded-[10px] transition-colors ${
                  isSelected ? "bg-[var(--fill-selected)] -m-2 p-2" : ""
                }`}
              >
                <div className="flex items-center gap-2 mb-2">
                  <button
                    type="button"
                    onClick={() => onSelectAccountFilter?.(isSelected ? null : connKey)}
                    className="truncate text-left text-[13.5px] font-semibold text-[var(--text-primary)] hover:underline cursor-pointer"
                  >
                    {conn.name}
                  </button>
                  <span className="ml-auto shrink-0 rounded-[6px] bg-[var(--fill-hover)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                    API · {conn.kind}
                  </span>
                </div>
                <div className="text-[12px] text-[var(--text-muted)] truncate">
                  {conn.hasSecret
                    ? `Key stored (${conn.secretHint ?? "keychain"})`
                    : "Local / keyless endpoint"}
                  {conn.defaultModel ? ` · ${conn.defaultModel}` : ""}
                </div>
                <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                  Tracked separately as real API spend.
                </div>
              </div>
            );
          })}

          <RemoteSignInCards rows={remoteRows} remote={remote} />
        </div>
      )}

      {/* OpenCode and read-only harnesses render as one compact line underneath, never a full card */}
      {hasCompactReadOnly && (
        <div
          className={`flex flex-col gap-2 ${hasGridItems ? "mt-4 pt-3.5 border-t border-[var(--divider)]" : ""}`}
          data-usage-readonly-rows=""
        >
          {readOnlySummaries.map((ro) => {
            const icon = agentIcon(ro.harness);
            return (
              <div
                key={`ro:${ro.harness}`}
                className="flex items-center gap-2.5 text-[12.5px] text-[var(--text-secondary)] min-h-[24px]"
                title={ro.detail}
              >
                {icon && (
                  <img
                    src={icon}
                    alt=""
                    className="h-4 w-4 shrink-0 object-contain"
                    draggable={false}
                  />
                )}
                <span className="truncate">
                  <b className="font-semibold text-[var(--text-primary)]">{ro.title}</b>
                  <span className="ml-2">
                    {ro.harness === "opencode"
                      ? "Counted from this Mac. It has no limits to show."
                      : ro.note || ro.detail}
                  </span>
                </span>
              </div>
            );
          })}
          {remote.readOnlyHarnesses.map((h) => {
            const icon = agentIcon(h.harness);
            return (
              <div
                key={`remote-ro:${h.hostId}:${h.harness}`}
                className="flex items-center gap-2.5 text-[12.5px] text-[var(--text-secondary)] min-h-[24px]"
                title={h.detail}
              >
                {icon && (
                  <img
                    src={icon}
                    alt=""
                    className="h-4 w-4 shrink-0 object-contain"
                    draggable={false}
                  />
                )}
                <span className="truncate">
                  <b className="font-semibold text-[var(--text-primary)]">{h.title}</b>
                  <span className="ml-2">
                    Counted from {h.hostName}. It has no limits to show.
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/**
 * Analytics tab: Time-to-Limit forecasts, Subscription API-equivalent vs Real API spend,
 * Account breakdown, Account x Project (with billing filter), Account x Model,
 * 429/throttle timeline, and opt-in (OFF by default) Subscription ROI comparison.
 */
export function AccountsAnalyticsView({
  startDate,
  endDate,
  selectedAccountId,
  onSelectAccountId,
  selectedProjectPath,
  onSelectProjectPath,
}: {
  startDate: string;
  endDate: string;
  selectedAccountId: string | null;
  onSelectAccountId: (id: string | null) => void;
  selectedProjectPath: string | null;
  onSelectProjectPath: (path: string | null) => void;
}) {
  const [analytics, setAnalytics] = useState<AccountAnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showRoi, setShowRoi] = useState(false);
  const [planPrices, setPlanPrices] = useState<Record<string, string>>({});
  const requestSeqRef = useRef(0);

  const loadAnalytics = useCallback(async () => {
    const api = window.feynest?.accounts;
    if (!api?.analytics) {
      setLoading(false);
      return;
    }
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await api.analytics({
        startDate,
        endDate,
        accountId: selectedAccountId,
        projectPath: selectedProjectPath,
      });
      if (seq !== requestSeqRef.current) return;
      setAnalytics(res);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load analytics.");
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [startDate, endDate, selectedAccountId, selectedProjectPath]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const projectOptions = useMemo(() => {
    if (!analytics) return [];
    const seen = new Map<string, string>();
    for (const cell of analytics.accountProjects) {
      if (!seen.has(cell.projectPath)) {
        seen.set(cell.projectPath, cell.projectName);
      }
    }
    return [...seen.entries()];
  }, [analytics]);

  if (loading && !analytics) {
    return (
      <div className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] px-4 py-10 text-center text-[12.5px] text-[var(--text-secondary)]">
        Analyzing multi-account usage…
      </div>
    );
  }

  if (!analytics) {
    return (
      <div className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] px-4 py-10 text-center text-[12.5px] text-[var(--text-secondary)]">
        {error ? `Analytics unavailable: ${error}` : "Analytics unavailable."}
      </div>
    );
  }

  const maxAccountCost = Math.max(0.01, ...analytics.accounts.map((a) => a.cost));

  return (
    <div className="flex flex-col gap-5">
      {/* Filters & KPI strip */}
      <section className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] px-4 py-4">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            Analytics
          </span>
          <span className="text-[12px] tc-mono tc-num text-[var(--text-metadata)]">
            {analytics.startDate}
            {analytics.endDate !== analytics.startDate ? ` – ${analytics.endDate}` : ""}
          </span>
          <div className="flex-1" />
          {selectedAccountId && (
            <button
              type="button"
              onClick={() => onSelectAccountId(null)}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] px-2.5 py-0.5 text-[11px] text-[var(--text-primary)] cursor-pointer"
            >
              <span>Account filtered</span>
              <X size={11} />
            </button>
          )}
          <Dropdown value={selectedProjectPath ?? ""} onChange={(value) => onSelectProjectPath(value || null)} label="Filter by project"
            options={[{ value: "", label: "All projects" }, ...projectOptions.map(([p, name]) => ({ value: p, label: name }))]} />
        </div>

        <div className="grid grid-cols-2 @[640px]:grid-cols-3 @[960px]:grid-cols-6 gap-4">
          <div>
            <div className="tc-caption tc-mono tc-color-secondary">
              API-equivalent
            </div>
            <div className="mt-1 tc-stat-xl">
              {fmtCost(analytics.subscriptionApiEquivalentUsd)}
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
              Subscription plans
              {(analytics.unattributedApiEquivalentUsd ?? 0) > 0
                ? ` · +${fmtCost(analytics.unattributedApiEquivalentUsd ?? 0)} unattributed`
                : ""}
            </div>
          </div>
          <div>
            <div className="tc-caption tc-mono tc-color-secondary">
              API spend
            </div>
            <div className="mt-1 tc-stat-xl">
              {fmtCost(analytics.apiRealSpendUsd)}
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
              Direct API / proxy
            </div>
          </div>
          <div>
            <div className="tc-caption tc-mono tc-color-secondary">
              Active agent time
            </div>
            <div className="mt-1 tc-stat-xl">
              {formatAgentDuration(analytics.activeAgentMs ?? 0)}
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
              Work bursts (idle excluded)
            </div>
          </div>
          <div>
            <div className="tc-caption tc-mono tc-color-secondary">
              Peak parallel
            </div>
            <div className="mt-1 tc-stat-xl">
              {(analytics.peakParallelAgents ?? 0) > 0
                ? `${analytics.peakParallelAgents}×`
                : "—"}
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
              Agents running at once
            </div>
          </div>
          <div>
            <div className="tc-caption tc-mono tc-color-secondary">Sessions</div>
            <div className="mt-1 tc-stat-xl">{analytics.totalSessions}</div>
            <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
              {analytics.accounts.length} active source{analytics.accounts.length === 1 ? "" : "s"}
            </div>
          </div>
          <div>
            <div className="tc-caption tc-mono tc-color-secondary">Total tokens</div>
            <div className="mt-1 tc-stat-xl">{fmtTokens(analytics.totalTokens)}</div>
            <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
              {analytics.totalCalls.toLocaleString()} calls
            </div>
          </div>
        </div>
      </section>

      {/* Time-to-Limit Forecasts */}
      {analytics.forecasts.length > 0 && (
        <section className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[var(--divider)] text-[13px] font-semibold text-[var(--text-primary)]">
            Time-to-limit forecast
            <span className="ml-2 text-[12px] font-normal text-[var(--text-metadata)]">
              5h rolling pace
            </span>
          </div>
          <div className="grid grid-cols-1 @[640px]:grid-cols-2 @[960px]:grid-cols-3 gap-3 p-4">
            {analytics.forecasts.map((f: TimeToLimitForecast) => (
              <div
                key={f.accountId}
                className="rounded-[10px] border border-[var(--divider)] bg-[var(--bg)] px-3 py-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[var(--text-primary)] truncate">
                    {harnessLabel(f.harness)} · {f.label}
                  </span>
                  <span
                    className="tc-mono text-[11px] font-semibold"
                    style={{ color: limitValueColor(f.usedPercent) }}
                  >
                    {f.usedPercent}% used
                  </span>
                </div>
                <div className="mt-1.5 text-[11px] text-[var(--text-secondary)]">
                  {f.willExhaustBeforeReset ? (
                    <span className="inline-flex items-center gap-1 text-[var(--status-warn-ink)] font-medium">
                      <AlertTriangle size={12} />
                      <span>
                        Limit in {formatMinutes(f.estimatedMinutesToLimit)} (resets in{" "}
                        {formatMinutes(f.resetsInMinutes)})
                      </span>
                    </span>
                  ) : f.burnPctPerHour !== null ? (
                    <span>
                      Safe at current pace ({f.burnPctPerHour}%/hr · resets in{" "}
                      {formatMinutes(f.resetsInMinutes)})
                    </span>
                  ) : (
                    <span className="text-[var(--text-muted)]">
                      {f.remainingPercent}% headroom remaining
                      {f.resetsInMinutes ? ` · resets in ${formatMinutes(f.resetsInMinutes)}` : ""}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Breakdown by Sign-in / Connection */}
      <section className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--divider)]">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            Usage by sign-in &amp; connection
          </span>
          <Checkbox checked={showRoi} onChange={setShowRoi} label="Compare against my plan cost (optional)" />
        </div>

        {analytics.accounts.length === 0 ? (
          <div className="px-4 py-6 text-center tc-caption tc-color-secondary">
            No usage recorded in this date range.
          </div>
        ) : (
          <div className="divide-y divide-[var(--divider)]">
            {analytics.accounts.map((a) => {
              const barPct = Math.max(2, Math.round((a.cost / maxAccountCost) * 100));
              const customPrice = Number(planPrices[a.accountId]);
              const hasPrice = Number.isFinite(customPrice) && customPrice > 0;
              return (
                <div key={a.accountId} className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onSelectAccountId(selectedAccountId === a.accountId ? null : a.accountId)
                      }
                      className="text-[12.5px] font-semibold text-[var(--text-primary)] hover:underline cursor-pointer"
                    >
                      {a.label === "Default" &&
                      (a.harness === "claude" || a.harness === "codex" || a.harness === "antigravity")
                        ? `${harnessLabel(a.harness)} · ${a.label}`
                        : a.label}
                    </button>
                    <span className="rounded border border-[var(--divider)] bg-[var(--bg)] px-1.5 py-0.5 text-[10px] tc-mono text-[var(--text-secondary)]">
                      {a.harness}
                    </span>
                    <span className="text-[10.5px] text-[var(--text-muted)]">
                      {a.kind === "api_connection"
                        ? "Real API spend"
                        : a.kind === "subscription"
                          ? "API-equivalent value"
                          : "Unattributed"}
                    </span>
                    <div className="flex-1" />
                    <span className="tc-mono text-[11.5px] text-[var(--text-secondary)]">
                      {a.sessions} sess · {a.calls.toLocaleString()} calls · {fmtTokens(a.totalTokens)}t
                    </span>
                    <span className="tc-mono text-[12.5px] font-semibold text-[var(--text-primary)]">
                      {fmtCost(a.cost)}
                    </span>
                  </div>
                  <div className="mt-2 tc-usage-bar">
                    <i
                      className={`tc-usage-bar-seg ${
                        a.kind === "api_connection"
                          ? "tc-usage-ink-lines"
                          : "tc-usage-ink-solid"
                      }`}
                      style={{ width: `${barPct}%`, minWidth: "2px" }}
                    />
                  </div>
                  {showRoi && a.kind === "subscription" && (
                    <div className="mt-2 flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                      <span>Your plan price ($/mo):</span>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        placeholder="e.g. 20"
                        value={planPrices[a.accountId] ?? ""}
                        onChange={(e) =>
                          setPlanPrices((prev) => ({ ...prev, [a.accountId]: e.target.value }))
                        }
                        className="w-20 rounded border border-[var(--divider)] bg-[var(--bg)] px-2 py-0.5 text-[11px] tc-mono text-[var(--text-primary)]"
                      />
                      {hasPrice && (
                        <span className="tc-mono text-[var(--text-primary)]">
                          {(a.cost / customPrice).toFixed(1)}× API-equivalent value in range
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Account x Project & Account x Model side by side */}
      <div className="grid grid-cols-1 @[900px]:grid-cols-2 gap-4">
        <section className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[var(--divider)] text-[13px] font-semibold text-[var(--text-primary)]">
            Account × Project
          </div>
          {analytics.accountProjects.length === 0 ? (
            <div className="px-4 py-6 text-center tc-caption tc-color-secondary">No project data.</div>
          ) : (
            <div className="divide-y divide-[var(--divider)] max-h-[320px] overflow-y-auto">
              {analytics.accountProjects.slice(0, 25).map((cell) => (
                <div
                  key={`${cell.accountId}:${cell.projectPath}`}
                  className="flex items-center gap-2 px-4 py-2 text-[11.5px]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[var(--text-primary)]">
                      {cell.projectName}
                    </div>
                    <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                      {cell.accountLabel} · {cell.calls} calls
                    </div>
                  </div>
                  <div className="text-right tc-mono">
                    <div className="font-semibold text-[var(--text-primary)]">
                      {fmtCost(cell.cost)}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">
                      {fmtTokens(cell.totalTokens)}t
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[var(--divider)] text-[13px] font-semibold text-[var(--text-primary)]">
            Account × Model
          </div>
          {analytics.accountModels.length === 0 ? (
            <div className="px-4 py-6 text-center tc-caption tc-color-secondary">No model data.</div>
          ) : (
            <div className="divide-y divide-[var(--divider)] max-h-[320px] overflow-y-auto">
              {analytics.accountModels.slice(0, 25).map((cell) => (
                <div
                  key={`${cell.accountId}:${cell.model}`}
                  className="flex items-center gap-2 px-4 py-2 text-[11.5px]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[var(--text-primary)] tc-mono">
                      {cell.model}
                    </div>
                    <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                      {cell.accountLabel} · {cell.calls} calls
                    </div>
                  </div>
                  <div className="text-right tc-mono">
                    <div className="font-semibold text-[var(--text-primary)]">
                      {fmtCost(cell.cost)}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">
                      {fmtTokens(cell.totalTokens)}t
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* 429 / Throttle Timeline */}
      <section className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--divider)] text-[13px] font-semibold text-[var(--text-primary)]">
          429 &amp; Quota Threshold Timeline
        </div>
        {analytics.throttleEvents.length === 0 ? (
          <div className="px-4 py-5 text-[11.5px] text-[var(--text-muted)] flex items-center gap-2">
            <ShieldCheck size={13} />
            <span>No rate-limit or quota threshold hits logged yet.</span>
          </div>
        ) : (
          <div className="divide-y divide-[var(--divider)] max-h-[240px] overflow-y-auto">
            {analytics.throttleEvents.slice(0, 30).map((ev, i) => (
              <div key={`${ev.ts}:${i}`} className="flex items-start gap-3 px-4 py-2 text-[11.5px]">
                <span className="shrink-0 tc-mono text-[10.5px] text-[var(--text-muted)]">
                  {new Date(ev.ts).toLocaleString()}
                </span>
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 text-[10px] tc-mono font-medium"
                  style={{
                    color:
                      ev.type === "quota.rate_limited" || ev.type === "auth.expired"
                        ? "var(--status-err-ink)"
                        : "var(--status-warn-ink)",
                    background:
                      ev.type === "quota.rate_limited" || ev.type === "auth.expired"
                        ? "color-mix(in srgb, var(--status-err-ink) 12%, transparent)"
                        : "color-mix(in srgb, var(--status-warn-ink) 12%, transparent)",
                  }}
                >
                  {ev.type}
                </span>
                <span className="font-medium text-[var(--text-primary)]">{ev.accountLabel}</span>
                <span className="min-w-0 flex-1 text-[var(--text-secondary)]">{ev.detail}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/**
 * History tab: structured account audit log from rotated `${FEYNEST_DIR}/account-events.jsonl`.
 */
export function AccountsHistoryView({
  selectedAccountId,
}: {
  selectedAccountId: string | null;
}) {
  const [events, setEvents] = useState<AccountEventRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const loadEvents = useCallback(async () => {
    const api = window.feynest?.accounts;
    if (!api?.listEvents) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await api.listEvents({
        limit: 200,
        accountId:
          selectedAccountId && !selectedAccountId.startsWith("connection:")
            ? selectedAccountId
            : null,
      });
      setEvents(res);
    } finally {
      setLoading(false);
    }
  }, [selectedAccountId]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  return (
    <section className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--divider)]">
        <span className="text-[13px] font-semibold text-[var(--text-primary)]">
          Account &amp; Quota Activity Log
        </span>
        <button
          type="button"
          onClick={() => void loadEvents()}
          className="inline-flex items-center gap-1.5 rounded-[8px] px-2 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          <span>Refresh</span>
        </button>
      </div>

      {loading && events.length === 0 ? (
        <div className="px-4 py-8 text-center tc-caption tc-color-secondary">Loading history…</div>
      ) : events.length === 0 ? (
        <div className="px-4 py-8 text-center tc-caption tc-color-secondary">
          No account switches, sign-ins, or rate-limit events recorded yet.
        </div>
      ) : (
        <div className="divide-y divide-[var(--divider)] max-h-[540px] overflow-y-auto">
          {events.map((ev, idx) => (
            <div key={`${ev.ts}:${idx}`} className="flex flex-wrap items-baseline gap-2.5 px-4 py-2.5 text-[11.5px]">
              <span className="shrink-0 tc-mono text-[10.5px] text-[var(--text-muted)]">
                {new Date(ev.ts).toLocaleString()}
              </span>
              <span className="shrink-0 rounded border border-[var(--divider)] bg-[var(--bg)] px-1.5 py-0.5 text-[10px] tc-mono text-[var(--text-secondary)]">
                {ev.type}
              </span>
              <span className="font-semibold text-[var(--text-primary)]">
                {ev.accountLabel}
              </span>
              <span className="min-w-0 flex-1 text-[var(--text-secondary)]">
                {ev.detail}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * Redacted-by-default Markdown / CSV / JSON report exporter modal.
 */
export type ExportModalFormat = AccountReportFormat | "week-card";

export function ExportUsageReportModal({
  startDate,
  endDate,
  accountId,
  projectPath,
  initialFormat = "markdown",
  onClose,
}: {
  startDate: string;
  endDate: string;
  accountId: string | null;
  projectPath: string | null;
  initialFormat?: ExportModalFormat;
  onClose: () => void;
}) {
  const [format, setFormat] = useState<ExportModalFormat>(initialFormat);
  const [redact, setRedact] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notify = useNotificationStore((s) => s.notify);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const runExport = async (mode: "download" | "copy") => {
    if (format === "week-card") return;
    const api = window.feynest?.accounts;
    if (!api?.exportReport) {
      setError("Export API unavailable.");
      return;
    }
    setExporting(true);
    setError(null);
    try {
      const res = await api.exportReport({
        format,
        startDate,
        endDate,
        accountId,
        projectPath,
        redact,
      });
      if (!res.ok) {
        setError(res.error ?? "Failed generating report.");
        return;
      }
      if (mode === "copy") {
        await navigator.clipboard.writeText(res.content);
        setCopied(true);
        notify("info", `Copied ${format.toUpperCase()} report to clipboard.`);
        setTimeout(() => setCopied(false), 2000);
      } else {
        const blob = new Blob([res.content], { type: res.mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        notify("info", `Exported ${res.filename}`);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--scrim)",  }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Export usage report"
        className={`tc-pane w-full rounded-xl border border-[var(--divider)] bg-[var(--surface-card)] p-5 shadow-xl transition-[max-width] duration-150 ${
          format === "week-card" ? "max-w-[580px]" : "max-w-[460px]"
        }`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
            {format === "week-card" ? "Share your week" : "Export Usage Report"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>

        <div className="mb-4">
          <div className="text-[11px] font-medium text-[var(--text-secondary)] mb-1.5">
            Format
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(
              [
                ["week-card", "Week Card", "Shareable PNG"],
                ["markdown", "Markdown", "Readable summary"],
                ["csv", "CSV", "Billing & sheets"],
                ["json", "JSON", "Structured data"],
              ] as const
            ).map(([id, label, desc]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setFormat(id);
                  setError(null);
                }}
                className={`rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer ${
                  format === id
                    ? "border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_10%,var(--bg))]"
                    : "border-[var(--divider)] bg-[var(--bg)] hover:border-[var(--divider-strong)]"
                }`}
              >
                <div className="text-[12px] font-semibold text-[var(--text-primary)]">{label}</div>
                <div className="text-[10px] text-[var(--text-muted)]">{desc}</div>
              </button>
            ))}
          </div>
        </div>

        {format === "week-card" ? (
          <WeekShareCardPanel onDone={onClose} />
        ) : (
          <>
            <p className="text-[11.5px] text-[var(--text-secondary)] mb-3">
              Range: <span className="tc-mono text-[var(--text-primary)]">{startDate}</span>
              {endDate !== startDate ? (
                <>
                  {" "}to <span className="tc-mono text-[var(--text-primary)]">{endDate}</span>
                </>
              ) : null}
              {accountId ? " · Filtered to 1 account" : ""}
              {projectPath ? " · Filtered to 1 project" : ""}
            </p>

            <Checkbox className="mb-4" checked={redact} onChange={setRedact}
              label={<span className="inline-flex items-center gap-1.5"><ShieldCheck size={13} />Redact emails, org names &amp; local paths</span>}
              description="Recommended ON when sharing with teammates or clients." />

            {error && (
              <div className="mb-3 rounded border border-[var(--status-err-ink)] bg-[color-mix(in_srgb,var(--status-err-ink)_10%,transparent)] px-3 py-2 text-[11px] text-[var(--status-err-ink)]">
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={exporting}
                onClick={() => void runExport("copy")}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--divider)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--divider-strong)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                <span>{copied ? "Copied" : "Copy"}</span>
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void runExport("download")}
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Download size={13} />
                <span>{exporting ? "Exporting…" : "Download"}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
    , document.body
  );
}
