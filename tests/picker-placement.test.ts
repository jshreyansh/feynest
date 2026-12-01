import test from "node:test";
import assert from "node:assert/strict";
import { pickerSide, pickerPlacement } from "../src/agents/pickerPlacement.ts";

test("horizontal root and tall profiles retain the same anchored side", () => {
  const a = { left: 900, right: 930, top: 50, bottom: 80 }, v = { width: 1000, height: 700 };
  const side = pickerSide(a, 336, 280, v, false);
  assert.equal(side, "below");
  const root = pickerPlacement(a, 336, 280, v, side, "right");
  const profiles = pickerPlacement(a, 336, 900, v, side, "right");
  assert.deepEqual(profiles, root);
  assert.equal(root.left, 594);
  assert.equal(root.top, 86);
  assert.equal(root.maxHeight, 606);
});

test("vertical menus use the rail edge and keep their origin as profile list grows", () => {
  const a = { left: 60, right: 270, top: 560, bottom: 590 }, v = { width: 1000, height: 900 };
  const side = pickerSide(a, 336, 280, v, true);
  assert.equal(side, "right");
  const root = pickerPlacement(a, 336, 280, v, side, "left");
  assert.deepEqual(pickerPlacement(a, 336, 700, v, side, "left"), root);
  assert.deepEqual(root, { left: 276, top: 560, maxHeight: 332 });
});

test("bottom trigger, right-edge trigger and narrow viewport stay on screen", () => {
  const v = { width: 400, height: 300 }, a = { left: 360, right: 390, top: 270, bottom: 300 };
  assert.equal(pickerSide(a, 336, 280, v, true), "left");
  for (const side of ["left", "right", "above", "below"] as const) {
    const p = pickerPlacement(a, 336, 800, v, side, "right", -260);
    assert.ok(p.left >= 8 && p.left + 336 <= v.width - 8);
    assert.ok(p.top >= 8 && p.top + Math.min(800, p.maxHeight) <= v.height - 8);
  }
  const p = pickerPlacement(a, 336, 800, { width: 200, height: 160 }, "left", "left", -260);
  assert.equal(p.left, 8);
  assert.ok(p.maxHeight <= 144);
});
