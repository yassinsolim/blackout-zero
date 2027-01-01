import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CAMO_ORDER, CAMO_SIZE, PATTERNS, type CamoId } from '../weapons/camos';
import { camoMaterials } from '../weapons/camoMaterials';
import { WEAPON_ORDER } from '../weapons/defs';
import { buildWeapon, paintWeapon, type WeaponModel } from '../weapons/models';

type Patterned = Exclude<CamoId, 'factory'>;
const patterned = CAMO_ORDER.filter((c): c is Patterned => c !== 'factory');

describe('camo patterns', () => {
  const sample = (id: Patterned, u: number, v: number): number[] => [...PATTERNS[id].shade(u, v).rgb];
  const average = (id: Patterned): number[] => {
    const sum = [0, 0, 0];
    for (let i = 0; i < 64; i++) for (let j = 0; j < 64; j++) sample(id, (i + 0.5) / 64, (j + 0.5) / 64).forEach((c, k) => (sum[k] += c / 4096));
    return sum;
  };
  it('five to choose from, all in range and tiling without a seam along u', () => {
    expect(CAMO_ORDER).toEqual(['factory', 'gold', 'carbon', 'neon', 'damascus']);
    const e = 0.5 / CAMO_SIZE;
    for (const id of patterned) {
      let seam = 0;
      let inside = 0;
      for (let i = 0; i < 256; i++) {
        const v = (i + 0.5) / 256;
        const a = sample(id, 1 - e, v);
        expect(a.every((c) => c >= 0 && c <= 1)).toBe(true);
        seam += Math.abs(a[1] - sample(id, e, v)[1]);
        for (let k = 1; k < 8; k++) inside = Math.max(inside, 0) + Math.abs(sample(id, k / 8 - e, v)[1] - sample(id, k / 8 + e, v)[1]) / 7;
      }
      expect(seam).toBeLessThan(inside * 2.5 + 3);
    }
  });
  it('gold is gold, carbon is black, and only neon glows', () => {
    const [r, , b] = average('gold');
    expect(r).toBeGreaterThan(b * 2);
    expect(Math.max(...average('carbon'))).toBeLessThan(0.25);
    const glow = (id: Patterned): number => Math.max(...Array.from({ length: 400 }, (_, i) => PATTERNS[id].shade((i % 20) / 20, i / 400).glow));
    expect(patterned.filter((id) => glow(id) > 0)).toEqual(['neon']);
  });
});

describe('painting guns', () => {
  // Node has no canvas; the grain and reticle drawings do not matter here.
  beforeAll(() => {
    const pen: unknown = new Proxy(() => pen, {
      get: (_t, key) => (key === 'createImageData' ? (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) : pen),
      set: () => true,
      apply: () => pen,
    });
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => pen }) });
  });
  afterAll(() => void vi.unstubAllGlobals());

  const look = (m: WeaponModel): THREE.Material[] => {
    const out: THREE.Material[] = [];
    m.root.traverse((o) => void (o instanceof THREE.Mesh && out.push(o.material as THREE.Material)));
    return out;
  };
  it.each(WEAPON_ORDER)('%s takes every camo and goes back to factory', (id) => {
    const gun = buildWeapon(id, true);
    const factory = look(gun);
    const looks = patterned.map((camo) => {
      paintWeapon(gun, camo);
      const now = look(gun);
      const { metal, polymer } = camoMaterials(camo);
      expect(now.includes(metal) || now.includes(polymer)).toBe(true);
      // Gloves and sights are not painted.
      now.forEach((m, i) => expect(m === factory[i]).toBe(m !== metal && m !== polymer));
      expect(now.some((m, i) => m === factory[i])).toBe(true);
      return now.find((m) => m === metal || m === polymer);
    });
    expect(new Set(looks).size).toBe(4);
    paintWeapon(gun, 'factory');
    expect(look(gun)).toEqual(factory);
  });
  it('gives the pattern one scale on every part', () => {
    const gun = buildWeapon('m416', false);
    paintWeapon(gun, 'gold');
    const gold = Object.values(camoMaterials('gold')) as THREE.Material[];
    gun.root.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || !gold.includes(o.material)) return;
      const uv = o.geometry.getAttribute('uv1');
      expect(uv.count).toBe(o.geometry.getAttribute('position').count);
      expect(Array.from(uv.array as Float32Array).every((v) => Number.isFinite(v) && Math.abs(v) < 8)).toBe(true);
    });
  });
});
