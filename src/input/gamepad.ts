import { clamp, wrapAngle, type Vec3 } from '../engine/math';

export const DEADZONE = 0.16;

/** Radial dead zone, rescaled so the stick still starts from zero, with a response curve. */
export function shapeStick(x: number, y: number, curve = 1): { x: number; y: number } {
  const len = Math.hypot(x, y);
  if (len < DEADZONE) return { x: 0, y: 0 };
  const k = clamp((len - DEADZONE) / (1 - DEADZONE), 0, 1) ** curve / len;
  return { x: x * k, y: y * k };
}

export interface AssistResult {
  /** Look speed multiplier while near a target. */
  slow: number;
  yaw: number;
  pitch: number;
}

const ASSIST_CONE = 0.1;

/**
 * Gentle stick aim assist: slows the look near a visible target and, while aiming, drifts
 * towards it. It never locks on: the pull is a fraction of a slow turn.
 */
export function aimAssist(eye: Vec3, yaw: number, pitch: number, targets: readonly Vec3[], ads: number): AssistResult {
  let best = ASSIST_CONE;
  let dy = 0;
  let dp = 0;
  for (const t of targets) {
    const dx = t.x - eye.x;
    const dz = t.z - eye.z;
    const flat = Math.hypot(dx, dz);
    if (flat < 1 || flat > 45) continue;
    const a = wrapAngle(Math.atan2(-dx, -dz) - yaw);
    const b = Math.atan2(t.y - eye.y, flat) - pitch;
    const d = Math.hypot(a, b);
    if (d < best) {
      best = d;
      dy = a;
      dp = b;
    }
  }
  const near = 1 - best / ASSIST_CONE;
  return { slow: 1 - near * 0.45, yaw: dy * near * ads * 2.4, pitch: dp * near * ads * 2.4 };
}

/** Standard-mapping button numbers. */
export const PAD = {
  A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, L3: 10, R3: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15,
} as const;

export const activePad = (): Gamepad | null => {
  for (const p of navigator.getGamepads?.() ?? []) if (p?.connected && p.mapping === 'standard') return p;
  return null;
};

export function rumble(strong: number, weak: number, ms: number): void {
  const pad = activePad();
  void pad?.vibrationActuator?.playEffect('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: weak }).catch(() => {});
}
