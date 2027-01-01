import { BASE_HEALTH } from '../modes/economy';
import { makeBody, type MoverBody } from '../physics/movement';
import type { Combatant } from '../ai/bot';
import type { Vec3 } from '../engine/math';
import type { WeaponId } from '../weapons/defs';
import { NO_MODS, Weapon, type WeaponMods } from '../weapons/weapon';

export const REGEN_DELAY = 4.5;
const REGEN_RATE = 45;

/** The human: body, health and what they carry. */
export class Player implements Combatant {
  readonly id = 0;
  readonly name = 'You';
  readonly team = 0;
  readonly radius = 0.3;
  alive = true;
  readonly body: MoverBody = makeBody({ x: 0, y: 0, z: 0 });
  pitch = 0;
  health = BASE_HEALTH;
  maxHealth = BASE_HEALTH;
  sinceHurt = 99;
  sinceShot = 99;
  ads = 0;
  weapons: Weapon[] = [];
  index = 0;
  mods: WeaponMods = NO_MODS;
  /** Seconds left in a melee swing. */
  melee = 0;

  get pos(): Vec3 {
    return this.body.pos;
  }
  get height(): number {
    return this.body.height;
  }
  get weapon(): Weapon {
    return this.weapons[this.index];
  }
  get held(): WeaponId[] {
    return this.weapons.map((w) => w.id);
  }

  place(at: Vec3, yaw: number): void {
    const b = this.body;
    Object.assign(b.pos, { x: at.x, y: at.y, z: at.z });
    Object.assign(b.vel, { x: 0, y: 0, z: 0 });
    b.yaw = yaw;
    b.crouch = b.slide = 0;
    b.grounded = true;
    this.pitch = 0;
    this.ads = this.melee = 0;
    this.alive = true;
    this.health = this.maxHealth;
    this.sinceHurt = this.sinceShot = 99;
  }

  select(i: number): boolean {
    if (i === this.index || !this.weapons[i]) return false;
    this.weapon.reloading = false;
    this.index = i;
    this.weapon.raise();
    return true;
  }

  regen(dt: number): void {
    this.sinceHurt += dt;
    this.sinceShot += dt;
    if (this.sinceHurt > REGEN_DELAY) this.health = Math.min(this.maxHealth, this.health + REGEN_RATE * dt);
  }

  /** Returns true when this kills. */
  hurt(amount: number): boolean {
    if (!this.alive) return false;
    this.health = Math.max(0, this.health - amount);
    this.sinceHurt = 0;
    if (this.health > 0) return false;
    this.alive = false;
    return true;
  }
}
