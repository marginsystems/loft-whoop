import test from 'node:test';
import assert from 'node:assert/strict';
import type { GameSessionStats } from '../src/types.ts';
import { arcadeScores } from '../src/game/arcade-scores.ts';

const stats = (over: Partial<GameSessionStats> = {}): GameSessionStats => ({
  mode: 'escape',
  snacksEaten: 2,
  snacksRequired: 6,
  closeCalls: 1,
  score: 850,
  combo: 1,
  comboTimer: 0,
  elapsedSec: 31.4159,
  windowUnlocked: false,
  outcome: 'playing',
  medal: 'NONE',
  ...over,
});

test('A flight that ends in his mouth still scores, on the board of its mode', () => {
  assert.deepEqual(arcadeScores('fly_caught', stats()), [{ value: 850, unit: 'pts', board: 'escape-score' }]);
  assert.deepEqual(arcadeScores('fly_caught', stats({ mode: 'endless' })), [{ value: 850, unit: 'pts', board: 'endless' }]);
});

test('Every snack saves the points so far, in case the player leaves', () => {
  assert.deepEqual(arcadeScores('snack_eat', stats()), [{ value: 850, unit: 'pts', board: 'escape-score', checkpoint: true }]);
});

test('An escape sends its time and its points', () => {
  assert.deepEqual(arcadeScores('fly_escaped', stats({ score: 4200 })), [
    { value: 31416, unit: 'ms', board: 'escape-time' },
    { value: 4200, unit: 'pts', board: 'escape-score' },
  ]);
});

test('Nothing else is a score', () => {
  for (const event of ['fly_dash', 'close_call', 'window_unlocked', 'tongue_snap'] as const) assert.deepEqual(arcadeScores(event, stats()), []);
});
