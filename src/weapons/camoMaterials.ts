import * as THREE from 'three';
import { CAMO_SIZE as SIZE, PATTERNS, type CamoId } from './camos';

function texture(data: Uint8Array): THREE.DataTexture {
  const t = new THREE.DataTexture(data, SIZE, SIZE);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.channel = 1; // `Kit.finish` lays the pattern out in metres on the second UV set
  t.needsUpdate = true;
  return t;
}

/** The part's own colour only shades a camo, so a black receiver still turns gold. */
function shadeByPart(m: THREE.MeshStandardMaterial): void {
  m.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader.replace(
      '#include <color_fragment>',
      'diffuseColor.rgb *= 0.5 + 0.5 * smoothstep(0.0, 0.09, dot(vColor.rgb, vec3(0.333)));',
    );
  };
  m.customProgramCacheKey = () => 'camo';
}

const made = new Map<CamoId, { metal: THREE.Material; polymer: THREE.Material }>();

/** Shared materials for a camo; built on first use. */
export function camoMaterials(id: Exclude<CamoId, 'factory'>): { metal: THREE.Material; polymer: THREE.Material } {
  let m = made.get(id);
  if (m) return m;
  const { shade, metalness, roughness } = PATTERNS[id];
  const color = new Uint8Array(SIZE * SIZE * 4);
  const glow = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const t = shade((x + 0.5) / SIZE, (y + 0.5) / SIZE);
      const i = (y * SIZE + x) * 4;
      for (let c = 0; c < 3; c++) {
        color[i + c] = Math.round(t.rgb[c] * 255);
        glow[i + c] = Math.round(t.rgb[c] * t.glow * 255);
      }
      color[i + 3] = glow[i + 3] = 255;
    }
  const map = texture(color);
  const emissive = id === 'neon' ? { emissiveMap: texture(glow), emissive: 0xffffff, emissiveIntensity: 1.5 } : {};
  const make = (extra: number): THREE.Material => {
    const mat = new THREE.MeshStandardMaterial({ map, vertexColors: true, metalness, roughness: roughness + extra, ...emissive });
    shadeByPart(mat);
    return mat;
  };
  made.set(id, (m = { metal: make(0), polymer: make(0.1) }));
  return m;
}
