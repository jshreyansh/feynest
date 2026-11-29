import test from "node:test";
import assert from "node:assert/strict";
import { ORBIT_ROUND, orbitAt, orbitStill, stepAt } from "../src/components/agentOrbitModel";

const frames = (seconds: number, fps = 60) => Array.from({ length: Math.round(seconds * fps) }, (_, i) => i / fps);

test("the tiles circle the icon without touching it, inside their box", () => {
  for (const t of frames(ORBIT_ROUND * 2)) {
    const { kind } = stepAt(t);
    for (const s of orbitAt(t).tiles) {
      assert.ok(s.x > -1 && s.x < 25 && s.y > -1 && s.y < 25, `out of the box at ${t}`);
      if (kind === "orbit") assert.ok(Math.hypot(s.x - 12, s.y - 12) > 3.5 || !s.front, `a tile in front sat on the icon at ${t.toFixed(2)}s`);
    }
  }
});

test("they pass behind the icon and in front of it", () => {
  const sides = new Set(frames(ORBIT_ROUND).flatMap((t) => orbitAt(t).tiles.map((s) => s.front)));
  assert.deepEqual([...sides].sort(), [false, true]);
});

test("motion is continuous (no tile teleports) across the whole round and into the next", () => {
  let prev = orbitAt(0);
  for (const t of frames(ORBIT_ROUND * 2).slice(1)) {
    const now = orbitAt(t);
    now.tiles.forEach((s, i) => {
      const jump = Math.hypot(s.x - prev.tiles[i].x, s.y - prev.tiles[i].y);
      assert.ok(jump < 2, `tile ${i} jumped ${jump.toFixed(2)} at ${t.toFixed(3)}s`);
    });
    assert.ok(Math.abs(now.icon - prev.icon) < 0.05, `icon jumped at ${t.toFixed(3)}s`);
    prev = now;
  }
});

test("once a round they merge into the icon, which swells, then burst back out", () => {
  const swell = frames(ORBIT_ROUND).filter((t) => stepAt(t).kind === "swell");
  assert.ok(swell.length > 0);
  for (const t of swell) assert.ok(orbitAt(t).tiles.every((s) => s.size === 0));
  const peak = Math.max(...frames(ORBIT_ROUND).map((t) => orbitAt(t).icon));
  assert.ok(peak > 1.15 && peak < 1.3, `peak ${peak}`);
  assert.ok(frames(ORBIT_ROUND).some((t) => stepAt(t).kind === "ring"));
});

test("at rest the tiles sit evenly around the icon, and the icon is its own size", () => {
  const { tiles, icon } = orbitStill();
  assert.equal(icon, 1);
  const d = tiles.map((s) => Math.hypot(s.x - 12, s.y - 12));
  assert.ok(d.every((x) => Math.abs(x - d[0]) < 1e-9));
});
