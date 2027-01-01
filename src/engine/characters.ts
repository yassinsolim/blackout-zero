import * as THREE from 'three';
import { GeoBatch } from './geo';
import { clamp, damp, smoothstep } from './math';
import type { ZombieKind } from '../modes/waves';

const BONES = ['hips', 'spine', 'head', 'armL', 'armR', 'thighL', 'shinL', 'thighR', 'shinR'] as const;
type BoneName = (typeof BONES)[number];
type V3 = readonly [number, number, number];

const REST: Record<BoneName, { at: V3; parent: BoneName | null }> = {
  hips: { at: [0, 0.95, 0], parent: null },
  spine: { at: [0, 1.04, 0], parent: 'hips' },
  head: { at: [0, 1.5, 0], parent: 'spine' },
  armL: { at: [-0.21, 1.42, 0], parent: 'spine' },
  armR: { at: [0.21, 1.42, 0], parent: 'spine' },
  thighL: { at: [-0.1, 0.92, 0], parent: 'hips' },
  shinL: { at: [-0.11, 0.49, 0], parent: 'thighL' },
  thighR: { at: [0.1, 0.92, 0], parent: 'hips' },
  shinR: { at: [0.11, 0.49, 0], parent: 'thighR' },
};

interface Body {
  base: THREE.BufferGeometry;
  glow: THREE.BufferGeometry;
}

/** Two batches, matte and glowing, that share one skeleton. */
class BodyKit {
  readonly base = new GeoBatch();
  readonly glow = new GeoBatch();
  on(bone: BoneName): GeoBatch {
    this.base.bone = this.glow.bone = BONES.indexOf(bone);
    return this.base;
  }
  build(): Body {
    return { base: this.base.build(), glow: this.glow.build() };
  }
}

function legs(k: BodyKit, cloth: number, boot: number, thick: number, pads: number | null): void {
  for (const [s, thigh, shin] of [[-1, 'thighL', 'shinL'], [1, 'thighR', 'shinR']] as const) {
    k.on(thigh).limb([s * 0.1, 0.92, 0], [s * 0.11, 0.5, 0], 0.088 * thick, 0.066 * thick, cloth);
    const c = k.on(shin);
    c.limb([s * 0.11, 0.49, 0], [s * 0.115, 0.12, 0.015], 0.064 * thick, 0.046 * thick, cloth);
    c.box(0.1, 0.1, 0.25, [s * 0.115, 0.055, -0.045], boot, undefined, 0.03);
    c.box(0.1, 0.11, 0.11, [s * 0.115, 0.13, 0.01], boot, undefined, 0.03);
    if (pads !== null) c.box(0.1, 0.13, 0.05, [s * 0.11, 0.49, -0.055], pads, undefined, 0.02);
  }
}

function soldier(accent: number, cloth: number, vest: number): Body {
  const k = new BodyKit();
  legs(k, cloth, 0x1d1c1a, 1, 0x26282a);
  const hips = k.on('hips');
  hips.box(0.32, 0.18, 0.22, [0, 0.95, 0], cloth, undefined, 0.05);
  hips.box(0.34, 0.05, 0.24, [0, 1.02, 0], 0x1e1f20);
  hips.box(0.07, 0.15, 0.08, [0.2, 0.88, 0], 0x1e1f20); // holster
  hips.box(0.09, 0.09, 0.07, [-0.18, 0.96, 0.05], vest);
  const c = k.on('spine');
  c.box(0.34, 0.42, 0.21, [0, 1.24, 0], cloth, undefined, 0.07);
  c.box(0.37, 0.36, 0.27, [0, 1.26, 0], vest, undefined, 0.045);
  for (const x of [-0.11, 0, 0.11]) c.box(0.085, 0.13, 0.06, [x, 1.14, -0.15], vest, undefined, 0.014);
  c.box(0.24, 0.07, 0.03, [0, 1.35, -0.145], 0x1e1f20);
  c.box(0.27, 0.34, 0.13, [0, 1.28, 0.18], vest, undefined, 0.04);
  c.limb([0.1, 1.42, 0.2], [0.14, 1.78, 0.22], 0.01, 0.004, 0x111111, 6); // antenna
  c.limb([0, 1.44, 0], [0, 1.55, 0], 0.062, 0.055, 0x2a2723);
  // Arms are posed on the rifle, so they move with the torso.
  for (const s of [-1, 1]) c.ball(0.088, [s * 0.22, 1.41, 0], vest, [1, 0.9, 1]);
  c.limb([0.22, 1.4, 0], [0.27, 1.17, -0.06], 0.062, 0.05, cloth);
  c.limb([0.27, 1.17, -0.06], [0.12, 1.23, -0.26], 0.048, 0.038, cloth);
  c.limb([-0.22, 1.4, 0], [-0.24, 1.18, -0.2], 0.062, 0.05, cloth);
  c.limb([-0.24, 1.18, -0.2], [-0.0, 1.25, -0.5], 0.048, 0.038, cloth);
  c.ball(0.048, [0.1, 1.23, -0.29], 0x1d1f21);
  c.ball(0.048, [0.03, 1.25, -0.53], 0x1d1f21);
  // Rifle
  const gun = 0x17191b;
  c.box(0.045, 0.085, 0.3, [0.07, 1.31, -0.3], gun);
  c.box(0.04, 0.05, 0.24, [0.07, 1.32, -0.56], 0x2b2d2f);
  c.tube(0.011, 0.011, 0.2, [0.07, 1.325, -0.77], gun, 8);
  c.box(0.035, 0.1, 0.17, [0.07, 1.29, -0.08], gun);
  c.box(0.028, 0.15, 0.055, [0.07, 1.2, -0.36], gun, [0.2, 0, 0]);
  c.box(0.032, 0.05, 0.07, [0.07, 1.385, -0.3], gun);
  const head = k.on('head');
  head.ball(0.108, [0, 1.63, 0], 0x2a2723, [0.92, 1.12, 1]);
  head.ball(0.142, [0, 1.675, 0.012], vest, [0.95, 0.9, 1.08]);
  head.box(0.24, 0.025, 0.1, [0, 1.655, -0.12], vest, [0.15, 0, 0]);
  for (const s of [-1, 1]) head.box(0.035, 0.09, 0.08, [s * 0.128, 1.62, 0.01], 0x1b1c1e);
  head.box(0.13, 0.085, 0.07, [0, 1.56, -0.08], 0x1b1c1e, undefined, 0.03);
  head.box(0.05, 0.04, 0.04, [0, 1.73, -0.13], 0x1b1c1e);
  // Team colour: visor and shoulder lights, readable across the map.
  k.glow.bone = BONES.indexOf('head');
  k.glow.box(0.165, 0.045, 0.03, [0, 1.625, -0.105], accent, undefined, 0.012);
  k.glow.bone = BONES.indexOf('spine');
  for (const s of [-1, 1]) k.glow.box(0.035, 0.085, 0.03, [s * 0.292, 1.4, -0.02], accent);
  k.glow.box(0.16, 0.025, 0.012, [0, 1.4, 0.25], accent);
  return k.build();
}

function zombie(kind: ZombieKind): Body {
  const k = new BodyKit();
  const brute = kind === 'brute';
  const skin = kind === 'sprinter' ? 0x6d5a4c : brute ? 0x55604a : 0x6c7a5a;
  const cloth = kind === 'sprinter' ? 0x3a2622 : brute ? 0x2a2c2e : 0x39404a;
  const gore = 0x4a0f0c;
  const thick = brute ? 1.25 : kind === 'sprinter' ? 0.85 : 0.95;
  legs(k, cloth, 0x1a1714, thick, brute ? 0x4c5358 : null);
  k.on('hips').box(0.3 * thick, 0.18, 0.2 * thick, [0, 0.95, 0], cloth, undefined, 0.05);
  const c = k.on('spine');
  c.box(0.33 * thick, 0.44, 0.2 * thick, [0, 1.24, 0], cloth, undefined, 0.07);
  // Torn shirt, open ribs
  c.box(0.15, 0.2, 0.03, [0.05, 1.22, -0.1 * thick], skin, [0, 0, 0.3], 0.012);
  for (let i = 0; i < 4; i++) c.limb([-0.03, 1.3 - i * 0.05, -0.115 * thick], [0.11, 1.32 - i * 0.05, -0.1 * thick], 0.009, 0.007, 0xb8ab8c, 6);
  c.box(0.1, 0.09, 0.025, [-0.08, 1.11, -0.1 * thick], gore, [0, 0, -0.3], 0.01);
  c.limb([0, 1.42, 0], [0, 1.54, -0.03], 0.055 * thick, 0.05, skin);
  for (const [s, bone] of [[-1, 'armL'], [1, 'armR']] as const) {
    const a = k.on(bone);
    a.limb([s * 0.21, 1.42, 0], [s * 0.245, 1.3, -0.25], 0.056 * thick, 0.044 * thick, s < 0 ? cloth : skin);
    a.limb([s * 0.245, 1.3, -0.25], [s * 0.18, 1.34, -0.52], 0.042 * thick, 0.03 * thick, skin);
    a.box(0.07 * thick, 0.03, 0.08, [s * 0.175, 1.34, -0.56], skin, undefined, 0.012);
    for (let f = -1; f <= 2; f++) a.limb([s * 0.175 + f * 0.018 - 0.008, 1.34, -0.59], [s * 0.17 + f * 0.022 - 0.008, 1.305, -0.665], 0.0095, 0.005, skin, 5);
    a.box(0.05, 0.03, 0.06, [s * 0.2, 1.36, -0.43], gore, undefined, 0.01);
    if (brute) a.box(0.15, 0.15, 0.17, [s * 0.23, 1.43, -0.02], 0x4c5358, undefined, 0.03);
  }
  const head = k.on('head');
  head.ball(0.112, [0, 1.64, -0.02], skin, [0.9, 1.14, 1]);
  head.box(0.12, 0.05, 0.1, [0, 1.535, -0.06], skin, [0.25, 0, 0], 0.02); // jaw
  head.box(0.085, 0.032, 0.02, [0, 1.572, -0.115], 0x140606);
  for (let i = -2; i <= 2; i++) head.sharp(0.01, 0.014, 0.01, [i * 0.016, 1.583, -0.123], 0xcabf9a);
  head.box(0.13, 0.025, 0.03, [0, 1.69, -0.11], skin, [0.2, 0, 0]);
  head.ball(0.045, [0.06, 1.72, 0.0], gore, [1, 0.7, 1]);
  if (brute) {
    // Armour plate and riot helmet
    const s = k.on('spine');
    s.box(0.44, 0.38, 0.06, [0, 1.25, -0.15], 0x5a6268, undefined, 0.02);
    s.box(0.44, 0.38, 0.06, [0, 1.25, 0.15], 0x5a6268, undefined, 0.02);
    for (const x of [-0.16, 0.16]) for (const y of [1.11, 1.39]) s.ball(0.014, [x, y, -0.182], 0x9aa2a8);
    const h = k.on('head');
    h.ball(0.15, [0, 1.69, 0.01], 0x4c5358, [0.95, 0.85, 1.05]);
    h.box(0.24, 0.03, 0.08, [0, 1.7, -0.13], 0x3a4045);
  }
  const eye = brute ? 0xff4a10 : kind === 'sprinter' ? 0xff2211 : 0xffc22e;
  k.glow.bone = BONES.indexOf('head');
  for (const s of [-1, 1]) k.glow.ball(brute ? 0.022 : 0.017, [s * 0.04, 1.652, -0.114], eye);
  if (brute) {
    k.glow.bone = BONES.indexOf('spine');
    k.glow.box(0.12, 0.018, 0.01, [0, 1.3, -0.184], eye);
  }
  return k.build();
}

export type CharacterKind = 'ally' | 'enemy' | ZombieKind;
const bodies = new Map<CharacterKind, Body>();

function bodyFor(kind: CharacterKind): Body {
  let b = bodies.get(kind);
  if (!b) {
    b = kind === 'ally' ? soldier(0x2fa8ff, 0x56624e, 0x3a4438) : kind === 'enemy' ? soldier(0xff3a22, 0x6e604b, 0x4a3b31) : zombie(kind);
    bodies.set(kind, b);
  }
  return b;
}

const matte = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.06 });
const glowing = new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color(3.2, 3.2, 3.2) });
const sphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 1.7);

export interface PoseInput {
  /** Metres per second along the ground. */
  speed: number;
  /** -1..1, negative when walking backwards. */
  forward: number;
  crouch: number;
  pitch: number;
  /** 0..1 through a melee swing. */
  attack: number;
}

/** One animated body: two draw calls, rigidly skinned. */
export class Character {
  readonly root = new THREE.Group();
  private readonly tilt = new THREE.Group();
  private readonly bones: Record<BoneName, THREE.Bone>;
  private phase = Math.random() * 6;
  private dying = 0;
  private fallSide = 0;
  private flinch = 0;
  private lean = 0;

  constructor(
    readonly kind: CharacterKind,
    scale = 1,
  ) {
    const list = BONES.map(() => new THREE.Bone());
    this.bones = Object.fromEntries(BONES.map((n, i) => [n, list[i]])) as Record<BoneName, THREE.Bone>;
    for (const n of BONES) {
      const { at, parent } = REST[n];
      const p = parent ? REST[parent].at : [0, 0, 0];
      this.bones[n].position.set(at[0] - p[0], at[1] - p[1], at[2] - p[2]);
      if (parent) this.bones[parent].add(this.bones[n]);
    }
    const body = bodyFor(kind);
    const mesh = new THREE.SkinnedMesh(body.base, matte);
    mesh.add(this.bones.hips);
    mesh.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton(list);
    mesh.bind(skeleton);
    const glow = new THREE.SkinnedMesh(body.glow, glowing);
    glow.bind(skeleton, mesh.matrixWorld);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.boundingSphere = glow.boundingSphere = sphere;
    this.tilt.add(mesh, glow);
    this.root.add(this.tilt);
    this.root.scale.setScalar(scale);
  }

  get isZombie(): boolean {
    return this.kind !== 'ally' && this.kind !== 'enemy';
  }

  /** Starts the fall. `away` is 1 to fall backwards, -1 to fall on the face. */
  die(away: number): void {
    this.dying = 0.001;
    this.fallSide = away;
  }

  revive(): void {
    this.dying = 0;
    this.tilt.rotation.set(0, 0, 0);
    this.tilt.position.set(0, 0, 0);
    this.root.visible = true;
  }

  hit(): void {
    this.flinch = 1;
  }

  update(dt: number, s: PoseInput): void {
    const b = this.bones;
    this.flinch = damp(this.flinch, 0, 9, dt);
    if (this.dying > 0) {
      this.dying += dt;
      const f = smoothstep(0, 0.55, this.dying);
      this.tilt.rotation.x = this.fallSide * f * (Math.PI / 2) * 0.97;
      this.tilt.rotation.z = Math.sin(f * 2) * 0.15;
      this.tilt.position.y = f * 0.13 - smoothstep(4, 6, this.dying) * 0.6;
      b.thighL.rotation.x = f * 0.5;
      b.shinL.rotation.x = -f * 0.9;
      b.thighR.rotation.x = f * 0.15;
      b.shinR.rotation.x = -f * 0.3;
      b.head.rotation.set(f * 0.3, f * 0.5, 0);
      return;
    }
    const zombieGait = this.isZombie;
    this.phase += dt * s.speed * (zombieGait ? 2.7 : 2.25);
    const stride = clamp(s.speed / 4.5, 0, 1) * (s.forward < -0.2 ? -1 : 1);
    const swing = Math.sin(this.phase);
    const amp = zombieGait ? 0.35 + Math.abs(stride) * 0.5 : 0.85;
    const walk = s.speed > 0.15 ? 1 : 0;
    const c = s.crouch;
    for (const [side, thigh, shin] of [[1, b.thighL, b.shinL], [-1, b.thighR, b.shinR]] as const) {
      const k = swing * side * amp * (zombieGait ? walk : stride);
      const lift = Math.max(0, Math.cos(this.phase) * side) * (zombieGait ? 0.5 * walk : Math.abs(stride));
      thigh.rotation.x = k + c * (1.15 + side * 0.25);
      shin.rotation.x = -lift * 1.1 - 0.08 - c * (1.95 + side * 0.1);
    }
    b.hips.position.y = REST.hips.at[1] - c * 0.38 - Math.abs(swing) * 0.03 * Math.abs(stride);
    if (zombieGait) {
      this.lean = damp(this.lean, 0.16 + Math.abs(stride) * 0.22, 6, dt);
      const reach = s.attack > 0 ? Math.sin(s.attack * Math.PI) : 0;
      b.spine.rotation.set(-this.lean - reach * 0.35 + this.flinch * 0.5, Math.sin(this.phase * 0.5) * 0.16, Math.sin(this.phase) * 0.09);
      b.head.rotation.set(0.15 + this.flinch * 0.5, Math.sin(this.phase * 0.37) * 0.2, 0.18);
      b.armL.rotation.set(-0.1 + Math.sin(this.phase * 0.8) * 0.16 + reach * 1.15, 0, 0);
      b.armR.rotation.set(-0.35 + Math.sin(this.phase * 0.8 + 2) * 0.2 + reach * 0.85, 0, 0);
    } else {
      b.spine.rotation.set(s.pitch * 0.85 - Math.abs(stride) * 0.1 - c * 0.15 + this.flinch * 0.22, swing * 0.06 * stride, 0);
      b.head.rotation.set(s.pitch * 0.1 + Math.abs(stride) * 0.1 + c * 0.15, 0, 0);
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    this.root.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh) o.skeleton.dispose();
    });
  }
}
