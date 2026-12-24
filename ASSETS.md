# Asset Credits & Provenance

All code, flight physics, lizard AI, shaders, UI, creature sculpts (`fly.glb`, `lizard.glb`), and WebAudio synthesis in **Buzz Out — Fly vs. Lizard** are original MIT-licensed works created by Margin Systems (2026).

## Original Procedural & Bespoke AI Audio Assets (MIT — Margin Systems)
- **3D Creature Rigs (`blender/build_creatures.py` -> `public/models/fly.glb`, `public/models/lizard.glb`)**: Custom multi-part articulated Blender 4.4 sculpts of the iridescent Housefly player character and *Rex* the giant Emerald House Gecko predator (independent swiveling turret eyes, inflating orange threat throat pouch, articulated jaw, sticky gecko toe pads, and 3-segment tail).
- **Cycles Baked GI Lightmaps & Indoor Reflection Probe (`blender/build_and_bake.py` -> `public/textures/lm_*.webp`, `public/hdr/env_loft.hdr`)**: Path-traced Blender 4.4 Cycles Metal GPU indirect + direct lighting and 360° indoor specular probe for the sunlit European designer loft.
- **Phone copies (`scripts/pack_phone_copies.mjs` -> `public/models/loft.phone.glb`, `public/textures/lm_*.phone.webp`)**: The same room and the same baked light, packed for small graphics memory. Nothing new is added, so the credits of the originals apply.
- **Creature & Loft Sound Effects (`public/audio/*.mp3`, generated via `scripts/generate_fly_audio.mjs`)**: 10 bespoke sound effects generated with the **ElevenLabs Sound Generation API** (`lizard_hiss.mp3`, `lizard_crawl.mp3`, `tongue_whip.mp3`, `lizard_chomp.mp3`, `fly_dash.mp3`, `snack_eat.mp3`, `close_call.mp3`, `window_unlock.mp3`, `escape_win.mp3`, `ambience_loft.mp3`), paired with a gentle procedural WebAudio fly wing hum in `src/audio/fly-audio.ts`.

## Third-Party CC0 1.0 Public Domain Assets (Poly Haven)

Architectural textures and loft furniture/prop models baked into `public/models/loft.glb` are sourced from [Poly Haven](https://polyhaven.com/) under the **CC0 1.0 Universal (Public Domain Dedication)** license:
- Furniture & Decor: Oak dining table, dining chairs, leather sofa, marble coffee table, lounge chair, ornate consoles, study desk, bookshelf, crystal chandelier, vintage suitcases, picture frames, ornate mirror, potted houseplants, marble bust, books, antique cameras, desk lamp, desk clock, ceramic vases, teapot, teacup & saucer, plate, croissant, and apple.
- PBR Architectural Textures: Herringbone oak parquet flooring, European plaster walls, warm wood beams/mullions, linen curtains, and woven area rug.
