import type { MedalTier } from '../types.ts';
import { ESCAPE_MEDALS, medalTime } from '../sim/lizard-ai.ts';
import { FLY_DASH_COST } from '../sim/fly-physics.ts';

export interface CatchFacts {
  /** The fly flew into his mouth. No tongue was needed. */
  jaws: boolean;
  /** Rex was outside the picture when he struck. */
  unseen: boolean;
  /** Dash charge left, from 0 to 1. */
  stamina: number;
  /** Seconds since the last dash. */
  sinceDash: number;
}

/** What happened, and what to do about it next time. */
export function caughtReason(facts: CatchFacts, touch: boolean): string {
  const dash = touch ? 'tap Dash' : 'press Shift';
  if (facts.jaws) return 'You flew into his mouth. Keep clear of his head, even when he looks calm.';
  if (facts.sinceDash < 1) return 'You dashed too early and he took aim again. Wait until he is about to snap.';
  if (facts.stamina < FLY_DASH_COST) return 'Your dash was empty. It fills up by itself, and faster when you eat.';
  if (facts.unseen) return `He struck from where you could not see him. The red arrow points at him: turn, or ${dash}.`;
  return `When he crouches and his throat glows orange, ${dash} right before he snaps.`;
}

const seconds = (s: number) => `${s.toFixed(1)} second${s.toFixed(1) === '1.0' ? '' : 's'}`;

/** The medal, how far away the next one was, and how the time compares. */
export function escapeNote(medal: MedalTier, elapsedSec: number, closeCalls: number, bestBeforeMs: number | null): string {
  const name = medal === 'ACE' ? 'Ace' : medal[0] + medal.slice(1).toLowerCase();
  const next = ESCAPE_MEDALS[ESCAPE_MEDALS.findIndex((m) => m.tier === medal) - 1];
  const nextName = next?.tier === 'ACE' ? 'Ace' : next && next.tier[0] + next.tier.slice(1).toLowerCase();
  // Rounded up, so a player who is that much faster does get the medal.
  const away = next ? Math.max(0.1, Math.ceil((medalTime(elapsedSec, closeCalls) - next.within) * 10) / 10) : 0;
  const first = next ? `${name} medal. ${nextName} was ${seconds(away)} away.` : `${name} medal, the best there is.`;
  if (bestBeforeMs === null) return first;
  const ms = Math.round(elapsedSec * 1000);
  if (ms < bestBeforeMs) return `${first} Your fastest escape yet!`;
  return `${first} Your best is ${seconds(bestBeforeMs / 1000)}.`;
}
