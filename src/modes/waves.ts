import { clamp, type Rng } from '../engine/math';

export type ZombieKind = 'walker' | 'sprinter' | 'brute';

export interface KindStats {
  health: number;
  speed: number;
  damage: number;
  /** Seconds between swings. */
  attackTime: number;
  scale: number;
}

export const KINDS: Record<ZombieKind, KindStats> = {
  walker: { health: 1, speed: 1.5, damage: 30, attackTime: 1.25, scale: 1 },
  sprinter: { health: 0.8, speed: 4.6, damage: 30, attackTime: 0.95, scale: 0.97 },
  brute: { health: 4.5, speed: 2.3, damage: 55, attackTime: 1.6, scale: 1.28 },
};

export const MAX_ALIVE = 24;
export const SPRINTER_ROUND = 3;
export const BRUTE_ROUND = 5;

export const waveSize = (round: number): number => Math.round(6 + (round - 1) * 2.6 + Math.max(0, round - 8) * 1.8);

/** Linear to round 10, then 8 % a round. */
export function zombieHealth(round: number, kind: ZombieKind): number {
  const linear = 100 + 45 * (Math.min(round, 10) - 1);
  return Math.round(linear * 1.08 ** Math.max(0, round - 10) * KINDS[kind].health);
}

/** Walkers pick up the pace every round. */
export const zombieSpeed = (round: number, kind: ZombieKind): number =>
  KINDS[kind].speed + (kind === 'walker' ? Math.min(1.5, (round - 1) * 0.18) : Math.min(0.9, (round - 1) * 0.06));

export const spawnInterval = (round: number): number => Math.max(0.35, 2 * 0.9 ** (round - 1));

export function pickKind(round: number, rng: Rng): ZombieKind {
  const brute = round < BRUTE_ROUND ? 0 : clamp(0.06 + (round - BRUTE_ROUND) * 0.02, 0, 0.2);
  const sprinter = round < SPRINTER_ROUND ? 0 : clamp(0.2 + (round - SPRINTER_ROUND) * 0.1, 0, 0.75);
  const r = rng();
  return r < brute ? 'brute' : r < brute + sprinter ? 'sprinter' : 'walker';
}

/** Round clock: an intermission, then spawns until the wave is spent and everyone is dead. */
export class WaveDirector {
  round = 0;
  toSpawn = 0;
  intermission = 4;
  private timer = 0;

  /** Returns what happened this step. */
  update(dt: number, alive: number): 'round-start' | 'spawn' | null {
    if (this.toSpawn === 0 && alive === 0) {
      this.intermission -= dt;
      if (this.intermission > 0) return null;
      this.round++;
      this.toSpawn = waveSize(this.round);
      this.intermission = 8;
      this.timer = 1.5;
      return 'round-start';
    }
    if (this.toSpawn === 0 || alive >= MAX_ALIVE) return null;
    this.timer -= dt;
    if (this.timer > 0) return null;
    this.timer = spawnInterval(this.round);
    this.toSpawn--;
    return 'spawn';
  }
}
