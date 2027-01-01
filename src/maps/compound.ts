import type { Vec3 } from '../engine/math';
import type { PerkId } from '../modes/economy';
import { BLOCK_ALL, BLOCK_MOVE } from '../physics/collision';
import type { WeaponId } from '../weapons/defs';
import type { BoxList, MapData } from './types';

/** What every zombies map is made of: walls with boarded windows, and things to buy. */

export const WALL_HEIGHT = 3.4;
export const WALL_THICKNESS = 0.5;
export const WINDOW = { width: 1.7, sill: 0.95, top: 2.35 };

/** A boarded window. `nx, nz` points outside. */
export interface WindowSpot extends Vec3 {
  nx: number;
  nz: number;
}

/** Something on a wall or the floor to buy; `yaw` turns its front into the room. */
export interface FixtureSpot extends Vec3 {
  yaw: number;
}
export type WallBuy = FixtureSpot & { weapon: WeaponId };
export type PerkSpot = FixtureSpot & { perk: PerkId };

/** Roofed rectangle x0, z0, x1, z1. */
export type Roof = readonly [number, number, number, number];

export interface ZombiesMap extends MapData {
  kind: 'zombies';
  windows: readonly WindowSpot[];
  wallBuys: readonly WallBuy[];
  perks: readonly PerkSpot[];
  crate: FixtureSpot;
  upgrade: FixtureSpot;
  spawn: FixtureSpot;
  roofs: readonly Roof[];
}

export interface Opening {
  at: number;
  width: number;
  /** 0 is a doorway. */
  sill: number;
  top: number;
}

export const windowAt = (at: number): Opening => ({ at, ...WINDOW });

/** Wall along one axis with openings cut out. */
export function addWall(b: BoxList, along: 'x' | 'z', fixed: number, from: number, to: number, openings: readonly Opening[], tint = 0xffffff): void {
  const put = (a: number, c: number, y: number, h: number, flags = BLOCK_ALL, surface: 'concrete' | 'none' = 'concrete'): void => {
    const mid = (a + c) / 2;
    const len = c - a;
    if (along === 'x') b.add(surface, mid, y, fixed, len, h, WALL_THICKNESS, tint, flags);
    else b.add(surface, fixed, y, mid, WALL_THICKNESS, h, len, tint, flags);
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
}

/** Collision for the machines; `Fixtures` draws them. Each is wide across its front. */
export function addMachines(b: BoxList, perks: readonly PerkSpot[], crate: FixtureSpot, upgrade: FixtureSpot): void {
  const put = (s: FixtureSpot, depth: number, h: number, width: number): void => {
    const sideways = Math.abs(Math.sin(s.yaw)) > 0.5;
    b.add('none', s.x, 0, s.z, sideways ? depth : width, h, sideways ? width : depth);
  };
  for (const p of perks) put(p, 0.95, 2.1, 1.1);
  put(crate, 0.9, 0.8, 1.9);
  put(upgrade, 1.1, 1.5, 1.7);
}
