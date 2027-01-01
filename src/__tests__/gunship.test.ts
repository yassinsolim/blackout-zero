import { describe, expect, it } from 'vitest';
import { dist, mulberry32, type Vec3 } from '../engine/math';
import { Gunship, GUNSHIP_TIME, ROUND_RADIUS, roundDamage, type Round } from '../modes/gunship';
import { BoxList } from '../maps/types';
import { CollisionWorld } from '../physics/collision';

const DT = 1 / 60;
const ground = new BoxList().add('asphalt', 0, -1, 0, 60, 1, 60);
const fly = (boxes: BoxList, prey: { pos: Vec3; height: number; alive: boolean }[], seconds: number) => {
  const ship = new Gunship(new CollisionWorld(boxes.boxes), mulberry32(2));
  const landed: (Round & { time: number })[] = [];
  ship.call({ x: 0, y: 0, z: 0 });
  let end = 0;
  for (let t = 0; t < seconds; t += DT) {
    ship.update(DT, prey, () => {}, (r) => landed.push({ ...r, time: t }));
    if (ship.active) end = t;
  }
  return { ship, landed, end };
};
const person = (x: number, z: number) => ({ pos: { x, y: 0, z }, height: 1.8, alive: true });

describe('gunship', () => {
  it('stays for 15 seconds, circles overhead and keeps firing at an exposed enemy', () => {
    const { ship, landed, end } = fly(ground, [person(6, 4)], 20);
    expect(end).toBeCloseTo(GUNSHIP_TIME, 1);
    expect(ship.active).toBe(false);
    expect(ship.pos.y).toBeGreaterThan(20);
    expect(landed.length).toBe(ship.fired);
    expect(landed.length).toBeGreaterThan(30);
    expect(Math.max(...landed.map((r) => dist(r, { x: 6, y: 0, z: 4 })))).toBeLessThan(ROUND_RADIUS);
  });
  it('sweeps to the target before firing, instead of snapping to it', () => {
    const { landed } = fly(ground, [person(20, 20)], 6);
    expect(landed[0].time).toBeGreaterThan(1.5);
  });
  it('does not see people under a roof, the dead, or an empty map', () => {
    const roofed = new BoxList().add('asphalt', 0, -1, 0, 60, 1, 60).add('steel', 6, 3, 4, 14, 0.2, 14);
    expect(fly(roofed, [person(6, 4)], 16).ship.fired).toBe(0);
    expect(fly(ground, [{ ...person(6, 4), alive: false }], 16).ship.fired).toBe(0);
    expect(fly(ground, [], 16).ship.fired).toBe(0);
  });
  it('a close round kills, a far one wounds, and cover helps', () => {
    expect(roundDamage(0.5, false)).toBeGreaterThanOrEqual(100);
    expect(roundDamage(2.5, false)).toBeGreaterThan(20);
    expect(roundDamage(2.5, false)).toBeLessThan(100);
    expect(roundDamage(0.5, true)).toBeLessThan(50);
    expect(roundDamage(ROUND_RADIUS, false)).toBe(0);
  });
});
