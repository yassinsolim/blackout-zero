import * as THREE from 'three';
import { GeoBatch } from '../engine/geo';
import { lerp } from '../engine/math';
import type { Gunship } from '../modes/gunship';

const UP = new THREE.Vector3(0, 1, 0);
const POOL = 3.4;
/** Above the flight path, out of sight, until it is called. */
const AWAY = 60;

function airframe(): { hull: THREE.BufferGeometry; lights: THREE.BufferGeometry } {
  const g = new GeoBatch();
  const l = new GeoBatch();
  const grey = 0x2c3138;
  g.limb([0, 0, -6], [0, 0.1, 4.5], 1.15, 1, grey, 14);
  g.ball(1.15, [0, 0, -6], grey);
  g.limb([0, 0.1, 4.5], [0, 1, 9], 1, 0.25, grey, 12);
  g.sharp(24, 0.22, 2.2, [0, 0.95, -1], 0x252a30);
  g.sharp(8.4, 0.16, 1.5, [0, 1, 8.4], 0x252a30);
  g.sharp(0.18, 3.2, 1.9, [0, 2.5, 8.3], 0x252a30);
  for (const x of [-7.4, -3.8, 3.8, 7.4]) {
    g.limb([x, 0.75, -3.2], [x, 0.75, 0.2], 0.42, 0.3, 0x1f2328, 10);
    l.ball(0.3, [x, 0.75, 0.35], 0xff7a2a);
  }
  // Cannon out of the starboard side, towards the middle of the circle.
  g.limb([0.8, -0.4, 1], [3, -1.3, 1], 0.16, 0.11, 0x121417, 8);
  l.ball(0.17, [-12, 0.95, -1], 0xff2014);
  l.ball(0.17, [12, 0.95, -1], 0x24ff52);
  l.ball(0.34, [1.1, -0.6, -2.5], 0xfff2cf);
  return { hull: g.build(), lights: l.build() };
}

/** Draws the gunship, its spotlight beam and the pool of light on the ground. */
export class GunshipView {
  readonly group = new THREE.Group();
  private readonly ship = new THREE.Group();
  private readonly beam: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  /** Stays in the scene at zero power: adding a light later would recompile every shader. */
  private readonly spot = new THREE.SpotLight(0xfff0cc, 0, 90, 0.11, 0.45, 0);
  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();

  constructor() {
    const { hull, lights } = airframe();
    this.ship.add(
      new THREE.Mesh(hull, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.3, fog: false })),
      new THREE.Mesh(lights, new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color(2.5, 2.5, 2.5), fog: false })),
    );
    // A unit cone along +y with its tip at the origin; brightest at the tip.
    const cone = new THREE.ConeGeometry(1, 1, 40, 1, true).rotateX(Math.PI).translate(0, 0.5, 0);
    const y = cone.attributes.position;
    const shade = new Float32Array(y.count * 3);
    for (let i = 0; i < y.count; i++) shade.fill(y.getY(i) > 0.5 ? 0.25 : 1, i * 3, i * 3 + 3);
    cone.setAttribute('color', new THREE.BufferAttribute(shade, 3));
    this.beam = new THREE.Mesh(
      cone,
      new THREE.MeshBasicMaterial({
        color: 0xfff0cc, vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false,
      }),
    );
    this.beam.frustumCulled = false;
    this.ship.position.y = AWAY;
    this.group.add(this.ship, this.beam, this.spot, this.spot.target);
    this.update(null, 0);
  }

  update(g: Gunship | null, time: number): void {
    const on = g?.active ?? false;
    this.ship.visible = this.beam.visible = on;
    this.spot.intensity = 0;
    if (!g || !on) return;
    const k = g.beam;
    // Banks into the turn and climbs away at the end.
    this.ship.position.set(g.pos.x, lerp(AWAY, g.pos.y, k), g.pos.z);
    this.ship.rotation.set(0, g.yaw, -0.22, 'YXZ');
    this.from.copy(this.ship.position);
    this.from.y -= 0.6;
    this.to.set(g.aim.x, g.aim.y, g.aim.z);
    this.spot.position.copy(this.from);
    this.spot.target.position.copy(this.to);
    this.spot.intensity = 9 * k;
    const length = this.from.distanceTo(this.to);
    this.beam.position.copy(this.from);
    this.beam.scale.set(POOL, length, POOL);
    this.beam.quaternion.setFromUnitVectors(UP, this.to.sub(this.from).divideScalar(length));
    this.beam.material.opacity = (0.16 + 0.012 * Math.sin(time * 31)) * k;
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    });
    this.spot.dispose();
  }
}
