import type { Vec3 } from '../engine/math';
import { BLOCK_MOVE, type CollisionWorld } from '../physics/collision';

export interface NavBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const HALF = 0.34;
const HEIGHT = 1.78;
const DIRS: readonly (readonly [number, number])[] = [
  [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
];

/** Binary min-heap of node ids keyed by a cost array. */
class NodeHeap {
  private readonly ids: number[] = [];
  private readonly keys: number[] = [];
  get size(): number {
    return this.ids.length;
  }
  push(id: number, key: number): void {
    const { ids, keys } = this;
    let i = ids.length;
    ids.push(id);
    keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      ids[i] = ids[p];
      keys[i] = keys[p];
      i = p;
    }
    ids[i] = id;
    keys[i] = key;
  }
  pop(): number {
    const { ids, keys } = this;
    const top = ids[0];
    const id = ids.pop()!;
    const key = keys.pop()!;
    const n = ids.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= key) break;
        ids[i] = ids[c];
        keys[i] = keys[c];
        i = c;
      }
      ids[i] = id;
      keys[i] = key;
    }
    return top;
  }
}

/**
 * Walkable graph sampled from the map's collision boxes, one node per cell and floor level, so
 * stairs and the catwalk need no hand-placed waypoints.
 */
export class NavGraph {
  readonly nodes: Vec3[] = [];
  /** Eight neighbour ids per node, -1 when closed. */
  private links: Int32Array = new Int32Array(0);
  private readonly cells = new Map<number, number[]>();
  private reachable: Uint8Array = new Uint8Array(0);

  constructor(
    private readonly world: CollisionWorld,
    private readonly bounds: NavBounds,
    private readonly cell = 1,
  ) {
    this.sample();
    this.link();
    this.keepLargestRegion();
  }

  private key(cx: number, cz: number): number {
    return cx * 4096 + cz;
  }

  private sample(): void {
    const { bounds: b, cell, world } = this;
    for (let cx = 0, x = b.minX + cell / 2; x < b.maxX; cx++, x += cell) {
      for (let cz = 0, z = b.minZ + cell / 2; z < b.maxZ; cz++, z += cell) {
        const levels = new Set<number>();
        for (const box of world.boxes) {
          if (
            box.flags & BLOCK_MOVE &&
            x + HALF > box.min.x && x - HALF < box.max.x &&
            z + HALF > box.min.z && z - HALF < box.max.z
          )
            levels.add(box.max.y);
        }
        for (const y of levels) {
          if (y > 5 || world.overlaps(x, y + 0.02, z, HALF, HEIGHT)) continue;
          const id = this.nodes.push({ x, y, z }) - 1;
          const k = this.key(cx, cz);
          const list = this.cells.get(k);
          if (list) list.push(id);
          else this.cells.set(k, [id]);
        }
      }
    }
  }

  private link(): void {
    const { nodes, bounds, cell } = this;
    this.links = new Int32Array(nodes.length * 8).fill(-1);
    nodes.forEach((n, id) => {
      const cx = Math.floor((n.x - bounds.minX) / cell);
      const cz = Math.floor((n.z - bounds.minZ) / cell);
      DIRS.forEach(([dx, dz], d) => {
        for (const other of this.cells.get(this.key(cx + dx, cz + dz)) ?? []) {
          const o = nodes[other];
          if (Math.abs(o.y - n.y) < 1.2 && this.walkable(n, o) && this.walkable(o, n)) {
            this.links[id * 8 + d] = other;
            break;
          }
        }
      });
    });
  }

  private keepLargestRegion(): void {
    const region = new Int32Array(this.nodes.length).fill(-1);
    let best = -1;
    let bestSize = 0;
    for (let s = 0; s < this.nodes.length; s++) {
      if (region[s] >= 0) continue;
      const stack = [s];
      region[s] = s;
      let size = 0;
      while (stack.length) {
        const n = stack.pop()!;
        size++;
        for (let d = 0; d < 8; d++) {
          const o = this.links[n * 8 + d];
          if (o >= 0 && region[o] < 0) {
            region[o] = s;
            stack.push(o);
          }
        }
      }
      if (size > bestSize) {
        bestSize = size;
        best = s;
      }
    }
    this.reachable = Uint8Array.from(region, (r) => (r === best ? 1 : 0));
  }

  isReachable(id: number): boolean {
    return this.reachable[id] === 1;
  }

  /** True when a character can walk the straight line from a to b, steps included. */
  walkable(a: Vec3, b: Vec3): boolean {
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(len / 0.25));
    let y = a.y;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const floor = this.world.floorAt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t, y, HALF, HEIGHT);
      if (Number.isNaN(floor) || y - floor > 0.5) return false;
      y = floor;
    }
    return Math.abs(y - b.y) < 0.1;
  }

  /** Closest reachable node, preferring the same floor level. */
  nearest(p: Vec3): number {
    const cx = Math.floor((p.x - this.bounds.minX) / this.cell);
    const cz = Math.floor((p.z - this.bounds.minZ) / this.cell);
    let best = -1;
    let bestD = Infinity;
    for (let r = 0; r <= 6; r++) {
      if (best >= 0 && r > 2) break;
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          for (const id of this.cells.get(this.key(cx + dx, cz + dz)) ?? []) {
            if (!this.reachable[id]) continue;
            const n = this.nodes[id];
            const d = Math.hypot(n.x - p.x, n.z - p.z) + Math.abs(n.y - p.y) * 2.5;
            if (d < bestD) {
              bestD = d;
              best = id;
            }
          }
        }
      }
    }
    return best;
  }

  /**
   * A* over the graph, then string-pulled. Empty when there is no route. Ground within `avoid.r` of
   * `avoid` costs four times as much, which sends a flanker the long way round.
   */
  findPath(from: Vec3, to: Vec3, avoid?: { x: number; z: number; r: number }): Vec3[] {
    const start = this.nearest(from);
    const goal = this.nearest(to);
    if (start < 0 || goal < 0) return [];
    const { nodes, links } = this;
    const g = new Float64Array(nodes.length).fill(Infinity);
    const parent = new Int32Array(nodes.length).fill(-1);
    const closed = new Uint8Array(nodes.length);
    const heap = new NodeHeap();
    const end = nodes[goal];
    const h = (n: Vec3): number => Math.hypot(n.x - end.x, n.y - end.y, n.z - end.z);
    g[start] = 0;
    heap.push(start, h(nodes[start]));
    while (heap.size) {
      const cur = heap.pop();
      if (cur === goal) break;
      if (closed[cur]) continue;
      closed[cur] = 1;
      const c = nodes[cur];
      for (let d = 0; d < 8; d++) {
        const o = links[cur * 8 + d];
        if (o < 0 || closed[o]) continue;
        const n = nodes[o];
        const toll = avoid && Math.hypot(n.x - avoid.x, n.z - avoid.z) < avoid.r ? 4 : 1;
        const cost = g[cur] + Math.hypot(n.x - c.x, n.y - c.y, n.z - c.z) * toll;
        if (cost < g[o]) {
          g[o] = cost;
          parent[o] = cur;
          heap.push(o, cost + h(n));
        }
      }
    }
    if (g[goal] === Infinity) return [];
    const raw: Vec3[] = [];
    for (let n = goal; n >= 0; n = parent[n]) raw.push(nodes[n]);
    raw.reverse();
    return this.smooth(raw);
  }

  private smooth(path: Vec3[]): Vec3[] {
    const out = [path[0]];
    let i = 0;
    while (i < path.length - 1) {
      let j = Math.min(path.length - 1, i + 8);
      while (j > i + 1 && !this.walkable(path[i], path[j])) j--;
      out.push(path[j]);
      i = j;
    }
    return out;
  }

  /**
   * Distance from every node to the goal. One field steers a whole horde, which is far cheaper
   * than a path per zombie.
   */
  flowField(goal: Vec3, out: Float32Array): void {
    out.fill(Infinity);
    const s = this.nearest(goal);
    if (s < 0) return;
    const heap = new NodeHeap();
    out[s] = 0;
    heap.push(s, 0);
    while (heap.size) {
      const cur = heap.pop();
      const c = this.nodes[cur];
      for (let d = 0; d < 8; d++) {
        const o = this.links[cur * 8 + d];
        if (o < 0) continue;
        const n = this.nodes[o];
        const cost = out[cur] + Math.hypot(n.x - c.x, n.y - c.y, n.z - c.z);
        if (cost < out[o] - 1e-4) {
          out[o] = cost;
          heap.push(o, cost);
        }
      }
    }
  }

  /** The neighbour closest to the field's goal, or the node itself at the goal. */
  downhill(id: number, field: Float32Array): number {
    let best = id;
    for (let d = 0; d < 8; d++) {
      const o = this.links[id * 8 + d];
      if (o >= 0 && field[o] < field[best]) best = o;
    }
    return best;
  }
}
