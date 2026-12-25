# Remix Buzz Out

Buzz Out is a flying game in a sunlit loft: the player is a housefly that eats six sugar snacks and then escapes through the window, while Rex, a giant gecko, hunts it across the furniture with his sticky tongue. A dash at the right moment dodges a strike, one hit ends the flight, and a second mode, Endless Swarm, goes on for points until Rex wins. It is built with TypeScript, Vite and Three.js, with the light of the room baked into pictures.

## Start here

Node 22.12 or newer. No key, no Blender and no other download is needed.

```bash
npm ci
npm run dev       # http://localhost:5203
npm test          # must stay green
npm run build     # type check, then the finished game in dist/
```

To publish, follow `https://openwebarcade.com/games/loft-whoop/remix.md`.

## Change the numbers

They are all in `src/remix.config.ts`, with the unit and a sensible range next to each. Change values, never delete keys. The most fun ones:

| Value | What a player notices | Range |
| --- | --- | --- |
| `player.flySpeed`, `player.strafeSpeed`, `player.climbSpeed` | How fast the fly is, in metres a second | 2 to 6, 2 to 5, 1.5 to 5 |
| `player.dashSpeed`, `player.dashSeconds`, `player.dashCooldown` | How strong, long and frequent the dash is. The fly cannot be caught during most of it | 6 to 14, 0.15 to 0.5, 0.3 to 1.5 |
| `player.dashCost`, `player.dashRefill` | How soon the dash bar is empty and full again | 0.1 to 1 |
| `player.size`, `player.glowColor`, `player.trailColor` | Size of the fly, its light, the ribbon behind a dash | 0.8 to 2, hex |
| `hunter.name`, `hunter.weapon` | The words in the texts | short |
| `hunter.size` | How big Rex is, mouth included | 0.6 to 1.5 |
| `hunter.runSpeed`, `hunter.runSpeedAngry` | How fast he runs, and how much faster when angry | 0.8 to 3, 0 to 3 |
| `hunter.reach`, `hunter.reachAngry` | How far he strikes, in metres | 1.5 to 3, 0 to 1 |
| `hunter.warningSeconds`, `hunter.warningAngry` | The time to react before a strike, and what anger takes off it | 0.4 to 1.5, 0 to 0.3 |
| `hunter.restSeconds`, `hunter.restAngry`, `hunter.strikeSeconds` | His rest after a miss, how fast the strike is | 0.4 to 3, 0 to 0.4, 0.08 to 0.4 |
| `hunter.angerAtStart`, `hunter.angerFromSnacks`, `hunter.angerWhenOpen` | How quickly the game gets hard | 0 to 1, 0 to 0.8, 0 to 0.8 |
| `hunter.tongueColor`, `hunter.tongueTipColor`, `hunter.warningColor`, `hunter.warningLightColor`, `hunter.aimLineColor` | The tongue, and the glow and line while he takes aim | hex |
| `warmUp.snacks`, `warmUp.reach`, `warmUp.warning`, `warmUp.commit`, `warmUp.rest`, `warmUp.speed` | How gentle the first snacks are | see the file |
| `snacks.needed`, `snacks.spots` | How many open the window; name, kind and place of each | 1 to the number of spots |
| `snacks.eatDistance`, `snacks.dashRefill`, `snacks.respawnSeconds`, `snacks.colors` | How easy they are to grab, what they give, when they are back in Endless Swarm | 0.2 to 0.6, 0 to 1, 4 to 40, hex |
| `score.snackPoints`, `score.dodgePoints`, `score.maxCombo`, `score.comboSeconds` | Points | any, any, 2 to 20, 3 to 20 |
| `score.medalSeconds`, `score.medalPoints` | What each medal takes | ace is hardest |
| `look.sunStrength`, `look.brightness`, `look.sunbeamColor` | The sun, the picture, the beams | 0 to 2, 0.6 to 1.8, 0 to 1 each |
| `look.windowRingColor`, `look.windowInnerRingColor`, `look.cameraDistance` | The open window, how close the camera is | hex, hex, 0.35 to 1 |
| `sound.master`, `sound.ambience` | Loudness | 0 to 1 |
| `texts.caughtBadge`, `texts.caughtTitle`, `texts.escapedTitle`, `texts.windowOpen` | The big words | short |

The code writes most texts from these values, but the first screen is plain text in `index.html`. There, the player sees the hunter's name in `.game-tagline`, "6 snacks" in `.game-tagline` and `.mode-row`, and "tongue" in `.game-tagline` and twice in `.controls-card`. Change them to match. The other numbers and names in that file are replaced as soon as a flight starts.

## Change what things are

One unit is a metre, y is up, and models face +z.

| Thing | Look | What the animation needs | Sound in `public/audio/` |
| --- | --- | --- | --- |
| Rex | `load` in `src/render/lizard-rig.ts` loads `public/models/lizard.glb` | Objects with the names below | `lizard_hiss.mp3` (takes aim), `lizard_crawl.mp3`, `tongue_whip.mp3`, `lizard_chomp.mp3` |
| His tongue | the constructor in `src/render/lizard-rig.ts`: a cylinder of length 1 along y and a ball | `tongueShaft` gets stretched, `tongueTipBulb` sits at the end | `tongue_whip.mp3` |
| The fly | `load` in `src/render/fly-rig.ts` loads `public/models/fly.glb` | `FlyBody` (hums), `WingL` and `WingR` (turn on z), about 0.06 m long before `player.size` | the hum in `updateWingBuzz` in `src/audio/fly-audio.ts`, `fly_dash.mp3` |
| Snacks | `syncSnacks` in `src/render/loft-interactables.ts`, one shape for each `kind` | `core` turns, `ring` pulses, both around their middle | `snack_eat.mp3` |
| The open window | the constructor in `src/render/loft-interactables.ts` | the place is `ESCAPE_WINDOW_POS` in `src/sim/lizard-ai.ts` | `window_unlock.mp3`, `escape_win.mp3` |

**What the hunter must be made of.** `update` in `src/render/lizard-rig.ts` looks for objects with these names. A missing one is skipped. All sizes are before the scale of 0.72.

- `Body`: its height is set to about 0.145 in every frame. To stand taller, put `Body` in a group that is higher.
- `Head` in `Body`: turns up and down to the fly. `Jaw` (opens around x), `Throat` (swells, glows if its material name contains `Liz_Throat`), `EyeL` and `EyeR` (their +z looks at the fly) go in `Head`.
- `LegFL`, `LegFR`, `LegRL`, `LegRR` in `Body`: a gecko's legs stick out sideways, so they swing around y. For legs that hang down, tilt them as `leg` in the example does.
- `Tail1`, with `Tail2` in it, with `Tail3` in that: each turns around y at its own origin.
- The tongue starts at the mouth: `computeMouthPos` in `src/sim/lizard-ai.ts`, 0.34 m in front of the middle of the model and 0.15 m above the ground. In sizes before the scale: z 0.47, y 0.21. Put the mouth of your model there.

**A model of your own.** Put a `.glb` in `public/models/` and change the path in `load`. Origin on the ground under the middle, facing +z, about 1.3 m long before the scale, plain meshes with the names above, no skeleton, under 2 MB. Draco files work. The old model may stay in the folder: it is small, and a test expects it.

### Example: turn Rex into a cat

1. Make this new file:

```ts
// src/render/cat.ts
import * as THREE from 'three';

const matte = (color: number, name = '') => new THREE.MeshStandardMaterial({ color, roughness: 0.85, name });
const FUR = matte(0xe08a3c), STRIPE = matte(0xa9541c), WHITE = matte(0xfff4e4), PINK = matte(0xf08a98), DARK = matte(0x15110f);
const IRIS = new THREE.MeshStandardMaterial({ color: 0x9be04a, emissive: 0x2c5a08, roughness: 0.2 });
// The rig makes the material with this name glow while the cat takes aim.
const BELL = matte(0xffb52e, 'Liz_Throat');

function add(to: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  to.add(mesh);
  return mesh;
}
const ball = (r: number) => new THREE.SphereGeometry(r, 20, 14);
function part(name: string, to: THREE.Object3D, x: number, y: number, z: number): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  group.position.set(x, y, z);
  to.add(group);
  return group;
}
/** The rig swings legs around y. This one hangs down, so it is tilted by 90 degrees and its shapes are tilted back. */
function leg(name: string, body: THREE.Object3D, x: number, z: number): void {
  const hip = part('', body, x, -0.02, z);
  hip.rotation.z = Math.PI / 2;
  const shapes = part('', part(name, hip, 0, 0, 0), 0, 0, 0);
  shapes.rotation.z = -hip.rotation.z;
  add(shapes, ball(0.058), FUR, 0, -0.01, 0);
  add(shapes, new THREE.CylinderGeometry(0.042, 0.034, 0.16, 12), FUR, 0, -0.09, 0);
  add(shapes, ball(0.042), WHITE, 0, -0.158, 0.018).scale.set(1, 0.62, 1.3);
}
/** A cat that faces +z with its paws on the ground. The part names are the ones src/render/lizard-rig.ts moves. */
export function buildCat(): THREE.Group {
  const root = new THREE.Group();
  const body = part('Body', part('', root, 0, 0.06, 0), 0, 0.145, 0);
  add(body, new THREE.CapsuleGeometry(0.098, 0.36, 8, 20), FUR, 0, 0.02, 0).rotation.x = Math.PI / 2;
  add(body, ball(0.082), WHITE, 0, -0.01, 0.17);
  for (const z of [-0.18, -0.09, 0, 0.09]) add(body, new THREE.TorusGeometry(0.096, 0.008, 8, 24, Math.PI), STRIPE, 0, 0.022, z);
  for (const [name, x, z] of [['LegFL', -1, 0.17], ['LegFR', 1, 0.17], ['LegRL', -1, -0.18], ['LegRR', 1, -0.18]] as const) leg(name, body, x * 0.065, z);
  const head = part('Head', body, 0, 0.07, 0.29);
  add(head, ball(0.125), FUR, 0, 0.02, 0.02).scale.set(1.08, 0.94, 0.95);
  add(head, new THREE.TorusGeometry(0.082, 0.013, 8, 24), PINK, 0, -0.045, -0.055).rotation.x = 0.5;
  for (const x of [-0.035, 0, 0.035]) add(head, new THREE.CapsuleGeometry(0.006, 0.05, 4, 8), STRIPE, x, 0.122, 0.07).rotation.x = -0.95;
  for (const side of [-1, 1]) {
    const ear = add(head, new THREE.ConeGeometry(0.052, 0.11, 4), FUR, side * 0.075, 0.145, 0);
    ear.rotation.z = -side * 0.28;
    add(ear, new THREE.ConeGeometry(0.03, 0.07, 4), PINK, 0, -0.008, 0.018);
    add(head, ball(0.036), WHITE, side * 0.028, -0.02, 0.135);
    for (const tilt of [-0.16, 0.06]) add(head, new THREE.CylinderGeometry(0.0018, 0.0018, 0.13, 5), WHITE, side * 0.105, -0.018, 0.14).rotation.z = Math.PI / 2 + side * tilt;
    const eye = part(side < 0 ? 'EyeL' : 'EyeR', head, side * 0.052, 0.045, 0.112);
    add(eye, ball(0.032), IRIS);
    add(eye, ball(0.017), DARK, 0, 0, 0.019).scale.set(0.5, 1.3, 1);
  }
  add(head, ball(0.015), PINK, 0, 0.004, 0.168);
  const jaw = part('Jaw', head, 0, -0.045, 0.06);
  add(jaw, ball(0.045), WHITE, 0, -0.005, 0.05).scale.set(1, 0.5, 1.1);
  add(part('Throat', head, 0, -0.115, 0.035), ball(0.026), BELL);
  let tail: THREE.Object3D = body;
  for (const [name, y, z, lift] of [['Tail1', 0.05, -0.25, 0.5], ['Tail2', 0, -0.17, 0.45], ['Tail3', 0, -0.17, 0.4]] as const) {
    // The rig sets the turn of the named part, so the upward curve sits in a group around it.
    const curve = part('', tail, 0, y, z);
    curve.rotation.x = lift;
    tail = part(name, curve, 0, 0, 0);
    add(tail, new THREE.CapsuleGeometry(0.03, 0.17, 6, 12), name === 'Tail3' ? WHITE : FUR, 0, 0, -0.085).rotation.x = Math.PI / 2;
  }
  return root;
}
```

2. In `src/render/lizard-rig.ts` add `import { buildCat } from './cat.ts';` at the top, and in `load` replace the first three lines

```ts
  async load(loader: GLTFLoader): Promise<void> {
    const gltf = await loader.loadAsync('./models/lizard.glb');
    const root = gltf.scene;
```

with these two (the underscore tells TypeScript that the loader is not used on purpose):

```ts
  async load(_loader: GLTFLoader): Promise<void> {
    const root = buildCat();
```

3. A meow. In `src/audio/fly-audio.ts` replace the whole method `playCaught` with the code below. The hiss before a strike suits a cat, so it stays.

```ts
  playCaught(): void {
    this.playBuffer('lizard_chomp', 0.98, 1.0);
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime + 0.35;
    const osc = this.ctx.createOscillator(), mouth = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    osc.type = 'sawtooth';
    mouth.type = 'bandpass';
    // "mee" goes up, "ow" goes down, while the mouth opens and closes.
    for (const [at, pitch, open, loud] of [[0, 380, 900, 0.001], [0.2, 620, 2300, 0.5], [0.7, 330, 800, 0.001]] as const) {
      osc.frequency.linearRampToValueAtTime(pitch, t + at);
      mouth.frequency.linearRampToValueAtTime(open, t + at);
      g.gain.linearRampToValueAtTime(loud, t + at);
    }
    osc.connect(mouth).connect(g).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.75);
  }
```

4. The words. The cat keeps the long tongue, so the texts about it stay true. In `src/remix.config.ts` set `hunter.name` to `'Whiskers'`. In `index.html` change `Fly vs. Lizard` in the `<title>` to `Fly vs. Cat`, `Rex` to `Whiskers` and `gecko` to `cat` in `.game-tagline`, `REX IS WATCHING` to `WHISKERS IS WATCHING`, and `before Rex spots you` to `before Whiskers spots you`. In `caughtReason` in `src/game/results.ts` change `his throat glows orange` to `his bell glows orange`. A new name for the game itself goes in the `<title>` and in `.game-title`.

## Change the look, the sound and the levels

- **Where Rex can sit**: `LOFT_PERCHES` in `src/sim/lizard-ai.ts`. `position` is on top of the furniture, `neighbors` are the perches he can reach from there. Keep `dining_west`: he starts there.
- **Where the fly starts**: `createInitialFlyState` in `reset` in `src/sim/lizard-ai.ts`.
- **The room**: `public/models/loft.glb`, a smaller copy for phones, `public/models/loft.phone.glb`, and its baked light, `public/textures/`. The walls and furniture that stop the fly are the `colliders` in `public/loft_manifest.json`. Moving furniture means baking the light again with `blender/build_and_bake.py`. Adding things is easier: build them in code and `scene.add` them in `src/main.ts`, after `scene.add(interactables.group)`. To make one solid, add a box to `colliders`.
- **Sky and dust**: the shader in `createGoldenSkyDome` and the motes in `src/render/atmosphere.ts`. **Red edge while he takes aim, vignette, contrast**: the shader in `src/render/post-pipeline.ts`.
- **Sounds**: replace a file in `public/audio/` under the same name, or change the volumes in the `play...` methods in `src/audio/fly-audio.ts`.
- **Words**: hints and status lines are in `src/main.ts` (search for `showCallout` and `setLabel`), the advice after a loss and the medal line in `src/game/results.ts`. **Menu and panels**: `src/style.css`.

## How the code is laid out

`src/main.ts` loads everything, runs the frame loop, the camera and the panels. `src/sim/` is the game without pictures: `src/sim/fly-physics.ts` flies, `src/sim/lizard-ai.ts` holds the rules, the snacks and the hunter, `src/sim/collision.ts` the walls. `src/render/` draws it, `src/game/fly-input.ts` and `src/game/touch-controls.ts` read keys, mouse and fingers, and `src/three-kit/` is the light that bounces off walls. The README says more.

## Keep it working

- **Paths stay relative** (`./models/...`, never `/models/...`): the game runs from a subfolder. No requests to other servers, so no fonts, scripts or pictures from a CDN.
- **No camera and no multiplayer server** in a remix. This game uses neither.
- **Saves work** on the arcade: it keeps `localStorage` for each game and player. Wrap every use in `try`, as `loadNumber` in `src/main.ts` does.
- **Materials**: use `MeshStandardMaterial` for things that move, and call `patchLoftBounceMaterial` from `src/render/loft-bounce.ts` on it, or they miss the light of the room. The hunter's rig does that by itself.
- **Lights**: do not add or hide lights during a flight, set their `intensity` instead. A new number of lights makes the game stop for a moment.
- **Phones** load the `.phone.` copies. Add `?phone=1` to the address to see them, and look at your remix at 390 x 844 too. The thumb controls and their hints come with the first touch, not with that address.
- **Looks unused, is needed**: `public/draco/`, the `.phone.` files, `src/three-kit/bounce-light/worker.ts`, and `window.__BUZZ_OUT__` in `src/main.ts` (test hooks). Keep the ids in `index.html`: the code looks them up.
- **`openwebarcade.json`** is the listing of the original game, with its makers' name and email, and `cover.jpg` shows Rex. The uploader reads both, so do not publish with them as they are: `https://openwebarcade.com/games/loft-whoop/remix.md` says what yours needs.

## Check your remix

1. Run `cp LICENSE ASSETS.md public/`, so the build carries the licence and the credits. Then `npm test` and `npm run build` pass. A test may name a number you changed on purpose, such as the reach. Then change the test too.
2. `npm run preview`, open `http://localhost:5203` with the sound off. The title shows the hunter on the dining table. Press the button and hold W: the clock starts. Stay near him to see him crouch, glow and strike. The first strike of a new player misses on purpose. The next one catches the fly, and the panel names the hunter. The browser console stays free of errors.
3. For a script: wait for `__BUZZ_OUT__.ready`, start the browser with `--mute-audio`. `__BUZZ_OUT__.startGame('escape')` plays, `__BUZZ_OUT__.sim` holds `fly`, `lizard`, `snacks` and `stats` (`stats.outcome` is `playing`, `caught` or `escaped`). `__BUZZ_OUT__.configureQaShot('tongue_strike')` sets up a scene that then plays on, so take the picture at once (also `'chase'`, `'window_escape'`, `'caught'`). For a good look at a new model use `'chase'` and then `__BUZZ_OUT__.setCameraOverride([0.3, 1.15, 0.2], [1.22, 0.92, 1.15])`, which looks from the first point at the second. To win, set `sim.fly.position` to each snack in turn until `stats.snacksEaten` goes up, then to `[0, 2.15, 3.22]`. Without a graphics card the game runs in slow motion, so wait for things to happen instead of counting seconds.
4. Get the uploader outside the repository and let it check the build:

```bash
curl -o ../openwebarcade.mjs https://openwebarcade.com/cli/openwebarcade.mjs
node ../openwebarcade.mjs check dist --remix-of loft-whoop
```

## Credit

`LICENSE` (MIT), `ASSETS.md` and every copyright line stay as they are, also when a model they name is no longer used. Both files go into the build, as step 1 of the check says. You may add a part of your own at the end of `ASSETS.md`, with your name, what you changed, and the source of any file you added. Please also keep the "Built by Mergestorm" line on the title screen (`#maker` in `index.html`) and add your own name beside it; the license does not require this, it is a request.
