import { clamp, mulberry32, type Rng } from '../engine/math';
import type { WeaponId } from '../weapons/defs';

/** Every sound is rendered once into a mono buffer, so playing one costs a buffer source. */
export type Samples = Float32Array<ArrayBuffer>;

export interface ShotVoice {
  length: number;
  /** Sub-bass thump: start and end pitch, decay seconds, level. */
  sub: readonly [number, number, number, number];
  /** Noise crack: low-pass start and end in Hz, decay, level. */
  crack: readonly [number, number, number, number];
  /** Body resonance: pitch, decay, level. */
  body: readonly [number, number, number];
  /** Mechanical snap: delay, pitch, level. */
  snap: readonly [number, number, number];
  /** Tail: decay, low-pass, level. */
  tail: readonly [number, number, number];
  drive: number;
}

export const SHOT_VOICES: Record<WeaponId, ShotVoice> = {
  m416: { length: 0.55, sub: [150, 46, 0.055, 0.95], crack: [9000, 900, 0.035, 1], body: [310, 0.03, 0.4], snap: [0.045, 2600, 0.2], tail: [0.13, 1500, 0.3], drive: 2.6 },
  vx7: { length: 0.38, sub: [190, 70, 0.035, 0.7], crack: [11000, 1600, 0.022, 1], body: [520, 0.02, 0.45], snap: [0.03, 3400, 0.26], tail: [0.08, 2200, 0.22], drive: 2.2 },
  m870: { length: 0.95, sub: [110, 32, 0.12, 1.2], crack: [7000, 420, 0.075, 1.1], body: [170, 0.06, 0.55], snap: [0.06, 1500, 0.1], tail: [0.26, 900, 0.5], drive: 3.4 },
  ax50: { length: 1.5, sub: [125, 26, 0.17, 1.25], crack: [13000, 500, 0.06, 1.3], body: [230, 0.07, 0.5], snap: [0.09, 1900, 0.12], tail: [0.45, 1100, 0.6], drive: 4 },
  usp45: { length: 0.42, sub: [175, 60, 0.045, 0.85], crack: [8000, 1100, 0.028, 0.95], body: [410, 0.028, 0.5], snap: [0.05, 3000, 0.28], tail: [0.1, 1700, 0.25], drive: 2.2 },
};

const TAU = Math.PI * 2;
const noise = (r: Rng): number => r() * 2 - 1;

/** Scales to a fixed peak and fades the last few milliseconds to avoid clicks. */
function finish(out: Samples, sr: number, peak: number): Samples {
  let max = 1e-6;
  for (const s of out) max = Math.max(max, Math.abs(s));
  const fade = Math.floor(sr * 0.008);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] / max) * peak * Math.min(1, (out.length - 1 - i) / fade);
  return out;
}

export function synthShot(v: ShotVoice, sr: number, charged = false, seed = 1): Samples {
  const out = new Float32Array(Math.floor(v.length * sr));
  const rng = mulberry32(seed);
  let phase = 0;
  let lp = 0;
  let lp2 = 0;
  let tail = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const [f0, f1, sd, sl] = v.sub;
    phase += (TAU * (f1 + (f0 - f1) * Math.exp(-t / (sd * 0.6)))) / sr;
    const sub = Math.sin(phase) * Math.exp(-t / sd) * sl;
    const n = noise(rng);
    const [c0, c1, cd, cl] = v.crack;
    const a = clamp((TAU * (c1 + (c0 - c1) * Math.exp(-t / cd))) / sr, 0, 1);
    lp += (n - lp) * a;
    lp2 += (lp - lp2) * a;
    const crack = (lp * 0.5 + lp2 * 0.8) * Math.exp(-t / cd) * cl * 1.6;
    const body = Math.sin(TAU * v.body[0] * t) * Math.exp(-t / v.body[1]) * v.body[2];
    tail += (n - tail) * clamp((TAU * v.tail[1]) / sr, 0, 1);
    const tl = tail * Math.exp(-t / v.tail[0]) * v.tail[2] * (1 - Math.exp(-t / 0.01)) * 2;
    let s = Math.tanh((sub + crack + body + tl) * v.drive);
    const st = t - v.snap[0];
    if (st > 0) {
      const e = Math.exp(-st / 0.008);
      s += (Math.sin(TAU * v.snap[1] * st) + Math.sin(TAU * v.snap[1] * 1.51 * st) * 0.6 + n * 0.5) * e * v.snap[2];
    }
    if (charged) {
      // Upgraded guns carry a falling plasma chirp over the report.
      const f = 300 + 2400 * Math.exp(-t / 0.06);
      s = s * 0.72 + Math.sin(TAU * f * t + Math.sin(TAU * 90 * t) * 2.5) * Math.exp(-t / 0.14) * 0.5;
    }
    out[i] = s;
  }
  return finish(out, sr, 0.95);
}

type Gen = (t: number, r: Rng, state: number[]) => number;

function render(seconds: number, sr: number, peak: number, gen: Gen, seed = 7): Samples {
  const out = new Float32Array(Math.floor(seconds * sr));
  const rng = mulberry32(seed);
  const state = [0, 0, 0, 0];
  for (let i = 0; i < out.length; i++) out[i] = gen(i / sr, rng, state);
  return finish(out, sr, peak);
}

const sin = (f: number, t: number): number => Math.sin(TAU * f * t);
const env = (t: number, d: number): number => (t < 0 ? 0 : Math.exp(-t / d));
const click = (t: number, f: number, d: number, r: Rng): number =>
  t < 0 ? 0 : (sin(f, t) + sin(f * 1.73, t) * 0.6 + sin(f * 2.91, t) * 0.3 + noise(r) * 0.8) * env(t, d);
/** One-pole low-pass kept in `state[slot]`. */
const low = (x: number, k: number, state: number[], slot: number): number => (state[slot] += (x - state[slot]) * k);

const saw = (p: number): number => 2 * (p - Math.floor(p + 0.5));

const SFX = {
  'mag-out': [0.22, 0.5, (t, r) => click(t, 1400, 0.012, r) + click(t - 0.07, 700, 0.03, r) * 0.7],
  'mag-in': [0.25, 0.6, (t, r) => click(t, 900, 0.018, r) + click(t - 0.055, 1900, 0.014, r)],
  'bolt': [0.24, 0.6, (t, r) => click(t, 2100, 0.011, r) * 0.8 + click(t - 0.085, 1250, 0.02, r)],
  'pump': [0.42, 0.65, (t, r, s) => low(noise(r), 0.25, s, 0) * (env(t, 0.06) + env(t - 0.2, 0.05)) * 1.6 + click(t - 0.08, 850, 0.02, r) + click(t - 0.27, 1200, 0.022, r)],
  'bolt-action': [0.75, 0.6, (t, r, s) => click(t, 2300, 0.01, r) * 0.6 + low(noise(r), 0.2, s, 0) * (env(t - 0.1, 0.07) + env(t - 0.38, 0.07)) + click(t - 0.24, 1100, 0.02, r) + click(t - 0.52, 1500, 0.022, r)],
  'shell-in': [0.16, 0.5, (t, r) => click(t, 1100, 0.012, r) + click(t - 0.045, 620, 0.025, r)],
  'empty': [0.08, 0.4, (t, r) => click(t, 2600, 0.006, r)],
  'raise': [0.2, 0.28, (t, r, s) => low(noise(r), 0.12, s, 0) * Math.sin(Math.min(1, t / 0.2) * Math.PI) * 2 + click(t - 0.12, 1700, 0.01, r) * 0.5],
  'casing': [0.3, 0.3, (t) => (sin(5200, t) + sin(7350, t) * 0.7 + sin(9100, t) * 0.4) * (env(t, 0.025) + env(t - 0.09, 0.02) * 0.5 + env(t - 0.15, 0.018) * 0.3)],
  'hit': [0.06, 0.6, (t, r) => sin(1900, t) * env(t, 0.008) + noise(r) * env(t, 0.004)],
  'headshot': [0.35, 0.7, (t, r) => (sin(2350, t) + sin(3525, t) * 0.6 + sin(5900, t) * 0.25) * env(t, 0.07) + noise(r) * env(t, 0.004)],
  'kill': [0.18, 0.7, (t, r) => (sin(980, t) + sin(1470, t) * 0.7) * env(t, 0.028) + sin(740, t - 0.05) * env(t - 0.05, 0.035) + noise(r) * env(t, 0.005)],
  'step-stone': [0.13, 0.35, (t, r, s) => low(noise(r), 0.16, s, 0) * (env(t, 0.016) + env(t - 0.045, 0.014) * 0.6) * 2 + sin(85, t) * env(t, 0.02)],
  'step-metal': [0.22, 0.35, (t, r, s) => low(noise(r), 0.2, s, 0) * env(t, 0.014) * 2 + (sin(410, t) + sin(655, t) * 0.6) * env(t, 0.05) * 0.5],
  'land': [0.2, 0.5, (t, r, s) => low(noise(r), 0.1, s, 0) * env(t, 0.04) * 3 + sin(70, t) * env(t, 0.05)],
  'slide': [0.55, 0.4, (t, r, s) => low(noise(r), 0.3, s, 0) * Math.sin(Math.min(1, t / 0.55) * Math.PI)],
  'melee': [0.25, 0.5, (t, r, s) => low(noise(r), 0.08 + 0.25 * Math.sin(Math.min(1, t / 0.2) * Math.PI), s, 0) * Math.sin(Math.min(1, t / 0.22) * Math.PI) * 2],
  'thud': [0.2, 0.7, (t, r, s) => sin(120 - 200 * t, t) * env(t, 0.04) + low(noise(r), 0.2, s, 0) * env(t, 0.02) * 2],
  'hurt': [0.25, 0.6, (t, r, s) => sin(95, t) * env(t, 0.06) + low(noise(r), 0.15, s, 0) * env(t, 0.03) * 2],
  'impact': [0.16, 0.35, (t, r, s) => low(noise(r), 0.45, s, 0) * env(t, 0.014) + sin(2900 - 6000 * t, t) * env(t, 0.03) * 0.35],
  'explosion': [2.4, 1, (t, r, s) => Math.tanh((sin(62 - 14 * Math.min(t, 1), t) * env(t, 0.35) * 1.3 + low(noise(r), 0.02 + 0.5 * env(t, 0.09), s, 0) * (env(t, 0.3) * 2.6 + env(t, 0.8) * 1.4)) * 3)],
  'jet': [3, 0.75, (t, r, s) => {
    const k = Math.exp(-(((t - 1.35) / 0.55) ** 2));
    return (low(noise(r), 0.06 + k * 0.22, s, 0) * 2 + sin(240 - 60 * t, t) * 0.12) * k;
  }],
  'autocannon': [0.5, 0.7, (t, r, s) => Math.tanh((sin(105 - 70 * Math.min(t, 0.5), t) * env(t, 0.07) + low(noise(r), 0.25, s, 0) * (env(t, 0.02) * 2 + env(t, 0.12))) * 2)],
  // Four engines slightly out of step, faded at both ends so that passes overlap.
  'gunship': [4, 0.5, (t, r, s) => {
    const k = Math.sin(Math.min(1, t / 4) * Math.PI);
    const engines = [61, 61.7, 62.9, 92].reduce((a, f) => a + saw(f * t), 0);
    return low(engines * 0.3 + noise(r) * 0.5, 0.07, s, 0) * (0.8 + 0.2 * sin(7.5, t)) * k;
  }],
  'uav': [0.9, 0.45, (t) => sin(1320, t) * env(t, 0.1) + sin(1320, t - 0.16) * env(t - 0.16, 0.12) * 0.6 + sin(1980, t - 0.3) * env(t - 0.3, 0.2) * 0.5],
  'streak': [0.8, 0.55, (t) => [523, 659, 784, 1047].reduce((a, f, i) => a + sin(f, t - i * 0.085) * env(t - i * 0.085, 0.14), 0)],
  'buy': [0.5, 0.5, (t, r) => click(t, 2400, 0.012, r) * 0.5 + (sin(1568, t - 0.06) + sin(2093, t - 0.06) * 0.7) * env(t - 0.06, 0.1)],
  'deny': [0.3, 0.45, (t) => Math.sign(sin(140, t)) * 0.5 * (env(t, 0.06) + env(t - 0.12, 0.06))],
  'perk': [1.3, 0.6, (t) => [392, 494, 587, 784, 988].reduce((a, f, i) => a + (sin(f, t - i * 0.12) + sin(f * 2.01, t - i * 0.12) * 0.3) * env(t - i * 0.12, 0.3), 0)],
  'crate': [3.2, 0.5, (t) => {
    // A music-box run that slows as the crate settles.
    const beat = 11 * t - 1.25 * t * t;
    const i = Math.floor(beat);
    const f = 523 * 2 ** ([0, 4, 7, 11, 12, 11, 7, 4, 2, 5, 9, 12][((i % 12) + 12) % 12] / 12);
    const k = beat - i;
    return (sin(f, t) + sin(f * 3, t) * 0.25) * Math.exp(-k * 3);
  }],
  'upgrade': [1.9, 0.75, (t, r, s) => {
    s[1] += (110 + 900 * (t / 1.9) ** 2) / 44100;
    return saw(s[1]) * 0.35 * Math.min(1, t * 3) * (1 - t / 1.9) + sin(55, t) * 0.6 * env(t, 0.9) + low(noise(r), 0.3, s, 0) * env(t - 1.2, 0.2);
  }],
  'board': [0.3, 0.6, (t, r, s) => low(noise(r), 0.3, s, 0) * (env(t, 0.025) + env(t - 0.06, 0.03)) * 2 + sin(190, t) * env(t, 0.03)],
  'hammer': [0.2, 0.55, (t, r) => click(t, 780, 0.02, r) + sin(160, t) * env(t, 0.03)],
  'wave': [5, 0.8, (t) => {
    // Detuned low brass swelling into a tritone.
    const swell = Math.min(1, t / 1.3) * Math.min(1, (5 - t) / 2.4);
    let a = 0;
    for (const [f, k] of [[55, 1], [55.6, 1], [82.4, 0.7], [110.7, 0.5], [155.6, t > 1.6 ? 0.55 : 0]]) a += saw(f * t + Math.sin(t * 4.7) * 0.02) * k;
    return Math.tanh(a * 0.55) * swell + sin(31, t) * swell * 0.6;
  }],
  'sting': [2.6, 0.6, (t) => [220, 261.6, 311.1].reduce((a, f) => a + sin(f * (1 - t * 0.02), t) * env(t, 0.9), 0) + sin(44, t) * env(t, 0.8)],
  'win': [2, 0.6, (t) => [[392, 0], [523, 0.18], [659, 0.36], [784, 0.54], [1047, 0.54]].reduce((a, [f, d]) => a + (sin(f, t - d) + sin(f * 2, t - d) * 0.2) * env(t - d, 0.5), 0)],
  'ui': [0.07, 0.3, (t) => sin(1150, t) * env(t, 0.014)],
} satisfies Record<string, readonly [number, number, Gen]>;

export type SfxName = keyof typeof SFX;
export const SFX_NAMES = Object.keys(SFX) as SfxName[];

export function synthSfx(name: SfxName, sr: number): Samples {
  const [seconds, peak, gen] = SFX[name] as readonly [number, number, Gen];
  return render(seconds, sr, peak, gen);
}

/** Zombie voice: a growl through two drifting formants. */
export function synthGroan(seed: number, sr: number): Samples {
  const r0 = mulberry32(seed);
  const len = 0.8 + r0() * 0.9;
  const base = 62 + r0() * 48;
  const fa = 380 + r0() * 260;
  const fb = 950 + r0() * 500;
  const band = (s: number[], i: number, x: number, f: number, q: number): number => {
    const w = 2 * Math.sin((Math.PI * f) / sr);
    s[i] += w * s[i + 1];
    s[i + 1] += w * (x - s[i] - q * s[i + 1]);
    return s[i + 1];
  };
  let p = 0;
  return render(len, sr, 0.7, (t, r, s) => {
    const k = t / len;
    p += (base * (1 + 0.35 * Math.sin(k * Math.PI) + 0.09 * Math.sin(t * 31) + noise(r) * 0.25)) / sr;
    const src = saw(p) * 0.8 + noise(r) * 0.35;
    const shape = Math.sin(k * Math.PI) ** 0.7;
    return (band(s, 0, src, fa * (1 + 0.3 * Math.sin(k * 5)), 0.2) + band(s, 2, src, fb * (1 - 0.25 * k), 0.16) * 0.7) * shape;
  }, seed + 100);
}

/** Looping bed: wind for the yard, rain for the bunker. Cross-faded so the loop has no seam. */
export function synthAmbience(kind: 'wind' | 'rain', sr: number): Samples {
  const len = sr * 5;
  const fade = sr;
  const raw = new Float32Array(len + fade);
  const rng = mulberry32(kind === 'wind' ? 4 : 5);
  let a = 0;
  let b = 0;
  for (let i = 0; i < raw.length; i++) {
    const t = i / sr;
    const n = noise(rng);
    if (kind === 'wind') {
      a += (n - a) * (0.012 + 0.008 * Math.sin(t * 1.3));
      raw[i] = a * 6;
    } else {
      a += (n - a) * 0.34;
      b += (n - b) * 0.02;
      raw[i] = (a - b) * 0.55 + b * 2 + (rng() > 0.9993 ? noise(rng) * 1.2 : 0);
    }
  }
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = i < fade ? raw[i] * (i / fade) + raw[len + i] * (1 - i / fade) : raw[i];
  let max = 1e-6;
  for (const s of out) max = Math.max(max, Math.abs(s));
  for (let i = 0; i < len; i++) out[i] = (out[i] / max) * 0.5;
  return out;
}

/** Stereo-decorrelated exponential noise for the convolution reverb. */
export function synthImpulse(seconds: number, sr: number, seed: number): Samples {
  const out = new Float32Array(Math.floor(seconds * sr));
  const rng = mulberry32(seed);
  let lp = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / out.length;
    lp += (noise(rng) - lp) * (0.75 - 0.6 * t);
    out[i] = lp * (1 - t) ** 3.2;
  }
  return out;
}
