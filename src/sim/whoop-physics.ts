import type { ColliderOBB, ControlInput, FlightMode, QuatTuple, Vec3Tuple, WhoopState } from '../types.ts';
import { resolveWhoopCollision, type RoomShell } from './collision.ts';

export const WHOOP_FIXED_DT = 1 / 120;
export const WHOOP_RADIUS = 0.052; // 65mm tiny-whoop with translucent prop guards (~104mm total span)
export const GRAVITY = 9.81;

export interface WhoopParams {
  massKg: number;
  /** Maximum total vertical thrust-to-weight ratio (3.2 = snappy indoor race whoop!) */
  maxTwr: number;
  /** Linear & quadratic aerodynamic drag */
  linearDrag: number;
  quadDrag: number;
  /** Max tilt angle in Angle/Horizon assist mode (radians) */
  angleMaxTiltRad: number;
  /** Acro angular rate ceiling (rad/s) */
  acroPitchRollRate: number;
  acroYawRate: number;
  /** Angle mode yaw rate (rad/s) */
  angleYawRate: number;
}

export const DEFAULT_WHOOP_PARAMS: WhoopParams = {
  massKg: 0.028, // Authentic 28g 1S 65mm brushless Tiny Whoop!
  maxTwr: 3.15,
  linearDrag: 0.55,
  quadDrag: 0.145,
  angleMaxTiltRad: (44 * Math.PI) / 180,
  acroPitchRollRate: (560 * Math.PI) / 180,
  acroYawRate: (390 * Math.PI) / 180,
  angleYawRate: (230 * Math.PI) / 180,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function quatNormalize(q: QuatTuple): QuatTuple {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (len < 1e-8) return [0, 0, 0, 1];
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

export function quatMultiply(a: QuatTuple, b: QuatTuple): QuatTuple {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function quatFromYawPitchRoll(yaw: number, pitch: number, roll: number): QuatTuple {
  // Intrinsic Y-X-Z (yaw around +Y, pitch around local +X, roll around local +Z)
  const cy = Math.cos(yaw * 0.5);
  const sy = Math.sin(yaw * 0.5);
  const cp = Math.cos(pitch * 0.5);
  const sp = Math.sin(pitch * 0.5);
  const cr = Math.cos(roll * 0.5);
  const sr = Math.sin(roll * 0.5);

  const qYaw: QuatTuple = [0, sy, 0, cy];
  const qPitch: QuatTuple = [sp, 0, 0, cp];
  const qRoll: QuatTuple = [0, 0, sr, cr];
  return quatNormalize(quatMultiply(quatMultiply(qYaw, qPitch), qRoll));
}

export function rotateVecByQuat(v: Vec3Tuple, q: QuatTuple): Vec3Tuple {
  const [vx, vy, vz] = v;
  const [qx, qy, qz, qw] = q;
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

export function extractYawPitchRoll(q: QuatTuple): { yaw: number; pitch: number; roll: number } {
  // Forward vector in world space = rotate([0, 0, -1], q)
  const fwd = rotateVecByQuat([0, 0, -1], q);
  const right = rotateVecByQuat([1, 0, 0], q);
  const up = rotateVecByQuat([0, 1, 0], q);
  const yaw = Math.atan2(-fwd[0], -fwd[2]);
  // Pitch positive = nose up, negative = nose down
  const pitch = Math.asin(clamp(fwd[1], -1, 1));
  // Roll around forward axis (positive = right wing down -> local -Z roll)
  const roll = Math.atan2(-right[1], up[1]);
  return { yaw, pitch, roll };
}

/** Betaflight-style smooth super-expo curve for precise center control + snappy flips */
function expoCurve(x: number, expo = 0.42): number {
  const c = clamp(x, -1, 1);
  return c * (1 - expo) + c * c * c * expo;
}

export function createInitialWhoopState(position: Vec3Tuple, yawRad: number): WhoopState {
  return {
    position: [position[0], position[1], position[2]],
    velocity: [0, 0, 0],
    quat: quatFromYawPitchRoll(yawRad, 0, 0),
    angVel: [0, 0, 0],
    motors: [0.22, 0.22, 0.22, 0.22],
    batteryV: 4.22,
    propwash: 0,
    throttleOut: 0.31,
    grounded: false,
    inverted: false,
    nearestObstacleDist: 2.0,
    lastImpact: null,
  };
}

/**
 * Pure deterministic fixed-step (dt = 1/120) 65mm Tiny-Whoop quadcopter physics step.
 * Mutates nothing in inputs; returns a clean updated WhoopState!
 */
export function stepWhoopPhysics(
  state: WhoopState,
  input: ControlInput,
  flightMode: FlightMode,
  shell: RoomShell,
  colliders: readonly ColliderOBB[],
  dt = WHOOP_FIXED_DT,
  params: WhoopParams = DEFAULT_WHOOP_PARAMS,
): WhoopState {
  const pitchIn = clamp(input.pitch, -1, 1);
  const rollIn = clamp(input.roll, -1, 1);
  const yawIn = clamp(input.yaw, -1, 1);
  const thrIn = clamp(input.throttle, -1, 1);

  let [qx, qy, qz, qw] = state.quat;
  let [wx, wy, wz] = state.angVel;
  let [vx, vy, vz] = state.velocity;
  const [px, py, pz] = state.position;

  const upWorld = rotateVecByQuat([0, 1, 0], state.quat);
  const inverted = upWorld[1] < 0.25;

  // 1. Attitude / Rate Controller -> Body Angular Velocity [wx=pitch, wy=yaw, wz=roll]
  // Note: Local +X = right, so positive pitch around +X pitches nose UP; W (+pitchIn) pitches nose DOWN (-wx)!
  // Local +Z = back, so positive roll around +Z rolls LEFT wing down; D (+rollIn) rolls RIGHT wing down (-wz)!
  // Local +Y = up, so positive yaw around +Y turns LEFT; right (+yawIn) turns RIGHT (-wy)!
  let torquePitch = 0;
  let torqueYaw = 0;
  let torqueRoll = 0;

  if (input.turtle && inverted) {
    // Turtle mode: strong roll flip torque + micro hop to right the drone cleanly!
    const targetRollRate = 11.5;
    wz += (targetRollRate - wz) * Math.min(1, dt * 22);
    wx *= Math.exp(-dt * 8);
    wy *= Math.exp(-dt * 8);
    if (state.grounded) {
      vy = Math.max(vy, 1.45);
    }
  } else if (flightMode === 'angle') {
    // HORIZON / ANGLE ASSIST: Super responsive, self-leveling, crisp banking & diving!
    const { yaw, pitch, roll } = extractYawPitchRoll(state.quat);
    // W (+1) pitches nose forward/down (negative pitch angle), D (+1) banks right (+roll angle)
    const targetPitch = -pitchIn * params.angleMaxTiltRad;
    const targetRoll = rollIn * params.angleMaxTiltRad;

    const pitchErr = targetPitch - pitch;
    const rollErr = targetRoll - roll;

    // Desired body rates from PD attitude error
    const desiredWx = clamp(pitchErr * 10.5, -8.5, 8.5);
    // Note: roll angle increases when rolling right, which is negative rotation around local +Z
    const desiredWz = clamp(-rollErr * 11.5, -9.5, 9.5);
    const desiredWy = -expoCurve(yawIn, 0.28) * params.angleYawRate;

    const resp = Math.min(1, dt * 20);
    torquePitch = (desiredWx - wx) * 0.22;
    torqueRoll = (desiredWz - wz) * 0.22;
    torqueYaw = (desiredWy - wy) * 0.18;

    wx += (desiredWx - wx) * resp;
    wy += (desiredWy - wy) * Math.min(1, dt * 18);
    wz += (desiredWz - wz) * resp;

    // Gentle upright recovery if accidentally flipped in Angle mode
    if (upWorld[1] < 0.1) {
      const targetQ = quatFromYawPitchRoll(yaw, targetPitch, -targetRoll);
      const blend = Math.min(1, dt * 6);
      qx += (targetQ[0] - qx) * blend;
      qy += (targetQ[1] - qy) * blend;
      qz += (targetQ[2] - qz) * blend;
      qw += (targetQ[3] - qw) * blend;
    }
  } else {
    // FULL ACRO MODE: Pure unlocked Betaflight rates for 360° Power Loops, Barrel Rolls & Split-S!
    const desiredWx = -expoCurve(pitchIn, 0.45) * params.acroPitchRollRate;
    const desiredWz = -expoCurve(rollIn, 0.45) * params.acroPitchRollRate;
    const desiredWy = -expoCurve(yawIn, 0.35) * params.acroYawRate;

    const resp = Math.min(1, dt * 24);
    torquePitch = (desiredWx - wx) * 0.24;
    torqueRoll = (desiredWz - wz) * 0.24;
    torqueYaw = (desiredWy - wy) * 0.18;

    wx += (desiredWx - wx) * resp;
    wy += (desiredWy - wy) * Math.min(1, dt * 20);
    wz += (desiredWz - wz) * resp;
  }

  // Integrate quaternion: dq/dt = 0.5 * q * [wx, wy, wz, 0]
  const qDot = quatMultiply([qx, qy, qz, qw], [wx, wy, wz, 0]);
  const nextQuat = quatNormalize([
    qx + 0.5 * qDot[0] * dt,
    qy + 0.5 * qDot[1] * dt,
    qz + 0.5 * qDot[2] * dt,
    qw + 0.5 * qDot[3] * dt,
  ]);

  const bodyUp = rotateVecByQuat([0, 1, 0], nextQuat);

  // 2. Throttle & Thrust Calculation (TWR = 3.15:1)
  const hoverThrottle = 1 / params.maxTwr; // ~0.317
  let throttleOut: number;

  if (flightMode === 'angle') {
    // Smooth hover-hold neutral band + tilt compensation so forward flight stays level & effortless!
    const cosTilt = clamp(bodyUp[1], 0.46, 1.0);
    const tiltCompHover = hoverThrottle / cosTilt;
    if (Math.abs(thrIn) < 0.04) {
      // Auto altitude stabilization when neither climbing nor diving
      const vertAssist = clamp(-vy * 0.125, -0.22, 0.28);
      throttleOut = clamp(tiltCompHover + vertAssist, 0.08, 0.96);
    } else if (thrIn > 0) {
      throttleOut = clamp(tiltCompHover + thrIn * (1.0 - tiltCompHover), 0.1, 1.0);
    } else {
      // Negative throttle smoothly dives down without completely stalling propellers (airmode idle!)
      throttleOut = clamp(tiltCompHover + thrIn * (tiltCompHover - 0.06), 0.06, 0.95);
    }
  } else {
    // Acro mode: map [-1..+1] throttle smoothly (0 -> gentle hover/airmode cruise, +1 -> full punch, -1 -> 6% airmode idle)
    if (thrIn >= 0) {
      throttleOut = clamp(hoverThrottle + thrIn * (1.0 - hoverThrottle), 0.06, 1.0);
    } else {
      throttleOut = clamp(hoverThrottle + thrIn * (hoverThrottle - 0.06), 0.06, 1.0);
    }
  }

  // Ground cushion / micro ground effect when skimming < 0.22m above floor
  const groundEffect = py < 0.24 ? 1 + (1 - clamp(py / 0.24, 0, 1)) * 0.08 : 1.0;

  // Prop-wash turbulence when dropping rapidly straight down into our own dirty air!
  const speedSq = vx * vx + vy * vy + vz * vz;
  const speed = Math.sqrt(speedSq);
  const horizSpeed = Math.hypot(vx, vz);
  const descentRatio = vy < -1.4 ? clamp((-vy - 1.4) / 3.5, 0, 1) * clamp(1 - horizSpeed / 3.2, 0.15, 1) : 0;
  const propwash = state.propwash + (descentRatio - state.propwash) * Math.min(1, dt * 8);

  // Thrust force along drone body +Y
  const thrustAccel = throttleOut * params.maxTwr * GRAVITY * groundEffect;
  let ax = bodyUp[0] * thrustAccel;
  let ay = bodyUp[1] * thrustAccel - GRAVITY;
  let az = bodyUp[2] * thrustAccel;

  // Subtle deterministic prop-wash buffet (gentle micro oscillation on fast vertical drops)
  if (propwash > 0.05) {
    const tPhase = (px * 19.3 + py * 27.1 + pz * 14.7) * 2.5;
    ax += Math.sin(tPhase) * propwash * 0.85;
    az += Math.cos(tPhase * 1.3) * propwash * 0.85;
  }

  // Linear + Quadratic aerodynamic drag (authentic indoor 65mm tiny-whoop terminal speed ~10-13 m/s)
  const dragFactor = params.linearDrag + params.quadDrag * speed;
  ax -= vx * dragFactor;
  ay -= vy * dragFactor;
  az -= vz * dragFactor;

  // Integrate velocity & position
  vx += ax * dt;
  vy += ay * dt;
  vz += az * dt;

  const rawPos: Vec3Tuple = [px + vx * dt, py + vy * dt, pz + vz * dt];

  // 3. Exact Loft Shell + Decomposed OBB Collision Resolution
  const col = resolveWhoopCollision(rawPos, [vx, vy, vz], WHOOP_RADIUS, shell, colliders);

  // Damp wild spin on duct-guard bump so brushing a chair leg stays super recoverable!
  if (col.impact && col.impact.speed > 0.45) {
    wx *= 0.55;
    wy *= 0.65;
    wz *= 0.55;
  }

  // 4. 4-Motor Thrust Mix [FL, FR, RL, RR] (drives realistic 4-motor brushless WebAudio & prop visuals!)
  const mFL = clamp(throttleOut - torquePitch + torqueRoll - torqueYaw, 0.05, 1.0);
  const mFR = clamp(throttleOut - torquePitch - torqueRoll + torqueYaw, 0.05, 1.0);
  const mRL = clamp(throttleOut + torquePitch + torqueRoll + torqueYaw, 0.05, 1.0);
  const mRR = clamp(throttleOut + torquePitch - torqueRoll - torqueYaw, 0.05, 1.0);

  // 5. Realistic 1S LiHV Battery Voltage Sag under Punch-Outs
  const targetV = 4.22 - throttleOut * throttleOut * 0.56 - (speed > 6 ? 0.06 : 0);
  const batteryV = state.batteryV + (targetV - state.batteryV) * Math.min(1, dt * 3.5);

  return {
    position: col.position,
    velocity: col.velocity,
    quat: nextQuat,
    angVel: [wx, wy, wz],
    motors: [mFL, mFR, mRL, mRR],
    batteryV,
    propwash,
    throttleOut,
    grounded: col.grounded,
    inverted,
    nearestObstacleDist: col.nearestObstacleDist,
    lastImpact: col.impact,
  };
}
