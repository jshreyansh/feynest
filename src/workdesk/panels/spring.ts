/**
 * The grid's motion (T-111). Feynest's fixed curves (utils/motion.ts) can't
 * be caught halfway, so what you can grab moves on springs: critically
 * damped, so nothing overshoots (the same rule), and keeping its speed when
 * it's sent somewhere else mid-flight.
 */
import type { Rect } from "./panelTree";

/** About how long a move takes to look finished, seconds. */
export const SPRING_RESPONSE = 0.34;
const NEAR = 0.1;
const SLOW = 4;

export class Spring {
  value: number;
  target: number;
  speed = 0;
  private readonly omega: number;

  constructor(value: number, response = SPRING_RESPONSE) {
    this.value = value;
    this.target = value;
    this.omega = (2 * Math.PI) / response;
  }
  jump(value: number): void {
    this.value = this.target = value;
    this.speed = 0;
  }
  /** Exact for any step, so a dropped frame changes nothing about where it ends up. */
  step(dt: number): void {
    if (this.still) return;
    const gap = this.value - this.target;
    const c = this.speed + this.omega * gap;
    const decay = Math.exp(-this.omega * dt);
    this.value = this.target + (gap + c * dt) * decay;
    this.speed = (this.speed - this.omega * c * dt) * decay;
    if (Math.abs(this.value - this.target) < NEAR && Math.abs(this.speed) < SLOW) this.jump(this.target);
  }
  get still(): boolean {
    return this.value === this.target && this.speed === 0;
  }
}

/** A box on four springs. */
export class SpringBox {
  readonly x: Spring;
  readonly y: Spring;
  readonly w: Spring;
  readonly h: Spring;

  constructor(r: Rect, response?: number) {
    this.x = new Spring(r.x, response);
    this.y = new Spring(r.y, response);
    this.w = new Spring(r.w, response);
    this.h = new Spring(r.h, response);
  }
  private get all(): Spring[] {
    return [this.x, this.y, this.w, this.h];
  }
  to(r: Rect): void {
    this.x.target = r.x;
    this.y.target = r.y;
    this.w.target = r.w;
    this.h.target = r.h;
  }
  jump(r: Rect): void {
    this.x.jump(r.x);
    this.y.jump(r.y);
    this.w.jump(r.w);
    this.h.jump(r.h);
  }
  /** A new resting place taken at once, keeping whatever move is still under way relative to it. */
  shift(r: Rect): void {
    for (const k of ["x", "y", "w", "h"] as const) {
      const s = this[k];
      s.value += r[k] - s.target;
      s.target = r[k];
    }
  }
  step(dt: number): void {
    for (const s of this.all) s.step(dt);
  }
  get rect(): Rect {
    return { x: this.x.value, y: this.y.value, w: Math.max(0, this.w.value), h: Math.max(0, this.h.value) };
  }
  get target(): Rect {
    return { x: this.x.target, y: this.y.target, w: this.w.target, h: this.h.target };
  }
  get still(): boolean {
    return this.all.every((s) => s.still);
  }
}
