import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

type V3 = readonly [number, number, number];

const color = new THREE.Color();
const matrix = new THREE.Matrix4();
const quat = new THREE.Quaternion();
const euler = new THREE.Euler();
const pos = new THREE.Vector3();
const scale = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Gathers primitives into one vertex-coloured geometry, so a model of a hundred parts is one
 * draw call. With a bone index set, the parts are rigidly skinned to that bone.
 */
export class GeoBatch {
  private readonly parts: THREE.BufferGeometry[] = [];
  bone = -1;

  get empty(): boolean {
    return this.parts.length === 0;
  }

  add(geo: THREE.BufferGeometry, at: V3, tint: number, rot: V3 = [0, 0, 0], size: V3 = [1, 1, 1]): this {
    const g = geo.index ? geo.toNonIndexed() : geo;
    matrix.compose(pos.set(...at), quat.setFromEuler(euler.set(...rot)), scale.set(...size));
    return this.push(g, tint);
  }

  private push(g: THREE.BufferGeometry, tint: number): this {
    g.applyMatrix4(matrix);
    const n = g.getAttribute('position').count;
    color.set(tint);
    const rgb = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) color.toArray(rgb, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
    if (this.bone >= 0) {
      const index = new Uint16Array(n * 4);
      const weight = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        index[i * 4] = this.bone;
        weight[i * 4] = 1;
      }
      g.setAttribute('skinIndex', new THREE.BufferAttribute(index, 4));
      g.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4));
    }
    this.parts.push(g);
    return this;
  }

  /** Box with bevelled edges that catch the light. */
  box(w: number, h: number, d: number, at: V3, tint: number, rot?: V3, bevel = Math.min(w, h, d) * 0.16): this {
    return this.add(new RoundedBoxGeometry(w, h, d, 1, bevel), at, tint, rot);
  }

  sharp(w: number, h: number, d: number, at: V3, tint: number, rot?: V3): this {
    return this.add(new THREE.BoxGeometry(w, h, d), at, tint, rot);
  }

  /** Cylinder along z, `front` radius towards -z. */
  tube(front: number, back: number, length: number, at: V3, tint: number, sides = 16, open = false): this {
    return this.add(new THREE.CylinderGeometry(back, front, length, sides, 1, open), at, tint, [Math.PI / 2, 0, 0]);
  }

  /** Tapered limb between two points with rounded ends. */
  limb(a: V3, b: V3, ra: number, rb: number, tint: number, sides = 10): this {
    const from = new THREE.Vector3(...a);
    const to = new THREE.Vector3(...b);
    const dir = to.clone().sub(from);
    const len = dir.length();
    quat.setFromUnitVectors(UP, dir.divideScalar(len));
    matrix.compose(pos.copy(from).add(to).multiplyScalar(0.5), quat, scale.set(1, 1, 1));
    this.push(new THREE.CylinderGeometry(rb, ra, len, sides).toNonIndexed(), tint);
    this.ball(ra, a, tint);
    return this.ball(rb, b, tint);
  }

  ball(r: number, at: V3, tint: number, size?: V3): this {
    return this.add(new THREE.SphereGeometry(r, 12, 8), at, tint, undefined, size);
  }

  build(): THREE.BufferGeometry {
    const merged = mergeGeometries(this.parts);
    for (const p of this.parts) p.dispose();
    this.parts.length = 0;
    return merged;
  }
}
