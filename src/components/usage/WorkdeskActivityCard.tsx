import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Flame, Share2 } from "lucide-react";
import {
  formatAgentDuration,
  type ActivityLevel,
  type WorkdeskActivityDay,
  type WorkdeskActivityMetric,
  type WorkdeskActivitySummary,
} from "../../../shared/workdesk-activity";
import { useUsageStore } from "../../stores/usageStore";
import { Segmented } from "../ui/parts";
import { fmtCost, fmtTokens } from "../UsagePanel";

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

const LEVEL_COLORS: readonly string[] = [
  "color-mix(in srgb, var(--text-primary) 7%, transparent)",
  "var(--usage-heatmap-1)",
  "var(--usage-heatmap-2)",
  "var(--usage-heatmap-3)",
  "var(--usage-heatmap-4)",
];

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
        return "No activity";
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
  cells: (GridCell | null)[][];
  weeks: number;
  monthLabels: MonthLabel[];
} {
  const today = new Date();
  const todayStr = toDateStr(today);

  // Align start to Sunday so each column is a full Sun–Sat week.
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  start.setDate(start.getDate() - start.getDay() - (weekCount - 1) * 7);

  const grid: (GridCell | null)[][] = Array.from({ length: 7 }, () =>
    Array.from<null>({ length: weekCount }).fill(null),
  );

  for (let week = 0; week < weekCount; week++) {
    for (let dow = 0; dow < 7; dow++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + week * 7 + dow);
      const dateStr = toDateStr(d);
      if (dateStr > todayStr) continue;
      const day = summary?.days[dateStr];
      const level: ActivityLevel = day ? day.levels[metric] : 0;
      grid[dow][week] = { dateStr, day, level };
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

  return { cells: grid, weeks: weekCount, monthLabels };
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
  const [containerWidth, setContainerWidth] = useState<number>(880);

  useEffect(() => {
    void fetchWorkdeskActivity();
  }, [fetchWorkdeskActivity]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      setContainerWidth(Math.max(240, el.getBoundingClientRect().width));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Pick week span & square size so the 53-week ribbon fills wide panes edge-to-edge
  // cleanly and gracefully steps down to 26w / 16w on compact widths.
  const { weekCount, cellSize, gap } = useMemo(() => {
    const usable = Math.max(200, containerWidth - 36); // minus weekday rail + gap
    if (usable >= 560) {
      const weeks = 53;
      const g = 3;
      const size = Math.max(9, Math.min(13, Math.floor((usable - (weeks - 1) * g) / weeks)));
      return { weekCount: weeks, cellSize: size, gap: g };
    }
    if (usable >= 340) {
      const weeks = 26;
      const g = 3;
      const size = Math.max(10, Math.min(14, Math.floor((usable - (weeks - 1) * g) / weeks)));
      return { weekCount: weeks, cellSize: size, gap: g };
    }
    const weeks = 16;
    const g = 3;
    const size = Math.max(10, Math.min(14, Math.floor((usable - (weeks - 1) * g) / weeks)));
    return { weekCount: weeks, cellSize: size, gap: g };
  }, [containerWidth]);

  const { cells, weeks, monthLabels } = useMemo(
    () => buildCalendarGrid(activity, metric, weekCount),
    [activity, metric, weekCount],
  );

  const streaks = activity?.streaks;

  return (
    <section className="rounded-[14px] border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      {/* Header: Title + Streak / Hover Readout on left, Lens switcher + Share Week on right */}
      <div className="flex flex-wrap items-center gap-2.5 px-4 py-2.5 border-b border-[var(--border)]">
        <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            Activity
          </span>

          {hoveredCell ? (
            <span className="text-[12px] text-[var(--text-secondary)] truncate">
              <span className="font-medium text-[var(--text-primary)]">
                {formatLongDate(hoveredCell.dateStr)}
              </span>
              {" · "}
              <span className="tc-num">
                {formatHoveredDayDetail(hoveredCell.day, metric)}
              </span>
            </span>
          ) : loading && !activity ? (
            <span className="text-[12px] text-[var(--text-muted)]">
              Scanning workdesk activity…
            </span>
          ) : streaks && streaks.activeDays > 0 ? (
            <span className="inline-flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--text-secondary)] tc-num">
              {streaks.current > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--amber,#f59e0b)_14%,transparent)] px-2 py-0.5 text-[11px] font-semibold text-[var(--amber,#f59e0b)]">
                  <Flame size={11} />
                  <span>{streaks.current}d streak</span>
                </span>
              )}
              <span>
                {streaks.activeDays} active day{streaks.activeDays === 1 ? "" : "s"}
              </span>
              <span className="text-[var(--text-muted)]">·</span>
              <span>
                Best {streaks.longest}d
              </span>
              {activity.totals.peakAgents > 1 && (
                <>
                  <span className="text-[var(--text-muted)]">·</span>
                  <span>Peak {activity.totals.peakAgents} parallel</span>
                </>
              )}
            </span>
          ) : (
            <span className="text-[12px] text-[var(--text-muted)]">
              No activity yet — sessions, tasks &amp; notes will light this up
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
            <button
              type="button"
              onClick={onShareWeek}
              className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              title="Preview & export a shareable 7-day builder card (PNG)"
            >
              <Share2 size={12} />
              <span>Share week</span>
            </button>
          )}
        </div>
      </div>

      {/* Calendar Body */}
      <div className="px-4 py-3.5" ref={containerRef}>
        <div className="flex gap-2 items-start justify-center">
          {/* Weekday labels */}
          <div
            className="flex flex-col shrink-0 select-none"
            style={{ gap, paddingTop: 20 }}
          >
            {[0, 1, 2, 3, 4, 5, 6].map((dow) => (
              <div
                key={dow}
                className="flex items-center justify-end text-[9.5px] text-[var(--text-muted)] tc-mono"
                style={{ width: 24, height: cellSize }}
              >
                {dow === 1 ? "Mon" : dow === 3 ? "Wed" : dow === 5 ? "Fri" : ""}
              </div>
            ))}
          </div>

          {/* Month header + 7×N dot matrix. The 2px padding leaves room for the ring around a selected edge day. */}
          <div className="min-w-0 overflow-x-auto p-0.5">
            <div className="flex w-max flex-col" style={{ gap: 4 }}>
              {/* Month labels */}
              <div
                className="grid select-none"
                style={{
                  gridTemplateColumns: `repeat(${weeks}, ${cellSize}px)`,
                  gap,
                  height: 14,
                }}
              >
                {monthLabels.map((m) => (
                  <span
                    key={`${m.label}-${m.column}`}
                    className="text-[9.5px] text-[var(--text-muted)] tc-mono whitespace-nowrap leading-none"
                    style={{ gridColumn: m.column + 1, gridRow: 1 }}
                  >
                    {m.label}
                  </span>
                ))}
              </div>

              {/* Squares / Dots */}
              <div
                className="grid"
                style={{
                  gridTemplateColumns: `repeat(${weeks}, ${cellSize}px)`,
                  gridTemplateRows: `repeat(7, ${cellSize}px)`,
                  gap,
                }}
                onMouseLeave={() => setHoveredCell(null)}
              >
                {Array.from({ length: weeks }, (_, week) =>
                  Array.from({ length: 7 }, (_, dow) => {
                    const cell = cells[dow][week];
                    if (!cell) {
                      return <div key={`${week}-${dow}`} />;
                    }
                    const isHovered = hoveredCell?.dateStr === cell.dateStr;
                    const isSelected = selectedDate === cell.dateStr;
                    return (
                      <button
                        key={cell.dateStr}
                        type="button"
                        aria-label={`${formatLongDate(cell.dateStr)}: ${formatHoveredDayDetail(cell.day, metric)}`}
                        className="rounded-[3px] transition-transform duration-100 cursor-pointer focus:outline-none"
                        style={{
                          gridColumn: week + 1,
                          gridRow: dow + 1,
                          backgroundColor: LEVEL_COLORS[cell.level],
                          boxShadow: isHovered
                            ? "0 0 0 1.5px var(--text-primary)"
                            : isSelected
                              ? "0 0 0 1.5px var(--text-primary)"
                              : cell.level === 4
                                ? "inset 0 1px 0 rgba(255, 248, 224, 0.28)"
                                : undefined,
                          transform: isHovered ? "scale(1.18)" : undefined,
                        }}
                        onMouseEnter={() => setHoveredCell(cell)}
                        onFocus={() => setHoveredCell(cell)}
                        onClick={() => onSelectDate?.(cell.dateStr)}
                      />
                    );
                  }),
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Footer: Workdesk signal caption + Less/More legend */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
          <span>
            Counts agent sessions, finished tasks, notes &amp; workdesk output — click any day to inspect.
          </span>
          <div className="flex items-center gap-1 select-none tc-mono text-[10px]">
            <span>Less</span>
            {LEVEL_COLORS.map((color, idx) => (
              <span
                key={idx}
                className="inline-block rounded-[2.5px]"
                style={{ width: 10, height: 10, backgroundColor: color }}
              />
            ))}
            <span>More</span>
          </div>
        </div>
      </div>
    </section>
  );
}
