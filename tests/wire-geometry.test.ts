import test from "node:test";
import assert from "node:assert/strict";

import {
  anchorToward,
  arrowHead,
  curvePoint,
  distributeSideAnchors,
  facingAnchors,
  orthogonalArrowHead,
  orthogonalMidpoint,
  orthogonalPath,
  orthogonalWire,
  trimmed,
  trimOrthogonal,
  wireCurve,
} from "../src/canvas/wireGeometry.ts";

// Where a wire runs: out of one node's side and square into the other's.

const left = { x: 0, y: 0, w: 100, h: 100 };
const right = { x: 400, y: 200, w: 100, h: 100 };
const below = { x: 0, y: 500, w: 100, h: 100 };

test("a wire leaves and arrives on the sides that face each other", () => {
  assert.deepEqual(facingAnchors(left, right), [
    { x: 100, y: 50, side: "right" },
    { x: 400, y: 250, side: "left" },
  ]);
  assert.deepEqual(facingAnchors(left, below), [
    { x: 50, y: 100, side: "bottom" },
    { x: 50, y: 500, side: "top" },
  ]);
});

test("the curve leaves straight out of each side, so it has no corners", () => {
  const [a, b] = facingAnchors(left, right);
  const c = wireCurve(a, b);
  // Handles sit on the sides' normals: level with each end, pointing outward.
  assert.equal(c.c1.y, a.y);
  assert.ok(c.c1.x > a.x);
  assert.equal(c.c2.y, b.y);
  assert.ok(c.c2.x < b.x);
  assert.deepEqual(curvePoint(c, 0), { x: a.x, y: a.y });
  assert.deepEqual(curvePoint(c, 1), { x: b.x, y: b.y });
});

test("an arrowhead's tip is the wire's end, pointing the way it arrives", () => {
  const [a, b] = facingAnchors(left, right);
  const c = wireCurve(a, b);
  const path = arrowHead(c, "end", 10);
  assert.ok(path.startsWith(`M${b.x},${b.y} `), path);
  // Arriving from the left: the base of the arrow is to the left of its tip.
  const base = path.match(/L([-\d.]+),/g)!.map((m) => Number(m.slice(1, -1)));
  assert.ok(base.every((x) => x < b.x));
});

test("trimming pulls the ends back along the curve, not off it", () => {
  const [a, b] = facingAnchors(left, right);
  const c = wireCurve(a, b);
  const t = trimmed(c, 0, 6);
  assert.deepEqual(t.start, c.start);
  assert.equal(t.end.y, b.y);
  assert.equal(t.end.x, b.x - 6);
});

test("a wire still being dragged leaves the side facing the pointer", () => {
  const [from, to] = anchorToward(left, { x: 50, y: 400 });
  assert.equal(from.side, "bottom");
  assert.equal(to.side, "top");
  assert.deepEqual({ x: to.x, y: to.y }, { x: 50, y: 400 });
});

test("orthogonalWire creates rounded orthogonal corridors with clamped corner radii", () => {
  const [a, b] = facingAnchors(left, right);
  const route = orthogonalWire(a, b, 14);
  assert.equal(route.points.length, 4);
  assert.equal(route.points[0].x, 100);
  assert.equal(route.points[1].x, 250);
  assert.equal(route.points[2].x, 250);
  assert.equal(route.points[3].x, 400);

  const d = orthogonalPath(route);
  assert.ok(d.includes(" Q"), "rounded orthogonal path must contain quadratic corner curves");

  const mid = orthogonalMidpoint(route);
  assert.equal(mid.x, 250);
  assert.equal(mid.y, 150);

  // Tight vertical offset clamps corner radius cleanly without inverting
  const tight = orthogonalWire({ x: 100, y: 50, side: "right" }, { x: 120, y: 56, side: "left" }, 14);
  const tightD = orthogonalPath(tight);
  assert.ok(tightD.startsWith("M100,50 "), tightD);
  assert.ok(tightD.endsWith("L120,56"), tightD);
});

test("orthogonalArrowHead and trimOrthogonal align cleanly with the arrival axis", () => {
  const [a, b] = facingAnchors(left, right);
  const route = orthogonalWire(a, b, 14);
  const arrow = orthogonalArrowHead(route, "end", 10);
  assert.ok(arrow.startsWith(`M${b.x},${b.y} `), arrow);

  const pulled = trimOrthogonal(route, 0, 7);
  assert.equal(pulled.points[pulled.points.length - 1].x, b.x - 7);
  assert.equal(pulled.points[pulled.points.length - 1].y, b.y);
});

test("distributeSideAnchors spreads multiple wires sharing a side in opposite-end order", () => {
  const rects = new Map([
    ["a", { x: 0, y: 100, w: 100, h: 100 }],
    ["topTarget", { x: 300, y: 0, w: 100, h: 100 }],
    ["bottomTarget", { x: 300, y: 200, w: 100, h: 100 }],
  ]);
  const distributed = distributeSideAnchors(
    [
      { id: "w-bottom", fromKey: "a", toKey: "bottomTarget" },
      { id: "w-top", fromKey: "a", toKey: "topTarget" },
    ],
    rects,
  );
  const [fromTop] = distributed.get("w-top")!;
  const [fromBottom] = distributed.get("w-bottom")!;
  assert.equal(fromTop.side, "right");
  assert.equal(fromBottom.side, "right");
  assert.ok(fromTop.y < fromBottom.y, "upper target must get the upper port on the shared side");
  assert.equal(fromTop.y, 120);
  assert.equal(fromBottom.y, 180);
});
