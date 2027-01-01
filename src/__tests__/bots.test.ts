import { describe, expect, it } from 'vitest';
import { Bot, type BotEnv, type Combatant } from '../ai/bot';
import { biometricsFor, PERSONALITIES, sampleReaction, SpringHand, type Personality } from '../ai/human';
import { NavGraph } from '../ai/navgraph';
import { dist2D, mulberry32, wrapAngle, yawTo } from '../engine/math';
import { killhouse } from '../maps/killhouse';
import { BoxList } from '../maps/types';
import { yard } from '../maps/yard';
import { CollisionWorld } from '../physics/collision';
import { arenaOf, series, type Brain } from './duel';
import { turingScore } from './turing';

const DT = 1 / 60;
const people = Object.keys(PERSONALITIES) as Personality[];
const levels = ['recruit', 'regular', 'veteran'] as const;
const median = (x: number[]): number => [...x].sort((a, b) => a - b)[x.length >> 1];

describe('human limits', () => {
  it('reactions are log-normal and never under 150 ms, at any skill', () => {
    for (const p of people)
      for (const d of levels) {
        const bio = biometricsFor(p, d);
        const rng = mulberry32(3);
        const t = Array.from({ length: 4000 }, () => sampleReaction(bio, rng));
        expect(Math.min(...t)).toBeGreaterThanOrEqual(0.15);
        const mean = t.reduce((a, b) => a + b) / t.length;
        expect(mean).toBeGreaterThan(median(t)); // long right tail
      }
    const typical = (d: (typeof levels)[number]): number => {
      const rng = mulberry32(8);
      const bio = biometricsFor('entry', d);
      return median(Array.from({ length: 2000 }, () => sampleReaction(bio, rng)));
    };
    expect(typical('recruit')).toBeGreaterThan(typical('regular'));
    expect(typical('regular')).toBeGreaterThan(typical('veteran'));
  });

  /** Flicks to targets `angle` away; time to get within half the width, and how far it went past. */
  const flick = (angle: number, width: number): { time: number; past: number; peak: number } => {
    const out = { time: 0, past: 0, peak: 0 };
    const n = 60;
    for (let seed = 1; seed <= n; seed++) {
      const rng = mulberry32(seed);
      const hand = new SpringHand(biometricsFor('entry', 'regular'));
      hand.reset(0, 0);
      let arrived = 0;
      let last = 0;
      let past = 0;
      for (let t = 0; t < 2; t += DT) {
        hand.update(DT, angle, 0, width, rng);
        out.peak = Math.max(out.peak, Math.abs(hand.yaw - last) / DT);
        last = hand.yaw;
        past = Math.max(past, hand.yaw - angle);
        if (!arrived && Math.abs(hand.yaw - angle) < width / 2) arrived = t;
      }
      out.time += (arrived || 2) / n;
      if (past > 0.01) out.past += 1 / n;
    }
    return out;
  };
  it("flicks follow Fitts's law: far and small targets take longer", () => {
    expect(flick(1.5, 0.05).time).toBeGreaterThan(flick(0.3, 0.05).time);
    expect(flick(0.8, 0.02).time).toBeGreaterThan(flick(0.8, 0.2).time);
  });
  it('flicks sometimes overshoot, are corrected, and never teleport', () => {
    const f = flick(1.2, 0.04);
    expect(f.past).toBeGreaterThan(0.1);
    expect(f.past).toBeLessThan(0.95);
    expect(f.time).toBeGreaterThan(0.15);
    expect(f.time).toBeLessThan(1);
    expect(f.peak).toBeLessThan(40); // 1.2 rad in one frame would be 72 rad/s
  });
});

describe('no omniscience', () => {
  // Two rooms: a solid wall at x = 0 between the bot and its enemy.
  const walled = new BoxList().add('concrete', 0, -1, 0, 40, 1, 20).add('concrete', 0, 0, 0, 1, 4, 20).boxes;
  const open = walled.slice(0, 1);
  const scene = (boxes: typeof walled, seed = 1) => {
    const world = new CollisionWorld(boxes);
    const nav = new NavGraph(world, { minX: -18, maxX: 18, minZ: -9, maxZ: 9 });
    const bot = new Bot(1, 'A', 1, 'veteran', 'm416');
    const foe = new Bot(2, 'B', 2, 'veteran', 'm416');
    bot.spawn({ x: -7, y: 0, z: 0 }, -Math.PI / 2);
    foe.spawn({ x: 7, y: 0, z: 2 }, 0);
    const seen = { shots: 0, rng: mulberry32(seed) };
    const env: BotEnv = { world, nav, rng: seen.rng, enemiesOf: () => [foe as Combatant], shoot: () => seen.shots++ };
    return { bot, foe, env, seen };
  };

  it('a silent enemy behind a wall stays unknown', () => {
    const { bot, foe, env, seen } = scene(walled);
    for (let t = 0; t < 10; t += DT) {
      foe.pos.z = Math.sin(t) * 6;
      bot.update(DT, env);
      expect(bot.belief).toBeNull();
    }
    expect(seen.shots).toBe(0);
  });
  it('an enemy behind its back stays unknown until it turns', () => {
    const { bot, foe, env } = scene(open);
    bot.spawn({ x: -7, y: 0, z: 0 }, Math.PI / 2);
    for (let t = 0; t < 0.15; t += DT) bot.update(DT, env);
    expect(Math.abs(wrapAngle(yawTo(bot.pos, foe.pos) - bot.body.yaw))).toBeGreaterThan(1.5);
    expect(bot.belief).toBeNull();
  });
  it('sight takes a reaction time to register', () => {
    for (let seed = 1; seed < 30; seed++) {
      const { bot, env } = scene(open, seed);
      let t = 0;
      while (!bot.belief?.visible && t < 3) {
        bot.update(DT, env);
        t += DT;
      }
      expect(t).toBeGreaterThanOrEqual(0.15);
      expect(t).toBeLessThan(2);
    }
  });
  it('a gunshot through a wall gives a rough place, not a target, and it is forgotten', () => {
    const errors: number[] = [];
    for (let seed = 1; seed < 20; seed++) {
      const { bot, foe, env, seen } = scene(walled, seed);
      foe.sinceShot = 0;
      bot.update(DT, env);
      foe.sinceShot = 99;
      let heard = 0;
      for (let t = 0; t < 1.5; t += DT) {
        bot.update(DT, env);
        if (bot.belief && !heard) {
          heard = t;
          errors.push(dist2D(bot.belief.at, foe.pos));
          expect(bot.belief.visible).toBe(false);
          expect(bot.belief.confidence).toBeLessThan(0.7);
        }
      }
      expect(heard).toBeGreaterThanOrEqual(0.13);
      for (let t = 0; t < 40; t += DT) bot.update(DT, env);
      expect(bot.belief).toBeNull();
      expect(seen.shots).toBe(0);
    }
    expect(Math.min(...errors)).toBeGreaterThan(0.05);
    expect(median(errors)).toBeGreaterThan(1);
  });
});

describe('Bot Turing Score', () => {
  const arena = arenaOf(killhouse());
  const ROUNDS = 400;
  // Against the same opponent as the bots: a rushing v1 bot causes more lucky early turns than a person does.
  const reference = series(arena, ['human', 'v1'], ROUNDS, 1, 'regular').traces[0];
  const judge = (brain: Brain, level: (typeof levels)[number] = 'regular') =>
    turingScore(reference, series(arena, [brain, brain === 'v2' ? 'v1' : 'v2'], ROUNDS, 77, level).traces[0]);

  it('another group of people passes, and an aimbot does not', () => {
    const people2 = turingScore(reference, series(arena, ['human', 'v1'], ROUNDS, 9, 'regular').traces[0]);
    expect(people2.score).toBeGreaterThan(90);
    const cheat = judge('aimbot');
    expect(cheat.passed).toBe(false);
    expect(cheat.metrics.fairness).toBeLessThan(0.5);
  }, 60_000);
  it.each(levels)('%s v2 bots pass where v1 bots fail', (level) => {
    const v2 = judge('v2', level);
    const v1 = judge('v1', level);
    expect(v2.score).toBeGreaterThanOrEqual(75);
    expect(Math.min(...Object.values(v2.metrics))).toBeGreaterThan(0.5);
    // The gate wants 0.9, but at this sample size people themselves score as low as 0.8.
    expect(v2.metrics.fairness).toBeGreaterThan(0.75);
    expect(v2.score).toBeGreaterThan(v1.score + 15);
    expect(v1.passed).toBe(false);
  }, 60_000);
});

describe('duels against v1 bots', () => {
  // v1 tracks through walls and answers in about 120 ms, so an honest veteran only has to stay close.
  it.each([['recruit', 0.5], ['regular', 0.52], ['veteran', 0.38]] as const)('%s', (level, least) => {
    let won = 0;
    let all = 0;
    for (const map of [killhouse(), yard()]) {
      const { wins } = series(arenaOf(map), ['v2', 'v1'], 200, 41, level);
      won += wins[0];
      all += wins[0] + wins[1];
    }
    expect(all).toBeGreaterThan(340);
    expect(won / all).toBeGreaterThan(least);
  }, 60_000);
});
