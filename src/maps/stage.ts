import * as THREE from 'three';
import { NavGraph } from '../ai/navgraph';
import { GeoBatch } from '../engine/geo';
import { mulberry32 } from '../engine/math';
import type { QualityProfile } from '../engine/quality';
import { paint, surfaceMaterial, tileSize } from '../engine/textures';
import { CollisionWorld } from '../physics/collision';
import { WALL_HEIGHT, type Roof, type ZombiesMap } from './compound';
import { CONTAINER, DECK_Y } from './containers';
import { MAPS, type StageId } from './index';
import { COLUMNS, FOUNTAIN } from './outpost';
import type { ArenaMap, MapBox, MapData, Surface, TurnedBox } from './types';

interface Flicker {
  light: THREE.PointLight;
  base: number;
  lamp: THREE.MeshBasicMaterial;
  color: THREE.Color;
  /** 0 steady, 1 failing tube, 2 rotating alarm. */
  style: 0 | 1 | 2;
  seed: number;
}

/** Box walls with world-scaled UVs and a darkened foot where they meet the ground. */
function boxGeometry(boxes: readonly MapBox[], tile: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const tint = new THREE.Color();
  const quad = (
    p: readonly (readonly [number, number, number])[],
    n: readonly [number, number, number],
    shade: readonly [number, number],
  ): void => {
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const [x, y, z] = p[i];
      pos.push(x, y, z);
      nor.push(...n);
      if (n[1] !== 0) uv.push(x / tile, -z / tile);
      else if (n[0] !== 0) uv.push((-z * n[0]) / tile, y / tile);
      else uv.push((x * n[2]) / tile, y / tile);
      const k = i < 2 ? shade[0] : shade[1];
      col.push(tint.r * k, tint.g * k, tint.b * k);
    }
  };
  for (const b of boxes) {
    tint.set(b.tint);
    const { min: a, max: c } = b;
    quad([[a.x, c.y, c.z], [c.x, c.y, c.z], [c.x, c.y, a.z], [a.x, c.y, a.z]], [0, 1, 0], [1, 1]);
    if (a.y > 0.5) quad([[a.x, a.y, a.z], [c.x, a.y, a.z], [c.x, a.y, c.z], [a.x, a.y, c.z]], [0, -1, 0], [0.7, 0.7]);
    const foot = a.y < 0.1 && c.y > 0.2 ? Math.min(c.y, a.y + 0.7) : a.y;
    const sides = (y0: number, y1: number, s: readonly [number, number]): void => {
      quad([[a.x, y0, c.z], [c.x, y0, c.z], [c.x, y1, c.z], [a.x, y1, c.z]], [0, 0, 1], s);
      quad([[c.x, y0, a.z], [a.x, y0, a.z], [a.x, y1, a.z], [c.x, y1, a.z]], [0, 0, -1], s);
      quad([[c.x, y0, c.z], [c.x, y0, a.z], [c.x, y1, a.z], [c.x, y1, c.z]], [1, 0, 0], s);
      quad([[a.x, y0, a.z], [a.x, y0, c.z], [a.x, y1, c.z], [a.x, y1, a.z]], [-1, 0, 0], s);
    };
    if (foot > a.y) sides(a.y, foot, [0.42, 1]);
    if (foot < c.y) sides(foot, c.y, [1, 1]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

/** Drawn around its own centre, so the texture follows the turn. */
function turnedMesh({ box, yaw }: TurnedBox): THREE.Mesh {
  const x = (box.min.x + box.max.x) / 2;
  const z = (box.min.z + box.max.z) / 2;
  const centred: MapBox = {
    ...box,
    min: { x: box.min.x - x, y: box.min.y, z: box.min.z - z },
    max: { x: box.max.x - x, y: box.max.y, z: box.max.z - z },
  };
  const surface = box.surface as Exclude<Surface, 'none'>;
  const mesh = new THREE.Mesh(boxGeometry([centred], tileSize(surface)), surfaceMaterial(surface));
  mesh.position.set(x, 0, z);
  mesh.rotation.y = yaw;
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

/** Soft contact shadows around everything standing on the ground. */
function contactShadows(map: MapData): THREE.Mesh {
  const { minX, maxX, minZ, maxZ } = map.bounds;
  const w = maxX - minX;
  const d = maxZ - minZ;
  const k = 1024 / w;
  const texture = paint(1024, Math.round(d * k), (c) => {
    c.shadowColor = 'rgba(0,0,0,0.85)';
    c.shadowBlur = k * 0.9;
    c.shadowOffsetX = 4096;
    for (const b of map.boxes) {
      if (b.min.y > 0.4 || b.max.y < 0.3 || (b.surface === 'none' && b.max.y > 2.5)) continue;
      c.fillRect((b.min.x - minX) * k - 4096, (b.min.z - minZ) * k, (b.max.x - b.min.x) * k, (b.max.z - b.min.z) * k);
    }
  });
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: texture, color: 0, transparent: true, depthWrite: false }),
  );
  mesh.position.set((minX + maxX) / 2, 0.012, (minZ + maxZ) / 2);
  mesh.renderOrder = 1;
  return mesh;
}

function sky(top: number, horizon: number, glow: number, glowDir: THREE.Vector3, stars: number): THREE.Mesh {
  return new THREE.Mesh(
    new THREE.SphereGeometry(180, 32, 20),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: new THREE.Color(top) },
        horizon: { value: new THREE.Color(horizon) },
        glow: { value: new THREE.Color(glow) },
        dir: { value: glowDir.clone().normalize() },
        stars: { value: stars },
      },
      vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
      fragmentShader: `
        varying vec3 d; uniform vec3 top, horizon, glow, dir; uniform float stars;
        float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
        float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
          return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
        void main(){
          vec3 v = normalize(d); float up = max(v.y, 0.);
          vec3 c = mix(horizon, top, pow(up, .45));
          float g = max(dot(v, dir), 0.);
          c += glow * (pow(g, 6.) * .55 + pow(g, 90.) * 1.2);
          vec2 p = v.xz / (up + .18) * 1.6;
          float cloud = smoothstep(.45, .85, n(p) * .55 + n(p * 2.3) * .3 + n(p * 5.1) * .15);
          c = mix(c, horizon * .75 + glow * pow(g, 3.) * .7, cloud * smoothstep(0., .2, up) * .75);
          vec2 q = v.xz / (up + .3) * 130., s = floor(q);
          float star = step(.9975, h(s)) * smoothstep(.22, .05, length(fract(q) - .5));
          c += stars * star * (1. - cloud) * smoothstep(.1, .4, up);
          gl_FragColor = vec4(c, 1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }),
  );
}

/** Additive cone that fades with distance and towards its silhouette: cheap dusty light. */
function lightCone(length: number, radius: number, tint: number, strength: number): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(0.25, radius, length, 40, 1, true).translate(0, -length / 2, 0);
  return new THREE.Mesh(
    geo,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms: { tint: { value: new THREE.Color(tint) }, k: { value: strength }, len: { value: length }, time: { value: 0 } },
      vertexShader: `varying vec3 n, e, p; void main(){ p = position; n = normalize(normalMatrix * normal);
        vec4 m = modelViewMatrix * vec4(position,1.); e = normalize(-m.xyz); gl_Position = projectionMatrix * m; }`,
      fragmentShader: `varying vec3 n, e, p; uniform vec3 tint; uniform float k, len, time;
        void main(){ float t = clamp(-p.y / len, 0., 1.);
          float edge = pow(abs(dot(normalize(n), normalize(e))), 2.2);
          float dust = .82 + .18 * sin(p.x * 2.1 + p.y * 1.3 + time * .6) * sin(p.z * 1.7 - time * .4);
          gl_FragColor = vec4(tint * edge * (1. - t) * (1. - t) * k * dust, 1.);
          #include <colorspace_fragment>
        }`,
    }),
  );
}

function rain(count: number, roofs: readonly Roof[]): THREE.LineSegments {
  const rng = mulberry32(5);
  const seeds = new Float32Array(count * 2 * 4);
  for (let i = 0; i < count; i++) {
    const s = [rng(), rng(), rng()];
    for (let e = 0; e < 2; e++) seeds.set([...s, e], (i * 2 + e) * 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 2 * 3), 3));
  g.setAttribute('seed', new THREE.BufferAttribute(seeds, 4));
  const mesh = new THREE.LineSegments(
    g,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: {
        time: { value: 0 },
        roofs: { value: roofs.map((r) => new THREE.Vector4(...r)) },
        roofY: { value: WALL_HEIGHT + 0.45 },
      },
      // The drops wrap around the camera; those under a roof collapse out of the clip volume.
      vertexShader: `attribute vec4 seed; uniform float time, roofY; uniform vec4 roofs[${roofs.length}]; varying float a;
        void main(){
          vec3 box = vec3(26., 14., 26.);
          vec3 p = seed.xyz * box + vec3(time * 1.2, -time * 17., 0.);
          p = mod(p - cameraPosition, box) - box * .5 + cameraPosition;
          bool dry = false;
          for (int i = 0; i < ${roofs.length}; i++) dry = dry || (p.y < roofY && p.x > roofs[i].x && p.x < roofs[i].z && p.z > roofs[i].y && p.z < roofs[i].w);
          p.y += seed.w * .42; p.x -= seed.w * .03;
          a = .34 * (1. - seed.w);
          gl_Position = dry || p.y < 0. ? vec4(2., 2., 2., 1.) : projectionMatrix * viewMatrix * vec4(p, 1.);
        }`,
      fragmentShader: 'varying float a; void main(){ gl_FragColor = vec4(.62,.72,.85,a); }',
    }),
  );
  mesh.frustumCulled = false;
  return mesh;
}

/** A map ready to play: scene, collision, navigation and its ambient animation. */
export class Stage {
  readonly scene = new THREE.Scene();
  readonly world: CollisionWorld;
  readonly nav: NavGraph;
  readonly map: ArenaMap | ZombiesMap;
  private readonly sun: THREE.DirectionalLight;
  private readonly cones: THREE.Mesh[] = [];
  private readonly flickers: Flicker[] = [];
  private rain: THREE.LineSegments | null = null;
  private rainCount = 0;
  private readonly extras = new GeoBatch();
  private readonly solid = new GeoBatch();

  constructor(
    readonly id: StageId,
    renderer: THREE.WebGLRenderer,
  ) {
    this.map = MAPS[id].build();
    this.world = new CollisionWorld(this.map.boxes);
    this.nav = new NavGraph(this.world, this.map.bounds);

    const bySurface = new Map<Exclude<Surface, 'none'>, MapBox[]>();
    for (const b of this.map.boxes) {
      if (b.surface === 'none' || b.slice) continue;
      const list = bySurface.get(b.surface);
      if (list) list.push(b);
      else bySurface.set(b.surface, [b]);
    }
    for (const [surface, boxes] of bySurface) {
      const mesh = new THREE.Mesh(boxGeometry(boxes, tileSize(surface)), surfaceMaterial(surface));
      mesh.castShadow = surface !== 'asphalt' && surface !== 'mud';
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    }
    for (const t of this.map.turned) this.scene.add(turnedMesh(t));
    this.scene.add(contactShadows(this.map));

    this.sun = new THREE.DirectionalLight();
    const cam = this.sun.shadow.camera;
    cam.left = -27;
    cam.right = 27;
    cam.top = 24;
    cam.bottom = -24;
    cam.near = 5;
    cam.far = 90;
    this.sun.shadow.normalBias = 0.05;
    this.sun.shadow.bias = -0.0004;
    this.scene.add(this.sun, this.sun.target);

    const dome = this.map.kind === 'arena' ? this.dressArena(this.map) : id === 'bunker' ? this.dressBunker(this.map) : this.dressOutpost(this.map);

    // Reflections come from the map's own sky.
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = new THREE.Scene();
    env.add(dome);
    this.scene.environment = pmrem.fromScene(env, 0.03, 0.1, 200).texture;
    pmrem.dispose();
    this.scene.add(dome);

    const painted = new THREE.Mesh(this.solid.build(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.5 }));
    painted.castShadow = painted.receiveShadow = true;
    this.scene.add(painted);
    if (!this.extras.empty) {
      // Emissive lamps and signs; values above 1 bloom on High.
      const glow = new THREE.Mesh(this.extras.build(), new THREE.MeshBasicMaterial({ vertexColors: true }));
      this.scene.add(glow);
    }
    this.scene.traverse((o) => {
      o.updateMatrix();
      o.matrixAutoUpdate = false;
    });
    this.scene.matrixAutoUpdate = true;
  }

  /** What both arenas share: containers, railings, floodlights and signs. */
  private dressArena(map: ArenaMap): THREE.Mesh {
    const { scene, solid } = this;

    // Container frames, door bars and corner castings.
    const { length: l, width: w, height: h } = CONTAINER;
    for (const c of map.containers) {
      const dark = new THREE.Color(c.tint).multiplyScalar(0.62).getHex();
      const rot = [0, c.yaw, 0] as const;
      const cos = Math.cos(c.yaw);
      const sin = Math.sin(c.yaw);
      const at = (x: number, y: number, z: number): [number, number, number] => [c.x + x * cos + z * sin, (c.y ?? 0) + y, c.z + z * cos - x * sin];
      for (const y of [0.07, h - 0.05]) {
        for (const s of [-1, 1]) {
          solid.sharp(l + 0.06, 0.13, 0.1, at(0, y, (s * w) / 2), dark, rot);
          solid.sharp(0.1, 0.13, w + 0.06, at((s * l) / 2, y, 0), dark, rot);
        }
      }
      for (const a of [-1, 1])
        for (const b of [-1, 1]) {
          solid.sharp(0.13, h, 0.13, at((a * l) / 2, h / 2, (b * w) / 2), dark, rot);
          solid.sharp(0.19, 0.16, 0.19, at((a * l) / 2, h - 0.04, (b * w) / 2), 0x3c4044, rot);
        }
      for (const off of [-0.72, -0.28, 0.28, 0.72]) {
        solid.add(new THREE.CylinderGeometry(0.022, 0.022, h - 0.3, 8), at(l / 2 + 0.05, h / 2, off), 0x8d9194);
        solid.sharp(0.05, 0.05, 0.2, at(l / 2 + 0.05, 1.1, off), 0x9da1a4, rot);
      }
    }

    // Catwalk rails follow the collision rails.
    for (const b of this.map.boxes) {
      const cx = (b.min.x + b.max.x) / 2;
      const cz = (b.min.z + b.max.z) / 2;
      const w = b.max.x - b.min.x;
      const d = b.max.z - b.min.z;
      if (b.surface === 'tread' && b.min.y > 1)
        for (const s of [-1, 1])
          solid.sharp(w > d ? w : 0.12, 0.22, w > d ? 0.12 : d, [cx + (w > d ? 0 : s * (w / 2 - 0.04)), DECK_Y - 0.2, cz + (w > d ? s * (d / 2 - 0.04) : 0)], 0x4b5054);
      if (b.surface !== 'none' || b.min.y !== DECK_Y) continue;
      for (const y of [0.08, 0.55, 1.02])
        solid.sharp(Math.max(w, 0.045), y < 0.1 ? 0.14 : 0.045, Math.max(d, 0.045), [cx, DECK_Y + y, cz], 0xd9a11f);
      const along = Math.max(w, d);
      const n = Math.max(1, Math.round(along / 1.4));
      for (let i = 0; i <= n; i++) {
        const t = -along / 2 + (along * i) / n;
        solid.sharp(0.05, 1.05, 0.05, [cx + (w > d ? t : 0), DECK_Y + 0.52, cz + (w > d ? 0 : t)], 0xd9a11f);
      }
    }

    // Floodlight towers.
    for (const f of map.floodlights) {
      solid.add(new THREE.CylinderGeometry(0.11, 0.16, 8, 10), [f.x, 4, f.z], 0x4a4f53);
      const target = new THREE.Vector3(f.x * 0.36, 0, f.z * 0.3);
      const head = new THREE.Vector3(f.x, 8, f.z);
      const dir = target.clone().sub(head).normalize();
      const yaw = Math.atan2(-dir.x, -dir.z);
      const pitch = Math.asin(dir.y);
      for (const o of [-0.55, 0.55]) {
        const x = f.x + Math.cos(yaw) * o;
        const z = f.z - Math.sin(yaw) * o;
        const rot = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ')));
        solid.box(0.95, 0.62, 0.3, [x, 8, z], 0x2d3134, [rot.x, rot.y, rot.z]);
        this.lamp(0.82, 0.5, [x + dir.x * 0.16, 8 + dir.y * 0.16, z + dir.z * 0.16], [rot.x, rot.y, rot.z], 0xdcecff, 5);
      }
      const spot = new THREE.SpotLight(0xd6e6ff, 620, 46, 0.62, 0.7, 1.8);
      spot.position.copy(head);
      spot.target.position.copy(target);
      scene.add(spot, spot.target);
      const cone = lightCone(21, 8.5, 0xa9c6ff, 0.15);
      cone.position.copy(head);
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
      this.cones.push(cone);
      scene.add(cone);
    }

    for (const s of map.signs) this.sign(s.text, s.sub, s.x, s.z, s.yaw);
    return this.id === 'killhouse' ? this.dressRange() : this.dressHarbour();
  }

  /** Killhouse: a firing range at sunset, with a skyline beyond the wall. */
  private dressRange(): THREE.Mesh {
    const { scene, solid } = this;
    const sunDir = new THREE.Vector3(-0.55, 0.42, 0.6);
    this.sun.color.set(0xffa76b);
    this.sun.intensity = 2.6;
    this.sun.position.copy(sunDir).multiplyScalar(55);
    scene.add(new THREE.HemisphereLight(0x8fa9d8, 0x4b4038, 1.15));
    scene.environmentIntensity = 0.75;
    scene.fog = new THREE.FogExp2(0x4d4a58, 0.0085);

    const rng = mulberry32(8);
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * Math.PI * 2;
      const r = 52 + rng() * 45;
      const h = 7 + rng() * 17;
      const w = 7 + rng() * 11;
      solid.sharp(w, h, w, [Math.cos(a) * r, h / 2, Math.sin(a) * r], 0x1b1f27, [0, rng() * 3, 0]);
      if (i % 9 === 4) {
        solid.add(new THREE.CylinderGeometry(1.2, 1.7, h + 16, 12), [Math.cos(a) * r, (h + 16) / 2, Math.sin(a) * r], 0x22262e);
        this.extras.ball(0.35, [Math.cos(a) * r, h + 16.2, Math.sin(a) * r], 0xff2a1a);
      }
      for (let k = 0; k < 3; k++) {
        const ry = h * (0.35 + rng() * 0.5);
        const q = r - w * 0.72;
        this.extras.sharp(0.5, 0.35, 0.5, [Math.cos(a + k * 0.03) * q, ry, Math.sin(a + k * 0.03) * q], 0x8a5a22);
      }
    }
    for (const [x, z] of [[-44, -38], [50, 34]] as const) {
      solid.sharp(1.6, 34, 1.6, [x, 17, z], 0x3a2a1a);
      solid.sharp(34, 1.3, 1.3, [x + 8, 32, z], 0x3a2a1a);
      this.extras.ball(0.4, [x + 25, 33, z], 0xff2a1a);
    }

    return sky(0x131d3c, 0x77536a, 0xff8a45, sunDir.setY(0.12), 0.7);
  }

  /** Container Yard: a cold, hazy morning on the docks, with cranes and a ship over the wall. */
  private dressHarbour(): THREE.Mesh {
    const { scene, solid, extras } = this;
    const sunDir = new THREE.Vector3(0.5, 0.62, -0.42);
    this.sun.color.set(0xfff0d8);
    this.sun.intensity = 2.9;
    this.sun.position.copy(sunDir).multiplyScalar(55);
    scene.add(new THREE.HemisphereLight(0xbfd6e6, 0x5a5850, 1.3));
    scene.environmentIntensity = 0.7;
    scene.fog = new THREE.FogExp2(0x9fb2bd, 0.0095);

    // Ship-to-shore cranes.
    for (const [x, z] of [[-34, -34], [0, -38], [34, -34]] as const) {
      for (const a of [-4, 4]) {
        for (const b of [-5, 5]) solid.sharp(0.9, 24, 0.9, [x + a, 12, z + b], 0xb0472c);
        solid.sharp(0.7, 0.9, 10, [x + a, 9, z], 0xb0472c);
        solid.sharp(0.7, 28, 0.7, [x + a, 24, z], 0x9a3d26, [0.38, 0, 0]);
        solid.sharp(0.8, 1.1, 44, [x + a * 0.5, 24.5, z - 4], 0xb0472c);
      }
      solid.sharp(9, 1, 1, [x, 24, z + 5], 0xb0472c);
      solid.box(3, 2.4, 3, [x, 22.6, z + 9], 0xd5d9d8);
      extras.ball(0.3, [x, 38, z], 0xff2a1a);
    }
    // A loaded ship, and stacks behind the other walls.
    const rng = mulberry32(21);
    const paints = [0x8f3b2b, 0x2e5a78, 0x5d6a45, 0xa98a3c, 0x8a9196, 0x2c6b70];
    solid.sharp(110, 11, 20, [6, 3, -66], 0x27323b);
    solid.sharp(12, 20, 16, [50, 16, -66], 0xc9cfd0);
    for (let x = -42; x < 42; x += 6.4)
      for (let y = 0, n = 2 + rng() * 4; y < n; y++) solid.sharp(6, 2.5, 18, [x, 9.8 + y * 2.6, -66], paints[Math.floor(rng() * 6)]);
    for (const s of [-1, 1])
      for (let z = -18; z < 40; z += 3)
        for (let y = 0, n = 2 + rng() * 2.5; y < n; y++) solid.sharp(6, 2.5, 2.4, [s * 29, 1.3 + y * 2.6, z], paints[Math.floor(rng() * 6)]);
    for (let x = -24; x <= 24; x += 6.6)
      for (let y = 0, n = 1 + rng() * 3; y < n; y++) solid.sharp(6, 2.5, 2.4, [x, 1.3 + y * 2.6, 24], paints[Math.floor(rng() * 6)]);

    return sky(0x4d7390, 0xb4c2c8, 0xfff0cf, sunDir, 0);
  }

  private sign(text: string, sub: string, x: number, z: number, yaw: number, w = 3): void {
    const texture = paint(512, 192, (c) => {
      c.fillStyle = '#14181c';
      c.fillRect(0, 0, 512, 192);
      c.strokeStyle = '#f0a820';
      c.lineWidth = 8;
      c.strokeRect(10, 10, 492, 172);
      c.fillStyle = '#f4efe2';
      c.textAlign = 'center';
      c.font = '800 92px "Bahnschrift","Arial Narrow",sans-serif';
      c.fillText(text, 256, 108, 460);
      c.font = '600 34px "Bahnschrift","Arial Narrow",sans-serif';
      c.fillStyle = '#f0a820';
      c.fillText(sub, 256, 156, 460);
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, (w * 192) / 512), new THREE.MeshStandardMaterial({ map: texture, roughness: 0.6, metalness: 0.2 }));
    m.position.set(x, 3, z);
    m.rotation.y = yaw;
    this.scene.add(m);
  }

  /** Emissive quad facing -z before rotation. */
  private lamp(w: number, h: number, at: readonly [number, number, number], rot: readonly [number, number, number], tint: number, power: number): void {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h).rotateY(Math.PI),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(power) }),
    );
    mesh.position.set(...at);
    mesh.rotation.set(...rot);
    this.scene.add(mesh);
  }

  private dressBunker(map: ZombiesMap): THREE.Mesh {
    const { scene, solid } = this;
    const moon = new THREE.Vector3(0.35, 0.85, -0.4);
    this.sun.color.set(0x9fbcff);
    this.sun.intensity = 1.9;
    this.sun.position.copy(moon).multiplyScalar(50);
    scene.add(new THREE.HemisphereLight(0x7f97c4, 0x3a322c, 0.85));
    scene.environmentIntensity = 0.5;
    scene.fog = new THREE.FogExp2(0x1a222e, 0.03);

    const fixture = (x: number, z: number, tint: number, intensity: number, style: 0 | 1 | 2, seed: number): void => {
      const c = new THREE.Color(tint);
      const light = new THREE.PointLight(c, intensity, 15, 1.7);
      light.position.set(x, WALL_HEIGHT - 0.5, z);
      const lamp = new THREE.MeshBasicMaterial({ color: c });
      const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.08, 0.16), lamp);
      bulb.position.set(x, WALL_HEIGHT - 0.12, z);
      solid.box(1, 0.1, 0.26, [x, WALL_HEIGHT - 0.05, z], 0x24282b);
      scene.add(light, bulb);
      this.flickers.push({ light, base: intensity, lamp, color: c, style, seed });
    };
    fixture(-12.5, -3, 0xffb057, 34, 0, 1);
    fixture(-8, 4, 0xff3a22, 30, 2, 2);
    fixture(12.5, 3, 0xffa044, 34, 1, 3);
    fixture(8, -4.5, 0xff3a22, 30, 2, 4);

    // Pipes and cable trays.
    for (const s of [-1, 1]) {
      for (const [y, r, t] of [[3.05, 0.09, 0x6a3324], [2.84, 0.05, 0x59605f]] as const)
        solid.add(new THREE.CylinderGeometry(r, r, 11, 10), [s * 10.6, y, -8.55], t, [0, 0, Math.PI / 2]);
      solid.add(new THREE.CylinderGeometry(0.07, 0.07, 17, 10), [s * 15.55, 3, 0], 0x59605f, [Math.PI / 2, 0, 0]);
      for (let i = -1; i <= 1; i++) solid.sharp(0.3, 0.3, 17.4, [s * 10.5 + i * 3.6, WALL_HEIGHT - 0.14, 0], 0x6d6c67);
    }
    this.windowFrames(map);
    this.deadWood(25, 18, 17);

    return sky(0x0a101d, 0x26303f, 0x6f88b8, moon, 0);
  }

  private windowFrames(map: ZombiesMap): void {
    const { solid } = this;
    for (const w of map.windows) {
      const px = Math.abs(w.nz);
      const pz = Math.abs(w.nx);
      for (const s of [-1, 1])
        solid.sharp(px ? 0.12 : 0.62, 1.5, pz ? 0.12 : 0.62, [w.x + px * s * 0.9, 1.65, w.z + pz * s * 0.9], 0x3d4245);
      solid.sharp(px ? 1.95 : 0.66, 0.1, pz ? 1.95 : 0.66, [w.x, 0.94, w.z], 0x4a4f52);
    }
  }

  /** Dead trees from an ellipse of `rx` by `rz` outwards, and fence posts along z = +-fence, in the fog. */
  private deadWood(rx: number, rz: number, fence: number): void {
    const { solid } = this;
    const rng = mulberry32(3);
    for (let i = 0; i < 44; i++) {
      const a = rng() * Math.PI * 2;
      const x = Math.cos(a) * (rx + rng() * 14);
      const z = Math.sin(a) * (rz + rng() * 13);
      const h = 4 + rng() * 5;
      solid.limb([x, 0, z], [x + rng() - 0.5, h, z + rng() - 0.5], 0.2, 0.05, 0x14110f, 6);
      for (let k = 0; k < 5; k++) {
        const y = h * (0.4 + rng() * 0.5);
        const b = rng() * 6.3;
        const l = 0.8 + rng() * 1.5;
        solid.limb([x, y, z], [x + Math.cos(b) * l, y + l * 0.7, z + Math.sin(b) * l], 0.06, 0.015, 0x14110f, 5);
      }
    }
    for (let x = -24; x <= 24; x += 3)
      for (const s of [-1, 1]) solid.sharp(0.1, 2.2, 0.1, [x, 1.1, s * fence], 0x2a2c2c, [0, 0, (rng() - 0.5) * 0.2]);
  }

  /** Outpost Courtyard: a ruined compound under a full moon, lit by braziers. */
  private dressOutpost(map: ZombiesMap): THREE.Mesh {
    const { scene, solid, extras } = this;
    const moon = new THREE.Vector3(-0.5, 0.72, -0.48);
    this.sun.color.set(0xb4ccff);
    this.sun.intensity = 2.7;
    this.sun.position.copy(moon).multiplyScalar(50);
    scene.add(new THREE.HemisphereLight(0x86a0d6, 0x38332c, 0.95));
    scene.environmentIntensity = 0.6;
    scene.fog = new THREE.FogExp2(0x18233a, 0.018);

    const brazier = (x: number, z: number, seed: number): void => {
      const c = new THREE.Color(0xff8a35);
      const light = new THREE.PointLight(c, 30, 14, 1.7);
      light.position.set(x, 2.5, z);
      const lamp = new THREE.MeshBasicMaterial({ color: c });
      const fire = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.5, 7), lamp);
      fire.position.set(x, 2.42, z);
      solid.add(new THREE.CylinderGeometry(0.3, 0.17, 0.25, 10), [x, 2.1, z], 0x2a2623);
      // An iron arm from the nearest wall.
      solid.sharp(0.07, 0.07, 0.7, [x, 2, z + Math.sign(z) * 0.35], 0x2a2623);
      scene.add(light, fire);
      this.flickers.push({ light, base: 30, lamp, color: c, style: 0, seed });
    };
    brazier(-12.6, -11.2, 1);
    brazier(12.4, -11.2, 2);
    brazier(-7, 11.2, 3);
    brazier(7.2, 11.2, 4);

    // Fountain: coping, water and a broken angel.
    const { radius: r, rim } = FOUNTAIN;
    const stone = 0xa9a698;
    solid.add(new THREE.CylinderGeometry(r + 0.06, r + 0.16, rim - 0.1, 32, 1, true), [0, (rim - 0.1) / 2, 0], stone);
    solid.add(new THREE.TorusGeometry(r - 0.1, 0.17, 8, 40).rotateX(Math.PI / 2), [0, rim, 0], 0xbcb8a8);
    const water = new THREE.Mesh(
      new THREE.CircleGeometry(r - 0.2, 36).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x16384a, roughness: 0.06, metalness: 0.6, emissive: 0x0c3a52, emissiveIntensity: 0.7 }),
    );
    water.position.y = rim + 0.03;
    scene.add(water);
    solid.add(new THREE.CylinderGeometry(0.34, 0.5, 1.3, 12), [0, 0.65, 0], stone);
    solid.add(new THREE.CylinderGeometry(0.95, 0.3, 0.28, 20), [0, 1.42, 0], 0xbcb8a8);
    solid.limb([0, 1.55, 0], [0, 2.35, 0.04], 0.24, 0.17, 0xbcb8a8);
    solid.ball(0.15, [0.02, 2.66, 0], 0xbcb8a8);
    solid.limb([0.14, 2.3, 0], [0.5, 2.75, 0.1], 0.07, 0.05, 0xbcb8a8, 7);
    for (const s of [-1, 1]) solid.sharp(0.5, 0.95, 0.06, [s * 0.34, 2.35, 0.2], stone, [0.2, s * 0.5, s * (s > 0 ? 0.35 : 0.7)]);

    // Column feet and broken tops, then crumbling battlements along the walls.
    for (const c of COLUMNS) {
      solid.box(1.06, 0.22, 1.06, [c.x, 0.11, c.z], stone);
      if (c.h > 3) solid.box(1.06, 0.2, 1.06, [c.x, c.h, c.z], stone);
      else solid.sharp(0.5, 0.3, 0.55, [c.x - 0.1, c.h + 0.08, c.z + 0.08], stone, [0.2, 0.5, 0.25]);
    }
    const rng = mulberry32(31);
    const merlon = (x: number, z: number, along: boolean): void => {
      if (rng() < 0.3) return;
      const h = 0.25 + rng() * 0.75;
      solid.sharp(along ? 0.95 : 0.56, h, along ? 0.56 : 0.95, [x, WALL_HEIGHT + h / 2 - 0.03, z], 0x8d897c, [0, (rng() - 0.5) * 0.12, (rng() - 0.5) * 0.1]);
    };
    for (let x = -14.4; x <= 14.5; x += 1.6) for (const s of [-1, 1]) merlon(x, s * 12, true);
    for (let z = -10.8; z <= 11; z += 1.6) for (const s of [-1, 1]) merlon(s * 15, z, false);
    for (const b of this.map.boxes) {
      if (b.surface !== 'concrete' || b.slice || b.min.y > 0 || Math.abs(b.min.z) > 9.5 || b.max.x - b.min.x > 3 || b.max.y < 1.8 || b.max.y > 3) continue;
      // Rubble under the broken walls. Too low to stop a step.
      for (let i = 0; i < 7; i++) {
        const k = 0.1 + rng() * 0.2;
        solid.sharp(k * 1.5, k, k, [b.min.x - 0.4 + rng() * (b.max.x - b.min.x + 0.8), k * 0.4, b.min.z - 0.4 + rng() * (b.max.z - b.min.z + 0.8)], 0x7f7b6f, [rng(), rng() * 3, rng()]);
      }
    }
    this.windowFrames(map);
    this.deadWood(27, 23, 20);

    // Watchtower and ridge line behind the walls.
    for (const a of [-1.6, 1.6]) for (const b of [-1.6, 1.6]) solid.sharp(0.3, 9, 0.3, [-24 + a, 4.5, -21 + b], 0x241d17);
    solid.sharp(4.4, 0.3, 4.4, [-24, 8, -21], 0x2c231b);
    solid.add(new THREE.ConeGeometry(3.6, 1.8, 4).rotateY(Math.PI / 4), [-24, 11, -21], 0x1c1713);
    extras.ball(0.22, [-24, 9.3, -21], 0xffa040);
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2;
      const h = 12 + rng() * 22;
      solid.add(new THREE.ConeGeometry(16 + rng() * 10, h, 5), [Math.cos(a) * 95, h / 2 - 3, Math.sin(a) * 95], 0x0d1424, [0, rng() * 3, 0]);
    }
    const disc = new THREE.Mesh(new THREE.SphereGeometry(6, 24, 16), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.9, 2, 2.3), fog: false }));
    disc.position.copy(moon).normalize().multiplyScalar(165);
    scene.add(disc);
    return sky(0x060b1c, 0x25365c, 0x5d7ec2, moon, 1);
  }

  applyQuality(q: QualityProfile): void {
    this.sun.castShadow = q.shadowSize > 0;
    if (q.shadowSize && this.sun.shadow.mapSize.x !== q.shadowSize) {
      this.sun.shadow.mapSize.set(q.shadowSize, q.shadowSize);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    for (const c of this.cones) c.visible = q.lightCones;
    if (this.map.kind === 'zombies' && this.map.roofs.length) {
      const count = Math.round(3200 * q.rain);
      if (count !== this.rainCount) {
        if (this.rain) {
          this.scene.remove(this.rain);
          this.rain.geometry.dispose();
          (this.rain.material as THREE.Material).dispose();
        }
        this.rainCount = count;
        this.rain = rain(count, this.map.roofs);
        this.scene.add(this.rain);
      }
    }
  }

  update(time: number): void {
    for (const c of this.cones) (c.material as THREE.ShaderMaterial).uniforms.time.value = time;
    if (this.rain) (this.rain.material as THREE.ShaderMaterial).uniforms.time.value = time;
    for (const f of this.flickers) {
      const t = time + f.seed * 7.3;
      const k =
        f.style === 2
          ? 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 3.4))
          : f.style === 1
            ? Math.sin(t * 2.1) + Math.sin(t * 13.7) * 0.6 > 1.15 || Math.sin(t * 0.7) > 0.93
              ? 0.12 + 0.3 * Math.abs(Math.sin(t * 61))
              : 1
            : 0.93 + 0.07 * Math.sin(t * 9);
      f.light.intensity = f.base * k;
      f.lamp.color.copy(f.color).multiplyScalar(k * 4);
    }
  }
}
