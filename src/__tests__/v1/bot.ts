import {
  approach, clamp, damp, dirFromAngles, dist, dist2D, wrapAngle, yawTo, type Rng, type Vec3,
} from '../../engine/math';
import type { CollisionWorld, Target } from '../../physics/collision';
import { eyeHeight, makeBody, stepBody, type MoverBody } from '../../physics/movement';
import { spreadAngle, spreadDirection } from '../../weapons/ballistics';
import type { WeaponId } from '../../weapons/defs';
import { Weapon } from '../../weapons/weapon';
import type { NavGraph } from '../../ai/navgraph';
import { chooseAction, DIFFICULTY, scoreCover, type BotAction, type Difficulty } from './utility';

/** Anyone in an arena match, human or bot. */
export interface Combatant extends Target {
  name: string;
  body: MoverBody;
  pitch: number;
  health: number;
}

/** What a bot may see and do. The arena implements it; tests can fake it. */
export interface BotEnv {
  readonly world: CollisionWorld;
  readonly nav: NavGraph;
  readonly rng: Rng;
  enemiesOf(bot: Bot): readonly Combatant[];
  /** One pellet leaves the barrel. */
  shoot(bot: Bot, from: Vec3, dir: Vec3, first: boolean): void;
}

const MAX_HEALTH = 100;

/** The bot that shipped in v1, kept as the baseline that v2 has to beat. */
export class Bot implements Combatant {
  alive = true;
  readonly radius = 0.3;
  readonly body: MoverBody;
  pitch = 0;
  health = MAX_HEALTH;
  action: BotAction = 'patrol';
  weapon: Weapon;
  respawn = 0;
  private target: Combatant | null = null;
  private visible = false;
  private seenFor = 0;
  private sinceSeen = Infinity;
  private readonly lastKnown: Vec3 = { x: 0, y: 0, z: 0 };
  private sinceHurt = 99;
  private think = 0;
  private path: Vec3[] = [];
  private pathIndex = 0;
  private strafe = 1;
  private strafeTimer = 0;
  private duck = 0;
  private burst = 0;
  private pause = 0;
  private errYaw = 0;
  private errPitch = 0;
  private errYawTo = 0;
  private errPitchTo = 0;
  private errTimer = 0;
  private stuck = 0;
  private readonly lastPos: Vec3 = { x: 0, y: 0, z: 0 };
  private jump = false;

  constructor(
    readonly id: number,
    readonly name: string,
    readonly team: number,
    readonly difficulty: Difficulty,
    readonly loadout: WeaponId,
  ) {
    this.body = makeBody({ x: 0, y: 0, z: 0 });
    this.weapon = new Weapon(loadout);
  }

  get pos(): Vec3 {
    return this.body.pos;
  }
  get height(): number {
    return this.body.height;
  }

  spawn(at: Vec3, yaw: number): void {
    const b = this.body;
    Object.assign(b.pos, { x: at.x, y: at.y, z: at.z });
    Object.assign(b.vel, { x: 0, y: 0, z: 0 });
    b.yaw = yaw;
    b.crouch = b.slide = 0;
    this.pitch = 0;
    this.health = MAX_HEALTH;
    this.alive = true;
    this.weapon = new Weapon(this.loadout);
    this.target = null;
    this.visible = false;
    this.sinceSeen = Infinity;
    this.sinceHurt = 99;
    this.action = 'patrol';
    this.path = [];
    this.stuck = 0;
  }

  /** Being shot reveals the shooter. */
  hurt(amount: number, by: Combatant | null): void {
    this.health -= amount;
    this.sinceHurt = 0;
    if (by && !this.visible) {
      this.target = by;
      Object.assign(this.lastKnown, by.pos);
      this.sinceSeen = Math.min(this.sinceSeen, 0.5);
      this.think = Math.min(this.think, 0.08);
    }
  }

  update(dt: number, env: BotEnv): void {
    this.sinceSeen += dt;
    this.sinceHurt += dt;
    if (this.sinceHurt > 5) this.health = Math.min(MAX_HEALTH, this.health + 30 * dt);
    this.seenFor = this.visible ? this.seenFor + dt : 0;
    this.think -= dt;
    if (this.think <= 0) {
      this.think = 0.15 + env.rng() * 0.08;
      this.perceive(env);
      this.decide(env);
    }
    this.aim(dt, env);
    this.move(dt, env);
    this.weapon.update(dt);
    this.attack(dt, env);
  }

  private eye(): Vec3 {
    const p = this.body.pos;
    return { x: p.x, y: p.y + eyeHeight(this.body), z: p.z };
  }

  private perceive(env: BotEnv): void {
    const eye = this.eye();
    const tuning = DIFFICULTY[this.difficulty];
    const look = dirFromAngles(this.body.yaw, 0, { x: 0, y: 0, z: 0 });
    let best: Combatant | null = null;
    let bestScore = Infinity;
    for (const e of env.enemiesOf(this)) {
      if (!e.alive) continue;
      const d = dist(eye, e.pos);
      if (d > 60) continue;
      const facing = ((e.pos.x - eye.x) * look.x + (e.pos.z - eye.z) * look.z) / Math.max(0.1, dist2D(eye, e.pos));
      const alerted = e === this.target && this.sinceSeen < 1.5;
      if (facing < tuning.viewCos && d > 4 && !alerted) continue;
      const score = e === this.target ? d * 0.7 : d;
      if (score >= bestScore) continue;
      const chest = { x: e.pos.x, y: e.pos.y + e.height * 0.65, z: e.pos.z };
      const head = { x: e.pos.x, y: e.pos.y + e.height - 0.15, z: e.pos.z };
      if (env.world.clear(eye, chest) || env.world.clear(eye, head)) {
        best = e;
        bestScore = score;
      }
    }
    if (best) {
      if (best !== this.target) this.seenFor = 0;
      this.target = best;
      this.visible = true;
      this.sinceSeen = 0;
      Object.assign(this.lastKnown, best.pos);
    } else {
      this.visible = false;
      if (this.target && !this.target.alive) {
        this.target = null;
        this.sinceSeen = Infinity;
      }
    }
  }

  private decide(env: BotEnv): void {
    const w = this.weapon;
    const next = chooseAction(
      {
        health: clamp(this.health / MAX_HEALTH, 0, 1),
        ammo: w.mag / w.def.mag,
        enemyVisible: this.visible,
        sinceSeen: this.sinceSeen,
        underFire: clamp(1 - this.sinceHurt / 1.5, 0, 1),
        aggression: DIFFICULTY[this.difficulty].aggression,
      },
      this.action,
    );
    const changed = next !== this.action;
    this.action = next;
    const arrived = this.pathIndex >= this.path.length;
    if (next === 'reload' || (next === 'cover' && w.mag < w.def.mag * 0.5 && !this.visible)) w.startReload();
    if (w.totalAmmo === 0) w.refill();

    switch (next) {
      case 'cover':
      case 'reload':
        if (changed && (this.visible || this.sinceSeen < 4)) this.goToCover(env);
        break;
      case 'hunt':
        if (changed || arrived) {
          if (!changed && dist2D(this.pos, this.lastKnown) < 2.5) this.sinceSeen = Infinity; // nobody here any more
          else this.goTo(env, this.lastKnown);
        }
        break;
      case 'patrol':
        if (changed || arrived) this.goTo(env, this.patrolGoal(env));
        break;
      case 'engage':
        break;
    }
  }

  private patrolGoal(env: BotEnv): Vec3 {
    const { nav, rng } = env;
    const enemies = env.enemiesOf(this).filter((e) => e.alive);
    // Half the time drift towards the fight, otherwise sweep the map.
    if (enemies.length && rng() < 0.5) {
      const e = enemies[Math.floor(rng() * enemies.length)];
      return { x: e.pos.x + (rng() - 0.5) * 14, y: 0, z: e.pos.z + (rng() - 0.5) * 14 };
    }
    for (let i = 0; i < 20; i++) {
      const id = Math.floor(rng() * nav.nodes.length);
      if (nav.isReachable(id) && dist2D(nav.nodes[id], this.pos) > 10) return nav.nodes[id];
    }
    return this.pos;
  }

  private goToCover(env: BotEnv): void {
    const { nav, rng, world } = env;
    const t = this.lastKnown;
    const threat = { x: t.x, y: t.y + 1.6, z: t.z };
    let best: Vec3 | null = null;
    let bestScore = 0;
    for (let i = 0; i < 40; i++) {
      const id = Math.floor(rng() * nav.nodes.length);
      const n = nav.nodes[id];
      if (!nav.isReachable(id) || dist2D(n, this.pos) > 14) continue;
      const s = scoreCover(n, this.pos, t, !world.clear(threat, { x: n.x, y: n.y + 1, z: n.z }));
      if (s > bestScore) {
        bestScore = s;
        best = n;
      }
    }
    if (best) this.goTo(env, best);
  }

  private goTo(env: BotEnv, goal: Vec3): void {
    this.path = env.nav.findPath(this.pos, goal);
    this.pathIndex = this.path.length > 1 ? 1 : 0;
    this.stuck = 0;
  }

  private aim(dt: number, env: BotEnv): void {
    const tuning = DIFFICULTY[this.difficulty];
    const b = this.body;
    this.errTimer -= dt;
    if (this.errTimer <= 0) {
      this.errTimer = 0.25 + env.rng() * 0.3;
      // Settles onto a target that stays in view.
      const settle = clamp(1.5 - this.seenFor * 0.5, 0.65, 1.5);
      const moving = this.target ? 1 + Math.hypot(this.target.body.vel.x, this.target.body.vel.z) * 0.09 : 1;
      const k = tuning.aimError * settle * moving;
      this.errYawTo = (env.rng() - 0.5) * 2 * k;
      this.errPitchTo = (env.rng() - 0.5) * 1.5 * k;
    }
    this.errYaw = damp(this.errYaw, this.errYawTo, 7, dt);
    this.errPitch = damp(this.errPitch, this.errPitchTo, 7, dt);

    let yaw = b.yaw;
    let pitch = 0;
    let speed = tuning.turnSpeed;
    if (this.target && (this.visible || this.sinceSeen < 1)) {
      const at = this.visible ? this.target.pos : this.lastKnown;
      const eye = this.eye();
      yaw = yawTo(eye, at) + this.errYaw;
      pitch = Math.atan2(at.y + this.target.height * 0.7 - eye.y, Math.max(0.5, dist2D(eye, at))) + this.errPitch;
    } else {
      const next = this.path[this.pathIndex];
      if (next && dist2D(next, this.pos) > 0.3) yaw = yawTo(this.pos, next);
      speed = Math.min(speed, 5);
    }
    b.yaw += approach(0, wrapAngle(yaw - b.yaw), speed * dt);
    this.pitch = approach(this.pitch, pitch, speed * dt);
  }

  private move(dt: number, env: BotEnv): void {
    const b = this.body;
    let wx = 0;
    let wz = 0;
    let crouch = false;
    let sprint = false;
    const next = this.path[this.pathIndex];
    const following = next !== undefined && this.action !== 'engage';
    if (following) {
      const d = dist2D(next, b.pos);
      if (d < 0.45) this.pathIndex++;
      else {
        wx = (next.x - b.pos.x) / d;
        wz = (next.z - b.pos.z) / d;
      }
      sprint = !this.visible;
      this.stuck += dt;
      if (this.stuck > 0.7) {
        if (dist2D(this.lastPos, b.pos) < 0.35) {
          this.jump = true;
          this.path = [];
        }
        this.stuck = 0;
        Object.assign(this.lastPos, b.pos);
      }
    } else if (this.action === 'engage' && this.target) {
      const d = Math.max(0.1, dist2D(this.target.pos, b.pos));
      const fx = (this.target.pos.x - b.pos.x) / d;
      const fz = (this.target.pos.z - b.pos.z) / d;
      this.strafeTimer -= dt;
      this.duck -= dt;
      if (this.strafeTimer <= 0) {
        this.strafeTimer = 0.45 + env.rng() * 0.9;
        this.strafe = env.rng() < 0.5 ? -1 : 1;
        if (env.rng() < 0.22) this.duck = 0.9;
      }
      const ideal = this.weapon.id === 'm870' ? 5 : this.weapon.id === 'vx7' ? 9 : this.weapon.id === 'ax50' ? 24 : 15;
      const close = clamp((d - ideal) / 6, -0.7, 0.8);
      wx = -fz * this.strafe + fx * close;
      wz = fx * this.strafe + fz * close;
      crouch = this.duck > 0;
      // Never back off a ledge or strafe into the open from the catwalk.
      if (b.pos.y > 1 && Number.isNaN(env.world.floorAt(b.pos.x + wx * 0.8, b.pos.z + wz * 0.8, b.pos.y, 0.2, 1.7))) wx = wz = 0;
    } else {
      crouch = this.action === 'cover' || this.action === 'reload';
    }
    const sin = Math.sin(b.yaw);
    const cos = Math.cos(b.yaw);
    stepBody(
      b,
      { x: wx * cos - wz * sin, z: -wx * sin - wz * cos, jump: this.jump, crouch, sprint },
      env.world, dt, 0, 0.92,
    );
    this.jump = false;
  }

  private attack(dt: number, env: BotEnv): void {
    const w = this.weapon;
    const tuning = DIFFICULTY[this.difficulty];
    this.pause -= dt;
    if (w.def.mode !== 'auto') w.trigger(false); // taps the trigger between shots
    const t = this.target;
    if (!t || !t.alive || !this.visible || this.seenFor < tuning.reaction || this.pause > 0) return;
    const eye = this.eye();
    const wanted = yawTo(eye, t.pos) + this.errYaw;
    if (Math.abs(wrapAngle(wanted - this.body.yaw)) > 0.07) return;
    if (this.burst <= 0) {
      const [a, b] = tuning.burst;
      this.burst = w.def.mode === 'auto' ? a + Math.floor(env.rng() * (b - a + 1)) : 1 + Math.floor(env.rng() * 2);
    }
    if (w.trigger(true) !== 'fired') return;
    const b = this.body;
    const angle = spreadAngle(w.def, {
      ads: 0.75, speed: Math.hypot(b.vel.x, b.vel.z), airborne: !b.grounded, crouch: b.crouch, heat: w.heat,
    });
    const dir = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < w.def.pellets; i++) env.shoot(this, eye, spreadDirection(b.yaw, this.pitch, angle, env.rng, dir), i === 0);
    if (--this.burst <= 0) {
      const [p, q] = tuning.burstPause;
      this.pause = p + env.rng() * (q - p);
    }
  }
}
