import type {
  ColliderOBB,
  FlyInputSample,
  FlyState,
  GameMode,
  GameSessionStats,
  LizardPerch,
  LizardState,
  MedalTier,
  SimEvent,
  SnackItem,
  Vec3Tuple,
} from '../types.ts';
import { REMIX } from '../remix.config.ts';
import { pointToOBBDist, segmentIntersectsObbAabb, type RoomShell } from './collision.ts';
import { createInitialFlyState, FLY_DASH_COOLDOWN, FLY_DASH_DURATION, stepFlyPhysics } from './fly-physics.ts';

const HUNTER = REMIX.hunter;

export const ESCAPE_WINDOW_POS: Vec3Tuple = [0.0, 2.15, 3.22];
export const ESCAPE_WINDOW_RADIUS = 0.56;
export const SNACKS_REQUIRED_FOR_ESCAPE = REMIX.snacks.needed;

/**
 * How much gentler Rex is before the first snack. It fades out with every snack and is gone at `snacks`,
 * so a new player learns the dash from slow, short strikes and everybody else meets the full Rex.
 */
export const WARM_UP = REMIX.warmUp;

/** Curated elevation-accurate furniture & floor perches across the Cycles-baked sunlit loft. */
export const LOFT_PERCHES: readonly LizardPerch[] = [
  { id: 'dining_west', label: 'Dining Table', position: [0.85, 0.78, 1.15], surfaceY: 0.78, neighbors: ['dining_east', 'floor_center', 'shelf_top', 'window_sill_center'] },
  { id: 'dining_east', label: 'Dining Table', position: [2.25, 0.78, 1.15], surfaceY: 0.78, neighbors: ['dining_west', 'floor_north', 'mezz_south', 'window_sill_center'] },
  { id: 'coffee_table', label: 'Coffee Table', position: [-2.55, 0.595, -0.55], surfaceY: 0.595, neighbors: ['sofa_top', 'floor_salon', 'shelf_top', 'console_west'] },
  { id: 'sofa_top', label: 'Leather Sofa', position: [-2.55, 0.81, -2.45], surfaceY: 0.81, neighbors: ['coffee_table', 'shelf_top', 'study_desk'] },
  { id: 'shelf_top', label: 'Oak Shelf', position: [-0.30, 1.88, -0.55], surfaceY: 1.88, neighbors: ['dining_west', 'coffee_table', 'sofa_top', 'floor_north', 'floor_center'] },
  { id: 'study_desk', label: 'Study Desk', position: [1.45, 0.865, -2.85], surfaceY: 0.865, neighbors: ['floor_north', 'sofa_top', 'mezz_north'] },
  { id: 'mezz_north', label: 'Mezzanine', position: [3.85, 1.92, -0.75], surfaceY: 1.92, neighbors: ['mezz_south', 'study_desk', 'floor_north'] },
  { id: 'mezz_south', label: 'Mezzanine Balcony', position: [3.85, 1.92, 1.45], surfaceY: 1.92, neighbors: ['mezz_north', 'dining_east', 'window_sill_center'] },
  { id: 'floor_center', label: 'Loft Floor', position: [-0.30, 0.0, 1.55], surfaceY: 0.0, neighbors: ['dining_west', 'floor_salon', 'window_sill_center', 'shelf_top'] },
  { id: 'floor_salon', label: 'Salon Rug', position: [-2.55, 0.0, 1.45], surfaceY: 0.0, neighbors: ['coffee_table', 'floor_center', 'window_sill_west', 'console_west'] },
  { id: 'floor_north', label: 'Study Floor', position: [1.25, 0.0, -1.05], surfaceY: 0.0, neighbors: ['dining_east', 'study_desk', 'shelf_top', 'mezz_north'] },
  { id: 'window_sill_center', label: 'Escape Window Sill', position: [0.0, 0.49, 3.08], surfaceY: 0.49, neighbors: ['dining_west', 'dining_east', 'floor_center', 'window_sill_west', 'mezz_south'] },
  { id: 'window_sill_west', label: 'West Window Sill', position: [-3.10, 0.49, 3.08], surfaceY: 0.49, neighbors: ['floor_salon', 'window_sill_center', 'console_west'] },
  { id: 'console_west', label: 'West Console', position: [-4.55, 0.89, 1.30], surfaceY: 0.89, neighbors: ['coffee_table', 'floor_salon', 'window_sill_west'] },
];

const PERCH_BY_ID = new Map<string, LizardPerch>(LOFT_PERCHES.map((p) => [p.id, p]));

const SNACK_PRESETS: readonly Omit<SnackItem, 'collected' | 'respawnTimer'>[] = REMIX.snacks.spots;

function dist3(a: Vec3Tuple, b: Vec3Tuple): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerpAngle(cur: number, target: number, alpha: number): number {
  let diff = target - cur;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return cur + diff * clamp(alpha, 0, 1);
}

/** Distance from point P to line segment AB (used for accurate sticky tongue hit & close-call tests!). */
export function pointToSegmentDist(p: Vec3Tuple, a: Vec3Tuple, b: Vec3Tuple): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (lenSq < 1e-8) return dist3(p, a);
  const t = clamp(((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / lenSq, 0, 1);
  const cx = a[0] + abx * t;
  const cy = a[1] + aby * t;
  const cz = a[2] + abz * t;
  return Math.hypot(p[0] - cx, p[1] - cy, p[2] - cz);
}

const losCandidates: ColliderOBB[] = [];

/** Checks if the segment from lizard mouth to fly is unobstructed by major solid furniture OBBs. */
export function hasClearTongueLOS(
  from: Vec3Tuple,
  to: Vec3Tuple,
  colliders: readonly ColliderOBB[],
): boolean {
  const fx = from[0];
  const fy = from[1];
  const fz = from[2];
  const tx = to[0];
  const ty = to[1];
  const tz = to[2];

  losCandidates.length = 0;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    // Ignore tiny props & ceiling beams so tongue can shoot cleanly across tabletops
    if (c.id.startsWith('Arch_CeilingBeam') || c.id.startsWith('Col_Plant')) continue;
    if (segmentIntersectsObbAabb(fx, fy, fz, tx, ty, tz, c, 0.03)) {
      losCandidates.push(c);
    }
  }
  if (losCandidates.length === 0) return true;

  const dx = tx - fx;
  const dy = ty - fy;
  const dz = tz - fz;
  const steps = 8;
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const x = fx + dx * t;
    const y = fy + dy * t;
    const z = fz + dz * t;
    for (let i = 0; i < losCandidates.length; i++) {
      if (pointToOBBDist(x, y, z, losCandidates[i]) < 0.03) return false;
    }
  }
  return true;
}

export function computeMouthPos(pos: Vec3Tuple, yaw: number): Vec3Tuple {
  // Lizard model (0.72x scale) faces +Z locally; snout mouth sits ~0.34m forward and +0.15m above perch surface
  const forward = 0.34 * REMIX.hunter.size;
  return [pos[0] + Math.sin(yaw) * forward, pos[1] + 0.15 * REMIX.hunter.size, pos[2] + Math.cos(yaw) * forward];
}

/** Escape medals from the best down, and the time that earns each. */
export const ESCAPE_MEDALS: readonly { tier: MedalTier; within: number }[] = [
  { tier: 'ACE', within: REMIX.score.medalSeconds.ace },
  { tier: 'GOLD', within: REMIX.score.medalSeconds.gold },
  { tier: 'SILVER', within: REMIX.score.medalSeconds.silver },
  { tier: 'BRONZE', within: Infinity },
];

/** The time medals are given for: every close call takes a second and a half off. */
export function medalTime(elapsedSec: number, closeCalls: number): number {
  return elapsedSec - closeCalls * 1.5;
}

export function computeEscapeMedal(elapsedSec: number, closeCalls: number): MedalTier {
  const time = medalTime(elapsedSec, closeCalls);
  return ESCAPE_MEDALS.find((m) => time <= m.within)!.tier;
}

/** Closer to Rex than this, a snack is bait: his mouth reaches the way to it. */
export const GUARDED_SNACK = 1.3;

/**
 * The snack the marker sends the player to: the nearest one Rex is not sitting beside, or the nearest of all when
 * he sits beside every one left. It stays with `current` until another is clearly nearer, so it does not flicker.
 */
export function pickMarkedSnack(
  snacks: readonly SnackItem[],
  fly: Vec3Tuple,
  rex: Vec3Tuple,
  current: SnackItem | null = null,
): SnackItem | null {
  let best: SnackItem | null = null;
  let bestWay = Infinity;
  for (const s of snacks) {
    if (s.collected) continue;
    const way = dist3(s.position, fly) + (dist3(s.position, rex) < GUARDED_SNACK ? 100 : 0) - (s === current ? 0.3 : 0);
    if (way < bestWay) {
      bestWay = way;
      best = s;
    }
  }
  return best;
}

export function computeEndlessMedal(score: number): MedalTier {
  if (score >= REMIX.score.medalPoints.ace) return 'ACE';
  if (score >= REMIX.score.medalPoints.gold) return 'GOLD';
  if (score >= REMIX.score.medalPoints.silver) return 'SILVER';
  if (score >= REMIX.score.medalPoints.bronze) return 'BRONZE';
  return 'NONE';
}

export class FlyVsLizardSim {
  readonly shell: RoomShell;
  readonly colliders: readonly ColliderOBB[];
  fly: FlyState;
  lizard: LizardState;
  snacks: SnackItem[];
  stats: GameSessionStats;
  /** While true the clock stands still and Rex only watches. The player's first move ends it; looking around does not. */
  waiting = false;
  /** Strikes that miss on purpose. A player who has never dodged gets one, so the first lesson is not the last. */
  warningShots = 0;
  /** Set when the fly flew into his mouth instead of being shot. */
  caughtInJaws = false;
  /** Seconds since the last dash. */
  sinceDash = Infinity;
  private stepSoundAccum = 0;

  constructor(shell: RoomShell, colliders: readonly ColliderOBB[], mode: GameMode = 'escape') {
    this.shell = shell;
    this.colliders = colliders;
    this.fly = createInitialFlyState([-3.15, 1.35, 1.85], -0.82);
    this.lizard = this.createInitialLizard();
    this.snacks = this.createSnacks(mode);
    this.stats = this.createInitialStats(mode);
  }

  private createInitialLizard(): LizardState {
    const startPerch = PERCH_BY_ID.get('dining_west')!;
    const yaw = Math.atan2(-3.15 - startPerch.position[0], 1.85 - startPerch.position[2]);
    const mouth = computeMouthPos(startPerch.position, yaw);
    return {
      position: [...startPerch.position],
      yaw,
      climbPitch: 0,
      aiState: 'CHASE',
      stateTimer: 1.2,
      currentPerchId: startPerch.id,
      targetPerchId: startPerch.id,
      moveProgress: 1,
      moveStartPos: [...startPerch.position],
      moveEndPos: [...startPerch.position],
      moveSpeed: HUNTER.runSpeed,
      aggression: 0.15,
      aimLockProgress: 0,
      mouthPos: mouth,
      tongueTarget: [...mouth],
      tongueTip: [...mouth],
      tongueExtension: 0,
      closeCallAwarded: false,
      flyStuckToTongue: false,
      crawlPhase: 0,
      distToFly: 4.5,
      hasLineOfSight: true,
    };
  }

  private createSnacks(mode: GameMode): SnackItem[] {
    const list = mode === 'escape' ? SNACK_PRESETS.slice(0, SNACKS_REQUIRED_FOR_ESCAPE) : SNACK_PRESETS;
    return list.map((s) => ({
      ...s,
      position: [...s.position],
      collected: false,
      respawnTimer: 0,
    }));
  }

  private createInitialStats(mode: GameMode): GameSessionStats {
    return {
      mode,
      snacksEaten: 0,
      snacksRequired: SNACKS_REQUIRED_FOR_ESCAPE,
      closeCalls: 0,
      score: 0,
      combo: 1,
      comboTimer: 0,
      elapsedSec: 0,
      windowUnlocked: false,
      outcome: 'playing',
      medal: 'NONE',
    };
  }

  reset(mode: GameMode = this.stats.mode): void {
    // Spawn fly hovering cleanly in sunlit salon looking toward dining table & lizard!
    this.fly = createInitialFlyState([-3.15, 1.35, 1.85], -1.25);
    this.lizard = this.createInitialLizard();
    this.snacks = this.createSnacks(mode);
    this.stats = this.createInitialStats(mode);
    this.stepSoundAccum = 0;
    this.sinceDash = Infinity;
    this.caughtInJaws = false;
  }

  /** Chooses the neighbor perch (or current perch) that gets Rex closest to a target 3D point. */
  private pickNextPerchToward(currentId: string, goal: Vec3Tuple): LizardPerch {
    const cur = PERCH_BY_ID.get(currentId) ?? LOFT_PERCHES[0];
    let best = cur;
    let bestScore = dist3(cur.position, goal);

    for (const nid of cur.neighbors) {
      const n = PERCH_BY_ID.get(nid);
      if (!n) continue;
      // Slight preference for elevated furniture perches if the fly is flying high
      const heightDiff = Math.abs(n.position[1] + 0.35 - goal[1]);
      const score = dist3(n.position, goal) + heightDiff * 0.35;
      if (score < bestScore - 0.12) {
        bestScore = score;
        best = n;
      }
    }
    return best;
  }

  step(dt: number, input: FlyInputSample): SimEvent[] {
    const events: SimEvent[] = [];
    if (this.stats.outcome === 'escaped') {
      this.stepFreeFlight(dt);
      return events;
    }

    // If caught, animate fly getting reeled straight into Rex's chomping jaws!
    if (this.stats.outcome === 'caught') {
      this.stepCaughtReel(dt);
      return events;
    }

    if (this.waiting) {
      if (input.forward === 0 && input.strafe === 0 && input.vertical === 0 && !input.dashPressed) {
        this.fly = stepFlyPhysics(this.fly, input, this.shell, this.colliders, dt).state;
        return events;
      }
      this.waiting = false;
    }

    this.stats.elapsedSec += dt;
    if (this.stats.comboTimer > 0) {
      this.stats.comboTimer = Math.max(0, this.stats.comboTimer - dt);
      if (this.stats.comboTimer === 0) {
        this.stats.combo = 1;
      }
    }

    // 1. Step Agile Fly Flight Physics
    const flyRes = stepFlyPhysics(this.fly, input, this.shell, this.colliders, dt);
    this.fly = flyRes.state;
    this.sinceDash += dt;
    if (flyRes.dashedNow) {
      this.sinceDash = 0;
      events.push({ type: 'fly_dash', position: [...this.fly.position] });
    }
    if (this.fly.lastImpact && this.fly.lastImpact.speed > 0.65) {
      events.push({
        type: 'fly_bump',
        position: [...this.fly.lastImpact.point],
        speed: this.fly.lastImpact.speed,
        surface: this.fly.lastImpact.kind,
      });
    }

    // 2. Check Sugar Snack Pickups (+ Endless Respawn)
    for (const snack of this.snacks) {
      if (snack.collected) {
        if (this.stats.mode === 'endless') {
          snack.respawnTimer -= dt;
          if (snack.respawnTimer <= 0) {
            snack.collected = false;
          }
        }
        continue;
      }

      if (dist3(this.fly.position, snack.position) <= REMIX.snacks.eatDistance) {
        snack.collected = true;
        snack.respawnTimer = REMIX.snacks.respawnSeconds;
        this.stats.snacksEaten += 1;
        this.stats.combo = Math.min(REMIX.score.maxCombo, this.stats.combo + 1);
        this.stats.comboTimer = REMIX.score.comboSeconds;
        const pts = REMIX.score.snackPoints * this.stats.combo;
        this.stats.score += pts;
        // Eating sugar instantly restores dash energy!
        this.fly.stamina = Math.min(1.0, this.fly.stamina + REMIX.snacks.dashRefill);

        events.push({
          type: 'snack_eat',
          position: [...snack.position],
          label: snack.label,
          points: pts,
        });

        if (
          this.stats.mode === 'escape' &&
          !this.stats.windowUnlocked &&
          this.stats.snacksEaten >= this.stats.snacksRequired
        ) {
          this.stats.windowUnlocked = true;
          events.push({
            type: 'window_unlocked',
            position: [...ESCAPE_WINDOW_POS],
            label: 'ESCAPE WINDOW OPEN!',
          });
        }
      }
    }

    // 3. Check Escape Window Victory!
    if (this.stats.mode === 'escape' && this.stats.windowUnlocked) {
      if (dist3(this.fly.position, ESCAPE_WINDOW_POS) <= ESCAPE_WINDOW_RADIUS) {
        this.stats.outcome = 'escaped';
        const timeBonus = Math.max(200, Math.round((65 - this.stats.elapsedSec) * 35));
        this.stats.score += 1000 + timeBonus;
        this.stats.medal = computeEscapeMedal(this.stats.elapsedSec, this.stats.closeCalls);
        events.push({
          type: 'fly_escaped',
          position: [...ESCAPE_WINDOW_POS],
          points: 1000 + timeBonus,
        });
        return events;
      }
    }

    // 4. Step Rex the Lizard Predator AI & Sticky Tongue Attack!
    this.stepLizard(dt, events);

    return events;
  }

  /** After the win the fly keeps going, out through the window and up into the sun. The clock has stopped. */
  private stepFreeFlight(dt: number): void {
    const fly = this.fly;
    const blend = 1 - Math.exp(-4 * dt);
    const out: Vec3Tuple = [0.5, 1.1, 3.4];
    fly.velocity = fly.velocity.map((v, i) => v + (out[i] - v) * blend) as Vec3Tuple;
    fly.position = fly.position.map((p, i) => p + fly.velocity[i] * dt) as Vec3Tuple;
    fly.yaw = lerpAngle(fly.yaw, Math.atan2(-out[0], -out[2]), blend);
    fly.pitch += (0.3 - fly.pitch) * blend;
    fly.visualBank -= fly.visualBank * blend;
    fly.dashTimer = Math.max(0, fly.dashTimer - dt);
  }

  private stepCaughtReel(dt: number): void {
    const liz = this.lizard;
    liz.stateTimer += dt;
    liz.tongueExtension = Math.max(0, liz.tongueExtension - dt * 3.8);
    const mouth = computeMouthPos(liz.position, liz.yaw);
    liz.mouthPos = mouth;
    const t = liz.tongueExtension;
    liz.tongueTip = [
      mouth[0] + (liz.tongueTarget[0] - mouth[0]) * t,
      mouth[1] + (liz.tongueTarget[1] - mouth[1]) * t,
      mouth[2] + (liz.tongueTarget[2] - mouth[2]) * t,
    ];
    // Fly stays glued straight to the retracting sticky pink tongue!
    this.fly.position = [...liz.tongueTip];
    this.fly.velocity = [0, 0, 0];
  }

  private stepLizard(dt: number, events: SimEvent[]): void {
    const liz = this.lizard;
    const fly = this.fly;

    // Aggression scales cleanly with snacks eaten, time, and window unlock frenzy
    const snackProg = clamp(this.stats.snacksEaten / SNACKS_REQUIRED_FOR_ESCAPE, 0, 1.4);
    liz.aggression = clamp(
      HUNTER.angerAtStart + snackProg * HUNTER.angerFromSnacks + (this.stats.windowUnlocked ? HUNTER.angerWhenOpen : 0),
      HUNTER.angerAtStart,
      1.0,
    );

    const mouth = computeMouthPos(liz.position, liz.yaw);
    liz.mouthPos = mouth;
    liz.distToFly = dist3(mouth, fly.position);
    liz.hasLineOfSight = liz.distToFly < 3.6 && hasClearTongueLOS(mouth, fly.position, this.colliders);

    const gentle = clamp(1 - this.stats.snacksEaten / WARM_UP.snacks, 0, 1);
    const strikeRange = HUNTER.reach + liz.aggression * HUNTER.reachAngry - gentle * WARM_UP.reach; // tongue reach, 2.95m at full aggression
    const aimDuration = HUNTER.warningSeconds - liz.aggression * HUNTER.warningAngry + gentle * WARM_UP.warning; // readable telegraph, down to 0.54s
    const commitTime = 0.16 + gentle * WARM_UP.commit;

    // Helper: smoothly turn Rex toward a world point
    const facePoint = (pt: Vec3Tuple, rate: number) => {
      const desiredYaw = Math.atan2(pt[0] - liz.position[0], pt[2] - liz.position[2]);
      liz.yaw = lerpAngle(liz.yaw, desiredYaw, Math.min(1, dt * rate));
    };

    if (liz.aiState === 'PATROL' || liz.aiState === 'CHASE') {
      liz.aimLockProgress = Math.max(0, liz.aimLockProgress - dt * 4);
      liz.tongueExtension = 0;
      liz.tongueTip = [...mouth];

      // Decide strategic hunting goal: if window unlocked & fly is near south, guard the window sill!
      const flyNearWindow = this.stats.windowUnlocked && fly.position[2] > 0.6;
      const huntGoal: Vec3Tuple = flyNearWindow
        ? [ESCAPE_WINDOW_POS[0], 0.5, ESCAPE_WINDOW_POS[2] - 0.15]
        : fly.position;

      // Move smoothly along perch graph if currently traveling
      if (liz.moveProgress < 1) {
        const segLen = Math.max(0.25, dist3(liz.moveStartPos, liz.moveEndPos));
        const speed = HUNTER.runSpeed + liz.aggression * HUNTER.runSpeedAngry - gentle * WARM_UP.speed; // up to 3.0 m/s frantic gecko scramble!
        liz.moveSpeed = speed;
        liz.moveProgress = Math.min(1, liz.moveProgress + (speed * dt) / segLen);
        const s = liz.moveProgress;
        // Smooth ease-in-out vertical arc when leaping/climbing onto furniture!
        const ease = s < 0.5 ? 2 * s * s : 1 - Math.pow(-2 * s + 2, 2) / 2;
        const dy = liz.moveEndPos[1] - liz.moveStartPos[1];
        const hopArc = Math.abs(dy) > 0.2 ? Math.sin(s * Math.PI) * 0.22 : 0;

        liz.position = [
          liz.moveStartPos[0] + (liz.moveEndPos[0] - liz.moveStartPos[0]) * ease,
          liz.moveStartPos[1] + dy * ease + hopArc,
          liz.moveStartPos[2] + (liz.moveEndPos[2] - liz.moveStartPos[2]) * ease,
        ];
        liz.climbPitch = clamp(-Math.atan2(dy, segLen) * Math.sin(s * Math.PI) * 0.8, -0.55, 0.55);
        facePoint(liz.moveEndPos, 9.5);
        liz.crawlPhase += dt * (11.5 + liz.aggression * 5.0);

        this.stepSoundAccum += dt;
        if (this.stepSoundAccum >= 0.48) {
          this.stepSoundAccum = 0;
          events.push({ type: 'lizard_step', position: [...liz.position] });
        }

        if (liz.moveProgress >= 1) {
          liz.currentPerchId = liz.targetPerchId;
          liz.position = [...liz.moveEndPos];
          liz.climbPitch = 0;
          liz.stateTimer = 0.25;
        }
      } else {
        // Seated on a perch: stare directly at the fly!
        liz.climbPitch *= Math.exp(-dt * 10);
        facePoint(fly.position, 8.0);
        liz.stateTimer -= dt;

        // If fly is inside tongue strike range with clear LOS -> LOCK ON & HISS!
        if (liz.distToFly <= strikeRange && liz.hasLineOfSight) {
          liz.aiState = 'AIM_LOCK';
          liz.stateTimer = aimDuration;
          liz.aimLockProgress = 0.01;
          liz.closeCallAwarded = false;
          events.push({ type: 'lizard_hiss', position: [...mouth] });
          return;
        }

        // Otherwise scramble toward the next perch closer to the fly!
        if (liz.stateTimer <= 0) {
          const nextPerch = this.pickNextPerchToward(liz.currentPerchId, huntGoal);
          if (nextPerch.id !== liz.currentPerchId) {
            liz.targetPerchId = nextPerch.id;
            liz.moveStartPos = [...liz.position];
            liz.moveEndPos = [...nextPerch.position];
            liz.moveProgress = 0;
          } else {
            // Already on best perch; keep tracking tightly
            liz.stateTimer = 0.35;
          }
        }
      }
    } else if (liz.aiState === 'AIM_LOCK') {
      // Tense predatory crouch: orange throat inflates, eyes lock on, brief track before committing!
      facePoint(fly.position, 14.0);
      liz.stateTimer -= dt;
      liz.aimLockProgress = clamp(1 - liz.stateTimer / Math.max(0.1, aimDuration), 0, 1);

      // Update predicted intercept target until he commits (so last-second jukes/dashes dodge cleanly!)
      if (liz.stateTimer > commitTime) {
        const lead = 0.08;
        liz.tongueTarget = [
          fly.position[0] + fly.velocity[0] * lead,
          fly.position[1] + fly.velocity[1] * lead,
          fly.position[2] + fly.velocity[2] * lead,
        ];
      }
      if (fly.dashTimer > 0) {
        // Remember that the player actively evasive-dashed out of Rex's lock-on!
        liz.flyStuckToTongue = false;
      }

      // Cancel if fly escaped far out of range before snap
      if (liz.distToFly > strikeRange + 1.15) {
        liz.aiState = 'CHASE';
        liz.aimLockProgress = 0;
        liz.stateTimer = 0.2;
        return;
      }

      if (liz.stateTimer <= 0) {
        // Clamp tongue max length cleanly
        const mNow = computeMouthPos(liz.position, liz.yaw);
        liz.mouthPos = mNow;
        let dx = liz.tongueTarget[0] - mNow[0];
        const dy = liz.tongueTarget[1] - mNow[1];
        let dz = liz.tongueTarget[2] - mNow[2];
        if (this.warningShots > 0) {
          // Whip past on the side the fly is not heading to, wide enough that nobody mistakes it for a hit.
          const side = fly.velocity[0] * dz - fly.velocity[2] * dx > 0 ? -1 : 1;
          const flat = Math.hypot(dx, dz) || 1;
          [dx, dz] = [dx + (side * dz * 0.6) / flat, dz - (side * dx * 0.6) / flat];
        }
        const maxReach = strikeRange + 0.35;
        const s = Math.min(1, maxReach / (Math.hypot(dx, dy, dz) || 1));
        liz.tongueTarget = [mNow[0] + dx * s, mNow[1] + dy * s, mNow[2] + dz * s];
        liz.aiState = 'TONGUE_EXTEND';
        liz.stateTimer = HUNTER.strikeSeconds; // 130ms lightning-fast whip!
        liz.tongueExtension = 0;
        events.push({ type: 'tongue_snap', position: [...mNow] });
      }
    } else if (liz.aiState === 'TONGUE_EXTEND') {
      liz.stateTimer -= dt;
      liz.tongueExtension = clamp(1 - liz.stateTimer / HUNTER.strikeSeconds, 0, 1);
      const t = liz.tongueExtension;
      liz.tongueTip = [
        mouth[0] + (liz.tongueTarget[0] - mouth[0]) * t,
        mouth[1] + (liz.tongueTarget[1] - mouth[1]) * t,
        mouth[2] + (liz.tongueTarget[2] - mouth[2]) * t,
      ];

      // Check sticky hit (Dash i-frames grant exciting invulnerable grazing dodge!)
      const isInvulnDash = fly.dashTimer > FLY_DASH_DURATION * 0.25;
      const hitDist = pointToSegmentDist(fly.position, mouth, liz.tongueTip);
      const tipDist = dist3(fly.position, liz.tongueTip);

      if (!isInvulnDash && this.warningShots === 0 && (tipDist <= 0.19 || hitDist <= 0.13)) {
        // CAUGHT BY THE LIZARD!
        this.fly.caught = true;
        liz.flyStuckToTongue = true;
        liz.tongueTarget = [...fly.position];
        liz.tongueTip = [...fly.position];
        liz.aiState = 'CAUGHT_CHEW';
        liz.stateTimer = 0;
        this.stats.outcome = 'caught';
        if (this.stats.mode === 'endless') {
          this.stats.medal = computeEndlessMedal(this.stats.score);
        }
        events.push({ type: 'fly_caught', position: [...fly.position] });
        return;
      }

      if (liz.stateTimer <= 0 && this.warningShots > 0) {
        this.warningShots -= 1;
        events.push({ type: 'warning_shot', position: [...fly.position] });
        liz.aiState = 'TONGUE_RETRACT';
        liz.stateTimer = 0.26;
      } else if (liz.stateTimer <= 0) {
        // Missed! Check for thrilling CLOSE CALL / DASH DODGE bonus!
        const minMissDist = Math.min(tipDist, hitDist);
        // A longer warning leaves room to dash earlier, and that dodge counts too.
        const recentlyDashed = this.sinceDash < FLY_DASH_COOLDOWN - 0.05 + gentle * WARM_UP.commit;
        if (!liz.closeCallAwarded && (minMissDist <= 0.78 || (recentlyDashed && minMissDist <= 2.1))) {
          liz.closeCallAwarded = true;
          this.stats.closeCalls += 1;
          this.stats.combo = Math.min(REMIX.score.maxCombo, this.stats.combo + 1);
          this.stats.comboTimer = REMIX.score.comboSeconds;
          const pts = REMIX.score.dodgePoints * this.stats.combo;
          this.stats.score += pts;
          this.fly.stamina = Math.min(1.0, this.fly.stamina + 0.45);
          events.push({
            type: 'close_call',
            position: [...fly.position],
            label: recentlyDashed ? 'DASH DODGE!' : 'CLOSE CALL!',
            points: pts,
          });
        }
        liz.aiState = 'TONGUE_RETRACT';
        liz.stateTimer = 0.26;
      }
    } else if (liz.aiState === 'TONGUE_RETRACT') {
      liz.stateTimer -= dt;
      liz.tongueExtension = clamp(liz.stateTimer / 0.26, 0, 1);
      const t = liz.tongueExtension;
      liz.tongueTip = [
        mouth[0] + (liz.tongueTarget[0] - mouth[0]) * t,
        mouth[1] + (liz.tongueTarget[1] - mouth[1]) * t,
        mouth[2] + (liz.tongueTarget[2] - mouth[2]) * t,
      ];
      if (liz.stateTimer <= 0) {
        liz.tongueExtension = 0;
        liz.aimLockProgress = 0;
        liz.aiState = 'COOLDOWN';
        liz.stateTimer = HUNTER.restSeconds - liz.aggression * HUNTER.restAngry + gentle * WARM_UP.rest;
      }
    } else if (liz.aiState === 'COOLDOWN') {
      liz.aimLockProgress = 0;
      liz.tongueExtension = 0;
      liz.tongueTip = [...mouth];
      facePoint(fly.position, 5.0);
      liz.stateTimer -= dt;
      if (liz.stateTimer <= 0) {
        liz.aiState = 'CHASE';
        liz.stateTimer = 0.1;
      }
    }

    // Also catch the fly if it flies straight into Rex's open jaws/head!
    if (fly.dashTimer <= 0 && dist3(fly.position, mouth) < 0.22) {
      this.fly.caught = true;
      this.caughtInJaws = true;
      liz.flyStuckToTongue = true;
      liz.tongueTarget = [...fly.position];
      liz.tongueTip = [...fly.position];
      liz.tongueExtension = 0.2;
      liz.aiState = 'CAUGHT_CHEW';
      liz.stateTimer = 0;
      this.stats.outcome = 'caught';
      if (this.stats.mode === 'endless') {
        this.stats.medal = computeEndlessMedal(this.stats.score);
      }
      events.push({ type: 'fly_caught', position: [...fly.position] });
    }
  }
}
