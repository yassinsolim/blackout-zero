import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../engine/math';
import { damageAt, shotDamage, spreadAngle, spreadDirection, UPGRADE } from '../weapons/ballistics';
import { WEAPON_ORDER, WEAPONS } from '../weapons/defs';
import { Weapon } from '../weapons/weapon';

const STEP = 1 / 120;
const still = { ads: 0, speed: 0, airborne: false, crouch: 0, heat: 0 };
const run = (w: Weapon, seconds: number, held = false): number => {
  let shots = 0;
  for (let t = 0; t < seconds - 1e-9; t += STEP) {
    w.update(STEP);
    if (w.trigger(held) === 'fired') shots++;
  }
  return shots;
};

describe('damage', () => {
  it.each(WEAPON_ORDER)('%s: full up close, minimum far away, nothing out of range', (id) => {
    const d = WEAPONS[id];
    expect(damageAt(d, 0)).toBe(d.damage);
    expect(damageAt(d, d.falloffStart)).toBe(d.damage);
    expect(damageAt(d, d.falloffEnd)).toBeCloseTo(d.minDamage);
    expect(damageAt(d, d.range)).toBeCloseTo(d.minDamage);
    expect(damageAt(d, d.range + 0.1)).toBe(0);
  });

  it('falls linearly between the two distances', () => {
    const d = WEAPONS.m416;
    expect(damageAt(d, (d.falloffStart + d.falloffEnd) / 2)).toBeCloseTo((d.damage + d.minDamage) / 2);
  });

  it('applies zone multipliers after falloff', () => {
    const d = WEAPONS.usp45;
    const far = damageAt(d, 25);
    expect(shotDamage(d, 25, 'body')).toBeCloseTo(far);
    expect(shotDamage(d, 25, 'head')).toBeCloseTo(far * 1.9);
    expect(shotDamage(d, 25, 'legs')).toBeCloseTo(far * 0.9);
  });

  it('keeps the balance promises', () => {
    expect(shotDamage(WEAPONS.ax50, 30, 'body')).toBeGreaterThanOrEqual(100); // one-shot sniper
    expect(shotDamage(WEAPONS.ax50, 30, 'head')).toBe(420);
    expect(damageAt(WEAPONS.m870, 3) * WEAPONS.m870.pellets).toBeGreaterThan(100); // one-pump up close
    expect(damageAt(WEAPONS.m870, 19) * WEAPONS.m870.pellets).toBeLessThan(50);
    expect(Math.ceil(100 / WEAPONS.m416.damage)).toBe(4);
  });
});

describe('spread', () => {
  it('is tighter when aimed or crouched, wider when moving, airborne or hot', () => {
    const d = WEAPONS.m416;
    const hip = spreadAngle(d, still);
    expect(spreadAngle(d, { ...still, ads: 1 })).toBeCloseTo(d.adsSpread);
    expect(spreadAngle(d, { ...still, crouch: 1 })).toBeLessThan(hip);
    expect(spreadAngle(d, { ...still, speed: 7 })).toBeGreaterThan(hip);
    expect(spreadAngle(d, { ...still, airborne: true })).toBeGreaterThan(hip);
    expect(spreadAngle(d, { ...still, heat: 1 })).toBeGreaterThan(hip);
  });

  it('keeps every pellet inside the cone', () => {
    const rng = mulberry32(3);
    const out = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < 500; i++) {
      spreadDirection(0, 0, 0.06, rng, out);
      expect(Math.acos(-out.z)).toBeLessThan(0.0605);
      expect(Math.hypot(out.x, out.y, out.z)).toBeCloseTo(1);
    }
  });
});

describe('trigger', () => {
  it('fires at the stated rate whatever the step', () => {
    for (const step of [1 / 240, 1 / 60, 1 / 47]) {
      const w = new Weapon('vx7');
      w.mag = 1000;
      let shots = 0;
      for (let t = 0; t < 4; t += step) {
        w.update(step);
        if (w.trigger(true) === 'fired') shots++;
      }
      expect(Math.abs(shots - (950 / 60) * 4)).toBeLessThan(2.5);
    }
  });

  it('semi-automatic fires once per pull', () => {
    const w = new Weapon('usp45');
    expect(run(w, 1, true)).toBe(1);
    run(w, 0.05, false);
    expect(run(w, 1, true)).toBe(1);
    expect(w.mag).toBe(10);
  });

  it('clicks once on an empty magazine', () => {
    const w = new Weapon('m416');
    w.mag = 0;
    expect(w.trigger(true)).toBe('empty');
    expect(w.trigger(true)).toBe('blocked');
  });

  it('cannot fire while being raised', () => {
    const w = new Weapon('m416');
    w.raise();
    expect(w.trigger(true)).toBe('blocked');
  });

  it('Double Tap raises the rate by a third', () => {
    const w = new Weapon('m416');
    w.trigger(true, { reload: 1, fireRate: 1.33 });
    expect(w.cooldown).toBeCloseTo(w.interval / 1.33);
  });
});

describe('reload', () => {
  it('moves rounds from the reserve, never creating any', () => {
    const w = new Weapon('m416');
    w.mag = 11;
    w.reserve = 7;
    expect(w.startReload()).toBe(true);
    run(w, w.def.reloadTime + 0.05);
    expect([w.mag, w.reserve, w.reloading]).toEqual([18, 0, false]);
    expect(w.startReload()).toBe(false);
  });

  it('refuses when full and takes longer from empty', () => {
    const w = new Weapon('m416');
    expect(w.startReload()).toBe(false);
    w.mag = 0;
    w.startReload();
    expect(w.reloadDuration).toBeCloseTo(w.def.reloadTime * 1.2);
  });

  it('Sleight of Hand halves the time', () => {
    const w = new Weapon('m416');
    w.mag = 1;
    w.startReload({ reload: 2, fireRate: 1 });
    expect(w.reloadDuration).toBeCloseTo(w.def.reloadTime / 2);
  });

  it('a magazine reload blocks fire, a shell reload can be interrupted', () => {
    const rifle = new Weapon('m416');
    rifle.mag = 5;
    rifle.startReload();
    expect(rifle.trigger(true)).toBe('blocked');

    const pump = new Weapon('m870');
    pump.mag = 2;
    pump.startReload();
    run(pump, pump.def.reloadTime + 0.02);
    expect([pump.mag, pump.reserve]).toEqual([3, 41]);
    expect(pump.trigger(true)).toBe('fired');
    expect(pump.reloading).toBe(false);
  });
});

describe('upgrade', () => {
  it('boosts damage and ammo once, and leaves the base weapon alone', () => {
    const base = WEAPONS.m870.damage;
    const w = new Weapon('m870');
    w.mag = 0;
    expect(w.upgrade()).toBe(true);
    expect(w.def.damage).toBe(base * UPGRADE.damage);
    expect([w.mag, w.reserve]).toEqual([11, 63]);
    expect(w.upgrade()).toBe(false);
    expect(w.def.damage).toBe(base * UPGRADE.damage);
    expect(WEAPONS.m870.damage).toBe(base);
  });
});
