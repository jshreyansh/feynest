import { useEffect } from "react";
import { dismissSpotlight, useCanvasGuideStore } from "./canvasGuide";

/**
 * Clicky-inspired canvas spotlight + directional agent pointer + floating callout.
 * Lives inside BoardLayer's top canvas layer (world coordinates), scaling the
 * pointer & callout with `var(--inv)` so they remain crisp at any zoom level.
 */
export function CanvasSpotlight() {
  const spotlight = useCanvasGuideStore((s) => s.spotlight);

  useEffect(() => {
    if (!spotlight) return;
    const onPointerDown = (e: PointerEvent) => {
      // Clicking the tour bar keeps the spotlight alive; interacting with the canvas dismisses it.
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest("[data-canvas-tour-bar]")) return;
      dismissSpotlight();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [spotlight?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!spotlight) return null;

  const { rect, color, authorName, callout, key } = spotlight;
  const pad = 10;

  return (
    <div
      key={key}
      className="tc-bd-spotlight-wrap"
      aria-hidden="true"
      style={{ "--c": color } as React.CSSProperties}
    >
      <div
        className="tc-bd-spotlight-ring"
        style={{
          left: rect.x - pad,
          top: rect.y - pad,
          width: rect.w + pad * 2,
          height: rect.h + pad * 2,
        }}
      />
      <div
        className="tc-bd-guide-pointer"
        style={{
          left: rect.x + rect.w / 2,
          top: rect.y - pad,
        }}
      >
        <div className="tc-bd-guide-callout">
          <span className="tc-bd-guide-author">{authorName}</span>
          <span className="tc-bd-guide-text">{callout}</span>
        </div>
        <svg className="tc-bd-guide-arrow" width="18" height="18" viewBox="0 0 18 18">
          <path d="M9 16L3 5.5l6 2.2 6-2.2z" />
        </svg>
      </div>
    </div>
  );
}
