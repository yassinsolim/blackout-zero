import * as THREE from 'three';
import { clamp, damp, lerp, smoothstep, Spring } from '../engine/math';
import { paint } from '../engine/textures';
import type { CamoId } from './camos';
import type { WeaponId } from './defs';
import { buildWeapon, paintWeapon, type Joint, type WeaponModel } from './models';
import type { Weapon } from './weapon';

export interface ViewState {
  /** 0 hip, 1 aimed. */
  ads: number;
  /** Horizontal speed in m/s. */
  speed: number;
  grounded: boolean;
  sprinting: boolean;
  sliding: boolean;
  /** Look movement this frame in radians. */
  lookX: number;
  lookY: number;
  /** 0..1 while a melee swing plays, else 0. */
  melee: number;
  hidden: boolean;
}

/**
 * First-person weapon. It renders in its own scene over the world, so it never clips into walls
 * and keeps its own field of view.
 */
export class Viewmodel {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(52, 1, 0.01, 5);
  private readonly holder = new THREE.Group();
  private readonly models = new Map<string, WeaponModel>();
  private model: WeaponModel | null = null;
  private camo: CamoId = 'factory';
  private readonly kickZ = new Spring(210, 21);
  private readonly kickPitch = new Spring(190, 17);
  private readonly kickRoll = new Spring(170, 15);
  private swayX = 0;
  private swayY = 0;
  private bob = 0;
  private sprint = 0;
  private slide = 0;
  private drop = 0;
  private reloadBlend = 0;
  private readonly flash: THREE.Mesh;
  private readonly flashLight = new THREE.PointLight(0xffa64d, 0, 3, 1.5);
  private flashTime = 0;
  private readonly key = new THREE.DirectionalLight(0xffffff, 1.5);
  private readonly fill = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  private readonly muzzleNdc = new THREE.Vector3();

  constructor() {
    this.key.position.set(-0.6, 1, 0.5);
    this.scene.add(this.holder, this.key, this.fill, this.flashLight);
    const texture = paint(128, 128, (c) => {
      c.translate(64, 64);
      const g = c.createRadialGradient(0, 0, 0, 0, 0, 30);
      g.addColorStop(0, '#fff');
      g.addColorStop(0.4, '#ffd27a');
      g.addColorStop(1, 'rgba(255,110,20,0)');
      c.fillStyle = g;
      c.fillRect(-64, -64, 128, 128);
      for (let i = 0; i < 7; i++) {
        c.rotate((Math.PI * 2) / 7);
        const l = 34 + ((i * 29) % 26);
        const s = c.createLinearGradient(0, 0, l, 0);
        s.addColorStop(0, 'rgba(255,225,150,0.95)');
        s.addColorStop(1, 'rgba(255,110,20,0)');
        c.fillStyle = s;
        c.beginPath();
        c.moveTo(0, -6);
        c.lineTo(l, 0);
        c.lineTo(0, 6);
        c.fill();
      }
    });
    this.flash = new THREE.Mesh(
      new THREE.PlaneGeometry(0.26, 0.26),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(3, 2.6, 2.2) }),
    );
    this.flash.visible = false;
    this.holder.add(this.flash);
  }

  /** Matches the gun's lighting to the map. */
  setLighting(environment: THREE.Texture | null, key: number, keyPower: number, sky: number, ground: number, fillPower: number): void {
    this.scene.environment = environment;
    this.scene.environmentIntensity = 0.9;
    this.key.color.set(key);
    this.key.intensity = keyPower;
    this.fill.color.set(sky);
    this.fill.groundColor.set(ground);
    this.fill.intensity = fillPower;
  }

  private get(id: WeaponId, upgraded: boolean): WeaponModel {
    const key = upgraded ? `${id}+` : id;
    let m = this.models.get(key);
    if (!m) {
      m = buildWeapon(id, true, upgraded);
      if (!upgraded) paintWeapon(m, this.camo);
      m.root.visible = false;
      this.holder.add(m.root);
      this.models.set(key, m);
    }
    return m;
  }

  /** Repaints every gun in hand. An overcharged gun keeps the Overcharger's finish. */
  setCamo(camo: CamoId): void {
    this.camo = camo;
    for (const [key, m] of this.models) if (!key.endsWith('+')) paintWeapon(m, camo);
  }

  /** Builds weapons ahead of use, so the first swap does not hitch. */
  preload(ids: readonly WeaponId[]): void {
    for (const id of ids) this.get(id, false);
  }

  /** Shows every built model (or only the current one), for shader warm-up. */
  showAll(all: boolean): void {
    for (const m of this.models.values()) m.root.visible = all || m === this.model;
  }

  equip(w: Weapon): void {
    const next = this.get(w.id, w.upgraded);
    if (next !== this.model) {
      if (this.model) this.model.root.visible = false;
      this.model = next;
      next.root.visible = true;
    }
    this.drop = 1;
    this.reloadBlend = 0;
  }

  onShot(power: number, tint: number | null): void {
    this.kickZ.vel += 1.15 * power;
    this.kickPitch.vel += 2.3 * power;
    this.kickRoll.vel += (Math.random() - 0.5) * 2.4 * power;
    this.flashTime = 0.045;
    this.flash.rotation.z = Math.random() * 6.28;
    this.flash.scale.setScalar(0.75 + Math.random() * 0.5 + power * 0.12);
    (this.flash.material as THREE.MeshBasicMaterial).color.setHex(tint ?? 0xffddaa).multiplyScalar(3);
    this.flashLight.color.setHex(tint ?? 0xffa64d);
  }

  /** Screen position of the muzzle in normalised device coordinates, to start tracers from it. */
  muzzleScreen(): THREE.Vector3 {
    if (!this.model) return this.muzzleNdc.set(0, 0, 0);
    this.muzzleNdc.copy(this.model.muzzle);
    this.holder.updateWorldMatrix(false, false);
    return this.muzzleNdc.applyMatrix4(this.holder.matrixWorld).project(this.camera);
  }

  private joint(name: Joint, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
    const j = this.model!.joints[name];
    if (!j) return;
    const rest = j.userData.rest as THREE.Vector3;
    j.position.set(rest.x + x, rest.y + y, rest.z + z);
    j.rotation.set(rx, ry, rz);
  }

  update(dt: number, w: Weapon, s: ViewState): void {
    const m = this.model;
    if (!m) return;
    this.holder.visible = !s.hidden;
    const ads = smoothstep(0, 1, s.ads);
    const hip = 1 - ads;
    this.sprint = damp(this.sprint, s.sprinting && !w.reloading && w.cooldown <= 0 ? 1 : 0, 11, dt);
    this.slide = damp(this.slide, s.sliding ? 1 : 0, 12, dt);
    this.drop = w.raising > 0 ? clamp(w.raising / w.def.raiseTime, 0, 1) : damp(this.drop, 0, 18, dt);
    this.swayX = damp(this.swayX, clamp(s.lookX * 2.4, -0.06, 0.06), 9, dt);
    this.swayY = damp(this.swayY, clamp(s.lookY * 2.4, -0.05, 0.05), 9, dt);
    if (s.grounded) this.bob += dt * (s.speed * 1.55 + 0.8);
    const amount = (s.grounded ? Math.min(1, s.speed / 5) : 0.15) * (0.16 + 0.84 * hip);

    const bx = Math.sin(this.bob) * 0.0085 * amount * (1 + this.sprint * 1.8);
    const by = -Math.abs(Math.cos(this.bob)) * 0.0085 * amount * (1 + this.sprint * 1.2) + Math.sin(this.bob * 0.4) * 0.0016;
    const kz = this.kickZ.update(0, dt);
    const kp = this.kickPitch.update(0, dt);
    const kr = this.kickRoll.update(0, dt);

    // Reload pose blends in and out so an interrupted reload never snaps.
    this.reloadBlend = damp(this.reloadBlend, w.reloading ? 1 : 0, 14, dt);
    const r = this.reloadBlend;
    const t = w.reloading ? w.reloadTimer / w.reloadDuration : 1;

    const aimX = -m.sight.x;
    const aimY = -m.sight.y;
    const aimZ = -m.eyeRelief - m.sight.z;
    const swing = Math.sin(s.melee * Math.PI);
    const h = this.holder;
    h.position.set(
      lerp(m.hip.x, aimX, ads) + bx + this.swayX * hip - this.sprint * 0.035 - swing * 0.1,
      lerp(m.hip.y, aimY, ads) + by - this.swayY * hip - this.sprint * 0.035 - this.drop * 0.24 - r * 0.015 + this.slide * 0.02 + swing * 0.05,
      lerp(m.hip.z, aimZ, ads) + kz * (0.5 + 0.5 * hip) + this.sprint * 0.03 - swing * 0.22,
    );
    h.rotation.set(
      kp * (0.3 + 0.7 * hip) * 0.55 - this.swayY * 0.9 * hip - this.sprint * 0.28 - this.drop * 0.9 + r * 0.2 - swing * 0.25,
      this.swayX * 1.2 * hip + this.sprint * 0.62 + r * 0.16 + swing * 0.7,
      kr * 0.4 * (0.35 + 0.65 * hip) - this.swayX * 1.5 * hip + this.sprint * 0.14 - r * 0.42 - this.slide * 0.28 + Math.cos(this.bob) * 0.006 * amount - swing * 0.5,
    );

    this.animateParts(w, r, t, ads);

    this.flashTime -= dt;
    const lit = this.flashTime > 0;
    this.flash.visible = lit;
    if (lit) this.flash.position.copy(m.muzzle);
    this.flashLight.intensity = lit ? 2.2 : 0;
    this.flashLight.position.copy(m.muzzle).applyMatrix4(h.matrixWorld);
    h.updateMatrixWorld();
  }

  private animateParts(w: Weapon, blend: number, t: number, ads: number): void {
    const cycle = w.cooldown > 0 ? 1 - w.cooldown / w.cycle : 1;
    const mode = w.def.mode;
    const fast = cycle < 1 ? Math.sin(Math.min(1, cycle * (mode === 'auto' ? 1 : 3)) * Math.PI) : 0;

    if (w.def.shellReload) {
      // Feed one shell per cycle with the support hand; the pump racks after each shot.
      const rack = cycle < 1 ? Math.sin(smoothstep(0.25, 0.85, cycle) * Math.PI) : 0;
      this.joint('pump', 0, 0, rack * 0.085);
      const feed = Math.sin(t * Math.PI);
      const shellIn = w.reloading ? feed : 0;
      this.joint('mag', -0.03 * (1 - shellIn), -0.1 + shellIn * 0.1, 0.05 * (1 - shellIn));
      this.model!.joints.mag!.visible = w.reloading;
      this.joint('handL', -0.02 * blend, (-0.13 + shellIn * 0.1) * blend, rack * 0.085 + blend * 0.24);
      return;
    }

    if (mode === 'bolt') {
      const lift = smoothstep(0.16, 0.28, cycle) - smoothstep(0.78, 0.9, cycle);
      const pull = smoothstep(0.28, 0.46, cycle) - smoothstep(0.55, 0.76, cycle);
      const k = cycle < 1 ? 1 : 0;
      this.joint('bolt', 0, 0, pull * 0.085 * k, 0, 0, lift * 1.1 * k);
      this.joint('handR', 0.035 * lift * k, 0.075 * lift * k, pull * 0.085 * k - lift * 0.005, 0, 0, lift * 0.35 * k);
    } else {
      const locked = w.mag === 0 && !w.reloading ? 1 : 0;
      this.joint('bolt', 0, 0, Math.max(fast, locked) * (w.id === 'usp45' ? 0.042 : 0.03));
    }

    // Magazine out, fresh one in, then a slap on the bolt.
    const out = w.reloading ? smoothstep(0.1, 0.28, t) : 0;
    const back = w.reloading ? smoothstep(0.45, 0.64, t) : 1;
    const gone = out * (1 - back);
    const dropY = -gone * 0.3;
    this.joint('mag', -gone * 0.05, dropY, gone * 0.03, gone * 0.3, 0, gone * 0.2);
    const slap = w.reloading ? Math.sin(smoothstep(0.72, 0.94, t) * Math.PI) : 0;
    const reach = w.reloading ? smoothstep(0.02, 0.12, t) - smoothstep(0.68, 0.74, t) : 0;
    const magZ = w.id === 'usp45' ? 0.02 : w.id === 'ax50' ? 0.14 : w.id === 'vx7' ? 0.11 : 0.2;
    const magY = w.id === 'usp45' ? -0.03 : -0.1;
    this.joint('handL', -reach * 0.01 - slap * 0.03, reach * magY + dropY * reach + slap * 0.05, reach * magZ + slap * (magZ + 0.05), 0, 0, -slap * 0.2);
    if (slap > 0 && mode !== 'bolt') this.joint('bolt', 0, 0, slap * 0.035);
    // Keep the support arm out of the sight picture.
    if (w.id === 'usp45' && ads > 0.5 && !w.reloading) this.joint('handL', 0, -0.004, 0);
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }
}
