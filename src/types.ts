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
}

export type GameMode = 'escape' | 'endless';
export type CameraViewMode = 'third-person' | 'first-person';
export type MedalTier = 'NONE' | 'BRONZE' | 'SILVER' | 'GOLD' | 'ACE';

export interface FlyInputSample {
  /** Direct yaw delta in radians accumulated since last frame (mouse X + arrow turn) */
  yawDelta: number;
  /** Direct pitch delta in radians accumulated since last frame (mouse Y) */
  pitchDelta: number;
  /** -1 (back/brake) .. +1 (forward along aim direction) */
  forward: number;
  /** -1 (strafe left) .. +1 (strafe right) */
  strafe: number;
  /** -1 (descend C/Ctrl) .. +1 (ascend Space) */
  vertical: number;
  /** True on rising edge or held Dash trigger (Shift / Right-Click) */
  dashPressed: boolean;
}

export interface CollisionImpact {
  point: Vec3Tuple;
  normal: Vec3Tuple;
  speed: number;
  kind: SurfaceKind;
  colliderId: string;
}

export interface FlyState {
  position: Vec3Tuple;
  velocity: Vec3Tuple;
  /** World heading in radians (0 = -Z, +PI/2 = -X left, -PI/2 = +X right) */
  yaw: number;
  /** Pitch in radians (+up, -down), clamped to ±60° */
  pitch: number;
  /** Purely cosmetic 3D fly mesh bank angle in radians (camera roll stays 0.0!) */
  visualBank: number;
  /** Purely cosmetic 3D fly mesh pitch lean */
  visualPitch: number;
  /** 0..1 dash stamina (refills over time + instant burst on snack eat / close call) */
  stamina: number;
  /** Remaining seconds of active Buzz-Dash turbo + i-frames */
  dashTimer: number;
  /** Cooldown before next dash */
  dashCooldown: number;
  /** Direction of current dash burst */
  dashDir: Vec3Tuple;
  /** Distance to closest furniture/wall obstacle */
  nearestObstacleDist: number;
  /** True when resting very close to a surface */
  grounded: boolean;
  /** True when grabbed by the lizard's sticky tongue */
  caught: boolean;
  /** Last collision impact on this tick */
  lastImpact: CollisionImpact | null;
}

export type LizardAiState = 'PATROL' | 'CHASE' | 'AIM_LOCK' | 'TONGUE_EXTEND' | 'TONGUE_RETRACT' | 'CAUGHT_CHEW' | 'COOLDOWN';

export interface LizardPerch {
  id: string;
  label: string;
  position: Vec3Tuple;
  surfaceY: number;
  neighbors: string[];
}

export interface LizardState {
  position: Vec3Tuple;
  /** Heading in radians (0 = +Z local model forward) */
  yaw: number;
  /** Visual pitch when climbing up/down between floor and tables */
  climbPitch: number;
  aiState: LizardAiState;
  stateTimer: number;
  /** Current perch id & target perch id */
  currentPerchId: string;
  targetPerchId: string;
  moveProgress: number;
  moveStartPos: Vec3Tuple;
  moveEndPos: Vec3Tuple;
  moveSpeed: number;
  /** 0..1 aggression / frenzy multiplier (ramps up as snacks are eaten & when window unlocks!) */
  aggression: number;
  /** 0..1 telegraph lock progress while AIM_LOCK (inflates orange throat pouch + hiss!) */
  aimLockProgress: number;
  /** Exact world position of lizard mouth origin */
  mouthPos: Vec3Tuple;
  /** Locked target position the tongue shoots toward */
  tongueTarget: Vec3Tuple;
  /** Current world tip position of the sticky tongue */
  tongueTip: Vec3Tuple;
  /** 0 (inside mouth) .. 1 (fully extended) */
  tongueExtension: number;
  /** True if the current strike has already triggered a close-call reward */
  closeCallAwarded: boolean;
  /** True if the tongue has stuck onto the fly */
  flyStuckToTongue: boolean;
  /** Walking animation phase */
  crawlPhase: number;
  /** Distance from lizard mouth to fly */
  distToFly: number;
  /** True if lizard has clear LOS to the fly */
  hasLineOfSight: boolean;
}

export type SnackKind = 'croissant' | 'apple' | 'honey' | 'sugar' | 'nectar' | 'dewdrop';

export interface SnackItem {
  id: string;
  label: string;
  kind: SnackKind;
  position: Vec3Tuple;
  collected: boolean;
  respawnTimer: number;
}

export interface SimEvent {
  type:
    | 'snack_eat'
    | 'fly_dash'
    | 'fly_bump'
    | 'lizard_hiss'
    | 'lizard_step'
    | 'tongue_snap'
    | 'close_call'
    | 'warning_shot'
    | 'fly_caught'
    | 'window_unlocked'
    | 'fly_escaped';
  position?: Vec3Tuple;
  label?: string;
  points?: number;
  speed?: number;
  surface?: SurfaceKind;
}

export interface GameSessionStats {
  mode: GameMode;
  snacksEaten: number;
  snacksRequired: number;
  closeCalls: number;
  score: number;
  combo: number;
  comboTimer: number;
  elapsedSec: number;
  windowUnlocked: boolean;
  outcome: 'playing' | 'caught' | 'escaped';
  medal: MedalTier;
}
