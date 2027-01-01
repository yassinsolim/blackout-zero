import { Bot, loudness, type BotEnv, type Combatant } from '../ai/bot';
import { type Personality } from '../ai/human';
import { NavGraph } from '../ai/navgraph';
import type { Difficulty } from '../ai/utility';
import { dist, dist2D, mulberry32, wrapAngle, yawTo, type Vec3 } from '../engine/math';
import type { MapData } from '../maps/types';
import { CollisionWorld, makeHit, rayTarget, type HitZone } from '../physics/collision';
import { eyeHeight } from '../physics/movement';
import { shotDamage } from '../weapons/ballistics';
import type { WeaponId } from '../weapons/defs';
import { HumanReference } from './humanReference';
import type { Episode, Trace } from './turing';
import { Bot as V1Bot, type BotEnv as V1Env } from './v1/bot';

export type Brain = 'v1' | 'v2' | 'human' | 'aimbot';

const DT = 1 / 60;
const PEOPLE: readonly Personality[] = ['entry', 'anchor', 'flanker'];
const GUNS: readonly WeaponId[] = ['m416', 'vx7', 'm416', 'm870'];

/** The v1 bot, made audible. */
class Stock extends V1Bot {
  sinceShot = 99;
  override update(dt: number, env: V1Env): void {
    this.sinceShot += dt;
    super.update(dt, env);
  }
}

/** A v2 body that always stares at the enemy, walls or not. Proves that the score catches cheats. */
class Aimbot extends Bot {
  override update(dt: number, env: BotEnv): void {
    super.update(dt, env);
    this.body.yaw = yawTo(this.pos, env.enemiesOf(this)[0].pos);
  }
}

type Fighter = (Bot | Stock) & Combatant;

export interface Arena {
  world: CollisionWorld;
  nav: NavGraph;
}

export function arenaOf(map: MapData): Arena {
  const world = new CollisionWorld(map.boxes);
  return { world, nav: new NavGraph(world, map.bounds) };
}

export interface SeriesResult {
  wins: [number, number];
  traces: [Trace, Trace];
}

/** Full-damage duels to the death between two kinds of player, on alternating ends of the map. */
export function series(arena: Arena, kinds: readonly [Brain, Brain], rounds: number, seed: number, difficulty: Difficulty = 'veteran'): SeriesResult {
  const { world, nav } = arena;
  const out: SeriesResult = { wins: [0, 0], traces: [{ dt: DT, episodes: [] }, { dt: DT, episodes: [] }] };
  const ray = makeHit();
  const zone: { value: HitZone } = { value: 'body' };
  for (let round = 0; round < rounds; round++) {
    const rng = mulberry32(seed * 7919 + round);
    const gun = GUNS[round % GUNS.length];
    const make = (kind: Brain, id: number): Fighter => {
      const who = PEOPLE[Math.floor(round / 2 + id) % PEOPLE.length];
      if (kind === 'v1') return new Stock(id, kind, id, difficulty, gun);
      if (kind === 'aimbot') return new Aimbot(id, kind, id, difficulty, gun, who);
      return new Bot(id, kind, id, difficulty, gun, who, kind === 'human' ? new HumanReference(rng) : undefined);
    };
    const pair = [make(kinds[0], 0), make(kinds[1], 1)] as const;
    const spots = spawnPair(nav, rng);
    const flip = round % 2;
    pair.forEach((p, i) => p.spawn(spots[i ^ flip], rng() * 6.28 - 3.14));
    const episodes: [Episode, Episode] = [blank(), blank()];
    let fired = false;
    let hit = false;
    const env: BotEnv & V1Env = {
      world, nav, rng,
      enemiesOf: (b: { id: number }) => [pair[1 - b.id]],
      shoot: (b: { id: number }, from: Vec3, dir: Vec3) => {
        const me = pair[b.id];
        const foe = pair[1 - b.id];
        me.sinceShot = 0;
        fired = true;
        const { def } = me.weapon;
        world.raycast(from, dir, def.range, ray);
        const t = rayTarget(from, dir, foe, ray.t, zone);
        if (t < 0) return;
        hit = true;
        foe.hurt(shotDamage(def, t, zone.value), me, rng);
      },
    };
    for (let t = 0; t < 40 && pair[0].health > 0 && pair[1].health > 0; t += DT) {
      for (const i of round % 4 < 2 ? [0, 1] : [1, 0]) {
        const me = pair[i];
        const foe = pair[1 - i];
        if (me.health <= 0) continue;
        fired = hit = false;
        me.update(DT, env);
        const e = episodes[i];
        const eye = { x: me.pos.x, y: me.pos.y + eyeHeight(me.body), z: me.pos.z };
        const target = yawTo(eye, foe.pos);
        e.aim.push(me.body.yaw);
        e.target.push(target);
        e.visible.push(
          Math.abs(wrapAngle(target - me.body.yaw)) < 0.96 && dist(eye, foe.pos) < 60 &&
          (world.clear(eye, { x: foe.pos.x, y: foe.pos.y + foe.height * 0.65, z: foe.pos.z }) ||
            world.clear(eye, { x: foe.pos.x, y: foe.pos.y + foe.height - 0.15, z: foe.pos.z })),
        );
        e.audible.push(dist(foe.pos, me.pos) < loudness(foe));
        e.x.push(me.pos.x);
        e.z.push(me.pos.z);
        e.fire.push(fired);
        e.hit.push(hit);
      }
    }
    episodes.forEach((e, i) => out.traces[i].episodes.push(e));
    if (pair[0].health <= 0 !== pair[1].health <= 0) out.wins[pair[0].health > 0 ? 0 : 1]++;
  }
  return out;
}

const blank = (): Episode => ({ aim: [], target: [], visible: [], audible: [], x: [], z: [], fire: [], hit: [] });

function spawnPair(nav: NavGraph, rng: () => number): [Vec3, Vec3] {
  for (;;) {
    const a = Math.floor(rng() * nav.nodes.length);
    const b = Math.floor(rng() * nav.nodes.length);
    if (nav.isReachable(a) && nav.isReachable(b) && dist2D(nav.nodes[a], nav.nodes[b]) > 14) return [nav.nodes[a], nav.nodes[b]];
  }
}
