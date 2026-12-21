import { useEffect } from "react";
import { Check, ChevronLeft, ChevronRight, ExternalLink, MessageSquare, Pause, Play, X } from "lucide-react";
import { useChatDockStore } from "../stores/chatDockStore";
import { useLeftChromeInset } from "../stores/chromeLayout";
import { PILL_GLASS, useComposerBottomOffset } from "../toolbar/pillChrome";
import {
  dismissCanvasTour,
  focusCanvasNode,
  jumpCanvasTour,
  stepCanvasTour,
  toggleTourPlay,
  useCanvasGuideStore,
} from "./canvasGuide";

/**
 * Floating Guided Walkthrough Bar (SwishX-inspired).
 * Owns bottom-center while active (WorkspaceManagerPill yields automatically),
 * centred over the visible canvas right of any docked panels.
 */
export function CanvasTourBar() {
  const tour = useCanvasGuideStore((s) => s.tour);
  const bottomOffset = useComposerBottomOffset();
  const leftInset = useLeftChromeInset();
  const chatOpen = useChatDockStore((s) => s.open);
  const toggleChat = useChatDockStore((s) => s.toggle);

  useEffect(() => {
    if (!tour) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        dismissCanvasTour();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepCanvasTour(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepCanvasTour(-1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [tour?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!tour) return null;

  const stop = tour.stops[tour.index];
  if (!stop) return null;

  const total = tour.stops.length;
  const canPrev = tour.index > 0;
  const canNext = tour.index < total - 1;
  const canOpen =
    stop.kind === "note" ||
    stop.kind === "file" ||
    stop.kind === "terminal" ||
    stop.kind === "browser";

  return (
    <div
      data-canvas-tour-bar=""
      data-playing={tour.playing ? "true" : "false"}
      role="region"
      aria-label={tour.title}
      className={`tc-enter-fade-up fixed z-[calc(var(--z-chrome)+10)] w-[min(492px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-2xl px-4 py-3 ${PILL_GLASS}`}
      style={{
        bottom: bottomOffset,
        left: `calc(${leftInset}px + (100vw - ${leftInset}px) / 2)`,
      }}
    >
      {tour.playing && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[2.5px] bg-[color-mix(in_srgb,var(--border)_45%,transparent)]">
          <div
            key={`${tour.id}-${tour.index}-${tour.playTick}`}
            className="tc-tour-progress h-full origin-left"
            style={{
              background: tour.color,
              animationDuration: `${tour.autoAdvanceMs}ms`,
            }}
          />
        </div>
      )}
      <div className="flex items-center gap-2">
        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ background: tour.color, boxShadow: `0 0 7px ${tour.color}` }}
        />
        <span className="truncate text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
          {tour.authorName} · {tour.title}
        </span>
        <span className="ml-auto shrink-0 rounded-full bg-[color-mix(in_srgb,var(--text-primary)_7%,transparent)] px-2 py-[2px] text-[10.5px] font-medium tabular-nums text-[var(--text-secondary)]">
          {tour.index + 1} / {total}
        </span>
        <button
          type="button"
          onClick={() => toggleChat()}
          title={chatOpen ? "Hide manager chat (⌘J)" : "Ask manager (⌘J)"}
          aria-label={chatOpen ? "Hide manager chat" : "Ask manager"}
          aria-pressed={chatOpen}
          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors ${
            chatOpen
              ? "bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] text-[var(--text-primary)]"
              : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <MessageSquare size={12.5} />
        </button>
        <button
          type="button"
          onClick={() => dismissCanvasTour()}
          title="Close walkthrough (Esc)"
          aria-label="Close walkthrough"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
        >
          <X size={13.5} />
        </button>
      </div>

      <div className="mt-1.5 flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            {stop.title}
          </div>
          {stop.note && (
            <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-[var(--text-secondary)]">
              {stop.note}
            </p>
          )}
        </div>
        {canOpen && (
          <button
            type="button"
            onClick={() =>
              focusCanvasNode({
                id: stop.id,
                kind: stop.kind,
                mode: "open",
              })
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_75%,transparent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-hover)] hover:bg-[var(--surface-hover)]"
            title="Open this item"
          >
            <ExternalLink size={11.5} />
            Open
          </button>
        )}
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!canPrev}
            onClick={() => stepCanvasTour(-1)}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_75%,transparent)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-hover)] hover:bg-[var(--surface-hover)] disabled:opacity-35"
            title="Previous stop (←)"
          >
            <ChevronLeft size={12.5} />
            Prev
          </button>
          {total > 1 && (
            <button
              type="button"
              onClick={() => toggleTourPlay()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11.5px] font-medium transition-colors"
              style={
                tour.playing
                  ? {
                      borderColor: `color-mix(in srgb, ${tour.color} 55%, var(--border))`,
                      background: `color-mix(in srgb, ${tour.color} 14%, var(--bg))`,
                      color: "var(--text-primary)",
                    }
                  : {
                      borderColor: "var(--border)",
                      background: "color-mix(in srgb, var(--bg) 75%, transparent)",
                      color: "var(--text-primary)",
                    }
              }
              title={tour.playing ? "Pause auto-play" : "Auto-play through stops"}
              aria-label={tour.playing ? "Pause auto-play" : "Auto-play tour"}
            >
              {tour.playing ? <Pause size={11.5} /> : <Play size={11.5} />}
              <span>{tour.playing ? "Pause" : "Auto"}</span>
            </button>
          )}
          {canNext ? (
            <button
              type="button"
              onClick={() => stepCanvasTour(1)}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border)] bg-[color-mix(in_srgb,var(--bg)_75%,transparent)] px-2 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-hover)] hover:bg-[var(--surface-hover)]"
              title="Next stop (→)"
            >
              Next
              <ChevronRight size={12.5} />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => dismissCanvasTour()}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--text-primary)] px-2.5 text-[11.5px] font-medium text-[var(--bg)] transition-opacity hover:opacity-90"
              title="Finish walkthrough (Esc)"
            >
              <Check size={12} />
              Done
            </button>
          )}
        </div>

        <div className="ml-auto flex items-center gap-1.5" role="tablist" aria-label="Walkthrough stops">
          {tour.stops.map((s, idx) => {
            const active = idx === tour.index;
            return (
              <button
                key={`${s.id}-${idx}`}
                type="button"
                role="tab"
                aria-selected={active}
                title={`${idx + 1}. ${s.title}`}
                onClick={() => jumpCanvasTour(idx)}
                className="h-1.5 rounded-full transition-all duration-150"
                style={{
                  width: active ? 18 : 6,
                  background: active ? tour.color : "var(--border-hover)",
                }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
