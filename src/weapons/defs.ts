export type WeaponId = 'm416' | 'vx7' | 'm870' | 'ax50' | 'usp45';
export type FireMode = 'auto' | 'semi' | 'pump' | 'bolt';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  mode: FireMode;
  /** Per pellet, at close range. */
  damage: number;
  minDamage: number;
  falloffStart: number;
  falloffEnd: number;
  range: number;
  headMult: number;
  legMult: number;
  pellets: number;
  rpm: number;
  mag: number;
  reserve: number;
  /** Full reload, or one shell when `shellReload`. */
  reloadTime: number;
  shellReload: boolean;
  raiseTime: number;
  adsTime: number;
  /** Camera FOV multiplier when fully aimed. */
  adsFov: number;
  scope: boolean;
  /** Radians. */
  hipSpread: number;
  adsSpread: number;
  /** Camera kick per shot in radians. */
  recoilUp: number;
  recoilSide: number;
  /** Viewmodel kick strength. */
  kick: number;
  mobility: number;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  m416: {
    id: 'm416', name: 'M416', mode: 'auto',
    damage: 30, minDamage: 20, falloffStart: 22, falloffEnd: 48, range: 120, headMult: 1.6, legMult: 0.9,
    pellets: 1, rpm: 750, mag: 30, reserve: 180, reloadTime: 1.9, shellReload: false,
    raiseTime: 0.5, adsTime: 0.22, adsFov: 0.7, scope: false,
    hipSpread: 0.032, adsSpread: 0.0016, recoilUp: 0.0115, recoilSide: 0.0045, kick: 1, mobility: 1,
  },
  vx7: {
    id: 'vx7', name: 'VX-7', mode: 'auto',
    damage: 24, minDamage: 13, falloffStart: 9, falloffEnd: 27, range: 80, headMult: 1.5, legMult: 0.95,
    pellets: 1, rpm: 950, mag: 36, reserve: 216, reloadTime: 1.6, shellReload: false,
    raiseTime: 0.38, adsTime: 0.16, adsFov: 0.8, scope: false,
    hipSpread: 0.026, adsSpread: 0.005, recoilUp: 0.0085, recoilSide: 0.006, kick: 0.75, mobility: 1.06,
  },
  m870: {
    id: 'm870', name: 'M870', mode: 'pump',
    damage: 17, minDamage: 4, falloffStart: 6, falloffEnd: 19, range: 45, headMult: 1.4, legMult: 0.9,
    pellets: 8, rpm: 78, mag: 7, reserve: 42, reloadTime: 0.46, shellReload: true,
    raiseTime: 0.55, adsTime: 0.24, adsFov: 0.84, scope: false,
    hipSpread: 0.062, adsSpread: 0.04, recoilUp: 0.045, recoilSide: 0.01, kick: 2.6, mobility: 0.98,
  },
  ax50: {
    id: 'ax50', name: 'AX-50', mode: 'bolt',
    damage: 105, minDamage: 90, falloffStart: 60, falloffEnd: 110, range: 220, headMult: 4, legMult: 0.8,
    pellets: 1, rpm: 46, mag: 5, reserve: 35, reloadTime: 2.9, shellReload: false,
    raiseTime: 0.75, adsTime: 0.34, adsFov: 0.2, scope: true,
    hipSpread: 0.085, adsSpread: 0.0002, recoilUp: 0.06, recoilSide: 0.012, kick: 3, mobility: 0.92,
  },
  usp45: {
    id: 'usp45', name: 'USP-45', mode: 'semi',
    damage: 36, minDamage: 20, falloffStart: 12, falloffEnd: 32, range: 80, headMult: 1.9, legMult: 0.9,
    pellets: 1, rpm: 420, mag: 12, reserve: 108, reloadTime: 1.35, shellReload: false,
    raiseTime: 0.24, adsTime: 0.14, adsFov: 0.84, scope: false,
    hipSpread: 0.022, adsSpread: 0.003, recoilUp: 0.016, recoilSide: 0.005, kick: 1.2, mobility: 1.08,
  },
};

export const WEAPON_ORDER: readonly WeaponId[] = ['m416', 'vx7', 'm870', 'ax50', 'usp45'];

export const UPGRADED_NAMES: Record<WeaponId, string> = {
  m416: 'M416 // NULLWAVE',
  vx7: 'VX-7 // HIVEMIND',
  m870: 'M870 // EVENT HORIZON',
  ax50: 'AX-50 // LAST LIGHT',
  usp45: 'USP-45 // TWIN ARC',
};

export const TRACER_COLORS: Record<WeaponId, number> = {
  m416: 0x35f0ff,
  vx7: 0xff3df2,
  m870: 0xa6ff3d,
  ax50: 0x8a5cff,
  usp45: 0xff7a2e,
};
