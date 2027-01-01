import { addContainers, addPerimeter, addRail, CONTAINER, DECK_Y, type ContainerSpot } from './containers';
import { BoxList, type ArenaMap, type SpawnPoint } from './types';

const C = { orange: 0xc8642a, teal: 0x2f7f86, red: 0x9c3030, navy: 0x2b4470, white: 0xc9cdc8, olive: 0x6d7442, yellow: 0xc79a2b };
const UP = CONTAINER.height;
const ACROSS = -Math.PI / 2;

/**
 * One half of the yard; the other half is this one turned 180 degrees. Four containers make the cross of
 * alleys in the middle, a second row makes the lanes under the overlooks, and turned ones break the
 * long perimeter lanes.
 */
const HALF: readonly ContainerSpot[] = [
  { x: -5, z: -3.2, yaw: 0, tint: C.orange },
  { x: 5, z: -3.2, yaw: 0, tint: C.navy },
  { x: 5, z: -3.2, yaw: 0, tint: C.white, y: UP },
  { x: -7.4, z: -9, yaw: 0, tint: C.teal },
  { x: 2.2, z: -9, yaw: 0, tint: C.red },
  { x: -7.4, z: -9, yaw: 0, tint: C.yellow, y: UP },
  { x: -12.2, z: -3, yaw: 0.62, tint: C.olive },
  { x: 11.4, z: -8.6, yaw: -0.5, tint: C.teal },
  { x: -15.4, z: 3.4, yaw: ACROSS, tint: C.red },
];

const MIRROR: Record<number, number> = {
  [C.orange]: C.teal, [C.navy]: C.olive, [C.white]: C.yellow, [C.teal]: C.orange, [C.red]: C.navy, [C.yellow]: C.white, [C.olive]: C.red,
};
const CONTAINERS: readonly ContainerSpot[] = [...HALF, ...HALF.map((c) => ({ ...c, x: -c.x, z: -c.z, tint: MIRROR[c.tint] }))];

/** The overlook runs above the lane between the two rows, with stairs at both ends. */
const DECK = { x: -1.2, z: -6.1, length: 7, width: 1.6 };

const SPAWNS: readonly SpawnPoint[] = [-1, 1].flatMap((side) =>
  [-12.6, -9.4, -6.4, -2.2, 1.4, 5.4, 9, 12.4].map((z, i) => ({
    x: side * (i % 2 ? 17.6 : 18.8),
    y: 0,
    z: -side * z,
    yaw: side < 0 ? -Math.PI / 2 : Math.PI / 2,
    team: side < 0 ? 0 : 1,
  })),
);

export function yard(): ArenaMap {
  const b = new BoxList();
  b.add('asphalt', 0, -1, 0, 42, 1, 32);
  addPerimeter(b, 40, 30, 0xb9c2c4);
  addContainers(b, CONTAINERS);

  for (const s of [1, -1]) {
    const x = s * DECK.x;
    const z = s * DECK.z;
    b.add('tread', x, DECK_Y - 0.14, z, DECK.length, 0.14, DECK.width);
    for (const side of [-1, 1]) {
      addRail(b, x, z + (side * DECK.width) / 2, DECK.length, 0.08);
      for (let i = 0; i < 7; i++)
        b.add('tread', x + side * (DECK.length / 2 + 0.25 + i * 0.5), 0, z, 0.5, DECK_Y - (i + 1) * 0.35, DECK.width);
    }

    const at = (surface: 'concrete' | 'hazard' | 'wood' | 'steel', px: number, pz: number, w: number, h: number, d: number, yaw = 0, y = 0, tint = 0xffffff): void => {
      b.turned(surface, s * px, y, s * pz, w, h, d, yaw, tint);
    };
    // Crates thrown down at angles: the cross, then the perimeter lanes.
    at('wood', -0.9, -1.5, 1.2, 1.2, 1.2, 0.5);
    at('wood', -9.6, 0.5, 1.3, 1.3, 1.3, -0.35);
    at('wood', -9.5, 0.5, 0.9, 0.9, 0.9, 0.3, 1.3);
    at('hazard', -3, -12.6, 2.6, 1.1, 0.7, 0.42);
    at('wood', -11.6, -12.8, 1.4, 1.4, 1.4, 0.7);
    at('steel', 5.8, -13.6, 2, 1.6, 1.1, -0.3, 0, 0x6f8078);
    at('concrete', 14.6, -12.4, 2.6, 1.05, 0.7, 0.85);
    at('concrete', -16, -8.4, 0.5, 2.6, 4, 0, 0, 0xc4c9c8);
    at('wood', -15.6, -12.9, 1.2, 1.2, 1.2, 0.2);
  }

  return {
    kind: 'arena',
    name: 'Container Yard',
    boxes: b.boxes,
    turned: b.turnedBoxes,
    bounds: { minX: -20, maxX: 20, minZ: -15, maxZ: 15 },
    spawns: SPAWNS,
    containers: CONTAINERS,
    floodlights: [{ x: -18.8, z: -14 }, { x: 18.8, z: 14 }],
    signs: [
      { text: 'PIER 9', sub: 'NORTH LANE', x: -12, z: -14.97, yaw: 0 },
      { text: 'PIER 9', sub: 'SOUTH LANE', x: 12, z: 14.97, yaw: Math.PI },
      { text: 'BLOCK W', sub: 'STACK LIMIT 2', x: -19.97, z: 0, yaw: Math.PI / 2 },
      { text: 'BLOCK E', sub: 'STACK LIMIT 2', x: 19.97, z: 0, yaw: -Math.PI / 2 },
    ],
  };
}
