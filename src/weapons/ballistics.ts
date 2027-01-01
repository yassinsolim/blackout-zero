import { clamp, dirFromAngles, lerp, TAU, type Rng, type Vec3 } from '../engine/math';
import type { HitZone } from '../physics/collision';
import type { WeaponDef } from './defs';

export const UPGRADE = { damage: 2.5, mag: 1.5, reserve: 1.5 } as const;

/** Stats after the upgrade machine. */
export const upgradedDef = (def: WeaponDef, name: string): WeaponDef => ({
  ...def,
  name,
  damage: def.damage * UPGRADE.damage,
  minDamage: def.minDamage * UPGRADE.damage,
  mag: Math.ceil(def.mag * UPGRADE.mag),
  reserve: Math.ceil(def.reserve * UPGRADE.reserve),
});

/** Linear falloff between the two distances; no damage beyond the weapon's range. */
export function damageAt(def: WeaponDef, distance: number): number {
  if (distance > def.range) return 0;
  const t = clamp((distance - def.falloffStart) / (def.falloffEnd - def.falloffStart), 0, 1);
  return lerp(def.damage, def.minDamage, t);
}

export function shotDamage(def: WeaponDef, distance: number, zone: HitZone): number {
  const mult = zone === 'head' ? def.headMult : zone === 'legs' ? def.legMult : 1;
  return damageAt(def, distance) * mult;
}

export interface SpreadState {
  ads: number;
  speed: number;
  airborne: boolean;
  crouch: number;
  /** 0..1, grows with sustained fire. */
  heat: number;
}

/** Cone half-angle in radians. Aiming removes the movement and sustained-fire penalties. */
export function spreadAngle(def: WeaponDef, s: SpreadState): number {
  const move = 1 + Math.min(s.speed / 7, 1) * 0.55;
  const hip = def.hipSpread * move * (1 + s.heat * 0.7) * (1 - s.crouch * 0.25) * (s.airborne ? 1.7 : 1);
  return lerp(hip, def.adsSpread * (1 + s.heat * 0.8), clamp(s.ads, 0, 1));
}

/** Random direction inside the cone around (yaw, pitch), uniform over the disc. */
export function spreadDirection(yaw: number, pitch: number, angle: number, rng: Rng, out: Vec3): Vec3 {
  const r = Math.sqrt(rng()) * angle;
  const a = rng() * TAU;
  return dirFromAngles(yaw + (Math.cos(a) * r) / Math.max(0.2, Math.cos(pitch)), pitch + Math.sin(a) * r, out);
}
