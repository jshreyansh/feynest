import { useEffect, useState } from "react";
import { Clock, Lock, Pin, PinOff } from "lucide-react";
import type { SurfaceLifecycleState } from "../../shared/surface-lease";
import { formatSurfaceAge } from "./surfaceLeaseStore";
import "./surfaces.css";

/**
 * Shared Quiet Surface paper sheet & stale badge for both `BrowserCard` and
 * `ArtifactTileNode` (Featherweight Feynest Wave 1 — Track T6).
 *
 * - Renders crisp 100%-opacity `feynest-paper://` (or artifact thumbnail)
 *   snapshots without dimming or blocking content with modal cards.
 * - Renders a clean redacted placeholder whenever capture was blocked by
 *   `secretLocks` or an active auth flow (never leaks credentials).
 * - Shows a quiet bottom-right stale snapshot pill ONLY in `"paper"` state
 *   (not `"frozen"`, which is up-to-date in memory).
 */
export interface SurfacePaperOverlayProps {
  state: SurfaceLifecycleState;
  title: string;
  paperUrl: string | null;
  capturedAt: number | null;
  redactedReason?: string | null;
  kind: "browser" | "artifact";
  onWakeClick: () => void;
  onPointerEnter?: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerMove?: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPointerLeave?: () => void;
}

export function SurfacePaperOverlay({
  state,
  title,
  paperUrl,
  capturedAt,
  redactedReason,
  kind,
  onWakeClick,
  onPointerEnter,
  onPointerMove,
  onPointerLeave,
}: SurfacePaperOverlayProps) {
  const [hovered, setHovered] = useState(false);
  const [imgBroken, setImgBroken] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setImgBroken(false);
  }, [paperUrl]);

  useEffect(() => {
    if (state !== "paper" || !capturedAt) return;
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [state, capturedAt]);

  const showImage = !redactedReason && !!paperUrl && !imgBroken;
  const ageLabel = formatSurfaceAge(capturedAt, now);
  const isWaking = state === "waking";
  const isPaper = state === "paper";

  return (
    <button
      type="button"
      className="lp-paper-overlay"
      data-paper-overlay={kind}
      data-paper-state={state}
      data-redacted={redactedReason ? "true" : undefined}
      aria-label={isWaking ? `Waking ${title}` : `Wake ${title}`}
      onClick={(e) => {
        e.stopPropagation();
        onWakeClick();
      }}
      onPointerEnter={(e) => {
        setHovered(true);
        onPointerEnter?.(e);
      }}
      onPointerMove={onPointerMove}
      onPointerLeave={() => {
        setHovered(false);
        onPointerLeave?.();
      }}
    >
      {showImage ? (
        <img
          src={paperUrl}
          alt=""
          className="lp-paper-img"
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setImgBroken(true)}
        />
      ) : (
        <div className="lp-paper-placeholder">
          <span className="lp-paper-placeholder-icon" aria-hidden="true">
            {redactedReason ? (
              <Lock size={14} strokeWidth={1.75} />
            ) : (
              <Clock size={14} strokeWidth={1.75} />
            )}
          </span>
          <span className="lp-paper-placeholder-title">{title}</span>
          <span className="lp-paper-placeholder-sub">
            {redactedReason
              ? "Protected view · Click to resume"
              : isWaking
                ? "Waking page…"
                : "Paused snapshot · Click to resume"}
          </span>
        </div>
      )}

      {isWaking && <span className="lp-waking-bar" aria-hidden="true" />}

      {isPaper && (
        <span
          className="lp-stale-pill"
          data-offset={kind === "artifact" ? "artifact" : undefined}
          title={redactedReason ? "Protected view · click to resume" : "Saved snapshot · hover or click to wake"}
        >
          {redactedReason ? (
            <Lock size={11} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Clock size={11} strokeWidth={1.75} aria-hidden="true" />
          )}
          <span>{hovered ? "Wake" : redactedReason ? "Protected" : ageLabel}</span>
        </span>
      )}
    </button>
  );
}

/**
 * Quiet monochrome Pin-live toggle for `BrowserCard` and `ArtifactTileNode`
 * headers. Uses Lucide `Pin` / `PinOff` (stroke 1.75, semantic tokens only).
 */
export function PinLiveButton({
  pinned,
  onToggle,
  className,
}: {
  pinned: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const label = pinned ? "Unpin live" : "Pin live";
  return (
    <button
      type="button"
      className={className ? `lp-pin-btn ${className}` : "lp-pin-btn"}
      data-surface-pin-live={pinned ? "true" : "false"}
      aria-pressed={pinned}
      aria-label={label}
      title={pinned ? "Pinned live · click to allow pausing" : "Pin live · keep page running"}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      {pinned ? (
        <Pin size={13} strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <PinOff size={13} strokeWidth={1.75} aria-hidden="true" />
      )}
    </button>
  );
}
