# Buzz Out — Fly vs. Lizard

**Play it now:** [loft-whoop.openwebarcade.com](https://loft-whoop.openwebarcade.com) · [Open Web Arcade listing](https://openwebarcade.com/games/loft-whoop)

[![Listed on Open Web Arcade](https://openwebarcade.com/badge.svg)](https://openwebarcade.com/games/loft-whoop)

Open Web Arcade also lists other [open-source Three.js games](https://openwebarcade.com/engine/three-js).

**Buzz Out** is a photorealistic Cycles-baked 3D survival action game running at a locked 60 FPS in your browser: you're a tiny iridescent housefly trapped inside a sunlit designer loft with **Rex**, a giant hungry house gecko hunting you across the furniture!

![Buzz Out — Rex snapping his sticky pink tongue at the housefly](docs/cover.jpg)

| 3rd-Person Chase — Dodge Rex on the Dining Table | Escape Window Unlocked — Dash Out Into the Sunlight |
| --- | --- |
| ![3rd-person housefly chase](docs/chase-dining.jpg) | ![Sunlit escape window portal](docs/window-escape.jpg) |

## Gameplay

1. **Snatch 6 Sugar Snacks:** Swoop across the oak dining table croissant, sweet apple, coffee table sugar cube, study desk lamp nectar, crystal chandelier honey, and timber mezzanine dewdrop. Eating snacks refills your **Buzz-Dash** stamina and unlocks the sunlit window.
2. **Read Rex & Dodge His Sticky Tongue:** Rex scrambles across 14 furniture & floor perches with independently swiveling golden eyes that track you in real time. When he crouches and his bright orange threat throat inflates with a sharp hiss, tap **`Shift` or `Right-Click`** to trigger an invulnerable **Buzz-Dash** dodge for **`DASH DODGE!` / `CLOSE CALL!`** combo bonuses (up to `×8`).
3. **Escape Into the Sunlight:** Once all 6 snacks are eaten, the sunlit South Window pops open with fresh outdoor breeze — outmaneuver Rex's frenzy guard on the window sill and fly out to freedom!
4. **Two Modes:** **Escape Run** (timed medal run — Bronze / Silver / Gold / Ace) and **Endless Swarm** (infinite respawning snacks & escalating combo high score).

## Controls (Zero-Headache 1:1 Steering)

- Horizon stays **100% dead level** (`0.0` camera roll, `0.0` fisheye barrel distortion) — only your 3D fly banks visually inside the frame.

| Action | Input |
| --- | --- |
| Turn & Aim (1:1) | `Mouse` (Pointer Lock on Play/Click, or drag / `Q` `E` / `←` `→`) |
| Fly Forward / Back / Strafe | `W` `A` `S` `D` |
| Climb / Dive | `Space` / `C` (`Ctrl`) |
| **Buzz-Dash Dodge** (invulnerable burst) | `Shift` / `Right-Click` |
| Toggle 3rd-Person / 1st-Person View | `V` |
| Instant Restart | `R` |
| Mute Audio | `M` |
| Pause / Menu | `P` / `Esc` |

On a phone or tablet the left thumb flies, the right thumb turns and aims, and the Dash button is its own charge meter. Sound, camera and restart are in the pause menu.

The clock and Rex wait for your first move. He warms up with you: until the third snack he strikes slower, reaches less far and rests longer. A player who has never dodged a strike gets one that misses on purpose.

The marker leads to the nearest snack that Rex is not sitting beside, or to the nearest of all when he guards every one that is left. When he is near and out of view, a small arrow at the crosshair points at him, and it turns red while he takes aim.

## Tech Stack

- **Three.js + WebGL2** with **Blender 4.4 Cycles Metal GPU** path-traced HDR GI lightmaps (`4× 2048×2048` WebP atlases), Lagarde/Frostbite specular occlusion, 360° indoor reflection probe (`env_loft.hdr`), calibrated real-time sunlight & shadows, volumetric sunbeams, and Blender AgX Punchy filmic post-processing.
- **Custom Blender 4.4 Creature Rigs (`blender/build_creatures.py`):** Articulated iridescent Housefly (`public/models/fly.glb`) and giant Emerald House Gecko (`public/models/lizard.glb`) with independent swiveling turret eyes, inflating throat pouch, snapping jaw, 4 scrambling sticky-pad limbs, 3-segment sinuous tail, and a dynamic wet pink sticky tongue.
- **Zero-Freeze Runtime Architecture:** Constant WebGL light counts, unified lightmap shader cache key, startup GPU program pre-compilation (`renderer.compile`), and pooled pickup particles keep frame times locked at `60 FPS` (`16.8 ms` max frame time across all pickups & window unlock).
- **Hybrid ElevenLabs + WebAudio Engine (`src/audio/fly-audio.ts`):** 10 bespoke ElevenLabs creature & loft sound effects paired with a soft filtered procedural insect wing hum.

## Remix it

Make your own version: tell your agent "remix this game, but make Rex a cat". [REMIX.md](./REMIX.md) is the guide for it, and `src/remix.config.ts` holds the speeds, the hunter, the snacks, the colors and the words. How to publish yours: [openwebarcade.com/games/loft-whoop/remix](https://openwebarcade.com/games/loft-whoop/remix).

## Development

```bash
npm install
npm test          # Runs the headless flight, steering, lizard AI, touch stick & lighting tests
npm run typecheck # Strict TypeScript check
npm run dev       # Launch Vite dev server on http://localhost:5203
npm run build     # Production build to ./dist
```

Phones get their own copies of the room and its baked light (`*.phone.glb`, `*.phone.webp`), chosen by `(pointer: coarse)`. Add `?phone=1` or `?phone=0` to the address to force either. After a change to `loft.glb` or an `lm_*.webp`, make the copies again and put the size it prints into `LOFT_PHONE_BYTES`:

```bash
npm install --no-save ktx2-encoder@0.6.0 sharp@0.35.6
node scripts/pack_phone_copies.mjs
```

To rebuild the Blender creature rigs or Cycles lightmaps (requires Blender 4.4+):

```bash
/Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup --python blender/build_creatures.py
/Applications/Blender.app/Contents/MacOS/Blender --background --python blender/build_and_bake.py
```

## License

Code and original assets are licensed under the [MIT License](./LICENSE). See [ASSETS.md](./ASSETS.md) for Poly Haven CC0 and ElevenLabs audio credits.
