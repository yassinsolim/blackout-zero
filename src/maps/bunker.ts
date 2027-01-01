import type { Vec3 } from '../engine/math';
import { BLOCK_ALL, BLOCK_MOVE } from '../physics/collision';
import { BoxList, type MapData } from './types';
import type { WeaponId } from '../weapons/defs';
import type { PerkId } from '../modes/economy';

export const WALL_HEIGHT = 3.4;
const X = 16;
const Z = 9;
const T = 0.5;
const DIVIDER = 5;

export const WINDOW = { width: 1.7, sill: 0.95, top: 2.35 };

/** A boarded window. `nx, nz` points outside. */
export interface WindowSpot extends Vec3 {
  nx: number;
  nz: number;
}

export const WINDOWS: readonly WindowSpot[] = [
  { x: -X, y: 0, z: 0, nx: -1, nz: 0 },
  { x: -11, y: 0, z: -Z, nx: 0, nz: -1 },
  { x: -11, y: 0, z: Z, nx: 0, nz: 1 },
  { x: 0, y: 0, z: -Z, nx: 0, nz: -1 },
  { x: 0, y: 0, z: Z, nx: 0, nz: 1 },
  { x: 11, y: 0, z: -Z, nx: 0, nz: -1 },
  { x: 11, y: 0, z: Z, nx: 0, nz: 1 },
  { x: X, y: 0, z: 0, nx: 1, nz: 0 },
];

/** Something on a wall or the floor to buy; `yaw` turns its front into the room. */
export interface FixtureSpot extends Vec3 {
  yaw: number;
}

const inner = T / 2;
export const WALL_BUYS: readonly (FixtureSpot & { weapon: WeaponId })[] = [
  { weapon: 'm870', x: -7.2, y: 1.5, z: -Z + inner, yaw: 0 },
  { weapon: 'vx7', x: -7.2, y: 1.5, z: Z - inner, yaw: Math.PI },
  { weapon: 'm416', x: 7.2, y: 1.5, z: -Z + inner, yaw: 0 },
  { weapon: 'ax50', x: 7.2, y: 1.5, z: Z - inner, yaw: Math.PI },
  { weapon: 'usp45', x: DIVIDER - inner, y: 1.5, z: 1.9, yaw: -Math.PI / 2 },
];

export const PERK_SPOTS: readonly (FixtureSpot & { perk: PerkId })[] = [
  { perk: 'juggernaut', x: -X + 0.72, y: 0, z: -5, yaw: Math.PI / 2 },
  { perk: 'sleight', x: X - 0.72, y: 0, z: 5, yaw: -Math.PI / 2 },
  { perk: 'doubletap', x: -DIVIDER + 0.72, y: 0, z: 0, yaw: Math.PI / 2 },
];

export const CRATE_SPOT: FixtureSpot = { x: DIVIDER - 0.75, y: 0, z: -0.9, yaw: -Math.PI / 2 };
export const UPGRADE_SPOT: FixtureSpot = { x: DIVIDER + 0.85, y: 0, z: 0, yaw: Math.PI / 2 };
export const BUNKER_SPAWN = { x: 0, y: 0, z: 3.5, yaw: 0 };

/** Roofed rectangles (x0, z0, x1, z1); the yard between them is open to the rain. */
export const ROOFS: readonly (readonly [number, number, number, number])[] = [
  [-X - T / 2, -Z - T / 2, -DIVIDER + T / 2, Z + T / 2],
  [DIVIDER - T / 2, -Z - T / 2, X + T / 2, Z + T / 2],
];

export function bunker(): MapData {
  const b = new BoxList();
  b.add('slab', 0, -1, 0, X * 2 + T, 1, Z * 2 + T);
  // Outside ground is lower so the slab edge reads; zombies there ignore collision.
  b.add('mud', 0, -1.03, 0, 80, 1, 64);

  /** Wall along one axis with openings cut out. `to` of 0 is a doorway. */
  const wall = (
    along: 'x' | 'z', fixed: number, from: number, to: number,
    openings: readonly { at: number; width: number; sill: number; top: number }[],
  ): void => {
    const put = (a: number, c: number, y: number, h: number, flags = BLOCK_ALL, surface: 'concrete' | 'none' = 'concrete'): void => {
      const mid = (a + c) / 2;
      const len = c - a;
      if (along === 'x') b.add(surface, mid, y, fixed, len, h, T, 0xffffff, flags);
      else b.add(surface, fixed, y, mid, T, h, len, 0xffffff, flags);
    };
    let cursor = from;
    for (const o of openings) {
      const a = o.at - o.width / 2;
      const c = o.at + o.width / 2;
      put(cursor, a, 0, WALL_HEIGHT);
      if (o.sill > 0) {
        put(a, c, 0, o.sill);
        // The player cannot leave through a window; bullets can.
        put(a, c, o.sill, o.top - o.sill, BLOCK_MOVE, 'none');
      }
      put(a, c, o.top, WALL_HEIGHT - o.top);
      cursor = c;
    }
    put(cursor, to, 0, WALL_HEIGHT);
  };

  const win = (at: number): { at: number; width: number; sill: number; top: number } => ({ at, ...WINDOW });
  for (const s of [-1, 1]) {
    wall('x', s * Z, -X - T / 2, X + T / 2, [win(-11), win(0), win(11)]);
    wall('z', s * X, -Z + T / 2, Z - T / 2, [win(0)]);
    wall('z', s * DIVIDER, -Z + T / 2, Z - T / 2, [
      { at: -5.4, width: 2.3, sill: 0, top: 2.6 },
      { at: 5.4, width: 2.3, sill: 0, top: 2.6 },
    ]);
    b.add('none', 0, WALL_HEIGHT, s * Z, 11, 5, T, 0, BLOCK_MOVE);
  }
  for (const [x0, z0, x1, z1] of ROOFS)
    b.add('concrete', (x0 + x1) / 2, WALL_HEIGHT, (z0 + z1) / 2, x1 - x0, 0.45, z1 - z0, 0xb9b9b4);

  // Columns and clutter: enough to break sight, never enough to trap anyone.
  for (const s of [-1, 1]) {
    b.add('concrete', s * 10.5, 0, -3.4, 0.7, WALL_HEIGHT, 0.7, 0xc9c6bd);
    b.add('concrete', s * 10.5, 0, 3.4, 0.7, WALL_HEIGHT, 0.7, 0xc9c6bd);
  }
  b.add('wood', -14.7, 0, 7.6, 1.3, 1.3, 1.3);
  b.add('wood', -13.3, 0, 7.8, 1, 1, 1);
  b.add('steel', 14.6, 0, -7.4, 1.7, 1.5, 2, 0x6c7a5d);
  b.add('steel', -8, 0, 0, 2.2, 0.85, 1.1, 0x59625c);
  b.add('concrete', -2.6, 0, -4.2, 2.2, 0.9, 0.6);
  b.add('concrete', 2.6, 0, 5.2, 2.2, 0.9, 0.6);

  // Machines
  for (const p of PERK_SPOTS) b.add('none', p.x, 0, p.z, 0.95, 2.1, 1.1);
  b.add('none', CRATE_SPOT.x, 0, CRATE_SPOT.z, 0.9, 0.8, 1.9);
  b.add('none', UPGRADE_SPOT.x, 0, UPGRADE_SPOT.z, 1.1, 1.5, 1.7);

  const edge = T / 2;
  return {
    name: 'Der Bunker',
    boxes: b.boxes,
    bounds: { minX: -X + edge, maxX: X - edge, minZ: -Z + edge, maxZ: Z - edge },
  };
}
