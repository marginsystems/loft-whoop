import type { GhostRecording, GhostSample, QuatTuple, RaceGate, Vec3Tuple } from '../types.ts';
import { quatFromYawPitchRoll, quatNormalize } from './whoop-physics.ts';

const GHOST_STORAGE_KEY = 'loft_whoop_pb_ghost_v1';

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function slerpQuat(a: QuatTuple, b: QuatTuple, t: number): QuatTuple {
  let bx = b[0];
  let by = b[1];
  let bz = b[2];
  let bw = b[3];
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    return quatNormalize([
      lerp(a[0], bx, t),
      lerp(a[1], by, t),
      lerp(a[2], bz, t),
      lerp(a[3], bw, t),
    ]);
  }
  const theta = Math.acos(Math.min(1, Math.max(-1, dot)));
  const sinT = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sinT;
  const wb = Math.sin(t * theta) / sinT;
  return [
    a[0] * wa + bx * wb,
    a[1] * wa + by * wb,
    a[2] * wa + bz * wb,
    a[3] * wa + bw * wb,
  ];
}

function catmullRom3(p0: Vec3Tuple, p1: Vec3Tuple, p2: Vec3Tuple, p3: Vec3Tuple, t: number): Vec3Tuple {
  const t2 = t * t;
  const t3 = t2 * t;
  const res: Vec3Tuple = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    res[i] =
      0.5 *
      (2 * p1[i] +
        (-p0[i] + p2[i]) * t +
        (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t2 +
        (-p0[i] + 3 * p1[i] - 3 * p2[i] + p3[i]) * t3);
  }
  return res;
}

/**
 * Generates a buttery-smooth Studio Gold Par Ghost (~28.5s) flying cleanly through all 12 gates!
 * Banks naturally into corners and pitches forward proportional to segment speed.
 */
export function buildStudioParGhost(
  startPos: Vec3Tuple,
  gates: readonly RaceGate[],
  targetLapSec = 28.5,
  label = 'GOLD PAR',
): GhostRecording {
  const waypoints: Vec3Tuple[] = [startPos, ...gates.map((g) => g.position)];
  const n = waypoints.length;
  const segLengths: number[] = [];
  let totalLen = 0;
  for (let i = 0; i < n; i++) {
    const a = waypoints[i];
    const b = waypoints[(i + 1) % n];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    segLengths.push(Math.max(0.5, d));
    totalLen += Math.max(0.5, d);
  }

  // Cumulative arrival time at each gate (gates[0] = waypoint 1 .. gates[11] = waypoint 12)
  const splitsMs: number[] = [];
  let accum = 0;
  for (let i = 0; i < gates.length; i++) {
    accum += segLengths[i];
    splitsMs.push(Math.round((accum / totalLen) * targetLapSec * 1000));
  }

  const samples: GhostSample[] = [];
  const dt = 0.05; // 20 Hz ghost samples
  const count = Math.ceil(targetLapSec / dt);

  for (let s = 0; s <= count; s++) {
    const tSec = Math.min(targetLapSec, s * dt);
    const targetDist = (tSec / targetLapSec) * totalLen;

    let seg = 0;
    let dAcc = 0;
    while (seg < n - 1 && dAcc + segLengths[seg] < targetDist) {
      dAcc += segLengths[seg];
      seg++;
    }
    const localT = Math.min(1, Math.max(0, (targetDist - dAcc) / segLengths[seg]));
    const p0 = waypoints[(seg - 1 + n) % n];
    const p1 = waypoints[seg];
    const p2 = waypoints[(seg + 1) % n];
    const p3 = waypoints[(seg + 2) % n];

    const pos = catmullRom3(p0, p1, p2, p3, localT);
    const nextPos = catmullRom3(p0, p1, p2, p3, Math.min(1, localT + 0.04));
    const dx = nextPos[0] - pos[0];
    const dy = nextPos[1] - pos[1];
    const dz = nextPos[2] - pos[2];

    const yaw = Math.atan2(-dx, -dz);
    const pitch = -0.34 + Math.max(-0.18, Math.min(0.22, dy * 0.45));
    const prevPos = catmullRom3(p0, p1, p2, p3, Math.max(0, localT - 0.04));
    const prevYaw = Math.atan2(-(pos[0] - prevPos[0]), -(pos[2] - prevPos[2]));
    let yawDiff = yaw - prevYaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    const roll = Math.max(-0.52, Math.min(0.52, -yawDiff * 3.8));

    samples.push({
      t: Number(tSec.toFixed(3)),
      p: [Number(pos[0].toFixed(4)), Number(pos[1].toFixed(4)), Number(pos[2].toFixed(4))],
      q: quatFromYawPitchRoll(yaw, pitch, roll).map((v) => Number(v.toFixed(4))) as QuatTuple,
    });
  }

  return {
    lapMs: Math.round(targetLapSec * 1000),
    splitsMs,
    samples,
    label,
  };
}

export function sampleGhostAtTime(ghost: GhostRecording, timeSec: number): { pos: Vec3Tuple; quat: QuatTuple } {
  const arr = ghost.samples;
  if (arr.length === 0) {
    return { pos: [0, 1, 0], quat: [0, 0, 0, 1] };
  }
  const duration = Math.max(0.05, arr[arr.length - 1].t);
  const t = ((timeSec % duration) + duration) % duration;

  // Binary search for bracketing samples
  let lo = 0;
  let hi = arr.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = arr[lo];
  const b = arr[hi];
  const span = Math.max(1e-5, b.t - a.t);
  const f = Math.min(1, Math.max(0, (t - a.t) / span));

  return {
    pos: [lerp(a.p[0], b.p[0], f), lerp(a.p[1], b.p[1], f), lerp(a.p[2], b.p[2], f)],
    quat: slerpQuat(a.q, b.q, f),
  };
}

export function serializeGhost(ghost: GhostRecording): string {
  return JSON.stringify(ghost);
}

export function deserializeGhost(raw: string): GhostRecording | null {
  try {
    const parsed = JSON.parse(raw) as Partial<GhostRecording>;
    if (
      typeof parsed.lapMs !== 'number' ||
      !Array.isArray(parsed.splitsMs) ||
      !Array.isArray(parsed.samples) ||
      parsed.samples.length < 2
    ) {
      return null;
    }
    return {
      lapMs: parsed.lapMs,
      splitsMs: parsed.splitsMs,
      samples: parsed.samples,
      label: typeof parsed.label === 'string' ? parsed.label : 'PB GHOST',
    };
  } catch {
    return null;
  }
}

export function savePersonalBestGhost(ghost: GhostRecording, storageKey = GHOST_STORAGE_KEY): void {
  try {
    localStorage.setItem(storageKey, serializeGhost(ghost));
  } catch {
    // Ignore storage quota errors in sandboxed iframes
  }
}

export function loadPersonalBestGhost(storageKey = GHOST_STORAGE_KEY): GhostRecording | null {
  try {
    const raw = localStorage.getItem(storageKey);
    return raw ? deserializeGhost(raw) : null;
  } catch {
    return null;
  }
}
