import { beginCanvasDrag } from "../../canvas/canvasDrag";
import { prefersReducedMotion } from "../../utils/motion";
import { emitGridFrame, useGridMotion } from "./gridMotion";
import {
  MAIN, SLOT, dropZoneAt, insertLeaf, leavesOf, placeTree, renameLeaf, softLimit, withShare, withoutLeaf,
  type Divider, type DropZone, type PanelTree, type Rect,
} from "./panelTree";
import { Spring, SpringBox } from "./spring";

/**
 * Moves the grid's boxes (T-111). React says what is open and where it
 * belongs; this puts each box there, frame by frame, straight on the
 * elements, so a drag never waits for a render. It calls back when something
 * is picked up, dropped, resized or has arrived.
 *
 * A box in the main pane (the open tab, or the overview) has no place of its
 * own: it follows the main pane. Contents being carried keep the size they
 * had and are scaled as one picture, so a chat doesn't re-wrap, nor a
 * terminal's program redraw, until it's put somewhere.
 */

const CARD = { w: 248, h: 168 };
const LIFT_AFTER = 5;
const MAX_THROW = 2600;
const BORDER = 1;
const HALF_MAGNET = 5;
const KEY_STEP = 24;
/** Content fades out over this much of the way into its tab. */
const FADE_FROM = 220;
const FADE_TO = 60;

type Place = "main" | "panel" | "carried" | "tab" | "parked";
interface Item {
  el: HTMLElement;
  box: SpringBox | null;
  place: Place;
  /** The contents' own size while they're scaled rather than laid out again. */
  frozen: { w: number; h: number } | null;
  /** Moving on its own springs toward the main pane. */
  landing: boolean;
  shown: Rect | null;
}

interface Carry {
  key: string;
  base: PanelTree;
  trial: PanelTree | null;
  zone: DropZone | null;
  /** Where in the box the pointer holds it, 0..1. */
  ax: number;
  ay: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  at: number;
  moved: boolean;
}

export interface GridState {
  tree: PanelTree;
  /** What the main pane shows: a tab's key, or the overview's. */
  open: string;
  /** Room the tabs take inside the main pane. */
  inset: { left: number; top: number };
}
export interface Dropped {
  key: string;
  /** The new layout; null when it goes back where it came from. */
  tree: PanelTree | null;
  cancelled: boolean;
}
export interface GridCallbacks {
  /** Its box must be in the page when this returns. */
  onLift: (key: string) => void;
  onDrop: (dropped: Dropped) => void;
  onTree: (tree: PanelTree) => void;
  /** The tab, or card, a box goes back into. */
  homeOf: (key: string) => HTMLElement | null;
}

const px = (n: number) => `${Math.round(n * 100) / 100}px`;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export class GridEngine {
  private area: HTMLElement | null = null;
  private areaSize = { w: 0, h: 0 };
  private observer: ResizeObserver | null = null;
  private frameEls: HTMLElement[] = [];
  private slotEl: HTMLElement | null = null;
  private readonly items = new Map<string, Item>();
  private readonly dividerEls = new Map<number, HTMLElement>();
  private dividers: Divider[] = [];
  private state: GridState | null = null;
  private main: SpringBox | null = null;
  private readonly insetLeft = new Spring(0, 0.24);
  private readonly insetTop = new Spring(0, 0.24);
  private slot = new SpringBox({ x: 0, y: 0, w: 0, h: 0 }, 0.26);
  private readonly starts = new Map<string, Rect>();
  private carry: Carry | null = null;
  private pressed: (() => void) | null = null;
  private resizing: (() => void) | null = null;
  private loose: { key: number; px: number } | null = null;
  private raf = 0;
  private last = 0;

  constructor(private readonly gap: number, private readonly calls: GridCallbacks) {}

  /* ---------- the elements ---------- */

  setArea(el: HTMLElement | null): void {
    this.observer?.disconnect();
    this.observer = null;
    this.area = el;
    if (!el) return;
    this.areaSize = { w: el.clientWidth, h: el.clientHeight };
    // The window, or the manager's panel beside it, changing size: everything
    // keeps its share at once, in the same frame.
    this.observer = new ResizeObserver(() => {
      const size = { w: el.clientWidth, h: el.clientHeight };
      if (size.w === this.areaSize.w && size.h === this.areaSize.h) return;
      this.areaSize = size;
      this.layout("shift");
      this.paint();
    });
    this.observer.observe(el);
  }
  setFrame(els: HTMLElement[]): void {
    this.frameEls = els;
  }
  setSlot(el: HTMLElement | null): void {
    this.slotEl = el;
  }
  setDivider(key: number, el: HTMLElement | null): void {
    if (el) this.dividerEls.set(key, el);
    else this.dividerEls.delete(key);
  }
  attach(key: string, el: HTMLElement | null): void {
    if (!el) {
      this.items.delete(key);
      const motion = useGridMotion.getState();
      motion.setPhase(key, null);
      motion.clearPicture(key);
      if (this.carry?.key === key) this.abandon();
      return;
    }
    const was = this.items.get(key);
    if (was) {
      was.el = el;
      was.shown = null;
      return;
    }
    const start = this.starts.get(key);
    this.starts.delete(key);
    this.items.set(key, { el, box: start ? new SpringBox(start) : null, place: "panel", frozen: null, landing: false, shown: null });
  }
  dispose(): void {
    this.pressed?.();
    this.resizing?.();
    this.abandon();
    this.observer?.disconnect();
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.items.clear();
    this.state = null;
    this.main = null;
    useGridMotion.getState().reset();
  }

  /* ---------- the layout ---------- */

  /** What's open and where it belongs, after React has put it in the page. */
  update(state: GridState): void {
    const first = !this.state;
    this.state = state;
    this.layout(first ? "jump" : "spring");
    this.paint();
    this.wake();
  }

  private get rect(): Rect {
    return { x: 0, y: 0, w: this.areaSize.w, h: this.areaSize.h };
  }
  private get tree(): PanelTree {
    return this.carry ? (this.carry.trial ?? this.carry.base) : (this.state?.tree ?? { id: MAIN });
  }

  private layout(how: "jump" | "shift" | "spring"): void {
    const state = this.state;
    if (!state || !this.areaSize.w) return;
    const { rects, dividers } = placeTree(this.tree, this.rect, this.gap, this.loose);
    this.dividers = dividers;
    const move = (box: SpringBox, r: Rect) => (how === "jump" ? box.jump(r) : how === "shift" ? box.shift(r) : box.to(r));
    if (this.main) move(this.main, rects[MAIN]);
    else this.main = new SpringBox(rects[MAIN]);
    this.insetLeft.target = state.inset.left;
    this.insetTop.target = state.inset.top;
    if (how === "jump") {
      this.insetLeft.jump(state.inset.left);
      this.insetTop.jump(state.inset.top);
    }
    const phases = useGridMotion.getState().phases;
    for (const [key, item] of this.items) {
      if (this.carry?.key === key) continue;
      const r = rects[key];
      if (r) {
        if (!item.box || item.place === "parked") {
          item.box = new SpringBox(r);
          if (how === "spring") this.appear(item.el);
        } else if (item.place === "main" && !item.landing) {
          // It was the open tab, and is now a panel.
          item.box.jump(this.bodyRect());
          item.box.to(r);
        } else move(item.box, r);
        if (item.place === "tab") this.land(key, item); // Pulled back out on its way in.
        item.place = "panel";
        if (item.landing) this.freeze(item, r);
      } else if (key === state.open) {
        // Called back into the main pane while on its way elsewhere.
        if (item.place !== "main" && item.box && phases[key]) {
          if (!item.landing) this.land(key, item);
          this.freeze(item, this.bodyTarget());
        } else if (!item.landing) {
          this.thaw(item);
        }
        item.place = "main";
        if (item.landing && how === "shift") item.box?.shift(this.bodyTarget());
      } else if (item.place === "main" && !item.landing) {
        item.place = "parked";
        this.thaw(item);
      }
    }
    if (this.carry?.trial && rects[SLOT]) {
      if (how === "shift") this.slot.shift(rects[SLOT]);
      else this.slot.to(rects[SLOT]);
    }
    for (const d of dividers) this.paintDivider(d);
  }

  /** The room inside the main pane, beside or under its tabs. */
  private bodyOf(main: Rect, left: number, top: number): Rect {
    return {
      x: main.x + BORDER + left,
      y: main.y + BORDER + top,
      w: Math.max(0, main.w - 2 * BORDER - left),
      h: Math.max(0, main.h - 2 * BORDER - top),
    };
  }
  private bodyRect(): Rect {
    return this.bodyOf(this.main!.rect, this.insetLeft.value, this.insetTop.value);
  }
  private bodyTarget(): Rect {
    return this.bodyOf(this.main!.target, this.insetLeft.target, this.insetTop.target);
  }

  /* ---------- each frame ---------- */

  private wake(): void {
    if (this.raf) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  private readonly frame = (now: number): void => {
    this.raf = 0;
    const dt = this.last ? Math.min(0.034, (now - this.last) / 1000) : 1 / 120;
    this.last = now;
    if (!this.main || !this.state) return;
    if (this.carry) this.aim();
    const reduced = prefersReducedMotion();
    const run = (box: SpringBox) => {
      if (reduced) box.jump(box.target);
      else box.step(dt);
    };
    let busy = !!this.carry;
    run(this.main);
    for (const inset of [this.insetLeft, this.insetTop]) {
      if (reduced) inset.jump(inset.target);
      else inset.step(dt);
      busy ||= !inset.still;
    }
    busy ||= !this.main.still;
    const arrived: string[] = [];
    for (const [key, item] of this.items) {
      const { box } = item;
      if (!box) continue;
      if (item.place === "carried") {
        run(box);
        const c = this.carry!;
        // Its size eases; its place is the pointer's.
        box.x.jump(c.x - box.w.value * c.ax);
        box.y.jump(c.y - box.h.value * c.ay);
      } else if (item.place === "tab") {
        const home = this.homeRect(key);
        if (home) box.to(home);
        run(box);
        const left = Math.abs(box.w.value - box.w.target) + Math.abs(box.h.value - box.h.target);
        const away = left + Math.abs(box.x.value - box.x.target) + Math.abs(box.y.value - box.y.target);
        if (!home || away < 3) {
          arrived.push(key);
        } else {
          item.el.style.setProperty("--wd-fade", String(clamp((left - FADE_TO) / (FADE_FROM - FADE_TO), 0, 1)));
          busy = true;
        }
      } else if (item.place === "parked") {
        continue;
      } else {
        if (item.place === "main" && item.landing) box.to(this.bodyTarget());
        if (item.place === "panel" || item.landing) run(box);
        if (!box.still) busy = true;
        else if (item.landing) arrived.push(key);
      }
    }
    run(this.slot);
    this.paint();
    for (const key of arrived) this.arrive(key);
    if ((busy || !this.slot.still) && !this.raf) this.raf = requestAnimationFrame(this.frame);
  };

  private paint(): void {
    if (!this.main) return;
    const main = this.main.rect;
    for (const el of this.frameEls) put(el, main);
    const body = this.bodyRect();
    for (const item of this.items.values()) {
      if (item.place === "parked") continue;
      const r = item.place === "main" && !item.landing ? body : item.box?.rect;
      if (!r) continue;
      const s = item.shown;
      if (!s || s.x !== r.x || s.y !== r.y || s.w !== r.w || s.h !== r.h) {
        put(item.el, r);
        item.shown = r;
      }
      if (item.frozen) {
        const inner = item.el.firstElementChild as HTMLElement | null;
        if (inner) inner.style.transform = `scale(${Math.max(0.01, (r.w - 2 * BORDER) / item.frozen.w)})`;
      }
    }
    if (this.slotEl) put(this.slotEl, this.slot.rect);
    emitGridFrame();
  }

  private paintDivider(d: Divider): void {
    const el = this.dividerEls.get(d.key);
    if (!el) return;
    // A little wider than the gap it's in, to be easy to catch.
    const grow = d.dir === "row" ? { x: d.rect.x - 2, y: d.rect.y, w: d.rect.w + 4, h: d.rect.h } : { x: d.rect.x, y: d.rect.y - 2, w: d.rect.w, h: d.rect.h + 4 };
    put(el, grow);
    el.setAttribute("aria-valuenow", String(d.length ? Math.round((100 * d.at) / d.length) : 0));
  }

  private freeze(item: Item, r: Rect): void {
    const size = { w: Math.max(1, r.w - 2 * BORDER), h: Math.max(1, r.h - 2 * BORDER) };
    if (item.frozen && item.frozen.w === size.w && item.frozen.h === size.h) return;
    item.frozen = size;
    const inner = item.el.firstElementChild as HTMLElement | null;
    if (!inner) return;
    inner.style.width = px(size.w);
    inner.style.height = px(size.h);
    inner.style.transformOrigin = "0 0";
  }
  private thaw(item: Item): void {
    item.frozen = null;
    const inner = item.el.firstElementChild as HTMLElement | null;
    if (inner) inner.style.width = inner.style.height = inner.style.transform = inner.style.transformOrigin = "";
  }

  private land(key: string, item: Item): void {
    item.landing = true;
    item.el.style.removeProperty("--wd-fade");
    useGridMotion.getState().setPhase(key, "landing");
  }
  private arrive(key: string): void {
    const item = this.items.get(key);
    if (!item) return;
    if (item.place === "tab") item.place = "parked";
    item.landing = false;
    this.thaw(item);
    item.el.style.removeProperty("--wd-fade");
    useGridMotion.getState().setPhase(key, null);
  }
  private appear(el: HTMLElement): void {
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" });
  }

  private homeRect(key: string): Rect | null {
    const el = this.calls.homeOf(key);
    if (!el || !this.area) return null;
    const r = el.getBoundingClientRect();
    // Scrolled out of its strip, it goes to the nearest edge of it.
    const strip = el.closest<HTMLElement>("[data-tab-strip]")?.getBoundingClientRect();
    const x = strip ? clamp(r.left, strip.left, Math.max(strip.left, strip.right - r.width)) : r.left;
    const y = strip ? clamp(r.top, strip.top, Math.max(strip.top, strip.bottom - r.height)) : r.top;
    return this.local({ left: x, top: y, width: r.width, height: r.height });
  }
  private local(r: { left: number; top: number; width: number; height: number }): Rect {
    const a = this.area!.getBoundingClientRect();
    return { x: r.left - a.left, y: r.top - a.top, w: r.width, h: r.height };
  }

  /* ---------- picking up, carrying, putting down ---------- */

  /** A press on a tab, a card or a panel's bar: a click, until it has moved. */
  press(e: PointerEvent, key: string, source: HTMLElement): void {
    if (e.button !== 0 || this.carry || this.pressed || !this.area) return;
    const from = { x: e.clientX, y: e.clientY };
    let endDrag: (() => void) | null = null;
    const move = (ev: PointerEvent) => {
      if (!this.carry) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < LIFT_AFTER) return;
        endDrag = beginCanvasDrag();
        document.body.classList.add("tc-wd-carrying");
        window.getSelection()?.removeAllRanges();
        if (!this.lift(key, source, ev)) return stop();
      }
      const c = this.carry;
      if (!c) return stop();
      const p = this.point(ev);
      const now = performance.now();
      const dt = Math.max(1, now - c.at) / 1000;
      c.vx = 0.6 * c.vx + (0.4 * (p.x - c.x)) / dt;
      c.vy = 0.6 * c.vy + (0.4 * (p.y - c.y)) / dt;
      c.x = p.x;
      c.y = p.y;
      c.at = now;
      c.moved = true;
      this.wake();
    };
    const stop = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", key_, true);
      document.body.classList.remove("tc-wd-carrying");
      endDrag?.();
      this.pressed = null;
    };
    const up = () => {
      const carried = !!this.carry;
      stop();
      if (!carried) return;
      // The click this release makes isn't one on the tab.
      const swallow = (ev: Event) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      this.drop(false);
    };
    const cancel = () => {
      stop();
      if (this.carry) this.drop(true);
    };
    const key_ = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !this.carry) return;
      ev.preventDefault();
      ev.stopPropagation();
      cancel();
    };
    this.pressed = stop;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", key_, true);
  }

  private point(e: PointerEvent): { x: number; y: number } {
    const a = this.area!.getBoundingClientRect();
    return { x: e.clientX - a.left, y: e.clientY - a.top };
  }

  private lift(key: string, source: HTMLElement, e: PointerEvent): boolean {
    const state = this.state;
    if (!state || !this.main) return false;
    const p = this.point(e);
    const was = this.items.get(key);
    const parkedAtRest = was?.place === "parked" || (was?.place === "tab" && !useGridMotion.getState().phases[key]);
    const from = was && !parkedAtRest ? (was.place === "main" && !was.landing ? this.bodyRect() : was.box?.rect) : undefined;
    // Pulled by its tab, the open node comes out of the pane itself.
    const start = from ?? this.local(source.getBoundingClientRect());
    if (!was) this.starts.set(key, start);
    this.calls.onLift(key);
    const item = this.items.get(key);
    if (!item) {
      this.starts.delete(key);
      return false;
    }
    item.box ??= new SpringBox(start);
    if ((was?.place === "main" && !was.landing) || parkedAtRest) item.box.jump(start);
    if (was && !item.frozen) this.freeze(item, parkedAtRest ? this.bodyRect() : start);
    item.place = "carried";
    item.landing = false;
    item.el.style.removeProperty("--wd-fade");
    const r = item.box.rect;
    // Held where it was caught; pulled out from under its tab, by its top.
    const inside = p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
    const ax = inside ? clamp((p.x - r.x) / Math.max(1, r.w), 0.1, 0.9) : 0.5;
    const ay = inside ? clamp((p.y - r.y) / Math.max(1, r.h), 0.06, 0.9) : 0.08;
    const shape = item.frozen ? item.frozen.h / item.frozen.w : CARD.h / CARD.w;
    const h = clamp(CARD.w * shape, 120, 210);
    item.box.w.target = CARD.w;
    item.box.h.target = h;
    this.carry = { key, base: withoutLeaf(state.tree, key), trial: null, zone: null, ax, ay, x: p.x, y: p.y, vx: 0, vy: 0, at: performance.now(), moved: true };
    this.layout("spring");
    this.wake();
    return true;
  }

  private aim(): void {
    const c = this.carry!;
    if (!c.moved || !this.state) return;
    c.moved = false;
    const { rects } = placeTree(c.base, this.rect, this.gap);
    const m = rects[MAIN];
    const { left, top } = this.state.inset;
    const tabs: Rect = top ? { x: m.x, y: m.y, w: m.w, h: top + 4 } : { x: m.x, y: m.y, w: left + 4, h: m.h };
    const zone = dropZoneAt({ base: c.base, area: this.rect, gap: this.gap, x: c.x, y: c.y, tabs, last: c.zone });
    if (zone?.at === c.zone?.at && zone?.side === c.zone?.side) return;
    const fresh = !c.zone;
    c.zone = zone;
    c.trial = zone ? insertLeaf(c.base, zone, SLOT) : null;
    if (zone && fresh) {
      // The place opens from the edge it's on.
      const r = placeTree(c.trial!, this.rect, this.gap).rects[SLOT];
      const thin = 20;
      this.slot.jump(
        zone.side === "left" ? { ...r, w: thin }
        : zone.side === "right" ? { ...r, x: r.x + r.w - thin, w: thin }
        : zone.side === "top" ? { ...r, h: thin }
        : { ...r, y: r.y + r.h - thin, h: thin },
      );
    }
    this.slotEl?.toggleAttribute("data-on", !!zone);
    this.layout("spring");
  }

  private drop(cancelled: boolean): void {
    const c = this.carry;
    if (!c) return;
    if (!cancelled) this.aim();
    this.carry = null;
    this.slotEl?.removeAttribute("data-on");
    const item = this.items.get(c.key);
    if (!item?.box) return;
    // It carries on at the speed it was let go, if it was still moving.
    const thrown = !cancelled && performance.now() - c.at < 90;
    item.box.x.speed = thrown ? clamp(c.vx, -MAX_THROW, MAX_THROW) : 0;
    item.box.y.speed = thrown ? clamp(c.vy, -MAX_THROW, MAX_THROW) : 0;
    item.place = "panel";
    this.calls.onDrop({ key: c.key, tree: !cancelled && c.trial ? renameLeaf(c.trial, SLOT, c.key) : null, cancelled });
    this.layout("spring");
    this.wake();
  }

  /** Sends a box to its place in the layout, or the main pane, from wherever it is. */
  settle(key: string): void {
    const item = this.items.get(key);
    if (item) this.land(key, item);
  }
  /** Sends a box back into its tab. */
  sendHome(key: string): void {
    const item = this.items.get(key);
    if (!item?.box) return;
    if (!item.frozen) this.freeze(item, item.box.rect);
    item.place = "tab";
    item.landing = false;
    useGridMotion.getState().setPhase(key, "leaving");
    this.wake();
  }

  private abandon(): void {
    if (!this.carry) return;
    useGridMotion.getState().setPhase(this.carry.key, null);
    this.carry = null;
    this.slotEl?.removeAttribute("data-on");
    this.pressed?.();
    this.layout("spring");
    this.wake();
  }

  /* ---------- resizing ---------- */

  startDivider(e: PointerEvent, key: number, el: HTMLElement): void {
    const d = this.dividers.find((x) => x.key === key);
    if (e.button !== 0 || this.carry || this.loose || !d || !this.state) return;
    e.preventDefault();
    const row = d.dir === "row";
    const from = row ? e.clientX : e.clientY;
    const start = d.at;
    const endDrag = beginCanvasDrag();
    el.setAttribute("data-on", "");
    document.body.classList.add(row ? "tc-wd-resize-row" : "tc-wd-resize-col");
    this.loose = { key, px: start };
    let queued: number | null = null;
    const apply = () => {
      queued = null;
      if (!this.loose) return;
      this.layout("shift");
      this.paint();
    };
    const move = (ev: PointerEvent) => {
      let v = start + (row ? ev.clientX : ev.clientY) - from;
      if (Math.abs(v - d.length / 2) < HALF_MAGNET) v = d.length / 2;
      this.loose = { key, px: softLimit(v, d.min, d.max) };
      queued ??= requestAnimationFrame(apply);
    };
    const end = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      window.removeEventListener("blur", end);
      if (queued !== null) cancelAnimationFrame(queued);
      el.removeAttribute("data-on");
      document.body.classList.remove("tc-wd-resize-row", "tc-wd-resize-col");
      endDrag();
      this.resizing = null;
      const at = this.loose?.px ?? start;
      this.loose = null;
      if (!this.state) return;
      this.setShare(d, at);
    };
    this.resizing = end;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("blur", end);
  }
  /** An arrow key on a divider. */
  nudge(key: number, by: -1 | 1): void {
    const d = this.dividers.find((x) => x.key === key);
    if (d) this.setShare(d, d.at + by * KEY_STEP);
  }
  evenOut(key: number): void {
    const d = this.dividers.find((x) => x.key === key);
    if (d) this.setShare(d, d.length / 2);
  }
  private setShare(d: Divider, at: number): void {
    const held = d.max >= d.min ? clamp(at, d.min, d.max) : d.at;
    const tree = withShare(this.state!.tree, d.key, clamp(held / Math.max(1, d.length), 0.01, 0.99));
    if (tree !== this.state!.tree) this.calls.onTree(tree);
    this.layout("spring");
    this.wake();
  }

  /** For tests and checks: where everything is, and whether it's at rest. */
  inspect() {
    return {
      still: !this.raf,
      leaves: leavesOf(this.tree),
      rects: Object.fromEntries([...this.items].map(([key, item]) => [key, item.shown])),
      main: this.main?.rect ?? null,
      carrying: this.carry?.key ?? null,
      zone: this.carry?.zone ?? null,
    };
  }
}

function put(el: HTMLElement, r: Rect): void {
  el.style.transform = `translate3d(${px(r.x)}, ${px(r.y)}, 0)`;
  el.style.width = px(r.w);
  el.style.height = px(r.h);
}
