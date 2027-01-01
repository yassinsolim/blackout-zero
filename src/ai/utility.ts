import { clamp, dist, type Vec3 } from '../engine/math';

export type Difficulty = 'recruit' | 'regular' | 'veteran';

export interface DifficultyTuning {
  label: string;
  /** Seconds between seeing an enemy and the first shot. */
  reaction: number;
  /** Aim error in radians. */
  aimError: number;
  /** Radians per second. */
  turnSpeed: number;
  burst: readonly [number, number];
  burstPause: readonly [number, number];
  /** Cosine of half the view cone. */
  viewCos: number;
  /** Multiplier on damage dealt to the player. */
  damage: number;
  aggression: number;
}

export const DIFFICULTY: Record<Difficulty, DifficultyTuning> = {
  recruit: {
    label: 'Recruit', reaction: 0.75, aimError: 0.075, turnSpeed: 3.2, burst: [2, 4], burstPause: [0.55, 1.1],
    viewCos: 0.5, damage: 0.55, aggression: 0.25,
  },
  regular: {
    label: 'Regular', reaction: 0.42, aimError: 0.042, turnSpeed: 5.5, burst: [3, 6], burstPause: [0.32, 0.7],
    viewCos: 0.3, damage: 0.8, aggression: 0.5,
  },
  veteran: {
    label: 'Veteran', reaction: 0.22, aimError: 0.021, turnSpeed: 9, burst: [4, 9], burstPause: [0.16, 0.4],
    viewCos: 0.1, damage: 1, aggression: 0.8,
  },
};

export type BotAction = 'engage' | 'cover' | 'reload' | 'hunt' | 'patrol';

export interface BotContext {
  /** Fractions of the maximum. */
  health: number;
  ammo: number;
  enemyVisible: boolean;
  /** Seconds since an enemy was last seen; Infinity when none is remembered. */
  sinceSeen: number;
  /** 1 right after being hit, fading to 0. */
  underFire: number;
  aggression: number;
}

export function scoreActions(c: BotContext): Record<BotAction, number> {
  const threatened = c.enemyVisible || c.sinceSeen < 3;
  return {
    engage: c.enemyVisible && c.ammo > 0 ? 0.55 + 0.25 * c.health + 0.15 * c.aggression : 0,
    cover: threatened
      ? (1 - c.health) * 0.9 * (1.25 - 0.5 * c.aggression) + 0.2 * c.underFire
      : c.health < 0.5
        ? 0.35
        : 0,
    reload: c.ammo <= 0 ? 0.95 : c.ammo < 0.7 ? (1 - c.ammo) * (c.enemyVisible ? 0.2 : 0.75) : 0,
    hunt: !c.enemyVisible && c.sinceSeen < 8 ? 0.5 + 0.15 * c.aggression - 0.03 * c.sinceSeen : 0,
    patrol: 0.25,
  };
}

/** Highest score wins; the running action gets a bonus so bots do not dither. */
export function chooseAction(c: BotContext, current: BotAction | null = null): BotAction {
  const scores = scoreActions(c);
  let best: BotAction = 'patrol';
  let bestScore = -Infinity;
  for (const key of Object.keys(scores) as BotAction[]) {
    const s = scores[key] + (key === current && scores[key] > 0 ? 0.07 : 0);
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
