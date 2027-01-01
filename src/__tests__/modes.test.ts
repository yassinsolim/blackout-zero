import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../engine/math';
import { RingPool } from '../engine/pool';
import { guessQuality, QualityGovernor } from '../engine/quality';
import {
  ammoCost, CRATE_COST, CRATE_ROLL_TIME, CRATE_TAKE_TIME, MysteryCrate, perkHealth, perkMods, rollCrate, WALL_COST, Wallet,
} from '../modes/economy';
import { Match, RULES, StreakTracker, type ScoreEntry } from '../modes/tdm';
import {
  BRUTE_ROUND, MAX_ALIVE, pickKind, spawnInterval, SPRINTER_ROUND, WaveDirector, waveSize, zombieHealth, zombieSpeed,
} from '../modes/waves';
import { WEAPON_ORDER } from '../weapons/defs';

describe('waves', () => {
  it('every round is bigger, tougher and faster', () => {
    for (let r = 1; r < 30; r++) {
      expect(waveSize(r + 1)).toBeGreaterThan(waveSize(r));
      expect(zombieHealth(r + 1, 'walker')).toBeGreaterThan(zombieHealth(r, 'walker'));
      expect(zombieSpeed(r + 1, 'walker')).toBeGreaterThanOrEqual(zombieSpeed(r, 'walker'));
      expect(spawnInterval(r + 1)).toBeLessThanOrEqual(spawnInterval(r));
    }
    expect([waveSize(1), zombieHealth(1, 'walker'), zombieHealth(10, 'walker')]).toEqual([6, 100, 505]);
  });
  it('walkers stay slower than sprinters, and nobody outruns a sprinting player', () => {
    expect(zombieSpeed(50, 'walker')).toBeLessThan(zombieSpeed(1, 'sprinter'));
    expect(zombieSpeed(50, 'sprinter') * 1.12).toBeLessThan(6.9);
  });
  it('introduces sprinters, then brutes', () => {
    const kinds = (round: number) => {
      const rng = mulberry32(round);
      return new Set(Array.from({ length: 2000 }, () => pickKind(round, rng)));
    };
    expect(kinds(SPRINTER_ROUND - 1)).toEqual(new Set(['walker']));
    expect(kinds(BRUTE_ROUND - 1)).toEqual(new Set(['walker', 'sprinter']));
    expect(kinds(BRUTE_ROUND).size).toBe(3);
  });
  it('spawns exactly the wave, holds at the cap, and waits for the last kill', () => {
    const w = new WaveDirector();
    let alive = 0;
    let spawned = 0;
    const run = (s: number) => {
      for (let t = 0; t < s; t += 0.05) {
        if (w.update(0.05, alive) === 'spawn') {
          alive++;
          spawned++;
        }
      }
    };
    run(60);
    expect([w.round, spawned, w.toSpawn]).toEqual([1, 6, 0]);
    alive = 1;
    run(60);
    expect(w.round).toBe(1);
    alive = 0;
    run(8.2);
    expect(w.round).toBe(2);
    w.round = 20;
    w.toSpawn = 60;
    run(120);
    expect(alive).toBe(MAX_ALIVE);
  });
});

describe('economy', () => {
  it('never lets the wallet go negative', () => {
    const w = new Wallet(500);
    expect(w.spend(501)).toBe(false);
    expect(w.spend(500)).toBe(true);
    w.earn(60);
    expect([w.points, w.earned]).toEqual([60, 60]);
  });
  it('ammo is cheaper than the gun until it is upgraded', () => {
    for (const id of WEAPON_ORDER) {
      expect(ammoCost(id, false)).toBeLessThan(WALL_COST[id]);
      expect(ammoCost(id, true)).toBe(2500);
    }
  });
  it('perks change only what they say', () => {
    expect(perkHealth(new Set())).toBe(100);
    expect(perkHealth(new Set(['juggernaut']))).toBe(250);
    expect(perkMods(new Set(['juggernaut']))).toEqual({ reload: 1, fireRate: 1 });
    expect(perkMods(new Set(['sleight', 'doubletap']))).toEqual({ reload: 2, fireRate: 1.33 });
  });
});

describe('mystery crate', () => {
  it('never offers a carried weapon and can offer all others', () => {
    const rng = mulberry32(1);
    const got = new Set(Array.from({ length: 500 }, () => rollCrate(['usp45', 'm416'], rng)));
    expect(got).toEqual(new Set(['vx7', 'm870', 'ax50']));
  });
  it('charges once, rolls, offers, and closes if ignored', () => {
    const c = new MysteryCrate();
    const w = new Wallet(CRATE_COST + 10);
    const rng = mulberry32(2);
    expect(c.open(w, [], rng)).toBe(true);
    expect(c.open(w, [], rng)).toBe(false);
    expect(w.points).toBe(10);
    expect(c.take()).toBeNull();
    expect(c.update(CRATE_ROLL_TIME)).toBe(true);
    expect(c.state).toBe('offering');
    c.update(CRATE_TAKE_TIME);
    expect(c.state).toBe('idle');
    expect(c.take()).toBeNull();
  });
  it('hands the weapon over once', () => {
    const c = new MysteryCrate();
    c.open(new Wallet(5000), [], mulberry32(3));
    c.update(CRATE_ROLL_TIME);
    expect(c.take()).toBe(c.result);
    expect(c.take()).toBeNull();
  });
  it('stays shut without the points', () => {
    const c = new MysteryCrate();
    expect(c.open(new Wallet(CRATE_COST - 1), [], mulberry32(1))).toBe(false);
    expect(c.state).toBe('idle');
  });
});

describe('scorestreaks', () => {
  it('UAV at three, airstrike at five, gunship at seven, then the ladder repeats', () => {
    const s = new StreakTracker();
    expect(Array.from({ length: 14 }, () => s.onKill())).toEqual([
      null, null, 'uav', null, 'airstrike', null, 'gunship', null, null, 'uav', null, 'airstrike', null, 'gunship',
    ]);
  });
  it('death resets progress but keeps what was earned', () => {
    const s = new StreakTracker();
    s.onKill();
    s.onKill();
    s.onDeath();
    expect([s.onKill(), s.onKill(), s.onKill()]).toEqual([null, null, 'uav']);
    s.onDeath();
    expect(s.use()).toBe('uav');
    expect(s.use()).toBeNull();
  });
});

describe('match', () => {
  const entries = (teams: number[]): ScoreEntry[] => teams.map((team, id) => ({ id, name: `p${id}`, team, kills: 0, deaths: 0 }));
  it('ends at the score limit and ignores later kills', () => {
    const m = new Match('tdm', entries([0, 0, 1, 1]));
    for (let i = 0; i < RULES.tdm.scoreLimit + 5; i++) m.kill(i % 2, 2);
    expect([m.ended, m.winner, m.score(0)]).toEqual([true, 0, 50]);
  });
  it('decides on time, and a tie is a draw', () => {
    const m = new Match('tdm', entries([0, 1]));
    m.kill(1, 0);
    m.tick(1e4);
    expect(m.winner).toBe(1);
    const tie = new Match('tdm', entries([0, 1]));
    tie.tick(1e4);
    expect([tie.ended, tie.winner]).toEqual([true, null]);
  });
  it('a suicide costs a death and scores nothing', () => {
    const m = new Match('ffa', entries([0, 1, 2]));
    m.kill(0, 0);
    expect([m.score(0), m.entries[0].kills, m.entries[0].deaths]).toEqual([0, 0, 1]);
  });
  it('free-for-all tracks the best rival', () => {
    const m = new Match('ffa', entries([0, 1, 2]));
    m.kill(2, 1);
    m.kill(2, 0);
    m.kill(0, 1);
    expect([m.score(0), m.bestOther(0), m.ranking()[0].id]).toEqual([1, 2, 2]);
  });
});

describe('frame pacing', () => {
  const feed = (g: QualityGovernor, dt: number, seconds: number) => {
    for (let t = 0; t < seconds; t += dt) g.sample(dt);
  };
  it('leaves a steady 60 alone and sheds load below it', () => {
    const g = new QualityGovernor('high');
    feed(g, 1 / 60, 30);
    expect([g.level, g.scale]).toEqual(['high', 1]);
    feed(g, 1 / 35, 5);
    expect(g.scale).toBeLessThan(1);
    feed(g, 1 / 35, 60);
    expect([g.level, g.scale]).toEqual(['low', 0.5]);
  });
  it('ignores a single hitch', () => {
    const g = new QualityGovernor('high');
    feed(g, 1 / 60, 3);
    g.sample(2);
    feed(g, 1 / 60, 3);
    expect(g.scale).toBe(1);
  });
  it('guesses from the GPU', () => {
    expect(guessQuality('ANGLE (NVIDIA GeForce RTX 4070)', false)).toBe('high');
    expect(guessQuality('ANGLE (Intel(R) UHD Graphics 620)', false)).toBe('medium');
    expect(guessQuality('Google SwiftShader', false)).toBe('low');
    expect(guessQuality('Mali-G57', true)).toBe('low');
  });
  it('pool recycles the oldest slot', () => {
    const p = new RingPool(3, (i) => ({ i }));
    expect([p.next().i, p.next().i, p.next().i, p.next().i]).toEqual([0, 1, 2, 0]);
  });
});
