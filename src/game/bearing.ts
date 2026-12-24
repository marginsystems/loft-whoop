import type { Vec3Tuple } from '../types.ts';

/** How far a fly with this heading must turn to look straight at a point, in radians. Right and up are positive. */
export function turnToSee(yaw: number, pitch: number, from: Vec3Tuple, to: Vec3Tuple): { right: number; up: number } {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const turn = yaw - Math.atan2(-dx, -dz);
  return {
    right: Math.atan2(Math.sin(turn), Math.cos(turn)),
    up: Math.atan2(dy, Math.hypot(dx, dz)) - pitch,
  };
}
