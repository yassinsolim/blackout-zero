export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type Rng = () => number;

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Frame-rate independent exponential approach. */
export const damp = (a: number, b: number, lambda: number, dt: number): number =>
  b + (a - b) * Math.exp(-lambda * dt);

/** Moves towards a target by at most `step`. */
export const approach = (a: number, b: number, step: number): number =>
  a < b ? Math.min(b, a + step) : Math.max(b, a - step);

export const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Wraps an angle to (-PI, PI]. */
export const wrapAngle = (a: number): number => {
  const r = a % TAU;
  return r > Math.PI ? r - TAU : r <= -Math.PI ? r + TAU : r;
};

export const dist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const dist2D = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.z - b.z);

/** Yaw 0 looks down -Z; positive yaw turns left; positive pitch looks up. */
export function dirFromAngles(yaw: number, pitch: number, out: Vec3): Vec3 {
  const c = Math.cos(pitch);
  out.x = -Math.sin(yaw) * c;
  out.y = Math.sin(pitch);
  out.z = -Math.cos(yaw) * c;
  return out;
}

export const yawTo = (from: Vec3, to: Vec3): number => Math.atan2(from.x - to.x, from.z - to.z);

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SPRING_STEP = 1 / 120;

/** Damped spring, semi-implicit Euler; sub-stepped, so a slow frame cannot blow it up. */
export class Spring {
  value = 0;
  vel = 0;
  constructor(
    private readonly stiffness: number,
    private readonly damping: number,
  ) {}
  update(target: number, dt: number): number {
    const n = Math.max(1, Math.ceil(dt / SPRING_STEP));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.vel += ((target - this.value) * this.stiffness - this.vel * this.damping) * h;
      this.value += this.vel * h;
    }
    return this.value;
  }
  reset(): void {
    this.value = 0;
    this.vel = 0;
  }
}
