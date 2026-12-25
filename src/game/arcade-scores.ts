import type { GameSessionStats, SimEvent } from '../types.ts';

/** One line for the arcade's leaderboards. */
export interface ArcadeScore {
  value: number;
  unit: 'ms' | 'pts';
  board: string;
  /** The flight goes on. The arcade saves these at its own pace. */
  checkpoint?: true;
}

/** Every flight counts, also one that ends in Rex's mouth: its points go to the board of its mode. */
export const POINTS_BOARD = { escape: 'escape-score', endless: 'endless' } as const;

/** What the arcade hears about an event, given the numbers right after it. */
export function arcadeScores(event: SimEvent['type'], stats: GameSessionStats): ArcadeScore[] {
  const points: ArcadeScore = { value: stats.score, unit: 'pts', board: POINTS_BOARD[stats.mode] };
  if (event === 'snack_eat') return [{ ...points, checkpoint: true }];
  if (event === 'fly_caught') return [points];
  if (event === 'fly_escaped') return [{ value: Math.round(stats.elapsedSec * 1000), unit: 'ms', board: 'escape-time' }, points];
  return [];
}
