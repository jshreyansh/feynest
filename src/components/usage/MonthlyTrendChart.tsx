import { useMemo, useState } from "react";
import type { HeatmapEntry } from "../../stores/usageStore";

/*
 * Daily-cost bar chart for the past N days — rendered in Usage in Ink
 * monochrome: --ink-0 for empty days, --ink-2 for prior days, --ink-4 for now.
 */

const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function fmtCost(c: number): string {
  if (c === 0) return "$0";
  return c >= 1 ? `$${c.toFixed(2)}` : `$${c.toFixed(3)}`;
}

function fmtPeakCost(c: number): string {
  if (c >= 10) return `$${Math.round(c)}`;
  if (c >= 1) return `$${c.toFixed(2).replace(/\.00$/, "")}`;
  return `$${c.toFixed(2)}`;
}

function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseDateKey(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function shortMonthDay(s: string): string {
  const d = parseDateKey(s);
  return `${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}`;
}

function roundedTopBarPath(x: number, bottomY: number, w: number, h: number): string {
  const r = Math.min(2.5, h / 2, w / 2);
  const straightH = Math.max(0, h - r);
  const flatTopW = Math.max(0, w - 2 * r);
  return `M${x} ${bottomY}v${-straightH}q0 ${-r} ${r} ${-r}h${flatTopW}q${r} 0 ${r} ${r}V${bottomY}z`;
}

interface Props {
  heatmap: Record<string, HeatmapEntry> | null;
  /**
   * The date the user is "viewing" — usually today. The chart shows
   * the (days) preceding range ending on this date inclusive.
   */
  focusDate: string;
  /** Number of days to render. Default 30. */
  days?: number;
  animate?: boolean;
  /** Height of the bar area in pixels. */
  heightPx?: number;
}

const VIEW_W = 316;

export function MonthlyTrendChart({
  heatmap,
  focusDate,
  days = 30,
  animate: _animate = true,
  heightPx = 112,
}: Props) {
  const [hovered, setHovered] = useState<number | null>(null);
  const todayKey = toDateKey(new Date());

  const bars = useMemo(() => {
    const end = parseDateKey(focusDate);
    const result: { date: string; cost: number; isFuture: boolean; isCurrent: boolean }[] = [];
    for (let i = days - 1; i >= 0; i -= 1) {
      const d = new Date(end);
      d.setDate(end.getDate() - i);
      const key = toDateKey(d);
      const entry = heatmap?.[key];
      result.push({
        date: key,
        cost: entry?.cost ?? 0,
        isFuture: key > todayKey,
        isCurrent: i === 0,
      });
    }
    return result;
  }, [heatmap, focusDate, days, todayKey]);

  const { max, peakIndex } = useMemo(() => {
    let m = 0;
    let idx = -1;
    bars.forEach((b, i) => {
      if (!b.isFuture && b.cost > m) {
        m = b.cost;
        idx = i;
      }
    });
    return { max: m, peakIndex: idx };
  }, [bars]);

  const plotH = Math.max(56, heightPx);
  const maxBarH = Math.max(24, plotH - 16);
  const pitch = VIEW_W / Math.max(1, bars.length);
  const barW = Math.max(2, pitch - 3);
  const tickStep = Math.max(1, Math.round(bars.length / 4));
  const ticks = useMemo(() => {
    const picks: number[] = [];
    for (let i = 0; i < bars.length - 4; i += tickStep) {
      picks.push(i);
    }
    return picks;
  }, [bars.length, tickStep]);

  const endsOnToday = bars[bars.length - 1]?.date === todayKey;

  return (
    <div className="relative" data-usage-month-trend="">
      <svg
        width="100%"
        height={plotH + 22}
        viewBox={`0 0 ${VIEW_W} ${plotH + 22}`}
        className="block overflow-visible select-none"
        role="img"
        aria-label={`Last ${days} days trend`}
        onMouseLeave={() => setHovered(null)}
      >
        {bars.map((b, i) => {
          const active = b.cost > 0 && !b.isFuture;
          const h = active && max > 0 ? Math.max(3, (b.cost / max) * maxBarH) : 2;
          const isHover = hovered === i;
          const fill = active
            ? b.isCurrent || isHover
              ? "var(--ink-4)"
              : "var(--ink-2)"
            : "var(--ink-0)";
          const x = i * pitch + 1;

          return (
            <g
              key={b.date}
              onMouseEnter={() => setHovered(i)}
              className="cursor-default"
            >
              <rect x={i * pitch} y={0} width={pitch} height={plotH} fill="transparent" />
              <path d={roundedTopBarPath(x, plotH, barW, h)} fill={fill} />
            </g>
          );
        })}

        {peakIndex >= 0 && max > 0 && (
          <text
            x={Math.min(VIEW_W - 18, Math.max(18, peakIndex * pitch + pitch / 2))}
            y={Math.max(10, plotH - maxBarH - 5)}
            textAnchor="middle"
            style={{
              fontFamily: "var(--font-sans)",
              fontSize: "11px",
              fill: "var(--text-primary)",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {fmtPeakCost(max)}
          </text>
        )}

        {ticks.map((idx) => (
          <text
            key={bars[idx].date}
            x={idx * pitch + 1}
            y={plotH + 17}
            style={{
              fontFamily: "var(--font-sans)",
              fontSize: "11px",
              fill: "var(--text-muted)",
            }}
          >
            {shortMonthDay(bars[idx].date)}
          </text>
        ))}

        {bars.length > 0 && (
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
            {endsOnToday ? "Today" : shortMonthDay(bars[bars.length - 1].date)}
          </text>
        )}
      </svg>

      {hovered !== null && bars[hovered] && bars[hovered].cost > 0 && (
        <div className="absolute top-0 right-0 text-[10.5px] bg-[var(--surface-card)] border border-[var(--divider-strong)] rounded px-2 py-0.5 pointer-events-none tc-mono tc-num shadow-sm">
          <span className="text-[var(--text-secondary)]">
            {shortMonthDay(bars[hovered].date)}
          </span>
          <span className="text-[var(--text-muted)] mx-1">·</span>
          <span className="text-[var(--text-primary)]">
            {fmtCost(bars[hovered].cost)}
          </span>
        </div>
      )}
    </div>
  );
}
