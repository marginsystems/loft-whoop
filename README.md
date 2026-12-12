# Loft Whoop

**Play it now:** [loft-whoop.openwebarcade.com](https://loft-whoop.openwebarcade.com) · [Open Web Arcade listing](https://openwebarcade.com/games/loft-whoop)

[![Listed on Open Web Arcade](https://openwebarcade.com/badge.svg)](https://openwebarcade.com/games/loft-whoop)

**Loft Whoop** is a photorealistic, Cycles-baked 65mm Tiny-Whoop FPV micro-drone racing and freestyle stunt game running at 60 FPS directly in the browser.

![Loft Whoop — Grand Loft Gate Attack](docs/cover.jpg)

| Under-Table Slalom (HD) | Analog 5.8GHz DVR Freestyle |
| --- | --- |
| ![Dining Underpass low-altitude flight](docs/low-gap.jpg) | ![5.8GHz Analog DVR shelf arch thread](docs/dvr-freestyle.jpg) |

Built with Three.js, WebGL2 custom shaders, Blender 4.4 Cycles Metal GPU global illumination baking, deterministic 120 Hz quadcopter rigid-body physics, and 100% procedural WebAudio 4-motor synthesis.

## Features

- **Cycles-Baked Sunlit European Designer Loft (`10.0m × 6.8m × 3.6m`):** Multi-bounce HDR lightmaps, Lagarde/Frostbite specular occlusion, live calibrated sunlight & shadows, 360° indoor reflection probe, volumetric window sunbeams, and drifting sunlit dust motes across three connected zones:
  - **Sunlit Living Salon:** Tall mullioned French windows, crystal chandelier power-loop centerpiece, leather sofa, and fly-under marble coffee table.
  - **Dining & Study Gallery:** Grand sunlit oak dining table with a full fly-under race tunnel, chair-leg slalom gaps, glowing architect's desk lamp, and an open-back oak display shelf archway.
  - **Timber Mezzanine & Ceiling Beams:** Overhead exposed oak beams and a raised balcony gallery deck you can leap over and dive straight underneath.
- **Silky-Smooth 120 Hz 65mm Tiny-Whoop Flight Physics:** Real 4-motor thrust mix, quadratic aerodynamic drag, ground cushion, vertical descent prop-wash turbulence, forgiving elastic prop-guard bounces, and Turtle Mode flip recovery (`T` / `F`).
- **Two Flight Modes (`Tab`):**
  - **ANGLE ASSIST (Default):** Effortless hover-hold & self-leveling feel on keyboard + mouse within seconds.
  - **FULL ACRO:** Unlocked Betaflight-style expo rates for 360° Power Loops, Barrel Rolls, Split-S dives, and Matty Flips — plus full **Web Gamepad API Mode 2** support.
- **Three Play Modes & Two Circuits:**
  - **Gate Attack — Track 1: Grand Loft (`12 Gates · 28.5s Par`) & Track 2: Micro Slalom (`8 Low-Altitude Gates · 16.0s Par`):** Physically anchored carbon/LED gates with chasing amber light pulses, glowing 3D Ghost Rival drone with cyan/gold aerodynamic ribbon trail, live split deltas, and engraved Bronze / Silver / Gold / Ace medals.
  - **Freestyle 60s:** Chain Power Loops, Barrel Rolls, Split-S dives, registered micro-gaps, and continuous `DANGER CLOSE` obstacle skims up to `×8` multiplier.
  - **Free Flight:** Relaxed loft exploration and stunt practice.
- **Authentic FPV Optics (`V`):** Toggle between razor-sharp **HD Digital** (2.1mm 116° wide-angle barrel lens, AgX filmic tone mapping, selective HDR bloom, subtle edge speed blur) and nostalgic **5.8GHz Analog DVR** (scanlines, chromatic fringe, and wall-multipath micro-static).
- **Procedural 4-Motor WebAudio:** Live per-motor brushless PWM synthesis, wind rush, prop-wash rumble, material-colored plastic guard bumps, and authentic ESC startup chimes — zero external audio files.

## Controls

| Action | Input |
| --- | --- |
| Pitch / Roll | `W` `A` `S` `D` (or Right Stick) |
| Yaw | `Mouse X` / `Q` `E` / `←` `→` (or Left Stick X) |
| Throttle Up / Down | `Space` / `↑` and `Shift` / `↓` (or Left Stick Y) |
| Toggle Angle Assist / Full Acro | `Tab` |
| Toggle HD Digital / Analog DVR | `V` |
| Toggle 65mm Prop Guards | `G` |
| Camera Uptilt (`10°–40°`) | `[` / `]` |
| Turtle Mode Flip Recovery | `T` / `F` |
| Instant Re-Arm / Reset | `R` |
| Mute Audio | `M` |
| Pause / Menu | `P` / `Esc` |

## Development

```bash
npm install
npm run dev        # Launch Vite dev server on http://localhost:5203
npm test           # Run deterministic physics, gate & freestyle unit tests
npm run typecheck  # Strict TypeScript check
npm run build      # Production build to ./dist
```

To rebuild and re-bake the Blender 4.4 Cycles lightmaps and loft GLB (requires Poly Haven assets and Blender 4.4):

```bash
/Applications/Blender.app/Contents/MacOS/Blender --background --python blender/build_and_bake.py
```

## License

Code and original assets are licensed under the [MIT License](./LICENSE). See [ASSETS.md](./ASSETS.md) for full CC0 Poly Haven credits.
