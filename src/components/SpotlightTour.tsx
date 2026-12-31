import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  Pause,
  Play,
  X,
} from "lucide-react";
import {
  SPOTLIGHT_TOUR_STEP_COUNT,
  useOnboardingStore,
} from "../stores/onboardingStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { formatShortcut, useShortcutStore, type ShortcutMap } from "../stores/shortcutStore";
import { Kbd } from "./ui/parts";
import { PebbleIcon, type PebbleName } from "../icons/pebbles/PebbleIcon";
import { FocusGlyph } from "../board/FocusGlyph";
import claudeIcon from "../assets/dock-icons/terminal-claude.png";
import codexIcon from "../assets/dock-icons/codex.png";

/**
 * First-landing 9-stop lightly interactive Spotlight Tour (Blueprint v10).
 *
 * - Launches right after Step 2 folder selection so users learn Feynest's
 *   real spatial mechanics before typing their first prompt (never interrupts
 *   once any prompt is sent).
 * - Highlights live DOM controls with a clean cutout ring; the card carries an
 *   icon mark for the area it points at, real keycaps for its shortcuts, and
 *   a nub aimed at the highlight.
 * - Stop 6 ("Wire Tiles Together & WirePanel") NEVER spawns or wires real
 *   agents on the user's canvas without permission; instead it plays a
 *   6-second looping mini-demo as the hero of the tour pop-up while the tour
 *   continues seamlessly to Stops 7–9.
 */

interface TourKey {
  /** A shortcut id (`commandPalette`), a fixed combo (`mod+0`) or one key (`V`). */
  combo: string;
  label: string;
}

interface TourStop {
  id: string;
  title: string;
  body: string;
  /**
   * The very Pebble icons the highlight shows, so the card's mark echoes the
   * rail beside it. Empty for a stop whose control has no Pebble (Zoom), which
   * borrows that control's own glyph instead.
   */
  mark: PebbleName[];
  keys?: readonly TourKey[];
  /** CSS selectors whose union forms the spotlight cutout; null = modal pop-up stop. */
  selectors: readonly string[] | null;
  preferredSide: "right" | "left" | "top" | "center-left";
  padding?: number;
  requiresCanvasMode?: boolean;
  hasWiringDemo?: boolean;
  hasWalkthroughBtn?: boolean;
}

const TOUR_STOPS: readonly TourStop[] = [
  {
    id: "outputs",
    title: "Everything your agents make",
    body: "Manager Chat, Tasks, Artifacts and Memory, one click away.",
    mark: ["manager", "tasks", "artifacts", "memory"],
    selectors: ['[data-tour="outputs"]'],
    preferredSide: "right",
    padding: 6,
  },
  {
    id: "nav",
    title: "Navigator",
    body: "Folders, live chats, files and Git changes. Tucked away until you need it.",
    mark: ["navigator"],
    selectors: ['[data-tour="nav"]'],
    preferredSide: "right",
    padding: 6,
  },
  {
    id: "allnodes",
    title: "Add anything",
    body: "Agents, terminals, browsers and notes. Pin favorites to the rail.",
    mark: ["allnodes"],
    keys: [{ combo: "commandPalette", label: "Any action" }],
    selectors: ['[data-tour="allnodes"]'],
    preferredSide: "right",
    padding: 6,
  },
  {
    id: "view",
    title: "Canvas or Grid",
    body: "Arrange tiles freely, or snap them into focused panes.",
    mark: ["canvas", "grid"],
    keys: [{ combo: "toggleWorkdeskView", label: "Switch" }],
    selectors: ['[data-tour="view"]'],
    preferredSide: "right",
    padding: 6,
  },
  {
    id: "select-pan",
    title: "Select and pan",
    body: "Drag to arrange tiles. Hold Space to move around.",
    mark: ["tl_select", "tl_hand"],
    keys: [
      { combo: "V", label: "Select" },
      { combo: "H", label: "Hand" },
      { combo: "Space", label: "Pan" },
    ],
    selectors: ['[data-rail-tool="select"]', '[data-rail-tool="hand"]'],
    preferredSide: "left",
    padding: 6,
    requiresCanvasMode: true,
  },
  {
    id: "wiring",
    title: "Wire agents together",
    body: "Drag from a tile's edge onto another. Click the wire to pick one-way or two-way.",
    mark: [],
    selectors: null,
    preferredSide: "center-left",
    hasWiringDemo: true,
  },
  {
    id: "draw-tools",
    title: "Sketch beside your agents",
    body: "Text, notes, shapes and files. Your agents can read them.",
    mark: ["tl_text", "tl_sticky", "tl_pen", "tl_file"],
    keys: [
      { combo: "T", label: "Text" },
      { combo: "N", label: "Note" },
      { combo: "P", label: "Pen" },
      { combo: "F", label: "File" },
    ],
    selectors: [
      '[data-rail-tool="text"]',
      '[data-rail-tool="sticky"]',
      '[data-rail-tool="section"]',
      '[data-rail-tool="shape"]',
      '[data-rail-tool="arrow"]',
      '[data-rail-tool="pen"]',
      '[data-rail-tool="file"]',
    ],
    preferredSide: "left",
    padding: 6,
    requiresCanvasMode: true,
  },
  {
    id: "zoom-focus",
    title: "Focus and zoom",
    body: "Dim everything but the tile you're in, or fit it all in view.",
    mark: [],
    keys: [
      { combo: "cycleFocusLevel", label: "Focus" },
      { combo: "mod+0", label: "Fit" },
      { combo: "mod+1", label: "100%" },
    ],
    selectors: [".tc-bd-zoom"],
    preferredSide: "top",
    padding: 6,
    requiresCanvasMode: true,
  },
  {
    id: "hub",
    title: "Usage, handoff and Settings",
    body: "See what your plans have left. Hand off to your phone when leaving your desk. Settings holds the rest.",
    mark: ["settings"],
    selectors: ['[data-tour="hub"]'],
    preferredSide: "right",
    padding: 6,
    hasWalkthroughBtn: true,
  },
];

interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function measureSelectors(
  selectors: readonly string[] | null,
  padding: number,
): RectBox | null {
  if (!selectors || selectors.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = 0;

  for (const sel of selectors) {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    minX = Math.min(minX, r.left);
    minY = Math.min(minY, r.top);
    maxX = Math.max(maxX, r.right);
    maxY = Math.max(maxY, r.bottom);
    found++;
  }

  if (found === 0) return null;
  return {
    left: Math.max(4, minX - padding),
    top: Math.max(4, minY - padding),
    width: Math.max(24, maxX - minX + padding * 2),
    height: Math.max(24, maxY - minY + padding * 2),
  };
}

/**
 * The 6-second looping mini-demo that heads the Stop 6 card.
 * Shows: (1) Hover tile edge → connector dot, (2) Drag wire to another tile,
 * (3) Click wire pill → WirePanel opens and toggles One-way → / Two-way ⇄.
 * Never spawns or mutates anything on the user's real canvas.
 */
function WiringDemoLoop() {
  const [paused, setPaused] = useState(false);
  const [phase, setPhase] = useState<0 | 1 | 2>(0);

  useEffect(() => {
    if (paused) return;
    const started = performance.now();
    const id = window.setInterval(() => {
      const elapsed = (performance.now() - started) % 6000;
      const next: 0 | 1 | 2 = elapsed < 1900 ? 0 : elapsed < 3900 ? 1 : 2;
      setPhase((prev) => (prev === next ? prev : next));
    }, 150);
    return () => window.clearInterval(id);
  }, [paused]);

  const phaseLabels = ["Hover an edge", "Drag to wire", "Pick a handoff"] as const;

  return (
    <div
      className="tc-tour-demo"
      data-paused={paused ? "" : undefined}
      aria-label="6-second animated demo of wiring two tiles and opening WirePanel"
    >
      <div className="tc-tour-demo-stage">
        {/* A fixed 340×164 board, so the choreography's coordinates hold. */}
        <div className="tc-tour-demo-canvas">
          <div className="tc-tour-mini-tile tc-tour-mini-a">
            <div className="tc-tour-mini-head">
              <img src={claudeIcon} alt="" />
              <span>Claude</span>
            </div>
            <div className="tc-tour-mini-lines">
              <span />
              <span className="short" />
            </div>
            <span className="tc-tour-mini-port tc-tour-port-a" />
          </div>

          <div className="tc-tour-mini-tile tc-tour-mini-b">
            <div className="tc-tour-mini-head">
              <img src={codexIcon} alt="" />
              <span>Codex</span>
            </div>
            <div className="tc-tour-mini-lines">
              <span />
              <span className="short" />
            </div>
            <span className="tc-tour-mini-port tc-tour-port-b" />
          </div>

          <svg className="tc-tour-mini-wire" viewBox="0 0 340 164" fill="none" aria-hidden="true">
            <path
              className="tc-tour-wire-path"
              d="M 118 52 L 170 52 L 170 52 L 222 52"
              pathLength={100}
            />
          </svg>

          <div className="tc-tour-wire-pill">
            <span className="tc-tour-pill-dot" />
            <span>{phase === 2 ? "two-way ⇄" : "handoff →"}</span>
          </div>

          <div className="tc-tour-wirepanel" aria-hidden="true">
            <div className="tc-tour-wp-head">
              <span>WirePanel</span>
              <span className="tc-tour-wp-badge">Auto-handoff</span>
            </div>
            <div className="tc-tour-wp-seg">
              <span className={phase < 2 ? "is-on" : ""}>One-way →</span>
              <span className={phase === 2 ? "is-on" : ""}>Two-way ⇄</span>
            </div>
          </div>

          <svg className="tc-tour-cursor" viewBox="0 0 18 22" fill="none" aria-hidden="true">
            <path
              d="M2.2 1.8L15.4 11.4L9.2 12.6L6.6 19.2L2.2 1.8Z"
              fill="var(--text-primary)"
              stroke="var(--surface-pane)"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <button
          type="button"
          className="tc-tour-demo-toggle"
          onClick={() => setPaused((p) => !p)}
          aria-label={paused ? "Play wiring demo" : "Pause wiring demo"}
          title={paused ? "Play demo" : "Pause demo"}
        >
          {paused ? <Play size={11} /> : <Pause size={11} />}
        </button>
      </div>

      <div className="tc-tour-demo-phases">
        {phaseLabels.map((label, idx) => (
          <span
            key={label}
            className="tc-tour-phase-chip"
            data-active={phase === idx ? "" : undefined}
            data-done={phase > idx ? "" : undefined}
          >
            <span className="tc-tour-phase-bar">
              <span className="tc-tour-phase-fill" />
            </span>
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function SpotlightTour() {
  const open = useOnboardingStore((s) => s.tourOpen);
  const step = useOnboardingStore((s) => s.tourStep);
  const setStep = useOnboardingStore((s) => s.setTourStep);
  const closeTour = useOnboardingStore((s) => s.closeTour);
  const openWalkthrough = useOnboardingStore((s) => s.openWalkthrough);
  // Keycaps show the user's live shortcuts (they're rebindable in Settings):
  // a key is a shortcut id, a fixed combo like `mod+0`, or a single key.
  const shortcuts = useShortcutStore((s) => s.shortcuts);
  const isMac = (window.feynest?.app.platform ?? "darwin") === "darwin";
  const keyCaps = (combo: string): string[] => {
    const bound = shortcuts[combo as keyof ShortcutMap];
    if (!bound && !combo.includes("+")) return [combo];
    return formatShortcut(bound ?? combo, isMac).split(" ").filter(Boolean);
  };
  const viewMode = useWorkdeskViewStore((s) => s.mode);
  const setViewMode = useWorkdeskViewStore((s) => s.setMode);

  const [targetRect, setTargetRect] = useState<RectBox | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState(260);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 1280,
    h: typeof window !== "undefined" ? window.innerHeight : 800,
  }));

  const current = TOUR_STOPS[step] ?? TOUR_STOPS[0];

  // If a canvas-tool stop is reached while in Grid mode, switch smoothly to Canvas
  // so the real right-side BoardChrome rail & ZoomPill are visible to highlight.
  useEffect(() => {
    if (!open) return;
    if (current.requiresCanvasMode && viewMode !== "canvas") {
      setViewMode("canvas");
    }
  }, [open, current.requiresCanvasMode, viewMode, setViewMode]);

  const remeasure = useCallback(() => {
    if (!open) return;
    setViewport({ w: window.innerWidth, h: window.innerHeight });
    setTargetRect(measureSelectors(current.selectors, current.padding ?? 6));
    const measuredH = cardRef.current?.offsetHeight;
    if (measuredH && measuredH > 0) {
      setCardHeight(measuredH);
    }
  }, [open, current]);

  useLayoutEffect(() => {
    if (!open) return;
    remeasure();
    const raf = window.requestAnimationFrame(remeasure);
    const t = window.setTimeout(remeasure, 180);
    window.addEventListener("resize", remeasure);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t);
      window.removeEventListener("resize", remeasure);
    };
  }, [open, step, viewMode, remeasure]);

  // Opening the tour takes the focus out of the composer (or any field), so
  // the keys the cards show reach the canvas; closing it puts it back.
  useEffect(() => {
    if (!open) return;
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (active.isContentEditable || active.closest("input, textarea, select, .xterm"))
    ) {
      active.blur();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // The walkthrough video sits above the tour and owns the keyboard
      // while open; and never steal arrows/Esc from someone typing.
      if (useOnboardingStore.getState().walkthroughOpen) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], .xterm"))
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeTour({ markSeen: true, focusComposer: true });
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (step < SPOTLIGHT_TOUR_STEP_COUNT - 1) setStep(step + 1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (step > 0) setStep(step - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, step, setStep, closeTour]);

  if (!open) return null;

  const isLast = step === SPOTLIGHT_TOUR_STEP_COUNT - 1;
  const cardWidth = current.hasWiringDemo ? 420 : 344;
  const fallbackHeight = current.hasWiringDemo ? 420 : current.hasWalkthroughBtn ? 250 : 220;
  const effectiveHeight = Math.max(cardHeight, fallbackHeight);
  const margin = 16;
  const gap = 18;

  let cardLeft = 76;
  let cardTop = Math.max(72, Math.round((viewport.h - effectiveHeight) / 2));

  if (current.preferredSide === "center-left" || !targetRect) {
    // Positioned calmly on the left side over the workspace — keeps flow steady.
    cardLeft = Math.min(82, Math.max(margin, viewport.w - cardWidth - margin));
    cardTop = Math.max(
      56,
      Math.min(
        Math.round((viewport.h - effectiveHeight) / 2),
        viewport.h - effectiveHeight - margin,
      ),
    );
  } else if (current.preferredSide === "right") {
    cardLeft = Math.min(
      targetRect.left + targetRect.width + gap,
      viewport.w - cardWidth - margin,
    );
    cardTop = Math.max(
      56,
      Math.min(
        targetRect.top + targetRect.height / 2 - effectiveHeight / 2,
        viewport.h - effectiveHeight - margin,
      ),
    );
  } else if (current.preferredSide === "left") {
    cardLeft = Math.max(margin, targetRect.left - cardWidth - gap);
    cardTop = Math.max(
      56,
      Math.min(
        targetRect.top + targetRect.height / 2 - effectiveHeight / 2,
        viewport.h - effectiveHeight - margin,
      ),
    );
  } else if (current.preferredSide === "top") {
    cardLeft = Math.max(
      margin,
      Math.min(
        targetRect.left + targetRect.width - cardWidth,
        viewport.w - cardWidth - margin,
      ),
    );
    cardTop = Math.max(56, targetRect.top - effectiveHeight - gap);
  }

  // The nub on the card's edge, aimed at the middle of the highlight.
  let nub: { side: "left" | "right" | "bottom"; at: number } | null = null;
  if (targetRect && current.preferredSide !== "center-left") {
    const clampTo = (v: number, max: number) => Math.round(Math.min(Math.max(v, 22), max - 22));
    if (current.preferredSide === "top") {
      nub = { side: "bottom", at: clampTo(targetRect.left + targetRect.width / 2 - cardLeft, cardWidth) };
    } else {
      nub = {
        side: current.preferredSide === "right" ? "left" : "right",
        at: clampTo(targetRect.top + targetRect.height / 2 - cardTop, effectiveHeight),
      };
    }
  }

  const closeAndStart = () => closeTour({ markSeen: true, focusComposer: true });

  return (
    <div
      className="tc-tour-root fixed inset-0 z-[var(--z-modal)] pointer-events-none"
      // A region, not a dialog: the board's keys skip anything inside a
      // dialog, and the shortcuts the cards teach (V, H, Space, T, N, P, F)
      // have to work while the tour is up.
      role="region"
      aria-label={`Workspace tour, step ${step + 1} of ${SPOTLIGHT_TOUR_STEP_COUNT}: ${current.title}`}
    >
      {/* Dim backdrop with smooth spotlight hole (never blocks clicking highlighted control) */}
      <svg
        className="tc-tour-backdrop fixed inset-0 h-full w-full pointer-events-none"
        aria-hidden="true"
      >
        <defs>
          <mask id="tc-tour-spotlight-mask">
            <rect width="100%" height="100%" fill="white" />
            {targetRect && (
              <rect
                x={targetRect.left}
                y={targetRect.top}
                width={targetRect.width}
                height={targetRect.height}
                rx={14}
                ry={14}
                fill="black"
              />
            )}
          </mask>
        </defs>
        <rect
          width="100%"
          height="100%"
          fill="var(--scrim)"
          mask="url(#tc-tour-spotlight-mask)"
        />
      </svg>

      {targetRect && (
        <div
          className="tc-tour-ring pointer-events-none"
          style={{
            left: targetRect.left,
            top: targetRect.top,
            width: targetRect.width,
            height: targetRect.height,
          }}
        />
      )}

      {/* Opaque Quiet Surface card */}
      <div
        ref={cardRef}
        className="tc-tour-card pointer-events-auto"
        // A click on Next or Back leaves the focus where it was, so Space
        // pans the canvas instead of pressing the button again. Tab still
        // reaches every button for the keyboard.
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest("button")) e.preventDefault();
        }}
        data-hero={current.hasWiringDemo ? "" : undefined}
        style={{
          left: Math.round(cardLeft),
          top: Math.round(cardTop),
          width: cardWidth,
        }}
      >
        {nub && (
          <span
            className="tc-tour-nub"
            data-side={nub.side}
            style={{ "--nub-at": `${nub.at}px` } as CSSProperties}
            aria-hidden="true"
          />
        )}

        <button
          type="button"
          className="tc-tour-close"
          onClick={closeAndStart}
          aria-label="Skip tour"
          title="Skip tour"
        >
          <X size={14} />
        </button>

        <div className="tc-tour-content" key={current.id}>
          {current.hasWiringDemo ? (
            <WiringDemoLoop />
          ) : (
            <div className="tc-tour-mark" data-count={current.mark.length || 1} aria-hidden="true">
              {current.mark.length ? (
                current.mark.map((name) => <PebbleIcon key={name} name={name} size={24} still />)
              ) : (
                <span className="tc-tour-glyph">
                  <FocusGlyph size={20} />
                </span>
              )}
            </div>
          )}

          <div className="tc-tour-copy">
            <h3 className="tc-tour-title">{current.title}</h3>
            <p className="tc-tour-body">{current.body}</p>
          </div>

          {current.keys && (
            <div className="tc-tour-keys">
              {current.keys.map((k) => (
                <span key={k.combo} className="tc-tour-key">
                  <span className="tc-tour-caps">
                    {keyCaps(k.combo).map((cap, i) => (
                      <Kbd key={`${cap}-${i}`}>{cap}</Kbd>
                    ))}
                  </span>
                  <span className="tc-tour-key-label">{k.label}</span>
                </span>
              ))}
            </div>
          )}

          {current.hasWalkthroughBtn && (
            <button
              type="button"
              className="tc-tour-video-btn"
              onClick={() => openWalkthrough()}
            >
              <span className="tc-tour-video-play">
                <Play size={11} />
              </span>
              <span>Watch the 60-second walkthrough</span>
            </button>
          )}
        </div>

        <div className="tc-tour-foot">
          <div className="tc-tour-progress" role="group" aria-label="Tour progress">
            {TOUR_STOPS.map((stop, idx) => (
              <button
                key={stop.id}
                type="button"
                tabIndex={-1}
                className="tc-tour-seg"
                data-state={idx === step ? "current" : idx < step ? "done" : "todo"}
                onClick={() => setStep(idx)}
                aria-label={`Jump to step ${idx + 1}: ${stop.title}`}
              />
            ))}
          </div>
          <span className="tc-tour-counter">
            {step + 1}/{SPOTLIGHT_TOUR_STEP_COUNT}
          </span>
          {step > 0 && (
            <button
              type="button"
              className="tc-tour-back"
              onClick={() => setStep(step - 1)}
              aria-label="Back"
              title="Back"
            >
              <ArrowLeft size={14} />
            </button>
          )}
          <button
            type="button"
            className="tc-tour-next"
            onClick={() => {
              if (isLast) {
                closeAndStart();
              } else {
                setStep(step + 1);
              }
            }}
          >
            <span>{isLast ? "Start working" : "Next"}</span>
            <ArrowRight size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}
