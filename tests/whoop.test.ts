import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createInitialWhoopState,
  extractYawPitchRoll,
  stepWhoopPhysics,
  WHOOP_FIXED_DT,
  WHOOP_RADIUS,
} from '../src/sim/whoop-physics.ts';
import { computeNearestObstacleDistance, resolveWhoopCollision, type RoomShell } from '../src/sim/collision.ts';
import {
  checkPlaneApertureCrossing,
  FreestyleSession,
  GateAttackSession,
  getMedalForLapMs,
} from '../src/sim/race-and-freestyle.ts';
import {
  buildStudioParGhost,
  deserializeGhost,
  sampleGhostAtTime,
  serializeGhost,
} from '../src/sim/ghost.ts';
import { buildTracks, getFreestyleMedal } from '../src/game/tracks.ts';
import type { ColliderOBB, ControlInput, FreestyleGap, LoftManifest, RaceGate } from '../src/types.ts';

const TEST_SHELL: RoomShell = {
  min: [-5.0, 0.0, -3.4],
  max: [5.0, 3.6, 3.4],
};

const ZERO_INPUT: ControlInput = { pitch: 0, roll: 0, yaw: 0, throttle: 0, turtle: false };

test('quadcopter hover equilibrium holds steady altitude in Angle Assist mode', () => {
  let st = createInitialWhoopState([0, 1.5, 0], 0);
  for (let i = 0; i < 240; i++) {
    st = stepWhoopPhysics(st, ZERO_INPUT, 'angle', TEST_SHELL, [], WHOOP_FIXED_DT);
  }
  assert.ok(Math.abs(st.position[1] - 1.5) < 0.08, `Expected hover near 1.5m, got ${st.position[1]}`);
  assert.ok(Math.abs(st.velocity[1]) < 0.05, `Expected near-zero vertical velocity, got ${st.velocity[1]}`);
});

test('full throttle punch-out climbs rapidly with 3.15:1 thrust-to-weight ratio', () => {
  let st = createInitialWhoopState([0, 0.5, 0], 0);
  const punch: ControlInput = { pitch: 0, roll: 0, yaw: 0, throttle: 1.0, turtle: false };
  for (let i = 0; i < 60; i++) {
    st = stepWhoopPhysics(st, punch, 'angle', TEST_SHELL, [], WHOOP_FIXED_DT);
  }
  assert.ok(st.position[1] > 1.8, `Expected strong punch-out climb > 1.8m, got ${st.position[1]}`);
  assert.ok(st.velocity[1] > 3.5, `Expected high climb velocity, got ${st.velocity[1]}`);
  assert.ok(st.batteryV < 4.15, `Expected realistic battery voltage sag under full punch-out, got ${st.batteryV}`);
});

test('Angle Assist mode pitches forward cleanly and auto-levels when stick released', () => {
  let st = createInitialWhoopState([0, 1.5, 0], 0);
  const fwd: ControlInput = { pitch: 1.0, roll: 0, yaw: 0, throttle: 0, turtle: false };
  for (let i = 0; i < 60; i++) {
    st = stepWhoopPhysics(st, fwd, 'angle', TEST_SHELL, [], WHOOP_FIXED_DT);
  }
  const pitched = extractYawPitchRoll(st.quat);
  assert.ok(pitched.pitch < -0.5, `Expected nose-down pitch < -0.5 rad, got ${pitched.pitch}`);
  assert.ok(st.position[2] < -0.5, `Expected forward flight toward -Z, got z=${st.position[2]}`);

  for (let i = 0; i < 90; i++) {
    st = stepWhoopPhysics(st, ZERO_INPUT, 'angle', TEST_SHELL, [], WHOOP_FIXED_DT);
  }
  const leveled = extractYawPitchRoll(st.quat);
  assert.ok(Math.abs(leveled.pitch) < 0.08, `Expected auto-level back to ~0 rad, got ${leveled.pitch}`);
  assert.ok(Math.abs(leveled.roll) < 0.08, `Expected roll auto-level back to ~0 rad, got ${leveled.roll}`);
});

test('Acro mode completes a full 360-degree pitch power-loop without auto-leveling', () => {
  let st = createInitialWhoopState([0, 1.8, 0], 0);
  const flipBack: ControlInput = { pitch: -1.0, roll: 0, yaw: 0, throttle: 0.15, turtle: false };
  let totalPitchRad = 0;
  let sawInverted = false;
  for (let i = 0; i < 120; i++) {
    st = stepWhoopPhysics(st, flipBack, 'acro', TEST_SHELL, [], WHOOP_FIXED_DT);
    totalPitchRad += st.angVel[0] * WHOOP_FIXED_DT;
    if (st.inverted) sawInverted = true;
  }
  assert.ok(sawInverted, 'Expected drone to pass through inverted orientation during Acro power-loop');
  assert.ok(totalPitchRad > Math.PI * 2, `Expected > 2*PI rad pitch rotation, got ${totalPitchRad}`);
});

test('signed plane-crossing gate detector accepts forward pass and rejects backwards cheating', () => {
  const gatePos: [number, number, number] = [0, 1.2, 0];
  const gateNorm: [number, number, number] = [1, 0, 0];

  assert.equal(
    checkPlaneApertureCrossing([-0.3, 1.2, 0.1], [0.3, 1.2, 0.1], gatePos, gateNorm, 0.5, 0.5, 'ring', true),
    true,
    'Forward center pass should succeed',
  );
  assert.equal(
    checkPlaneApertureCrossing([0.3, 1.2, 0.1], [-0.3, 1.2, 0.1], gatePos, gateNorm, 0.5, 0.5, 'ring', true),
    false,
    'Backward pass must be rejected',
  );
  assert.equal(
    checkPlaneApertureCrossing([-0.3, 1.2, 0.95], [0.3, 1.2, 0.95], gatePos, gateNorm, 0.5, 0.5, 'ring', true),
    false,
    'Pass outside gate aperture radius must be rejected',
  );
});

test('OBB collision resolves bounce cleanly and proximity detector measures exact clearance', () => {
  const tableTop: ColliderOBB = {
    id: 'TestTableTop',
    kind: 'wood',
    center: [0, 0.72, 0],
    halfExtents: [1.0, 0.06, 0.5],
    rotY: 0,
  };

  // Flying cleanly underneath at Y=0.35 has zero collision and ~0.26m clearance!
  const underDist = computeNearestObstacleDistance([0, 0.35, 0], WHOOP_RADIUS, TEST_SHELL, [tableTop]);
  assert.ok(underDist > 0.22 && underDist < 0.30, `Expected ~0.258m clearance under tabletop, got ${underDist}`);

  // Grazing 12 cm below tabletop triggers proximity < 0.22m!
  const skimDist = computeNearestObstacleDistance([0, 0.50, 0], WHOOP_RADIUS, TEST_SHELL, [tableTop]);
  assert.ok(skimDist < 0.22, `Expected DANGER CLOSE proximity < 0.22m, got ${skimDist}`);

  // Hitting tabletop from below bounces downward with wood material kind!
  const hit = resolveWhoopCollision([0, 0.64, 0], [1.0, 2.5, 0], WHOOP_RADIUS, TEST_SHELL, [tableTop]);
  assert.ok(hit.impact !== null, 'Expected impact event when colliding with tabletop');
  assert.equal(hit.impact?.kind, 'wood');
  assert.ok(hit.velocity[1] < 0, `Expected elastic downward bounce velocity, got ${hit.velocity[1]}`);
});

test('Freestyle session detects Acro power-loop, micro-gap thread, and DANGER CLOSE proximity', () => {
  const gap: FreestyleGap = {
    id: 'gap_test',
    label: 'DINING UNDERPASS',
    position: [1.0, 0.35, 0],
    normal: [1, 0, 0],
    halfWidth: 0.6,
    halfHeight: 0.3,
    points: 320,
  };
  const fs = new FreestyleSession([gap]);
  fs.reset();

  // Simulate passing through the registered gap
  const prevPos: [number, number, number] = [0.7, 0.35, 0];
  const st = createInitialWhoopState([1.3, 0.35, 0], 0);
  st.velocity = [4.0, 0, 0];
  st.nearestObstacleDist = 0.12;
  const r1 = fs.update(prevPos, st, 0.1, 1.0);
  assert.equal(r1.newTricks.length, 1);
  assert.equal(r1.newTricks[0].label, 'DINING UNDERPASS');
  assert.equal(fs.dangerCloseActive, true);

  // Simulate 360° pitch flip in Acro
  st.angVel = [8.0, 0, 0];
  let gotPowerLoop = false;
  for (let i = 0; i < 85; i++) {
    const r = fs.update(st.position, st, 0.01, 2.0 + i * 0.01);
    if (r.newTricks.some((t) => t.label === 'POWER LOOP')) gotPowerLoop = true;
  }
  assert.ok(gotPowerLoop, 'Expected POWER LOOP trick detection');
  assert.ok(fs.totalScore >= 700, `Expected multiplied trick chain score >= 700, got ${fs.totalScore}`);
});

test('Ghost par generator, serialization round-trip, and Gate Attack lap completion work end-to-end', () => {
  const gates: RaceGate[] = [
    { index: 0, id: 'G01', label: 'Start', position: [0, 1, -1], normal: [0, 0, -1], shape: 'ring', halfWidth: 0.5, halfHeight: 0.5 },
    { index: 1, id: 'G02', label: 'Finish', position: [0, 1, -3], normal: [0, 0, -1], shape: 'arch', halfWidth: 0.6, halfHeight: 0.5 },
  ];
  const par = buildStudioParGhost([0, 1, 0.5], gates, 26.0, 'GOLD PAR');
  const roundTripped = deserializeGhost(serializeGhost(par));
  assert.ok(roundTripped !== null);
  assert.equal(roundTripped!.lapMs, 26000);
  assert.equal(roundTripped!.splitsMs.length, 2);

  const mid = sampleGhostAtTime(roundTripped!, 13.0);
  assert.equal(mid.pos.length, 3);
  assert.equal(mid.quat.length, 4);

  const session = new GateAttackSession(gates, par);
  session.reset();
  const s1 = createInitialWhoopState([0, 1, -1.2], 0);
  const p1 = session.update([0, 1, -0.8], s1, 5.0, 5.0);
  assert.ok(p1 && !p1.lapCompleted && p1.passedGateIndex === 0);

  const s2 = createInitialWhoopState([0, 1, -3.2], 0);
  const p2 = session.update([0, 1, -2.8], s2, 18.5, 23.5);
  assert.ok(p2 && p2.lapCompleted && p2.lapMs === 23500);
  assert.equal(p2.medal, 'ACE');
  assert.equal(getMedalForLapMs(29500), 'GOLD');
  assert.equal(getMedalForLapMs(36000), 'SILVER');
});

test('Track 1 (Grand Loft 12G) and Track 2 (Micro Slalom 8G) gates are collision-free against loft colliders', () => {
  const manifestPath = path.resolve(import.meta.dirname, '../public/loft_manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as LoftManifest;
  const tracks = buildTracks(manifest);

  assert.equal(tracks['grand-loft'].gates.length, 12);
  assert.equal(tracks['micro-slalom'].gates.length, 8);
  assert.equal(tracks['micro-slalom'].board, 'micro-slalom');

  const shell: RoomShell = {
    min: [
      Math.min(manifest.roomBounds.min[0], manifest.roomBounds.max[0]),
      Math.min(manifest.roomBounds.min[1], manifest.roomBounds.max[1]),
      Math.min(manifest.roomBounds.min[2], manifest.roomBounds.max[2]),
    ],
    max: [
      Math.max(manifest.roomBounds.min[0], manifest.roomBounds.max[0]),
      Math.max(manifest.roomBounds.min[1], manifest.roomBounds.max[1]),
      Math.max(manifest.roomBounds.min[2], manifest.roomBounds.max[2]),
    ],
  };

  for (const track of Object.values(tracks)) {
    for (const g of track.gates) {
      const dist = computeNearestObstacleDistance(g.position, WHOOP_RADIUS, shell, manifest.colliders, true);
      assert.ok(dist > 0.01, `Track ${track.id} gate ${g.id} (${g.label}) clips an obstacle (clearance=${dist.toFixed(3)}m)`);
    }
    const par = buildStudioParGhost(manifest.startPad.position, track.gates, track.parSec, 'GOLD PAR');
    assert.equal(par.splitsMs.length, track.gates.length);
  }

  assert.equal(getMedalForLapMs(13_000, tracks['micro-slalom'].medalsMs), 'ACE');
  assert.equal(getMedalForLapMs(16_000, tracks['micro-slalom'].medalsMs), 'GOLD');
  assert.equal(getFreestyleMedal(12_500), 'ACE');
  assert.equal(getFreestyleMedal(8_500), 'GOLD');
});

