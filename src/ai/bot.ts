import { clamp, dist, dist2D, wrapAngle, yawTo, type Rng, type Vec3 } from '../engine/math';
import type { CollisionWorld, Target } from '../physics/collision';
import { eyeHeight, makeBody, SPEED, stepBody, type MoverBody } from '../physics/movement';
import { spreadAngle, spreadDirection } from '../weapons/ballistics';
import type { WeaponId } from '../weapons/defs';
import { Weapon } from '../weapons/weapon';
import { biometricsFor, normal, PERSONALITIES, SpringHand, Track, type Biometrics, type Motor, type Personality } from './human';
import type { NavGraph } from './navgraph';
import { chooseAction, DIFFICULTY, scoreCover, type BotAction, type Difficulty } from './utility';

/** Anyone in an arena match, human or bot. */
export interface Combatant extends Target {
  name: string;
  body: MoverBody;
  pitch: number;
  health: number;
  /** Seconds since the last shot. */
  sinceShot: number;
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
const SIGHT = 60;
/** Seconds between line-of-sight checks on an enemy who is not in view. */
const LOOK_EVERY = 0.05;
/** Aim follows a memory only while it is this fresh. */
const STARE = 2.5;
/** Angular size of a spot looked at while nothing is known. Small, so the view turns without haste. */
const IDLE_WIDTH = 0.03;
/** Where bots aim, as a share of body height. */
const CHEST = 0.66;
const RANGE: Record<WeaponId, number> = { m416: 15, vx7: 9, m870: 5, ax50: 24, usp45: 12 };

/** How far away a combatant can be heard right now, in metres. Crouching and slow steps are silent. */
export function loudness(c: Combatant): number {
  if (c.sinceShot < 0.15) return 40;
  const speed = Math.hypot(c.body.vel.x, c.body.vel.z);
  if (!c.body.grounded || c.body.crouch > 0.5 || speed < SPEED.ads) return 0;
  return speed > SPEED.walk + 0.3 ? 22 : 13;
}

/**
 * A soldier with human limits. Enemies reach it only through its `Track` memories; the true state of
 * an enemy is never used to aim, move or decide.
 */
export class Bot implements Combatant {
  alive = true;
  readonly radius = 0.3;
  readonly body: MoverBody;
  health = MAX_HEALTH;
  sinceShot = 99;
  action: BotAction = 'patrol';
  weapon: Weapon;
  respawn = 0;
  private readonly bio: Biometrics;
  private readonly motor: Motor;
  private readonly tracks = new Map<Combatant, Track>();
  private readonly looks = new Map<Combatant, number>();
  private focus: Track | null = null;
  private sinceHurt = 99;
  private think = 0;
  private path: Vec3[] = [];
  private pathIndex = 0;
  /** Seconds left watching from the end of a patrol leg. */
  private rest = 0;
  private strafe = 1;
  private strafeTimer = 0;
  private duck = 0;
  private burst = 0;
  private pause = 0;
  private heading = 0;
  private glance = 0;
  private glanceTimer = 0;
  private stuck = 0;
  private readonly lastPos: Vec3 = { x: 0, y: 0, z: 0 };
  private jump = false;

  constructor(
    readonly id: number,
    readonly name: string,
    readonly team: number,
    readonly difficulty: Difficulty,
    readonly loadout: WeaponId,
    readonly personality: Personality = 'entry',
    motor?: Motor,
  ) {
    this.body = makeBody({ x: 0, y: 0, z: 0 });
    this.weapon = new Weapon(loadout);
    this.bio = biometricsFor(personality, difficulty);
    this.motor = motor ?? new SpringHand(this.bio);
  }

  get pos(): Vec3 {
    return this.body.pos;
  }
  get height(): number {
    return this.body.height;
  }
  get pitch(): number {
    return this.motor.pitch;
  }
  /** Where the bot believes its current opponent is, or null. */
  get belief(): { at: Vec3; visible: boolean; confidence: number } | null {
    return this.focus;
  }

  spawn(at: Vec3, yaw: number): void {
    const b = this.body;
    Object.assign(b.pos, { x: at.x, y: at.y, z: at.z });
    Object.assign(b.vel, { x: 0, y: 0, z: 0 });
    b.yaw = yaw;
    b.crouch = b.slide = 0;
    this.motor.reset(yaw, 0);
    this.heading = yaw;
    this.health = MAX_HEALTH;
    this.alive = true;
    this.weapon = new Weapon(this.loadout);
    for (const t of this.tracks.values()) t.forget();
    this.focus = null;
    this.sinceHurt = this.sinceShot = 99;
    this.action = 'patrol';
    this.path = [];
    this.pathIndex = 0;
    this.rest = this.burst = this.pause = this.stuck = this.think = 0;
  }

  /** Being shot tells roughly where from, a startled reaction time later. */
  hurt(amount: number, by: Combatant | null, rng: Rng): void {
    this.health -= amount;
    this.sinceHurt = 0;
    if (by) this.trackOf(by).notice(this.pos, this.body.yaw, by.pos, rng, true);
  }

  update(dt: number, env: BotEnv): void {
    this.sinceHurt += dt;
    this.sinceShot += dt;
    if (this.sinceHurt > 5) this.health = Math.min(MAX_HEALTH, this.health + 30 * dt);
    const before = this.focus;
    const saw = before?.visible ?? false;
    this.perceive(dt, env);
    this.think -= dt;
    // A new sight interrupts a plan; anything else waits for the next decision.
    if (this.think <= 0 || this.focus !== before || (this.focus?.visible ?? false) !== saw) {
      this.think = this.bio.decisionInterval * Math.exp(this.bio.decisionSigma * normal(env.rng));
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

  private trackOf(e: Combatant): Track {
    let t = this.tracks.get(e);
    if (!t) this.tracks.set(e, (t = new Track(this.bio, this.motor)));
    return t;
  }

  private sees(e: Combatant, eye: Vec3, env: BotEnv): boolean {
    const d = dist(eye, e.pos);
    if (d > SIGHT || Math.abs(wrapAngle(yawTo(eye, e.pos) - this.body.yaw)) > this.bio.fov / 2) return false;
    return (
      env.world.clear(eye, { x: e.pos.x, y: e.pos.y + e.height * 0.65, z: e.pos.z }) ||
      env.world.clear(eye, { x: e.pos.x, y: e.pos.y + e.height - 0.15, z: e.pos.z })
    );
  }

  /** The only place that reads the true state of enemies. */
  private perceive(dt: number, env: BotEnv): void {
    const eye = this.eye();
    let best: Track | null = null;
    let bestScore = 0;
    for (const e of env.enemiesOf(this)) {
      const t = this.trackOf(e);
      if (!e.alive) {
        t.forget(); // the kill feed tells everyone
        continue;
      }
      let exposed: boolean;
      const wait = (this.looks.get(e) ?? 0) - dt;
      if (t.visible || wait <= 0) {
        exposed = this.sees(e, eye, env);
        this.looks.set(e, exposed ? 0 : LOOK_EVERY);
      } else {
        exposed = false;
        this.looks.set(e, wait);
      }
      const radius = loudness(e);
      t.update(dt, this.pos, this.body.yaw, e.pos, e.height, exposed, radius > 0 && dist(e.pos, this.pos) < radius, env.rng);
      if (t.confidence <= 0.05) continue;
      // In view beats remembered, then near beats far; the current opponent is sticky.
      const score = (t.visible ? 2 : t.confidence) + 1 / (1 + dist2D(t.at, this.pos) * (t === this.focus ? 0.06 : 0.1));
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    this.focus = best;
  }

  private decide(env: BotEnv): void {
    const { rng } = env;
    const w = this.weapon;
    const { focus } = this;
    const { traits } = PERSONALITIES[this.personality];
    const visible = focus?.visible ?? false;
    const sinceSeen = focus?.age ?? Infinity;
    const next = chooseAction(
      {
        health: clamp(this.health / MAX_HEALTH, 0, 1),
        ammo: w.mag / w.def.mag,
        enemyVisible: visible,
        sinceSeen,
        underFire: clamp(1 - this.sinceHurt / 1.5, 0, 1),
        aggression: clamp(DIFFICULTY[this.difficulty].aggression + 0.25 * traits.aggression, 0, 1),
        patience: traits.patience,
        flanking: traits.flanking,
      },
      this.action,
      () => 0.04 * normal(rng),
    );
    const changed = next !== this.action;
    this.action = next;
    const arrived = this.pathIndex >= this.path.length;
    if (next === 'reload' || (next === 'cover' && w.mag < w.def.mag * 0.5 && !visible)) w.startReload();
    if (w.totalAmmo === 0) w.refill();

    switch (next) {
      case 'cover':
      case 'reload':
        if (changed && focus && sinceSeen < 4) this.goToCover(env, focus.at);
        break;
      case 'hunt':
      case 'flank':
        if (!changed && !arrived) break;
        if (!changed && dist2D(this.pos, focus!.at) < 2.5) focus!.forget(); // nobody here any more
        else if (next === 'hunt') this.goTo(env, focus!.at);
        else this.goAround(env, focus!.at);
        break;
      case 'hold':
        this.path = [];
        this.pathIndex = 0;
        break;
      case 'patrol':
        if (changed) this.rest = 0;
        if ((changed || arrived) && this.rest <= 0) this.goTo(env, this.patrolGoal(env, traits.aggression, traits.flanking));
        break;
      case 'engage':
        break;
    }
  }

  /** Entry fraggers look for the middle, flankers for the edge, anchors stay near. */
  private patrolGoal(env: BotEnv, aggression: number, flanking: number): Vec3 {
    const { nav, rng } = env;
    let best = this.pos;
    let bestScore = -Infinity;
    for (let i = 0; i < 14; i++) {
      const id = Math.floor(rng() * nav.nodes.length);
      const n = nav.nodes[id];
      const d = dist2D(n, this.pos);
      if (!nav.isReachable(id) || d < 6) continue;
      const centre = 1 - clamp(Math.hypot(n.x, n.z) / 20, 0, 1);
      const score = rng() * 1.2 + centre * (0.4 + aggression - flanking) - (aggression < 0 ? d / 25 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = n;
      }
    }
    return best;
  }

  private goToCover(env: BotEnv, t: Vec3): void {
    const { nav, rng, world } = env;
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
    this.follow(env.nav.findPath(this.pos, goal));
  }

  /** Comes at a remembered enemy by a route that stays off the direct line. */
  private goAround(env: BotEnv, goal: Vec3): void {
    const avoid = { x: (this.pos.x + goal.x) / 2, z: (this.pos.z + goal.z) / 2, r: dist2D(this.pos, goal) * 0.38 };
    this.follow(env.nav.findPath(this.pos, goal, avoid));
  }

  private follow(path: Vec3[]): void {
    this.path = path;
    this.pathIndex = path.length > 1 ? 1 : 0;
    this.stuck = 0;
  }

  private aim(dt: number, env: BotEnv): void {
    const b = this.body;
    const { focus } = this;
    let yaw: number;
    let pitch = 0;
    let width = IDLE_WIDTH;
    if (focus && focus.age < STARE) {
      const eye = this.eye();
      const d = Math.max(0.5, dist2D(eye, focus.at));
      yaw = yawTo(eye, focus.at);
      pitch = Math.atan2(focus.at.y + focus.height * CHEST - eye.y, d);
      width = Math.max(0.02, (focus.visible ? 0.3 : 0.9) / d);
    } else {
      // Look where the path leads, and check corners now and then.
      this.glanceTimer -= dt;
      if (this.glanceTimer <= 0) {
        const check = this.glance === 0 && env.rng() < 0.4;
        this.glance = check ? (env.rng() < 0.5 ? -1 : 1) * (0.35 + env.rng() * 0.75) : 0;
        this.glanceTimer = check ? 0.35 + env.rng() * 0.5 : 0.5 + env.rng() * 1.3;
      }
      const next = this.path[this.pathIndex];
      const ahead = next && dist2D(next, b.pos) > 0.8 ? next : (this.path[this.pathIndex + 1] ?? next);
      if (ahead && dist2D(ahead, b.pos) > 0.3) this.heading = yawTo(b.pos, ahead);
      yaw = this.heading + this.glance;
    }
    this.motor.update(dt, yaw, pitch, width, env.rng);
    b.yaw = this.motor.yaw;
  }

  private move(dt: number, env: BotEnv): void {
    const b = this.body;
    const { focus } = this;
    const { traits } = PERSONALITIES[this.personality];
    let wx = 0;
    let wz = 0;
    let crouch = false;
    let sprint = false;
    const next = this.path[this.pathIndex];
    if (next !== undefined && this.action !== 'engage') {
      const d = dist2D(next, b.pos);
      if (d < 0.45) {
        this.pathIndex++;
        if (this.pathIndex >= this.path.length && this.action === 'patrol' && env.rng() < 0.3 + 0.35 * traits.patience)
          this.rest = (1 + env.rng() * 2.5) * (1 + Math.max(0, traits.patience));
      } else {
        wx = (next.x - b.pos.x) / d;
        wz = (next.z - b.pos.z) / d;
      }
      sprint = !focus?.visible;
      this.stuck += dt;
      if (this.stuck > 0.7) {
        if (dist2D(this.lastPos, b.pos) < 0.35) {
          this.jump = true;
          this.path = [];
        }
        this.stuck = 0;
        Object.assign(this.lastPos, b.pos);
      }
    } else if (this.action === 'engage' && focus) {
      const d = Math.max(0.1, dist2D(focus.at, b.pos));
      const fx = (focus.at.x - b.pos.x) / d;
      const fz = (focus.at.z - b.pos.z) / d;
      this.strafeTimer -= dt;
      this.duck -= dt;
      if (this.strafeTimer <= 0) {
        this.strafeTimer = 0.25 + env.rng() * 0.75;
        // Now and then the feet stop for a steadier shot.
        const r = env.rng();
        const plant = 0.14 + 0.12 * traits.patience;
        this.strafe = r < plant ? 0 : r < (1 + plant) / 2 ? -1 : 1;
        if (env.rng() < 0.16 + 0.1 * traits.patience) this.duck = 0.5 + env.rng() * 0.6;
      }
      const ideal = RANGE[this.weapon.id] * (1 - 0.3 * traits.aggression);
      const close = clamp((d - ideal) / 6, -0.7, 0.8);
      wx = -fz * this.strafe + fx * close;
      wz = fx * this.strafe + fz * close;
      crouch = this.duck > 0;
      // Never back off a ledge or strafe into the open from the catwalk.
      if (b.pos.y > 1 && Number.isNaN(env.world.floorAt(b.pos.x + wx * 0.8, b.pos.z + wz * 0.8, b.pos.y, 0.2, 1.7))) wx = wz = 0;
    } else {
      this.rest -= dt;
      crouch = this.action === 'cover' || this.action === 'reload' || (this.action === 'hold' && traits.patience > 0);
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
    const { focus } = this;
    this.pause -= dt;
    if (w.def.mode !== 'auto') w.trigger(false); // taps the trigger between shots
    if (!focus?.visible || w.reloading || this.pause > 0) return;
    const eye = this.eye();
    const d = Math.max(0.5, dist2D(eye, focus.at));
    const pitch = Math.atan2(focus.at.y + focus.height * CHEST - eye.y, d);
    const tolerance = 0.3 / d + 0.012;
    if (Math.abs(wrapAngle(yawTo(eye, focus.at) - this.body.yaw)) > tolerance || Math.abs(pitch - this.pitch) > tolerance * 1.5) return;
    if (this.burst <= 0)
      // Long sprays up close, short bursts at range.
      this.burst = w.def.mode === 'auto' ? Math.round(clamp(16 - d * 0.8, 3, 12) * (0.7 + env.rng() * 0.6)) : 1 + Math.floor(env.rng() * 2);

    if (w.trigger(true) !== 'fired') return;
    this.sinceShot = 0;
    const b = this.body;
    const angle = spreadAngle(w.def, {
      ads: 0.75, speed: Math.hypot(b.vel.x, b.vel.z), airborne: !b.grounded, crouch: b.crouch, heat: w.heat,
    });
    const dir = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < w.def.pellets; i++) env.shoot(this, eye, spreadDirection(b.yaw, this.pitch, angle, env.rng, dir), i === 0);
    this.motor.nudge((env.rng() - 0.5) * w.def.recoilSide, w.def.recoilUp * 0.35);
    if (--this.burst <= 0) this.pause = 0.1 + env.rng() * 0.2;
  }
}
