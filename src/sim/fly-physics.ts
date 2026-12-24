import type { ColliderOBB, FlyInputSample, FlyState, Vec3Tuple } from '../types.ts';
import { REMIX } from '../remix.config.ts';
import { resolveWhoopCollision, type RoomShell } from './collision.ts';

export const FLY_RADIUS = 0.045;
export const FLY_MAX_PITCH = (60 * Math.PI) / 180;

export const FLY_CRUISE_SPEED = REMIX.player.flySpeed;
export const FLY_STRAFE_SPEED = REMIX.player.strafeSpeed;
export const FLY_VERT_SPEED = REMIX.player.climbSpeed;
export const FLY_DASH_SPEED = REMIX.player.dashSpeed;
export const FLY_DASH_DURATION = REMIX.player.dashSeconds;
export const FLY_DASH_COOLDOWN = REMIX.player.dashCooldown;
export const FLY_DASH_COST = REMIX.player.dashCost;
export const FLY_STAMINA_REGEN = REMIX.player.dashRefill;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function createInitialFlyState(position: Vec3Tuple, yawRad: number): FlyState {
  return {
    position: [position[0], position[1], position[2]],
    velocity: [0, 0, 0],
    yaw: yawRad,
    pitch: -0.05,
    visualBank: 0,
    visualPitch: 0,
    stamina: 1.0,
    dashTimer: 0,
    dashCooldown: 0,
    dashDir: [-Math.sin(yawRad), 0, -Math.cos(yawRad)],
    nearestObstacleDist: 2.0,
    grounded: false,
    caught: false,
    lastImpact: null,
  };
}

export function getFlyAimDirection(yaw: number, pitch: number): Vec3Tuple {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}

export function getFlyRightDirection(yaw: number): Vec3Tuple {
  return [Math.cos(yaw), 0, -Math.sin(yaw)];
}

/**
 * Pure deterministic, zero-nausea agile housefly flight physics.
 * - Moving mouse turns yaw & pitch 1:1 with zero horizon rolling!
 * - W flies straight toward where you're aiming (including diving/climbing cleanly).
 * - A/D strafes crisply while banking ONLY the 3D fly body visually (camera stays rock-steady!).
 * - Shift / Right-Click triggers an agile Buzz-Dash burst with brief dodge i-frames!
 */
export function stepFlyPhysics(
  state: FlyState,
  input: FlyInputSample,
  shell: RoomShell,
  colliders: readonly ColliderOBB[],
  dt: number,
): { state: FlyState; dashedNow: boolean } {
  if (state.caught) {
    return {
      state: { ...state, lastImpact: null },
      dashedNow: false,
    };
  }

  // 1. Direct 1:1 yaw & pitch orientation (never tilts camera horizon!)
  let yaw = state.yaw + input.yawDelta;
  while (yaw > Math.PI) yaw -= Math.PI * 2;
  while (yaw < -Math.PI) yaw += Math.PI * 2;
  const pitch = clamp(state.pitch + input.pitchDelta, -FLY_MAX_PITCH, FLY_MAX_PITCH);

  const aim = getFlyAimDirection(yaw, pitch);
  const right = getFlyRightDirection(yaw);

  // 2. Buzz-Dash trigger & stamina management
  let stamina = clamp(state.stamina + FLY_STAMINA_REGEN * dt, 0, 1);
  let dashTimer = Math.max(0, state.dashTimer - dt);
  let dashCooldown = Math.max(0, state.dashCooldown - dt);
  let dashDir: Vec3Tuple = [state.dashDir[0], state.dashDir[1], state.dashDir[2]];
  let dashedNow = false;

  if (input.dashPressed && dashCooldown <= 0 && dashTimer <= 0 && stamina >= FLY_DASH_COST) {
    stamina = Math.max(0, stamina - FLY_DASH_COST);
    dashTimer = FLY_DASH_DURATION;
    dashCooldown = FLY_DASH_COOLDOWN;
    dashedNow = true;

    // Dash along active WASD input direction if held, otherwise straight ahead!
    let dx = 0;
    let dy = 0;
    let dz = 0;
    if (Math.abs(input.forward) > 0.05 || Math.abs(input.strafe) > 0.05 || Math.abs(input.vertical) > 0.05) {
      dx = aim[0] * input.forward + right[0] * input.strafe;
      dy = aim[1] * input.forward + input.vertical * 0.85;
      dz = aim[2] * input.forward + right[2] * input.strafe;
    } else {
      dx = aim[0];
      dy = aim[1];
      dz = aim[2];
    }
    const dLen = Math.hypot(dx, dy, dz) || 1;
    dashDir = [dx / dLen, dy / dLen, dz / dLen];
  }

  // 3. Target agile insect velocity (instant hover-stop when keys released — zero frustrating drift!)
  let targetVx = 0;
  let targetVy = 0;
  let targetVz = 0;

  if (dashTimer > 0) {
    const dashCurve = 0.62 + 0.38 * (dashTimer / FLY_DASH_DURATION);
    targetVx = dashDir[0] * FLY_DASH_SPEED * dashCurve;
    targetVy = dashDir[1] * FLY_DASH_SPEED * dashCurve;
    targetVz = dashDir[2] * FLY_DASH_SPEED * dashCurve;
  } else {
    const fwdSpeed = input.forward >= 0 ? FLY_CRUISE_SPEED : FLY_CRUISE_SPEED * 0.68;
    targetVx = aim[0] * input.forward * fwdSpeed + right[0] * input.strafe * FLY_STRAFE_SPEED;
    targetVy = aim[1] * input.forward * fwdSpeed + input.vertical * FLY_VERT_SPEED;
    targetVz = aim[2] * input.forward * fwdSpeed + right[2] * input.strafe * FLY_STRAFE_SPEED;

    // Normalize diagonal overspeed slightly so diagonal flight feels smooth & predictable
    const tMag = Math.hypot(targetVx, targetVy, targetVz);
    const maxMag = FLY_CRUISE_SPEED * 1.12;
    if (tMag > maxMag) {
      const s = maxMag / tMag;
      targetVx *= s;
      targetVy *= s;
      targetVz *= s;
    }
  }

  // Snappy exponential insect acceleration & crisp air-brake damping
  const hasMoveInput =
    dashTimer > 0 ||
    Math.abs(input.forward) > 0.02 ||
    Math.abs(input.strafe) > 0.02 ||
    Math.abs(input.vertical) > 0.02;
  const accelRate = dashTimer > 0 ? 28.0 : hasMoveInput ? 11.5 : 8.5;
  const blend = 1 - Math.exp(-accelRate * dt);

  const vx = state.velocity[0] + (targetVx - state.velocity[0]) * blend;
  const vy = state.velocity[1] + (targetVy - state.velocity[1]) * blend;
  const vz = state.velocity[2] + (targetVz - state.velocity[2]) * blend;

  const rawPos: Vec3Tuple = [
    state.position[0] + vx * dt,
    state.position[1] + vy * dt,
    state.position[2] + vz * dt,
  ];

  // 4. Forgiving room shell + loft furniture OBB collision slide
  const col = resolveWhoopCollision(rawPos, [vx, vy, vz], FLY_RADIUS, shell, colliders, 0.25, 0.14);

  // 5. Purely cosmetic 3D fly mesh banking (camera horizon NEVER rolls!)
  const yawBank = clamp(-input.yawDelta * 8.0, -0.35, 0.35);
  const targetBank = clamp(input.strafe * 0.42 + yawBank, -0.52, 0.52);
  const targetVisPitch = clamp(input.forward * 0.24 + (dashTimer > 0 ? 0.22 : 0), -0.35, 0.45);
  const visBlend = 1 - Math.exp(-12.0 * dt);
  const visualBank = state.visualBank + (targetBank - state.visualBank) * visBlend;
  const visualPitch = state.visualPitch + (targetVisPitch - state.visualPitch) * visBlend;

  return {
    state: {
      position: col.position,
      velocity: col.velocity,
      yaw,
      pitch,
      visualBank,
      visualPitch,
      stamina,
      dashTimer,
      dashCooldown,
      dashDir,
      nearestObstacleDist: col.nearestObstacleDist,
      grounded: col.grounded,
      caught: false,
      lastImpact: col.impact,
    },
    dashedNow,
  };
}
