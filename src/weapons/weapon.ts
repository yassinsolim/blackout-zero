import { UPGRADED_NAMES, WEAPONS, type WeaponDef, type WeaponId } from './defs';
import { upgradedDef } from './ballistics';

/** Perk effects that change how weapons handle. */
export interface WeaponMods {
  /** Reload speed multiplier. */
  reload: number;
  fireRate: number;
}

export const NO_MODS: WeaponMods = { reload: 1, fireRate: 1 };

export type FireResult = 'fired' | 'empty' | 'blocked';
export type WeaponEvent = 'reloaded' | 'shell' | null;

/** Ammo, timing and trigger logic for one carried weapon; no rendering or audio. */
export class Weapon {
  def: WeaponDef;
  upgraded = false;
  mag: number;
  reserve: number;
  reloading = false;
  /** Seconds into the current reload (or shell). */
  reloadTimer = 0;
  reloadDuration = 1;
  raising = 0;
  cooldown = 0;
  /** Length of the last shot's cycle, for pump and bolt animation. */
  cycle = 1;
  heat = 0;
  private latched = false;

  constructor(readonly id: WeaponId) {
    this.def = WEAPONS[id];
    this.mag = this.def.mag;
    this.reserve = this.def.reserve;
  }

  get interval(): number {
    return 60 / this.def.rpm;
  }

  get totalAmmo(): number {
    return this.mag + this.reserve;
  }

  raise(): void {
    this.raising = this.def.raiseTime;
    this.reloading = false;
    this.latched = true; // a held trigger must be released after a swap
  }

  /** Call once per step with the trigger state. */
  trigger(held: boolean, mods: WeaponMods = NO_MODS): FireResult {
    if (!held) {
      this.latched = false;
      return 'blocked';
    }
    if (this.raising > 0 || this.cooldown > 0) return 'blocked';
    if (this.latched && this.def.mode !== 'auto') return 'blocked';
    if (this.reloading) {
      // A tube-fed reload can be interrupted; a magazine is out of the gun.
      if (!this.def.shellReload || this.mag === 0) return 'blocked';
      this.reloading = false;
    }
    if (this.mag === 0) {
      if (this.latched) return 'blocked';
      this.latched = true;
      return 'empty';
    }
    if (this.def.mode !== 'auto') this.latched = true;
    this.mag--;
    this.cycle = this.interval / mods.fireRate;
    // Carry the overshoot so the real rate of fire does not depend on the frame rate.
    this.cooldown += this.cycle;
    this.heat = Math.min(1, this.heat + 0.13);
    return 'fired';
  }

  startReload(mods: WeaponMods = NO_MODS): boolean {
    if (this.reloading || this.raising > 0 || this.mag >= this.def.mag || this.reserve <= 0) return false;
    this.reloading = true;
    this.reloadTimer = 0;
    const emptyPenalty = this.mag === 0 && !this.def.shellReload ? 1.2 : 1;
    this.reloadDuration = (this.def.reloadTime * emptyPenalty) / mods.reload;
    return true;
  }

  update(dt: number): WeaponEvent {
    this.cooldown = Math.max(-1 / 60, this.cooldown - dt);
    this.raising = Math.max(0, this.raising - dt);
    this.heat = Math.max(0, this.heat - dt * 1.6);
    if (!this.reloading || this.cooldown > 0) return null;
    this.reloadTimer += dt;
    if (this.reloadTimer < this.reloadDuration) return null;
    if (this.def.shellReload) {
      this.mag++;
      this.reserve--;
      this.reloadTimer = 0;
      if (this.mag >= this.def.mag || this.reserve <= 0) this.reloading = false;
      return 'shell';
    }
    const take = Math.min(this.def.mag - this.mag, this.reserve);
    this.mag += take;
    this.reserve -= take;
    this.reloading = false;
    return 'reloaded';
  }

  /** Returns false when already upgraded. */
  upgrade(): boolean {
    if (this.upgraded) return false;
    this.upgraded = true;
    this.def = upgradedDef(this.def, UPGRADED_NAMES[this.id]);
    this.refill();
    return true;
  }

  refill(): void {
    this.mag = this.def.mag;
    this.reserve = this.def.reserve;
    this.reloading = false;
  }
}
