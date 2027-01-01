import { clamp, dist, type Vec3 } from '../engine/math';

export type Difficulty = 'recruit' | 'regular' | 'veteran';

export interface DifficultyTuning {
  label: string;
  /** Multiplier on damage dealt to the player. */
  damage: number;
  aggression: number;
}

/** Reaction and aim live in `human.ts`. */
export const DIFFICULTY: Record<Difficulty, DifficultyTuning> = {
  recruit: { label: 'Recruit', damage: 0.55, aggression: 0.25 },
  regular: { label: 'Regular', damage: 0.8, aggression: 0.5 },
  veteran: { label: 'Veteran', damage: 1, aggression: 0.8 },
};

export type BotAction = 'engage' | 'cover' | 'reload' | 'hunt' | 'flank' | 'hold' | 'patrol';

export interface BotContext {
  /** Fractions of the maximum. */
  health: number;
  ammo: number;
  enemyVisible: boolean;
  /** Seconds since an enemy was last seen or heard; Infinity when none is remembered. */
  sinceSeen: number;
  /** 1 right after being hit, fading to 0. */
  underFire: number;
  aggression: number;
  /** -1..1: how much the bot likes to wait for an enemy, and to come from the side. */
  patience: number;
  flanking: number;
}

export function scoreActions(c: BotContext): Record<BotAction, number> {
  const threatened = c.enemyVisible || c.sinceSeen < 3;
  const lost = !c.enemyVisible && c.sinceSeen < 8;
  return {
    engage: c.enemyVisible && c.ammo > 0 ? 0.55 + 0.25 * c.health + 0.15 * c.aggression : 0,
    cover: threatened
      ? (1 - c.health) * 0.9 * (1.25 - 0.5 * c.aggression) + 0.2 * c.underFire
      : c.health < 0.5
        ? 0.35
        : 0,
    reload: c.ammo <= 0 ? 0.95 : c.ammo < 0.7 ? (1 - c.ammo) * (c.enemyVisible ? 0.2 : 0.75) : 0,
    hunt: lost ? 0.5 + 0.15 * c.aggression - 0.03 * c.sinceSeen : 0,
    flank: lost ? 0.42 + 0.3 * c.flanking - 0.02 * c.sinceSeen : 0,
    hold: lost && c.sinceSeen < 5 ? 0.44 + 0.22 * c.patience - 0.03 * c.sinceSeen : 0,
    patrol: 0.25,
  };
}

/**
 * Highest score wins; the running action gets a bonus so bots do not dither. `waver` returns a little
 * doubt per option, so close calls do not always fall the same way.
 */
export function chooseAction(c: BotContext, current: BotAction | null = null, waver: () => number = () => 0): BotAction {
  const scores = scoreActions(c);
  let best: BotAction = 'patrol';
  let bestScore = -Infinity;
  for (const key of Object.keys(scores) as BotAction[]) {
    if (scores[key] <= 0) continue;
    const s = scores[key] + (key === current ? 0.07 : 0) + waver();
    if (s > bestScore) {
      bestScore = s;
      best = key;
    }
  }
  return best;
}

/** Cover is good when the threat cannot see it, it is near, and it is not on top of the threat. */
export function scoreCover(spot: Vec3, self: Vec3, threat: Vec3, hidden: boolean): number {
  if (!hidden) return -1;
  return 1 - clamp(dist(spot, self) / 16, 0, 1) * 0.7 + clamp(dist(spot, threat) / 20, 0, 1) * 0.3;
}

/** Spawns far from enemies and out of their sight, slightly favouring company. */
export function scoreSpawn(
  spot: Vec3,
  enemies: readonly Vec3[],
  allies: readonly Vec3[],
  seen: (enemy: Vec3) => boolean,
): number {
  let score = 0;
  let nearest = 60;
  for (const e of enemies) {
    nearest = Math.min(nearest, dist(spot, e));
    if (seen(e)) score -= 18;
  }
  score += nearest;
  if (nearest < 10) score -= 40;
  for (const a of allies) if (dist(spot, a) < 14) score += 2;
  return score;
}
