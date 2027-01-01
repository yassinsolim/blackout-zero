import { describe, expect, it } from 'vitest';
import {
  BLOCK_ALL, BLOCK_MOVE, CollisionWorld, makeHit, rayBox, rayTarget, STEP_HEIGHT, type Box, type HitZone, type Target,
} from '../physics/collision';
import { CROUCH_HEIGHT, makeBody, SPEED, STAND_HEIGHT, stepBody, type MoveInput } from '../physics/movement';

const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, flags = BLOCK_ALL): Box => ({
  min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 }, flags,
});
const floor = box(-50, -1, -50, 50, 0, 50);
const idle: MoveInput = { x: 0, z: 0, jump: false, crouch: false, sprint: false };
const v = (x: number, y: number, z: number) => ({ x, y, z });
const DT = 1 / 60;

describe('raycasts', () => {
  const b = box(-1, 0, -6, 1, 2, -5);
  it('reports distance and face normal', () => {
    const hit = makeHit();
    expect(rayBox(v(0, 1, 0), v(0, 0, -1), b.min, b.max, 100, hit)).toBe(5);
    expect([hit.nx, hit.ny, hit.nz]).toEqual([0, 0, 1]);
  });
  it('misses beside, behind, beyond range and from inside', () => {
    expect(rayBox(v(2, 1, 0), v(0, 0, -1), b.min, b.max, 100)).toBe(-1);
    expect(rayBox(v(0, 1, 0), v(0, 0, 1), b.min, b.max, 100)).toBe(-1);
    expect(rayBox(v(0, 1, 0), v(0, 0, -1), b.min, b.max, 4.9)).toBe(-1);
    expect(rayBox(v(0, 1, -5.5), v(0, 0, -1), b.min, b.max, 100)).toBe(-1);
  });
  it('picks the nearest box and ignores movement-only ones', () => {
    const near = box(-1, 0, -4, 1, 2, -3);
    const ghost = box(-1, 0, -2, 1, 2, -1, BLOCK_MOVE);
    const w = new CollisionWorld([b, near, ghost]);
    const hit = makeHit();
    expect(w.raycast(v(0, 1, 0), v(0, 0, -1), 100, hit)).toBe(true);
    expect(hit.box).toBe(near);
    expect(hit.t).toBe(3);
    expect(w.clear(v(0, 1, 0), v(0, 1, -2.5))).toBe(true);
    expect(w.clear(v(0, 1, 0), v(0, 1, -5))).toBe(false);
  });
});

describe('hit zones', () => {
  const t: Target = { id: 1, team: 1, alive: true, pos: v(0, 0, -10), height: 1.8, radius: 0.3 };
  const zoneAt = (y: number, x = 0): HitZone | null => {
    const z: { value: HitZone } = { value: 'body' };
    return rayTarget(v(x, y, 0), v(0, 0, -1), t, 100, z) < 0 ? null : z.value;
  };
  it('tells head, body and legs apart', () => {
    expect(zoneAt(1.65)).toBe('head');
    expect(zoneAt(1.2)).toBe('body');
    expect(zoneAt(0.4)).toBe('legs');
  });
  it('misses over the head, past the shoulder and beside the neck', () => {
    expect(zoneAt(1.85)).toBeNull();
    expect(zoneAt(1.2, 0.35)).toBeNull();
    expect(zoneAt(1.65, 0.25)).toBeNull();
  });
  it('is not hit beyond the nearest wall', () => {
    expect(rayTarget(v(0, 1, 0), v(0, 0, -1), t, 5, { value: 'body' })).toBe(-1);
  });
});

describe('movement', () => {
  const walk = (boxes: Box[], input: Partial<MoveInput>, seconds: number, body = makeBody(v(0, 0, 0))) => {
    const w = new CollisionWorld([floor, ...boxes]);
    for (let t = 0; t < seconds; t += DT) stepBody(body, { ...idle, ...input }, w, DT);
    return body;
  };
  const speedOf = (b: ReturnType<typeof makeBody>) => Math.hypot(b.vel.x, b.vel.z);

  it('walks forward along -z at yaw 0, and no faster diagonally', () => {
    const b = walk([], { z: 1 }, 1.5);
    expect(b.pos.z).toBeLessThan(-5);
    expect(b.pos.x).toBeCloseTo(0);
    expect(speedOf(b)).toBeCloseTo(SPEED.walk, 1);
    expect(speedOf(walk([], { x: 1, z: 1 }, 1.5))).toBeCloseTo(SPEED.walk, 1);
  });
  it('sprints forward only', () => {
    expect(speedOf(walk([], { z: 1, sprint: true }, 1.5))).toBeCloseTo(SPEED.sprint, 1);
    expect(speedOf(walk([], { z: -1, sprint: true }, 1.5))).toBeCloseTo(SPEED.walk, 1);
  });
  it('stops at a wall and slides along it', () => {
    const wall = box(-20, 0, -3, 20, 3, -2);
    const b = walk([wall], { x: 1, z: 1 }, 2);
    expect(b.pos.z).toBeCloseTo(-2 + b.half, 2);
    expect(b.pos.x).toBeGreaterThan(4);
  });
  it('does not tunnel through a thin wall at low frame rates', () => {
    const w = new CollisionWorld([floor, box(-20, 0, -3, 20, 3, -2.8)]);
    const b = makeBody(v(0, 0, -2));
    for (let i = 0; i < 40; i++) stepBody(b, { ...idle, z: 1, sprint: true }, w, 1 / 20);
    expect(b.pos.z).toBeGreaterThan(-2.8);
  });
  it('climbs a step but not a ledge', () => {
    expect(walk([box(-5, 0, -9, 5, STEP_HEIGHT - 0.02, -1)], { z: 1 }, 1).pos.y).toBeCloseTo(0.4, 2);
    const blocked = walk([box(-5, 0, -9, 5, 0.6, -1)], { z: 1 }, 1);
    expect(blocked.pos.y).toBeCloseTo(0);
    expect(blocked.pos.z).toBeGreaterThan(-1);
  });
  it('jumps, lands, and cannot jump in the air', () => {
    const w = new CollisionWorld([floor]);
    const b = makeBody(v(0, 0, 0));
    let top = 0;
    for (let i = 0; i < 90; i++) {
      stepBody(b, { ...idle, jump: true && i < 30 }, w, DT);
      top = Math.max(top, b.pos.y);
    }
    expect(top).toBeGreaterThan(1);
    expect(top).toBeLessThan(1.3);
    expect(b.grounded).toBe(true);
  });
  it('crouches, and stays down under a low roof', () => {
    const roof = box(-2, 1.4, -2, 2, 2, 2);
    const w = new CollisionWorld([floor, roof]);
    const b = makeBody(v(0, 0, 4));
    for (let i = 0; i < 180; i++) stepBody(b, { ...idle, z: i < 110 ? 1 : 0, crouch: i < 130 }, w, DT);
    expect(Math.abs(b.pos.z)).toBeLessThan(2);
    expect(b.height).toBeCloseTo(CROUCH_HEIGHT);
    b.pos.z = 8;
    for (let i = 0; i < 30; i++) stepBody(b, idle, w, DT);
    expect(b.height).toBeCloseTo(STAND_HEIGHT);
  });
  it('slides out of a sprint and ends crouched', () => {
    const w = new CollisionWorld([floor]);
    const b = makeBody(v(0, 0, 0));
    for (let i = 0; i < 60; i++) stepBody(b, { ...idle, z: 1, sprint: true }, w, DT);
    stepBody(b, { ...idle, z: 1, sprint: true, crouch: true }, w, DT);
    expect(b.slide).toBeGreaterThan(0);
    expect(speedOf(b)).toBeGreaterThan(SPEED.sprint);
    for (let i = 0; i < 90; i++) stepBody(b, { ...idle, z: 1, crouch: true }, w, DT);
    expect(b.slide).toBe(0);
    expect(speedOf(b)).toBeCloseTo(SPEED.crouch, 1);
  });
});
