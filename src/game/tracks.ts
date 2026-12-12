import type { LoftManifest, MedalTier, RaceGate } from '../types.ts';

export type TrackId = 'grand-loft' | 'micro-slalom';

export interface MedalThresholds {
  ACE: number;
  GOLD: number;
  SILVER: number;
  BRONZE: number;
}

export interface TrackDefinition {
  id: TrackId;
  name: string;
  shortLabel: string;
  board: string;
  storageKey: string;
  parSec: number;
  medalsMs: MedalThresholds;
  gates: RaceGate[];
}

export const FREESTYLE_MEDALS_PTS: MedalThresholds = {
  ACE: 12_000,
  GOLD: 8_000,
  SILVER: 4_500,
  BRONZE: 2_000,
};

export function getFreestyleMedal(score: number): MedalTier {
  if (score >= FREESTYLE_MEDALS_PTS.ACE) return 'ACE';
  if (score >= FREESTYLE_MEDALS_PTS.GOLD) return 'GOLD';
  if (score >= FREESTYLE_MEDALS_PTS.SILVER) return 'SILVER';
  if (score >= FREESTYLE_MEDALS_PTS.BRONZE) return 'BRONZE';
  return 'NONE';
}

export function buildTracks(manifest: LoftManifest): Record<TrackId, TrackDefinition> {
  // Track 1: Grand Loft — Full 12-gate multi-zone sunlit loft circuit (~28.5s Gold Par)
  const grandLoft: TrackDefinition = {
    id: 'grand-loft',
    name: 'GRAND LOFT',
    shortLabel: 'GRAND LOFT · 12G',
    board: 'gate-attack',
    storageKey: 'loft_whoop_pb_grand_loft_v1',
    parSec: 28.5,
    medalsMs: {
      ACE: 24_000,
      GOLD: 30_000,
      SILVER: 38_000,
      BRONZE: 52_000,
    },
    gates: manifest.gates,
  };

  // Track 2: Micro Slalom — 8 tight low-altitude floor, table, shelf & archway gates (~16.0s Gold Par)
  const microSlalomGates: RaceGate[] = [
    {
      index: 0,
      id: 'S01',
      label: 'Salon Low Launch',
      position: [-2.55, 0.44, 1.35],
      normal: [0.0, 0.0, -1.0],
      shape: 'arch',
      halfWidth: 0.56,
      halfHeight: 0.42,
    },
    {
      index: 1,
      id: 'S02',
      label: 'Coffee Table Exit',
      position: [-2.12, 0.42, -1.28],
      normal: [0.82, 0.0, 0.57],
      shape: 'arch',
      halfWidth: 0.52,
      halfHeight: 0.40,
    },
    {
      index: 2,
      id: 'S03',
      label: 'Shelf Arch Thread',
      position: [-0.30, 1.28, -0.55],
      normal: [1.0, 0.0, 0.0],
      shape: 'arch',
      halfWidth: 0.56,
      halfHeight: 0.40,
    },
    {
      index: 3,
      id: 'S04',
      label: 'Study Slalom',
      position: [1.55, 0.52, -1.35],
      normal: [0.92, 0.0, 0.39],
      shape: 'arch',
      halfWidth: 0.56,
      halfHeight: 0.48,
    },
    {
      index: 4,
      id: 'S05',
      label: 'Mezzanine Under-Arch',
      position: [3.45, 0.62, -0.15],
      normal: [0.08, 0.0, 0.99],
      shape: 'arch',
      halfWidth: 0.66,
      halfHeight: 0.58,
    },
    {
      index: 5,
      id: 'S06',
      label: 'Dining Underpass',
      position: [1.55, 0.30, 1.15],
      normal: [-1.0, 0.0, 0.0],
      shape: 'arch',
      halfWidth: 0.50,
      halfHeight: 0.28,
    },
    {
      index: 6,
      id: 'S07',
      label: 'Sunbeam Chicane',
      position: [-0.65, 0.46, 2.05],
      normal: [-0.94, 0.0, -0.34],
      shape: 'arch',
      halfWidth: 0.56,
      halfHeight: 0.44,
    },
    {
      index: 7,
      id: 'S08',
      label: 'Sprint Finish',
      position: [-3.35, 0.48, 1.55],
      normal: [0.42, 0.0, -0.91],
      shape: 'arch',
      halfWidth: 0.58,
      halfHeight: 0.46,
    },
  ];

  const microSlalom: TrackDefinition = {
    id: 'micro-slalom',
    name: 'MICRO SLALOM',
    shortLabel: 'MICRO SLALOM · 8G',
    board: 'micro-slalom',
    storageKey: 'loft_whoop_pb_micro_slalom_v1',
    parSec: 16.0,
    medalsMs: {
      ACE: 13_500,
      GOLD: 16_500,
      SILVER: 21_000,
      BRONZE: 28_000,
    },
    gates: microSlalomGates,
  };

  return {
    'grand-loft': grandLoft,
    'micro-slalom': microSlalom,
  };
}
