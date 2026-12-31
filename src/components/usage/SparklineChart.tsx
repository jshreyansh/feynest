import { useState, useRef, useLayoutEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import type { UsageBucket } from "../../types";
import { useT } from "../../i18n/useT";
import { buildTimelineSheets, type TimelineSheetSlot } from "./usage-ink-model";

function fmtCost(c: number): string {
  return c >= 1 ? `$${c.toFixed(2)}` : `$${c.toFixed(3)}`;
}

function fmtPeakCost(c: number): string {
  if (c >= 10) return `$${Math.round(c)}`;
  if (c >= 1) return `$${c.toFixed(2).replace(/\.00$/, "")}`;
  return `$${c.toFixed(2)}`;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

interface SparklineChartProps {
  buckets: UsageBucket[];
  animate: boolean;
  date?: string;
  /**
   * Height of the stacked-sheet plot area in pixels.
   * Defaults to 112 in the overlay to match MonthlyTrendChart.
   */
  heightPx?: number;
}

const VIEW_W = 316;
const AXIS_TICKS: ReadonlyArray<readonly [string, number]> = [
  ["12 am", 0],
  ["6 am", 3],
  ["Noon", 6],
  ["6 pm", 9],
];

export function SparklineChart({
  buckets,
  animate: _animate,
  date,
  heightPx = 112,
}: SparklineChartProps) {
  const t = useT();
  const [hovered, setHovered] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const now = new Date();
  const currentHour = now.getHours();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const isToday = !date || date === todayStr;

  const plotH = Math.max(56, heightPx);
  const maxSheets = Math.max(6, Math.min(15, Math.floor((plotH - 14) / 6.4)));

  const model = useMemo(
    () => buildTimelineSheets(buckets, { isToday, currentHour, maxSheets }),
    [buckets, isToday, currentHour, maxSheets],
  );

  const pitch = VIEW_W / 12;
  const sheetW = pitch - 5;
  const sheetH = 3.6;
  const sheetStepY = 6.4;

  const hoveredSlot = hovered !== null ? model.slots[hovered] : null;

  return (
    <div ref={containerRef} className="relative" data-usage-timeline-sheets="">
      <svg
        width="100%"
        height={plotH + 22}
        viewBox={`0 0 ${VIEW_W} ${plotH + 22}`}
        preserveAspectRatio="none"
        className="block overflow-visible select-none"
        role="img"
        aria-label={model.stepLabel ? `Hourly timeline (${model.stepLabel})` : "Hourly timeline"}
        onMouseLeave={() => setHovered(null)}
      >
        {model.slots.map((slot, i) => {
          const x = i * pitch + 2;
          const isHover = hovered === i;
          const fill =
            slot.isCurrent || isHover ? "var(--ink-4)" : "var(--ink-2)";

          return (
            <g
              key={slot.slotIndex}
              onMouseEnter={() => setHovered(i)}
              className="cursor-default"
            >
              <rect x={i * pitch} y={0} width={pitch} height={plotH} fill="transparent" />
              {slot.sheets === 0 ? (
                <rect
                  x={x}
                  y={plotH - 2}
                  width={sheetW}
                  height={2}
                  rx={1}
                  fill="var(--ink-0)"
                />
              ) : (
                Array.from({ length: slot.sheets }, (_, j) => (
                  <rect
                    key={j}
                    x={x}
                    y={plotH - 2 - j * sheetStepY - sheetH + 2}
                    width={sheetW}
                    height={sheetH}
                    rx={1.2}
                    fill={fill}
                  />
                ))
              )}
            </g>
          );
        })}

        {/* Peak value callout */}
        {model.peakIndex >= 0 && model.maxCost > 0 && (() => {
          const peakSlot = model.slots[model.peakIndex];
          const topY = Math.max(
            10,
            plotH - 2 - (peakSlot.sheets - 1) * sheetStepY - sheetH - 4,
          );
          return (
            <text
              x={model.peakIndex * pitch + pitch / 2 - 1}
              y={topY}
              textAnchor="middle"
              style={{
                fontFamily: "var(--font-sans)",
                fontSize: "11px",
                fill: "var(--text-primary)",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {fmtPeakCost(model.maxCost)}
            </text>
          );
        })()}

        {/* X-axis ticks */}
        {AXIS_TICKS.map(([label, idx]) => (
          <text
            key={label}
            x={idx * pitch + 2}
            y={plotH + 17}
            style={{
              fontFamily: "var(--font-sans)",
              fontSize: "11px",
              fill: "var(--text-muted)",
            }}
          >
            {label}
          </text>
        ))}
      </svg>

      {hoveredSlot && (hoveredSlot.calls > 0 || hoveredSlot.cost > 0) && (
        <SparklineTooltip
          slot={hoveredSlot}
          index={hoveredSlot.slotIndex}
          totalBars={12}
          containerRef={containerRef}
          callsLabel={t.usage_calls}
        />
      )}
    </div>
  );
}

interface SparklineTooltipProps {
  slot: TimelineSheetSlot;
  index: number;
  totalBars: number;
  containerRef: React.RefObject<HTMLDivElement | null>;
  callsLabel: string;
}

function SparklineTooltip({
  slot,
  index,
  totalBars,
  containerRef,
  callsLabel,
}: SparklineTooltipProps) {
  const tooltipRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = tooltipRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    if (rect.right > window.innerWidth - margin) {
      el.style.left = `${parseFloat(el.style.left) - (rect.right - (window.innerWidth - margin))}px`;
    } else if (rect.left < margin) {
      el.style.left = `${parseFloat(el.style.left) + (margin - rect.left)}px`;
    }
  });

  const containerRect = containerRef.current?.getBoundingClientRect();
  if (!containerRect) return null;

  const barWidth = containerRect.width / totalBars;
  const barCenterX = containerRect.left + (index + 0.5) * barWidth;
  const totalTokens =
    slot.input +
    slot.output +
    slot.cacheRead +
    slot.cacheCreate5m +
    slot.cacheCreate1h;

  return createPortal(
    <div
      ref={tooltipRef}
      className="fixed z-[var(--z-tooltip)] pointer-events-none usage-tooltip-enter"
      style={{
        bottom: window.innerHeight - containerRect.top + 6,
        left: barCenterX,
        transform: "translateX(-50%)",
      }}
    >
      <div className="rounded-md px-2.5 py-1.5 border border-[var(--divider-strong)] bg-[var(--surface-card)] shadow-lg whitespace-nowrap tc-mono tc-num">
        <div className="text-[10px] text-[var(--text-secondary)] font-medium">
          {slot.label}
        </div>
        <div className="flex items-center gap-2 mt-0.5">
          <span className="text-[10px] text-[var(--text-primary)]">
            {fmtCost(slot.cost)}
          </span>
          <span className="text-[10px] text-[var(--text-muted)]">·</span>
          <span className="text-[10px] text-[var(--text-secondary)]">
            {slot.calls} {callsLabel}
          </span>
          {totalTokens > 0 && (
            <>
              <span className="text-[10px] text-[var(--text-muted)]">·</span>
              <span className="text-[10px] text-[var(--text-secondary)]">
                {fmtTokens(totalTokens)}t
              </span>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
