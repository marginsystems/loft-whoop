import type { SnackKind, Vec3Tuple } from './types.ts';

/**
 * The fun parts of the game in one place. Change values, never delete keys. REMIX.md explains the rest.
 * One unit is a metre, times are in seconds, colors are 0xRRGGBB. The comment gives a sensible range.
 */
export const REMIX = {
  /** The fly you play. */
  player: {
    /** Metres a second straight ahead. 2 to 6. */
    flySpeed: 3.65,
    /** Metres a second to the side. 2 to 5. */
    strafeSpeed: 3.1,
    /** Metres a second straight up and down. 1.5 to 5. */
    climbSpeed: 2.65,
    /** Metres a second at the start of a dash. 6 to 14. */
    dashSpeed: 8.4,
    /** How long a dash lasts. The hunter cannot catch the player during most of it. 0.15 to 0.5. */
    dashSeconds: 0.24,
    /** Shortest time from one dash to the next. Longer than dashSeconds. 0.3 to 1.5. */
    dashCooldown: 0.42,
    /** Share of the dash bar one dash uses. 0.1 to 1. */
    dashCost: 0.36,
    /** Share of the dash bar that fills again each second. 0.1 to 1. */
    dashRefill: 0.30,
    /** Size of the model. Only the look: walls and strikes stay as fair as before. 0.8 to 2. */
    size: 1.35,
    /** The light around the fly. */
    glowColor: 0xffe28a,
    /** The ribbon behind a dash. */
    trailColor: 0xffe484,
  },

  /** Rex, who hunts you. */
  hunter: {
    /** His name in every text the code writes. index.html has it too. Up to 10 letters. */
    name: 'Rex',
    /** What he strikes with, in the texts the code writes. Up to 8 letters. */
    weapon: 'tongue',
    /** 1 is as he is today, 0.95 m from nose to tail. His mouth moves with it. 0.6 to 1.5. */
    size: 1,
    /** How angry he is at the start, from 0 to 1. Anger makes him run, reach and strike towards the "angry" values. */
    angerAtStart: 0.18,
    /** Anger added over the snacks it takes to open the window. 0 to 0.8. */
    angerFromSnacks: 0.55,
    /** Anger added when the window opens. 0 to 0.8. */
    angerWhenOpen: 0.35,
    /** Metres a second when calm. 0.8 to 3. */
    runSpeed: 1.65,
    /** Metres a second added when fully angry. 0 to 3. */
    runSpeedAngry: 1.35,
    /** How far he strikes when calm, in metres. 1.5 to 3. */
    reach: 2.45,
    /** Metres added to his reach when fully angry. 0 to 1. */
    reachAngry: 0.50,
    /** How long he crouches before a strike: the player's time to react. 0.4 to 1.5. */
    warningSeconds: 0.72,
    /** Seconds taken off that when fully angry. 0 to 0.3. */
    warningAngry: 0.18,
    /** Rest after a miss. 0.4 to 3. */
    restSeconds: 1.15,
    /** Seconds taken off that when fully angry. 0 to 0.4, less than restSeconds. */
    restAngry: 0.35,
    /** How long the strike takes to reach its full length. 0.08 to 0.4. */
    strikeSeconds: 0.13,
    /** The tongue and its sticky tip. */
    tongueColor: 0xf0567a,
    tongueTipColor: 0xff7898,
    /** Glow of his throat while he takes aim. */
    warningColor: 0xff4a12,
    /** Light in front of him while he takes aim, and the line that shows where he will strike. */
    warningLightColor: 0xff6b2b,
    aimLineColor: 0xff5a2c,
  },

  /** How much gentler the hunter is before the first snack. It fades out with every snack. */
  warmUp: {
    /** Gone at this many snacks. 1 to 6. */
    snacks: 3,
    /** Metres taken off his reach. 0 to 1. */
    reach: 0.5,
    /** Seconds added to the crouch before a strike. 0 to 1. */
    warning: 0.5,
    /** Seconds added to the moment before the strike when his aim no longer follows the fly. 0 to 0.5. */
    commit: 0.3,
    /** Seconds added to his rest after a miss. 0 to 3. */
    rest: 1.4,
    /** Metres a second taken off his run. 0 to 1, less than runSpeed. */
    speed: 0.5,
  },

  snacks: {
    /** How many open the window in Escape Run. 1 to the number of spots. The first screen in index.html says 6 too. */
    needed: 6,
    /** How near the fly must come to eat one, in metres. 0.2 to 0.6. */
    eatDistance: 0.34,
    /** When an eaten snack is back in Endless Swarm. 4 to 40. */
    respawnSeconds: 14.0,
    /** Share of the dash bar a snack gives back. 0 to 1. */
    dashRefill: 0.55,
    /**
     * Name, kind and place of each one. Escape Run uses the first ones, as many as are needed. Endless uses all.
     * x runs from -5 (west) to 5 (east), y is the height, z from -3.4 (study) to 3.2 (windows). Every id once.
     */
    spots: [
      { id: 'snack_croissant', label: 'Croissant Crumb', kind: 'croissant', position: [1.10, 0.99, 1.15] },
      { id: 'snack_apple', label: 'Sweet Apple Drop', kind: 'apple', position: [2.22, 0.99, 1.18] },
      { id: 'snack_sugar', label: 'Coffee Sugar Cube', kind: 'sugar', position: [-2.30, 0.83, -0.32] },
      { id: 'snack_nectar', label: 'Desk Lamp Nectar', kind: 'nectar', position: [1.55, 1.16, -2.52] },
      { id: 'snack_honey', label: 'Chandelier Honey', kind: 'honey', position: [-2.35, 2.24, 0.15] },
      { id: 'snack_dewdrop', label: 'Mezzanine Dewdrop', kind: 'dewdrop', position: [3.85, 2.28, 0.35] },
      { id: 'snack_arch', label: 'Oak Arch Honey', kind: 'honey', position: [-0.30, 1.30, -0.55] },
      { id: 'snack_sofa', label: 'Sofa Sugar Crumb', kind: 'croissant', position: [-2.55, 1.12, -2.12] },
    ] as { id: string; label: string; kind: SnackKind; position: Vec3Tuple }[],
    /** Surface color and glow of each kind. */
    colors: {
      croissant: { core: 0xffcc52, emissive: 0xd98412 },
      apple: { core: 0xff5a4a, emissive: 0xc82418 },
      honey: { core: 0xffbe2b, emissive: 0xe07e00 },
      sugar: { core: 0xfff8e2, emissive: 0xe6b84c },
      nectar: { core: 0xff8c38, emissive: 0xd84c0a },
      dewdrop: { core: 0x6ce8ff, emissive: 0x169bd8 },
    },
  },

  score: {
    /** Points for a snack and for a dodged strike, each times the combo. */
    snackPoints: 100,
    dodgePoints: 150,
    /** Highest combo, and how long one lasts without a new snack or dodge. 2 to 20, 3 to 20 seconds. */
    maxCombo: 8,
    comboSeconds: 8.0,
    /** Escape Run: the slowest time in seconds that still earns each medal. Every dodge takes 1.5 seconds off. */
    medalSeconds: { ace: 26, gold: 38, silver: 54 },
    /** Endless Swarm: the points each medal takes. */
    medalPoints: { ace: 4500, gold: 2800, silver: 1500, bronze: 600 },
  },

  look: {
    /** Strength of the direct sun and its shadows. The light baked into the room stays. 0 to 2. */
    sunStrength: 1.12,
    /** Brightness of the picture during a flight. 0.6 to 1.8. */
    brightness: 1.15,
    /** The sunbeams at the windows: red, green, blue, each 0 to 1. */
    sunbeamColor: [1.0, 0.82, 0.48] as Vec3Tuple,
    /** The two rings in the open window. */
    windowRingColor: 0xffe066,
    windowInnerRingColor: 0x7effc6,
    /** How far the camera flies behind the player, in metres. 0.35 to 1. */
    cameraDistance: 0.58,
  },

  /** Loudness, 0 to 1. */
  sound: {
    master: 0.78,
    ambience: 0.24,
  },

  /** Big words. Short ones, because they must fit a phone. */
  texts: {
    caughtBadge: 'GULP!',
    /** The hunter's name follows it. */
    caughtTitle: 'SNATCHED BY',
    escapedTitle: 'OUT INTO THE SUN!',
    windowOpen: 'WINDOW OPEN! FLY TO THE SUNLIGHT!',
  },
};
