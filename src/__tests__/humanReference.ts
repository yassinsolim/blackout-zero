import { wrapAngle, type Rng } from '../engine/math';
import { normal, type Motor } from '../ai/human';

/**
 * Stand-in for recorded people, after humanlike-bot-forge's synthetic reference. Deliberately not the
 * bots' own model: reactions are ex-Gaussian (theirs are log-normal) and the hand moves in summed
 * minimum-jerk strokes (theirs is a spring-damper). Every instance is a different person.
 */
export class HumanReference implements Motor {
  yaw = 0;
  pitch = 0;
  private readonly person: {
    mean: number; sd: number; tail: number; a: number; b: number; gain: number; spread: number; slip: number; lead: number; tremor: number;
  };
  private base: [number, number] = [0, 0];
  private strokes: { age: number; time: number; yaw: number; pitch: number }[] = [];
  private timer = 0;
  private last: number | null = null;
  private speed = 0;
  private phase: number;
  private shake = 0;

  constructor(rng: Rng) {
    const u = (lo: number, hi: number): number => lo + (hi - lo) * rng();
    this.person = {
      mean: 0.205 + 0.015 * normal(rng), sd: u(0.02, 0.035), tail: u(0.045, 0.085), a: u(0.07, 0.11), b: u(0.07, 0.1),
      gain: 0.99 + 0.015 * normal(rng), spread: u(0.06, 0.11), slip: u(0.02, 0.06), lead: u(0.6, 1.1), tremor: u(0.0008, 0.0016),
    };
    this.phase = u(0, 6.28);
  }

  reaction(rng: Rng): number {
    const p = this.person;
    for (;;) {
      const t = p.mean + p.sd * normal(rng) - p.tail * Math.log(1 - rng());
      if (t >= 0.14) return t;
    }
  }

  reset(yaw: number, pitch: number): void {
    this.base = [yaw, pitch];
    this.strokes = [];
    this.yaw = yaw;
    this.pitch = pitch;
    this.last = null;
    this.speed = this.timer = 0;
  }

  nudge(yaw: number, pitch: number): void {
    this.base[0] += yaw;
    this.base[1] += pitch;
  }

  update(dt: number, yaw: number, pitch: number, width: number, rng: Rng): void {
    const p = this.person;
    if (this.last !== null) {
      const moved = wrapAngle(yaw - this.last);
      if (Math.abs(moved) > 0.35) {
        this.speed = 0;
        this.timer = Math.min(this.timer, 0.02);
      } else this.speed += (moved / dt - this.speed) * Math.min(1, 10 * dt);
    }
    this.last = yaw;
    this.timer -= dt;
    if (this.timer <= 0) {
      let py = this.base[0];
      let pp = this.base[1];
      for (const s of this.strokes) {
        py += s.yaw;
        pp += s.pitch;
      }
      const ey = wrapAngle(yaw - py) + this.speed * 0.1 * p.lead;
      const ep = pitch - pp;
      const size = Math.hypot(ey, ep);
      if (size > 0.35 * width) {
        const time = Math.min(1.1, Math.max(0.12, p.a + p.b * Math.log2(size / width + 1)));
        let gain = p.gain + p.spread * normal(rng);
        if (rng() < p.slip) gain += rng() < 0.5 ? -0.25 : 0.25;
        this.strokes.push({ age: 0, time, yaw: ey * gain, pitch: ep * gain });
        this.timer = time * (0.55 + 0.25 * rng()) + 0.03 + 0.07 * rng();
      } else this.timer = 0.06 + 0.1 * rng();
    }
    let ay = 0;
    let ap = 0;
    this.strokes = this.strokes.filter((s) => {
      s.age += dt;
      const u = Math.min(1, s.age / s.time);
      if (u >= 1) {
        this.base[0] += s.yaw;
        this.base[1] += s.pitch;
        return false;
      }
      const k = u * u * u * (10 - 15 * u + 6 * u * u);
      ay += s.yaw * k;
      ap += s.pitch * k;
      return true;
    });
    this.phase += dt * 6.28 * 9;
    this.shake += (normal(rng) - this.shake) * 0.4;
    const tremor = p.tremor * (0.7 * Math.sin(this.phase) + 0.9 * this.shake);
    this.yaw = this.base[0] + ay + tremor;
    this.pitch = this.base[1] + ap + tremor * 0.5;
  }
}
