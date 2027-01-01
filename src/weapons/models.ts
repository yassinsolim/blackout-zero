import * as THREE from 'three';
import { GeoBatch } from '../engine/geo';
import { mulberry32 } from '../engine/math';
import { paint } from '../engine/textures';
import { camoMaterials } from './camoMaterials';
import type { CamoId } from './camos';
import type { WeaponId } from './defs';

type V3 = readonly [number, number, number];
type Finish = 'metal' | 'polymer' | 'cloth' | 'glow';
/** Parts that animate on their own. */
export type Joint = 'body' | 'mag' | 'bolt' | 'pump' | 'handL' | 'handR';

export interface WeaponModel {
  root: THREE.Group;
  joints: Partial<Record<Joint, THREE.Group>>;
  /** Point the eye lines up with when aiming. */
  sight: THREE.Vector3;
  muzzle: THREE.Vector3;
  eject: THREE.Vector3;
  hip: THREE.Vector3;
  /** Distance from the eye to the sight when aiming. */
  eyeRelief: number;
}

const BLACK = 0x1b1d20;
const DARK = 0x292c30;
const STEEL = 0x555b61;
const TAN = 0x8a7454;
const OLIVE = 0x525840;
const GLOVE = 0x23262a;
const KNUCKLE = 0x3d4349;
const SLEEVE = 0x4c543f;

let finishes: Record<Finish, THREE.Material> | null = null;
let upgradedFinishes: Record<Finish, THREE.Material> | null = null;

/** Fine grain shared by every gun part. */
function grain(): THREE.CanvasTexture {
  const t = paint(256, 256, (c) => {
    const img = c.createImageData(256, 256);
    const rng = mulberry32(9);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 168 + rng() * 70;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    c.putImageData(img, 0, 0);
    c.globalAlpha = 0.25;
    for (let i = 0; i < 60; i++) {
      c.strokeStyle = rng() > 0.5 ? '#fff' : '#666';
      c.beginPath();
      const x = rng() * 256;
      const y = rng() * 256;
      c.moveTo(x, y);
      c.lineTo(x + rng() * 40 - 20, y + rng() * 12 - 6);
      c.stroke();
    }
  });
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function materials(upgraded: boolean): Record<Finish, THREE.Material> {
  if (!finishes) {
    const map = grain();
    finishes = {
      metal: new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.85, roughness: 0.42, roughnessMap: map }),
      polymer: new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.05, roughness: 0.78, roughnessMap: map, bumpMap: map, bumpScale: 0.15 }),
      cloth: new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.95, bumpMap: map, bumpScale: 0.6 }),
      glow: new THREE.MeshBasicMaterial({ vertexColors: true }),
    };
  }
  if (!upgraded) return finishes;
  if (!upgradedFinishes) {
    const camo = paint(256, 256, (c) => {
      c.fillStyle = '#05030d';
      c.fillRect(0, 0, 256, 256);
      const rng = mulberry32(21);
      c.lineWidth = 2.5;
      for (let i = 0; i < 46; i++) {
        c.strokeStyle = ['#7a2cff', '#19e6ff', '#ff2fd0'][i % 3];
        c.beginPath();
        let x = rng() * 256;
        let y = rng() * 256;
        c.moveTo(x, y);
        for (let k = 0; k < 5; k++) c.lineTo((x += rng() * 50 - 25), (y += rng() * 50 - 25));
        c.stroke();
      }
    });
    const base = { vertexColors: true, emissiveMap: camo, emissive: 0xffffff, emissiveIntensity: 0.9 };
    upgradedFinishes = {
      metal: new THREE.MeshStandardMaterial({ ...base, color: 0x9a80ff, metalness: 0.95, roughness: 0.25 }),
      polymer: new THREE.MeshStandardMaterial({ ...base, color: 0x7766cc, metalness: 0.5, roughness: 0.4 }),
      cloth: finishes.cloth,
      glow: finishes.glow,
    };
  }
  return upgradedFinishes;
}

/** Repeats per metre of the camo patterns. */
const PATTERN_SCALE = 7;

/** Box projection in metres, so a camo has the same grain on a bolt and on a stock. */
function patternUv(geo: THREE.BufferGeometry): THREE.BufferAttribute {
  const { position: p, normal: n } = geo.attributes;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const nx = Math.abs(n.getX(i));
    const ny = Math.abs(n.getY(i));
    const nz = Math.abs(n.getZ(i));
    const front = nz > nx && nz > ny;
    uv[i * 2] = (front ? p.getX(i) : p.getZ(i)) * PATTERN_SCALE;
    uv[i * 2 + 1] = (!front && ny > nx ? p.getX(i) : p.getY(i)) * PATTERN_SCALE;
  }
  return new THREE.BufferAttribute(uv, 2);
}

/** Puts a camo on a built gun. Hands, sights and glowing parts keep their own look. */
export function paintWeapon(model: WeaponModel, camo: CamoId): void {
  const mats = camo === 'factory' ? materials(false) : camoMaterials(camo);
  model.root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const { finish } = o.userData;
    if (finish === 'metal' || finish === 'polymer') o.material = mats[finish as 'metal' | 'polymer'];
  });
}

class Kit {
  private readonly batches = new Map<Joint, Map<Finish, GeoBatch>>();
  readonly pivots = new Map<Joint, V3>();

  on(joint: Joint, finish: Finish): GeoBatch {
    let set = this.batches.get(joint);
    if (!set) this.batches.set(joint, (set = new Map()));
    let batch = set.get(finish);
    if (!batch) set.set(finish, (batch = new GeoBatch()));
    return batch;
  }

  /** Right hand on the grip, or left hand under the fore-end. */
  hand(side: 'R' | 'L', at: V3, style: 'grip' | 'support' | 'pistol'): void {
    const c = this.on(side === 'R' ? 'handR' : 'handL', 'cloth');
    const s = side === 'R' ? 1 : -1;
    const [x, y, z] = at;
    if (style === 'grip' || style === 'pistol') {
      c.box(0.036, 0.088, 0.055, [x + s * 0.03, y - 0.005, z + 0.018], GLOVE, [-0.3, 0, 0], 0.014);
      for (let i = 0; i < 3; i++) {
        const fy = y + 0.02 - i * 0.024;
        c.limb([x + s * 0.036, fy, z - 0.005], [x + s * 0.026, fy, z - 0.036], 0.0125, 0.0115, GLOVE, 8);
        c.limb([x + s * 0.026, fy, z - 0.036], [x - s * 0.02, fy, z - 0.034], 0.0115, 0.0105, GLOVE, 8);
      }
      if (side === 'R') c.limb([x + 0.036, y + 0.045, z - 0.005], [x + 0.021, y + 0.05, z - 0.065], 0.0115, 0.0095, GLOVE, 8);
      c.limb([x + s * 0.022, y + 0.045, z + 0.03], [x - s * 0.022, y + 0.047, z - 0.008], 0.0125, 0.0105, GLOVE, 8);
      c.limb([x + s * 0.036, y - 0.02, z + 0.045], [x + s * 0.062, y - 0.06, z + 0.11], 0.031, 0.034, GLOVE);
      c.limb([x + s * 0.064, y - 0.063, z + 0.115], [x + s * 0.17, y - 0.24, z + 0.4], 0.042, 0.062, SLEEVE, 12);
      c.box(0.03, 0.02, 0.028, [x + s * 0.05, y + 0.012, z + 0.02], KNUCKLE, [-0.3, 0, 0]);
    } else {
      // Palm up under the fore-end with the fingers wrapped over the far side.
      c.box(0.062, 0.026, 0.085, [x, y - 0.018, z], GLOVE, [0, 0, 0.1], 0.011);
      for (let i = 0; i < 4; i++) {
        const fz = z - 0.033 + i * 0.022;
        c.limb([x + 0.026, y - 0.016, fz], [x + 0.036, y + 0.013, fz], 0.0115, 0.0105, GLOVE, 8);
        c.limb([x + 0.036, y + 0.013, fz], [x + 0.027, y + 0.034, fz], 0.0105, 0.009, GLOVE, 8);
      }
      c.limb([x - 0.03, y - 0.012, z + 0.022], [x - 0.035, y + 0.028, z - 0.012], 0.0135, 0.0105, GLOVE, 8);
      c.limb([x - 0.02, y - 0.03, z + 0.03], [x - 0.06, y - 0.075, z + 0.09], 0.031, 0.034, GLOVE);
      c.limb([x - 0.062, y - 0.078, z + 0.093], [x - 0.2, y - 0.26, z + 0.36], 0.042, 0.062, SLEEVE, 12);
      c.box(0.05, 0.012, 0.03, [x - 0.012, y - 0.035, z], KNUCKLE);
    }
  }

  rail(y: number, from: number, to: number, x = 0, side = false): void {
    const m = this.on('body', 'metal');
    for (let z = from; z > to; z -= 0.0115) {
      if (side) m.sharp(0.006, 0.02, 0.0062, [x, y, z], DARK);
      else m.sharp(0.021, 0.006, 0.0062, [x, y, z], DARK);
    }
  }

  finish(opts: Omit<WeaponModel, 'root' | 'joints'>, hands: boolean, upgraded: boolean): WeaponModel {
    const mats = materials(upgraded);
    const root = new THREE.Group();
    const joints: WeaponModel['joints'] = {};
    for (const [joint, set] of this.batches) {
      if (!hands && (joint === 'handL' || joint === 'handR')) continue;
      const g = new THREE.Group();
      const pivot = this.pivots.get(joint) ?? [0, 0, 0];
      g.position.set(...pivot);
      g.userData.rest = g.position.clone();
      for (const [finish, batch] of set) {
        const geo = batch.build().translate(-pivot[0], -pivot[1], -pivot[2]);
        geo.setAttribute('uv1', patternUv(geo));
        const mesh = new THREE.Mesh(geo, mats[finish]);
        mesh.userData.finish = finish;
        mesh.frustumCulled = false;
        g.add(mesh);
      }
      joints[joint] = g;
      root.add(g);
    }
    return { root, joints, ...opts };
  }
}

const HOLO_RETICLE = (): THREE.Texture =>
  paint(128, 128, (c) => {
    c.strokeStyle = c.fillStyle = '#ff3a1e';
    c.shadowColor = '#ff2200';
    c.shadowBlur = 8;
    c.lineWidth = 4;
    c.beginPath();
    c.arc(64, 64, 38, 0, 7);
    c.stroke();
    c.beginPath();
    c.arc(64, 64, 4, 0, 7);
    c.fill();
    for (const [x, y, w, h] of [[62, 14, 4, 14], [62, 100, 4, 14], [14, 62, 14, 4], [100, 62, 14, 4]]) c.fillRect(x, y, w, h);
  });
let holoMaterial: THREE.MeshBasicMaterial | null = null;
let glassMaterial: THREE.MeshStandardMaterial | null = null;

function holo(model: WeaponModel, size: number): void {
  holoMaterial ??= new THREE.MeshBasicMaterial({
    map: HOLO_RETICLE(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(2.2, 2.2, 2.2),
  });
  glassMaterial ??= new THREE.MeshStandardMaterial({
    color: 0x5f8f9f, transparent: true, opacity: 0.13, roughness: 0.05, metalness: 0.6, depthWrite: false,
  });
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(size * 1.25, size * 1.15), glassMaterial);
  const dot = new THREE.Mesh(new THREE.PlaneGeometry(size * 0.72, size * 0.72), holoMaterial);
  glass.position.copy(model.sight);
  dot.position.copy(model.sight);
  dot.position.z += 0.001;
  dot.renderOrder = 2;
  model.joints.body!.add(glass, dot);
}

function m416(hands: boolean, up: boolean): WeaponModel {
  const k = new Kit();
  const m = k.on('body', 'metal');
  const p = k.on('body', 'polymer');
  m.box(0.041, 0.052, 0.19, [0, 0.014, -0.05], DARK);
  m.box(0.045, 0.048, 0.25, [0, 0.06, -0.065], BLACK);
  m.box(0.026, 0.01, 0.25, [0, 0.087, -0.065], DARK);
  k.rail(0.094, 0.055, -0.41);
  p.box(0.05, 0.056, 0.235, [0, 0.058, -0.3], TAN, undefined, 0.01);
  m.box(0.026, 0.01, 0.235, [0, 0.087, -0.3], DARK);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 5; i++) m.sharp(0.004, 0.018, 0.03, [s * 0.0245, 0.058, -0.212 - i * 0.043], 0x0c0d0e);
    for (let i = 0; i < 5; i++) m.sharp(0.02, 0.004, 0.03, [s * 0.012, 0.0295, -0.212 - i * 0.043], 0x0c0d0e);
  }
  m.tube(0.0095, 0.0105, 0.17, [0, 0.06, -0.49], STEEL);
  m.tube(0.015, 0.015, 0.055, [0, 0.06, -0.59], BLACK, 12);
  for (let i = 0; i < 3; i++) m.sharp(0.032, 0.006, 0.007, [0, 0.06, -0.575 - i * 0.014], 0x08090a);
  m.box(0.016, 0.03, 0.022, [0, 0.085, -0.405], DARK); // gas block
  // Ejection port, forward assist, pins, selector
  m.sharp(0.003, 0.018, 0.055, [0.0235, 0.065, -0.07], 0x0b0c0d);
  m.tube(0.009, 0.009, 0.02, [0.026, 0.052, 0.005], DARK, 10);
  for (const [y, z] of [[0.03, -0.125], [0.03, 0.02], [0.006, 0.005]]) m.add(new THREE.CylinderGeometry(0.0045, 0.0045, 0.045, 10), [0, y, z], STEEL, [0, 0, Math.PI / 2]);
  m.sharp(0.004, 0.006, 0.02, [-0.023, 0.018, 0.012], STEEL, [0.5, 0, 0]);
  m.box(0.05, 0.012, 0.02, [0, 0.077, 0.064], DARK);
  // Stock
  m.tube(0.0145, 0.0145, 0.13, [0, 0.05, 0.12], DARK);
  p.box(0.034, 0.062, 0.115, [0, 0.042, 0.19], TAN, undefined, 0.01);
  p.box(0.03, 0.05, 0.07, [0, 0.008, 0.212], TAN, [0.45, 0, 0], 0.01);
  p.box(0.036, 0.115, 0.018, [0, 0.022, 0.255], BLACK);
  // Grip and guard
  p.box(0.032, 0.098, 0.044, [0, -0.05, 0.038], TAN, [-0.32, 0, 0], 0.011);
  m.sharp(0.01, 0.004, 0.062, [0, -0.034, -0.012], DARK);
  m.sharp(0.01, 0.028, 0.004, [0, -0.02, -0.044], DARK);
  m.box(0.006, 0.024, 0.006, [0, -0.016, -0.01], STEEL, [0.25, 0, 0]);
  p.box(0.022, 0.05, 0.03, [0, 0.005, -0.35], BLACK, [0.35, 0, 0], 0.008); // angled foregrip
  // Holographic sight
  const sz = -0.05;
  m.box(0.036, 0.015, 0.075, [0, 0.102, sz + 0.005], BLACK);
  m.box(0.0055, 0.044, 0.05, [-0.0235, 0.129, sz], BLACK);
  m.box(0.0055, 0.044, 0.05, [0.0235, 0.129, sz], BLACK);
  m.box(0.053, 0.0055, 0.05, [0, 0.153, sz], BLACK);
  m.tube(0.0045, 0.0045, 0.008, [0.029, 0.11, sz], STEEL, 8);
  const mag = k.on('mag', 'polymer');
  for (let i = 0; i < 4; i++) mag.box(0.025, 0.04, 0.058, [0, -0.022 - i * 0.033, -0.088 - i * i * 0.0035], i === 3 ? BLACK : 0x33373b, [i * 0.09, 0, 0], 0.005);
  for (let i = 0; i < 3; i++) mag.sharp(0.027, 0.003, 0.045, [0, -0.045 - i * 0.03, -0.09 - i * i * 0.004], BLACK);
  const bolt = k.on('bolt', 'metal');
  bolt.sharp(0.004, 0.014, 0.03, [0.0238, 0.065, -0.075], STEEL);
  k.hand('R', [0, -0.045, 0.036], 'grip');
  k.hand('L', [0, 0.028, -0.3], 'support');
  const model = k.finish({
    sight: new THREE.Vector3(0, 0.128, sz), muzzle: new THREE.Vector3(0, 0.06, -0.63), eject: new THREE.Vector3(0.03, 0.066, -0.07),
    hip: new THREE.Vector3(0.115, -0.165, -0.3), eyeRelief: 0.17,
  }, hands, up);
  holo(model, 0.04);
  return model;
}

function vx7(hands: boolean, up: boolean): WeaponModel {
  const k = new Kit();
  const m = k.on('body', 'metal');
  const p = k.on('body', 'polymer');
  p.box(0.046, 0.072, 0.26, [0, 0.045, -0.07], 0x2b3036, undefined, 0.013);
  m.box(0.038, 0.016, 0.25, [0, 0.087, -0.07], BLACK);
  k.rail(0.098, 0.045, -0.19);
  p.box(0.044, 0.056, 0.1, [0, 0.047, -0.235], BLACK, undefined, 0.012);
  // Vented shroud over a short barrel
  m.tube(0.018, 0.018, 0.1, [0, 0.053, -0.325], DARK, 12);
  for (let i = 0; i < 4; i++)
    for (const r of [0, Math.PI / 2]) m.sharp(0.038, 0.008, 0.012, [0, 0.053, -0.293 - i * 0.02], 0x0a0b0c, [0, 0, r]);
  m.tube(0.0125, 0.0125, 0.03, [0, 0.053, -0.385], STEEL, 12);
  // Accent strips
  for (const s of [-1, 1]) {
    m.sharp(0.002, 0.007, 0.15, [s * 0.0236, 0.06, -0.08], 0xc2541f);
    for (let i = 0; i < 4; i++) m.sharp(0.002, 0.022, 0.006, [s * 0.0225, 0.046, -0.205 - i * 0.017], STEEL);
  }
  m.sharp(0.003, 0.018, 0.05, [0.0232, 0.074, -0.06], 0x0b0c0d);
  // Folding wire stock
  for (const s of [-1, 1]) m.limb([s * 0.018, 0.06, 0.055], [s * 0.018, 0.045, 0.2], 0.005, 0.005, STEEL, 8);
  p.box(0.046, 0.085, 0.016, [0, 0.025, 0.206], BLACK);
  p.box(0.031, 0.1, 0.045, [0, -0.045, 0.03], 0x2b3036, [-0.25, 0, 0], 0.012);
  m.sharp(0.01, 0.004, 0.07, [0, -0.025, -0.022], DARK);
  m.sharp(0.01, 0.03, 0.004, [0, -0.01, -0.058], DARK);
  m.box(0.006, 0.022, 0.006, [0, -0.008, -0.014], STEEL, [0.25, 0, 0]);
  p.box(0.026, 0.07, 0.03, [0, -0.012, -0.245], BLACK, [0.12, 0, 0], 0.01);
  // Ghost ring and post
  m.add(new THREE.TorusGeometry(0.0115, 0.0025, 8, 20), [0, 0.122, 0.02], BLACK);
  m.box(0.01, 0.016, 0.01, [0, 0.104, 0.02], BLACK);
  m.box(0.0035, 0.024, 0.004, [0, 0.11, -0.175], BLACK);
  k.on('body', 'glow').ball(0.0024, [0, 0.1222, -0.1735], 0x66ff55);
  for (const s of [-1, 1]) m.sharp(0.003, 0.026, 0.01, [s * 0.012, 0.111, -0.175], BLACK, [0, 0, -s * 0.2]);
  const mag = k.on('mag', 'polymer');
  mag.box(0.023, 0.17, 0.038, [0, -0.06, -0.115], 0x33373b, [0.06, 0, 0], 0.005);
  mag.box(0.028, 0.014, 0.045, [0, -0.146, -0.12], BLACK, [0.06, 0, 0]);
  for (let i = 0; i < 5; i++) mag.sharp(0.024, 0.005, 0.012, [0, -0.035 - i * 0.022, -0.105], 0xb08a3c);
  const bolt = k.on('bolt', 'metal');
  bolt.tube(0.005, 0.005, 0.03, [-0.027, 0.08, -0.13], STEEL, 8);
  bolt.ball(0.008, [-0.034, 0.08, -0.13], DARK);
  k.hand('R', [0, -0.042, 0.03], 'grip');
  k.hand('L', [0, 0.02, -0.235], 'support');
  return k.finish({
    sight: new THREE.Vector3(0, 0.122, 0.02), muzzle: new THREE.Vector3(0, 0.053, -0.42), eject: new THREE.Vector3(0.03, 0.075, -0.06),
    hip: new THREE.Vector3(0.11, -0.16, -0.27), eyeRelief: 0.2,
  }, hands, up);
}

function m870(hands: boolean, up: boolean): WeaponModel {
  const k = new Kit();
  const m = k.on('body', 'metal');
  const p = k.on('body', 'polymer');
  m.box(0.042, 0.07, 0.2, [0, 0.04, -0.06], 0x2f3236, undefined, 0.012);
  m.tube(0.0125, 0.0135, 0.5, [0, 0.062, -0.41], DARK);
  m.tube(0.0155, 0.0155, 0.018, [0, 0.062, -0.655], STEEL);
  m.tube(0.0125, 0.0125, 0.36, [0, 0.028, -0.34], BLACK);
  m.tube(0.0145, 0.0145, 0.03, [0, 0.028, -0.53], STEEL);
  m.box(0.02, 0.05, 0.014, [0, 0.045, -0.5], BLACK);
  for (let i = 0; i < 9; i++) m.sharp(0.011, 0.004, 0.03, [0, 0.0795, -0.19 - i * 0.05], BLACK);
  m.sharp(0.003, 0.026, 0.07, [0.0215, 0.046, -0.08], 0x0b0c0d);
  m.sharp(0.024, 0.003, 0.075, [0, 0.0045, -0.08], 0x0b0c0d);
  // Side saddle with shells
  for (let i = 0; i < 5; i++) {
    m.add(new THREE.CylinderGeometry(0.0085, 0.0085, 0.045, 10), [-0.03, 0.045, -0.135 + i * 0.022], 0xa3231b);
    m.add(new THREE.CylinderGeometry(0.0088, 0.0088, 0.012, 10), [-0.03, 0.018, -0.135 + i * 0.022], 0xc39a45);
  }
  p.box(0.004, 0.022, 0.12, [-0.0235, 0.046, -0.09], BLACK);
  // Stock and grip
  p.box(0.036, 0.055, 0.11, [0, 0.024, 0.085], OLIVE, [0.18, 0, 0], 0.014);
  p.box(0.037, 0.09, 0.17, [0, -0.004, 0.2], OLIVE, [0.12, 0, 0], 0.015);
  p.box(0.038, 0.112, 0.02, [0, -0.014, 0.29], BLACK, [0.05, 0, 0]);
  p.box(0.033, 0.09, 0.045, [0, -0.035, 0.05], OLIVE, [-0.5, 0, 0], 0.013);
  m.sharp(0.01, 0.004, 0.065, [0, -0.032, -0.012], DARK);
  m.sharp(0.01, 0.034, 0.004, [0, -0.016, -0.045], DARK);
  m.box(0.006, 0.024, 0.006, [0, -0.012, -0.008], STEEL, [0.25, 0, 0]);
  // Ghost ring rear, bead front
  m.box(0.018, 0.012, 0.016, [0, 0.081, 0.0], BLACK);
  m.add(new THREE.TorusGeometry(0.0115, 0.0025, 8, 20), [0, 0.098, 0], BLACK);
  m.box(0.0035, 0.022, 0.006, [0, 0.085, -0.63], BLACK);
  k.on('body', 'glow').ball(0.0035, [0, 0.098, -0.628], 0xff7a2a);
  const pump = k.on('pump', 'polymer');
  pump.box(0.046, 0.046, 0.15, [0, 0.03, -0.33], OLIVE, undefined, 0.014);
  for (let i = 0; i < 7; i++) pump.box(0.05, 0.034, 0.008, [0, 0.027, -0.275 - i * 0.018], 0x3d4230, undefined, 0.003);
  const shell = k.on('mag', 'polymer');
  shell.tube(0.0088, 0.0088, 0.05, [0, -0.012, -0.08], 0xa3231b, 10);
  shell.tube(0.009, 0.009, 0.012, [0, -0.012, -0.053], 0xc39a45, 10);
  k.hand('R', [0, -0.03, 0.045], 'grip');
  k.hand('L', [0, 0.01, -0.33], 'support');
  return k.finish({
    sight: new THREE.Vector3(0, 0.098, 0), muzzle: new THREE.Vector3(0, 0.062, -0.68), eject: new THREE.Vector3(0.028, 0.05, -0.08),
    hip: new THREE.Vector3(0.12, -0.155, -0.28), eyeRelief: 0.18,
  }, hands, up);
}

function ax50(hands: boolean, up: boolean): WeaponModel {
  const k = new Kit();
  const m = k.on('body', 'metal');
  const p = k.on('body', 'polymer');
  p.box(0.048, 0.056, 0.42, [0, 0.03, -0.14], 0x5b5a48, undefined, 0.01);
  m.box(0.036, 0.036, 0.3, [0, 0.07, -0.08], BLACK, undefined, 0.012);
  m.tube(0.0115, 0.0165, 0.6, [0, 0.07, -0.52], DARK, 16);
  for (let i = 0; i < 6; i++) m.add(new THREE.BoxGeometry(0.003, 0.03, 0.34), [0, 0.07, -0.43], 0x0d0e10, [0, 0, (i * Math.PI) / 3]);
  m.box(0.042, 0.03, 0.07, [0, 0.07, -0.85], BLACK, undefined, 0.006);
  for (let i = 0; i < 3; i++) m.sharp(0.046, 0.014, 0.009, [0, 0.07, -0.832 - i * 0.02], 0x070808);
  for (const s of [-1, 1]) for (let i = 0; i < 6; i++) m.sharp(0.003, 0.018, 0.022, [s * 0.0235, 0.034, -0.16 - i * 0.032], 0x15160f);
  // Scope
  m.tube(0.0155, 0.0155, 0.2, [0, 0.135, -0.09], BLACK, 20);
  m.tube(0.027, 0.0165, 0.07, [0, 0.135, -0.22], BLACK, 20);
  m.tube(0.027, 0.027, 0.03, [0, 0.135, -0.268], BLACK, 20);
  m.tube(0.0165, 0.022, 0.04, [0, 0.135, 0.025], BLACK, 20);
  m.add(new THREE.CylinderGeometry(0.0105, 0.0105, 0.03, 14), [0, 0.158, -0.09], DARK);
  m.add(new THREE.CylinderGeometry(0.0105, 0.0105, 0.03, 14), [0.023, 0.135, -0.09], DARK, [0, 0, Math.PI / 2]);
  for (const z of [-0.14, -0.035]) m.box(0.038, 0.04, 0.018, [0, 0.11, z], DARK);
  k.on('body', 'glow').add(new THREE.CircleGeometry(0.0235, 24), [0, 0.135, -0.284], 0x2c5f8f, [0, Math.PI, 0]);
  // Skeleton stock
  p.box(0.034, 0.03, 0.2, [0, 0.055, 0.17], 0x5b5a48, undefined, 0.01);
  p.box(0.034, 0.026, 0.17, [0, -0.02, 0.19], 0x5b5a48, [0.12, 0, 0], 0.01);
  p.box(0.038, 0.022, 0.12, [0, 0.082, 0.17], BLACK);
  p.box(0.04, 0.135, 0.022, [0, 0.01, 0.28], BLACK);
  p.box(0.034, 0.1, 0.046, [0, -0.045, 0.05], 0x5b5a48, [-0.25, 0, 0], 0.012);
  m.sharp(0.01, 0.004, 0.065, [0, -0.034, -0.008], DARK);
  m.sharp(0.01, 0.034, 0.004, [0, -0.018, -0.04], DARK);
  m.box(0.006, 0.024, 0.006, [0, -0.014, -0.004], STEEL, [0.25, 0, 0]);
  // Folded bipod
  for (const s of [-1, 1]) m.limb([s * 0.022, 0.006, -0.33], [s * 0.026, -0.004, -0.12], 0.006, 0.005, DARK, 8);
  const mag = k.on('mag', 'metal');
  mag.box(0.032, 0.075, 0.1, [0, -0.028, -0.105], DARK, undefined, 0.006);
  mag.box(0.036, 0.01, 0.106, [0, -0.066, -0.105], BLACK);
  const bolt = k.on('bolt', 'metal');
  k.pivots.set('bolt', [0, 0.07, 0.03]);
  bolt.tube(0.0095, 0.0095, 0.1, [0, 0.07, 0.02], 0xa9afb4, 14);
  bolt.limb([0.008, 0.07, 0.04], [0.052, 0.05, 0.045], 0.0055, 0.005, 0xa9afb4, 8);
  bolt.ball(0.0115, [0.057, 0.047, 0.046], BLACK);
  k.hand('R', [0, -0.042, 0.048], 'grip');
  k.hand('L', [0, 0.004, -0.25], 'support');
  return k.finish({
    sight: new THREE.Vector3(0, 0.135, 0.03), muzzle: new THREE.Vector3(0, 0.07, -0.9), eject: new THREE.Vector3(0.028, 0.075, -0.03),
    hip: new THREE.Vector3(0.125, -0.185, -0.3), eyeRelief: 0.12,
  }, hands, up);
}

function usp45(hands: boolean, up: boolean): WeaponModel {
  const k = new Kit();
  const m = k.on('body', 'metal');
  const p = k.on('body', 'polymer');
  p.box(0.029, 0.026, 0.15, [0, 0.022, -0.05], 0x2a2d31, undefined, 0.006);
  p.box(0.03, 0.105, 0.05, [0, -0.04, 0.03], 0x2a2d31, [-0.22, 0, 0], 0.011);
  for (let i = 0; i < 6; i++) p.sharp(0.0315, 0.003, 0.034, [0, -0.015 - i * 0.012, 0.026 + i * 0.0027], 0x191b1d, [-0.22, 0, 0]);
  m.sharp(0.009, 0.0045, 0.055, [0, -0.024, -0.028], DARK);
  m.sharp(0.009, 0.034, 0.0045, [0, -0.008, -0.056], DARK);
  m.box(0.006, 0.022, 0.006, [0, -0.004, -0.024], STEEL, [0.25, 0, 0]);
  m.tube(0.0075, 0.0075, 0.02, [0, 0.05, -0.135], STEEL, 12);
  // Weapon light
  p.box(0.022, 0.024, 0.045, [0, -0.001, -0.09], BLACK, undefined, 0.006);
  k.on('body', 'glow').add(new THREE.CircleGeometry(0.008, 16), [0, -0.001, -0.1131], 0xe8f2ff, [0, Math.PI, 0]);
  const slide = k.on('bolt', 'metal');
  slide.box(0.028, 0.032, 0.185, [0, 0.05, -0.04], 0x3a3e43, undefined, 0.005);
  for (const s of [-1, 1]) for (let i = 0; i < 6; i++) slide.sharp(0.0015, 0.022, 0.0035, [s * 0.0143, 0.05, 0.016 + i * 0.006], 0x101214);
  slide.sharp(0.003, 0.014, 0.04, [0.0135, 0.058, -0.035], 0x0b0c0d);
  slide.box(0.0035, 0.01, 0.006, [0, 0.0705, -0.122], BLACK);
  for (const s of [-1, 1]) slide.box(0.007, 0.01, 0.008, [s * 0.0075, 0.0705, 0.045], BLACK);
  const dots = k.on('bolt', 'glow');
  dots.ball(0.0014, [0, 0.0725, -0.1185], 0x7dff66);
  for (const s of [-1, 1]) dots.ball(0.0014, [s * 0.0075, 0.0725, 0.0495], 0x7dff66);
  const mag = k.on('mag', 'metal');
  mag.box(0.022, 0.1, 0.036, [0, -0.045, 0.031], DARK, [-0.22, 0, 0]);
  mag.box(0.03, 0.01, 0.052, [0, -0.096, 0.042], BLACK, [-0.22, 0, 0]);
  k.hand('R', [0, -0.03, 0.026], 'pistol');
  k.hand('L', [0, -0.045, 0.02], 'pistol');
  return k.finish({
    sight: new THREE.Vector3(0, 0.0745, 0.045), muzzle: new THREE.Vector3(0, 0.05, -0.16), eject: new THREE.Vector3(0.02, 0.065, -0.035),
    hip: new THREE.Vector3(0.1, -0.13, -0.34), eyeRelief: 0.33,
  }, hands, up);
}

const BUILDERS: Record<WeaponId, (hands: boolean, upgraded: boolean) => WeaponModel> = { m416, vx7, m870, ax50, usp45 };

/** `hands` adds gloved arms for the first-person view; leave it out for display models. */
export const buildWeapon = (id: WeaponId, hands: boolean, upgraded = false): WeaponModel => BUILDERS[id](hands, upgraded);

export function disposeModel(root: THREE.Object3D): void {
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) (o.geometry as THREE.BufferGeometry).dispose();
  });
}
