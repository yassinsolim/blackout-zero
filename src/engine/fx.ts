import * as THREE from 'three';
import { clamp, type Vec3 } from './math';
import { RingPool } from './pool';
import { paint } from './textures';
import { rayBox, type CollisionWorld } from '../physics/collision';

/**
 * GPU particles. The CPU writes a particle once, when it spawns; the vertex shader does the rest.
 */
class Particles {
  readonly points: THREE.Points;
  private head = 0;
  private readonly attrs: THREE.BufferAttribute[];
  private readonly uniforms: { time: THREE.IUniform<number>; scale: THREE.IUniform<number> };

  constructor(
    private readonly capacity: number,
    additive: boolean,
  ) {
    const g = new THREE.BufferGeometry();
    const make = (name: string, size: number): THREE.BufferAttribute => {
      const a = new THREE.BufferAttribute(new Float32Array(capacity * size), size).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(name, a);
      return a;
    };
    // data: birth, life, size, gravity. tint.a is growth over life.
    this.attrs = [make('position', 3), make('vel', 3), make('data', 4), make('tint', 4)];
    for (let i = 0; i < capacity; i++) this.attrs[2].setXYZW(i, -100, 0.01, 0, 0);
    this.uniforms = { time: { value: 0 }, scale: { value: 500 } };
    this.points = new THREE.Points(
      g,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        uniforms: this.uniforms,
        vertexShader: `attribute vec3 vel; attribute vec4 data, tint; uniform float time, scale; varying vec4 c;
          void main(){
            float t = time - data.x; float k = t / data.y;
            if (k < 0. || k > 1.) { gl_Position = vec4(2.,2.,2.,1.); gl_PointSize = 0.; return; }
            float drag = (1. - exp(-t * 2.5)) / 2.5;
            vec3 p = position + vel * (data.w > 0. ? t : drag); p.y -= .5 * data.w * t * t;
            vec4 m = viewMatrix * vec4(p, 1.);
            c = vec4(tint.rgb, 1. - k * k);
            gl_PointSize = clamp(data.z * (1. + tint.a * k) * scale / -m.z, 1., 400.);
            gl_Position = projectionMatrix * m;
          }`,
        fragmentShader: `varying vec4 c; void main(){
            float d = length(gl_PointCoord - .5) * 2.; if (d > 1.) discard;
            float a = c.a * ${additive ? '(1. - d) * (1. - d)' : '(1. - d * d) * .55'};
            gl_FragColor = vec4(c.rgb, a);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.points.frustumCulled = false;
  }

  emit(p: Vec3, vx: number, vy: number, vz: number, life: number, size: number, gravity: number, r: number, g: number, b: number, grow = 0): void {
    const i = this.head;
    this.head = (i + 1) % this.capacity;
    this.attrs[0].setXYZ(i, p.x, p.y, p.z);
    this.attrs[1].setXYZ(i, vx, vy, vz);
    this.attrs[2].setXYZW(i, this.uniforms.time.value, life, size, gravity);
    this.attrs[3].setXYZW(i, r, g, b, grow);
    for (const a of this.attrs) {
      a.addUpdateRange(i * a.itemSize, a.itemSize);
      a.needsUpdate = true;
    }
  }

  update(time: number, scale: number): void {
    this.uniforms.time.value = time;
    this.uniforms.scale.value = scale;
  }
}

interface Casing {
  p: THREE.Vector3;
  v: THREE.Vector3;
  rot: THREE.Euler;
  spin: THREE.Vector3;
  life: number;
  floor: number;
  size: number;
}

interface Tracer {
  a: THREE.Vector3;
  d: THREE.Vector3;
  length: number;
  travelled: number;
  speed: number;
  width: number;
  on: boolean;
}

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);
const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const v = new THREE.Vector3();
const one = new THREE.Vector3();
const Z = new THREE.Vector3(0, 0, 1);
const tint = new THREE.Color();
const rnd = (k: number): number => (Math.random() - 0.5) * 2 * k;

export type ImpactKind = 'metal' | 'stone' | 'wood';

/** Every short-lived visual. All of it is pooled; nothing is allocated while shooting. */
export class Fx {
  readonly group = new THREE.Group();
  density = 1;
  private time = 0;
  private readonly sparks = new Particles(1400, true);
  private readonly smoke = new Particles(700, false);
  private readonly casings: RingPool<Casing>;
  private readonly casingMesh: THREE.InstancedMesh;
  private readonly tracers: RingPool<Tracer>;
  private readonly tracerMesh: THREE.InstancedMesh;
  private readonly decals: THREE.InstancedMesh;
  private decalHead = 0;
  private readonly flash = new THREE.PointLight(0xffa64d, 0, 14, 1.6);
  private readonly blast = new THREE.PointLight(0xff7a30, 0, 34, 1.4);
  private readonly rings: RingPool<{ mesh: THREE.Mesh; t: number }>;
  /** Called when a casing first lands. */
  onCasing: (p: Vec3) => void = () => {};

  constructor() {
    const instanced = (geo: THREE.BufferGeometry, mat: THREE.Material, n: number): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(geo, mat, n);
      mesh.frustumCulled = false;
      for (let i = 0; i < n; i++) mesh.setMatrixAt(i, HIDDEN);
      this.group.add(mesh);
      return mesh;
    };
    this.casings = new RingPool(48, () => ({
      p: new THREE.Vector3(), v: new THREE.Vector3(), rot: new THREE.Euler(), spin: new THREE.Vector3(), life: 0, floor: 0, size: 1,
    }));
    this.casingMesh = instanced(
      new THREE.CylinderGeometry(0.0055, 0.0062, 0.032, 8),
      new THREE.MeshStandardMaterial({ color: 0xd9a441, metalness: 1, roughness: 0.28 }),
      48,
    );
    this.tracers = new RingPool(72, () => ({
      a: new THREE.Vector3(), d: new THREE.Vector3(), length: 0, travelled: 0, speed: 0, width: 1, on: false,
    }));
    this.tracerMesh = instanced(
      new THREE.CylinderGeometry(1, 1, 1, 6, 1, true).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      72,
    );
    for (let i = 0; i < 72; i++) this.tracerMesh.setColorAt(i, tint.set(0xffffff));
    this.decals = instanced(
      new THREE.PlaneGeometry(0.11, 0.11),
      new THREE.MeshBasicMaterial({
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3,
        map: paint(64, 64, (c) => {
          const g = c.createRadialGradient(32, 32, 2, 32, 32, 30);
          g.addColorStop(0, 'rgba(0,0,0,1)');
          g.addColorStop(0.26, 'rgba(8,8,8,0.95)');
          g.addColorStop(0.36, 'rgba(95,90,84,0.6)');
          g.addColorStop(0.6, 'rgba(25,24,22,0.35)');
          g.addColorStop(1, 'rgba(0,0,0,0)');
          c.fillStyle = g;
          c.fillRect(0, 0, 64, 64);
        }),
      }),
      140,
    );
    this.decals.renderOrder = 2;
    this.rings = new RingPool(6, () => {
      const mesh = new THREE.Mesh(
        new THREE.RingGeometry(0.82, 1, 48).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 1.8, 0.9), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
      );
      mesh.visible = false;
      this.group.add(mesh);
      return { mesh, t: 1 };
    });
    this.group.add(this.sparks.points, this.smoke.points, this.flash, this.blast);
  }

  private count(n: number): number {
    return Math.max(1, Math.round(n * this.density));
  }

  muzzle(p: Vec3, color = 0xffa64d, power = 1): void {
    this.flash.position.set(p.x, p.y, p.z);
    this.flash.color.setHex(color);
    this.flash.intensity = Math.max(this.flash.intensity, 26 * power);
    this.smoke.emit(p, rnd(0.2), 0.4, rnd(0.2), 0.5, 0.07, 0, 0.35, 0.35, 0.36, 4);
  }

  /** Flash without the light, which belongs to the player's gun. */
  botFlash(p: Vec3): void {
    this.sparks.emit(p, 0, 0, 0, 0.06, 0.42, 0, 5, 3, 1.1);
  }

  splinters(p: Vec3): void {
    for (let i = this.count(10); i > 0; i--)
      this.smoke.emit(p, rnd(2), 1 + Math.random() * 2, rnd(2), 0.5 + Math.random() * 0.4, 0.05, 9, 0.34, 0.22, 0.12);
  }

  tracer(from: Vec3, to: Vec3, color: number, neon: boolean): void {
    const i = this.tracers.cursor;
    const t = this.tracers.next();
    t.a.set(from.x, from.y, from.z);
    t.d.set(to.x, to.y, to.z).sub(t.a);
    t.length = t.d.length();
    t.d.divideScalar(Math.max(t.length, 1e-4));
    t.travelled = 0;
    t.speed = neon ? 130 : 240;
    t.width = neon ? 0.02 : 0.008;
    t.on = t.length > 1.2;
    this.tracerMesh.setColorAt(i, tint.setHex(color).multiplyScalar(neon ? 4 : 2.2));
    this.tracerMesh.instanceColor!.needsUpdate = true;
    if (neon) {
      // A trail of plasma motes hangs in the air behind the shot.
      const n = Math.min(this.count(26), Math.ceil(t.length * 1.6));
      tint.setHex(color).multiplyScalar(1.6);
      for (let k = 0; k < n; k++) {
        v.copy(t.a).addScaledVector(t.d, ((k + Math.random()) / n) * t.length);
        this.sparks.emit(v, rnd(0.15), rnd(0.15), rnd(0.15), 0.25 + Math.random() * 0.4, 0.06, 0, tint.r, tint.g, tint.b);
      }
    }
  }

  casing(p: Vec3, dir: Vec3, floor: number, shell: boolean): void {
    const c = this.casings.next();
    c.p.set(p.x, p.y, p.z);
    c.v.set(dir.x * (2 + Math.random()) + rnd(0.25), 1.6 + Math.random() * 0.9, dir.z * (2 + Math.random()) + rnd(0.25));
    c.rot.set(rnd(3), rnd(3), Math.PI / 2);
    c.spin.set(rnd(22), rnd(22), rnd(22));
    c.life = 3.5;
    c.floor = floor + 0.008;
    c.size = shell ? 1.9 : 1;
  }

  impact(p: Vec3, n: Vec3, kind: ImpactKind, heavy = 1): void {
    const sparks = this.count((kind === 'metal' ? 11 : 5) * heavy);
    for (let i = 0; i < sparks; i++) {
      const s = 1.5 + Math.random() * 5;
      this.sparks.emit(p, n.x * s + rnd(2.2), n.y * s + rnd(2.2) + 1, n.z * s + rnd(2.2), 0.15 + Math.random() * 0.35, 0.028, 11, 3.4, 1.9, 0.7);
    }
    const shade = kind === 'wood' ? 0.3 : 0.42;
    for (let i = this.count(4); i > 0; i--)
      this.smoke.emit(p, n.x * 1.3 + rnd(0.5), n.y * 1.3 + rnd(0.5), n.z * 1.3 + rnd(0.5), 0.45 + Math.random() * 0.5, 0.1, 0, shade, shade * 0.94, shade * 0.86, 3.5);
    q.setFromUnitVectors(Z, v.set(n.x, n.y, n.z));
    m4.compose(v.set(p.x + n.x * 0.006, p.y + n.y * 0.006, p.z + n.z * 0.006), q, one.setScalar(0.8 + Math.random() * 0.5));
    this.decals.setMatrixAt(this.decalHead, m4);
    this.decalHead = (this.decalHead + 1) % 140;
    this.decals.instanceMatrix.needsUpdate = true;
  }

  blood(p: Vec3, d: Vec3, dark: boolean, headshot: boolean): void {
    const k = dark ? 0.16 : 0.42;
    for (let i = this.count(headshot ? 16 : 8); i > 0; i--)
      this.smoke.emit(p, d.x * 2 + rnd(1.5), rnd(1.3) + 1.1, d.z * 2 + rnd(1.5), 0.3 + Math.random() * 0.4, 0.05, 7, k, dark ? 0.05 : 0.02, 0.02, 1.2);
    this.smoke.emit(p, d.x, 0.2, d.z, 0.35, headshot ? 0.3 : 0.17, 0, k, 0.03, 0.02, 2.5);
  }

  /** `power` 1 is a bomb; smaller for autocannon rounds. */
  explosion(p: Vec3, power = 1): void {
    for (let i = this.count(46 * power); i > 0; i--) {
      const a = Math.random() * 6.28;
      const s = 2 + Math.random() * 9;
      this.sparks.emit(p, Math.cos(a) * s, 1 + Math.random() * 7, Math.sin(a) * s, 0.3 + Math.random() * 0.5, 0.9 + Math.random(), 0, 2.6, 1.05 + Math.random() * 0.4, 0.3, 1.2);
    }
    for (let i = this.count(44 * power); i > 0; i--)
      this.sparks.emit(p, rnd(15), 4 + Math.random() * 13, rnd(15), 0.6 + Math.random() * 0.9, 0.06, 15, 4, 2, 0.6);
    for (let i = this.count(26 * power); i > 0; i--) {
      const g = 0.07 + Math.random() * 0.1;
      this.smoke.emit(p, rnd(5), 1 + Math.random() * 5, rnd(5), 1.4 + Math.random() * 1.6, 1.3, 0, g, g, g * 1.05, 2.6);
    }
    this.blast.position.set(p.x, p.y + 1.2, p.z);
    this.blast.intensity = Math.max(this.blast.intensity, 420 * power);
    const ring = this.rings.next();
    ring.t = 0;
    ring.mesh.visible = true;
    ring.mesh.position.set(p.x, p.y + 0.12, p.z);
  }

  /** Coloured burst for purchases and upgrades. */
  burst(p: Vec3, color: number): void {
    tint.setHex(color).multiplyScalar(2);
    for (let i = this.count(40); i > 0; i--)
      this.sparks.emit(p, rnd(2.5), rnd(2) + 1.5, rnd(2.5), 0.4 + Math.random() * 0.6, 0.07, 2, tint.r, tint.g, tint.b);
  }

  embers(p: Vec3): void {
    this.sparks.emit(p, rnd(0.3), 0.6 + Math.random() * 0.6, rnd(0.3), 0.9, 0.035, 0, 0.4, 1.4, 2.6);
  }

  clear(): void {
    for (let i = 0; i < 140; i++) this.decals.setMatrixAt(i, HIDDEN);
    this.decals.instanceMatrix.needsUpdate = true;
    for (const c of this.casings.items) c.life = 0;
    for (const t of this.tracers.items) t.on = false;
    for (const r of this.rings.items) r.t = 1;
    this.blast.intensity = this.flash.intensity = 0;
  }

  /** `scale` converts metres to pixels for point sprites. */
  update(dt: number, scale: number): void {
    this.time += dt;
    this.sparks.update(this.time, scale);
    this.smoke.update(this.time, scale);
    this.flash.intensity *= Math.exp(-dt * 38);
    this.blast.intensity *= Math.exp(-dt * 7);

    this.casings.items.forEach((c, i) => {
      if (c.life <= 0) {
        this.casingMesh.setMatrixAt(i, HIDDEN);
        return;
      }
      c.life -= dt;
      c.v.y -= 12 * dt;
      c.p.addScaledVector(c.v, dt);
      if (c.p.y < c.floor && c.v.y < 0) {
        if (c.v.y < -2) this.onCasing(c.p);
        c.p.y = c.floor;
        c.v.multiplyScalar(0.42);
        c.v.y = c.v.y < -0.35 ? -c.v.y : 0;
        c.spin.multiplyScalar(0.45);
      }
      c.rot.x += c.spin.x * dt;
      c.rot.y += c.spin.y * dt;
      c.rot.z += c.spin.z * dt;
      m4.compose(c.p, q.setFromEuler(c.rot), one.setScalar(c.size * clamp(c.life * 3, 0, 1)));
      this.casingMesh.setMatrixAt(i, m4);
    });
    this.casingMesh.instanceMatrix.needsUpdate = true;

    this.tracers.items.forEach((t, i) => {
      if (!t.on) {
        this.tracerMesh.setMatrixAt(i, HIDDEN);
        return;
      }
      t.travelled += t.speed * dt;
      const streak = Math.min(7, t.length * 0.6);
      const tail = Math.max(0, t.travelled - streak);
      const head = Math.min(t.length, t.travelled);
      if (tail >= t.length) {
        t.on = false;
        this.tracerMesh.setMatrixAt(i, HIDDEN);
        return;
      }
      q.setFromUnitVectors(Z, t.d);
      v.copy(t.a).addScaledVector(t.d, (tail + head) / 2);
      m4.compose(v, q, one.set(t.width, t.width, Math.max(0.01, head - tail)));
      this.tracerMesh.setMatrixAt(i, m4);
    });
    this.tracerMesh.instanceMatrix.needsUpdate = true;

    for (const r of this.rings.items) {
      if (r.t >= 1) {
        r.mesh.visible = false;
        continue;
      }
      r.t += dt * 2.2;
      r.mesh.scale.setScalar(0.5 + r.t * 9);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 1 - r.t) * 0.8;
    }
  }
}

/** Height of the surface below a point, for casings. */
export function floorBelow(world: CollisionWorld, p: Vec3): number {
  let best = 0;
  const d = { x: 0, y: -1, z: 0 };
  let near = 6;
  for (const b of world.boxes) {
    const t = rayBox(p, d, b.min, b.max, near);
    if (t >= 0) {
      near = t;
      best = b.max.y;
    }
  }
  return best;
}
