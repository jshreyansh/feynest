import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { BrowserCard } from "../components/BrowserCard";
import { useCanvasStore } from "../stores/canvasStore";
import { useBrowserCardStore } from "../stores/browserCardStore";
import { useSelectionStore } from "../stores/selectionStore";
import { updateBrowserCardInScene } from "../actions/sceneCardActions";
import { CardResizeZones } from "./CardResizeZones";
import { partitionBrowserCardsForMount, visibleWorldRect } from "./browserMountOrder";
import { selectDiscardCandidates, useBrowserDiscardStore } from "../stores/browserDiscardStore";
import { useBrowserTabStateStore } from "../stores/browserTabStateStore";
import { useBrowserDrivingStore } from "../browser/browserDriving";
import { captureBrowser } from "../workdesk/browserSnapshots";

/** A browser tile's smallest size: room for its address bar and a page. */
const BROWSER_MIN = { w: 400, h: 200 };
/** Delay between mounting each off-screen browser card so switches avoid a guest-process storm. */
const OFF_SCREEN_MOUNT_STAGGER_MS = 120;
/** How often the browser memory governor checks for idle off-screen cards to discard. */
const BROWSER_DISCARD_SWEEP_MS = 60_000;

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

  // Stagger mounting off-screen browser cards on workdesk switch so visible
  // tiles appear first instead of spawning N Chromium guest processes at once.
  const forcedAwake = useBrowserDiscardStore((s) => s.forcedAwake);
  const [admittedIds, setAdmittedIds] = useState<ReadonlySet<string>>(() => new Set());
  const priorityIds = useMemo(() => {
    const ids = new Set(Object.keys(projections));
    for (const id of Object.keys(forcedAwake)) ids.add(id);
    return ids;
  }, [projections, forcedAwake]);
  const partition = useMemo(
    () =>
      partitionBrowserCardsForMount({
        cards: browserCards,
        viewport,
        screenWidth: typeof window !== "undefined" ? window.innerWidth : 1440,
        screenHeight: typeof window !== "undefined" ? window.innerHeight : 900,
        projectedIds: priorityIds,
        alreadyMountedIds: admittedIds,
      }),
    [browserCards, viewport, priorityIds, admittedIds],
  );
  const activeMountedIds = useMemo(() => {
    const next = new Set(partition.immediate);
    for (const id of admittedIds) {
      if (id in browserCardMap) next.add(id);
    }
    return next;
  }, [partition.immediate, admittedIds, browserCardMap]);
  const activeMountedIdsRef = useRef(activeMountedIds);
  activeMountedIdsRef.current = activeMountedIds;

  const cardIdKey = useMemo(() => Object.keys(browserCardMap).sort().join("|"), [browserCardMap]);
  const projectedKey = useMemo(() => Object.keys(projections).sort().join("|"), [projections]);
  const immediateKey = useMemo(() => partition.immediate.join("|"), [partition.immediate]);

  // Prune discard store when cards are added or removed.
  useEffect(() => {
    useBrowserDiscardStore.getState().prune(new Set(Object.keys(browserCardMap)));
  }, [cardIdKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Wake any Grid-projected card that was discarded (without pinning forcedAwake).
  useEffect(() => {
    const store = useBrowserDiscardStore.getState();
    for (const id of Object.keys(projections)) {
      if (id in store.discarded) {
        store.wake(id, undefined, { force: false });
      }
    }
  }, [projectedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh activity timestamps for currently visible / priority cards.
  useEffect(() => {
    if (partition.immediate.length > 0) {
      useBrowserDiscardStore.getState().touchMany(partition.immediate);
    }
  }, [immediateKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Periodic LRU memory governor: discards idle off-screen `<webview>` guests
  // when live count exceeds BROWSER_SOFT_LIVE_LIMIT, preserving a JPEG thumbnail.
  // Keyed only on whether any browser cards exist so pan/zoom never resets the timer.
  const hasBrowserCards = browserCards.length > 0;
  useEffect(() => {
    if (!hasBrowserCards) return;
    const sweep = async () => {
      const cards = Object.values(useBrowserCardStore.getState().cards);
      const vp = useCanvasStore.getState().viewport;
      const viewState = useWorkdeskViewStore.getState();
      const projIds = new Set(Object.keys(viewState.projections));
      const screenW = typeof window !== "undefined" ? window.innerWidth : 1440;
      const screenH = typeof window !== "undefined" ? window.innerHeight : 900;
      const vRect = visibleWorldRect(vp, screenW, screenH);
      const visibleIds = new Set<string>();
      if (viewState.mode !== "grid") {
        for (const c of cards) {
          if (
            vRect.x < c.x + c.w &&
            vRect.x + vRect.w > c.x &&
            vRect.y < c.y + c.h &&
            vRect.y + vRect.h > c.y
          ) {
            visibleIds.add(c.id);
          }
        }
      }
      if (visibleIds.size > 0) {
        useBrowserDiscardStore.getState().touchMany(visibleIds);
      }
      const tabStates = useBrowserTabStateStore.getState().tabs;
      const audibleIds = new Set(
        Object.entries(tabStates)
          .filter(([, st]) => st.audible)
          .map(([id]) => id),
      );
      const driving = useBrowserDrivingStore.getState().byCard;
      const drivenIds = new Set(
        Object.entries(driving)
          .filter(([, st]) => Boolean(st.driver || st.held || st.asks.length > 0))
          .map(([id]) => id),
      );
      const discardState = useBrowserDiscardStore.getState();
      for (const id of Object.keys(discardState.forcedAwake)) drivenIds.add(id);
      const candidates = selectDiscardCandidates({
        cards,
        mountedIds: activeMountedIdsRef.current,
        visibleIds,
        projectedIds: projIds,
        audibleIds,
        drivenIds,
        discardedIds: new Set(Object.keys(discardState.discarded)),
        lastActiveAt: discardState.lastActiveAt,
        now: Date.now(),
      });
      for (const id of candidates) {
        const thumb = await captureBrowser(id).catch(() => null);
        // Re-check that the card didn't become projected or forced-awake during screenshot capture.
        const latestView = useWorkdeskViewStore.getState();
        const latestDiscard = useBrowserDiscardStore.getState();
        if (id in latestView.projections || id in latestDiscard.forcedAwake) continue;
        latestDiscard.discard(id, thumb);
      }
    };
    const timer = window.setInterval(() => void sweep(), BROWSER_DISCARD_SWEEP_MS);
    return () => window.clearInterval(timer);
  }, [hasBrowserCards]);

  // Drop stale ids when switching workdesks or closing cards, and promote
  // newly-visible/projected cards into the admitted set.
  useEffect(() => {
    setAdmittedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (id in browserCardMap) next.add(id);
        else changed = true;
      }
      for (const id of partition.immediate) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [browserCardMap, partition.immediate]);

  // Admit deferred off-screen browser cards one at a time.
  const nextDeferredId = partition.deferred[0] ?? null;
  useEffect(() => {
    if (!nextDeferredId) return;
    const timer = window.setTimeout(() => {
      setAdmittedIds((prev) => {
        if (prev.has(nextDeferredId)) return prev;
        const next = new Set(prev);
        next.add(nextDeferredId);
        return next;
      });
    }, OFF_SCREEN_MOUNT_STAGGER_MS);
    return () => window.clearTimeout(timer);
  }, [nextDeferredId]);

  const mountedBrowserCards = useMemo(
    () => browserCards.filter((card) => activeMountedIds.has(card.id)),
    [browserCards, activeMountedIds],
  );

  // Keep DOM order stable (reordering would reload Electron <webview> guests)
  // while elevating the most recently selected browser card via z-index.
  const selectedBrowserId = useSelectionStore((s) =>
    s.selectedItems.length === 1 &&
    s.selectedItems[0].type === "card" &&
    s.selectedItems[0].cardId.startsWith("browser:")
      ? s.selectedItems[0].cardId.slice("browser:".length)
      : null,
  );
  const [stackOrder, setStackOrder] = useState<string[]>([]);
  useEffect(() => {
    if (!selectedBrowserId || !(selectedBrowserId in browserCardMap)) return;
    setStackOrder((prev) =>
      prev[prev.length - 1] === selectedBrowserId
        ? prev
        : [...prev.filter((id) => id !== selectedBrowserId && id in browserCardMap), selectedBrowserId],
    );
  }, [selectedBrowserId, browserCardMap]);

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

  if (mountedBrowserCards.length === 0) {
    return null;
  }

  return (
    <div
      ref={layerRef}
      id="canvas-card-layer"
      className="absolute inset-0"
      // Above the wires and drawings while a tile is laid over the grid;
      // isolate so per-card z-indices never bleed into sibling canvas layers.
      style={{ pointerEvents: "none", isolation: "isolate", ...(projecting ? { zIndex: 5 } : {}) }}
    >
      <div
        style={{
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`,
          transformOrigin: "0 0",
          willChange: isAnimating ? "transform" : undefined,
        }}
      >
        {mountedBrowserCards.map((card) => {
          const layout = projectedLayout(card.id);
          const orderIdx = stackOrder.indexOf(card.id);
          const zIndex = layout ? 1 : gridMode ? 0 : orderIdx >= 0 ? orderIdx + 1 : 0;
          return (
            <div
              key={card.id}
              // Hovering the tile shows its resize corners (index.css).
              // Each browser tile owns an isolated stacking context so internal
              // overlays (like "Paused to save memory") never bleed over other cards.
              className="tc-resize-host"
              style={{
                pointerEvents: "auto",
                position: "relative",
                zIndex,
                isolation: "isolate",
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
