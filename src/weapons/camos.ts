import { clamp, lerp, mulberry32, smoothstep, TAU } from '../engine/math';

export type CamoId = 'factory' | 'gold' | 'carbon' | 'neon' | 'damascus';

type RGB = readonly [number, number, number];

/** One texel: sRGB colour, and for glowing camos how much of it is emitted. */
interface Texel {
  rgb: RGB;
  glow: number;
}

interface Pattern {
  /** Colour at `u, v` in 0..1. Must wrap at the edges. */
  shade(u: number, v: number): Texel;
  metalness: number;
  roughness: number;
}

const mix = (a: RGB, b: RGB, t: number): RGB => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const solid = (rgb: RGB): Texel => ({ rgb, glow: 0 });

/** Texels along each side of a pattern. */
export const CAMO_SIZE = 256;

/** Fine scratches along u: one random brightness per row, broken up slowly along the row. */
const scratches = Array.from({ length: CAMO_SIZE }, mulberry32(4));

const NEON: readonly RGB[] = [[0.08, 0.95, 1], [1, 0.16, 0.78], [0.55, 0.25, 1]];
/** Circuit traces: a lane, where it runs along u, and where it steps to the next lane. */
const TRACES = (() => {
  const rng = mulberry32(12);
  return Array.from({ length: 9 }, (_, i) => ({ v: (i + 0.5) / 9, step: rng(), back: rng(), tint: NEON[i % 3] }));
})();
const wrapDist = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 1;
  return Math.min(d, 1 - d);
};

export const PATTERNS: Record<Exclude<CamoId, 'factory'>, Pattern> = {
  gold: {
    metalness: 0.92,
    roughness: 0.22,
    shade: (u, v) => {
      const row = scratches[Math.floor(v * CAMO_SIZE) % CAMO_SIZE];
      // Hairlines only: stronger streaks read as wood grain.
      const k = 0.5 + (row - 0.5) * (0.5 + 0.3 * Math.sin(TAU * (u + row * 7)));
      return solid(mix([0.84, 0.52, 0.07], [0.97, 0.68, 0.17], k));
    },
  },
  carbon: {
    metalness: 0.35,
    roughness: 0.3,
    shade: (u, v) => {
      // 2x2 twill: each tow passes over two and under two, shifted by one every row.
      const x = u * 16;
      const y = v * 16;
      const over = (Math.floor(x) + Math.floor(y)) % 4 < 2;
      const across = (over ? y : x) % 1;
      const along = (over ? x : y) % 1;
      const round = Math.sin(across * Math.PI);
      const fibre = 0.92 + 0.08 * Math.sin(across * TAU * 5);
      const k = (over ? 0.3 : 0.11) * (0.35 + 0.65 * round) * fibre * (0.85 + 0.15 * Math.sin(along * Math.PI));
      return solid([k * 0.92, k * 0.97, k * 1.12]);
    },
  },
  neon: {
    metalness: 0.6,
    roughness: 0.34,
    shade: (u, v) => {
      let best = 1;
      let tint = NEON[0];
      for (const t of TRACES) {
        const inside = t.step < t.back ? u > t.step && u < t.back : u > t.step || u < t.back;
        const lane = t.v + (inside ? 1 / 27 : 0);
        const riser = wrapDist(v, t.v + 1 / 54) < 1 / 54 ? Math.min(wrapDist(u, t.step), wrapDist(u, t.back)) : 1;
        const pad = Math.hypot(wrapDist(u, t.step), wrapDist(v, t.v)) - 0.012;
        const d = Math.min(wrapDist(v, lane), riser, Math.max(0, pad));
        if (d < best) {
          best = d;
          tint = t.tint;
        }
      }
      const line = smoothstep(0.0085, 0.004, best);
      const halo = 0.22 * Math.exp(-best * 70);
      return { rgb: mix([0.035, 0.03, 0.075], tint, clamp(line + halo, 0, 1)), glow: clamp(line + halo, 0, 1) };
    },
  },
  damascus: {
    metalness: 0.88,
    roughness: 0.33,
    shade: (u, v) => {
      // Layers of folded steel: bands bent by waves that themselves wrap.
      const a = u + 0.11 * Math.sin(TAU * (v * 2 + 0.3)) + 0.05 * Math.sin(TAU * (v * 3 + u * 2));
      const b = v + 0.1 * Math.sin(TAU * (u * 2 + 0.1)) + 0.045 * Math.sin(TAU * (u * 5 - v));
      const field = Math.sin(TAU * a) * Math.cos(TAU * b) + 0.45 * Math.sin(TAU * (a + b * 2));
      const band = 0.5 + 0.5 * Math.sin(field * 24);
      return solid(mix([0.33, 0.35, 0.39], [0.6, 0.63, 0.67], smoothstep(0.15, 0.85, band)));
    },
  },
};

export const CAMOS: Record<CamoId, { label: string }> = {
  factory: { label: 'Factory Matte' },
  gold: { label: 'Brushed Gold' },
  carbon: { label: 'Obsidian Carbon' },
  neon: { label: 'Cyber Neon' },
  damascus: { label: 'Damascus Swirl' },
};
export const CAMO_ORDER = Object.keys(CAMOS) as CamoId[];
