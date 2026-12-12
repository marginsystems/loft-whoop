export type Vec3Tuple = [number, number, number];
export type QuatTuple = [number, number, number, number];

export type SurfaceKind = 'wood' | 'plaster' | 'ceramic' | 'metal' | 'fabric' | 'plant' | 'glass' | 'plastic';

export interface ColliderOBB {
  id: string;
  kind: SurfaceKind;
  center: Vec3Tuple;
  halfExtents: Vec3Tuple;
  rotY: number;
}

export interface RaceGate {
  index: number;
  id: string;
  label: string;
  position: Vec3Tuple;
  normal: Vec3Tuple;
  shape: 'ring' | 'arch';
  halfWidth: number;
  halfHeight: number;
}

export interface FreestyleGap {
  id: string;
  label: string;
  position: Vec3Tuple;
  normal: Vec3Tuple;
  halfWidth: number;
  halfHeight: number;
  points: number;
}

export interface CameraPreset {
  name: string;
  pos: Vec3Tuple;
  target: Vec3Tuple;
  fov: number;
}

export interface WindowFrameInfo {
  center: Vec3Tuple;
  width: number;
  height: number;
}

export interface LoftManifest {
  roomBounds: {
    min: Vec3Tuple;
    max: Vec3Tuple;
  };
  windowFrames: WindowFrameInfo[];
  windowCenter: Vec3Tuple;
  sun: {
    direction: Vec3Tuple;
    color: Vec3Tuple;
    intensity: number;
  };
  deskLamp: {
    position: Vec3Tuple;
    color: Vec3Tuple;
    intensity: number;
  };
  chandelierLight: {
    position: Vec3Tuple;
    color: Vec3Tuple;
    intensity: number;
  };
  startPad: {
    position: Vec3Tuple;
    yawRad: number;
  };
  lightmapScale: number;
  lightmaps: Record<string, string>;
  meshAtlasMap: Record<string, string>;
  meshMaterialKind: Record<string, SurfaceKind>;
  colliders: ColliderOBB[];
  gates: RaceGate[];
  freestyleGaps: FreestyleGap[];
  cameraPresets: CameraPreset[];
}

export type GameMode = 'gate-attack' | 'freestyle' | 'free-flight';
export type FlightMode = 'angle' | 'acro';
export type FeedMode = 'hd' | 'dvr';
export type MedalTier = 'NONE' | 'BRONZE' | 'SILVER' | 'GOLD' | 'ACE';

export interface ControlInput {
  /** -1 (back) .. +1 (forward pitch) */
  pitch: number;
  /** -1 (left) .. +1 (right roll) */
  roll: number;
  /** -1 (left) .. +1 (right yaw) */
  yaw: number;
  /**
   * Angle mode: -1 (descend) .. 0 (hover assist) .. +1 (punch climb).
   * Acro mode: -1 (idle) .. +1 (full punch-out), or raw stick [-1..1] mapped to [0..1].
   */
  throttle: number;
  /** Trigger Turtle Mode flip-over when inverted */
  turtle: boolean;
}

export interface CollisionImpact {
  point: Vec3Tuple;
  normal: Vec3Tuple;
  speed: number;
  kind: SurfaceKind;
  colliderId: string;
}

export interface WhoopState {
  position: Vec3Tuple;
  velocity: Vec3Tuple;
  /** Quaternion [x, y, z, w] rotating drone body frame to Three.js world frame */
  quat: QuatTuple;
  /** Angular velocity in drone body frame [pitchX, yawY, rollZ] rad/s */
  angVel: Vec3Tuple;
  /** Four brushless motor outputs [FL, FR, RL, RR] in [0..1] */
  motors: [number, number, number, number];
  /** Simulated 1S LiHV cell voltage (3.45V .. 4.30V) */
  batteryV: number;
  /** 0..1 vertical descent prop-wash turbulence */
  propwash: number;
  /** Normalized effective throttle 0..1 */
  throttleOut: number;
  /** Whether drone is currently resting near floor/surface */
  grounded: boolean;
  /** Whether drone is inverted (up · worldUp < 0.25) */
  inverted: boolean;
  /** Distance to closest obstacle surface (meters) */
  nearestObstacleDist: number;
  /** Last collision impact in this step, if any */
  lastImpact: CollisionImpact | null;
}

export interface GhostSample {
  t: number;
  p: Vec3Tuple;
  q: QuatTuple;
}

export interface GhostRecording {
  lapMs: number;
  splitsMs: number[];
  samples: GhostSample[];
  label: string;
}

export interface TrickEvent {
  id: string;
  label: string;
  points: number;
  multiplier: number;
  timestamp: number;
}
