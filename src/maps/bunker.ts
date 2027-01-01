import { BLOCK_MOVE } from '../physics/collision';
import {
  addMachines, addWall, WALL_HEIGHT, WALL_THICKNESS, windowAt,
  type FixtureSpot, type PerkSpot, type Roof, type WallBuy, type WindowSpot, type ZombiesMap,
} from './compound';
import { BoxList } from './types';

const X = 16;
const Z = 9;
const T = WALL_THICKNESS;
const DIVIDER = 5;

const WINDOWS: readonly WindowSpot[] = [
  { x: -X, y: 0, z: 0, nx: -1, nz: 0 },
  { x: -11, y: 0, z: -Z, nx: 0, nz: -1 },
  { x: -11, y: 0, z: Z, nx: 0, nz: 1 },
  { x: 0, y: 0, z: -Z, nx: 0, nz: -1 },
  { x: 0, y: 0, z: Z, nx: 0, nz: 1 },
  { x: 11, y: 0, z: -Z, nx: 0, nz: -1 },
  { x: 11, y: 0, z: Z, nx: 0, nz: 1 },
  { x: X, y: 0, z: 0, nx: 1, nz: 0 },
];

const inner = T / 2;
const WALL_BUYS: readonly WallBuy[] = [
  { weapon: 'm870', x: -7.2, y: 1.5, z: -Z + inner, yaw: 0 },
  { weapon: 'vx7', x: -7.2, y: 1.5, z: Z - inner, yaw: Math.PI },
  { weapon: 'm416', x: 7.2, y: 1.5, z: -Z + inner, yaw: 0 },
  { weapon: 'ax50', x: 7.2, y: 1.5, z: Z - inner, yaw: Math.PI },
  { weapon: 'usp45', x: DIVIDER - inner, y: 1.5, z: 1.9, yaw: -Math.PI / 2 },
];

const PERK_SPOTS: readonly PerkSpot[] = [
  { perk: 'juggernaut', x: -X + 0.72, y: 0, z: -5, yaw: Math.PI / 2 },
  { perk: 'sleight', x: X - 0.72, y: 0, z: 5, yaw: -Math.PI / 2 },
  { perk: 'doubletap', x: -DIVIDER + 0.72, y: 0, z: 0, yaw: Math.PI / 2 },
];

const CRATE_SPOT: FixtureSpot = { x: DIVIDER - 0.75, y: 0, z: -0.9, yaw: -Math.PI / 2 };
const UPGRADE_SPOT: FixtureSpot = { x: DIVIDER + 0.85, y: 0, z: 0, yaw: Math.PI / 2 };
const SPAWN = { x: 0, y: 0, z: 3.5, yaw: 0 };

/** The yard between them is open to the rain. */
const ROOFS: readonly Roof[] = [
  [-X - T / 2, -Z - T / 2, -DIVIDER + T / 2, Z + T / 2],
  [DIVIDER - T / 2, -Z - T / 2, X + T / 2, Z + T / 2],
];

export function bunker(): ZombiesMap {
  const b = new BoxList();
  b.add('slab', 0, -1, 0, X * 2 + T, 1, Z * 2 + T);
  // Outside ground is lower so the slab edge reads; zombies there ignore collision.
  b.add('mud', 0, -1.03, 0, 80, 1, 64);

  for (const s of [-1, 1]) {
    addWall(b, 'x', s * Z, -X - T / 2, X + T / 2, [windowAt(-11), windowAt(0), windowAt(11)]);
    addWall(b, 'z', s * X, -Z + T / 2, Z - T / 2, [windowAt(0)]);
    addWall(b, 'z', s * DIVIDER, -Z + T / 2, Z - T / 2, [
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

  addMachines(b, PERK_SPOTS, CRATE_SPOT, UPGRADE_SPOT);

  const edge = T / 2;
  return {
    kind: 'zombies',
    name: 'Der Bunker',
    boxes: b.boxes,
    turned: b.turnedBoxes,
    bounds: { minX: -X + edge, maxX: X - edge, minZ: -Z + edge, maxZ: Z - edge },
    windows: WINDOWS,
    wallBuys: WALL_BUYS,
    perks: PERK_SPOTS,
    crate: CRATE_SPOT,
    upgrade: UPGRADE_SPOT,
    spawn: SPAWN,
    roofs: ROOFS,
  };
}
