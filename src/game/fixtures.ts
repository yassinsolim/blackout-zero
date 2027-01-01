import * as THREE from 'three';
import { BOARDS, type Barrier } from '../ai/zombie';
import { GeoBatch } from '../engine/geo';
import { mulberry32, smoothstep } from '../engine/math';
import { paint, surfaceMaterial } from '../engine/textures';
import { WINDOW, type FixtureSpot, type ZombiesMap } from '../maps/compound';
import { CRATE_ROLL_TIME, CRATE_TAKE_TIME, PERKS, UPGRADE_COST, WALL_COST, type MysteryCrate } from '../modes/economy';
import { WEAPON_ORDER, WEAPONS, type WeaponId } from '../weapons/defs';
import { buildWeapon } from '../weapons/models';

const FONT = '"Bahnschrift","Arial Narrow",sans-serif';
const hex = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;

/** Everything on a zombies map that can be bought, rolled or repaired, as scenery. */
export class Fixtures {
  readonly group = new THREE.Group();
  private readonly boards: THREE.Mesh[][] = [];
  private readonly lid = new THREE.Group();
  private readonly floating = new THREE.Group();
  private readonly prizes = new Map<WeaponId, THREE.Group>();
  private readonly beam: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly ring: THREE.Mesh;
  private readonly owned: { dispose(): void }[] = [];
  private spin = 0;
  private surge = 0;

  private readonly painted = this.own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.45 }));
  private readonly glow = this.own(new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color(2.4, 2.4, 2.4) }));

  constructor(private readonly map: ZombiesMap) {
    for (const w of map.wallBuys) this.wallBuy(w, w.weapon);
    for (const p of map.perks) this.perkMachine(p, p.perk);
    this.beam = this.crate();
    this.ring = this.upgradeMachine();
    this.windows();
  }

  private own<T extends { dispose(): void }>(x: T): T {
    this.owned.push(x);
    return x;
  }

  private at(s: FixtureSpot): THREE.Group {
    const g = new THREE.Group();
    g.position.set(s.x, s.y, s.z);
    g.rotation.y = s.yaw;
    this.group.add(g);
    return g;
  }

  private mesh(batch: GeoBatch, material: THREE.Material): THREE.Mesh {
    const m = new THREE.Mesh(this.own(batch.build()), material);
    m.castShadow = material === this.painted;
    m.receiveShadow = true;
    return m;
  }

  private panel(w: number, h: number, px: number, draw: (c: CanvasRenderingContext2D, w: number, h: number) => void, lit = 1): THREE.Mesh {
    const ph = Math.round((px * h) / w);
    const map = this.own(paint(px, ph, (c) => draw(c, px, ph)));
    const material = this.own(new THREE.MeshBasicMaterial({ map, transparent: true, color: new THREE.Color(lit, lit, lit), depthWrite: false }));
    return new THREE.Mesh(this.own(new THREE.PlaneGeometry(w, h)), material);
  }

  private display(id: WeaponId, scale: number): THREE.Group {
    const { root } = buildWeapon(id, false);
    root.rotation.y = Math.PI / 2;
    // Centre the gun on its own bounds, so long and short ones hang alike.
    const box = new THREE.Box3().setFromObject(root);
    const c = box.getCenter(new THREE.Vector3());
    root.position.sub(c);
    const g = new THREE.Group();
    g.add(root);
    g.scale.setScalar(scale);
    return g;
  }

  private wallBuy(spot: FixtureSpot, id: WeaponId): void {
    const g = this.at(spot);
    const sign = this.panel(1.7, 0.85, 512, (c, w, h) => {
      c.strokeStyle = 'rgba(235,240,255,0.9)';
      c.lineWidth = 5;
      c.setLineDash([26, 9]);
      c.strokeRect(12, 12, w - 24, h - 24);
      c.fillStyle = 'rgba(8,12,18,0.5)';
      c.fillRect(12, 12, w - 24, h - 24);
      c.fillStyle = '#f2f4ff';
      c.font = `700 44px ${FONT}`;
      c.fillText(WEAPONS[id].name, 34, h - 34);
      c.textAlign = 'right';
      c.fillStyle = '#ffd76a';
      c.fillText(String(WALL_COST[id]), w - 34, h - 34);
    }, 1.1);
    sign.position.z = 0.02;
    const gun = this.display(id, id === 'usp45' ? 2.1 : id === 'ax50' ? 1.15 : 1.5);
    gun.position.set(0, 0.1, 0.1);
    g.add(sign, gun);
  }

  private perkMachine(spot: FixtureSpot, perk: keyof typeof PERKS): void {
    const { color, name, effect, cost, glyph } = PERKS[perk];
    const g = this.at(spot);
    const dark = new THREE.Color(color).multiplyScalar(0.32).getHex();
    const b = new GeoBatch();
    b.box(1.08, 1.96, 0.8, [0, 0.98, -0.05], dark, undefined, 0.06);
    b.box(1.14, 0.12, 0.92, [0, 0.06, 0], 0x1c1f22);
    b.box(1.16, 0.34, 0.9, [0, 2.0, 0], dark, undefined, 0.08);
    b.box(0.5, 0.26, 0.1, [0, 0.52, 0.36], 0x121416);
    b.box(0.86, 0.05, 0.08, [0, 0.72, 0.37], 0x9aa0a5);
    for (const x of [-0.3, 0, 0.3]) b.tube(0.04, 0.05, 0.03, [x, 0.85, 0.37], 0xb9bec2, 12);
    for (const s of [-1, 1]) b.box(0.05, 1.7, 0.06, [s * 0.5, 1.0, 0.35], 0xaab0b5);
    const l = new GeoBatch();
    for (const s of [-1, 1]) l.box(0.025, 1.6, 0.02, [s * 0.44, 1.02, 0.375], color);
    l.box(1.0, 0.025, 0.02, [0, 1.82, 0.455], color);
    l.box(1.0, 0.025, 0.02, [0, 2.15, 0.455], color);
    const front = this.panel(0.78, 0.86, 384, (c, w, h) => {
      const r = c.createRadialGradient(w / 2, h * 0.4, 10, w / 2, h * 0.4, h * 0.7);
      r.addColorStop(0, hex(color));
      r.addColorStop(1, '#0b0d10');
      c.fillStyle = r;
      c.fillRect(0, 0, w, h);
      c.textAlign = 'center';
      c.fillStyle = '#fff';
      c.font = `800 230px ${FONT}`;
      c.fillText(glyph, w / 2, h * 0.6);
      c.font = `700 44px ${FONT}`;
      c.fillText(effect, w / 2, h * 0.79);
      c.fillStyle = '#ffd76a';
      c.fillText(String(cost), w / 2, h * 0.93);
    }, 1.25);
    front.position.set(0, 1.34, 0.358);
    const title = this.panel(1.04, 0.24, 512, (c, w, h) => {
      c.textAlign = 'center';
      c.fillStyle = '#fff';
      c.font = `800 78px ${FONT}`;
      c.fillText(name.toUpperCase(), w / 2, h * 0.74, w - 20);
    }, 1.7);
    title.position.set(0, 1.985, 0.456);
    g.add(this.mesh(b, this.painted), this.mesh(l, this.glow), front, title);
  }

  private crate(): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
    const g = this.at(this.map.crate);
    const wood = 0x5b3f26;
    const b = new GeoBatch();
    for (const s of [-1, 1]) {
      b.box(1.84, 0.56, 0.05, [0, 0.33, s * 0.38], wood);
      b.box(0.05, 0.56, 0.72, [s * 0.9, 0.33, 0], wood);
      for (const z of [-1, 1]) b.box(0.1, 0.64, 0.1, [s * 0.9, 0.34, z * 0.38], 0x3d4245);
    }
    b.box(1.8, 0.05, 0.74, [0, 0.07, 0], 0x1a130c);
    const lid = new GeoBatch();
    lid.box(1.9, 0.08, 0.84, [0, 0.04, 0.42], wood);
    for (const s of [-1, 1]) lid.box(0.09, 0.1, 0.87, [s * 0.66, 0.045, 0.42], 0x3d4245);
    this.lid.position.set(0, 0.62, -0.42);
    this.lid.add(this.mesh(lid, this.painted));
    const mark = this.panel(1.5, 0.46, 512, (c, w, h) => {
      c.textAlign = 'center';
      c.font = `800 150px ${FONT}`;
      c.fillStyle = '#7fe9ff';
      c.shadowColor = '#2fc4ff';
      c.shadowBlur = 24;
      c.fillText('?  ?  ?', w / 2, h * 0.82);
    }, 2);
    mark.position.set(0, 0.34, 0.41);
    const beam = new THREE.Mesh(
      this.own(new THREE.CylinderGeometry(0.75, 0.5, 2.4, 28, 1, true).translate(0, 1.2, 0)),
      this.own(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(0.3, 1.1, 1.8), transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false,
          alphaMap: this.own(paint(4, 64, (c) => {
            const f = c.createLinearGradient(0, 0, 0, 64);
            f.addColorStop(0, '#000');
            f.addColorStop(1, '#fff');
            c.fillStyle = f;
            c.fillRect(0, 0, 4, 64);
          })),
        }),
      ),
    );
    beam.position.y = 0.3;
    for (const id of WEAPON_ORDER) {
      const gun = this.display(id, id === 'usp45' ? 1.9 : id === 'ax50' ? 1.05 : 1.35);
      gun.visible = false;
      this.prizes.set(id, gun);
      this.floating.add(gun);
    }
    g.add(this.mesh(b, this.painted), this.lid, mark, beam, this.floating);
    return beam;
  }

  private upgradeMachine(): THREE.Mesh {
    const g = this.at(this.map.upgrade);
    const b = new GeoBatch();
    b.box(1.66, 0.84, 1.0, [0, 0.42, 0], 0x2a2440, undefined, 0.07);
    b.box(1.72, 0.1, 1.08, [0, 0.88, 0], 0x6d7480);
    b.box(1.5, 0.95, 0.22, [0, 1.38, -0.4], 0x2a2440, undefined, 0.06);
    for (const s of [-1, 1]) {
      b.tube(0.12, 0.12, 0.8, [s * 0.66, 1.06, 0.04], 0x8a919b, 16);
      b.limb([s * 0.6, 0.95, -0.3], [s * 0.3, 1.78, -0.25], 0.045, 0.045, 0xb0793c);
    }
    const l = new GeoBatch();
    for (const s of [-1, 1]) l.tube(0.085, 0.085, 0.03, [s * 0.66, 1.06, 0.45], 0x8a5cff, 20);
    l.box(1.4, 0.03, 0.02, [0, 0.7, 0.505], 0x35f0ff);
    l.box(1.4, 0.03, 0.02, [0, 0.14, 0.505], 0x35f0ff);
    const sign = this.panel(1.4, 0.44, 512, (c, w, h) => {
      c.textAlign = 'center';
      c.fillStyle = '#b9a4ff';
      c.font = `800 84px ${FONT}`;
      c.fillText('OVERCHARGER', w / 2, h * 0.56, w - 20);
      c.fillStyle = '#ffd76a';
      c.font = `700 46px ${FONT}`;
      c.fillText(String(UPGRADE_COST), w / 2, h * 0.92);
    }, 1.8);
    sign.position.set(0, 0.42, 0.512);
    const ring = new THREE.Mesh(
      this.own(new THREE.TorusGeometry(0.34, 0.028, 10, 48)),
      this.own(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.3, 0.8, 4) })),
    );
    ring.position.set(0, 1.4, 0.06);
    g.add(this.mesh(b, this.painted), this.mesh(l, this.glow), sign, ring);
    return ring;
  }

  private windows(): void {
    const geo = this.own(new THREE.BoxGeometry(WINDOW.width + 0.35, 0.2, 0.05));
    const rng = mulberry32(12);
    const wood = surfaceMaterial('wood');
    for (const w of this.map.windows) {
      const list: THREE.Mesh[] = [];
      for (let i = 0; i < BOARDS; i++) {
        const m = new THREE.Mesh(geo, wood);
        m.position.set(w.x - w.nx * (0.27 + (i % 2) * 0.03), WINDOW.sill + 0.17 + i * 0.265, w.z - w.nz * (0.27 + (i % 2) * 0.03));
        m.rotation.set(0, w.nx ? Math.PI / 2 : 0, (rng() - 0.5) * 0.22);
        m.castShadow = true;
        this.group.add(m);
        list.push(m);
      }
      this.boards.push(list);
    }
  }

  /** Runs the upgrade machine's light show. */
  charge(): void {
    this.surge = 1;
  }

  update(dt: number, time: number, crate: MysteryCrate, barriers: readonly Barrier[]): void {
    barriers.forEach((b, i) => this.boards[i].forEach((m, k) => (m.visible = k < b.boards)));

    const open = crate.state !== 'idle';
    this.lid.rotation.x += ((open ? -1.9 : 0) - this.lid.rotation.x) * Math.min(1, dt * 7);
    this.beam.material.opacity += ((open ? 0.5 : 0) - this.beam.material.opacity) * Math.min(1, dt * 5);
    let shown: WeaponId | null = null;
    if (crate.state === 'rolling') {
      const t = 1 - crate.timer / CRATE_ROLL_TIME;
      // Flicks through the guns, slower and slower.
      shown = t > 0.94 ? crate.result : WEAPON_ORDER[Math.floor(26 * (t - 0.45 * t * t)) % WEAPON_ORDER.length];
      this.floating.position.y = 0.45 + smoothstep(0, 1, t) * 0.85;
    } else if (crate.state === 'offering') {
      shown = crate.result;
      this.floating.position.y = 0.45 + 0.85 * smoothstep(0, 1, (crate.timer / CRATE_TAKE_TIME) * 1.6) + Math.sin(time * 3) * 0.02;
    }
    for (const [id, gun] of this.prizes) gun.visible = id === shown;
    this.floating.rotation.y = Math.sin(time * 1.4) * 0.35;

    this.surge = Math.max(0, this.surge - dt * 0.55);
    this.spin += dt * (1.2 + this.surge * 22);
    this.ring.rotation.set(this.spin * 0.7, this.spin, 0);
    this.ring.scale.setScalar(1 + this.surge * 0.35);
  }

  dispose(): void {
    this.group.traverse((o) => {
      // Display guns build their own geometry; their materials are shared.
      if (o instanceof THREE.Mesh) (o.geometry as THREE.BufferGeometry).dispose();
    });
    for (const o of this.owned) o.dispose();
    this.group.removeFromParent();
  }
}
