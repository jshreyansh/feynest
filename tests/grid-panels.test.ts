import test from "node:test";
import assert from "node:assert/strict";
import {
  MAIN, SLOT, WHOLE, MAIN_MIN, PANEL_MIN, dropZoneAt, insertLeaf, keepLeaves, leavesOf, minOf, onlyMain, panelsOf, placeTree, readTree, renameLeaf, softLimit, splitsOf, withShare, withoutLeaf,
  type PanelTree, type Rect,
} from "../src/workdesk/panels/panelTree.ts";
import { Spring, SpringBox } from "../src/workdesk/panels/spring.ts";

const GAP = 8;
const AREA: Rect = { x: 0, y: 0, w: 1400, h: 900 };
const A = "terminal:a";
const B = "browser:b";
const C = "note:c";
const TABS: Rect = { x: 0, y: 0, w: 1400, h: 48 };

/** Everything inside the area, nothing overlapping, the whole area used. */
function assertTiles(tree: PanelTree, area = AREA) {
  const { rects } = placeTree(tree, area, GAP);
  const all = Object.entries(rects);
  for (const [id, r] of all) {
    assert.ok(r.x >= area.x && r.y >= area.y && r.x + r.w <= area.x + area.w && r.y + r.h <= area.y + area.h, `${id} inside`);
    for (const [other, o] of all) {
      if (id === other) continue;
      const apart = r.x + r.w + GAP <= o.x || o.x + o.w + GAP <= r.x || r.y + r.h + GAP <= o.y || o.y + o.h + GAP <= r.y;
      assert.ok(apart, `${id} and ${other} keep their gap`);
    }
  }
  return rects;
}

test("a panel goes to the side it's dropped on, and the rest keeps its gap", () => {
  const right = insertLeaf(onlyMain, { at: MAIN, side: "right" }, A);
  const r = assertTiles(right);
  assert.ok(r[A].x > r[MAIN].x && r[A].h === AREA.h, "a tall panel on the right");
  const under = insertLeaf(right, { at: A, side: "bottom" }, B);
  const u = assertTiles(under);
  assert.ok(u[B].y > u[A].y && u[B].x === u[A].x && u[B].w === u[A].w, "under the one it was dropped on");
  const along = insertLeaf(under, { at: WHOLE, side: "left" }, C);
  const l = assertTiles(along);
  assert.ok(l[C].x === 0 && l[C].h === AREA.h, "along the whole left side, beside the manager");
  assert.deepEqual(panelsOf(along).sort(), [A, B, C].sort());
  const keys = splitsOf(along).map((s) => s.key);
  assert.equal(new Set(keys).size, keys.length, "each gap has its own key");
});

test("putting a panel back closes its gap; the main pane can't be taken out", () => {
  const two = insertLeaf(insertLeaf(onlyMain, { at: MAIN, side: "right" }, A), { at: A, side: "bottom" }, B);
  assert.deepEqual(leavesOf(withoutLeaf(two, A)).sort(), [B, MAIN].sort());
  assert.deepEqual(withoutLeaf(withoutLeaf(two, A), B), onlyMain);
  assert.equal(withoutLeaf(two, MAIN), two);
  assert.deepEqual(keepLeaves(two, () => false), onlyMain, "every panel's node gone: just the tabs");
  assert.deepEqual(panelsOf(renameLeaf(two, A, C)).sort(), [B, C].sort());
  assert.equal(renameLeaf(two, "terminal:none", C), two);
});

test("nothing goes under its smallest size while there's room, and all shrink alike when there isn't", () => {
  let tree = insertLeaf(onlyMain, { at: MAIN, side: "right" }, A);
  const key = splitsOf(tree)[0].key;
  tree = withShare(tree, key, 0.99);
  assert.equal(placeTree(tree, AREA, GAP).rects[A].w, PANEL_MIN.w);
  tree = withShare(tree, key, 0.01);
  assert.equal(placeTree(tree, AREA, GAP).rects[MAIN].w, MAIN_MIN.w);
  const tight = assertTiles(tree, { x: 0, y: 0, w: 400, h: 200 });
  assert.ok(tight[A].w > 100 && tight[MAIN].w > 100);
});

test("a dragged edge follows the pointer, gives a little past its limit, never far", () => {
  const tree = insertLeaf(onlyMain, { at: MAIN, side: "right" }, A);
  const [d] = placeTree(tree, AREA, GAP).dividers;
  const moved = placeTree(tree, AREA, GAP, { key: d.key, px: 777 });
  assert.equal(moved.rects[MAIN].w, 777);
  assert.equal(moved.rects[A].x, 777 + GAP);
  assert.equal(softLimit(500, 300, 900), 500);
  const past = softLimit(100, 300, 900);
  assert.ok(past < 300 && past > 230, "it gives less and less");
  assert.ok(softLimit(5000, 300, 900) < 971);
});

test("where you aim: an edge of a pane, a whole side, or back into the tabs", () => {
  const at = (base: PanelTree, x: number, y: number, last: { at: string; side: "left" | "right" | "top" | "bottom" } | null = null) =>
    dropZoneAt({ base, area: AREA, gap: GAP, x, y, tabs: TABS, last });
  assert.deepEqual(at(onlyMain, 1350, 450), { at: MAIN, side: "right" });
  assert.deepEqual(at(onlyMain, 60, 450), { at: MAIN, side: "left" });
  assert.deepEqual(at(onlyMain, 700, 860), { at: MAIN, side: "bottom" });
  assert.deepEqual(at(onlyMain, 700, 120), { at: MAIN, side: "top" });
  assert.equal(at(onlyMain, 700, 450), null, "the middle of the main pane");
  assert.equal(at(onlyMain, 1350, 20), null, "the tab lane, even near a side");
  assert.deepEqual(at(onlyMain, -30, 450), { at: WHOLE, side: "left" }, "over the manager's edge: beside it");
  assert.equal(at(onlyMain, -200, 450), null);

  const two = insertLeaf(onlyMain, { at: MAIN, side: "right" }, A);
  assert.deepEqual(at(two, 1390, 450), { at: WHOLE, side: "right" });
  assert.deepEqual(at(two, 700, 890), { at: WHOLE, side: "bottom" });
  assert.equal(at(two, 1050, 455)?.at, A, "a panel's own middle still lands beside it");
  // Near the line between two sides, the one showing holds.
  const r = placeTree(two, AREA, GAP).rects[A];
  const x = r.x + r.w * 0.3;
  const y = r.y + r.h * 0.28;
  assert.equal(at(two, x, y)?.side, "top");
  assert.equal(at(two, x, y, { at: A, side: "left" })?.side, "left");
});

test("a place with no room for another panel isn't offered", () => {
  const small: Rect = { x: 0, y: 0, w: 500, h: 700 };
  const zone = (x: number, y: number) => dropZoneAt({ base: onlyMain, area: small, gap: GAP, x, y, tabs: { x: 0, y: 0, w: 500, h: 48 } });
  assert.equal(zone(490, 350), null, "too narrow for two side by side");
  assert.deepEqual(zone(250, 690), { at: MAIN, side: "bottom" });
});

test("a saved layout comes back, and a damaged one never breaks the grid", () => {
  const tree = withShare(insertLeaf(insertLeaf(onlyMain, { at: MAIN, side: "right" }, A), { at: A, side: "bottom" }, B), 1, 0.7);
  const back = readTree(JSON.parse(JSON.stringify(tree)));
  assert.deepEqual(placeTree(back, AREA, GAP).rects, placeTree(tree, AREA, GAP).rects);
  for (const bad of [null, 3, "x", [], {}, { id: A }, { id: "evil" }, { dir: "row", share: 2 }, { dir: "diagonal", share: 0.5, a: { id: MAIN }, b: { id: A } }]) {
    assert.deepEqual(readTree(bad), onlyMain, JSON.stringify(bad));
  }
  const twice = readTree({ key: 1, dir: "row", share: 0.5, a: { id: MAIN }, b: { key: 1, dir: "col", share: 9, a: { id: A }, b: { id: A } } });
  assert.deepEqual(leavesOf(twice), [MAIN, A], "the same node can't be in two panels");
  let deep: unknown = { id: A };
  for (let i = 0; i < 500; i++) deep = { key: i, dir: "row", share: 0.5, a: { id: MAIN }, b: deep };
  assert.deepEqual(leavesOf(readTree(deep)), [MAIN]);
});

test("springs arrive without overshooting, at any frame rate, and keep their speed when redirected", () => {
  for (const hz of [30, 60, 120]) {
    const s = new Spring(0);
    s.target = 600;
    let last = 0;
    let frames = 0;
    while (!s.still && frames < 10 * hz) {
      s.step(1 / hz);
      assert.ok(s.value >= last - 1e-9 && s.value <= 600 + 1e-9, `no overshoot at ${hz} Hz`);
      last = s.value;
      frames++;
    }
    assert.equal(s.value, 600);
    assert.ok(frames / hz < 0.8, `settled in ${frames / hz}s`);
  }
  const s = new Spring(0);
  s.target = 600;
  for (let i = 0; i < 6; i++) s.step(1 / 60);
  const speed = s.speed;
  s.target = 100;
  assert.equal(s.speed, speed, "sent elsewhere, it carries on from its own speed");
});

test("the grid's own size changing moves a box with it, without losing a move under way", () => {
  const box = new SpringBox({ x: 0, y: 0, w: 100, h: 100 });
  box.to({ x: 200, y: 0, w: 100, h: 100 });
  box.step(1 / 60);
  const left = box.x.target - box.x.value;
  box.shift({ x: 250, y: 0, w: 120, h: 100 });
  assert.equal(box.x.target - box.x.value, left);
  assert.equal(box.w.value, 120, "what was still is there at once");
});

test("the smallest room a layout needs counts every pane along the way", () => {
  const row = insertLeaf(onlyMain, { at: MAIN, side: "right" }, A);
  assert.equal(minOf(row, "row", GAP), MAIN_MIN.w + PANEL_MIN.w + GAP);
  assert.equal(minOf(row, "col", GAP), MAIN_MIN.h);
  assert.ok(leavesOf(insertLeaf(row, { at: A, side: "top" }, SLOT)).includes(SLOT));
});

test("gathering several panels sequentially removes all of them and keeps note tabs", async () => {
  const { useWorkdeskViewStore } = await import("../src/stores/workdeskViewStore.ts");
  const initial = useWorkdeskViewStore.getState();
  try {
    const two = insertLeaf(insertLeaf(onlyMain, { at: MAIN, side: "right" }, A), { at: A, side: "bottom" }, C);
    useWorkdeskViewStore.setState({ ...initial, panels: two, panelsFor: null, noteTabs: [], focusedPanel: A });
    for (const key of panelsOf(useWorkdeskViewStore.getState().panels)) {
      const store = useWorkdeskViewStore.getState();
      store.setPanels(withoutLeaf(store.panels, key));
    }
    assert.deepEqual(panelsOf(useWorkdeskViewStore.getState().panels), []);
    assert.equal(useWorkdeskViewStore.getState().focusedPanel, null);
    assert.ok(useWorkdeskViewStore.getState().noteTabs.includes("c"), "minimised note returns to the tab strip");
  } finally {
    useWorkdeskViewStore.setState(initial);
  }
});

test("minimised parked panels settle to rest with zero RAF spin and clear cached pictures on detach", async () => {
  const { GridEngine } = await import("../src/workdesk/panels/gridEngine.ts");
  const { useGridMotion } = await import("../src/workdesk/panels/gridMotion.ts");

  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  const origRO = globalThis.ResizeObserver;
  const origMatchMedia = globalThis.matchMedia;

  const queued = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextId++;
    queued.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    queued.delete(id);
  };
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  globalThis.matchMedia = (() => ({ matches: false })) as unknown as typeof matchMedia;

  const fakeEl = (rect = { left: 0, top: 0, width: 120, height: 32, right: 120, bottom: 32 }) => {
    const style = new Map<string, string>();
    const innerStyle = { width: "", height: "", transform: "", transformOrigin: "" };
    return {
      clientWidth: rect.width,
      clientHeight: rect.height,
      style: {
        transform: "",
        width: "",
        height: "",
        setProperty: (k: string, v: string) => style.set(k, v),
        removeProperty: (k: string) => style.delete(k),
      },
      firstElementChild: { style: innerStyle },
      getBoundingClientRect: () => rect,
      closest: () => null,
      animate: () => {},
      setAttribute: () => {},
      removeAttribute: () => {},
      toggleAttribute: () => {},
    } as unknown as HTMLElement;
  };

  const pump = (maxFrames = 180) => {
    let ran = 0;
    let t = 16;
    while (queued.size > 0 && ran < maxFrames) {
      const batch = [...queued.entries()];
      queued.clear();
      for (const [, cb] of batch) cb(t);
      t += 16;
      ran++;
    }
    return ran;
  };

  try {
    const areaEl = fakeEl({ left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800 });
    const mainEl = fakeEl({ left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800 });
    const navEl = fakeEl({ left: 0, top: 0, width: 1200, height: 40, right: 1200, bottom: 40 });
    const panelEl = fakeEl({ left: 600, top: 0, width: 600, height: 800, right: 1200, bottom: 800 });
    const homeEl = fakeEl({ left: 40, top: 8, width: 110, height: 28, right: 150, bottom: 36 });

    const engine = new GridEngine(GAP, {
      onLift: () => {},
      onDrop: () => {},
      onTree: () => {},
      homeOf: () => homeEl,
    });
    engine.setArea(areaEl);
    engine.setFrame([mainEl, navEl]);
    engine.attach(A, panelEl);

    const split = insertLeaf(onlyMain, { at: MAIN, side: "right" }, A);
    engine.update({ tree: split, open: "overview", inset: { left: 0, top: 40 } });
    pump();
    assert.equal(engine.inspect().still, true, "engine starts at rest");

    useGridMotion.getState().setPicture(A, "data:image/png;base64,abc");
    engine.sendHome(A);
    engine.update({ tree: onlyMain, open: "overview", inset: { left: 0, top: 40 } });
    const framesToPark = pump(240);
    assert.ok(framesToPark < 240, `sendHome should converge, ran ${framesToPark} frames`);
    assert.equal(engine.inspect().still, true, "parked panel must not spin RAF forever");
    assert.equal(queued.size, 0, "no pending RAF callbacks after settling");

    // Subsequent unrelated layout update must also settle cleanly without re-spinning the parked panel.
    engine.update({ tree: onlyMain, open: "overview", inset: { left: 0, top: 40 } });
    const wakeFrames = pump(20);
    assert.ok(wakeFrames <= 2, `idle update with parked panel should settle immediately, ran ${wakeFrames} frames`);
    assert.equal(engine.inspect().still, true);

    engine.attach(A, null);
    assert.equal(useGridMotion.getState().pictures[A], undefined, "detaching clears cached browser picture");
    engine.dispose();
  } finally {
    useGridMotion.getState().reset();
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
    globalThis.ResizeObserver = origRO;
    globalThis.matchMedia = origMatchMedia;
  }
});
