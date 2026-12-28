import { Button } from "./ui/parts";
import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { useUsageStore } from "../stores/usageStore";
import { hostStatesKey, useRemoteStore } from "../remote/remoteStore";
import { Segmented } from "./ui/parts";
import { useAuthStore } from "../stores/authStore";
import { useQuotaStore } from "../stores/quotaStore";
import { useCodexQuotaStore } from "../stores/codexQuotaStore";
import { useAntigravityQuotaStore } from "../stores/antigravityQuotaStore";
import { useT } from "../i18n/useT";
import { DateNavigator } from "./usage/DateNavigator";
import { SparklineChart } from "./usage/SparklineChart";
import { WorkdeskActivityCard } from "./usage/WorkdeskActivityCard";
import { InsightsButton } from "./usage/InsightsButton";
import { LoginButton } from "./LoginButton";
import { DeviceBreakdown } from "./usage/DeviceBreakdown";
import { DeviceScopeFilter } from "./usage/DeviceScopeFilter";
import { RelayDeviceBreakdown } from "./usage/RelayDeviceBreakdown";
import {
  extractRelayHeatmap,
  mergedUsageToDaySummary,
  mergedUsageToRangeSummary,
  awaitingRelayUsage,
  shouldUseRelayMultiDevice,
} from "./usage/multi-device-utils";
import { useSettingsModalStore } from "../stores/settingsModalStore";
import { useAccountsStore } from "../stores/accountsStore";
import { MonthlyTrendChart } from "./usage/MonthlyTrendChart";
import { UsageRangeTrendChart } from "./usage/UsageRangeTrendChart";
import {
  AccountsAnalyticsView,
  AccountsHeadroomStrip,
  AccountsHistoryView,
  ExportUsageReportModal,
  type ExportModalFormat,
} from "./usage/AccountsUsagePanels";
import {
  CacheRateSection,
  ProjectsContent,
  ModelsContent,
  SessionsContent,
  deriveActiveUsage,
  fmtCost,
  fmtTokens,
  totalSummaryTokens,
} from "./UsagePanel";
import type { UsageRangeSummary } from "../types";
import type { HeatmapEntry } from "../stores/usageStore";

/*
 * Usage, full-screen.
 *
 * Reads as a canvas pane — pinned between the left/right side
 * panels, not an overlay with a backdrop — so the rest of the app
 * stays in place while you glance at spend.
 *
 * Layout is container-query driven: the outer shell declares
 * `container-type: inline-size` (via `@container`) and every grid
 * below uses `@[NNNpx]:` variants so the layout reacts to the
 * *available gap*, not the browser viewport. That matters here
 * because either side panel can be collapsed or dragged, and the
 * viewport-based md:/lg: breakpoints we used to have would fire on
 * a 1920px monitor even when the gap between panels was 640px.
 *
 * Breakpoints, chosen by eyeballing minimum legible widths:
 *   < 640  → compact fallback (single-column essentials only —
 *            replaces the previous `return null` which left users
 *            wondering why ⌘⇧U did nothing).
 *   ≥ 520  → 2-col stat strip.
 *   ≥ 760  → 2-col chart row (hourly + 30-day).
 *   ≥ 900  → side-by-side project/model ranked lists.
 *   ≥ 1100 → primary column + secondary rail for diagnostics.
 *
 * Reading order: totals first, then time-zoom charts, then the
 * project/model composition. Quota stays in the control/status row;
 * cache rate, heatmap, and devices stay secondary. Diagnostic cards
 * do not fall back into the main flow on medium widths.
 */

const USAGE_COMPACT_MAX = 640;
const ROW2_CHART_HEIGHT = 64;
type UsagePeriodMode = "day" | "thisMonth" | "lastMonth";
type UsageSectionTab = "overview" | "analytics" | "history";

function dateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function monthRange(mode: Exclude<UsagePeriodMode, "day">): {
  startDate: string;
  endDate: string;
} {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  if (mode === "thisMonth") {
    return {
      startDate: dateKey(new Date(year, month, 1)),
      endDate: dateKey(now),
    };
  }
  return {
    startDate: dateKey(new Date(year, month - 1, 1)),
    endDate: dateKey(new Date(year, month, 0)),
  };
}

function totalRangeTokens(summary: UsageRangeSummary): number {
  return (
    summary.totalInput +
    summary.totalOutput +
    summary.totalCacheRead +
    summary.totalCacheCreate5m +
    summary.totalCacheCreate1h
  );
}

function enumerateDateKeys(startDate: string, endDate: string): string[] {
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  const dates: string[] = [];
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return dates;
  }
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    dates.push(dateKey(d));
  }
  return dates;
}

function withHeatmapDays(
  summary: UsageRangeSummary,
  heatmap: Record<string, HeatmapEntry> | null,
): UsageRangeSummary {
  if (!heatmap) return summary;
  return {
    ...summary,
    days: enumerateDateKeys(summary.startDate, summary.endDate).map((date) => {
      const entry = heatmap[date];
      return {
        date,
        input: 0,
        output: entry?.tokens ?? 0,
        cacheRead: 0,
        cacheCreate5m: 0,
        cacheCreate1h: 0,
        cost: entry?.cost ?? 0,
        calls: 0,
      };
    }),
  };
}

function chooseRangeSummary({
  local,
  cloud,
  cloudHeatmap,
  range,
}: {
  local: UsageRangeSummary | null;
  cloud: UsageRangeSummary | null;
  cloudHeatmap: Record<string, HeatmapEntry> | null;
  range: { startDate: string; endDate: string } | null;
}): UsageRangeSummary | null {
  const matchingLocal =
    range &&
    local?.startDate === range.startDate &&
    local.endDate === range.endDate
      ? local
      : null;
  const matchingCloud =
    range &&
    cloud?.startDate === range.startDate &&
    cloud.endDate === range.endDate
      ? withHeatmapDays(cloud, cloudHeatmap)
      : null;
  if (matchingCloud && matchingLocal) {
    return matchingCloud.totalCost >= matchingLocal.totalCost
      ? matchingCloud
      : matchingLocal;
  }
  return matchingCloud ?? matchingLocal;
}

function SectionCard({
  title,
  children,
  className = "",
}: {
  title?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] overflow-hidden ${className}`}
    >
      {title && (
        <div className="px-4 py-2.5 border-b border-[var(--divider)] text-[13px] font-semibold text-[var(--text-primary)]">
          {title}
        </div>
      )}
      <div>{children}</div>
    </div>
  );
}

function MetricPill({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: string;
  tone?: "default" | "accent";
}) {
  return (
    <div className="min-w-0">
      <div className="tc-caption tc-mono tc-color-secondary font-medium truncate">
        {label}
      </div>
      <div
        className="mt-1 text-[13px] font-semibold tc-mono tc-num truncate"
        style={{
          color:
            tone === "accent" ? "var(--usage-primary)" : "var(--text-primary)",
        }}
      >
        {value}
      </div>
    </div>
  );
}

function OverviewCard({
  label,
  costLabel,
  cost,
  tokenLabel,
  tokens,
  sessions,
  children,
}: {
  label: string;
  costLabel: string;
  cost: string;
  tokenLabel: string;
  tokens: string;
  sessions: string;
  children?: React.ReactNode;
}) {
  return (
    <section className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] px-4 py-4">
      <div className="text-[13px] font-semibold text-[var(--text-primary)]">{label}</div>
      <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-3">
        <div>
          <div className="text-[11px] text-[var(--text-secondary)] font-medium">
            {costLabel}
          </div>
          <div className="mt-1 tc-stat-xl">{cost}</div>
        </div>
        <div>
          <div className="text-[11px] text-[var(--text-secondary)] font-medium">
            {tokenLabel}
          </div>
          <div className="mt-1 tc-stat-xl">{tokens}</div>
        </div>
        <div className="pb-1 text-[12px] tc-mono tc-num text-[var(--text-secondary)] font-medium">
          {sessions}
        </div>
      </div>
      {children && (
        <div className="mt-4 grid gap-x-5 gap-y-2 grid-cols-2 @[760px]:grid-cols-4 border-t border-[var(--divider)] pt-3">
          {children}
        </div>
      )}
    </section>
  );
}

function UsageRangeDashboard({
  summary,
  periodLabel,
  t,
  animate,
}: {
  summary: UsageRangeSummary;
  periodLabel: string;
  t: ReturnType<typeof useT>;
  animate: boolean;
}): React.ReactElement {
  const totalTokens = totalRangeTokens(summary);
  const activeDays = summary.days.filter((day) => day.cost > 0).length;
  const dailyAvgCost =
    activeDays > 0 ? summary.totalCost / activeDays : 0;
  const dailyAvgTokens = activeDays > 0 ? totalTokens / activeDays : 0;
  const cacheCreate =
    summary.totalCacheCreate5m + summary.totalCacheCreate1h;
  const hasUsage = totalTokens > 0 || summary.totalCost > 0;

  return (
    <div className="flex flex-col gap-5">
      <OverviewCard
        label={`${periodLabel} · ${summary.startDate} - ${summary.endDate}`}
        costLabel="API-equivalent"
        cost={fmtCost(summary.totalCost)}
        tokenLabel={t.usage_tokens}
        tokens={fmtTokens(totalTokens)}
        sessions={`${summary.sessions} ${t.usage_sessions}`}
      >
        <MetricPill
          label={t.usage_stat_daily_avg}
          value={`${fmtCost(dailyAvgCost)} / ${fmtTokens(dailyAvgTokens)}t`}
        />
        <MetricPill
          label={t.usage_stat_active_days}
          value={String(activeDays)}
        />
        <MetricPill
          label={t.usage_cache_read}
          value={fmtTokens(summary.totalCacheRead)}
        />
        <MetricPill
          label={t.usage_cache_create}
          value={fmtTokens(cacheCreate)}
        />
      </OverviewCard>

      {!hasUsage ? (
        <div className="rounded-lg border border-[var(--divider)] bg-[var(--surface-card)] px-4 py-8 text-center tc-caption tc-color-secondary font-medium">
          {t.usage_no_data}
        </div>
      ) : (
        <div className="grid gap-x-4 gap-y-5 grid-cols-1 @[760px]:grid-cols-2 @[1100px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_300px]">
          <SectionCard title={`${periodLabel} · ${t.usage_month_trend}`}>
            <div className="px-4 py-3">
              <UsageRangeTrendChart
                days={summary.days}
                metric="cost"
                animate={animate}
              />
            </div>
          </SectionCard>
          <SectionCard title={`${periodLabel} · ${t.usage_tokens}`}>
            <div className="px-4 py-3">
              <UsageRangeTrendChart
                days={summary.days}
                metric="tokens"
                animate={animate}
              />
            </div>
          </SectionCard>
          <SectionCard
            title={t.usage_cache_rate}
            className="hidden @[1100px]:block @[1100px]:col-start-3 @[1100px]:row-start-1"
          >
            <div className="px-4 py-3">
              <CacheRateSection
                t={t}
                summary={summary}
                animate={animate}
                bare
              />
            </div>
          </SectionCard>
          {summary.projects.length > 0 && (
            <SectionCard title={t.usage_projects}>
              <div className="px-4 py-3">
                <ProjectsContent
                  t={t}
                  projects={summary.projects}
                  totalCost={summary.totalCost}
                  animate={animate}
                />
              </div>
            </SectionCard>
          )}
          {summary.models.length > 0 && (
            <SectionCard title={t.usage_models}>
              <div className="px-4 py-3">
                <ModelsContent
                  t={t}
                  models={summary.models}
                  animate={animate}
                />
              </div>
            </SectionCard>
          )}
        </div>
      )}
    </div>
  );
}

export function UsageView() {
  const t = useT();

  const {
    summary,
    loading,
    date,
    cachedDates,
    fetch: fetchUsage,
    rangeSummary,
    rangeLoading,
    fetchRange,
    heatmapData,
    fetchHeatmap,
    cloudSummary,
    cloudRangeSummary,
    cloudHeatmapData,
    fetchCloud,
    fetchCloudRange,
    fetchCloudHeatmap,
    relayDevices,
    selectedHostIds,
    multiDeviceDay,
    multiDeviceRange,
    remoteSignIns,
    multiDeviceDayLoading,
    multiDeviceRangeLoading,
    fetchRelayDevices,
    fetchMultiDeviceDay,
    fetchMultiDeviceRange,
    setSelectedHostIds,
    toggleHostSelection,
    selectAllHosts,
    selectOnlyLocalHost,
  } = useUsageStore();
  const { user, deviceId } = useAuthStore();
  const quotaFetch = useQuotaStore((s) => s.fetch);
  const quotaOnCostChanged = useQuotaStore((s) => s.onCostChanged);
  const codexQuotaFetch = useCodexQuotaStore((s) => s.fetch);
  const antigravityQuotaFetch = useAntigravityQuotaStore((s) => s.fetch);

  const isLoggedIn = user !== null;
  const [periodMode, setPeriodMode] = useState<UsagePeriodMode>("day");
  const [activeTab, setActiveTab] = useState<UsageSectionTab>("overview");
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [selectedProjectPath, setSelectedProjectPath] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportInitialFormat, setExportInitialFormat] =
    useState<ExportModalFormat>("markdown");
  const refreshAccounts = useAccountsStore((s) => s.refresh);

  const [animKey, setAnimKey] = useState(0);
  const prevDateRef = useRef(date);
  const rootRef = useRef<HTMLDivElement>(null);
  const [isCompact, setIsCompact] = useState(false);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = (w: number) => setIsCompact(w > 0 && w < USAGE_COMPACT_MAX);
    update(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      update(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (prevDateRef.current !== date) {
      prevDateRef.current = date;
      setAnimKey((k) => k + 1);
    }
  }, [date]);

  const activeRange = useMemo(
    () => (periodMode === "day" ? null : monthRange(periodMode)),
    [periodMode],
  );

  // A Mac that wakes, sleeps or is disconnected is asked about at once.
  const hostStates = useRemoteStore(hostStatesKey);

  useEffect(() => {
    if (!activeRange) return;
    void fetchMultiDeviceRange(activeRange.startDate, activeRange.endDate);
    const interval = setInterval(
      () => void fetchMultiDeviceRange(activeRange.startDate, activeRange.endDate),
      5 * 60_000,
    );
    return () => clearInterval(interval);
  }, [activeRange, selectedHostIds, hostStates, fetchMultiDeviceRange]);

  useEffect(() => {
    if (!activeRange) return;
    void fetchRange(activeRange.startDate, activeRange.endDate);
    if (isLoggedIn) {
      void fetchCloudRange(activeRange.startDate, activeRange.endDate);
      void fetchCloudHeatmap();
    }
  }, [
    activeRange,
    isLoggedIn,
    fetchRange,
    fetchCloudRange,
    fetchCloudHeatmap,
  ]);

  useEffect(() => {
    void fetchMultiDeviceDay(date);
    // Other devices keep working while this is open.
    const interval = setInterval(() => void fetchMultiDeviceDay(date), 5 * 60_000);
    return () => clearInterval(interval);
  }, [date, selectedHostIds, hostStates, fetchMultiDeviceDay]);

  useEffect(() => {
    void fetchRelayDevices();
  }, [fetchRelayDevices]);

  useEffect(() => {
    void useAuthStore.getState().init();
  }, []);

  const lastFetchRef = useRef(0);
  useEffect(() => {
    if (summary && Date.now() - lastFetchRef.current < 30_000) return;
    lastFetchRef.current = Date.now();
    void fetchUsage();
    void quotaFetch();
    void codexQuotaFetch();
    void antigravityQuotaFetch();
    void refreshAccounts({ forceQuota: false });
    if (isLoggedIn) void fetchCloud();
    void fetchHeatmap();
    if (isLoggedIn) void fetchCloudHeatmap();
    const interval = setInterval(() => {
      lastFetchRef.current = Date.now();
      void fetchUsage();
      void codexQuotaFetch();
      void antigravityQuotaFetch();
      if (isLoggedIn) {
        void fetchCloud();
        void fetchCloudHeatmap();
      }
    }, 5 * 60_000);
    return () => clearInterval(interval);
  }, [
    isLoggedIn,
    fetchUsage,
    fetchHeatmap,
    quotaFetch,
    codexQuotaFetch,
    antigravityQuotaFetch,
    fetchCloud,
    fetchCloudHeatmap,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (summary) quotaOnCostChanged(summary.totalCost);
  }, [summary?.totalCost, quotaOnCostChanged]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleDateChange = useCallback(
    (dateStr: string) => {
      fetchUsage(dateStr);
      if (isLoggedIn) fetchCloud(dateStr);
    },
    [fetchUsage, fetchCloud, isLoggedIn],
  );

  const handleFocusHost = useCallback(
    (hostId: string) => {
      if (selectedHostIds.length === 1 && selectedHostIds[0] === hostId) {
        selectAllHosts();
      } else {
        setSelectedHostIds([hostId]);
      }
    },
    [selectedHostIds, selectAllHosts, setSelectedHostIds],
  );

  const { activeSummary: baseSummary, activeHeatmap: baseHeatmap } = deriveActiveUsage({
    isLoggedIn,
    summary,
    cloudSummary,
    heatmapData,
    cloudHeatmapData,
  });

  const useRelayDay = shouldUseRelayMultiDevice(multiDeviceDay, selectedHostIds);
  const awaitingRelayDay = awaitingRelayUsage(multiDeviceDay, multiDeviceDayLoading, relayDevices.length, selectedHostIds);
  const activeSummary =
    useRelayDay && multiDeviceDay
      ? mergedUsageToDaySummary(multiDeviceDay, date, baseSummary)
      : awaitingRelayDay
        ? null
        : baseSummary;
  const activeHeatmap =
    useRelayDay
      ? (extractRelayHeatmap(multiDeviceDay, baseHeatmap) ?? (selectedHostIds.length > 0 ? null : baseHeatmap))
      : awaitingRelayDay
        ? null
        : baseHeatmap;

  const monthStats = useMemo(() => {
    if (!activeHeatmap) {
      return {
        mtd: 0,
        mtdTokens: 0,
        daysWithData: 0,
      };
    }
    const monthPrefix = date.slice(0, 7);
    let mtd = 0;
    let mtdTokens = 0;
    let daysWithData = 0;
    for (const [d, entry] of Object.entries(activeHeatmap)) {
      if (!d.startsWith(monthPrefix)) continue;
      if (entry.cost > 0) {
        mtd += entry.cost;
        mtdTokens += entry.tokens;
        daysWithData += 1;
      }
    }
    return { mtd, mtdTokens, daysWithData };
  }, [activeHeatmap, date]);

  // Labels — resolved once up top so both variants below read the
  // same text without peppering `as unknown as string` fallbacks.
  const labelToday = (t.usage_stat_today as unknown as string) ?? "Today";
  const labelMtd = (t.usage_stat_mtd as unknown as string) ?? "Month to date";
  const labelActiveDays =
    (t.usage_stat_active_days as unknown as string) ?? "active days";
  const labelMonthTrend =
    (t.usage_month_trend as unknown as string) ?? "Last 30 days";
  const labelPeriodDay =
    (t.usage_period_day as unknown as string) ?? t.usage_today;
  const labelPeriodThisMonth =
    (t.usage_period_this_month as unknown as string) ?? t.usage_monthly;
  const labelPeriodLastMonth =
    (t.usage_period_last_month as unknown as string) ?? "Last month";
  const activeTotalTokens = activeSummary
    ? totalSummaryTokens(activeSummary)
    : 0;
  const baseRangeSummary = chooseRangeSummary({
    local: rangeSummary,
    cloud: isLoggedIn ? cloudRangeSummary : null,
    cloudHeatmap: isLoggedIn ? cloudHeatmapData : null,
    range: activeRange,
  });
  const useRelayRange =
    Boolean(activeRange) &&
    shouldUseRelayMultiDevice(multiDeviceRange, selectedHostIds);
  const awaitingRelayRange = awaitingRelayUsage(multiDeviceRange, multiDeviceRangeLoading, relayDevices.length, selectedHostIds);
  const activeRangeSummary =
    useRelayRange && activeRange && multiDeviceRange
      ? mergedUsageToRangeSummary(
          multiDeviceRange,
          activeRange.startDate,
          activeRange.endDate,
          baseRangeSummary,
        )
      : awaitingRelayRange
        ? null
        : baseRangeSummary;
  const activeMergedForDevices =
    periodMode === "day" ? multiDeviceDay : multiDeviceRange;
  const periodLabel =
    periodMode === "day"
      ? labelPeriodDay
      : periodMode === "thisMonth"
        ? labelPeriodThisMonth
        : labelPeriodLastMonth;

  const effectiveDateRange = activeRange ?? { startDate: date, endDate: date };

  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col">
      {/* Unified 48px Secondary Toolbar Strip — aligned with Tasks & Memory */}
      <div className="flex min-h-[48px] shrink-0 flex-wrap items-center gap-2 border-b border-[var(--divider)] px-4 py-2">
        <Segmented
          label="Usage views"
          value={activeTab}
          options={[
            { value: "overview", label: "Overview" },
            { value: "analytics", label: "Analytics" },
            { value: "history", label: "History" },
          ]}
          onChange={(v) => setActiveTab(v)}
        />
        {activeTab !== "history" && (
          <>
            <Segmented
              label="Time period"
              value={periodMode}
              options={[
                { value: "day", label: labelPeriodDay },
                { value: "thisMonth", label: labelPeriodThisMonth },
                { value: "lastMonth", label: labelPeriodLastMonth },
              ]}
              onChange={(v) => setPeriodMode(v)}
            />
            <div className="min-w-0">
              {periodMode === "day" ? (
                <DateNavigator
                  date={date}
                  cachedDates={cachedDates}
                  onDateChange={handleDateChange}
                  bare
                />
              ) : activeRange ? (
                <div className="text-[12px] tc-mono tc-num text-[var(--text-secondary)] font-medium truncate">
                  {activeRange.startDate} – {activeRange.endDate}
                </div>
              ) : null}
            </div>
            <DeviceScopeFilter
              devices={relayDevices}
              selectedHostIds={selectedHostIds}
              merged={activeMergedForDevices}
              onToggleHost={toggleHostSelection}
              onSelectAll={selectAllHosts}
              onSelectOnlyLocal={selectOnlyLocalHost}
            />
          </>
        )}
        <span className="flex-1" />
        <LoginButton />
        {activeTab !== "history" && <InsightsButton toolbar />}
        <Button
          type="button"
          onClick={() => {
            setExportInitialFormat("markdown");
            setExportOpen(true);
          }}
          className=""
        >
          Export
        </Button>
        <Button
          type="button"
          onClick={() => {
            useSettingsModalStore.getState().openSettings("agent");
          }}
          className=""
          data-strong="true"
        >
          Manage sign-ins
        </Button>
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-y-auto @container">
        <div
          className={`relative w-full mx-auto ${
            isCompact
              ? "px-4 py-4 pb-24 max-w-[520px]"
              : "px-5 @[900px]:px-6 py-5 pb-24 max-w-[1160px]"
          }`}
        >
          {/* Connected sign-ins & headroom strip (Overview & Analytics) */}
          {activeTab !== "history" && (
            <div className="mb-5">
              <AccountsHeadroomStrip
                remote={remoteSignIns}
                onRefreshDevices={() => {
                  if (relayDevices.length < 2) return;
                  if (activeRange) void fetchMultiDeviceRange(activeRange.startDate, activeRange.endDate, true);
                  else void fetchMultiDeviceDay(date, true);
                }}
                onManageSignIns={() => {
                  useSettingsModalStore.getState().openSettings("agent");
                }}
                selectedAccountId={selectedAccountId}
                onSelectAccountFilter={(acctId) => {
                  setSelectedAccountId(acctId);
                  if (acctId && activeTab === "overview") {
                    setActiveTab("analytics");
                  }
                }}
              />
            </div>
          )}

          {/* Full-year Workdesk Activity & Streak calendar (Overview) */}
          {activeTab === "overview" && (
            <div className="mb-5">
              <WorkdeskActivityCard
                selectedDate={periodMode === "day" ? date : undefined}
                onSelectDate={(dateStr) => {
                  setPeriodMode("day");
                  handleDateChange(dateStr);
                }}
                onShareWeek={() => {
                  setExportInitialFormat("week-card");
                  setExportOpen(true);
                }}
              />
            </div>
          )}

        {activeTab === "history" ? (
          <AccountsHistoryView selectedAccountId={selectedAccountId} />
        ) : activeTab === "analytics" ? (
          <AccountsAnalyticsView
            startDate={effectiveDateRange.startDate}
            endDate={effectiveDateRange.endDate}
            selectedAccountId={selectedAccountId}
            onSelectAccountId={setSelectedAccountId}
            selectedProjectPath={selectedProjectPath}
            onSelectProjectPath={setSelectedProjectPath}
          />
        ) : periodMode !== "day" ? (
          (rangeLoading || (awaitingRelayRange && multiDeviceRangeLoading)) && !activeRangeSummary ? (
            <div
              className="px-4 py-8 text-center tc-caption tc-color-secondary font-medium"
              role="status"
              aria-live="polite"
            >
              {t.loading}
            </div>
          ) : activeRangeSummary ? (
            <div className="flex flex-col gap-5">
              <UsageRangeDashboard
                key={`${periodMode}:${activeRangeSummary.startDate}:${activeRangeSummary.endDate}`}
                summary={activeRangeSummary}
                periodLabel={periodLabel}
                t={t}
                animate={true}
              />
              {multiDeviceRange && multiDeviceRange.devices.length > 0 && (
                <SectionCard title={t.auth_devices}>
                  <div className="px-4 py-3">
                    <RelayDeviceBreakdown
                      devices={multiDeviceRange.devices}
                      selectedHostIds={selectedHostIds}
                      onFocusHost={handleFocusHost}
                    />
                  </div>
                </SectionCard>
              )}
            </div>
          ) : (
            <div className="px-4 py-8 text-center tc-caption tc-color-secondary font-medium">
              {t.usage_no_data}
            </div>
          )
        ) : (loading || (awaitingRelayDay && multiDeviceDayLoading)) && !activeSummary ? (
          <div
            className="px-4 py-8 text-center tc-caption tc-color-secondary font-medium"
            role="status"
            aria-live="polite"
          >
            {t.loading}
          </div>
        ) : activeSummary ? (
          isCompact ? (
            /*
              Compact fallback. Rendered when the canvas gap is too
              narrow for the full dashboard to read well. Keeps the
              same data model but cuts the grid rows to a single
              column of essentials: hero total and today's hourly
              spark.
            */
            <div key={animKey} className="flex flex-col gap-5">
              <div className="rounded-lg border border-[var(--divider)] bg-[var(--surface-card)] px-4 py-4">
                <div className="tc-eyebrow tc-mono tc-color-secondary">{labelToday}</div>
                <div className="mt-2 tc-stat-xl">
                  {fmtCost(activeSummary.totalCost)}
                </div>
                <div className="mt-2 tc-caption tc-mono tc-num tc-color-secondary font-medium flex items-center gap-2">
                  <span>
                    {fmtTokens(activeTotalTokens)} {t.usage_tokens}
                  </span>
                  <span className="text-[var(--text-muted)]">·</span>
                  <span>
                    {activeSummary.sessions} {t.usage_sessions}
                  </span>
                  {monthStats.mtd > 0 && (
                    <>
                      <span className="text-[var(--text-muted)]">·</span>
                      <span>
                        {fmtCost(monthStats.mtd)} {labelMtd.toLowerCase()}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <SectionCard title={t.usage_timeline}>
                <div className="px-4 py-3">
                  <SparklineChart
                    buckets={activeSummary.buckets}
                    animate={true}
                    date={activeSummary.date}
                    heightPx={56}
                  />
                </div>
              </SectionCard>
            </div>
          ) : (
            <div key={animKey} className="flex flex-col gap-5">
              <OverviewCard
                label={labelToday}
                costLabel="API-equivalent"
                cost={fmtCost(activeSummary.totalCost)}
                tokenLabel={t.usage_tokens}
                tokens={fmtTokens(activeTotalTokens)}
                sessions={`${activeSummary.sessions} ${t.usage_sessions}`}
              >
                <MetricPill
                  label={t.usage_input}
                  value={fmtTokens(activeSummary.totalInput)}
                />
                <MetricPill
                  label={t.usage_output}
                  value={fmtTokens(activeSummary.totalOutput)}
                />
                <MetricPill
                  label={labelMtd}
                  value={`${fmtCost(monthStats.mtd)} · ${fmtTokens(monthStats.mtdTokens)}t`}
                  tone="accent"
                />
                <MetricPill
                  label={labelActiveDays}
                  value={String(monthStats.daysWithData)}
                />
              </OverviewCard>

              <div className="grid gap-x-4 gap-y-5 grid-cols-1 @[760px]:grid-cols-2 @[1100px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_300px]">
                <SectionCard title={t.usage_timeline}>
                  <div className="px-4 py-3">
                    <SparklineChart
                      buckets={activeSummary.buckets}
                      animate={true}
                      date={activeSummary.date}
                      heightPx={ROW2_CHART_HEIGHT}
                    />
                  </div>
                </SectionCard>
                <SectionCard title={labelMonthTrend}>
                  <div className="px-4 py-3">
                    <MonthlyTrendChart
                      heatmap={activeHeatmap}
                      focusDate={date}
                      days={30}
                      animate={true}
                      heightPx={ROW2_CHART_HEIGHT}
                    />
                  </div>
                </SectionCard>
                {summary && (
                  <SectionCard
                    title={t.usage_cache_rate}
                    className="hidden @[1100px]:block @[1100px]:col-start-3 @[1100px]:row-start-1"
                  >
                    <div className="px-4 py-3">
                      <CacheRateSection
                        t={t}
                        summary={summary}
                        animate={true}
                        bare
                      />
                    </div>
                  </SectionCard>
                )}
                {activeSummary.projects.length > 0 && (
                  <SectionCard title={t.usage_projects}>
                    <div className="px-4 py-3">
                      <ProjectsContent
                        t={t}
                        projects={activeSummary.projects}
                        totalCost={activeSummary.totalCost}
                        animate={true}
                      />
                    </div>
                  </SectionCard>
                )}
                {(summary?.sessionUsage?.length ?? 0) > 0 && (
                  <SectionCard title={t.usage_session_list}>
                    <div className="px-4 py-3">
                      <SessionsContent t={t} sessions={summary!.sessionUsage} animate={true} />
                    </div>
                  </SectionCard>
                )}
                {activeSummary.models.length > 0 && (
                  <SectionCard title={t.usage_models}>
                    <div className="px-4 py-3">
                      <ModelsContent
                        t={t}
                        models={activeSummary.models}
                        animate={true}
                      />
                    </div>
                  </SectionCard>
                )}
              </div>

              {multiDeviceDay && (useRelayDay || !isLoggedIn || !cloudSummary?.devices.length) ? (
                <SectionCard title={t.auth_devices}>
                  <div className="px-4 py-3">
                    <RelayDeviceBreakdown
                      devices={multiDeviceDay.devices}
                      selectedHostIds={selectedHostIds}
                      onFocusHost={handleFocusHost}
                    />
                  </div>
                </SectionCard>
              ) : isLoggedIn &&
                cloudSummary &&
                cloudSummary.devices.length > 0 ? (
                  <SectionCard title={t.auth_devices}>
                    <div className="px-4 py-3">
                      <DeviceBreakdown
                        devices={cloudSummary.devices}
                        localDeviceId={deviceId}
                      />
                    </div>
                  </SectionCard>
                ) : null}
              {isLoggedIn && !cloudSummary && (
                <div className="tc-caption tc-color-secondary font-medium px-2">{t.auth_cloud_error}</div>
              )}
            </div>
          )
        ) : (
          <div className="px-4 py-8 text-center tc-caption tc-color-secondary font-medium">
            {t.usage_no_data}
          </div>
        )}
      </div>
      </div>
      {exportOpen && (
        <ExportUsageReportModal
          startDate={effectiveDateRange.startDate}
          endDate={effectiveDateRange.endDate}
          accountId={selectedAccountId}
          projectPath={selectedProjectPath}
          initialFormat={exportInitialFormat}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>
  );
}
