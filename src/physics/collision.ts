import type { Vec3 } from '../engine/math';

/** Blocks characters. */
export const BLOCK_MOVE = 1;
/** Blocks bullets and sight. */
export const BLOCK_SHOT = 2;
export const BLOCK_ALL = BLOCK_MOVE | BLOCK_SHOT;

export interface Box {
  min: Vec3;
  max: Vec3;
  flags: number;
}

export interface RayHit {
  t: number;
  nx: number;
  ny: number;
  nz: number;
  box: Box | null;
}

export type HitZone = 'head' | 'body' | 'legs';

/** Anything a bullet can hit. `pos` is the feet. */
export interface Target {
  id: number;
  team: number;
  alive: boolean;
  pos: Vec3;
  height: number;
  radius: number;
}

const EPS = 1e-4;
export const STEP_HEIGHT = 0.42;
export const HEAD_RADIUS = 0.17;

export const makeHit = (): RayHit => ({ t: Infinity, nx: 0, ny: 0, nz: 0, box: null });

/** Slab test. Returns the entry distance, or -1 for a miss. A ray starting inside reports a miss. */
export function rayBox(o: Vec3, d: Vec3, min: Vec3, max: Vec3, maxT: number, out?: RayHit): number {
  let near = -Infinity;
  let far = maxT;
  let axis = 0;
  for (let i = 0; i < 3; i++) {
    const k = i === 0 ? 'x' : i === 1 ? 'y' : 'z';
    const dk = d[k];
    if (Math.abs(dk) < 1e-9) {
      if (o[k] < min[k] || o[k] > max[k]) return -1;
      continue;
    }
    let t0 = (min[k] - o[k]) / dk;
    let t1 = (max[k] - o[k]) / dk;
    if (t0 > t1) {
      const s = t0;
      t0 = t1;
      t1 = s;
    }
    if (t0 > near) {
      near = t0;
      axis = i;
    }
    if (t1 < far) far = t1;
    if (near > far) return -1;
  }
  if (near < 0) return -1;
  if (out) {
    out.t = near;
    out.nx = axis === 0 ? -Math.sign(d.x) : 0;
    out.ny = axis === 1 ? -Math.sign(d.y) : 0;
    out.nz = axis === 2 ? -Math.sign(d.z) : 0;
  }
  return near;
}

const tMin: Vec3 = { x: 0, y: 0, z: 0 };
const tMax: Vec3 = { x: 0, y: 0, z: 0 };

/** Head sphere first, then the body box. `d` must be normalised. Returns -1 for a miss. */
export function rayTarget(o: Vec3, d: Vec3, target: Target, maxT: number, zone: { value: HitZone }): number {
  const p = target.pos;
  const r = HEAD_RADIUS * (target.radius / 0.3);
  const ox = o.x - p.x;
  const oy = o.y - (p.y + target.height - r);
  const oz = o.z - p.z;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const disc = b * b - (ox * ox + oy * oy + oz * oz - r * r);
  let best = -1;
  if (disc >= 0) {
    const t = -b - Math.sqrt(disc);
    if (t >= 0 && t <= maxT) {
      best = t;
      zone.value = 'head';
    }
  }
  tMin.x = p.x - target.radius;
  tMin.y = p.y;
  tMin.z = p.z - target.radius;
  tMax.x = p.x + target.radius;
  tMax.y = p.y + target.height - r * 2;
  tMax.z = p.z + target.radius;
  const t = rayBox(o, d, tMin, tMax, maxT);
  if (t >= 0 && (best < 0 || t < best)) {
    best = t;
    zone.value = o.y + d.y * t < p.y + target.height * 0.45 ? 'legs' : 'body';
  }
  return best;
}

export interface CharacterBody {
  pos: Vec3;
  vel: Vec3;
  /** Half width of the square footprint. */
  half: number;
  height: number;
  grounded: boolean;
}

export class CollisionWorld {
  constructor(readonly boxes: readonly Box[]) {}

  /** Nearest bullet-blocking surface. `d` must be normalised. */
  raycast(o: Vec3, d: Vec3, maxT: number, out: RayHit): boolean {
    out.t = maxT;
    out.box = null;
    let hit = false;
    for (const b of this.boxes) {
      if (b.flags & BLOCK_SHOT && rayBox(o, d, b.min, b.max, out.t, out) >= 0) {
        out.box = b;
        hit = true;
      }
    }
    return hit;
  }

  /** True when nothing blocks sight between two points. */
  clear(a: Vec3, b: Vec3): boolean {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < EPS) return true;
    const d = { x: dx / len, y: dy / len, z: dz / len };
    for (const box of this.boxes) {
      if (box.flags & BLOCK_SHOT && rayBox(a, d, box.min, box.max, len) >= 0) return false;
    }
    return true;
  }

  overlaps(x: number, y: number, z: number, half: number, height: number): boolean {
    for (const b of this.boxes) {
      if (
        b.flags & BLOCK_MOVE &&
        x + half > b.min.x &&
        x - half < b.max.x &&
        z + half > b.min.z &&
        z - half < b.max.z &&
        y + height > b.min.y &&
        y < b.max.y
      )
        return true;
    }
    return false;
  }

  /**
   * Height a character standing at `y` would stand at after moving to (x, z), climbing at most
   * one step; NaN when blocked.
   */
  floorAt(x: number, z: number, y: number, half: number, height: number): number {
    let best = -Infinity;
    for (const b of this.boxes) {
      if (
        b.flags & BLOCK_MOVE &&
        x + half > b.min.x &&
        x - half < b.max.x &&
        z + half > b.min.z &&
        z - half < b.max.z &&
        b.max.y <= y + STEP_HEIGHT &&
        b.max.y > best
      )
        best = b.max.y;
    }
    return best === -Infinity || this.overlaps(x, best + 0.02, z, half, height) ? NaN : best;
  }

  /** Moves a character by its velocity, sliding along walls and climbing steps. */
  move(body: CharacterBody, dt: number): void {
    const wasGrounded = body.grounded;
    this.slide(body, 'x', body.vel.x * dt, wasGrounded);
    this.slide(body, 'z', body.vel.z * dt, wasGrounded);

    const { pos, vel, half, height } = body;
    const dy = vel.y * dt;
    pos.y += dy;
    body.grounded = false;
    for (const b of this.boxes) {
      if (
        !(b.flags & BLOCK_MOVE) ||
        pos.x + half <= b.min.x ||
        pos.x - half >= b.max.x ||
        pos.z + half <= b.min.z ||
        pos.z - half >= b.max.z ||
        pos.y + height <= b.min.y ||
        pos.y >= b.max.y
      )
        continue;
      if (dy <= 0) {
        pos.y = b.max.y;
        body.grounded = true;
      } else {
        pos.y = b.min.y - height - EPS;
      }
      vel.y = 0;
    }
    // Walking down stairs: stay on them instead of hopping.
    if (wasGrounded && !body.grounded && vel.y <= 0) {
      const floor = this.floorAt(pos.x, pos.z, pos.y - STEP_HEIGHT + 0.02, half, height);
      if (!Number.isNaN(floor) && pos.y - floor <= STEP_HEIGHT) {
        pos.y = floor;
        vel.y = 0;
        body.grounded = true;
      }
    }
  }

  private slide(body: CharacterBody, axis: 'x' | 'z', delta: number, canStep: boolean): void {
    if (delta === 0) return;
    const { pos, half, height } = body;
    const start = pos[axis];
    pos[axis] = start + delta;
    let limit = pos[axis];
    let top = -Infinity;
    for (const b of this.boxes) {
      if (
        !(b.flags & BLOCK_MOVE) ||
        pos.x + half <= b.min.x ||
        pos.x - half >= b.max.x ||
        pos.z + half <= b.min.z ||
        pos.z - half >= b.max.z ||
        pos.y + height <= b.min.y ||
        pos.y + EPS >= b.max.y
      )
        continue;
      if (b.max.y > top) top = b.max.y;
      if (delta > 0) limit = Math.min(limit, b.min[axis] - half - EPS);
      else limit = Math.max(limit, b.max[axis] + half + EPS);
    }
    if (top === -Infinity) return;
    if (canStep && top - pos.y <= STEP_HEIGHT && !this.overlaps(pos.x, top + EPS, pos.z, half, height)) {
      pos.y = top;
      return;
    }
    // Never push further back than the starting point: an overlap at the start must not teleport.
    pos[axis] = delta > 0 ? Math.max(start, limit) : Math.min(start, limit);
    body.vel[axis] = 0;
  }
}
