import { BLOCK_MOVE } from '../physics/collision';
import { BoxList, type MapData, type SpawnPoint } from './types';

export const DECK_Y = 2.8;

export interface ContainerSpot {
  x: number;
  z: number;
  /** Long axis along x. */
  alongX: boolean;
  tint: number;
}

const C = { rust: 0xa8452c, blue: 0x2f5d86, green: 0x4d6b4a, sand: 0xb69a63, grey: 0x7f878c };
export const CONTAINER = { length: 6, width: 2.4, height: 2.6 };

/** One half of the yard; the other half is this one turned 180 degrees, so both teams get the same map. */
const HALF_CONTAINERS: readonly ContainerSpot[] = [
  { x: -13, z: -6, alongX: true, tint: C.blue },
  { x: -2, z: -6, alongX: true, tint: C.rust },
  { x: 9.5, z: -6, alongX: true, tint: C.sand },
  { x: -5, z: -13.9, alongX: false, tint: C.green },
  { x: 12.5, z: -15.6, alongX: true, tint: C.grey },
];

export const CONTAINERS: readonly ContainerSpot[] = [
  ...HALF_CONTAINERS,
  ...HALF_CONTAINERS.map((c, i) => ({
    ...c,
    x: -c.x,
    z: -c.z,
    tint: [C.sand, C.green, C.blue, C.rust, C.grey][i],
  })),
];

export const FLOODLIGHTS = [
  { x: -22.4, z: -16.4 },
  { x: 22.4, z: -16.4 },
  { x: -22.4, z: 16.4 },
  { x: 22.4, z: 16.4 },
] as const;

export const ARENA_SPAWNS: readonly SpawnPoint[] = [-1, 1].flatMap((side) =>
  [-14.5, -11, -7.8, -1.6, 1.6, 7.8, 11, 14.5].map((z, i) => ({
    x: side * (i % 2 ? 21 : 22.2),
    y: 0,
    z,
    yaw: side < 0 ? -Math.PI / 2 : Math.PI / 2,
    team: side < 0 ? 0 : 1,
  })),
);

export function killhouse(): MapData {
  const b = new BoxList();
  b.add('asphalt', 0, -1, 0, 50, 1, 36);

  // Perimeter, with an unseen wall above it so nobody jumps out.
  for (const s of [-1, 1]) {
    b.add('concrete', 0, 0, s * 17.5, 50, 4.2, 1, 0xd8d4cc);
    b.add('concrete', s * 24.5, 0, 0, 1, 4.2, 34, 0xd8d4cc);
    b.add('none', 0, 4.2, s * 17.5, 50, 6, 1, 0, BLOCK_MOVE);
    b.add('none', s * 24.5, 4.2, 0, 1, 6, 34, 0, BLOCK_MOVE);
  }

  for (const c of CONTAINERS) {
    const { length: l, width: w, height: h } = CONTAINER;
    b.add('container', c.x, 0, c.z, c.alongX ? l : w, h, c.alongX ? w : l, c.tint);
  }

  // Catwalk over the centre lane. Rails stop people, not bullets.
  b.add('tread', 0, DECK_Y - 0.14, 0, 2.4, 0.14, 18.4);
  for (const s of [-1, 1]) {
    // Stairs: the north flight drops east, the south flight west.
    for (let i = 0; i < 7; i++) {
      const top = DECK_Y - (i + 1) * 0.35;
      b.add('tread', s * (1.45 + i * 0.5), 0, -s * 8.4, 0.5, top, 1.6);
    }
    const rail = (x: number, z: number, w: number, d: number): void => {
      b.add('none', x, DECK_Y, z, w, 1.05, d, 0, BLOCK_MOVE);
    };
    rail(0, s * 9.2, 2.4, 0.08);
    rail(s * 1.2, -s * 7.4, 0.08, 0.4);
    rail(s * 1.2, 0, 0.08, 9.6);
    rail(s * 1.2, s * 8.2, 0.08, 2);
    // Supports
    for (const x of [-1.05, 1.05]) b.add('steel', x, 0, s * 4, 0.18, DECK_Y - 0.14, 0.18, 0x5b6166);
  }

  const mirrored = (fn: (s: number) => void): void => {
    fn(1);
    fn(-1);
  };
  mirrored((s) => {
    const at = (
      surface: 'concrete' | 'hazard' | 'wood' | 'steel',
      x: number, z: number, w: number, h: number, d: number, tint = 0xffffff, y = 0,
    ): void => {
      b.add(surface, s * x, y, s * z, w, h, d, tint);
    };
    // Spawn shield
    at('concrete', -17.6, 0, 0.5, 2.6, 7, 0xcfcac0);
    at('hazard', -17.6, 0, 0.56, 0.3, 7.06);
    // Centre lane
    at('concrete', -6.2, -1.6, 0.7, 1.05, 2.8);
    at('concrete', -11.5, 1.9, 2.8, 1.05, 0.7);
    at('wood', -3.4, 2.5, 1.2, 1.2, 1.2);
    at('hazard', -14.4, -1.8, 0.9, 1.15, 0.9);
    // North lane
    at('wood', -10.6, -10.4, 1.3, 1.3, 1.3);
    at('wood', -9.2, -10.7, 1.1, 1.1, 1.1);
    at('wood', -10.5, -10.5, 0.9, 0.9, 0.9, 0xffffff, 1.3);
    at('concrete', -16, -13.2, 0.7, 1.05, 2.8);
    at('concrete', 1.8, -13, 2.8, 1.05, 0.7);
    at('steel', 7.4, -11, 1.1, 1.7, 2.1, 0x6f7f6a);
    at('hazard', 16.2, -10.4, 0.9, 1.15, 0.9);
    at('wood', 4.6, -15.9, 1.4, 1.4, 1.4);
    at('concrete', 18.6, -7.4, 0.5, 2.6, 3.4, 0xcfcac0);
  });

  return { name: 'Killhouse', boxes: b.boxes, bounds: { minX: -24, maxX: 24, minZ: -17, maxZ: 17 } };
}
