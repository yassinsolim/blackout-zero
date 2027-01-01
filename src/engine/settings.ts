import type { Difficulty } from '../ai/utility';
import type { ArenaRules } from '../modes/tdm';
import type { CamoId } from '../weapons/camos';
import type { QualitySetting } from './quality';

export interface Settings {
  quality: QualitySetting;
  sensitivity: number;
  fov: number;
  volume: number;
  invertY: boolean;
  showFps: boolean;
  difficulty: Difficulty;
  rules: ArenaRules;
  camo: CamoId;
}

const DEFAULTS: Settings = {
  quality: 'auto',
  sensitivity: 1,
  fov: 68,
  volume: 0.8,
  invertY: false,
  showFps: false,
  difficulty: 'regular',
  rules: 'tdm',
  camo: 'factory',
};

const KEY = 'blackout-zero:settings';

export function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>) };
  } catch {
    return { ...DEFAULTS }; // storage blocked or corrupt: play with the defaults
  }
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Private mode: settings last for this visit only.
  }
}
