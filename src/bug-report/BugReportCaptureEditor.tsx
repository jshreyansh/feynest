import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { Eye, Lock, RotateCcw } from "lucide-react";
import type { CaptureRect } from "../../shared/bug-report";
import {
  clampMarkBox,
  type MarkBox,
  type MarkPoint,
  type VisualMark,
} from "../../shared/mark";
import { Button } from "../components/ui/parts";
import {
  isCoverLocked,
  liftCoverMark,
  moveCoverMark,
  resizeCoverMark,
  type CircleMark,
  type CoverMark,
} from "./bugReportStore";
import "./bugReport.css";

export {
  isCoverLocked,
  liftCoverMark,
  moveCoverMark,
  resizeCoverMark,
  type CircleMark,
  type CoverMark,
};

const KEYBOARD_STEP = 0.02;

function makeMarkId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function pointsToSvgPolyline(points: readonly MarkPoint[]): string {
  return points.map((p) => `${(p.x * 1000).toFixed(1)},${(p.y * 1000).toFixed(1)}`).join(" ");
}

function coverLabel(mark: CoverMark): string {
  if (isCoverLocked(mark)) return mark.label ?? "Locked";
  if (mark.label) return mark.label;
  switch (mark.why) {
    case "typed":
      return "Covered · Input";
    case "page":
      return "Covered · Page";
    case "you":
      return "Covered";
    default:
      return "Covered · Content";
  }
}

export interface BugReportCaptureEditorProps {
  previewUrl: string;
  marks: VisualMark[];
  mode: "covers" | "circle";
  onModeChange: (mode: "covers" | "circle") => void;
  onChangeMarks: (nextMarks: VisualMark[]) => void;
  onExitEdit?: () => void;
  busy?: boolean;
}

export function BugReportCaptureEditor({
  previewUrl,
  marks,
  mode,
  onModeChange,
  onChangeMarks,
  onExitEdit,
  busy = false,
}: BugReportCaptureEditorProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [liftedCovers, setLiftedCovers] = useState<CoverMark[]>([]);
  const [announcement, setAnnouncement] = useState("");
  const [dragBox, setDragBox] = useState<MarkBox | null>(null);
  const dragOriginRef = useRef<MarkPoint | null>(null);
  const [activeCircle, setActiveCircle] = useState<MarkPoint[] | null>(null);

  const normalizedPoint = (e: ReactPointerEvent<HTMLElement>): MarkPoint | null => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (busy || e.button !== 0) return;
    // Ignore pointer downs on existing cover controls when in covers mode.
    if (mode === "covers" && (e.target as HTMLElement).closest("[data-cover-box]")) return;

    const pt = normalizedPoint(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);

    if (mode === "circle") {
      setActiveCircle([pt]);
    } else {
      setSelectedIdx(null);
      dragOriginRef.current = pt;
      setDragBox({ x: pt.x, y: pt.y, w: 0, h: 0 });
    }
  };

  const handleStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const pt = normalizedPoint(e);
    if (!pt) return;

    if (mode === "circle" && activeCircle) {
      const last = activeCircle[activeCircle.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.006) {
        setActiveCircle([...activeCircle, pt]);
      }
      return;
    }

    if (mode === "covers" && dragOriginRef.current) {
      const o = dragOriginRef.current;
      setDragBox(
        clampMarkBox({
          x: Math.min(o.x, pt.x),
          y: Math.min(o.y, pt.y),
          w: Math.abs(pt.x - o.x),
          h: Math.abs(pt.y - o.y),
        }),
      );
    }
  };

  const handleStagePointerUp = () => {
    if (mode === "circle" && activeCircle) {
      const pts = activeCircle;
      setActiveCircle(null);
      if (pts.length >= 3) {
        const next: VisualMark = { id: makeMarkId("cir"), kind: "circle", points: pts };
        onChangeMarks([...marks, next]);
        setAnnouncement("Added circle highlight.");
      }
      return;
    }

    if (mode === "covers" && dragOriginRef.current) {
      const box = dragBox;
      dragOriginRef.current = null;
      setDragBox(null);
      if (box && box.w >= 0.02 && box.h >= 0.02) {
        const next: CoverMark = {
          id: makeMarkId("cov"),
          kind: "cover",
          box: clampMarkBox(box),
          why: "you",
          label: "Covered",
        };
        const updated = [...marks, next];
        onChangeMarks(updated);
        setSelectedIdx(updated.length - 1);
        setAnnouncement("Added cover box.");
      }
    }
  };

  const handleLiftCover = (idx: number) => {
    if (busy) return;
    const res = liftCoverMark(marks, idx);
    if (res.refusedLocked) {
      setAnnouncement("Protected cover cannot be lifted.");
      return;
    }
    if (res.lifted) {
      setLiftedCovers((prev) => [...prev, res.lifted!]);
      setSelectedIdx(null);
      onChangeMarks(res.marks);
      setAnnouncement(`Lifted ${coverLabel(res.lifted)}.`);
    }
  };

  const handleRestoreCover = (cover: CoverMark, liftedIdx: number) => {
    if (busy) return;
    setLiftedCovers((prev) => prev.filter((_, i) => i !== liftedIdx));
    onChangeMarks([...marks, cover]);
    setAnnouncement(`Restored ${coverLabel(cover)}.`);
  };

  const handleUndoCircle = () => {
    if (busy) return;
    const lastCircleIdx = marks.map((m) => m.kind).lastIndexOf("circle");
    if (lastCircleIdx < 0) return;
    onChangeMarks(marks.filter((_, i) => i !== lastCircleIdx));
    setAnnouncement("Removed last circle highlight.");
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setSelectedIdx(null);
      setDragBox(null);
      setActiveCircle(null);
      onExitEdit?.();
      setAnnouncement("Exited screenshot editor.");
      return;
    }

    if (selectedIdx === null) return;
    const target = marks[selectedIdx];
    if (!target || target.kind !== "cover") return;

    if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      handleLiftCover(selectedIdx);
      return;
    }

    const isArrow =
      e.key === "ArrowLeft" ||
      e.key === "ArrowRight" ||
      e.key === "ArrowUp" ||
      e.key === "ArrowDown";
    if (!isArrow) return;

    e.preventDefault();
    if (isCoverLocked(target)) {
      setAnnouncement("Protected cover cannot be moved or resized.");
      return;
    }

    const dx = e.key === "ArrowRight" ? KEYBOARD_STEP : e.key === "ArrowLeft" ? -KEYBOARD_STEP : 0;
    const dy = e.key === "ArrowDown" ? KEYBOARD_STEP : e.key === "ArrowUp" ? -KEYBOARD_STEP : 0;
    if (e.shiftKey) {
      onChangeMarks(resizeCoverMark(marks, selectedIdx, dx, dy));
      setAnnouncement("Resized cover box.");
    } else {
      onChangeMarks(moveCoverMark(marks, selectedIdx, dx, dy));
      setAnnouncement("Moved cover box.");
    }
  };

  const circleCount = marks.filter((m) => m.kind === "circle").length;

  return (
    <div className="tc-br-editor">
      <div
        ref={stageRef}
        role="region"
        aria-label="Screenshot cover and circle editor"
        tabIndex={0}
        data-mode={mode}
        className="tc-br-stage"
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onKeyDown={handleKeyDown}
      >
        <img
          src={previewUrl}
          alt="Covered screenshot preview"
          draggable={false}
          className="tc-br-stage-img"
        />

        {/* Cover rectangles */}
        {marks.map((mark, idx) => {
          if (mark.kind !== "cover") return null;
          const locked = isCoverLocked(mark);
          const selected = selectedIdx === idx;
          const label = coverLabel(mark);
          return (
            <div
              key={mark.id ?? `cov-${idx}`}
              data-cover-box="true"
              data-locked={locked ? "true" : undefined}
              data-selected={selected ? "true" : undefined}
              role="button"
              tabIndex={0}
              aria-label={locked ? `${label} (locked, cannot be lifted)` : `${label}. Select to move or press Delete to lift.`}
              aria-disabled={locked || undefined}
              className="tc-br-cover"
              style={{
                left: `${mark.box.x * 100}%`,
                top: `${mark.box.y * 100}%`,
                width: `${mark.box.w * 100}%`,
                height: `${mark.box.h * 100}%`,
                pointerEvents: mode === "circle" ? "none" : "auto",
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (locked) {
                  setAnnouncement("Protected cover cannot be lifted.");
                  return;
                }
                setSelectedIdx(idx);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                handleLiftCover(idx);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (locked) setAnnouncement("Protected cover cannot be lifted.");
                  else setSelectedIdx(idx);
                }
              }}
            >
              <span className="tc-br-cover-pill">
                {locked && <Lock size={10} strokeWidth={1.75} aria-hidden="true" />}
                <span>{label}</span>
              </span>
              {!locked && (
                <button
                  type="button"
                  className="tc-br-cover-lift"
                  aria-label={`Lift ${label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleLiftCover(idx);
                  }}
                >
                  <Eye size={10} strokeWidth={1.75} aria-hidden="true" />
                  <span>Lift</span>
                </button>
              )}
            </div>
          );
        })}

        {/* Active drag cover box preview */}
        {dragBox && dragBox.w > 0.005 && dragBox.h > 0.005 && (
          <div
            aria-hidden="true"
            className="tc-br-drag-preview"
            style={{
              left: `${dragBox.x * 100}%`,
              top: `${dragBox.y * 100}%`,
              width: `${dragBox.w * 100}%`,
              height: `${dragBox.h * 100}%`,
            }}
          />
        )}

        {/* Freehand red circle annotations */}
        <svg
          aria-hidden="true"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          className="tc-br-svg-overlay"
        >
          {marks.map((mark, idx) =>
            mark.kind === "circle" && mark.points.length >= 2 ? (
              <polyline
                key={mark.id ?? `cir-${idx}`}
                points={pointsToSvgPolyline(mark.points)}
                fill="none"
                stroke="var(--status-err)"
                strokeWidth="7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : null,
          )}
          {activeCircle && activeCircle.length >= 2 && (
            <polyline
              points={pointsToSvgPolyline(activeCircle)}
              fill="none"
              stroke="var(--status-err)"
              strokeWidth="7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
        </svg>
      </div>

      <div className="tc-br-editor-meta">
        <span>
          {mode === "circle"
            ? "Draw a circle around what's broken. Press Esc to stop."
            : "Drag to add a cover. Click a cover to select (arrows move, Shift+arrows resize, Lift uncovers)."}
        </span>
        {circleCount > 0 && (
          <Button
            tone="quiet"
            size="sm"
            disabled={busy}
            leading={<RotateCcw size={12} strokeWidth={1.75} aria-hidden="true" />}
            onClick={handleUndoCircle}
          >
            Undo circle
          </Button>
        )}
      </div>

      {liftedCovers.length > 0 && (
        <div className="tc-br-lifted-row">
          <span className="tc-br-disclosure-meta">Lifted covers:</span>
          {liftedCovers.map((cov, i) => (
            <Button
              key={cov.id ?? `lifted-${i}`}
              tone="quiet"
              size="sm"
              disabled={busy}
              onClick={() => {
                onModeChange("covers");
                handleRestoreCover(cov, i);
              }}
            >
              Re-cover {coverLabel(cov).replace(/^Covered\s*·\s*/i, "")}
            </Button>
          ))}
        </div>
      )}

      <span className="tc-br-sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}

/**
 * Measures visible sensitive surfaces inside `area` so user content starts covered by default.
 * Locked sign-in surfaces receive `locked: true` and cannot be lifted.
 */
export function collectDefaultCoversForArea(area: CaptureRect): VisualMark[] {
  if (typeof document === "undefined" || area.width <= 0 || area.height <= 0) {
    return [];
  }
  const selectors: Array<{ selector: string; why: CoverMark["why"]; label: string; locked?: boolean }> = [
    { selector: "[data-signin-locked], [data-blind-signin]", why: "locked", label: "Sign-in", locked: true },
    { selector: "webview, [data-browser-card]", why: "page", label: "Browser page" },
    { selector: ".xterm, [data-terminal-body]", why: "content", label: "Terminal" },
    { selector: "[data-chat-messages], [data-chat-transcript]", why: "content", label: "Chat messages" },
    { selector: "[data-file-content], .cm-editor", why: "content", label: "File contents" },
    { selector: "textarea, input:not([type='button']):not([type='submit']):not([type='hidden'])", why: "typed", label: "Typed input" },
  ];

  const covers: CoverMark[] = [];
  const seen = new Set<Element>();

  for (const spec of selectors) {
    for (const el of document.querySelectorAll(spec.selector)) {
      if (seen.has(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 4 || r.height <= 4) continue;
      const x1 = Math.max(area.x, r.left);
      const y1 = Math.max(area.y, r.top);
      const x2 = Math.min(area.x + area.width, r.right);
      const y2 = Math.min(area.y + area.height, r.bottom);
      if (x2 - x1 <= 6 || y2 - y1 <= 6) continue;
      seen.add(el);
      covers.push({
        id: makeMarkId("auto"),
        kind: "cover",
        why: spec.why,
        locked: spec.locked,
        label: spec.label,
        box: clampMarkBox({
          x: (x1 - area.x) / area.width,
          y: (y1 - area.y) / area.height,
          w: (x2 - x1) / area.width,
          h: (y2 - y1) / area.height,
        }),
      });
    }
  }

  // If no sensitive surface was classified, default-cover the main content region so work starts protected.
  if (covers.length === 0) {
    covers.push({
      id: makeMarkId("auto"),
      kind: "cover",
      why: "content",
      label: "Work area",
      box: { x: 0.04, y: 0.12, w: 0.92, h: 0.8 },
    });
  }

  return covers;
}

/**
 * Full-window area/tile screenshot picker rendered at `--z-capture`.
 * Hover a tile and click to capture it, or drag any area. Escape cancels.
 */
export function BugReportAreaPicker({
  onDone,
}: {
  onDone: (result: { area: CaptureRect; covers: VisualMark[] } | null) => void;
}) {
  const [hover, setHover] = useState<DOMRect | null>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const layerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onDone(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onDone]);

  const tileAt = (x: number, y: number): DOMRect | null => {
    for (const el of document.elementsFromPoint(x, y)) {
      if (layerRef.current?.contains(el)) continue;
      const node = (el as HTMLElement).closest?.("[data-record-node], .react-flow__node, .tc-pane");
      if (node) return node.getBoundingClientRect();
    }
    return null;
  };

  const box = drag
    ? {
        left: Math.min(drag.x0, drag.x1),
        top: Math.min(drag.y0, drag.y1),
        width: Math.abs(drag.x1 - drag.x0),
        height: Math.abs(drag.y1 - drag.y0),
      }
    : hover
      ? { left: hover.left, top: hover.top, width: hover.width, height: hover.height }
      : null;

  return createPortal(
    <div
      ref={layerRef}
      role="dialog"
      aria-label="Choose screenshot area"
      data-has-box={box ? "true" : undefined}
      className="tc-br-picker-layer"
      onPointerMove={(e) => {
        if (drag) setDrag({ ...drag, x1: e.clientX, y1: e.clientY });
        else setHover(tileAt(e.clientX, e.clientY));
      }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY });
      }}
      onPointerUp={(e) => {
        const d = drag;
        setDrag(null);
        let area: CaptureRect | null = null;
        if (d && Math.abs(d.x1 - d.x0) > 8 && Math.abs(d.y1 - d.y0) > 8) {
          area = {
            x: Math.round(Math.min(d.x0, d.x1)),
            y: Math.round(Math.min(d.y0, d.y1)),
            width: Math.round(Math.abs(d.x1 - d.x0)),
            height: Math.round(Math.abs(d.y1 - d.y0)),
          };
        } else {
          const tile = tileAt(e.clientX, e.clientY);
          if (tile) {
            area = {
              x: Math.round(tile.left),
              y: Math.round(tile.top),
              width: Math.round(tile.width),
              height: Math.round(tile.height),
            };
          }
        }
        if (!area) {
          onDone(null);
          return;
        }
        const covers = collectDefaultCoversForArea(area);
        onDone({ area, covers });
      }}
    >
      {box && <div aria-hidden="true" className="tc-br-picker-box" style={box} />}
      <div className="tc-br-picker-hint">
        Click a tile or drag an area to capture · Private content starts covered · Esc to cancel
      </div>
    </div>,
    document.body,
  );
}
