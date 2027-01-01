import { describe, expect, it } from 'vitest';
import { NavGraph } from '../ai/navgraph';
import { dist2D, mulberry32, type Vec3 } from '../engine/math';
import { bunker } from '../maps/bunker';
import type { FixtureSpot } from '../maps/compound';
import { DECK_Y } from '../maps/containers';
import { killhouse } from '../maps/killhouse';
import { FOUNTAIN, outpost } from '../maps/outpost';
import { BoxList, type MapData } from '../maps/types';
import { yard } from '../maps/yard';
import { Zombie, type Barrier, type ZombieEnv } from '../ai/zombie';
import { CollisionWorld } from '../physics/collision';

const load = <M extends MapData>(map: M) => {
  const world = new CollisionWorld(map.boxes);
  return { map, world, nav: new NavGraph(world, map.bounds) };
};
const arenas = [load(killhouse()), load(yard())].map((a) => [a.map.name, a] as const);
const compounds = [load(bunker()), load(outpost())].map((a) => [a.map.name, a] as const);

describe.each(arenas)('%s', (_name, { map, world, nav }) => {
  it('has clear, reachable spawns for both teams', () => {
    for (const team of [0, 1]) expect(map.spawns.filter((s) => s.team === team).length).toBeGreaterThanOrEqual(6);
    for (const s of map.spawns) {
      expect(world.overlaps(s.x, 0.02, s.z, 0.33, 1.8)).toBe(false);
      const n = nav.nearest(s);
      expect(dist2D(nav.nodes[n], s)).toBeLessThan(1.5);
      expect(nav.isReachable(n)).toBe(true);
    }
  });
  it('teams do not see each other from their starting spawns', () => {
    const eye = (s: Vec3): Vec3 => ({ x: s.x, y: 1.6, z: s.z });
    const ours = map.spawns.filter((s) => s.team === 0);
    const theirs = map.spawns.filter((s) => s.team === 1);
    const open = ours.flatMap((a) => theirs.filter((b) => world.clear(eye(a), eye(b))));
    expect(open.length / (ours.length * theirs.length)).toBeLessThan(0.1);
  });
  it('crosses the map with every leg walkable', () => {
    const a = map.spawns.find((s) => s.team === 0)!;
    const b = map.spawns.find((s) => s.team === 1)!;
    const path = nav.findPath(a, b);
    expect(path.length).toBeGreaterThan(2);
    for (let i = 1; i < path.length; i++) expect(nav.walkable(path[i - 1], path[i])).toBe(true);
  });
  it('reaches every catwalk from both sides', () => {
    const decks = map.boxes.filter((b) => b.surface === 'tread' && b.min.y > 2 && b.max.y <= DECK_Y + 0.01);
    expect(decks.length).toBeGreaterThan(0);
    for (const d of decks) {
      const mid = { x: (d.min.x + d.max.x) / 2, y: DECK_Y, z: (d.min.z + d.max.z) / 2 };
      for (const team of [0, 1]) {
        const path = nav.findPath(map.spawns.find((s) => s.team === team)!, mid);
        expect(path[path.length - 1].y).toBeCloseTo(DECK_Y);
      }
    }
  });
});

it('Container Yard has angled cover that blocks people and bullets', () => {
  const { map, world } = arenas[1][1];
  expect(map.turned.length).toBeGreaterThan(4);
  for (const t of map.turned) {
    const x = (t.box.min.x + t.box.max.x) / 2;
    const z = (t.box.min.z + t.box.max.z) / 2;
    const y = t.box.min.y + 0.3;
    expect(world.overlaps(x, y, z, 0.3, 0.3)).toBe(true);
    expect(world.clear({ x: x - 6, y, z }, { x: x + 6, y, z })).toBe(false);
  }
});

it('a turned box collides where it is drawn', () => {
  const yaw = 0.6;
  const b = new BoxList().turned('steel', 1, 0, 2, 6, 2, 2, yaw);
  const world = new CollisionWorld(b.boxes);
  const at = (u: number, v: number): boolean => {
    const x = 1 + u * Math.cos(yaw) + v * Math.sin(yaw);
    const z = 2 + v * Math.cos(yaw) - u * Math.sin(yaw);
    return world.overlaps(x, 0.5, z, 0.01, 0.1);
  };
  for (const [u, v] of [[2.7, 0.7], [-2.7, 0.7], [2.7, -0.7], [-2.7, -0.7], [0, 0]]) expect(at(u, v)).toBe(true);
  for (const [u, v] of [[3.3, 0], [-3.3, 0], [0, 1.3], [0, -1.3]]) expect(at(u, v)).toBe(false);
});

describe.each(compounds)('%s', (_name, { map, world, nav }) => {
  const infront = (s: FixtureSpot): Vec3 => ({ x: s.x + Math.sin(s.yaw) * 1.3, y: 0, z: s.z + Math.cos(s.yaw) * 1.3 });
  it('reaches every shop and window from the start', () => {
    const shops = [...map.wallBuys, ...map.perks, map.crate, map.upgrade].map(infront);
    const windows = map.windows.map((w) => ({ x: w.x - w.nx * 1.2, y: 0, z: w.z - w.nz * 1.2 }));
    expect(world.overlaps(map.spawn.x, 0.02, map.spawn.z, 0.33, 1.8)).toBe(false);
    expect(new Set(map.perks.map((p) => p.perk)).size).toBe(3);
    for (const goal of [...shops, ...windows]) {
      const path = nav.findPath(map.spawn, goal);
      expect(path.length).toBeGreaterThan(0);
      expect(dist2D(path[path.length - 1], goal)).toBeLessThan(1.3);
    }
  });
  it('flow field leads downhill to the start from every window', () => {
    const field = new Float32Array(nav.nodes.length);
    nav.flowField(map.spawn, field);
    for (const w of map.windows) {
      let n = nav.nearest({ x: w.x - w.nx * 1.2, y: 0, z: w.z - w.nz * 1.2 });
      for (let i = 0; i < 150 && field[n] > 0; i++) n = nav.downhill(n, field);
      expect(field[n]).toBe(0);
    }
  });
});

describe('Outpost Courtyard', () => {
  const { map, world, nav } = compounds[1][1];
  it('the fountain can be run around without a break', () => {
    const r = FOUNTAIN.radius + 1.6;
    const ring = Array.from({ length: 17 }, (_, i) => ({ x: Math.cos((i / 8) * Math.PI) * r, y: 0, z: Math.sin((i / 8) * Math.PI) * r }));
    expect(world.overlaps(0, 0.1, 0, 0.3, 1.8)).toBe(true);
    for (let i = 1; i < ring.length; i++) expect(nav.walkable(ring[i - 1], ring[i])).toBe(true);
  });
  it('zombies get in through every window and catch a player who stands still', () => {
    for (const [i, w] of map.windows.entries()) {
      const rng = mulberry32(i + 1);
      const barrier: Barrier = { ...w, boards: 1, climber: null };
      const prey = { pos: map.spawn, alive: true };
      const field = new Float32Array(nav.nodes.length);
      nav.flowField(prey.pos, field);
      let strikes = 0;
      const env: ZombieEnv = { world, nav, field, rng, prey, strike: () => strikes++, tear: (b) => b.boards-- };
      const z = new Zombie(1, 'sprinter', 5, barrier, { x: w.x + w.nx * 5, y: 0, z: w.z + w.nz * 5 }, rng);
      for (let t = 0; t < 30 && !strikes; t += 1 / 60) z.update(1 / 60, env);
      expect(strikes).toBe(1);
    }
  });
});
