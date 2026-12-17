import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { BrowserCard } from "../components/BrowserCard";
import { useCanvasStore } from "../stores/canvasStore";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { usePreferencesStore } from "../stores/preferencesStore";
import { updateBrowserCardInScene } from "../actions/sceneCardActions";
import { CardResizeZones } from "./CardResizeZones";

/** A browser tile's smallest size: room for its address bar and a page. */
const BROWSER_MIN = { w: 400, h: 200 };

export function CanvasCardLayer() {
  const viewport = useCanvasStore((state) => state.viewport);
  const isAnimating = useCanvasStore((state) => state.isAnimating);
  const browserCardMap = useBrowserCardStore((state) => state.cards);
  const browserCards = useMemo(
    () => Object.values(browserCardMap),
    [browserCardMap],
  );
  // Tiles laid over the workdesk view's tab and panels (T7, T-111): where
  // each goes in this layer's scaled space so that, scaled back by 1/scale,
  // it lands on its rectangle at 100%.
  const projections = useWorkdeskViewStore((state) => state.projections);
  const projecting = Object.keys(projections).length > 0;
  // Under the grid view only the ones laid over a tab or panel show.
  const gridMode = useWorkdeskViewStore((state) => state.mode === "grid");
  const layerRef = useRef<HTMLDivElement>(null);
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    if (!projecting || !layerRef.current) return;
    const box = layerRef.current.getBoundingClientRect();
    setOrigin((prev) => (prev && prev.x === box.left && prev.y === box.top ? prev : { x: box.left, y: box.top }));
  }, [projections, projecting]);
  const projectedLayout = (cardId: string): CSSProperties | undefined => {
    const projection = projections[cardId];
    if (!projection || !origin) return undefined;
    const { x, y, w, h } = projection.rect;
    const s = viewport.scale;
    // Shaped like the panel where it meets it: its curve in the panel's
    // corners, and no border of its own along the panel's edges.
    const fit = projection.fit;
    const line = (flush: boolean | undefined) => (flush ? 0 : 1);
    return {
      left: (x - origin.x - viewport.x) / s,
      top: (y - origin.y - viewport.y) / s,
      width: w,
      height: h,
      transform: `scale(${1 / s})`,
      transformOrigin: "0 0",
      borderRadius: fit ? fit.radii.map((r) => `${r}px`).join(" ") : 0,
      cornerShape: "squircle",
      borderTopWidth: line(fit?.edges.top),
      borderRightWidth: line(fit?.edges.right),
      borderBottomWidth: line(fit?.edges.bottom),
      borderLeftWidth: line(fit?.edges.left),
    } as CSSProperties;
  };

  if (browserCards.length === 0) {
    return null;
  }

  return (
    <div
      ref={layerRef}
      id="canvas-card-layer"
      className="absolute inset-0"
      // Above the wires and drawings while a tile is laid over the grid.
      style={{ pointerEvents: "none", ...(projecting ? { zIndex: 5 } : {}) }}
    >
      <div
        style={{
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
          transformOrigin: "0 0",
          willChange: isAnimating ? "transform" : undefined,
        }}
      >
        {browserCards.map((card) => {
          const layout = projectedLayout(card.id);
          return (
            <div
              key={card.id}
              // Hovering the tile shows its resize corners (index.css).
              className="tc-resize-host"
              style={{
                pointerEvents: "auto",
                ...(layout ? { position: "relative", zIndex: 1 } : {}),
                ...(gridMode && !layout ? { visibility: "hidden" } : {}),
              }}
              data-record-node={`browser:${card.id}`}
            >
              <BrowserCard card={card} projectedLayout={layout} />
              {!layout && (
                <CardResizeZones
                  rect={{ x: card.x, y: card.y, w: card.w, h: card.h }}
                  zoom={viewport.scale}
                  min={BROWSER_MIN}
                  onResize={(next) => updateBrowserCardInScene(card.id, next)}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
