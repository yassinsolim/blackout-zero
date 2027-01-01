import { clamp, dist, TAU, type Rng, type Vec3 } from '../engine/math';
import { makeHit, type CollisionWorld } from '../physics/collision';

export const GUNSHIP_TIME = 15;
export const ROUND_RADIUS = 3;
const ROUND_DAMAGE = 130;
const ALTITUDE = 30;
const ORBIT = 24;
/** Radians per second around the map. */
const ORBIT_SPEED = 0.3;
const FIRE_EVERY = 0.3;
const FLIGHT = 0.4;
/** How fast the spotlight sweeps, in m/s. People can outrun it by breaking line of sight, not on foot. */
const SWEEP = 15;
const SCATTER = 0.9;
/** Seconds before the first round, while it finds its line. */
const ARRIVE = 1;

interface Prey {
  pos: Vec3;
  height: number;
  alive: boolean;
}

export interface Round extends Vec3 {
  at: number;
}

/** Damage of one round `d` metres from where it lands. */
export const roundDamage = (d: number, shielded: boolean): number =>
  d >= ROUND_RADIUS ? 0 : ROUND_DAMAGE * (1 - (0.75 * d) / ROUND_RADIUS) * (shielded ? 0.25 : 1);

/**
 * A gunship circling the map for 15 seconds. It only sees what is under open sky: anyone below a
 * deck or tight against a wall is safe until they step out.
 */
export class Gunship {
  timeLeft = 0;
  fired = 0;
  readonly pos: Vec3 = { x: 0, y: ALTITUDE, z: 0 };
  /** Direction of flight. */
  yaw = 0;
  /** Where the spotlight and the gun point. */
  readonly aim: Vec3 = { x: 0, y: 0, z: 0 };
  private angle = 0;
  private clock = 0;
  private cooldown = 0;
  private readonly rounds: Round[] = [];
  private readonly ray = makeHit();

  constructor(
    private readonly world: CollisionWorld,
    private readonly rng: Rng,
  ) {}

  get active(): boolean {
    return this.timeLeft > 0;
  }

  /** Calling a second one while the first is up extends its stay. */
  call(at: Vec3): void {
    if (!this.active) {
      this.angle = this.rng() * TAU;
      this.cooldown = ARRIVE;
      Object.assign(this.aim, { x: at.x, y: at.y, z: at.z });
      this.fly(0);
    }
    this.timeLeft += GUNSHIP_TIME;
  }

  exposed(p: Prey): boolean {
    return p.alive && this.world.clear(this.pos, { x: p.pos.x, y: p.pos.y + p.height * 0.7, z: p.pos.z });
  }

  /** `onFire` runs as a round leaves the gun, `onLand` when it explodes. */
  update(dt: number, prey: readonly Prey[], onFire: (to: Round) => void, onLand: (at: Round) => void): void {
    this.clock += dt;
    while (this.rounds.length && this.rounds[0].at <= this.clock) onLand(this.rounds.shift()!);
    if (!this.active) return;
    this.timeLeft = Math.max(0, this.timeLeft - dt);
    this.fly(dt);

    let target: Prey | null = null;
    let nearest = Infinity;
    for (const p of prey) {
      const d = dist(p.pos, this.aim);
      if (d < nearest && this.exposed(p)) {
        nearest = d;
        target = p;
      }
    }
    this.cooldown -= dt;
    if (!target) return;
    const step = Math.min(1, (SWEEP * dt) / Math.max(1e-6, nearest));
    this.aim.x += (target.pos.x - this.aim.x) * step;
    this.aim.y += (target.pos.y - this.aim.y) * step;
    this.aim.z += (target.pos.z - this.aim.z) * step;
    if (this.cooldown > 0 || nearest > 1.5) return;
    this.cooldown = FIRE_EVERY;
    this.fire(onFire);
  }

  private fire(onFire: (to: Round) => void): void {
    const a = this.rng() * TAU;
    const r = Math.sqrt(this.rng()) * SCATTER;
    const { pos, aim, ray } = this;
    const dx = aim.x + Math.cos(a) * r - pos.x;
    const dy = aim.y - pos.y;
    const dz = aim.z + Math.sin(a) * r - pos.z;
    const length = Math.hypot(dx, dy, dz);
    const dir = { x: dx / length, y: dy / length, z: dz / length };
    this.world.raycast(pos, dir, length, ray);
    const t = Math.min(ray.t, length);
    const round = { x: pos.x + dir.x * t, y: Math.max(0, pos.y + dir.y * t), z: pos.z + dir.z * t, at: this.clock + FLIGHT };
    this.fired++;
    this.rounds.push(round);
    onFire(round);
  }

  private fly(dt: number): void {
    this.angle += ORBIT_SPEED * dt;
    this.pos.x = Math.cos(this.angle) * ORBIT;
    this.pos.z = Math.sin(this.angle) * ORBIT;
    this.yaw = -this.angle - Math.PI;
  }

  /** 0..1: fades the spotlight in and out. */
  get beam(): number {
    return clamp(this.timeLeft, 0, 1);
  }
}
