import { BLOCK_ALL, type Box } from '../physics/collision';
import type { NavBounds } from '../ai/navgraph';
import type { Vec3 } from '../engine/math';
import type { ContainerSpot } from './containers';

export type Surface =
  | 'asphalt' | 'concrete' | 'slab' | 'container' | 'tread' | 'hazard' | 'wood' | 'steel' | 'mud' | 'none';

export interface MapBox extends Box {
  surface: Surface;
  tint: number;
  /** One slice of a turned box: it collides, and the whole box is drawn from `MapData.turned`. */
  slice?: true;
}

/** A box turned about its vertical axis; `box` is the unturned one. */
export interface TurnedBox {
  box: MapBox;
  yaw: number;
}

export interface SpawnPoint extends Vec3 {
  yaw: number;
  /** Side this spawn belongs to when the match starts. */
  team: number;
}

export interface MapData {
  name: string;
  boxes: MapBox[];
  turned: TurnedBox[];
  bounds: NavBounds;
}

export interface ArenaMap extends MapData {
  kind: 'arena';
  spawns: readonly SpawnPoint[];
  containers: readonly ContainerSpot[];
  floodlights: readonly Floodlight[];
  signs: readonly Sign[];
}

/** Thickness of the slices that stand in for a turned box. */
const SLICE = 0.3;

/** Collects boxes by centre and size; `y` is the underside. */
export class BoxList {
  readonly boxes: MapBox[] = [];
  readonly turnedBoxes: TurnedBox[] = [];

  add(
    surface: Surface,
    x: number, y: number, z: number,
    w: number, h: number, d: number,
    tint = 0xffffff,
    flags = BLOCK_ALL,
  ): this {
    this.boxes.push({
      min: { x: x - w / 2, y, z: z - d / 2 },
      max: { x: x + w / 2, y: y + h, z: z + d / 2 },
      surface,
      tint,
      flags,
    });
    return this;
  }

  /**
   * A box at any angle. Collision only knows axis-aligned boxes, so the footprint is cut into thin
   * slices along z, each as wide as the turned box is there.
   */
  turned(
    surface: Surface,
    x: number, y: number, z: number,
    w: number, h: number, d: number,
    yaw: number, tint = 0xffffff,
  ): this {
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const straight = Math.abs(sin) < 1e-6 || Math.abs(cos) < 1e-6;
    if (straight) return Math.abs(sin) < 1e-6 ? this.add(surface, x, y, z, w, h, d, tint) : this.add(surface, x, y, z, d, h, w, tint);

    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
      const u = (a * w) / 2;
      const v = (b * d) / 2;
      return { x: u * cos + v * sin, z: v * cos - u * sin };
    });
    const reach = Math.max(...corners.map((c) => c.z));
    const n = Math.ceil((reach * 2) / SLICE);
    const step = (reach * 2) / n;
    for (let i = 0; i < n; i++) {
      const at = -reach + (i + 0.5) * step;
      let lo = Infinity;
      let hi = -Infinity;
      corners.forEach((a, k) => {
        const b = corners[(k + 1) % 4];
        const t = (at - a.z) / (b.z - a.z);
        if (!(t >= 0 && t <= 1)) return;
        const cut = a.x + (b.x - a.x) * t;
        lo = Math.min(lo, cut);
        hi = Math.max(hi, cut);
      });
      this.add(surface, x + (lo + hi) / 2, y, z + at, hi - lo, h, step, tint);
      this.boxes[this.boxes.length - 1].slice = true;
    }
    const whole = new BoxList().add(surface, 0, y, 0, w, h, d, tint).boxes[0];
    whole.min.x += x;
    whole.max.x += x;
    whole.min.z += z;
    whole.max.z += z;
    this.turnedBoxes.push({ box: whole, yaw });
    return this;
  }
}

export interface Floodlight {
  x: number;
  z: number;
}

export interface Sign {
  text: string;
  sub: string;
  x: number;
  z: number;
  yaw: number;
}
