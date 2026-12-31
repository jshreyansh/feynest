import {
  useEffect,
  useCallback,
  useRef,
  useState,
  useLayoutEffect,
} from "react";
import { createPortal } from "react-dom";
import { useUsageStore } from "../stores/usageStore";
import { hostStatesKey, useRemoteStore } from "../remote/remoteStore";
import { useCanvasStore } from "../stores/canvasStore";
import { useAuthStore } from "../stores/authStore";
import { useT } from "../i18n/useT";
import { DateNavigator } from "./usage/DateNavigator";
import { SparklineChart } from "./usage/SparklineChart";
import { TokenHeatmap } from "./usage/TokenHeatmap";
import { InsightsButton } from "./usage/InsightsButton";
import { LoginButton } from "./LoginButton";
import { DeviceBreakdown } from "./usage/DeviceBreakdown";
import { DeviceScopeFilter } from "./usage/DeviceScopeFilter";
import { RelayDeviceBreakdown } from "./usage/RelayDeviceBreakdown";
import {
  extractRelayHeatmap,
  mergedUsageToDaySummary,
  awaitingRelayUsage,
  shouldUseRelayMultiDevice,
} from "./usage/multi-device-utils";
import { QuotaSection } from "./usage/QuotaSection";
import { mergeUsageHeatmaps } from "./usage/heatmap-utils";
import { useQuotaStore } from "../stores/quotaStore";
import { useCodexQuotaStore } from "../stores/codexQuotaStore";
import { useAntigravityQuotaStore } from "../stores/antigravityQuotaStore";
import { agentIcon } from "../toolbar/agentIcons";
import { inferModelHarness } from "./usage/usage-ink-model";
import type {
  UsageSummary,
  UsageRangeSummary,
  CloudUsageSummary,
  ProjectUsage,
  ModelUsage,
  SessionUsage,
} from "../types";
import type { HeatmapEntry } from "../stores/usageStore";

export function fmtCost(c: number): string {
  return c >= 1 ? `$${c.toFixed(2)}` : `$${c.toFixed(3)}`;
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function totalUsageTokens(value: {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate5m: number;
  cacheCreate1h: number;
}): number {
  return (
    value.input +
    value.output +
    value.cacheRead +
    value.cacheCreate5m +
    value.cacheCreate1h
  );
}

export function totalSummaryTokens(summary: UsageSummary): number {
  return (
    summary.totalInput +
    summary.totalOutput +
    summary.totalCacheRead +
    summary.totalCacheCreate5m +
    summary.totalCacheCreate1h
  );
}

export function pct(value: number, total: number): string {
  if (total === 0) return "0%";
  return `${Math.round((value / total) * 100)}%`;
}

function useAnimatedNumber(target: number, duration = 400): number {
  const [display, setDisplay] = useState(target);
  const rafRef = useRef(0);
  const prevRef = useRef(target);

  useEffect(() => {
    const from = prevRef.current;
    const to = target;
    prevRef.current = to;

    if (from === to) return;

    const start = performance.now();
    cancelAnimationFrame(rafRef.current);

    const tick = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / duration);
      const t = 1 - Math.pow(1 - progress, 3);
      setDisplay(from + (to - from) * t);
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [target, duration]);

  return display;
}

function Bar({
  value,
  max,
  color = "var(--usage-primary)",
  animate,
  delay = 0,
  width = "88px",
}: {
  value: number;
  max: number;
  color?: string;
  animate?: boolean;
  delay?: number;
  width?: string;
}) {
  const w = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div
      className="h-1.5 rounded-full bg-[var(--border)] shrink-0 overflow-hidden"
      style={{ width }}
    >
      <div
        className="h-full rounded-full"
        style={{
          width: `${w}%`,
          backgroundColor: color,
          transition: "width 0.5s cubic-bezier(0.4, 0, 0.2, 1)",
          animation: animate
            ? `usage-bar-fill 0.5s ease-out ${delay}ms both`
            : undefined,
        }}
      />
    </div>
  );
}

const RANKED_ROW_COLUMNS = "minmax(0,1fr) 112px 72px";

function HoverDetail({
  children,
  tooltip,
}: {
  children: React.ReactNode;
  tooltip: React.ReactNode;
}) {
  const [show, setShow] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    flipUp: boolean;
  } | null>(null);

  useEffect(() => {
    if (!show || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const flipUp = spaceBelow < 60;
    setPos({
      top: flipUp ? rect.top : rect.bottom + 2,
      left: rect.left + rect.width / 2,
      flipUp,
    });
  }, [show]);

  useLayoutEffect(() => {
    const el = tooltipRef.current;
    if (!el || !show) return;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    if (rect.right > window.innerWidth - margin) {
      el.style.left = `${parseFloat(el.style.left) - (rect.right - (window.innerWidth - margin))}px`;
    } else if (rect.left < margin) {
      el.style.left = `${parseFloat(el.style.left) + (margin - rect.left)}px`;
    }
  });

  return (
    <div
      ref={triggerRef}
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}
    >
      {children}
      {show &&
        pos &&
        createPortal(
          <div
            ref={tooltipRef}
            className="fixed z-[var(--z-tooltip)] pointer-events-none usage-tooltip-enter"
            style={{
              top: pos.flipUp ? undefined : pos.top,
              bottom: pos.flipUp ? window.innerHeight - pos.top + 2 : undefined,
              left: pos.left,
              transform: "translateX(-50%)",
            }}
          >
            <div className="rounded-md px-2.5 py-1.5 border border-[var(--border)] bg-[var(--surface)] shadow-lg">
              {tooltip}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

function CollapsibleSection({
  title,
  children,
  defaultOpen = false,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="px-3 py-2.5">
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 w-full cursor-pointer rounded hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--border-hover)] active:scale-[0.98]"
      >
        <svg
          width="8"
          height="8"
          viewBox="0 0 8 8"
          fill="none"
          className="text-[var(--text-muted)] shrink-0 transition-transform duration-quick"
          style={{ transform: open ? "rotate(90deg)" : "rotate(0deg)" }}
        >
          <path
            d="M2 1L6 4L2 7"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="tc-eyebrow tc-color-secondary">{title}</span>
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

export function SummarySection({
  t,
  summary,
  monthlyData,
}: {
  t: ReturnType<typeof useT>;
  summary: UsageSummary;
  monthlyData?: { cost: number; tokens: number; dailyAvg?: number };
}) {
  const animatedCost = useAnimatedNumber(summary.totalCost);
  const totalTokens = totalSummaryTokens(summary);
  const cacheCreate =
    summary.totalCacheCreate5m + summary.totalCacheCreate1h;

  return (
    <div className="px-3 pt-2.5 pb-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="tc-stat-lg">{fmtCost(animatedCost)}</span>
        <span className="tc-caption tc-mono tc-num tc-color-secondary font-medium">
          ≈ ¥{Math.round(summary.totalCost * 7.28)}
        </span>
      </div>
      <div className="flex items-center gap-2 mt-2 tc-caption tc-mono tc-num tc-color-secondary font-medium">
        <span>
          {fmtTokens(totalTokens)} {t.usage_tokens}
        </span>
        <span className="text-[var(--text-muted)]">·</span>
        <span>
          {summary.sessions} {t.usage_sessions}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1 mt-2 tc-caption tc-mono tc-num tc-color-secondary font-medium">
        <span>
          {t.usage_input} {fmtTokens(summary.totalInput)}
        </span>
        <span>
          {t.usage_output} {fmtTokens(summary.totalOutput)}
        </span>
        <span>
          {t.usage_cache_read} {fmtTokens(summary.totalCacheRead)}
        </span>
        <span>
          {t.usage_cache_create} {fmtTokens(cacheCreate)}
        </span>
      </div>
      {monthlyData && monthlyData.cost > 0 && (
        <div className="mt-2.5 pt-2.5 border-t border-[var(--border)] flex items-center justify-between">
          <span className="tc-eyebrow tc-color-secondary">{t.usage_monthly}</span>
          <div className="flex flex-wrap items-baseline justify-end gap-x-2 gap-y-1 tc-caption tc-mono tc-num">
            <span className="text-[var(--text-secondary)] font-medium">
              {fmtTokens(monthlyData.tokens)} {t.usage_tokens}
            </span>
            <span className="text-[var(--text-secondary)] font-medium">
              {fmtCost(monthlyData.cost)}
            </span>
            {monthlyData.dailyAvg !== undefined && monthlyData.dailyAvg > 0 && (
              <>
                <span className="text-[var(--text-muted)]">·</span>
                <span className="text-[var(--text-secondary)] font-medium">
                  ∅ {fmtCost(monthlyData.dailyAvg)}
                </span>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function TimelineSection({
  t,
  summary,
  animate,
}: {
  t: ReturnType<typeof useT>;
  summary: UsageSummary;
  animate: boolean;
}) {
  return (
    <div className="px-3 py-2.5">
      <span className="tc-eyebrow tc-color-secondary">{t.usage_timeline}</span>
      <div className="mt-2">
        <SparklineChart
          buckets={summary.buckets}
          animate={animate}
          date={summary.date}
        />
      </div>
    </div>
  );
}

export function CacheRateSection({
  t,
  summary,
  animate,
  bare = false,
}: {
  t: ReturnType<typeof useT>;
  summary: Pick<
    UsageSummary | UsageRangeSummary,
    | "models"
    | "totalInput"
    | "totalCacheRead"
    | "totalCacheCreate5m"
    | "totalCacheCreate1h"
  >;
  animate: boolean;
  /**
   * When true, skip the outer px-3/py-2.5 wrapper and the internal
   * title span. Used by the full-screen overlay where SectionCard
   * already owns both the title bar and the content padding.
   */
  bare?: boolean;
}) {
  const isKimiModel = (model: string) => model === "kimi";
  const isWuuModel = (model: string) => model === "wuu";
  // Antigravity's records name the model it ran under this prefix (electron/usage-collector.ts).
  const isAntigravityModel = (model: string) => model.startsWith("antigravity:") || model === "antigravity";
  const isClaudeModel = (model: string) => model === "claude" || model.startsWith("claude-");
  const isCodexModel = (model: string) =>
    model === "codex" ||
    model.includes("codex") ||
    (model.startsWith("gpt-") && !isClaudeModel(model));

  const clients: {
    label: string;
    input: number;
    cacheRead: number;
    cacheCreate: number;
  }[] = [];
  let claudeInput = 0,
    claudeCacheRead = 0,
    claudeCacheCreate = 0;
  let codexInput = 0,
    codexCacheRead = 0,
    codexCacheCreate = 0;
  let kimiInput = 0,
    kimiCacheRead = 0,
    kimiCacheCreate = 0;
  let wuuInput = 0,
    wuuCacheRead = 0,
    wuuCacheCreate = 0;
  let antigravityInput = 0,
    antigravityCacheRead = 0,
    antigravityCacheCreate = 0;

  for (const m of summary.models) {
    const cc = m.cacheCreate5m + m.cacheCreate1h;
    if (isAntigravityModel(m.model)) {
      antigravityInput += m.input;
      antigravityCacheRead += m.cacheRead;
      antigravityCacheCreate += cc;
    } else if (isCodexModel(m.model)) {
      codexInput += m.input;
      codexCacheRead += m.cacheRead;
      codexCacheCreate += cc;
    } else if (isKimiModel(m.model)) {
      kimiInput += m.input;
      kimiCacheRead += m.cacheRead;
      kimiCacheCreate += cc;
    } else if (isWuuModel(m.model)) {
      wuuInput += m.input;
      wuuCacheRead += m.cacheRead;
      wuuCacheCreate += cc;
    } else {
      claudeInput += m.input;
      claudeCacheRead += m.cacheRead;
      claudeCacheCreate += cc;
    }
  }

  if (claudeInput + claudeCacheRead + claudeCacheCreate > 0) {
    clients.push({
      label: "Claude",
      input: claudeInput,
      cacheRead: claudeCacheRead,
      cacheCreate: claudeCacheCreate,
    });
  }
  if (codexInput + codexCacheRead + codexCacheCreate > 0) {
    clients.push({
      label: "Codex",
      input: codexInput,
      cacheRead: codexCacheRead,
      cacheCreate: codexCacheCreate,
    });
  }
  if (kimiInput + kimiCacheRead + kimiCacheCreate > 0) {
    clients.push({
      label: "Kimi",
      input: kimiInput,
      cacheRead: kimiCacheRead,
      cacheCreate: kimiCacheCreate,
    });
  }
  if (wuuInput + wuuCacheRead + wuuCacheCreate > 0) {
    clients.push({
      label: "Wuu",
      input: wuuInput,
      cacheRead: wuuCacheRead,
      cacheCreate: wuuCacheCreate,
    });
  }
  if (antigravityInput + antigravityCacheRead + antigravityCacheCreate > 0) {
    clients.push({
      label: "Antigravity",
      input: antigravityInput,
      cacheRead: antigravityCacheRead,
      cacheCreate: antigravityCacheCreate,
    });
  }

  const overallInput = summary.totalInput;
  const overallCacheRead = summary.totalCacheRead;
  const overallCacheCreate =
    summary.totalCacheCreate5m + summary.totalCacheCreate1h;
  const overallTotal = overallInput + overallCacheRead + overallCacheCreate;
  if (overallTotal === 0) return null;

  const overallRate = overallCacheRead / overallTotal;

  const rows = [
    {
      label: t.usage_cache_rate_overall,
      harness: null as string | null,
      rate: overallRate,
      totalInput: overallTotal,
      cacheRead: overallCacheRead,
    },
    ...clients.map((c) => {
      const total = c.input + c.cacheRead + c.cacheCreate;
      return {
        label: c.label,
        harness: inferModelHarness(c.label),
        rate: total > 0 ? c.cacheRead / total : 0,
        totalInput: total,
        cacheRead: c.cacheRead,
      };
    }),
  ];

  const showRows = clients.length > 1 ? rows : [rows[0]];

  const body = (
    <div className="flex flex-col" data-usage-cache-rate="">
      {showRows.map((row) => {
        const cachePct = Math.min(100, Math.max(0, Math.round(row.rate * 100)));
        const newPct = Math.max(0, 100 - cachePct);
        const icon = row.harness ? agentIcon(row.harness) : undefined;
        return (
          <HoverDetail
            key={row.label}
            tooltip={
              <div className="text-[10px] text-[var(--text-secondary)] tc-mono tc-num">
                {t.usage_cache_read}: {fmtTokens(row.cacheRead)} /{" "}
                {t.usage_tokens}:{" "}
                {fmtTokens(row.totalInput)}
              </div>
            }
          >
            <div
              className="grid items-center gap-3 min-h-[27px] text-[12.5px] text-[var(--text-secondary)]"
              style={{ gridTemplateColumns: "104px 1fr 38px" }}
            >
              <span className="flex items-center gap-2 min-w-0 truncate">
                {icon && (
                  <img
                    src={icon}
                    alt=""
                    className="h-3.5 w-3.5 shrink-0 object-contain"
                    draggable={false}
                  />
                )}
                <span className="truncate">{row.label}</span>
              </span>
              <div className="tc-usage-bar" aria-hidden="true">
                {newPct > 0 && (
                  <i
                    className="tc-usage-bar-seg tc-usage-ink-solid"
                    style={{ width: `${newPct}%`, minWidth: "2px" }}
                  />
                )}
                {cachePct > 0 && (
                  <i
                    className="tc-usage-bar-seg tc-usage-ink-lines"
                    style={{ flex: 1, minWidth: "2px" }}
                  />
                )}
              </div>
              <span className="text-right text-[var(--text-primary)] tc-num">
                {cachePct}%
              </span>
            </div>
          </HoverDetail>
        );
      })}
      <div className="mt-3 flex flex-wrap items-center gap-4 text-[12px] text-[var(--text-muted)]">
        <span className="inline-flex items-center">
          <i className="inline-block h-[9px] w-[16px] rounded-[2px] mr-1.5 tc-usage-ink-solid" aria-hidden="true" />
          New
        </span>
        <span className="inline-flex items-center">
          <i className="inline-block h-[9px] w-[16px] rounded-[2px] mr-1.5 tc-usage-ink-lines" aria-hidden="true" />
          Read again from cache
        </span>
      </div>
    </div>
  );

  if (bare) return body;

  return (
    <div className="px-3 py-2.5">
      <span className="tc-eyebrow tc-color-secondary">{t.usage_cache_rate}</span>
      <div className="mt-2">{body}</div>
    </div>
  );
}

export function ProjectsContent({
  t,
  projects,
  totalCost,
  animate: _animate,
}: {
  t: ReturnType<typeof useT>;
  projects: ProjectUsage[];
  totalCost: number;
  animate: boolean;
}) {
  if (projects.length === 0) return null;
  const maxCost = Math.max(...projects.map((p) => p.cost), 0.001);

  return (
    <div className="flex flex-col" data-usage-projects="">
      {projects.slice(0, 6).map((p) => {
        const widthPct = Math.max(1, Math.min(100, (p.cost / maxCost) * 100));
        return (
          <HoverDetail
            key={p.path}
            tooltip={
              <div className="text-[10px] tc-mono tc-num">
                <span className="text-[var(--text-secondary)]">
                  {fmtCost(p.cost)}
                </span>
                <span className="text-[var(--text-muted)] mx-1">·</span>
                <span className="text-[var(--text-secondary)]">
                  {fmtTokens(totalUsageTokens(p))} {t.usage_tokens_label}
                </span>
                <span className="text-[var(--text-muted)] mx-1">·</span>
                <span className="text-[var(--text-secondary)]">
                  {p.calls} {t.usage_calls}
                </span>
                <span className="text-[var(--text-muted)] mx-1">·</span>
                <span className="text-[var(--text-secondary)]">
                  {pct(p.cost, totalCost)}
                </span>
              </div>
            }
          >
            <div
              className="grid w-full items-center gap-3 min-h-[27px] text-[12.5px] text-[var(--text-secondary)] group"
              style={{ gridTemplateColumns: "104px 1fr 48px" }}
            >
              <span className="truncate min-w-0 group-hover:text-[var(--text-primary)] transition-colors duration-quick">
                {p.name}
              </span>
              <div className="tc-usage-bar" aria-hidden="true">
                <i
                  className="tc-usage-bar-seg tc-usage-ink-solid"
                  style={{ width: `${widthPct}%`, minWidth: "2px" }}
                />
              </div>
              <span className="text-right text-[var(--text-primary)] tc-num">
                {pct(p.cost, totalCost)}
              </span>
            </div>
          </HoverDetail>
        );
      })}
    </div>
  );
}

/**
 * T-16: the day's heaviest sessions by input, with how much of it was read
 * from cache, so before and after compaction changes can be compared.
 */
export function SessionsContent({
  t,
  sessions,
  animate: _animate,
}: {
  t: ReturnType<typeof useT>;
  sessions: SessionUsage[];
  animate: boolean;
}) {
  if (sessions.length === 0) return null;
  const max = Math.max(...sessions.map((s) => s.input), 1);
  return (
    <div className="flex flex-col" data-usage-sessions="">
      {sessions.slice(0, 8).map((s) => {
        const project = s.projectPath
          ? s.projectPath.split(/[\\/]/).filter(Boolean).pop() ?? s.projectPath
          : t.usage_session_other;
        const harness = inferModelHarness(s.provider);
        const icon = harness ? agentIcon(harness) : undefined;
        const newTokens = Math.max(0, s.input - s.cached);
        const newWidthPct = (newTokens / max) * 100;
        const cachedWidthPct = (Math.min(s.input, s.cached) / max) * 100;
        const cachePctLabel = pct(s.cached, s.input);

        return (
          <HoverDetail
            key={`${s.provider}:${s.id}`}
            tooltip={
              <div className="text-[10px] tc-mono tc-num text-[var(--text-secondary)]">
                {t.usage_session_detail(s.provider, s.id.slice(0, 8), s.calls, fmtTokens(s.largestContext))}
              </div>
            }
          >
            <div
              className="grid w-full items-center gap-3 min-h-[27px] text-[12.5px] text-[var(--text-secondary)] group"
              style={{ gridTemplateColumns: "104px 1fr 92px" }}
            >
              <span className="flex items-center gap-2 min-w-0 group-hover:text-[var(--text-primary)] transition-colors duration-quick">
                {icon && (
                  <img
                    src={icon}
                    alt=""
                    className="h-3.5 w-3.5 shrink-0 object-contain"
                    draggable={false}
                  />
                )}
                <span className="truncate">{project}</span>
              </span>
              <div className="tc-usage-bar" aria-hidden="true">
                {newWidthPct > 0 && (
                  <i
                    className="tc-usage-bar-seg tc-usage-ink-solid"
                    style={{ width: `${newWidthPct}%`, minWidth: "2px" }}
                  />
                )}
                {cachedWidthPct > 0 && (
                  <i
                    className="tc-usage-bar-seg tc-usage-ink-lines"
                    style={{ width: `${cachedWidthPct}%`, minWidth: "2px" }}
                  />
                )}
              </div>
              <span className="text-right tc-num whitespace-nowrap text-[var(--text-primary)]">
                {fmtTokens(s.input)}{" "}
                <span className="text-[var(--text-muted)]">{cachePctLabel}</span>
              </span>
            </div>
          </HoverDetail>
        );
      })}
    </div>
  );
}

export function ModelsContent({
  t,
  models,
  animate: _animate,
}: {
  t: ReturnType<typeof useT>;
  models: ModelUsage[];
  animate: boolean;
}) {
  if (models.length === 0) return null;
  const maxCost = Math.max(...models.map((m) => m.cost), 0.001);

  return (
    <div className="flex flex-col" data-usage-models="">
      {models.map((m) => {
        const harness = inferModelHarness(m.model);
        const icon = harness ? agentIcon(harness) : undefined;
        const shortName = m.model
          .replace(/^claude-/, "")
          .replace(/^antigravity:/, "")
          .replace(/^opencode:/, "")
          .replace(/-/g, " ");
        const widthPct = Math.max(1, Math.min(100, (m.cost / maxCost) * 100));

        return (
          <HoverDetail
            key={m.model}
            tooltip={
              <div className="text-[10px] tc-mono tc-num">
                <div className="text-[var(--text-secondary)]">{m.model}</div>
                <div className="text-[var(--text-secondary)] mt-0.5">
                  {fmtCost(m.cost)}
                  <span className="text-[var(--text-muted)] mx-1">·</span>
                  {fmtTokens(totalUsageTokens(m))} {t.usage_tokens_label}
                  <span className="text-[var(--text-muted)] mx-1">·</span>
                  {m.calls} {t.usage_calls}
                </div>
              </div>
            }
          >
            <div
              className="grid w-full items-center gap-3 min-h-[27px] text-[12.5px] text-[var(--text-secondary)] group"
              style={{ gridTemplateColumns: "104px 1fr 60px" }}
            >
              <span className="flex items-center gap-2 min-w-0 group-hover:text-[var(--text-primary)] transition-colors duration-quick">
                {icon && (
                  <img
                    src={icon}
                    alt=""
                    className="h-3.5 w-3.5 shrink-0 object-contain"
                    draggable={false}
                  />
                )}
                <span className="truncate">{shortName}</span>
              </span>
              <div className="tc-usage-bar" aria-hidden="true">
                <i
                  className="tc-usage-bar-seg tc-usage-ink-solid"
                  style={{ width: `${widthPct}%`, minWidth: "2px" }}
                />
              </div>
              <span className="text-right text-[var(--text-primary)] tc-num">
                {fmtCost(m.cost)}
              </span>
            </div>
          </HoverDetail>
        );
      })}
    </div>
  );
}

/**
 * Merge local ingest + cloud-sync usage summaries into the best
 * "what happened today" view. Both the sidebar UsagePanel and the
 * full-screen UsageOverlay use this — pulling it out keeps the two
 * renderers in exact agreement about which number wins when the two
 * data sources disagree (the pricier of the two, to avoid
 * undercounting during cloud lag).
 */
export function deriveActiveUsage({
  isLoggedIn,
  summary,
  cloudSummary,
  heatmapData,
  cloudHeatmapData,
}: {
  isLoggedIn: boolean;
  summary: UsageSummary | null;
  cloudSummary: CloudUsageSummary | null;
  heatmapData: Record<string, HeatmapEntry> | null;
  cloudHeatmapData: Record<string, HeatmapEntry> | null;
}): {
  activeSummary: UsageSummary | null;
  activeHeatmap: Record<string, HeatmapEntry> | null;
} {
  let activeSummary: UsageSummary | null;
  if (isLoggedIn && cloudSummary && summary) {
    const localBucketMap = new Map(
      summary.buckets.map((b) => [b.hourStart, b]),
    );
    const mergedBuckets = cloudSummary.buckets.map((cb) => {
      const lb = localBucketMap.get(cb.hourStart);
      if (!lb || cb.cost >= lb.cost) return cb;
      return lb;
    });
    for (const lb of summary.buckets) {
      if (!mergedBuckets.some((b) => b.hourStart === lb.hourStart)) {
        mergedBuckets.push(lb);
      }
    }
    mergedBuckets.sort((a, b) => a.hourStart - b.hourStart);

    activeSummary = {
      ...cloudSummary,
      sessions: Math.max(cloudSummary.sessions, summary.sessions),
      totalInput: Math.max(cloudSummary.totalInput, summary.totalInput),
      totalOutput: Math.max(cloudSummary.totalOutput, summary.totalOutput),
      totalCacheRead: Math.max(
        cloudSummary.totalCacheRead,
        summary.totalCacheRead,
      ),
      totalCacheCreate5m: Math.max(
        cloudSummary.totalCacheCreate5m,
        summary.totalCacheCreate5m,
      ),
      totalCacheCreate1h: Math.max(
        cloudSummary.totalCacheCreate1h,
        summary.totalCacheCreate1h,
      ),
      totalCost: Math.max(cloudSummary.totalCost, summary.totalCost),
      buckets: mergedBuckets,
    };
  } else {
    activeSummary = isLoggedIn && cloudSummary ? cloudSummary : summary;
  }

  let activeHeatmap: Record<string, HeatmapEntry> | null;
  if (isLoggedIn && cloudHeatmapData && heatmapData) {
    activeHeatmap = mergeUsageHeatmaps(heatmapData, cloudHeatmapData);
  } else {
    activeHeatmap =
      isLoggedIn && cloudHeatmapData ? cloudHeatmapData : heatmapData;
  }

  return { activeSummary, activeHeatmap };
}

export function UsagePanel() {
  const {
    summary,
    loading,
    date,
    cachedDates,
    fetch: fetchUsage,
    heatmapData,
    fetchHeatmap,
    cloudSummary,
    cloudHeatmapData,
    fetchCloud,
    fetchCloudHeatmap,
    relayDevices,
    selectedHostIds,
    multiDeviceDay,
    multiDeviceDayLoading,
    fetchRelayDevices,
    fetchMultiDeviceDay,
    setSelectedHostIds,
    toggleHostSelection,
    selectAllHosts,
    selectOnlyLocalHost,
  } = useUsageStore();
  const { user, deviceId } = useAuthStore();
  const t = useT();
  const quotaFetch = useQuotaStore((s) => s.fetch);
  const quotaOnCostChanged = useQuotaStore((s) => s.onCostChanged);
  const codexQuotaFetch = useCodexQuotaStore((s) => s.fetch);
  const antigravityQuotaFetch = useAntigravityQuotaStore((s) => s.fetch);

  const isLoggedIn = user !== null;

  const [animKey, setAnimKey] = useState(0);
  const prevDateRef = useRef(date);

  useEffect(() => {
    if (prevDateRef.current !== date) {
      prevDateRef.current = date;
      setAnimKey((k) => k + 1);
    }
  }, [date]);

  useEffect(() => {
    useAuthStore.getState().init();
  }, []);

  const lastFetchRef = useRef(0);

  // Fetch on mount, skip if data was fetched within last 30s (tab switch debounce).
  useEffect(() => {
    if (summary && Date.now() - lastFetchRef.current < 30_000) return;
    lastFetchRef.current = Date.now();
    void fetchUsage();
    void quotaFetch();
    void codexQuotaFetch();
    void antigravityQuotaFetch();
    if (isLoggedIn) {
      void fetchCloud();
    }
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
    quotaFetch,
    codexQuotaFetch,
    antigravityQuotaFetch,
    fetchCloud,
    fetchCloudHeatmap,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (summary) {
      quotaOnCostChanged(summary.totalCost);
    }
  }, [summary?.totalCost, quotaOnCostChanged]);

  useEffect(() => {
    void fetchRelayDevices();
  }, [fetchRelayDevices]);

  // A Mac that wakes, sleeps or is disconnected is asked about at once.
  const hostStates = useRemoteStore(hostStatesKey);

  useEffect(() => {
    void fetchMultiDeviceDay(date);
    // Other devices keep working while this is open.
    const interval = setInterval(() => void fetchMultiDeviceDay(date), 5 * 60_000);
    return () => clearInterval(interval);
  }, [date, selectedHostIds, hostStates, fetchMultiDeviceDay]);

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

  let monthlyCost = 0;
  let monthlyTokens = 0;
  let daysWithData = 0;
  if (activeHeatmap) {
    const monthPrefix = date.slice(0, 7);
    for (const [d, entry] of Object.entries(activeHeatmap)) {
      if (!d.startsWith(monthPrefix)) continue;
      if (entry.cost > 0) {
        monthlyCost += entry.cost;
        monthlyTokens += entry.tokens;
        daysWithData += 1;
      }
    }
  }
  const monthlyData =
    monthlyCost > 0
      ? {
          cost: monthlyCost,
          tokens: monthlyTokens,
          dailyAvg: daysWithData > 0 ? monthlyCost / daysWithData : 0,
        }
      : undefined;

  return (
    <div className="flex flex-col h-full">
      <DateNavigator
        date={date}
        cachedDates={cachedDates}
        onDateChange={handleDateChange}
        onCollapse={() =>
          useCanvasStore.getState().setRightPanelCollapsed(true)
        }
      />

      <QuotaSection />
      <div className="mx-3 h-px bg-[var(--border)]" />

      <div className="px-3 py-1.5 shrink-0 border-b border-[var(--border)] flex flex-wrap items-center gap-2">
        <DeviceScopeFilter
          devices={relayDevices}
          selectedHostIds={selectedHostIds}
          merged={multiDeviceDay}
          onToggleHost={toggleHostSelection}
          onSelectAll={selectAllHosts}
          onSelectOnlyLocal={selectOnlyLocalHost}
          compact
        />
        <InsightsButton compact />
        <div className="ml-auto">
          <LoginButton />
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {(loading || (awaitingRelayDay && multiDeviceDayLoading)) && !activeSummary ? (
          <div
            className="px-3 py-4 tc-caption tc-color-secondary font-medium"
            role="status"
            aria-live="polite"
          >
            {t.loading}
          </div>
        ) : activeSummary ? (
          <div key={animKey} className="flex flex-col pb-3">
            <div
              className="usage-section-enter"
              style={{ animationDelay: "0ms" }}
            >
              <SummarySection
                t={t}
                summary={activeSummary}
                monthlyData={monthlyData}
              />
            </div>
            <div className="mx-3 h-px bg-[var(--border)]" />
            <div
              className="usage-section-enter"
              style={{ animationDelay: "40ms" }}
            >
              <TimelineSection t={t} summary={activeSummary} animate={true} />
            </div>
            <div className="mx-3 h-px bg-[var(--border)]" />
            <div
              className="usage-section-enter"
              style={{ animationDelay: "80ms" }}
            >
              {summary && (
                <CacheRateSection t={t} summary={summary} animate={true} />
              )}
            </div>
            {activeSummary.projects.length > 0 && (
              <>
                <div className="mx-3 h-px bg-[var(--border)]" />
                <div
                  className="usage-section-enter"
                  style={{ animationDelay: "120ms" }}
                >
                  <CollapsibleSection title={t.usage_projects}>
                    <ProjectsContent
                      t={t}
                      projects={activeSummary.projects}
                      totalCost={activeSummary.totalCost}
                      animate={true}
                    />
                  </CollapsibleSection>
                </div>
              </>
            )}
            {(summary?.sessionUsage?.length ?? 0) > 0 && (
              <>
                <div className="mx-3 h-px bg-[var(--border)]" />
                <div className="usage-section-enter" style={{ animationDelay: "140ms" }}>
                  <CollapsibleSection title={t.usage_session_list}>
                    <SessionsContent t={t} sessions={summary!.sessionUsage} animate={true} />
                  </CollapsibleSection>
                </div>
              </>
            )}
            {activeSummary.models.length > 0 && (
              <>
                <div className="mx-3 h-px bg-[var(--border)]" />
                <div
                  className="usage-section-enter"
                  style={{ animationDelay: "160ms" }}
                >
                  <CollapsibleSection title={t.usage_models}>
                    <ModelsContent
                      t={t}
                      models={activeSummary.models}
                      animate={true}
                    />
                  </CollapsibleSection>
                </div>
              </>
            )}
            {multiDeviceDay && (useRelayDay || !isLoggedIn || !cloudSummary?.devices.length) ? (
              <>
                <div className="mx-3 h-px bg-[var(--border)]" />
                <div
                  className="usage-section-enter"
                  style={{ animationDelay: "200ms" }}
                >
                  <CollapsibleSection title={t.auth_devices} defaultOpen={multiDeviceDay.devices.length > 1}>
                    <RelayDeviceBreakdown
                      devices={multiDeviceDay.devices}
                      selectedHostIds={selectedHostIds}
                      onFocusHost={handleFocusHost}
                      compact
                    />
                  </CollapsibleSection>
                </div>
              </>
            ) : isLoggedIn && cloudSummary && cloudSummary.devices.length > 0 ? (
              <>
                <div className="mx-3 h-px bg-[var(--border)]" />
                <div
                  className="usage-section-enter"
                  style={{ animationDelay: "200ms" }}
                >
                  <CollapsibleSection title={t.auth_devices}>
                    <DeviceBreakdown
                      devices={cloudSummary.devices}
                      localDeviceId={deviceId}
                    />
                  </CollapsibleSection>
                </div>
              </>
            ) : null}
            {isLoggedIn && !cloudSummary && (
              <>
                <div className="mx-3 h-px bg-[var(--border)]" />
                <div className="px-3 py-2 tc-caption tc-color-secondary font-medium">{t.auth_cloud_error}</div>
              </>
            )}
            <div className="mx-3 h-px bg-[var(--border)]" />
            <div
              className="usage-section-enter"
              style={{ animationDelay: "240ms" }}
            >
              <TokenHeatmap
                animate={true}
                data={activeHeatmap ?? undefined}
                onVisible={() => {
                  void fetchHeatmap();
                  if (isLoggedIn) {
                    void fetchCloudHeatmap();
                  }
                }}
              />
            </div>
          </div>
        ) : (
          <div className="px-3 py-4 tc-caption tc-color-secondary font-medium">{t.usage_no_data}</div>
        )}
      </div>
    </div>
  );
}
