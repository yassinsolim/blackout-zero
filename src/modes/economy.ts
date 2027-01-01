import type { Rng } from '../engine/math';
import { WEAPON_ORDER, type WeaponId } from '../weapons/defs';
import type { WeaponMods } from '../weapons/weapon';

export const START_POINTS = 500;
export const POINTS = { hit: 10, kill: 60, headshot: 100, melee: 130, board: 10 } as const;

export const WALL_COST: Record<WeaponId, number> = { usp45: 500, m870: 750, vx7: 1000, m416: 1250, ax50: 1500 };
export const CRATE_COST = 950;
export const UPGRADE_COST = 5000;

/** Ammo for a weapon already carried costs half; upgraded ammo is dearer. */
export const ammoCost = (id: WeaponId, upgraded: boolean): number =>
  upgraded ? 2500 : Math.ceil(WALL_COST[id] / 2 / 50) * 50;

export class Wallet {
  points: number;
  earned = 0;
  constructor(start = START_POINTS) {
    this.points = start;
  }
  earn(n: number): void {
    this.points += n;
    this.earned += n;
  }
  /** Spends only when affordable. */
  spend(n: number): boolean {
    if (this.points < n) return false;
    this.points -= n;
    return true;
  }
}

export type PerkId = 'juggernaut' | 'sleight' | 'doubletap';

export const PERKS: Record<PerkId, { name: string; cost: number; effect: string; color: number; glyph: string }> = {
  juggernaut: { name: 'Juggernaut', cost: 2500, effect: '+HP', color: 0xff3b2f, glyph: 'J' },
  sleight: { name: 'Sleight of Hand', cost: 3000, effect: '2x Reload', color: 0x38e07b, glyph: 'S' },
  doubletap: { name: 'Double Tap', cost: 2000, effect: '+Fire Rate', color: 0xffb02e, glyph: 'D' },
};

export const BASE_HEALTH = 100;

export const perkHealth = (perks: ReadonlySet<PerkId>): number => (perks.has('juggernaut') ? 250 : BASE_HEALTH);

export const perkMods = (perks: ReadonlySet<PerkId>): WeaponMods => ({
  reload: perks.has('sleight') ? 2 : 1,
  fireRate: perks.has('doubletap') ? 1.33 : 1,
});

const CRATE_WEIGHTS: Record<WeaponId, number> = { m416: 3, vx7: 3, m870: 2, ax50: 2, usp45: 1 };
export const CRATE_ROLL_TIME = 3.2;
export const CRATE_TAKE_TIME = 9;

/** Never returns a weapon the player already carries. */
export function rollCrate(held: readonly WeaponId[], rng: Rng): WeaponId {
  const pool = WEAPON_ORDER.filter((id) => !held.includes(id));
  const total = pool.reduce((s, id) => s + CRATE_WEIGHTS[id], 0);
  let r = rng() * total;
  for (const id of pool) {
    r -= CRATE_WEIGHTS[id];
    if (r < 0) return id;
  }
  return pool[pool.length - 1];
}

/** idle -> rolling -> offering -> idle. */
export class MysteryCrate {
  state: 'idle' | 'rolling' | 'offering' = 'idle';
  timer = 0;
  result: WeaponId = 'm416';

  open(wallet: Wallet, held: readonly WeaponId[], rng: Rng): boolean {
    if (this.state !== 'idle' || !wallet.spend(CRATE_COST)) return false;
    this.result = rollCrate(held, rng);
    this.state = 'rolling';
    this.timer = CRATE_ROLL_TIME;
    return true;
  }

  take(): WeaponId | null {
    if (this.state !== 'offering') return null;
    this.state = 'idle';
    return this.result;
  }

  /** Returns true when the offer has just appeared. */
  update(dt: number): boolean {
    if (this.state === 'idle') return false;
    this.timer -= dt;
    if (this.timer > 0) return false;
    if (this.state === 'rolling') {
      this.state = 'offering';
      this.timer = CRATE_TAKE_TIME;
      return true;
    }
    this.state = 'idle';
    return false;
  }
}
