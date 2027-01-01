import { clamp, dist, TAU, wrapAngle, type Rng, type Vec3 } from '../engine/math';
import type { Difficulty } from './utility';

/**
 * Human limits for bots: how late they react, how they move a mouse, and what they can know.
 * Model and base numbers come from the humanlike-bot-forge "arena_fps" profile.
 */
export interface Biometrics {
  /** Delay in seconds is `reactionFloor + LogNormal(reactionMu, reactionSigma)`. */
  reactionMu: number;
  reactionSigma: number;
  reactionFloor: number;
  /** Extra delay for a threat nobody expected, and for one far from the last known spot. */
  startle: number;
  switchCost: number;
  /** Movement time in seconds is `fittsA + fittsB * log2(distance / width + 1)`. */
  fittsA: number;
  fittsB: number;
  overshootMean: number;
  overshootSd: number;
  /** Share of flicks that go three times as wrong. */
  mistakeRate: number;
  correctionDelay: number;
  damping: number;
  trackingOmega: number;
  pursuitGain: number;
  signalNoise: number;
  tremor: number;
  /** Median seconds between decisions, and the spread of their logarithm. */
  decisionInterval: number;
  decisionSigma: number;
  /** Full horizontal view angle in radians. */
  fov: number;
  /** Seconds for a memory to fade to 37 %. */
  memoryTau: number;
  /** How fast a remembered position wanders, in metres per root second. */
  drift: number;
  /** Error when placing a sound, in radians. */
  hearingSigma: number;
}

const BASE: Biometrics = {
  reactionMu: -1.9586, reactionSigma: 0.55, reactionFloor: 0.15, startle: 0.05, switchCost: 0.06,
  fittsA: 0.02, fittsB: 0.0715, overshootMean: -0.02, overshootSd: 0.12, mistakeRate: 0.04,
  correctionDelay: 0.0845, damping: 0.8, trackingOmega: 13.19, pursuitGain: 0.85, signalNoise: 0.0764, tremor: 0.00123,
  decisionInterval: 0.368, decisionSigma: 0.404, fov: 1.92, memoryTau: 3.5, drift: 0.9, hearingSigma: 0.16,
};

export type Personality = 'entry' | 'anchor' | 'flanker';

/** Each about -1..1. */
export interface Traits {
  aggression: number;
  patience: number;
  flanking: number;
}

interface PersonalityDef {
  label: string;
  traits: Traits;
  /** Multipliers; `delay` scales the median reaction above its floor. */
  delay: number;
  scale: Partial<Record<keyof Biometrics, number>>;
}

export const PERSONALITIES: Record<Personality, PersonalityDef> = {
  entry: {
    label: 'Entry Fragger', traits: { aggression: 0.9, patience: -0.6, flanking: 0 }, delay: 0.92,
    scale: { fittsB: 0.94, overshootSd: 1.25, decisionInterval: 0.8, mistakeRate: 1.3 },
  },
  anchor: {
    label: 'Anchor', traits: { aggression: -0.6, patience: 0.9, flanking: -0.3 }, delay: 1.05,
    scale: { fittsB: 1.06, overshootSd: 0.8, decisionInterval: 1.35, mistakeRate: 0.6, memoryTau: 1.3 },
  },
  flanker: {
    label: 'Flanker', traits: { aggression: 0.3, patience: -0.2, flanking: 0.9 }, delay: 1,
    scale: { decisionInterval: 0.95, memoryTau: 1.15 },
  },
};

const SKILL: Record<Difficulty, { delay: number; hand: number; error: number }> = {
  recruit: { delay: 2.4, hand: 1.9, error: 1.9 },
  regular: { delay: 1.2, hand: 1.12, error: 1.15 },
  veteran: { delay: 0.6, hand: 0.65, error: 0.5 },
};

/** Difficulty changes how good the human is, never whether it is one. */
export function biometricsFor(personality: Personality, difficulty: Difficulty): Biometrics {
  const p = PERSONALITIES[personality];
  const s = SKILL[difficulty];
  const out = { ...BASE };
  for (const k of Object.keys(p.scale) as (keyof Biometrics)[]) out[k] *= p.scale[k]!;
  out.reactionMu += Math.log(p.delay * s.delay);
  out.fittsB *= s.hand;
  out.correctionDelay *= s.hand;
  out.overshootSd *= s.error;
  out.signalNoise *= s.error;
  out.tremor *= s.error;
  return out;
}

export const normal = (rng: Rng): number => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(TAU * rng());

export const sampleReaction = (bio: Biometrics, rng: Rng): number =>
  bio.reactionFloor + Math.exp(bio.reactionMu + bio.reactionSigma * normal(rng));

/** Nerves and hand: turns where a bot wants to look into where it does look. */
export interface Motor {
  yaw: number;
  pitch: number;
  reset(yaw: number, pitch: number): void;
  /** Outside kick such as recoil, noticed at the next correction. */
  nudge(yaw: number, pitch: number): void;
  /** `width` is the angular size of what is being aimed at. */
  update(dt: number, yaw: number, pitch: number, width: number, rng: Rng): void;
  reaction(rng: Rng): number;
}

const STEP = 1 / 120;

/**
 * Intermittent Fitts's-law aiming on a spring-damper. Each plan looks at the target once, commits to
 * a movement that ends a few percent wrong, and only then looks again: a flick, an overshoot and a
 * correction.
 */
export class SpringHand implements Motor {
  yaw = 0;
  pitch = 0;
  private aimYaw = 0;
  private aimPitch = 0;
  private velYaw = 0;
  private velPitch = 0;
  private goalYaw = 0;
  private goalPitch = 0;
  private driftYaw = 0;
  private driftPitch = 0;
  private omega: number;
  private timer = 0;
  private lastYaw = 0;
  private lastPitch = 0;
  private seenYaw = 0;
  private seenPitch = 0;
  private tracking = false;
  private shakeYaw = 0;
  private shakePitch = 0;

  constructor(private readonly bio: Biometrics) {
    this.omega = bio.trackingOmega;
  }

  reaction(rng: Rng): number {
    return sampleReaction(this.bio, rng);
  }

  reset(yaw: number, pitch: number): void {
    this.yaw = this.aimYaw = this.goalYaw = yaw;
    this.pitch = this.aimPitch = this.goalPitch = pitch;
    this.velYaw = this.velPitch = this.driftYaw = this.driftPitch = 0;
    this.seenYaw = this.seenPitch = this.shakeYaw = this.shakePitch = 0;
    this.timer = 0;
    this.tracking = false;
  }

  nudge(yaw: number, pitch: number): void {
    this.aimYaw += yaw;
    this.aimPitch += pitch;
  }

  private plan(errYaw: number, errPitch: number, width: number, rng: Rng): void {
    const { bio } = this;
    const size = Math.hypot(errYaw, errPitch);
    const jitter = bio.correctionDelay * (0.7 + 0.6 * rng());
    let offYaw: number;
    let offPitch: number;
    if (size > width) {
      const time = clamp(bio.fittsA + bio.fittsB * Math.log2(size / width + 1), 0.11, 1.2);
      this.omega = 4.5 / time;
      let gain = bio.overshootMean + bio.overshootSd * normal(rng);
      if (rng() < bio.mistakeRate) gain *= 3;
      // Mostly long or short along the flick, a little to the side of it.
      const side = size * bio.overshootSd * 0.35 * normal(rng);
      offYaw = errYaw * gain - (errPitch / size) * side;
      offPitch = errPitch * gain + (errYaw / size) * side;
      this.timer = 0.7 * time + jitter;
    } else {
      this.omega = bio.trackingOmega;
      offYaw = 0.4 * width * normal(rng);
      offPitch = 0.4 * width * normal(rng);
      this.timer = jitter;
    }
    this.goalYaw = this.aimYaw + errYaw + offYaw;
    this.goalPitch = this.aimPitch + errPitch + offPitch;
    this.driftYaw = this.seenYaw * bio.pursuitGain;
    this.driftPitch = this.seenPitch * bio.pursuitGain;
  }

  update(dt: number, yaw: number, pitch: number, width: number, rng: Rng): void {
    const { bio } = this;
    if (this.tracking) {
      const dy = wrapAngle(yaw - this.lastYaw);
      const dp = pitch - this.lastPitch;
      if (Math.hypot(dy, dp) > 0.35) {
        // A different target, not a fast one.
        this.seenYaw = this.seenPitch = 0;
        this.timer = Math.min(this.timer, 0.03);
      } else {
        const k = Math.min(1, 12 * dt);
        this.seenYaw += (dy / dt - this.seenYaw) * k;
        this.seenPitch += (dp / dt - this.seenPitch) * k;
      }
    }
    this.tracking = true;
    this.lastYaw = yaw;
    this.lastPitch = pitch;
    this.timer -= dt;
    if (this.timer <= 0) this.plan(wrapAngle(yaw - this.aimYaw), pitch - this.aimPitch, Math.max(width, 1e-4), rng);

    const n = Math.max(1, Math.ceil(dt / STEP - 1e-6));
    const h = dt / n;
    const kick = bio.signalNoise * normal(rng);
    const w = this.omega;
    for (let i = 0; i < n; i++) {
      this.goalYaw += this.driftYaw * h;
      this.goalPitch += this.driftPitch * h;
      const noise = kick * Math.hypot(this.velYaw, this.velPitch) * w;
      this.velYaw += (w * w * (this.goalYaw - this.aimYaw) - 2 * bio.damping * w * this.velYaw + noise) * h;
      this.velPitch += (w * w * (this.goalPitch - this.aimPitch) - 2 * bio.damping * w * this.velPitch) * h;
      this.aimYaw += this.velYaw * h;
      this.aimPitch += this.velPitch * h;
    }
    const keep = Math.exp(-50 * dt);
    const fresh = bio.tremor * Math.sqrt(1 - keep * keep);
    this.shakeYaw = keep * this.shakeYaw + fresh * normal(rng);
    this.shakePitch = keep * this.shakePitch + fresh * normal(rng);
    this.yaw = this.aimYaw + this.shakeYaw;
    this.pitch = clamp(this.aimPitch + this.shakePitch, -1.4, 1.4);
  }
}

/** A target lost for less than this is not a new sighting. */
const PERSISTENCE = 0.25;

/**
 * Working memory of one opponent. The true position reaches the belief only through an exposure that
 * lasted a reaction time, or through a noisy sound. Out of sight the belief coasts, wanders and fades.
 */
export class Track {
  /** Believed feet position. */
  readonly at: Vec3 = { x: 0, y: 0, z: 0 };
  height = 1.8;
  /** 1 when seen right now, fading to 0. */
  confidence = 0;
  visible = false;
  private velX = 0;
  private velZ = 0;
  private unseen = 99;
  private pending = false;
  private timer = 0;
  private readonly glimpse: Vec3 = { x: 0, y: 0, z: 0 };
  private cuePending = false;
  private cueTimer = 0;
  private quiet = 99;
  private readonly cue: Vec3 = { x: 0, y: 0, z: 0 };

  constructor(
    private readonly bio: Biometrics,
    private readonly motor: Motor,
  ) {}

  /** Nothing is known any more. */
  forget(): void {
    this.confidence = 0;
    this.visible = this.pending = this.cuePending = false;
    this.velX = this.velZ = 0;
    this.unseen = this.quiet = 99;
  }

  /** Seconds since solid information, judged from how faded the memory is. */
  get age(): number {
    return this.visible ? 0 : this.confidence < 0.05 ? Infinity : -this.bio.memoryTau * Math.log(this.confidence);
  }

  private bearing(from: Vec3, to: Vec3): number {
    return Math.atan2(from.x - to.x, from.z - to.z);
  }

  /** A sound or a bullet: a rough direction and a rougher distance, understood a reaction time later. */
  notice(self: Vec3, yaw: number, source: Vec3, rng: Rng, startled: boolean): void {
    if (this.visible || this.cuePending) return;
    const bearing = this.bearing(self, source);
    const behind = Math.abs(wrapAngle(bearing - yaw)) < 1.6 ? 1 : 1.8;
    const angle = bearing + this.bio.hearingSigma * behind * normal(rng);
    const reach = dist(self, source) * Math.max(0.4, 1 + 0.25 * normal(rng));
    this.cue.x = self.x - Math.sin(angle) * reach;
    this.cue.y = source.y;
    this.cue.z = self.z - Math.cos(angle) * reach;
    this.cuePending = true;
    this.cueTimer = this.motor.reaction(rng) + (startled ? this.bio.startle : 0);
  }

  /** `exposed`: inside the view cone with a clear line. `loud`: close enough to hear right now. */
  update(dt: number, self: Vec3, yaw: number, target: Vec3, height: number, exposed: boolean, loud: boolean, rng: Rng): void {
    const { at, glimpse, bio } = this;
    if (exposed) {
      if (!this.visible && !this.pending) {
        this.pending = true;
        if (this.unseen < PERSISTENCE && this.confidence > 0.5) this.timer = 0;
        else {
          this.timer = this.motor.reaction(rng);
          if (this.confidence < 0.1) this.timer += bio.startle;
          else if (Math.abs(wrapAngle(this.bearing(self, target) - this.bearing(self, at))) > 0.8) this.timer += bio.switchCost;
        }
      }
      Object.assign(glimpse, { x: target.x, y: target.y, z: target.z });
      this.height = height;
      this.unseen = 0;
    } else {
      this.unseen += dt;
      this.visible = false;
    }

    if (this.pending && (this.timer -= dt) <= 0) {
      this.pending = false;
      this.visible = exposed;
      Object.assign(at, glimpse);
      this.velX = this.velZ = 0;
      this.confidence = 1;
    }

    if (this.visible) {
      const k = Math.min(1, 8 * dt);
      this.velX += ((target.x - at.x) / dt - this.velX) * k;
      this.velZ += ((target.z - at.z) / dt - this.velZ) * k;
      at.x = target.x;
      at.y = target.y;
      at.z = target.z;
      this.confidence = 1;
    } else if (this.confidence > 0) {
      this.confidence *= Math.exp(-dt / bio.memoryTau);
      const slow = Math.exp(-dt / 0.6);
      this.velX *= slow;
      this.velZ *= slow;
      const wander = 0.5 * bio.drift * Math.sqrt(dt);
      at.x += this.velX * dt + wander * normal(rng);
      at.z += this.velZ * dt + wander * normal(rng);
      if (this.confidence < 0.02) this.confidence = 0;
    }

    this.quiet += dt;
    if (loud && !this.visible && this.quiet >= 0.4) {
      this.quiet = 0;
      this.notice(self, yaw, target, rng, false);
    }
    if (this.cuePending && (this.cueTimer -= dt) <= 0) {
      this.cuePending = false;
      if (!this.visible && this.confidence < 0.9) {
        Object.assign(at, this.cue);
        this.velX = this.velZ = 0;
        this.height = 1.8;
        this.confidence = Math.max(this.confidence, 0.6);
      }
    }
  }
}
