import { describe, expect, it } from 'vitest';
import { SFX_NAMES, SHOT_VOICES, synthGroan, synthSfx, synthShot, type Samples } from '../audio/synth';
import { WEAPON_ORDER } from '../weapons/defs';

const SR = 22050;
const peak = (s: Samples): number => s.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const sane = (s: Samples): void => {
  expect(s.every(Number.isFinite)).toBe(true);
  expect(peak(s)).toBeGreaterThan(0.05);
  expect(peak(s)).toBeLessThanOrEqual(1);
};

describe('synthesised audio', () => {
  it.each(SFX_NAMES)('%s is audible, finite and never clips', (n) => sane(synthSfx(n, SR)));
  it('every gun sounds different, and different again when upgraded', () => {
    const all = WEAPON_ORDER.flatMap((id, i) => [synthShot(SHOT_VOICES[id], SR, false, i + 1), synthShot(SHOT_VOICES[id], SR, true, i + 1)]);
    all.forEach(sane);
    const prints = all.map((s) => `${s.length}:${s.slice(200, 230).join()}`);
    expect(new Set(prints).size).toBe(10);
  });
  it('groans are audible', () => sane(synthGroan(1, SR)));
});
