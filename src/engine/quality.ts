export type QualityLevel = 'high' | 'medium' | 'low';
export type QualitySetting = 'auto' | QualityLevel;

export interface QualityProfile {
  pixelRatioCap: number;
  shadowSize: number;
  post: boolean;
  /** Multiplier for particle counts. */
  particles: number;
  rain: number;
  lightCones: boolean;
}

export const QUALITY: Record<QualityLevel, QualityProfile> = {
  high: { pixelRatioCap: 1.5, shadowSize: 2048, post: true, particles: 1, rain: 1, lightCones: true },
  medium: { pixelRatioCap: 1, shadowSize: 1024, post: false, particles: 0.7, rain: 0.6, lightCones: true },
  low: { pixelRatioCap: 0.7, shadowSize: 0, post: false, particles: 0.4, rain: 0.3, lightCones: false },
};

/** First guess from the GPU name; the governor corrects it from real frame times. */
export function guessQuality(gpu: string, coarsePointer: boolean): QualityLevel {
  if (/swiftshader|llvmpipe|software|basic render/i.test(gpu)) return 'low';
  if (coarsePointer) return /adreno \(tm\) [78]\d\d|apple/i.test(gpu) ? 'medium' : 'low';
  if (/nvidia|geforce|rtx|radeon (rx|pro)|apple m\d|arc\b/i.test(gpu)) return 'high';
  return 'medium';
}

/**
 * Keeps frames inside the 60 FPS budget. It lowers the render scale first, then the preset, and
 * only ever steps down: under vsync a fast GPU and a barely-fast-enough one look identical, so
 * stepping back up would oscillate.
 */
export class QualityGovernor {
  scale = 1;
  private ema = 1 / 60;
  private over = 0;
  private settle = 2;

  constructor(public level: QualityLevel) {}

  /** Returns true when `level` or `scale` changed. */
  sample(dt: number): boolean {
    if (dt > 0.25) return false; // tab switch or loading hitch, not a rendering cost
    if (this.settle > 0) {
      this.settle -= dt;
      return false;
    }
    this.ema += (dt - this.ema) * 0.05;
    this.over = this.ema > 1 / 54 ? this.over + dt : 0;
    if (this.over < 1.2) return false;
    this.over = 0;
    this.settle = 1;
    this.ema = 1 / 60;
    if (this.scale > 0.75) {
      this.scale = Math.round((this.scale - 0.15) * 100) / 100;
      return true;
    }
    if (this.level !== 'low') {
      this.level = this.level === 'high' ? 'medium' : 'low';
      this.scale = 1;
      return true;
    }
    if (this.scale > 0.5) {
      this.scale = 0.5;
      return true;
    }
    return false;
  }
}
