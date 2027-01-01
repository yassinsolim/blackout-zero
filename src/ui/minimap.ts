import type { Vec3 } from '../engine/math';
import type { MapData } from '../maps/types';

export interface Blip {
  x: number;
  z: number;
  yaw: number;
  kind: 'ally' | 'enemy' | 'ping';
  alpha: number;
}

const SCALE = 8;
/** Metres across the radar. */
const SPAN = 34;
/** Contacts further away than this sit on the rim, so a UAV always shows a direction. */
const RIM = SPAN / 2 - 1.3;

/** Circular radar that turns with the player. The map itself is drawn once. */
export class Minimap {
  private readonly base = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly cx: number;
  private readonly cz: number;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    map: MapData,
  ) {
    this.ctx = canvas.getContext('2d')!;
    const { minX, maxX, minZ, maxZ } = map.bounds;
    this.cx = minX;
    this.cz = minZ;
    this.base.width = (maxX - minX) * SCALE;
    this.base.height = (maxZ - minZ) * SCALE;
    const c = this.base.getContext('2d')!;
    c.fillStyle = 'rgba(150,170,190,0.16)';
    c.fillRect(0, 0, this.base.width, this.base.height);
    for (const b of map.boxes) {
      if (b.surface === 'none' || b.max.y < 0.5) continue;
      const over = b.min.y > 1;
      c.fillStyle = over ? 'rgba(240,180,60,0.35)' : b.max.y > 1.7 ? 'rgba(205,220,235,0.72)' : 'rgba(170,190,210,0.4)';
      c.fillRect((b.min.x - minX) * SCALE, (b.min.z - minZ) * SCALE, (b.max.x - b.min.x) * SCALE, (b.max.z - b.min.z) * SCALE);
    }
  }

  /** `sweep` is the UAV's progress 0..1, or -1 when none is up. */
  draw(pos: Vec3, yaw: number, blips: readonly Blip[], sweep: number): void {
    const c = this.ctx;
    const s = this.canvas.width;
    const r = s / 2;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, s, s);
    c.save();
    c.beginPath();
    c.arc(r, r, r - 4, 0, 7);
    c.fillStyle = 'rgba(8,12,18,0.72)';
    c.fill();
    c.clip();
    const zoom = s / (SPAN * SCALE);
    c.translate(r, r);
    c.rotate(yaw);
    c.scale(zoom, zoom);
    c.translate(-(pos.x - this.cx) * SCALE, -(pos.z - this.cz) * SCALE);
    c.drawImage(this.base, 0, 0);
    for (const b of blips) {
      c.save();
      c.globalAlpha = b.alpha;
      const dx = b.x - pos.x;
      const dz = b.z - pos.z;
      const k = b.kind === 'ally' ? 1 : Math.min(1, RIM / Math.max(RIM, Math.hypot(dx, dz)));
      c.translate((pos.x + dx * k - this.cx) * SCALE, (pos.z + dz * k - this.cz) * SCALE);
      if (b.kind === 'ally') {
        c.rotate(-b.yaw);
        c.fillStyle = '#4db4ff';
        c.beginPath();
        c.moveTo(0, -7);
        c.lineTo(5, 6);
        c.lineTo(-5, 6);
        c.fill();
      } else {
        c.fillStyle = '#ff3b2a';
        c.beginPath();
        c.arc(0, 0, 5.2, 0, 7);
        c.fill();
      }
      c.restore();
    }
    c.restore();
    if (sweep >= 0) {
      c.save();
      c.beginPath();
      c.arc(r, r, r - 4, 0, 7);
      c.clip();
      const y = s - sweep * s * 1.15;
      const g = c.createLinearGradient(0, y, 0, y + 60);
      g.addColorStop(0, 'rgba(90,255,170,0.75)');
      g.addColorStop(1, 'rgba(90,255,170,0)');
      c.fillStyle = g;
      c.fillRect(0, y, s, 60);
      c.restore();
    }
    c.fillStyle = '#fff';
    c.beginPath();
    c.moveTo(r, r - 13);
    c.lineTo(r + 9, r + 10);
    c.lineTo(r, r + 5);
    c.lineTo(r - 9, r + 10);
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.35)';
    c.lineWidth = 4;
    c.beginPath();
    c.arc(r, r, r - 4, 0, 7);
    c.stroke();
  }
}
