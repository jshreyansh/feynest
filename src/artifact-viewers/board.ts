import {
  BOARD_HANDOFF_PREFIX,
  parseBoardManifest,
  type BoardArtboard,
  type BoardCommentHandoff,
  type BoardTweak,
} from "../../shared/board";
import { el, fetchText, fileUrl, root, run, type ViewerConfig } from "./common";

/**
 * `board.json`: a Design Board (docs/architecture/artifact-craft.md, 5.2).
 * Artboards on a canvas that pans (drag, wheel, arrows, Space + drag) and
 * zooms (Cmd/Ctrl + wheel, pinch, + and -), with flow connectors, live CSS
 * variable tweaks, and comments pinned to a spot. `#state=<artboard id>`
 * opens on one artboard, `#state=fit` on all of them.
 */

type Theme = "dark" | "light";

interface View { x: number; y: number; z: number }
interface Rect { x: number; y: number; w: number; h: number }
interface Pin { n: number; artboardId: string; xPct: number; yPct: number; text: string; sent: boolean }
interface Saved { view?: View; theme?: Theme; tweaks?: Record<string, string>; tweaksOpen?: boolean; pins?: Pin[] }
interface Board { artboard: BoardArtboard; node: HTMLElement; frame: HTMLIFrameElement; pins: HTMLElement }

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 2.5;
/** A very spread-out board still fits, below what zooming by hand reaches. */
const MIN_FIT_ZOOM = 0.03;
const GRID = 24;
const DRAG_THRESHOLD = 4;
const LOAD_CEILING_MS = 5000;
const SVG_NS = "http://www.w3.org/2000/svg";

/** What a frame draws outside the artboard, so the design keeps its exact size. */
const FRAME_INSET = {
  none: { side: 0, top: 0, bottom: 0 },
  card: { side: 0, top: 0, bottom: 0 },
  desktop: { side: 0, top: 34, bottom: 0 },
  iphone: { side: 12, top: 12, bottom: 12 },
} as const;

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

function svgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function icon(d: string): SVGElement {
  const svg = svgEl("svg", { viewBox: "0 0 16 16", width: "14", height: "14", "aria-hidden": "true", class: "fv-board-icon" });
  svg.append(svgEl("path", { d }));
  return svg;
}

function button(className: string, label: string, title?: string): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  if (title) b.title = title;
  return b;
}

/** Whether a key press belongs to the control it was made in. */
function isTyping(target: EventTarget | null): boolean {
  const node = target as HTMLElement | null;
  if (!node || typeof node.closest !== "function") return false;
  return !!node.closest("input, textarea, select, [contenteditable]");
}

/** The outside of an artboard with its frame, in board coordinates. */
function outerRect(a: BoardArtboard): Rect {
  const inset = FRAME_INSET[a.frame ?? "none"];
  return { x: a.x - inset.side, y: a.y - inset.top, w: a.width + inset.side * 2, h: a.height + inset.top + inset.bottom };
}

function unionRect(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    w: Math.max(...rects.map((r) => r.x + r.w)) - x,
    h: Math.max(...rects.map((r) => r.y + r.h)) - y,
  };
}

/** A curve from the side of one artboard that faces the other, and its midpoint. */
function flowCurve(a: Rect, b: Rect): { d: string; mid: { x: number; y: number } } {
  const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  const horizontal = gapX >= 0 || gapX >= gapY;
  const forward = horizontal ? b.x + b.w / 2 >= a.x + a.w / 2 : b.y + b.h / 2 >= a.y + a.h / 2;
  const sign = forward ? 1 : -1;
  const p0 = horizontal ? { x: forward ? a.x + a.w : a.x, y: a.y + a.h / 2 } : { x: a.x + a.w / 2, y: forward ? a.y + a.h : a.y };
  const p3 = horizontal ? { x: forward ? b.x : b.x + b.w, y: b.y + b.h / 2 } : { x: b.x + b.w / 2, y: forward ? b.y : b.y + b.h };
  const reach = Math.max(48, Math.abs(horizontal ? p3.x - p0.x : p3.y - p0.y) / 2) * sign;
  const c1 = horizontal ? { x: p0.x + reach, y: p0.y } : { x: p0.x, y: p0.y + reach };
  const c2 = horizontal ? { x: p3.x - reach, y: p3.y } : { x: p3.x, y: p3.y - reach };
  return {
    d: `M ${p0.x} ${p0.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p3.x} ${p3.y}`,
    mid: { x: (p0.x + 3 * c1.x + 3 * c2.x + p3.x) / 8, y: (p0.y + 3 * c1.y + 3 * c2.y + p3.y) / 8 },
  };
}

function tweakDefault(t: BoardTweak): string {
  return typeof t.value === "number" ? `${t.value}${t.unit ?? ""}` : t.value;
}

/** Any CSS colour as the #rrggbb a colour input takes. */
function toHex(color: string): string {
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!ctx) return "#000000";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * What the person had on screen, kept for this window: the page reloads each
 * time an agent changes a file, and their comments and view must outlive it.
 */
function loadSaved(key: string): Saved {
  try {
    const raw = JSON.parse(sessionStorage.getItem(key) ?? "null") as Saved | null;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

/** The artboard's own page, with the kit's and the board's tokens before its styles. */
function composeArtboard(html: string, baseHref: string, tokensHref: string | null, theme: Theme, overrides: Map<string, string>): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const head: HTMLElement[] = [];
  if (!doc.querySelector("base")) {
    const base = doc.createElement("base");
    base.setAttribute("href", baseHref);
    head.push(base);
  }
  for (const href of ["/__feynest/kit/v1/tokens.css", tokensHref]) {
    if (!href) continue;
    const link = doc.createElement("link");
    link.setAttribute("rel", "stylesheet");
    link.setAttribute("href", href);
    head.push(link);
  }
  const reset = doc.createElement("style");
  reset.textContent = "html,body{margin:0}body{background:var(--bg);color:var(--text-primary);font-family:var(--font-sans)}";
  head.push(reset);
  doc.head.prepend(...head);
  const html0 = doc.documentElement;
  html0.dataset.theme = theme;
  html0.style.colorScheme = theme;
  for (const [name, value] of overrides) html0.style.setProperty(name, value);
  return `<!doctype html>\n${html0.outerHTML}`;
}

/** Whether something under the pointer would scroll by itself that way. */
function scrollsInside(target: EventTarget | null, doc: Document, dx: number, dy: number): boolean {
  const win = doc.defaultView;
  let node = target as Element | null;
  while (win && node && node.nodeType === 1) {
    const isRoot = node === doc.documentElement;
    const cs = win.getComputedStyle(node);
    const free = (overflow: string) => (isRoot ? overflow !== "hidden" && overflow !== "clip" : overflow === "auto" || overflow === "scroll");
    if (dy && free(cs.overflowY)) {
      const max = node.scrollHeight - node.clientHeight;
      if (max > 1 && (dy > 0 ? node.scrollTop < max - 1 : node.scrollTop > 0)) return true;
    }
    if (dx && free(cs.overflowX)) {
      const max = node.scrollWidth - node.clientWidth;
      if (max > 1 && (dx > 0 ? node.scrollLeft < max - 1 : node.scrollLeft > 0)) return true;
    }
    node = node.parentElement;
  }
  return false;
}

async function main(cfg: ViewerConfig): Promise<void> {
  const parsed = parseBoardManifest(JSON.parse(await fetchText(fileUrl(cfg, cfg.entry))));
  if (!parsed.ok) throw new Error(parsed.error);
  const board = parsed.board;
  const tweaks = (board.tweaks ?? []).filter((t) => t.kind !== "select" || t.options?.length);

  let tokensHref: string | null = null;
  if (board.tokensFile) {
    tokensHref = fileUrl(cfg, board.tokensFile);
    await fetchText(tokensHref).catch((err) => {
      tokensHref = null;
      console.error(`Design Board tokens: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  // ── State ───────────────────────────────────────────────────────────────

  const storeKey = `feynest-board:${cfg.root}${cfg.entry}`;
  const saved = loadSaved(storeKey);
  const defaultTheme: Theme = board.theme ?? cfg.theme;
  let theme: Theme = saved.theme === "light" || saved.theme === "dark" ? saved.theme : defaultTheme;
  const overrides = new Map<string, string>();
  for (const t of tweaks) {
    const kept = saved.tweaks?.[t.var];
    if (typeof kept === "string" && kept !== tweakDefault(t)) overrides.set(t.var, kept);
  }
  const ids = new Set(board.artboards.map((a) => a.id));
  let pins: Pin[] = (Array.isArray(saved.pins) ? saved.pins : []).filter(
    (p) => p && ids.has(p.artboardId) && finite(p.n) && finite(p.xPct) && finite(p.yPct) && typeof p.text === "string",
  );
  let view: View = { x: 0, y: 0, z: 1 };
  /** Until the person moves the view, it follows the window's size. */
  let following = true;
  let commenting = false;
  let openPin: Pin | null = null;
  let tweaksOpen = tweaks.length > 0 && (saved.tweaksOpen ?? window.innerWidth >= 900);

  let saveTimer = 0;
  const save = () => {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(writeNow, 150);
  };
  const writeNow = () => {
    const state: Saved = {
      ...(following ? {} : { view }),
      ...(theme !== defaultTheme ? { theme } : {}),
      ...(overrides.size ? { tweaks: Object.fromEntries(overrides) } : {}),
      tweaksOpen,
      pins,
    };
    try {
      sessionStorage.setItem(storeKey, JSON.stringify(state));
    } catch (err) {
      console.warn("Design Board state wasn't kept:", err);
    }
  };
  window.addEventListener("pagehide", writeNow);

  // ── Page ────────────────────────────────────────────────────────────────

  const canvas = el("main", "fv-board");
  canvas.setAttribute("aria-label", board.title ?? cfg.title);
  const world = el("div", "fv-board-world");
  canvas.append(world);

  const bar = el("div", "fv-board-bar");
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Board controls");
  const zoomOut = button("fv-btn fv-board-ib", "", "Zoom out (-)");
  zoomOut.setAttribute("aria-label", "Zoom out");
  zoomOut.append(icon("M3.5 8h9"));
  const zoomText = el("span", "fv-board-zoom", "100%");
  const zoomIn = button("fv-btn fv-board-ib", "", "Zoom in (+)");
  zoomIn.setAttribute("aria-label", "Zoom in");
  zoomIn.append(icon("M3.5 8h9M8 3.5v9"));
  const fitBtn = button("fv-btn", "Fit", "Show every artboard (0)");
  const commentBtn = button("fv-btn", "Comment", "Pin a comment to an artboard (C)");
  commentBtn.setAttribute("aria-pressed", "false");
  bar.append(zoomOut, zoomText, zoomIn, fitBtn, el("i", "fv-board-sep"), commentBtn);

  const panel = el("aside", "fv-tweaks");
  panel.setAttribute("aria-label", "Tweaks");
  const tweaksBtn = button("fv-btn", "Tweaks", "Adjust the design live (T)");
  if (tweaks.length) bar.append(tweaksBtn);

  const popover = el("div", "fv-pin-pop");
  popover.hidden = true;
  popover.setAttribute("role", "dialog");

  root().replaceChildren(canvas, bar, ...(tweaks.length ? [panel] : []), popover);

  // ── View ────────────────────────────────────────────────────────────────

  const render = () => {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
    world.style.setProperty("--fv-inv", String(1 / view.z));
    let step = GRID * view.z;
    while (step < 16) step *= 2;
    canvas.style.backgroundSize = `${step}px ${step}px`;
    canvas.style.backgroundPosition = `${view.x}px ${view.y}px`;
    zoomText.textContent = `${Math.round(view.z * 100)}%`;
    zoomOut.disabled = view.z <= MIN_ZOOM;
    zoomIn.disabled = view.z >= MAX_ZOOM;
    placePopover();
  };

  const moved = () => {
    following = false;
    render();
    save();
  };

  const panBy = (dx: number, dy: number) => {
    view = { ...view, x: view.x + dx, y: view.y + dy };
    moved();
  };

  /** Zooms keeping the point at (px, py) in the window where it is. */
  const zoomAt = (factor: number, px = canvas.clientWidth / 2, py = canvas.clientHeight / 2) => {
    // From a fit below the usual minimum, zooming out stays put rather than jumping in.
    const z = clamp(view.z * factor, Math.min(MIN_ZOOM, view.z), MAX_ZOOM);
    const k = z / view.z;
    view = { x: px - (px - view.x) * k, y: py - (py - view.y) * k, z };
    moved();
  };

  const showRect = (r: Rect) => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const pad = w < 700 ? 20 : 48;
    const right = tweaksOpen && w >= 700 ? panel.offsetWidth + 16 : 0;
    const top = 48;
    // Narrow, the bar sits higher (viewer.css), clear of the sandbox pill.
    const bottom = w <= 700 ? 100 : 76;
    const availW = Math.max(80, w - pad * 2 - right);
    const availH = Math.max(80, h - top - bottom);
    const z = clamp(Math.min(availW / r.w, availH / r.h), MIN_FIT_ZOOM, 1);
    view = { x: pad + (availW - r.w * z) / 2 - r.x * z, y: top + (availH - r.h * z) / 2 - r.y * z, z };
    render();
  };

  const everything = unionRect(board.artboards.map(outerRect));
  const fit = () => {
    following = true;
    showRect(everything);
    save();
  };
  const focusArtboard = (a: BoardArtboard) => {
    following = false;
    showRect(outerRect(a));
    save();
  };

  // ── Input on the canvas and inside artboards ────────────────────────────

  const onWheel = (e: WheelEvent, px: number, py: number) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1;
    if (e.ctrlKey || e.metaKey) {
      zoomAt(Math.exp(-clamp(e.deltaY * unit, -40, 40) * 0.01), px, py);
      return;
    }
    const sideways = e.shiftKey && !e.deltaX;
    panBy(-(sideways ? e.deltaY : e.deltaX) * unit, sideways ? 0 : -e.deltaY * unit);
  };
  canvas.addEventListener("wheel", (e) => onWheel(e, e.clientX, e.clientY), { passive: false });

  const setCommenting = (on: boolean) => {
    commenting = on;
    canvas.toggleAttribute("data-commenting", on);
    commentBtn.setAttribute("aria-pressed", String(on));
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isTyping(e.target)) return;
    if (e.key === "Escape") {
      if (openPin) closePin();
      else if (commenting) setCommenting(false);
      else return;
      e.preventDefault();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const step = e.shiftKey ? 200 : 60;
    const onButton = !!(e.target as HTMLElement | null)?.closest?.("button, a");
    if (e.key === "ArrowLeft") panBy(step, 0);
    else if (e.key === "ArrowRight") panBy(-step, 0);
    else if (e.key === "ArrowUp") panBy(0, step);
    else if (e.key === "ArrowDown") panBy(0, -step);
    else if (e.key === "+" || e.key === "=") zoomAt(1.2);
    else if (e.key === "-") zoomAt(1 / 1.2);
    else if (e.key === "0") fit();
    else if (e.key === "c" || e.key === "C") setCommenting(!commenting);
    else if ((e.key === "t" || e.key === "T") && tweaks.length) setTweaksOpen(!tweaksOpen);
    else if (e.key === " " && !onButton) canvas.setAttribute("data-panning", "");
    else return;
    e.preventDefault();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === " ") canvas.removeAttribute("data-panning");
  };
  window.addEventListener("keydown", onKey);
  window.addEventListener("keyup", onKeyUp);

  let drag: { id: number; x: number; y: number; from: View; moved: boolean; shield: HTMLElement | null } | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    const target = e.target as HTMLElement;
    if ((e.button !== 0 && e.button !== 1) || target.closest("button")) return;
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, from: view, moved: false, shield: target.closest<HTMLElement>(".fv-board-shield") };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    canvas.setAttribute("data-dragging", "");
    view = { ...view, x: drag.from.x + dx, y: drag.from.y + dy };
    moved();
  });
  const endDrag = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    const was = drag;
    drag = null;
    canvas.removeAttribute("data-dragging");
    if (was.moved || e.type !== "pointerup") return;
    const wasOpen = openPin !== null;
    closePin();
    if (commenting && was.shield && !canvas.hasAttribute("data-panning")) dropPin(was.shield, e.clientX, e.clientY);
    else if (!wasOpen && commenting && !was.shield) setCommenting(false);
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  /** An artboard's page is live: what it doesn't use itself moves the board. */
  const listenInside = (b: Board) => {
    const doc = b.frame.contentDocument;
    if (!doc) return;
    doc.addEventListener(
      "wheel",
      (e) => {
        const zooming = e.ctrlKey || e.metaKey;
        // Once clicked into, a page that scrolls keeps its own scrolling.
        if (!zooming && document.activeElement === b.frame && scrollsInside(e.target, doc, e.deltaX, e.deltaY)) return;
        const r = b.frame.getBoundingClientRect();
        onWheel(e, r.left + e.clientX * view.z, r.top + e.clientY * view.z);
      },
      { passive: false },
    );
    doc.addEventListener("keydown", onKey);
    doc.addEventListener("keyup", onKeyUp);
    // A link shows its artboard; following it here would drop the board's tokens.
    doc.addEventListener("click", (e) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || e.defaultPrevented) return;
      const raw = a.getAttribute("href") ?? "";
      if (/^javascript:/i.test(raw)) return;
      e.preventDefault();
      if (raw.startsWith("#")) {
        if (raw.length > 1) doc.getElementById(decodeURIComponent(raw.slice(1)))?.scrollIntoView({ block: "nearest" });
        return;
      }
      const path = new URL(a.href, location.href).pathname;
      const to = board.artboards.find((x) => fileUrl(cfg, x.file) === path);
      if (to) focusArtboard(to);
    });
  };

  // ── Live tokens ─────────────────────────────────────────────────────────

  const applyTokens = (b: Board) => {
    const html = b.frame.contentDocument?.documentElement;
    if (!html) return;
    html.dataset.theme = theme;
    html.style.colorScheme = theme;
    for (const t of tweaks) {
      const value = overrides.get(t.var);
      if (value === undefined) html.style.removeProperty(t.var);
      else html.style.setProperty(t.var, value);
    }
  };

  // ── Artboards and flows ─────────────────────────────────────────────────

  const flows = board.flows ?? [];
  if (flows.length) {
    const svg = svgEl("svg", { class: "fv-board-flows", width: "1", height: "1", "aria-hidden": "true" });
    const defs = svgEl("defs", {});
    const marker = svgEl("marker", { id: "fv-flow-arrow", viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "6", markerHeight: "6", orient: "auto" });
    marker.append(svgEl("path", { d: "M 0 0.5 L 10 5 L 0 9.5 z", class: "fv-board-arrow" }));
    defs.append(marker);
    svg.append(defs);
    world.append(svg);
    const byId = new Map(board.artboards.map((a) => [a.id, outerRect(a)]));
    for (const flow of flows) {
      const curve = flowCurve(byId.get(flow.from)!, byId.get(flow.to)!);
      svg.append(svgEl("path", { d: curve.d, class: "fv-board-flow", "marker-end": "url(#fv-flow-arrow)" }));
      if (flow.label) {
        const label = el("span", "fv-board-flowlabel", flow.label);
        label.style.left = `${curve.mid.x}px`;
        label.style.top = `${curve.mid.y}px`;
        world.append(label);
      }
    }
  }

  const boards: Board[] = board.artboards.map((artboard) => {
    const kind = artboard.frame ?? "none";
    const inset = FRAME_INSET[kind];
    const node = el("section", "fv-artboard");
    node.dataset.artboard = artboard.id;
    node.dataset.frame = kind;
    node.setAttribute("aria-label", artboard.title);
    node.style.cssText = `left:${artboard.x}px;top:${artboard.y}px;width:${artboard.width}px;height:${artboard.height}px`;

    const head = button("fv-artboard-head", "", `Zoom to ${artboard.title}`);
    head.append(el("b", undefined, artboard.title), el("span", undefined, `${artboard.width} x ${artboard.height}`));
    head.style.left = `${-inset.side}px`;
    head.style.bottom = `calc(100% + ${inset.top}px)`;
    head.style.setProperty("--fv-w", String(artboard.width + inset.side * 2));
    head.onclick = () => focusArtboard(artboard);

    const shell = el("div", "fv-artboard-shell");
    shell.style.inset = `${-inset.top}px ${-inset.side}px ${-inset.bottom}px`;
    if (kind === "desktop") {
      const chrome = el("div", "fv-artboard-chrome");
      chrome.append(el("i"), el("i"), el("i"));
      shell.append(chrome);
    }

    const frame = el("iframe", "fv-artboard-page");
    frame.title = artboard.title;
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin");

    const pinLayer = el("div", "fv-pin-layer");
    const shield = el("div", "fv-board-shield");
    shield.dataset.artboard = artboard.id;
    node.append(head, shell, frame);
    if (kind === "iphone") node.append(el("div", "fv-artboard-island"));
    node.append(shield, pinLayer);
    world.append(node);
    return { artboard, node, frame, pins: pinLayer };
  });

  const loadArtboard = async (b: Board): Promise<void> => {
    const url = fileUrl(cfg, b.artboard.file);
    let html: string;
    try {
      html = await fetchText(url);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Artboard "${b.artboard.title}": ${message}`);
      const box = el("div", "fv-artboard-missing");
      box.append(el("strong", undefined, "This artboard couldn't be shown"), el("span", undefined, message));
      b.frame.replaceWith(box);
      return;
    }
    await new Promise<void>((resolve) => {
      b.frame.addEventListener("load", () => {
        applyTokens(b);
        listenInside(b);
        resolve();
      });
      b.frame.srcdoc = composeArtboard(html, url.slice(0, url.lastIndexOf("/") + 1), tokensHref, theme, overrides);
    });
  };

  // ── Tweaks ──────────────────────────────────────────────────────────────

  const setTweaksOpen = (open: boolean) => {
    tweaksOpen = open;
    panel.hidden = !open;
    tweaksBtn.setAttribute("aria-pressed", String(open));
    if (following) showRect(everything);
    save();
  };

  const resetBtn = button("fv-tweaks-reset", "Reset", "Back to the board's own values");
  /** Puts each control back in step with the values in use. */
  const syncers: Array<() => void> = [];
  const tweaked = () => {
    boards.forEach(applyTokens);
    syncers.forEach((sync) => sync());
    resetBtn.disabled = overrides.size === 0 && theme === defaultTheme;
    save();
  };
  const setTweak = (t: BoardTweak, value: string) => {
    if (value === tweakDefault(t)) overrides.delete(t.var);
    else overrides.set(t.var, value);
    tweaked();
  };
  const current = (t: BoardTweak) => overrides.get(t.var) ?? tweakDefault(t);

  const pills = (label: string, options: Array<{ label: string; value: string }>, get: () => string, set: (v: string) => void): HTMLElement => {
    const group = el("div", "fv-tweaks-seg");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    const items = options.map((o) => {
      const b = button("fv-tweaks-pill", o.label);
      b.onclick = () => set(o.value);
      group.append(b);
      return { b, value: o.value };
    });
    syncers.push(() => items.forEach((i) => i.b.setAttribute("aria-pressed", String(i.value === get()))));
    return group;
  };

  const tweakRow = (t: BoardTweak): HTMLElement => {
    const row = el("div", "fv-tweaks-row");
    const top = el("div", "fv-tweaks-label");
    const name = el("span", undefined, t.label);
    top.append(name);
    row.append(top);

    if (t.kind === "select") {
      row.append(pills(t.label, t.options ?? [], () => current(t), (v) => setTweak(t, v)));
      return row;
    }

    const output = el("output", "fv-tweaks-value");
    top.append(output);
    if (t.kind === "range") {
      const start = parseFloat(String(t.value)) || 0;
      const unit = t.unit ?? (typeof t.value === "string" ? t.value.replace(/^\s*[-+]?[\d.]+/, "").trim() : "");
      const input = el("input", "fv-tweaks-range");
      input.type = "range";
      input.min = String(t.min ?? Math.min(0, start));
      input.max = String(t.max ?? Math.max(100, start * 2));
      input.step = t.step ? String(t.step) : "any";
      input.setAttribute("aria-label", t.label);
      input.oninput = () => {
        const n = t.step ? input.value : String(Math.round(Number(input.value) * 100) / 100);
        setTweak(t, `${n}${unit}`);
      };
      syncers.push(() => {
        const n = parseFloat(current(t)) || 0;
        if (Number(input.value) !== n) input.value = String(n);
        const lo = Number(input.min);
        const span = Number(input.max) - lo || 1;
        input.style.setProperty("--progress", `${clamp(((n - lo) / span) * 100, 0, 100)}%`);
        output.textContent = current(t);
      });
      row.append(input);
      return row;
    }

    const colors = el("div", "fv-tweaks-colors");
    for (const o of t.options ?? []) {
      const swatch = button("fv-tweaks-swatch", "", o.label);
      swatch.setAttribute("aria-label", `${t.label}: ${o.label}`);
      swatch.style.background = o.value;
      swatch.onclick = () => setTweak(t, o.value);
      syncers.push(() => swatch.setAttribute("aria-pressed", String(current(t) === o.value)));
      colors.append(swatch);
    }
    // Beside the board's own swatches, the picker shows a colour only when it's one of yours: never the same dot twice.
    const values = new Set((t.options ?? []).map((o) => toHex(o.value)));
    const input = el("input", "fv-tweaks-color");
    input.type = "color";
    input.setAttribute("aria-label", t.options?.length ? `${t.label}: custom colour` : t.label);
    input.oninput = () => setTweak(t, input.value);
    syncers.push(() => {
      const hex = toHex(current(t));
      if (input.value !== hex) input.value = hex;
      input.toggleAttribute("data-unused", values.has(hex));
      output.textContent = current(t);
    });
    colors.append(input);
    row.append(colors);
    return row;
  };

  if (tweaks.length) {
    const head = el("div", "fv-tweaks-head");
    head.append(el("strong", undefined, "Tweaks"), resetBtn);
    const body = el("div", "fv-tweaks-body");
    const themeRow = el("div", "fv-tweaks-row");
    const themeLabel = el("div", "fv-tweaks-label");
    themeLabel.append(el("span", undefined, "Board theme"));
    themeRow.append(
      themeLabel,
      pills("Board theme", [{ label: "Dark", value: "dark" }, { label: "Light", value: "light" }], () => theme, (v) => {
        theme = v === "light" ? "light" : "dark";
        tweaked();
      }),
    );
    body.append(themeRow, ...tweaks.map(tweakRow));
    panel.append(head, body);
    resetBtn.onclick = () => {
      overrides.clear();
      theme = defaultTheme;
      tweaked();
    };
    tweaksBtn.onclick = () => setTweaksOpen(!tweaksOpen);
    setTweaksOpen(tweaksOpen);
    tweaked();
  }

  // ── Comments ────────────────────────────────────────────────────────────

  const boardOf = (pin: Pin) => boards.find((b) => b.artboard.id === pin.artboardId)!;

  const renderPins = () => {
    for (const b of boards) {
      b.pins.replaceChildren(
        ...pins
          .filter((p) => p.artboardId === b.artboard.id)
          .map((p) => {
            const mark = button("fv-pin", String(p.n), p.text || "Comment");
            mark.setAttribute("aria-label", `Comment ${p.n}${p.sent ? ", sent" : ""}`);
            mark.toggleAttribute("data-sent", p.sent);
            mark.toggleAttribute("data-open", p === openPin);
            mark.style.left = `${p.xPct}%`;
            mark.style.top = `${p.yPct}%`;
            mark.onclick = () => (openPin === p ? closePin() : showPin(p));
            return mark;
          }),
      );
    }
  };

  function placePopover(): void {
    if (!openPin) return;
    const a = boardOf(openPin).artboard;
    const x = view.x + (a.x + (a.width * openPin.xPct) / 100) * view.z;
    const y = view.y + (a.y + (a.height * openPin.yPct) / 100) * view.z;
    const w = popover.offsetWidth;
    const h = popover.offsetHeight;
    const left = x + 22 + w > canvas.clientWidth - 12 ? x - w - 22 : x + 22;
    popover.style.left = `${clamp(left, 12, Math.max(12, canvas.clientWidth - w - 12))}px`;
    popover.style.top = `${clamp(y - 16, 12, Math.max(12, canvas.clientHeight - h - 72))}px`;
  }

  function closePin(): void {
    if (!openPin) return;
    const was = openPin;
    openPin = null;
    popover.hidden = true;
    // A pin nobody wrote on was a stray click.
    if (!was.text.trim()) pins = pins.filter((p) => p !== was);
    renderPins();
    save();
  }

  const removePin = (pin: Pin) => {
    pins = pins.filter((p) => p !== pin);
    openPin = null;
    popover.hidden = true;
    renderPins();
    save();
  };

  const sendPin = async (pin: Pin, status: HTMLElement) => {
    const a = boardOf(pin).artboard;
    const active: Record<string, string> = Object.fromEntries(overrides);
    if (theme !== defaultTheme) active.theme = theme;
    const payload: BoardCommentHandoff = {
      artboardId: a.id,
      artboardTitle: a.title,
      artboardFile: a.file,
      xPct: pin.xPct,
      yPct: pin.yPct,
      comment: pin.text.trim(),
      ...(Object.keys(active).length ? { tweaks: active } : {}),
    };
    const lines = [
      `Design Board: ${board.title ?? cfg.title}`,
      `Artboard: ${a.title} (${a.file}) at ${pin.xPct}%, ${pin.yPct}%`,
      ...(payload.tweaks ? [`Tweaks: ${Object.entries(payload.tweaks).map(([k, v]) => `${k}: ${v}`).join("; ")}`] : []),
      `Comment: ${payload.comment}`,
    ];
    // Copied before the handoff, which may copy a fuller note over it.
    let copied = true;
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
    } catch {
      copied = false;
    }
    console.info(BOARD_HANDOFF_PREFIX + JSON.stringify(payload));
    pin.sent = true;
    status.textContent = copied ? "Sent, and copied to the clipboard" : "Sent. It couldn't be copied to the clipboard";
    renderPins();
    save();
  };

  function showPin(pin: Pin): void {
    if (openPin && openPin !== pin) closePin();
    openPin = pin;
    const title = `Comment ${pin.n}`;
    popover.setAttribute("aria-label", title);
    const head = el("div", "fv-pin-head");
    head.append(el("strong", undefined, title), el("span", undefined, boardOf(pin).artboard.title));
    const input = el("textarea", "fv-pin-input");
    input.rows = 3;
    input.maxLength = 4000;
    input.placeholder = "What should change here?";
    input.setAttribute("aria-label", "Comment");
    input.value = pin.text;
    const status = el("div", "fv-pin-status", pin.sent ? "Sent" : "");
    status.setAttribute("role", "status");
    const del = button("fv-pin-quiet", "Delete");
    const send = button("fv-pin-send", "Send to agent", "Cmd or Ctrl + Enter");
    const sync = () => { send.disabled = !pin.text.trim(); };
    const submit = () => {
      if (pin.text.trim() && !pin.sent) void sendPin(pin, status).then(() => { send.disabled = true; });
    };
    input.oninput = () => {
      pin.text = input.value;
      if (pin.sent) {
        pin.sent = false;
        status.textContent = "";
        renderPins();
      }
      sync();
      save();
    };
    input.onkeydown = (e) => {
      if (e.key === "Escape") closePin();
      else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
      else return;
      e.preventDefault();
    };
    del.onclick = () => removePin(pin);
    send.onclick = submit;
    sync();
    if (pin.sent) send.disabled = true;
    const actions = el("div", "fv-pin-actions");
    actions.append(del, send);
    popover.replaceChildren(head, input, status, actions);
    popover.hidden = false;
    renderPins();
    placePopover();
    input.focus({ preventScroll: true });
  }

  function dropPin(shield: HTMLElement, clientX: number, clientY: number): void {
    const r = shield.getBoundingClientRect();
    const pct = (n: number) => Math.round(clamp(n, 0, 1) * 1000) / 10;
    const pin: Pin = {
      n: Math.max(0, ...pins.map((p) => p.n)) + 1,
      artboardId: shield.dataset.artboard!,
      xPct: pct((clientX - r.left) / r.width),
      yPct: pct((clientY - r.top) / r.height),
      text: "",
      sent: false,
    };
    pins.push(pin);
    showPin(pin);
  }

  // ── Start ───────────────────────────────────────────────────────────────

  zoomOut.onclick = () => zoomAt(1 / 1.2);
  zoomIn.onclick = () => zoomAt(1.2);
  fitBtn.onclick = fit;
  commentBtn.onclick = () => setCommenting(!commenting);
  window.addEventListener("blur", () => canvas.removeAttribute("data-panning"));

  // For boot.js and check_artifact: the overview, then the first artboards.
  const states = [
    { id: "fit", activate: fit },
    ...board.artboards.slice(0, 4).map((a) => ({ id: a.id, activate: () => focusArtboard(a) })),
  ];
  (window as Window & { __feynestStates?: Array<{ id: string; activate: () => void }> }).__feynestStates = states;

  const wanted = /(?:^#|&)state=([^&]+)/.exec(location.hash)?.[1];
  const start = wanted ? states.find((s) => encodeURIComponent(s.id) === wanted) : undefined;
  const v = saved.view;
  if (start) start.activate();
  else if (v && finite(v.x) && finite(v.y) && finite(v.z)) {
    view = { x: v.x, y: v.y, z: clamp(v.z, MIN_FIT_ZOOM, MAX_ZOOM) };
    following = false;
    render();
  } else fit();
  renderPins();
  new ResizeObserver(() => (following ? showRect(everything) : render())).observe(canvas);

  // Drawn once the artboards are; one that never settles doesn't hold the rest.
  await Promise.race([
    Promise.all(boards.map(loadArtboard)),
    new Promise((resolve) => setTimeout(resolve, LOAD_CEILING_MS)),
  ]);
}

run(main);
