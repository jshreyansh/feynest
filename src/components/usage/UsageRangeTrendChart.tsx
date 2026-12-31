import { useMemo, useState } from "react";
import type { UsageRangeDay } from "../../types";
import { fmtCost, fmtTokens, totalUsageTokens } from "../UsagePanel";

const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function parseDateKey(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function shortDateLabel(date: string): string {
  const parsed = parseDateKey(date);
  return `${SHORT_MONTHS[parsed.getMonth()]} ${parsed.getDate()}`;
}

function fmtPeakValue(value: number, metric: "cost" | "tokens"): string {
  if (metric === "tokens") return fmtTokens(value);
  if (value >= 10) return `$${Math.round(value)}`;
  if (value >= 1) return `$${value.toFixed(2).replace(/\.00$/, "")}`;
  return `$${value.toFixed(2)}`;
}

function roundedTopBarPath(x: number, bottomY: number, w: number, h: number): string {
  const r = Math.min(2.5, h / 2, w / 2);
  const straightH = Math.max(0, h - r);
  const flatTopW = Math.max(0, w - 2 * r);
  return `M${x} ${bottomY}v${-straightH}q0 ${-r} ${r} ${-r}h${flatTopW}q${r} 0 ${r} ${r}V${bottomY}z`;
}

interface UsageRangeTrendChartProps {
  days: UsageRangeDay[];
  metric: "cost" | "tokens";
  animate?: boolean;
  heightPx?: number;
}

const VIEW_W = 316;

export function UsageRangeTrendChart({
  days,
  metric,
  animate: _animate = true,
  heightPx = 112,
}: UsageRangeTrendChartProps): React.ReactElement {
  const [hovered, setHovered] = useState<number | null>(null);
  const values = useMemo(
    () =>
      days.map((day) =>
        metric === "cost" ? day.cost : totalUsageTokens(day),
      ),
    [days, metric],
  );

  const { max, peakIndex } = useMemo(() => {
    let m = 0;
    let idx = -1;
    values.forEach((v, i) => {
      if (v > m) {
        m = v;
        idx = i;
      }
    });
    return { max: m, peakIndex: idx };
  }, [values]);

  const plotH = Math.max(56, heightPx);
  const maxBarH = Math.max(24, plotH - 16);
  const pitch = VIEW_W / Math.max(1, days.length);
  const barW = Math.max(2, pitch - 3);

  const ticks = useMemo(() => {
    const picks: number[] = [];
    if (days.length === 0) return picks;
    const step = Math.max(1, Math.round(days.length / 4));
    for (let i = 0; i < days.length - 4; i += step) {
      picks.push(i);
    }
    return picks;
  }, [days.length]);

  const lastActiveIndex = useMemo(() => {
    for (let i = values.length - 1; i >= 0; i--) {
      if (values[i] > 0) return i;
    }
    return days.length - 1;
  }, [values, days.length]);

  return (
    <div className="relative" data-usage-range-trend="">
      <svg
        width="100%"
        height={plotH + 22}
        viewBox={`0 0 ${VIEW_W} ${plotH + 22}`}
        className="block overflow-visible select-none"
        role="img"
        aria-label={`Range ${metric} trend`}
        onMouseLeave={() => setHovered(null)}
      >
        {days.map((day, index) => {
          const value = values[index] ?? 0;
          const active = value > 0;
          const h = active && max > 0 ? Math.max(3, (value / max) * maxBarH) : 2;
          const isCurrent = index === lastActiveIndex;
          const isHover = hovered === index;
          const fill = active
            ? isCurrent || isHover
              ? "var(--ink-4)"
              : "var(--ink-2)"
            : "var(--ink-0)";
          const x = index * pitch + 1;

          return (
            <g
              key={day.date}
              onMouseEnter={() => setHovered(index)}
              className="cursor-default"
            >
              <rect x={index * pitch} y={0} width={pitch} height={plotH} fill="transparent" />
              <path d={roundedTopBarPath(x, plotH, barW, h)} fill={fill} />
            </g>
          );
        })}

        {peakIndex >= 0 && max > 0 && (
          <text
            x={Math.min(VIEW_W - 22, Math.max(22, peakIndex * pitch + pitch / 2))}
            y={Math.max(10, plotH - maxBarH - 5)}
            textAnchor="middle"
            style={{
              fontFamily: "var(--font-sans)",
              fontSize: "11px",
              fill: "var(--text-primary)",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {fmtPeakValue(max, metric)}
          </text>
        )}

        {ticks.map((idx) => (
          <text
            key={days[idx].date}
            x={idx * pitch + 1}
            y={plotH + 17}
            style={{
              fontFamily: "var(--font-sans)",
              fontSize: "11px",
              fill: "var(--text-muted)",
            }}
          >
            {shortDateLabel(days[idx].date)}
          </text>
        ))}

        {days.length > 0 && (
          <text
            x={VIEW_W - 2}
            y={plotH + 17}
            textAnchor="end"
            style={{
              fontFamily: "var(--font-sans)",
              fontSize: "11px",
              fill: "var(--text-primary)",
            }}
          >
            {shortDateLabel(days[days.length - 1].date)}
          </text>
        )}
      </svg>

      {hovered !== null && days[hovered] && values[hovered] > 0 && (
        <div className="absolute top-0 right-0 text-[10.5px] bg-[var(--surface-card)] border border-[var(--divider-strong)] rounded px-2 py-0.5 pointer-events-none tc-mono tc-num shadow-sm">
          <span className="text-[var(--text-secondary)]">
            {shortDateLabel(days[hovered].date)}
          </span>
          <span className="text-[var(--text-muted)] mx-1">·</span>
          <span className="text-[var(--text-primary)]">
            {fmtCost(days[hovered].cost)}
          </span>
          <span className="text-[var(--text-muted)] mx-1">·</span>
          <span className="text-[var(--text-secondary)]">
            {fmtTokens(totalUsageTokens(days[hovered]))}t
          </span>
        </div>
      )}
    </div>
  );
}
