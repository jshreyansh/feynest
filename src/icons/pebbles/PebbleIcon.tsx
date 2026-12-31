import { memo, useEffect, useLayoutEffect, useRef } from "react";
import { PEBBLE_ART, PEBBLE_DEFS, type PebbleName } from "./pebbleArt";
import "./pebbles.css";
import { ensureHoverLabels } from "./hoverLabel";
import { isNews, type NotifyValue } from "./news";

export type { PebbleName } from "./pebbleArt";
export { finderIconName } from "./finderIcon";

const HOST = 'button, a, [role="button"], [data-pb-host]';
const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Once per document: the shared gradients (one hidden <defs>, never
 * display:none, or Chromium stops painting them), and one click listener
 * that plays the clicked icon's answer. One listener for every icon rather
 * than one per button.
 */
function ensurePebbles(doc: Document): void {
  const existing = doc.getElementById("pb-defs");
  if (existing) {
    if (existing.getAttribute("data-pb-defs-len") !== String(PEBBLE_DEFS.length)) {
      existing.innerHTML = `<defs>${PEBBLE_DEFS}</defs>`;
      existing.setAttribute("data-pb-defs-len", String(PEBBLE_DEFS.length));
    }
    return;
  }
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("id", "pb-defs");
  svg.setAttribute("data-pb-defs-len", String(PEBBLE_DEFS.length));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("style", "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none");
  svg.innerHTML = `<defs>${PEBBLE_DEFS}</defs>`;
  doc.body.appendChild(svg);
  doc.addEventListener(
    "click",
    (e) => {
      if (!moving.size) return;
      const host = (e.target as Element | null)?.closest?.(HOST);
      if (!host || host.matches(":disabled, [aria-disabled='true']")) return;
      // Check the few icons that move rather than searching the clicked
      // element's subtree, which can be a whole tile.
      for (const icon of moving) {
        if (host.contains(icon) && icon.closest(HOST) === host) replay(icon, "pb-fire", 450);
      }
    },
    true,
  );
}

/** Icons on screen that have motion (not .pb-still); added on mount, removed on unmount. */
const moving = new Set<HTMLElement>();

const NOD_GAP_MS = 1500;
const SETTLE_MS = 1500;

const timers = new WeakMap<HTMLElement, Map<string, number>>();

/** Restarts a one-shot class, so a second click plays it again. */
function replay(icon: HTMLElement, cls: string, ms: number): void {
  // Only a replay mid-animation needs the reflow that restarts it.
  if (icon.classList.contains(cls)) {
    icon.classList.remove(cls);
    void icon.offsetWidth;
  }
  icon.classList.add(cls);
  const own = timers.get(icon) ?? new Map<string, number>();
  timers.set(icon, own);
  window.clearTimeout(own.get(cls));
  own.set(cls, window.setTimeout(() => icon.classList.remove(cls), ms));
}

/**
 * One of Feynest's own icons. Hovering its button previews what it does,
 * clicking plays a short answer; `still` turns its own motion off (drawing
 * tools, Finder). `notify` nods it once when news arrives (the value turns
 * truthy or a count goes up), at most once every 1.5s, for things such as an
 * agent finishing.
 */
export const PebbleIcon = memo(function PebbleIcon({
  name,
  size = 20,
  still = false,
  notify,
  className,
}: {
  name: PebbleName;
  size?: number;
  still?: boolean;
  notify?: NotifyValue;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useRef(notify);
  const born = useRef(0);
  const lastNod = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    ensurePebbles(el.ownerDocument);
    ensureHoverLabels(el.ownerDocument);
    born.current = performance.now();
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || still) return;
    moving.add(el);
    return () => {
      moving.delete(el);
    };
  }, [still]);
  useEffect(() => {
    const before = seen.current;
    seen.current = notify;
    const el = ref.current;
    if (still || !el || !isNews(before, notify)) return;
    // Not for a value loading in just after mount, more than once every
    // 1.5s, or while nobody can see it.
    const now = performance.now();
    if (now - born.current < SETTLE_MS || now - lastNod.current < NOD_GAP_MS) return;
    if (el.ownerDocument.hidden) return;
    lastNod.current = now;
    replay(el, "pb-notify", 750);
  }, [notify, still]);
  return (
    <span
      ref={ref}
      className={`pb${still ? " pb-still" : ""}${className ? ` ${className}` : ""}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 20 20" dangerouslySetInnerHTML={{ __html: PEBBLE_ART[name] }} />
    </span>
  );
});
