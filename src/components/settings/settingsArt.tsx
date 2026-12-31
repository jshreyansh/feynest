import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Moon } from "lucide-react";
import feynestMark from "../../assets/feynest-mark.png";
import { SpriteRenderer } from "../../pet/SpriteRenderer";
import { PET_SIZE } from "../../pet/constants";
import { idleFrames } from "../../pet/sprites/idle";
import { sleepingFrames } from "../../pet/sprites/sleeping";
import { useT } from "../../i18n/useT";

/**
 * The small pictures on Settings cards. Each one shows the thing it sits
 * beside (a terminal, the Dock, the canvas), and changes with the setting.
 */
const Svg = ({ children, w = 300 }: { children: ReactNode; w?: number }) => (
  <svg viewBox={`0 0 ${w} 104`} preserveAspectRatio="xMidYMid meet">{children}</svg>
);
const lights = (x: number, y: number) => [0, 1, 2].map((i) => <circle key={i} cx={x + i * 7} cy={y} r="2" className="a-ctl" />);

/** The feyn command in your own terminal: it answers, or the shell has never heard of it. */
export function CliArt({ on }: { on: boolean }) {
  const t = useT();
  return (
    <Svg>
      <rect x="46" y="16" width="208" height="100" rx="8" className="a-win" />
      {lights(58, 27)}
      <text x="58" y="52" className="a-mono"><tspan className="a-soft">$ </tspan>feyn project list</text>
      {on ? (
        <>
          <circle cx="61.5" cy="66" r="2.5" className="a-ok" />
          <text x="70" y="69.5" className="a-mono">{t.sv.cliProjects}</text>
          <text x="58" y="87" className="a-mono"><tspan className="a-soft">$ </tspan></text>
          <rect x="70" y="79" width="6" height="10" className="a-ink" />
        </>
      ) : (
        <text x="58" y="70" className="a-mono" opacity="0.75">{t.sv.cliNotFound}</text>
      )}
    </Svg>
  );
}

/** The last window closing, and what is left in the Dock. */
export function DockArt({ quits }: { quits: boolean }) {
  return (
    <Svg>
      <rect x="92" y="12" width="116" height="44" rx="7" fill="none" className="a-line" strokeDasharray="3 3" />
      <path d="M146 30l8 8m0-8l-8 8" className="a-line" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="86" y="66" width="128" height="28" rx="8" className="a-win" />
      <rect x="93" y="71" width="17" height="17" rx="4" className="a-inset" />
      <rect x="116" y="71" width="17" height="17" rx="4" className="a-inset" />
      <g data-theme="dark" className="st-fade" opacity={quits ? 0.35 : 1}>
        <rect x="140.5" y="70" width="19" height="19" rx="4.5" fill="var(--bg)" stroke="var(--divider-strong)" />
        <image href={feynestMark} x="144" y="73.5" width="12" height="12" />
      </g>
      <rect x="167" y="71" width="17" height="17" rx="4" className="a-inset" />
      <rect x="190" y="71" width="17" height="17" rx="4" className="a-inset" />
      {!quits && <circle cx="150" cy="91.5" r="1.5" className="a-strong" />}
    </Svg>
  );
}

/** The search box over what it searches. */
export function SearchArt({ on }: { on: boolean }) {
  const t = useT();
  const rows = [t.sv.searchFiles, t.sv.searchSessions, t.sv.searchMemory];
  return (
    <Svg>
      <g className="st-fade" opacity={on ? 1 : 0.6}>
        <rect x="52" y="12" width="196" height="106" rx="9" className="a-win" />
        <circle cx="67" cy="26" r="4" className="a-line" strokeWidth="1.5" />
        <path d="M70 29l3 3" className="a-line" strokeWidth="1.5" strokeLinecap="round" />
        <text x="80" y="29.5" className="a-text" style={{ fill: "var(--text-primary)" }}>{t.sv.searchFor}</text>
        <rect x="214" y="18" width="25" height="16" rx="4" className="a-inset" />
        <text x="226.5" y="29.5" textAnchor="middle" className="a-text">⌘K</text>
        <path d="M52 40h196" className="a-line" />
        {rows.map((r, i) => (
          <g key={r}>
            {i === 0 && <rect x="57" y="44.5" width="186" height="19" rx="5" className="a-accent-soft" />}
            <rect x="64" y={52 + i * 20} width={[92, 74, 84][i]} height="4" rx="2" className={i === 0 ? "a-ink" : "a-soft"} />
            <text x="236" y={57.5 + i * 20} textAnchor="end" className="a-text">{r}</text>
          </g>
        ))}
      </g>
    </Svg>
  );
}

/** Two fingers across the canvas: one tile up close, or all of them. */
export function SwipeArt({ on }: { on: boolean }) {
  return (
    <Svg>
      <g className="st-fade" opacity={on ? 1 : 0.6}>
        <rect x="30" y="16" width="96" height="56" rx="7" className="a-pane" />
        <rect x="38" y="23" width="80" height="42" rx="5" className="a-win" />
        <rect x="45" y="31" width="42" height="3.5" rx="1.75" className="a-ink" />
        <rect x="45" y="39" width="58" height="3.5" rx="1.75" className="a-soft" />
        <rect x="45" y="47" width="34" height="3.5" rx="1.75" className="a-soft" />
        <rect x="174" y="16" width="96" height="56" rx="7" className="a-pane" />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <rect key={i} x={182 + (i % 3) * 27.5} y={23 + Math.floor(i / 3) * 22.5} width="24" height="19" rx="3.5" className="a-win" />
        ))}
        <path d="M138 44h24m-20-4l-4 4 4 4m16-8l4 4-4 4" className={on ? "a-accent-line" : "a-line"} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="144" cy="86" r="4.5" className={on ? "a-accent" : "a-ctl"} />
        <circle cx="156" cy="86" r="4.5" className={on ? "a-accent" : "a-ctl"} />
      </g>
    </Svg>
  );
}

/** What a new agent opens as. */
export function ModeArt({ mode }: { mode: "auto" | "chat" | "terminal" }) {
  const chat = (x: number, w: number) => (
    <g>
      <rect x={x} y="16" width={w} height="100" rx="8" className="a-win" />
      <rect x={x + w - 12 - w * 0.46} y="26" width={w * 0.46} height="14" rx="7" className="a-accent-soft" />
      <rect x={x + 12} y="50" width={w * 0.62} height="3.5" rx="1.75" className="a-ink" />
      <rect x={x + 12} y="59" width={w * 0.48} height="3.5" rx="1.75" className="a-soft" />
      <rect x={x + 9} y="76" width={w - 18} height="17" rx="8.5" className="a-inset" />
      <circle cx={x + w - 18} cy="84.5" r="5" className="a-accent" />
    </g>
  );
  const terminal = (x: number, w: number) => (
    <g>
      <rect x={x} y="16" width={w} height="100" rx="8" className="a-win" />
      {lights(x + 12, 27)}
      <path d={`M${x + 11} 42l4 3.5-4 3.5`} className="a-accent-line" />
      <rect x={x + 22} y="44" width={w * 0.42} height="3.5" rx="1.75" className="a-ink" />
      <rect x={x + 11} y="57" width={w * 0.66} height="3.5" rx="1.75" className="a-soft" />
      <rect x={x + 11} y="67" width={w * 0.5} height="3.5" rx="1.75" className="a-soft" />
      <path d={`M${x + 11} 79l4 3.5-4 3.5`} className="a-accent-line" />
      <rect x={x + 22} y="78" width="5" height="9" className="a-ink" />
    </g>
  );
  return (
    <Svg w={200}>
      {mode === "auto" ? (<>{chat(16, 80)}{terminal(104, 80)}</>) : mode === "chat" ? chat(36, 128) : terminal(36, 128)}
    </Svg>
  );
}

/** A tile's header with, and without, its one-line summary. */
export function SummaryArt({ on, icon }: { on: boolean; icon?: string }) {
  const t = useT();
  return (
    <Svg>
      <rect x="40" y="22" width="220" height="100" rx="9" className="a-win" />
      {icon && <image href={icon} x="52" y="30" width="16" height="16" />}
      <text x="76" y="41.5" className="a-text" style={{ fill: "var(--text-primary)", fontSize: 11 }}>{on ? t.sv.summaryLine : t.sv.summaryPlain}</text>
      <path d="M40 54h220" className="a-line" />
      <rect x="52" y="65" width="128" height="3.5" rx="1.75" className="a-soft" />
      <rect x="52" y="76" width="168" height="3.5" rx="1.75" className="a-soft" />
      <rect x="52" y="87" width="96" height="3.5" rx="1.75" className="a-soft" />
    </Svg>
  );
}

/** Same letters, two ways to draw them: a grid on the GPU, or elements on the page. */
export function RendererArt({ kind }: { kind: "webgl" | "dom" }) {
  return kind === "webgl" ? (
    <Svg>
      <rect x="104" y="12" width="92" height="80" rx="9" className="a-win" />
      {[0, 1, 2, 3].map((i) => (
        <g key={i} className="a-line" strokeWidth="1.5">
          <path d={`M94 ${28 + i * 16}h10M196 ${28 + i * 16}h10`} />
        </g>
      ))}
      {Array.from({ length: 20 }, (_, i) => (
        <g key={i}>
          <rect x={114 + (i % 5) * 14.6} y={22 + Math.floor(i / 5) * 15.5} width="12.6" height="13.5" rx="2" className={i % 7 === 1 ? "a-accent" : "a-inset"} />
        </g>
      ))}
    </Svg>
  ) : (
    <Svg>
      <rect x="62" y="12" width="176" height="80" rx="9" className="a-win" />
      <text x="76" y="34" className="a-mono"><tspan opacity="0.6">{"<div>"}</tspan></text>
      <text x="90" y="50" className="a-mono"><tspan opacity="0.6">{"<span>"}</tspan>$ git<tspan opacity="0.6">{"</span>"}</tspan></text>
      <text x="90" y="66" className="a-mono"><tspan opacity="0.6">{"<span>"}</tspan>diff<tspan opacity="0.6">{"</span>"}</tspan></text>
      <text x="76" y="82" className="a-mono"><tspan opacity="0.6">{"</div>"}</tspan></text>
    </Svg>
  );
}

/** Tiles under a worktree's label, at the number of columns chosen. */
export function ColumnsArt({ columns }: { columns: number }) {
  const gap = 6;
  const width = (268 - gap * (columns - 1)) / columns;
  const count = Math.max(columns * 2, 2);
  return (
    <Svg>
      <rect x="16" y="9" width="62" height="13" rx="4" className="a-accent-soft" />
      <rect x="22" y="14" width="36" height="3.5" rx="1.75" className="a-ink" />
      {Array.from({ length: count }, (_, i) => {
        const x = 16 + (i % columns) * (width + gap);
        const y = 28 + Math.floor(i / columns) * 36;
        return (
          <g key={i}>
            <rect x={x} y={y} width={width} height="30" rx="5" className="a-win" />
            <rect x={x + 6} y={y + 8} width={Math.min(width * 0.55, 70)} height="3" rx="1.5" className="a-ink" />
            <rect x={x + 6} y={y + 15} width={Math.min(width * 0.7, 100)} height="3" rx="1.5" className="a-soft" />
          </g>
        );
      })}
    </Svg>
  );
}

const canvasTiles = (
  <>
    <rect x="16" y="10" width="78" height="46" rx="6" className="a-win" />
    <rect x="102" y="10" width="78" height="46" rx="6" className="a-win" />
    <rect x="25" y="20" width="40" height="3.5" rx="1.75" className="a-soft" />
    <rect x="111" y="20" width="46" height="3.5" rx="1.75" className="a-soft" />
  </>
);

/** The floating bar at the bottom of the canvas, with a picture pasted in. */
export function ComposerArt({ on }: { on: boolean }) {
  return (
    <Svg w={196}>
      {canvasTiles}
      <g className="st-fade" opacity={on ? 1 : 0.25}>
        <rect x="24" y="68" width="148" height="26" rx="10" className="a-win" strokeDasharray={on ? undefined : "3 3"} />
        <rect x="31" y="74" width="16" height="14" rx="3" className="a-inset" />
        <path d="M33 86l4-5 3 3 2-2 3 4" className="a-line" strokeLinejoin="round" />
        <rect x="54" y="79" width="54" height="3.5" rx="1.75" className="a-soft" />
        <circle cx="160" cy="81" r="6" className={on ? "a-accent" : "a-ctl"} />
      </g>
    </Svg>
  );
}

/** The canvas edge lighting up for a finished terminal beyond it. */
export function GlowArt({ on }: { on: boolean }) {
  return (
    <Svg w={196}>
      <defs>
        <linearGradient id="st-edge" x1="1" x2="0">
          <stop offset="0" stopColor="var(--status-ok)" stopOpacity="0.75" />
          <stop offset="1" stopColor="var(--status-ok)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect x="18" y="14" width="124" height="76" rx="8" className="a-pane" />
      <rect x="28" y="26" width="46" height="34" rx="5" className="a-win" />
      <rect x="80" y="40" width="46" height="34" rx="5" className="a-win" />
      {on && <path d="M112 14h22a8 8 0 0 1 8 8v60a8 8 0 0 1-8 8h-22z" fill="url(#st-edge)" />}
      <rect x="152" y="34" width="36" height="34" rx="5" className="a-line" strokeDasharray="3 3" />
      <path d="M163 51l5 5 9-10" className={on ? "a-accent-line" : "a-line"} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

/** The capybara itself: up when it is on the canvas, asleep when it isn't. */
export function PetArt({ on }: { on: boolean }) {
  return (
    <svg viewBox={`0 0 ${PET_SIZE * 1.9} ${PET_SIZE}`} preserveAspectRatio="xMidYMax meet" style={{ padding: "8px 0 0" }}>
      <SpriteRenderer frame={(on ? idleFrames : sleepingFrames)[0]} x={PET_SIZE * 0.45} y={0} opacity={on ? 1 : 0.6} />
    </svg>
  );
}

/** A tiny Feynest, in the theme's own colours. */
export function WorkspaceMini({ theme, clip }: { theme: "light" | "dark"; clip?: string }) {
  return (
    <div className="st-mini" data-theme={theme} style={clip ? { clipPath: clip } : undefined}>
      <div className="st-mini-pane flex w-[22%] flex-col gap-[5px] p-[6px]">
        <span className="st-bar w-3/5" style={{ background: "var(--text-primary)", opacity: 0.8 }} />
        <span className="st-bar w-full" />
        <span className="st-bar w-4/5" />
        <span className="st-bar w-[90%]" />
      </div>
      <div className="grid flex-1 grid-cols-2 gap-[5px] py-[1px]">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="st-mini-tile flex flex-col gap-1 p-[5px]">
            <span className="st-bar w-1/2" style={{ background: "var(--text-secondary)", opacity: 0.9 }} />
            <span className="st-bar w-4/5" />
          </div>
        ))}
      </div>
      <div className="st-mini-pane flex w-[26%] flex-col gap-[5px] p-[6px]">
        <span className="h-[9px] w-3/5 self-end rounded-[4px]" style={{ background: "var(--accent-soft)" }} />
        <span className="st-bar w-full" />
        <span className="st-bar w-3/4" />
        <span className="mt-auto flex h-[11px] items-center justify-end rounded-[5px] border border-[var(--divider-strong)] bg-[var(--surface-card)] pr-[2px]">
          <span className="h-[6px] w-[6px] rounded-full bg-[var(--accent)]" />
        </span>
      </div>
    </div>
  );
}

/**
 * How a session's context grows until it is summarised, then grows again. The
 * line is where that happens; without a limit of its own the agent chooses.
 */
export function ContextGraph({ limit, max }: { limit: number | null; max: number }) {
  const t = useT();
  // Drawn at the card's real width, so a wide window gets a longer graph, not bigger words.
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(590);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(() => setWidth(Math.max(320, Math.round(el.clientWidth))));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const right = width - 16;
  const top = 22;
  const base = 128;
  const y = (n: number) => base - ((base - top) * n) / max;
  const peak = limit ?? max * 0.92;
  const low = peak * 0.16;
  // Every session climbs at the same rate, so a smaller limit shows more, shorter climbs.
  const step = (peak - low) * (150 / max);
  let x = 44 + peak * (150 / max);
  let d = `M44 ${base}L${x} ${y(peak)}`;
  const drops: number[] = [x];
  while (x < right) {
    d += `L${x + 5} ${y(low)}`;
    x += 5 + step;
    d += `L${x} ${y(peak)}`;
    drops.push(x);
  }
  return (
    <div ref={box}>
    <svg viewBox={`0 0 ${width} 146`} role="img" aria-label={t.sv.compactLabel} style={{ display: "block", width: "100%", height: 146 }}>
      <defs>
        <clipPath id="st-ctx"><rect x="44" y="0" width={right - 44} height={base} /></clipPath>
      </defs>
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <path key={f} d={`M44 ${y(max * f)}H${right}`} stroke="var(--divider)" />
      ))}
      {[0, 0.5, 1].map((f) => (
        <text key={f} x="36" y={y(max * f) + 3.5} textAnchor="end" className="a-text tabular-nums">{f === 0 ? "0" : `${(max * f) / 1000}k`}</text>
      ))}
      <g clipPath="url(#st-ctx)">
        <path d={`${d}V${base}H44Z`} fill="var(--accent-soft)" />
        <path d={d} fill="none" stroke="var(--accent)" strokeWidth="1.75" strokeLinejoin="round" strokeDasharray={limit === null ? "4 4" : undefined} />
      </g>
      {limit !== null && (
        <>
          <path d={`M44 ${y(limit)}H${right}`} stroke="var(--status-warn)" strokeWidth="1.25" strokeDasharray="5 4" />
          {drops.filter((at) => at < right - 4).map((at) => <circle key={at} cx={at} cy={y(limit)} r="3.5" fill="var(--status-warn)" />)}
        </>
      )}
      <path d={`M44 ${base}H${right}`} stroke="var(--control-border)" />
      <text x={right} y={limit === null || limit >= max ? 12 : y(peak) - 8} textAnchor="end" className="a-text" style={{ fontSize: 11, fill: limit === null ? "var(--text-secondary)" : "var(--status-warn-ink)" }}>
        {limit === null ? t.sv.compactOwn : t.sv.compactAt(`${limit / 1000}k`)}
      </text>
    </svg>
    </div>
  );
}

/** You use an agent, leave it, and after the time you pick it sleeps. */
export function SleepLine({ minutes }: { minutes: number | null }) {
  const t = useT();
  // Longer waits sit further along, not to scale: 60 minutes would push the rest off.
  const at = minutes === null ? 100 : minutes <= 10 ? 42 : minutes <= 20 ? 54 : 70;
  return (
    <div className="flex flex-col gap-1.5" aria-hidden="true">
      <div className="flex h-7 gap-[3px]">
        <span className="flex w-[22%] items-center justify-center rounded-[6px] bg-[var(--accent)] text-[length:var(--text-xs)] font-medium text-[var(--accent-foreground)]">
          {t.sv.sleepUse}
        </span>
        <span
          className="flex items-center justify-center rounded-[6px] bg-[var(--accent-soft)] text-[length:var(--text-xs)] text-[var(--text-primary)] transition-[width] duration-natural"
          style={{ width: `${at - 22}%` }}
        >
          {minutes === null ? t.sv.sleepNever : t.sv.sleepIdle}
        </span>
        {minutes !== null && (
          <span className="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[6px] border border-dashed border-[var(--control-border)] px-1 text-[length:var(--text-xs)] text-[var(--text-secondary)]">
            <Moon size={11} strokeWidth={1.75} className="shrink-0" /> <span className="truncate">{t.sv.sleepAsleep}</span>
          </span>
        )}
      </div>
      <div className="tc-meta relative h-4">
        {minutes !== null && <span className="absolute -translate-x-1/2 tabular-nums transition-[left] duration-natural" style={{ left: `${at}%` }}>{t.sv.sleepMin(minutes)}</span>}
        {minutes !== null && minutes < 60 && <span className="absolute right-0">{t.sv.sleepWake}</span>}
      </div>
    </div>
  );
}

const screen = (x: number, y: number, w: number, h: number, lit: boolean, stand = true) => (
  <g>
    <rect x={x} y={y} width={w} height={h} rx="5" className="a-win" />
    {stand
      ? <path d={`M${x + w / 2} ${y + h}v7m-9 0h18`} className="a-line" strokeWidth="1.5" strokeLinecap="round" />
      : <path d={`M${x - 6} ${y + h + 3}h${w + 12}`} className="a-line" strokeWidth="3" strokeLinecap="round" />}
    {lit && <path d={`M${x + w / 2 - 11} ${y}h22v3a4 4 0 0 1-4 4h-14a4 4 0 0 1-4-4z`} className="a-accent" />}
  </g>
);

/** A laptop and a second display, with the island where this choice puts it. */
export function DisplayArt({ mode }: { mode: "auto" | "primary" | "builtin" | "cursor" }) {
  const laptop = mode === "auto" || mode === "builtin";
  return (
    <svg viewBox="0 0 140 72" preserveAspectRatio="xMidYMid meet">
      {screen(18, 28, 42, 27, laptop, false)}
      {screen(74, 14, 54, 37, !laptop)}
      {mode === "primary" && <path d="M77 17.5h12M112 17.5h13" className="a-line" strokeWidth="2" />}
      {mode === "auto" && <path d="M33 21l6-6 6 6" className="a-line" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />}
      {mode === "cursor" && <path d="M97 30l0 12 3.2-2.8 2.2 4.6 2.2-1-2.2-4.5 4.2-.3z" className="a-strong" />}
    </svg>
  );
}

/**
 * The island while Feynest is in front, or away with nothing running.
 * `bar` is what is on screen; `dot` marks something urgent.
 */
export function IslandArt({ bar, dot = false, here = false }: { bar: boolean; dot?: boolean; here?: boolean }) {
  return (
    <svg viewBox="0 0 180 72" preserveAspectRatio="xMidYMid meet">
      <path d="M22 80V16a6 6 0 0 1 6-6h124a6 6 0 0 1 6 6v64" className="a-win" />
      {here ? (
        <g>
          <rect x="34" y="34" width="22" height="50" rx="4" className="a-inset" />
          {[0, 1, 2].map((i) => <rect key={i} x={62 + i * 29} y="34" width="24" height="17" rx="3" className="a-inset" />)}
          {[0, 1, 2].map((i) => <rect key={i} x={62 + i * 29} y="56" width="24" height="17" rx="3" className="a-inset" />)}
        </g>
      ) : (
        <g>
          <rect x="38" y="38" width="66" height="3.5" rx="1.75" className="a-soft" />
          <rect x="38" y="48" width="92" height="3.5" rx="1.75" className="a-soft" />
          <rect x="38" y="58" width="54" height="3.5" rx="1.75" className="a-soft" />
        </g>
      )}
      {bar ? (
        <g>
          <path d="M60 10h60v6a7 7 0 0 1-7 7H67a7 7 0 0 1-7-7z" className="a-accent" />
          {dot && <circle cx="112" cy="16" r="2.5" fill="var(--status-warn)" stroke="var(--surface-card)" />}
        </g>
      ) : (
        <path d="M60 10v6a7 7 0 0 0 7 7h46a7 7 0 0 0 7-7v-6" className="a-line" strokeDasharray="3 3" />
      )}
    </svg>
  );
}
