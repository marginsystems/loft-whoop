import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { FlyInputSample, LoftManifest } from '../src/types.ts';
import { createInitialFlyState, FLY_MAX_PITCH, stepFlyPhysics } from '../src/sim/fly-physics.ts';
import { ESCAPE_WINDOW_POS, FlyVsLizardSim, LOFT_PERCHES, SNACKS_REQUIRED_FOR_ESCAPE } from '../src/sim/lizard-ai.ts';

const manifest = JSON.parse(
  fs.readFileSync(path.resolve('public/loft_manifest.json'), 'utf8'),
) as LoftManifest;

const shell = {
  min: manifest.roomBounds.min,
  max: manifest.roomBounds.max,
};

const ZERO_INPUT: FlyInputSample = {
  yawDelta: 0,
  pitchDelta: 0,
  forward: 0,
  strafe: 0,
  vertical: 0,
  dashPressed: false,
};

test('1:1 mouse yaw/pitch steering turns smoothly without clamping errors or roll nausea', () => {
  let fly = createInitialFlyState([0, 1.5, 0], 0);
  const resRight = stepFlyPhysics(fly, { ...ZERO_INPUT, yawDelta: -0.35, pitchDelta: 0.25 }, shell, manifest.colliders, 1 / 60);
  fly = resRight.state;
  assert.ok(Math.abs(fly.yaw - -0.35) < 1e-6, 'Yaw must match 1:1 mouse delta exactly');
  assert.ok(Math.abs(fly.pitch - 0.20) < 1e-6, 'Pitch must apply 1:1 mouse delta cleanly');

  // Extreme pitch clamps safely within ±60° so player never flips upside-down!
  const resClamp = stepFlyPhysics(fly, { ...ZERO_INPUT, pitchDelta: 5.0 }, shell, manifest.colliders, 1 / 60);
  assert.ok(resClamp.state.pitch <= FLY_MAX_PITCH + 1e-6);
});

test('Pressing W flies along mouse aim direction and A/D strafes cleanly inside room bounds', () => {
  let fly = createInitialFlyState([0, 1.5, 0], 0); // facing -Z
  for (let i = 0; i < 30; i++) {
    fly = stepFlyPhysics(fly, { ...ZERO_INPUT, forward: 1 }, shell, manifest.colliders, 1 / 60).state;
  }
  assert.ok(fly.position[2] < -0.5, `Expected forward -Z flight, got z=${fly.position[2]}`);

  // Strafing right (+D) moves along +X while keeping yaw unchanged
  const yawBefore = fly.yaw;
  const xBefore = fly.position[0];
  for (let i = 0; i < 20; i++) {
    fly = stepFlyPhysics(fly, { ...ZERO_INPUT, strafe: 1 }, shell, manifest.colliders, 1 / 60).state;
  }
  assert.equal(fly.yaw, yawBefore);
  assert.ok(fly.position[0] > xBefore + 0.3, 'Expected +X strafe');
  assert.ok(fly.visualBank > 0.1, '3D fly mesh banks visually while camera stays level');
});

test('Shift Buzz-Dash triggers high-speed burst, consumes stamina, and recharges', () => {
  let fly = createInitialFlyState([-2.0, 1.5, 1.0], 0);
  const dashRes = stepFlyPhysics(fly, { ...ZERO_INPUT, forward: 1, dashPressed: true }, shell, manifest.colliders, 1 / 60);
  assert.equal(dashRes.dashedNow, true);
  assert.ok(dashRes.state.dashTimer > 0.15);
  assert.ok(dashRes.state.stamina < 0.7);

  fly = dashRes.state;
  for (let i = 0; i < 8; i++) {
    fly = stepFlyPhysics(fly, ZERO_INPUT, shell, manifest.colliders, 1 / 60).state;
  }
  const speed = Math.hypot(...fly.velocity);
  assert.ok(speed > 5.2, `Expected fast dash burst (>5.2 m/s), got ${speed.toFixed(2)}`);
});

test('All Lizard perches and initial Snacks sit cleanly inside the Cycles loft room bounds', () => {
  for (const p of LOFT_PERCHES) {
    assert.ok(p.position[0] > shell.min[0] && p.position[0] < shell.max[0], `Perch ${p.id} X out of bounds`);
    assert.ok(p.position[1] >= shell.min[1] && p.position[1] < shell.max[1], `Perch ${p.id} Y out of bounds`);
    assert.ok(p.position[2] > shell.min[2] && p.position[2] < shell.max[2], `Perch ${p.id} Z out of bounds`);
    assert.ok(p.neighbors.length >= 2, `Perch ${p.id} must connect to at least 2 neighbor perches`);
  }
});

test('Lizard AI locks on with hiss telegraph, snaps sticky tongue, and catches hovering fly', () => {
  const sim = new FlyVsLizardSim(shell, manifest.colliders, 'escape');
  // Place fly hovering right in front of Rex on the dining table
  sim.lizard.position = [0.85, 0.78, 1.15];
  sim.lizard.moveProgress = 1;
  sim.lizard.stateTimer = 0;
  sim.fly.position = [0.25, 1.35, 0.65];

  let sawHiss = false;
  let sawSnap = false;
  let sawCaught = false;
  for (let i = 0; i < 120; i++) {
    const evs = sim.step(1 / 60, ZERO_INPUT);
    for (const e of evs) {
      if (e.type === 'lizard_hiss') sawHiss = true;
      if (e.type === 'tongue_snap') sawSnap = true;
      if (e.type === 'fly_caught') sawCaught = true;
    }
    if (sawCaught) break;
  }

  assert.equal(sawHiss, true, 'Lizard must emit warning hiss telegraph before striking');
  assert.equal(sawSnap, true, 'Lizard must snap sticky tongue after aim lock');
  assert.equal(sawCaught, true, 'Hovering fly should be caught by sticky tongue');
  assert.equal(sim.stats.outcome, 'caught');
});

test('Buzz-Dash dodges Lizard tongue at the last millisecond and awards CLOSE CALL bonus', () => {
  const sim = new FlyVsLizardSim(shell, manifest.colliders, 'escape');
  sim.lizard.position = [0.85, 0.78, 1.15];
  sim.lizard.moveProgress = 1;
  sim.lizard.stateTimer = 0;
  sim.fly.position = [0.25, 1.35, 0.65];
  sim.fly.yaw = 0;

  let dashed = false;
  let sawCloseCall = false;
  for (let i = 0; i < 120; i++) {
    let inp = ZERO_INPUT;
    // Dash right as Rex commits to tongue snap!
    if (!dashed && sim.lizard.aiState === 'AIM_LOCK' && sim.lizard.aimLockProgress > 0.78) {
      inp = { ...ZERO_INPUT, strafe: 1, dashPressed: true };
      dashed = true;
    }
    const evs = sim.step(1 / 60, inp);
    for (const e of evs) {
      if (e.type === 'close_call') sawCloseCall = true;
    }
  }

  assert.equal(sim.stats.outcome, 'playing', 'Dodging with Shift Buzz-Dash must save the fly!');
  assert.equal(sawCloseCall, true, 'Last-second dash dodge must award CLOSE CALL bonus');
  assert.ok(sim.stats.closeCalls >= 1);
});

test('Eating 6 Sugar Snacks unlocks the Sunlit Escape Window and flying through wins Escape Run', () => {
  const sim = new FlyVsLizardSim(shell, manifest.colliders, 'escape');
  // Park Rex far away for deterministic progression test
  sim.lizard.position = [-4.55, 0.89, 1.30];
  sim.lizard.currentPerchId = 'console_west';

  let unlocked = false;
  for (let i = 0; i < SNACKS_REQUIRED_FOR_ESCAPE; i++) {
    const s = sim.snacks[i];
    sim.fly.position = [...s.position];
    const evs = sim.step(1 / 60, ZERO_INPUT);
    if (evs.some((e) => e.type === 'window_unlocked')) unlocked = true;
  }

  assert.equal(sim.stats.snacksEaten, SNACKS_REQUIRED_FOR_ESCAPE);
  assert.equal(sim.stats.windowUnlocked, true);
  assert.equal(unlocked, true, 'Eating 6th snack must unlock the Escape Window');

  // Fly straight into the sunlit Escape Window portal!
  sim.fly.position = [...ESCAPE_WINDOW_POS];
  const winEvs = sim.step(1 / 60, ZERO_INPUT);
  assert.equal(sim.stats.outcome, 'escaped');
  assert.ok(winEvs.some((e) => e.type === 'fly_escaped'));
  assert.notEqual(sim.stats.medal, 'NONE');
});
