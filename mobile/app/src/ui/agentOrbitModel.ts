/**
 * Feynest at work, around the agent's own icon: three small tiles orbit it in
 * depth (passing behind it and in front), now and then line up evenly around
 * it, and once a round fly into it and merge (the icon swells for a beat)
 * before bursting back out. Everything is a function of time.
 *
 * Coordinates are in a 24×24 box around the icon's centre (12, 12).
 */

export interface OrbitTile {
  x: number;
  y: number;
  size: number;
  rotate: number;
  /** 0..1: nearer is brighter. */
  light: number;
  /** Drawn over the icon (true) or behind it. */
  front: boolean;
}

export interface OrbitFrame {
  tiles: [OrbitTile, OrbitTile, OrbitTile];
  /** The icon's scale: 1 at rest, swelling as the tiles merge into it. */
  icon: number;
}

const C = 12;
const R = 9;

const ORBITS = [
  { w: 2.7, phase: 0, tilt: 1.15, spin: 0.25 },
  { w: 3.3, phase: 2.2, tilt: -1.0, spin: 2.3 },
  { w: 2.3, phase: 4.3, tilt: 0.55, spin: -1.6 },
] as const;

function orbit(i: number, t: number): OrbitTile {
  "worklet";
  const o = ORBITS[i];
  const a = o.phase + o.w * t;
  // A circle tilted out of the screen, then turned about the view axis.
  const x0 = R * Math.cos(a);
  const y0 = R * Math.sin(a) * Math.cos(o.tilt);
  const z = R * Math.sin(a) * Math.sin(o.tilt);
  const x = x0 * Math.cos(o.spin) - y0 * Math.sin(o.spin);
  const y = x0 * Math.sin(o.spin) + y0 * Math.cos(o.spin);
  const depth = z / R; // -1 behind .. 1 in front
  return {
    x: C + x,
    y: C + y,
    size: 2.3 + 1.1 * (depth + 1) * 0.5,
    rotate: (a * 180) / Math.PI / 2,
    light: 0.5 + 0.5 * (depth + 1) * 0.5,
    front: depth >= 0,
  };
}

/** Evenly around the icon, turning together. */
function ring(i: number, t: number): OrbitTile {
  "worklet";
  const a = t * 1.4 + (i * 2 * Math.PI) / 3 - Math.PI / 2;
  return { x: C + R * Math.cos(a), y: C + R * Math.sin(a), size: 3, rotate: 45, light: 0.95, front: true };
}

type Step = { kind: "orbit" | "ring" | "gather" | "swell" | "burst"; d: number };
const SCRIPT: readonly Step[] = [
  { kind: "orbit", d: 2.4 },
  { kind: "ring", d: 1.6 },
  { kind: "orbit", d: 2.2 },
  { kind: "gather", d: 0.5 },
  { kind: "swell", d: 0.4 },
  { kind: "burst", d: 0.55 },
];
export const ORBIT_ROUND = SCRIPT.reduce((n, s) => n + s.d, 0);
/** Seconds to swing into the ring, and out of it. */
const MOVE = 0.55;

function ease(p: number): number {
  "worklet";
  return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
}

function mix(a: number, b: number, k: number): number {
  "worklet";
  return a + (b - a) * k;
}

function blend(a: OrbitTile, b: OrbitTile, k: number): OrbitTile {
  "worklet";
  return {
    x: mix(a.x, b.x, k),
    y: mix(a.y, b.y, k),
    size: mix(a.size, b.size, k),
    rotate: mix(a.rotate, b.rotate, k),
    light: mix(a.light, b.light, k),
    front: k > 0.5 ? b.front : a.front,
  };
}

const CENTRE: OrbitTile = { x: C, y: C, size: 0, rotate: 0, light: 1, front: true };

/** Where in the round `t` falls: the step and how far through it (0..1). */
export function stepAt(t: number): { kind: Step["kind"]; p: number; d: number } {
  "worklet";
  let s = ((t % ORBIT_ROUND) + ORBIT_ROUND) % ORBIT_ROUND;
  for (let i = 0; i < SCRIPT.length; i++) {
    const step = SCRIPT[i];
    if (s < step.d) return { kind: step.kind, p: s / step.d, d: step.d };
    s -= step.d;
  }
  return { kind: "orbit", p: 0, d: SCRIPT[0].d };
}

/** The tiles and the icon at `t` seconds. */
export function orbitAt(t: number): OrbitFrame {
  "worklet";
  const { kind, p, d } = stepAt(t);
  const f0 = orbit(0, t);
  const f1 = orbit(1, t);
  const f2 = orbit(2, t);
  let t0 = f0;
  let t1 = f1;
  let t2 = f2;
  let icon = 1;
  if (kind === "ring") {
    // Into the ring for the first MOVE seconds, out of it for the last.
    const s = p * d;
    const k = ease(Math.min(1, s / MOVE, (d - s) / MOVE));
    t0 = blend(f0, ring(0, t), k);
    t1 = blend(f1, ring(1, t), k);
    t2 = blend(f2, ring(2, t), k);
  } else if (kind === "gather") {
    const k = ease(p);
    t0 = blend(f0, CENTRE, k);
    t1 = blend(f1, CENTRE, k);
    t2 = blend(f2, CENTRE, k);
    icon = 1 + 0.06 * k;
  } else if (kind === "swell") {
    t0 = CENTRE;
    t1 = CENTRE;
    t2 = CENTRE;
    icon = 1.06 + 0.16 * Math.sin(Math.PI * p);
  } else if (kind === "burst") {
    const k = ease(p);
    t0 = blend(CENTRE, f0, k);
    t1 = blend(CENTRE, f1, k);
    t2 = blend(CENTRE, f2, k);
    icon = 1.06 - 0.06 * k;
  }
  return { tiles: [t0, t1, t2], icon };
}

/** At rest (waiting on you, or reduced motion): evenly around the icon. */
export function orbitStill(): OrbitFrame {
  "worklet";
  return { tiles: [ring(0, 0), ring(1, 0), ring(2, 0)], icon: 1 };
}

/** Part of the way (`k`, 0..1) from the moving orbit to the still ring. */
export function orbitToStill(t: number, k: number): OrbitFrame {
  "worklet";
  const still = orbitStill();
  if (k >= 1) return still;
  const now = orbitAt(t);
  if (k <= 0) return now;
  return {
    tiles: [
      blend(now.tiles[0], still.tiles[0], k),
      blend(now.tiles[1], still.tiles[1], k),
      blend(now.tiles[2], still.tiles[2], k),
    ],
    icon: mix(now.icon, still.icon, k),
  };
}
