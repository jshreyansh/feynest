import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Share2 } from "lucide-react";
import {
  formatAgentDuration,
  type ActivityLevel,
  type WorkdeskActivityDay,
  type WorkdeskActivityMetric,
  type WorkdeskActivitySummary,
} from "../../../shared/workdesk-activity";
import { useUsageStore } from "../../stores/usageStore";
import { Button, Segmented } from "../ui/parts";
import { fmtCost, fmtTokens } from "../UsagePanel";
import { dotRadiusForLevel, inkVarForLevel } from "./usage-ink-model";

const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const LENS_OPTIONS: ReadonlyArray<{ value: WorkdeskActivityMetric; label: string }> = [
  { value: "all", label: "All work" },
  { value: "sessions", label: "Sessions" },
  { value: "tasks", label: "Tasks" },
  { value: "tokens", label: "Tokens" },
  { value: "cost", label: "API value" },
];

const LEGEND_LEVELS: readonly ActivityLevel[] = [0, 1, 2, 3, 4];

function toDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatLongDate(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${SHORT_WEEKDAYS[dt.getDay()]}, ${SHORT_MONTHS[m - 1]} ${d}, ${y}`;
}

function formatHoveredDayDetail(
  day: WorkdeskActivityDay | undefined,
  metric: WorkdeskActivityMetric,
): string {
  if (!day || day.score <= 0) {
    switch (metric) {
      case "sessions":
        return "No sessions";
      case "tasks":
        return "No tasks or notes";
      case "tokens":
        return "No tokens";
      case "cost":
        return "No API-equivalent usage";
      default:
        return "Nothing that day";
    }
  }

  const parts: string[] = [];
  const push = (s: string | null) => {
    if (s && !parts.includes(s)) parts.push(s);
  };

  const sessionsStr =
    day.sessions > 0 ? `${day.sessions} session${day.sessions === 1 ? "" : "s"}` : null;
  const tasksStr =
    day.tasksDone > 0
      ? `${day.tasksDone} task${day.tasksDone === 1 ? "" : "s"} done`
      : day.tasksTouched > 0
        ? `${day.tasksTouched} task${day.tasksTouched === 1 ? "" : "s"} updated`
        : null;
  const notesStr =
    day.notesAndArtifacts > 0
      ? `${day.notesAndArtifacts} note${day.notesAndArtifacts === 1 ? "" : "s"}`
      : null;
  const timeStr = day.agentMs >= 60_000 ? formatAgentDuration(day.agentMs) : null;
  const tokensStr = day.tokens > 0 ? `${fmtTokens(day.tokens)} tokens` : null;
  const costStr = day.cost > 0 ? `${fmtCost(day.cost)} API-equiv` : null;

  // Lead with the active lens metric so hovering always answers the selected lens first.
  if (metric === "sessions") {
    push(sessionsStr ?? "0 sessions");
    push(timeStr);
    push(tasksStr);
  } else if (metric === "tasks") {
    push(tasksStr ?? "0 tasks");
    push(notesStr);
    push(sessionsStr);
  } else if (metric === "tokens") {
    push(tokensStr ?? "0 tokens");
    push(costStr);
    push(sessionsStr);
  } else if (metric === "cost") {
    push(costStr ?? "$0");
    push(tokensStr);
    push(sessionsStr);
  } else {
    push(sessionsStr);
    push(tasksStr);
    push(notesStr);
    push(timeStr);
    if (parts.length < 3) push(tokensStr);
  }

  return parts.length > 0 ? parts.slice(0, 4).join(" · ") : "Active day";
}

interface GridCell {
  dateStr: string;
  day: WorkdeskActivityDay | undefined;
  level: ActivityLevel;
  week: number;
  dow: number;
}

interface MonthLabel {
  label: string;
  column: number;
}

function buildCalendarGrid(
  summary: WorkdeskActivitySummary | null,
  metric: WorkdeskActivityMetric,
  weekCount: number,
): {
  cells: GridCell[];
  weeks: number;
  monthLabels: MonthLabel[];
  todayStr: string;
} {
  const today = new Date();
  const todayStr = toDateStr(today);

  // Align start to Sunday so each column is a full Sun–Sat week.
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  start.setDate(start.getDate() - start.getDay() - (weekCount - 1) * 7);

  const cells: GridCell[] = [];
  for (let week = 0; week < weekCount; week++) {
    for (let dow = 0; dow < 7; dow++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + week * 7 + dow);
      const dateStr = toDateStr(d);
      if (dateStr > todayStr) continue;
      const day = summary?.days[dateStr];
      const level: ActivityLevel = day ? day.levels[metric] : 0;
      cells.push({ dateStr, day, level, week, dow });
    }
  }

  const monthLabels: MonthLabel[] = [];
  let lastMonth = -1;
  let lastLabelCol = -4;
  for (let week = 0; week < weekCount; week++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + week * 7);
    const m = d.getMonth();
    if (m !== lastMonth && week <= weekCount - 3 && week - lastLabelCol >= 3) {
      monthLabels.push({ label: SHORT_MONTHS[m], column: week });
      lastLabelCol = week;
    }
    lastMonth = m;
  }

  return { cells, weeks: weekCount, monthLabels, todayStr };
}

export function WorkdeskActivityCard({
  onSelectDate,
  onShareWeek,
  selectedDate,
}: {
  onSelectDate?: (dateStr: string) => void;
  onShareWeek?: () => void;
  selectedDate?: string;
}) {
  const activity = useUsageStore((s) => s.workdeskActivity);
  const loading = useUsageStore((s) => s.workdeskActivityLoading);
  const fetchWorkdeskActivity = useUsageStore((s) => s.fetchWorkdeskActivity);

  const [metric, setMetric] = useState<WorkdeskActivityMetric>("all");
  const [hoveredCell, setHoveredCell] = useState<GridCell | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState<number>(1054);

  useEffect(() => {
    void fetchWorkdeskActivity();
  }, [fetchWorkdeskActivity]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const style = window.getComputedStyle(el);
      const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      setContainerWidth(Math.max(240, el.getBoundingClientRect().width - pad));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Option A ("Dots that grow"): fill width cleanly across 53 weeks on wide
  // panes, stepping down smoothly to 26w / 16w on compact panes.
  const { weekCount, pitch, dotCellSize, labelOffsetX, svgWidth, svgHeight } = useMemo(() => {
    const lx = 30;
    const usable = Math.max(200, containerWidth - lx - 4);
    const weeks = usable >= 640 ? 53 : usable >= 360 ? 26 : 16;
    const p = Math.max(12, Math.min(20, usable / weeks));
    const c = Math.max(10, Math.min(17, p - 2.2));
    const w = lx + weeks * p + 4;
    const h = 24 + 7 * p + 4;
    return { weekCount: weeks, pitch: p, dotCellSize: c, labelOffsetX: lx, svgWidth: w, svgHeight: h };
  }, [containerWidth]);

  const { cells, monthLabels, todayStr } = useMemo(
    () => buildCalendarGrid(activity, metric, weekCount),
    [activity, metric, weekCount],
  );

  const streaks = activity?.streaks;

  return (
    <section
      className="rounded-[var(--radius-card)] [corner-shape:squircle] border border-[var(--divider)] bg-[var(--surface-card)] overflow-hidden"
      data-usage-activity-card=""
    >
      {/* Header: Title + Monochrome streak / hover readout on left, 5 filter tabs + Share week on right */}
      <div className="flex flex-wrap items-center gap-2.5 px-5 py-3 border-b border-[var(--divider)]">
        <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)] m-0">
            Activity
          </h2>

          {hoveredCell ? (
            <span className="text-[12px] text-[var(--text-secondary)] truncate tc-num">
              <span className="font-medium text-[var(--text-primary)]">
                {formatLongDate(hoveredCell.dateStr)}
              </span>
              {" · "}
              <span>{formatHoveredDayDetail(hoveredCell.day, metric)}</span>
            </span>
          ) : loading && !activity ? (
            <span className="text-[12px] text-[var(--text-muted)]">
              Scanning workdesk activity…
            </span>
          ) : streaks && streaks.activeDays > 0 ? (
            <span className="text-[12px] text-[var(--text-muted)] tc-num">
              {streaks.current > 0
                ? `${streaks.current} day${streaks.current === 1 ? "" : "s"} in a row · `
                : ""}
              {streaks.activeDays} active day{streaks.activeDays === 1 ? "" : "s"} · best{" "}
              {streaks.longest}
              {activity.totals.peakAgents > 1
                ? ` · peak ${activity.totals.peakAgents} parallel`
                : ""}
            </span>
          ) : (
            <span className="text-[12px] text-[var(--text-muted)]">
              No activity yet — sessions, tasks &amp; notes will show up here
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Activity lens"
            value={metric}
            options={LENS_OPTIONS}
            onChange={(v) => setMetric(v)}
          />
          {onShareWeek && (
            <Button
              type="button"
              onClick={onShareWeek}
              title="Preview & export a shareable week card (PNG)"
            >
              <Share2 size={12} strokeWidth={1.75} aria-hidden />
              <span>Share week</span>
            </Button>
          )}
        </div>
      </div>

      {/* Calendar Body — Option A: Dots that grow */}
      <div className="px-5 py-4" ref={containerRef}>
        <div className="overflow-x-auto">
          <svg
            width={svgWidth}
            height={svgHeight}
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            className="block mx-auto select-none overflow-visible"
            role="group"
            aria-label="Workdesk activity heatmap"
            onMouseLeave={() => setHoveredCell(null)}
          >
            {/* Month labels across the top */}
            {monthLabels.map((m) => (
              <text
                key={`${m.label}-${m.column}`}
                x={labelOffsetX + m.column * pitch}
                y={10}
                style={{
                  fontFamily: "var(--font-sans)",
                  fontSize: "11px",
                  fill: "var(--text-muted)",
                }}
              >
                {m.label}
              </text>
            ))}

            {/* Mon / Wed / Fri weekday labels */}
            {(
              [
                ["Mon", 1],
                ["Wed", 3],
                ["Fri", 5],
              ] as const
            ).map(([label, dow]) => (
              <text
                key={label}
                x={0}
                y={20 + dow * pitch + pitch / 2 + 4}
                style={{
                  fontFamily: "var(--font-sans)",
                  fontSize: "11px",
                  fill: "var(--text-muted)",
                }}
              >
                {label}
              </text>
            ))}

            {/* Growing-dot day cells */}
            {cells.map((cell) => {
              const cellX = labelOffsetX + cell.week * pitch;
              const cellY = 20 + cell.dow * pitch;
              const cx = cellX + pitch / 2;
              const cy = cellY + pitch / 2;
              const r = dotRadiusForLevel(cell.level, dotCellSize);
              const isToday = cell.dateStr === todayStr;
              const isSelected = selectedDate === cell.dateStr;
              const isHovered = hoveredCell?.dateStr === cell.dateStr;
              const ringRadius = pitch / 2 + 1.2;

              return (
                <g
                  key={cell.dateStr}
                  role="button"
                  tabIndex={0}
                  aria-label={`${formatLongDate(cell.dateStr)}: ${formatHoveredDayDetail(cell.day, metric)}`}
                  data-date={cell.dateStr}
                  data-level={cell.level}
                  className="tc-usage-year-cell cursor-pointer outline-none"
                  onMouseEnter={() => setHoveredCell(cell)}
                  onFocus={() => setHoveredCell(cell)}
                  onBlur={() => setHoveredCell((cur) => (cur?.dateStr === cell.dateStr ? null : cur))}
                  onClick={() => onSelectDate?.(cell.dateStr)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectDate?.(cell.dateStr);
                    }
                  }}
                >
                  <rect x={cellX} y={cellY} width={pitch} height={pitch} fill="transparent" />
                  <circle
                    className="tc-usage-dot"
                    cx={cx}
                    cy={cy}
                    r={r}
                    fill={inkVarForLevel(cell.level)}
                    stroke={isHovered ? "var(--text-primary)" : undefined}
                    strokeWidth={isHovered ? 1.5 : undefined}
                  />
                  {(isToday || isSelected) && (
                    <circle
                      cx={cx}
                      cy={cy}
                      r={ringRadius}
                      fill="none"
                      stroke={
                        isSelected || !selectedDate || selectedDate === todayStr
                          ? "var(--text-primary)"
                          : "var(--ink-3)"
                      }
                      strokeWidth={1.5}
                      pointerEvents="none"
                    />
                  )}
                </g>
              );
            })}
          </svg>
        </div>

        {/* Footer: Caption + Monochrome growing-dots Less..More legend */}
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-muted)]">
          <span>
            Agent sessions, finished tasks, notes and output. Click a day to open it.
          </span>
          <span className="inline-flex items-center gap-1.5 select-none text-[12px] text-[var(--text-muted)]">
            <span>Less</span>
            <svg width={5 * 21} height={19} viewBox={`0 0 ${5 * 21} 19`} aria-hidden="true">
              {LEGEND_LEVELS.map((l) => (
                <circle
                  key={l}
                  cx={l * 21 + 9.5}
                  cy={9.5}
                  r={dotRadiusForLevel(l, 17)}
                  fill={inkVarForLevel(l)}
                />
              ))}
            </svg>
            <span>More</span>
          </span>
        </div>
      </div>
    </section>
  );
}
