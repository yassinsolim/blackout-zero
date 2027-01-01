import { BLOCK_MOVE } from '../physics/collision';
import {
  addMachines, addWall, WALL_HEIGHT, WALL_THICKNESS, windowAt,
  type FixtureSpot, type PerkSpot, type WallBuy, type WindowSpot, type ZombiesMap,
} from './compound';
import { BoxList } from './types';

const X = 15;
const Z = 12;
const T = WALL_THICKNESS;
const inner = T / 2;
const STONE = 0xc8c3b4;

export const FOUNTAIN = { radius: 2.5, rim: 0.7 };
/** Broken columns around the fountain. */
export const COLUMNS = [
  { x: -5.2, z: -4.6, h: 3.1 },
  { x: 5.2, z: -4.6, h: 1.5 },
  { x: -5.2, z: 4.6, h: 2.1 },
  { x: 5.2, z: 4.6, h: 3.3 },
] as const;

const WINDOWS: readonly WindowSpot[] = [
  { x: -X, y: 0, z: 0, nx: -1, nz: 0 },
  { x: X, y: 0, z: 0, nx: 1, nz: 0 },
  ...[-9, 0, 9].flatMap((x) => [-1, 1].map((s) => ({ x, y: 0, z: s * Z, nx: 0, nz: s }))),
];

const WALL_BUYS: readonly WallBuy[] = [
  { weapon: 'm870', x: 4.5, y: 1.5, z: -Z + inner, yaw: 0 },
  { weapon: 'vx7', x: -4.5, y: 1.5, z: Z - inner, yaw: Math.PI },
  { weapon: 'm416', x: -X + inner, y: 1.5, z: 4, yaw: Math.PI / 2 },
  { weapon: 'ax50', x: X - inner, y: 1.5, z: 3.6, yaw: -Math.PI / 2 },
  { weapon: 'usp45', x: -9 + inner, y: 1.5, z: 7.6, yaw: Math.PI / 2 },
];

const PERK_SPOTS: readonly PerkSpot[] = [
  { perk: 'juggernaut', x: -X + 0.72, y: 0, z: -7, yaw: Math.PI / 2 },
  { perk: 'sleight', x: X - 0.72, y: 0, z: 7.4, yaw: -Math.PI / 2 },
  { perk: 'doubletap', x: 4.8, y: 0, z: Z - 0.72, yaw: Math.PI },
];

const CRATE_SPOT: FixtureSpot = { x: -4.5, y: 0, z: -Z + 0.75, yaw: 0 };
const UPGRADE_SPOT: FixtureSpot = { x: X - 0.85, y: 0, z: -6.4, yaw: -Math.PI / 2 };

export function outpost(): ZombiesMap {
  const b = new BoxList();
  b.add('slab', 0, -1, 0, X * 2 + T, 1, Z * 2 + T, 0xd9d2c0);
  b.add('mud', 0, -1.03, 0, 84, 1, 76);

  for (const s of [-1, 1]) {
    addWall(b, 'x', s * Z, -X - T / 2, X + T / 2, [windowAt(-9), windowAt(0), windowAt(9)], STONE);
    addWall(b, 'z', s * X, -Z + T / 2, Z - T / 2, [windowAt(0)], STONE);
    // Open to the sky, but nobody climbs out.
    b.add('none', 0, WALL_HEIGHT, s * Z, X * 2 + T, 5, T, 0, BLOCK_MOVE);
    b.add('none', s * X, WALL_HEIGHT, 0, T, 5, Z * 2, 0, BLOCK_MOVE);
  }

  // The fountain is the kiting loop: wide clear ground all the way round, and no standing on it.
  const { radius: r, rim } = FOUNTAIN;
  const slices = 10;
  for (let i = 0; i < slices; i++) {
    const z = -r + ((i + 0.5) * 2 * r) / slices;
    const w = 2 * Math.sqrt(r * r - z * z);
    b.add('concrete', 0, 0, z, w, rim, (2 * r) / slices, STONE);
    b.boxes[b.boxes.length - 1].slice = true;
    b.add('none', 0, rim, z, w, 4, (2 * r) / slices, 0, BLOCK_MOVE);
  }
  b.add('none', 0, rim, 0, 0.7, 2.6, 0.7);

  for (const c of COLUMNS) b.add('concrete', c.x, 0, c.z, 0.8, c.h, 0.8, STONE);

  // Four ruined rooms in the corners. Each keeps two ways out, so none is a dead end.
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      b.add('concrete', sx * 9, 0, sz * 7.6, T, sx === sz ? 2.7 : WALL_HEIGHT, 3.2, STONE);
      b.add('concrete', sx * 11.6, 0, sz * 3.2, 2.2, sx === sz ? 1.9 : 2.5, T, STONE);
    }
  b.turned('wood', -12.6, 0, 9.9, 1.2, 1.2, 1.2, 0.4);
  b.turned('steel', 12.2, 0, 10, 1.9, 1.3, 1.2, -0.25, 0x66705c);
  b.turned('wood', -11.8, 0, -10.3, 1.1, 1.1, 1.1, -0.3);

  addMachines(b, PERK_SPOTS, CRATE_SPOT, UPGRADE_SPOT);

  return {
    kind: 'zombies',
    name: 'Outpost Courtyard',
    boxes: b.boxes,
    turned: b.turnedBoxes,
    bounds: { minX: -X + inner, maxX: X - inner, minZ: -Z + inner, maxZ: Z - inner },
    windows: WINDOWS,
    wallBuys: WALL_BUYS,
    perks: PERK_SPOTS,
    crate: CRATE_SPOT,
    upgrade: UPGRADE_SPOT,
    spawn: { x: 0, y: 0, z: 6.5, yaw: 0 },
    roofs: [],
  };
}
