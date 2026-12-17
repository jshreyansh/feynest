import { memo, useCallback, useEffect, useState, type ReactNode } from "react";
import { browserCanvasColor } from "../../../shared/browser-canvas-theme";
import { useT } from "../../i18n/useT";
import { useBrowserTabStateStore } from "../../stores/browserTabStateStore";
import { nodeOfKey, useWorkdeskViewStore } from "../../stores/workdeskViewStore";
import type { GridEngine } from "./gridEngine";
import { grid, isBarControl, useGridMotion } from "./gridMotion";
import { PanelContext } from "./PanelMinimise";

/** Bars a panel is picked up by: the ones its contents already have. */
const BARS = ".tc-grid-name-row, .tc-tk-head, .tc-tab-heading, [data-panel-bar]";
/** A browser's page needs a moment to paint where it lands before its picture goes. */
const PICTURE_HOLDS_MS = 140;
const PICTURE_FADE_MS = 160;

/**
 * One open node's box in the grid (T-111): the open tab inside the main
 * pane, or a panel of its own. It stays in the page as it goes from one to
 * the other, so a chat keeps its place, a note its caret, and a terminal its
 * screen. The engine moves it; this only says what it is.
 */
export const PanelBox = memo(function PanelBox({ id, role, name, icon, browser = false, engine, children }: {
  id: string;
  /** `parked`: put back as a tab that isn't open; what was typed in it is kept, out of sight. */
  role: "main" | "panel" | "parked";
  name: string;
  icon: ReactNode;
  browser?: boolean;
  engine: GridEngine;
  children: ReactNode;
}) {
  const t = useT();
  const phase = useGridMotion((s) => s.phases[id] ?? null);
  const picture = useGridMotion((s) => (browser ? s.pictures[id] : undefined));
  const canvasScheme = useBrowserTabStateStore((s) => (browser ? s.tabs[nodeOfKey(id).id]?.canvasScheme : undefined));
  const reveal = useWorkdeskViewStore((s) => (s.reveal?.key === id ? s.reveal.n : 0));
  // Pulled from a tab that wasn't open there's nothing to show yet but what
  // it is: its contents are built once it's in its place, not mid-move.
  const [built, setBuilt] = useState(phase === null);
  useEffect(() => {
    if (phase === null) setBuilt(true);
  }, [phase]);
  // What stands in for the contents: a browser's picture, or just what it
  // is. Uncovered, it fades, over a browser only once its page is there.
  const cover = phase === null ? !built : browser || !built || phase === "leaving";
  const [fading, setFading] = useState(false);
  useEffect(() => {
    if (cover) {
      setFading(true);
      return;
    }
    const timer = window.setTimeout(() => {
      setFading(false);
      if (browser) useGridMotion.getState().clearPicture(id);
    }, browser ? PICTURE_HOLDS_MS + PICTURE_FADE_MS : PICTURE_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [cover, browser, id]);
  const ref = useCallback((el: HTMLDivElement | null) => engine.attach(id, el), [engine, id]);
  // Carried or on its way home it has no place yet, and is drawn as what it was: a panel.
  const parked = role === "parked" && phase === null;
  const panel = role === "panel" || (role === "parked" && phase !== null);
  return (
    <div
      ref={ref}
      className={`tc-wd-box ${panel ? "tc-float" : ""}`}
      role={panel ? "region" : "tabpanel"}
      aria-label={panel ? t.panel_of(name) : name}
      data-wd-box={id}
      data-role={parked ? "parked" : panel ? "panel" : "main"}
      inert={parked || undefined}
      data-phase={phase ?? undefined}
      data-browser={browser || undefined}
      onPointerDownCapture={() => useWorkdeskViewStore.getState().focusPanel(panel ? id : null)}
      onFocusCapture={() => useWorkdeskViewStore.getState().focusPanel(panel ? id : null)}
      onPointerDown={(e) => {
        if (!panel || isBarControl(e.target) || !(e.target as Element).closest?.(BARS)) return;
        grid()?.press(e.nativeEvent, id, e.currentTarget);
      }}
    >
      <div className="tc-wd-inner">
        <PanelContext.Provider value={panel ? id : null}>{built && children}</PanelContext.Provider>
      </div>
      {(cover || fading) && (
        <div className="tc-wd-ghost" data-gone={cover ? undefined : ""} aria-hidden="true">
          <span className="tc-wd-ghost-name">{icon}<span>{name}</span></span>
          {picture && <img className="tc-wd-picture" src={picture} alt="" draggable={false} style={browser ? { backgroundColor: browserCanvasColor(canvasScheme) } : undefined} />}
        </div>
      )}
      {panel && <div className="tc-wd-grab" aria-hidden="true" onPointerDown={(e) => grid()?.press(e.nativeEvent, id, e.currentTarget.parentElement!)} />}
      {reveal > 0 && panel && <span key={reveal} className="tc-afterglow" aria-hidden="true" />}
    </div>
  );
});
