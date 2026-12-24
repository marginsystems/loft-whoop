import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { LoftManifest, SnackItem, Vec3Tuple } from '../src/types.ts';
import { turnToSee } from '../src/game/bearing.ts';
import { caughtReason, escapeNote } from '../src/game/results.ts';
import { phoneCopy, wantsPhoneCopies } from '../src/render/phone.ts';
import {
  computeEscapeMedal,
  ESCAPE_WINDOW_POS,
  FlyVsLizardSim,
  GUARDED_SNACK,
  LOFT_PERCHES,
  medalTime,
  pickMarkedSnack,
} from '../src/sim/lizard-ai.ts';

const file = (p: string) => fs.readFileSync(path.resolve('public', p));
const manifest = JSON.parse(file('loft_manifest.json').toString('utf8')) as LoftManifest;
const shell = { min: manifest.roomBounds.min, max: manifest.roomBounds.max };
const still = { yawDelta: 0, pitchDelta: 0, forward: 0, strafe: 0, vertical: 0, dashPressed: false };

test('Phones get their own copies, computers do not, and the address forces either', () => {
  assert.equal(wantsPhoneCopies('', true), true);
  assert.equal(wantsPhoneCopies('', false), false);
  assert.equal(wantsPhoneCopies('?phone=1', false), true);
  assert.equal(wantsPhoneCopies('?embed=1&phone=0', true), false);
  assert.equal(phoneCopy('./models/loft.glb'), './models/loft.phone.glb');
});

type Glb = {
  accessors: unknown;
  images: { mimeType: string; bufferView: number }[];
  meshes: unknown;
  nodes: unknown;
  textures: { source?: number; extensions?: { KHR_texture_basisu?: { source: number } } }[];
};
const readGlb = (p: string) => {
  const data = file(p);
  const end = 20 + data.readUInt32LE(12);
  return { gltf: JSON.parse(data.subarray(20, end).toString('utf8')) as Glb, size: data.length };
};

test('The phone room has the shapes of the full one, every picture packed, and the size main.ts expects', () => {
  const full = readGlb('models/loft.glb');
  const phone = readGlb('models/loft.phone.glb');
  for (const part of ['accessors', 'meshes', 'nodes'] as const) assert.deepEqual(phone.gltf[part], full.gltf[part]);
  assert.ok(phone.gltf.images.every((i) => i.mimeType === 'image/ktx2'));
  assert.deepEqual(
    phone.gltf.textures.map((t) => t.extensions?.KHR_texture_basisu?.source),
    full.gltf.textures.map((t) => t.source),
  );
  const code = fs.readFileSync(path.resolve('src/main.ts'), 'utf8').replaceAll('_', '');
  assert.ok(code.includes(`LOFTBYTES = ${full.size}`) && code.includes(`LOFTPHONEBYTES = ${phone.size}`));
  for (const url of Object.values(manifest.lightmaps)) assert.ok(fs.existsSync(path.resolve('public', phoneCopy(url))));
});

const snack = (id: string, position: Vec3Tuple, collected = false): SnackItem => ({
  id,
  label: id,
  kind: 'honey',
  position,
  collected,
  respawnTimer: 0,
});

test('The marker passes over a snack Rex sits beside while another is free', () => {
  const near = snack('near', [1, 1, 0]);
  const far = snack('far', [4, 1, 0]);
  const fly: Vec3Tuple = [0, 1, 0];
  assert.equal(pickMarkedSnack([near, far], fly, [9, 0, 9]), near);
  assert.equal(pickMarkedSnack([near, far], fly, [1, 0.8, 0]), far);
  assert.equal(pickMarkedSnack([near, snack('eaten', [4, 1, 0], true)], fly, [1, 0.8, 0]), near, 'The last one left is marked anyway');
  assert.equal(pickMarkedSnack([snack('eaten', [4, 1, 0], true)], fly, [1, 0.8, 0]), null);
});

test('The marker stays where it is until another snack is clearly nearer', () => {
  const a = snack('a', [2, 1, 0]);
  const b = snack('b', [-1.9, 1, 0]);
  const rex: Vec3Tuple = [9, 0, 9];
  assert.equal(pickMarkedSnack([a, b], [0, 1, 0], rex, a), a);
  assert.equal(pickMarkedSnack([a, b], [-0.5, 1, 0], rex, a), b);
});

test('The first perch guards the croissant, and no perch guards every snack', () => {
  const { snacks } = new FlyVsLizardSim(shell, manifest.colliders, 'escape');
  const guards = (perch: (typeof LOFT_PERCHES)[number], s: SnackItem) =>
    Math.hypot(...s.position.map((v, i) => v - perch.position[i])) < GUARDED_SNACK;
  assert.ok(guards(LOFT_PERCHES[0], snacks[0]));
  for (const perch of LOFT_PERCHES) assert.ok(snacks.some((s) => !guards(perch, s)));
});

test('The arrow turns the short way round to Rex', () => {
  const at: Vec3Tuple = [0, 1, 0];
  assert.ok(Math.abs(turnToSee(0, 0, at, [0, 1, -3]).right) < 1e-9, 'Straight ahead');
  assert.ok(turnToSee(0, 0, at, [3, 1, 0]).right > 1.5, 'To the right');
  assert.ok(turnToSee(0, 0, at, [-3, 1, 0]).right < -1.5, 'To the left');
  assert.ok(turnToSee(3, 0, at, [-0.1, 1, 3]).right ** 2 < 1, 'Across the back, where headings wrap');
  assert.ok(turnToSee(0, 0, at, [0, 0, -1]).up < -0.7, 'Below');
});

test('The loss panel tells apart what happened and names the controls in hand', () => {
  const calm = { jaws: false, unseen: false, stamina: 1, sinceDash: Infinity };
  const cases = [
    calm,
    { ...calm, jaws: true },
    { ...calm, unseen: true },
    { ...calm, stamina: 0.1, sinceDash: 2 },
    { ...calm, sinceDash: 0.6 },
  ];
  assert.equal(new Set(cases.map((c) => caughtReason(c, true))).size, cases.length);
  for (const c of cases) {
    assert.doesNotMatch(caughtReason(c, true), /shift|click|mouse/i);
    assert.doesNotMatch(caughtReason(c, false), /\btap\b|thumb/i);
  }
});

test('Flying into his mouth is told apart from being shot, and forgotten in the next round', () => {
  const sim = new FlyVsLizardSim(shell, manifest.colliders, 'escape');
  sim.lizard.stateTimer = 1e6;
  sim.step(1 / 60, still);
  sim.fly.position = [...sim.lizard.mouthPos];
  // The first step is the one he notices the fly in.
  for (let i = 0; i < 2; i++) sim.step(1 / 60, still);
  assert.equal(sim.stats.outcome, 'caught');
  assert.equal(sim.caughtInJaws, true);
  sim.reset();
  assert.equal(sim.caughtInJaws, false);
});

test('The win panel says how far away the next medal was, and that time earns it', () => {
  assert.equal(escapeNote('GOLD', 30.04, 0, null), 'Gold medal. Ace was 4.1 seconds away.');
  assert.equal(escapeNote('BRONZE', 70, 4, 60_000), 'Bronze medal. Silver was 10.0 seconds away. Your best is 60.0 seconds.');
  assert.equal(escapeNote('ACE', 20, 0, 25_000), 'Ace medal, the best there is. Your fastest escape yet!');
  for (const sec of [26.01, 30.04, 38.2, 54.05, 80]) {
    const medal = computeEscapeMedal(sec, 0);
    const away = Number(/([\d.]+) second/.exec(escapeNote(medal, sec, 0, null))![1]);
    assert.notEqual(computeEscapeMedal(sec - away, 0), medal);
    assert.ok(medalTime(sec, 0) === sec);
  }
});

test('After the win the fly flies out through the window and nothing else changes', () => {
  const sim = new FlyVsLizardSim(shell, manifest.colliders, 'escape');
  sim.stats.windowUnlocked = true;
  sim.lizard.stateTimer = 1e6;
  sim.fly.position = [...ESCAPE_WINDOW_POS];
  sim.step(1 / 60, still);
  assert.equal(sim.stats.outcome, 'escaped');
  const stats = { ...sim.stats };
  for (let i = 0; i < 60; i++) assert.deepEqual(sim.step(1 / 60, { ...still, forward: -1 }), []);
  assert.deepEqual(sim.stats, stats);
  assert.ok(sim.fly.position[2] > ESCAPE_WINDOW_POS[2] + 2, 'Out of the room');
  assert.ok(sim.fly.position[1] > ESCAPE_WINDOW_POS[1] + 0.5, 'And up');
});
