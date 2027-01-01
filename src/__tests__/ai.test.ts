import { describe, expect, it } from 'vitest';
import { Bot, type BotEnv, type Combatant } from '../ai/bot';
import { NavGraph } from '../ai/navgraph';
import { chooseAction, DIFFICULTY, scoreCover, scoreSpawn, type BotContext } from '../ai/utility';
import { Zombie, type Barrier, type ZombieEnv } from '../ai/zombie';
import { dist2D, mulberry32, type Vec3 } from '../engine/math';
import { aimAssist, shapeStick } from '../input/gamepad';
import { bunker, BUNKER_SPAWN, CRATE_SPOT, PERK_SPOTS, UPGRADE_SPOT, WALL_BUYS, WINDOWS } from '../maps/bunker';
import { ARENA_SPAWNS, DECK_Y, killhouse } from '../maps/killhouse';
import { CollisionWorld } from '../physics/collision';

const arena = killhouse();
const arenaWorld = new CollisionWorld(arena.boxes);
const arenaNav = new NavGraph(arenaWorld, arena.bounds);
const bunkerMap = bunker();
const bunkerWorld = new CollisionWorld(bunkerMap.boxes);
const bunkerNav = new NavGraph(bunkerWorld, bunkerMap.bounds);

describe('utility scoring', () => {
  const calm: BotContext = { health: 1, ammo: 1, enemyVisible: false, sinceSeen: Infinity, underFire: 0, aggression: 0.5 };
  it.each<[string, Partial<BotContext>, string]>([
    ['patrols with nothing to do', {}, 'patrol'],
    ['engages a visible enemy', { enemyVisible: true, sinceSeen: 0 }, 'engage'],
    ['takes cover when nearly dead', { enemyVisible: true, sinceSeen: 0, health: 0.1, underFire: 1 }, 'cover'],
    ['reloads an empty gun even in a fight', { enemyVisible: true, sinceSeen: 0, ammo: 0 }, 'reload'],
    ['tops up when it is quiet', { ammo: 0.2 }, 'reload'],
    ['hunts an enemy it just lost', { sinceSeen: 1 }, 'hunt'],
    ['gives up a cold trail', { sinceSeen: 9 }, 'patrol'],
  ])('%s', (_n, change, want) => {
    expect(chooseAction({ ...calm, ...change })).toBe(want);
  });
  it('veterans hold a fight that recruits leave', () => {
    const hurt: BotContext = { ...calm, enemyVisible: true, sinceSeen: 0, health: 0.3, underFire: 1 };
    expect(chooseAction({ ...hurt, aggression: DIFFICULTY.recruit.aggression })).toBe('cover');
    expect(chooseAction({ ...hurt, aggression: DIFFICULTY.veteran.aggression })).toBe('engage');
  });
  it('rates cover by sight first, then distance', () => {
    const at = (x: number): Vec3 => ({ x, y: 0, z: 0 });
    expect(scoreCover(at(2), at(0), at(20), false)).toBe(-1);
    expect(scoreCover(at(2), at(0), at(20), true)).toBeGreaterThan(scoreCover(at(10), at(0), at(20), true));
  });
  it('spawns away from enemies and out of their sight', () => {
    const spot = { x: 0, y: 0, z: 0 };
    const near = [{ x: 5, y: 0, z: 0 }];
    const far = [{ x: 30, y: 0, z: 0 }];
    expect(scoreSpawn(spot, far, [], () => false)).toBeGreaterThan(scoreSpawn(spot, near, [], () => false));
    expect(scoreSpawn(spot, far, [], () => false)).toBeGreaterThan(scoreSpawn(spot, far, [], () => true));
  });
});

describe('killhouse navigation', () => {
  it('has clear, reachable spawns for both teams', () => {
    for (const s of ARENA_SPAWNS) {
      expect(arenaWorld.overlaps(s.x, 0.02, s.z, 0.33, 1.8)).toBe(false);
      const n = arenaNav.nearest(s);
      expect(dist2D(arenaNav.nodes[n], s)).toBeLessThan(1.5);
    }
  });
  it('crosses the map with every leg walkable', () => {
    const path = arenaNav.findPath(ARENA_SPAWNS[0], ARENA_SPAWNS[15]);
    expect(path.length).toBeGreaterThan(2);
    for (let i = 1; i < path.length; i++) expect(arenaNav.walkable(path[i - 1], path[i])).toBe(true);
  });
  it('reaches the catwalk by the stairs, from both sides', () => {
    for (const s of [ARENA_SPAWNS[0], ARENA_SPAWNS[12]]) {
      const path = arenaNav.findPath(s, { x: 0, y: DECK_Y, z: 0 });
      expect(path[path.length - 1].y).toBeCloseTo(DECK_Y);
    }
  });
});

describe('bunker navigation', () => {
  it('reaches every shop and window from the start', () => {
    const shops = [...WALL_BUYS, ...PERK_SPOTS, CRATE_SPOT, UPGRADE_SPOT].map((s) => ({ x: s.x + Math.sin(s.yaw) * 1.3, y: 0, z: s.z + Math.cos(s.yaw) * 1.3 }));
    const windows = WINDOWS.map((w) => ({ x: w.x - w.nx * 1.2, y: 0, z: w.z - w.nz * 1.2 }));
    for (const goal of [...shops, ...windows]) {
      const path = bunkerNav.findPath(BUNKER_SPAWN, goal);
      expect(path.length).toBeGreaterThan(0);
      expect(dist2D(path[path.length - 1], goal)).toBeLessThan(1.3);
    }
  });
  it('flow field leads downhill to the goal', () => {
    const field = new Float32Array(bunkerNav.nodes.length);
    bunkerNav.flowField(BUNKER_SPAWN, field);
    let n = bunkerNav.nearest({ x: 14, y: 0, z: 7 });
    for (let i = 0; i < 100 && field[n] > 0; i++) n = bunkerNav.downhill(n, field);
    expect(field[n]).toBe(0);
  });
});

describe('bots', () => {
  const duel = (difficulty: 'recruit' | 'veteran', seed: number): { first: number; hits: number; travelled: number } => {
    const rng = mulberry32(seed);
    const bot = new Bot(1, 'A', 1, difficulty, 'm416');
    bot.spawn({ x: -8, y: 0, z: 0 }, -Math.PI / 2);
    const dummy = new Bot(2, 'B', 2, 'recruit', 'm416');
    dummy.spawn({ x: -14, y: 0, z: 0 }, 0);
    bot.body.yaw = Math.PI / 2;
    const out = { first: Infinity, hits: 0, travelled: 0 };
    let now = 0;
    const env: BotEnv = {
      world: arenaWorld, nav: arenaNav, rng,
      enemiesOf: () => [dummy as Combatant],
      shoot: (_b, from, dir) => {
        out.first = Math.min(out.first, now);
        const d = dist2D(from, dummy.pos);
        const miss = Math.hypot(from.x + dir.x * d - dummy.pos.x, from.z + dir.z * d - dummy.pos.z);
        const y = from.y + dir.y * d;
        if (miss < 0.3 && y > 0 && y < 1.8) out.hits++;
      },
    };
    const last = { ...bot.pos };
    for (; now < 4; now += 1 / 60) {
      bot.update(1 / 60, env);
      out.travelled += dist2D(last, bot.pos);
      Object.assign(last, bot.pos);
    }
    return out;
  };
  const total = (d: 'recruit' | 'veteran') => [1, 2, 3, 4, 5, 6].map((s) => duel(d, s));

  it('never shoots before its reaction time, and strafes in a fight', () => {
    for (const r of total('recruit')) {
      expect(r.first).toBeGreaterThanOrEqual(DIFFICULTY.recruit.reaction - 0.02);
      expect(r.travelled).toBeGreaterThan(2);
    }
  });
  it('veterans shoot sooner and hit more', () => {
    const sum = (d: 'recruit' | 'veteran', k: 'first' | 'hits') => total(d).reduce((a, r) => a + r[k], 0);
    expect(sum('veteran', 'first')).toBeLessThan(sum('recruit', 'first'));
    expect(sum('veteran', 'hits')).toBeGreaterThan(sum('recruit', 'hits') * 1.5);
  });
});

describe('zombies', () => {
  it('tears the boards, climbs in, and reaches the player through a doorway', () => {
    const w = WINDOWS[1];
    const barrier: Barrier = { ...w, boards: 2, climber: null };
    const rng = mulberry32(4);
    const prey = { pos: { x: 0, y: 0, z: 0 }, alive: true };
    const field = new Float32Array(bunkerNav.nodes.length);
    bunkerNav.flowField(prey.pos, field);
    let strikes = 0;
    const env: ZombieEnv = { world: bunkerWorld, nav: bunkerNav, field, rng, prey, strike: () => strikes++, tear: (b) => b.boards-- };
    const z = new Zombie(1, 'sprinter', 3, barrier, { x: w.x, y: 0, z: w.z - 6 }, rng);
    const seen = new Set<string>();
    for (let t = 0; t < 20 && !strikes; t += 1 / 60) {
      z.update(1 / 60, env);
      seen.add(z.state);
    }
    expect([...seen]).toEqual(['approach', 'tear', 'climb', 'chase']);
    expect(barrier.boards).toBe(0);
    expect(strikes).toBe(1);
  });
  it('frees the window when shot while climbing', () => {
    const barrier: Barrier = { ...WINDOWS[0], boards: 0, climber: null };
    const z = new Zombie(1, 'walker', 1, barrier, { x: 0, y: 0, z: 0 }, mulberry32(1));
    barrier.climber = z;
    expect(z.hurt(99)).toBe(false);
    expect(z.hurt(1)).toBe(true);
    expect(barrier.climber).toBeNull();
    expect(z.hurt(50)).toBe(false);
  });
});

describe('gamepad', () => {
  it('has a dead zone and full deflection at the rim', () => {
    expect(shapeStick(0.1, 0.1)).toEqual({ x: 0, y: 0 });
    expect(shapeStick(1, 0).x).toBeCloseTo(1);
    expect(shapeStick(0.17, 0).x).toBeLessThan(0.05);
  });
  it('assist slows near a target and only pulls while aiming', () => {
    const eye = { x: 0, y: 1.6, z: 0 };
    const target = [{ x: -0.5, y: 1.6, z: -12 }];
    const hip = aimAssist(eye, 0, 0, target, 0);
    expect(hip.slow).toBeLessThan(1);
    expect(hip.yaw).toBe(0);
    expect(aimAssist(eye, 0, 0, target, 1).yaw).toBeGreaterThan(0);
    expect(aimAssist(eye, 1, 0, target, 1)).toEqual({ slow: 1, yaw: 0, pitch: 0 });
  });
});
