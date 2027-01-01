import { wrapAngle } from '../engine/math';

/**
 * Bot Turing Score, ported from humanlike-bot-forge: how closely play traces match a human reference,
 * 0 to 100, judged only from the outside. The score is relative to the reference it is given.
 */
export interface Trace {
  dt: number;
  episodes: Episode[];
}

/** One value per tick. */
export interface Episode {
  aim: number[];
  /** True direction to the opponent. */
  target: number[];
  visible: boolean[];
  audible: boolean[];
  x: number[];
  z: number[];
  fire: boolean[];
  hit: boolean[];
}

export interface TuringReport {
  score: number;
  passed: boolean;
  metrics: Record<keyof typeof WEIGHTS, number>;
  reactions: number[];
  hitRate: number;
}

const WEIGHTS = { reaction: 25, aim: 25, movement: 15, errors: 15, fairness: 20 };
const MIN_REACTIONS = 15;
const CELLS = 12;

const sum = (a: ArrayLike<number>): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
};
const mean = (a: ArrayLike<number>): number => (a.length ? sum(a) / a.length : 0);

/** Base 2: 0 is the same, 1 is disjoint. */
function jsDivergence(p: ArrayLike<number>, q: ArrayLike<number>): number {
  const sp = sum(p);
  const sq = sum(q);
  let d = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i] / sp;
    const b = q[i] / sq;
    const m = (a + b) / 2;
    if (a > 0) d += a * Math.log2(a / m);
    if (b > 0) d += b * Math.log2(b / m);
  }
  return Math.min(1, Math.max(0, d / 2));
}

const linspace = (lo: number, hi: number, n: number): number[] => Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));

function histogram(values: number[], edges: number[]): number[] {
  const out = new Array<number>(edges.length + 1).fill(0);
  for (const v of values) {
    let i = 0;
    while (i < edges.length && v >= edges[i]) i++;
    out[i]++;
  }
  return out;
}

const histogramSimilarity = (a: number[], b: number[], edges: number[]): number =>
  a.length && b.length ? 1 - jsDivergence(histogram(a, edges), histogram(b, edges)) : 0;

const ratio = (a: number, b: number, slack: number): number => (Math.min(a, b) + slack) / (Math.max(a, b) + slack);

function percentile(sorted: number[], p: number): number {
  const at = ((sorted.length - 1) * p) / 100;
  const i = Math.floor(at);
  return sorted[i] + (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * (at - i);
}

/** Entropy and shape of the mean power spectrum of aim speed, over half-overlapping windows. */
function spectrum(v: number[], size = 64): { entropy: number; shape: number[] } {
  const half = size / 2;
  const power = new Array<number>(half).fill(0);
  for (let s = 0; s + size <= v.length; s += half) {
    const w = v.slice(s, s + size);
    const m = mean(w);
    for (let n = 0; n < size; n++) w[n] = (w[n] - m) * (0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (size - 1)));
    for (let k = 1; k <= half; k++) {
      let re = 0;
      let im = 0;
      for (let n = 0; n < size; n++) {
        re += w[n] * COS[(k * n) % size];
        im += w[n] * COS[(k * n + size / 4) % size];
      }
      power[k - 1] += re * re + im * im;
    }
  }
  const total = sum(power);
  if (total < 1e-12) return { entropy: 0, shape: power.fill(1 / half) };
  const shape = power.map((p) => p / total);
  return { entropy: -sum(shape.map((p) => (p > 0 ? p * Math.log(p) : 0))) / Math.log(half), shape };
}
const COS = Array.from({ length: 64 }, (_, n) => Math.cos((2 * Math.PI * n) / 64));

/** Sightings and the first answer to each: [stimulus tick, response tick]. */
function findReactions(e: Episode, dt: number): [number, number][] {
  const n = e.aim.length;
  const err = e.aim.map((a, i) => wrapAngle(e.target[i] - a));
  const toward = e.aim.map((a, i) => (i ? (Math.sign(err[i - 1]) * wrapAngle(a - e.aim[i - 1])) / dt : 0));
  const gap = Math.round(0.3 / dt);
  const land = Math.round(0.35 / dt);
  const alert = Math.round(0.5 / dt);
  const out: [number, number][] = [];
  let unseen = gap;
  let start = -1;
  const answers = new Set<number>();
  const starts = new Set<number>();
  for (let i = 0; i < n; i++) {
    if (!e.visible[i]) {
      unseen++;
      continue;
    }
    const onset = unseen >= gap;
    unseen = 0;
    const before = (toward[i] + (toward[i - 1] ?? 0) + (toward[i - 2] ?? 0)) / 3;
    if (!onset || (before > 0.18 && !e.fire[i])) continue;
    let warned = false;
    for (let j = Math.max(0, i - alert + 1); j <= i; j++) warned ||= e.audible[j];
    if (warned) continue;
    starts.add(i);
    for (let j = i; j < Math.min(n, i + Math.round(1.2 / dt)); j++) {
      if (e.fire[j]) {
        answers.add(j);
        break;
      }
      const was = Math.abs(err[j - 1] ?? err[n - 1]);
      if (toward[j] > 0.6 && was > 0.05) {
        let best = Infinity;
        for (let k = j; k < Math.min(n, j + land); k++) best = Math.min(best, Math.abs(err[k]));
        if (best < Math.max(0.06, 0.35 * was)) {
          answers.add(j);
          break;
        }
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (starts.has(i)) start = i;
    if (answers.has(i) && start >= 0) {
      out.push([start, i]);
      start = -1;
    }
  }
  return out;
}

interface Bounds {
  x: number;
  z: number;
  w: number;
  d: number;
}

function boundsOf(t: Trace): Bounds {
  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const e of t.episodes)
    for (let i = 0; i < e.x.length; i++) {
      x0 = Math.min(x0, e.x[i]);
      x1 = Math.max(x1, e.x[i]);
      z0 = Math.min(z0, e.z[i]);
      z1 = Math.max(z1, e.z[i]);
    }
  return { x: x0, z: z0, w: x1 - x0, d: z1 - z0 };
}

function signature(t: Trace, bounds: Bounds) {
  const { dt } = t;
  const speed: number[] = [];
  const jerk: number[] = [];
  const raw: number[] = [];
  const latencies: number[] = [];
  const grids: number[][] = [];
  let [constant, moving, turns, still, seconds, reversals, crossings, answered, locked, hidden, shots, hits] = new Array<number>(12).fill(0);
  for (const e of t.episodes) {
    const n = e.aim.length;
    if (n < 8) continue;
    seconds += n * dt;
    const v: number[] = [];
    for (let i = 1; i < n; i++) v.push(wrapAngle(e.aim[i] - e.aim[i - 1]) / dt);
    const a = v.slice(1).map((x, i) => (x - v[i]) / dt);
    for (const x of v) {
      raw.push(x);
      speed.push(Math.abs(x));
    }
    for (let i = 1; i < a.length; i++) jerk.push(Math.abs(a[i] - a[i - 1]) / dt);
    a.forEach((x, i) => {
      const s = Math.abs(v[i + 1]);
      if (s <= 1e-3) return;
      moving++;
      if (Math.abs(x) * dt < 1e-3 * s) constant++;
    });
    let sign = 0;
    for (let i = 0; i < v.length; i++) {
      let s = 0;
      for (let k = Math.max(0, i - 3); k <= Math.min(v.length - 1, i + 3); k++) s += v[k] / 7;
      if (Math.abs(s) <= 0.05) continue;
      if (sign && Math.sign(s) !== sign) reversals++;
      sign = Math.sign(s);
    }

    const grid = new Array<number>(CELLS * CELLS).fill(0);
    const cell = (p: number, lo: number, size: number): number => Math.min(CELLS - 1, Math.max(0, Math.floor(((p - lo) / size) * CELLS)));
    for (let i = 0; i < n; i++) grid[cell(e.x[i], bounds.x, bounds.w) * CELLS + cell(e.z[i], bounds.z, bounds.d)]++;
    grids.push(grid);
    const k = Math.max(1, Math.round(0.1 / dt));
    let heading = NaN;
    for (let i = k; i < n; i += k) {
      const dx = e.x[i] - e.x[i - k];
      const dz = e.z[i] - e.z[i - k];
      if (Math.hypot(dx, dz) <= 0.01 * k * dt * 10) {
        still += k;
        continue;
      }
      const h = Math.atan2(dz, dx);
      if (Math.abs(wrapAngle(h - heading)) > 0.6) turns++;
      heading = h;
    }

    for (const [from, to] of findReactions(e, dt)) {
      latencies.push((to - from) * dt);
      const end = Math.min(n, to + Math.round(0.6 / dt));
      const first = wrapAngle(e.target[to] - e.aim[to]);
      if (end - to <= 5 || Math.abs(first) <= 0.05) continue;
      answered++;
      for (let i = to; i < end; i++)
        if (wrapAngle(e.target[i] - e.aim[i]) * Math.sign(first) < -0.02) {
          crossings++;
          break;
        }
    }
    let run = 0;
    for (let i = 1; i < n; i++) {
      run = e.visible[i] || e.audible[i] ? 0 : run + 1;
      // A target that stands still could be remembered, so only moving ones count.
      if (run * dt <= 1 || Math.abs(e.target[i] - e.target[i - 1]) <= 1e-4) continue;
      hidden++;
      if (Math.abs(wrapAngle(e.target[i] - e.aim[i])) < 0.03) locked++;
    }
    for (let i = 0; i < n; i++) {
      if (e.fire[i]) shots++;
      if (e.hit[i]) hits++;
    }
  }
  const total = new Array<number>(CELLS * CELLS).fill(0);
  for (const g of grids) g.forEach((c, i) => (total[i] += c));
  const all = sum(total);
  const apart: number[] = [];
  const stride = Math.max(1, Math.floor((grids.length * (grids.length - 1)) / 2 / 300));
  let pair = 0;
  for (let i = 0; i < grids.length; i++) for (let j = i + 1; j < grids.length; j++) if (pair++ % stride === 0) apart.push(jsDivergence(grids[i], grids[j]));
  const { entropy, shape } = spectrum(raw);
  return {
    latencies, speed, travel: sum(speed),
    logSpeed: speed.map((s) => Math.log10(s + 1e-3)),
    logJerk: jerk.map((s) => Math.log10(s + 1e-1)),
    peak: percentile([...speed].sort((a, b) => a - b), 99.9),
    entropy, shape,
    constant: constant / Math.max(moving, 1),
    heat: -sum(total.map((c) => (c ? (c / all) * Math.log(c / all) : 0))) / Math.log(CELLS * CELLS),
    diversity: mean(apart),
    turnRate: turns / seconds,
    still: (still * dt) / seconds,
    hitRate: shots ? hits / shots : 0,
    overshoot: answered ? crossings / answered : 0,
    corrections: reversals / seconds,
    lock: hidden ? locked / hidden : 0,
  };
}

const fast = (latencies: number[]): number => (latencies.length ? latencies.filter((t) => t < 0.13).length / latencies.length : 0);

export function turingScore(reference: Trace, trace: Trace): TuringReport {
  const bounds = boundsOf(reference);
  const r = signature(reference, bounds);
  const g = signature(trace, bounds);
  if (r.latencies.length < MIN_REACTIONS) throw new Error(`the reference has only ${r.latencies.length} reactions`);

  const reaction = histogramSimilarity(r.latencies, g.latencies, linspace(0.1, 0.7, 13)) * Math.min(1, g.latencies.length / MIN_REACTIONS);

  const edges = (x: number[]): number[] => {
    const s = [...x].sort((a, b) => a - b);
    const lo = percentile(s, 0.5);
    return linspace(lo, Math.max(percentile(s, 99.5), lo + 1e-3), 15);
  };
  const snap = sum(g.speed.filter((s) => s > 1.25 * r.peak)) / Math.max(g.travel, 1e-9);
  const robotic = Math.max(0, g.constant - r.constant - 0.02);
  const shape = mean([
    histogramSimilarity(r.logSpeed, g.logSpeed, edges(r.logSpeed)),
    histogramSimilarity(r.logJerk, g.logJerk, edges(r.logJerk)),
    1 - jsDivergence(r.shape, g.shape),
    Math.exp(-Math.abs(r.entropy - g.entropy) / 0.15),
  ]);
  const aim = shape * Math.max(0, 1 - 2 * snap) * Math.max(0, 1 - 2 * robotic);

  const movement = mean([
    Math.exp(-Math.abs(r.heat - g.heat) / 0.2),
    ratio(r.diversity, g.diversity, 0.02),
    ratio(r.turnRate, g.turnRate, 0.1),
  ]);

  const parts = [ratio(r.corrections, g.corrections, 0.1)];
  if (r.hitRate) parts.push(ratio(1 - r.hitRate, 1 - g.hitRate, 0.02));
  if (r.overshoot) parts.push(ratio(r.overshoot, g.overshoot, 0.05));
  if (Math.max(r.still, g.still) > 0.02) parts.push(ratio(r.still, g.still, 0.05));

  // Nothing may be known early: no inhuman latencies, no aim locked through walls.
  const early = Math.max(0, fast(g.latencies) - Math.max(0.05, fast(r.latencies)));
  const wall = Math.max(0, g.lock - Math.max(0.05, 1.5 * r.lock));
  const fairness = Math.max(0, 1 - 2 * early) * Math.max(0, 1 - 2 * wall);

  const metrics = { reaction, aim, movement, errors: mean(parts), fairness };
  const values = Object.values(metrics);
  const score = sum((Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]).map((k) => WEIGHTS[k] * metrics[k]));
  return {
    score, metrics, reactions: g.latencies, hitRate: g.hitRate,
    passed: score >= 75 && Math.min(...values) >= 0.5 && fairness >= 0.9,
  };
}
