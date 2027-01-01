import { BLOCK_MOVE } from '../physics/collision';
import type { BoxList } from './types';

export interface ContainerSpot {
  x: number;
  z: number;
  /** Turn about the vertical axis; at 0 the long side runs along x and the doors face +x. */
  yaw: number;
  tint: number;
  /** Underside; stacked containers stand on another one. */
  y?: number;
}

export const CONTAINER = { length: 6, width: 2.4, height: 2.6 };

export function addContainers(b: BoxList, spots: readonly ContainerSpot[]): void {
  const { length, width, height } = CONTAINER;
  for (const c of spots) b.turned('container', c.x, c.y ?? 0, c.z, length, height, width, c.yaw, c.tint);
}

/** Height of every catwalk. */
export const DECK_Y = 2.8;

/** Outer wall, with an unseen one above it so nobody jumps out. */
export function addPerimeter(b: BoxList, w: number, d: number, tint: number): void {
  for (const s of [-1, 1]) {
    b.add('concrete', 0, 0, (s * (d + 1)) / 2, w + 2, 4.2, 1, tint);
    b.add('concrete', (s * (w + 1)) / 2, 0, 0, 1, 4.2, d, tint);
    b.add('none', 0, 4.2, (s * (d + 1)) / 2, w + 2, 6, 1, 0, BLOCK_MOVE);
    b.add('none', (s * (w + 1)) / 2, 4.2, 0, 1, 6, d, 0, BLOCK_MOVE);
  }
}

/** Catwalk railing: stops people, not bullets. */
export function addRail(b: BoxList, x: number, z: number, w: number, d: number): void {
  b.add('none', x, DECK_Y, z, w, 1.05, d, 0, BLOCK_MOVE);
}
