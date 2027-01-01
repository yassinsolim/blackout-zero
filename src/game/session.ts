import * as THREE from 'three';
import type { Audio } from '../audio/audio';
import { floorBelow, type Fx, type ImpactKind } from '../engine/fx';
import { clamp, damp, dirFromAngles, dist, lerp, Spring, wrapAngle, yawTo, type Rng, type Vec3 } from '../engine/math';
import type { Settings } from '../engine/settings';
import { aimAssist, rumble } from '../input/gamepad';
import type { InputFrame } from '../input/input';
import type { Stage } from '../maps/stage';
import type { MapBox } from '../maps/types';
import { makeHit, rayTarget, type HitZone, type Target } from '../physics/collision';
import { eyeHeight, stepBody, type MoveInput } from '../physics/movement';
import type { Hud } from '../ui/hud';
import { shotDamage, spreadAngle, spreadDirection } from '../weapons/ballistics';
import { TRACER_COLORS } from '../weapons/defs';
import type { Viewmodel } from '../weapons/viewmodel';
import { Player } from './player';

export interface GameContext {
  stage: Stage;
  camera: THREE.PerspectiveCamera;
  view: Viewmodel;
  fx: Fx;
  audio: Audio;
  hud: Hud;
  settings: Settings;
  rng: Rng;
}

export interface Trace {
  target: Target | null;
  zone: HitZone;
  t: number;
  point: Vec3;
  /** Set when the ray ended on the map. */
  surface: MapBox | null;
  normal: Vec3;
}

export interface SessionResult {
  title: string;
  lines: [string, string][];
  won: boolean;
}

const MAX_STEP = 1 / 60;
const MELEE_TIME = 0.55;
const MELEE_RANGE = 2.1;
const STICK_TURN = 3.4;

/** What both modes share: the player, gunplay, camera and feedback. */
export abstract class Session {
  readonly player = new Player();
  readonly dynamic = new THREE.Group();
  time = 0;
  result: SessionResult | null = null;
  shotsFired = 0;
  protected readonly eye: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly look: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly recoilYaw = new Spring(120, 20);
  private readonly recoilPitch = new Spring(120, 20);
  private climbYaw = 0;
  private climbPitch = 0;
  private trauma = 0;
  private stepY = 0;
  private stride = 0;
  private wasGrounded = true;
  private fallSpeed = 0;
  private roll = 0;
  private struck = false;
  private deadFor = 0;
  private readonly ray = makeHit();
  private readonly zone: { value: HitZone } = { value: 'body' };
  private readonly trace: Trace = {
    target: null, zone: 'body', t: 0, point: { x: 0, y: 0, z: 0 }, surface: null, normal: { x: 0, y: 1, z: 0 },
  };
  private readonly muzzle = new THREE.Vector3();

  constructor(protected readonly ctx: GameContext) {
    ctx.stage.scene.add(this.dynamic);
  }

  /** Everything the player can hit right now. */
  protected abstract targets(): readonly Target[];
  protected abstract hitTarget(target: Target, damage: number, zone: HitZone, melee: boolean): void;
  protected abstract simulate(dt: number): void;
  /** Runs once a frame after the simulation, for visuals and HUD. */
  protected abstract present(dt: number, input: InputFrame): void;
  protected abstract useStreak(): void;
  /** Returns true when there was something to use. */
  protected abstract interact(): boolean;
  abstract snapshot(): Record<string, unknown>;

  dispose(): void {
    this.dynamic.removeFromParent();
  }

  frame(dt: number, input: InputFrame): void {
    const p = this.player;
    const { hud, view } = this.ctx;
    const zoom = this.ctx.camera.fov / this.ctx.settings.fov;
    let lookX = input.lookX * zoom;
    let lookY = input.lookY * zoom;
    if (p.alive) {
      if (input.stickX || input.stickY || input.device !== 'mouse') {
        const k = STICK_TURN * this.ctx.settings.sensitivity * zoom * dt;
        const assist = aimAssist(this.eye, p.body.yaw, p.pitch, this.assistPoints(), p.ads);
        lookX = (lookX + input.stickX * k) * assist.slow + assist.yaw * dt;
        lookY = (lookY + input.stickY * k * 0.75) * assist.slow + assist.pitch * dt;
      }
      p.body.yaw = wrapAngle(p.body.yaw + lookX);
      p.pitch = clamp(p.pitch + lookY, -1.5, 1.5);
      this.edges(input);
    }

    const steps = Math.max(1, Math.ceil(dt / MAX_STEP - 1e-6));
    const h = dt / steps;
    for (let i = 0; i < steps && !this.result; i++) {
      this.time += h;
      if (p.alive) this.stepPlayer(h, input, i === 0);
      this.simulate(h);
    }

    this.updateCamera(dt);
    const w = p.weapon;
    const scoped = w.def.scope && p.ads > 0.9;
    view.update(dt, w, {
      ads: p.ads,
      speed: Math.hypot(p.body.vel.x, p.body.vel.z),
      grounded: p.body.grounded,
      sprinting: p.body.sprinting,
      sliding: p.body.slide > 0,
      lookX, lookY,
      melee: p.melee > 0 ? 1 - p.melee / MELEE_TIME : 0,
      hidden: scoped || !p.alive,
    });
    const spread = spreadAngle(w.def, this.spreadState());
    const px = (Math.tan(spread) / Math.tan((this.ctx.camera.fov * Math.PI) / 360)) * innerHeight * 0.5;
    hud.crosshair(p.alive && !p.body.sprinting && !scoped ? 1 - p.ads : 0, px);
    hud.scope(scoped && p.alive);
    hud.weapon(w.def.name, w.mag, w.reserve, w.def.mag, w.reloading, w.upgraded);
    hud.health(p.alive ? p.health / p.maxHealth : 0, p.sinceHurt);
    this.present(dt, input);
  }

  private assistPoints(): Vec3[] {
    const out: Vec3[] = [];
    for (const t of this.targets()) {
      if (!t.alive || t.team === this.player.team) continue;
      const chest = { x: t.pos.x, y: t.pos.y + t.height * 0.68, z: t.pos.z };
      if (dist(chest, this.eye) < 45 && this.ctx.stage.world.clear(this.eye, chest)) out.push(chest);
    }
    return out;
  }

  /** Presses that act once per frame. */
  private edges(input: InputFrame): void {
    const p = this.player;
    const used = input.interact && this.interact();
    if (input.reload && !(used && input.device === 'pad')) this.reload();
    if (input.streak) this.useStreak();
    const next = input.slot >= 0 ? input.slot : input.cycle ? (p.index + Math.sign(input.cycle) + p.weapons.length) % p.weapons.length : -1;
    if (next >= 0 && p.melee <= 0 && p.select(next)) this.equipped();
  }

  protected equipped(): void {
    this.ctx.view.equip(this.player.weapon);
    this.ctx.audio.play('raise');
  }

  private reload(): void {
    const w = this.player.weapon;
    if (!w.startReload(this.player.mods)) return;
    if (!w.def.shellReload) this.ctx.audio.play('mag-out', null, 0.8, this.player.mods.reload > 1 ? 1.2 : 1);
  }

  private spreadState(): Parameters<typeof spreadAngle>[1] {
    const b = this.player.body;
    return {
      ads: this.player.ads, speed: Math.hypot(b.vel.x, b.vel.z), airborne: !b.grounded, crouch: b.crouch, heat: this.player.weapon.heat,
    };
  }

  private stepPlayer(dt: number, input: InputFrame, first: boolean): void {
    const p = this.player;
    const { audio, stage } = this.ctx;
    const w = p.weapon;
    p.regen(dt);

    const busy = p.melee > 0;
    const aim = input.ads && !busy && !w.reloading && w.raising <= 0 && p.body.slide <= 0;
    p.ads = clamp(p.ads + (aim ? dt : -dt) / w.def.adsTime, 0, 1);

    const move: MoveInput = {
      x: input.moveX, z: input.moveZ, crouch: input.crouch, jump: first && input.jump,
      sprint: input.sprint && !input.fire && !input.ads && !busy,
    };
    const before = p.body.pos.y;
    const sliding = p.body.slide > 0;
    if (!p.body.grounded) this.fallSpeed = -p.body.vel.y;
    stepBody(p.body, move, stage.world, dt, p.ads, w.def.mobility);
    if (p.body.grounded && Math.abs(p.body.pos.y - before) > 0.02) this.stepY += before - p.body.pos.y;
    if (!sliding && p.body.slide > 0) audio.play('slide', null, 0.7);
    if (p.body.grounded && !this.wasGrounded && this.fallSpeed > 3) {
      audio.play('land', null, clamp(this.fallSpeed / 12, 0.2, 0.8));
      this.trauma = Math.max(this.trauma, clamp(this.fallSpeed / 30, 0, 0.35));
    }
    this.wasGrounded = p.body.grounded;
    const speed = Math.hypot(p.body.vel.x, p.body.vel.z);
    if (p.body.grounded && p.body.slide <= 0) this.stride += speed * dt;
    if (this.stride > (p.body.sprinting ? 2.5 : 2.1)) {
      this.stride = 0;
      audio.play(p.body.pos.y > 1 ? 'step-metal' : 'step-stone', null, 0.35 + speed * 0.05 - p.body.crouch * 0.25, 0.92 + Math.random() * 0.16);
    }

    const e = p.body.pos;
    this.eye.x = e.x;
    this.eye.y = e.y + eyeHeight(p.body);
    this.eye.z = e.z;

    const event = w.update(dt);
    if (event === 'reloaded') audio.play(w.def.mode === 'bolt' ? 'bolt-action' : 'bolt', null, 0.8);
    else if (event === 'shell') {
      audio.play('shell-in', null, 0.9);
      if (!w.reloading) audio.play('pump', null, 0.7);
    } else if (w.reloading && !w.def.shellReload) {
      const t = w.reloadTimer / w.reloadDuration;
      if (t >= 0.6 && t - dt / w.reloadDuration < 0.6) audio.play('mag-in', null, 0.9);
    }

    if (busy) {
      p.melee = Math.max(0, p.melee - dt);
      if (!this.struck && p.melee < MELEE_TIME * 0.62) this.meleeHit();
      return;
    }
    if ((first && input.melee) || (input.fire && w.totalAmmo === 0 && p.melee <= 0)) {
      // Out of ammo everywhere still leaves a way to fight.
      p.melee = MELEE_TIME;
      this.struck = false;
      w.reloading = false;
      audio.play('melee');
      return;
    }
    const result = w.trigger(input.fire, p.mods);
    if (result === 'fired') this.fire();
    else if (result === 'empty') audio.play('empty');
    if (w.mag === 0 && w.cooldown <= 0 && !w.reloading) this.reload();
  }

  private meleeHit(): void {
    this.struck = true;
    const p = this.player;
    dirFromAngles(p.body.yaw, p.pitch, this.look);
    // A short fan of rays, so a near miss with the crosshair still connects.
    for (const off of [0, -0.16, 0.16, -0.32, 0.32]) {
      const hit = this.cast(this.eye, dirFromAngles(p.body.yaw + off, p.pitch, this.look), MELEE_RANGE, p.team, p.id);
      if (!hit.target) continue;
      this.ctx.audio.play('thud');
      this.ctx.fx.blood(hit.point, this.look, hit.target.team !== 0 && !this.isSoldier(hit.target), false);
      this.hitTarget(hit.target, 75, 'body', true);
      rumble(0.5, 0.3, 90);
      return;
    }
  }

  protected isSoldier(_t: Target): boolean {
    return true;
  }

  private fire(): void {
    const p = this.player;
    const w = p.weapon;
    const { audio, view, fx, stage, camera, rng } = this.ctx;
    this.shotsFired++;
    this.player.sinceShot = 0;
    const yaw = p.body.yaw + this.recoilYaw.value;
    const pitch = p.pitch + this.recoilPitch.value;
    const angle = spreadAngle(w.def, this.spreadState());
    const color = w.upgraded ? TRACER_COLORS[w.id] : 0xffc98a;

    // The muzzle is drawn with the viewmodel's lens, so find it on screen and project it back.
    const ndc = view.muzzleScreen();
    this.muzzle.set(ndc.x, ndc.y, 0.5).unproject(camera).sub(camera.position).normalize().multiplyScalar(0.9).add(camera.position);

    const damage = new Map<Target, { amount: number; zone: HitZone }>();
    for (let i = 0; i < w.def.pellets; i++) {
      spreadDirection(yaw, pitch, angle, rng, this.look);
      const hit = this.cast(this.eye, this.look, w.def.range, p.team, p.id);
      if (i % 2 === 0) fx.tracer(this.muzzle, hit.point, color, w.upgraded);
      if (hit.target) {
        const d = shotDamage(w.def, hit.t, hit.zone);
        const entry = damage.get(hit.target);
        if (entry) {
          entry.amount += d;
          if (hit.zone === 'head') entry.zone = 'head';
        } else damage.set(hit.target, { amount: d, zone: hit.zone });
        fx.blood(hit.point, this.look, !this.isSoldier(hit.target), hit.zone === 'head');
      } else if (hit.surface) this.impact(hit, w.def.id === 'ax50' ? 2 : 1, i === 0);
    }
    for (const [target, d] of damage) this.hitTarget(target, d.amount, d.zone, false);

    audio.shot(w.id, w.upgraded, null);
    if (w.def.mode === 'pump') setTimeout(() => audio.play('pump', null, 0.8), 190);
    if (w.def.mode === 'bolt') setTimeout(() => audio.play('bolt-action', null, 0.8), 260);
    view.onShot(w.def.kick * (1 - p.ads * 0.35), w.upgraded ? color : null);
    fx.muzzle(this.muzzle, w.upgraded ? color : undefined, Math.min(2, 0.8 + w.def.kick * 0.25));
    const right = { x: Math.cos(p.body.yaw), y: 0, z: -Math.sin(p.body.yaw) };
    const port = { x: this.eye.x + right.x * 0.13 - Math.sin(yaw) * 0.38, y: this.eye.y - 0.1, z: this.eye.z + right.z * 0.13 - Math.cos(yaw) * 0.38 };
    fx.casing(port, right, floorBelow(stage.world, port), w.id === 'm870');

    const soften = 1 - p.ads * 0.25 - p.body.crouch * 0.15;
    this.climbPitch += w.def.recoilUp * soften;
    this.climbYaw += (rng() - 0.5) * 2 * w.def.recoilSide * soften;
    this.trauma = Math.min(1, this.trauma + w.def.kick * 0.045);
    rumble(clamp(w.def.kick * 0.28, 0.1, 1), 0.35, 55 + w.def.kick * 30);
  }

  protected impact(hit: Trace, heavy: number, sound: boolean): void {
    const s = hit.surface!.surface;
    const kind: ImpactKind = s === 'container' || s === 'tread' || s === 'steel' ? 'metal' : s === 'wood' ? 'wood' : 'stone';
    this.ctx.fx.impact(hit.point, hit.normal, kind, heavy);
    if (sound) this.ctx.audio.play('impact', hit.point, 0.7, 0.85 + Math.random() * 0.3);
  }

  /** Nearest map surface or enemy along a ray. The result object is reused by the next call. */
  protected cast(from: Vec3, dir: Vec3, range: number, team: number, self: number, targets = this.targets()): Trace {
    const out = this.trace;
    const hit = this.ctx.stage.world.raycast(from, dir, range, this.ray);
    out.t = this.ray.t;
    out.target = null;
    out.surface = hit ? (this.ray.box as MapBox) : null;
    out.normal.x = this.ray.nx;
    out.normal.y = this.ray.ny;
    out.normal.z = this.ray.nz;
    for (const t of targets) {
      if (!t.alive || t.id === self || t.team === team) continue;
      const d = rayTarget(from, dir, t, out.t, this.zone);
      if (d < 0) continue;
      out.t = d;
      out.target = t;
      out.zone = this.zone.value;
      out.surface = null;
    }
    out.point.x = from.x + dir.x * out.t;
    out.point.y = from.y + dir.y * out.t;
    out.point.z = from.z + dir.z * out.t;
    return out;
  }

  shake(amount: number): void {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  /** Feedback for damage taken; returns true when it kills. */
  protected hurtPlayer(amount: number, from: Vec3): boolean {
    const p = this.player;
    if (!p.alive || this.result) return false;
    const died = p.hurt(amount);
    this.ctx.hud.damageFrom(wrapAngle(yawTo(p.pos, from) - p.body.yaw));
    this.ctx.audio.play('hurt', null, 0.7);
    this.shake(clamp(amount / 110, 0.08, 0.45));
    rumble(0.7, 0.5, 120);
    if (died) this.deadFor = 0;
    return died;
  }

  private updateCamera(dt: number): void {
    const { camera, settings, audio } = this.ctx;
    const p = this.player;
    const w = p.weapon;
    this.climbPitch = damp(this.climbPitch, 0, 7.5, dt);
    this.climbYaw = damp(this.climbYaw, 0, 7.5, dt);
    this.recoilPitch.update(this.climbPitch * 1.6, dt);
    this.recoilYaw.update(this.climbYaw * 1.6, dt);
    this.stepY = damp(this.stepY, 0, 14, dt);
    this.trauma = Math.max(0, this.trauma - dt * 1.7);
    const shake = this.trauma * this.trauma;
    const n = this.time * 34;
    const wobble = (k: number): number => (Math.sin(n * k) + Math.sin(n * k * 1.73 + 2)) * 0.5 * shake;

    const strafe = (p.body.vel.x * Math.cos(p.body.yaw) - p.body.vel.z * Math.sin(p.body.yaw)) / 7;
    this.roll = damp(this.roll, p.body.slide > 0 ? 0.06 : -strafe * 0.012, 8, dt);
    let drop = 0;
    let fallRoll = 0;
    if (!p.alive) {
      this.deadFor += dt;
      const f = Math.min(1, this.deadFor / 0.6);
      drop = f * f * 1.3;
      fallRoll = f * 0.9;
    }
    camera.position.set(this.eye.x, Math.max(p.pos.y + 0.25, this.eye.y + this.stepY - drop), this.eye.z);
    camera.rotation.set(
      p.pitch + this.recoilPitch.value + wobble(1) * 0.045,
      p.body.yaw + this.recoilYaw.value + wobble(1.31) * 0.045,
      this.roll + fallRoll + wobble(0.87) * 0.05,
      'YXZ',
    );
    const eased = p.ads * p.ads * (3 - 2 * p.ads);
    const fov = settings.fov * lerp(1, w.def.adsFov, eased) * (p.body.sprinting || p.body.slide > 0 ? 1.05 : 1);
    camera.fov = w.def.scope ? fov : damp(camera.fov, fov, 22, dt);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    audio.listener(camera.position, dirFromAngles(p.body.yaw, p.pitch, this.look));
  }
}
