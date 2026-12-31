import { useRef, useState } from "react";
import { contextSizeLevel, formatContextTokens } from "../../shared/context-size";
import { useT } from "../i18n/useT";
import { useDismissLayer } from "./ui/dismissStack";

/**
 * T-16: a quiet chip once an agent's context is large, a stronger one past
 * the second level. It says why size matters and offers Compact now and
 * Start fresh. Unknown size shows nothing: a number here is always the
 * provider's own reading, never a guess.
 */
export function ContextSizeChip({
  used,
  placement,
  compactBlocked,
  onCompact,
  freshHint,
  onStartFresh,
  onContinueElsewhere,
  responsive,
}: {
  used: number | null | undefined;
  placement: "above" | "below";
  /** Why Compact now can't run yet; null when it can. */
  compactBlocked: string | null;
  /** Resolves to a problem to show, or null when it was asked. Absent: not offered. */
  onCompact?: () => Promise<string | null>;
  freshHint: string;
  onStartFresh?: () => void;
  onContinueElsewhere?: () => void;
  /** Progressively compacts ("274k") then hides in narrow containers so siblings never scramble. */
  responsive?: "composer" | "tile";
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useDismissLayer({
    open,
    onDismiss: () => setOpen(false),
    containerRef,
    triggerRef,
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
  });
  const level = contextSizeLevel(used);
  if (!level || level === "normal" || typeof used !== "number") return null;
  const strong = level === "very_large";
  const size = formatContextTokens(used);
  const color = strong ? "var(--status-warn-ink)" : "var(--text-muted)";
  const compact = async () => {
    if (!onCompact) return;
    setBusy(true);
    try {
      const problem = await onCompact();
      setNote(problem ?? t.context_compact_asked);
      if (!problem) setOpen(false);
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const hideChipClass = responsive === "composer" ? "@max-[430px]:hidden" : responsive === "tile" ? "@max-[420px]:hidden" : "";
  return (
    <span
      className={`nodrag relative flex shrink-0 ${hideChipClass}`}
      data-context-size={level}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        className="flex h-6 items-center gap-1 rounded-[var(--radius-ctrl)] px-1.5 text-[length:var(--text-xs)] tabular-nums whitespace-nowrap transition-colors duration-quick hover:bg-[var(--fill-hover)]"
        style={{
          color,
          border: strong ? "1px solid color-mix(in srgb, var(--status-warn-ink) 45%, transparent)" : "1px solid transparent",
          background: strong ? "var(--status-warn-soft)" : undefined,
        }}
        aria-expanded={open}
        aria-label={`${t.context_size_title(size)}. ${t.context_size_why}`}
        title={`${t.context_size_title(size)}\n${t.context_size_why}`}
        onClick={(e) => { e.stopPropagation(); setNote(null); setOpen((v) => !v); }}
      >
        <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: strong ? "var(--status-warn-ink)" : "var(--text-muted)", opacity: strong ? 1 : 0.7 }} />
        {responsive === "composer" ? (
          <>
            <span className="@max-[560px]:hidden">{t.context_size_label(size)}</span>
            <span className="hidden @max-[560px]:inline">{size}</span>
          </>
        ) : responsive === "tile" ? (
          <>
            <span className="@max-[580px]:hidden">{t.context_size_label(size)}</span>
            <span className="hidden @max-[580px]:inline">{size}</span>
          </>
        ) : (
          t.context_size_label(size)
        )}
      </button>
      {open && (
        <div
          ref={containerRef}
          role="dialog"
          aria-label={t.context_size_title(size)}
          className={`tc-float absolute right-0 z-[var(--z-menu)] flex w-[260px] flex-col gap-2 p-3 text-left ${placement === "above" ? "bottom-full mb-2" : "top-full mt-2"}`}
          onClick={(e) => e.stopPropagation()}
        >
          <span className="text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">{t.context_size_title(size)}</span>
          <span className="text-[length:var(--text-xs)] leading-snug text-[var(--text-secondary)]">{t.context_size_why}</span>
          {strong && <span className="text-[length:var(--text-xs)] leading-snug" style={{ color: "var(--status-warn-ink)" }}>{t.context_size_strong}</span>}
          {onCompact && (
            <button
              type="button"
              className="tc-rail-btn h-7 px-1.5 text-[length:var(--text-sm)] text-[var(--text-primary)]"
              disabled={busy || compactBlocked !== null}
              title={compactBlocked ?? undefined}
              onClick={() => void compact()}
            >
              {t.context_compact_now}
            </button>
          )}
          {onCompact && compactBlocked && <span className="text-[length:var(--text-xs)] leading-snug text-[var(--text-muted)]">{compactBlocked}</span>}
          {onStartFresh && (
            <>
              <button
                type="button"
                className="tc-rail-btn h-7 px-1.5 text-[length:var(--text-sm)] text-[var(--text-primary)]"
                onClick={() => { setOpen(false); onStartFresh(); }}
              >
                {t.context_start_fresh}
              </button>
              <span className="text-[length:var(--text-xs)] leading-snug text-[var(--text-muted)]">{freshHint}</span>
            </>
          )}
          {onContinueElsewhere && (
            <button
              type="button"
              className="tc-rail-btn h-7 px-1.5 text-[length:var(--text-sm)] text-[var(--text-primary)]"
              onClick={() => { setOpen(false); onContinueElsewhere(); }}
            >
              {t.cbar.elsewhere}
            </button>
          )}
          {note && <span className="text-[length:var(--text-xs)] leading-snug text-[var(--text-secondary)]" role="status">{note}</span>}
        </div>
      )}
    </span>
  );
}
