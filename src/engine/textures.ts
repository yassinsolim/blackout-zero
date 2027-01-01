import * as THREE from 'three';
import { clamp, lerp, mulberry32, smoothstep } from './math';
import type { Surface } from '../maps/types';

const SIZE = 512;

/** Tileable fractal value noise in 0..1. */
export function noiseField(size: number, freq: number, octaves: number, seed: number): Float32Array {
  const out = new Float32Array(size * size);
  const rng = mulberry32(seed);
  let amp = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const n = freq << o;
    const lattice = Float32Array.from({ length: n * n }, rng);
    const idx = new Int32Array(size);
    const next = new Int32Array(size);
    const frac = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      const f = (i / size) * n;
      const c = Math.floor(f);
      const t = f - c;
      idx[i] = c;
      next[i] = (c + 1) % n;
      frac[i] = t * t * (3 - 2 * t);
    }
    for (let y = 0; y < size; y++) {
      const r0 = idx[y] * n;
      const r1 = next[y] * n;
      const fy = frac[y];
      for (let x = 0; x < size; x++) {
        const a = lattice[r0 + idx[x]];
        const b = lattice[r0 + next[x]];
        const c = lattice[r1 + idx[x]];
        const d = lattice[r1 + next[x]];
        const top = a + (b - a) * frac[x];
        out[y * size + x] += (top + (c + (d - c) * frac[x] - top) * fy) * amp;
      }
    }
    total += amp;
    amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

interface Sample {
  h: number;
  r: number;
  g: number;
  b: number;
  rough: number;
}

interface Recipe {
  /** Metres covered by one tile. */
  tile: number;
  bump: number;
  metal: number;
  /** `a`, `b`, `c` are coarse, medium and fine noise. */
  shade: (s: Sample, u: number, v: number, a: number, b: number, c: number) => void;
}

const grey = (s: Sample, v: number, warm = 0): void => {
  s.r = v * (1 + warm);
  s.g = v;
  s.b = v * (1 - warm);
};
/** 1 on a seam repeated `n` times across the tile, 0 away from it. */
const seam = (u: number, n: number, width: number): number => {
  const f = (u * n) % 1;
  return 1 - smoothstep(0, width, Math.min(f, 1 - f));
};
const rust = (s: Sample, amount: number, c: number): void => {
  s.r = lerp(s.r, 0.3 + c * 0.16, amount);
  s.g = lerp(s.g, 0.13 + c * 0.08, amount);
  s.b = lerp(s.b, 0.06 + c * 0.03, amount);
  s.rough = lerp(s.rough, 0.92, amount);
};

const RECIPES: Record<Exclude<Surface, 'none'>, Recipe> = {
  asphalt: {
    tile: 5, bump: 2.2, metal: 0,
    shade: (s, u, v, a, b, c) => {
      const crack = smoothstep(0.028, 0, Math.abs(a - 0.5)) * smoothstep(0.45, 0.6, b);
      const stain = smoothstep(0.52, 0.72, a);
      grey(s, 0.16 + c * 0.12 + b * 0.06 - stain * 0.07 - crack * 0.09, 0.05);
      const line = smoothstep(0.012, 0.009, Math.abs(u - 0.5)) * smoothstep(0.42, 0.55, b) * (v < 0.5 ? 1 : 0);
      s.r += line * 0.34; s.g += line * 0.26; s.b += line * 0.06;
      s.h = c * 0.5 + b * 0.2 - crack * 0.7;
      s.rough = 0.94 - stain * 0.5;
    },
  },
  concrete: {
    tile: 3, bump: 2, metal: 0,
    shade: (s, u, v, a, b, c) => {
      const joint = Math.max(seam(u, 2, 0.01), seam(v, 2, 0.01));
      const pit = smoothstep(0.69, 0.76, c);
      const streak = smoothstep(0.5, 0.75, a) * 0.14;
      const du = Math.abs(((u * 4) % 1) - 0.5);
      const dv = Math.abs(((v * 4) % 1) - 0.5);
      const tie = smoothstep(0.045, 0.03, Math.hypot(du, dv));
      grey(s, 0.44 + b * 0.15 + c * 0.06 - streak - joint * 0.2 - pit * 0.14 - tie * 0.22, 0.03);
      s.h = b * 0.25 + c * 0.15 - joint * 0.8 - pit * 0.4 - tie * 0.8;
      s.rough = 0.84 + b * 0.12 - streak;
    },
  },
  slab: {
    tile: 4, bump: 1.8, metal: 0,
    shade: (s, u, v, a, b, c) => {
      const joint = Math.max(seam(u, 2, 0.006), seam(v, 2, 0.006));
      const wet = smoothstep(0.5, 0.6, a);
      const crack = smoothstep(0.02, 0, Math.abs(b - 0.5)) * smoothstep(0.5, 0.62, a);
      grey(s, (0.3 + b * 0.12 + c * 0.06) * (1 - wet * 0.45) - joint * 0.16 - crack * 0.1, 0.02);
      s.h = (b * 0.25 + c * 0.25) * (1 - wet * 0.85) - joint * 0.8 - crack * 0.5;
      s.rough = lerp(0.88, 0.1, wet);
    },
  },
  container: {
    tile: 2.4, bump: 5, metal: 0.25,
    shade: (s, u, v, a, b, c) => {
      const f = (u * 9) % 1;
      const rib = smoothstep(0.08, 0.28, f) - smoothstep(0.58, 0.78, f);
      const chips = smoothstep(0.6, 0.68, b * 0.7 + c * 0.3);
      const drip = smoothstep(0.56, 0.74, a) * smoothstep(0.2, 0.9, v) * 0.5;
      grey(s, 0.84 + c * 0.1 - b * 0.12 - (1 - rib) * 0.1);
      s.rough = 0.5 + b * 0.25;
      rust(s, clamp(chips * 0.9 + drip, 0, 1), c);
      s.h = rib + c * 0.03 - chips * 0.05;
    },
  },
  tread: {
    tile: 0.8, bump: 3.5, metal: 0.75,
    shade: (s, u, v, _a, b, c) => {
      const gu = u * 8;
      const gv = v * 8;
      const odd = (Math.floor(gu) + Math.floor(gv)) % 2 === 1;
      const x = (gu % 1) - 0.5;
      const y = (gv % 1) - 0.5;
      const p = odd ? x + y : x - y;
      const q = odd ? x - y : x + y;
      const stud = smoothstep(1, 0.7, (p * p) / 0.32 + (q * q) / 0.02);
      grey(s, 0.34 + stud * 0.22 + c * 0.1);
      s.rough = 0.56 - stud * 0.2 + b * 0.15;
      rust(s, smoothstep(0.6, 0.75, b) * 0.6, c);
      s.h = stud;
    },
  },
  hazard: {
    tile: 1, bump: 1.4, metal: 0.1,
    shade: (s, u, v, _a, b, c) => {
      const stripe = smoothstep(0.47, 0.5, Math.abs((((u + v) * 3) % 1) - 0.5) * 2);
      s.r = lerp(0.08, 0.92, stripe);
      s.g = lerp(0.08, 0.6, stripe);
      s.b = lerp(0.085, 0.05, stripe);
      const wear = smoothstep(0.56, 0.68, b * 0.6 + c * 0.4);
      const w = 0.34 + c * 0.14;
      s.r = lerp(s.r, w, wear); s.g = lerp(s.g, w, wear); s.b = lerp(s.b, w * 0.95, wear);
      s.h = -wear * 0.5 + c * 0.15;
      s.rough = 0.55 + wear * 0.35;
    },
  },
  wood: {
    tile: 1.3, bump: 2.6, metal: 0,
    shade: (s, u, v, a, b, c) => {
      const plank = Math.floor(v * 6);
      const gap = seam(v, 6, 0.035);
      const tone = ((plank * 37) % 11) / 11;
      const grain = 0.5 + 0.5 * Math.sin((v * 190 + b * 16 + Math.sin(u * 12.566 + plank * 2) * 1.4));
      const nail = smoothstep(0.02, 0.012, Math.hypot(((u * 2 + 0.06) % 1) - 0.1, (((v * 6) % 1) - 0.5) / 3));
      const k = 0.62 + tone * 0.3 + grain * 0.12 - gap * 0.5 - nail * 0.4 - a * 0.15;
      s.r = 0.56 * k; s.g = 0.39 * k; s.b = 0.23 * k;
      s.h = grain * 0.22 - gap * 1.2 + c * 0.12 - nail * 0.3;
      s.rough = 0.82 + grain * 0.1;
    },
  },
  steel: {
    tile: 1.6, bump: 1.6, metal: 0.45,
    shade: (s, u, v, _a, b, c) => {
      const joint = Math.max(seam(u, 2, 0.012), seam(v, 2, 0.012));
      const rivet = smoothstep(0.05, 0.035, Math.hypot(((u * 8) % 1) - 0.5, (((v * 2 + 0.06) % 1) - 0.12) * 4));
      const chips = smoothstep(0.62, 0.7, b * 0.6 + c * 0.4);
      grey(s, 0.82 + c * 0.1 - b * 0.1 - joint * 0.4);
      s.rough = 0.46 + b * 0.25;
      rust(s, chips * 0.85, c);
      s.h = rivet * 0.7 - joint * 0.9 - chips * 0.1;
    },
  },
  mud: {
    tile: 6, bump: 3, metal: 0,
    shade: (s, _u, _v, a, b, c) => {
      const wet = smoothstep(0.52, 0.64, a);
      const k = (0.16 + b * 0.16 + c * 0.05) * (1 - wet * 0.5);
      s.r = k; s.g = k * 0.9; s.b = k * 0.72;
      s.h = (b + c * 0.3) * (1 - wet * 0.9);
      s.rough = lerp(0.97, 0.12, wet);
    },
  },
};

export const tileSize = (s: Surface): number => (s === 'none' ? 1 : RECIPES[s].tile);

let fields: readonly Float32Array[] | null = null;
const noise = (): readonly Float32Array[] =>
  (fields ??= [noiseField(SIZE, 4, 5, 11), noiseField(SIZE, 14, 4, 23), noiseField(SIZE, 96, 2, 37)]);

const toTexture = (data: Uint8ClampedArray<ArrayBuffer>, srgb: boolean): THREE.CanvasTexture => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  canvas.getContext('2d')!.putImageData(new ImageData(data, SIZE, SIZE), 0, 0);
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
};

const byte = (v: number): number => Math.round(clamp(v, 0, 1) * 255);

const cache = new Map<Surface, THREE.MeshStandardMaterial>();

/** Albedo, normal and roughness painted from one recipe; cached for the life of the page. */
export function surfaceMaterial(surface: Exclude<Surface, 'none'>): THREE.MeshStandardMaterial {
  const known = cache.get(surface);
  if (known) return known;
  const recipe = RECIPES[surface];
  const [A, B, C] = noise();
  const n = SIZE * SIZE;
  const albedo = new Uint8ClampedArray(n * 4);
  const normal = new Uint8ClampedArray(n * 4);
  const rough = new Uint8ClampedArray(n * 4);
  const height = new Float32Array(n);
  const s: Sample = { h: 0, r: 0, g: 0, b: 0, rough: 1 };
  for (let y = 0, i = 0; y < SIZE; y++) {
    const v = 1 - (y + 0.5) / SIZE;
    for (let x = 0; x < SIZE; x++, i++) {
      recipe.shade(s, (x + 0.5) / SIZE, v, A[i], B[i], C[i]);
      height[i] = s.h;
      const p = i * 4;
      albedo[p] = byte(s.r);
      albedo[p + 1] = byte(s.g);
      albedo[p + 2] = byte(s.b);
      rough[p] = rough[p + 1] = rough[p + 2] = byte(s.rough);
      albedo[p + 3] = rough[p + 3] = normal[p + 3] = 255;
    }
  }
  const mask = SIZE - 1;
  for (let y = 0, i = 0; y < SIZE; y++) {
    const up = ((y - 1) & mask) * SIZE;
    const down = ((y + 1) & mask) * SIZE;
    for (let x = 0; x < SIZE; x++, i++) {
      const nx = (height[y * SIZE + ((x - 1) & mask)] - height[y * SIZE + ((x + 1) & mask)]) * recipe.bump;
      const ny = (height[down + x] - height[up + x]) * recipe.bump;
      const inv = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      const p = i * 4;
      normal[p] = nx * inv + 127.5;
      normal[p + 1] = ny * inv + 127.5;
      normal[p + 2] = inv + 127.5;
    }
  }
  const material = new THREE.MeshStandardMaterial({
    map: toTexture(albedo, true),
    normalMap: toTexture(normal, false),
    roughnessMap: toTexture(rough, false),
    metalness: recipe.metal,
    vertexColors: true,
  });
  cache.set(surface, material);
  return material;
}

/** Draws on a transparent canvas and returns it as a texture. */
export function paint(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d')!);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
