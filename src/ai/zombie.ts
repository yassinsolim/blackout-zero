import { approach, damp, dist2D, wrapAngle, yawTo, type Rng, type Vec3 } from '../engine/math';
import type { CharacterBody, CollisionWorld, Target } from '../physics/collision';
import { GRAVITY } from '../physics/movement';
import { KINDS, zombieHealth, zombieSpeed, type ZombieKind } from '../modes/waves';
import type { NavGraph } from './navgraph';

export const BOARDS = 5;

/** A window the horde comes through. */
export interface Barrier {
  x: number;
  z: number;
  nx: number;
  nz: number;
  boards: number;
  /** Zombie now climbing through, so they queue. */
  climber: Zombie | null;
}

export interface ZombieEnv {
  readonly world: CollisionWorld;
  readonly nav: NavGraph;
  readonly field: Float32Array;
  readonly rng: Rng;
  readonly prey: { pos: Vec3; alive: boolean };
  strike(z: Zombie): void;
  tear(b: Barrier): void;
}

export type ZombieState = 'approach' | 'tear' | 'climb' | 'chase' | 'dead';

const CLIMB_TIME = 1.15;
const SILL = 0.95;

export class Zombie implements Target {
  readonly team = 1;
  alive = true;
  health: number;
  readonly maxHealth: number;
  readonly height: number;
  readonly radius: number;
  readonly speed: number;
  readonly body: CharacterBody;
  yaw: number;
  state: ZombieState = 'approach';
  /** Seconds dead, for clean-up. */
  deadFor = 0;
  /** 0 idle, otherwise progress through a swing. */
  attack = 0;
  private timer = 0;
  private cooldown = 0;
  private struck = false;
  private route = 0;
  private direct = false;
  private readonly goal: Vec3 = { x: 0, y: 0, z: 0 };

  constructor(
    readonly id: number,
    readonly kind: ZombieKind,
    round: number,
    readonly barrier: Barrier,
    at: Vec3,
    rng: Rng,
  ) {
    const k = KINDS[kind];
    this.health = this.maxHealth = zombieHealth(round, kind);
    this.height = 1.76 * k.scale;
    this.radius = 0.3 * k.scale;
    this.speed = zombieSpeed(round, kind) * (0.88 + rng() * 0.24);
    this.body = {
      pos: { ...at }, vel: { x: 0, y: 0, z: 0 }, half: 0.28, height: 1.7, grounded: true,
    };
    this.yaw = yawTo(at, barrier as unknown as Vec3);
  }

  get pos(): Vec3 {
    return this.body.pos;
  }

  get inside(): boolean {
    return this.state === 'chase';
  }

  /** Returns true on the killing blow. */
  hurt(amount: number): boolean {
    if (!this.alive) return false;
    this.health -= amount;
    if (this.health > 0) return false;
    this.alive = false;
    this.state = 'dead';
    this.attack = 0;
    if (this.barrier.climber === this) this.barrier.climber = null;
    return true;
  }

  update(dt: number, env: ZombieEnv): void {
    if (!this.alive) {
      this.deadFor += dt;
      // Anyone killed while climbing drops to the floor.
      this.body.pos.y = Math.max(0, this.body.pos.y - dt * 3);
      return;
    }
    this.cooldown -= dt;
    this.swing(dt, env);
    const b = this.barrier;
    const p = this.body.pos;
    switch (this.state) {
      case 'approach': {
        this.goal.x = b.x + b.nx * 0.95;
        this.goal.z = b.z + b.nz * 0.95;
        if (this.walk(dt, 1)) {
          this.state = 'tear';
          this.timer = 0.7;
        }
        break;
      }
      case 'tear': {
        this.turn(Math.atan2(b.nx, b.nz), dt);
        this.body.vel.x = this.body.vel.z = 0;
        if (b.boards > 0) {
          this.timer -= dt;
          if (this.timer <= 0) {
            this.timer = this.kind === 'walker' ? 1.1 : this.kind === 'sprinter' ? 0.75 : 0.45;
            this.attack ||= 0.01;
            this.struck = true; // this swing is for the boards
            env.tear(b);
          }
        } else if (!b.climber) {
          b.climber = this;
          this.state = 'climb';
          this.timer = 0;
        }
        break;
      }
      case 'climb': {
        if (b.boards > 0) b.boards = 0;
        this.timer += dt;
        const t = Math.min(1, this.timer / CLIMB_TIME);
        const along = 0.95 - t * 1.95;
        p.x = b.x + b.nx * along;
        p.z = b.z + b.nz * along;
        p.y = Math.sin(t * Math.PI) ** 0.6 * (SILL + 0.05);
        if (t >= 1) {
          p.y = 0;
          b.climber = null;
          this.state = 'chase';
        }
        break;
      }
      case 'chase':
        this.chase(dt, env);
        break;
      case 'dead':
        break;
    }
  }

  private chase(dt: number, env: ZombieEnv): void {
    const p = this.body.pos;
    const prey = env.prey.pos;
    this.route -= dt;
    if (this.route <= 0) {
      this.route = 0.18 + env.rng() * 0.1;
      this.direct = dist2D(p, prey) < 7 && Math.abs(p.y - prey.y) < 1.3 && env.nav.walkable(p, { x: prey.x, y: p.y, z: prey.z });
      const here = env.nav.nearest(p);
      if (!this.direct && here >= 0) {
        // Two nodes ahead smooths the grid out of the route.
        const a = env.nav.downhill(here, env.field);
        const c = env.nav.downhill(a, env.field);
        const n = env.nav.nodes[env.nav.walkable(p, env.nav.nodes[c]) ? c : a];
        this.goal.x = n.x;
        this.goal.z = n.z;
      }
    }
    if (this.direct) {
      this.goal.x = prey.x;
      this.goal.z = prey.z;
    }
    const near = dist2D(p, prey) < 0.75 + this.radius && Math.abs(p.y - prey.y) < 1.4;
    this.walk(dt, near ? 0 : this.attack > 0 ? 0.45 : 1);
    this.body.vel.y -= GRAVITY * dt;
    env.world.move(this.body, dt);
  }

  /** Steers to `goal`. Outside there is nothing to hit, so it moves freely. Returns true on arrival. */
  private walk(dt: number, k: number): boolean {
    const p = this.body.pos;
    const v = this.body.vel;
    const d = dist2D(p, this.goal);
    const s = this.speed * k;
    const ux = d > 0.05 ? (this.goal.x - p.x) / d : 0;
    const uz = d > 0.05 ? (this.goal.z - p.z) / d : 0;
    v.x = damp(v.x, ux * s, 8, dt);
    v.z = damp(v.z, uz * s, 8, dt);
    if (d > 0.05) this.turn(Math.atan2(-ux, -uz), dt);
    if (this.state === 'approach') {
      p.x += v.x * dt;
      p.z += v.z * dt;
    }
    return d < 0.3;
  }

  private turn(yaw: number, dt: number): void {
    this.yaw += approach(0, wrapAngle(yaw - this.yaw), 6 * dt);
  }

  private swing(dt: number, env: ZombieEnv): void {
    const reach = 1.25 + this.radius;
    const prey = env.prey;
    const inReach = prey.alive && dist2D(this.pos, prey.pos) < reach && Math.abs(this.pos.y - prey.pos.y) < 1.7;
    if (this.attack > 0) {
      this.attack += dt / 0.62;
      if (!this.struck && this.attack > 0.5) {
        this.struck = true;
        if (inReach) env.strike(this);
      }
      if (this.attack >= 1) this.attack = 0;
    } else if (inReach && this.cooldown <= 0 && this.state !== 'climb') {
      this.attack = 0.01;
      this.struck = false;
      this.cooldown = KINDS[this.kind].attackTime;
    }
  }
}

/** Pushes overlapping zombies apart so the horde spreads out instead of stacking. */
export function separate(list: readonly Zombie[], dt: number, world: CollisionWorld): void {
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!a.alive || a.state === 'climb') continue;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j];
      if (!b.alive || b.state === 'climb' || b.state !== a.state) continue;
      const dx = b.pos.x - a.pos.x;
      const dz = b.pos.z - a.pos.z;
      const min = a.radius + b.radius + 0.12;
      const d2 = dx * dx + dz * dz;
      if (d2 >= min * min) continue;
      const d = Math.sqrt(d2) || 0.01;
      const push = Math.min(1.5 * dt, (min - d) / 2) / d;
      shove(a, -dx * push, -dz * push, world);
      shove(b, dx * push, dz * push, world);
    }
  }
}

function shove(z: Zombie, x: number, z_: number, world: CollisionWorld): void {
  const p = z.body.pos;
  if (z.state === 'chase' && world.overlaps(p.x + x, p.y + 0.02, p.z + z_, z.body.half, z.body.height)) return;
  p.x += x;
  p.z += z_;
}
