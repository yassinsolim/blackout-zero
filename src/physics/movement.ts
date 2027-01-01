import { approach, damp, type Vec3 } from '../engine/math';
import type { CharacterBody, CollisionWorld } from './collision';

export const STAND_HEIGHT = 1.8;
export const CROUCH_HEIGHT = 1.2;
export const GRAVITY = 16;
export const JUMP_SPEED = 6;
export const SPEED = { walk: 4.7, sprint: 6.9, crouch: 2.5, ads: 3, slide: 9.2 } as const;
export const SLIDE_TIME = 0.7;

export interface MoveInput {
  /** Strafe, -1 left to 1 right. */
  x: number;
  /** Forward, -1 back to 1 forward. */
  z: number;
  jump: boolean;
  crouch: boolean;
  sprint: boolean;
}

/** Player and bots share this body, so both obey the same movement rules. */
export interface MoverBody extends CharacterBody {
  yaw: number;
  /** 0 standing, 1 crouched. */
  crouch: number;
  sprinting: boolean;
  /** Seconds of slide left. */
  slide: number;
  slideCooldown: number;
}

export const makeBody = (pos: Vec3, yaw = 0): MoverBody => ({
  pos: { ...pos },
  vel: { x: 0, y: 0, z: 0 },
  half: 0.33,
  height: STAND_HEIGHT,
  grounded: true,
  yaw,
  crouch: 0,
  sprinting: false,
  slide: 0,
  slideCooldown: 0,
});

export const eyeHeight = (body: MoverBody): number => body.height - 0.17;

export function stepBody(
  body: MoverBody,
  input: MoveInput,
  world: CollisionWorld,
  dt: number,
  ads = 0,
  mobility = 1,
): void {
  let mx = input.x;
  let mz = input.z;
  const len = Math.hypot(mx, mz);
  if (len > 1) {
    mx /= len;
    mz /= len;
  }
  const sin = Math.sin(body.yaw);
  const cos = Math.cos(body.yaw);
  const wx = mx * cos - mz * sin;
  const wz = -mx * sin - mz * cos;
  const speed = Math.hypot(body.vel.x, body.vel.z);

  body.slideCooldown = Math.max(0, body.slideCooldown - dt);
  if (input.crouch && body.sprinting && body.grounded && body.slide <= 0 && body.slideCooldown <= 0 && speed > 5) {
    body.slide = SLIDE_TIME;
    body.slideCooldown = 1.3;
    body.vel.x = (body.vel.x / speed) * SPEED.slide;
    body.vel.z = (body.vel.z / speed) * SPEED.slide;
  }
  if (body.slide > 0) body.slide = input.crouch ? Math.max(0, body.slide - dt) : 0;
  const sliding = body.slide > 0;

  // Crouch: standing back up needs head room.
  const wantCrouch = input.crouch || sliding;
  const canStand =
    wantCrouch || body.crouch === 0 || !world.overlaps(body.pos.x, body.pos.y + 0.02, body.pos.z, body.half, STAND_HEIGHT);
  body.crouch = approach(body.crouch, wantCrouch || !canStand ? 1 : 0, dt * 6);
  body.height = STAND_HEIGHT + (CROUCH_HEIGHT - STAND_HEIGHT) * body.crouch;

  body.sprinting = input.sprint && mz > 0.5 && ads < 0.2 && !wantCrouch && canStand;

  if (sliding) {
    const k = Math.exp(-1.1 * dt);
    body.vel.x *= k;
    body.vel.z *= k;
  } else {
    const base = (body.sprinting ? SPEED.sprint : SPEED.walk + (SPEED.ads - SPEED.walk) * ads) * mobility;
    const max = base + (Math.min(base, SPEED.crouch) - base) * body.crouch;
    const rate = body.grounded ? 13 : 2.2;
    body.vel.x = damp(body.vel.x, wx * max, rate, dt);
    body.vel.z = damp(body.vel.z, wz * max, rate, dt);
  }

  if (input.jump && body.grounded && body.crouch < 0.6) {
    body.vel.y = JUMP_SPEED;
    body.grounded = false;
    body.slide = 0;
  }
  body.vel.y -= GRAVITY * dt;
  world.move(body, dt);
}
