import type {
  FreestyleGap,
  GhostRecording,
  GhostSample,
  MedalTier,
  RaceGate,
  TrickEvent,
  Vec3Tuple,
  WhoopState,
} from '../types.ts';

export interface LapMedalThresholds {
  ACE: number;
  GOLD: number;
  SILVER: number;
  BRONZE: number;
}

export const MEDAL_THRESHOLDS_MS: LapMedalThresholds = {
  ACE: 24_000,
  GOLD: 30_000,
  SILVER: 38_000,
  BRONZE: 52_000,
};

export function getMedalForLapMs(lapMs: number, thresholds: LapMedalThresholds = MEDAL_THRESHOLDS_MS): MedalTier {
  if (lapMs <= thresholds.ACE) return 'ACE';
  if (lapMs <= thresholds.GOLD) return 'GOLD';
  if (lapMs <= thresholds.SILVER) return 'SILVER';
  if (lapMs <= thresholds.BRONZE) return 'BRONZE';
  return 'NONE';
}

/**
 * Signed plane-crossing test for a race gate or bidirectional freestyle gap.
 * - requireForward=true: ONLY triggers when segment crosses from back (<= 0) to front (> 0),
 *   preventing backwards cheating!
 * - Checks intersection lies cleanly inside gate rectangle/ellipse + tiny forgiving margin.
 */
export function checkPlaneApertureCrossing(
  prevPos: Vec3Tuple,
  currPos: Vec3Tuple,
  center: Vec3Tuple,
  normal: Vec3Tuple,
  halfWidth: number,
  halfHeight: number,
  shape: 'ring' | 'arch',
  requireForward: boolean,
  margin = 0.08,
): boolean {
  const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nx = normal[0] / nLen;
  const ny = normal[1] / nLen;
  const nz = normal[2] / nLen;

  const d0 = (prevPos[0] - center[0]) * nx + (prevPos[1] - center[1]) * ny + (prevPos[2] - center[2]) * nz;
  const d1 = (currPos[0] - center[0]) * nx + (currPos[1] - center[1]) * ny + (currPos[2] - center[2]) * nz;

  const crossedForward = d0 <= 0 && d1 > 0;
  const crossedBackward = d0 >= 0 && d1 < 0;
  if (requireForward ? !crossedForward : !(crossedForward || crossedBackward)) {
    return false;
  }

  const denom = d0 - d1;
  const t = Math.abs(denom) > 1e-7 ? d0 / denom : 0.5;
  const ix = prevPos[0] + (currPos[0] - prevPos[0]) * t;
  const iy = prevPos[1] + (currPos[1] - prevPos[1]) * t;
  const iz = prevPos[2] + (currPos[2] - prevPos[2]) * t;

  const rx = ix - center[0];
  const ry = iy - center[1];
  const rz = iz - center[2];

  // Build orthonormal in-plane basis (world up projected onto plane)
  const upX = 0;
  const upY = 1;
  const upZ = 0;
  // right = cross(up, normal)
  let rgtX = upY * nz - upZ * ny;
  let rgtY = upZ * nx - upX * nz;
  let rgtZ = upX * ny - upY * nx;
  const rLen = Math.hypot(rgtX, rgtY, rgtZ);
  if (rLen < 1e-4) {
    rgtX = 1;
    rgtY = 0;
    rgtZ = 0;
  } else {
    rgtX /= rLen;
    rgtY /= rLen;
    rgtZ /= rLen;
  }
  // trueUp = cross(normal, right)
  const tuX = ny * rgtZ - nz * rgtY;
  const tuY = nz * rgtX - nx * rgtZ;
  const tuZ = nx * rgtY - ny * rgtX;

  const u = rx * rgtX + ry * rgtY + rz * rgtZ;
  const v = rx * tuX + ry * tuY + rz * tuZ;

  const hw = halfWidth + margin;
  const hh = halfHeight + margin;

  if (shape === 'ring') {
    const nu = u / hw;
    const nv = v / hh;
    return nu * nu + nv * nv <= 1.05;
  }
  return Math.abs(u) <= hw && Math.abs(v) <= hh;
}

export interface GatePassResult {
  passedGateIndex: number;
  gateLabel: string;
  splitDeltaMs: number | null;
  lapCompleted: boolean;
  lapMs: number | null;
  lapDeltaMs: number | null;
  bestSplitDeltaMs: number | null;
  bestSplitGateLabel: string | null;
  medal: MedalTier;
  isNewPB: boolean;
  completedGhost: GhostRecording | null;
}

export class GateAttackSession {
  readonly gates: readonly RaceGate[];
  readonly medalThresholds: LapMedalThresholds;
  nextGateIndex = 0;
  lapNumber = 1;
  lapTimeSec = 0;
  running = false;
  bestLapMs: number | null = null;
  lastLapMs: number | null = null;
  lastSplitDeltaMs: number | null = null;
  lastSplitTimestamp = 0;
  currentSplitsMs: number[] = [];
  referenceGhost: GhostRecording;

  private recordingSamples: GhostSample[] = [];
  private sampleAccum = 0;
  private bestSplitDeltaInLap: number | null = null;
  private bestSplitGateInLap: string | null = null;

  constructor(
    gates: readonly RaceGate[],
    referenceGhost: GhostRecording,
    initialBestMs: number | null = null,
    medalThresholds: LapMedalThresholds = MEDAL_THRESHOLDS_MS,
  ) {
    this.gates = gates;
    this.referenceGhost = referenceGhost;
    this.bestLapMs = initialBestMs;
    this.medalThresholds = medalThresholds;
  }

  reset(keepBest = true): void {
    this.nextGateIndex = 0;
    this.lapNumber = 1;
    this.lapTimeSec = 0;
    this.running = true;
    this.lastSplitDeltaMs = null;
    this.currentSplitsMs = [];
    this.recordingSamples = [];
    this.sampleAccum = 0;
    this.bestSplitDeltaInLap = null;
    this.bestSplitGateInLap = null;
    if (!keepBest) {
      this.bestLapMs = null;
      this.lastLapMs = null;
    }
  }

  update(prevPos: Vec3Tuple, state: WhoopState, dt: number, nowSec: number): GatePassResult | null {
    if (!this.running || this.gates.length === 0) return null;

    this.lapTimeSec += dt;
    this.sampleAccum += dt;
    if (this.sampleAccum >= 0.05) {
      this.sampleAccum -= 0.05;
      this.recordingSamples.push({
        t: Number(this.lapTimeSec.toFixed(3)),
        p: [
          Number(state.position[0].toFixed(4)),
          Number(state.position[1].toFixed(4)),
          Number(state.position[2].toFixed(4)),
        ],
        q: [
          Number(state.quat[0].toFixed(4)),
          Number(state.quat[1].toFixed(4)),
          Number(state.quat[2].toFixed(4)),
          Number(state.quat[3].toFixed(4)),
        ],
      });
    }

    const gate = this.gates[this.nextGateIndex];
    const crossed = checkPlaneApertureCrossing(
      prevPos,
      state.position,
      gate.position,
      gate.normal,
      gate.halfWidth,
      gate.halfHeight,
      gate.shape,
      true,
      0.11,
    );

    if (!crossed) return null;

    const elapsedMs = Math.round(this.lapTimeSec * 1000);
    this.currentSplitsMs.push(elapsedMs);
    const refSplit = this.referenceGhost.splitsMs[this.nextGateIndex];
    const splitDeltaMs = typeof refSplit === 'number' ? elapsedMs - refSplit : null;
    this.lastSplitDeltaMs = splitDeltaMs;
    this.lastSplitTimestamp = nowSec;
    if (splitDeltaMs !== null && (this.bestSplitDeltaInLap === null || splitDeltaMs < this.bestSplitDeltaInLap)) {
      this.bestSplitDeltaInLap = splitDeltaMs;
      this.bestSplitGateInLap = gate.label;
    }

    const passedIdx = this.nextGateIndex;
    this.nextGateIndex++;

    if (this.nextGateIndex >= this.gates.length) {
      // Completed full lap!
      const lapMs = elapsedMs;
      const lapDeltaMs = lapMs - this.referenceGhost.lapMs;
      const bestSplitDeltaMs = this.bestSplitDeltaInLap;
      const bestSplitGateLabel = this.bestSplitGateInLap;
      this.lastLapMs = lapMs;
      const medal = getMedalForLapMs(lapMs, this.medalThresholds);
      const isNewPB = this.bestLapMs === null || lapMs < this.bestLapMs;

      const completedGhost: GhostRecording = {
        lapMs,
        splitsMs: [...this.currentSplitsMs],
        samples: [
          ...this.recordingSamples,
          { t: Number(this.lapTimeSec.toFixed(3)), p: [...state.position], q: [...state.quat] },
        ],
        label: 'PB GHOST',
      };

      if (isNewPB) {
        this.bestLapMs = lapMs;
        this.referenceGhost = completedGhost;
      }

      // Seamlessly roll into next hotlap!
      this.lapNumber++;
      this.nextGateIndex = 0;
      this.lapTimeSec = 0;
      this.currentSplitsMs = [];
      this.recordingSamples = [];
      this.sampleAccum = 0;
      this.bestSplitDeltaInLap = null;
      this.bestSplitGateInLap = null;

      return {
        passedGateIndex: passedIdx,
        gateLabel: gate.label,
        splitDeltaMs,
        lapCompleted: true,
        lapMs,
        lapDeltaMs,
        bestSplitDeltaMs,
        bestSplitGateLabel,
        medal,
        isNewPB,
        completedGhost,
      };
    }

    return {
      passedGateIndex: passedIdx,
      gateLabel: gate.label,
      splitDeltaMs,
      lapCompleted: false,
      lapMs: null,
      lapDeltaMs: null,
      bestSplitDeltaMs: null,
      bestSplitGateLabel: null,
      medal: 'NONE',
      isNewPB: false,
      completedGhost: null,
    };
  }
}

export const FREESTYLE_DURATION_SEC = 60.0;
export const DANGER_CLOSE_THRESHOLD_M = 0.22;

export class FreestyleSession {
  readonly gaps: readonly FreestyleGap[];
  timeRemainingSec = FREESTYLE_DURATION_SEC;
  running = false;
  finished = false;

  bankedScore = 0;
  pendingComboScore = 0;
  multiplier = 1;
  comboTimerSec = 0;
  bestScore = 0;

  dangerCloseActive = false;
  dangerCloseDuration = 0;
  recentTricks: TrickEvent[] = [];

  private accumPitchRad = 0;
  private accumRollRad = 0;
  private flipDecayTimer = 0;
  private splitSRollReady = 0;
  private gapCooldowns = new Map<string, number>();
  private proximityPointsAccum = 0;

  constructor(gaps: readonly FreestyleGap[]) {
    this.gaps = gaps;
  }

  get totalScore(): number {
    return Math.round(this.bankedScore + this.pendingComboScore * this.multiplier);
  }

  reset(): void {
    this.timeRemainingSec = FREESTYLE_DURATION_SEC;
    this.running = true;
    this.finished = false;
    this.bankedScore = 0;
    this.pendingComboScore = 0;
    this.multiplier = 1;
    this.comboTimerSec = 0;
    this.dangerCloseActive = false;
    this.dangerCloseDuration = 0;
    this.recentTricks = [];
    this.accumPitchRad = 0;
    this.accumRollRad = 0;
    this.flipDecayTimer = 0;
    this.splitSRollReady = 0;
    this.gapCooldowns.clear();
    this.proximityPointsAccum = 0;
  }

  private awardTrick(id: string, label: string, basePoints: number, nowSec: number): TrickEvent {
    const nextMult = Math.min(8, this.comboTimerSec > 0 ? this.multiplier + 1 : 1);
    this.multiplier = nextMult;
    this.pendingComboScore += basePoints;
    this.comboTimerSec = 4.2;
    const ev: TrickEvent = {
      id,
      label,
      points: basePoints * nextMult,
      multiplier: nextMult,
      timestamp: nowSec,
    };
    this.recentTricks.unshift(ev);
    if (this.recentTricks.length > 5) this.recentTricks.pop();
    return ev;
  }

  private bankCombo(): void {
    if (this.pendingComboScore > 0) {
      this.bankedScore += Math.round(this.pendingComboScore * this.multiplier);
      this.pendingComboScore = 0;
      this.multiplier = 1;
      if (this.bankedScore > this.bestScore) {
        this.bestScore = this.bankedScore;
      }
    }
  }

  update(
    prevPos: Vec3Tuple,
    state: WhoopState,
    dt: number,
    nowSec: number,
  ): { newTricks: TrickEvent[]; runJustFinished: boolean; bankedJustNow: boolean } {
    const newTricks: TrickEvent[] = [];
    let bankedJustNow = false;

    if (!this.running || this.finished) {
      return { newTricks, runJustFinished: false, bankedJustNow };
    }

    this.timeRemainingSec = Math.max(0, this.timeRemainingSec - dt);

    // Decay gap cooldowns
    for (const [gid, cd] of this.gapCooldowns.entries()) {
      if (cd - dt <= 0) this.gapCooldowns.delete(gid);
      else this.gapCooldowns.set(gid, cd - dt);
    }

    // Combo decay timer -> banks cleanly when timer expires
    if (this.comboTimerSec > 0) {
      this.comboTimerSec = Math.max(0, this.comboTimerSec - dt);
      if (this.comboTimerSec === 0) {
        this.bankCombo();
        bankedJustNow = true;
      }
    }

    // 1. 360° Acro Flip / Roll / Split-S Integration
    const [wx, , wz] = state.angVel;
    const speed = Math.hypot(state.velocity[0], state.velocity[1], state.velocity[2]);
    if (Math.abs(wx) > 1.8 || Math.abs(wz) > 1.8) {
      this.accumPitchRad += wx * dt;
      this.accumRollRad += wz * dt;
      this.flipDecayTimer = 0.45;
    } else {
      this.flipDecayTimer = Math.max(0, this.flipDecayTimer - dt);
      if (this.flipDecayTimer === 0) {
        this.accumPitchRad *= Math.exp(-dt * 5);
        this.accumRollRad *= Math.exp(-dt * 5);
      }
    }

    if (this.splitSRollReady > 0) {
      this.splitSRollReady = Math.max(0, this.splitSRollReady - dt);
    }

    const fullFlip = (325 * Math.PI) / 180;
    const halfFlip = (155 * Math.PI) / 180;

    // Detect Split-S: half roll + half backflip dive!
    if (Math.abs(this.accumRollRad) >= halfFlip && Math.abs(this.accumRollRad) < fullFlip * 0.85) {
      this.splitSRollReady = 1.1;
    }
    if (this.splitSRollReady > 0 && Math.abs(this.accumPitchRad) >= halfFlip && state.velocity[1] < -1.2) {
      newTricks.push(this.awardTrick('split_s', 'SPLIT-S DIVE', 520, nowSec));
      this.accumPitchRad = 0;
      this.accumRollRad = 0;
      this.splitSRollReady = 0;
    } else if (Math.abs(this.accumPitchRad) >= fullFlip) {
      const label = this.accumPitchRad > 0 ? 'POWER LOOP' : 'MATTY FLIP';
      const pts = this.accumPitchRad > 0 ? 450 : 500;
      newTricks.push(this.awardTrick('pitch_flip', label, pts, nowSec));
      this.accumPitchRad = 0;
    } else if (Math.abs(this.accumRollRad) >= fullFlip) {
      newTricks.push(this.awardTrick('barrel_roll', 'BARREL ROLL', 400, nowSec));
      this.accumRollRad = 0;
    }

    // 2. Registered Micro-Gap Threading!
    for (let i = 0; i < this.gaps.length; i++) {
      const g = this.gaps[i];
      if (this.gapCooldowns.has(g.id)) continue;
      if (
        checkPlaneApertureCrossing(
          prevPos,
          state.position,
          g.position,
          g.normal,
          g.halfWidth,
          g.halfHeight,
          'arch',
          false,
          0.09,
        )
      ) {
        this.gapCooldowns.set(g.id, 2.5);
        newTricks.push(this.awardTrick(g.id, g.label, g.points, nowSec));
      }
    }

    // 3. DANGER CLOSE Continuous Proximity Skimming (< 22 cm at speed > 2.2 m/s!)
    const isDangerClose =
      state.nearestObstacleDist < DANGER_CLOSE_THRESHOLD_M &&
      speed > 2.2 &&
      state.position[1] > 0.10 &&
      !state.grounded;

    this.dangerCloseActive = isDangerClose;
    if (isDangerClose) {
      this.dangerCloseDuration += dt;
      this.comboTimerSec = Math.max(this.comboTimerSec, 2.8);
      this.proximityPointsAccum += 85 * dt;
      if (this.proximityPointsAccum >= 40) {
        const chunk = Math.round(this.proximityPointsAccum);
        this.proximityPointsAccum -= chunk;
        this.pendingComboScore += chunk;
        if (this.dangerCloseDuration > 0.85 && this.multiplier < 8) {
          this.dangerCloseDuration = 0;
          this.multiplier = Math.min(8, this.multiplier + 1);
          newTricks.push({
            id: 'danger_close',
            label: `DANGER CLOSE ×${this.multiplier}`,
            points: chunk * this.multiplier,
            multiplier: this.multiplier,
            timestamp: nowSec,
          });
        }
      }
    } else {
      this.dangerCloseDuration = Math.max(0, this.dangerCloseDuration - dt * 1.5);
    }

    // 4. End of 60s Run
    if (this.timeRemainingSec <= 0) {
      this.bankCombo();
      this.running = false;
      this.finished = true;
      return { newTricks, runJustFinished: true, bankedJustNow: true };
    }

    return { newTricks, runJustFinished: false, bankedJustNow };
  }
}
