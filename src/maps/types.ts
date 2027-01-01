import { BLOCK_ALL, type Box } from '../physics/collision';
import type { NavBounds } from '../ai/navgraph';
import type { Vec3 } from '../engine/math';

export type Surface =
  | 'asphalt' | 'concrete' | 'slab' | 'container' | 'tread' | 'hazard' | 'wood' | 'steel' | 'mud' | 'none';

export interface MapBox extends Box {
  surface: Surface;
  tint: number;
}

export interface SpawnPoint extends Vec3 {
  yaw: number;
  /** Side this spawn belongs to when the match starts. */
  team: number;
}

export interface MapData {
  name: string;
  boxes: MapBox[];
  bounds: NavBounds;
}

/** Collects boxes by centre and size; `y` is the underside. */
export class BoxList {
  readonly boxes: MapBox[] = [];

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
}
